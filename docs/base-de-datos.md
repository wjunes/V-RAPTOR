# Base de datos local

> Esquema vigente: versión 10 (fase 15, bloque 15.9.2, 2026-12-15; versión objetivo 1.7.0). Versión 9: fase 15, bloque 15.9.1. Versión 8: fase 15, bloque 15.2 (1.6.0). Versión 7: fase 14 (1.5.0). Versión 6: fase 13 (1.4.0). Versión 5: fase 12, bloque 11 (1.3.0). Fuente: [src/persistence/migrations.js](../src/persistence/migrations.js).

- **Motor:** SQLite mediante `node:sqlite`, integrado en el Node de Electron.
- **Archivo:** `%APPDATA%\V-RAPTOR\v-raptor.db` (carpeta `userData` de Electron). Modo WAL y claves foráneas activadas.
- **Migraciones:** numeradas y aplicadas dentro de una transacción. Cada una se registra en `schema_version`. Una migración publicada no se modifica: los cambios se agregan como una migración nueva.
- **Reconstrucción de tablas** (`rebuildsTables`, v5): SQLite no permite cambiar un CHECK, así que la tabla se copia a una nueva con el CHECK ampliado, se borra la vieja y se renombra la nueva. Para que el borrado no se propague en cascada a las filas hijas, las claves foráneas se desactivan durante la migración (el procedimiento de la documentación de SQLite), y antes de confirmar se verifica `PRAGMA foreign_key_check`.
- **Base más nueva que la app:** si la versión de la base es mayor que la que conoce la aplicación, no se abre (`E_DB_UNAVAILABLE`), para no corromper datos.
- **Si la base no se puede abrir:** la aplicación sigue funcionando y las funciones que la necesitan informan el error.

## Consultas del historial

- **Listado:** por tabla, ordenado por `started_at` descendente, con filtro opcional por rango (`started_at >= desde` y `< hasta`, instantes UTC) y por `status`, y paginado (como máximo 500 por página). Usa los índices de `started_at`.
- **Borrado:** de registros puntuales por `id`, desde la vista Historial y con confirmación. No hay borrado masivo sin selección.
- **Exportación:** del más antiguo al más reciente.

## `schema_version`

| Columna | Tipo | Descripción |
| --- | --- | --- |
| `version` | INTEGER PK | Número de migración |
| `name` | TEXT | Nombre descriptivo |
| `applied_at` | TEXT | Fecha ISO 8601 (UTC) |

## `internet_tests` (v1)

Una fila por prueba de Internet, sea cual sea su resultado.

| Columna | Tipo | Descripción |
| --- | --- | --- |
| `id` | INTEGER PK | |
| `started_at` | TEXT | Inicio, ISO 8601 UTC. Tiene índice. |
| `duration_ms` | INTEGER | Duración total |
| `status` | TEXT | `completed`, `partial`, `failed`, `cancelled` o `timeout` |
| `error_code`, `error_message` | TEXT | Código estable y mensaje, si hubo error |
| `provider` | TEXT | `mlab-ndt7` |
| `server_machine`, `server_site`, `server_city`, `server_country` | TEXT | Servidor utilizado (si se llegó a contactar) |
| `download_mbps`, `upload_mbps` | REAL | Mbps (10^6 bit/s); `NULL` si no se midió |
| `latency_ms`, `jitter_ms` | REAL | Latencia en reposo (mediana) y jitter, en ms |
| `latency_samples` | INTEGER | Muestras de latencia válidas |
| `min_rtt_ms` | REAL | MinRTT de TCP según el servidor durante la descarga |
| `download_retrans_pct` | REAL | Retransmisiones TCP durante la descarga (%) |
| `packet_loss_pct` | REAL | Siempre `NULL` con NDT7 (no se mide) |
| `interface_name`, `interface_type` | TEXT | Interfaz activa según el sistema al momento de la prueba |
| `details_json` | TEXT | JSON: muestras de latencia y de throughput (`[ms, Mbps]`), valores de contraste (servidor/cliente), método de cálculo, errores por fase y advertencias |

**El límite diario cuenta las filas de las últimas 24 h con `server_machine` no nulo**, es decir, las pruebas que llegaron a usar un servidor de M-Lab.

