import { UrlTemplateImageryProvider, PostProcessStage } from 'cesium'

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Viewer,
  Cartesian3,
  BoundingSphere,
  Cartographic,
  Rectangle,
  SceneMode,
  Entity,
  GeoJsonDataSource,
  Color,
  CustomDataSource,
  ImageryLayer,
  LabelStyle,
  VerticalOrigin,
  Cartesian2,
  JulianDate,
  HeightReference,
  ConstantProperty,
  CesiumTerrainProvider,
  SingleTileImageryProvider,
  Math as CesiumMath,
  HeadingPitchRange,
  PolylineGlowMaterialProperty,
  ColorMaterialProperty,
  BillboardGraphics,
  PointGraphics,
  LabelGraphics,
} from 'cesium'

import 'cesium/Build/Cesium/Widgets/widgets.css'
import './App.css'
import ObservatorioEscena from './atlas/ObservatorioEscena'
import AdminOETR from './atlas/AdminOETR'
import {
  parsearCSV,
  type AgregadoPeaje,
  type EstadoOETRActual,
} from './atlas/oetrReconciliation'

const recurso = (ruta: string) =>
  `${import.meta.env.BASE_URL}${ruta.replace(/^\/+/, '')}`

const COLOMBIA_RECTANGLE = Rectangle.fromDegrees(-82.5, -6.5, -66.0, 14.5)
const BOGOTA_RECTANGLE = Rectangle.fromDegrees(-75.5, 3.2, -72.5, 6.1)

// Ajuste rápido del tratamiento cartográfico (0 = relieve original, 1 = veladura máxima).
// Mantener entre 0.35 y 0.50 para conservar lectura de sombras y vías.
const INTENSIDAD_RELIEVE_ESMERALDA_INICIAL = 0.48

const SHADER_RELIEVE_ESMERALDA = `
  uniform sampler2D colorTexture;
  in vec2 v_textureCoordinates;
  uniform float intensity;
  void main() {
    vec4 original = texture(colorTexture, v_textureCoordinates);
    vec3 rgb = original.rgb;
    float luminancia = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    float saturacion = max(max(rgb.r, rgb.g), rgb.b) - min(min(rgb.r, rgb.g), rgb.b);
    vec3 pizarraOscura = vec3(0.110, 0.165, 0.200); // #1c2a33
    vec3 pizarraClara = vec3(0.231, 0.310, 0.357); // #3b4f5b
    vec3 baseRelieve = mix(pizarraOscura, pizarraClara, smoothstep(0.035, 0.82, luminancia));
    vec3 aguamarina = vec3(0.145, 0.690, 0.635); // aguamarina fría atenuada
    vec3 esmeralda = vec3(0.055, 0.565, 0.405); // esmeralda controlada
    vec3 veladura = mix(aguamarina, esmeralda, 0.64);
    // Menor carga cromática en sombras/llanuras; el detalle topográfico conserva contraste.
    float mascaraRelieve = smoothstep(0.045, 0.48, luminancia);
    vec3 relieveCristalino = mix(baseRelieve, veladura, 0.29 * intensity * mascaraRelieve);
    // Protege vías amarillas, trazos SIG saturados y pines claros con transición más fina.
    float preservarColor = smoothstep(0.10, 0.27, saturacion) * 0.96;
    float preservarBrillo = smoothstep(0.72, 0.91, luminancia) * 0.88;
    float conservarOriginal = clamp(max(preservarColor, preservarBrillo), 0.0, 0.94);
    vec3 resultado = mix(relieveCristalino, rgb, conservarOriginal);
    // Mezcla suave de detalle original para mantener la lectura topográfica.
    resultado = mix(resultado, rgb, 0.16 * (1.0 - intensity));
    out_FragColor = vec4(resultado, original.a);
  }
`

const ICONO_CHINCHETA_PEAJE = (() => {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 80
  const ctx = canvas.getContext('2d')!
  ctx.shadowColor = '#8DEBFF'
  ctx.shadowBlur = 0.7
  ctx.beginPath()
  ctx.moveTo(32, 76)
  ctx.bezierCurveTo(25, 62, 7, 43, 7, 25)
  ctx.arc(32, 25, 25, Math.PI, 0)
  ctx.bezierCurveTo(57, 43, 39, 62, 32, 76)
  ctx.closePath()
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.lineWidth = 1.5
  ctx.strokeStyle = '#B9F4FF'
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(32, 25, 9, 0, Math.PI * 2)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  return canvas
})()

interface Concesion {
  codigo: string
  nombre: string
  gen: string
  estado: string
  concesionario: string
  sigla: string
}

type Serie = Record<string, { t: number; r: number }>

interface OETRMensual {
  id_peaje: string | number
  peaje: string
  periodo: string
  trafico_total?: number
  recaudo_total?: number
  [key: string]: unknown
}

interface DatosTR {
  peajes: Record<string, {
    nombre: string
    idPeaje: number
    cod: string
    anios: Serie
    mensual: OETRMensual[]
  }>
}

interface PeajeANI {
  idPeaje: number
  nombre: string
  departamento: string
  municipio: string
  proyecto: string
  lat: number
  lon: number
}

interface RegistroPeaje {
  nombre: string
  idPeaje: number
  cod: string
  anios: Serie
  mensual: OETRMensual[]
  ani?: PeajeANI
}
interface EstacionDoc {
  idPeaje: number
  peaje: string
  proyecto: string
  contrato: string
  calidad: string
  lat: number
  lon: number
}

interface AuditoriaRedVial {
  features: number
  trazos: number
  invalidos: number
  duplicados: number
  transversalAmericas: number
  trazosPorCodigo: Record<string, number>
}

const fmt = new Intl.NumberFormat('es-CO', {
  maximumFractionDigits: 0,
})

const fmtNumero = (valor: number) => fmt.format(valor || 0)

// Convierte periodos OETR YYYY-MM, YYYY/MM, YYYYMM o MM/YYYY.
function extraerAnioMes(periodo: unknown): { anio: number; mes: number } | null {
  const valor = String(periodo ?? '').trim()
  let coincidencia = valor.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/)
  if (coincidencia) {
    const anio = Number(coincidencia[1]); const mes = Number(coincidencia[2])
    return mes >= 1 && mes <= 12 ? { anio, mes } : null
  }
  coincidencia = valor.match(/^(\d{4})(\d{2})$/)
  if (coincidencia) {
    const anio = Number(coincidencia[1]); const mes = Number(coincidencia[2])
    return mes >= 1 && mes <= 12 ? { anio, mes } : null
  }
  coincidencia = valor.match(/^(\d{1,2})[/-](\d{4})$/)
  if (coincidencia) {
    const mes = Number(coincidencia[1]); const anio = Number(coincidencia[2])
    return mes >= 1 && mes <= 12 ? { anio, mes } : null
  }
  return null
}
const fmtCompacto = new Intl.NumberFormat('es-CO', {
  notation: 'compact',
  maximumFractionDigits: 1,
})
const EXAGERACION_RELIEVE_INICIAL = 1.5

function texto(valor: unknown): string {
  return valor === null || valor === undefined || valor === ''
    ? 'Sin dato'
    : String(valor)
}

