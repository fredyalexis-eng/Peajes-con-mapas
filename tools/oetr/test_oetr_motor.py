#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Pruebas del motor de actualización OETR.

Las filas sintéticas son únicamente fixtures de prueba del algoritmo
(no se presentan como datos reales ni se publican): verifican identidad
exacta, corrección de FechaHasta, modificación de valores, filas partidas
ambiguas, ausentes conservados, idempotencia y reconstrucción de versión.
Además, una prueba sobre el consolidado real del repositorio verifica que
los agregados web se regeneran sin diferencias.
"""
import csv
import hashlib
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oetr_motor as motor  # noqa: E402

CAMPOS = motor.CAMPOS


def fila(**kw):
    base = {
        'FilaExcelOrigen': '1', 'Periodo': '', 'IdReporte': '100', 'IdPeaje': '1',
        'Peaje': 'PRUEBA', 'Departamento': 'Tolima', 'Municipio': 'Alvarado',
        'Divipola': '73026', 'Proyecto': 'Proyecto Prueba',
        'FechaDesde': '2025-01-01', 'FechaHasta': '2025-01-31',
        'IdCategoriaTarifa': 'I', 'Tarifa': '10000',
        'Trafico': '', 'TraficoEvasores': '0', 'TraficoExentos787': '0',
        'TraficoTotal': '', 'Recaudo': '', 'RecaudoEvasores': '0',
        'RecaudoTotal': '', 'TPDM': '0', 'FechaCorte': '2026-01-01',
    }
    base.update(kw)
    if base['Trafico'] == '' and base['TraficoTotal']:
        base['Trafico'] = base['TraficoTotal']
    if base['Recaudo'] == '' and base['RecaudoTotal']:
        base['Recaudo'] = base['RecaudoTotal']
    return base


FILAS_BASE = [
    fila(IdReporte='100', IdPeaje='1', IdCategoriaTarifa='I', Tarifa='10000',
         TraficoTotal='1000', RecaudoTotal='10000000'),                                     # A idéntica
    fila(IdReporte='100', IdPeaje='1', IdCategoriaTarifa='II', Tarifa='9000',
         TraficoTotal='500', RecaudoTotal='5000000'),                                       # B corrige FechaHasta
    fila(IdReporte='101', IdPeaje='2', Peaje='PRUEBA 2', IdCategoriaTarifa='I',
         TraficoTotal='2000', RecaudoTotal='20000000'),                                     # C cambia valores
    fila(IdReporte='102', IdPeaje='3', Peaje='PRUEBA 3', FechaDesde='2025-02-01',
         FechaHasta='2025-02-28', TraficoTotal='300', RecaudoTotal='3000000'),              # D ausente
    fila(IdReporte='103', IdPeaje='4', Peaje='PRUEBA 4', Tarifa='0',
         FechaDesde='2025-03-01', FechaHasta='2025-03-01', TraficoTotal='10',
         RecaudoTotal='0'),                                                                 # E1 partida
    fila(IdReporte='103', IdPeaje='4', Peaje='PRUEBA 4', Tarifa='0',
         FechaDesde='2025-03-01', FechaHasta='2025-03-31', TraficoTotal='900',
         RecaudoTotal='0'),                                                                 # E2 partida
]

FILAS_INFORME = [
    FILAS_BASE[0] | {'FilaExcelOrigen': '77', 'FechaCorte': '2026-02-01'},                  # A exacta
    FILAS_BASE[1] | {'FechaHasta': '2025-01-30'},                                           # B′ corrección
    FILAS_BASE[2] | {'Trafico': '2100', 'TraficoTotal': '2100'},                            # C′ modificado
    fila(IdReporte='103', IdPeaje='4', Peaje='PRUEBA 4', Tarifa='0', FechaDesde='2025-03-01',
         FechaHasta='2025-03-15', TraficoTotal='555', RecaudoTotal='0'),                    # E′ ambiguo
    fila(IdReporte='200', IdPeaje='1', FechaDesde='2025-04-01', FechaHasta='2025-04-30',
         TraficoTotal='4000', RecaudoTotal='40000000'),                                     # F nuevo
]


def escribir_csv(ruta: Path, filas):
    with open(ruta, 'w', encoding='utf-8', newline='') as fh:
        w = csv.DictWriter(fh, fieldnames=CAMPOS)
        w.writeheader()
        for f in filas:
            w.writerow({c: f.get(c, '') for c in CAMPOS})


def escribir_xlsx(ruta: Path, filas):
    import openpyxl
    wb = openpyxl.Workbook()
    ws_enc = wb.active
    ws_enc.title = '1. EncabezadoReporte'
    ws_enc.append(['IdReporte', 'TraficoTotal', 'RecaudoTotal'])
    totales = {}
    for f in filas:
        t = totales.setdefault(f['IdReporte'], [0, 0])
        t[0] += int(f['TraficoTotal'] or 0)
        t[1] += int(f['RecaudoTotal'] or 0)
    for rid, (tt, tr) in sorted(totales.items()):
        ws_enc.append([int(rid), tt, tr])
    ws = wb.create_sheet('2. DetalleReporte')
    ws.append(CAMPOS)
    for f in filas:
        valores = []
        for c in CAMPOS:
            v = f.get(c, '')
            if c in ('FechaDesde', 'FechaHasta', 'FechaCorte') and v:
                a, m, d = map(int, v.split('-'))
                valores.append(date(a, m, d))
            elif c in motor.NUMERICOS and v not in ('', None):
                valores.append(int(float(v)))
            else:
                valores.append(v)
        ws.append(valores)
    wb.save(ruta)


def firmas(ruta: Path):
    filas = motor.leer_detalle_consolidado(ruta)
    return sorted(motor.firma({c: f.get(c, '') for c in CAMPOS}) for f in filas)


class CasoBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.oetr = Path(self.tmp.name) / 'oetr'
        self.oetr.mkdir()
        escribir_csv(self.oetr / 'oetr_detalle_historico.csv', FILAS_BASE)
        (self.oetr / 'oetr_manifiesto.json').write_text('{}', encoding='utf-8')
        self.informe = Path(self.tmp.name) / 'informe.xlsx'
        escribir_xlsx(self.informe, FILAS_INFORME)

    def tearDown(self):
        self.tmp.cleanup()


class TestConciliacion(CasoBase):
    def procesar(self):
        return motor.procesar(self.informe, self.oetr, '2026-02-10T08:00:00-05:00')

    def test_clasificacion(self):
        proc = self.procesar()
        res = proc['resultado']['resumen']
        self.assertEqual(res['identicos'], 1, res)
        self.assertEqual(res['nuevos'], 1, res)
        self.assertEqual(res['modificados'], 2, res)
        self.assertEqual(res['ausentes_conservados'], 3, res)  # D, E1, E2 se conservan
        self.assertEqual(res['ambiguos'], 1, res)              # E′ no se fusiona
        self.assertFalse(proc['bloqueante'], proc['validaciones'])
        mods = proc['resultado']['modificados']
        campos_b = {d['campo'] for d in mods[0]['campos']}
        self.assertIn('FechaHasta', campos_b)
        campos_c = {d['campo'] for d in mods[1]['campos']}
        self.assertIn('TraficoTotal', campos_c)
        self.assertEqual(proc['resumen']['ids_reporte_nuevos'], ['200'])
        self.assertEqual(proc['resumen']['periodo_corte'], '2025-04')

    def test_inconsistente_bloquea(self):
        malo = Path(self.tmp.name) / 'malo.xlsx'
        escribir_xlsx(malo, FILAS_INFORME + [
            fila(IdReporte='201', IdPeaje='5', FechaDesde='2025-05-10',
                 FechaHasta='2025-05-01', TraficoTotal='10', RecaudoTotal='1000')])
        proc = motor.procesar(malo, self.oetr, '2026-02-10T08:00:00-05:00')
        self.assertTrue(proc['bloqueante'])
        self.assertEqual(len(proc['inconsistencias']), 1)
        with self.assertRaises(motor.ErrorEstructura):
            motor.aplicar(proc, self.oetr, malo, '2026-02-10T08:00:00-05:00', False)

    def test_estructura_invalida(self):
        roto = Path(self.tmp.name) / 'roto.xlsx'
        import openpyxl
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = '2. DetalleReporte'
        ws.append(['IdReporte', 'IdPeaje'])
        ws.append([1, 2])
        wb.save(roto)
        with self.assertRaises(motor.ErrorEstructura):
            motor.procesar(roto, self.oetr, '2026-02-10T08:00:00-05:00')


class TestAplicacion(CasoBase):
    def test_aplicar_idempotente_y_reconstruir(self):
        proc = motor.procesar(self.informe, self.oetr, '2026-02-10T08:00:00-05:00')
        salida = motor.aplicar(proc, self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False)
        v1 = salida['version']
        self.assertEqual(salida['registros_consolidado'], 7)  # 6 base + 1 nuevo; E′ fuera

        carpeta = self.oetr / 'versiones' / v1
        for nombre in ('respaldo.json', 'resumen_conciliacion.json', 'novedades.csv',
                       'modificados_antes.csv', 'modificados_despues.csv',
                       'modificados_campos.csv', 'ausentes.csv', 'ambiguos.csv'):
            self.assertTrue((carpeta / nombre).exists(), nombre)
        libro = motor.leer_libro(self.oetr)
        self.assertEqual(len(libro), 1)
        self.assertEqual(libro[0]['Estado'], 'APLICADO')

        # Reprocesar el mismo archivo: idempotente, no duplica ni altera
        proc2 = motor.procesar(self.informe, self.oetr, '2026-02-11T08:00:00-05:00')
        res2 = proc2['resultado']['resumen']
        self.assertEqual(res2['identicos'], 4, res2)   # A, B′, C′, F
        self.assertEqual(res2['nuevos'], 0, res2)
        self.assertEqual(res2['modificados'], 0, res2)
        self.assertEqual(res2['ambiguos'], 1, res2)    # E′ sigue pendiente, fuera
        with self.assertRaises(motor.ErrorEstructura):
            motor.aplicar(proc, self.oetr, self.informe, '2026-02-11T08:00:00-05:00', False)

        firmas_v1 = firmas(self.oetr / 'oetr_detalle_historico.csv')

        # Segunda actualización válida y reconstrucción de la primera versión
        informe2 = Path(self.tmp.name) / 'informe2.xlsx'
        escribir_xlsx(informe2, [
            FILAS_INFORME[0] | {'Trafico': '1100', 'TraficoTotal': '1100'},
            fila(IdReporte='300', IdPeaje='1', FechaDesde='2025-05-01',
                 FechaHasta='2025-05-31', TraficoTotal='9000', RecaudoTotal='90000000'),
        ])
        proc3 = motor.procesar(informe2, self.oetr, '2026-03-10T08:00:00-05:00')
        motor.aplicar(proc3, self.oetr, informe2, '2026-03-10T08:00:00-05:00', False)

        reconstruido = Path(self.tmp.name) / 'reconstruido.csv'
        motor.reconstruir(self.oetr, v1, reconstruido)
        self.assertEqual(firmas(reconstruido), firmas_v1)


class TestAgregadosReales(unittest.TestCase):
    def test_regeneracion_exacta(self):
        raiz = Path(__file__).resolve().parents[2]
        carpeta = raiz / 'public' / 'datos' / 'oetr'
        detalle = carpeta / 'oetr_detalle_historico.csv'
        if not detalle.exists():
            self.skipTest('Consolidado real no presente en este entorno')
        filas = [{c: f.get(c, '') for c in CAMPOS}
                 for f in motor.leer_detalle_consolidado(detalle)]
        verif = motor.verificar_agregados(filas, carpeta)
        self.assertTrue(verif['todo_identico'], json.dumps(verif, indent=2)[:2000])


def _huella(filas):
    texto = '\n'.join(sorted(motor.firma(f) for f in filas))
    return hashlib.sha256(texto.encode('utf-8')).hexdigest()


def _snapshot_publicados(carpeta: Path):
    snap = {}
    for nombre in motor.ARCHIVOS_PUBLICADOS:
        ruta = carpeta / nombre
        if ruta.exists():
            snap[nombre] = (motor.sha256_archivo(ruta), ruta.stat().st_size)
    return snap


class TestDuplicadosCortesRollback(CasoBase):
    def procesar(self, ruta=None):
        return motor.procesar(ruta or self.informe, self.oetr, '2026-02-10T08:00:00-05:00')

    def test_reaplicar_no_duplica_libro_ni_detalle(self):
        proc = self.procesar()
        motor.aplicar(proc, self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False)
        snap = _snapshot_publicados(self.oetr)
        libro_txt = (self.oetr / 'oetr_historico_versiones.csv').read_text(encoding='utf-8')
        with self.assertRaises(motor.ErrorEstructura):
            motor.aplicar(proc, self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False)
        self.assertEqual(_snapshot_publicados(self.oetr), snap)
        self.assertEqual(
            (self.oetr / 'oetr_historico_versiones.csv').read_text(encoding='utf-8'), libro_txt)
        self.assertTrue(motor.verificar_libro(self.oetr)['todo_ok'])

    def test_mismo_periodo_distinto_contenido(self):
        salida1 = motor.aplicar(self.procesar(), self.oetr, self.informe,
                                '2026-02-10T08:00:00-05:00', False)
        alt = Path(self.tmp.name) / 'informe_alt.xlsx'
        filas_alt = list(FILAS_INFORME)
        filas_alt[4] = FILAS_INFORME[4] | {'Trafico': '4001', 'TraficoTotal': '4001'}
        escribir_xlsx(alt, filas_alt)
        proc_alt = self.procesar(alt)
        self.assertEqual(proc_alt['resumen']['periodo_corte'], '2025-04')
        salida = motor.aplicar(proc_alt, self.oetr, alt, '2026-02-11T08:00:00-05:00', False)
        self.assertNotEqual(salida['version'], salida1['version'])
        libro = motor.leer_libro(self.oetr)
        self.assertEqual(len(libro), 2)
        self.assertEqual(len({e['VersionInforme'] for e in libro}), 2)
        self.assertTrue(motor.verificar_libro(self.oetr)['todo_ok'])
        filas = motor.leer_detalle_consolidado(self.oetr / 'oetr_detalle_historico.csv')
        self.assertEqual(
            sum(1 for f in filas if f['IdReporte'] == '200' and f['TraficoTotal'] == '4001'), 1)
        self.assertEqual(
            sum(1 for f in filas if f['IdReporte'] == '200' and f['TraficoTotal'] == '4000'), 0)

    def test_corte_anterior_requiere_confirmacion(self):
        motor.aplicar(self.procesar(), self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False)
        anterior = Path(self.tmp.name) / 'anterior.xlsx'
        escribir_xlsx(anterior, [
            fila(IdReporte='199', FechaDesde='2025-02-01', FechaHasta='2025-02-28',
                 TraficoTotal='777', RecaudoTotal='7770000')])
        proc_ant = self.procesar(anterior)
        self.assertLess(proc_ant['resumen']['periodo_corte'],
                        proc_ant['resumen']['periodo_max_consolidado'])
        snap = _snapshot_publicados(self.oetr)
        with self.assertRaises(motor.ErrorEstructura):
            motor.aplicar(proc_ant, self.oetr, anterior, '2026-02-12T08:00:00-05:00', False)
        self.assertEqual(_snapshot_publicados(self.oetr), snap)
        motor.aplicar(proc_ant, self.oetr, anterior, '2026-02-12T08:00:00-05:00', False,
                      confirmar_corte_anterior=True)
        filas = motor.leer_detalle_consolidado(self.oetr / 'oetr_detalle_historico.csv')
        self.assertEqual(max(f['Periodo'] for f in filas), '2025-04')
        self.assertTrue(motor.verificar_libro(self.oetr)['todo_ok'])

    def test_fallo_promocion_revierte_y_permite_reintentar(self):
        snap = _snapshot_publicados(self.oetr)
        proc = self.procesar()
        with self.assertRaises(motor.ErrorEstructura):
            motor.aplicar(proc, self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False,
                          _fallar_en_promocion=3)
        self.assertEqual(_snapshot_publicados(self.oetr), snap)
        self.assertFalse((self.oetr / 'oetr_historico_versiones.csv').exists())
        self.assertFalse((self.oetr / 'versiones' / proc['version_informe']).exists())
        self.assertFalse((self.oetr / '.staging' / proc['version_informe']).exists())
        # Reintento limpio: debe aplicar sin residuos del intento fallido.
        motor.aplicar(proc, self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False)
        self.assertTrue(motor.verificar_libro(self.oetr)['todo_ok'])

    def test_fallo_promocion_via_cli(self):
        motor.aplicar(self.procesar(), self.oetr, self.informe, '2026-02-10T08:00:00-05:00', False)
        snap = _snapshot_publicados(self.oetr)
        informe2 = Path(self.tmp.name) / 'informe_cli.xlsx'
        escribir_xlsx(informe2, [
            fila(IdReporte='300', FechaDesde='2025-05-01', FechaHasta='2025-05-31',
                 TraficoTotal='9000', RecaudoTotal='90000000')])
        codigo = motor.main(['aplicar', '--informe', str(informe2),
                             '--oetr-dir', str(self.oetr),
                             '--fecha-recepcion', '2026-03-10T08:00:00-05:00',
                             '--confirmar-corte-anterior',
                             '--simular-fallo-en-promocion', '2'])
        self.assertEqual(codigo, 2)
        self.assertEqual(_snapshot_publicados(self.oetr), snap)

    def test_reconstruir_hasta_version_base(self):
        motor.anexar_libro(self.oetr, {
            'VersionInforme': '2025-03-base', 'Estado': 'BASE_REGISTRADA',
            'PeriodoCorte': '2025-03'})
        motor.aplicar(self.procesar(), self.oetr, self.informe,
                      '2026-02-10T08:00:00-05:00', False)
        informe2 = Path(self.tmp.name) / 'informe2.xlsx'
        escribir_xlsx(informe2, [
            FILAS_INFORME[0] | {'Trafico': '1100', 'TraficoTotal': '1100'},
            fila(IdReporte='300', FechaDesde='2025-05-01', FechaHasta='2025-05-31',
                 TraficoTotal='9000', RecaudoTotal='90000000')])
        motor.aplicar(self.procesar(informe2), self.oetr, informe2,
                      '2026-03-10T08:00:00-05:00', False)
        reconstruido = Path(self.tmp.name) / 'base.csv'
        resultado = motor.reconstruir(self.oetr, '2025-03-base', reconstruido)
        self.assertEqual(resultado['versiones_revertidas'], 2)
        ruta_base = Path(self.tmp.name) / 'base_esperada.csv'
        escribir_csv(ruta_base, FILAS_BASE)
        self.assertEqual(firmas(reconstruido), firmas(ruta_base))


class TestExportarPaquete(CasoBase):
    def test_exportar_y_verificar_sin_publicar(self):
        proc = motor.procesar(self.informe, self.oetr, '2026-02-10T08:00:00-05:00')
        salida = Path(self.tmp.name) / 'paquete'
        resultado = motor.exportar(proc, self.oetr, self.informe,
                                   '2026-02-10T08:00:00-05:00', salida)
        self.assertEqual(resultado['estado_aplicacion'], 'PAQUETE_PREPARADO_NO_PUBLICADO')
        verif = motor.verificar_paquete(salida)
        self.assertTrue(verif['ok'], verif)
        self.assertGreaterEqual(verif['archivos_verificados'], 10)
        # Nada publicado: el manifiesto vigente sigue siendo el inicial.
        self.assertEqual(
            json.loads((self.oetr / 'oetr_manifiesto.json').read_text(encoding='utf-8')), {})
        self.assertFalse((self.oetr / 'oetr_historico_versiones.csv').exists())

    def test_paquete_manipulado_falla_verificacion(self):
        proc = motor.procesar(self.informe, self.oetr, '2026-02-10T08:00:00-05:00')
        salida = Path(self.tmp.name) / 'paquete'
        motor.exportar(proc, self.oetr, self.informe, '2026-02-10T08:00:00-05:00', salida)
        with open(salida / 'oetr_detalle_historico.csv', 'a', encoding='utf-8') as fh:
            fh.write('\n')
        verif = motor.verificar_paquete(salida)
        self.assertFalse(verif['ok'])
        self.assertTrue(verif['errores'])

    def test_exportar_bloqueante_falla(self):
        malo = Path(self.tmp.name) / 'malo.xlsx'
        escribir_xlsx(malo, FILAS_INFORME + [
            fila(IdReporte='201', IdPeaje='5', FechaDesde='2025-05-10',
                 FechaHasta='2025-05-01', TraficoTotal='10', RecaudoTotal='1000')])
        proc = motor.procesar(malo, self.oetr, '2026-02-10T08:00:00-05:00')
        with self.assertRaises(motor.ErrorEstructura):
            motor.exportar(proc, self.oetr, malo, '2026-02-10T08:00:00-05:00',
                           Path(self.tmp.name) / 'paquete')


class TestEquivalenciaFixture(unittest.TestCase):
    def test_fixture_canonico_python(self):
        fx = Path(__file__).resolve().parent / 'fixtures'
        esperado = json.loads((fx / 'esperado.json').read_text(encoding='utf-8'))
        with tempfile.TemporaryDirectory() as tmp:
            oetr = Path(tmp) / 'oetr'
            oetr.mkdir()
            escribir_csv(oetr / 'oetr_detalle_historico.csv',
                         motor.leer_detalle_consolidado(fx / 'historico.csv'))
            (oetr / 'oetr_manifiesto.json').write_text('{}', encoding='utf-8')
            proc = motor.procesar(fx / 'informe.csv', oetr, '2026-02-10T08:00:00-05:00')
        res = proc['resultado']
        self.assertEqual(proc['resumen']['identicos'], esperado['resumen']['identicos'])
        self.assertEqual(proc['resumen']['nuevos'], esperado['resumen']['nuevos'])
        self.assertEqual(proc['resumen']['modificados'], esperado['resumen']['modificados'])
        self.assertEqual(proc['resumen']['ausentes_conservados'],
                         esperado['resumen']['ausentesConservados'])
        self.assertEqual(proc['resumen']['ambiguos'], esperado['resumen']['ambiguos'])
        self.assertEqual(proc['resumen']['ids_reporte_nuevos'],
                         esperado['idsReporteNuevos'])
        self.assertEqual(_huella(res['nuevos']), esperado['huellas']['nuevos'])
        self.assertEqual(_huella(res['ausentes']), esperado['huellas']['ausentes'])
        self.assertEqual(_huella([a['fila'] for a in res['ambiguos']]),
                         esperado['huellas']['ambiguos'])
        self.assertEqual(_huella([m['antes'] for m in res['modificados']]),
                         esperado['huellas']['modificadosAntes'])
        self.assertEqual(_huella([m['despues'] for m in res['modificados']]),
                         esperado['huellas']['modificadosDespues'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
