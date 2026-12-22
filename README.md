# ATLAS INFINITO · ANI AVANZA

Plataforma geoespacial y analítica de la ANI para explorar la infraestructura de
transporte de Colombia: tráfico, recaudo, TPDM y evolución histórica OETR (2014–2026),
desde el panorama nacional hasta cada estación de peaje, en cinco escenas conectadas
sobre CesiumJS. Pensada para publicarse como app en Microsoft Fabric.

## Escenas

1. **Colombia** — panorama nacional, corredores y estaciones, selector de año y de métrica, reproducción temporal.
2. **Departamento** — polígonos IGAC con resaltado del seleccionado (atribución solo por cruce `IdPea`).
3. **Corredores viales** — trazado amarillo eléctrico `#FFD400`, estaciones y referencia de unidades funcionales.
4. **Estación de peaje** — serie histórica por estación, con años/meses sin información explícitos.
5. **Observatorio** — segmentadores combinables y rankings Top 10 (peajes, corredores, departamentos).

## Desarrollo

```bash
npm ci
npm run dev      # Vite (http://localhost:5173)
npm run build    # tsc + build de producción en dist/
npm run lint     # oxlint
```

Requisitos: Node 20+. Sin claves ni servicios pagos: todos los datos viajan en
`public/datos/` usando rutas relativas compatibles con iframe/Fabric.

## Actualización mensual OETR

Cada Excel mensual es acumulado (trae todo el histórico + el mes nuevo): la plataforma
incluye un **motor de conciliación** que identifica idénticos, nuevos, modificados,
ausentes conservados y ambiguos, con versionado, respaldo y reconstrucción histórica. La aplicación
institucional es el CLI Python (transaccional, con reversión); el panel del navegador solo prepara
la conciliación en sesión y paquetes de promoción descargables, sin publicar nada en Fabric.
Desde la app: panel **Actualizar OETR**. Por CLI:

```bash
pip install openpyxl
python3 tools/oetr/oetr_motor.py verificar
python3 tools/oetr/oetr_motor.py conciliar --informe "informe_mensual.xlsx"
python3 tools/oetr/oetr_motor.py aplicar   --informe "informe_mensual.xlsx"
python3 -m unittest discover -s tools/oetr -v
```

## Documentación

- `DATA_CONTRACT.md` — rutas, claves de cruce, reglas de integridad y formato del detalle.
- `docs/AUDITORIA_Y_EVOLUCION.md` — diagnóstico del repositorio y criterios de la evolución.
- `docs/ACTUALIZACION_MENSUAL_OETR.md` — guía operativa del motor mensual (web y CLI).
- `src/data_contract_atlas_infinito.md` — contrato mínimo original del prototipo.
