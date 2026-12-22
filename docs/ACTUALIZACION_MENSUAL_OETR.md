# Actualización mensual OETR — guía operativa

Los informes mensuales de la OETR son **acumulados**: el de agosto vuelve a traer
el histórico hasta agosto; el de septiembre, hasta septiembre. Sumarlos duplicaría
todo. El motor **concilia** cada entrega contra el consolidado vigente y aplica
solo lo validado, conservando la evidencia de cada versión.

La lógica canónica única está especificada en `MOTOR_OETR_CANONICO.md`. Esta guía
describe únicamente los dos puntos de operación reales y lo que cada uno hace y
no hace:

| | CLI Python (`tools/oetr/oetr_motor.py`) | Panel en Fabric («Actualizar OETR») |
|---|---|---|
| Rol | **Vía institucional canónica de aplicación** sobre el sistema de archivos del repositorio | Vista previa y preparación de paquetes, solo en memoria de sesión |
| Escribe en `public/datos/oetr/` | Sí, con promoción transaccional y reversión (ver §2) | **No. Nunca** |
| Respaldo recuperable | Sí: `versiones/<versión>/respaldo/` con los 8 archivos publicados | Solo copia de trabajo en sesión, descargable dentro del paquete |
| Conserva el Excel original | Sí, en `oetr/recibidos/` (gitignoreado por tamaño; el libro guarda su SHA-256) | No: el operador archiva el original |
| Publicación en Fabric | Tras promover y publicar la app (paso del operador) | **No es automática en ningún caso** |

La app publicada en Microsoft Fabric (iframe) **solo lee** los archivos ya
promovidos. No existe escritura directa desde el navegador al área publicada:
cualquier afirmación en ese sentido sería incorrecta.

## 1. Qué se registra por informe aplicado

Archivo original y su SHA-256, fecha de recepción, periodo de corte, versión
(`<periodo>-<sha8>`), conteos (recibidos, idénticos, nuevos, modificados,
ausentes conservados, ambiguos e inconsistentes), resultado de las validaciones
y fecha de aplicación. La evidencia queda en
`public/datos/oetr/oetr_historico_versiones.csv` (libro append-only, sin
duplicados: verificado por `verificar`) y en
`public/datos/oetr/versiones/<versión>/` (respaldo, resumen, novedades,
modificaciones campo a campo, ausentes, ambiguos e inconsistencias).

## 2. Vía institucional (CLI): aplicar con promoción transaccional

Requiere Python 3.10+ y `pip install openpyxl` (o el venv del entorno). El CLI
corre donde está el sistema de archivos institucional (repositorio/estación del
operador); el resultado versionado en Git es lo que luego se publica en Fabric.

```bash
# Integridad del consolidado publicado: agregados + libro + manifiesto/estado
python3 tools/oetr/oetr_motor.py verificar --oetr-dir public/datos/oetr

# Conciliación sin tocar nada (dry-run)
python3 tools/oetr/oetr_motor.py conciliar --informe "9. Resumen Mensual ....xlsx"

# Aplicar: staging verificado → respaldo → promoción atómica por archivo →
# verificación posterior. Ante cualquier fallo revierte y no registra la versión.
python3 tools/oetr/oetr_motor.py aplicar --informe "9. Resumen Mensual ....xlsx"

# Exportar paquete de promoción SIN publicar (para revisión previa)
python3 tools/oetr/oetr_motor.py exportar --informe "9. Resumen Mensual ....xlsx" --salida /tmp/paquete-2026-10
python3 tools/oetr/oetr_motor.py verificar-paquete --paquete /tmp/paquete-2026-10

# Reconstruir el detalle tal como estaba en una versión anterior
python3 tools/oetr/oetr_motor.py reconstruir --version 2026-09 --salida /tmp/detalle_2026-09.csv

# Pruebas del motor (incl. rollback ante fallo de escritura y equivalencia)
python3 -m unittest discover -s tools/oetr -v
```

Acepta también un CSV de detalle con las mismas columnas (hoja «DetalleReporte»
exportada a CSV). Opciones: `--fecha-recepcion` (por defecto, ahora),
`--no-conservar-original`, `--confirmar-corte-anterior` (exigido si el corte del
informe retrocede frente al consolidado). `--simular-fallo-en-promocion N` existe
**solo para probar la reversión**: falla al promover el archivo N y el comando
debe salir con error dejando lo publicado intacto.

Comportamiento ante los casos límite (probado en `test_oetr_motor.py`):

- Reaplicar el mismo archivo: rechazado sin tocar nada si su SHA ya está
  `APLICADO` o su versión ya está en el libro (idempotencia, sin duplicados).
