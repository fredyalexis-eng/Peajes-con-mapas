// ESCENA 05 · OBSERVATORIO — ATLAS INFINITO · ANI AVANZA
//
// Segmentadores combinables (año/rango, departamento, corredor, estación)
// que comparten el contexto global de filtros con las demás escenas.
// Rankings Top 10 calculados sobre la serie mensual OETR ya cargada por la
// aplicación; cada tabla declara unidad, periodo y método. El departamento
// solo se atribuye con cruce verificado por IdPea (capa ANI); el corredor se
// agrupa por el código del catálogo anterior OETR (referencia histórica).

import { useMemo, useState } from 'react'
import type { EstadoOETRActual } from './oetrReconciliation'

export interface RegistroObservatorio {
  nombre: string
  idPeaje: number
  cod: string
  anios: Record<string, { t: number; r: number }>
  mensual: Array<{ periodo: string; trafico_total?: number; recaudo_total?: number; [k: string]: unknown }>
  ani?: {
    idPeaje: number
    nombre: string
    departamento: string
    municipio: string
    proyecto: string
    lat: number
    lon: number
  }
}

export interface ConcesionObservatorio {
  codigo: string
  nombre: string
}

interface Props {
  onCerrar: () => void
  registros: RegistroObservatorio[]
  anios: number[]
  anioActivo: number | null
  departamento: string
  alCambiarDepartamento: (departamento: string) => void
  corredor: string
  alCambiarCorredor: (codigo: string) => void
  peajeId: number | null
  alCambiarPeaje: (id: number | null) => void
  relato: 'trafico' | 'recaudo'
  alCambiarRelato: (relato: 'trafico' | 'recaudo') => void
  concesiones: ConcesionObservatorio[]
  departamentosDisponibles: string[]
  estadoOETR: EstadoOETRActual | null
}

const fmt = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 })
const fmtCompacto = new Intl.NumberFormat('es-CO', { notation: 'compact', maximumFractionDigits: 1 })
const numero = (v: number) => fmt.format(v || 0)
const compacto = (v: number) => fmtCompacto.format(v || 0)

function valorAnio(reg: RegistroObservatorio, anio: number, relato: 'trafico' | 'recaudo'): number | undefined {
  const entrada = reg.anios[String(anio)]
  if (!entrada) return undefined
  const valor = relato === 'trafico' ? entrada.t : entrada.r
  return Number.isFinite(valor) ? valor : undefined
}

function agregadoRango(
  reg: RegistroObservatorio,
  desde: number,
  hasta: number,
  relato: 'trafico' | 'recaudo',
): { valor: number; conDato: boolean } {
  let valor = 0
  let conDato = false
  for (let anio = desde; anio <= hasta; anio += 1) {
    const v = valorAnio(reg, anio, relato)
    if (v !== undefined) {
      conDato = true
      valor += Math.max(v, 0)
    }
  }
  return { valor, conDato }
}

interface FilaRanking { etiqueta: string; detalle: string; valor: number }

function top10(filas: FilaRanking[]): FilaRanking[] {
  return [...filas].sort((a, b) => b.valor - a.valor || a.etiqueta.localeCompare(b.etiqueta, 'es')).slice(0, 10)
}

