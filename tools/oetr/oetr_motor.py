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
import io
import json
import os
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
# Utilidades de promoción controlada, libro de versiones y paquetes
# --------------------------------------------------------------------------
ARCHIVOS_PUBLICADOS = [
    'oetr_mensual_nacional.json',
    'oetr_mensual_peaje.json',
    'oetr_mensual_proyecto.json',
    'oetr_mensual_categoria.json',
    'oetr_manifiesto.json',
    'oetr_detalle_historico.csv',
    'oetr_historico_versiones.csv',
    'oetr_estado_actual.json',
]
NOMBRES_AGREGADOS = {
    'nacional': 'oetr_mensual_nacional.json',
    'peaje': 'oetr_mensual_peaje.json',
    'proyecto': 'oetr_mensual_proyecto.json',
    'categoria': 'oetr_mensual_categoria.json',
}


def _fsync_ruta(ruta: Path):
    try:
        with open(ruta, 'r+b') as fh:
            fh.flush()
            os.fsync(fh.fileno())
    except OSError:
        pass


def _linea_libro(entrada: dict) -> str:
    salida = io.StringIO()
    w = csv.DictWriter(salida, fieldnames=CAMPOS_LIBRO, extrasaction='ignore',
                       lineterminator='\n')
    w.writerow({c: entrada.get(c, '') for c in CAMPOS_LIBRO})
    return salida.getvalue()


def _texto_libro_con_entrada(carpeta_oetr: Path, entrada: dict) -> str:
    ruta = carpeta_oetr / 'oetr_historico_versiones.csv'
    if ruta.exists():
        actual = ruta.read_text(encoding='utf-8-sig')
        if actual and not actual.endswith('\n'):
            actual += '\n'
    else:
        actual = ','.join(CAMPOS_LIBRO) + '\n'
    return actual + _linea_libro(entrada)


def verificar_libro(carpeta_oetr: Path) -> dict:
    libro = leer_libro(carpeta_oetr)
    versiones = [e.get('VersionInforme', '') for e in libro]
    dup_versiones = sorted(v for v, c in collections.Counter(versiones).items() if c > 1)
    shas_aplicados = [e.get('Sha256Archivo', '') for e in libro
                      if e.get('Estado') == 'APLICADO' and e.get('Sha256Archivo')]
    dup_shas = sorted(s for s, c in collections.Counter(shas_aplicados).items() if c > 1)
    sin_carpeta = []
    for e in libro:
        if e.get('Estado') != 'APLICADO':
            continue
        carpeta_rel = e.get('CarpetaVersion', '')
        if not carpeta_rel or not (carpeta_oetr / carpeta_rel).exists():
            sin_carpeta.append(e.get('VersionInforme', ''))
    errores = []
    if dup_versiones:
        errores.append(f'Versiones duplicadas en el libro: {dup_versiones}')
    if dup_shas:
        errores.append(f'SHA-256 aplicados duplicados en el libro: {dup_shas}')
    if sin_carpeta:
        errores.append(f'Versiones APLICADO sin carpeta de evidencia: {sin_carpeta}')
    manifiesto_ruta = carpeta_oetr / 'oetr_manifiesto.json'
    estado_ruta = carpeta_oetr / 'oetr_estado_actual.json'
    detalle_ruta = carpeta_oetr / 'oetr_detalle_historico.csv'
    if manifiesto_ruta.exists() and estado_ruta.exists():
        try:
            manifiesto = json.loads(manifiesto_ruta.read_text(encoding='utf-8-sig'))
            estado = json.loads(estado_ruta.read_text(encoding='utf-8-sig'))
            if estado.get('ultimo_informe', {}).get('sha256') != manifiesto.get('sha256_fuente'):
                errores.append('El estado actual no coincide con el manifiesto (SHA-256 del informe).')
            if estado.get('consolidado', {}).get('periodo_final') != manifiesto.get('periodo_final'):
                errores.append('El estado actual no coincide con el manifiesto (periodo final).')
            if detalle_ruta.exists() and estado.get('consolidado', {}).get('sha256_detalle'):
                if estado['consolidado']['sha256_detalle'] != sha256_archivo(detalle_ruta):
                    errores.append('El estado actual no coincide con el detalle publicado (SHA-256).')
        except (ValueError, OSError) as exc:
            errores.append(f'No se pudieron contrastar manifiesto/estado: {exc}')
    return {
        'registros_libro': len(libro),
        'versiones_duplicadas': dup_versiones,
        'sha_aplicados_duplicados': dup_shas,
        'aplicados_sin_carpeta': sin_carpeta,
        'errores': errores,
        'todo_ok': not errores,
    }


