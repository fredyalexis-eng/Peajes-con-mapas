// ─────────────────────────────────────────────────────────────────────────────
// Motor de conciliación mensual OETR en el navegador (espejo del CLI Python
// `tools/oetr/oetr_motor.py`). ATLAS INFINITO · ANI AVANZA.
//
// Reglas verificadas contra los datos reales del repositorio:
//  · Cada informe mensual es ACUMULADO: nunca se suman informes entre sí.
//  · La identidad de fila es un multiconjunto: primero coincidencia exacta de
//    contenido y luego emparejamiento por llaves de negocio inequívocas.
//    Las filas del detalle tienen filas partidas legítimas (p. ej. un día y
//    el mes en el mismo reporte), por lo que ninguna llave simple es única.
//  · Lo ambiguo se marca para revisión: no se fusiona ni se descarta.
//  · Lo ausente en el informe nuevo se conserva en el consolidado.
//  · Reprocesar el mismo archivo es idempotente.
// ─────────────────────────────────────────────────────────────────────────────

export const CAMPOS_DETALLE = [
  'FilaExcelOrigen', 'Periodo', 'IdReporte', 'IdPeaje', 'Peaje',
  'Departamento', 'Municipio', 'Divipola', 'Proyecto', 'FechaDesde',
  'FechaHasta', 'IdCategoriaTarifa', 'Tarifa', 'Trafico',
  'TraficoEvasores', 'TraficoExentos787', 'TraficoTotal', 'Recaudo',
  'RecaudoEvasores', 'RecaudoTotal', 'TPDM', 'FechaCorte',
] as const

export type CampoDetalle = (typeof CAMPOS_DETALLE)[number]
export type FilaDetalle = Record<string, string>

const CAMPOS_EXCLUIDOS_COMPARACION = new Set(['FilaExcelOrigen', 'Periodo', 'FechaCorte'])
export const CAMPOS_COMPARACION = CAMPOS_DETALLE.filter((c) => !CAMPOS_EXCLUIDOS_COMPARACION.has(c))

const NUMERICOS = new Set([
  'IdReporte', 'IdPeaje', 'Tarifa', 'Trafico', 'TraficoEvasores',
  'TraficoExentos787', 'TraficoTotal', 'Recaudo', 'RecaudoEvasores',
  'RecaudoTotal', 'TPDM', 'FilaExcelOrigen',
])
const FECHAS = new Set(['FechaDesde', 'FechaHasta', 'FechaCorte'])
export const CAMPOS_REQUERIDOS = [
  'IdReporte', 'IdPeaje', 'IdCategoriaTarifa', 'FechaDesde',
  'FechaHasta', 'TraficoTotal', 'RecaudoTotal',
]
const NO_NEGATIVOS = new Set([
  'Tarifa', 'Trafico', 'TraficoEvasores', 'TraficoExentos787',
  'TraficoTotal', 'Recaudo', 'RecaudoEvasores', 'RecaudoTotal', 'TPDM',
])

const ALIAS: Record<string, string> = {
  filaexcelorigen: 'FilaExcelOrigen', periodo: 'Periodo',
  idreporte: 'IdReporte', idpeaje: 'IdPeaje', peaje: 'Peaje',
  departamento: 'Departamento', municipio: 'Municipio',
  divipola: 'Divipola', proyecto: 'Proyecto',
  fechadesde: 'FechaDesde', fechahasta: 'FechaHasta',
  idcategoriatarifa: 'IdCategoriaTarifa', tarifa: 'Tarifa',
  trafico: 'Trafico', traficoevasores: 'TraficoEvasores',
  traficoexentos787: 'TraficoExentos787', traficoexentos: 'TraficoExentos787',
  traficototal: 'TraficoTotal',
  recaudo: 'Recaudo', recaudoevasores: 'RecaudoEvasores',
  recaudototal: 'RecaudoTotal', tpdm: 'TPDM', fechacorte: 'FechaCorte',
}

export interface Inconsistencia {
  fila: FilaDetalle
  origen: number
  motivo: string
}

export interface CampoModificado { campo: string; antes: string; despues: string }

export interface Modificado {
  idxHistorico: number
  idxInforme: number
  nivel: string
  antes: FilaDetalle
  despues: FilaDetalle
  campos: CampoModificado[]
}

export interface Ambiguo {
  idxInforme: number
  fila: FilaDetalle
  nivel: string
  motivo: string
  candidatas: number
}

