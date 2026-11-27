# Base de datos local

> Esquema vigente: versión 3 (Fase 7, 2026-11-26). Fuente: [src/persistence/migrations.js](../src/persistence/migrations.js).

- **Motor:** SQLite mediante `node:sqlite`, integrado en el Node de Electron.
- **Archivo:** `%APPDATA%\V-RAPTOR\v-raptor.db` (carpeta `userData` de Electron). Modo WAL y claves foráneas activadas.
- **Migraciones:** numeradas y aplicadas dentro de una transacción. Cada una se registra en `schema_version`. Una migración publicada no se modifica: los cambios se agregan como una migración nueva.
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