def _construir_salida(proc: dict, manifiesto: dict, libro_previo: list[dict],
                      ruta_informe: Path, fecha_recepcion: str,
                      fecha_aplicacion: str, sha_detalle: str) -> dict:
    resultado = proc['resultado']
    resumen = proc['resumen']
    historico = proc['historico']
    filas = list(historico)
    for m in resultado['modificados']:
        filas[m['idx_historico']] = {c: m['despues'][c] for c in CAMPOS}
    filas.extend({c: f[c] for c in CAMPOS} for f in resultado['nuevos'])
    agregados = generar_agregados(filas)
    periodos = sorted({f['Periodo'] for f in filas})
    version = proc['version_informe']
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
        'fecha_ultima_actualizacion': fecha_aplicacion,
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
    resultado_validaciones = ('APLICADA_CON_OBSERVACIONES'
                              if any(v['estado'] != 'OK' for v in proc['validaciones'])
                              else 'APLICADA')
    entrada_libro = {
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
        'FechaAplicacion': fecha_aplicacion, 'CarpetaVersion': f'versiones/{version}',
        'Nota': ('Ambiguos e inconsistentes quedan fuera del consolidado y '
                 'pendientes de revisión; ausentes conservados en el histórico.')
        if (resumen['ambiguos'] or resumen['inconsistentes']) else '',
    }
    estado = construir_estado(
        sha_detalle, manifiesto_actualizado,
        Path('.'), libro_previo + [entrada_libro])
    return {
        'filas': filas,
        'agregados': agregados,
        'manifiesto_actualizado': manifiesto_actualizado,
        'entrada_libro': entrada_libro,
        'estado': estado,
    }


