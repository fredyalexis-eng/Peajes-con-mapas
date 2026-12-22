import { useEffect, useMemo, useState } from 'react'

type Registro = {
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

type Nacional = Registro
type Peaje = Registro & { id_peaje: string; peaje: string }
type Proyecto = Registro & { proyecto: string }
type Categoria = Registro & { categoria: string }

type Datos = {
  nacional: Nacional[]
  peajes: Peaje[]
  proyectos: Proyecto[]
  categorias: Categoria[]
}

type Dimension = 'nacional' | 'proyecto' | 'peaje' | 'categoria'

const formatoNumero = new Intl.NumberFormat('es-CO', {
  maximumFractionDigits: 0,
})

const formatoDinero = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0,
})

const numero = (valor: number) => formatoNumero.format(valor || 0)
const dinero = (valor: number) => formatoDinero.format(valor || 0)

const estilo: Record<string, React.CSSProperties> = {
  pagina: {
    minHeight: '100vh',
    background: '#08111f',
    color: '#edf3fb',
    fontFamily: "Inter, 'Segoe UI', sans-serif",
    padding: '28px clamp(16px, 3vw, 46px) 48px',
  },
  ancho: { maxWidth: 1500, margin: '0 auto' },
  tarjeta: {
    background: '#111e30',
    border: '1px solid #263950',
    borderRadius: 13,
    padding: 21,
  },
  etiqueta: {
    color: '#91a6bf',
    fontSize: 11,
    letterSpacing: '1.4px',
    fontWeight: 700,
    textTransform: 'uppercase',
  },
  valor: {
    fontSize: 'clamp(23px, 3vw, 34px)',
    fontWeight: 750,
    letterSpacing: '-1px',
    marginTop: 13,
    overflowWrap: 'anywhere',
  },
  select: {
    background: '#0a1627',
    color: '#f0f5fb',
    border: '1px solid #354c66',
    borderRadius: 8,
    padding: '11px 13px',
    width: '100%',
    minWidth: 0,
    fontSize: 14,
  },
  boton: {
    background: '#172a40',
    color: '#dbe8f7',
    border: '1px solid #354c66',
    borderRadius: 8,
    padding: '9px 14px',
    cursor: 'pointer',
  },
}

function Grafica({ datos }: { datos: Nacional[] }) {
  const ancho = 1000
  const alto = 250
  const margen = 30
  const valores = datos.map(d => d.trafico_total)
  const maximo = Math.max(1, ...valores)
  const puntos = valores.map((v, i) => ({
    x: margen + (datos.length <= 1 ? 0 : i * (ancho - 2 * margen) / (datos.length - 1)),
    y: alto - margen - (v / maximo) * (alto - 2 * margen),
  }))
  const linea = puntos.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ')
  const area = `${linea} L ${puntos.at(-1)?.x ?? margen} ${alto - margen} L ${margen} ${alto - margen} Z`

  return (
    <div style={{ width: '100%', overflow: 'hidden' }}>
      <svg viewBox={`0 0 ${ancho} ${alto}`} role="img" aria-label="Evolución mensual del tráfico total" style={{ width: '100%', display: 'block' }}>
        {[0, 1, 2, 3].map(i => {
          const y = margen + i * (alto - 2 * margen) / 3
          return <line key={i} x1={margen} x2={ancho - margen} y1={y} y2={y} stroke="#263950" strokeDasharray="4 7" />
        })}
        <path d={area} fill="#21b5c8" opacity=".12" />
        <path d={linea} fill="none" stroke="#36c8d6" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        {puntos.filter((_, i) => i % Math.max(1, Math.ceil(puntos.length / 12)) === 0 || i === puntos.length - 1).map((p, i) =>
          <circle key={i} cx={p.x} cy={p.y} r="4" fill="#7ce4e9" stroke="#08111f" strokeWidth="2" />
        )}
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#91a6bf', fontSize: 11 }}>
        <span>{datos[0]?.periodo ?? ''}</span>
        <span>{datos.at(-1)?.periodo ?? ''}</span>
      </div>
    </div>
  )
}

