# ATLAS INFINITO · ANI AVANZA — Auditoría y evolución

Fecha de auditoría: 2026-12-22 · Rama de trabajo: `arena/793b2154-peajes-con-mapas`
Línea base verificada antes de modificar: `npm run build` OK y `npm run lint` (oxlint) sin errores.

> Este documento registra qué existía, qué se verificó sobre los datos reales y qué
> mejoras se aplicaron. Las cifras citadas provienen de los archivos del repositorio
> y de la verificación ejecutada sobre ellos; no son estimaciones.

## 1. Inventario verificado del repositorio

- **App**: React 19 + TypeScript + Vite 8 + CesiumJS 1.148 (`vite-plugin-cesium`), sin backend.
  Entrada `src/main.tsx` → un único componente monolítico `src/App.tsx` (2.911 líneas) + `src/App.css` (4.783 líneas).
- **Datos web cargados al iniciar**: `oetr_mensual_peaje.json` (5,1 MB), `catalogo_peajes_integrado.json` (0,45 MB),
  `estaciones_documentales.json`, `fuentes_ani/peajes_ani.geojson` (125 estaciones), corredores
  `ConcesionesCarreteras.min.geojson` (22,5 MB, 49 features) y estaciones SIG `ConcesionesCarreterasPeajes.geojson` (101).
- **Datos en el motor OETR sin usar por la escena principal**: `oetr_mensual_nacional.json`,
  `oetr_mensual_proyecto.json`, `oetr_mensual_categoria.json` y el detalle histórico completo
  `oetr_detalle_historico.csv` (173.806 filas, 29,7 MB). Los consume el componente huérfano
  `src/ObservatorioOETR.tsx`, que no está importado en ninguna ruta (código muerto funcional).
- **Capas SIG complementarias** (calzadas, puentes, túneles, pesaje) en `fuentes_ani/geojson_complementarias/`:
  inventariadas con auditoría de integridad, pero no conectadas a la app.
- **Unidades funcionales**: la capa web `unidades_funcionales_ani.geojson` está en `.gitignore` y no existe en el repo.
  Sí existen auditorías espaciales (`resumen_geografico_125_peajes.csv`, `matriz_maestra_conciliacion_125_peajes.csv`)
  con UF más cercana/asignación propuesta por peaje. No se presenta como capa oficial integrada.
- **Departamentos**: `departamentos_colombia.geojson` (35,4 MB, 34 features, propiedad `departamen` en mayúsculas).
  La poligonal de Bogotá llega etiquetada como CUNDINAMARCA con `cod_depart=11` y área mucho menor (0,13 frente a
  1,82); es la única ficha pequeña con ese código. La capa se cargaba siempre al inicio.
- **Relieve/terreno**: el código apunta a `relieve_esmeralda/` y `terreno/`, carpetas ausentes (reservadas en
  `.gitignore`), por lo que fallaban en silencio. En el repo sí existen 972 teselas en `relieve_diamante/` niveles 5–9.
- **Archivos heredados sin uso en la app actual**: `trafico_recaudo*.json` (formato anterior, duplican la serie),
  imágenes `diagnostico_*.png`. Se conservan intactos; no se eliminan en esta evolución.
- **Fondo de túnel roto en el checkout**: la app pide `assets/bg-tunel-ani.jpg`, pero el archivo vivía en
  `src/public/assets/` (ruta que Vite no sirve), así que el backdrop 404eaba y el servidor devolvía el
  `index.html` de respaldo. Se instaló el mismo JPEG (41.910 bytes, verificado) en `public/assets/`.

## 2. Verificaciones de integridad ejecutadas sobre los datos reales

1. **Consistencia de agregados**: la suma de `oetr_mensual_peaje.json`, `oetr_mensual_proyecto.json` y
   `oetr_mensual_categoria.json` por periodo reproduce exactamente `oetr_mensual_nacional.json`
   (tráfico, recaudo y conteo de registros) en los 153 periodos 2014-01 a 2026-09.
2. **Regeneración desde detalle**: agregar `oetr_detalle_historico.csv` con las reglas del manifiesto
   (periodo = mes de `FechaHasta`; tráfico = Σ `TraficoTotal`; recaudo = Σ `RecaudoTotal`;
   `tpdm_suma_categoria` = Σ `TPDM`; `ids_reporte` ordenados sin duplicar) reproduce los cuatro JSON
   mensuales sin diferencias. 2026 contiene 9 meses (enero–septiembre): corte parcial, no anualizado.
3. **Identidad de registros de detalle**: ninguna clave de negocio simple es única. La llave más fuerte
   (`IdReporte+IdPeaje+IdCategoriaTarifa+FechaDesde+Tarifa`) deja 19 claves duplicadas: son filas partidas
   legítimas (p. ej., una fila de un día y otra del mes en el mismo reporte). Por tanto la conciliación debe
   trabajar como **multiconjunto**: primero identidad exacta de contenido y después emparejamiento por
   grupos inequívocos; lo no inequívoco se marca ambiguo. Nunca se suma un informe acumulado al anterior.
4. **Catálogo integrado**: 163 peajes, 123 con georreferenciación validada por IdPea y 40 pendientes.
   La relación concesional del catálogo está en estado `PENDIENTE_VALIDACION_TEMPORAL` en los 163 registros:
   es una referencia histórica, no una asignación contractual vigente probada.