def _escribir_evidencia(carpeta_destino: Path, proc: dict):
    resultado = proc['resultado']
    escribir_csv(carpeta_destino / 'novedades.csv', resultado['nuevos'], CAMPOS)
    escribir_csv(carpeta_destino / 'modificados_antes.csv',
                 [m['antes'] for m in resultado['modificados']], CAMPOS)
    escribir_csv(carpeta_destino / 'modificados_despues.csv',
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
    escribir_csv(carpeta_destino / 'modificados_campos.csv', campos_largos,
                 ['NivelConciliacion', 'IdReporte', 'IdPeaje', 'IdCategoriaTarifa',
                  'FechaDesde', 'Campo', 'ValorAntes', 'ValorDespues'])
    escribir_csv(carpeta_destino / 'ausentes.csv', resultado['ausentes'], CAMPOS)
    amb_filas = []
    for a in resultado['ambiguos']:
        fila = dict(a['fila'])
        fila['MotivoAmbiguity'] = a['motivo']
        fila['NivelConciliacion'] = a['nivel']
        fila['CandidatasHistoricas'] = a['candidatas']
        amb_filas.append(fila)
    escribir_csv(carpeta_destino / 'ambiguos.csv', amb_filas,
                 CAMPOS + ['MotivoAmbiguity', 'NivelConciliacion', 'CandidatasHistoricas'])
    inc_filas = []
    for inc in proc['inconsistencias']:
        fila = dict(inc['fila'])
        fila['MotivoInconsistencia'] = inc['motivo']
        fila['FilaRecepcion'] = inc['origen']
        inc_filas.append(fila)
    escribir_csv(carpeta_destino / 'inconsistencias.csv', inc_filas,
                 CAMPOS + ['MotivoInconsistencia', 'FilaRecepcion'])


def _texto_promocion_md(version: str, sha_archivo: str, periodo_corte: str) -> str:
    return (
        '# Promoción controlada de la versión OETR ' + version + '\n\n'
        'Este paquete fue **preparado**, no publicado. La publicación institucional '
        'requiere un paso explícito del operador:\n\n'
        '1. Archive el Excel original del informe (SHA-256 `' + sha_archivo + '`, '
        'corte `' + periodo_corte + '`) como evidencia de recepción.\n'
        '2. Verifique el paquete: `python3 tools/oetr/oetr_motor.py verificar-paquete '
        '--paquete <esta_carpeta>` debe terminar con `"ok": true`.\n'
        '3. **Promoción recomendada:** ejecute en el repositorio/correspondencia '
        'institucional `python3 tools/oetr/oetr_motor.py aplicar --informe <Excel original>`; '
        'el motor vuelve a conciliar, hace respaldo y promueve atómicamente, o revierte '
        'si algo falla.\n'
        '4. **Promoción por copia de archivos (alternativa):** respalde primero los '
        'archivos publicados actuales, copie los archivos de este paquete a '
        '`public/datos/oetr/` y vuelva a ejecutar `verificar-paquete` sobre la carpeta '
        'publicada; luego versione en Git y publique la app en Fabric.\n'
        '5. Reconstruir versiones anteriores: `python3 tools/oetr/oetr_motor.py '
        'reconstruir --version <versión> --salida <ruta>.csv`.\n\n'
        'La aplicación publicada en Fabric (iframe) **no escribe** estos archivos: '
        'lee la versión institucional ya promovida.\n'
    )


def _comprobar_puertas_aplicacion(proc: dict, carpeta_oetr: Path,
                                  confirmar_corte_anterior: bool,
                                  ruta_informe: Path | None = None,
                                  conservar_original: bool = False) -> dict:
    if proc['bloqueante']:
        raise ErrorEstructura('Hay validaciones bloqueantes: no se aplica la actualización.')
    resumen = proc['resumen']
    if (resumen['periodo_corte'] < resumen['periodo_max_consolidado']
            and not confirmar_corte_anterior):
        raise ErrorEstructura(
            'El periodo de corte del informe es anterior al consolidado; '
            'revíselo o use --confirmar-corte-anterior.')
    version = proc['version_informe']
    libro_previo = leer_libro(carpeta_oetr)
    if any(e.get('VersionInforme') == version for e in libro_previo):
        raise ErrorEstructura(
            f'La versión {version} ya está registrada en el libro histórico. '
            'Reprocesarla no duplica registros ni entradas (idempotencia).')
    if any(e.get('Sha256Archivo') == proc['sha256'] and e.get('Estado') == 'APLICADO'
           for e in libro_previo):
        raise ErrorEstructura(
            'Este mismo archivo (SHA-256) ya fue aplicado; no se duplica la versión.')
    if (carpeta_oetr / 'versiones' / version).exists():
        raise ErrorEstructura(
            f'La versión {version} ya tiene carpeta de evidencia. '
            'El proceso es idempotente: no se duplica nada.')
    if ruta_informe is not None and conservar_original:
        destino = (carpeta_oetr / 'recibidos'
                   / f'{version}_{ruta_informe.name}')
        if destino.exists() and sha256_archivo(destino) != proc['sha256']:
            raise ErrorEstructura(
                f'Ya existe evidencia distinta para {destino.name}; no se sobrescribe.')
    return {'version': version, 'libro_previo': libro_previo}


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
            confirmar_corte_anterior: bool = False,
            _fallar_en_promocion: int | None = None) -> dict:
    # Promoción transaccional sobre el sistema de archivos institucional:
    # 1) se prepara TODO en staging y se verifica; 2) se respalda lo publicado;
    # 3) se promueve con reemplazos atómicos por archivo; 4) si algo falla, se
    # revierte desde el respaldo y no se registra la versión en el libro.
    puertas = _comprobar_puertas_aplicacion(
        proc, carpeta_oetr, confirmar_corte_anterior,
        ruta_informe=ruta_informe, conservar_original=conservar_original)
    version = puertas['version']
    libro_previo = puertas['libro_previo']
    resultado = proc['resultado']
    resumen = proc['resumen']
    manifiesto_ruta = carpeta_oetr / 'oetr_manifiesto.json'
    manifiesto = json.loads(manifiesto_ruta.read_text(encoding='utf-8-sig')) if manifiesto_ruta.exists() else {}

    ahora = datetime.now(timezone.utc).astimezone().isoformat(timespec='seconds')
    carpeta_version = carpeta_oetr / 'versiones' / version
    staging = carpeta_oetr / '.staging' / version
    destino_original = (carpeta_oetr / 'recibidos'
                        / f'{version}_{ruta_informe.name}')
    original_ya_presente = destino_original.exists()

    promovidos: list[str] = []
    original_creado = False
    carpeta_creada = False
    try:
        # --- Preparación en staging (no toca lo publicado) ---
        if staging.exists():
            shutil.rmtree(staging)
        staging.mkdir(parents=True)
        evidencia_stage = staging / 'evidencia'
        evidencia_stage.mkdir()
        _escribir_evidencia(evidencia_stage, proc)

        # Detalle primero en staging para conocer su huella real; el estado
        # se construye con esa huella. El resto de la salida no depende de ella.
        salida = _construir_salida(proc, manifiesto, libro_previo,
                                   ruta_informe, fecha_recepcion, ahora,
                                   sha_detalle='')
        escribir_csv(staging / 'oetr_detalle_historico.csv',
                     salida['filas'], CAMPOS)
        _fsync_ruta(staging / 'oetr_detalle_historico.csv')
        sha_detalle = sha256_archivo(staging / 'oetr_detalle_historico.csv')
        salida['estado'] = construir_estado(
            sha_detalle, salida['manifiesto_actualizado'], carpeta_oetr,
            libro_previo + [salida['entrada_libro']])
        for dim, nombre in NOMBRES_AGREGADOS.items():
            escribir_json(staging / nombre, salida['agregados'][dim])
            _fsync_ruta(staging / nombre)
        escribir_json(staging / 'oetr_manifiesto.json', salida['manifiesto_actualizado'])
        _fsync_ruta(staging / 'oetr_manifiesto.json')
        escribir_json(staging / 'oetr_estado_actual.json', salida['estado'])
        _fsync_ruta(staging / 'oetr_estado_actual.json')
        (staging / 'oetr_historico_versiones.csv').write_text(
            _texto_libro_con_entrada(carpeta_oetr, salida['entrada_libro']),
            encoding='utf-8')
        _fsync_ruta(staging / 'oetr_historico_versiones.csv')
        if conservar_original:
            shutil.copyfile(ruta_informe, staging / f'original__{ruta_informe.name}')

        # Verificación del staging ANTES de promover: el detalle staged debe
        # regenerar exactamente los agregados staged.
        filas_stage = [{c: f.get(c, '') for c in CAMPOS}
                       for f in leer_detalle_consolidado(
                           staging / 'oetr_detalle_historico.csv')]
        gen_stage = generar_agregados(filas_stage)
        for dim, nombre in NOMBRES_AGREGADOS.items():
            staged_json = json.loads((staging / nombre).read_text(encoding='utf-8-sig'))
            if staged_json != gen_stage[dim]:
                raise ErrorEstructura(
                    f'La verificación previa a la promoción falló para {nombre}.')

        # --- Respaldo de lo publicado dentro de la carpeta de versión ---
        carpeta_version.mkdir(parents=True)
        carpeta_creada = True
        respaldo_dir = carpeta_version / 'respaldo'
        respaldo_dir.mkdir()
        respaldo_info = []
        for nombre in ARCHIVOS_PUBLICADOS:
            origen = carpeta_oetr / nombre
            if origen.exists():
                shutil.copyfile(origen, respaldo_dir / nombre)
                respaldo_info.append({
                    'archivo': nombre, 'existia': True,
                    'sha256': sha256_archivo(origen),
                    'bytes': origen.stat().st_size,
                })
            else:
                respaldo_info.append({'archivo': nombre, 'existia': False})
        shutil.copytree(evidencia_stage, carpeta_version, dirs_exist_ok=True)
        respaldo = {
            'version_nueva': version,
            'fecha_respaldo': ahora,
            'promocion': 'transaccional con reversión desde esta carpeta',
            'archivos_respaldados': respaldo_info,
            'conteos_antes': {'registros': len(proc['historico'])},
            'libro_versiones_hasta': (libro_previo[-1]['VersionInforme']
                                      if libro_previo else None),
        }
        escribir_json(carpeta_version / 'respaldo.json', respaldo)
        escribir_json(carpeta_version / 'resumen_conciliacion.json', {
            'version_informe': version,
            'archivo': ruta_informe.name,
            'sha256': proc['sha256'],
            'bytes': resumen['bytes_archivo'],
            'fecha_recepcion': fecha_recepcion,
            'fecha_aplicacion': ahora,
            'estado_aplicacion': 'EN_PROMOCION',
            'formato': proc['meta'],
            'resumen': resumen,
            'validaciones': proc['validaciones'],
            'respaldo': 'respaldo.json',
            'promocion': {
                'mecanismo': 'staging + os.replace por archivo + reversión desde respaldo/',
                'archivos_publicados': ARCHIVOS_PUBLICADOS,
            },
        })

        # --- Promoción atómica por archivo (estado actual al final) ---
        for indice, nombre in enumerate(ARCHIVOS_PUBLICADOS, start=1):
            if _fallar_en_promocion is not None and indice == _fallar_en_promocion:
                raise OSError(
                    f'Fallo simulado de escritura al promover {nombre} '
                    f'(archivo {indice} de {len(ARCHIVOS_PUBLICADOS)})')
            os.replace(staging / nombre, carpeta_oetr / nombre)
            promovidos.append(nombre)
        if conservar_original and not original_ya_presente:
            destino_original.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(staging / f'original__{ruta_informe.name}',
                            destino_original)
            original_creado = True

        # --- Verificación posterior sobre lo publicado ---
        verificacion = verificar_agregados(salida['filas'], carpeta_oetr)
        if not verificacion.get('todo_identico'):
            raise ErrorEstructura(
                'La verificación posterior a la promoción detectó diferencias '
                'entre el detalle y los agregados publicados.')
        verif_libro = verificar_libro(carpeta_oetr)
        if not verif_libro['todo_ok']:
            raise ErrorEstructura(
                f"El libro de versiones quedó inconsistente: {verif_libro['errores']}")
        resumen_final = json.loads(
            (carpeta_version / 'resumen_conciliacion.json').read_text(encoding='utf-8-sig'))
        resumen_final['estado_aplicacion'] = 'APLICADO'
        resumen_final['verificacion_agregados'] = verificacion
        resumen_final['verificacion_libro'] = verif_libro
        escribir_json(carpeta_version / 'resumen_conciliacion.json', resumen_final)
    except Exception as exc:
        # --- Reversión completa desde el respaldo ---
        errores_rb: list[str] = []
        if carpeta_creada:
            for nombre in ARCHIVOS_PUBLICADOS:
                respaldo_archivo = carpeta_version / 'respaldo' / nombre
                destino = carpeta_oetr / nombre
                try:
                    if respaldo_archivo.exists():
                        os.replace(respaldo_archivo, destino)
                    elif nombre in promovidos and destino.exists():
                        destino.unlink()
                except OSError as exc_rb:
                    errores_rb.append(f'{nombre}: {exc_rb}')
            if original_creado and destino_original.exists():
                try:
                    destino_original.unlink()
                except OSError as exc_rb:
                    errores_rb.append(f'original recibido: {exc_rb}')
        shutil.rmtree(staging, ignore_errors=True)
        if errores_rb:
            raise ErrorEstructura(
                f'Falló la promoción ({exc}) y la reversión tuvo errores '
                f'({errores_rb}). El respaldo recuperable quedó en '
                f'{carpeta_version}/respaldo; no se registró la versión en el libro.'
            ) from exc
        if carpeta_creada:
            shutil.rmtree(carpeta_version, ignore_errors=True)
        raise ErrorEstructura(
            f'Falló la promoción ({exc}); se restauraron los archivos publicados '
            'desde el respaldo, no se creó carpeta de versión y el libro histórico '
            'no registró la actualización. Puede reintentar.'
        ) from exc

    shutil.rmtree(staging, ignore_errors=True)
    try:
        (carpeta_oetr / '.staging').rmdir()
    except OSError:
        pass
    return {
        'version': version,
        'carpeta_version': str(carpeta_version),
        'registros_consolidado': len(salida['filas']),
        'verificacion_agregados': verificacion,
        'verificacion_libro': verif_libro,
        'promocion': 'transaccional: staging verificado + os.replace por archivo',
        'archivos_promovidos': promovidos,
        'respaldo': respaldo,
    }


