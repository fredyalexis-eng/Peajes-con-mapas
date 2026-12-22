#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Motor de actualización mensual OETR — ATLAS INFINITO · ANI AVANZA.

Recibe el Excel mensual ACUMULADO de la OETR (histórico completo + mes nuevo),
lo concilia contra el detalle histórico consolidado vigente y —solo si supera
las validaciones— aplica los cambios sin duplicar registros:

  * Cada entrega vuelve a traer todo el histórico: NUNCA se suman informes.
  * Identidad por multiconjunto: primero coincidencia exacta de contenido;
    después, emparejamiento por grupos de negocio inequívocos.
  * Lo ambiguo se marca para revisión: no se fusiona ni se descarta.
  * Lo ausente en el informe nuevo se conserva en el consolidado.
  * Aplicar dos veces el mismo archivo es idempotente (todo idéntico).
  * Antes de aplicar se guarda respaldo y libro de versiones; las versiones
    anteriores pueden reconstruirse (``reconstruir``).

Entrada aceptada:
  * .xlsx con hojas "1. EncabezadoReporte" y "2. DetalleReporte" (preferidas
    las que contengan "detalle" / "encabezado" en el nombre).
  * .csv de detalle con las mismas columnas del detalle consolidado
    (útil para verificar idempotencia contra el consolidado vigente).

Salida de ``aplicar`` dentro de ``public/datos/oetr/``:
  versiones/<periodo>-<sha8>/  resumen, novedades, modificados, ausentes,
                              ambiguos, inconsistencias y respaldo
  oetr_historico_versiones.csv  libro de versiones (append-only)
  oetr_detalle_historico.csv    consolidado vigente actualizado
  oetr_mensual_*.json           agregados regenerados desde el detalle
  oetr_manifiesto.json          manifiesto actualizado (copia previa en la carpeta)
  oetr_estado_actual.json       estado visible para la plataforma
  recibidos/                    copia del archivo original (si se pide)

Requiere: Python 3.10+ y openpyxl (``pip install openpyxl``). Sin servicios pagos.

Ejemplos:
  python3 tools/oetr/oetr_motor.py conciliar --informe "9. Resumen Mensual ... xlsx"
  python3 tools/oetr/oetr_motor.py aplicar   --informe nuevo.xlsx
  python3 tools/oetr/oetr_motor.py reconstruir --version 2026-09 --salida /tmp/detalle_2026-09.csv
