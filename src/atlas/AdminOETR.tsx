// Administración de fuentes OETR · Motor de actualización mensual
// ATLAS INFINITO · ANI AVANZA
//
// Flujo: recibir Excel acumulado → huella SHA-256 y fecha de recepción →
// validar estructura → conciliar contra el detalle consolidado vigente →
// revisar novedades/correcciones/ambiguos → respaldo → aplicar (idempotente)
// → descargar los archivos resultantes para publicar la nueva versión.
// Nada se aplica en silencio: las compuertas de validación bloquean si hay
// errores y todo cambio queda registrado en el libro de versiones.

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CAMPOS_DETALLE,
  aplicarConciliacion,
  conciliar,
  contrasteEncabezado,
  crudasDesdeMatriz,
  descargarArchivo,
  generarAgregados,
  normalizarFila,
  parsearCSV,
  serializarCSV,
  sha256DeBuffer,
  sha256DeTexto,
  type AgregadoCategoria,
  type AgregadoNacional,
  type AgregadoPeaje,
  type AgregadoProyecto,
  type EstadoOETRActual,
  type FilaDetalle,
  type Inconsistencia,
  type ResultadoConciliacion,
  type ValidacionConciliacion,
} from './oetrReconciliation'
import { leerInformeExcel } from './oetrExcel'
import {
  guardarArchivoOriginal,
  guardarRespaldoTexto,
  guardarVersion,
  listarVersiones,
  persistenciaDisponible,
  type VersionRegistrada,
} from './oetrStore'

const fmt = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 })
const numero = (v: number) => fmt.format(v || 0)

interface ArchivoMeta {
  nombre: string
  bytes: number
  sha256: string | null
  fechaRecepcion: string
}

interface AplicacionRealizada {
  version: string
  fechaAplicacion: string
  agregados: {
    nacional: AgregadoNacional[]
    peaje: AgregadoPeaje[]
    proyecto: AgregadoProyecto[]
    categoria: AgregadoCategoria[]
  }
  estadoNuevo: EstadoOETRActual
  lineaLibro: string
  shaDetalleAnterior: string | null
  registrosDetalleAnterior: number
}

interface Props {
  onCerrar: () => void
  recurso: (ruta: string) => string
  estadoActual: EstadoOETRActual | null
  alAplicarAgregadoPeaje: (filas: AgregadoPeaje[]) => void
  alActualizarEstado: (estado: EstadoOETRActual) => void
}

const ESTILO = `
.atlas-admin-overlay{position:absolute;z-index:10;top:80px;bottom:56px;left:50%;transform:translateX(-50%);
width:min(1120px,calc(100% - 40px));overflow:auto;padding:18px 24px 30px;border:1px solid rgba(105,169,185,.28);
border-radius:13px;background:rgba(6,15,24,.985);box-shadow:0 18px 60px rgba(0,0,0,.45);color:#e8edf4}
.atlas-admin-topline{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:12px;
border-bottom:1px solid rgba(105,169,185,.20);color:#58d4dc;font-size:11px;font-weight:700;letter-spacing:.10em;text-transform:uppercase}
.atlas-admin-body{max-width:1040px;margin:0 auto;padding:16px 0 8px}
.atlas-admin-body h1{margin:6px 0 4px;font-size:clamp(23px,3vw,32px)}
.atlas-admin-body h2{font-size:16px;margin:22px 0 8px;color:#dff0f4}
.atlas-admin-body p{color:#9eb1c0;font-size:13px;line-height:1.65;max-width:840px}
.atlas-admin-pasos{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}
.atlas-admin-pasos span{padding:6px 11px;border-radius:999px;border:1px solid rgba(105,169,185,.28);font-size:11px;font-weight:700;color:#9eb1c0}
.atlas-admin-pasos span.activo{background:rgba(88,212,220,.14);color:#eaf7f9;border-color:rgba(88,212,220,.55)}
.atlas-admin-tarjeta{padding:16px;border:1px solid rgba(105,169,185,.22);border-radius:10px;background:rgba(13,30,45,.88);margin:12px 0}
.atlas-admin-tarjeta table{width:100%;border-collapse:collapse;font-size:12px}
.atlas-admin-tarjeta th,.atlas-admin-tarjeta td{padding:7px 9px;border-bottom:1px solid rgba(105,169,185,.14);text-align:left}
.atlas-admin-tarjeta th{color:#58d4dc}
.atlas-admin-resumen{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin:12px 0}
.atlas-admin-resumen article{padding:12px;border:1px solid rgba(105,169,185,.22);border-radius:9px;background:rgba(13,30,45,.88)}
.atlas-admin-resumen small{display:block;color:#8fa6b7;font-size:10px;font-weight:700;letter-spacing:.06em}
.atlas-admin-resumen strong{display:block;margin-top:5px;font-size:20px;color:#f1f5f8}
.atlas-admin-boton{padding:10px 16px;border:1px solid rgba(88,212,220,.45);border-radius:8px;background:rgba(88,212,220,.13);
color:#eaf7f9;font-size:13px;font-weight:700;cursor:pointer}
.atlas-admin-boton:disabled{opacity:.45;cursor:not-allowed}
.atlas-admin-boton.secundario{background:#102437;border-color:rgba(105,169,185,.35);color:#cfe0ea}
.atlas-admin-validaciones{list-style:none;margin:10px 0;padding:0;display:grid;gap:7px}
.atlas-admin-validaciones li{padding:9px 12px;border-radius:8px;border:1px solid rgba(105,169,185,.20);background:rgba(10,22,34,.75);font-size:12px;color:#b7c9d4}
.atlas-admin-validaciones b{color:#e8f2f6}
.tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.05em;margin-right:8px}
.tag-ok{background:rgba(94,201,150,.18);color:#8fe3b6}
.tag-adv{background:rgba(233,189,112,.16);color:#f0cd8a}
.tag-err{background:rgba(240,108,108,.18);color:#ffa1a1}
.atlas-admin-descargas{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
.atlas-admin-descargas button{padding:8px 12px;border:1px solid rgba(105,169,185,.32);border-radius:7px;background:#102437;color:#cfe0ea;cursor:pointer;font-size:12px;font-weight:650}
.atlas-admin-aviso{padding:11px 13px;border-radius:9px;border:1px solid rgba(233,189,112,.35);background:rgba(64,44,10,.28);color:#f0d9a8;font-size:12px;line-height:1.55}
.atlas-admin-error{padding:11px 13px;border-radius:9px;border:1px solid rgba(240,108,108,.4);background:rgba(74,14,14,.32);color:#ffc4c4;font-size:12px;line-height:1.55}
.atlas-admin-ok{padding:11px 13px;border-radius:9px;border:1px solid rgba(94,201,150,.4);background:rgba(10,52,34,.30);color:#b8efcd;font-size:12px;line-height:1.55}
@media(max-width:1000px){.atlas-admin-overlay{width:calc(100% - 20px);top:72px;bottom:48px;padding:14px}.atlas-admin-resumen{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:640px){.atlas-admin-resumen{grid-template-columns:repeat(2,minmax(0,1fr))}}
`