def exportar(proc: dict, carpeta_oetr: Path, ruta_informe: Path,
             fecha_recepcion: str, carpeta_salida: Path,
             confirmar_corte_anterior: bool = False) -> dict:
    # Prepara un paquete de promoción completo SIN publicar nada: sirve para
    # inspeccionar en Fabric/navegador y promover luego de forma controlada
    # (copia de archivos verificada o reaplicación con el CLI).
    puertas = _comprobar_puertas_aplicacion(
        proc, carpeta_oetr, confirmar_corte_anterior)
    version = puertas['version']
    libro_previo = puertas['libro_previo']
    resumen = proc['resumen']
    manifiesto_ruta = carpeta_oetr / 'oetr_manifiesto.json'
    manifiesto = json.loads(manifiesto_ruta.read_text(encoding='utf-8-sig')) if manifiesto_ruta.exists() else {}
    ahora = datetime.now(timezone.utc).astimezone().isoformat(timespec='seconds')

    carpeta_salida.mkdir(parents=True, exist_ok=True)
    salida = _construir_salida(proc, manifiesto, libro_previo, ruta_informe,
                               fecha_recepcion, ahora, sha_detalle='')
    escribir_csv(carpeta_salida / 'oetr_detalle_historico.csv',
                 salida['filas'], CAMPOS)
    sha_detalle = sha256_archivo(carpeta_salida / 'oetr_detalle_historico.csv')
    salida['estado'] = construir_estado(
        sha_detalle, salida['manifiesto_actualizado'], carpeta_oetr,
        libro_previo + [salida['entrada_libro']])
    for dim, nombre in NOMBRES_AGREGADOS.items():
        escribir_json(carpeta_salida / nombre, salida['agregados'][dim])
    escribir_json(carpeta_salida / 'oetr_manifiesto.json',
                  salida['manifiesto_actualizado'])
    escribir_json(carpeta_salida / 'oetr_estado_actual.json', salida['estado'])
    (carpeta_salida / 'oetr_historico_versiones.csv').write_text(
        _texto_libro_con_entrada(carpeta_oetr, salida['entrada_libro']),
        encoding='utf-8')
    _escribir_evidencia(carpeta_salida, proc)
    escribir_json(carpeta_salida / 'resumen_conciliacion.json', {
        'version_informe': version,
        'archivo': ruta_informe.name,
        'sha256': proc['sha256'],
        'bytes': resumen['bytes_archivo'],
        'fecha_recepcion': fecha_recepcion,
        'fecha_preparacion': ahora,
        'estado_aplicacion': 'PAQUETE_PREPARADO_NO_PUBLICADO',
        'formato': proc['meta'],
        'resumen': resumen,
        'validaciones': proc['validaciones'],
    })
    (carpeta_salida / 'PROMOCION.md').write_text(
        _texto_promocion_md(version, proc['sha256'], resumen['periodo_corte']),
        encoding='utf-8')
    entradas = []
    for ruta in sorted(carpeta_salida.iterdir()):
        if ruta.is_file() and ruta.name != 'paquete_manifest.json':
            entradas.append({
                'archivo': ruta.name,
                'sha256': sha256_archivo(ruta),
                'bytes': ruta.stat().st_size,
            })
    escribir_json(carpeta_salida / 'paquete_manifest.json', {
        'producto': 'ATLAS ANI AVANZA - Paquete de promoción OETR (no publicado)',
        'version_informe': version,
        'sha256_archivo': proc['sha256'],
        'periodo_corte': resumen['periodo_corte'],
        'fecha_preparacion': ahora,
        'archivos': entradas,
        'nota': ('Verifique con: python3 tools/oetr/oetr_motor.py '
                 'verificar-paquete --paquete <carpeta>'),
    })
    return {
        'version': version,
        'carpeta_salida': str(carpeta_salida),
        'registros_consolidado': len(salida['filas']),
        'archivos': entradas,
        'estado_aplicacion': 'PAQUETE_PREPARADO_NO_PUBLICADO',
    }