const ESTILO = `
.atlas-obs-overlay{position:absolute;z-index:9;top:94px;bottom:68px;left:50%;transform:translateX(-50%);
width:min(1180px,calc(100% - 48px));overflow:auto;padding:18px 24px 30px;border:1px solid rgba(105,169,185,.25);
border-radius:13px;background:rgba(7,17,27,.97);box-shadow:0 18px 60px rgba(0,0,0,.38);color:#e8edf4}
.atlas-obs-topline{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:14px;
border-bottom:1px solid rgba(105,169,185,.20);color:#58d4dc;font-size:11px;font-weight:700;letter-spacing:.10em;text-transform:uppercase}
.atlas-obs-body{max-width:1080px;margin:0 auto;padding:18px 0 8px}
.atlas-obs-body h1{margin:6px 0 4px;font-size:clamp(24px,3vw,34px);font-family:inherit}
.atlas-obs-body p.sub{color:#9eb1c0;font-size:13px;max-width:780px;line-height:1.65;margin:4px 0 0}
.atlas-obs-filtros{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;margin:18px 0 6px}
.atlas-obs-filtros label{display:flex;flex-direction:column;gap:6px;color:#9eb1c0;font-size:11px;font-weight:700;letter-spacing:.06em}
.atlas-obs-filtros select{padding:9px 10px;border:1px solid rgba(105,169,185,.30);border-radius:7px;background:#102437;color:#e8edf4;font-size:13px;min-width:0}
.atlas-obs-metrica{display:flex;gap:8px;margin:10px 0 2px}
.atlas-obs-metrica button{padding:8px 14px;border:1px solid rgba(105,169,185,.30);border-radius:7px;background:#102437;color:#cfe0ea;cursor:pointer;font-size:12px;font-weight:700}
.atlas-obs-metrica button.activo{background:rgba(88,212,220,.16);border-color:rgba(88,212,220,.55);color:#eaf7f9}
.atlas-obs-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:16px 0}
.atlas-obs-kpi{padding:14px 16px;border:1px solid rgba(105,169,185,.22);border-radius:10px;background:rgba(13,30,45,.88)}
.atlas-obs-kpi small{display:block;color:#8fa6b7;font-size:10px;letter-spacing:.08em;font-weight:700}
.atlas-obs-kpi strong{display:block;margin-top:6px;font-size:clamp(18px,2vw,24px);color:#f1f5f8}
.atlas-obs-kpi span{display:block;margin-top:4px;color:#8fa6b7;font-size:11px;line-height:1.45}
.atlas-obs-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:14px 0}
.atlas-obs-card{padding:16px;border:1px solid rgba(105,169,185,.22);border-radius:10px;background:rgba(13,30,45,.88)}
.atlas-obs-card h2{margin:4px 0 10px;font-size:16px}
.atlas-obs-card table{width:100%;border-collapse:collapse;font-size:12px}
.atlas-obs-card th,.atlas-obs-card td{padding:8px 10px;border-bottom:1px solid rgba(105,169,185,.14);text-align:right}
.atlas-obs-card th:first-child,.atlas-obs-card td:first-child{text-align:left}
.atlas-obs-card th{color:#58d4dc;font-weight:600}
.atlas-obs-nota{color:#8fa6b7;font-size:11px;line-height:1.55;margin:10px 0 0}
.atlas-obs-corte{display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:14px;padding:12px 14px;border:1px solid rgba(105,169,185,.22);
border-radius:9px;background:rgba(13,30,45,.65);color:#b7c9d4;font-size:12px}
.atlas-obs-corte b{color:#e8f2f6}
@media(max-width:1100px){.atlas-obs-overlay{width:calc(100% - 24px);top:85px;bottom:70px;padding:14px}
.atlas-obs-filtros{grid-template-columns:repeat(3,minmax(0,1fr))}.atlas-obs-grid{grid-template-columns:1fr}
.atlas-obs-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:700px){.atlas-obs-filtros{grid-template-columns:1fr 1fr}.atlas-obs-kpis{grid-template-columns:1fr 1fr}}
`

