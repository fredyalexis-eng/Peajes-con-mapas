# ATLAS INFINITO · ANI AVANZA

Plataforma geoespacial de inteligencia territorial de la ANI sobre CesiumJS, pensada
para publicarse como app en Microsoft Fabric. La cartografía es protagonista: un único
globo a pantalla completa y un **descenso continuo de escala** —país → departamento →
corredor → estación de peaje— sin pantallas separadas, con vuelos de cámara, buscador
de comando (Ctrl+K), línea de tiempo permanente (2014–2026) e inspector contextual con
tráfico, recaudo, TPDM y relaciones reales del catálogo publicado.

## Exploración

- **Ruta territorial** (breadcrumb superior): asciende/descende entre niveles; clic en el mapa sobre estaciones, corredores y departamentos.
- **Ctrl+K**: busca departamentos, corredores y las 163 estaciones del catálogo (incluidas las sin georreferenciar).
- **Inspector**: KPIs del año, variación comparable (mismos meses si el año es parcial), gráfica 2014–2026, barras mensuales y comparación entre entidades.
- **Capas**: corredores SIG ANI, estaciones validadas, departamentos IGAC (carga diferida) e intensidad del relieve esmeralda.
- **Observatorio**: modo superpuesto sincronizado con la exploración (rankings y series por estación/corredor/departamento).
- **Fuentes**: último informe, libro de versiones y reglas de lectura.

Diseño, arquitectura y ruta de despliegue: `docs/REDISENO_ATLAS_NUEVA_GENERACION.md`.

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
