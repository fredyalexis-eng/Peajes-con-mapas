// ATLAS ANI AVANZA · Globo territorial (nueva generación).
//
// Un solo lienzo cartográfico continuo: no hay escenas separadas, se desciende
// de escala con vuelos de cámara (país → departamento → corredor → estación).
//
// - Relieve esmeralda por imagen (teselas `relieve_diamante/`, niveles 5–9)
//   con intensidad ajustable. Sin proveedor de terreno en el repo: el globo es
//   elipsoidal y el relieve es visual, no altimétrico.
// - Corredores: líneas eléctricas amarillas desde la capa SIG ANI publicada.
// - Estaciones: marcadores desde el catálogo integrado; solo las 123 con
//   referencia geográfica validada tienen marcador. Las demás existen en los
//   indicadores (no se excluyen) y simplemente no se representan en el mapa.
// - Departamentos: polígonos IGAC cargados de forma diferida.
// - El bucle de render se pausa cuando la pestaña no es visible.

import { useEffect, useRef, useState } from 'react'
import {
  Viewer,
  Cartesian3,
  Cartesian2,
  Color,
  CustomDataSource,
  GeoJsonDataSource,
  UrlTemplateImageryProvider,
  Rectangle,
  BoundingSphere,
  HeadingPitchRange,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  PropertyBag,
  PolylineGlowMaterialProperty,
  ColorMaterialProperty,
  VerticalOrigin,
  ConstantProperty,
  Cartographic,
  type Entity,
} from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import { normalizarEtiqueta, type PeajeCatalogo } from './exploracionDatos'

export type FocoMapa =
  | { kind: 'pais'; nonce: number }
  | { kind: 'peaje'; idPeaje: string; nonce: number }
  | { kind: 'corredor'; codigoGeo: string; nonce: number }
  | { kind: 'departamento'; nombre: string; nonce: number }
  | { kind: 'punto'; lon: number; lat: number; altura: number; nonce: number }

export interface CapasMapa {
  corredores: boolean
  estaciones: boolean
  departamentos: boolean
  relieve: number // 0..1 (alfa de la capa de relieve)
}

export interface ResaltadoMapa {
  peajeId: string | null
  corredorCodigo: string | null
  departamento: string | null
}

interface Props {
  recurso: (ruta: string) => string
  catalogo: PeajeCatalogo[]
  capas: CapasMapa
  foco: FocoMapa | null
  resaltado: ResaltadoMapa
  onPickEstacion: (idPeaje: string) => void
  onPickCorredor: (codigoGeo: string) => void
  onPickDepartamento: (nombre: string) => void
}

const COLOMBIA_RECTANGLE = Rectangle.fromDegrees(-82.5, -6.5, -66.0, 14.5)
const AMARILLO = '#FFD400'

function crearSprite(nucleo: string, halo: string): string {
  const c = document.createElement('canvas')
  c.width = 96
  c.height = 96
  const ctx = c.getContext('2d')!
  const grad = ctx.createRadialGradient(48, 48, 4, 48, 48, 46)
  grad.addColorStop(0, halo)
  grad.addColorStop(0.45, halo)
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 96, 96)
  ctx.beginPath()
  ctx.arc(48, 48, 17, 0, Math.PI * 2)
  ctx.fillStyle = nucleo
  ctx.fill()
  ctx.lineWidth = 4
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'
  ctx.stroke()
  return c.toDataURL('image/png')
}

function tituloDepartamento(valor: string): string {
  const limpio = valor.trim()
  if (!limpio) return 'Bogotá D.C.'
  const minus = limpio.toLowerCase()
  return minus.charAt(0).toUpperCase() + minus.slice(1)
}