def verificar_paquete(carpeta: Path) -> dict:
    errores: list[str] = []
    manifiesto_paquete_ruta = carpeta / 'paquete_manifest.json'
    if not manifiesto_paquete_ruta.exists():
        return {'ok': False, 'errores': ['Falta paquete_manifest.json en la carpeta.'],
                'archivos_verificados': 0, 'version_informe': None}
    try:
        manifiesto_paquete = json.loads(
            manifiesto_paquete_ruta.read_text(encoding='utf-8-sig'))
    except ValueError as exc:
        return {'ok': False, 'errores': [f'paquete_manifest.json ilegible: {exc}'],
                'archivos_verificados': 0, 'version_informe': None}
    entradas = manifiesto_paquete.get('archivos', [])
    version = manifiesto_paquete.get('version_informe', '')
    for entrada in entradas:
        ruta = carpeta / entrada.get('archivo', '')
        if not ruta.exists():
            errores.append(f"Falta el archivo del paquete {entrada.get('archivo')}")
            continue
        if sha256_archivo(ruta) != entrada.get('sha256'):
            errores.append(f"SHA-256 no coincide en {entrada.get('archivo')}")
        if ruta.stat().st_size != entrada.get('bytes'):
            errores.append(f"Tamaño no coincide en {entrada.get('archivo')}")
    # El detalle del paquete debe regenerar exactamente sus agregados.
    detalle_ruta = carpeta / 'oetr_detalle_historico.csv'
    if detalle_ruta.exists():
        try:
            filas = [{c: f.get(c, '') for c in CAMPOS}
                     for f in leer_detalle_consolidado(detalle_ruta)]
            gen = generar_agregados(filas)
            for dim, nombre in NOMBRES_AGREGADOS.items():
                ruta_json = carpeta / nombre
                if not ruta_json.exists():
                    errores.append(f'Falta el agregado {nombre}')
                elif json.loads(ruta_json.read_text(encoding='utf-8-sig')) != gen[dim]:
                    errores.append(f'El agregado {nombre} no coincide con el detalle del paquete.')
        except (ValueError, OSError) as exc:
            errores.append(f'No se pudo regenerar desde el detalle del paquete: {exc}')
    # Libro sin duplicados y con la versión del paquete exactamente una vez aplicada.
    libro = leer_libro(carpeta)
    versiones_libro = [e.get('VersionInforme', '') for e in libro]
    if len(versiones_libro) != len(set(versiones_libro)):
        errores.append('El libro del paquete contiene versiones duplicadas.')
    coincidencias = [e for e in libro
                     if e.get('VersionInforme') == version and e.get('Estado') == 'APLICADO']
    if len(coincidencias) != 1:
        errores.append(
            f'La versión {version} debe aparecer una sola vez como APLICADO en '
            f'el libro del paquete (aparece {len(coincidencias)}).')
    # Consistencia manifiesto/estado/detalle.
    try:
        manifiesto = json.loads((carpeta / 'oetr_manifiesto.json').read_text(encoding='utf-8-sig'))
        estado = json.loads((carpeta / 'oetr_estado_actual.json').read_text(encoding='utf-8-sig'))
        if manifiesto.get('version_informe') != version:
            errores.append('El manifiesto no corresponde a la versión del paquete.')
        if estado.get('ultimo_informe', {}).get('sha256') != manifiesto.get('sha256_fuente'):
            errores.append('El estado no coincide con el manifiesto (SHA-256 del informe).')
        if detalle_ruta.exists() and estado.get('consolidado', {}).get('sha256_detalle') != sha256_archivo(detalle_ruta):
            errores.append('El estado no coincide con el detalle del paquete (SHA-256).')
    except (ValueError, OSError, AttributeError) as exc:
        errores.append(f'No se pudieron contrastar manifiesto/estado del paquete: {exc}')
    return {
        'ok': not errores,
        'errores': errores,
        'archivos_verificados': len(entradas),
        'version_informe': version,
    }

