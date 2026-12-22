// ATLAS ANI AVANZA · Nueva generación — Exploración territorial continua.
//
// Reemplaza el modelo de cinco escenas por un solo globo a pantalla completa
// con descenso continuo de escala: País → Departamento → Corredor → Estación,
// guiado por la ruta territorial (breadcrumb), un buscador de comando
// (Ctrl+K), una línea de tiempo permanente y un inspector contextual con
// indicadores, gráficas y relaciones reales del catálogo publicado.
//
// Integridad: todo KPI proviene de los agregados mensuales publicados.
// 2026 es parcial (ene–sep) y nunca se anualiza; las estaciones sin
// coordenadas permanecen en los indicadores; el departamento de una estación
// solo se afirma con referencia geográfica ANI validada; la relación
// estación↔corredor se etiqueta como referencia geográfica actual (la
// contractual histórica sigue PENDIENTE_VALIDACION_TEMPORAL en el catálogo).

import { useEffect, useMemo, useRef, useState } from 'react'
import GloboTerritorial, { type FocoMapa } from './atlas/GloboTerritorial'
import {
  cargarDatosAtlas,
  resumenAnio,
  serieAnual,
  sumarSeries,
  rankingProyectos,
  normalizarEtiqueta,
  formatearEntero,
  formatearMoneda,
  variacionPct,
  anioDe,
  type DatosAtlas,
  type FilaMensual,
  type PeajeCatalogo,
  type SerieAnual,
  type Relato,
} from './atlas/exploracionDatos'
import AdminOETR from './atlas/AdminOETR'
import ObservatorioEscena, {
  type RegistroObservatorio,
  type ConcesionObservatorio,
} from './atlas/ObservatorioEscena'
import './App.css'

const recurso = (ruta: string) => `${import.meta.env.BASE_URL}${ruta.replace(/^\/+/, '')}`

type Nivel = 'pais' | 'departamento' | 'corredor' | 'estacion'

interface RutaAtlas {
  nivel: Nivel
  departamento: string | null
  proyecto: string | null
  peajeId: string | null
}

interface Candidato {
  tipo: 'departamento' | 'corredor' | 'estacion'
  etiqueta: string
  detalle: string
  clave: string
}

const RUTA_INICIAL: RutaAtlas = {
  nivel: 'pais',
  departamento: null,
  proyecto: null,
  peajeId: null,
}

