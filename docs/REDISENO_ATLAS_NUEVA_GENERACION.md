# ATLAS ANI AVANZA — Nueva generación: exploración territorial continua

Rediseño radical de la plataforma, construido en esta rama sobre la versión
de cinco escenas ya fusionada en `main` (PR #1). La versión anterior queda
recuperable en el historial git (commit `942fe3b`) y `main` no se modifica;
datos, agregados, catálogo y motor OETR se reutilizan sin cambios de contrato.

## 1. Visión de producto

ATLAS deja de ser un conjunto de pantallas con un mapa dentro y pasa a ser
**una sola experiencia de descenso territorial**: Colombia ocupa el fondo
completo, y la persona exploradora baja de escala —nación → departamento →
corredor → estación— sin perder nunca el contexto territorial ni el temporal
(la línea de tiempo 2014–2026 está siempre visible). La información aparece en
un inspector contextual cuando se necesita; el mapa nunca se reduce a un
visor incrustado entre tarjetas.

Principios aplicados:

- La cartografía manda: globo Cesium 3D a pantalla completa, relieve esmeralda
  atenuado (teselas `relieve_diamante/` con tratamiento tonal por capa),
  corredores en amarillo eléctrico `#FFD400`, estaciones blancas con halo cian.
- Una sola verdad de navegación: `ruta territorial`
  (país/departamento/corredor/estación) compartida por mapa, inspector,
  buscador, línea de tiempo y Observatorio. No hay estados de escena
  divergentes.
- Toda cifra es trazable a un archivo publicado; lo que no tiene fuente en el
  repo no se dibuja ni se inventa (ver §5).

## 2. Arquitectura (qué se construyó)

| Pieza | Rol |
|---|---|
| `src/App.tsx` (nuevo) | Shell de la experiencia: ruta territorial, buscador de comando (Ctrl+K), inspector contextual, línea de tiempo, capas, fuentes, comparación entre entidades y montaje de los modos superpuestos. |
| `src/atlas/GloboTerritorial.tsx` (nuevo) | Visor Cesium: relieve por imagen (niveles 5–9, brillo/contraste/saturación/gamma por capa), corredores SIG ANI, estaciones del catálogo (sprite con halo), departamentos IGAC diferidos, vuelos de cámara por nivel, picking con anti-arrastre y pausa del render al ocultar la pestaña. |
| `src/atlas/exploracionDatos.ts` (nuevo) | Capa de lectura: agregados mensuales (nacional/peaje/proyecto), catálogo integrado, estado vigente y libro de versiones. Deriva series anuales, TPDM (promedio de tráfico diario mensual), rankings y asociaciones estación↔proyecto/departamento con las reglas del §4. |
| `src/atlas/AdminOETR.tsx` | Panel de actualización mensual **en sesión** (sin persistencia en navegador): concilia contra lo publicado y descarga el paquete de promoción. Se integra como modo superpuesto. |
| `src/atlas/ObservatorioEscena.tsx` | Observatorio de tráfico/recaudo como modo superpuesto sincronizado con la ruta (departamento/corredor/estación/año/relato compartidos). |
| `src/atlas/oetrReconciliation.ts`, `oetrExcel.ts`, `tools/oetr/oetr_motor.py` | Motor OETR canónico y su réplica de navegador (sin cambios funcionales en esta ronda). |
| `src/App.css` (nuevo) | Sistema de diseño de la nueva experiencia (paneles de cristal). Reemplaza las 4.783 líneas anteriores. |

Flujo: los archivos de `public/datos/` se leen tal cual (rutas relativas vía
`BASE_URL`, compatibles con iframe). El navegador **nunca escribe** archivos
publicados: la aplicación institucional sigue siendo el CLI transaccional
(`aplicar`), y el panel solo prepara paquetes verificables
(`docs/ACTUALIZACION_MENSUAL_OETR.md`, `MOTOR_OETR_CANONICO.md`).

## 3. Modelo de exploración

- **Descenso continuo**: breadcrumb superior (Colombia › Departamento ›
  Corredor › Estación), clic en el mapa (estación/corredor/departamento),
  buscador Ctrl+K o listas del inspector (top corredores, estaciones del
  departamento/corredor). Cada salto vuela la cámara al nivel correcto.
- **Tiempo integrado**: la línea de tiempo inferior fija año y reproduce la
  evolución 2014–2026; el inspector muestra gráfica anual con huecos honestos
  (meses/año sin dato ≠ cero), barras mensuales del año y variación
  interanual **con comparable de meses** cuando el año es parcial.
- **Comparación**: desde corredor o estación se puede contraponer otra
  entidad del mismo tipo (serie punteada + valor del año).
- **Capas**: corredores, estaciones validadas, departamentos (los 35 MB de
  polígonos IGAC solo se descargan al activar la capa o elegir departamento)
  e intensidad del relieve.
- **Cobertura honesta en el mapa**: solo las 123 estaciones con referencia
  geográfica validada tienen marcador; las 40 pendientes existen en KPIs,
  listas, rankings y buscador, y el inspector lo declara.

## 4. Reglas de integridad preservadas (verificables en el código)

- Excel OETR acumulado como fuente: se suman **meses** de los agregados
  mensuales publicados, nunca cortes acumulados.
- 2026 parcial (ene–sep): chip «Año parcial», nunca anualizado; la variación
  2026 se calcula contra los mismos meses de 2025.
- TPDM = promedio de (tráfico_total ÷ días del mes) en meses con dato.
- Cero ≠ sin dato ≠ no disponible: huecos en gráfica/barras y textos «Sin dato».
- Departamento de una estación: solo referencia geográfica ANI validada
  (`VALIDADA_ID_NOMBRE`); sin ella no hay atribución territorial.
- Estación↔corredor: el «proyecto reportado» de la capa geográfica ANI actual
  (las 123 estaciones validadas coinciden con un proyecto mensual tras
  normalizar nombre). Se etiqueta como referencia actual; la relación
  contractual histórica del catálogo permanece
  `PENDIENTE_VALIDACION_TEMPORAL` y así se declara en la interfaz.
- Corredor SIG: la línea del mapa se asocia al proyecto estadístico por nombre
  normalizado (37 de 60 proyectos mensuales tienen trazo coincidente); los
  demás se exploran por sus estaciones asociadas o sin vuelo dedicado, sin
  geometrías inventadas.

## 5. Implementado vs. pendiente/demostrativo (sin adornos)

**Implementado y probado con datos reales**

- Globo continuo con las cinco escalas navegables, buscador, línea de tiempo,
  inspector con KPIs/gráfica/barras/comparación, capas, fuentes, Observatorio
  sincronizado y panel OETR de sesión.
- Validación headless (Chromium + swiftshader, build de producción): carga en
  nivel país con KPI nacional 2026 correcto (tráfico 230.844.452), descenso a
  estación pendiente de georreferenciación (EL ESCOBAL: serie histórica visible
  hasta 2020-07 y «Sin dato» en 2026, sin excluirla), descenso a corredor,
  cambio de año por línea de tiempo, popovers de capas/fuentes, y apertura de
  Observatorio y Actualizar OETR. **0 errores de consola/página** en la
  validación de la nueva interfaz (la nueva vista ya no solicita la capa de
  terreno inexistente).

**No implementado (requiere fuentes que hoy no están en el repo)**

- Dimensión ambiental/BioANI, infraestructura portuaria y aeroportuaria y
  conectividad multimodal: no hay capas ni series publicadas en el repositorio;
  no se simuló ninguna.
- Terreno 3D real: no existe proveedor de terreno en el repo (`terreno/`
  ausente); el relieve es imagen satelital diamante atenuada sobre el
  elipsoide, sin elevación altimétrica.
- Unidades funcionales como entidades navegables: la capa SIG oficial de UF
  no está publicada en el repo; el nivel «corredor» usa el proyecto estadístico
  mensual y el trazo SIG de concesiones disponible.

**Pendientes de optimización (conocidos, no bloqueantes)**

- `ConcesionesCarreteras.min.geojson` pesa 22,5 MB: su carga es asíncrona y no
  bloquea la primera pintura, pero una simplificación geométrica validada
  reduciría el primer render interactivo con líneas.
- La validación visual headless usó render por software; falta confirmación
  con GPU real (evidencia: capturas en la entrega de la ronda).

## 6. Ruta de despliegue en Microsoft Fabric

1. `npm ci && npm run build` → artefacto estático en `dist/`.
2. Publicar `dist/` como app en el entorno privado ANI de Fabric (iframe).
   Sin claves ni servicios de pago: Cesium se sirve desde el propio build
   (`vite-plugin-cesium`), las teselas de relieve y todos los datos viajan en
   el paquete con rutas relativas (`BASE_URL`), y las fuentes tipográficas son
   del sistema.
3. La app es **solo lectura** sobre los archivos publicados. La actualización
   mensual sigue el flujo institucional ya probado: panel en sesión →
   paquete descargable → verificación → CLI `aplicar` (transaccional, con
   respaldo) → versionado en Git → republicación de la app. Nada se publica
   automáticamente desde el navegador.
4. Confirmar en el tenant real: política de iframe/orígenes y permisos de
   lectura de los archivos servidos. El panel de sesión requiere contexto
   seguro (HTTPS) para SHA-256; sin él se bloquea y debe usarse el CLI.

## 7. Validación ejecutada en esta ronda

- `npm run build` OK; `npm run lint` (oxlint) 0/0.
- Motor OETR intacto: `python -m unittest discover -s tools/oetr` → **15 OK**;
  `npm run test:oetr:ts` y `test:oetr:ts:real` → equivalencia OK (173.806
  idénticos; Sep-2026 tráfico 22.145.298 / recaudo 500.083.307.200 COP).
- Recorrido headless completo de la nueva experiencia (arriba) con capturas de
  nivel país, estación, corredor, capas, fuentes, Observatorio y panel OETR.