**Datos personales:** no se guardan la IP pública, el SSID, la MAC ni el BSSID. La IP pública la registra M-Lab en su servidor, no V-RAPTOR.

## `lan_tests` (v2)

Una fila por prueba LAN con iperf3, sea cual sea su resultado.

| Columna | Tipo | Descripción |
| --- | --- | --- |
| `id` | INTEGER PK | |
| `started_at` | TEXT | Inicio, ISO 8601 UTC. Tiene índice. |
| `duration_ms` | INTEGER | Duración total |
| `status` | TEXT | `completed`, `failed`, `cancelled` o `timeout` |
| `error_code`, `error_message` | TEXT | Código estable y mensaje |
| `role` | TEXT | `client` o `server` |
| `remote_host`, `port` | TEXT, INTEGER | Otro equipo (IP usada) y puerto |
| `protocol` | TEXT | `tcp` o `udp` |
| `direction` | TEXT | Desde este equipo: `upload` (envía) o `download` (recibe) |
| `duration_s`, `streams`, `udp_target_mbps` | INTEGER, INTEGER, REAL | Parámetros de la prueba |
| `sent_mbps`, `received_mbps` | REAL | Según el emisor y según el receptor |
| `retransmits` | INTEGER | Retransmisiones TCP del emisor |
| `jitter_ms`, `lost_percent` | REAL | Solo UDP |
| `interface_name`, `interface_type`, `link_speed_mbps` | TEXT, TEXT, REAL | Adaptador en la subred del otro equipo (`NULL` si no hay o es loopback) |
| `iperf_version` | TEXT | Versión de iperf3 utilizada |
| `details_json` | TEXT | Extremos, bytes, CPU, intervalos (`[ms, Mbps]`), interpretación y nombre original si se usó un nombre de equipo |

## `diagnostics` (v3)

Una fila por diagnóstico.

| Columna | Tipo | Descripción |
| --- | --- | --- |
| `id` | INTEGER PK | |
| `started_at` | TEXT | Inicio, ISO 8601 UTC. Tiene índice. |
| `duration_ms` | INTEGER | Duración |
| `tool` | TEXT | `ping`, `traceroute`, `dns`, `tcp`, `http` o `guided` |
| `target` | TEXT | Destino tal como lo indicó el usuario |
| `status` | TEXT | `completed` (la herramienta se ejecutó), `failed`, `cancelled` o `timeout` |
| `outcome` | TEXT | Interpretación: `ok`, `warn` o `fail` |
| `summary` | TEXT | Primera observación de la interpretación |
| `error_code`, `error_message` | TEXT | Si la prueba no pudo ejecutarse |
| `details_json` | TEXT | Parámetros y resultado completo (ecos, saltos, registros, tiempos, pasos) |

## Topología y segmentación (v4, fase 12)

Esquema del módulo de topología. Los valores permitidos de cada columna con `CHECK` están en [src/core/topology-model.js](../src/core/topology-model.js); una prueba verifica que coincidan con el esquema.

**Origen de los datos.** Cada dato tiene un origen y no se mezclan:

| Origen | Dónde |
| --- | --- |
| Observado | `observations` (inmutable) y los campos observados de `devices` (IP, MAC, nombre, fechas) |
| Inferido | `inferred_*` en `devices`, con su certeza; `device_evidence`; enlaces con `origin = 'inferred'` |
| Usuario | `user_*` en `devices`; `segments` y `links` con `origin = 'user'`; VLAN con `vlan_origin = 'user'` |
| Propuesto | `proposal_versions` (inmutable). Una simulación nunca escribe en las tablas de lo observado. |

**Inmutabilidad.** Tres disparadores rechazan modificaciones:
- `observations`;
- el contenido de `proposal_versions`: cada cambio crea una versión nueva;
- `activity_log`.

Sí se permiten los borrados en cascada y que una referencia quede en `NULL` al borrar lo referido.

