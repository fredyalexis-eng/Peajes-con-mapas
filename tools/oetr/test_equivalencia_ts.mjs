// Prueba de equivalencia del motor del navegador (src/atlas/oetrReconciliation.ts)
// contra el fixture dorado generado por el motor canónico en Python
// (tools/oetr/fixtures/esperado.json). No sustituye al motor canónico:
// demuestra que ambas implementaciones coinciden en el fixture compartido.
// Uso:
//   node --experimental-strip-types tools/oetr/test_equivalencia_ts.mjs
//   node --experimental-strip-types tools/oetr/test_equivalencia_ts.mjs --real
//     (--real: idempotencia y totales sobre el consolidado real del repo)

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
  conciliar,
  crudasDesdeMatriz,
  firmaFila,
  generarAgregados,
  normalizarFila,
  normalizarNumero,
  parsearCSV,
} from '../../src/atlas/oetrReconciliation.ts'

const fallos = []
const afirmar = (condicion, mensaje) => {
  if (!condicion) fallos.push(mensaje)
}

function cargarFilas(rutaUrl) {
  const texto = readFileSync(rutaUrl, 'utf8')
  const matriz = parsearCSV(texto)
  const crudas = crudasDesdeMatriz(matriz)
  const filas = []
  let inconsistentes = 0
  crudas.forEach((cruda, idx) => {
    const { fila, errores } = normalizarFila(cruda, idx + 2)
    if (errores.length > 0) inconsistentes += 1
    else filas.push(fila)
  })
  return { filas, inconsistentes }
}

function huella(filas) {
  const texto = filas.map((f) => firmaFila(f)).sort().join('\n')
  return createHash('sha256').update(texto, 'utf8').digest('hex')
}

// ── Normalización numérica equivalente a Decimal (Python) ───────────────────
const casosNumero = [
  ['0010.5000', '10.5'],
  ['10,5', '10.5'],
  ['1.234.567,89', '1234567.89'],
  ['-0', '0'],
  ['20000000', '20000000'],
  [20000000, '20000000'],
  ['  42  ', '42'],
]
for (const [entrada, esperado] of casosNumero) {
  const obtenido = normalizarNumero(entrada)
  afirmar(
    obtenido === esperado,
    `normalizarNumero(${JSON.stringify(entrada)}) = ${obtenido}, esperado ${esperado}`,
  )
}

// ── Fixture dorado compartido ────────────────────────────────────────────────
const historico = cargarFilas(new URL('./fixtures/historico.csv', import.meta.url))
const informe = cargarFilas(new URL('./fixtures/informe.csv', import.meta.url))
afirmar(historico.inconsistentes === 0, 'El fixture historico.csv tiene filas inconsistentes')
afirmar(informe.inconsistentes === 0, 'El fixture informe.csv tiene filas inconsistentes')

const esperado = JSON.parse(
  readFileSync(new URL('./fixtures/esperado.json', import.meta.url), 'utf8'),
)
const resultado = conciliar(historico.filas, informe.filas, informe.inconsistentes)
const resumen = resultado.resumen
afirmar(resumen.identicos === esperado.resumen.identicos,
  `identicos: ${resumen.identicos} != ${esperado.resumen.identicos}`)
afirmar(resumen.nuevos === esperado.resumen.nuevos,
  `nuevos: ${resumen.nuevos} != ${esperado.resumen.nuevos}`)
afirmar(resumen.modificados === esperado.resumen.modificados,
  `modificados: ${resumen.modificados} != ${esperado.resumen.modificados}`)
afirmar(resumen.ausentesConservados === esperado.resumen.ausentesConservados,
  `ausentesConservados: ${resumen.ausentesConservados} != ${esperado.resumen.ausentesConservados}`)
afirmar(resumen.ambiguos === esperado.resumen.ambiguos,
  `ambiguos: ${resumen.ambiguos} != ${esperado.resumen.ambiguos}`)
afirmar(
  JSON.stringify(resumen.idsReporteNuevos) === JSON.stringify(esperado.idsReporteNuevos),
  `idsReporteNuevos: ${JSON.stringify(resumen.idsReporteNuevos)} != ${JSON.stringify(esperado.idsReporteNuevos)}`,
)
const huellasObtenidas = {
  nuevos: huella(resultado.nuevos),
  ausentes: huella(resultado.ausentes),
  ambiguos: huella(resultado.ambiguos.map((a) => a.fila)),
  modificadosAntes: huella(resultado.modificados.map((m) => m.antes)),
  modificadosDespues: huella(resultado.modificados.map((m) => m.despues)),
}
for (const [clave, valor] of Object.entries(huellasObtenidas)) {
  afirmar(valor === esperado.huellas[clave], `huella ${clave} difiere del fixture dorado`)
}

// ── Modo real (opcional): consolidado vigente del repositorio ───────────────
if (process.argv.includes('--real')) {
  const real = cargarFilas(
    new URL('../../public/datos/oetr/oetr_detalle_historico.csv', import.meta.url),
  )
  afirmar(real.inconsistentes === 0,
    `El consolidado real tiene ${real.inconsistentes} filas inconsistentes al normalizar`)
  const resReal = conciliar(real.filas, real.filas, 0)
  afirmar(resReal.resumen.identicos === real.filas.length,
    `Idempotencia real: identicos ${resReal.resumen.identicos} != ${real.filas.length}`)
  afirmar(resReal.resumen.nuevos === 0, 'Idempotencia real: hay nuevos inesperados')
  afirmar(resReal.resumen.modificados === 0, 'Idempotencia real: hay modificados inesperados')
  afirmar(resReal.resumen.ambiguos === 0, 'Idempotencia real: hay ambiguos inesperados')
  const agregados = generarAgregados(real.filas)
  const sep = agregados.nacional.find((n) => n.periodo === '2026-09')
  afirmar(Boolean(sep), 'Falta el periodo 2026-09 en los agregados reales')
  if (sep) {
    afirmar(sep.trafico_total === 22145298,
      `2026-09 trafico_total ${sep.trafico_total} != 22145298 (manifiesto)`)
    afirmar(sep.recaudo_total === 500083307200,
      `2026-09 recaudo_total ${sep.recaudo_total} != 500083307200 (manifiesto)`)
  }
  console.log(
    `REAL OK · filas=${real.filas.length} identicos=${resReal.resumen.identicos} ` +
    `periodos=${agregados.nacional.length} 2026-09=trafico ${sep?.trafico_total} recaudo ${sep?.recaudo_total}`,
  )
}

if (fallos.length > 0) {
  console.error('EQUIVALENCIA TS FALLO:')
  fallos.forEach((f) => console.error(` - ${f}`))
  process.exit(1)
}
console.log(
  `EQUIVALENCIA TS OK · identicos=${resumen.identicos} nuevos=${resumen.nuevos} ` +
  `modificados=${resumen.modificados} ausentesConservados=${resumen.ausentesConservados} ambiguos=${resumen.ambiguos}`,
)