function ObservatorioOETR() {
  const [datos, setDatos] = useState<Datos | null>(null)
  const [error, setError] = useState('')
  const [cargando, setCargando] = useState(true)
  const [dimension, setDimension] = useState<Dimension>('nacional')
  const [entidad, setEntidad] = useState('')
  const [periodo, setPeriodo] = useState('')
  const [desde, setDesde] = useState('2014-01')
  const [hasta, setHasta] = useState('2026-09')

  useEffect(() => {
    let cancelado = false

    async function cargar() {
      try {
        const base = `${import.meta.env.BASE_URL}datos/oetr/`
        const archivos = [
          'oetr_mensual_nacional.json',
          'oetr_mensual_peaje.json',
          'oetr_mensual_proyecto.json',
          'oetr_mensual_categoria.json',
        ]

        const respuestas = await Promise.all(
          archivos.map(async archivo => {
            const r = await fetch(`${base}${archivo}`)
            if (!r.ok) throw new Error(`No se pudo cargar ${archivo}: HTTP ${r.status}`)
            return r.json()
          }),
        )

        if (cancelado) return

        const nuevo: Datos = {
          nacional: respuestas[0],
          peajes: respuestas[1],
          proyectos: respuestas[2],
          categorias: respuestas[3],
        }

        if (!nuevo.nacional.length || !nuevo.peajes.length || !nuevo.proyectos.length || !nuevo.categorias.length) {
          throw new Error('Uno o varios archivos del motor OETR están vacíos.')
        }

        setDatos(nuevo)
        const ultimo = nuevo.nacional.at(-1)?.periodo ?? '2026-09'
        const primero = nuevo.nacional[0]?.periodo ?? '2014-01'
        setPeriodo(ultimo)
        setDesde(primero)
        setHasta(ultimo)
      } catch (e) {
        if (!cancelado) setError(e instanceof Error ? e.message : 'Error cargando el motor OETR.')
      } finally {
        if (!cancelado) setCargando(false)
      }
    }

    cargar()
    return () => { cancelado = true }
  }, [])

  const periodos = useMemo(
    () => datos?.nacional.map(d => d.periodo) ?? [],
    [datos],
  )

  const opciones = useMemo(() => {
    if (!datos) return []
    if (dimension === 'proyecto') return [...new Set(datos.proyectos.map(d => d.proyecto))].sort((a, b) => a.localeCompare(b, 'es'))
    if (dimension === 'peaje') return [...new Set(datos.peajes.map(d => d.peaje))].sort((a, b) => a.localeCompare(b, 'es'))
    if (dimension === 'categoria') return [...new Set(datos.categorias.map(d => d.categoria))].sort()
    return []
  }, [datos, dimension])

  useEffect(() => {
    setEntidad('')
  }, [dimension])

  const serie = useMemo(() => {
    if (!datos) return []
    if (dimension === 'nacional') return datos.nacional
    const fuente = dimension === 'proyecto' ? datos.proyectos
      : dimension === 'peaje' ? datos.peajes : datos.categorias
    return fuente
      .filter(d => {
        const nombre = dimension === 'proyecto' ? (d as Proyecto).proyecto
          : dimension === 'peaje' ? (d as Peaje).peaje
            : (d as Categoria).categoria
        return entidad ? nombre === entidad : false
      })
      .sort((a, b) => a.periodo.localeCompare(b.periodo))
  }, [datos, dimension, entidad])

  const serieRango = useMemo(
    () => serie.filter(d => d.periodo >= desde && d.periodo <= hasta),
    [serie, desde, hasta],
  )

  const actual = useMemo(() => {
    if (dimension === 'nacional') return datos?.nacional.find(d => d.periodo === periodo)
    return serie.find(d => d.periodo === periodo)
  }, [datos, dimension, periodo, serie])

  const anterior = useMemo(() => {
    const [a, m] = periodo.split('-').map(Number)
    const equivalente = `${a - 1}-${String(m).padStart(2, '0')}`
    if (dimension === 'nacional') return datos?.nacional.find(d => d.periodo === equivalente)
    return serie.find(d => d.periodo === equivalente)
  }, [datos, dimension, periodo, serie])

  const variacion = (campo: 'trafico_total' | 'recaudo_total') => {
    if (!actual || !anterior || anterior[campo] === 0) return null
    return ((actual[campo] - anterior[campo]) / anterior[campo]) * 100
  }

  const proyectosPeriodo = useMemo(
    () => datos?.proyectos.filter(d => d.periodo === periodo).sort((a, b) => b.recaudo_total - a.recaudo_total).slice(0, 10) ?? [],
    [datos, periodo],
  )

  const peajesPeriodo = useMemo(
    () => datos?.peajes.filter(d => d.periodo === periodo).sort((a, b) => b.recaudo_total - a.recaudo_total).slice(0, 10) ?? [],
    [datos, periodo],
  )

  const categoriasPeriodo = useMemo(
    () => datos?.categorias.filter(d => d.periodo === periodo).sort((a, b) => a.categoria.localeCompare(b.categoria)) ?? [],
    [datos, periodo],
  )

  const variacionTexto = (v: number | null) => v === null ? 'Sin comparación' : `${v > 0 ? '+' : ''}${v.toLocaleString('es-CO', { maximumFractionDigits: 1 })}%`

  if (cargando) return <main style={estilo.pagina}><div style={estilo.ancho}>Cargando motor histórico OETR…</div></main>
  if (error || !datos) return <main style={estilo.pagina}><div style={estilo.ancho}><h1>No fue posible iniciar el observatorio</h1><p>{error}</p><p>Verifica que los cuatro archivos estén publicados en public/datos/oetr/.</p></div></main>

  return (
    <main style={estilo.pagina}>
      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; }
        button, select, input { font: inherit; }
        .oetr-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; }
        .oetr-filtros { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:13px; }
        .oetr-dos { display:grid; grid-template-columns:1.4fr 1fr; gap:16px; }
        .oetr-tabla { width:100%; border-collapse:collapse; font-size:13px; }
        .oetr-tabla th,.oetr-tabla td { padding:12px 10px; border-bottom:1px solid #263950; text-align:left; }
        .oetr-tabla th { color:#91a6bf; font-size:10px; letter-spacing:1px; text-transform:uppercase; }
        .oetr-tabla td:last-child,.oetr-tabla th:last-child { text-align:right; }
        .oetr-scroll { overflow-x:auto; }
        @media(max-width:900px) { .oetr-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } .oetr-dos { grid-template-columns:1fr; } }
        @media(max-width:600px) { .oetr-filtros { grid-template-columns:1fr 1fr; } .oetr-grid { grid-template-columns:1fr 1fr; } }
      `}</style>

      <div style={estilo.ancho}>
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 18, flexWrap: 'wrap', marginBottom: 34 }}>
          <div>
            <div style={{ ...estilo.etiqueta, color: '#55d3dc' }}>AGENCIA NACIONAL DE INFRAESTRUCTURA · OETR</div>
            <h1 style={{ fontSize: 'clamp(27px,4vw,43px)', letterSpacing: '-1.7px', margin: '9px 0 5px' }}>Observatorio de tráfico y recaudo</h1>
            <div style={{ color: '#91a6bf', fontSize: 14 }}>Colombia · Serie histórica mensual · 2014–2026</div>
          </div>
          <div style={{ border: '1px solid #285568', color: '#7ce4e9', borderRadius: 30, padding: '9px 15px', fontSize: 12 }}>MOTOR HISTÓRICO CONECTADO</div>
        </header>

        <section style={{ ...estilo.tarjeta, marginBottom: 17 }}>
          <div style={{ ...estilo.etiqueta, marginBottom: 16 }}>Parámetros de consulta</div>
          <div className="oetr-filtros">
            <label style={{ color: '#a9bad0', fontSize: 12 }}>Nivel de análisis
              <select style={estilo.select} value={dimension} onChange={e => setDimension(e.target.value as Dimension)}>
                <option value="nacional">Colombia · Nacional</option>
                <option value="proyecto">Proyecto</option>
                <option value="peaje">Peaje</option>
                <option value="categoria">Categoría</option>
              </select>
            </label>
            <label style={{ color: '#a9bad0', fontSize: 12 }}>Elemento
              <select style={estilo.select} value={entidad} onChange={e => setEntidad(e.target.value)} disabled={dimension === 'nacional'}>
                <option value="">Seleccione…</option>
                {opciones.map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
            <label style={{ color: '#a9bad0', fontSize: 12 }}>Período de consulta
              <select style={estilo.select} value={periodo} onChange={e => setPeriodo(e.target.value)}>
                {periodos.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <label style={{ color: '#a9bad0', fontSize: 12 }}>Inicio de la serie
              <select style={estilo.select} value={desde} onChange={e => setDesde(e.target.value)}>
                {periodos.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginTop: 14 }}>
            <label style={{ color: '#a9bad0', fontSize: 12 }}>Fin de la serie
              <select style={{ ...estilo.select, width: 150, marginLeft: 10 }} value={hasta} onChange={e => setHasta(e.target.value)}>
                {periodos.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <button style={estilo.boton} onClick={() => { setDimension('nacional'); setEntidad(''); setPeriodo(periodos.at(-1) ?? ''); setDesde(periodos[0] ?? ''); setHasta(periodos.at(-1) ?? '') }}>Restablecer consulta</button>
          </div>
          {dimension !== 'nacional' && !entidad && <p style={{ color: '#e7bd70', fontSize: 12, marginBottom: 0 }}>Selecciona un elemento para consultar su histórico. No se sustituye por un total parcial.</p>}
        </section>

        <div style={{ ...estilo.etiqueta, margin: '25px 0 12px' }}>Indicadores · {periodo || '—'} · {dimension === 'nacional' ? 'Colombia' : entidad || 'Seleccione elemento'}</div>
        <section className="oetr-grid">
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Tráfico total</div>
            <div style={estilo.valor}>{actual ? numero(actual.trafico_total) : '—'}</div>
            <div style={{ color: '#8ea6c1', fontSize: 12, marginTop: 9 }}>Vehículos · {variacionTexto(variacion('trafico_total'))} interanual</div>
          </div>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Recaudo total</div>
            <div style={{ ...estilo.valor, color: '#72d5b4' }}>{actual ? dinero(actual.recaudo_total) : '—'}</div>
            <div style={{ color: '#8ea6c1', fontSize: 12, marginTop: 9 }}>{variacionTexto(variacion('recaudo_total'))} interanual</div>
          </div>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Registros de detalle</div>
            <div style={estilo.valor}>{actual ? numero(actual.registros) : '—'}</div>
            <div style={{ color: '#8ea6c1', fontSize: 12, marginTop: 9 }}>Reportes: {actual ? numero(actual.cantidad_reportes) : '—'}</div>
          </div>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>TPDM · suma por categoría</div>
            <div style={estilo.valor}>{actual ? numero(actual.tpdm_suma_categoria) : '—'}</div>
            <div style={{ color: '#8ea6c1', fontSize: 12, marginTop: 9 }}>Indicador agregado de referencia</div>
          </div>
        </section>

        <section className="oetr-dos" style={{ marginTop: 17 }}>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Evolución mensual · tráfico total</div>
            <h2 style={{ fontSize: 19, margin: '9px 0 20px' }}>Comportamiento histórico</h2>
            {serieRango.length ? <Grafica datos={serieRango} /> : <p style={{ color: '#91a6bf' }}>No hay datos para el elemento y rango seleccionados.</p>}
            <div style={{ color: '#91a6bf', fontSize: 12, marginTop: 17 }}>Los períodos se presentan según la información disponible en el histórico OETR.</div>
          </div>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Composición del período</div>
            <h2 style={{ fontSize: 19, margin: '9px 0 19px' }}>Tráfico y recaudo</h2>
            {actual ? <>
              {[
                ['Tráfico base', actual.trafico, numero(actual.trafico)],
                ['Tráfico evasores', actual.trafico_evasores, numero(actual.trafico_evasores)],
                ['Tráfico exentos Ley 787', actual.trafico_exentos_787, numero(actual.trafico_exentos_787)],
                ['Recaudo base', actual.recaudo, dinero(actual.recaudo)],
                ['Recaudo evasores', actual.recaudo_evasores, dinero(actual.recaudo_evasores)],
              ].map(([nombre, , texto]) => (
                <div key={String(nombre)} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderBottom: '1px solid #263950', fontSize: 12 }}>
                  <span style={{ color: '#a9bad0' }}>{nombre}</span><strong>{texto}</strong>
                </div>
              ))}
            </> : <p style={{ color: '#91a6bf' }}>Selecciona un elemento válido.</p>}
          </div>
        </section>

        <section style={{ ...estilo.tarjeta, marginTop: 17 }}>
          <div style={estilo.etiqueta}>Desagregación del período nacional</div>
          <h2 style={{ fontSize: 19, margin: '9px 0 18px' }}>Proyectos con mayor recaudo · {periodo}</h2>
          <div className="oetr-scroll">
            <table className="oetr-tabla">
              <thead><tr><th>Proyecto</th><th>Registros</th><th>Tráfico total</th><th>Recaudo total</th></tr></thead>
              <tbody>
                {proyectosPeriodo.map(p => <tr key={p.proyecto}>
                  <td>{p.proyecto}</td><td>{numero(p.registros)}</td><td>{numero(p.trafico_total)}</td><td>{dinero(p.recaudo_total)}</td>
                </tr>)}
                {!proyectosPeriodo.length && <tr><td colSpan={4}>No hay datos para este período.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        <section className="oetr-dos" style={{ marginTop: 17 }}>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Desagregación por peaje</div>
            <h2 style={{ fontSize: 19, margin: '9px 0 18px' }}>Diez mayores recaudos · {periodo}</h2>
            <div className="oetr-scroll">
              <table className="oetr-tabla">
                <thead><tr><th>Peaje</th><th>Tráfico</th><th>Recaudo</th></tr></thead>
                <tbody>{peajesPeriodo.map(p => <tr key={`${p.id_peaje}-${p.periodo}`}>
                  <td>{p.peaje}</td><td>{numero(p.trafico_total)}</td><td>{dinero(p.recaudo_total)}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>
          <div style={estilo.tarjeta}>
            <div style={estilo.etiqueta}>Desagregación por categoría</div>
            <h2 style={{ fontSize: 19, margin: '9px 0 18px' }}>Composición · {periodo}</h2>
            <div className="oetr-scroll">
              <table className="oetr-tabla">
                <thead><tr><th>Categoría</th><th>Tráfico</th><th>Recaudo</th></tr></thead>
                <tbody>{categoriasPeriodo.map(c => <tr key={`${c.categoria}-${c.periodo}`}>
                  <td>{c.categoria}</td><td>{numero(c.trafico_total)}</td><td>{dinero(c.recaudo_total)}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>
        </section>

        <footer style={{ color: '#70869f', fontSize: 11, marginTop: 27, borderTop: '1px solid #263950', paddingTop: 17 }}>
          Fuente: histórico mensual OETR · 2014–2026 · Datos agregados por período, proyecto, peaje y categoría.
        </footer>
      </div>
    </main>
  )
}

export default ObservatorioOETR

