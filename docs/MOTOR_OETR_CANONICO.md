# Motor OETR — especificación canónica

Define la única lógica de conciliación y promoción válida. La implementación
canónica es el CLI Python (`tools/oetr/oetr_motor.py`). El módulo del navegador
(`src/atlas/oetrReconciliation.ts`) es una **réplica para vista previa** que debe
coincidir con el canónico en el fixture dorado compartido
(`tools/oetr/fixtures/`, verificado por `test_oetr_motor.py` y
`test_equivalencia_ts.mjs`); no es una segunda vía de publicación.

## 1. Entrada y normalización

- Formatos: Excel con hoja de detalle (y encabezado opcional) o CSV de detalle,
  con estas columnas de negocio mínimas: `IdReporte, IdPeaje, IdCategoriaTarifa,
  FechaDesde, FechaHasta, TraficoTotal, RecaudoTotal`.
- Números: se normalizan como decimal exacto (enteros si son integrales; si no,
  punto decimal sin ceros finales innecesarios). Acepta separadores de miles
  cuando vienen ambos `,` y `.`.
- Fechas: `YYYY-MM-DD` (o serial de Excel / `DD/MM/YYYY` en la recepción);
  el consolidado siempre guarda `YYYY-MM-DD`.
- `Periodo` se deriva como el mes calendario de `FechaHasta`. Si el periodo
  declarado difiere, se avisa; manda el derivado.
- Fila inválida (llave requerida vacía, `FechaHasta < FechaDesde`, algún valor
  negativo o no numérico): **inconsistente**. No concilia, no se incorpora y
  bloquea la aplicación/preparación hasta corregir la fuente.
- Avisos de cuadre por fila (`TraficoTotal`/`RecaudoTotal` frente a componentes):
  no bloquean; se registran como advertencia.

## 2. Identidad y clasificación (multiconjunto)

Firma de fila: valores de negocio unidos por U+001F, **excluidos**
`FilaExcelOrigen` (posición en el archivo de esa entrega), `Periodo` (derivado)
y `FechaCorte` (fecha del paquete). Cambiar esos tres campos no crea un registro
distinto ni una modificación.

Orden de clasificación sobre el informe recibido:

1. **Idénticos**: coincidencia exacta de firma, contada como multiconjunto
   (absorbe filas partidas legítimas de un mismo reporte).
2. **Modificados**: emparejamiento por llave inequívoca, en este orden:
   - K1 `(IdReporte, IdPeaje, IdCategoriaTarifa, FechaDesde, Tarifa)` con
     subemparejamiento por `FechaHasta` dentro del grupo si los tamaños coinciden;
   - K2 `(IdPeaje, IdCategoriaTarifa, FechaDesde, FechaHasta, Tarifa)`;
   - K3 `(IdPeaje, IdCategoriaTarifa, FechaDesde, Tarifa)`;
   - K4 `(IdPeaje, IdCategoriaTarifa, FechaDesde, FechaHasta)`.
   Se registran los campos que cambian (antes/después), incluido `FechaHasta`.
3. **Ambiguos**: lo que no tuvo correspondencia inequívoca. Quedan registrados
   para revisión con motivo y número de candidatas históricas; **no se fusionan,
   no se incorporan al detalle y no bloquean el resto** de la actualización.
4. **Nuevos**: el resto del informe (incluidos nuevos `IdReporte`).
5. **Ausentes**: filas del consolidado sin correspondencia en el informe.
   **Se conservan siempre** en el histórico; nunca se eliminan.

Resultados deterministas: las listas se ordenan por
`(Periodo, IdPeaje, IdReporte, IdCategoriaTarifa, FechaDesde)`.

## 3. Compuertas y casos límite

- **Errores bloqueantes**: cualquier inconsistente, o informe vacío.
- **Corte anterior**: si el `Periodo` máximo del informe es menor que el del
  consolidado, la aplicación exige confirmación explícita
  (`--confirmar-corte-anterior` en CLI; casilla equivalente en el panel).
  Los periodos posteriores del consolidado se conservan vía ausentes.
- **Mismo periodo, distinto contenido**: permitido. La versión es
  `<periodo>-<sha8>`; contenido distinto produce SHA distinto y por tanto
  versión distinta, conciliada contra el consolidado vigente. Se registra como
  entrada propia del libro.