**Borrado.**
- Borrar una red elimina todo lo suyo: corridas, observaciones, segmentos, equipos, evidencias, enlaces, propuestas, versiones, hallazgos, planes y, desde v6, la línea base, los eventos y las programaciones.
- El registro de actividad se conserva, con `network_id` en `NULL`.
- Borrar una corrida elimina sus observaciones y evidencias. Los equipos y las versiones de propuesta que la referencian quedan sin referencia.

| Tabla | Contenido | Claves y restricciones principales |
| --- | --- | --- |
| `networks` | Red o sitio registrado: nombre, cliente, ubicación, notas | Nombre único, sin distinguir mayúsculas |
| `discovery_runs` | Corrida de relevamiento (`kind = 'discovery'`), de verificación de aislamiento (`'isolation'`) de consulta SNMP (`'snmp'`, v5) o de consulta por API (`'api'`, v9): alcance (`scope_json`), cantidad de direcciones, métodos, estado, duración, **autorización** (`authorized_by` obligatorio, `authorization_note`) | → `networks` en cascada |
| `observations` | Observación cruda: fecha, método (`interface`, `route`, `neighbor`, `icmp`, `tcp`, `dns`; `snmp` desde v5; `api` desde v8), IP, MAC, nombre, datos. Desde la fase 15, una lectura SNMP guarda además el adaptador que la interpretó (`data.adapter`) y, desde 15.3, los escalares que el equipo respondió como inexistentes (`data.scalarExceptions`), ENTITY-MIB (`data.entities`, sin puertos ni sensores) y la configuración de LLDP por puerto (`data.lldp.portConfig`). Desde 15.4: MTU, dúplex y contadores de cada interfaz (`data.interfaces[].mtu`, `.duplex`, `.counters`, con los contadores como texto decimal), la pila de interfaces (`data.ifStack`), las VLAN activas con sus puertos (`data.vlanCurrent`) y las rutas (`data.routes`) | → `discovery_runs` en cascada. **Inmutable.** Índices por corrida y por IP |
| `segments` | Segmento de la red actual: CIDR, familia, gateway, VLAN (1–4094) con su origen, perfil, notas. En 1.2.0 guarda solo datos del usuario: `origin = 'observed'` son el nombre, la VLAN y las notas de un segmento observado (la subred y el gateway salen de los relevamientos, `gateway` queda vacío); `origin = 'user'`, un segmento declarado por el usuario | Único por red y CIDR. Una VLAN siempre lleva su origen. Una subred no implica una VLAN |
| `devices` | Inventario consolidado por red. `identity` = `mac:<mac>` o `ip:<ip>` (sin MAC confiable). Campos observados, inferidos (`inferred_type`, `inferred_os`, cada uno con su certeza) y del usuario (`user_name`, `user_type`, `user_criticality`, `user_notes`). `mac_random` marca las MAC administradas localmente. `last_run_id` es la corrida de la que salen los datos observados e inferidos: una corrida que no completó la etapa TCP solo actualiza la presencia (`last_seen_at`, MAC, nombre) de un equipo cuya corrida de origen sí la completó, salvo que haya cambiado de IP | Único por red e identidad. Un valor inferido siempre lleva su certeza |
| `device_evidence` | Evidencia de una clasificación: tipo, detalle, qué respalda y con qué certeza | → `devices` y `discovery_runs` en cascada |
| `links` | Enlace entre dos equipos: tipo (`physical`, `logical`, `inferred`, `unknown`), origen, puertos | Solo los que no se pueden recalcular: declarados por el usuario u observados (SNMP, 1.3.0). La pertenencia de un equipo a una subred se calcula, no se guarda. Un equipo no se enlaza consigo mismo |
| `segment_profiles` | Perfiles de segmento: clave, nombre, descripción, valores por defecto (`defaults_json`), si es de fábrica | Clave en minúsculas, dígitos y guiones. Los de fábrica se cargan desde el código |
| `proposals` | Propuesta de segmentación: nombre, descripción, versión aceptada, archivado | → `networks` en cascada |
| `proposal_versions` | Versión numerada: documento (segmentos, VLAN, asignaciones, reglas), resultado de la validación, corrida en la que se basó | Única por propuesta y número. **Inmutable** |
| `findings` | Hallazgo de la red actual (`scope = 'current'`) o de una versión de propuesta (`'proposal'`): regla, huella, título, descripción, evidencia, severidad, certeza, impacto, recomendación, limitaciones, estado (`open`, `accepted`, `resolved`, `false-positive`) | Un hallazgo actual es único por red y huella; uno de propuesta, por versión y huella. Así, al repetir el análisis se conserva el estado que asignó el usuario |
| `plans` | Plan de implementación generado de una versión de propuesta: fecha, versión de la app, título y documento completo (`document_json`) | → `proposal_versions` en cascada. Cada generación es una fila nueva; no se modifican |
| `activity_log` | Actividad relevante: redes creadas o modificadas, corridas autorizadas y terminadas, versiones, aceptaciones, planes, exportaciones y, desde v5, credenciales SNMP creadas, cambiadas y borradas (`credential-*`, sin el secreto) y, desde v8, credenciales de API (`api-credential-*`, sin el secreto) y huellas TLS aceptadas o cambiadas (`tls-pin-*`) | **Inmutable**. Índice por fecha |
| `snmp_credentials` (v5) | Credencial SNMP de una red: nombre, versión (`2c` o `3`), usuario, nivel, protocolos de autenticación y privacidad, y `secret_blob`: los secretos (comunidad o claves) **cifrados por `safeStorage`** | → `networks` en cascada. Nombre único por red, sin distinguir mayúsculas. CHECK de coherencia: v2c sin usuario, nivel ni protocolos; v3 con usuario y nivel; autenticación si y solo si el nivel no es `noAuthNoPriv`; privacidad si y solo si es `authPriv`. Ninguna columna guarda un secreto en claro |
| `baseline_devices` (v6) | Línea base de una red: identidad aprobada (`mac:…` o `ip:…`), fecha y nota | Única por red e identidad. → `networks` en cascada |
| `monitor_events` (v6) | Evento de monitoreo: un cambio a revisar entre dos relevamientos (tipo, identidad, huella, certeza, detalle) y el estado que le da el usuario (`new`, `reviewed`, `expected`) con su nota | Huella única por red. → `networks` en cascada; los relevamientos, `NULL` al borrarlos |
| `wifi_scans` (v7) | Escaneo Wi-Fi: red (opcional), punto de medición, fuente (`wlanapi`, `netsh`, `nmcli`), si fue un escaneo nuevo, estado (`completed`, `failed`, `cancelled`, `timeout`), mensaje del sistema, interfaces, errores, cantidad de BSSID, inicio y duración | → `networks`, `NULL` al borrar la red. Índices por red y por fecha |
| `wifi_bss` (v7) | Un BSSID visto en un escaneo: SSID (o oculto), BSSID, RSSI en dBm, señal en %, frecuencia, banda, canal, ancho y canal central, seguridad (protocolo, autenticación, cifrados), estándar, estaciones y uso del canal, y si este equipo estaba conectado. Los IE en crudo no se guardan | **Inmutable**. → `wifi_scans` en cascada |
| `network_ssids` (v7) | SSID propios de una red, con la marca de invitados y una nota | Único por red y SSID (distingue mayúsculas, como el SSID). → `networks` en cascada |
| `wifi_bssid_approvals` (v7) | BSSID aprobados de una red (para la regla de BSSID desconocido con un SSID propio) | Único por red y BSSID. → `networks` en cascada |
| `api_credentials` (v8) | Credencial de API de solo lectura de una red (se carga desde el bloque 15.8.2; las consultas, desde 15.9): nombre, adaptador (`juniper`, `fortinet`, …), tipo (`token` o `basic`), usuario (solo con `basic`), puerto, VDOM (v10, solo `fortinet`; nulo es `root`) y `secret_blob`: el token o la contraseña **cifrados por `safeStorage`** | → `networks` en cascada. Nombre único por red, sin distinguir mayúsculas. Ninguna columna guarda un secreto en claro |
| `tls_pins` (v8) | Huella SHA-256 del certificado de un equipo, aceptada por el usuario (N-D5, desde 15.8.2): IP, puerto, huella, nota y fecha. Aceptarla registra `tls-pin-accepted`; reemplazarla, `tls-pin-changed` con la anterior | Una por red, IP y puerto. Huella de 64 caracteres hexadecimales en minúsculas. → `networks` en cascada |
| `intel_discrepancies` (v8) | Estado que el usuario da a una discrepancia entre fuentes (`open`, `reviewed`, `expected`, `false-positive`) con una nota (desde 15.6: `topo:setDiscrepancyStatus`, solo para una discrepancia que existe en los datos actuales). La discrepancia misma se recalcula al leer | Huella única por red. → `networks` en cascada |
| `client_reports` (v7) | Informe para el cliente: un borrador por red (opciones y conclusiones) y los informes generados (opciones, formato y SHA-256 del archivo, sin copia) | Un solo borrador por red; un informe generado es **inmutable**. → `networks` en cascada |
| `monitor_schedules` (v6) | Programación de relevamientos (se usa desde 13.4): alcance, métodos, intervalo (60 minutos o más), vigencia, autorización, MAC del gateway esperada, estado (`active`, `paused`, `expired`) y próxima corrida | → `networks` en cascada; `discovery_runs.schedule_id` queda en `NULL` al borrarla |