export interface ResumenConciliacion {
  registrosHistorico: number
  registrosInforme: number
  identicos: number
  nuevos: number
  modificados: number
  ausentesConservados: number
  ambiguos: number
  inconsistentes: number
  periodoCorte: string
  periodoMaxConsolidado: string
  idsReporteNuevos: string[]
}

export interface ResultadoConciliacion {
  resumen: ResumenConciliacion
  modificados: Modificado[]
  nuevos: FilaDetalle[]
  ausentes: FilaDetalle[]
  ambiguos: Ambiguo[]
}

export interface ValidacionConciliacion {
  regla: string
  estado: 'OK' | 'ADVERTENCIA' | 'ERROR'
  detalle: string
}

export interface EstadoOETRActual {
  producto?: string
  ultimo_informe?: {
    nombre_archivo?: string
    sha256?: string
    periodo_corte?: string
    fecha_recepcion?: string | null
    nota_fecha_recepcion?: string
  }
  consolidado?: {
    detalle_csv?: string
    sha256_detalle?: string
    cantidad_registros_detalle?: number
    cantidad_reportes?: number
    periodo_inicial?: string
    periodo_final?: string
    cantidad_periodos?: number
  }
  conciliacion_ultimo_periodo?: Record<string, unknown> | null
  libro_versiones?: string
  reglas?: Record<string, string>
  nota?: string
  [key: string]: unknown
}

