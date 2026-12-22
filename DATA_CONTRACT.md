# DATA_CONTRACT — ATLAS INFINITO · ANI AVANZA

Contrato mínimo de datos de la plataforma. Toda visualización debe consumir estas
fuentes sin inventar campos, mezclar universos ni alterar cortes temporales.
La corrida operativa del motor mensual está en `docs/ACTUALIZACION_MENSUAL_OETR.md`.

## 1. Fuentes web (rutas relativas a `public/`)

| Ruta | Contenido | Unidad / clave |
|---|---|---|
| `datos/oetr/oetr_mensual_peaje.json` | Serie mensual por estación 2014-01 → corte vigente | `id_peaje` (texto), `periodo` `YYYY-MM`, `trafico_total`, `recaudo_total` |
| `datos/oetr/oetr_mensual_nacional.json` | Agregado nacional por periodo | `periodo` |
| `datos/oetr/oetr_mensual_proyecto.json` | Agregado por nombre de proyecto del reporte OETR | `periodo`, `proyecto` |
| `datos/oetr/oetr_mensual_categoria.json` | Agregado por categoría tarifaria | `periodo`, `categoria` |
| `datos/oetr/oetr_detalle_historico.csv` | Detalle consolidado vigente por fila de reporte (filas por categoría) | Ver §2 |
| `datos/oetr/oetr_estado_actual.json` | Último informe, corte, huellas y reglas vigentes | Generado por el motor |
| `datos/oetr/oetr_historico_versiones.csv` | Libro de versiones de informes recibidos (append-only) | `VersionInforme` |
| `datos/oetr/oetr_manifiesto.json` | Manifiesto del motor: fuente, SHA-256, conteos y conciliación del último periodo | Generado por el motor |
| `datos/catalogo_peajes_integrado.json` | Catálogo de 163 peajes: nombre OETR, código de catálogo anterior, referencia geográfica ANI y estado de relación histórica | `peajes[].id_peaje` |
| `datos/fuentes_ani/peajes_ani.geojson` | Puntos oficiales ANI de estaciones de peaje (125) | `IdPea`, `Nombre`, `Departamento`, `Municipio`, `Proyecto`, `Longitud`, `Latitud` |
| `datos/fuentes_ani/resumen_geografico_125_peajes.csv` | Auditoría espacial: UF más cercana por peaje (referencia, no asignación) | `IdPea`, `CodigoUFMasCercana`, `DistanciaUFMasCercanaKm` |
| `datos/ConcesionesCarreteras.min.geojson` | Trazados de concesiones ANI (49) | `COD_PR_IRE`, `NOMBRE`, `CCNARIO`, `ESTADO`, `GEN`, `SIGLA` |
| `datos/ConcesionesCarreterasPeajes.geojson` | Estaciones SIG ANI (101) | `COD_PR_IRE`, `NOMBRE` |
| `datos/departamentos_colombia.geojson` | Polígonos departamentales IGAC (34 features) | `departamen`, `cod_depart`, `Shape__Area` |
| `datos/estaciones_documentales.json` | Estaciones con ubicación documental por conciliar (14) | `idPeaje`, `peaje`, `proyecto`, `contrato`, `calidad`, `lat`, `lon` |
| `relieve_diamante/{z}/{x}/{y}.png` | Teselas de relieve niveles 5–9 | Rectángulo de Colombia del visor |

## 2. Detalle consolidado e identidad de registros

Columnas del detalle (orden estable, no reordenar): `FilaExcelOrigen, Periodo,
IdReporte, IdPeaje, Peaje, Departamento, Municipio, Divipola, Proyecto,
FechaDesde, FechaHasta, IdCategoriaTarifa, Tarifa, Trafico, TraficoEvasores,
TraficoExentos787, TraficoTotal, Recaudo, RecaudoEvasores, RecaudoTotal, TPDM,
FechaCorte`.

- **Periodo** = mes calendario de `FechaHasta` (regla verificada del manifiesto).
- **Agregados**: tráfico = Σ `TraficoTotal`; recaudo = Σ `RecaudoTotal`;
  `tpdm_suma_categoria` = Σ `TPDM`; `ids_reporte` ordenados sin duplicar.
  Regenerar los agregados desde el detalle debe reproducir los JSON vigentes.
