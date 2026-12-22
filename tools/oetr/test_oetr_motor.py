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


if __name__ == '__main__':
    unittest.main(verbosity=2)