export default function GloboTerritorial(props: Props) {
  const contenedorRef = useRef<HTMLDivElement | null>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const corredoresRef = useRef<CustomDataSource | GeoJsonDataSource | null>(null)
  const estacionesRef = useRef<CustomDataSource | null>(null)
  const departamentosRef = useRef<GeoJsonDataSource | null>(null)
  const relieveRef = useRef<{ alpha: number } | null>(null)
  const ultimoVueloRef = useRef<number>(-1)
  const spriteNormalRef = useRef<string>('')
  const spriteSelRef = useRef<string>('')
  const [listos, setListos] = useState(0)

  const propsRef = useRef(props)
  propsRef.current = props

  // Restauración visual de estaciones/corredores/departamentos según resaltado.
  const aplicarResaltado = () => {
    const { resaltado } = propsRef.current
    const dsEst = estacionesRef.current
    if (dsEst) {
      for (const e of dsEst.entities.values) {
        const id = e.properties?.idPeaje?.getValue() as string | undefined
        const activa = !!resaltado.peajeId && id === resaltado.peajeId
        if (e.billboard) {
          e.billboard.image = new ConstantProperty(
            activa ? spriteSelRef.current : spriteNormalRef.current,
          )
          const tam = activa ? 42 : 27
          e.billboard.width = new ConstantProperty(tam)
          e.billboard.height = new ConstantProperty(tam)
        }
      }
    }
    const dsCorr = corredoresRef.current
    if (dsCorr) {
      const haySeleccion = !!resaltado.corredorCodigo
      for (const e of dsCorr.entities.values) {
        if (!e.polyline) continue
        const codigo = e.properties?.COD_PR_IRE?.getValue() as string | undefined
        const activa = !!codigo && codigo === resaltado.corredorCodigo
        const alfa = !haySeleccion ? 0.8 : activa ? 1 : 0.16
        const ancho = activa ? 5 : haySeleccion ? 1.4 : 2.4
        e.polyline.material = new PolylineGlowMaterialProperty({
          glowPower: activa ? 0.22 : 0.1,
          taperPower: 0.6,
          color: Color.fromCssColorString(AMARILLO).withAlpha(alfa),
        })
        e.polyline.width = new ConstantProperty(ancho)
      }
    }
    const dsDept = departamentosRef.current
    if (dsDept) {
      for (const e of dsDept.entities.values) {
        if (!e.polygon) continue
        const nombre = tituloDepartamento(String(e.properties?.departamen?.getValue() ?? ''))
        const activa =
          !!resaltado.departamento &&
          normalizarEtiqueta(nombre) === normalizarEtiqueta(resaltado.departamento)
        e.polygon.material = new ColorMaterialProperty(
          Color.fromCssColorString('#38bdf8').withAlpha(activa ? 0.18 : 0.045),
        )
        e.polygon.outline = new ConstantProperty(true)
        e.polygon.outlineColor = new ConstantProperty(
          Color.fromCssColorString('#7dd3fc').withAlpha(activa ? 0.95 : 0.45),
        )
        e.polygon.outlineWidth = new ConstantProperty(activa ? 2.4 : 1.2)
      }
    }
  }

  // ---- Inicialización única del visor ----
  useEffect(() => {
    const contenedor = contenedorRef.current
    if (!contenedor) return
    let cancelado = false
    const { recurso, catalogo } = propsRef.current

    spriteNormalRef.current = crearSprite('#ffffff', 'rgba(72,209,232,0.38)')
    spriteSelRef.current = crearSprite('#FFD400', 'rgba(255,212,0,0.5)')

    const viewer = new Viewer(contenedor, {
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
      shouldAnimate: true,
      fullscreenButton: false,
      scene3DOnly: true,
      terrainProvider: undefined,
      contextOptions: { webgl: { alpha: false } },
    })
    viewerRef.current = viewer
    viewer.imageryLayers.removeAll()
    viewer.scene.backgroundColor = Color.fromCssColorString('#02070f')
    viewer.scene.globe.baseColor = Color.fromCssColorString('#07131f')
    viewer.scene.globe.showGroundAtmosphere = true
    viewer.camera.setView({ destination: COLOMBIA_RECTANGLE })
    viewer.scene.screenSpaceCameraController.enableTilt = true
    viewer.scene.screenSpaceCameraController.minimumZoomDistance = 3000
    viewer.scene.screenSpaceCameraController.maximumZoomDistance = 9000000

    const relieve = new UrlTemplateImageryProvider({
      url: recurso('relieve_diamante/{z}/{x}/{y}.png'),
      rectangle: Rectangle.fromDegrees(-82.0, -5.5, -66.0, 14.5),
      minimumLevel: 5,
      maximumLevel: 9,
    })
    const capaRelieve = viewer.imageryLayers.addImageryProvider(relieve)
    capaRelieve.alpha = propsRef.current.capas.relieve
    // Tratamiento tonal: las teselas diamante son cian intenso; se atenúan a
    // un relieve pizarra-esmeralda sobrio bajo la interfaz (las líneas y
    // marcadores se dibujan encima y conservan su saturación).
    capaRelieve.brightness = 0.52
    capaRelieve.contrast = 1.08
    capaRelieve.saturation = 0.38
    capaRelieve.gamma = 0.9
    relieveRef.current = capaRelieve
    relieve.errorEvent.addEventListener((error: unknown) => {
      if (error && typeof error === 'object' && 'retry' in error) {
        ;(error as { retry: boolean }).retry = false
      }
      console.debug('ATLAS: tesela de relieve no disponible; se conserva el globo.', error)
    })

    // Estaciones del catálogo (solo con coordenadas validadas).
    const dsEst = new CustomDataSource('Estaciones de peaje')
    estacionesRef.current = dsEst
    viewer.dataSources.add(dsEst)
    for (const p of catalogo) {
      if (!p.validada || p.lat === null || p.lon === null) continue
      dsEst.entities.add({
        position: Cartesian3.fromDegrees(p.lon, p.lat),
        billboard: {
          image: spriteNormalRef.current,
          width: 27,
          height: 27,
          verticalOrigin: VerticalOrigin.CENTER,
        },
        properties: new PropertyBag({
          idPeaje: p.idPeaje,
          nombre: p.nombre,
        }),
      })
    }

    // Corredores SIG ANI.
    void GeoJsonDataSource.load(recurso('datos/ConcesionesCarreteras.min.geojson'), {
      stroke: Color.fromCssColorString(AMARILLO).withAlpha(0.8),
      fill: Color.TRANSPARENT,
      strokeWidth: 2.4,
      clampToGround: false,
    }).then((ds) => {
      if (cancelado || viewer.isDestroyed()) return
      corredoresRef.current = ds
      ds.name = 'Corredores concesionados'
      viewer.dataSources.add(ds)
      aplicarResaltado()
      setListos((n) => n + 1)
    }).catch((e) => console.debug('ATLAS: capa de corredores no cargada.', e))

    // Selección por clic (ignora clics tras arrastrar la cámara).
    let inicioClic: { x: number; y: number } | null = null
    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas)
    handler.setInputAction((mov: { position: Cartesian2 }) => {
      inicioClic = { x: mov.position.x, y: mov.position.y }
    }, ScreenSpaceEventType.LEFT_DOWN)
    handler.setInputAction((mov: { position: Cartesian2 }) => {
      if (inicioClic) {
        const dx = mov.position.x - inicioClic.x
        const dy = mov.position.y - inicioClic.y
        if (Math.hypot(dx, dy) > 6) return
      }
      const picked = viewer.scene.pick(mov.position) as { id?: Entity } | undefined
      const entidad = picked?.id
      if (!entidad?.properties) return
      const idPeaje = entidad.properties.idPeaje?.getValue() as string | undefined
      if (idPeaje) {
        propsRef.current.onPickEstacion(idPeaje)
        return
      }
      const codigo = entidad.properties.COD_PR_IRE?.getValue() as string | undefined
      if (codigo) {
        propsRef.current.onPickCorredor(codigo)
        return
      }
      const deptCrudo = entidad.properties.departamen?.getValue() as string | undefined
      if (deptCrudo !== undefined) {
        propsRef.current.onPickDepartamento(tituloDepartamento(deptCrudo))
      }
    }, ScreenSpaceEventType.LEFT_CLICK)

    const alCambiarVisibilidad = () => {
      viewer.useDefaultRenderLoop = !document.hidden
    }
    document.addEventListener('visibilitychange', alCambiarVisibilidad)

    return () => {
      cancelado = true
      document.removeEventListener('visibilitychange', alCambiarVisibilidad)
      handler.destroy()
      if (!viewer.isDestroyed()) viewer.destroy()
      viewerRef.current = null
      corredoresRef.current = null
      estacionesRef.current = null
      departamentosRef.current = null
      relieveRef.current = null
    }
    // Solo al montar: el catálogo llega ya cargado desde la app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- Capas y relieve ----
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.isDestroyed()) return
    if (corredoresRef.current) corredoresRef.current.show = props.capas.corredores
    if (estacionesRef.current) estacionesRef.current.show = props.capas.estaciones
    if (relieveRef.current) relieveRef.current.alpha = props.capas.relieve

    if (props.capas.departamentos && !departamentosRef.current) {
      void GeoJsonDataSource.load(propsRef.current.recurso('datos/departamentos_colombia.geojson'), {
        stroke: Color.fromCssColorString('#7dd3fc').withAlpha(0.5),
        fill: Color.fromCssColorString('#38bdf8').withAlpha(0.045),
        strokeWidth: 1.2,
        clampToGround: false,
      }).then((ds) => {
        if (viewer.isDestroyed()) return
        departamentosRef.current = ds
        ds.name = 'Departamentos · IGAC'
        ds.show = propsRef.current.capas.departamentos
        viewer.dataSources.add(ds)
        aplicarResaltado()
        setListos((n) => n + 1)
      }).catch((e) => console.debug('ATLAS: límites departamentales no cargados.', e))
    } else if (departamentosRef.current) {
      departamentosRef.current.show = props.capas.departamentos
    }
  }, [props.capas, listos])

  // ---- Resaltado ----
  useEffect(() => {
    aplicarResaltado()
  }, [props.resaltado, listos])

  // ---- Vuelos de cámara ----
  useEffect(() => {
    const viewer = viewerRef.current
    const foco = props.foco
    if (!viewer || viewer.isDestroyed() || !foco) return

    const volarEsfera = (esfera: BoundingSphere, factor = 2.4) => {
      viewer.camera.flyToBoundingSphere(esfera, {
        duration: 2.4,
        offset: new HeadingPitchRange(0, -0.92, Math.max(esfera.radius * factor, 60000)),
      })
    }
    const volarPunto = (lon: number, lat: number, altura: number) => {
      viewer.camera.flyTo({
        destination: Cartesian3.fromDegrees(lon, lat, altura),
        orientation: { heading: 0, pitch: -0.92, roll: 0 },
        duration: 2.2,
      })
    }

    if (foco.nonce === ultimoVueloRef.current) return
    switch (foco.kind) {
      case 'pais':
        viewer.camera.flyTo({ destination: COLOMBIA_RECTANGLE, duration: 2.2 })
        ultimoVueloRef.current = foco.nonce
        break
      case 'punto':
        volarPunto(foco.lon, foco.lat, foco.altura)
        ultimoVueloRef.current = foco.nonce
        break
      case 'peaje': {
        const ds = estacionesRef.current
        const e = ds?.entities.values.find(
          (x) => x.properties?.idPeaje?.getValue() === foco.idPeaje,
        )
        const pos = e?.position?.getValue()
        if (pos) {
          const cartografico = Cartographic.fromCartesian(pos)
          viewer.camera.flyTo({
            destination: Cartesian3.fromRadians(
              cartografico.longitude,
              cartografico.latitude,
              230000,
            ),
            orientation: { heading: 0, pitch: -0.9, roll: 0 },
            duration: 2.3,
          })
          ultimoVueloRef.current = foco.nonce
        }
        break
      }
      case 'corredor': {
        const ds = corredoresRef.current
        const e = ds?.entities.values.find(
          (x) => x.properties?.COD_PR_IRE?.getValue() === foco.codigoGeo,
        )
        const posiciones = e?.polyline?.positions?.getValue()
        if (posiciones && posiciones.length > 0) {
          volarEsfera(BoundingSphere.fromPoints(posiciones), 1.9)
          ultimoVueloRef.current = foco.nonce
        }
        break
      }
      case 'departamento': {
        const ds = departamentosRef.current
        if (!ds) break
        const buscado = normalizarEtiqueta(foco.nombre)
        const puntos: Cartesian3[] = []
        for (const e of ds.entities.values) {
          const nombre = tituloDepartamento(String(e.properties?.departamen?.getValue() ?? ''))
          if (normalizarEtiqueta(nombre) !== buscado) continue
          const jer = e.polygon?.hierarchy?.getValue()
          const recolectar = (pos: Cartesian3[]) => puntos.push(...pos)
          if (jer) {
            recolectar(jer.positions)
            const recolectarHijos = (hs: typeof jer.holes) => {
              for (const h of hs ?? []) recolectar(h.positions)
            }
            recolectarHijos(jer.holes)
          }
        }
        if (puntos.length > 0) {
          volarEsfera(BoundingSphere.fromPoints(puntos), 1.7)
          ultimoVueloRef.current = foco.nonce
        }
        break
      }
    }
  }, [props.foco, listos])

  return <div ref={contenedorRef} className="nx-globo" aria-label="Globo territorial de Colombia" />
}
