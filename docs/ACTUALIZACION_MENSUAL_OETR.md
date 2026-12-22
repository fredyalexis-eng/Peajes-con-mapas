# Actualización mensual OETR — guía operativa

Los informes mensuales de la OETR son **acumulados**: el de agosto vuelve a traer
el histórico hasta agosto; el de septiembre, hasta septiembre. Sumarlos duplicaría
todo. El motor **concilia** cada entrega contra el consolidado vigente y aplica
solo lo validado, conservando la evidencia de cada versión.

Hay dos caminos equivalentes (mismo algoritmo, mismos archivos de salida):

- **En la plataforma** (Microsoft Fabric): panel *Actualizar OETR* del menú lateral.
- **CLI Python**: `tools/oetr/oetr_motor.py` (útil para publicar versiones en el repo).

## 1. Qué se recibe y qué se conserva

Por cada informe se registra como mínimo: archivo original y su SHA-256, fecha de
recepción, periodo de corte (`Periodo` = mes de `FechaHasta`), versión
(`<periodo>-<sha8>`), conteos (recibidos, idénticos, nuevos, modificados,
ausentes conservados, ambiguos, inconsistentes), resultado de las validaciones y
fecha de aplicación. Todo queda en `public/datos/oetr/oetr_historico_versiones.csv`
(libro append-only) y en `public/datos/oetr/versiones/<versión>/` (respaldo,
novedades, modificaciones campo a campo, ausentes, ambiguos e inconsistencias).

## 2. Camino en la plataforma (Fabric)

1. **Actualizar OETR** (rail derecho) o botón en *Fuentes*. Se carga el detalle
   consolidado vigente (una sola vez, bajo demanda).
2. Seleccione el Excel acumulado del nuevo mes. El panel calcula su SHA-256 y la
   fecha de recepción. *Leer y validar estructura* detecta las hojas
   «DetalleReporte» y «EncabezadoReporte».
3. *Ejecutar conciliación*: clasifica cada fila del informe en idénticos, nuevos,
   modificados (con campo, valor anterior y nuevo), ausentes conservados,
   ambiguos (pendientes de revisión, fuera del consolidado) e inconsistentes,
   y muestra las 8 validaciones.
4. Revise las tablas y descargue los CSV de cada clase si necesita auditar fuera.
5. Marque la confirmación y pulse *Crear respaldo y aplicar*. Si hay errores
   bloqueantes (filas con llave inválida, fechas imposibles o valores negativos)
   el botón permanece deshabilitado: corrija la fuente, no el motor.
6. Descargue los archivos resultantes y publíquelos en `public/datos/oetr/`
   (detalle, cuatro agregados mensuales, estado actual y libro actualizado).
   En la sesión, mapas e indicadores ya reflejan la nueva versión.

Notas del entorno: el respaldo y el archivo original se guardan en IndexedDB
cuando el contexto lo permite; si Fabric lo bloquea, quedan en memoria de la
sesión y pueden descargarse. La página *Fuentes* y el *Observatorio* muestran
siempre el corte y la última versión aplicada.

## 3. Camino CLI (recomendado para versionar en Git)

Requiere Python 3.10+ y `pip install openpyxl`.

```bash
# Verificación de integridad del consolidado publicado (debe dar todo_identico=true)
python3 tools/oetr/oetr_motor.py verificar --oetr-dir public/datos/oetr

# Conciliación sin tocar nada (dry-run)
python3 tools/oetr/oetr_motor.py conciliar --informe "9. Resumen Mensual ....xlsx"

# Aplicar: respaldo + versión + detalle + agregados + manifiesto + estado + libro
python3 tools/oetr/oetr_motor.py aplicar --informe "9. Resumen Mensual ....xlsx"

# Reconstruir el detalle tal como estaba en una versión anterior
python3 tools/oetr/oetr_motor.py reconstruir --version 2026-09 --salida /tmp/detalle_2026-09.csv

# Pruebas del motor
python3 -m unittest discover -s tools/oetr -v
```

Acepta también un CSV de detalle con las mismas columnas (hoja «DetalleReporte»
exportada a CSV), útil cuando el Excel trae particularidades de formato.
Opciones: `--fecha-recepcion` (por defecto, ahora), `--no-conservar-original`,
`--confirmar-corte-anterior` (exigido si el corte del informe retrocede).

## 4. Reglas de conciliación (idénticas en CLI y navegador)

1. **Identidad exacta por multiconjunto**: las filas con igual contenido de
   negocio (sin `FilaExcelOrigen`, `Periodo` derivado ni `FechaCorte`) son
   idénticas. Esto absorbe las filas partidas legítimas de un mismo reporte.
2. **Modificados**: emparejamiento por llave inequívoca en niveles
   (con `IdReporte`+`Tarifa`, sin `IdReporte`, sin `Tarifa`), con subemparejamiento
   por `FechaHasta` en grupos; se registran los campos que cambian.
   Ejemplo real del antecedente julio→agosto 2026: correcciones de `FechaHasta`.
3. **Nuevos**: filas del informe sin correspondencia, incluidos los nuevos
   `IdReporte` del mes incorporado.
4. **Ausentes**: filas del consolidado que no vienen en el informe nuevo.
   **Se conservan**: nunca se eliminan automáticamente.
5. **Ambiguos**: grupos sin correspondencia única. Quedan pendientes de revisión
   con sus candidatas; no se fusionan ni se descartan ni bloquean lo demás.
6. **Inconsistentes**: llave faltante, fechas imposibles o valores negativos.
   Bloquean la aplicación hasta corregir la fuente.
7. **Idempotencia**: aplicar dos veces el mismo archivo deja el histórico intacto
   (la segunda pasada reporta todo idéntico). Reaplicar una versión ya aplicada
   por CLI se rechaza con la evidencia existente.
8. **Contraste de encabezado**: si el Excel trae «EncabezadoReporte» con totales
   identificables, se comparan contra la suma del detalle por `IdReporte`.

## 5. Publicación de una nueva versión

1. Ejecute `conciliar`, revise el resumen y las validaciones.
2. Ejecute `aplicar` (o el flujo web + descargas).
3. Verifique con `verificar` y con `npm run build`.
4. Confirme en Git: detalle, agregados, manifiesto, estado, libro y la carpeta
   `versiones/<versión>/`. El archivo original se copia a `oetr/recibidos/`
   (esa carpeta está en `.gitignore` por tamaño: consérvelo en el archivo
   institucional o fuércelo con `git add -f` si se decide versionarlo).
5. Reconstrucción histórica: `reconstruir --version <versión>` devuelve cualquier
   estado anterior del detalle desde el consolidado vigente y el libro.

## 6. Verificaciones ya ejecutadas sobre los datos reales (línea base 2026-09)

- `verificar`: los agregados regenerados desde el detalle reproducen los cuatro
  JSON mensuales **exactamente** (contenido y orden), 153 periodos.
- `conciliar` del propio detalle vigente: 173.806 idénticos, 0 nuevos,
  0 modificados, 0 ausentes, 0 ambiguos (idempotencia a escala real), en CLI y en navegador.
- `unittest` (5 pruebas): clasificación completa, bloqueo por inconsistentes,
  estructura inválida, aplicación + reaplicación idempotente, reconstrucción
  de versión y regeneración exacta sobre el consolidado real.
- Totales de control septiembre 2026 del manifiesto reproducidos por ambos motores:
  tráfico 22.145.298 y recaudo 500.083.307.200 COP en el periodo.