const NIVELES: Array<{ nombre: string; clave: string[]; subclave?: string[] }> = [
  {
    nombre: 'K1 IdReporte+IdPeaje+Categoría+FechaDesde+Tarifa',
    clave: ['IdReporte', 'IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'Tarifa'],
    subclave: ['FechaHasta'],
  },
  {
    nombre: 'K2 IdPeaje+Categoría+FechaDesde+FechaHasta+Tarifa',
    clave: ['IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'FechaHasta', 'Tarifa'],
  },
  {
    nombre: 'K3 IdPeaje+Categoría+FechaDesde+Tarifa',
    clave: ['IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'Tarifa'],
  },
  {
    nombre: 'K4 IdPeaje+Categoría+FechaDesde+FechaHasta',
    clave: ['IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'FechaHasta'],
  },
]

// ── Normalización ────────────────────────────────────────────────────────────

export function normalizarNumero(valor: unknown): string {
  // Normalización decimal por texto (sin pasar por Number cuando el valor
  // viene como texto), para equivaler a la normalización Decimal del motor
  // canónico en Python ante enteros grandes o decimales con ceros finales.
  if (valor === null || valor === undefined) return ''
  if (typeof valor === 'boolean') throw new Error('booleano no numérico')
  if (typeof valor === 'bigint') return valor.toString()
  let txt: string
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor)) throw new Error('número no finito')
    txt = String(valor)
    if (/[eE]/.test(txt)) {
      // Notación exponencial (fuera del dominio OETR): vía Number.
      return String(valor)
    }
  } else {
    txt = String(valor).trim().replace(/[\s\u00a0]/g, '')
    if (txt === '') return ''
    if (txt.includes(',') && txt.includes('.')) txt = txt.replace(/\./g, '').replace(',', '.')
    else if (txt.includes(',')) txt = txt.replace(',', '.')
    if (/[eE]/.test(txt)) {
      const num = Number(txt)
      if (Number.isNaN(num)) throw new Error(`no numérico: ${String(valor)}`)
      txt = String(num)
      if (/[eE]/.test(txt)) throw new Error(`fuera de rango decimal: ${String(valor)}`)
    }
  }
  const coincidencia = txt.match(/^(-?)(\d+)(?:\.(\d+))?$/)
  if (!coincidencia) throw new Error(`no numérico: ${String(valor)}`)
  const signo = coincidencia[1] === '-' ? '-' : ''
  const entero = coincidencia[2].replace(/^0+(?=\d)/, '')
  const fraccion = (coincidencia[3] ?? '').replace(/0+$/, '')
  if (fraccion === '') {
    return entero === '0' ? '0' : `${signo}${entero}`
  }
  return `${signo}${entero}.${fraccion}`
}

export function normalizarFecha(valor: unknown): string {
  if (valor === null || valor === undefined ||
      (typeof valor === 'string' && valor.trim() === '')) return ''
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) throw new Error('fecha inválida')
    const y = valor.getUTCFullYear()
    const m = String(valor.getUTCMonth() + 1).padStart(2, '0')
    const d = String(valor.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  if (typeof valor === 'number') {
    // Serial de Excel: días desde 1899-12-30 (UTC, sin deriva por zona horaria)
    const base = Date.UTC(1899, 11, 30)
    const fecha = new Date(base + Math.floor(valor) * 86400000)
    if (Number.isNaN(fecha.getTime())) throw new Error(`serial de fecha inválido: ${valor}`)
    const y = fecha.getUTCFullYear()
    const m = String(fecha.getUTCMonth() + 1).padStart(2, '0')
    const d = String(fecha.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const txt = String(valor).trim()
  let match = txt.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  match = txt.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/)
  if (match) {
    const anio = match[3].length === 2 ? `20${match[3]}` : match[3]
    return `${anio}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`
  }
  match = txt.match(/^(\d{4})[/](\d{1,2})[/](\d{1,2})/)
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
  // Serial numérico como texto
  const serial = Number(txt)
  if (!Number.isNaN(serial) && /^\d+(\.\d+)?$/.test(txt)) return normalizarFecha(serial)
  throw new Error(`fecha no interpretable: ${txt}`)
}

export function normalizarFila(
  cruda: Record<string, unknown>,
  origen: number,
): { fila: FilaDetalle; errores: string[]; avisos: string[] } {
  const fila: FilaDetalle = {}
  const errores: string[] = []
  const avisos: string[] = []
  for (const campo of CAMPOS_DETALLE) {
    const valor = cruda[campo]
    try {
      if (NUMERICOS.has(campo)) fila[campo] = normalizarNumero(valor)
      else if (FECHAS.has(campo)) fila[campo] = normalizarFecha(valor)
      else fila[campo] = valor === null || valor === undefined ? '' : String(valor).trim()
    } catch (error) {
      errores.push(`${campo}: ${error instanceof Error ? error.message : String(error)}`)
      fila[campo] = ''
    }
  }
  if (!fila.FilaExcelOrigen) fila.FilaExcelOrigen = String(origen)
  for (const req of CAMPOS_REQUERIDOS) {
    if (!fila[req]) errores.push(`campo requerido vacío: ${req}`)
  }
  if (fila.FechaDesde && fila.FechaHasta && fila.FechaHasta < fila.FechaDesde) {
    errores.push('FechaHasta anterior a FechaDesde')
  }
  for (const campo of NO_NEGATIVOS) {
    if (fila[campo]?.startsWith('-')) errores.push(`valor negativo en ${campo}: ${fila[campo]}`)
  }
  fila.Periodo = fila.FechaHasta ? fila.FechaHasta.slice(0, 7) : ''
  const declarado = String(cruda.Periodo ?? '').trim()
  if (declarado && fila.Periodo && declarado.slice(0, 7) !== fila.Periodo) {
    avisos.push(`Periodo declarado ${declarado} difiere del derivado ${fila.Periodo}`)
  }
  const n = (c: string) => (fila[c] ? Number(fila[c]) : null)
  if ([n('Trafico'), n('TraficoEvasores'), n('TraficoExentos787'), n('TraficoTotal')].every((v) => v !== null)) {
    if ((n('Trafico') ?? 0) + (n('TraficoEvasores') ?? 0) + (n('TraficoExentos787') ?? 0) !== n('TraficoTotal')) {
      avisos.push('TraficoTotal != Trafico+TraficoEvasores+TraficoExentos787')
    }
  }
  if ([n('Recaudo'), n('RecaudoEvasores'), n('RecaudoTotal')].every((v) => v !== null)) {
    if ((n('Recaudo') ?? 0) + (n('RecaudoEvasores') ?? 0) !== n('RecaudoTotal')) {
      avisos.push('RecaudoTotal != Recaudo+RecaudoEvasores')
    }
  }
  return { fila, errores, avisos }
}

export function firmaFila(fila: FilaDetalle): string {
  return CAMPOS_COMPARACION.map((c) => fila[c] ?? '').join('\u001f')
}

export function claveColumna(nombre: unknown): string {
  return String(nombre ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s_]/g, '')
}

/** Mapa índice de columna → campo canónico, a partir de los encabezados. */
export function mapearColumnas(encabezados: unknown[]): Map<number, string> {
  const mapa = new Map<number, string>()
  const usados = new Set<string>()
  encabezados.forEach((nombre, idx) => {
    const canon = ALIAS[claveColumna(nombre)]
    if (canon && !usados.has(canon)) {
      mapa.set(idx, canon)
      usados.add(canon)
    }
  })
  return mapa
}

export function columnasFaltantes(mapa: Map<number, string>): string[] {
  const presentes = new Set(mapa.values())
  return CAMPOS_REQUERIDOS.filter((c) => !presentes.has(c))
}

// ── Conciliación ─────────────────────────────────────────────────────────────

function agrupar(
  filas: FilaDetalle[],
  indices: Iterable<number>,
  clave: string[],
): Map<string, number[]> {
  const grupos = new Map<string, number[]>()
  for (const i of indices) {
    const llave = clave.map((c) => filas[i][c] ?? '').join('\u001f')
    const grupo = grupos.get(llave)
    if (grupo) grupo.push(i)
    else grupos.set(llave, [i])
  }
  return grupos
}

export function conciliar(
  historico: FilaDetalle[],
  informe: FilaDetalle[],
  inconsistentesCantidad = 0,
): ResultadoConciliacion {
  const viejos = new Set(historico.map((_, i) => i))
  const nuevosIdx = new Set(informe.map((_, i) => i))

  // Nivel 0 — identidad exacta de contenido (multiconjunto)
  const sigViejos = agrupar(historico, viejos, [...CAMPOS_COMPARACION])
  const sigNuevos = agrupar(informe, nuevosIdx, [...CAMPOS_COMPARACION])
  let identicos = 0
  sigViejos.forEach((listaVieja, sig) => {
    const listaNueva = sigNuevos.get(sig)
    if (!listaNueva) return
    const pares = Math.min(listaVieja.length, listaNueva.length)
    identicos += pares
    for (let k = 0; k < pares; k += 1) {
      viejos.delete(listaVieja[k])
      nuevosIdx.delete(listaNueva[k])
    }
  })

  const modificados: Modificado[] = []
  const ambiguos: Ambiguo[] = []
  const viejosAmbiguos = new Set<number>()

  const registrarModificado = (i: number, j: number, nivel: string) => {
    const campos: CampoModificado[] = []
    for (const c of CAMPOS_COMPARACION) {
      if (historico[i][c] !== informe[j][c]) {
        campos.push({ campo: c, antes: historico[i][c] ?? '', despues: informe[j][c] ?? '' })
      }
    }
    modificados.push({ idxHistorico: i, idxInforme: j, nivel, antes: historico[i], despues: informe[j], campos })
    viejos.delete(i)
    nuevosIdx.delete(j)
  }

  const registrarAmbiguo = (j: number, nivel: string, motivo: string, candidatas: number) => {
    ambiguos.push({ idxInforme: j, fila: informe[j], nivel, motivo, candidatas })
    nuevosIdx.delete(j)
  }

  for (const nivel of NIVELES) {
    if (viejos.size === 0 || nuevosIdx.size === 0) break
    const gv = agrupar(historico, viejos, nivel.clave)
    const gn = agrupar(informe, nuevosIdx, nivel.clave)
    const llaves = [...gv.keys()].filter((k) => gn.has(k)).sort()
    for (const llave of llaves) {
      const ov = gv.get(llave) ?? []
      const nv = gn.get(llave) ?? []
      if (ov.length === 1 && nv.length === 1) {
        registrarModificado(ov[0], nv[0], nivel.nombre)
      } else if (nivel.subclave && ov.length === nv.length) {
        const sv = agrupar(historico, ov, nivel.subclave)
        const sn = agrupar(informe, nv, nivel.subclave)
        ;[...sv.keys()].filter((k) => sn.has(k)).sort().forEach((k2) => {
          const lov = sv.get(k2) ?? []
          const lnv = sn.get(k2) ?? []
          if (lov.length === 1 && lnv.length === 1 && viejos.has(lov[0]) && nuevosIdx.has(lnv[0])) {
            registrarModificado(lov[0], lnv[0], `${nivel.nombre} + subllave ${(nivel.subclave ?? []).join('+')}`)
          }
        })
        nv.forEach((j) => {
          if (nuevosIdx.has(j)) {
            registrarAmbiguo(j, nivel.nombre,
              `Grupo ${nivel.nombre} con ${ov.length} filas históricas y ${nv.length} del informe sin emparejamiento único por ${nivel.subclave?.join('+')}`,
              ov.length)
          }
        })
        ov.forEach((i) => {
          if (viejos.has(i)) { viejos.delete(i); viejosAmbiguos.add(i) }
        })
      } else {
        nv.forEach((j) => {
          if (nuevosIdx.has(j)) {
            registrarAmbiguo(j, nivel.nombre,
              `Llave ${nivel.nombre} no inequívoca: ${ov.length} filas históricas frente a ${nv.length} del informe para la misma llave`,
              ov.length)
          }
        })
        ov.forEach((i) => {
          if (viejos.has(i)) { viejos.delete(i); viejosAmbiguos.add(i) }
        })
      }
    }
  }

  const orden = (f: FilaDetalle) =>
    [f.Periodo, f.IdPeaje, f.IdReporte, f.IdCategoriaTarifa, f.FechaDesde].join('\u001f')
  const nuevos = [...nuevosIdx].map((j) => informe[j]).sort((a, b) => (orden(a) < orden(b) ? -1 : 1))
  const ausentes = [...viejos, ...viejosAmbiguos]
    .map((i) => historico[i])
    .sort((a, b) => (orden(a) < orden(b) ? -1 : orden(a) > orden(b) ? 1 : 0))
  modificados.sort((a, b) => {
    const oa = orden(informe[a.idxInforme]); const ob = orden(informe[b.idxInforme])
    return oa < ob ? -1 : oa > ob ? 1 : 0
  })
  ambiguos.sort((a, b) => (orden(a.fila) < orden(b.fila) ? -1 : 1))

  const periodoDe = (filas: FilaDetalle[]) =>
    filas.reduce((max, f) => (f.Periodo > max ? f.Periodo : max), '')
  const idsHistorico = new Set(historico.map((f) => f.IdReporte))
  const idsNuevos = [...new Set(informe.map((f) => f.IdReporte))]
    .filter((id) => !idsHistorico.has(id))
    .sort((a, b) => (Number(a) || 0) - (Number(b) || 0))

  return {
    resumen: {
      registrosHistorico: historico.length,
      registrosInforme: informe.length,
      identicos,
      nuevos: nuevos.length,
      modificados: modificados.length,
      ausentesConservados: ausentes.length,
      ambiguos: ambiguos.length,
      inconsistentes: inconsistentesCantidad,
      periodoCorte: periodoDe(informe),
      periodoMaxConsolidado: periodoDe(historico),
      idsReporteNuevos: idsNuevos,
    },
    modificados,
    nuevos,
    ausentes,
    ambiguos,
  }
}

/** Aplica una conciliación validada: reemplaza modificados, anexa nuevos,
 *  conserva ausentes y deja fuera ambiguos e inconsistentes. */
export function aplicarConciliacion(
  historico: FilaDetalle[],
  resultado: ResultadoConciliacion,
): FilaDetalle[] {
  const filas = historico.map((f) => ({ ...f }))
  for (const mod of resultado.modificados) {
    filas[mod.idxHistorico] = { ...mod.despues }
  }
  for (const fila of resultado.nuevos) filas.push({ ...fila })
  return filas
}

// ── CSV ──────────────────────────────────────────────────────────────────────

/** Parser CSV (comillas y saltos entrecomillados) con delimitador configurable. */
export function parsearCSV(texto: string, delimitador = ','): string[][] {
  const filas: string[][] = []
  let fila: string[] = []
  let campo = ''
  let enComillas = false
  const limpia = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto
  for (let i = 0; i < limpia.length; i += 1) {
    const ch = limpia[i]
    if (enComillas) {
      if (ch === '"') {
        if (limpia[i + 1] === '"') { campo += '"'; i += 1 } else enComillas = false
      } else campo += ch
    } else if (ch === '"') {
      enComillas = true
    } else if (ch === delimitador) {
      fila.push(campo); campo = ''
    } else if (ch === '\n') {
      fila.push(campo); campo = ''
      filas.push(fila); fila = []
    } else if (ch !== '\r') {
      campo += ch
    }
  }
  if (campo !== '' || fila.length > 0) {
    fila.push(campo)
    filas.push(fila)
  }
  return filas.filter((f) => f.some((c) => c.trim() !== ''))
}

export function serializarCSV(filas: FilaDetalle[], campos: readonly string[]): string {
  const celda = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const lineas = [campos.join(',')]
  for (const f of filas) lineas.push(campos.map((c) => celda(String(f[c] ?? ''))).join(','))
  return `${lineas.join('\n')}\n`
}

export function crudasDesdeMatriz(matriz: string[][]): Record<string, unknown>[] {
  if (matriz.length === 0) return []
  const mapa = mapearColumnas(matriz[0])
  const faltan = columnasFaltantes(mapa)
  if (faltan.length > 0) {
    throw new Error(`Faltan columnas requeridas en el detalle: ${faltan.join(', ')}`)
  }
  const crudas: Record<string, unknown>[] = []
  for (let r = 1; r < matriz.length; r += 1) {
    const registro: Record<string, unknown> = {}
    mapa.forEach((campo, idx) => { registro[campo] = matriz[r][idx] ?? '' })
    crudas.push(registro)
  }
  return crudas
}

export function descargarArchivo(nombre: string, contenido: Blob | string, tipo = 'text/plain;charset=utf-8') {
  const blob = contenido instanceof Blob ? contenido : new Blob([contenido], { type: tipo })
  const url = URL.createObjectURL(blob)
  const enlace = document.createElement('a')
  enlace.href = url
  enlace.download = nombre
  document.body.appendChild(enlace)
  enlace.click()
  enlace.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export async function sha256DeBuffer(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256DeTexto(texto: string): Promise<string> {
  return sha256DeBuffer(new TextEncoder().encode(texto).buffer as ArrayBuffer)
}

// ── Contraste contra la hoja de encabezado ───────────────────────────────────

export function contrasteEncabezado(
  encabezado: Record<string, unknown>[] | null,
  informe: FilaDetalle[],
): { estado: string; detalle: string } {
  if (!encabezado || encabezado.length === 0) {
    return { estado: 'SIN_ENCABEZADO', detalle: 'El informe no trae hoja de encabezado interpretable.' }
  }
  const columnas = Object.keys(encabezado[0])
  const colId = columnas.find((c) => ALIAS[claveColumna(c)] === 'IdReporte')
  const buscar = (...fragmentos: string[]) =>
    columnas.find((c) => fragmentos.every((fr) => claveColumna(c).includes(fr)))
  const colTraf = buscar('trafico', 'total')
  const colRec = buscar('recaudo', 'total')
  if (!colId || !colTraf || !colRec) {
    return { estado: 'NO_INTERPRETABLE', detalle: `No se identificaron IdReporte/totales en el encabezado: ${columnas.join(', ')}` }
  }
  const calculado = new Map<string, { trafico: number; recaudo: number }>()
  for (const f of informe) {
    const actual = calculado.get(f.IdReporte) ?? { trafico: 0, recaudo: 0 }
    actual.trafico += Number(f.TraficoTotal || 0)
    actual.recaudo += Number(f.RecaudoTotal || 0)
    calculado.set(f.IdReporte, actual)
  }
  let diferencias = 0
  for (const filaEnc of encabezado) {
    let rid = ''
    try { rid = normalizarNumero(filaEnc[colId]) } catch { diferencias += 1; continue }
    const calc = calculado.get(rid)
    if (!calc) { diferencias += 1; continue }
    const tt = Number(normalizarNumero(filaEnc[colTraf]) || 0)
    const tr = Number(normalizarNumero(filaEnc[colRec]) || 0)
    if (tt !== calc.trafico || tr !== calc.recaudo) diferencias += 1
  }
  return {
    estado: diferencias === 0 ? 'OK' : 'DIFERENCIAS',
    detalle: diferencias === 0
      ? `Encabezado concilia con el detalle en ${encabezado.length} reportes.`
      : `${diferencias} reportes del encabezado no concilian con la suma del detalle.`,
  }
}

// ── Agregados web ────────────────────────────────────────────────────────────

export interface AgregadoMensualBase {
  periodo: string
  registros: number
  trafico: number
  trafico_evasores: number
  trafico_exentos_787: number
  trafico_total: number
  recaudo: number
  recaudo_evasores: number
  recaudo_total: number
  tpdm_suma_categoria: number
  cantidad_reportes: number
  ids_reporte: number[]
}
export type AgregadoNacional = AgregadoMensualBase
export interface AgregadoPeaje extends AgregadoMensualBase { id_peaje: string; peaje: string }
export interface AgregadoProyecto extends AgregadoMensualBase { proyecto: string }
export interface AgregadoCategoria extends AgregadoMensualBase { categoria: string }

interface Acumulado {
  registros: number; trafico: number; traficoEvasores: number; traficoExentos: number
  traficoTotal: number; recaudo: number; recaudoEvasores: number; recaudoTotal: number
  tpdm: number; ids: Set<number>
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function generarAgregados(filas: FilaDetalle[]): {
  nacional: AgregadoNacional[]
  peaje: AgregadoPeaje[]
  proyecto: AgregadoProyecto[]
  categoria: AgregadoCategoria[]
} {
  const nuevo = (): Acumulado => ({
    registros: 0, trafico: 0, traficoEvasores: 0, traficoExentos: 0, traficoTotal: 0,
    recaudo: 0, recaudoEvasores: 0, recaudoTotal: 0, tpdm: 0, ids: new Set(),
  })
  const dimensiones = {
    nacional: new Map<string, Acumulado>(),
    peaje: new Map<string, Acumulado>(),
    proyecto: new Map<string, Acumulado>(),
    categoria: new Map<string, Acumulado>(),
  }
  const nombresPeaje = new Map<string, string>()
  const acumular = (mapa: Map<string, Acumulado>, llave: string, f: FilaDetalle) => {
    let a = mapa.get(llave)
    if (!a) { a = nuevo(); mapa.set(llave, a) }
    a.registros += 1
    a.trafico += Number(f.Trafico || 0)
    a.traficoEvasores += Number(f.TraficoEvasores || 0)
    a.traficoExentos += Number(f.TraficoExentos787 || 0)
    a.traficoTotal += Number(f.TraficoTotal || 0)
    a.recaudo += Number(f.Recaudo || 0)
    a.recaudoEvasores += Number(f.RecaudoEvasores || 0)
    a.recaudoTotal += Number(f.RecaudoTotal || 0)
    a.tpdm += Number(f.TPDM || 0)
    a.ids.add(Number(f.IdReporte))
  }
  for (const f of filas) {
    nombresPeaje.set(f.IdPeaje, f.Peaje)
    acumular(dimensiones.nacional, f.Periodo, f)
    acumular(dimensiones.peaje, `${f.Periodo}\u001f${f.IdPeaje}`, f)
    acumular(dimensiones.proyecto, `${f.Periodo}\u001f${f.Proyecto}`, f)
    acumular(dimensiones.categoria, `${f.Periodo}\u001f${f.IdCategoriaTarifa}`, f)
  }
  const base = (periodo: string, a: Acumulado): AgregadoMensualBase => ({
    periodo,
    registros: a.registros,
    trafico: a.trafico,
    trafico_evasores: a.traficoEvasores,
    trafico_exentos_787: a.traficoExentos,
    trafico_total: a.traficoTotal,
    recaudo: a.recaudo,
    recaudo_evasores: a.recaudoEvasores,
    recaudo_total: a.recaudoTotal,
    tpdm_suma_categoria: a.tpdm,
    cantidad_reportes: a.ids.size,
    ids_reporte: [...a.ids].sort((x, y) => x - y),
  })
  const dividir = (llave: string): [string, string] => {
    const corte = llave.indexOf('\u001f')
    return [llave.slice(0, corte), llave.slice(corte + 1)]
  }
  const nacional = [...dimensiones.nacional.entries()]
    .sort(([a], [b]) => cmpStr(a, b))
    .map(([periodo, a]) => base(periodo, a))
  const peaje = [...dimensiones.peaje.entries()]
    .sort(([a], [b]) => cmpStr(a, b))
    .map(([llave, a]) => {
      const [periodo, id] = dividir(llave)
      return { ...base(periodo, a), id_peaje: id, peaje: nombresPeaje.get(id) ?? '' }
    })
  const proyecto = [...dimensiones.proyecto.entries()]
    .sort(([a], [b]) => cmpStr(a, b))
    .map(([llave, a]) => {
      const [periodo, nombre] = dividir(llave)
      return { ...base(periodo, a), proyecto: nombre }
    })
  const categoria = [...dimensiones.categoria.entries()]
    .sort(([a], [b]) => cmpStr(a, b))
    .map(([llave, a]) => {
      const [periodo, nombre] = dividir(llave)
      return { ...base(periodo, a), categoria: nombre }
    })
  return { nacional, peaje, proyecto, categoria }
}