"""

from __future__ import annotations

import argparse
import collections
import csv
import hashlib
import json
import re
import shutil
import sys
import unicodedata
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

# --------------------------------------------------------------------------
# Esquema canónico del detalle OETR (el del consolidado vigente)
# --------------------------------------------------------------------------
CAMPOS = [
    'FilaExcelOrigen', 'Periodo', 'IdReporte', 'IdPeaje', 'Peaje',
    'Departamento', 'Municipio', 'Divipola', 'Proyecto', 'FechaDesde',
    'FechaHasta', 'IdCategoriaTarifa', 'Tarifa', 'Trafico',
    'TraficoEvasores', 'TraficoExentos787', 'TraficoTotal', 'Recaudo',
    'RecaudoEvasores', 'RecaudoTotal', 'TPDM', 'FechaCorte',
]
# Campos de negocio comparados: se excluyen la fila de origen del archivo
# (cambia en cada entrega), el periodo derivado y la fecha de corte del
# paquete (también cambia en cada entrega y no identifica el registro).
COMPARACION = [c for c in CAMPOS if c not in ('FilaExcelOrigen', 'Periodo', 'FechaCorte')]
NUMERICOS = {
    'IdReporte', 'IdPeaje', 'Tarifa', 'Trafico', 'TraficoEvasores',
    'TraficoExentos787', 'TraficoTotal', 'Recaudo', 'RecaudoEvasores',
    'RecaudoTotal', 'TPDM', 'FilaExcelOrigen',
}
REQUERIDOS = ['IdReporte', 'IdPeaje', 'IdCategoriaTarifa', 'FechaDesde',
              'FechaHasta', 'TraficoTotal', 'RecaudoTotal']
NO_NEGATIVOS = ['Tarifa', 'Trafico', 'TraficoEvasores', 'TraficoExentos787',
                'TraficoTotal', 'Recaudo', 'RecaudoEvasores', 'RecaudoTotal', 'TPDM']

ALIAS = {
    'filaexcelorigen': 'FilaExcelOrigen', 'periodo': 'Periodo',
    'idreporte': 'IdReporte', 'idpeaje': 'IdPeaje', 'peaje': 'Peaje',
    'departamento': 'Departamento', 'municipio': 'Municipio',
    'divipola': 'Divipola', 'proyecto': 'Proyecto',
    'fechadesde': 'FechaDesde', 'fechahasta': 'FechaHasta',
    'idcategoriatarifa': 'IdCategoriaTarifa', 'tarifa': 'Tarifa',
    'trafico': 'Trafico', 'traficoevasores': 'TraficoEvasores',
    'traficoexentos787': 'TraficoExentos787', 'traficoexentos': 'TraficoExentos787',
    'traficototal': 'TraficoTotal',
    'recaudo': 'Recaudo', 'recaudoevasores': 'RecaudoEvasores',
    'recaudototal': 'RecaudoTotal',
    'tpdm': 'TPDM', 'fechacorte': 'FechaCorte',
}

CAMPOS_LIBRO = [
    'VersionInforme', 'ArchivoNombre', 'Sha256Archivo', 'BytesArchivo',
    'FechaRecepcion', 'PeriodoCorte', 'Estado', 'RegistrosRecibidos',
    'RegistrosIdenticos', 'RegistrosNuevos', 'RegistrosModificados',
    'RegistrosAusentes', 'RegistrosAmbiguos', 'RegistrosInconsistentes',
    'ResultadoValidaciones', 'FechaAplicacion', 'CarpetaVersion', 'Nota',
]

# Niveles de emparejamiento tras la identidad exacta (multiconjunto).
NIVELES = [
    ('K1 IdReporte+IdPeaje+Categoría+FechaDesde+Tarifa',
     ('IdReporte', 'IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'Tarifa'),
     ('FechaHasta',)),
    ('K2 IdPeaje+Categoría+FechaDesde+FechaHasta+Tarifa',
     ('IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'FechaHasta', 'Tarifa'), None),
    ('K3 IdPeaje+Categoría+FechaDesde+Tarifa',
     ('IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'Tarifa'), None),
    ('K4 IdPeaje+Categoría+FechaDesde+FechaHasta',
     ('IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'FechaHasta'), None),
]


class ErrorEstructura(Exception):
    """El archivo recibido no tiene la estructura mínima esperada."""


# --------------------------------------------------------------------------
# Normalización
# --------------------------------------------------------------------------
def _sin_acentos(texto: str) -> str:
    return ''.join(c for c in unicodedata.normalize('NFD', texto)
                   if unicodedata.category(c) != 'Mn')


def nombre_clave(nombre) -> str:
    return _sin_acentos(str(nombre or '')).lower().replace(' ', '').replace('_', '')


def normalizar_numero(valor) -> str:
    """Entero si es integral; decimal con punto y sin ceros finales. '' si vacío."""
    if valor is None:
        return ''
    if isinstance(valor, bool):
        raise ValueError('booleano no numérico')
    if isinstance(valor, (int,)):
        return str(valor)
    if isinstance(valor, float):
        if valor != valor or valor in (float('inf'), float('-inf')):
            raise ValueError('número no finito')
        dec = Decimal(str(valor))
    else:
        txt = str(valor).strip().replace(' ', '').replace('\u00a0', '')
        if txt == '':
            return ''
        if ',' in txt and '.' in txt:
            txt = txt.replace('.', '').replace(',', '.')
        elif ',' in txt:
            txt = txt.replace(',', '.')
        try:
            dec = Decimal(txt)
        except InvalidOperation as exc:
            raise ValueError(f'no numérico: {valor!r}') from exc
    if dec == dec.to_integral_value():
        return str(int(dec))
    return format(dec.normalize(), 'f')


def normalizar_fecha(valor) -> str:
    """Devuelve YYYY-MM-DD o '' si está vacía. Lanza ValueError si no interpreta."""
    if valor is None or (isinstance(valor, str) and valor.strip() == ''):
        return ''
    if isinstance(valor, datetime):
        return valor.date().isoformat()
    if isinstance(valor, date):
        return valor.isoformat()
    txt = str(valor).strip()
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?', txt):
        return txt[:10]
    for patron in ('%d/%m/%Y', '%d-%m-%Y', '%Y/%m/%d', '%d/%m/%y'):
        try:
            return datetime.strptime(txt[:10], patron).date().isoformat()
        except ValueError:
            continue
    # Serial de Excel (días desde 1899-12-30)
    try:
        serial = float(txt)
    except ValueError as exc:
        raise ValueError(f'fecha no interpretable: {valor!r}') from exc
    base = date(1899, 12, 30).toordinal()
    return date.fromordinal(base + int(serial)).isoformat()


def normalizar_fila(cruda: dict, origen: int) -> tuple[dict, list[str], list[str]]:
    """Normaliza una fila al esquema canónico. Devuelve (fila, errores, avisos)."""
    fila = {c: '' for c in CAMPOS}
    errores: list[str] = []
    avisos: list[str] = []
    for campo in CAMPOS:
        valor = cruda.get(campo, '')
        try:
            if campo in NUMERICOS:
                fila[campo] = normalizar_numero(valor)
            elif campo in ('FechaDesde', 'FechaHasta', 'FechaCorte'):
                fila[campo] = normalizar_fecha(valor)
            else:
                fila[campo] = '' if valor is None else str(valor).strip()
        except ValueError as exc:
            errores.append(f'{campo}: {exc}')
            fila[campo] = ''
    if not fila['FilaExcelOrigen']:
        fila['FilaExcelOrigen'] = str(origen)
    for req in REQUERIDOS:
        if not fila[req]:
            errores.append(f'campo requerido vacío: {req}')
    if fila['FechaDesde'] and fila['FechaHasta'] and fila['FechaHasta'] < fila['FechaDesde']:
        errores.append('FechaHasta anterior a FechaDesde')
    for campo in NO_NEGATIVOS:
        if fila[campo].startswith('-'):
            errores.append(f'valor negativo en {campo}: {fila[campo]}')
    # Periodo derivado: mes calendario de FechaHasta (regla del manifiesto vigente)
    fila['Periodo'] = fila['FechaHasta'][:7] if fila['FechaHasta'] else ''
    declarado = str(cruda.get('Periodo', '') or '').strip()
    if declarado and fila['Periodo'] and declarado[:7] != fila['Periodo']:
        avisos.append(f'Periodo declarado {declarado} difiere del derivado {fila["Periodo"]}')
    # Consistencias aritméticas de la fila (aviso, no bloquea por sí sola)
    def _n(campo):
        return Decimal(fila[campo]) if fila[campo] else None
    if all(_n(c) is not None for c in ('Trafico', 'TraficoEvasores', 'TraficoExentos787', 'TraficoTotal')):
        if _n('Trafico') + _n('TraficoEvasores') + _n('TraficoExentos787') != _n('TraficoTotal'):
            avisos.append('TraficoTotal != Trafico+TraficoEvasores+TraficoExentos787')
    if all(_n(c) is not None for c in ('Recaudo', 'RecaudoEvasores', 'RecaudoTotal')):
        if _n('Recaudo') + _n('RecaudoEvasores') != _n('RecaudoTotal'):
            avisos.append('RecaudoTotal != Recaudo+RecaudoEvasores')
    return fila, errores, avisos


def firma(fila: dict) -> str:
    return '\x1f'.join(fila[c] for c in COMPARACION)


def sha256_archivo(ruta: Path) -> str:
    h = hashlib.sha256()
    with open(ruta, 'rb') as fh:
        for bloque in iter(lambda: fh.read(1024 * 1024), b''):
            h.update(bloque)
    return h.hexdigest()


# --------------------------------------------------------------------------
# Lectura de fuentes
# --------------------------------------------------------------------------
def _mapear_columnas(encabezados: list) -> dict[str, str]:
    """Índice de columna -> campo canónico (solo reconocidos)."""
    mapa = {}
    for idx, nombre in enumerate(encabezados):
        canon = ALIAS.get(nombre_clave(nombre))
        if canon and canon not in mapa.values():
            mapa[idx] = canon
    return mapa


def _verificar_requeridas(mapa: dict[int, str], descripcion: str):
    presentes = set(mapa.values())
    faltan = [c for c in REQUERIDOS if c not in presentes]
    if faltan:
        raise ErrorEstructura(
            f'{descripcion}: faltan columnas requeridas {faltan}. '
            f'Columnas reconocidas: {sorted(presentes)}')


def leer_csv_detalle(ruta: Path) -> tuple[list[dict], dict]:
    with open(ruta, encoding='utf-8-sig', newline='') as fh:
        lector = csv.reader(fh)
        encabezados = next(lector, [])
        mapa = _mapear_columnas(encabezados)
        _verificar_requeridas(mapa, f'CSV {ruta.name}')
        crudas = []
        for nro, valores in enumerate(lector, start=2):
            if not any(str(v).strip() for v in valores):
                continue
            fila = {mapa[i]: valores[i] for i in mapa if i < len(valores)}
            crudas.append(fila)
    return crudas, {'formato': 'csv', 'columnas': sorted(set(mapa.values()))}


def leer_excel(ruta: Path) -> tuple[list[dict], list[dict] | None, dict]:
    try:
        import openpyxl
    except ImportError as exc:  # pragma: no cover
        raise ErrorEstructura('Se requiere openpyxl: pip install openpyxl') from exc
    wb = openpyxl.load_workbook(ruta, read_only=True, data_only=True)
    nombres = wb.sheetnames

    def elegir(fragmento: str, defecto_idx: int | None):
        for nombre in nombres:
            if fragmento in _sin_acentos(nombre).lower():
                return nombre
        return nombres[defecto_idx] if defecto_idx is not None and len(nombres) > defecto_idx else None

    nombre_detalle = elegir('detalle', 1 if len(nombres) > 1 else 0)
    nombre_encab = elegir('encabezado', None)
    ws = wb[nombre_detalle]
    filas_excel = ws.iter_rows(values_only=True)
    encabezados = next(filas_excel, None)
    if encabezados is None:
        raise ErrorEstructura(f'Hoja de detalle "{nombre_detalle}" vacía')
    mapa = _mapear_columnas(list(encabezados))
    _verificar_requeridas(mapa, f'Hoja "{nombre_detalle}"')
    crudas = []
    for valores in filas_excel:
        if valores is None or not any(v is not None and str(v).strip() != '' for v in valores):
            continue
        crudas.append({mapa[i]: valores[i] for i in mapa if i < len(valores)})
    encabezado = None
    if nombre_encab:
        ws2 = wb[nombre_encab]
        filas2 = ws2.iter_rows(values_only=True)
        enc2 = next(filas2, None)
        if enc2 is not None:
            encabezado = []
            claves = [str(c or '').strip() for c in enc2]
            for valores in filas2:
                if valores is None or not any(v is not None and str(v).strip() != '' for v in valores):
                    continue
                encabezado.append({claves[i]: valores[i] for i in range(min(len(claves), len(valores)))})
    meta = {'formato': 'xlsx', 'hoja_detalle': nombre_detalle,
            'hoja_encabezado': nombre_encab, 'hojas': nombres,
            'columnas': sorted(set(mapa.values()))}
    wb.close()
    return crudas, encabezado, meta


def leer_detalle_consolidado(ruta: Path) -> list[dict]:
    """Lee el consolidado vigente (ya normalizado) sin recalcular avisos."""
    filas = []
    with open(ruta, encoding='utf-8-sig', newline='') as fh:
        for cruda in csv.DictReader(fh):
            fila, errores, _ = normalizar_fila(cruda, 0)
            if errores:
                # El consolidado vigente fue depurado al construirse; si aparece
                # un error es señal de corrupción externa: se reporta y se conserva.
                fila['_errores_consolidado'] = errores
            filas.append(fila)
    return filas


# --------------------------------------------------------------------------
# Conciliación (multiconjunto)
# --------------------------------------------------------------------------
def _grupos(filas: list[dict], indices, clave: tuple[str, ...]) -> dict[tuple, list[int]]:
    grupos: collections.defaultdict[tuple, list[int]] = collections.defaultdict(list)
    for i in indices:
        grupos[tuple(filas[i][c] for c in clave)].append(i)
    return grupos


def _diferencias(antes: dict, despues: dict) -> list[dict]:
    return [{'campo': c, 'antes': antes[c], 'despues': despues[c]}
            for c in COMPARACION if antes[c] != despues[c]]


def conciliar(historico: list[dict], informe: list[dict]) -> dict:
    """Clasifica cada fila del informe contra el consolidado vigente.

    Devuelve idénticos (conteo), nuevos, modificados, ausentes (se conservan),
    ambiguos (pendientes de revisión) con trazabilidad por índice.
    """
    viejos = set(range(len(historico)))
    nuevos_idx = set(range(len(informe)))

    # Nivel 0 — identidad exacta de contenido (multiconjunto)
    sig_viejos: collections.defaultdict[str, list[int]] = collections.defaultdict(list)
    sig_nuevos: collections.defaultdict[str, list[int]] = collections.defaultdict(list)
    for i in viejos:
        sig_viejos[firma(historico[i])].append(i)
    for j in nuevos_idx:
        sig_nuevos[firma(informe[j])].append(j)
    identicos = 0
    for sig in sig_viejos.keys() & sig_nuevos.keys():
        pares = min(len(sig_viejos[sig]), len(sig_nuevos[sig]))
        identicos += pares
        for k in range(pares):
            viejos.discard(sig_viejos[sig][k])
            nuevos_idx.discard(sig_nuevos[sig][k])

    modificados: list[dict] = []
    ambiguos: list[dict] = []
    viejos_bloqueados_ambiguos: set[int] = set()

    def registrar_modificado(i, j, nivel):
        modificados.append({
            'idx_historico': i, 'idx_informe': j, 'nivel': nivel,
            'antes': historico[i], 'despues': informe[j],
            'campos': _diferencias(historico[i], informe[j]),
        })
        viejos.discard(i)
        nuevos_idx.discard(j)

    def registrar_ambiguo(j, nivel, motivo, candidatas):
        ambiguos.append({'idx_informe': j, 'nivel': nivel, 'motivo': motivo,
                         'candidatas': candidatas, 'fila': informe[j]})
        nuevos_idx.discard(j)

    # Niveles 1..n — emparejamiento por llave de negocio inequívoca
    for nombre_nivel, clave, subclave in NIVELES:
        if not viejos or not nuevos_idx:
            break
        gv = _grupos(historico, viejos, clave)
        gn = _grupos(informe, nuevos_idx, clave)
        for llave in sorted(set(gv) & set(gn)):
            ov, nv = gv[llave], gn[llave]
            if len(ov) == 1 and len(nv) == 1:
                registrar_modificado(ov[0], nv[0], nombre_nivel)
            elif subclave and len(ov) == len(nv):
                # Emparejar dentro del grupo por subllave única en ambos lados
                sv = _grupos(historico, ov, subclave)
                sn = _grupos(informe, nv, subclave)
                usados_v: set[int] = set()
                usados_n: set[int] = set()
                for k2 in sorted(set(sv) & set(sn)):
                    if len(sv[k2]) == 1 and len(sn[k2]) == 1:
                        registrar_modificado(sv[k2][0], sn[k2][0],
                                             f'{nombre_nivel} + subllave {"/".join(subclave)}')
                        usados_v.add(sv[k2][0])
                        usados_n.add(sn[k2][0])
                for j in nv:
                    if j in nuevos_idx:
                        registrar_ambiguo(
                            j, nombre_nivel,
                            f'Grupo {nombre_nivel} con {len(ov)} filas históricas y '
                            f'{len(nv)} del informe sin emparejamiento único por {"+".join(subclave)}',
                            len(ov))
                for i in ov:
                    if i in viejos:
                        viejos.discard(i)
                        viejos_bloqueados_ambiguos.add(i)
            else:
                for j in nv:
                    if j in nuevos_idx:
                        registrar_ambiguo(
                            j, nombre_nivel,
                            f'Llave {nombre_nivel} no inequívoca: {len(ov)} filas históricas '
                            f'frente a {len(nv)} del informe para la misma llave',
                            len(ov))
                for i in ov:
                    if i in viejos:
                        viejos.discard(i)
                        viejos_bloqueados_ambiguos.add(i)

    nuevos = [informe[j] for j in sorted(nuevos_idx)]
    ausentes = [historico[i] for i in sorted(viejos | viejos_bloqueados_ambiguos)]
    orden = lambda f: (f['Periodo'], f['IdPeaje'], f['IdReporte'], f['IdCategoriaTarifa'], f['FechaDesde'])
    modificados.sort(key=lambda m: orden(m['despues']))
    nuevos.sort(key=orden)
    ausentes.sort(key=orden)
    ambiguos.sort(key=lambda a: orden(a['fila']))
    return {
        'identicos_cantidad': identicos,
        'modificados': modificados,
        'nuevos': nuevos,
        'ausentes': ausentes,
        'ambiguos': ambiguos,
        'resumen': {
            'registros_historico': len(historico),
            'registros_informe': len(informe),
            'identicos': identicos,
            'nuevos': len(nuevos),
            'modificados': len(modificados),
            'ausentes_conservados': len(ausentes),
            'ambiguos': len(ambiguos),
        },
    }


# --------------------------------------------------------------------------
# Agregados web desde el detalle (reglas verificadas contra los JSON vigentes)
# --------------------------------------------------------------------------
def generar_agregados(filas: list[dict]) -> dict[str, list[dict]]:
    def nuevo():
        return {'registros': 0, 'trafico': 0, 'trafico_evasores': 0,
                'trafico_exentos_787': 0, 'trafico_total': 0, 'recaudo': 0,
                'recaudo_evasores': 0, 'recaudo_total': 0,
                'tpdm_suma_categoria': 0, 'ids': set()}

    dimens: dict[str, dict] = {d: {} for d in ('nacional', 'peaje', 'proyecto', 'categoria')}
    nombres_peaje: dict[str, str] = {}
    for f in filas:
        nombres_peaje[f['IdPeaje']] = f['Peaje']
        t = Decimal(f['Trafico'] or 0); te = Decimal(f['TraficoEvasores'] or 0)
        tx = Decimal(f['TraficoExentos787'] or 0); tt = Decimal(f['TraficoTotal'] or 0)
        rc = Decimal(f['Recaudo'] or 0); re_ = Decimal(f['RecaudoEvasores'] or 0)
        rt = Decimal(f['RecaudoTotal'] or 0); tp = Decimal(f['TPDM'] or 0)
        for dim, clave in (('nacional', (f['Periodo'],)),
                           ('peaje', (f['Periodo'], f['IdPeaje'])),
                           ('proyecto', (f['Periodo'], f['Proyecto'])),
                           ('categoria', (f['Periodo'], f['IdCategoriaTarifa']))):
            a = dimens[dim].setdefault(clave, nuevo())
            a['registros'] += 1
            a['trafico'] += t; a['trafico_evasores'] += te; a['trafico_exentos_787'] += tx
            a['trafico_total'] += tt; a['recaudo'] += rc; a['recaudo_evasores'] += re_
            a['recaudo_total'] += rt; a['tpdm_suma_categoria'] += tp
            a['ids'].add(int(f['IdReporte']))

    def entero(v: Decimal) -> int:
        return int(v)

    def salida(dim, clave, extra):
        a = dimens[dim][clave]
        base = {'periodo': clave[0]}
        base.update(extra)
        base.update({
            'registros': a['registros'],
            'trafico': entero(a['trafico']),
            'trafico_evasores': entero(a['trafico_evasores']),
            'trafico_exentos_787': entero(a['trafico_exentos_787']),
            'trafico_total': entero(a['trafico_total']),
            'recaudo': entero(a['recaudo']),
            'recaudo_evasores': entero(a['recaudo_evasores']),
            'recaudo_total': entero(a['recaudo_total']),
            'tpdm_suma_categoria': entero(a['tpdm_suma_categoria']),
            'cantidad_reportes': len(a['ids']),
            'ids_reporte': sorted(a['ids']),
        })
        return base

    nacional = [salida('nacional', k, {}) for k in sorted(dimens['nacional'])]
    peaje = [salida('peaje', k, {'id_peaje': k[1], 'peaje': nombres_peaje.get(k[1], '')})
             for k in sorted(dimens['peaje'])]
    proyecto = [salida('proyecto', k, {'proyecto': k[1]})
                for k in sorted(dimens['proyecto'])]
    categoria = [salida('categoria', k, {'categoria': k[1]})
                 for k in sorted(dimens['categoria'])]
    return {'nacional': nacional, 'peaje': peaje, 'proyecto': proyecto, 'categoria': categoria}


def verificar_agregados(filas: list[dict], carpeta_oetr: Path) -> dict:
    """Compara los agregados regenerados con los JSON vigentes (contenido)."""
    gen = generar_agregados(filas)
    archivos = {'nacional': 'oetr_mensual_nacional.json', 'peaje': 'oetr_mensual_peaje.json',
                'proyecto': 'oetr_mensual_proyecto.json', 'categoria': 'oetr_mensual_categoria.json'}
    resultado = {}
    for dim, nombre in archivos.items():
        ruta = carpeta_oetr / nombre
        if not ruta.exists():
            resultado[dim] = {'estado': 'NO_PUBLICADO'}
            continue
        vigente = json.loads(ruta.read_text(encoding='utf-8-sig'))
        mismo_contenido = (sorted(map(lambda d: json.dumps(d, sort_keys=True, ensure_ascii=False), vigente))
                           == sorted(map(lambda d: json.dumps(d, sort_keys=True, ensure_ascii=False), gen[dim])))
        mismo_orden = vigente == gen[dim]
        resultado[dim] = {'registros_vigentes': len(vigente), 'registros_regenerados': len(gen[dim]),
                          'contenido_identico': mismo_contenido, 'orden_identico': mismo_orden}
    resultado['todo_identico'] = all(v.get('contenido_identico') for v in resultado.values()
                                     if isinstance(v, dict))
    return resultado


# --------------------------------------------------------------------------
# Escritura
# --------------------------------------------------------------------------
def escribir_csv(ruta: Path, filas: list[dict], campos: list[str]):
    ruta.parent.mkdir(parents=True, exist_ok=True)
    with open(ruta, 'w', encoding='utf-8', newline='') as fh:
        w = csv.DictWriter(fh, fieldnames=campos, extrasaction='ignore', lineterminator='\n')
        w.writeheader()
        for f in filas:
            w.writerow({c: f.get(c, '') for c in campos})


def escribir_json(ruta: Path, datos):
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_text(json.dumps(datos, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def leer_libro(carpeta_oetr: Path) -> list[dict]:
    ruta = carpeta_oetr / 'oetr_historico_versiones.csv'
    if not ruta.exists():
        return []
    with open(ruta, encoding='utf-8-sig', newline='') as fh:
        return list(csv.DictReader(fh))


def anexar_libro(carpeta_oetr: Path, entrada: dict):
    ruta = carpeta_oetr / 'oetr_historico_versiones.csv'
    existe = ruta.exists()
    with open(ruta, 'a' if existe else 'w', encoding='utf-8', newline='') as fh:
        w = csv.DictWriter(fh, fieldnames=CAMPOS_LIBRO, extrasaction='ignore', lineterminator='\n')
        if not existe:
            w.writeheader()
        w.writerow({c: entrada.get(c, '') for c in CAMPOS_LIBRO})


def contraste_encabezado(encabezado: list[dict] | None, informe: list[dict]) -> dict:
    if not encabezado:
        return {'estado': 'SIN_ENCABEZADO', 'detalle': 'El informe no trae hoja de encabezado interpretable.'}
    def buscar(columnas, *fragmentos):
        for col in columnas:
            clave = nombre_clave(col).replace('total', '')
            if all(fr in clave or fr in nombre_clave(col) for fr in fragmentos):
                return col
        return None
    columnas = list(encabezado[0].keys())
    col_id = None
    for col in columnas:
        if ALIAS.get(nombre_clave(col)) == 'IdReporte':
            col_id = col
            break
    col_traf = buscar(columnas, 'trafico', 'total')
    col_rec = buscar(columnas, 'recaudo', 'total')
    if not col_id or not col_traf or not col_rec:
        return {'estado': 'NO_INTERPRETABLE',
                'detalle': f'No se identificaron IdReporte/totales en el encabezado: {columnas}'}
    calculado: dict[str, list[Decimal]] = {}
    for f in informe:
        a = calculado.setdefault(f['IdReporte'], [Decimal(0), Decimal(0)])
        a[0] += Decimal(f['TraficoTotal'] or 0)
        a[1] += Decimal(f['RecaudoTotal'] or 0)
    diferencias = 0
    for fila_enc in encabezado:
        rid = normalizar_numero(fila_enc.get(col_id, ''))
        if rid not in calculado:
            diferencias += 1
            continue
        try:
            tt = Decimal(normalizar_numero(fila_enc.get(col_traf, '')) or 0)
            tr = Decimal(normalizar_numero(fila_enc.get(col_rec, '')) or 0)
        except Exception:
            diferencias += 1
            continue
        if tt != calculado[rid][0] or tr != calculado[rid][1]:
            diferencias += 1
    return {'estado': 'OK' if diferencias == 0 else 'DIFERENCIAS',
            'reportes_encabezado': len(encabezado), 'diferencias': diferencias}


def construir_estado(ruta_hash: str, manifiesto: dict, carpeta_oetr: Path, libro: list[dict]) -> dict:
    ultima = libro[-1] if libro else {}
    return {
        'producto': 'ATLAS ANI AVANZA - Estado OETR vigente',
        'ultimo_informe': {
            'nombre_archivo': manifiesto.get('fuente', ''),
            'sha256': manifiesto.get('sha256_fuente', ''),
            'periodo_corte': manifiesto.get('periodo_final', ''),
            'fecha_recepcion': ultima.get('FechaRecepcion', '') or None,
            'nota_fecha_recepcion': ('' if ultima.get('FechaRecepcion')
                                     else 'No registrada en el manifiesto de la versión base; el motor la registra en cada actualización nueva.'),
        },
        'consolidado': {
            'detalle_csv': 'oetr_detalle_historico.csv',
            'sha256_detalle': ruta_hash,
            'cantidad_registros_detalle': manifiesto.get('cantidad_registros_detalle'),
            'cantidad_reportes': manifiesto.get('cantidad_reportes'),
            'periodo_inicial': manifiesto.get('periodo_inicial', ''),
            'periodo_final': manifiesto.get('periodo_final', ''),
            'cantidad_periodos': manifiesto.get('cantidad_periodos'),
        },
        'conciliacion_ultimo_periodo': manifiesto.get('conciliacion_septiembre_2026')
        if manifiesto.get('periodo_final', '').startswith('2026-09') else manifiesto.get('conciliacion_ultimo_periodo'),
        'libro_versiones': 'oetr_historico_versiones.csv',
        'reglas': {
            'periodo': manifiesto.get('regla_periodo', 'Mes calendario de FechaHasta'),
            'trafico': manifiesto.get('regla_trafico', 'Suma de TraficoTotal'),
            'recaudo': manifiesto.get('regla_recaudo', 'Suma de RecaudoTotal'),
            'acumulacion': 'Cada informe mensual trae el histórico completo: nunca se suman informes entre sí.',
        },
        'nota': manifiesto.get('nota', ''),
    }


# --------------------------------------------------------------------------
# Orquestación
# --------------------------------------------------------------------------
def procesar(ruta_informe: Path, carpeta_oetr: Path, fecha_recepcion: str) -> dict:
    detalle_ruta = carpeta_oetr / 'oetr_detalle_historico.csv'
    historico = leer_detalle_consolidado(detalle_ruta)
    historico = [{c: f.get(c, '') for c in CAMPOS} for f in historico]

    encabezado = None
    if ruta_informe.suffix.lower() == '.csv':
        crudas, meta = leer_csv_detalle(ruta_informe)
    elif ruta_informe.suffix.lower() in ('.xlsx', '.xlsm', '.xls'):
        crudas, encabezado, meta = leer_excel(ruta_informe)
    else:
        raise ErrorEstructura(f'Formato no soportado: {ruta_informe.suffix} (use .xlsx o .csv de detalle)')

    informe: list[dict] = []
    inconsistencias: list[dict] = []
    avisos_fila: list[str] = []
    for nro, cruda in enumerate(crudas, start=2):
        fila, errores, avisos = normalizar_fila(cruda, nro)
        avisos_fila.extend(avisos)
        if errores:
            inconsistencias.append({'fila': fila, 'origen': nro, 'motivo': '; '.join(errores)})
        else:
            informe.append(fila)

    resultado = conciliar(historico, informe)
    resumen = resultado['resumen']
    resumen['registros_recibidos'] = None  # se completa abajo
    sha = sha256_archivo(ruta_informe)
    periodo_corte = max((f['Periodo'] for f in informe), default='')
    periodo_max_consolidado = max((f['Periodo'] for f in historico), default='')
    ids_hist = {f['IdReporte'] for f in historico}
    ids_info = {f['IdReporte'] for f in informe}
    ids_nuevos = sorted(ids_info - ids_hist, key=lambda x: int(x) if x.isdigit() else x)
    firmas_info = collections.Counter(firma(f) for f in informe)
    duplicadas_exactas = sum(v - 1 for v in firmas_info.values() if v > 1)
    contraste = contraste_encabezado(encabezado, informe)

    validaciones = [
        {'regla': 'Estructura del informe (columnas de negocio requeridas)',
         'estado': 'OK', 'detalle': f"Formato {meta.get('formato')}; detalle: {meta.get('hoja_detalle', 'csv')}; "
                                   f"{len(crudas)} filas leídas."},
        {'regla': 'Filas con llave y valores válidos (IdReporte, IdPeaje, categoría, fechas, totales >= 0)',
         'estado': 'OK' if not inconsistencias else 'ERROR',
         'detalle': f"{len(inconsistencias)} filas inconsistentes no conciliables."},
        {'regla': 'Periodo de corte del informe',
         'estado': 'OK' if periodo_corte >= periodo_max_consolidado else 'ADVERTENCIA',
         'detalle': f"Corte del informe {periodo_corte} frente a consolidado hasta {periodo_max_consolidado}."},
        {'regla': 'Duplicados exactos dentro del informe',
         'estado': 'OK' if duplicadas_exactas == 0 else 'ADVERTENCIA',
         'detalle': f"{duplicadas_exactas} filas idénticas repetidas dentro del mismo informe."},
        {'regla': 'Contraste de totales contra hoja de encabezado',
         'estado': 'OK' if contraste['estado'] == 'OK' else 'ADVERTENCIA',
         'detalle': str(contraste)},
        {'regla': 'Consistencias aritméticas por fila (TraficoTotal y RecaudoTotal)',
         'estado': 'OK' if not avisos_fila else 'ADVERTENCIA',
         'detalle': f"{len(avisos_fila)} avisos. Ej.: {avisos_fila[:3]}"},
        {'regla': 'Ausencias en el informe nuevo',
         'estado': 'ADVERTENCIA',
         'detalle': f"{resumen['ausentes_conservados']} registros históricos no están en este informe; "
                    "se conservan en el consolidado (no se eliminan automáticamente)."},
        {'regla': 'Registros ambiguos',
         'estado': 'OK' if not resultado['ambiguos'] else 'ADVERTENCIA',
         'detalle': f"{len(resultado['ambiguos'])} filas del informe sin correspondencia inequívoca; "
                    "quedan pendientes de revisión y no se incorporan."},
    ]
    bloqueante = any(v['estado'] == 'ERROR' for v in validaciones) or not informe
    resumen.update({
        'periodo_corte': periodo_corte,
        'periodo_max_consolidado': periodo_max_consolidado,
        'sha256_archivo': sha,
        'bytes_archivo': ruta_informe.stat().st_size,
        'ids_reporte_nuevos_cantidad': len(ids_nuevos),
        'ids_reporte_nuevos': ids_nuevos[:500],
        'ids_reporte_nuevos_truncado': len(ids_nuevos) > 500,
        'inconsistentes': len(inconsistencias),
        'duplicadas_exactas_en_informe': duplicadas_exactas,
        'contraste_encabezado': contraste,
        'fecha_recepcion': fecha_recepcion,
    })
    resumen['registros_recibidos'] = len(crudas)
    return {
        'historico': historico, 'informe': informe, 'resultado': resultado,
        'inconsistencias': inconsistencias, 'validaciones': validaciones,
        'bloqueante': bloqueante, 'meta': meta, 'sha256': sha,
        'periodo_corte': periodo_corte, 'resumen': resumen,
        'version_informe': f'{periodo_corte}-{sha[:8]}' if periodo_corte else f'sin-periodo-{sha[:8]}',
    }


def aplicar(proc: dict, carpeta_oetr: Path, ruta_informe: Path,
            fecha_recepcion: str, conservar_original: bool,
            confirmar_corte_anterior: bool = False) -> dict:
    if proc['bloqueante']:
        raise ErrorEstructura('Hay validaciones bloqueantes: no se aplica la actualización.')
    resumen = proc['resumen']
    if (resumen['periodo_corte'] < resumen['periodo_max_consolidado']
            and not confirmar_corte_anterior):
        raise ErrorEstructura(
            'El periodo de corte del informe es anterior al consolidado; '
            'revíselo o use --confirmar-corte-anterior.')
    version = proc['version_informe']
    carpeta_version = carpeta_oetr / 'versiones' / version
    if carpeta_version.exists():
        raise ErrorEstructura(f'La versión {version} ya fue aplicada (carpeta existente). '
                              'El proceso es idempotente: no se duplica nada.')
    resultado = proc['resultado']
    historico = proc['historico']
    detalle_ruta = carpeta_oetr / 'oetr_detalle_historico.csv'
    manifiesto_ruta = carpeta_oetr / 'oetr_manifiesto.json'
    manifiesto = json.loads(manifiesto_ruta.read_text(encoding='utf-8-sig')) if manifiesto_ruta.exists() else {}

    ahora = datetime.now(timezone.utc).astimezone().isoformat(timespec='seconds')
    carpeta_version.mkdir(parents=True, exist_ok=True)

    # 1) Respaldo del estado anterior (antes de tocar nada)
    respaldo = {
        'version_nueva': version,
        'fecha_respaldo': ahora,
        'detalle_anterior': {
            'archivo': 'oetr_detalle_historico.csv',
            'sha256': sha256_archivo(detalle_ruta),
            'registros': len(historico),
            'periodo_maximo': resumen['periodo_max_consolidado'],
        },
        'manifiesto_anterior_sha256': sha256_archivo(manifiesto_ruta) if manifiesto_ruta.exists() else None,
        'libro_versiones_hasta': (leer_libro(carpeta_oetr)[-1]['VersionInforme']
                                  if leer_libro(carpeta_oetr) else None),
        'conteos_antes': {'registros': len(historico)},
    }
    escribir_json(carpeta_version / 'respaldo.json', respaldo)
    if manifiesto_ruta.exists():
        shutil.copyfile(manifiesto_ruta, carpeta_version / 'manifiesto_anterior.json')

    # 2) Archivos de la conciliación
    escribir_csv(carpeta_version / 'novedades.csv', resultado['nuevos'], CAMPOS)
    escribir_csv(carpeta_version / 'modificados_antes.csv',
                 [m['antes'] for m in resultado['modificados']], CAMPOS)
    escribir_csv(carpeta_version / 'modificados_despues.csv',
                 [m['despues'] for m in resultado['modificados']], CAMPOS)
    campos_largos = []
    for m in resultado['modificados']:
        for d in m['campos']:
            campos_largos.append({
                'NivelConciliacion': m['nivel'], 'IdReporte': m['despues']['IdReporte'],
                'IdPeaje': m['despues']['IdPeaje'],
                'IdCategoriaTarifa': m['despues']['IdCategoriaTarifa'],
                'FechaDesde': m['despues']['FechaDesde'], 'Campo': d['campo'],
                'ValorAntes': d['antes'], 'ValorDespues': d['despues'],
            })
    escribir_csv(carpeta_version / 'modificados_campos.csv', campos_largos,
                 ['NivelConciliacion', 'IdReporte', 'IdPeaje', 'IdCategoriaTarifa',
                  'FechaDesde', 'Campo', 'ValorAntes', 'ValorDespues'])
    escribir_csv(carpeta_version / 'ausentes.csv', resultado['ausentes'], CAMPOS)
    amb_filas = []
    for a in resultado['ambiguos']:
        fila = dict(a['fila'])
        fila['MotivoAmbiguity'] = a['motivo']
        fila['NivelConciliacion'] = a['nivel']
        fila['CandidatasHistoricas'] = a['candidatas']
        amb_filas.append(fila)
    escribir_csv(carpeta_version / 'ambiguos.csv', amb_filas,
                 CAMPOS + ['MotivoAmbiguity', 'NivelConciliacion', 'CandidatasHistoricas'])
    inc_filas = []
    for inc in proc['inconsistencias']:
        fila = dict(inc['fila'])
        fila['MotivoInconsistencia'] = inc['motivo']
        fila['FilaRecepcion'] = inc['origen']
        inc_filas.append(fila)
    escribir_csv(carpeta_version / 'inconsistencias.csv', inc_filas,
                 CAMPOS + ['MotivoInconsistencia', 'FilaRecepcion'])
    escribir_json(carpeta_version / 'resumen_conciliacion.json', {
        'version_informe': version,
        'archivo': ruta_informe.name,
        'sha256': proc['sha256'],
        'bytes': resumen['bytes_archivo'],
        'fecha_recepcion': fecha_recepcion,
        'fecha_aplicacion': ahora,
        'formato': proc['meta'],
        'resumen': resumen,
        'validaciones': proc['validaciones'],
        'respaldo': 'respaldo.json',
    })

    # 3) Nuevo consolidado vigente: reemplaza modificados, anexa nuevos,
    #    conserva ausentes y deja fuera ambiguos/inconsistentes.
    filas = list(historico)
    for m in resultado['modificados']:
        filas[m['idx_historico']] = {c: m['despues'][c] for c in CAMPOS}
    filas.extend({c: f[c] for c in CAMPOS} for f in resultado['nuevos'])
    escribir_csv(detalle_ruta, filas, CAMPOS)

    # 4) Agregados web regenerados desde el nuevo detalle
    agregados = generar_agregados(filas)
    nombres = {'nacional': 'oetr_mensual_nacional.json', 'peaje': 'oetr_mensual_peaje.json',
               'proyecto': 'oetr_mensual_proyecto.json', 'categoria': 'oetr_mensual_categoria.json'}
    for dim, nombre in nombres.items():
        escribir_json(carpeta_oetr / nombre, agregados[dim])

    # 5) Manifiesto y estado actual
    periodos = sorted({f['Periodo'] for f in filas})
    manifiesto_actualizado = dict(manifiesto)
    manifiesto_actualizado.update({
        'fuente': ruta_informe.name,
        'sha256_fuente': proc['sha256'],
        'periodo_inicial': periodos[0] if periodos else '',
        'periodo_final': periodos[-1] if periodos else '',
        'cantidad_periodos': len(periodos),
        'cantidad_reportes': len({f['IdReporte'] for f in filas}),
        'cantidad_registros_detalle': len(filas),
        'version_informe': version,
        'fecha_ultima_actualizacion': ahora,
        'libro_versiones': 'oetr_historico_versiones.csv',
        'ultima_conciliacion': {
            'version': version, 'periodo_corte': resumen['periodo_corte'],
            'identicos': resumen['identicos'], 'nuevos': resumen['nuevos'],
            'modificados': resumen['modificados'],
            'ausentes_conservados': resumen['ausentes_conservados'],
            'ambiguos': resumen['ambiguos'], 'inconsistentes': resumen['inconsistentes'],
            'contraste_encabezado': resumen['contraste_encabezado'],
            'carpeta_version': f'versiones/{version}',
        },
    })
    escribir_json(manifiesto_ruta, manifiesto_actualizado)

    # 6) Libro de versiones (append-only) y estado actual
    resultado_validaciones = ('BLOQUEANTE' if proc['bloqueante'] else
                              'APLICADA_CON_OBSERVACIONES' if any(v['estado'] != 'OK' for v in proc['validaciones'])
                              else 'APLICADA')
    anexar_libro(carpeta_oetr, {
        'VersionInforme': version, 'ArchivoNombre': ruta_informe.name,
        'Sha256Archivo': proc['sha256'], 'BytesArchivo': resumen['bytes_archivo'],
        'FechaRecepcion': fecha_recepcion, 'PeriodoCorte': resumen['periodo_corte'],
        'Estado': 'APLICADO', 'RegistrosRecibidos': resumen['registros_recibidos'],
        'RegistrosIdenticos': resumen['identicos'], 'RegistrosNuevos': resumen['nuevos'],
        'RegistrosModificados': resumen['modificados'],
        'RegistrosAusentes': resumen['ausentes_conservados'],
        'RegistrosAmbiguos': resumen['ambiguos'],
        'RegistrosInconsistentes': resumen['inconsistentes'],
        'ResultadoValidaciones': resultado_validaciones,
        'FechaAplicacion': ahora, 'CarpetaVersion': f'versiones/{version}',
        'Nota': 'Ambiguos e inconsistentes quedan fuera del consolidado y pendientes de revisión.' if (resumen['ambiguos'] or resumen['inconsistentes']) else '',
    })
    libro = leer_libro(carpeta_oetr)
    escribir_json(carpeta_oetr / 'oetr_estado_actual.json',
                  construir_estado(sha256_archivo(detalle_ruta), manifiesto_actualizado, carpeta_oetr, libro))

    # 7) Evidencia del archivo original recibido
    if conservar_original:
        recibidos = carpeta_oetr / 'recibidos'
        recibidos.mkdir(parents=True, exist_ok=True)
        destino = recibidos / f'{version}_{ruta_informe.name}'
        if not destino.exists():
            shutil.copyfile(ruta_informe, destino)

    verificacion = verificar_agregados(filas, carpeta_oetr)
    return {'version': version, 'carpeta_version': str(carpeta_version),
            'registros_consolidado': len(filas), 'verificacion_agregados': verificacion,
            'respaldo': respaldo}


def reconstruir(carpeta_oetr: Path, version_objetivo: str, ruta_salida: Path) -> dict:
    """Reconstruye el detalle vigente tal como estaba en ``version_objetivo``."""
    libro = leer_libro(carpeta_oetr)
    versiones = [e['VersionInforme'] for e in libro if e.get('Estado') == 'APLICADO']
    if version_objetivo not in [e['VersionInforme'] for e in libro]:
        raise ErrorEstructura(f'Versión no registrada en el libro: {version_objetivo}')
    idx = [e['VersionInforme'] for e in libro].index(version_objetivo)
    posteriores = [e for e in libro[idx + 1:] if e.get('Estado') == 'APLICADO']
    detalle_ruta = carpeta_oetr / 'oetr_detalle_historico.csv'
    filas = [{c: f.get(c, '') for c in CAMPOS} for f in leer_detalle_consolidado(detalle_ruta)]

    def retirar(filas_actuales, buscada):
        sig = firma(buscada)
        for i, f in enumerate(filas_actuales):
            if firma(f) == sig:
                del filas_actuales[i]
                return True
        return False

    for entrada in reversed(posteriores):
        carpeta_version = carpeta_oetr / entrada.get('CarpetaVersion', f"versiones/{entrada['VersionInforme']}")
        ruta_nov = carpeta_version / 'novedades.csv'
        if ruta_nov.exists():
            for fila in leer_detalle_consolidado(ruta_nov):
                retirar(filas, {c: fila.get(c, '') for c in CAMPOS})
        ruta_antes = carpeta_version / 'modificados_antes.csv'
        ruta_despues = carpeta_version / 'modificados_despues.csv'
        if ruta_antes.exists() and ruta_despues.exists():
            antes = leer_detalle_consolidado(ruta_antes)
            despues = leer_detalle_consolidado(ruta_despues)
            for f_antes, f_despues in zip(antes, despues):
                sig = firma({c: f_despues.get(c, '') for c in CAMPOS})
                for i, f in enumerate(filas):
                    if firma(f) == sig:
                        filas[i] = {c: f_antes.get(c, '') for c in CAMPOS}
                        break
    escribir_csv(ruta_salida, filas, CAMPOS)
    return {'version_objetivo': version_objetivo, 'versiones_revertidas': len(posteriores),
            'registros': len(filas), 'salida': str(ruta_salida)}


# --------------------------------------------------------------------------
def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Motor de actualización mensual OETR (ATLAS ANI AVANZA)')
    sub = parser.add_subparsers(dest='comando', required=True)

    p_con = sub.add_parser('conciliar', help='Concilia sin modificar el consolidado (dry-run)')
    p_con.add_argument('--informe', required=True, help='Excel mensual acumulado (.xlsx) o CSV de detalle')
    p_con.add_argument('--fecha-recepcion', default=None)
    p_con.add_argument('--oetr-dir', default=None)

    p_app = sub.add_parser('aplicar', help='Valida, respalda y aplica la actualización')
    p_app.add_argument('--informe', required=True)
    p_app.add_argument('--fecha-recepcion', default=None)
    p_app.add_argument('--oetr-dir', default=None)
    p_app.add_argument('--no-conservar-original', action='store_true',
                       help='No copiar el archivo original a recibidos/')
    p_app.add_argument('--confirmar-corte-anterior', action='store_true')

    p_ver = sub.add_parser('verificar', help='Regenera agregados desde el detalle y los compara con los JSON vigentes')
    p_ver.add_argument('--oetr-dir', default=None)

    p_rec = sub.add_parser('reconstruir', help='Reconstruye el detalle de una versión anterior')
    p_rec.add_argument('--version', required=True)
    p_rec.add_argument('--salida', required=True)
    p_rec.add_argument('--oetr-dir', default=None)

    args = parser.parse_args(argv)
    carpeta_oetr = Path(getattr(args, 'oetr_dir', None) or parser.parse_args(argv).oetr_dir
                        if False else (getattr(args, 'oetr_dir', None) or 'public/datos/oetr'))
    # La carpeta puede venir en el parser global o en el subcomando.
    if getattr(args, 'oetr_dir', None):
        carpeta_oetr = Path(args.oetr_dir)

    if args.comando == 'verificar':
        filas = [{c: f.get(c, '') for c in CAMPOS}
                 for f in leer_detalle_consolidado(carpeta_oetr / 'oetr_detalle_historico.csv')]
        verif = verificar_agregados(filas, carpeta_oetr)
        print(json.dumps(verif, ensure_ascii=False, indent=2))
        return 0 if verif.get('todo_identico') else 3

    if args.comando == 'reconstruir':
        salida = reconstruir(carpeta_oetr, args.version, Path(args.salida))
        print(json.dumps(salida, ensure_ascii=False, indent=2))
        return 0

    fecha_recepcion = args.fecha_recepcion or datetime.now(timezone.utc).astimezone().isoformat(timespec='seconds')
    ruta_informe = Path(args.informe)
    if not ruta_informe.exists():
        print(f'No existe el informe: {ruta_informe}', file=sys.stderr)
        return 2
    try:
        proc = procesar(ruta_informe, carpeta_oetr, fecha_recepcion)
    except ErrorEstructura as exc:
        print(f'ERROR DE ESTRUCTURA: {exc}', file=sys.stderr)
        return 2

    print(json.dumps({'version_informe': proc['version_informe'], 'resumen': proc['resumen'],
                      'validaciones': proc['validaciones'], 'bloqueante': proc['bloqueante']},
                     ensure_ascii=False, indent=2))

    if args.comando == 'conciliar':
        print('\nDRY-RUN: no se modificó el consolidado. Use «aplicar» para incorporar los cambios.',
              file=sys.stderr)
        return 2 if proc['bloqueante'] else 0

    # aplicar
    try:
        salida = aplicar(proc, carpeta_oetr, ruta_informe, fecha_recepcion,
                         conservar_original=not args.no_conservar_original,
                         confirmar_corte_anterior=args.confirmar_corte_anterior)
    except ErrorEstructura as exc:
        print(f'NO APLICADO: {exc}', file=sys.stderr)
        return 2
    print(json.dumps(salida, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