**Perfiles y propuestas (bloque 6).** Los 10 perfiles de fábrica se cargan la primera vez que se piden (`INSERT OR IGNORE`, sin pisar los editados); `defaults_json` guarda confianza, prefijo, VLAN, aislamiento entre clientes, registro de accesos, acceso a Internet y tipos de equipo. En `proposal_versions`, `document_json` es el documento completo de la propuesta (esquema versionado, `schemaVersion: 1`: segmentos, equipos asignados, reglas y notas), `validation_json` el resultado de validarlo al guardar, y `based_on_run_id` el último relevamiento de la red en ese momento. Crear una versión anota `proposal-version-created` en `activity_log`. `accepted_version` es la versión aceptada después de simularla (bloque 8): solo se marca si la simulación de esa versión no tiene errores y el usuario reconoció los avisos. Aceptar anota `proposal-accepted` en `activity_log` con la versión y un resumen (avisos, equipos que cambian de segmento o de dirección, sin asignar); retirar la aceptación deja `accepted_version` vacío y anota la misma acción con `version: null` y `withdrawn` (la versión retirada). La simulación no se guarda: se recalcula con el inventario del momento.

**Hallazgos y verificaciones (bloque 7).** `findings.evidence_json` guarda `{ items, refs }` (evidencias en texto y referencias a segmentos, equipos, reglas o la corrida). Cada análisis actualiza los hallazgos detectados por huella y conserva `status` y `status_note`; los que ya no se detectan no se borran ni se muestran. Una verificación de aislamiento es una fila de `discovery_runs` con `kind = 'isolation'`: `scope_json` con los destinos y puertos, `details_json` con el origen (nombre y confianza que indicó el usuario, subred y gateway de este equipo) y el resultado de cada ping y conexión. No tiene observaciones ni cambia el inventario, y no cuenta como "último relevamiento".