- Mismo periodo con contenido distinto: versión distinta (otro SHA-8),
  conciliada contra el consolidado vigente y registrada como entrada propia.
- Corte anterior al consolidado: exige `--confirmar-corte-anterior`; los
  periodos posteriores se conservan (ausentes nunca se eliminan).
- Fallo de escritura a mitad de la promoción: reversión completa desde
  `respaldo/`; no queda carpeta de versión ni entrada en el libro; se puede
  reintentar. (Un corte de energía entre reemplazos tampoco deja el estado
  marcado como aplicado: el estado se promueve último y `respaldo/` permite
  restaurar los ocho archivos manualmente.)

## 3. Vía navegador (Fabric): preparar paquete, nunca publicar

1. **Actualizar OETR** (rail derecho) o botón en *Fuentes*. El panel carga el
   detalle publicado vigente y el libro/manifiesto publicados.
2. Seleccione el Excel acumulado del nuevo mes. El panel calcula su SHA-256
   (requiere contexto seguro HTTPS; sin SHA-256 la preparación se bloquea y debe
   usarse el CLI). *Leer y validar estructura* detecta las hojas
   «DetalleReporte» y «EncabezadoReporte».
3. *Ejecutar conciliación*: vista previa **en memoria de sesión** contra el
   consolidado publicado — idénticos, nuevos, modificados (campo, antes,
   después), ausentes conservados, ambiguos pendientes de revisión e
   inconsistentes, con las 8 validaciones.
4. Revise tablas y descargue los CSV de revisión si lo necesita.
5. *Preparar paquete de promoción* (exige confirmación; se bloquea con errores
   bloqueantes, versión ya registrada —libro publicado o sesión— o falta de
   SHA-256): genera en memoria el paquete completo (detalle propuesto,
   agregados, manifiesto, estado, libro propuesto, resumen, evidencia, respaldo
   de la sesión y `PROMOCION.md`), cada archivo con su SHA-256 visible.

**Este panel no guarda nada entre sesiones ni escribe en Fabric.** Al cerrar la
sesión, la preparación se pierde salvo los archivos descargados. El Excel
original debe archivarlo el operador.

### Promoción controlada de un paquete preparado

1. Guarde todos los archivos del paquete en una sola carpeta.
2. Verifique: `python3 tools/oetr/oetr_motor.py verificar-paquete --paquete <carpeta>`
   debe terminar con `"ok": true`.
3. **Recomendado:** ejecute `aplicar --informe <Excel original>` en el
   repositorio: el CLI vuelve a conciliar (mismo resultado), crea el respaldo
   institucional, conserva el original en `recibidos/` y registra el libro.
4. Alternativa por copia: respalde los archivos publicados actuales, copie los
   del paquete a `public/datos/oetr/`, archive el Excel original, y vuelva a
   ejecutar `verificar` sobre lo publicado.
5. Versione en Git y publique la app en Fabric. La publicación **no es
   automática**: hasta ese paso, la app sigue mostrando la versión anterior.

## 4. Reglas de conciliación (resumen; detalle en la especificación canónica)

Identidad exacta por multiconjunto (absorbe filas partidas legítimas) →
modificados por llaves inequívocas K1–K4 (incluye correcciones de
`FechaHasta`) → ambiguos registrados sin fusionar ni incorporar → nuevos →
ausentes siempre conservados. Inconsistentes (llave inválida, fechas imposibles,
valores negativos) bloquean. Contraste opcional contra la hoja de encabezado.

## 5. Verificaciones ejecutadas sobre los datos reales (línea base 2026-09)

- `verificar`: los agregados regenerados desde el detalle reproducen los JSON
  vigentes exactamente; libro sin duplicados y manifiesto/estado consistentes.
- Reprocesar el consolidado vigente como informe: 173.806 idénticos, 0 nuevos,
  0 modificados, 0 ausentes, 0 ambiguos — en CLI y en navegador
  (`npm run test:oetr:ts:real`).
- `unittest` (15 pruebas): clasificación completa, bloqueo por inconsistente,
  estructura inválida, reaplicación sin duplicar libro/detalle, mismo periodo
  con distinto contenido, corte anterior con/sin confirmación, **fallo de
  promoción con reversión byte a byte y reintento**, reconstrucción hasta la
  versión base, exportación de paquete + verificación y detección de manipulación.
- Equivalencia CLI/navegador sobre el fixture dorado compartido:
  `npm run test:oetr:ts` (conteos y huellas SHA-256 de cada clase idénticos).
- Totales de control septiembre 2026 reproducidos por ambos motores: tráfico
  22.145.298 y recaudo 500.083.307.200 COP en el periodo.