const CAMPOS_PREVIEW = ['Periodo', 'IdPeaje', 'Peaje', 'IdCategoriaTarifa', 'FechaDesde', 'FechaHasta', 'TraficoTotal', 'RecaudoTotal']

function TablaPreview({ titulo, filas }: { titulo: string; filas: FilaDetalle[] }) {
  const visibles = filas.slice(0, 25)
  return (
    <div className="atlas-admin-tarjeta">
      <h2 style={{ marginTop: 0 }}>{titulo} <small style={{ color: '#8fa6b7' }}>({numero(filas.length)})</small></h2>
      {visibles.length === 0 ? (
        <p>Sin registros en esta categoría.</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr>{CAMPOS_PREVIEW.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>
              {visibles.map((f, i) => (
                <tr key={i}>{CAMPOS_PREVIEW.map((c) => <td key={c}>{f[c] || '—'}</td>)}</tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: 11 }}>Mostrando {visibles.length} de {numero(filas.length)}. Descargue el CSV completo para la revisión total.</p>
        </div>
      )}
    </div>
  )
}

export default function AdminOETR(props: Props) {
  const { onCerrar, recurso, estadoActual, alAplicarAgregadoPeaje, alActualizarEstado } = props

  const [historico, setHistorico] = useState<FilaDetalle[] | null>(null)
  const [historicoAvisos, setHistoricoAvisos] = useState(0)
  const [cargandoHistorico, setCargandoHistorico] = useState(true)
  const [archivo, setArchivo] = useState<File | null>(null)
  const [archivoMeta, setArchivoMeta] = useState<ArchivoMeta | null>(null)
  const [crudas, setCrudas] = useState<Record<string, unknown>[] | null>(null)
  const [metaLectura, setMetaLectura] = useState('')
  const encabezadoRef = useRef<Record<string, unknown>[] | null>(null)
  const [inconsistencias, setInconsistencias] = useState<Inconsistencia[]>([])
  const [resultado, setResultado] = useState<ResultadoConciliacion | null>(null)
  const [validaciones, setValidaciones] = useState<ValidacionConciliacion[]>([])
  const [bloqueante, setBloqueante] = useState(false)
  const [avisosFilas, setAvisosFilas] = useState(0)
  const [confirmoAplicacion, setConfirmoAplicacion] = useState(false)
  const [confirmoCorteAnterior, setConfirmoCorteAnterior] = useState(false)
  const [aplicado, setAplicado] = useState<AplicacionRealizada | null>(null)
  const [respaldoFilas, setRespaldoFilas] = useState<FilaDetalle[] | null>(null)
  const [restaurado, setRestaurado] = useState(false)
  const [ocupado, setOcupado] = useState('')
  const [error, setError] = useState('')
  const [persistenciaOK, setPersistenciaOK] = useState<boolean | null>(null)
  const [versionesLocales, setVersionesLocales] = useState<VersionRegistrada[]>([])
  const [libroTexto, setLibroTexto] = useState('')

  useEffect(() => {
    let cancelado = false
    ;(async () => {
      try {
        const respuesta = await fetch(recurso('datos/oetr/oetr_detalle_historico.csv'))
        if (!respuesta.ok) throw new Error(`HTTP ${respuesta.status} al cargar el detalle consolidado`)
        const texto = await respuesta.text()
        const matriz = parsearCSV(texto)
        const crudasCons = crudasDesdeMatriz(matriz)
        const filas: FilaDetalle[] = []
        let avisos = 0
        crudasCons.forEach((cruda, idx) => {
          const { fila, errores } = normalizarFila(cruda, idx + 2)
          avisos += errores.length
          filas.push(fila)
        })
        if (!cancelado) {
          setHistorico(filas)
          setHistoricoAvisos(avisos)
        }
      } catch (e) {
        if (!cancelado) setError(e instanceof Error ? e.message : 'No se pudo cargar el detalle consolidado.')
      } finally {
        if (!cancelado) setCargandoHistorico(false)
      }
      try {
        const respLibro = await fetch(recurso('datos/oetr/oetr_historico_versiones.csv'))
        if (respLibro.ok && !cancelado) setLibroTexto(await respLibro.text())
      } catch { /* el libro es informativo; su ausencia no bloquea el motor */ }
      try {
        const disponible = await persistenciaDisponible()
        if (!cancelado) setPersistenciaOK(disponible)
        const lista = await listarVersiones()
        if (!cancelado) setVersionesLocales(lista)
      } catch {
        if (!cancelado) setPersistenciaOK(false)
      }
    })()
    return () => { cancelado = true }
  }, [recurso])

  const periodoMaxHistorico = useMemo(() => {
    if (!historico) return ''
    return historico.reduce((max, f) => (f.Periodo > max ? f.Periodo : max), '')
  }, [historico])

  const versionesVisibles = useMemo(() => {
    const delLibro = libroTexto
      ? parsearCSV(libroTexto).slice(1).map((fila) => ({
          version: fila[0] ?? '', corte: fila[5] ?? '', estado: fila[6] ?? '',
          recibidos: fila[7] ?? '', fechaRecepcion: fila[4] ?? '', fechaAplicacion: fila[15] ?? '',
        }))
      : []
    return delLibro
  }, [libroTexto])

  const necesitaConfirmarCorte = Boolean(
    resultado && resultado.resumen.periodoCorte &&
    resultado.resumen.periodoCorte < resultado.resumen.periodoMaxConsolidado,
  )

  const puedeAplicar = Boolean(
    resultado && !bloqueante && historico && confirmoAplicacion &&
    (!necesitaConfirmarCorte || confirmoCorteAnterior),
  )

  async function manejarArchivo(file: File | null) {
    setError('')
    setArchivo(file)
    setArchivoMeta(null)
    setCrudas(null)
    setResultado(null)
    setAplicado(null)
    setRespaldoFilas(null)
    setRestaurado(false)
    if (!file) return
    const fechaRecepcion = new Date().toISOString()
    let sha: string | null = null
    try {
      if (window.isSecureContext && crypto?.subtle) {
        sha = await sha256DeBuffer(await file.arrayBuffer())
      }
    } catch { sha = null }
    setArchivoMeta({ nombre: file.name, bytes: file.size, sha256: sha, fechaRecepcion })
  }

  async function leerArchivo() {
    if (!archivo) return
    setError('')
    setOcupado('Leyendo el archivo recibido…')
    try {
      const extension = archivo.name.split('.').pop()?.toLowerCase() ?? ''
      if (extension === 'csv') {
        const texto = await archivo.text()
        const matriz = parsearCSV(texto)
        setCrudas(crudasDesdeMatriz(matriz))
        encabezadoRef.current = null
        setMetaLectura(`CSV de detalle · ${matriz.length - 1} filas leídas`)
      } else if (['xlsx', 'xls', 'xlsm'].includes(extension)) {
        const leido = await leerInformeExcel(archivo)
        setCrudas(leido.crudas)
        encabezadoRef.current = leido.encabezado
        setMetaLectura(
          `Excel · hoja de detalle «${leido.meta.hojaDetalle}»` +
          (leido.meta.hojaEncabezado ? ` · encabezado «${leido.meta.hojaEncabezado}»` : ' · sin hoja de encabezado') +
          ` · ${numero(leido.meta.filasDetalle)} filas de detalle`,
        )
      } else {
        throw new Error('Formato no soportado. Cargue el Excel mensual acumulado (.xlsx) o un CSV de detalle.')
      }
      setResultado(null)
      setAplicado(null)
      setConfirmoAplicacion(false)
      setConfirmoCorteAnterior(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo leer el archivo.')
    } finally {
      setOcupado('')
    }
  }

  function ejecutarConciliacion() {
    if (!historico || !crudas) return
    setError('')
    setOcupado('Normalizando y conciliando contra el consolidado vigente…')

    window.setTimeout(() => {
      try {
        const informe: FilaDetalle[] = []
        const incs: Inconsistencia[] = []
        let avisos = 0
        crudas.forEach((cruda, idx) => {
          const { fila, errores, avisos: av } = normalizarFila(cruda, idx + 2)
          avisos += av.length
          if (errores.length > 0) incs.push({ fila, origen: idx + 2, motivo: errores.join('; ') })
          else informe.push(fila)
        })
        const res = conciliar(historico, informe, incs.length)
        const contraste = contrasteEncabezado(encabezadoRef.current, informe)
        const firmasInforme = new Map<string, number>()
        informe.forEach((f) => {
          const sig = [f.Periodo, f.IdReporte, f.IdPeaje, f.IdCategoriaTarifa, f.FechaDesde, f.FechaHasta, f.Tarifa, f.TraficoTotal, f.RecaudoTotal].join('|')
          firmasInforme.set(sig, (firmasInforme.get(sig) ?? 0) + 1)
        })
        const duplicadas = [...firmasInforme.values()].reduce((acc, v) => acc + Math.max(0, v - 1), 0)
        const vals: ValidacionConciliacion[] = [
          { regla: 'Estructura del informe', estado: 'OK', detalle: `${metaLectura}. Columnas de negocio requeridas presentes.` },
          {
            regla: 'Filas con llave y valores válidos',
            estado: incs.length === 0 ? 'OK' : 'ERROR',
            detalle: incs.length === 0
              ? 'Todas las filas tienen IdReporte, IdPeaje, categoría, fechas y totales válidos (>= 0).'
              : `${numero(incs.length)} fila(s) con inconsistencias: no concilian ni se incorporan; la aplicación queda bloqueada hasta corregir la fuente.`,
          },
          {
            regla: 'Periodo de corte frente al consolidado',
            estado: res.resumen.periodoCorte >= res.resumen.periodoMaxConsolidado ? 'OK' : 'ADVERTENCIA',
            detalle: `Corte del informe ${res.resumen.periodoCorte || '—'} frente a consolidado hasta ${res.resumen.periodoMaxConsolidado || '—'}.`,
          },
          {
            regla: 'Consistencias aritméticas por fila',
            estado: avisos === 0 ? 'OK' : 'ADVERTENCIA',
            detalle: avisos === 0 ? 'TraficoTotal y RecaudoTotal cuadran con sus componentes en todas las filas.' : `${numero(avisos)} aviso(s) de cuadre por fila (se concilia con TraficoTotal/RecaudoTotal declarados).`,
          },
          {
            regla: 'Contraste con hoja de encabezado',
            estado: contraste.estado === 'OK' ? 'OK' : 'ADVERTENCIA',
            detalle: contraste.detalle,
          },
          {
            regla: 'Duplicados exactos dentro del informe',
            estado: duplicadas === 0 ? 'OK' : 'ADVERTENCIA',
            detalle: duplicadas === 0 ? 'Sin filas idénticas repetidas.' : `${numero(duplicadas)} fila(s) idénticas repetidas dentro de la misma entrega.`,
          },
          {
            regla: 'Registros ausentes en el informe nuevo',
            estado: 'ADVERTENCIA',
            detalle: `${numero(res.resumen.ausentesConservados)} registro(s) del consolidado no aparecen en este informe. Se conservan en el histórico (nunca se eliminan automáticamente).`,
          },
          {
            regla: 'Registros ambiguos',
            estado: res.resumen.ambiguos === 0 ? 'OK' : 'ADVERTENCIA',
            detalle: res.resumen.ambiguos === 0
              ? 'Sin ambigüedades: cada fila tuvo correspondencia inequívoca o es nueva.'
              : `${numero(res.resumen.ambiguos)} fila(s) sin correspondencia inequívoca: quedan pendientes de revisión, fuera del consolidado.`,
          },
        ]
        setInconsistencias(incs)
        setAvisosFilas(avisos)
        setResultado(res)
        setValidaciones(vals)
        setBloqueante(vals.some((v) => v.estado === 'ERROR') || informe.length === 0)
        setConfirmoAplicacion(false)
        setConfirmoCorteAnterior(false)
        setAplicado(null)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Falló la conciliación.')
      } finally {
        setOcupado('')
      }
    }, 30)
  }

  async function aplicarActualizacion() {
    if (!historico || !resultado || !archivoMeta) return
    setError('')
    setOcupado('Creando respaldo y aplicando la actualización validada…')
    await new Promise((resolve) => window.setTimeout(resolve, 30))
    try {
      const versionBase = resultado.resumen.periodoCorte || 'sin-periodo'
      const version = `${versionBase}-${(archivoMeta.sha256 ?? 'manual').slice(0, 8)}`
      const fechaAplicacion = new Date().toISOString()

      // 1) Respaldo del estado anterior, antes de tocar nada.
      const textoPrevio = serializarCSV(historico, CAMPOS_DETALLE)
      let shaPrevio: string | null = null
      try { shaPrevio = await sha256DeTexto(textoPrevio) } catch { shaPrevio = null }
      const persistido = await guardarRespaldoTexto(textoPrevio)
      if (archivo) await guardarArchivoOriginal(archivo.name, archivo)
      setRespaldoFilas(historico)

      // 2) Aplicación idempotente sobre la copia de trabajo.
      const nuevasFilas = aplicarConciliacion(historico, resultado)
      const agregados = generarAgregados(nuevasFilas)
      const textoNuevo = serializarCSV(nuevasFilas, CAMPOS_DETALLE)
      let shaNuevo: string | null = null
      try { shaNuevo = await sha256DeTexto(textoNuevo) } catch { shaNuevo = null }

      const periodoInicial = nuevasFilas.reduce((min, f) => (f.Periodo && f.Periodo < min ? f.Periodo : min), '9999-99')
      const periodoFinal = nuevasFilas.reduce((max, f) => (f.Periodo > max ? f.Periodo : max), '')
      const estadoNuevo: EstadoOETRActual = {
        ...estadoActual,
        ultimo_informe: {
          nombre_archivo: archivoMeta.nombre,
          sha256: archivoMeta.sha256 ?? '',
          periodo_corte: resultado.resumen.periodoCorte,
          fecha_recepcion: archivoMeta.fechaRecepcion,
        },
        consolidado: {
          detalle_csv: 'oetr_detalle_historico.csv',
          sha256_detalle: shaNuevo ?? '',
          cantidad_registros_detalle: nuevasFilas.length,
          cantidad_reportes: new Set(nuevasFilas.map((f) => f.IdReporte)).size,
          periodo_inicial: periodoInicial === '9999-99' ? '' : periodoInicial,
          periodo_final: periodoFinal,
          cantidad_periodos: new Set(nuevasFilas.map((f) => f.Periodo)).size,
        },
        conciliacion_ultimo_periodo: {
          version_informe: version,
          periodo_corte: resultado.resumen.periodoCorte,
          identicos: resultado.resumen.identicos,
          nuevos: resultado.resumen.nuevos,
          modificados: resultado.resumen.modificados,
          ausentes_conservados: resultado.resumen.ausentesConservados,
          ambiguos: resultado.resumen.ambiguos,
          inconsistentes: resultado.resumen.inconsistentes,
        },
      }

      const lineaLibro = [
        version, archivoMeta.nombre, archivoMeta.sha256 ?? '', String(archivoMeta.bytes),
        archivoMeta.fechaRecepcion, resultado.resumen.periodoCorte, 'APLICADO',
        String(crudas?.length ?? resultado.resumen.registrosInforme),
        String(resultado.resumen.identicos), String(resultado.resumen.nuevos),
        String(resultado.resumen.modificados), String(resultado.resumen.ausentesConservados),
        String(resultado.resumen.ambiguos), String(resultado.resumen.inconsistentes),
        bloqueante ? 'BLOQUEANTE' : validaciones.some((v) => v.estado !== 'OK') ? 'APLICADA_CON_OBSERVACIONES' : 'APLICADA',
        fechaAplicacion, `versiones/${version}`,
        resultado.resumen.ambiguos > 0 ? 'Ambiguos pendientes de revisión, fuera del consolidado.' : '',
      ].map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')

      const metaVersion: VersionRegistrada = {
        versionInforme: version,
        archivoNombre: archivoMeta.nombre,
        sha256Archivo: archivoMeta.sha256 ?? '',
        bytesArchivo: archivoMeta.bytes,
        fechaRecepcion: archivoMeta.fechaRecepcion,
        periodoCorte: resultado.resumen.periodoCorte,
        estado: 'APLICADO',
        registrosRecibidos: crudas?.length ?? resultado.resumen.registrosInforme,
        registrosIdenticos: resultado.resumen.identicos,
        registrosNuevos: resultado.resumen.nuevos,
        registrosModificados: resultado.resumen.modificados,
        registrosAusentes: resultado.resumen.ausentesConservados,
        registrosAmbiguos: resultado.resumen.ambiguos,
        registrosInconsistentes: resultado.resumen.inconsistentes,
        resultadoValidaciones: validaciones.some((v) => v.estado !== 'OK') ? 'APLICADA_CON_OBSERVACIONES' : 'APLICADA',
        fechaAplicacion,
        nota: persistido
          ? 'Respaldo del consolidado previo guardado en este navegador.'
          : 'Respaldo en memoria de sesión (IndexedDB no disponible en este contexto).',
      }
      await guardarVersion(metaVersion)
      setVersionesLocales((prev) => [...prev.filter((v) => v.versionInforme !== version), metaVersion])

      setHistorico(nuevasFilas)
      setAplicado({
        version,
        fechaAplicacion,
        agregados,
        estadoNuevo,
        lineaLibro,
        shaDetalleAnterior: shaPrevio,
        registrosDetalleAnterior: historico.length,
      })
      setRestaurado(false)
      alAplicarAgregadoPeaje(agregados.peaje)
      alActualizarEstado(estadoNuevo)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falló la aplicación de la actualización.')
    } finally {
      setOcupado('')
    }
  }

  function restaurarRespaldo() {
    if (!respaldoFilas) return
    const agregados = generarAgregados(respaldoFilas)
    setHistorico(respaldoFilas)
    setResultado(null)
    setAplicado(null)
    setConfirmoAplicacion(false)
    setRestaurado(true)
    alAplicarAgregadoPeaje(agregados.peaje)
  }

  const descargar = (nombre: string, contenido: string, tipo = 'text/csv;charset=utf-8') =>
    descargarArchivo(nombre, contenido, tipo)

  const descargarModificadosCampos = () => {
    if (!resultado) return
    const filas: FilaDetalle[] = []
    resultado.modificados.forEach((m) => m.campos.forEach((c) => filas.push({
      NivelConciliacion: m.nivel,
      IdReporte: m.despues.IdReporte,
      IdPeaje: m.despues.IdPeaje,
      IdCategoriaTarifa: m.despues.IdCategoriaTarifa,
      FechaDesde: m.despues.FechaDesde,
      Campo: c.campo,
      ValorAntes: c.antes,
      ValorDespues: c.despues,
    })))
    descargar('oetr_modificados_campos.csv', serializarCSV(filas,
      ['NivelConciliacion', 'IdReporte', 'IdPeaje', 'IdCategoriaTarifa', 'FechaDesde', 'Campo', 'ValorAntes', 'ValorDespues']))
  }

  const paso = aplicado ? 4 : resultado ? 3 : crudas ? 2 : archivo ? 1 : 0

  return (
    <section className="atlas-admin-overlay" aria-label="Administración de actualización mensual OETR">
      <style>{ESTILO}</style>
      <div className="atlas-admin-topline">
        <span>Motor OETR · Actualización mensual inteligente</span>
        <button
          type="button" onClick={onCerrar} aria-label="Cerrar administración OETR"
          style={{ background: 'transparent', border: 0, color: '#cfe0ea', fontSize: 20, cursor: 'pointer' }}
        >×</button>
      </div>

      <div className="atlas-admin-body">
        <span style={{ color: '#58d4dc', fontSize: 11, fontWeight: 700, letterSpacing: '.1em' }}>FUENTES OETR</span>
        <h1>Actualizar el histórico mensual</h1>
        <p>
          Cada informe mensual de la OETR trae de nuevo <b>todo el histórico acumulado</b> más el mes nuevo.
          Este motor lo concilia contra el consolidado vigente —idénticos, nuevos, modificados, ausentes
          conservados y ambiguos para revisión— sin sumar informes ni duplicar registros.
          Reprocesar el mismo archivo no altera el histórico.
        </p>

        <div className="atlas-admin-pasos" aria-label="Pasos del proceso">
          {['1 · Recibir archivo', '2 · Leer y validar', '3 · Conciliar', '4 · Respaldo y aplicar'].map((label, i) => (
            <span key={label} className={paso === i ? 'activo' : ''}>{label}</span>
          ))}
        </div>

        {estadoActual && (
          <div className="atlas-admin-corte-src" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px', color: '#b7c9d4', fontSize: 12, marginBottom: 4 }}>
            <span><b style={{ color: '#e8f2f6' }}>Último informe:</b> {estadoActual.ultimo_informe?.nombre_archivo ?? 'No disponible'}</span>
            <span><b style={{ color: '#e8f2f6' }}>Corte:</b> {estadoActual.consolidado?.periodo_final ?? '—'}</span>
            <span><b style={{ color: '#e8f2f6' }}>Recepción:</b> {estadoActual.ultimo_informe?.fecha_recepcion ?? 'versión base (no registrada)'}</span>
            <span><b style={{ color: '#e8f2f6' }}>Registros consolidados:</b> {numero(estadoActual.consolidado?.cantidad_registros_detalle ?? 0)}</span>
          </div>
        )}

        {persistenciaOK === false && (
          <p className="atlas-admin-aviso" style={{ marginTop: 10 }}>
            Este contexto no permite persistencia local (IndexedDB): el respaldo y el archivo original se
            conservarán durante la sesión y podrá descargarlos. Para publicación definitiva use también el
            motor CLI (<code>tools/oetr/oetr_motor.py</code>).
          </p>
        )}
        {historicoAvisos > 0 && (
          <p className="atlas-admin-aviso" style={{ marginTop: 10 }}>
            El consolidado vigente presenta {numero(historicoAvisos)} observaciones de normalización al releerse.
            Se conservan las filas validas para conciliar.
          </p>
        )}

        <h2>1 · Recibir el nuevo informe mensual</h2>
        <div className="atlas-admin-tarjeta">
          {cargandoHistorico ? (
            <p>Cargando el detalle consolidado vigente para conciliar…</p>
          ) : historico ? (
            <p style={{ marginTop: 0 }}>
              Consolidado vigente cargado: <b style={{ color: '#eaf7f9' }}>{numero(historico.length)} registros</b>
              {' '}· corte máximo <b style={{ color: '#eaf7f9' }}>{periodoMaxHistorico || '—'}</b>.
            </p>
          ) : (
            <p>No se pudo cargar el consolidado; la conciliación no esta disponible.</p>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 8, color: '#9eb1c0', fontSize: 12, fontWeight: 700 }}>
            ARCHIVO EXCEL ACUMULADO (.xlsx) O CSV DE DETALLE
            <input
              type="file"
              accept=".xlsx,.xls,.xlsm,.csv"
              aria-label="Seleccionar informe mensual OETR"
              onChange={(e) => { void manejarArchivo(e.target.files?.[0] ?? null) }}
              style={{ color: '#cfe0ea', fontSize: 13 }}
            />
          </label>
          {archivoMeta && (
            <p style={{ fontSize: 12 }}>
              <b style={{ color: '#eaf7f9' }}>{archivoMeta.nombre}</b> · {numero(archivoMeta.bytes)} bytes ·{' '}
              recepción {new Date(archivoMeta.fechaRecepcion).toLocaleString('es-CO')}
              <br />
              SHA-256: <code style={{ wordBreak: 'break-all' }}>{archivoMeta.sha256 ?? 'no calculado (contexto no seguro: use HTTPS o el CLI)'}</code>
            </p>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
            <button type="button" className="atlas-admin-boton" disabled={!archivo || ocupando(ocupado)} onClick={() => { void leerArchivo() }}>
              2 · Leer y validar estructura
            </button>
          </div>
          {metaLectura && <p style={{ fontSize: 12 }}>{metaLectura}</p>}
        </div>

        <h2>2 · Ejecutar la conciliación</h2>
        <div className="atlas-admin-tarjeta">
          <p style={{ marginTop: 0 }}>
            Compara el informe contra la última versión consolidada: registros idénticos, nuevos (incluidos
            reportes nuevos), modificaciones campo a campo, ausentes que se conservan y ambiguos que quedan
            pendientes de revisión sin fusionarse ni descartarse.
          </p>
          <button
            type="button" className="atlas-admin-boton secundario"
            disabled={!historico || !crudas || ocupando(ocupado)}
            onClick={ejecutarConciliacion}
          >
            3 · Ejecutar conciliación
          </button>
          {ocupado && <p style={{ fontSize: 12 }}>{ocupado}</p>}
          {error && <p className="atlas-admin-error">{error}</p>}
        </div>

        {resultado && (
          <>
            <h2>Resultado de la conciliación</h2>
            <div className="atlas-admin-resumen">
              <article><small>IDÉNTICOS</small><strong>{numero(resultado.resumen.identicos)}</strong></article>
              <article><small>NUEVOS</small><strong>{numero(resultado.resumen.nuevos)}</strong></article>
              <article><small>MODIFICADOS</small><strong>{numero(resultado.resumen.modificados)}</strong></article>
              <article><small>AUSENTES CONSERVADOS</small><strong>{numero(resultado.resumen.ausentesConservados)}</strong></article>
              <article><small>AMBIGUOS · REVISIÓN</small><strong>{numero(resultado.resumen.ambiguos)}</strong></article>
              <article><small>INCONSISTENTES</small><strong>{numero(inconsistencias.length)}</strong></article>
            </div>
            <p style={{ fontSize: 12 }}>
              Periodo de corte del informe: <b style={{ color: '#eaf7f9' }}>{resultado.resumen.periodoCorte || '—'}</b> ·
              nuevos IdReporte: <b style={{ color: '#eaf7f9' }}>{numero(resultado.resumen.idsReporteNuevos.length)}</b>
              {resultado.resumen.idsReporteNuevos.length > 0 && (
                <> ({resultado.resumen.idsReporteNuevos.slice(0, 12).join(', ')}{resultado.resumen.idsReporteNuevos.length > 12 ? '…' : ''})</>
              )}
              {avisosFilas > 0 && <> · avisos de cuadre por fila: {numero(avisosFilas)}</>}
            </p>

            <ul className="atlas-admin-validaciones">
              {validaciones.map((v) => (
                <li key={v.regla}>
                  <span className={`tag tag-${v.estado === 'OK' ? 'ok' : v.estado === 'ERROR' ? 'err' : 'adv'}`}>
                    {v.estado === 'OK' ? 'OK' : v.estado === 'ERROR' ? 'ERROR' : 'ADVERTENCIA'}
                  </span>
                  <b>{v.regla}:</b> {v.detalle}
                </li>
              ))}
            </ul>

            <div className="atlas-admin-descargas" aria-label="Descargar resultados de conciliación">
              <button type="button" onClick={() => descargar('oetr_novedades.csv', serializarCSV(resultado.nuevos, CAMPOS_DETALLE))}>
                Novedades (nuevos)
              </button>
              <button type="button" onClick={descargarModificadosCampos}>
                Modificaciones campo a campo
              </button>
              <button type="button" onClick={() => descargar('oetr_ausentes.csv', serializarCSV(resultado.ausentes, CAMPOS_DETALLE))}>
                Ausentes conservados
              </button>
              <button type="button" onClick={() => descargar('oetr_ambiguos.csv', serializarCSV(
                resultado.ambiguos.map((a) => ({ ...a.fila, MotivoAmbiguity: a.motivo, NivelConciliacion: a.nivel, CandidatasHistoricas: String(a.candidatas) })),
                [...CAMPOS_DETALLE, 'MotivoAmbiguity', 'NivelConciliacion', 'CandidatasHistoricas'],
              ))}>
                Ambiguos para revisión
              </button>
              <button type="button" onClick={() => descargar('oetr_inconsistencias.csv', serializarCSV(
                inconsistencias.map((i) => ({ ...i.fila, MotivoInconsistencia: i.motivo, FilaRecepcion: String(i.origen) })),
                [...CAMPOS_DETALLE, 'MotivoInconsistencia', 'FilaRecepcion'],
              ))}>
                Inconsistencias
              </button>
            </div>

            <TablaPreview titulo="Registros nuevos" filas={resultado.nuevos} />
            <div className="atlas-admin-tarjeta">
              <h2 style={{ marginTop: 0 }}>Registros modificados <small style={{ color: '#8fa6b7' }}>({numero(resultado.modificados.length)})</small></h2>
              {resultado.modificados.length === 0 ? (
                <p>Sin modificaciones detectadas.</p>
              ) : (
                <>
                  <div style={{ overflowX: 'auto' }}>
                    <table>
                      <thead><tr><th>Periodo</th><th>IdPeaje</th><th>Peaje</th><th>Categoría</th><th>Cambios</th></tr></thead>
                      <tbody>
                        {resultado.modificados.slice(0, 25).map((m, i) => (
                          <tr key={i}>
                            <td>{m.despues.Periodo}</td>
                            <td>{m.despues.IdPeaje}</td>
                            <td>{m.despues.Peaje}</td>
                            <td>{m.despues.IdCategoriaTarifa}</td>
                            <td>{m.campos.map((c) => `${c.campo}: ${c.antes || '∅'} → ${c.despues || '∅'}`).join(' · ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p style={{ fontSize: 11 }}>Mostrando {Math.min(25, resultado.modificados.length)} de {numero(resultado.modificados.length)}. La versión anterior de cada fila queda en el archivo de modificaciones.</p>
                </>
              )}
            </div>
            <TablaPreview titulo="Ambiguos pendientes de revisión (no se incorporan)" filas={resultado.ambiguos.map((a) => a.fila)} />
            <TablaPreview titulo="Ausentes en el informe (se conservan en el histórico)" filas={resultado.ausentes} />

            <h2>3 · Respaldo y aplicación</h2>
            <div className="atlas-admin-tarjeta">
              <p style={{ marginTop: 0 }}>
                Al aplicar se crea primero un respaldo del consolidado anterior (huella y copia en este
                navegador o en memoria de sesión), se conserva el archivo original recibido y solo entonces
                se incorporan <b> nuevos</b> y <b>modificados</b>. Los ambiguos e inconsistentes quedan fuera,
                pendientes de revisión. Si hay errores bloqueantes el botón permanece deshabilitado.
              </p>
              {necesitaConfirmarCorte && (
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: '#f0d9a8', fontSize: 12, marginBottom: 10 }}>
                  <input type="checkbox" checked={confirmoCorteAnterior} onChange={(e) => setConfirmoCorteAnterior(e.target.checked)} />
                  <span>Confirmo aplicar un informe cuyo corte ({resultado.resumen.periodoCorte}) es anterior al consolidado ({resultado.resumen.periodoMaxConsolidado}).</span>
                </label>
              )}
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: '#cfe0ea', fontSize: 12, marginBottom: 12 }}>
                <input type="checkbox" checked={confirmoAplicacion} onChange={(e) => setConfirmoAplicacion(e.target.checked)} />
                <span>Confirmo que las validaciones fueron revisadas y autorizo aplicar esta actualización.</span>
              </label>
              <button
                type="button" className="atlas-admin-boton"
                disabled={!puedeAplicar || ocupando(ocupado)}
                onClick={() => { void aplicarActualizacion() }}
              >
                4 · Crear respaldo y aplicar actualización
              </button>
              {bloqueante && <p className="atlas-admin-error" style={{ marginTop: 10 }}>Hay errores bloqueantes: corrija la fuente o revise las inconsistencias antes de aplicar.</p>}
            </div>

            {aplicado && (
              <div className="atlas-admin-ok">
                <b>Actualización aplicada · versión {aplicado.version}</b><br />
                {new Date(aplicado.fechaAplicacion).toLocaleString('es-CO')} · Registros consolidados:{' '}
                {numero(historico?.length ?? 0)} · Respaldo previo: {numero(aplicado.registrosDetalleAnterior)} registros
                (SHA-256 {aplicado.shaDetalleAnterior ? `${aplicado.shaDetalleAnterior.slice(0, 16)}…` : 'calculado al descargar'}).
                Los mapas e indicadores ya reflejan la nueva versión en esta sesión.
                <div className="atlas-admin-descargas" style={{ marginTop: 10 }}>
                  <button type="button" onClick={() => descargar('oetr_detalle_historico.csv', serializarCSV(historico ?? [], CAMPOS_DETALLE))}>
                    Detalle consolidado actualizado
                  </button>
                  <button type="button" onClick={() => descargar('oetr_mensual_nacional.json', JSON.stringify(aplicado.agregados.nacional), 'application/json')}>
                    oetr_mensual_nacional.json
                  </button>
                  <button type="button" onClick={() => descargar('oetr_mensual_peaje.json', JSON.stringify(aplicado.agregados.peaje), 'application/json')}>
                    oetr_mensual_peaje.json
                  </button>
                  <button type="button" onClick={() => descargar('oetr_mensual_proyecto.json', JSON.stringify(aplicado.agregados.proyecto), 'application/json')}>
                    oetr_mensual_proyecto.json
                  </button>
                  <button type="button" onClick={() => descargar('oetr_mensual_categoria.json', JSON.stringify(aplicado.agregados.categoria), 'application/json')}>
                    oetr_mensual_categoria.json
                  </button>
                  <button type="button" onClick={() => descargar('oetr_estado_actual.json', JSON.stringify(aplicado.estadoNuevo, null, 2), 'application/json')}>
                    oetr_estado_actual.json
                  </button>
                  <button type="button" onClick={() => descargar(
                    'oetr_historico_versiones.csv',
                    `${libroTexto.trim()}\n${aplicado.lineaLibro}\n`,
                  )}>
                    Libro de versiones actualizado
                  </button>
                  <button type="button" onClick={() => descargar('oetr_resumen_conciliacion.json', JSON.stringify({
                    version_informe: aplicado.version,
                    fecha_aplicacion: aplicado.fechaAplicacion,
                    archivo: archivoMeta,
                    resumen: resultado.resumen,
                    validaciones,
                    respaldo: { sha256_detalle_anterior: aplicado.shaDetalleAnterior, registros_anteriores: aplicado.registrosDetalleAnterior },
                  }, null, 2), 'application/json')}>
                    Resumen de conciliación (JSON)
                  </button>
                  {respaldoFilas && (
                    <button type="button" onClick={() => descargar('oetr_detalle_respaldo_anterior.csv', serializarCSV(respaldoFilas, CAMPOS_DETALLE))}>
                      Descargar respaldo anterior
                    </button>
                  )}
                </div>
                Para publicar la nueva versión en la plataforma: reemplace los archivos descargados en
                <code> public/datos/oetr/</code> (o ejecute el CLI <code>tools/oetr/oetr_motor.py aplicar</code> con el mismo Excel).
                {respaldoFilas && (
                  <div style={{ marginTop: 8 }}>
                    <button type="button" className="atlas-admin-boton secundario" onClick={restaurarRespaldo}>
                      Restaurar respaldo en esta sesión
                    </button>
                  </div>
                )}
              </div>
            )}
            {restaurado && (
              <p className="atlas-admin-aviso" style={{ marginTop: 12 }}>
                Respaldo restaurado en esta sesión: los indicadores volvieron a la versión anterior.
                Los archivos ya descargados no se modifican; vuelva a conciliar para aplicar de nuevo si lo decide.
              </p>
            )}
          </>
        )}

        <h2>Historial de informes procesados</h2>
        <div className="atlas-admin-tarjeta">
          {versionesVisibles.length === 0 && versionesLocales.length === 0 ? (
            <p>Sin versiones registradas en el libro.</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr><th>Versión</th><th>Corte</th><th>Estado</th><th>Recibidos</th><th>Recepción</th><th>Aplicación</th></tr>
                </thead>
                <tbody>
                  {versionesVisibles.map((v, i) => (
                    <tr key={`libro-${i}`}>
                      <td>{v.version}</td><td>{v.corte}</td><td>{v.estado}</td><td>{v.recibidos}</td>
                      <td>{v.fechaRecepcion || 'No registrada (base)'}</td><td>{v.fechaAplicacion || '—'}</td>
                    </tr>
                  ))}
                  {versionesLocales.map((v) => (
                    <tr key={`local-${v.versionInforme}`}>
                      <td>{v.versionInforme}</td><td>{v.periodoCorte}</td><td>{v.estado}</td>
                      <td>{numero(v.registrosRecibidos)}</td>
                      <td>{v.fechaRecepcion ? new Date(v.fechaRecepcion).toLocaleString('es-CO') : '—'}</td>
                      <td>{new Date(v.fechaAplicacion).toLocaleString('es-CO')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p style={{ fontSize: 11 }}>
            El libro publicado (<code>oetr_historico_versiones.csv</code>) es la trazabilidad oficial entre sesiones;
            las versiones aplicadas desde este navegador se suman al descargarlo actualizado.
          </p>
        </div>
      </div>
    </section>
  )
}

function ocupando(ocupado: string): boolean {
  return ocupado !== ''
}
