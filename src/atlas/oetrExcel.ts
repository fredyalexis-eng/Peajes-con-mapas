// Lectura del Excel mensual acumulado de la OETR en el navegador.
// La librería `xlsx` (SheetJS) se carga de forma diferida: solo pesa cuando
// se abre la administración de fuentes, nunca en la carga inicial del mapa.
// Las celdas de fecha se leen como número serial y las convierte
// `normalizarFecha` (determinista, sin deriva por zona horaria).

import {
  columnasFaltantes,
  mapearColumnas,
  type FilaDetalle,
} from './oetrReconciliation'

export interface InformeLeido {
  crudas: Record<string, unknown>[]
  encabezado: Record<string, unknown>[] | null
  meta: {
    formato: 'xlsx'
    hojaDetalle: string
    hojaEncabezado: string | null
    hojas: string[]
    filasDetalle: number
    filasEncabezado: number
  }
}

const sinAcentos = (texto: string) =>
  texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Lee el .xlsx y devuelve filas crudas por campo canónico (sin normalizar). */
export async function leerInformeExcel(archivo: File): Promise<InformeLeido> {
  const XLSX = await import('xlsx')
  const buffer = await archivo.arrayBuffer()
  let libro: ReturnType<typeof XLSX.read>
  try {
    libro = XLSX.read(buffer, { type: 'array' })
  } catch (error) {
    throw new Error(
      `No se pudo abrir el Excel (${error instanceof Error ? error.message : String(error)}). ` +
      'Si el archivo viene de una exportación especial, guarde la hoja «DetalleReporte» como CSV y cárguelo como CSV.',
    )
  }
  const nombres = libro.SheetNames
  const elegir = (fragmento: string, defecto: number | null) => {
    const encontrada = nombres.find((n) => sinAcentos(n).includes(fragmento))
    if (encontrada) return encontrada
    return defecto !== null && nombres.length > defecto ? nombres[defecto] : null
  }
  const nombreDetalle = elegir('detalle', nombres.length > 1 ? 1 : 0) ?? nombres[0]
  const nombreEncabezado = elegir('encabezado', null)
  if (!nombreDetalle) throw new Error('El libro no contiene hojas legibles.')

  const matrizDetalle = XLSX.utils.sheet_to_json<unknown[]>(libro.Sheets[nombreDetalle], {
    header: 1, raw: true, defval: '', blankrows: false,
  })
  if (matrizDetalle.length === 0) throw new Error(`La hoja de detalle «${nombreDetalle}» está vacía.`)
  const mapa = mapearColumnas(matrizDetalle[0])
  const faltan = columnasFaltantes(mapa)
  if (faltan.length > 0) {
    throw new Error(
      `La hoja «${nombreDetalle}» no tiene las columnas de negocio requeridas: ${faltan.join(', ')}. ` +
      'Verifique que sea el informe mensual OETR (DetalleReporte).',
    )
  }
  const crudas: Record<string, unknown>[] = []
  for (let r = 1; r < matrizDetalle.length; r += 1) {
    const registro: Record<string, unknown> = {}
    mapa.forEach((campo, idx) => { registro[campo] = matrizDetalle[r][idx] ?? '' })
    crudas.push(registro)
  }

  let encabezado: Record<string, unknown>[] | null = null
  if (nombreEncabezado) {
    const matriz = XLSX.utils.sheet_to_json<unknown[]>(libro.Sheets[nombreEncabezado], {
      header: 1, raw: true, defval: '', blankrows: false,
    })
    if (matriz.length > 0) {
      const claves = matriz[0].map((c) => String(c ?? '').trim())
      encabezado = matriz.slice(1).map((fila) => {
        const registro: Record<string, unknown> = {}
        claves.forEach((clave, idx) => { registro[clave] = fila[idx] ?? '' })
        return registro
      })
    }
  }

  return {
    crudas,
    encabezado,
    meta: {
      formato: 'xlsx',
      hojaDetalle: nombreDetalle,
      hojaEncabezado: nombreEncabezado,
      hojas: nombres,
      filasDetalle: crudas.length,
      filasEncabezado: encabezado?.length ?? 0,
    },
  }
}

export type { FilaDetalle }
