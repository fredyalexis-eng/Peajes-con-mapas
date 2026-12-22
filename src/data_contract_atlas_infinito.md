# DATA_CONTRACT — Atlas Infinito (ANI / OETR)

## Propósito
Contrato mínimo para que cualquier prototipo web (HTML/JS o React) consuma los datos de Atlas Infinito sin inventar campos, mezclar universos ni alterar cortes temporales.

## Fuentes esperadas (rutas relativas)
- `datos/oetr/oetr_mensual_peaje.json`: serie mensual por estación (`id_peaje`, `peaje`, `periodo`, `trafico_total`, `recaudo_total`).
- `datos/catalogo_peajes_integrado.json`: catálogo de referencia (`peajes[].id_peaje`, `nombre_referencia_oetr`, `catalogo_anterior.codigo`).
- `datos/fuentes_ani/peajes_ani.geojson`: puntos oficiales ANI (`IdPea`, `Nombre`, `Departamento`, `Municipio`, `Proyecto`, `Longitud`, `Latitud`).
- `datos/ConcesionesCarreteras.geojson`: trazados viales (`COD_PR_IRE`, `NOMBRE`, `CCNARIO`, `ESTADO`, `GEN`, `SIGLA`).
- `datos/ConcesionesCarreterasPeajes.geojson`: estaciones SIG (`COD_PR_IRE`, `NOMBRE`).
- `datos/departamentos_colombia.geojson`: polígonos departamentales IGAC.
- `datos/estaciones_documentales.json`: conciliación documental opcional.

## Claves de cruce
- Estadístico ↔ Catálogo: `id_peaje` (entero).
- Estadístico ↔ Ubicación ANI: `id_peaje` ↔ `IdPea`.
- Vial ↔ Estaciones SIG: `COD_PR_IRE`.

## Reglas e invariantes obligatorias
1. **No imputar ni anualizar cortes parciales:** si un año (ej. 2026) está incompleto, marcarlo explícitamente como preliminar/parcial; no rellenar meses faltantes.
2. **TPDM:** calcularse desde detalle mensual disponible (promedio diario por mes con dato); si no hay detalle mensual, mostrar `No disponible`.
3. **Atribución departamental estricta:** los peajes sin cruce por `IdPea` permanecen en el alcance nacional/proyecto; no asignarles departamento.
4. **Coberturas distintas:** no presentar como equivalentes el inventario OETR histórico, la capa SIG ANI, el tablero operativo ni el radar histórico.
5. **Trazos dudosos:** conservar separados o en capa de revisión los trazos que requieran verificación (ej. metadatos de Transversal de las Américas).
6. **Resiliencia de carga:** si falta algún archivo o falla `fetch`, mostrar estado vacío/parcial claro sin romper el resto de la app.