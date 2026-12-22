// ATLAS ANI AVANZA · Capa de datos para la exploración territorial continua.
//
// Lee exclusivamente los archivos ya publicados y validados en public/datos/.
// No calcula nada que no se derive de esos archivos:
//  - Tráfico y recaudo anuales = suma de los agregados mensuales por periodo
//    (los informes OETR son acumulados; los agregados mensuales ya son el
//    detalle mensual depurado, por eso se suman meses, nunca cortes).
//  - 2026 es parcial (ene–sep): se marca parcial y jamás se anualiza.
//  - TPDM = promedio de (tráfico_total del mes / días del mes) en los meses
//    con dato. Nunca un total anual dividido entre 365.
//  - Las estaciones sin coordenadas existen en todos los indicadores; la
//    falta de geometría solo afecta su representación en el mapa.
//  - Departamento de una estación: solo la referencia geográfica ANI
//    validada del catálogo (`VALIDADA_ID_NOMBRE`). Sin referencia validada
//    no se atribuye territorio.
//  - Proyecto de una estación (para listas de corredor): el
//    `proyecto_reportado` de la capa geográfica ANI, etiquetado como
//    referencia actual; el catálogo mantiene la relación contractual
//    histórica como PENDIENTE_VALIDACION_TEMPORAL.

import { parsearCSV, type EstadoOETRActual } from './oetrReconciliation'

export interface FilaMensual {
  periodo: string // YYYY-MM
  trafico: number
  recaudo: number
  registros: number
}

export interface PeajeCatalogo {
  idPeaje: string
  nombre: string
  alias: string[]
  inicio: string | null
  fin: string | null
  mesesHistorico: number | null
  validada: boolean
  estadoGeo: string
  lat: number | null
  lon: number | null
  departamento: string | null
  municipio: string | null
  proyectoReportado: string | null
  codigoAnterior: string | null
}

export interface CorredorGeo {
  codigo: string
  nombre: string
  estado: string | null
  concesionario: string | null
}

export interface DatosAtlas {
  anios: number[]
  nacional: FilaMensual[]
  peajeSeries: Map<string, FilaMensual[]>
  proyectoSeries: Map<string, FilaMensual[]>
  catalogo: PeajeCatalogo[]
  porIdPeaje: Map<string, PeajeCatalogo>
  departamentos: string[]
  peajesPorDepartamento: Map<string, PeajeCatalogo[]>
  geoCorredores: CorredorGeo[]
  // proyecto mensual (nombre) -> corredor geojson coincidente por nombre normalizado
  geoPorProyecto: Map<string, CorredorGeo>
  // nombreNormalizado(proyectoReportado) -> estaciones validadas asociadas
  estacionesPorProyectoNorm: Map<string, PeajeCatalogo[]>
  estadoActual: EstadoOETRActual | null
  libro: Array<Record<string, string>>
}

export interface ResumenAnio {
  trafico: number
  recaudo: number
  meses: number
  parcial: boolean
  tpdm: number | null
}

export interface SerieAnual {
  anio: number
  trafico: number | null
  recaudo: number | null
  tpdm: number | null
  meses: number
  parcial: boolean
}

export type Relato = 'trafico' | 'recaudo'

/** Normalización para emparejar nombres entre fuentes (sin validez contractual). */
export function normalizarEtiqueta(texto: string | null | undefined): string {
  if (!texto) return ''
  const ascii = texto.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const tokens = ascii.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  while (tokens.length > 0 && (tokens[0] === 'app' || tokens[0] === 'ip')) tokens.shift()
  return tokens.join(' ')
}

export function diasEnMes(periodo: string): number {
  const [anio, mes] = periodo.split('-').map(Number)
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate()
}

export function anioDe(periodo: string): number {
  return Number(periodo.slice(0, 4))
}

