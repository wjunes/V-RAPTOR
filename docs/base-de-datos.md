# Base de datos local

> Esquema vigente: versión 1 (Fase 5, 2026-11-26). Fuente: [src/persistence/migrations.js](../src/persistence/migrations.js).

- **Motor:** SQLite mediante `node:sqlite`, integrado en el Node de Electron.
- **Archivo:** `%APPDATA%\V-RAPTOR\v-raptor.db` (carpeta `userData` de Electron). Modo WAL y claves foráneas activadas.
- **Migraciones:** numeradas y aplicadas dentro de una transacción. Cada una se registra en `schema_version`. Una migración publicada no se modifica: los cambios se agregan como una migración nueva.
- **Base más nueva que la app:** si la versión de la base es mayor que la que conoce la aplicación, no se abre (`E_DB_UNAVAILABLE`), para no corromper datos.
- **Si la base no se puede abrir:** la aplicación sigue funcionando y las funciones que la necesitan informan el error.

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
| `interface_name`, `interface_type` | TEXT | Interfaz activa según Windows al momento de la prueba |
| `details_json` | TEXT | JSON: muestras de latencia y de throughput (`[ms, Mbps]`), valores de contraste (servidor/cliente), método de cálculo, errores por fase y advertencias |

**El límite diario cuenta las filas de las últimas 24 h con `server_machine` no nulo**, es decir, las pruebas que llegaron a usar un servidor de M-Lab.

**Datos personales:** no se guardan la IP pública, el SSID, la MAC ni el BSSID. La IP pública la registra M-Lab en su servidor, no V-RAPTOR.
