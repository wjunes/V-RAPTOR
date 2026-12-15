# Muestras de las APIs de los equipos (fase 15, bloque 15.9)

**Muestras sintéticas, no capturadas de un equipo real.** No hay equipos reales disponibles (N-D8 de la especificación de la fase 15). Cada archivo lleva el campo `_muestra` con esa aclaración, que los adaptadores ignoran.

| Carpeta | Qué es | Cómo se armó |
| --- | --- | --- |
| `junos/` | Respuestas de la API REST de Junos (`GET /rpc/<rpc>` con `Accept: application/json`), un archivo por RPC | A mano, con la forma del JSON de Junos (`{ "etiqueta": [{ "data": "valor" }] }`) y los nombres de las etiquetas XML de cada RPC según la documentación de Juniper. Las direcciones son privadas, las MAC son administradas localmente (`02:…`) y el número de serie es `SINTETICO0001` |

Las usan las pruebas unitarias del adaptador (`tests/unit/junos-api.test.js`) y el servidor HTTPS de prueba en la integración (`tests/integration/api-run.test.js`). Cuando haya un equipo real, sus respuestas se comparan con estas y las diferencias se anotan en la matriz de compatibilidad (`docs/compatibilidad.md`).