export function resumenAnio(filas: FilaMensual[] | undefined, anio: number): ResumenAnio {
  const delAnio = (filas ?? []).filter((f) => anioDe(f.periodo) === anio)
  let tpdm: number | null = null
  if (delAnio.length > 0) {
    const suma = delAnio.reduce((acc, f) => acc + f.trafico / diasEnMes(f.periodo), 0)
    tpdm = Math.round(suma / delAnio.length)
  }
  return {
    trafico: delAnio.reduce((acc, f) => acc + f.trafico, 0),
    recaudo: delAnio.reduce((acc, f) => acc + f.recaudo, 0),
    meses: delAnio.length,
    parcial: delAnio.length > 0 && delAnio.length < 12,
    tpdm,
  }
}

export function serieAnual(
  filas: FilaMensual[] | undefined,
  anios: number[],
): SerieAnual[] {
  return anios.map((anio) => {
    const r = resumenAnio(filas, anio)
    return {
      anio,
      trafico: r.meses > 0 ? r.trafico : null,
      recaudo: r.meses > 0 ? r.recaudo : null,
      tpdm: r.tpdm,
      meses: r.meses,
      parcial: r.parcial,
    }
  })
}

/** Suma varias series mensuales por periodo (p. ej. estaciones de un departamento). */
export function sumarSeries(series: FilaMensual[][]): FilaMensual[] {
  const mapa = new Map<string, FilaMensual>()
  for (const serie of series) {
    for (const fila of serie) {
      const previa = mapa.get(fila.periodo)
      if (previa) {
        previa.trafico += fila.trafico
        previa.recaudo += fila.recaudo
        previa.registros += fila.registros
      } else {
        mapa.set(fila.periodo, { ...fila })
      }
    }
  }
  return [...mapa.values()].sort((a, b) => a.periodo.localeCompare(b.periodo))
}

export function rankingProyectos(
  datos: DatosAtlas,
  anio: number,
  relato: Relato,
  limite = 6,
): Array<{ nombre: string; valor: number }> {
  const valores: Array<{ nombre: string; valor: number }> = []
  for (const [nombre, filas] of datos.proyectoSeries) {
    const r = resumenAnio(filas, anio)
    const valor = relato === 'trafico' ? r.trafico : r.recaudo
    if (r.meses > 0) valores.push({ nombre, valor })
  }
  valores.sort((a, b) => b.valor - a.valor)
  return valores.slice(0, limite)
}

const fmtEntero = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 })
export const formatearEntero = (v: number | null | undefined): string =>
  v === null || v === undefined ? 'Sin dato' : fmtEntero.format(Math.round(v))

export const formatearMoneda = (v: number | null | undefined): string =>
  v === null || v === undefined ? 'Sin dato' : `$ ${fmtEntero.format(Math.round(v))}`

export const formatearCompacto = (v: number): string =>
  new Intl.NumberFormat('es-CO', { notation: 'compact', maximumFractionDigits: 1 }).format(v)

export function variacionPct(actual: number | null, previo: number | null): number | null {
  if (actual === null || previo === null || previo === 0) return null
  return (actual - previo) / Math.abs(previo)
}

interface FilaCruda {
  periodo?: string
  trafico_total?: number
  recaudo_total?: number
  registros?: number
  id_peaje?: string | number
  proyecto?: string
  [k: string]: unknown
}

function aFilas(crudas: unknown): FilaMensual[] {
  if (!Array.isArray(crudas)) return []
  const filas: FilaMensual[] = []
  for (const c of crudas as FilaCruda[]) {
    if (!c.periodo) continue
    filas.push({
      periodo: c.periodo,
      trafico: Number(c.trafico_total ?? 0),
      recaudo: Number(c.recaudo_total ?? 0),
      registros: Number(c.registros ?? 0),
    })
  }
  filas.sort((a, b) => a.periodo.localeCompare(b.periodo))
  return filas
}