**Planes y exportaciones (bloque 9).** Un plan se genera solo desde la versión aceptada de una propuesta, después de volver a simularla. `plans.document_json` es el documento completo (esquema versionado, `schemaVersion: 1`, `kind: 'plan'`): lo que se ve en la app y se exporta sale de ahí. Guardarlo anota `plan-generated` en `activity_log` con `planId`, `proposalId` y `version`, en la misma transacción. Cada exportación de topología anota `export` con `what` (`map`, `plan`, `architecture` o el tipo de tabla), `format`, si fue anonimizada (`anonymized`) y, según el caso, el plan o la versión de propuesta. La ruta del archivo no se guarda.

**Monitoreo (fase 13, v6).** `discovery_runs` suma `schedule_id` (nulo en los relevamientos manuales). Los cambios entre relevamientos no se guardan: se calculan desde `observations`. `monitor_events` guarda solo los que hay que revisar, para conservar su estado: un evento con una huella conocida mantiene el estado y la nota. `activity_log` se reconstruye (como en v5) para las acciones `baseline-approved`, `baseline-removed`, `schedule-created`, `schedule-updated`, `schedule-deleted` y `run-skipped`. Sin retención automática (M-D7): el tamaño de un relevamiento de muestra es de unos 4 KB con 7 equipos; se revisa en la aceptación.

