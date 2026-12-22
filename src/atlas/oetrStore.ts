// Persistencia local del motor OETR en el navegador.
//
// En un entorno Fabric (iframe) IndexedDB puede estar disponible o no según
// la política del contexto. Por eso el almacén degrada con elegancia:
// si IndexedDB no abre, las versiones y el respaldo quedan solo en memoria
// de la sesión y la UI lo advierte (el flujo completo sigue existiendo vía
// descarga de archivos y vía el CLI Python).

export interface VersionRegistrada {
  versionInforme: string
  archivoNombre: string
  sha256Archivo: string
  bytesArchivo: number
  fechaRecepcion: string
  periodoCorte: string
  estado: string
  registrosRecibidos: number
  registrosIdenticos: number
  registrosNuevos: number
  registrosModificados: number
  registrosAusentes: number
  registrosAmbiguos: number
  registrosInconsistentes: number
  resultadoValidaciones: string
  fechaAplicacion: string
  nota: string
}

const memoriaVersiones: VersionRegistrada[] = []
let memoriaRespaldoTexto: string | null = null
let memoriaArchivo: { nombre: string; blob: Blob } | null = null

const NOMBRE_BD = 'atlas-oetr'
const VERSION_BD = 1

function abrirBD(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'))
      return
    }
    const req = indexedDB.open(NOMBRE_BD, VERSION_BD)
    req.onupgradeneeded = () => {
      const bd = req.result
      if (!bd.objectStoreNames.contains('versiones')) {
        bd.createObjectStore('versiones', { keyPath: 'versionInforme' })
      }
      if (!bd.objectStoreNames.contains('respaldo')) {
        bd.createObjectStore('respaldo', { keyPath: 'clave' })
      }
      if (!bd.objectStoreNames.contains('archivos')) {
        bd.createObjectStore('archivos', { keyPath: 'clave' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('No se pudo abrir IndexedDB'))
  })
}

function transaccion<T>(
  bd: IDBDatabase,
  almacen: string,
  modo: IDBTransactionMode,
  operacion: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = bd.transaction(almacen, modo)
    const req = operacion(tx.objectStore(almacen))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('Error en IndexedDB'))
    tx.onerror = () => reject(tx.error ?? new Error('Error en transacción'))
  })
}

export async function persistenciaDisponible(): Promise<boolean> {
  try {
    const bd = await abrirBD()
    bd.close()
    return true
  } catch {
    return false
  }
}

export async function guardarVersion(version: VersionRegistrada): Promise<boolean> {
  memoriaVersiones.push(version)
  try {
    const bd = await abrirBD()
    await transaccion(bd, 'versiones', 'readwrite', (s) => s.put(version))
    bd.close()
    return true
  } catch {
    return false
  }
}

export async function listarVersiones(): Promise<VersionRegistrada[]> {
  try {
    const bd = await abrirBD()
    const resultado = await transaccion<VersionRegistrada[]>(bd, 'versiones', 'readonly', (s) => s.getAll() as IDBRequest<VersionRegistrada[]>)
    bd.close()
    const combinadas = new Map<string, VersionRegistrada>()
    memoriaVersiones.forEach((v) => combinadas.set(v.versionInforme, v))
    resultado.forEach((v) => combinadas.set(v.versionInforme, v))
    return [...combinadas.values()].sort((a, b) => a.fechaAplicacion.localeCompare(b.fechaAplicacion))
  } catch {
    return [...memoriaVersiones]
  }
}

export async function guardarRespaldoTexto(texto: string): Promise<boolean> {
  memoriaRespaldoTexto = texto
  try {
    const bd = await abrirBD()
    await transaccion(bd, 'respaldo', 'readwrite', (s) => s.put({ clave: 'detalle-consolidado', texto }))
    bd.close()
    return true
  } catch {
    return false
  }
}

export async function leerRespaldoTexto(): Promise<string | null> {
  try {
    const bd = await abrirBD()
    const registro = await transaccion<{ clave: string; texto: string } | undefined>(
      bd, 'respaldo', 'readonly', (s) => s.get('detalle-consolidado') as IDBRequest<{ clave: string; texto: string } | undefined>,
    )
    bd.close()
    return registro?.texto ?? memoriaRespaldoTexto
  } catch {
    return memoriaRespaldoTexto
  }
}

export async function guardarArchivoOriginal(nombre: string, blob: Blob): Promise<boolean> {
  memoriaArchivo = { nombre, blob }
  try {
    const bd = await abrirBD()
    await transaccion(bd, 'archivos', 'readwrite', (s) => s.put({ clave: 'ultimo-archivo', nombre, blob }))
    bd.close()
    return true
  } catch {
    return false
  }
}

export function archivoOriginalEnMemoria(): { nombre: string; blob: Blob } | null {
  return memoriaArchivo
}