interface PeajeCrudo {
  id_peaje?: string | number
  nombre_referencia_oetr?: string
  nombres_alias?: string[]
  historico_oetr?: { periodo_inicial?: string; periodo_final?: string; cantidad_meses?: number }
  catalogo_anterior?: { codigo?: string }
  referencia_geografica_ani?: {
    existe?: boolean
    departamento?: string
    municipio?: string
    proyecto_reportado?: string
    longitud?: number
    latitud?: number
    estado_georreferenciacion?: string
  } | null
}

async function leerJson<T>(recurso: (r: string) => string, ruta: string): Promise<T> {
  const resp = await fetch(recurso(ruta))
  if (!resp.ok) throw new Error(`HTTP ${resp.status} en ${ruta}`)
  return (await resp.json()) as T
}

async function leerJsonOpcional<T>(
  recurso: (r: string) => string,
  ruta: string,
): Promise<T | null> {
  try {
    return await leerJson<T>(recurso, ruta)
  } catch {
    return null
  }
}

export async function cargarDatosAtlas(
  recurso: (ruta: string) => string,
): Promise<DatosAtlas> {
  const [nacionalCrudo, peajeCrudo, proyectoCrudo, catalogoCrudo, geoCrudo, estadoActual, libroTexto] =
    await Promise.all([
      leerJson<unknown>(recurso, 'datos/oetr/oetr_mensual_nacional.json'),
      leerJson<unknown>(recurso, 'datos/oetr/oetr_mensual_peaje.json'),
      leerJson<unknown>(recurso, 'datos/oetr/oetr_mensual_proyecto.json'),
      leerJson<{ peajes?: PeajeCrudo[] }>(recurso, 'datos/catalogo_peajes_integrado.json'),
      leerJsonOpcional<{ features?: Array<{ properties?: Record<string, unknown> }> }>(
        recurso,
        'datos/ConcesionesCarreteras.min.geojson',
      ),
      leerJsonOpcional<EstadoOETRActual>(recurso, 'datos/oetr/oetr_estado_actual.json'),
      fetch(recurso('datos/oetr/oetr_historico_versiones.csv'))
        .then((r) => (r.ok ? r.text() : ''))
        .catch(() => ''),
    ])

  const nacional = aFilas(nacionalCrudo)

  const peajeSeries = new Map<string, FilaMensual[]>()
  if (Array.isArray(peajeCrudo)) {
    const porId = new Map<string, FilaMensual[]>()
    for (const c of peajeCrudo as FilaCruda[]) {
      const id = c.id_peaje === undefined ? '' : String(c.id_peaje)
      if (!id || !c.periodo) continue
      const lista = porId.get(id) ?? []
      lista.push({
        periodo: c.periodo,
        trafico: Number(c.trafico_total ?? 0),
        recaudo: Number(c.recaudo_total ?? 0),
        registros: Number(c.registros ?? 0),
      })
      porId.set(id, lista)
    }
    for (const [id, lista] of porId) {
      lista.sort((a, b) => a.periodo.localeCompare(b.periodo))
      peajeSeries.set(id, lista)
    }
  }

  const proyectoSeries = new Map<string, FilaMensual[]>()
  if (Array.isArray(proyectoCrudo)) {
    const porNombre = new Map<string, FilaMensual[]>()
    for (const c of proyectoCrudo as FilaCruda[]) {
      if (!c.proyecto || !c.periodo) continue
      const lista = porNombre.get(c.proyecto) ?? []
      lista.push({
        periodo: c.periodo,
        trafico: Number(c.trafico_total ?? 0),
        recaudo: Number(c.recaudo_total ?? 0),
        registros: Number(c.registros ?? 0),
      })
      porNombre.set(c.proyecto, lista)
    }
    for (const [nombre, lista] of porNombre) {
      lista.sort((a, b) => a.periodo.localeCompare(b.periodo))
      proyectoSeries.set(nombre, lista)
    }
  }

  const catalogo: PeajeCatalogo[] = (catalogoCrudo.peajes ?? []).map((p) => {
    const ref = p.referencia_geografica_ani ?? null
    const validada =
      ref?.existe === true && ref?.estado_georreferenciacion === 'VALIDADA_ID_NOMBRE'
    return {
      idPeaje: String(p.id_peaje ?? ''),
      nombre: p.nombre_referencia_oetr ?? '',
      alias: p.nombres_alias ?? [],
      inicio: p.historico_oetr?.periodo_inicial ?? null,
      fin: p.historico_oetr?.periodo_final ?? null,
      mesesHistorico: p.historico_oetr?.cantidad_meses ?? null,
      validada,
      estadoGeo: ref?.estado_georreferenciacion ?? 'PENDIENTE_GEORREFERENCIACION',
      lat: validada && typeof ref?.latitud === 'number' ? ref.latitud : null,
      lon: validada && typeof ref?.longitud === 'number' ? ref.longitud : null,
      departamento: validada ? (ref?.departamento ?? null) : null,
      municipio: validada ? (ref?.municipio ?? null) : null,
      proyectoReportado: validada ? (ref?.proyecto_reportado ?? null) : null,
      codigoAnterior: p.catalogo_anterior?.codigo ?? null,
    }
  })

  const porIdPeaje = new Map(catalogo.map((p) => [p.idPeaje, p]))

  const departamentosSet = new Set<string>()
  const peajesPorDepartamento = new Map<string, PeajeCatalogo[]>()
  for (const p of catalogo) {
    if (p.validada && p.departamento) {
      departamentosSet.add(p.departamento)
      const lista = peajesPorDepartamento.get(p.departamento) ?? []
      lista.push(p)
      peajesPorDepartamento.set(p.departamento, lista)
    }
  }
  const departamentos = [...departamentosSet].sort((a, b) => a.localeCompare(b, 'es'))

  const geoCorredores: CorredorGeo[] = (geoCrudo?.features ?? []).map((f) => {
    const props = f.properties ?? {}
    return {
      codigo: String(props.COD_PR_IRE ?? ''),
      nombre: String(props.NOMBRE ?? ''),
      estado: props.ESTADO ? String(props.ESTADO) : null,
      concesionario: props.CCNARIO ? String(props.CCNARIO) : null,
    }
  })

  const geoPorNorm = new Map<string, CorredorGeo>()
  for (const g of geoCorredores) {
    const clave = normalizarEtiqueta(g.nombre)
    if (clave && !geoPorNorm.has(clave)) geoPorNorm.set(clave, g)
  }
  const geoPorProyecto = new Map<string, CorredorGeo>()
  for (const nombre of proyectoSeries.keys()) {
    const g = geoPorNorm.get(normalizarEtiqueta(nombre))
    if (g) geoPorProyecto.set(nombre, g)
  }

  const estacionesPorProyectoNorm = new Map<string, PeajeCatalogo[]>()
  for (const p of catalogo) {
    if (p.validada && p.proyectoReportado) {
      const clave = normalizarEtiqueta(p.proyectoReportado)
      const lista = estacionesPorProyectoNorm.get(clave) ?? []
      lista.push(p)
      estacionesPorProyectoNorm.set(clave, lista)
    }
  }

  const aniosSet = new Set<number>()
  for (const f of nacional) aniosSet.add(anioDe(f.periodo))
  const anios = [...aniosSet].sort((a, b) => a - b)

  let libro: Array<Record<string, string>> = []
  if (libroTexto) {
    const matriz = parsearCSV(libroTexto)
    if (matriz.length > 1) {
      const encabezado = matriz[0]
      libro = matriz.slice(1).map((fila) => {
        const obj: Record<string, string> = {}
        encabezado.forEach((col, i) => {
          obj[col] = fila[i] ?? ''
        })
        return obj
      })
    }
  }

  return {
    anios,
    nacional,
    peajeSeries,
    proyectoSeries,
    catalogo,
    porIdPeaje,
    departamentos,
    peajesPorDepartamento,
    geoCorredores,
    geoPorProyecto,
    estacionesPorProyectoNorm,
    estadoActual,
    libro,
  }
}