- **Reaplicación del mismo archivo**: si el SHA-256 ya está como `APLICADO` en
  el libro, o la versión ya existe en el libro/carpeta, la operación se rechaza
  sin tocar archivos. El reproceso (nueva recepción del mismo consolidado como
  archivo CSV distinto, p. ej.) produce todo idéntico y tampoco duplica filas.
- **Libro sin duplicados**: `verificar`/`verificar_libro` falla si hay
  `VersionInforme` repetido o el mismo SHA aplicado dos veces.

## 4. Aplicación institucional (CLI `aplicar`) — transaccional

1. Compuertas del §3 + chequeo de duplicados (libro y carpeta).
2. Se prepara todo en `oetr/.staging/<versión>/`: detalle resultante, los
   agregados, manifiesto, estado, libro completo (copia + una sola línea nueva)
   y la evidencia de conciliación. Se verifica que el detalle staged regenera
   exactamente los agregados staged.
3. Se crea `versiones/<versión>/` con la evidencia y `respaldo/` = copia de los
   ocho archivos publicados actuales (`ARCHIVOS_PUBLICADOS`) con sus SHA-256.
4. Promoción con `os.replace` por archivo en este orden: agregados, manifiesto,
   detalle, libro y **estado actual al final**. El original recibido se copia a
   `recibidos/` si se pidió conservarlo (no sobrescribe evidencia distinta).
5. Verificación posterior sobre lo publicado (agregados y libro). Si cualquier
   paso falla —incluida una escritura— se **revierte** desde `respaldo/`
   (o se retira el archivo recién creado), se elimina la carpeta de versión y
   el staging, y **el libro no registra la versión**: los archivos publicados
   quedan byte a byte como estaban y el intento puede reintentarse.
6. Éxito: queda carpeta de versión con respaldo, evidencia (resumen en estado
   `APLICADO`), detalle y agregados promovidos, y una sola entrada en el libro.

La promoción multiarchivo no es atómica frente a un corte de energía a mitad de
los `os.replace` entre archivos; la reversión cubre los fallos del proceso y,
ante un corte externo, `versiones/<versión>/respaldo/` permite restaurar los
ocho archivos a mano. El estado (último en promoverse) actúa como marcador de
versión completa: `verificar` contrasta manifiesto/estado/detalle.

## 5. Paquetes de promoción (`exportar` / panel del navegador)

`exportar` (CLI) y el panel de Fabric generan el mismo tipo de paquete **sin
publicar**: detalle propuesto, cuatro agregados, manifiesto, estado, libro
completo propuesto, resumen, evidencia (novedades, modificaciones, ausentes,
ambiguos, inconsistencias), respaldo del detalle anterior descargable,
`PROMOCION.md` de instrucciones y `paquete_manifest.json` con SHA-256 y tamaño
de cada archivo. `verificar-paquete` comprueba huellas, que el detalle regenera
sus agregados, que el libro no tiene duplicados y contiene la versión una sola
vez aplicada, y la consistencia manifiesto/estado/detalle.

Promocionar = paso explícito del operador (ver `ACTUALIZACION_MENSUAL_OETR.md`):
recomendado reaplicar con el CLI `aplicar` (vuelve a validar y conserva el
original), o copiar el paquete verificado tras respaldar lo publicado.
**Nunca es automático desde el navegador ni desde Fabric.**

## 6. Reconstrucción de versiones

`reconstruir --version <v> --salida <csv>` parte del detalle vigente y deshace,
en orden inverso, cada versión `APLICADO` posterior usando su evidencia
(novedades por multiconjunto; modificados emparejados por firma_despues).
Si falta evidencia de alguna versión posterior o una firma no está, falla con
error explícito: no produce una reconstrucción parcial en silencio.

## 7. Equivalencia verificada (alcance exacto)

- Fixture dorado compartido (casos: idéntico, corrección de `FechaHasta`,
  cambio de valores, fila partida ambigua, ausente conservado, nuevo
  `IdReporte`): el CLI y el módulo TS producen los mismos conteos y las mismas
  huellas SHA-256 de cada clase. Ejecutable con
  `python3 -m unittest discover -s tools/oetr` (clase `TestEquivalenciaFixture`)
  y `npm run test:oetr:ts`.
- Consolidado real: reprocesarlo como informe produce 173.806 idénticos y
  0 novedades en ambos motores (`npm run test:oetr:ts:real` y CLI `conciliar`).
- La equivalencia declarada se limita a estas pruebas ejecutables; cualquier
  cambio en una implementación debe repetirlas.
