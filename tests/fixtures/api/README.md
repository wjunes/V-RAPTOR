# Muestras de las APIs de los equipos (fase 15, bloque 15.9)

**Muestras sintéticas, no capturadas de un equipo real.** No hay equipos reales disponibles (N-D8 de la especificación de la fase 15). Cada archivo lleva el campo `_muestra` con esa aclaración, que los adaptadores ignoran.

| Carpeta | Qué es | Cómo se armó |
| --- | --- | --- |
| `junos/` | Respuestas de la API REST de Junos (`GET /rpc/<rpc>` con `Accept: application/json`), un archivo por RPC | A mano, con la forma del JSON de Junos (`{ "etiqueta": [{ "data": "valor" }] }`) y los nombres de las etiquetas XML de cada RPC según la documentación de Juniper. Las direcciones son privadas, las MAC son administradas localmente (`02:…`) y el número de serie es `SINTETICO0001` |
| `fortios/` | Respuestas de la API REST de FortiOS (`GET /api/v2/…?vdom=root`), un archivo por ruta | A mano, con la envoltura de FortiOS (`status`, `version`, `serial`, `results`) y los campos de las guías de Fortinet y de bibliotecas de terceros (la referencia oficial pide cuenta de desarrollador). Direcciones privadas, MAC administradas localmente, número de serie `FGTSINTETICO001`, versión `v7.4.3`. Hay una interfaz de otro VDOM (`port5`) que la lectura debe dejar afuera |

Las usan las pruebas unitarias de los adaptadores (`tests/unit/junos-api.test.js` y `tests/unit/fortios-api.test.js`) y el servidor HTTPS de prueba en la integración (`tests/integration/api-run.test.js`). Cuando haya un equipo real, sus respuestas se comparan con estas y las diferencias se anotan en la matriz de compatibilidad (`docs/compatibilidad.md`).