def reconstruir(carpeta_oetr: Path, version_objetivo: str, ruta_salida: Path) -> dict:
    # Reconstruye el detalle vigente tal como estaba en version_objetivo,
    # deshaciendo en orden inverso cada versión APLICADO posterior con los
    # archivos de evidencia de su carpeta. Falla si falta evidencia o si una
    # firma esperada no está: nunca reconstruye en silencio ante inconsistencias.
    libro = leer_libro(carpeta_oetr)
    versiones_libro = [e.get('VersionInforme', '') for e in libro]
    duplicadas = sorted(v for v, c in collections.Counter(versiones_libro).items() if c > 1)
    if duplicadas:
        raise ErrorEstructura(
            f'El libro histórico tiene versiones duplicadas {duplicadas}; '
            'corríjalo antes de reconstruir.')
    if version_objetivo not in versiones_libro:
        raise ErrorEstructura(f'Versión no registrada en el libro: {version_objetivo}')
    idx = versiones_libro.index(version_objetivo)
    posteriores = [e for e in libro[idx + 1:] if e.get('Estado') == 'APLICADO']
    detalle_ruta = carpeta_oetr / 'oetr_detalle_historico.csv'
    filas = [{c: f.get(c, '') for c in CAMPOS} for f in leer_detalle_consolidado(detalle_ruta)]

    def buscar_indice(filas_actuales, buscada, contexto):
        sig = firma(buscada)
        for i, f in enumerate(filas_actuales):
            if firma(f) == sig:
                return i
        raise ErrorEstructura(
            f'Reconstrucción inconsistente en {contexto}: firma no encontrada '
            f'(IdReporte={buscada.get("IdReporte")} IdPeaje={buscada.get("IdPeaje")} '
            f'Periodo={buscada.get("Periodo")}).')

    for entrada in reversed(posteriores):
        version_post = entrada['VersionInforme']
        carpeta_version = (carpeta_oetr / entrada.get('CarpetaVersion', '')
                           if entrada.get('CarpetaVersion')
                           else carpeta_oetr / 'versiones' / version_post)
        ruta_nov = carpeta_version / 'novedades.csv'
        ruta_antes = carpeta_version / 'modificados_antes.csv'
        ruta_despues = carpeta_version / 'modificados_despues.csv'
        for requerida in (ruta_nov, ruta_antes, ruta_despues):
            if not requerida.exists():
                raise ErrorEstructura(
                    f'Falta evidencia de la versión {version_post} ({requerida.name}); '
                    'no se puede reconstruir sin pérdida de información.')
        for fila in leer_detalle_consolidado(ruta_nov):
            # Multiconjunto: cada novedad retira exactamente una ocurrencia.
            i = buscar_indice(filas, {c: fila.get(c, '') for c in CAMPOS},
                              f'novedades de {version_post}')
            del filas[i]
        antes = [{c: f.get(c, '') for c in CAMPOS}
                 for f in leer_detalle_consolidado(ruta_antes)]
        despues = [{c: f.get(c, '') for c in CAMPOS}
                   for f in leer_detalle_consolidado(ruta_despues)]
        if len(antes) != len(despues):
            raise ErrorEstructura(
                f'Evidencia inconsistente en {version_post}: modificados_antes '
                f'tiene {len(antes)} filas y modificados_despues {len(despues)}.')
        # Emparejar por firma_despues (multiconjunto), sin depender del orden.
        cola_por_firma: dict[str, list[dict]] = collections.defaultdict(list)
        for f_antes, f_despues in zip(antes, despues):
            cola_por_firma[firma(f_despues)].append(f_antes)
        for i in range(len(filas)):
            sig = firma(filas[i])
            if sig in cola_por_firma and cola_por_firma[sig]:
                filas[i] = cola_por_firma[sig].pop(0)
        restantes = {s: len(v) for s, v in cola_por_firma.items() if v}
        if restantes:
            raise ErrorEstructura(
                f'Reconstrucción inconsistente en {version_post}: quedan '
                f'{sum(restantes.values())} firmas modificadas sin correspondencia '
                'en el detalle vigente.')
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
    p_app.add_argument('--simular-fallo-en-promocion', type=int, default=None,
                       help='SOLO PRUEBAS: falla al promover el archivo N (verifica la reversión)',
                       metavar='N')

    p_ver = sub.add_parser('verificar', help='Regenera agregados desde el detalle y los compara con los JSON vigentes')
    p_ver.add_argument('--oetr-dir', default=None)

    p_rec = sub.add_parser('reconstruir', help='Reconstruye el detalle de una versión anterior')
    p_rec.add_argument('--version', required=True)
    p_rec.add_argument('--salida', required=True)
    p_rec.add_argument('--oetr-dir', default=None)

    p_exp = sub.add_parser('exportar', help='Prepara un paquete de promoción verificado SIN publicar')
    p_exp.add_argument('--informe', required=True)
    p_exp.add_argument('--salida', required=True, help='Carpeta destino del paquete')
    p_exp.add_argument('--fecha-recepcion', default=None)
    p_exp.add_argument('--oetr-dir', default=None)
    p_exp.add_argument('--confirmar-corte-anterior', action='store_true')

    p_vp = sub.add_parser('verificar-paquete', help='Verifica un paquete de promoción (SHA-256, agregados, libro, estado)')
    p_vp.add_argument('--paquete', required=True, help='Carpeta del paquete')

    args = parser.parse_args(argv)
    carpeta_oetr = Path(getattr(args, 'oetr_dir', None) or 'public/datos/oetr')

    if args.comando == 'verificar-paquete':
        resultado_paq = verificar_paquete(Path(args.paquete))
        print(json.dumps(resultado_paq, ensure_ascii=False, indent=2))
        return 0 if resultado_paq.get('ok') else 3

    if args.comando == 'verificar':
        filas = [{c: f.get(c, '') for c in CAMPOS}
                 for f in leer_detalle_consolidado(carpeta_oetr / 'oetr_detalle_historico.csv')]
        verif = verificar_agregados(filas, carpeta_oetr)
        verif_libro = verificar_libro(carpeta_oetr)
        verif['libro'] = verif_libro
        verif['todo_ok'] = bool(verif.get('todo_identico')) and verif_libro['todo_ok']
        print(json.dumps(verif, ensure_ascii=False, indent=2))
        return 0 if verif.get('todo_ok') else 3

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

    if args.comando == 'exportar':
        try:
            salida_exp = exportar(proc, carpeta_oetr, ruta_informe, fecha_recepcion,
                                  Path(args.salida),
                                  confirmar_corte_anterior=args.confirmar_corte_anterior)
        except ErrorEstructura as exc:
            print(f'NO EXPORTADO: {exc}', file=sys.stderr)
            return 2
        print(json.dumps(salida_exp, ensure_ascii=False, indent=2))
        return 0

    # aplicar
    try:
        salida = aplicar(proc, carpeta_oetr, ruta_informe, fecha_recepcion,
                         conservar_original=not args.no_conservar_original,
                         confirmar_corte_anterior=args.confirmar_corte_anterior,
                         _fallar_en_promocion=getattr(
                             args, 'simular_fallo_en_promocion', None))
    except ErrorEstructura as exc:
        print(f'NO APLICADO: {exc}', file=sys.stderr)
        return 2
    print(json.dumps(salida, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