**Wi-Fi e informe para el cliente (fase 14, v7).** Todo escaneo se guarda, también el fallido o cancelado, con su motivo; uno fallido no tiene filas en `wifi_bss` (no se guarda una lista vacía como si no hubiera redes). Borrar un escaneo borra lo visto en él; borrar la red deja sus escaneos sin red. `activity_log` se reconstruye (como en v5 y v6) para las acciones `wifi-scan-finished`, `wifi-scan-deleted`, `ssid-added`, `ssid-updated`, `ssid-removed`, `bssid-approved`, `bssid-removed` y `report-generated`; los detalles no incluyen SSID ni BSSID. Sin retención automática.

**Credenciales SNMP (bloque 11, v5).** `secret_blob` es el resultado de `safeStorage.encryptString` sobre un JSON con los secretos (`{ community }` o `{ authKey, privKey }`). En Windows lo cifra DPAPI con la cuenta del usuario: una base copiada a otro usuario o equipo no se puede descifrar, y la app pide escribir el secreto de nuevo. En Linux lo cifra el llavero del sistema; con el modo `basic_text` (sin llavero) no se guardan credenciales. **Corridas SNMP (bloque 11.3).** Una fila de `discovery_runs` con `kind = 'snmp'`: `scope_json` con las IP consultadas, `methods_json` = `["snmp"]` y `details_json` con los límites y un resumen por equipo (credencial por nombre, versión, nivel, si estaba guardada y si es una comunidad conocida por defecto; estado y motivo; estado de cada tabla; pedidos, valores y si se alcanzó el límite; nombre y descripción del sistema). Cada equipo leído agrega una observación `method = 'snmp'` con lo interpretado (sistema, interfaces, direcciones, ARP, bridge, VLAN, tabla de reenvío, LLDP, CDP). No cuenta como último relevamiento. **Modelo SNMP (bloque 11.4):** `listSnmpReadings` toma la última observación SNMP de cada IP (con la credencial de su corrida, sin secretos) y el modelo (tipo, MAC por ARP, enlaces, VLAN) se deriva al leer: no se escribe en `devices` ni en `links`. Desde 11.5, el usuario puede indicar el uso (perfil) de un segmento actual en `segments.profile_key`; se conserva si no se envía. Cambiar una credencial reemplaza el blob completo, y el registro de actividad anota qué cambió (`name`, `definition`, `secret`) pero nunca el valor.

**Consultas por API (fase 15, v9, bloque 15.9.1).** `discovery_runs` se reconstruye (como en v5) para admitir `kind = 'api'`, con las mismas columnas en el mismo orden, sus claves foráneas y su índice; ningún dato cambia. Una consulta por API guarda una observación `method = 'api'` por equipo leído: lo normalizado por el adaptador (la lectura de API de [adaptadores.md §12](adaptadores.md#12-consulta-por-api-desde-1591)), la versión, el puerto, el adaptador y el estado de cada ruta (`routeStatus`). **El cuerpo crudo de las respuestas no se guarda.** Desde 15.9.3.1, `listApiReadings` da por IP la última observación por API con datos y el último intento (del resumen de la corrida, aunque haya fallado sin datos); el modelo unificado se calcula al leer, sin guardar nada nuevo.

**VDOM de FortiOS (fase 15, v10, bloque 15.9.2).** `api_credentials` suma `vdom` (TEXT, nulo): de 1 a 31 letras, números, `_` o `-`, verificado también con un `CHECK`. Solo las credenciales de `fortinet` lo usan; si cambia el adaptador, se borra. Las credenciales existentes quedan con `vdom` nulo y se consultan en `root`.

**Network Intelligence (fase 15, v8).** `observations` y `activity_log` se reconstruyen (como en v5 a v7) para el método `api` y las acciones nuevas, sin cambiar filas, índices ni disparadores. El modelo unificado de cada equipo leído (`services/intel/model.js`) **no se guarda**: se calcula al leer desde las observaciones, así que las lecturas anteriores a 1.6.0 se leen igual.