function normalizarClave(valor: unknown): string {
  return String(valor ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

function clavePeaje(nombre: unknown, codigo: unknown): string {
  return `${normalizarClave(nombre)}|${normalizarClave(codigo)}`
}
function propiedad(entidad: Entity, nombre: string, tiempo?: JulianDate): string {
  try {
    const propiedades = entidad.properties as any
    if (!propiedades) return 'Sin dato'
    const valorProp = propiedades[nombre]
    if (valorProp !== undefined && valorProp !== null) {
      const valor = typeof valorProp.getValue === 'function'
        ? valorProp.getValue(tiempo ?? JulianDate.now())
        : valorProp
      return texto(valor)
    }
    if (typeof propiedades.getValue === 'function') {
      const bag = propiedades.getValue(tiempo ?? JulianDate.now())
      if (bag && nombre in bag) return texto(bag[nombre])
    }
    return 'Sin dato'
  } catch {
    return 'Sin dato'
  }
}

function incorporarEstacionesDocumentales(
  fuente: GeoJsonDataSource,
  estaciones: EstacionDoc[],
  tiempo: JulianDate,
) {
  let incorporadas = 0
  let conciliadas = 0

  estaciones.forEach((estacion) => {
    const lat = Number(estacion.lat)
    const lon = Number(estacion.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
        lat < -5 || lat > 14 || lon < -82 || lon > -66) return

    const posicion = Cartesian3.fromDegrees(lon, lat)
    const existente = fuente.entities.values.find((entidad) => {
      const posicionExistente = entidad.position?.getValue(tiempo)
      return !!posicionExistente &&
        Cartesian3.distance(posicionExistente, posicion) <= 250
    })

    const detalle = [
      `ID OETR: ${texto(estacion.idPeaje)}`,
      `Proyecto: ${texto(estacion.proyecto)}`,
      `Contrato: ${texto(estacion.contrato)}`,
      `Calidad de ubicación: ${texto(estacion.calidad)}`,
    ].join('<br/>')

    if (existente) {
      const descripcionExistente = existente.description
      const descripcionActual = typeof descripcionExistente === 'string'
        ? descripcionExistente
        : descripcionExistente?.getValue(tiempo) || ''
      if (!String(descripcionActual).includes(`ID OETR: ${estacion.idPeaje}`)) {
        existente.description = [descripcionActual, detalle]
          .filter(Boolean)
          .join('<br/><br/>')
      }
      conciliadas += 1
      return
    }

    fuente.entities.add({
      name: estacion.peaje || 'Estación de peaje',
      description: detalle,
      position: posicion,
      billboard: new BillboardGraphics({
        image: new ConstantProperty(ICONO_CHINCHETA_PEAJE),
        width: new ConstantProperty(7),
        height: new ConstantProperty(9),
        verticalOrigin: new ConstantProperty(VerticalOrigin.BOTTOM),
        heightReference: new ConstantProperty(HeightReference.CLAMP_TO_GROUND),
      }),
      label: new LabelGraphics({
        text: new ConstantProperty(estacion.peaje || ''),
        font: new ConstantProperty('11px sans-serif'),
        fillColor: new ConstantProperty(Color.WHITE),
        outlineColor: new ConstantProperty(Color.BLACK),
        outlineWidth: new ConstantProperty(3),
        style: new ConstantProperty(LabelStyle.FILL_AND_OUTLINE),
        verticalOrigin: new ConstantProperty(VerticalOrigin.BOTTOM),
        pixelOffset: new ConstantProperty(new Cartesian2(0, -12)),
        show: new ConstantProperty(false),
      }),
    })
    incorporadas += 1
  })

  console.info('ATLAS: estaciones documentales integradas en Estaciones de peaje', {
    registrosDocumentales: estaciones.length,
    nuevasEstaciones: incorporadas,
    conciliadasConGeometríaExistente: conciliadas,
    totalEntidadesCapa: fuente.entities.values.length,
  })
}

function esErrorAutorizacion(error: unknown): boolean {
  const mensaje = error instanceof Error ? error.message : String(error ?? '')
  return /\b401\b|\b403\b|no autorizado|unauthorized|forbidden/i.test(mensaje)
}

function App() {
  const mapa = useRef<HTMLDivElement>(null)
  const visor = useRef<Viewer | null>(null)

  const fuenteCarreteras = useRef<CustomDataSource | null>(null)
  const fuentePeajes = useRef<GeoJsonDataSource | null>(null)
  const capaCalor = useRef<ImageryLayer | null>(null)
  const estacionesDocActual = useRef<EstacionDoc[]>([])
  const indiceTemporalActual = useRef(0)

  const entidadesPorCodigo = useRef<Map<string, Entity[]>>(new Map())
  const peajesPorCodigo = useRef<Map<string, Entity[]>>(new Map())

  // Límites departamentales IGAC: carga diferida (solo al entrar a la Escena 02)
  // para no descargar ~35 MB en el arranque de la escena nacional.
  const fuenteDepartamentos = useRef<GeoJsonDataSource | null>(null)
  const cargaLimitesPromesa = useRef<Promise<void> | null>(null)
  const [limitesListos, setLimitesListos] = useState(0)

  const [relieve, setRelieve] = useState(EXAGERACION_RELIEVE_INICIAL)
  const [intensidadRelieve, setIntensidadRelieve] = useState(INTENSIDAD_RELIEVE_ESMERALDA_INICIAL)
  const intensidadRelieveRef = useRef(INTENSIDAD_RELIEVE_ESMERALDA_INICIAL)

  const [verCarreteras, setVerCarreteras] = useState(true)
  const [verPeajes, setVerPeajes] = useState(true)

  const [concesiones, setConcesiones] = useState<Concesion[]>([])
  const [auditoriaRedVial, setAuditoriaRedVial] = useState<AuditoriaRedVial>({
    features: 0, trazos: 0, invalidos: 0, duplicados: 0, transversalAmericas: 0, trazosPorCodigo: {},
  })
  const [cantidadPeajesCapa, setCantidadPeajesCapa] = useState<number | null>(null)
  const [ocultarDuplicadosYSinEstacion, setOcultarDuplicadosYSinEstacion] = useState(false)
  const [seleccion, setSeleccion] = useState('')
  const [faseTransicion, setFaseTransicion] = useState<'idle' | 'fadeOutContext' | 'cameraFlight' | 'revealScene02' | 'returnColombia'>('idle')
  const temporizadorTransicion = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [datos, setDatos] = useState<DatosTR | null>(null)
  const [peajesANI, setPeajesANI] = useState<PeajeANI[]>([])
  const [errorPeajesANI, setErrorPeajesANI] = useState(false)
  const [, setErrorDatosOETR] = useState(false)
  const [estacionesDoc, setEstacionesDoc] = useState<EstacionDoc[]>([])
  const [anioTemporal, setAnioTemporal] = useState<number | null>(null)
  const [reproduciendoTemporal, setReproduciendoTemporal] = useState(false)
  const [relatoActivo, setRelatoActivo] = useState<'trafico' | 'recaudo'>('trafico')
  const [departamentoSeleccionado, setDepartamentoSeleccionado] = useState('')
  const [peajeIdSeleccionado, setPeajeIdSeleccionado] = useState<number | null>(null)
  const [observatorioAbierto, setObservatorioAbierto] = useState(false)
  const [adminOETRAbierto, setAdminOETRAbierto] = useState(false)
  const [estadoOETR, setEstadoOETR] = useState<EstadoOETRActual | null>(null)
  // Unidades funcionales: referencia espacial de auditoría ANI por peaje
  // (UF más cercana), etiquetada como tal; no es la capa oficial SIG de UF.
  const [ufPorPeaje, setUfPorPeaje] = useState<
    Map<number, { codigo: string; tramo: string; distancia: string; proyecto: string }>
  >(new Map())

  const [panelExplorador, setPanelExplorador] = useState(false)
  const [panelCapas, setPanelCapas] = useState(false)
  const [panelIndicadores, setPanelIndicadores] = useState(false)
  const [panelMetodologia, setPanelMetodologia] = useState(false)
  const [railColapsado, setRailColapsado] = useState(false)

  useEffect(() => () => {
    if (temporizadorTransicion.current) clearTimeout(temporizadorTransicion.current)
  }, [])

  useEffect(() => {
    const consulta = window.matchMedia('(max-width: 760px)')
    const ajustarPaneles = (evento: MediaQueryListEvent) => {
      if (evento.matches) {
        setPanelExplorador(false)
        setPanelCapas(false)
      }
    }

    consulta.addEventListener('change', ajustarPaneles)
    return () => consulta.removeEventListener('change', ajustarPaneles)
  }, [])


  const [, setEstadoMapa] = useState('Inicializando visor')
  const [, setEstadoTerreno] = useState('Pendiente')

  const [vistaMapa, setVistaMapa] = useState<'colombia' | 'bogota'>('colombia')
  const [nivelVista, setNivelVista] = useState<
    'pacifico' | 'aproximacion' | 'colombia' | 'departamento' | 'proyecto' | 'peaje'
   >('colombia')

  // ---------------------------------------------------------
  // ---------------------------------------------------------
  // CARGA DE INFORMACIÓN INTEGRADA OETR + CATÁLOGO ANI
  // ---------------------------------------------------------

  useEffect(() => {
    let cancelado = false

    async function cargar() {
      const obtenerJSON = async (ruta: string) => {
        const respuesta = await fetch(recurso(ruta))
        if (!respuesta.ok) {
          throw new Error(`HTTP ${respuesta.status}: ${ruta}`)
        }
        return respuesta.json()
      }

      try {
        const resultados = await Promise.allSettled([
          obtenerJSON('datos/oetr/oetr_mensual_peaje.json'),
          obtenerJSON('datos/catalogo_peajes_integrado.json'),
          obtenerJSON('datos/estaciones_documentales.json'),
          obtenerJSON('datos/fuentes_ani/peajes_ani.geojson'),
          obtenerJSON('datos/oetr/oetr_estado_actual.json'),
        ])

        if (cancelado) return

        // 1. HISTÓRICO ESTADÍSTICO OETR
        const oetr = resultados[0]
        const catalogoResultado = resultados[1]

        if (oetr.status === 'fulfilled' &&
            catalogoResultado.status === 'fulfilled') {
          try {
            const json: any = oetr.value
            const catalogo: any = catalogoResultado.value

            let filas: any[] = []

            if (Array.isArray(json)) {
              filas = json
            } else if (Array.isArray(json?.registros)) {
              filas = json.registros
            } else if (Array.isArray(json?.datos)) {
              filas = json.datos
            } else if (Array.isArray(json?.peajes)) {
              filas = json.peajes
            } else if (json?.peajes && typeof json.peajes === 'object') {
              filas = Object.values(json.peajes).flatMap((valor: any) =>
                Array.isArray(valor) ? valor :
                Array.isArray(valor?.mensual) ? valor.mensual : []
              )
            }

            if (!filas.length) {
              throw new Error('El archivo mensual OETR no contiene filas reconocibles.')
            }

            const catalogoPorId = new Map<string, any>(
              (Array.isArray(catalogo?.peajes) ? catalogo.peajes : [])
                .map((item: any) => [String(item.id_peaje), item])
            )

            const agrupados: Record<string, {
              nombre: string
              idPeaje: number
              cod: string
              anios: Serie
              mensual: OETRMensual[]
            }> = {}

            for (const fila of filas) {
              const id = String(fila.id_peaje ?? '').trim()
              const periodo = String(fila.periodo ?? '').trim()

              if (!id || !periodo) continue

              const idNumerico = Number(id)
              if (!Number.isInteger(idNumerico)) continue

              const referencia = catalogoPorId.get(id)
              const nombre = String(
                fila.peaje ??
                referencia?.nombre_referencia_oetr ??
                `Peaje ${id}`
              )

              if (!agrupados[id]) {
                agrupados[id] = {
                  nombre,
                  idPeaje: idNumerico,
                  cod: String(
                    referencia?.catalogo_anterior?.codigo ?? ''
                  ),
                  anios: {},
                  mensual: [],
                }
              }

              const trafico = Number(fila.trafico_total ?? 0)
              const recaudo = Number(fila.recaudo_total ?? 0)
              const anio = periodo.substring(0, 4)

              if (!/^\d{4}$/.test(anio)) continue

              if (!agrupados[id].anios[anio]) {
                agrupados[id].anios[anio] = { t: 0, r: 0 }
              }

              agrupados[id].anios[anio].t +=
                Number.isFinite(trafico) ? trafico : 0

              agrupados[id].anios[anio].r +=
                Number.isFinite(recaudo) ? recaudo : 0

              agrupados[id].mensual.push(fila as OETRMensual)
            }

            if (!Object.keys(agrupados).length) {
              throw new Error('No se pudieron construir los registros por ID OETR.')
            }

            if (!cancelado) {
              setDatos({ peajes: agrupados })
              setErrorDatosOETR(false)

              console.info(
                'ATLAS: integración OETR y catálogo completada',
                {
                  filasMensuales: filas.length,
                  peajesUnicos: Object.keys(agrupados).length,
                  peajesCatalogo: Array.isArray(catalogo?.peajes)
                    ? catalogo.peajes.length
                    : 0,
                }
              )
            }
          } catch (error) {
            console.error('Error integrando el histórico OETR:', error)
            if (!cancelado) setErrorDatosOETR(true)
          }
        } else {
          console.error(
            'No se pudieron cargar las fuentes estadísticas OETR o el catálogo.',
            oetr.status === 'rejected' ? oetr.reason :
              catalogoResultado.status === 'rejected'
                ? catalogoResultado.reason
                : 'Respuesta no válida'
          )
          if (!cancelado) setErrorDatosOETR(true)
        }

        // 2. ESTACIONES DOCUMENTALES
        const doc = resultados[2]

        if (doc.status === 'fulfilled') {
          const json: any = doc.value
          const lista = Array.isArray(json)
            ? json
            : Array.isArray(json?.estaciones)
              ? json.estaciones
              : []

          if (!cancelado) {
            estacionesDocActual.current = lista
            setEstacionesDoc(lista)
          }
        }

        // 3. GEOMETRÍA Y REFERENCIA DEPARTAMENTAL ANI
        const ani = resultados[3]

        if (ani.status === 'fulfilled') {
          try {
            const json: any = ani.value

            if (!Array.isArray(json?.features)) {
              throw new Error('La capa ANI no contiene una colección GeoJSON válida.')
            }

            const lista: PeajeANI[] = json.features.flatMap((feature: any) => {
              const properties = feature.properties || {}
              const coordinates = feature.geometry?.coordinates || []

              const idPeaje = Number(properties.IdPea)
              const lon = Number(properties.Longitud ?? coordinates[0])
              const lat = Number(properties.Latitud ?? coordinates[1])

              if (
                !Number.isInteger(idPeaje) ||
                !Number.isFinite(lat) ||
                !Number.isFinite(lon)
              ) return []

              return [{
                idPeaje,
                nombre: texto(properties.Nombre),
                departamento: texto(properties.Departamento),
                municipio: texto(properties.Municipio),
                proyecto: texto(properties.Proyecto),
                lat,
                lon,
              }]
            })

            if (!cancelado) {
              setPeajesANI(lista)
              setErrorPeajesANI(false)
            }
          } catch (error) {
            console.error('Error interpretando la capa oficial ANI:', error)
            if (!cancelado) setErrorPeajesANI(true)
          }
        } else {
          if (esErrorAutorizacion(ani.reason)) {
            console.debug('ATLAS: capa geográfica ANI opcional sin autorización; se conserva el inventario OETR.', ani.reason)
          } else {
            console.warn('ATLAS: capa geográfica ANI opcional no disponible.', ani.reason)
          }
          if (!cancelado) setErrorPeajesANI(true)
        }
        // 4. ESTADO DEL MOTOR OETR (versión vigente y último informe recibido)
        const estadoRes = resultados[4]
        if (!cancelado && estadoRes.status === 'fulfilled') {
          setEstadoOETR(estadoRes.value as EstadoOETRActual)
        }

        // 5. UNIDADES FUNCIONALES — referencia espacial de la auditoría ANI
        // (UF más cercana por peaje). No es la capa oficial SIG de UF.
        try {
          const respUF = await fetch(
            recurso('datos/fuentes_ani/resumen_geografico_125_peajes.csv'),
          )
          if (respUF.ok && !cancelado) {
            const textoUF = await respUF.text()
            const matrizUF = parsearCSV(textoUF, ';')
            if (matrizUF.length > 1) {
              const indiceColumna = (nombre: string) =>
                matrizUF[0].findIndex((c) => c.trim() === nombre)
              const iId = indiceColumna('IdPea')
              const iCod = indiceColumna('CodigoUFMasCercana')
              const iTramo = indiceColumna('TramoUFMasCercano')
              const iDist = indiceColumna('DistanciaUFMasCercanaKm')
              const iProy = indiceColumna('ProyectoUFMasCercana')
              const mapaUF = new Map<
                number,
                { codigo: string; tramo: string; distancia: string; proyecto: string }
              >()
              matrizUF.slice(1).forEach((filaUF) => {
                const id = Number(filaUF[iId])
                if (!Number.isInteger(id)) return
                mapaUF.set(id, {
                  codigo: filaUF[iCod] ?? '',
                  tramo: filaUF[iTramo] ?? '',
                  distancia: filaUF[iDist] ?? '',
                  proyecto: filaUF[iProy] ?? '',
                })
              })
              if (!cancelado) setUfPorPeaje(mapaUF)
            }
          }
        } catch (errorUF) {
          console.debug('ATLAS: referencia de unidades funcionales no disponible.', errorUF)
        }
      } catch (error) {
        console.error('Error cargando datos institucionales:', error)
        if (!cancelado) setErrorDatosOETR(true)
      }
    }

    cargar()

    return () => {
      cancelado = true
    }
  }, [])

  // ---------------------------------------------------------  // INICIALIZACIÓN CESIUM SIN CESIUM ION
  // ---------------------------------------------------------

  useEffect(() => {
    if (!mapa.current || visor.current) return

    let cancelado = false
    let viewer: Viewer | null = null

    async function iniciar() {
      try {
        viewer = new Viewer(mapa.current!, {
          sceneMode: SceneMode.SCENE2D,
          animation: false,
          timeline: false,
          baseLayerPicker: false,
          baseLayer: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          navigationHelpButton: false,
          infoBox: false,
          selectionIndicator: false,
          shouldAnimate: false,
          fullscreenButton: false,
          terrainProvider: undefined,
          contextOptions: { webgl: { alpha: true } },
        })

        if (cancelado) {
          viewer.destroy()
          return
        }

        visor.current = viewer
        viewer.imageryLayers.removeAll()

        // Permite que el fondo HTML del túnel se vea en las zonas transparentes del lienzo.
        viewer.scene.globe.baseColor = Color.TRANSPARENT
        viewer.scene.backgroundColor = Color.TRANSPARENT
        viewer.scene.globe.showGroundAtmosphere = false
        viewer.scene.globe.depthTestAgainstTerrain = true
        viewer.scene.globe.enableLighting = true
        viewer.scene.verticalExaggeration = EXAGERACION_RELIEVE_INICIAL
        viewer.scene.verticalExaggerationRelativeHeight = 0

        viewer.scene.screenSpaceCameraController.enableTilt = true
        viewer.scene.screenSpaceCameraController.minimumZoomDistance = 500

        viewer.camera.setView({ destination: COLOMBIA_RECTANGLE })
        // ATLAS_RELIEVE_ELECTRICO

        const relieveElectricoProvider = new UrlTemplateImageryProvider({
          url: recurso('relieve_diamante/{z}/{x}/{y}.png'),
          rectangle: Rectangle.fromDegrees(-82.0, -5.5, -66.0, 14.5),
          minimumLevel: 5,
          maximumLevel: 9,
        })
        const relieveElectricoLayer = viewer.imageryLayers.addImageryProvider(relieveElectricoProvider)
        relieveElectricoLayer.alpha = 0.84
        relieveElectricoProvider.errorEvent.addEventListener((error: any) => {
          // La tesela de relieve es opcional: no insistir ni disparar alertas intrusivas.
          if (error && typeof error === 'object' && 'retry' in error) error.retry = false
          console.debug('ATLAS: tesela de relieve no disponible; se conserva el terreno base.', error)
        })

        // Tratamiento tonal localizado en el render del globo: gris-pizarra +
        // veladura esmeralda, conservando vías saturadas y pines claros.
        viewer.scene.postProcessStages.add(new PostProcessStage({
          name: 'atlas-relieve-esmeralda-cristalino',
          fragmentShader: SHADER_RELIEVE_ESMERALDA,
          uniforms: { intensity: () => intensidadRelieveRef.current },
        }))

        setEstadoMapa('Vista territorial · Colombia')

        // Terreno local. No utiliza Cesium ion.
        try {
          const terreno = await CesiumTerrainProvider.fromUrl(
            recurso('terreno/'),
            {
              requestVertexNormals: false,
              requestWaterMask: false,
            },
          )

          if (cancelado || !viewer || viewer.isDestroyed()) return

          viewer.terrainProvider = terreno
          terreno.errorEvent.addEventListener((error: any) => {
            if (error && typeof error === 'object' && 'retry' in error) error.retry = false
            console.debug('ATLAS: tesela de terreno no disponible; se mantiene el globo.', error)
          })
          setEstadoTerreno('Terreno local cargado')
        } catch (error) {
          console.warn(
            'Terreno local no disponible. Se utiliza el globo elipsoidal:',
            error,
          )
          setEstadoTerreno('Relieve no disponible')
        }

        // ATLAS_LIMITES_DEPARTAMENTALES · carga diferida: los polígonos IGAC
        // (~35 MB) solo se descargan al entrar a la Escena 02 Departamento,
        // mediante cargarLimitesDepartamentales().
        // Carreteras ANI: lectura GeoJSON explícita para conservar
        // LineString y cada componente de MultiLineString.
        try {
          const respuestaCarreteras = await fetch(
            recurso('datos/ConcesionesCarreteras.min.geojson'),
          )
          if (!respuestaCarreteras.ok) {
            throw new Error(
              `HTTP ${respuestaCarreteras.status}: datos/ConcesionesCarreteras.geojson`,
            )
          }

          const geojsonCarreteras: any = await respuestaCarreteras.json()
          if (!Array.isArray(geojsonCarreteras?.features)) {
            throw new Error('La capa de concesiones no contiene features GeoJSON.')
          }

          const carreteras = new CustomDataSource('Concesiones carreteras · red principal')
          const carreterasRevision = new CustomDataSource('Trazos por verificar · posible Transversal de las Américas')
          const agrupadas = new Map<string, Entity[]>()
          const lista: Concesion[] = []
          let trazosAuditados = 0
          let trazosInvalidos = 0
          let trazosDuplicados = 0
          let trazosTransversalAmericas = 0
          const firmasGeometricas = new Set<string>()
          const trazosPorCodigo: Record<string, number> = {}

          geojsonCarreteras.features.forEach((feature: any, indiceFeature: number) => {
            const atributos = feature?.properties || {}
            const geometria = feature?.geometry
            const codigo = texto(atributos.COD_PR_IRE).trim()
            const nombre = texto(atributos.NOMBRE)

            if (codigo !== 'Sin dato' && !lista.some((item) => item.codigo === codigo)) {
              lista.push({
                codigo,
                nombre,
                gen: texto(atributos.GEN),
                estado: texto(atributos.ESTADO),
                concesionario: texto(atributos.CCNARIO),
                sigla: texto(atributos.SIGLA),
              })
            }

            let segmentos: any[][] = []
            if (geometria?.type === 'LineString' && Array.isArray(geometria.coordinates)) {
              segmentos = [geometria.coordinates]
            } else if (
              geometria?.type === 'MultiLineString' &&
              Array.isArray(geometria.coordinates)
            ) {
              segmentos = geometria.coordinates
            }
            if (segmentos.length === 0) {
              trazosInvalidos += 1
              return
            }

            segmentos.forEach((coordenadas: any[], indiceSegmento: number) => {
              if (!Array.isArray(coordenadas) || coordenadas.length < 2) {
                trazosInvalidos += 1
                return
              }

              const pares: number[] = []
              let coordenadaInvalida = false
              coordenadas.forEach((coordenada: any) => {
                const lon = Number(coordenada?.[0])
                const lat = Number(coordenada?.[1])
                if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90) {
                  pares.push(lon, lat)
                } else {
                  coordenadaInvalida = true
                }
              })
              // Una geometría con cualquier coordenada inválida se excluye completa;
              // no se dibuja una línea parcial que altere su trazado real.
              if (coordenadaInvalida || pares.length < 4) {
                trazosInvalidos += 1
                return
              }

              // Auditoría geométrica exacta con tolerancia de 6 decimales.
              // Los duplicados se cuentan, pero NO se eliminan ni se ocultan.
              const puntos = Array.from({ length: pares.length / 2 }, (_, i) =>
                `${pares[i * 2].toFixed(6)},${pares[i * 2 + 1].toFixed(6)}`,
              )
              const firmaDirecta = puntos.join(';')
              const firmaInversa = [...puntos].reverse().join(';')
              const firma = firmaDirecta < firmaInversa ? firmaDirecta : firmaInversa
              const esDuplicado = firmasGeometricas.has(firma)
              if (esDuplicado) trazosDuplicados += 1
              else firmasGeometricas.add(firma)
              trazosAuditados += 1
              const textoAtributos = normalizarClave([
                atributos.NOMBRE, atributos.CCNARIO, atributos.SIGLA,
                atributos.PROYECTO, atributos.CONTRATO,
              ].filter(Boolean).join(' '))
              // Separación conservadora por metadatos explícitos. No se infiere
              // pertenencia espacial a partir de proximidad o de un código parecido.
              const esTransversalAmericas = textoAtributos.includes('TRANSVERSAL') && textoAtributos.includes('AMERICA')
              if (esTransversalAmericas) trazosTransversalAmericas += 1
              else if (codigo !== 'Sin dato') trazosPorCodigo[codigo] = (trazosPorCodigo[codigo] || 0) + 1
              const destinoEntidad = esTransversalAmericas ? carreterasRevision : carreteras
              const posiciones = Cartesian3.fromDegreesArray(pares)
              const propiedadesTrazo = {
                ...atributos,
                COD_PR_IRE: codigo,
                ATLAS_DUPLICADO: esDuplicado,
                ATLAS_TRANSVERSAL_AMERICAS_REVISION: esTransversalAmericas,
              }
              // Dos trazos coincidentes: halo exterior y núcleo cálido. Ambos
              // pertenecen al mismo código para conservar el control de escena.
              const halo = destinoEntidad.entities.add({
                id: `ani-via-halo-${esTransversalAmericas ? 'revision-' : ''}${codigo}-${indiceFeature}-${indiceSegmento}`,
                name: nombre,
                properties: { ...propiedadesTrazo, ATLAS_TRAZO_CAPA: 'halo' },
                polyline: {
                  positions: posiciones,
                  clampToGround: true,
                  width: esTransversalAmericas ? 3.0 : 8.5,
                  material: new PolylineGlowMaterialProperty({
                    color: esTransversalAmericas
                      ? Color.fromCssColorString('#D99A57').withAlpha(0.22)
                      : Color.fromCssColorString('#D89A38').withAlpha(0.30),
                    glowPower: 0.055,
                  }),
                },
              })
              const nucleo = destinoEntidad.entities.add({
                id: `ani-via-core-${esTransversalAmericas ? 'revision-' : ''}${codigo}-${indiceFeature}-${indiceSegmento}`,
                name: nombre,
                properties: { ...propiedadesTrazo, ATLAS_TRAZO_CAPA: 'nucleo' },
                polyline: {
                  positions: posiciones,
                  clampToGround: true,
                  width: esTransversalAmericas ? 1.2 : 3.0,
                  material: Color.fromCssColorString(esTransversalAmericas ? '#B77C43' : '#FFD400').withAlpha(esTransversalAmericas ? 0.42 : 0.92),
                },
              })

              if (codigo !== 'Sin dato' && !esTransversalAmericas) {
                const grupo = agrupadas.get(codigo) || []
                grupo.push(halo, nucleo)
                agrupadas.set(codigo, grupo)
              }
            })
          })

          if (cancelado || viewer.isDestroyed()) return

          viewer.dataSources.add(carreteras)
          if (carreterasRevision.entities.values.length > 0) viewer.dataSources.add(carreterasRevision)
          fuenteCarreteras.current = carreteras
          entidadesPorCodigo.current = agrupadas
          setAuditoriaRedVial({
            features: geojsonCarreteras.features.length,
            trazos: trazosAuditados,
            invalidos: trazosInvalidos,
            duplicados: trazosDuplicados,
            transversalAmericas: trazosTransversalAmericas,
            trazosPorCodigo,
          })
          setConcesiones(
            lista.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
          )

          console.info('ATLAS: red vial ANI cargada', {
            featuresGeoJSON: geojsonCarreteras.features.length,
            entidadesLineales: carreteras.entities.values.length,
            trazosRevisionTransversalAmericas: trazosTransversalAmericas,
            proyectosCatalogo: lista.length,
            codigosIncorporados: ['153', '155', '156', '158'].filter((codigo) =>
              lista.some((proyecto) => proyecto.codigo === codigo),
            ),
          })
        } catch (error) {
          if (esErrorAutorizacion(error)) console.debug('ATLAS: capa SIG de concesiones opcional sin autorización; se conserva la vista nacional.', error)
          else console.warn('ATLAS: capa SIG de concesiones opcional no disponible.', error)
        }

        // Peajes
        try {
          const peajes = await GeoJsonDataSource.load(
            recurso('datos/ConcesionesCarreterasPeajes.geojson'),
            { clampToGround: true },
          )

          if (cancelado || viewer.isDestroyed()) return

          peajes.name = 'Estaciones de peaje'
          viewer.dataSources.add(peajes)
          fuentePeajes.current = peajes
          setCantidadPeajesCapa(peajes.entities.values.length)

          const agrupados = new Map<string, Entity[]>()

          peajes.entities.values.forEach((entidad) => {
            const codigo = propiedad(entidad, 'COD_PR_IRE')
            const nombre = propiedad(entidad, 'NOMBRE')

            const grupo = agrupados.get(codigo) || []
            grupo.push(entidad)
            agrupados.set(codigo, grupo)

            entidad.point = new PointGraphics({
              show: new ConstantProperty(false),
            })
            entidad.billboard = new BillboardGraphics({
              image: new ConstantProperty(ICONO_CHINCHETA_PEAJE),
              width: new ConstantProperty(6),
              height: new ConstantProperty(8),
              verticalOrigin: new ConstantProperty(VerticalOrigin.BOTTOM),
              heightReference: new ConstantProperty(
                HeightReference.CLAMP_TO_GROUND,
              ),
            })

            entidad.label = new LabelGraphics({
              text: new ConstantProperty(nombre),
              font: new ConstantProperty('11px sans-serif'),
              fillColor: new ConstantProperty(Color.WHITE),
              outlineColor: new ConstantProperty(Color.BLACK),
              outlineWidth: new ConstantProperty(3),
              style: new ConstantProperty(
                LabelStyle.FILL_AND_OUTLINE,
              ),
              verticalOrigin: new ConstantProperty(
                VerticalOrigin.BOTTOM,
              ),
              pixelOffset: new ConstantProperty(
                new Cartesian2(0, -12),
              ),
              show: new ConstantProperty(false),
            })
          })

          peajes.clustering.enabled = false
          peajes.clustering.pixelRange = 64
          peajes.clustering.minimumClusterSize = 3
          peajes.clustering.clusterEvent.addEventListener(
            (entidadesAgrupadas, cluster) => {
              cluster.billboard.show = false
              cluster.point.show = true
              cluster.point.pixelSize = Math.min(
                24,
                12 + Math.log2(entidadesAgrupadas.length) * 2.5,
              )
              cluster.point.color = Color.fromCssColorString('#DDF7FF')
              cluster.point.outlineColor =
                Color.fromCssColorString('#68DDF5')
              cluster.point.outlineWidth = 1.25

              cluster.label.show = true
              cluster.label.text = fmtNumero(entidadesAgrupadas.length)
              cluster.label.font = '600 11px Segoe UI, sans-serif'
              cluster.label.fillColor = Color.WHITE
              cluster.label.outlineColor = Color.fromCssColorString('#07131d')
              cluster.label.outlineWidth = 3
              cluster.label.style = LabelStyle.FILL_AND_OUTLINE
              cluster.label.verticalOrigin = VerticalOrigin.CENTER
              cluster.label.pixelOffset = new Cartesian2(0, 0)
            },
          )

          peajesPorCodigo.current = agrupados
          incorporarEstacionesDocumentales(
            peajes,
            estacionesDocActual.current,
            viewer.clock.currentTime,
          )
        } catch (error) {
          if (esErrorAutorizacion(error)) console.debug('ATLAS: capa SIG de peajes opcional sin autorización; se conserva la información estadística.', error)
          else console.warn('ATLAS: capa SIG de peajes opcional no disponible.', error)
        }

      } catch (error) {
        console.error('Error inicializando Cesium:', error)
        setEstadoMapa('Error al iniciar el visor')
      }
    }

    iniciar()

    return () => {
      cancelado = true
      if (viewer && !viewer.isDestroyed()) viewer.destroy()
      visor.current = null
      fuenteCarreteras.current = null
      fuentePeajes.current = null
      capaCalor.current = null
      fuenteDepartamentos.current = null
      cargaLimitesPromesa.current = null
    }
  }, [])

  useEffect(() => {
    const viewer = visor.current
    const fuente = fuentePeajes.current
    if (!viewer || viewer.isDestroyed() || !fuente) return
    incorporarEstacionesDocumentales(
      fuente,
      estacionesDoc,
      viewer.clock.currentTime,
    )
  }, [estacionesDoc])

  useEffect(() => {
    const viewer = visor.current
    if (!viewer || viewer.isDestroyed()) return

    viewer.scene.verticalExaggeration = relieve
  }, [relieve])

  // Escena 02: resaltado del polígono departamental seleccionado y atenuación
  // del resto. Bogotá D.C. llega rotulada CUNDINAMARCA con cod_depart 11; su
  // polígono es el de área menor (0,13 frente a 1,82), caso verificado en el archivo.
  useEffect(() => {
    const fuente = fuenteDepartamentos.current
    if (!fuente) return
    const buscado = normalizarClave(departamentoSeleccionado)
    fuente.entities.values.forEach((entidad) => {
      if (!entidad.polygon) return
      const nombrePoligono = normalizarClave(propiedad(entidad, 'departamen'))
      const codPoligono = String(propiedad(entidad, 'cod_depart'))
      const area = Number(propiedad(entidad, 'Shape__Area'))
      const poligonoBogota = codPoligono === '11' && Number.isFinite(area) && area < 0.5
      const activa = !!departamentoSeleccionado && (
        (buscado === 'BOGOTADC' && poligonoBogota) ||
        (nombrePoligono === buscado && !(buscado === 'CUNDINAMARCA' && poligonoBogota))
      )
      entidad.polygon.material = new ColorMaterialProperty(
        activa
          ? Color.fromCssColorString('#FFD400').withAlpha(0.16)
          : Color.fromCssColorString('#082f52').withAlpha(departamentoSeleccionado ? 0.02 : 0.035),
      )
      entidad.polygon.outlineColor = new ConstantProperty(
        activa
          ? Color.fromCssColorString('#FFD400').withAlpha(0.95)
          : Color.fromCssColorString('#65dfff').withAlpha(departamentoSeleccionado ? 0.22 : 0.88),
      )
      entidad.polygon.outlineWidth = new ConstantProperty(activa ? 2.4 : 1.35)
    })
  }, [departamentoSeleccionado, limitesListos])

  useEffect(() => {
    if (nivelVista === 'departamento') void cargarLimitesDepartamentales()
  }, [nivelVista])

  // ---------------------------------------------------------
  // VISIBILIDAD DE CAPAS
  // ---------------------------------------------------------

  useEffect(() => {
    if (fuenteCarreteras.current) {
      fuenteCarreteras.current.show = verCarreteras
    }
  }, [verCarreteras])

  useEffect(() => {
    if (fuentePeajes.current) {
      fuentePeajes.current.show = verPeajes
    }
  }, [verPeajes])

  // ---------------------------------------------------------
  // NAVEGACIÓN
  // ---------------------------------------------------------

  function entrarColombia(viewer: Viewer, duracion: number) {
    setVistaMapa('colombia')
    setNivelVista('aproximacion')

    viewer.camera.flyTo({
      destination: COLOMBIA_RECTANGLE,
      duration: duracion,
      maximumHeight: 4200000,
      flyOverLongitude: CesiumMath.toRadians(-80),
      flyOverLongitudeWeight: 1.4,
      complete: () => {
        if (viewer.isDestroyed()) return
        setNivelVista('colombia')
        setEstadoMapa('Vista territorial · Colombia')
      },
      cancel: () => {
        if (viewer.isDestroyed()) return
        setNivelVista('colombia')
      },
    })
  }

  function volarColombia() {
    const viewer = visor.current
    if (!viewer || viewer.isDestroyed()) return

    if (temporizadorTransicion.current) clearTimeout(temporizadorTransicion.current)
    viewer.camera.cancelFlight()
    // Retorno suave: quitar selección y restaurar el estilo nacional antes del vuelo.
    setFaseTransicion('returnColombia')
    setSeleccion('')
    setNivelVista('aproximacion')
    setEstadoMapa('Vista OETR · Colombia')
    temporizadorTransicion.current = setTimeout(() => {
      if (!viewer.isDestroyed()) {
        setFaseTransicion('cameraFlight')
        entrarColombia(viewer, 2.8)
        temporizadorTransicion.current = setTimeout(() => setFaseTransicion('idle'), 3000)
      }
    }, 220)
  }

  function volarBogota() {
    const viewer = visor.current
    if (!viewer || viewer.isDestroyed()) return

    viewer.camera.cancelFlight()
    setVistaMapa('bogota')
    setNivelVista('colombia')
    viewer.camera.flyTo({
      destination: BOGOTA_RECTANGLE,
      duration: 1.5,
    })
  }

  function coordenadasGeometriaPeaje(
    nombre: string,
    codigo: string,
  ): { lat: number; lon: number } | null {
    const viewer = visor.current
    if (!viewer || viewer.isDestroyed()) return null

    const entidades = peajesPorCodigo.current.get(codigo) || []
    const entidad = entidades.find(
      (item) => normalizarClave(propiedad(item, 'NOMBRE')) === normalizarClave(nombre),
    )
    const posicion = entidad?.position?.getValue(viewer.clock.currentTime)
    if (!posicion) return null

    const cartografica = Cartographic.fromCartesian(posicion)
    return {
      lat: CesiumMath.toDegrees(cartografica.latitude),
      lon: CesiumMath.toDegrees(cartografica.longitude),
    }
  }

  function seleccionar(
    codigo: string,
    coordenadasPeaje?: { lat: number; lon: number },
  ) {
    const viewer = visor.current
    if (!viewer || viewer.isDestroyed()) return

    if (temporizadorTransicion.current) clearTimeout(temporizadorTransicion.current)
    viewer.camera.cancelFlight()
    setFaseTransicion(codigo ? 'fadeOutContext' : 'returnColombia')
    setSeleccion(codigo)
    setVistaMapa('colombia')
    setNivelVista(codigo ? 'proyecto' : 'colombia')
    setEstadoMapa(codigo ? `Proyecto seleccionado · ${codigo}` : 'Vista OETR · Colombia')

    // Tiempo 1: salida visual del contexto nacional antes de mover la cámara.
    // Los estilos de vías y peajes se sincronizan en el useEffect único de estado visual.
    const seleccionadas = entidadesPorCodigo.current.get(codigo) || []

    temporizadorTransicion.current = setTimeout(() => {
      if (viewer.isDestroyed()) return
      // Tiempo 2: vuelo de cámara al volumen real del corredor.
      if (!codigo) {
        setFaseTransicion('cameraFlight')
        viewer.camera.flyTo({
          destination: COLOMBIA_RECTANGLE,
          duration: 2.8,
          complete: () => setFaseTransicion('idle'),
          cancel: () => setFaseTransicion('idle'),
        })
        return
      }

      setFaseTransicion('cameraFlight')
      const revelar = () => {
        if (viewer.isDestroyed()) return
        // Tiempo 3: la ficha vuelve a entrar con el corredor ya encuadrado.
        setFaseTransicion('revealScene02')
        temporizadorTransicion.current = setTimeout(() => setFaseTransicion('idle'), 520)
      }

      if (coordenadasPeaje) {
        viewer.camera.flyTo({
          destination: Cartesian3.fromDegrees(coordenadasPeaje.lon, coordenadasPeaje.lat, 42000),
          orientation: { heading: 0, pitch: CesiumMath.toRadians(-58), roll: 0 },
          duration: 3.2,
          complete: revelar,
          cancel: revelar,
        })
      } else if (seleccionadas.length > 0) {
        const posiciones: Cartesian3[] = []
        seleccionadas.forEach((entidad) => {
          const valores = entidad.polyline?.positions?.getValue(viewer.clock.currentTime)
          if (Array.isArray(valores)) posiciones.push(...valores)
        })
        if (posiciones.length >= 2) {
          const esfera = BoundingSphere.fromPoints(posiciones)
          const rango = Math.max(42000, esfera.radius * 2.15)
          viewer.camera.flyToBoundingSphere(esfera, {
            duration: 3.8,
            offset: new HeadingPitchRange(CesiumMath.toRadians(4), CesiumMath.toRadians(-48), rango),
            complete: revelar,
            cancel: revelar,
          })
        } else {
          viewer.flyTo(seleccionadas, { duration: 3.2 }).then(revelar).catch(revelar)
        }
      } else {
        revelar()
      }
    }, 280)
  }

  // ---------------------------------------------------------
  // INFORMACIÓN DERIVADA
  // ---------------------------------------------------------

  const ficha = useMemo(
    () => concesiones.find((item) => item.codigo === seleccion) || null,
    [concesiones, seleccion],
  )

  const peajesANIporId = useMemo(
    () => new Map(peajesANI.map((peaje) => [peaje.idPeaje, peaje])),
    [peajesANI],
  )

  const registrosHistoricos = useMemo<RegistroPeaje[]>(
    () =>
      Object.values(datos?.peajes || {}).map((peaje) => ({
        ...peaje,
        ani: peajesANIporId.get(peaje.idPeaje),
      })),
    [datos, peajesANIporId],
  )
  const departamentosDisponibles = useMemo(
    () =>
      Array.from(
        new Set(
          registrosHistoricos
            .map((registro) => registro.ani?.departamento)
            .filter(
              (departamento): departamento is string =>
                typeof departamento === 'string' &&
                departamento.trim().length > 0 &&
                departamento !== 'Sin dato',
            ),
        ),
      ).sort((a, b) =>
        String(a ?? '').localeCompare(String(b ?? ''), 'es'),
      ),
    [registrosHistoricos],
  )
  // El catálogo representa la red vial ANI completa, no solo proyectos
  // que ya tengan peajes asociados en el histórico OETR.
  const proyectosDisponibles = useMemo(
    () =>
      [...concesiones].sort((a, b) =>
        String(a.nombre ?? '').localeCompare(String(b.nombre ?? ''), 'es'),
      ),
    [concesiones],
  )

  const registrosFiltrados = useMemo(
    () =>
      registrosHistoricos.filter((registro) =>
        (!departamentoSeleccionado ||
          registro.ani?.departamento === departamentoSeleccionado) &&
        (!seleccion || registro.cod === seleccion) &&
        (peajeIdSeleccionado === null ||
          registro.idPeaje === peajeIdSeleccionado),
      ),
    [
      departamentoSeleccionado,
      peajeIdSeleccionado,
      registrosHistoricos,
      seleccion,
    ],
  )

  const peajesDisponibles = useMemo(
    () =>
      registrosHistoricos
        .filter((registro) =>
          (!departamentoSeleccionado ||
            registro.ani?.departamento === departamentoSeleccionado) &&
          (!seleccion || registro.cod === seleccion),
        )
        .sort((a, b) => String(a.nombre ?? '').localeCompare(String(b.nombre ?? ''), 'es')),
    [departamentoSeleccionado, registrosHistoricos, seleccion],
  )

  const peajeSeleccionado = useMemo(
    () => registrosHistoricos.find(
      (registro) => registro.idPeaje === peajeIdSeleccionado,
    ) || null,
    [peajeIdSeleccionado, registrosHistoricos],
  )

  const alcanceSeleccionado = peajeSeleccionado?.nombre ||
    ficha?.nombre ||
    departamentoSeleccionado ||
    'Colombia'

  const aniosDisponibles = useMemo(() => {
    if (!datos) return []

    const anios = new Set<number>()
    Object.values(datos.peajes).forEach((peaje) => {
      Object.keys(peaje.anios).forEach((anio) => {
        const valor = Number(anio)
        if (Number.isFinite(valor)) anios.add(valor)
      })
    })

    return Array.from(anios).sort((a, b) => a - b)
  }, [datos])

  const anioTemporalActivo =
    anioTemporal ??
    aniosDisponibles[aniosDisponibles.length - 1] ??
    null

  // Escena 04: lectura explícita de periodos sin información de la estación.
  // «Sin información» nunca se presenta como cero.
  const aniosSinInfoPeaje = peajeSeleccionado && aniosDisponibles.length > 0
    ? aniosDisponibles.filter((a) => !peajeSeleccionado.anios[String(a)])
    : []
  const mesesConDatoPeaje = useMemo(() => {
    if (!peajeSeleccionado || anioTemporalActivo === null) return [] as number[]
    const meses = new Set<number>()
    peajeSeleccionado.mensual.forEach((f) => {
      const ym = extraerAnioMes(f.periodo)
      if (ym && ym.anio === anioTemporalActivo) meses.add(ym.mes)
    })
    return [...meses].sort((a, b) => a - b)
  }, [peajeSeleccionado, anioTemporalActivo])
  const mesesSinInfoPeaje = peajeSeleccionado && anioTemporalActivo !== null
    ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].filter((m) => !mesesConDatoPeaje.includes(m))
    : []
  const ufPeajeSeleccionado = peajeSeleccionado
    ? ufPorPeaje.get(peajeSeleccionado.idPeaje)
    : undefined
  const peajesCorredorUF = seleccion
    ? registrosHistoricos.filter((r) => r.cod === seleccion)
    : []

  const resumenTemporal = useMemo(() => {
    const porPeaje = new Map<string, { trafico: number; recaudo: number }>()
    let trafico = 0
    let recaudo = 0

    if (anioTemporalActivo === null) {
      return { porPeaje, trafico, recaudo, estaciones: 0, maximo: 0 }
    }

    registrosFiltrados.forEach((peaje) => {
      const periodo = peaje.anios[String(anioTemporalActivo)]
      const valorActivo = relatoActivo === 'trafico' ? periodo?.t : periodo?.r
      if (!Number.isFinite(valorActivo)) return

      const traficoPeaje = Number.isFinite(periodo?.t)
        ? Math.max(periodo?.t ?? 0, 0)
        : 0
      const recaudoPeaje = Number.isFinite(periodo?.r)
        ? Math.max(periodo?.r ?? 0, 0)
        : 0

      porPeaje.set(clavePeaje(peaje.nombre, peaje.cod), {
        trafico: traficoPeaje,
        recaudo: recaudoPeaje,
      })
      trafico += traficoPeaje
      recaudo += recaudoPeaje
    })

    const maximo = Math.max(
      0,
      ...Array.from(porPeaje.values(), (valor) =>
        relatoActivo === 'trafico' ? valor.trafico : valor.recaudo,
      ),
    )

    return {
      porPeaje,
      trafico,
      recaudo,
      estaciones: porPeaje.size,
      maximo,
    }
  }, [anioTemporalActivo, registrosFiltrados, relatoActivo])

  // Odómetro nacional: se calcula sobre todos los registros OETR,
  // independiente de filtros territoriales o de coordenadas disponibles.
  const resumenNacionalTemporal = useMemo(() => {
    let trafico = 0
    let recaudo = 0
    let estacionesConDato = 0
    let estacionesTrafico = 0
    let estacionesRecaudo = 0
    if (anioTemporalActivo === null) {
      return { trafico, recaudo, estacionesConDato, estacionesTrafico, estacionesRecaudo }
    }
    registrosHistoricos.forEach((registro) => {
      const periodo = registro.anios[String(anioTemporalActivo)]
      const t = periodo?.t
      const r = periodo?.r
      const tieneTrafico = Number.isFinite(t)
      const tieneRecaudo = Number.isFinite(r)
      if (tieneTrafico || tieneRecaudo) estacionesConDato += 1
      if (tieneTrafico) {
        estacionesTrafico += 1
        trafico += Math.max(t, 0)
      }
      if (tieneRecaudo) {
        estacionesRecaudo += 1
        recaudo += Math.max(r, 0)
      }
    })
    return { trafico, recaudo, estacionesConDato, estacionesTrafico, estacionesRecaudo }
  }, [anioTemporalActivo, registrosHistoricos])

  // Escena 02: agregados del proyecto seleccionado, calculados sobre OETR
  // y el mismo año/corte activo. No depende de coordenadas ni del inventario SIG.
  const resumenConcesionTemporal = useMemo(() => {
    let trafico = 0
    let recaudo = 0
    let estacionesConDato = 0
    let estacionesTrafico = 0
    let estacionesRecaudo = 0
    if (anioTemporalActivo === null || !seleccion) {
      return { trafico, recaudo, estacionesConDato, estacionesTrafico, estacionesRecaudo }
    }
    registrosHistoricos.filter((registro) => registro.cod === seleccion).forEach((registro) => {
      const periodo = registro.anios[String(anioTemporalActivo)]
      const tieneTrafico = Number.isFinite(periodo?.t)
      const tieneRecaudo = Number.isFinite(periodo?.r)
      if (tieneTrafico || tieneRecaudo) estacionesConDato += 1
      if (tieneTrafico) { estacionesTrafico += 1; trafico += Math.max(periodo?.t ?? 0, 0) }
      if (tieneRecaudo) { estacionesRecaudo += 1; recaudo += Math.max(periodo?.r ?? 0, 0) }
    })
    return { trafico, recaudo, estacionesConDato, estacionesTrafico, estacionesRecaudo }
  }, [anioTemporalActivo, registrosHistoricos, seleccion])

  const trazosSinEstacionEnCorte = useMemo(() => {
    if (anioTemporalActivo === null) return 0
    const codigosConDato = new Set(registrosHistoricos.filter((registro) => {
      const periodo = registro.anios[String(anioTemporalActivo)]
      return Number.isFinite(periodo?.t) || Number.isFinite(periodo?.r)
    }).map((registro) => registro.cod))
    return Object.entries(auditoriaRedVial.trazosPorCodigo)
      .filter(([codigo]) => !codigosConDato.has(codigo))
      .reduce((total, [, cantidad]) => total + cantidad, 0)
  }, [anioTemporalActivo, auditoriaRedVial.trazosPorCodigo, registrosHistoricos])

  // TPDM: promedio de los tráficos diarios de cada mes disponible.
  // Se calcula desde el detalle mensual OETR; nunca se infiere del total anual.
  const resumenTPDM = useMemo(() => {
    const traficoPorMes = new Map<number, number>()
    if (anioTemporalActivo === null) {
      return { valor: null as number | null, meses: 0, desde: '', hasta: '' }
    }
    const anioTPDM = anioTemporalActivo
    const registrosTPDM = nivelVista === 'proyecto' && seleccion
      ? registrosHistoricos.filter((registro) => registro.cod === seleccion)
      : registrosHistoricos
    registrosTPDM.forEach((registro) => {
      registro.mensual.forEach((fila) => {
        const periodo = extraerAnioMes(fila.periodo)
        if (!periodo || periodo.anio !== anioTPDM) return
        const valorTrafico = fila.trafico_total
        if (valorTrafico === null || valorTrafico === undefined) return
        const trafico = Number(valorTrafico)
        if (!Number.isFinite(trafico) || trafico < 0) return
        traficoPorMes.set(periodo.mes, (traficoPorMes.get(periodo.mes) || 0) + trafico)
      })
    })
    const mesesOrdenados = Array.from(traficoPorMes.keys()).sort((a, b) => a - b)
    if (!mesesOrdenados.length) {
      return { valor: null as number | null, meses: 0, desde: '', hasta: '' }
    }
    const diarios = mesesOrdenados.map((mes) => {
      const dias = new Date(Date.UTC(anioTPDM, mes, 0)).getUTCDate()
      return (traficoPorMes.get(mes) || 0) / dias
    })
    const valor = diarios.reduce((suma, actual) => suma + actual, 0) / diarios.length
    const nombreMes = (mes: number) => new Intl.DateTimeFormat('es-CO', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, mes - 1, 1))).replace('.', '').toUpperCase()
    return { valor, meses: mesesOrdenados.length, desde: nombreMes(mesesOrdenados[0]), hasta: nombreMes(mesesOrdenados[mesesOrdenados.length - 1]) }
  }, [anioTemporalActivo, nivelVista, registrosHistoricos, seleccion])

  // La selección resalta el corredor y sus estaciones; el resto de la red queda atenuado.
  // El interruptor oculta realmente duplicados exactos y trazos de proyectos sin dato OETR en el año activo.
  useEffect(() => {
    const anio = anioTemporalActivo
    const codigosConDato = new Set(registrosHistoricos.filter((registro) => {
      const periodo = registro.anios[String(anio ?? '')]
      return Number.isFinite(periodo?.t) || Number.isFinite(periodo?.r)
    }).map((registro) => registro.cod))
    entidadesPorCodigo.current.forEach((entidades, codigo) => {
      entidades.forEach((entidad) => {
        const duplicadoValor = entidad.properties?.ATLAS_DUPLICADO?.getValue?.()
        const duplicado = duplicadoValor === true || duplicadoValor === 'true' || duplicadoValor === 1
        const sinDato = !codigosConDato.has(codigo)
        entidad.show = !(ocultarDuplicadosYSinEstacion && (duplicado || sinDato))
        if (entidad.polyline) {
          const activa = !!seleccion && codigo === seleccion
          const halo = propiedad(entidad, 'ATLAS_TRAZO_CAPA') === 'halo'
          const colorContexto = sinDato
            ? Color.fromCssColorString('#536B78').withAlpha(seleccion ? 0.12 : 0.34)
            : Color.fromCssColorString('#8298A2').withAlpha(seleccion ? 0.19 : 0.82)
          if (halo) {
            entidad.polyline.material = new PolylineGlowMaterialProperty({
              color: activa
                ? Color.fromCssColorString('#FFD400').withAlpha(0.38)
                : colorContexto,
              glowPower: activa ? 0.07 : 0.015,
            })
            entidad.polyline.width = new ConstantProperty(
              activa ? 9.2 : (sinDato ? 1.7 : (seleccion ? 2.1 : 4.2)),
            )
          } else {
            entidad.polyline.material = new ColorMaterialProperty(
              activa
                ? Color.fromCssColorString('#FFD400').withAlpha(0.98)
                : colorContexto,
            )
            entidad.polyline.width = new ConstantProperty(
              activa ? 3.2 : (sinDato ? 0.9 : (seleccion ? 1.0 : 2.1)),
            )
          }
        }
      })
    })
    peajesPorCodigo.current.forEach((entidades, codigo) => {
      entidades.forEach((entidad) => {
        const activa = !!seleccion && codigo === seleccion
        if (entidad.billboard) {
          entidad.billboard.color = new ConstantProperty(activa ? Color.WHITE : Color.fromCssColorString('#AFC5CF').withAlpha(seleccion ? 0.20 : 0.92))
          entidad.billboard.scale = new ConstantProperty(activa ? 1.7 : (seleccion ? 0.65 : 1))
        }
        if (entidad.label) {
          entidad.label.show = new ConstantProperty(activa)
          entidad.label.font = new ConstantProperty(
            activa ? '600 12px Segoe UI, sans-serif' : '11px sans-serif',
          )
        }
      })
    })
  }, [anioTemporalActivo, ocultarDuplicadosYSinEstacion, registrosHistoricos, seleccion])

  const etiquetaMesesCorte = resumenTPDM.meses > 0
    ? `${resumenTPDM.desde}–${resumenTPDM.hasta} · ${resumenTPDM.meses} ${resumenTPDM.meses === 1 ? 'MES' : 'MESES'}`
    : 'SIN DETALLE MENSUAL DISPONIBLE'

  const comparativoTemporal = useMemo(() => {
    if (
      anioTemporalActivo === null ||
      anioTemporalActivo <= (aniosDisponibles[0] ?? 0) ||
      anioTemporalActivo >= 2026
    ) {
      return null
    }

    const anioAnterior = String(anioTemporalActivo - 1)
    const anioActual = String(anioTemporalActivo)
    let valorAnterior = 0
    let valorActual = 0
    let estaciones = 0

    registrosFiltrados.forEach((registro) => {
      const anterior = registro.anios[anioAnterior]
      const actual = registro.anios[anioActual]
      const valorAnteriorPeaje =
        relatoActivo === 'trafico' ? anterior?.t : anterior?.r
      const valorActualPeaje =
        relatoActivo === 'trafico' ? actual?.t : actual?.r

      if (
        !Number.isFinite(valorAnteriorPeaje) ||
        !Number.isFinite(valorActualPeaje)
      ) {
        return
      }

      valorAnterior += Math.max(Number(valorAnteriorPeaje), 0)
      valorActual += Math.max(Number(valorActualPeaje), 0)
      estaciones += 1
    })

    if (!estaciones || valorAnterior <= 0) return null
    return {
      variacion: ((valorActual - valorAnterior) / valorAnterior) * 100,
      estaciones,
    }
  }, [aniosDisponibles, anioTemporalActivo, registrosFiltrados, relatoActivo])

  const valorSeleccionado = relatoActivo === 'trafico'
    ? resumenTemporal.trafico
    : resumenTemporal.recaudo

  const valorCompacto = relatoActivo === 'trafico'
    ? fmtCompacto.format(valorSeleccionado)
    : `$ ${fmtCompacto.format(valorSeleccionado)}`

  const nivelOETR = peajeSeleccionado
    ? 'Peaje'
    : seleccion
      ? 'Proyecto'
      : departamentoSeleccionado
        ? 'Departamento'
        : 'Colombia'

  const variacionCompacta = anioTemporalActivo === 2026
    ? 'Sin cierre anual'
    : comparativoTemporal
      ? `${comparativoTemporal.variacion > 0 ? '+' : ''}${comparativoTemporal.variacion.toLocaleString('es-CO', { maximumFractionDigits: 1 })}%`
      : 'No disponible'

  const detalleComparativo = anioTemporalActivo === 2026
    ? 'Corte ene–sep 2026 · no anualizado'
    : comparativoTemporal
      ? `${fmtNumero(comparativoTemporal.estaciones)} peajes comparables en ambos años`
      : anioTemporalActivo === aniosDisponibles[0]
        ? 'Año base de la serie'
        : 'Sin pares comparables con dato'

  async function cargarLimitesDepartamentales() {
    if (fuenteDepartamentos.current || cargaLimitesPromesa.current) {
      return cargaLimitesPromesa.current
    }
    cargaLimitesPromesa.current = (async () => {
      const viewer = visor.current
      if (!viewer || viewer.isDestroyed()) return
      try {
        const fuente = await GeoJsonDataSource.load(
          recurso('datos/departamentos_colombia.geojson'),
          {
            stroke: Color.fromCssColorString('#65dfff').withAlpha(0.88),
            fill: Color.fromCssColorString('#082f52').withAlpha(0.035),
            strokeWidth: 1.35,
            clampToGround: true,
          },
        )
        if (viewer.isDestroyed()) return
        fuente.name = 'Límites departamentales · fuente IGAC'
        viewer.dataSources.add(fuente)
        fuenteDepartamentos.current = fuente
        setLimitesListos((cantidad) => cantidad + 1)
      } catch (error) {
        if (esErrorAutorizacion(error)) console.debug('ATLAS: límites departamentales opcionales sin autorización.', error)
        else console.warn('ATLAS: límites departamentales no disponibles.', error)
      }
    })()
    return cargaLimitesPromesa.current
  }

  function enfocarDepartamento(departamento: string) {
    const viewer = visor.current
    if (!viewer || viewer.isDestroyed()) return

    if (departamento) void cargarLimitesDepartamentales()

    if (!departamento) {
      viewer.camera.cancelFlight()
      setVistaMapa('colombia')
      setNivelVista('colombia')
      setEstadoMapa('Vista OETR · Colombia')
      viewer.camera.flyTo({ destination: COLOMBIA_RECTANGLE, duration: 2.4 })
      return
    }

    const coordenadas = registrosHistoricos
      .filter((registro) => registro.ani?.departamento === departamento)
      .map((registro) => registro.ani)
      .filter((peaje): peaje is PeajeANI => Boolean(peaje))

    if (coordenadas.length === 0) {
      setEstadoMapa(`Sin peajes OETR asociados a ${departamento}`)
      return
    }

    const longitudes = coordenadas.map((peaje) => peaje.lon)
    const latitudes = coordenadas.map((peaje) => peaje.lat)
    const margen = 0.22
    viewer.camera.cancelFlight()
    setVistaMapa('colombia')
    viewer.camera.flyTo({
      destination: Rectangle.fromDegrees(
        Math.min(...longitudes) - margen,
        Math.min(...latitudes) - margen,
        Math.max(...longitudes) + margen,
        Math.max(...latitudes) + margen,
      ),
      duration: 2.7,
    })
    setNivelVista('departamento')
    setEstadoMapa(`Agregación por departamento ANI · ${departamento}`)
  }

  useEffect(() => {
    const indice = anioTemporalActivo === null
      ? 0
      : aniosDisponibles.indexOf(anioTemporalActivo)
    indiceTemporalActual.current = Math.max(0, indice)
  }, [anioTemporalActivo, aniosDisponibles])

  useEffect(() => {
    const pausarEnSegundoPlano = () => {
      if (document.visibilityState !== 'visible') setReproduciendoTemporal(false)
    }
    document.addEventListener('visibilitychange', pausarEnSegundoPlano)
    return () => document.removeEventListener('visibilitychange', pausarEnSegundoPlano)
  }, [])

  useEffect(() => {
    if (!reproduciendoTemporal || aniosDisponibles.length < 2) return

    const intervalo = window.setInterval(() => {
      const siguiente = indiceTemporalActual.current + 1
      if (siguiente >= aniosDisponibles.length) {
        setReproduciendoTemporal(false)
        return
      }

      indiceTemporalActual.current = siguiente
      setAnioTemporal(aniosDisponibles[siguiente])
    }, 1700)

    return () => window.clearInterval(intervalo)
  }, [reproduciendoTemporal, aniosDisponibles])

  useEffect(() => {
    const viewer = visor.current
    const fuente = fuentePeajes.current
    if (
      !viewer ||
      viewer.isDestroyed() ||
      !fuente ||
      !verPeajes ||
      anioTemporalActivo === null ||
      resumenTemporal.porPeaje.size === 0
    ) {
      return
    }
    const visorActivo: Viewer = viewer

    const ancho = 1024
    const alto = 1024
    const oeste = -82
    const este = -66
    const sur = -5
    const norte = 14
    const canvas = document.createElement('canvas')
    canvas.width = ancho
    canvas.height = alto
    const contexto = canvas.getContext('2d')

    if (!contexto) {
      console.error('No se pudo crear el mapa de intensidad OETR.')
      return
    }

    const puntos: Array<{ x: number; y: number; valor: number }> = []
    fuente.entities.values.forEach((entidad) => {
      const intensidadPeaje = resumenTemporal.porPeaje.get(
        clavePeaje(
          propiedad(entidad, 'NOMBRE'),
          propiedad(entidad, 'COD_PR_IRE'),
        ),
      )
      const valor = intensidadPeaje?.[relatoActivo]
      const posicion = entidad.position?.getValue(visorActivo.clock.currentTime)
      if (
        valor === undefined ||
        !Number.isFinite(valor) ||
        !posicion ||
        valor === 0
      ) {
        return
      }

      const cartografica = Cartographic.fromCartesian(posicion)
      const longitud = CesiumMath.toDegrees(cartografica.longitude)
      const latitud = CesiumMath.toDegrees(cartografica.latitude)
      if (longitud < oeste || longitud > este || latitud < sur || latitud > norte) {
        return
      }

      puntos.push({
        x: ((longitud - oeste) / (este - oeste)) * ancho,
        y: ((norte - latitud) / (norte - sur)) * alto,
        valor,
      })
    })

    if (puntos.length === 0 || resumenTemporal.maximo <= 0) return

    contexto.globalCompositeOperation = 'source-over'
    puntos.forEach((punto) => {
      const intensidad = Math.sqrt(punto.valor / resumenTemporal.maximo)
      const radio = 14 + intensidad * 26
      const tono = relatoActivo === 'trafico'
        ? intensidad > 0.72
          ? '255, 75, 58'
          : intensidad > 0.42
            ? '255, 181, 56'
            : '48, 203, 238'
        : intensidad > 0.72
          ? '255, 112, 82'
          : intensidad > 0.42
            ? '212, 113, 255'
            : '98, 165, 255'
      const gradiente = contexto.createRadialGradient(
        punto.x,
        punto.y,
        0,
        punto.x,
        punto.y,
        radio,
      )

      gradiente.addColorStop(0, `rgba(${tono}, ${0.16 + intensidad * 0.14})`)
      gradiente.addColorStop(0.38, `rgba(${tono}, ${0.09 + intensidad * 0.08})`)
      gradiente.addColorStop(1, `rgba(${tono}, 0)`)
      contexto.fillStyle = gradiente
      contexto.fillRect(
        punto.x - radio,
        punto.y - radio,
        radio * 2,
        radio * 2,
      )
    })

    let cancelado = false
    async function actualizarCapaCalor() {
      try {
        const proveedor = await SingleTileImageryProvider.fromUrl(
          canvas.toDataURL('image/png'),
          { rectangle: COLOMBIA_RECTANGLE },
        )

        if (cancelado || visorActivo.isDestroyed()) return

        const capa = visorActivo.imageryLayers.addImageryProvider(proveedor)
        capa.alpha = 0.58
        const anterior = capaCalor.current
        capaCalor.current = capa
        if (anterior) visorActivo.imageryLayers.remove(anterior, true)
      } catch (error) {
        console.error('Error generando el mapa de intensidad OETR:', error)
      }
    }

    actualizarCapaCalor()

    return () => {
      cancelado = true
      const capa = capaCalor.current
      if (!visorActivo.isDestroyed() && capa) {
        visorActivo.imageryLayers.remove(capa, true)
        capaCalor.current = null
      }
    }
  }, [
    anioTemporalActivo,
    relatoActivo,
    resumenTemporal,
    verPeajes,
  ])

  // ---------------------------------------------------------
  // INTERFAZ
  // ---------------------------------------------------------

  function alternarRecorridoTemporal() {
    if (reproduciendoTemporal) {
      setReproduciendoTemporal(false)
      return
    }

    if (aniosDisponibles.length < 2 || anioTemporalActivo === null) return

    const indiceActual = aniosDisponibles.indexOf(anioTemporalActivo)
    if (indiceActual >= aniosDisponibles.length - 1) {
      indiceTemporalActual.current = 0
      setAnioTemporal(aniosDisponibles[0])
    } else {
      indiceTemporalActual.current = Math.max(0, indiceActual)
    }

    setReproduciendoTemporal(true)
    if (nivelVista === 'pacifico') volarColombia()
  }

  // ---------------------------------------------------------
  // TERRITORIO
  // ---------------------------------------------------------

  function panelTerritorio() {
    return (
      <>
        {panelExplorador && (
          <aside className="atlas-panel atlas-left-panel">
            <div className="atlas-panel-heading">
              <div>
                <span className="atlas-eyebrow">HISTÓRICO OETR · 2014–2026</span>
                <h2>Explorar por nivel</h2>
              </div>
              <button
                className="atlas-close"
                onClick={() => setPanelExplorador(false)}
                aria-label="Cerrar explorador OETR"
                type="button"
              >
                ×
              </button>
            </div>

            <div className="atlas-section">
              <label className="atlas-section-label" htmlFor="oetr-departamento">
                01 · DEPARTAMENTO
              </label>
              <select
                className="atlas-scope-select"
                id="oetr-departamento"
                value={departamentoSeleccionado}
                onChange={(event) => {
                  const departamento = event.target.value
                  setDepartamentoSeleccionado(departamento)
                  setPeajeIdSeleccionado(null)
                  seleccionar('')
                  enfocarDepartamento(departamento)
                }}
              >
                <option value="">Colombia completa</option>
                {departamentosDisponibles.map((departamento) => (
                  <option key={departamento} value={departamento}>
                    {departamento}
                  </option>
                ))}
              </select>

              <label className="atlas-section-label" htmlFor="oetr-proyecto">
                02 · PROYECTO ANI
              </label>
              <select
                className="atlas-scope-select"
                id="oetr-proyecto"
                value={seleccion}
                onChange={(event) => {
                  const codigo = event.target.value
                  setPeajeIdSeleccionado(null)
                  seleccionar(codigo)
                  if (codigo) setPanelExplorador(false)
                  if (!codigo) {
                    enfocarDepartamento(departamentoSeleccionado)
                  }
                }}
              >
                <option value="">Todos los proyectos</option>
                {proyectosDisponibles.map((proyecto) => (
                  <option key={proyecto.codigo} value={proyecto.codigo}>
                    {proyecto.nombre}
                  </option>
                ))}
              </select>

              <label className="atlas-section-label" htmlFor="oetr-peaje">
                03 · PEAJE
              </label>
              <select
                className="atlas-scope-select"
                id="oetr-peaje"
                value={peajeIdSeleccionado ?? ''}
                onChange={(event) => {
                  const valor = event.target.value
                  if (!valor) {
                    setPeajeIdSeleccionado(null)
                    if (seleccion) {
                      seleccionar(seleccion)
                    } else {
                      enfocarDepartamento(departamentoSeleccionado)
                    }
                    return
                  }

                  const registro = registrosHistoricos.find(
                    (item) => item.idPeaje === Number(valor),
                  )
                  if (!registro) return

                  const coordenadas = registro.ani
                    ? { lat: registro.ani.lat, lon: registro.ani.lon }
                    : coordenadasGeometriaPeaje(registro.nombre, registro.cod)
                  setPeajeIdSeleccionado(registro.idPeaje)
                  if (
                    registro.ani?.departamento &&
                    registro.ani.departamento !== 'Sin dato'
                  ) {
                    setDepartamentoSeleccionado(registro.ani.departamento)
                  }
                  seleccionar(registro.cod, coordenadas || undefined)
                  setNivelVista('peaje')
                  setEstadoMapa(`Peaje seleccionado · ${registro.nombre}`)
                }}
              >
                <option value="">Todos los peajes del alcance</option>
                {peajesDisponibles.map((peaje) => (
                  <option key={peaje.idPeaje} value={peaje.idPeaje}>
                    {peaje.nombre}
                    {peaje.ani?.municipio && peaje.ani.municipio !== 'Sin dato'
                      ? ` · ${peaje.ani.municipio}`
                      : ''}
                  </option>
                ))}
              </select>

              <div className="atlas-scope-summary">
                <span>Peajes en el alcance</span>
                <strong>{fmtNumero(registrosFiltrados.length)}</strong>
                <small>
                  {departamentoSeleccionado
                    ? 'Cruce departamental por IdPea oficial ANI'
                    : 'Registros con serie histórica OETR'}
                </small>
              </div>

              <p className="atlas-scope-note">
                {errorPeajesANI
                  ? 'No fue posible cargar la referencia geográfica ANI; la navegación departamental no está disponible.'
                  : departamentoSeleccionado
                    ? 'Agregado por el atributo Departamento ANI; no representa un límite poligonal.'
                    : `${registrosHistoricos.filter((registro) => !registro.ani).length} peajes sin cruce por IdPea se conservan en Colombia y proyecto; no se atribuyen a un departamento.`}
              </p>
            </div>

            {(ficha || peajeSeleccionado) && (
              <div className="atlas-detail">
                <span className="atlas-eyebrow">
                  {peajeSeleccionado ? 'ESTACIÓN OETR' : 'PROYECTO ANI'}
                </span>
                <h3>{peajeSeleccionado?.nombre || ficha?.nombre}</h3>

                <div className="atlas-detail-grid">
                  <div>
                    <span>Id peaje</span>
                    <strong>{peajeSeleccionado?.idPeaje ?? '—'}</strong>
                  </div>
                  <div>
                    <span>Departamento</span>
                    <strong>{peajeSeleccionado?.ani?.departamento || '—'}</strong>
                  </div>
                  <div>
                    <span>Proyecto</span>
                    <strong>{ficha?.codigo || peajeSeleccionado?.cod || '—'}</strong>
                  </div>
                  <div>
                    <span>{peajeSeleccionado ? 'Estación en alcance' : 'Peajes en alcance'}</span>
                    <strong>{fmtNumero(registrosFiltrados.length)}</strong>
                  </div>
                </div>

                {ficha && (
                  <div className="atlas-detail-field">
                    <span>Concesionario</span>
                    <strong>{ficha.concesionario}</strong>
                    <small>
                      Relación peaje–corredor por código de catálogo anterior OETR:
                      referencia histórica (validación temporal pendiente en el catálogo integrado),
                      no asignación contractual vigente.
                    </small>
                  </div>
                )}

                {peajeSeleccionado && (
                  <div className="atlas-detail-field">
                    <span>Serie anual · tráfico · recaudo</span>
                    <div style={{ maxHeight: 132, overflowY: 'auto', fontSize: 11, lineHeight: 1.65 }}>
                      {aniosDisponibles.map((a) => {
                        const entrada = peajeSeleccionado.anios[String(a)]
                        return (
                          <div key={a}>
                            <strong>{a}</strong>
                            {entrada ? ` · ${fmtCompacto.format(entrada.t)} veh. · $ ${fmtCompacto.format(entrada.r)}` : ' · sin información en el año'}
                          </div>
                        )
                      })}
                    </div>
                    <small>
                      Años sin información: {aniosSinInfoPeaje.length ? aniosSinInfoPeaje.join(', ') : 'ninguno en la serie publicada'}.
                    </small>
                    {anioTemporalActivo !== null && (
                      <small>
                        En {anioTemporalActivo}: meses con información {mesesConDatoPeaje.length ? mesesConDatoPeaje.map((m) => ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'][m - 1]).join(', ') : 'ninguno'}
                        {' · '}sin información: {mesesSinInfoPeaje.length ? mesesSinInfoPeaje.map((m) => ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'][m - 1]).join(', ') : 'ninguno'}.
                      </small>
                    )}
                    {ufPeajeSeleccionado && (
                      <small>
                        Unidad funcional más cercana (auditoría espacial ANI):{' '}
                        <strong>{ufPeajeSeleccionado.codigo || 'sin código'}</strong>
                        {ufPeajeSeleccionado.tramo ? ` — ${ufPeajeSeleccionado.tramo}` : ''}
                        {ufPeajeSeleccionado.distancia
                          ? ` · a ${Number(ufPeajeSeleccionado.distancia).toLocaleString('es-CO', { maximumFractionDigits: 2 })} km`
                          : ''}
                      </small>
                    )}
                  </div>
                )}

                {ficha && !peajeSeleccionado && (
                  <div className="atlas-detail-field">
                    <span>Unidades funcionales · referencia espacial (auditoría ANI)</span>
                    {peajesCorredorUF.some((r) => ufPorPeaje.has(r.idPeaje)) ? (
                      <div style={{ maxHeight: 120, overflowY: 'auto', fontSize: 11, lineHeight: 1.6 }}>
                        {peajesCorredorUF.flatMap((r) => {
                          const uf = ufPorPeaje.get(r.idPeaje)
                          return uf ? (
                            <div key={r.idPeaje}>
                              {r.nombre}: <strong>{uf.codigo || 'UF sin código'}</strong>
                              {uf.distancia ? ` · a ${Number(uf.distancia).toLocaleString('es-CO', { maximumFractionDigits: 2 })} km` : ''}
                            </div>
                          ) : []
                        })}
                      </div>
                    ) : (
                      <small>Sin referencia de UF en la auditoría espacial para las estaciones de este corredor.</small>
                    )}
                    <small>
                      La capa oficial SIG de unidades funcionales está inventariada en las fuentes ANI
                      y pendiente de publicación web; no se presenta como integrada.
                    </small>
                  </div>
                )}
              </div>
            )}
          </aside>
        )}

        {panelCapas && (
          <aside className="atlas-panel atlas-right-panel">
            <div className="atlas-panel-heading">
              <div>
                <span className="atlas-eyebrow">INFORMACIÓN GEOGRÁFICA</span>
                <h2>Capas SIG ANI</h2>
              </div>
              <button
                className="atlas-close"
                onClick={() => setPanelCapas(false)}
                aria-label="Cerrar capas SIG ANI"
                type="button"
              >
                ×
              </button>
            </div>

            <div className="atlas-section">
              <label className="atlas-section-label">NAVEGACIÓN</label>
              <div className="atlas-view-buttons">
                <button
                  className={vistaMapa === 'colombia' ? 'active' : ''}
                  onClick={volarColombia}
                >
                  Colombia
                </button>
                <button
                  className={vistaMapa === 'bogota' ? 'active' : ''}
                  onClick={volarBogota}
                >
                  Bogotá
                </button>
              </div>
            </div>

            <div className="atlas-section">
              <label className="atlas-section-label">CAPAS DISPONIBLES</label>

              <label className="atlas-layer">
                <input
                  type="checkbox"
                  checked={verCarreteras}
                  onChange={(e) => setVerCarreteras(e.target.checked)}
                />
                <span>Concesiones carreteras</span>
                <i className="layer-road" />
              </label>

              <label className="atlas-layer">
                <input
                  type="checkbox"
                  checked={verPeajes}
                  onChange={(e) => setVerPeajes(e.target.checked)}
                />
                <span>Estaciones de peaje</span>
                <i className="layer-toll" />
              </label>

              <p className="atlas-layer-note">
                Las estaciones documentales conciliadas se muestran con la misma simbología de peajes.
              </p>
            </div>

            <div className="atlas-section">
              <label className="atlas-section-label">EXAGERACIÓN VERTICAL DEL TERRENO</label>
              <div className="atlas-range">
                <input
                  type="range"
                  min="1"
                  max="2.5"
                  step="0.1"
                  value={relieve}
                  aria-label="Exageración vertical del terreno"
                  onChange={(e) => setRelieve(Number(e.target.value))}
                />
                <strong>{relieve.toFixed(1)}x</strong>
              </div>
            </div>

            <div className="atlas-source-note">
              <strong>Fuentes cartográficas</strong>
              <p>
                Información geográfica institucional ANI y cartografía
                base OpenStreetMap.
              </p>
            </div>
          </aside>
        )}

        <div className={`atlas-map-tools atlas-tools-rail ${railColapsado ? 'is-collapsed' : ''}`}>
          <button
            className="atlas-rail-toggle"
            onClick={() => setRailColapsado((actual) => !actual)}
            aria-label={railColapsado ? 'Expandir herramientas' : 'Contraer herramientas'}
            aria-expanded={!railColapsado}
            title={railColapsado ? 'Expandir herramientas' : 'Contraer herramientas'}
            type="button"
          >
            <span aria-hidden="true">{railColapsado ? '‹' : '›'}</span>
            <span>Herramientas</span>
          </button>
          <button
            onClick={() => {
              const abrir = !panelExplorador
              setPanelExplorador(abrir)
              if (abrir) setPanelCapas(false)
            }}
            className={panelExplorador ? 'active' : ''}
            aria-expanded={panelExplorador}
            type="button"
          >
            <span aria-hidden="true">⌖</span>
            <span>Explorador</span>
          </button>
          <button
            onClick={() => {
              const abrir = !panelCapas
              setPanelCapas(abrir)
              if (abrir) setPanelExplorador(false)
            }}
            className={panelCapas ? 'active' : ''}
            aria-expanded={panelCapas}
            type="button"
          >
            <span aria-hidden="true">▤</span>
            <span>Capas SIG</span>
          </button>
          <button
            onClick={() => {
              const abrir = !panelIndicadores
              setPanelIndicadores(abrir)
              if (abrir) { setPanelCapas(false); setPanelExplorador(false); setPanelMetodologia(false) }
            }}
            className={panelIndicadores ? 'active' : ''}
            aria-expanded={panelIndicadores}
            type="button"
          >
            <span aria-hidden="true">▦</span>
            <span>Indicadores</span>
          </button>
          <button
            onClick={() => {
              const abrir = !panelMetodologia
              setPanelMetodologia(abrir)
              if (abrir) { setPanelCapas(false); setPanelExplorador(false); setPanelIndicadores(false) }
            }}
            className={panelMetodologia ? 'active' : ''}
            aria-expanded={panelMetodologia}
            type="button"
          >
            <span aria-hidden="true">ⓘ</span>
            <span>Fuentes</span>
          </button>
          <button
            onClick={() => {
              const abrir = !adminOETRAbierto
              setAdminOETRAbierto(abrir)
              if (abrir) { setPanelCapas(false); setPanelExplorador(false); setPanelIndicadores(false); setPanelMetodologia(false) }
            }}
            className={adminOETRAbierto ? 'active' : ''}
            aria-expanded={adminOETRAbierto}
            type="button"
          >
            <span aria-hidden="true">⇪</span>
            <span>Actualizar OETR</span>
          </button>
        </div>
      </>
    )
  }

  // ---------------------------------------------------------
  // RENDER PRINCIPAL
  // ---------------------------------------------------------

  return (
    <main className="atlas-shell">
      <div
        className="atlas-tunnel-backdrop"
        aria-hidden="true"
        style={{ "--atlas-tunnel-image": `url("${recurso('assets/bg-tunel-ani.jpg')}")` } as CSSProperties}
      />
      <div ref={mapa} className="atlas-map" />
      <div className="atlas-vignette" />
      <div className="atlas-relief-control" role="group" aria-label="Intensidad de veladura esmeralda del relieve">
        <label htmlFor="atlas-relief-intensity">RELIEVE · ESMERALDA <strong>{Math.round(intensidadRelieve * 100)}%</strong></label>
        <input
          id="atlas-relief-intensity"
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={intensidadRelieve}
          aria-label="Intensidad de veladura esmeralda"
          onChange={(event) => {
            const valor = Math.max(0, Math.min(1, Number(event.target.value)))
            intensidadRelieveRef.current = valor
            setIntensidadRelieve(valor)
          }}
        />
      </div>

      <header className="atlas-topbar">
        <div className="atlas-brand atlas-institutional-brand">
          <div className="atlas-ani-wordmark" aria-label="ANI">ANI</div>
          <div className="atlas-institutional-copy">
            <strong>Agencia Nacional de<br />Infraestructura</strong>
          </div>
        </div>

        <div className="atlas-navigation" aria-label="Escenas de exploración">
          <button type="button" className={nivelVista === 'colombia' || nivelVista === 'aproximacion' ? "atlas-nav-item atlas-nav-active" : "atlas-nav-item"} onClick={volarColombia}>
            Colombia
          </button>
          <button type="button" className={nivelVista === 'departamento' ? "atlas-nav-item atlas-nav-active" : "atlas-nav-item"} onClick={() => {
            if (departamentoSeleccionado) enfocarDepartamento(departamentoSeleccionado)
            else setNivelVista('departamento')
          }}>
            Departamento
          </button>
          <button type="button" className={nivelVista === 'proyecto' ? "atlas-nav-item atlas-nav-active" : "atlas-nav-item"} onClick={() => {
            if (seleccion) seleccionar(seleccion)
            else {
              if (temporizadorTransicion.current) clearTimeout(temporizadorTransicion.current)
              setFaseTransicion('fadeOutContext')
              setNivelVista('proyecto')
              temporizadorTransicion.current = setTimeout(() => {
                setFaseTransicion('revealScene02')
                temporizadorTransicion.current = setTimeout(() => setFaseTransicion('idle'), 520)
              }, 280)
            }
          }}>
            Corredores
          </button>
          <button type="button" className={nivelVista === 'peaje' ? "atlas-nav-item atlas-nav-active" : "atlas-nav-item"} onClick={() => {
            const registro = registrosHistoricos.find(
              (item) => item.idPeaje === peajeIdSeleccionado
            )
            if (!registro) return
            const coordenadas = registro.ani
              ? { lat: registro.ani.lat, lon: registro.ani.lon }
              : coordenadasGeometriaPeaje(registro.nombre, registro.cod)
            seleccionar(registro.cod, coordenadas || undefined)
            setNivelVista('peaje')
            setEstadoMapa(`Peaje seleccionado · ${registro.nombre}`)
          }}>
            Estación de peaje
          </button>
          <button
            type="button"
            className={observatorioAbierto ? "atlas-nav-item atlas-nav-active" : "atlas-nav-item"}
            aria-pressed={observatorioAbierto}
            onClick={() => setObservatorioAbierto(true)}
            title="Escena 05 · Observatorio de tráfico y recaudo"
          >
            Observatorio
          </button>
        </div>

        <div className="atlas-header-actions">
          <button className="atlas-dane-cert-badge atlas-header-dane-badge" type="button" onClick={() => {
            setPanelCapas(false); setPanelExplorador(false); setPanelIndicadores(false); setPanelMetodologia(true)
          }} aria-label="Certificado DANE · NTC PE 1000:2020 · 24-PE-E6-OE44. Abrir Fuentes">
            <span className="atlas-dane-cert-mark" aria-hidden="true">✓</span>
            <span><b>Certificado DANE · NTC PE 1000:2020</b><small>24-PE-E6-OE44</small></span>
          </button>
          <div className="atlas-top-status"><span className="atlas-status-dot" aria-hidden="true" />ANI · OETR · 2014–2026</div>
        </div>
      </header>

      <section className="atlas-map-story" aria-label="Relatos del histórico OETR" style={{ maxHeight: 'calc(100dvh - 126px)', overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', boxSizing: 'border-box', opacity: faseTransicion === 'fadeOutContext' || faseTransicion === 'cameraFlight' ? 0.12 : 1, transform: faseTransicion === 'fadeOutContext' || faseTransicion === 'cameraFlight' ? 'translateX(-10px) scale(0.985)' : 'translateX(0) scale(1)', transition: 'opacity 420ms ease, transform 420ms cubic-bezier(.2,.75,.25,1)', willChange: 'opacity, transform' }}>
          <span className="atlas-eyebrow">
            {nivelVista === 'peaje' ? 'ESCENA 04 · ESTACIÓN DE PEAJE' :
             nivelVista === 'departamento' ? 'ESCENA 02 · DEPARTAMENTO' :
             nivelVista === 'proyecto' ? 'ESCENA 03 · CORREDORES VIALES' :
             'ESCENA 01 · COLOMBIA'}
          </span>
          <h1>
            {nivelVista === 'peaje' ? (
              <>La estación <em>{peajesDisponibles.find(p => p.idPeaje === peajeIdSeleccionado)?.nombre || 'de peaje'}</em></>
            ) : nivelVista === 'departamento' ? (
              <>Infraestructura de <em>{departamentoSeleccionado || 'Colombia'}</em></>
            ) : nivelVista === 'proyecto' ? (
              <>El corredor <em>{ficha?.nombre || seleccion || 'concesionado'}</em></>
            ) : (
              <>Colombia en <em>movimiento</em></>
            )}
          </h1>
          <p>
            {nivelVista === 'colombia' || nivelVista === 'aproximacion'
              ? 'Panorama nacional de tráfico, recaudo y TPDM en la red concesionada (2014–2026). Explora su evolución anual o navega por concesión, departamento y peaje.'
              : relatoActivo === 'trafico'
                ? 'Vehículos reportados por estación. Sigue cómo cambia el movimiento entre años y niveles territoriales.'
                : `Recaudo nominal en pesos corrientes, sin ajuste por inflación. Corte 2026: ${etiquetaMesesCorte.toLowerCase()}.`}
          </p>
          <div className="atlas-story-switch" role="group" aria-label="Elegir relato OETR">
            <button
              aria-pressed={relatoActivo === 'trafico'}
              className={relatoActivo === 'trafico' ? 'active' : ''}
              onClick={() => setRelatoActivo('trafico')}
              type="button"
            >
              <span>01</span> Tráfico
            </button>
            <button
              aria-pressed={relatoActivo === 'recaudo'}
              className={relatoActivo === 'recaudo' ? 'active' : ''}
              onClick={() => setRelatoActivo('recaudo')}
              type="button"
            >
              <span>02</span> Recaudo
            </button>
          </div>
          <div className="atlas-map-story-source">
            <span className="atlas-status-dot" aria-hidden="true" />
            <span>
              {relatoActivo === 'trafico'
                ? 'Tráfico · vehículos reportados'
                : 'Recaudo · pesos corrientes'}
            </span>
            <i aria-hidden="true">·</i>
            <span>Fuente: ANI · OETR</span>
          </div>
          {nivelVista === 'proyecto' && (
            <div style={{ marginTop: 8, maxWidth: 390, padding: '8px 10px', border: '1px solid rgba(119,220,230,.16)', borderRadius: 10, background: 'linear-gradient(135deg, rgba(5,20,30,.86), rgba(8,31,42,.76))', boxShadow: '0 8px 24px rgba(0,0,0,.18)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ color: '#8fc4ce', fontSize: 9, fontWeight: 750, letterSpacing: '.12em' }}>CONCESIÓN ACTIVA · {seleccion || '—'}</div>
                <button type="button" onClick={() => setPanelExplorador(true)} style={{ padding: '4px 8px', border: '1px solid rgba(112,205,215,.22)', borderRadius: 6, background: 'rgba(17,49,61,.78)', color: '#cce9ee', fontSize: 10, fontWeight: 650, cursor: 'pointer', whiteSpace: 'nowrap' }}>Cambiar <span aria-hidden="true">↗</span></button>
              </div>
              <div style={{ marginTop: 2, color: '#eaf5f7', fontSize: 11.5, fontWeight: 650 }}>{ficha?.nombre || 'Corredor seleccionado'}</div>
              <div style={{ marginTop: 2, color: '#b4cbd3', fontSize: 10 }}>{ficha?.concesionario || 'Concesionario sin dato'} · {ficha?.estado || 'Estado sin dato'}</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, padding: '5px 7px', border: '1px solid rgba(128,220,230,.14)', borderRadius: 6, color: '#d9e9ed', fontSize: 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={ocultarDuplicadosYSinEstacion} onChange={(event) => setOcultarDuplicadosYSinEstacion(event.target.checked)} />
                <span>Ocultar duplicados y tramos sin estación</span>
                <small style={{ marginLeft: 'auto', color: ocultarDuplicadosYSinEstacion ? '#f4bd55' : '#91aeb8' }}>{ocultarDuplicadosYSinEstacion ? 'ACTIVO' : 'OFF'}</small>
              </label>
              <details style={{ marginTop: 6, color: '#c7d9df', fontSize: 10 }}>
                <summary style={{ cursor: 'pointer', color: '#9ed9df', fontWeight: 650 }}>Auditoría de trazos y capas</summary>
                <table style={{ width: '100%', marginTop: 7, borderCollapse: 'collapse', fontSize: 10, lineHeight: 1.35 }}>
                  <tbody>
                    <tr><td style={{ padding: '4px 3px', borderBottom: '1px solid rgba(180,220,230,.10)' }}>Red ANI · features / trazos válidos</td><td style={{ padding: '4px 3px', textAlign: 'right' }}>{auditoriaRedVial.features ? `${fmtNumero(auditoriaRedVial.features)} / ${fmtNumero(auditoriaRedVial.trazos)}` : 'Pendiente'}</td></tr>
                    <tr><td style={{ padding: '4px 3px', borderBottom: '1px solid rgba(180,220,230,.10)' }}>Inválidos excluidos / duplicados exactos</td><td style={{ padding: '4px 3px', textAlign: 'right' }}>{auditoriaRedVial.features ? `${fmtNumero(auditoriaRedVial.invalidos)} / ${fmtNumero(auditoriaRedVial.duplicados)}` : 'Pendiente'}</td></tr>
                    <tr><td style={{ padding: '4px 3px', borderBottom: '1px solid rgba(180,220,230,.10)' }}>Metadatos Transversal de las Américas · capa de revisión</td><td style={{ padding: '4px 3px', textAlign: 'right' }}>{auditoriaRedVial.features ? fmtNumero(auditoriaRedVial.transversalAmericas) : 'Pendiente'}</td></tr>
                    <tr><td style={{ padding: '4px 3px', borderBottom: '1px solid rgba(180,220,230,.10)' }}>Trazos de proyectos sin dato OETR · {anioTemporalActivo ?? '—'}</td><td style={{ padding: '4px 3px', textAlign: 'right' }}>{auditoriaRedVial.features ? fmtNumero(trazosSinEstacionEnCorte) : 'Pendiente'}</td></tr>
                    <tr><td style={{ padding: '4px 3px' }}>Estaciones en capa SIG / estaciones OETR</td><td style={{ padding: '4px 3px', textAlign: 'right' }}>{cantidadPeajesCapa === null || !datos ? 'Pendiente' : `${fmtNumero(cantidadPeajesCapa)} / ${fmtNumero(registrosHistoricos.length)}`}</td></tr>
                  </tbody>
                </table>
                <p style={{ margin: '6px 0 0', color: '#9fb5bf', fontSize: 9.8 }}>Los trazos sin dato OETR se atenúan; el interruptor los oculta junto con duplicados exactos. La capa de revisión separa únicamente trazos cuyo metadato identifica explícitamente Transversal de las Américas. La mezcla espacial sin esa etiqueta requiere cruce del GeoJSON completo con la geometría oficial.</p>
              </details>
            </div>
          )}
          {aniosDisponibles.length > 0 && (
            <section className="atlas-odometer atlas-odometer-panel atlas-dual-register" style={{ maxHeight: 'none', overflow: 'visible', boxSizing: 'border-box', paddingBottom: 14 }} aria-label={nivelVista === 'proyecto' && seleccion ? `Registradora OETR de la concesión ${ficha?.nombre || seleccion}` : "Registradora nacional OETR de tráfico y recaudo"}>
              <div className="atlas-register-yearbar">
                <span className="atlas-odometer-label">REGISTRO ANUAL</span>
                <div className="atlas-register-selector" aria-label="Cambiar año del registro">
                  <button type="button" aria-label="Año anterior" disabled={aniosDisponibles.indexOf(anioTemporalActivo ?? -1) <= 0}
                    onClick={() => { const i = aniosDisponibles.indexOf(anioTemporalActivo ?? -1); const y = aniosDisponibles[Math.max(0, i - 1)]; if (y !== undefined) { indiceTemporalActual.current = Math.max(0, i - 1); setReproduciendoTemporal(false); setAnioTemporal(y) } }}>‹</button>
                  <strong key={anioTemporalActivo ?? 'sin-anio'}>{anioTemporalActivo ?? '—'}</strong>
                  <button type="button" aria-label="Año siguiente" disabled={aniosDisponibles.indexOf(anioTemporalActivo ?? -1) >= aniosDisponibles.length - 1}
                    onClick={() => { const i = aniosDisponibles.indexOf(anioTemporalActivo ?? -1); const siguiente = Math.min(aniosDisponibles.length - 1, i + 1); const y = aniosDisponibles[siguiente]; if (y !== undefined) { indiceTemporalActual.current = siguiente; setReproduciendoTemporal(false); setAnioTemporal(y) } }}>›</button>
                </div>
                <span className={`atlas-register-status ${anioTemporalActivo === 2026 ? 'is-preliminary' : 'is-closed'}`}>
                  {anioTemporalActivo === 2026 ? 'PRELIMINAR / PARCIAL' : 'AÑO CERRADO'}
                </span>
              </div>
              <article className={`atlas-register-card atlas-register-traffic ${relatoActivo === 'trafico' ? 'is-commanding' : ''}`}>
                <div className="atlas-register-card-heading"><div><span>01</span><b>TRÁFICO</b></div><small>VEHÍCULOS REPORTADOS</small></div>
                <strong className="atlas-register-number" key={`t-${anioTemporalActivo ?? 'na'}-${seleccion}`}>{nivelVista === 'proyecto' && seleccion && resumenConcesionTemporal.estacionesTrafico === 0 ? 'Sin dato en el corte' : fmtNumero(nivelVista === 'proyecto' && seleccion ? resumenConcesionTemporal.trafico : resumenNacionalTemporal.trafico)}</strong>
                <span className="atlas-register-meta">{fmtNumero(nivelVista === 'proyecto' && seleccion ? resumenConcesionTemporal.estacionesTrafico : resumenNacionalTemporal.estacionesTrafico)} estaciones con dato</span>
              </article>
              <article className={`atlas-register-card atlas-register-revenue ${relatoActivo === 'recaudo' ? 'is-commanding' : ''}`}>
                <div className="atlas-register-card-heading"><div><span>02</span><b>RECAUDO</b></div><small>PESOS CORRIENTES · COP</small></div>
                <strong className="atlas-register-number" key={`r-${anioTemporalActivo ?? 'na'}-${seleccion}`}>$ {nivelVista === 'proyecto' && seleccion && resumenConcesionTemporal.estacionesRecaudo === 0 ? 'Sin dato en el corte' : fmtNumero(nivelVista === 'proyecto' && seleccion ? resumenConcesionTemporal.recaudo : resumenNacionalTemporal.recaudo)}</strong>
                <span className="atlas-register-meta">{fmtNumero(nivelVista === 'proyecto' && seleccion ? resumenConcesionTemporal.estacionesRecaudo : resumenNacionalTemporal.estacionesRecaudo)} estaciones con dato</span>
              </article>
              <div className="atlas-register-tpdm" aria-live="polite">
                <span>TPDM · VEH./DÍA</span>
                <strong>{resumenTPDM.valor === null ? (nivelVista === 'proyecto' && seleccion ? 'Sin dato en el corte' : 'NO DISPONIBLE') : fmtNumero(resumenTPDM.valor)}</strong>
                <small>{resumenTPDM.meses > 0 ? `${resumenTPDM.desde}–${resumenTPDM.hasta} · ${resumenTPDM.meses} ${resumenTPDM.meses === 1 ? 'MES' : 'MESES'} CON DATO` : (nivelVista === 'proyecto' && seleccion ? 'Sin dato en el corte' : 'Requiere detalle mensual OETR para el año seleccionado')}</small>
                {nivelVista === 'proyecto' && seleccion && <small>{fmtNumero(resumenConcesionTemporal.estacionesConDato)} estaciones con tráfico o recaudo en el corte</small>}
                {nivelVista === 'proyecto' && seleccion && <small>Alcance: {ficha?.nombre || seleccion} · OETR {anioTemporalActivo ?? '—'}</small>}
              </div>
              <button className="atlas-register-gate-trigger" type="button" aria-label="Avanzar al siguiente año" title="Avanzar año" onClick={() => { const i = aniosDisponibles.indexOf(anioTemporalActivo ?? -1); const siguiente = (i + 1) % aniosDisponibles.length; indiceTemporalActual.current = siguiente; setReproduciendoTemporal(false); setAnioTemporal(aniosDisponibles[siguiente]) }}>
                <span className="atlas-odometer-gate" aria-hidden="true"><span className="atlas-gate-post" /><span key={anioTemporalActivo ?? 'sin-anio'} className="atlas-gate-arm" /></span>
                <small>CAMBIAR CORTE</small>
              </button>
            </section>
          )}
      </section>

      {panelIndicadores && (
      <aside className="atlas-panel atlas-metrics-drawer" aria-label="Indicadores OETR">
        <div className="atlas-panel-heading">
          <div><span className="atlas-eyebrow">RESUMEN OETR · 2014–2026</span><h2>Indicadores del alcance</h2></div>
          <button className="atlas-close" onClick={() => setPanelIndicadores(false)} aria-label="Cerrar indicadores" type="button">×</button>
        </div>
        <div className="atlas-metrics-stack">
          <article className="atlas-kpi-card">
            <span className="atlas-kpi-index">01</span>
            <div>
              <small>{relatoActivo === 'trafico' ? 'TRÁFICO REPORTADO' : 'RECAUDO NOMINAL'}</small>
              <strong>{valorCompacto}</strong>
              <span>{alcanceSeleccionado} · {anioTemporalActivo ?? '—'}</span>
            </div>
          </article>
          <article className="atlas-kpi-card">
            <span className="atlas-kpi-index">02</span>
            <div>
              <small>VARIACIÓN INTERANUAL</small>
              <strong>{variacionCompacta}</strong>
              <span>{detalleComparativo}</span>
            </div>
          </article>
          <article className="atlas-kpi-card">
            <span className="atlas-kpi-index">03</span>
            <div>
              <small>COBERTURA ESTADÍSTICA OETR</small>
              <strong>{fmtNumero(resumenTemporal.estaciones)} / {fmtNumero(registrosFiltrados.length)}</strong>
              <span>Peajes con dato / inventario OETR del alcance</span>
            </div>
          </article>
          <article className="atlas-kpi-card">
            <span className="atlas-kpi-index">04</span>
            <div>
              <small>NIVEL DE LECTURA</small>
              <strong>{nivelOETR}</strong>
              <span>{alcanceSeleccionado}</span>
            </div>
          </article>
        </div>
      </aside>
      )}

      {aniosDisponibles.length > 0 && (
        <section className="atlas-timebar-scrubber" aria-label="Línea de tiempo OETR 2014 a 2026">
          <button
            className={`atlas-odometer-play ${reproduciendoTemporal ? 'playing' : ''}`}
            aria-label={reproduciendoTemporal ? 'Pausar recorrido anual' : 'Iniciar recorrido anual'}
            disabled={aniosDisponibles.length < 2}
            onClick={alternarRecorridoTemporal}
            type="button"
          >
            <span aria-hidden="true">{reproduciendoTemporal ? 'Ⅱ' : '▶'}</span>
          </button>
          <span className="atlas-timeline-start">{aniosDisponibles[0]}</span>
          <input
            aria-label="Seleccionar año OETR"
            max={aniosDisponibles.length - 1}
            min={0}
            onChange={(event) => {
              const indice = Number(event.target.value)
              indiceTemporalActual.current = indice
              setReproduciendoTemporal(false)
              setAnioTemporal(aniosDisponibles[indice])
            }}
            type="range"
            value={Math.max(0, aniosDisponibles.indexOf(anioTemporalActivo ?? -1))}
          />
          <strong className="atlas-timebar-current">{anioTemporalActivo ?? '—'}</strong>
          <span className={`atlas-timebar-cut ${anioTemporalActivo === 2026 ? 'is-preliminary' : 'is-closed'}`}>
            {anioTemporalActivo === 2026 ? 'PRELIMINAR / PARCIAL' : 'CORTE ANUAL CERRADO'}
          </span>
        </section>
      )}

      {panelTerritorio()}

      {observatorioAbierto && (
        <ObservatorioEscena
          onCerrar={() => setObservatorioAbierto(false)}
          registros={registrosHistoricos}
          anios={aniosDisponibles}
          anioActivo={anioTemporalActivo}
          departamento={departamentoSeleccionado}
          alCambiarDepartamento={(d) => { setDepartamentoSeleccionado(d); setPeajeIdSeleccionado(null) }}
          corredor={seleccion}
          alCambiarCorredor={(c) => { setSeleccion(c); setPeajeIdSeleccionado(null) }}
          peajeId={peajeIdSeleccionado}
          alCambiarPeaje={(id) => setPeajeIdSeleccionado(id)}
          relato={relatoActivo}
          alCambiarRelato={(r) => setRelatoActivo(r)}
          concesiones={concesiones}
          departamentosDisponibles={departamentosDisponibles}
          estadoOETR={estadoOETR}
        />
      )}

      {adminOETRAbierto && (
        <AdminOETR
          onCerrar={() => setAdminOETRAbierto(false)}
          recurso={recurso}
          estadoActual={estadoOETR}
          alAplicarAgregadoPeaje={(filas) => {
            setDatos((previo) => {
              if (!previo) return previo
              const porId = new Map<string, AgregadoPeaje[]>()
              filas.forEach((f) => {
                const lista = porId.get(f.id_peaje) ?? []
                lista.push(f)
                porId.set(f.id_peaje, lista)
              })
              const peajes: DatosTR['peajes'] = {}
              porId.forEach((lista, id) => {
                const previoPeaje = previo.peajes[id]
                const aniosMap: Serie = {}
                lista.forEach((f) => {
                  const anio = f.periodo.slice(0, 4)
                  aniosMap[anio] = {
                    t: (aniosMap[anio]?.t ?? 0) + f.trafico_total,
                    r: (aniosMap[anio]?.r ?? 0) + f.recaudo_total,
                  }
                })
                peajes[id] = {
                  nombre: lista[0]?.peaje || previoPeaje?.nombre || `Peaje ${id}`,
                  idPeaje: Number(id),
                  cod: previoPeaje?.cod ?? '',
                  anios: aniosMap,
                  mensual: lista as unknown as OETRMensual[],
                }
              })
              return { peajes }
            })
          }}
          alActualizarEstado={(estado) => setEstadoOETR(estado)}
        />
      )}

      {panelMetodologia && (
        <aside className="atlas-panel atlas-methodology-drawer" aria-label="Fuentes y metodología">
          <div className="atlas-panel-heading">
            <div><span className="atlas-eyebrow">TRANSPARENCIA Y TRAZABILIDAD</span><h2>Fuentes y metodología</h2></div>
            <button className="atlas-close" onClick={() => setPanelMetodologia(false)} aria-label="Cerrar fuentes y metodología" type="button">×</button>
          </div>
          <div className="atlas-methodology-grid">
            <div><span>RED VIAL ANI</span><strong>{fmtNumero(concesiones.length)} proyectos</strong><small>Geometrías de concesiones carreteras ANI.</small></div>
            <div><span>INVENTARIO ESTADÍSTICO OETR</span><strong>{fmtNumero(registrosHistoricos.length)} estaciones</strong><small>Registros conservados en la serie histórica 2014–2026.</small></div>
            <div><span>COBERTURA ESTADÍSTICA DEL CORTE ACTIVO · {anioTemporalActivo ?? '—'}</span><strong>{fmtNumero(resumenNacionalTemporal.estacionesConDato)} estaciones con dato</strong><small>Tráfico: {fmtNumero(resumenNacionalTemporal.estacionesTrafico)} · Recaudo: {fmtNumero(resumenNacionalTemporal.estacionesRecaudo)}. Conteo calculado sobre el universo OETR del corte; no equivale al inventario operativo ni al radar histórico.</small></div>
            <div><span>CON UBICACIÓN EN CAPA ANI</span><strong>{errorPeajesANI ? 'No disponible' : `${fmtNumero(registrosHistoricos.filter((registro) => registro.ani).length)} / ${fmtNumero(registrosHistoricos.length)}`}</strong><small>La falta de coordenadas no excluye registros de los agregados estadísticos.</small></div>
            <div><span>CORTE PARCIAL · {anioTemporalActivo ?? '—'}</span><strong>{anioTemporalActivo === 2026 ? 'Preliminar' : 'Corte seleccionado'} · {etiquetaMesesCorte.toLowerCase()}</strong><small>El rango y número de meses se calculan desde el detalle mensual OETR disponible; no se imputan meses ni se anualiza un periodo parcial.</small></div>
            <div><span>FUENTES</span><strong>ANI · OETR · SIG ANI</strong><small>Tráfico y recaudo OETR; inventario y geometrías institucionales ANI.</small></div>
            <div><span>CERTIFICACIÓN ESTADÍSTICA</span><strong>NTC PE 1000:2020</strong><small>Operación estadística certificada por DANE · 24-PE-E6-OE44.</small></div>
            <div><span>ÚLTIMO PERIODO ACTUALIZADO · TABLERO OPERATIVO OETR</span><strong>Febrero de 2026</strong><small>Fecha de actualización publicada en la referencia operativa oficial.</small></div>
            <div><span>FECHA DE CIERRE DE BASE DE DATOS · TABLERO OPERATIVO OETR</span><strong>22 de abril de 2026</strong><small>Fecha de cierre informada por separado del último periodo actualizado.</small></div>
            <div><span>CORTE DE LA SERIE INTEGRADA ATLAS</span><strong>2026 · {etiquetaMesesCorte}</strong><small>Serie OETR integrada en esta escena; el rango y número de meses se derivan del detalle mensual disponible. Periodo parcial distinto de las fechas de control del tablero operativo.</small></div>
            <div><span>METODOLOGÍA TPDM</span><strong>Promedio diario mensual</strong><small>Tráfico de cada mes dividido por sus días calendario; se promedian los meses con dato del corte. No se imputan meses faltantes.</small></div>
            <div><span>MOTOR DE ACTUALIZACIÓN OETR</span><strong>{estadoOETR?.consolidado?.periodo_final ? `Corte ${estadoOETR.consolidado.periodo_final}` : 'Corte 2026-09'}</strong><small>Último informe: {estadoOETR?.ultimo_informe?.nombre_archivo ?? '9. Resumen Mensual por estación de Peaje Tráfico y Recaudo 2014 a sep 2026.xlsx'} · Recepción: {estadoOETR?.ultimo_informe?.fecha_recepcion ?? 'no registrada en la versión base'} · SHA-256: {estadoOETR?.ultimo_informe?.sha256 ? `${estadoOETR.ultimo_informe.sha256.slice(0, 16)}…` : '—'}. Cada entrega mensual trae el histórico acumulado: el motor concilia sin sumar informes, conserva versiones y deja los ambiguos en revisión.</small><button type="button" onClick={() => { setPanelMetodologia(false); setAdminOETRAbierto(true) }} style={{ marginTop: 8, padding: '7px 11px', border: '1px solid rgba(88,212,220,.45)', borderRadius: 7, background: 'rgba(88,212,220,.13)', color: '#eaf7f9', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>Administrar actualización mensual OETR</button></div>
            <div><span>UNIDADES FUNCIONALES</span><strong>Referencia espacial · auditoría ANI</strong><small>La capa SIG oficial de UF no está publicada en esta web. Se muestra únicamente la UF más cercana por estación según la auditoría espacial de las fuentes ANI, claramente etiquetada; no es una asignación contractual.</small></div>
            <div><span>CONCILIACIÓN DE COBERTURA</span><strong>Universos distintos</strong><small>Referencia operativa: 37 proyectos, 127 peajes y 11 estaciones de conteo. Radar histórico: 60 proyectos, 162 estaciones, 3,4 mil millones de vehículos y 44,8 billones COP acumulados (cifras de referencia del radar). No son denominadores intercambiables: operación activa, estaciones de conteo e inventario histórico responden a coberturas diferentes.</small></div>
          </div>
        </aside>
      )}

      <style>{`
        .atlas-nav-item {
          flex: 0 0 auto;
          border: 1px solid transparent;
          border-radius: 7px;
          padding: 10px 12px;
          background: transparent;
          color: #a9bac8;
          cursor: pointer;
          font-size: 12px;
          white-space: nowrap;
        }

        .atlas-nav-item:hover,
        .atlas-nav-active {
          color: #e8edf4;
          background: rgba(88,212,220,.10);
          border-color: rgba(88,212,220,.30);
        }

        .atlas-module-overlay {
          position: absolute;
          z-index: 8;
          top: 94px;
          bottom: 68px;
          left: 50%;
          transform: translateX(-50%);
          width: min(1180px, calc(100% - 48px));
          overflow: auto;
          padding: 18px 24px 30px;
          border: 1px solid rgba(105,169,185,.25);
          border-radius: 13px;
          background: rgba(7,17,27,.96);
          box-shadow: 0 18px 60px rgba(0,0,0,.38);
          color: #e8edf4;
        }

        .atlas-module-topline {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          padding-bottom: 16px;
          border-bottom: 1px solid rgba(105,169,185,.20);
          color: #58d4dc;
          font-size: 11px;
          font-weight: 700;
          letter-spacing: .10em;
          text-transform: uppercase;
        }

        .atlas-module-topline button,
        .atlas-workspace-toolbar select {
          padding: 9px 12px;
          border: 1px solid rgba(105,169,185,.30);
          border-radius: 7px;
          background: #102437;
          color: #e8edf4;
        }

        .atlas-workspace {
          max-width: 1080px;
          margin: 0 auto;
          padding: 20px 0;
        }

        .atlas-workspace-heading {
          margin-bottom: 25px;
        }

        .atlas-workspace-heading h1 {
          margin: 8px 0;
          color: #f2f5f8;
          font-family: 'Space Grotesk', sans-serif;
          font-size: clamp(25px, 3vw, 36px);
        }

        .atlas-workspace-heading p {
          max-width: 760px;
          color: #9eb1c0;
          font-size: 13px;
          line-height: 1.7;
        }

        .atlas-workspace-subtitle {
          margin: 24px 0 15px;
          color: #e8edf4;
          font-size: 18px;
        }

        .atlas-workspace-toolbar {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 12px;
          padding: 15px;
          border: 1px solid rgba(105,169,185,.20);
          border-radius: 9px;
          background: rgba(13,30,45,.80);
        }

        .atlas-workspace-toolbar label {
          color: #9eb1c0;
          font-size: 12px;
        }

        .atlas-workspace-toolbar select {
          min-width: min(360px, 100%);
          max-width: 100%;
        }

        .atlas-data-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 14px;
          margin: 20px 0;
        }

        .atlas-data-card {
          display: flex;
          min-height: 125px;
          flex-direction: column;
          justify-content: center;
          gap: 9px;
          padding: 18px;
          border: 1px solid rgba(105,169,185,.22);
          border-radius: 10px;
          background: rgba(13,30,45,.88);
        }

        .atlas-data-card strong {
          color: #f1f5f8;
          font-family: 'Space Grotesk', sans-serif;
          font-size: clamp(20px, 2.5vw, 29px);
          overflow-wrap: anywhere;
        }

        .atlas-data-card small {
          color: #8fa6b7;
          font-size: 11px;
          line-height: 1.5;
        }

        .atlas-table-card {
          margin-top: 20px;
          padding: 16px;
          border: 1px solid rgba(105,169,185,.22);
          border-radius: 10px;
          background: rgba(13,30,45,.88);
        }

        .atlas-table-heading {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 12px;
        }

        .atlas-table-heading h2 {
          margin: 0;
          font-size: 16px;
        }

        .atlas-table-heading span {
          color: #8fa6b7;
          font-size: 11px;
        }

        .atlas-table-card table {
          width: 100%;
          border-collapse: collapse;
          font-size: 12px;
        }

        .atlas-table-card th,
        .atlas-table-card td {
          padding: 11px 12px;
          border-bottom: 1px solid rgba(105,169,185,.14);
          text-align: right;
        }

        .atlas-table-card th:first-child,
        .atlas-table-card td:first-child {
          text-align: left;
        }

        .atlas-table-card th {
          color: #58d4dc;
          font-weight: 600;
        }

        .atlas-table-card td {
          color: #dce5eb;
        }

        .atlas-module-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 15px;
          margin-top: 22px;
        }

        .atlas-module {
          padding: 20px;
          border: 1px solid rgba(105,169,185,.22);
          border-radius: 10px;
          background: rgba(13,30,45,.88);
        }

        .atlas-module h2 {
          margin: 10px 0;
          color: #edf3f7;
          font-family: 'Space Grotesk', sans-serif;
          font-size: 18px;
        }

        .atlas-module p {
          min-height: 48px;
          color: #9eb1c0;
          font-size: 12px;
          line-height: 1.65;
        }

        .atlas-module-status {
          display: inline-block;
          margin-top: 10px;
          padding: 6px 9px;
          border: 1px solid rgba(233,189,112,.30);
          border-radius: 5px;
          color: #e9bd70;
          font-size: 10px;
        }

        .atlas-module-available {
          border-color: rgba(88,212,220,.30);
          color: #58d4dc;
        }

        .atlas-empty-state {
          margin-top: 25px;
          padding: 30px;
          border: 1px solid rgba(105,169,185,.22);
          border-radius: 10px;
          background: rgba(13,30,45,.88);
        }

        .atlas-empty-state p,
        .atlas-source-note p {
          color: #9eb1c0;
          font-size: 12px;
          line-height: 1.7;
        }

        .atlas-source-note {
          margin-top: 20px;
          padding: 15px;
          border-left: 2px solid #58d4dc;
          background: rgba(13,30,45,.65);
        }

        .atlas-source-note strong {
          color: #dce5eb;
          font-size: 12px;
        }

        .atlas-source-note p {
          margin-bottom: 0;
        }

        .atlas-status-item {
          display: flex;
          align-items: center;
          gap: 7px;
          color: #8fa6b7;
          font-size: 10px;
        }

        .atlas-status-item strong {
          color: #dce5eb;
          font-weight: 500;
        }

        .atlas-status-dot {
          width: 6px;
          height: 6px;
          flex: 0 0 6px;
          border-radius: 50%;
          background: #58d4dc;
          box-shadow: 0 0 8px rgba(88,212,220,.45);
        }

        .atlas-close {
          border: 0;
          background: transparent;
          color: #9eb1c0;
          cursor: pointer;
          font-size: 22px;
        }

        .atlas-detail-field {
          display: flex;
          flex-direction: column;
          gap: 5px;
          margin-top: 12px;
          font-size: 11px;
        }

        .atlas-detail-field span,
        .atlas-detail-grid span {
          color: #8fa6b7;
        }

        .atlas-detail-field strong,
        .atlas-detail-grid strong {
          color: #e8edf4;
        }

        .atlas-contract p {
          color: #9eb1c0;
          font-size: 10px;
        }

        .atlas-toll {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 7px 0;
          color: #dce5eb;
          font-size: 11px;
        }

        .atlas-toll-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #e9bd70;
        }

        .atlas-empty {
          color: #8fa6b7;
          font-size: 11px;
          line-height: 1.6;
        }

        @media (max-width: 1100px) {
          .atlas-navigation {
            display: flex !important;
            overflow-x: auto;
            max-width: 58vw;
            scrollbar-width: thin;
          }

          .atlas-nav-item {
            padding: 8px;
            font-size: 10px;
          }

          .atlas-module-overlay {
            width: calc(100% - 24px);
            top: 85px;
            bottom: 70px;
            padding: 14px;
          }
        }

        @media (max-width: 700px) {
          .atlas-top-status {
            display: none;
          }

          .atlas-navigation {
            max-width: calc(100vw - 100px);
          }

          .atlas-data-grid,
          .atlas-module-grid {
            grid-template-columns: 1fr;
          }

          .atlas-module-overlay {
            top: 105px;
          }

          .atlas-workspace-toolbar {
            align-items: stretch;
            flex-direction: column;
          }
        }
      `}</style>
    </main>
  )
}

export default App