export default function ObservatorioEscena(props: Props) {
  const {
    onCerrar, registros, anios, anioActivo, departamento, alCambiarDepartamento,
    corredor, alCambiarCorredor, peajeId, alCambiarPeaje, relato, alCambiarRelato,
    concesiones, departamentosDisponibles, estadoOETR,
  } = props

  const ultimoAnio = anios.length ? anios[anios.length - 1] : (anioActivo ?? 2026)
  const [desde, setDesde] = useState<number>(anioActivo ?? ultimoAnio)
  const [hasta, setHasta] = useState<number>(anioActivo ?? ultimoAnio)

  const universo = useMemo(
    () => registros.filter((r) =>
      (!departamento || r.ani?.departamento === departamento) &&
      (!corredor || r.cod === corredor) &&
      (peajeId === null || r.idPeaje === peajeId)),
    [registros, departamento, corredor, peajeId],
  )

  const estacionesParaSelector = useMemo(
    () => registros
      .filter((r) => (!departamento || r.ani?.departamento === departamento) &&
        (!corredor || r.cod === corredor))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    [registros, departamento, corredor],
  )

  const rangoValido = desde <= hasta

  const mesesUltimoAnio = useMemo(() => {
    const meses = new Set<string>()
    universo.forEach((r) => r.mensual.forEach((f) => {
      if (String(f.periodo).startsWith(String(ultimoAnio))) meses.add(String(f.periodo))
    }))
    return meses.size
  }, [universo, ultimoAnio])
  const ultimoEsParcial = mesesUltimoAnio > 0 && mesesUltimoAnio < 12

  const rankingPeajes = useMemo<FilaRanking[]>(() => top10(
    universo.flatMap((r) => {
      const ag = agregadoRango(r, desde, hasta, relato)
      return ag.conDato ? [{
        etiqueta: r.nombre,
        detalle: `IdPeaje ${r.idPeaje}${r.ani?.departamento ? ` · ${r.ani.departamento}` : ' · sin departamento validado'}`,
        valor: ag.valor,
      }] : []
    }),
  ), [universo, desde, hasta, relato])

  const rankingCorredores = useMemo<FilaRanking[]>(() => {
    const grupos = new Map<string, { valor: number; estaciones: number }>()
    universo.forEach((r) => {
      if (!r.cod) return
      const ag = agregadoRango(r, desde, hasta, relato)
      if (!ag.conDato) return
      const actual = grupos.get(r.cod) ?? { valor: 0, estaciones: 0 }
      actual.valor += ag.valor
      actual.estaciones += 1
      grupos.set(r.cod, actual)
    })
    return top10([...grupos.entries()].map(([cod, g]) => ({
      etiqueta: concesiones.find((c) => c.codigo === cod)?.nombre ?? `Código ${cod}`,
      detalle: `${cod} · ${g.estaciones} estación(es) con dato`,
      valor: g.valor,
    })))
  }, [universo, desde, hasta, relato, concesiones])

  const rankingDepartamentos = useMemo(() => {
    const grupos = new Map<string, { valor: number; estaciones: number }>()
    let excluidos = 0
    universo.forEach((r) => {
      const dep = r.ani?.departamento
      if (!dep || dep === 'Sin dato') { excluidos += 1; return }
      const ag = agregadoRango(r, desde, hasta, relato)
      if (!ag.conDato) return
      const actual = grupos.get(dep) ?? { valor: 0, estaciones: 0 }
      actual.valor += ag.valor
      actual.estaciones += 1
      grupos.set(dep, actual)
    })
    return {
      filas: top10([...grupos.entries()].map(([dep, g]) => ({
        etiqueta: dep,
        detalle: `${g.estaciones} estación(es) con cruce IdPea y dato`,
        valor: g.valor,
      }))),
      excluidos,
    }
  }, [universo, desde, hasta, relato])

  const serieAnual = useMemo(() => anios.map((anio) => {
    let trafico = 0; let recaudo = 0; let hayTrafico = false; let hayRecaudo = false
    universo.forEach((r) => {
      const tv = valorAnio(r, anio, 'trafico')
      const rv = valorAnio(r, anio, 'recaudo')
      if (tv !== undefined) { hayTrafico = true; trafico += Math.max(tv, 0) }
      if (rv !== undefined) { hayRecaudo = true; recaudo += Math.max(rv, 0) }
    })
    return { anio, trafico, recaudo, hayTrafico, hayRecaudo }
  }), [universo, anios])

  const cobertura = useMemo(() => {
    let conDato = 0; let conUbicacion = 0
    universo.forEach((r) => {
      if (agregadoRango(r, desde, hasta, relato).conDato) conDato += 1
      if (r.ani) conUbicacion += 1
    })
    return { conDato, conUbicacion, sinUbicacion: universo.length - conUbicacion }
  }, [universo, desde, hasta, relato])

  const unidad = relato === 'trafico' ? 'Vehículos reportados' : 'Pesos corrientes (COP)'
  const periodoTexto = rangoValido ? `${desde}–${hasta}` : `${desde}–${hasta} (rango inválido)`
  const maxSerie = Math.max(1, ...serieAnual.map((s) => (relato === 'trafico' ? s.trafico : s.recaudo)))
  const nombreConcesion = (codigo: string) =>
    concesiones.find((c) => c.codigo === codigo)?.nombre ?? (codigo || '—')
  const alcance = peajeId !== null
    ? (registros.find((r) => r.idPeaje === peajeId)?.nombre ?? 'Estación seleccionada')
    : corredor
      ? nombreConcesion(corredor)
      : departamento || 'Colombia'

  const renderRanking = (titulo: string, filas: FilaRanking[], nota: string) => (
    <section className="atlas-obs-card">
      <h2>{titulo}</h2>
      {filas.length ? (
        <table>
          <thead>
            <tr><th>#</th><th>{titulo.split(' por ')[1] ?? 'Elemento'}</th><th>{unidad}</th></tr>
          </thead>
          <tbody>
            {filas.map((f, i) => (
              <tr key={`${f.etiqueta}-${i}`}>
                <td>{i + 1}</td>
                <td>{f.etiqueta}<br /><small style={{ color: '#8fa6b7' }}>{f.detalle}</small></td>
                <td title={numero(f.valor)}>{compacto(f.valor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="atlas-obs-nota">Sin estaciones con dato en el rango y filtros activos. No se imputan valores.</p>
      )}
      <p className="atlas-obs-nota">{nota}</p>
    </section>
  )

  return (
    <section className="atlas-obs-overlay" aria-label="Escena 05 · Observatorio OETR">
      <style>{ESTILO}</style>
      <div className="atlas-obs-topline">
        <span>Escena 05 · Observatorio · ATLAS ANI AVANZA</span>
        <button
          type="button"
          onClick={onCerrar}
          aria-label="Cerrar observatorio"
          style={{ background: 'transparent', border: 0, color: '#cfe0ea', fontSize: 20, cursor: 'pointer' }}
        >
          ×
        </button>
      </div>

      <div className="atlas-obs-body">
        <span style={{ color: '#58d4dc', fontSize: 11, fontWeight: 700, letterSpacing: '.1em' }}>
          ANÁLISIS INSTITUCIONAL
        </span>
        <h1>Observatorio de tráfico y recaudo</h1>
        <p className="sub">
          Rankings y series históricas sobre la serie mensual OETR. Los segmentadores comparten el contexto
          de la exploración territorial: al cambiarlos aquí, se reflejan también en el mapa y en el inspector.
        </p>

        <div className="atlas-obs-filtros" aria-label="Segmentadores del observatorio">
          <label>
            AÑO DESDE
            <select value={desde} onChange={(e) => setDesde(Number(e.target.value))} aria-label="Año inicial del rango">
              {anios.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label>
            AÑO HASTA
            <select value={hasta} onChange={(e) => setHasta(Number(e.target.value))} aria-label="Año final del rango">
              {anios.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label>
            DEPARTAMENTO
            <select
              value={departamento}
              onChange={(e) => { alCambiarDepartamento(e.target.value); alCambiarPeaje(null) }}
              aria-label="Filtrar por departamento con cruce IdPea"
            >
              <option value="">Colombia completa</option>
              {departamentosDisponibles.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label>
            CORREDOR / CONCESIÓN *
            <select
              value={corredor}
              onChange={(e) => { alCambiarCorredor(e.target.value); alCambiarPeaje(null) }}
              aria-label="Filtrar por corredor o concesión"
            >
              <option value="">Todos los corredores</option>
              {concesiones.map((c) => <option key={c.codigo} value={c.codigo}>{c.nombre}</option>)}
            </select>
          </label>
          <label>
            ESTACIÓN DE PEAJE
            <select
              value={peajeId ?? ''}
              onChange={(e) => alCambiarPeaje(e.target.value ? Number(e.target.value) : null)}
              aria-label="Filtrar por estación de peaje"
            >
              <option value="">Todas las estaciones del alcance</option>
              {estacionesParaSelector.map((r) => (
                <option key={r.idPeaje} value={r.idPeaje}>
                  {r.nombre}{r.ani?.municipio ? ` · ${r.ani.municipio}` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="atlas-obs-metrica" role="group" aria-label="Métrica principal">
          <button type="button" className={relato === 'trafico' ? 'activo' : ''} aria-pressed={relato === 'trafico'} onClick={() => alCambiarRelato('trafico')}>
            Tráfico
          </button>
          <button type="button" className={relato === 'recaudo' ? 'activo' : ''} aria-pressed={relato === 'recaudo'} onClick={() => alCambiarRelato('recaudo')}>
            Recaudo
          </button>
          <span style={{ alignSelf: 'center', color: '#8fa6b7', fontSize: 12 }}>
            Alcance: <b style={{ color: '#e8f2f6' }}>{alcance}</b> · Periodo: <b style={{ color: '#e8f2f6' }}>{periodoTexto}</b>
          </span>
        </div>

        <section className="atlas-obs-kpis" aria-label="Cobertura y calidad">
          <article className="atlas-obs-kpi">
            <small>UNIVERSO FILTRADO</small>
            <strong>{numero(universo.length)}</strong>
            <span>Estaciones OETR en el alcance activo (conservadas aunque no tengan coordenadas).</span>
          </article>
          <article className="atlas-obs-kpi">
            <small>CON DATO EN EL RANGO</small>
            <strong>{numero(cobertura.conDato)} / {numero(universo.length)}</strong>
            <span>{relato === 'trafico' ? 'Tráfico' : 'Recaudo'} disponible en {periodoTexto}; el resto figura sin información, no en cero.</span>
          </article>
          <article className="atlas-obs-kpi">
            <small>CON UBICACIÓN VALIDADA (IdPea)</small>
            <strong>{numero(cobertura.conUbicacion)}</strong>
            <span>{numero(cobertura.sinUbicacion)} pendientes de georreferenciación: cuentan en totales y rankings, sin departamento asignado.</span>
          </article>
          <article className="atlas-obs-kpi">
            <small>ÚLTIMO AÑO · {ultimoAnio}</small>
            <strong>{mesesUltimoAnio ? `${mesesUltimoAnio} meses` : 'Sin meses'}</strong>
            <span>{ultimoEsParcial ? 'Corte parcial/preliminar: no se anualiza ni se proyecta.' : 'Año con serie mensual completa en el alcance.'}</span>
          </article>
        </section>

        <div className="atlas-obs-grid">
          {renderRanking('Peajes por tráfico y recaudo'.replace('tráfico y recaudo', relato === 'trafico' ? 'tráfico' : 'recaudo'),
            rankingPeajes,
            `Metodología: suma ${relato === 'trafico' ? 'de vehículos reportados' : 'de recaudo nominal en pesos corrientes'} por estación en ${periodoTexto}. Unidad: ${unidad}. Fuente: ANI · OETR.`)}
          {renderRanking(`Corredores por ${relato === 'trafico' ? 'tráfico' : 'recaudo'}`,
            rankingCorredores,
            `Metodología: suma por código de concesión del catálogo anterior OETR en ${periodoTexto}. Relación histórica de referencia; no constituye asignación contractual vigente. Unidad: ${unidad}.`)}
        </div>

        <div className="atlas-obs-grid">
          <section className="atlas-obs-card">
            <h2>Serie histórica anual · {relato === 'trafico' ? 'Tráfico' : 'Recaudo'}</h2>
            <svg
              viewBox="0 0 1000 280"
              role="img"
              aria-label={`Serie anual de ${relato} del alcance seleccionado`}
              style={{ width: '100%', display: 'block' }}
            >
              {[0, 1, 2, 3].map((i) => {
                const y = 24 + i * 62
                return <line key={i} x1={36} x2={984} y1={y} y2={y} stroke="rgba(105,169,185,.18)" strokeDasharray="4 7" />
              })}
              {serieAnual.map((s, i) => {
                const hay = relato === 'trafico' ? s.hayTrafico : s.hayRecaudo
                const valor = relato === 'trafico' ? s.trafico : s.recaudo
                const anchoBarra = Math.max(18, 880 / Math.max(1, serieAnual.length) - 14)
                const x = 48 + i * (880 / Math.max(1, serieAnual.length))
                const alto = hay ? Math.max(3, (valor / maxSerie) * 190) : 3
                const esUltimoParcial = s.anio === ultimoAnio && ultimoEsParcial
                return (
                  <g key={s.anio}>
                    <rect
                      x={x} y={230 - alto} width={anchoBarra} height={alto}
                      rx={4}
                      fill={esUltimoParcial ? '#e9bd70' : hay ? '#36c8d6' : 'rgba(105,169,185,.25)'}
                      opacity={hay ? 0.9 : 1}
                    />
                    <text x={x + anchoBarra / 2} y={252} textAnchor="middle" fontSize="17" fill="#9eb1c0">{s.anio}</text>
                    {hay && serieAnual.length <= 14 && (
                      <text x={x + anchoBarra / 2} y={222 - alto} textAnchor="middle" fontSize="15" fill="#cfe0ea">
                        {compacto(valor)}
                      </text>
                    )}
                  </g>
                )
              })}
            </svg>
            <p className="atlas-obs-nota">
              Barras por año calendario con información mensual disponible en el alcance.
              {ultimoEsParcial ? ` ${ultimoAnio} es corte parcial (${mesesUltimoAnio} meses) y se marca en ámbar; no se anualiza.` : ''}
              {' '}Las comparaciones interanuales de fortalezas se calculan en la tabla siguiente solo entre años con dato.
            </p>
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table>
                <thead>
                  <tr><th>Año</th><th>Tráfico</th><th>Recaudo (COP)</th><th>Variación {relato === 'trafico' ? 'tráfico' : 'recaudo'} vs. año previo</th></tr>
                </thead>
                <tbody>
                  {serieAnual.map((s, i) => {
                    const previo = i > 0 ? serieAnual[i - 1] : null
                    const valorActual = relato === 'trafico' ? (s.hayTrafico ? s.trafico : null) : (s.hayRecaudo ? s.recaudo : null)
                    const valorPrevio = previo ? (relato === 'trafico' ? (previo.hayTrafico ? previo.trafico : null) : (previo.hayRecaudo ? previo.recaudo : null)) : null
                    const variacion = valorActual !== null && valorPrevio !== null && valorPrevio > 0
                      ? ((valorActual - valorPrevio) / valorPrevio) * 100
                      : null
                    return (
                      <tr key={s.anio}>
                        <td>{s.anio}{s.anio === ultimoAnio && ultimoEsParcial ? ' · parcial' : ''}</td>
                        <td>{s.hayTrafico ? numero(s.trafico) : 'Sin información'}</td>
                        <td>{s.hayRecaudo ? numero(s.recaudo) : 'Sin información'}</td>
                        <td>{variacion !== null ? `${variacion > 0 ? '+' : ''}${variacion.toLocaleString('es-CO', { maximumFractionDigits: 1 })}%` : 'No comparable'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {renderRanking(`Departamentos por ${relato === 'trafico' ? 'tráfico' : 'recaudo'}`,
            rankingDepartamentos.filas,
            `Metodología: suma por departamento únicamente con cruce verificado IdPea en ${periodoTexto}. ${rankingDepartamentos.excluidos} estación(es) del alcance no tienen departamento validado y no se les asigna territorio; permanecen en los totales nacionales y de corredor. Unidad: ${unidad}.`)}
        </div>

        <div className="atlas-obs-corte">
          <span><b>Fuente:</b> ANI · OETR (tráfico y recaudo mensual por estación)</span>
          <span><b>Periodo del corte consolidado:</b> {estadoOETR?.consolidado?.periodo_inicial ?? '2014-01'} – {estadoOETR?.consolidado?.periodo_final ?? '2026-09'}</span>
          <span>
            <b>Última actualización del motor:</b>{' '}
            {estadoOETR?.ultimo_informe?.fecha_recepcion ?? 'versión base (fecha de recepción no registrada en el manifiesto original)'}
          </span>
          <span><b>Último informe:</b> {estadoOETR?.ultimo_informe?.nombre_archivo ?? 'No disponible'}</span>
          <span>* Corredor/concesión por código de catálogo anterior OETR: referencia histórica; su validación temporal está pendiente según el catálogo integrado.</span>
        </div>
      </div>
    </section>
  )
}