5. **Capa ANI de peajes**: 125 estaciones por `IdPea`; incluye 2 identificadores fuera del catálogo estadístico
   (175 y 216). La atribución departamental de la app usa esta capa por `IdPea`; los peajes sin cruce
   quedan en el alcance nacional/proyecto y nunca reciben departamento imputado.
6. **Estaciones documentales**: 14 puntos con calidad `DOCUMENTAL_POR_CONCILIAR` (8), `HISTORICA_POR_CONCILIAR` (5)
   y `DOCUMENTAL` (1). Se muestran como peajes, pero su calidad documental debe ser visible.

## 3. Estado funcional encontrado (antes de la evolución)

| Pieza | Estado real |
|---|---|
| Escena nacional (mapa, corredores `#F4BD55`, peajes, registradora, scrubber 2014–2026, TPDM mensual) | Funcionando |
| Vista corredor | Funcionando; mezcla el código histórico del catálogo con el trazado SIG actual sin advertirlo |
| Vista departamento | Filtro por atributo ANI; sin resaltado de polígono y sin niveles de escena numerados según el modelo de 5 escenas |
| Vista peaje | Funcionando; sin lectura explícita de periodos sin información |
| Observatorio (botón de navegación) | **Deshabilitado** («preparada para una fase posterior»); el componente existe pero no está conectado |
| Actualización mensual OETR | **Inexistente**: no hay carga de Excel, conciliación, versionado ni libro de versiones |
| Fuentes/metodología | Parcial; no muestra versión del informe OETR ni huellas |

## 4. Mejoras implementadas en esta evolución

1. **Cinco escenas conectadas y numeradas** (01 Colombia, 02 Departamento, 03 Corredores, 04 Estación,
   05 Observatorio) compartiendo el contexto de filtros (año, métrica, departamento, corredor, estación).
   El Observatorio se integra con rankings Top 10 y series anuales calculados sobre la misma serie OETR
   ya cargada, con unidad, periodo y metodología explícitos.
2. **Departamento**: polígonos IGAC con carga diferida (solo al entrar a la escena), resaltado del
   departamento seleccionado y atenuación del resto, con el caso especial de Bogotá documentado en código.
3. **Corredores**: trazado seleccionado en amarillo eléctrico `#FFD400` y advertencia visible de que la
   relación peaje↔corredor proviene del código de catálogo anterior (referencia histórica, validación
   temporal pendiente). Unidades funcionales: referencia espacial de la auditoría ANI por peaje, etiquetada
   como tal, no como capa oficial.
4. **Estación**: serie anual legible, años y meses sin información marcados explícitamente (distinguiendo
   «sin información» de cero), e identidad física separada del historial contractual.
5. **Motor mensual OETR** (núcleo nuevo, ver `docs/ACTUALIZACION_MENSUAL_OETR.md`):
   recepción del Excel acumulado con huella SHA-256, validación de estructura, conciliación por
   multiconjunto contra el detalle consolidado vigente, clasificación idénticos/nuevos/modificados/
   ausentes/ambiguos/inconsistentes, respaldo previo, aplicación con compuertas de validación,
   regeneración de los agregados web, libro de versiones y reconstrucción de versiones anteriores.
   Implementación canónica en el CLI Python (`tools/oetr/oetr_motor.py`), transaccional, con
   reversión ante fallos de promoción; réplica en el navegador (`src/atlas/`) solo para vista previa
   en memoria de sesión y preparación de paquetes de promoción descargables. La equivalencia entre
   ambas se prueba sobre un fixture dorado compartido (`tools/oetr/fixtures/`). La corrección de
   ronda posterior endureció la promoción (respaldo de los ocho archivos publicados, libro sin
   duplicados, paquete verificado) y retiró la persistencia en navegador (antes IndexedDB) por no
   ser publicación institucional: ver `docs/MOTOR_OETR_CANONICO.md` y
   `docs/ACTUALIZACION_MENSUAL_OETR.md`.
6. **Relieve**: la capa de imagen apunta ahora a las teselas `relieve_diamante/` realmente presentes
   (niveles 5–9); el control de intensidad esmeralda se conserva.
7. **Contrato de datos**: se crea `DATA_CONTRACT.md` en la raíz (no existía), consolidando rutas, claves
   y reglas, incluido el libro de versiones OETR.

## 5. Limitaciones que permanecen

- La capa web de unidades funcionales y los límites municipales IGAC no están publicados en el repo
  (están en `.gitignore`); no se muestran como integrados.
- El terreno 3D (`terreno/`) y el relieve original `relieve_esmeralda/` no están en el repositorio; la app
  degrada sin romper la navegación.
- El navegador no persiste nada entre sesiones ni escribe en Fabric: la aplicación institucional es
  el CLI `aplicar` sobre el sistema de archivos versionado; el panel solo prepara paquetes de
  promoción verificables. La publicación en Fabric exige un paso explícito posterior (publicar la
  app), nunca es automática desde el navegador.
- La relación corredor↔peaje del catálogo sigue `PENDIENTE_VALIDACION_TEMPORAL`; la plataforma la etiqueta
  como referencia histórica y no la convierte en asignación vigente.
- Los informes por categoría (`IdCategoriaTarifa`/tarifas) no cambiaron su significado en esta evolución.