- **Identidad**: ninguna llave simple es única (existen filas partidas legítimas
  en un mismo reporte). La conciliación trabaja por multiconjunto: primero
  identidad exacta de contenido (campos de negocio, excluidos `FilaExcelOrigen`,
  `Periodo` derivado y `FechaCorte`) y luego llaves inequívocas
  `(IdReporte, IdPeaje, IdCategoriaTarifa, FechaDesde, Tarifa)`,
  `(IdPeaje, IdCategoriaTarifa, FechaDesde, FechaHasta, Tarifa)`,
  `(IdPeaje, IdCategoriaTarifa, FechaDesde, Tarifa)` y
  `(IdPeaje, IdCategoriaTarifa, FechaDesde, FechaHasta)`.
  Lo no inequívoco es **ambiguo**: no se fusiona ni se descarta.
- **Nunca sumar informes mensuales entre sí**: cada entrega es acumulada.

## 3. Cruces permitidos

- Estadístico ↔ catálogo: `id_peaje` (la serie lo trae como texto; el catálogo también).
- Estadístico ↔ ubicación ANI / departamento: `id_peaje` ↔ `IdPea`.
- Corredor SIG ↔ estaciones SIG: `COD_PR_IRE`.
- Peaje ↔ corredor estadístico: código de `catalogo_anterior.codigo` (C-xx),
  referencia **histórica** con validación temporal pendiente en el catálogo;
  no es asignación contractual vigente.
- UF: solo la referencia espacial de auditoría (`resumen_geografico_125_peajes.csv`),
  etiquetada como tal. La capa SIG oficial de UF no está publicada en la web.

## 4. Reglas e invariantes obligatorias

1. **No imputar ni anualizar cortes parciales.** 2026 va por septiembre (9 meses):
   se marca preliminar/parcial y **no** se proyecta a 12 meses.
2. **TPDM**: promedio de los promedios diarios mensuales con dato
   (tráfico del mes ÷ días calendario del mes). Nunca total anual ÷ 365.
   Sin detalle mensual válido: «No disponible».
3. **Atribución departamental estricta**: solo por cruce `IdPea` verificado.
   Sin cruce → alcance nacional/proyecto, marcado pendiente de georreferenciación.
4. **La incertidumbre geográfica no excluye registros** de totales ni rankings.
5. **Cero ≠ sin dato ≠ no disponible**: cada estado se rotula como tal.
6. **Universos no equivalentes**: inventario OETR histórico (163), capa SIG ANI (125),
   estaciones SIG (101) y tablero operativo responden a coberturas distintas.
7. **Versiones**: todo informe aplicado deja fila en `oetr_historico_versiones.csv`
   (archivo, SHA-256, recepción, corte, conteos por clase, validaciones y aplicación)
   y su carpeta en `oetr/versiones/<periodo>-<sha8>/` con respaldo y novedades.
   Reaplicar el mismo archivo es idempotente. Los ausentes se conservan.
8. **Resiliencia**: si falta un archivo, la vista muestra estado parcial/vacío
   sin romper el resto de la plataforma (los fetch son `allSettled` o con captura).
9. **Navegación**: la interfaz ya no usa escenas separadas; es una exploración
   territorial continua (país → departamento → corredor → estación) sobre un
   único globo. Los contratos de datos de esta sección no cambian. Ver
   `docs/REDISENO_ATLAS_NUEVA_GENERACION.md`.

## 5. Motor de actualización (implementaciones equivalentes)

- CLI canónico: `tools/oetr/oetr_motor.py` (Python + openpyxl) —
  `conciliar | aplicar | verificar | exportar | verificar-paquete | reconstruir`.
  `aplicar` es transaccional (staging verificado → respaldo → promoción con
  reversión ante fallo; el libro solo registra al final, sin duplicados).
- Navegador (solo vista previa en sesión): `src/atlas/oetrReconciliation.ts`
  (réplica de la lógica canónica; equivalencia probada sobre el fixture dorado
  compartido `tools/oetr/fixtures/`), `src/atlas/oetrExcel.ts` (lectura Excel
  con carga diferida) y `src/atlas/AdminOETR.tsx` (conciliación en memoria y
  descarga de paquete de promoción **sin publicar**). El navegador **no
  persiste** trabajo entre sesiones (sin IndexedDB ni almacenamiento local) y
  **no escribe** en Fabric ni en los archivos publicados: la promoción es un
  paso explícito del operador (CLI `aplicar` recomendado, o copia del paquete
  verificado). Especificación: `docs/MOTOR_OETR_CANONICO.md`.
