ATLAS ANI AVANZA · Escena 01 Colombia · ajuste de composición

Archivos incluidos:
- src/App.tsx
- src/App.css
- public/assets/bg-tunel-ani.jpg

Cambios:
- Fondo de túnel contenido detrás del visor Cesium, con velo azul petróleo y sin animación.
- Tratamiento esmeralda más controlado; menor saturación en zonas de baja luminancia y preservación más fina de trazos saturados y elementos claros.
- Cabecera institucional textual ANI · Agencia Nacional de Infraestructura.
- Navegación de escenas conservada (Colombia, Concesión, Departamento, Peaje y Observatorio).
- Certificado DANE único en cabecera; abre el drawer Fuentes.
- Doble registradora integrada en el panel izquierdo, acentos ámbar/esmeralda y TPDM alineado.
- Etiqueta mensual calculada desde los meses que realmente aparecen en el detalle mensual OETR; no se fuerza un corte de 12 meses.
- Fuentes diferencia el conteo del corte activo de las referencias operativas e históricas.
- Rail derecho colapsable y créditos Cesium elevados para mantener su visibilidad.

Nota de activo visual: bg-tunel-ani.jpg es una textura técnica de túnel generada, no una fotografía documental ni un activo oficial ANI. Puede reemplazarse por una fotografía con licencia adecuada conservando la misma ruta.

Validación realizada: transpilación sintáctica TSX (0 diagnósticos) e integridad ZIP. No se ejecutó npm run build ni prueba en navegador/Fabric porque el paquete fuente disponible en esta sesión no contiene package.json ni node_modules.
