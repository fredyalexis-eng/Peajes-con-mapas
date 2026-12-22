ATLAS ANI AVANZA · ESCENA 01 · CORRECCIÓN DE LAYOUT Y CAPAS

Cambios:
- Header con grid de tres zonas, min-width:0 y navegación nowrap; en anchos intermedios pasa a dos filas para evitar colisiones.
- Se elimina el subtítulo duplicado “ATLAS ANI AVANZA · COLOMBIA” bajo la marca institucional; el nombre de ANI queda en dos líneas compactas.
- Intensidad inicial del tratamiento esmeralda: 48%. El control conserva el rango 0–100%.
- Fondo de túnel limitado a 0.15 de opacidad y colocado detrás del mapa Cesium.
- Scrubber mantiene año y estado del corte visibles; atribución Cesium aumenta contraste y tamaño.

No se modificó la lógica de datos, las agregaciones, las fuentes ni el cálculo de TPDM/meses.

Validación disponible: transpilación sintáctica TSX sin diagnósticos e integridad del ZIP.
No se ejecutó npm run build ni prueba en navegador/Fabric porque este paquete no incluye package.json ni node_modules.