const MESES_BARRAS = ['E', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D']

function centroide(estaciones: PeajeCatalogo[]): { lon: number; lat: number } | null {
  const conCoords = estaciones.filter((p) => p.lat !== null && p.lon !== null)
  if (conCoords.length === 0) return null
  return {
    lon: conCoords.reduce((a, p) => a + (p.lon ?? 0), 0) / conCoords.length,
    lat: conCoords.reduce((a, p) => a + (p.lat ?? 0), 0) / conCoords.length,
  }
}

function GraficaSerie({
  serie,
  relato,
  comparada,
  etiqueta,
  etiquetaComparada,
}: {
  serie: SerieAnual[]
  relato: Relato
  comparada?: SerieAnual[]
  etiqueta: string
  etiquetaComparada?: string
}) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 340
  const H = 124
  const PAD = 8
  const valorDe = (s: SerieAnual) => (relato === 'trafico' ? s.trafico : s.recaudo)
  const valores = serie.map(valorDe)
  const valoresComp = comparada?.map(valorDe) ?? []
  const max = Math.max(1, ...valores.filter((v): v is number => v !== null), ...valoresComp.filter((v): v is number => v !== null))
  const n = serie.length
  const xDe = (i: number) => PAD + (i * (W - PAD * 2)) / Math.max(n - 1, 1)
  const yDe = (v: number) => H - 10 - (v / max) * (H - 28)

  const segmentos = (vals: Array<number | null>) => {
    const runs: Array<Array<[number, number]>> = []
    let actual: Array<[number, number]> = []
    vals.forEach((v, i) => {
      if (v === null) {
        if (actual.length > 0) runs.push(actual)
        actual = []
      } else {
        actual.push([xDe(i), yDe(v)])
      }
    })
    if (actual.length > 0) runs.push(actual)
    return runs
  }
  const linea = (vals: Array<number | null>) =>
    segmentos(vals)
      .flatMap((run) => run.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`))
      .join(' ')
  const area = (vals: Array<number | null>) =>
    segmentos(vals)
      .filter((run) => run.length > 1)
      .flatMap((run) => [
        `M${run[0][0].toFixed(1)},${(H - 8).toFixed(1)}`,
        ...run.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`),
        `L${run[run.length - 1][0].toFixed(1)},${(H - 8).toFixed(1)}`,
        'Z',
      ])
      .join(' ')

  const alMover = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const idx = Math.round(((e.clientX - rect.left) / rect.width) * (n - 1))
    setHover(Math.min(Math.max(idx, 0), n - 1))
  }

  const fmtValor = (v: number | null) =>
    v === null ? 'Sin dato' : relato === 'trafico' ? formatearEntero(v) : formatearMoneda(v)
  const sel = hover !== null ? serie[hover] : null

  return (
    <div className="nx-grafica" onMouseMove={alMover} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="nx-grafica-svg" aria-hidden="true">
        <defs>
          <linearGradient id="nx-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#37e0b0" stopOpacity="0.38" />
            <stop offset="100%" stopColor="#37e0b0" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0.33, 0.66].map((f) => (
          <line key={f} x1={PAD} x2={W - PAD} y1={H * f} y2={H * f} className="nx-grafica-grid" />
        ))}
        <path d={area(valores)} fill="url(#nx-grad)" stroke="none" />
        {comparada && <path d={linea(valoresComp)} className="nx-grafica-comp" fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        <path d={linea(valores)} className="nx-grafica-main" fill="none" strokeWidth={2.2} vectorEffect="non-scaling-stroke" />
        {hover !== null && valores[hover] !== null && (
          <circle cx={xDe(hover)} cy={yDe(valores[hover] as number)} r={3.4} className="nx-grafica-punto" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      <div className="nx-grafica-ejes">
        <span>{serie[0]?.anio}</span>
        <span>{relato === 'trafico' ? 'Vehículos reportados' : 'Recaudo · pesos corrientes'}</span>
        <span>{serie[serie.length - 1]?.anio}</span>
      </div>
      {sel && (
        <div className="nx-grafica-tip" style={{ left: `${(hover! / Math.max(n - 1, 1)) * 100}%` }}>
          <strong>{sel.anio}{sel.parcial ? ' · parcial' : ''}</strong>
          <span>{etiqueta}: {fmtValor(relato === 'trafico' ? sel.trafico : sel.recaudo)}</span>
          {comparada && (
            <span>
              {etiquetaComparada}: {fmtValor(relato === 'trafico' ? (comparada[hover!]?.trafico ?? null) : (comparada[hover!]?.recaudo ?? null))}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function BarrasMeses({
  filas,
  anio,
  relato,
}: {
  filas: FilaMensual[] | undefined
  anio: number
  relato: Relato
}) {
  const porMes = new Map<number, number>()
  for (const f of filas ?? []) {
    if (f.periodo.startsWith(`${anio}-`)) {
      porMes.set(Number(f.periodo.slice(5, 7)), relato === 'trafico' ? f.trafico : f.recaudo)
    }
  }
  const max = Math.max(1, ...porMes.values())
  return (
    <div className="nx-barras" role="img" aria-label={`Detalle mensual ${anio}`}>
      {MESES_BARRAS.map((letra, i) => {
        const mes = i + 1
        const valor = porMes.get(mes)
        const alto = valor === undefined ? 0 : Math.max((valor / max) * 100, 3)
        return (
          <div key={mes} className="nx-barras-col" title={valor === undefined ? `${letra} ${anio}: sin dato` : `${letra} ${anio}: ${relato === 'trafico' ? formatearEntero(valor) : formatearMoneda(valor)}`}>
            <div
              className={valor === undefined ? 'nx-barras-bar sin-dato' : 'nx-barras-bar'}
              style={{ height: `${alto}%` }}
            />
            <span>{letra}</span>
          </div>
        )
      })}
    </div>
  )
}

export default function App() {
  const [datos, setDatos] = useState<DatosAtlas | null>(null)
  const [errorCarga, setErrorCarga] = useState<string | null>(null)
  const [ruta, setRuta] = useState<RutaAtlas>(RUTA_INICIAL)
  const [anio, setAnio] = useState(2026)
  const [relato, setRelato] = useState<Relato>('trafico')
  const [foco, setFoco] = useState<FocoMapa | null>(null)
  const nonceRef = useRef(0)
  const [capas, setCapas] = useState({ corredores: true, estaciones: true, departamentos: false, relieve: 0.88 })
  const [capasAbierto, setCapasAbierto] = useState(false)
  const [fuentesAbierto, setFuentesAbierto] = useState(false)
  const [observatorioAbierto, setObservatorioAbierto] = useState(false)
  const [adminAbierto, setAdminAbierto] = useState(false)
  const [paletaAbierta, setPaletaAbierta] = useState(false)
  const [consulta, setConsulta] = useState('')
  const [cursorPaleta, setCursorPaleta] = useState(0)
  const [reproduciendo, setReproduciendo] = useState(false)
  const [inspectorColapsado, setInspectorColapsado] = useState(false)
  const [compararClave, setCompararClave] = useState<string>('')
  const entradaPaletaRef = useRef<HTMLInputElement | null>(null)

  const anioMax = datos?.anios[datos.anios.length - 1] ?? 2026
  const anioMin = datos?.anios[0] ?? 2014

  useEffect(() => {
    let cancelado = false
    cargarDatosAtlas(recurso)
      .then((d) => {
        if (cancelado) return
        setDatos(d)
        setAnio(d.anios[d.anios.length - 1] ?? 2026)
      })
      .catch((e: unknown) => {
        if (!cancelado) setErrorCarga(e instanceof Error ? e.message : 'No se pudieron cargar los datos publicados.')
      })
    return () => {
      cancelado = true
    }
  }, [])

  useEffect(() => {
    if (!reproduciendo) return
    const id = window.setInterval(() => {
      if (anio >= anioMax) {
        setReproduciendo(false)
      } else {
        setAnio(anio + 1)
      }
    }, 1100)
    return () => window.clearInterval(id)
  }, [reproduciendo, anio, anioMax])

  useEffect(() => {
    const alTecla = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletaAbierta(true)
      }
      if (e.key === 'Escape') {
        setPaletaAbierta(false)
        setCapasAbierto(false)
      }
    }
    window.addEventListener('keydown', alTecla)
    return () => window.removeEventListener('keydown', alTecla)
  }, [])

  useEffect(() => {
    if (paletaAbierta) {
      setConsulta('')
      setCursorPaleta(0)
      const t = window.setTimeout(() => entradaPaletaRef.current?.focus(), 60)
      return () => window.clearTimeout(t)
    }
  }, [paletaAbierta])

  const proyectoPorGeo = useMemo(() => {
    const mapa = new Map<string, string>()
    if (datos) {
      for (const [proyecto, geo] of datos.geoPorProyecto) mapa.set(geo.codigo, proyecto)
    }
    return mapa
  }, [datos])

  const proyectoDePeaje = (p: PeajeCatalogo): string | null => {
    if (!datos || !p.validada || !p.proyectoReportado) return null
    const clave = normalizarEtiqueta(p.proyectoReportado)
    for (const nombre of datos.proyectoSeries.keys()) {
      if (normalizarEtiqueta(nombre) === clave) return nombre
    }
    return null
  }

  const irPais = () => {
    setRuta(RUTA_INICIAL)
    setCompararClave('')
    setFoco({ kind: 'pais', nonce: ++nonceRef.current })
  }

  const irDepartamento = (nombre: string) => {
    setRuta({ nivel: 'departamento', departamento: nombre, proyecto: null, peajeId: null })
    setCompararClave('')
    setCapas((c) => ({ ...c, departamentos: true }))
    setFoco({ kind: 'departamento', nombre, nonce: ++nonceRef.current })
  }

  const irCorredor = (proyecto: string) => {
    if (!datos) return
    setRuta((prev) => ({
      nivel: 'corredor',
      proyecto,
      peajeId: null,
      departamento: prev.nivel === 'estacion' ? prev.departamento : null,
    }))
    setCompararClave('')
    const geo = datos.geoPorProyecto.get(proyecto) ??
      datos.geoCorredores.find((g) => g.nombre === proyecto)
    if (geo) {
      setFoco({ kind: 'corredor', codigoGeo: geo.codigo, nonce: ++nonceRef.current })
      return
    }
    const asociadas = datos.estacionesPorProyectoNorm.get(normalizarEtiqueta(proyecto)) ?? []
    const centro = centroide(asociadas)
    if (centro) {
      setFoco({ kind: 'punto', lon: centro.lon, lat: centro.lat, altura: 520000, nonce: ++nonceRef.current })
    } else {
      setFoco({ kind: 'pais', nonce: ++nonceRef.current })
    }
  }

  const irPeaje = (idPeaje: string) => {
    if (!datos) return
    const p = datos.porIdPeaje.get(idPeaje)
    if (!p) return
    const proyecto = proyectoDePeaje(p)
    setRuta({
      nivel: 'estacion',
      departamento: p.validada ? p.departamento : null,
      proyecto,
      peajeId: idPeaje,
    })
    setCompararClave('')
    if (p.validada && p.lat !== null && p.lon !== null) {
      setFoco({ kind: 'peaje', idPeaje, nonce: ++nonceRef.current })
    }
  }

  const irNivelBreadcrumb = (nivel: Nivel) => {
    if (nivel === 'pais') irPais()
    else if (nivel === 'departamento' && ruta.departamento) irDepartamento(ruta.departamento)
    else if (nivel === 'corredor' && ruta.proyecto) irCorredor(ruta.proyecto)
    else if (nivel === 'estacion' && ruta.peajeId) irPeaje(ruta.peajeId)
  }

  // Series de la entidad actual según la ruta.
  const filasDepartamento = useMemo(() => {
    if (!datos || ruta.nivel !== 'departamento' || !ruta.departamento) return undefined
    const estaciones = datos.peajesPorDepartamento.get(ruta.departamento) ?? []
    return sumarSeries(estaciones.map((p) => datos.peajeSeries.get(p.idPeaje) ?? []))
  }, [datos, ruta.nivel, ruta.departamento])

  const filasEntidad: FilaMensual[] | undefined = !datos
    ? undefined
    : ruta.nivel === 'pais'
      ? datos.nacional
      : ruta.nivel === 'departamento'
        ? filasDepartamento
        : ruta.nivel === 'corredor' && ruta.proyecto
          ? datos.proyectoSeries.get(ruta.proyecto)
          : ruta.nivel === 'estacion' && ruta.peajeId
            ? datos.peajeSeries.get(ruta.peajeId)
            : undefined

  const resumen = resumenAnio(filasEntidad, anio)
  const resumenPrevio = resumenAnio(filasEntidad, anio - 1)
  // Si el año consultado es parcial, la comparación justa es contra los
  // mismos meses del año anterior (nunca contra un año completo).
  const previoComparable = (() => {
    if (!filasEntidad || resumen.meses === 0) return null
    if (!resumen.parcial) {
      return resumenPrevio.meses > 0
        ? (relato === 'trafico' ? resumenPrevio.trafico : resumenPrevio.recaudo)
        : null
    }
    const mesesPresentes = new Set(
      filasEntidad.filter((f) => anioDe(f.periodo) === anio).map((f) => f.periodo.slice(5, 7)),
    )
    let suma = 0
    let encontrados = 0
    for (const f of filasEntidad) {
      if (anioDe(f.periodo) === anio - 1 && mesesPresentes.has(f.periodo.slice(5, 7))) {
        suma += relato === 'trafico' ? f.trafico : f.recaudo
        encontrados += 1
      }
    }
    return encontrados > 0 ? suma : null
  })()
  const variacion = variacionPct(
    resumen.meses > 0 ? (relato === 'trafico' ? resumen.trafico : resumen.recaudo) : null,
    previoComparable,
  )
  const serie = useMemo(
    () => (datos ? serieAnual(filasEntidad, datos.anios) : []),
    [datos, filasEntidad],
  )

  const filasComparadas: FilaMensual[] | undefined = !datos || !compararClave
    ? undefined
    : ruta.nivel === 'corredor'
      ? datos.proyectoSeries.get(compararClave)
      : ruta.nivel === 'estacion'
        ? datos.peajeSeries.get(compararClave)
        : undefined
  const serieComparada = useMemo(
    () => (datos && filasComparadas ? serieAnual(filasComparadas, datos.anios) : undefined),
    [datos, filasComparadas],
  )
  const resumenComparado = resumenAnio(filasComparadas, anio)
  const etiquetaComparada = ruta.nivel === 'estacion'
    ? (datos?.porIdPeaje.get(compararClave)?.nombre ?? compararClave)
    : compararClave

  const resaltado = useMemo(
    () => ({
      peajeId: ruta.peajeId,
      corredorCodigo: ruta.proyecto
        ? (datos?.geoPorProyecto.get(ruta.proyecto)?.codigo ??
          datos?.geoCorredores.find((g) => g.nombre === ruta.proyecto)?.codigo ??
          null)
        : null,
      departamento: ruta.departamento,
    }),
    [datos, ruta.proyecto, ruta.peajeId, ruta.departamento],
  )

  const candidatos = useMemo<Candidato[]>(() => {
    if (!datos) return []
    const lista: Candidato[] = []
    for (const dep of datos.departamentos) {
      lista.push({ tipo: 'departamento', etiqueta: dep, detalle: 'Departamento · estaciones validadas', clave: dep })
    }
    const proyectosVistos = new Set<string>()
    for (const nombre of datos.proyectoSeries.keys()) {
      proyectosVistos.add(nombre)
      lista.push({ tipo: 'corredor', etiqueta: nombre, detalle: 'Corredor · serie mensual por proyecto', clave: nombre })
    }
    for (const g of datos.geoCorredores) {
      if (!proyectosVistos.has(g.nombre)) {
        lista.push({ tipo: 'corredor', etiqueta: g.nombre, detalle: `Trazo SIG ANI · ${g.codigo}`, clave: g.nombre })
      }
    }
    for (const p of datos.catalogo) {
      lista.push({
        tipo: 'estacion',
        etiqueta: p.nombre,
        detalle: p.validada
          ? `Estación · ${p.municipio ?? ''} ${p.departamento ?? ''}`.trim()
          : 'Estación · pendiente de georreferenciación',
        clave: p.idPeaje,
      })
    }
    return lista
  }, [datos])

  const resultadosPaleta = useMemo(() => {
    const tokens = normalizarEtiqueta(consulta).split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return candidatos.slice(0, 10)
    return candidatos
      .filter((c) => {
        const texto = normalizarEtiqueta(`${c.etiqueta} ${c.detalle}`)
        return tokens.every((t) => texto.includes(t))
      })
      .slice(0, 12)
  }, [candidatos, consulta])

  const ejecutarCandidato = (c: Candidato) => {
    setPaletaAbierta(false)
    if (c.tipo === 'departamento') irDepartamento(c.clave)
    else if (c.tipo === 'corredor') irCorredor(c.clave)
    else irPeaje(c.clave)
  }

  // Adaptadores para el Observatorio heredado (mismos datos publicados).
  const observatorioRegistros = useMemo<RegistroObservatorio[]>(() => {
    if (!datos) return []
    return datos.catalogo.map((p) => {
      const filas = datos.peajeSeries.get(p.idPeaje) ?? []
      const anios: Record<string, { t: number; r: number }> = {}
      for (const s of serieAnual(filas, datos.anios)) {
        if (s.trafico !== null && s.recaudo !== null) anios[String(s.anio)] = { t: s.trafico, r: s.recaudo }
      }
      const reg: RegistroObservatorio = {
        nombre: p.nombre,
        idPeaje: Number(p.idPeaje) || 0,
        cod: p.codigoAnterior ?? '',
        anios,
        mensual: filas.map((f) => ({ periodo: f.periodo, trafico_total: f.trafico, recaudo_total: f.recaudo })),
      }
      if (p.validada && p.lat !== null && p.lon !== null) {
        reg.ani = {
          idPeaje: Number(p.idPeaje) || 0,
          nombre: p.nombre,
          departamento: p.departamento ?? '',
          municipio: p.municipio ?? '',
          proyecto: p.proyectoReportado ?? '',
          lat: p.lat,
          lon: p.lon,
        }
      }
      return reg
    })
  }, [datos])

  const observatorioConcesiones = useMemo<ConcesionObservatorio[]>(
    () => (datos ? datos.geoCorredores.map((g) => ({ codigo: g.codigo, nombre: g.nombre })) : []),
    [datos],
  )

  const irDesdeObservatorio = {
    alCambiarDepartamento: (dep: string) => {
      if (dep) irDepartamento(dep)
      else irPais()
    },
    alCambiarCorredor: (codigo: string) => {
      if (!codigo) {
        if (ruta.departamento) irDepartamento(ruta.departamento)
        else irPais()
        return
      }
      const proyecto = proyectoPorGeo.get(codigo) ??
        datos?.geoCorredores.find((g) => g.codigo === codigo)?.nombre
      if (proyecto) irCorredor(proyecto)
    },
    alCambiarPeaje: (id: number | null) => {
      if (id === null) {
        if (ruta.proyecto) irCorredor(ruta.proyecto)
        else if (ruta.departamento) irDepartamento(ruta.departamento)
        else irPais()
        return
      }
      irPeaje(String(id))
    },
  }

  const topCorredores = useMemo(
    () => (datos ? rankingProyectos(datos, anio, relato, 6) : []),
    [datos, anio, relato],
  )

  const estacionesDepartamentoTop = useMemo(() => {
    if (!datos || !ruta.departamento) return []
    const lista = datos.peajesPorDepartamento.get(ruta.departamento) ?? []
    return lista
      .map((p) => {
        const r = resumenAnio(datos.peajeSeries.get(p.idPeaje), anio)
        return { peaje: p, valor: relato === 'trafico' ? r.trafico : r.recaudo, meses: r.meses }
      })
      .filter((x) => x.meses > 0)
      .sort((a, b) => b.valor - a.valor)
      .slice(0, 8)
  }, [datos, ruta.departamento, anio, relato])

  const peajeActual = ruta.peajeId && datos ? datos.porIdPeaje.get(ruta.peajeId) : undefined
  const proyectoActual = ruta.proyecto
  const geoActual = proyectoActual && datos
    ? (datos.geoPorProyecto.get(proyectoActual) ?? datos.geoCorredores.find((g) => g.nombre === proyectoActual))
    : undefined
  const estacionesDeCorredor = proyectoActual && datos
    ? (datos.estacionesPorProyectoNorm.get(normalizarEtiqueta(proyectoActual)) ?? [])
    : []

  const migas: Array<{ nivel: Nivel; etiqueta: string }> = [{ nivel: 'pais', etiqueta: 'Colombia' }]
  if (ruta.departamento) migas.push({ nivel: 'departamento', etiqueta: ruta.departamento })
  if (ruta.proyecto) migas.push({ nivel: 'corredor', etiqueta: ruta.proyecto })
  if (peajeActual) migas.push({ nivel: 'estacion', etiqueta: peajeActual.nombre })

  const tituloNivel =
    ruta.nivel === 'pais'
      ? 'Colombia'
      : ruta.nivel === 'departamento'
        ? ruta.departamento
        : ruta.nivel === 'corredor'
          ? proyectoActual
          : peajeActual?.nombre

  const fmtRelato = (v: number) => (relato === 'trafico' ? formatearEntero(v) : formatearMoneda(v))

  if (errorCarga) {
    return (
      <div className="nx-pantalla">
        <div className="nx-error">
          <strong>ATLAS ANI AVANZA</strong>
          <p>No se pudieron cargar los datos publicados. {errorCarga}</p>
          <button type="button" onClick={() => window.location.reload()}>Reintentar</button>
        </div>
      </div>
    )
  }

  if (!datos) {
    return (
      <div className="nx-pantalla">
        <div className="nx-cargando">
          <span className="nx-marca">ANI</span>
          <strong>ATLAS ANI AVANZA</strong>
          <p>Cargando el territorio y el histórico OETR…</p>
        </div>
      </div>
    )
  }

  return (
    <div className="nx-app">
      <GloboTerritorial
        recurso={recurso}
        catalogo={datos.catalogo}
        capas={capas}
        foco={foco}
        resaltado={resaltado}
        onPickEstacion={(id) => irPeaje(id)}
        onPickCorredor={(codigo) => {
          const proyecto = proyectoPorGeo.get(codigo) ??
            datos.geoCorredores.find((g) => g.codigo === codigo)?.nombre
          if (proyecto) irCorredor(proyecto)
        }}
        onPickDepartamento={(nombre) => irDepartamento(nombre)}
      />

      {/* Barra superior: marca institucional + ruta territorial */}
      <header className="nx-topbar">
        <div className="nx-marca-bloque">
          <span className="nx-marca">ANI</span>
          <div>
            <strong>ATLAS ANI AVANZA</strong>
            <small>Exploración territorial · Infraestructura vial concesionada</small>
          </div>
        </div>
        <nav className="nx-ruta" aria-label="Ruta territorial">
          {migas.map((m, i) => (
            <span key={m.nivel} className="nx-ruta-item">
              {i > 0 && <span className="nx-ruta-sep">›</span>}
              <button
                type="button"
                className={i === migas.length - 1 ? 'activa' : ''}
                onClick={() => irNivelBreadcrumb(m.nivel)}
              >
                {m.etiqueta}
              </button>
            </span>
          ))}
        </nav>
        <div className="nx-topbar-der">
          <button type="button" className="nx-dane" onClick={() => setFuentesAbierto(true)} title="Ver fuentes y método">
            <span className="nx-dane-check">✓</span>
            <span><b>DANE · NTC PE 1000:2020</b><small>24-PE-E6-OE44</small></span>
          </button>
          <span className="nx-corte">OETR · Corte {datos.estadoActual?.ultimo_informe?.periodo_corte ?? '2026-09'}</span>
        </div>
      </header>

      {/* Riel izquierdo de herramientas */}
      <div className="nx-rail" aria-label="Herramientas de exploración">
        <button type="button" className="nx-rail-btn" onClick={() => setPaletaAbierta(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M20 20l-3.8-3.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          <span>Explorar</span>
          <small>Ctrl K</small>
        </button>
        <button type="button" className={`nx-rail-btn ${capasAbierto ? 'abierto' : ''}`} onClick={() => setCapasAbierto((v) => !v)} aria-expanded={capasAbierto}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9 4.5-9 4.5-9-4.5L12 3z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /><path d="M3 12.5l9 4.5 9-4.5M3 17l9 4.5 9-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>
          <span>Capas</span>
        </button>
        <button type="button" className="nx-rail-btn" onClick={() => setObservatorioAbierto(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V9M10 20V4M16 20v-8M22 20H2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          <span>Observatorio</span>
        </button>
        <button type="button" className="nx-rail-btn" onClick={() => setFuentesAbierto(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M12 11v5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="8" r="1.3" fill="currentColor" /></svg>
          <span>Fuentes</span>
        </button>
        <button type="button" className="nx-rail-btn" onClick={() => setAdminAbierto(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span>Actualizar OETR</span>
          <small>solo sesión</small>
        </button>
      </div>

      {capasAbierto && (
        <div className="nx-capaspop" role="group" aria-label="Capas del mapa">
          <strong>Capas</strong>
          <label><input type="checkbox" checked={capas.corredores} onChange={(e) => setCapas((c) => ({ ...c, corredores: e.target.checked }))} /> Corredores concesionados</label>
          <label><input type="checkbox" checked={capas.estaciones} onChange={(e) => setCapas((c) => ({ ...c, estaciones: e.target.checked }))} /> Estaciones con referencia validada</label>
          <label><input type="checkbox" checked={capas.departamentos} onChange={(e) => setCapas((c) => ({ ...c, departamentos: e.target.checked }))} /> Departamentos (IGAC, carga diferida)</label>
          <label className="nx-capaspop-relieve">
            Relieve esmeralda
            <input type="range" min={0} max={100} value={Math.round(capas.relieve * 100)} onChange={(e) => setCapas((c) => ({ ...c, relieve: Number(e.target.value) / 100 }))} />
            <span>{Math.round(capas.relieve * 100)}%</span>
          </label>
          <p>Las estaciones sin georreferenciación no tienen marcador, pero sí cuentan en todos los indicadores.</p>
        </div>
      )}

      {/* Inspector contextual */}
      <aside className={`nx-inspector ${inspectorColapsado ? 'colapsado' : ''}`}>
        <button
          type="button"
          className="nx-inspector-toggle"
          onClick={() => setInspectorColapsado((v) => !v)}
          aria-expanded={!inspectorColapsado}
          title={inspectorColapsado ? 'Expandir inspector' : 'Colapsar inspector'}
        >
          {inspectorColapsado ? '‹' : '›'}
        </button>
        {!inspectorColapsado && (
          <div className="nx-inspector-cuerpo">
            <div className="nx-kicker">
              {ruta.nivel === 'pais' ? 'NACIÓN' : ruta.nivel === 'departamento' ? 'DEPARTAMENTO' : ruta.nivel === 'corredor' ? 'CORREDOR · PROYECTO' : 'ESTACIÓN DE PEAJE'}
              {resumen.parcial && <span className="nx-chip-parcial">Año parcial</span>}
            </div>
            <h1>{tituloNivel}</h1>

            {ruta.nivel === 'estacion' && peajeActual && (
              <div className="nx-ficha">
                {peajeActual.validada ? (
                  <span>{peajeActual.municipio ?? 'Sin municipio'} · {peajeActual.departamento ?? '—'} — Geografía validada ANI</span>
                ) : (
                  <span>Pendiente de georreferenciación · incluida en los indicadores</span>
                )}
                {peajeActual.inicio && (
                  <span>Histórico OETR: {peajeActual.inicio} a {peajeActual.fin} ({peajeActual.mesesHistorico} meses)</span>
                )}
                {proyectoActual && (
                  <button type="button" className="nx-enlace" onClick={() => irCorredor(proyectoActual)}>
                    Ver corredor asociado (referencia geográfica ANI actual)
                  </button>
                )}
              </div>
            )}

            {ruta.nivel === 'corredor' && (
              <div className="nx-ficha">
                {geoActual ? (
                  <>
                    <span>Trazo SIG ANI {geoActual.codigo}{geoActual.estado ? ` · ${geoActual.estado}` : ''}</span>
                    {geoActual.concesionario && <span>{geoActual.concesionario}</span>}
                  </>
                ) : (
                  <span>Sin trazo SIG coincidente por nombre en la capa publicada</span>
                )}
                <span>{estacionesDeCorredor.length} estación(es) con este proyecto reportado en la capa geográfica ANI actual.</span>
              </div>
            )}

            <div className="nx-relato" role="tablist" aria-label="Indicador principal">
              <button type="button" className={relato === 'trafico' ? 'activo' : ''} onClick={() => setRelato('trafico')}>Tráfico</button>
              <button type="button" className={relato === 'recaudo' ? 'activo' : ''} onClick={() => setRelato('recaudo')}>Recaudo</button>
            </div>

            {filasEntidad && filasEntidad.length > 0 ? (
              <>
                <div className="nx-kpis">
                  <div className="nx-kpi">
                    <small>Tráfico {anio}</small>
                    <strong>{resumen.meses > 0 ? formatearEntero(resumen.trafico) : 'Sin dato'}</strong>
                  </div>
                  <div className="nx-kpi">
                    <small>Recaudo {anio} · COP</small>
                    <strong>{resumen.meses > 0 ? formatearMoneda(resumen.recaudo) : 'Sin dato'}</strong>
                  </div>
                  <div className="nx-kpi">
                    <small>TPDM {anio}</small>
                    <strong>{resumen.tpdm !== null ? formatearEntero(resumen.tpdm) : 'Sin dato'}</strong>
                  </div>
                </div>
                <div className="nx-variacion">
                  {variacion !== null ? (
                    <span className={variacion >= 0 ? 'positiva' : 'negativa'}>
                      {variacion >= 0 ? '+' : '−'}{Math.abs(variacion * 100).toFixed(1).replace('.', ',')}% frente a {resumen.parcial ? 'los mismos meses de ' : ''}{anio - 1} en {relato === 'trafico' ? 'tráfico' : 'recaudo'}
                    </span>
                  ) : (
                    <span className="nx-sin-dato">Sin variación calculable (sin dato en {anio - 1})</span>
                  )}
                  <span className="nx-sin-dato">
                    {resumen.meses > 0
                      ? `${resumen.meses} de 12 meses con dato${resumen.parcial ? ' · corte parcial' : ''}`
                      : `Sin dato en ${anio} · la serie histórica se muestra en la gráfica`}
                  </span>
                </div>
                <GraficaSerie
                  serie={serie}
                  relato={relato}
                  comparada={serieComparada}
                  etiqueta={tituloNivel ?? 'Entidad'}
                  etiquetaComparada={compararClave ? etiquetaComparada : undefined}
                />
                <BarrasMeses filas={filasEntidad} anio={anio} relato={relato} />
              </>
            ) : (
              <p className="nx-sin-dato-grande">
                Sin serie mensual asociada en los agregados publicados para esta entidad.
                {ruta.nivel === 'departamento' && ' Solo se agregan estaciones con referencia geográfica validada.'}
              </p>
            )}

            {(ruta.nivel === 'corredor' || ruta.nivel === 'estacion') && (
              <div className="nx-comparar">
                <label htmlFor="nx-comparar-sel">Comparar con</label>
                <select
                  id="nx-comparar-sel"
                  value={compararClave}
                  onChange={(e) => setCompararClave(e.target.value)}
                >
                  <option value="">Sin comparación</option>
                  {ruta.nivel === 'corredor'
                    ? [...datos.proyectoSeries.keys()]
                        .filter((n) => n !== ruta.proyecto)
                        .sort((a, b) => a.localeCompare(b, 'es'))
                        .map((n) => <option key={n} value={n}>{n}</option>)
                    : datos.catalogo
                        .filter((p) => p.idPeaje !== ruta.peajeId)
                        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
                        .map((p) => <option key={p.idPeaje} value={p.idPeaje}>{p.nombre}</option>)}
                </select>
                {compararClave && filasComparadas && (
                  <p className="nx-comparar-res">
                    {etiquetaComparada} · {anio}: <b>{resumenComparado.meses > 0 ? fmtRelato(relato === 'trafico' ? resumenComparado.trafico : resumenComparado.recaudo) : 'Sin dato'}</b>
                  </p>
                )}
              </div>
            )}

            {ruta.nivel === 'pais' && (
              <div className="nx-top">
                <h2>Corredores con mayor {relato === 'trafico' ? 'tráfico' : 'recaudo'} en {anio}</h2>
                {topCorredores.map((t) => (
                  <button type="button" key={t.nombre} className="nx-top-item" onClick={() => irCorredor(t.nombre)}>
                    <span>{t.nombre}</span>
                    <b>{fmtRelato(t.valor)}</b>
                  </button>
                ))}
                <p className="nx-nota">Las 163 estaciones del catálogo —incluidas las 40 sin georreferenciar— están en estos totales.</p>
              </div>
            )}

            {ruta.nivel === 'departamento' && (
              <div className="nx-top">
                <h2>Estaciones validadas del departamento</h2>
                <p className="nx-nota">
                  {(datos.peajesPorDepartamento.get(ruta.departamento ?? '') ?? []).length} estaciones con referencia ANI validada.
                  Las pendientes de georreferenciación no se atribuyen a ningún departamento.
                </p>
                {estacionesDepartamentoTop.map((x) => (
                  <button type="button" key={x.peaje.idPeaje} className="nx-top-item" onClick={() => irPeaje(x.peaje.idPeaje)}>
                    <span>{x.peaje.nombre}{x.peaje.municipio ? ` · ${x.peaje.municipio}` : ''}</span>
                    <b>{fmtRelato(x.valor)}</b>
                  </button>
                ))}
              </div>
            )}

            {ruta.nivel === 'corredor' && estacionesDeCorredor.length > 0 && (
              <div className="nx-top">
                <h2>Estaciones en la referencia geográfica actual</h2>
                <p className="nx-nota">Proyecto reportado por la capa SIG ANI. La asignación contractual histórica permanece pendiente de validación temporal en el catálogo.</p>
                {estacionesDeCorredor.slice(0, 10).map((p) => (
                  <button type="button" key={p.idPeaje} className="nx-top-item" onClick={() => irPeaje(p.idPeaje)}>
                    <span>{p.nombre}{p.municipio ? ` · ${p.municipio}` : ''}</span>
                    <b>{p.municipio ?? ''}</b>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Línea de tiempo permanente */}
      <div className="nx-timeline">
        <button
          type="button"
          className="nx-timeline-play"
          onClick={() => {
            if (anio >= anioMax) setAnio(anioMin)
            setReproduciendo((v) => !v)
          }}
          aria-label={reproduciendo ? 'Pausar reproducción' : 'Reproducir evolución anual'}
        >
          {reproduciendo ? '❚❚' : '▶'}
        </button>
        <span className="nx-timeline-anio">{anio}{anio === anioMax ? ' · parcial' : ''}</span>
        <input
          type="range"
          min={anioMin}
          max={anioMax}
          step={1}
          value={anio}
          onChange={(e) => {
            setReproduciendo(false)
            setAnio(Number(e.target.value))
          }}
          aria-label="Año de consulta"
          className="nx-timeline-range"
        />
        <span className="nx-timeline-fin">2014 — {anioMax}</span>
      </div>

      {/* Buscador de comando */}
      {paletaAbierta && (
        <div className="nx-paleta-fondo" onClick={() => setPaletaAbierta(false)}>
          <div className="nx-paleta" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Buscar en ATLAS">
            <input
              ref={entradaPaletaRef}
              type="search"
              placeholder="Buscar departamento, corredor o estación…"
              value={consulta}
              onChange={(e) => {
                setConsulta(e.target.value)
                setCursorPaleta(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setCursorPaleta((i) => Math.min(i + 1, resultadosPaleta.length - 1))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setCursorPaleta((i) => Math.max(i - 1, 0))
                } else if (e.key === 'Enter') {
                  const c = resultadosPaleta[cursorPaleta] ?? resultadosPaleta[0]
                  if (c) ejecutarCandidato(c)
                }
              }}
            />
            <div className="nx-paleta-lista">
              {resultadosPaleta.map((c, i) => (
                <button
                  type="button"
                  key={`${c.tipo}-${c.clave}`}
                  className={`nx-paleta-item ${i === cursorPaleta ? 'activo' : ''}`}
                  onMouseEnter={() => setCursorPaleta(i)}
                  onClick={() => ejecutarCandidato(c)}
                >
                  <span className={`nx-tipo nx-tipo-${c.tipo}`}>{c.tipo === 'departamento' ? 'DEP' : c.tipo === 'corredor' ? 'COR' : 'PEAJE'}</span>
                  <span className="nx-paleta-txt">
                    <b>{c.etiqueta}</b>
                    <small>{c.detalle}</small>
                  </span>
                </button>
              ))}
              {resultadosPaleta.length === 0 && <p className="nx-paleta-vacio">Sin coincidencias en el catálogo publicado.</p>}
            </div>
          </div>
        </div>
      )}

      {/* Fuentes y método */}
      {fuentesAbierto && (
        <div className="nx-fuentes-fondo" onClick={() => setFuentesAbierto(false)}>
          <aside className="nx-fuentes" onClick={(e) => e.stopPropagation()} aria-label="Fuentes y método">
            <div className="nx-fuentes-head">
              <strong>Fuentes y método</strong>
              <button type="button" onClick={() => setFuentesAbierto(false)} aria-label="Cerrar fuentes">×</button>
            </div>
            <section>
              <h3>Último informe aplicado</h3>
              <p>{datos.estadoActual?.ultimo_informe?.nombre_archivo ?? '—'}</p>
              <p>Corte: {datos.estadoActual?.ultimo_informe?.periodo_corte ?? '—'} · Recepción: {datos.estadoActual?.ultimo_informe?.fecha_recepcion ?? datos.estadoActual?.ultimo_informe?.nota_fecha_recepcion ?? 'No registrada'}</p>
              {datos.estadoActual?.ultimo_informe?.sha256 && (
                <p className="nx-hash">SHA-256: {datos.estadoActual.ultimo_informe.sha256.slice(0, 16)}…</p>
              )}
              <p>Consolidado vigente: {datos.estadoActual?.consolidado?.cantidad_registros_detalle?.toLocaleString('es-CO') ?? '—'} registros.</p>
            </section>
            <section>
              <h3>Libro de versiones (últimas entradas)</h3>
              {[...datos.libro].slice(-4).reverse().map((f, i) => (
                <p key={i} className="nx-libro-fila">
                  <b>{f.VersionInforme}</b> · {f.Estado} · corte {f.PeriodoCorte}
                  {f.FechaAplicacion ? ` · aplicada ${f.FechaAplicacion}` : ' · versión base'}
                </p>
              ))}
              {datos.libro.length === 0 && <p>Sin libro publicado legible.</p>}
            </section>
            <section>
              <h3>Reglas de lectura</h3>
              <ul>
                <li>Fuente principal: Excel acumulado OETR conciliado contra el consolidado. Los meses se suman; los cortes acumulados, nunca.</li>
                <li>2026 es parcial/preliminar (enero–septiembre) y no se anualiza ni se proyecta.</li>
                <li>TPDM del año = promedio de (tráfico del mes ÷ días del mes) en meses con dato.</li>
                <li>Cero, sin dato y no disponible se distinguen: «sin dato» no es cero.</li>
                <li>Las 40 estaciones sin georreferenciación permanecen en todos los indicadores; solo carecen de marcador.</li>
                <li>El departamento de una estación solo se afirma con referencia geográfica ANI validada.</li>
                <li>La estación↔corredor mostrada usa el proyecto reportado por la capa SIG ANI actual; la relación contractual histórica sigue como pendiente de validación temporal.</li>
                <li>Este visor solo lee archivos publicados. La actualización mensual se prepara en «Actualizar OETR» (sesión) y se aplica con el CLI institucional; nunca es automática desde el navegador.</li>
              </ul>
            </section>
          </aside>
        </div>
      )}

      {/* Modos superpuestos heredados e integrados */}
      {observatorioAbierto && (
        <div className="nx-overlay">
          <ObservatorioEscena
            onCerrar={() => setObservatorioAbierto(false)}
            registros={observatorioRegistros}
            anios={datos.anios}
            anioActivo={anio}
            departamento={ruta.departamento ?? ''}
            alCambiarDepartamento={irDesdeObservatorio.alCambiarDepartamento}
            corredor={resaltado.corredorCodigo ?? ''}
            alCambiarCorredor={irDesdeObservatorio.alCambiarCorredor}
            peajeId={ruta.peajeId ? Number(ruta.peajeId) || null : null}
            alCambiarPeaje={irDesdeObservatorio.alCambiarPeaje}
            relato={relato}
            alCambiarRelato={(r) => setRelato(r)}
            concesiones={observatorioConcesiones}
            departamentosDisponibles={datos.departamentos}
            estadoOETR={datos.estadoActual}
          />
        </div>
      )}

      {adminAbierto && (
        <div className="nx-overlay">
          <AdminOETR
            onCerrar={() => setAdminAbierto(false)}
            recurso={recurso}
            estadoActual={datos.estadoActual}
          />
        </div>
      )}
    </div>
  )
}
