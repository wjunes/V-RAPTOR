# Arquitectura implementada

> Describe solo lo que existe en el código. Actualizado al cierre de la Fase 10 (2026-11-26) · versión 1.0.0 (2026-11-27) · versión 1.1.0 (2026-11-27), fase 11 (Linux): ver [Linux (Fase 11)](#linux-fase-11) · versión 1.2.0 (2026-12-10), fase 12: ver [Topología y segmentación](#topología-y-segmentación-fase-12) · versión 1.3.0 (2026-12-11), bloque 11 (SNMP de solo lectura) · versión 1.4.0 (2026-12-11), fase 13 (monitoreo de la red) · versión 1.5.0 (2026-12-12), fase 14 (análisis Wi-Fi e informe para el cliente) · versión 1.6.0 (2026-12-15), fase 15 (Network Intelligence Multi-Vendor por SNMP).
> La metodología de cada dato está en [metodologia-medicion.md](metodologia-medicion.md).

## Runtime verificado

| Componente | Versión | Cómo se verificó |
| --- | --- | --- |
| Electron | 45.5.0 | `process.versions` dentro de la app (autoverificación) |
| Node.js (integrado en Electron) | 24.22.3 | ídem |
| Chromium | 156.0.8078.109 | ídem |
| SQLite (`node:sqlite`) | 3.54.1 | `SELECT sqlite_version()` en el main de Electron |

El Node del sistema (24.21.0 al momento de escribir esto) solo se usa para ejecutar las pruebas y los scripts.
No se asume que coincida con el de Electron.

## Procesos y módulos

```
src/
├── main/                 proceso principal (ESM)
│   ├── main.js           ciclo de vida, composición, instancia única, modo --self-test
│   ├── window.js         BrowserWindow con SECURE_WEB_PREFERENCES
│   ├── app-protocol.js   protocolo app://vraptor, CSP, resolución segura de rutas
│   ├── security.js       políticas de navegación, permisos y red del renderer
│   ├── settings.js       configuración persistida (userData/settings.json)
│   ├── jobs.js           JobManager: una prueba a la vez, cancelación, timeout
│   ├── internet-test.js  prueba de Internet: consentimiento, límite diario, utilityProcess, guardado
│   ├── self-test.js      autoverificación de la app real (solo sin empaquetar)
│   └── ipc/
│       ├── router.js     registro de canales, validación de origen y argumentos
│       └── handlers/     app.js (app:getInfo) · settings.js (settings:get, settings:update)
│                         network.js (network:getSnapshot, network:checkConnectivity)
│                         internet.js (internet:getState, setConsent, listServers, start, cancel)
├── preload/preload.cjs   CommonJS (requisito de sandbox); expone window.vraptor
├── core/                 lógica pura, sin Electron ni SO
│   ├── errors.js         VRaptorError, códigos, serialización para IPC
│   └── validation.js     validadores componibles para IPC
├── platform/
│   ├── safe-exec.js      único punto que ejecuta procesos externos; allowlist de Windows y de Linux
│   ├── win32/network-info.ps1   script fijo de solo lectura (CIM + netsh)
│   └── win32/wifi-scan.ps1      escaneo Wi-Fi de solo lectura (wlanapi con Add-Type; respaldo netsh)
├── services/
│   ├── network-info/     index.js (ejecución, deduplicación) · parse.js (Windows, puro) · linux.js (Linux)
│   ├── diagnostics/      ping.js y traceroute.js (Windows) · ping-linux.js y traceroute-linux.js · dns · tcp-http · guided
│   ├── connectivity.js   comprobación DNS + TCP 443 e interpretación
│   ├── snmp/client.js    único punto que usa net-snmp: solo lectura (GET, GETNEXT, GETBULK, walk; contexto v3, comunidad indexada v2c)
│   └── internet/         worker.js (entrada del utilityProcess) · run.js (fases)
│                         ndt7/ locate.js · client.js (ws) · metrics.js (cálculos puros)
├── persistence/          db.js (node:sqlite + migraciones) · migrations.js · internet-tests.js (repositorio)
└── renderer/             HTML + CSS + JS (módulos ES), sin acceso a Node
    ├── index.html        estructura: barra lateral + área de contenido
    ├── styles/           tokens.css (colores de ambos temas) · base · layout · components
    └── js/
        ├── app.js        arranque, errores globales, enlace "saltar al contenido"
        ├── api.js        cliente de window.vraptor (desempaqueta { ok, data | error })
        ├── routes.js     mapa de secciones (sin DOM, probado en Node)
        ├── router.js     navegación por hash, foco y aria-current
        ├── dom.js        creación de DOM sin innerHTML
        ├── lib/format.js formateo de Mbps/fechas y lectura de valores del usuario
        ├── components/   icons · states (carga/error/info) · metric-card (con origen del dato)
        ├── lib/labels.js textos y tonos de estados de red y de pruebas
        ├── lib/platform.js textos según el sistema operativo (también los usa el main)
        ├── components/   … · throughput-chart (Chart.js) · internet-result
        ├── views/        dashboard · internet · adapters · settings · about · pending (módulos no implementados)
        └── vendor/       chart.js copiado por scripts/vendor.js (no versionado)
```

Los módulos `router`, `app-protocol`, `security`, `settings`, `jobs`, `safe-exec`, `db`, `services/*` y `core/*` no importan
`electron`: reciben sus dependencias por parámetro y se prueban en Node sin abrir la app.

## Información de red (Fase 4)

- **Flujo:** `network:getSnapshot` → `services/network-info` → `safe-exec` ejecuta `powershell.exe` (lista de permitidos, ruta en System32, sin shell, timeout de 20 s) → el JSON se interpreta en `parse.js`.
- **Sin archivo temporal:** el script viaja en `-EncodedCommand`. No hay que escribir archivos, no depende de la política de ejecución y funciona aunque el script esté dentro del ASAR.
- **Pedidos simultáneos:** comparten una sola ejecución. No hay caché; cada "Actualizar" vuelve a consultar.
- **Conectividad:** `network:checkConnectivity` → `services/connectivity.js` usa `node:dns` y `node:net` en el proceso principal (son operaciones asíncronas y no bloquean). En autoverificación apunta a un servidor TCP local, así que no genera tráfico externo.
- **Cierre de la app:** `safe-exec` se crea en `main.js`, y `before-quit` termina cualquier proceso en curso.

## Linux (Fase 11)

Especificación y avance: [fase-11-linux-especificacion.md](fase-11-linux-especificacion.md).

- **Herramientas:** `linuxSystemTools()` en `safe-exec` registra, para cada herramienta, el primer candidato de una lista de rutas fijas que exista (`ip`, `ping`, `traceroute`, `nmcli`, `resolvectl`), sin buscar en `PATH`, y las ejecuta con `LC_ALL=C`. `systemTools()` elige la lista según la plataforma. Las que faltan no se registran; quien las usa indica el paquete a instalar.
- **Procesos:** en POSIX `safe-exec` lanza cada herramienta en su propio grupo (`detached`) y termina el grupo completo con `SIGKILL` al cancelar o vencer el tiempo.
- **Información de red:** `services/network-info/linux.js` corre `ip -j` (link, addr, rutas por defecto IPv4/IPv6), `resolvectl dns` y dos consultas a `nmcli` en paralelo, y lee `/sys/class/net/<if>` con Node. `buildLinuxSnapshot()` (puro) produce el mismo snapshot que `parse.js`, así que la interfaz, el panel, el guiado y la LAN no cambian.
- **Ping y traceroute:** `main/diagnostics.js` elige el intérprete por plataforma. En Linux: `ping -n -O` (un eco perdido escribe "no answer yet") y `traceroute -n -q 3` (varias IPs por salto, anotaciones `!H`/`!N`). Si la herramienta termina con error y sin resultados, se informa el motivo y no "sin respuesta".
- **iperf3:** `createLanService({ systemIperfPath })` usa `/usr/bin/iperf3` si el usuario no eligió otro. La ruta guardada se valida con `iperfPathPattern(platform)`.
- **Textos:** `renderer/js/lib/platform.js` da "Windows" o "el sistema". El renderer conoce la plataforma por `app:getInfo` antes de mostrar la primera sección; el main usa `process.platform`.
- **Empaquetado:** `.deb` con electron-builder (`linux` y `deb` en `build`). Ver [compilacion.md](compilacion.md).
- **Mismas protecciones que en Windows:** sandbox, aislamiento de contexto, CSP, IPC validado y fuses, verificados por la autoverificación y por `test:package` en Linux.

## Prueba de Internet (Fase 5)

```text
Renderer ──internet:start──▶ Main (internet-test.js)
                               ├─ verifica consentimiento y límite diario (40 / 24 h)
                               ├─ JobManager (1 a la vez, timeout 90 s, cancelable)
                               ├─ utilityProcess.fork(worker.js) ──▶ run.js
                               │      Locate API → latencia TCP → descarga ndt7 → subida ndt7
                               │      (eventos phase / server / progress)
                               ├─ reenvía eventos por internet:event ──▶ Renderer (preload: onEvent)
                               └─ guarda la fila en internet_tests y emite finished
```

- **Aislamiento:** la medición corre en un `utilityProcess`. La interfaz y el IPC no se bloquean, y cancelar o vencer el tiempo termina ese proceso.
- **Registro:** toda prueba se guarda, termine como termine (completa, parcial, fallida, cancelada o vencida). Si se cancela después de contactar un servidor, también se registra el servidor y cuenta para el límite.
- **Eventos al renderer:** el preload expone `internet.onEvent(callback)` sobre un canal fijo. El callback recibe solo los datos, nunca el objeto del evento de Electron, y la función devuelve con qué desuscribirse.
- **Enlaces externos:** `app:openExternal` abre en el navegador del sistema solo 3 URL fijas de M-Lab (privacidad, uso aceptable, acerca de).
- **Autoverificación:** usa un servidor ndt7 local (`tests/helpers/fake-ndt7-server.js`, importado de forma dinámica) y no contacta a M-Lab.
- **Requisitos de M-Lab que dependen de una decisión del proyecto** (antes de distribuir):
  - La política de uso aceptable pide a los clientes de terceros una política de privacidad publicada, coherente con la de M-Lab e informando sobre GDPR.
  - Las integraciones de uso comercial deben contribuir a la plataforma (contacto: hello@measurementlab.net).

## Medición LAN (Fase 6)

- **Módulos:** `main/lan-test.js` (servicio) · `services/lan/iperf3.js` (argumentos, interpretación y errores, todo puro) · `core/net-address.js` (clasificación de IP) · `persistence/lan-tests.js` · `ipc/handlers/lan.js` · `views/lan.js`.
- **iperf3 configurable:** `safe-exec` tiene ahora `setTool(name, spec)`, con el que el servicio registra el iperf3 elegido, una vez verificado. La ruta se guarda en la configuración (`iperf3Path`, clave interna que `settings:update` no acepta).
- **Una medición a la vez:** comparte el `JobManager` con la prueba de Internet, así que una medición LAN y una de Internet nunca se ejecutan al mismo tiempo.
- **Eventos:** `lan:event` (`started` / `listening` / `progress` / `finished`), con suscripción por el preload igual que en Internet.
- **Autoverificación:** usa `tests/helpers/fake-iperf3.js`, ejecutado con el propio binario de Electron en modo Node (`ELECTRON_RUN_AS_NODE=1` solo para ese proceso hijo).

## Diagnóstico (Fase 7)

- **Módulos:** `main/diagnostics.js` (servicio) · `services/diagnostics/`: `ping.js`, `traceroute.js`, `dns.js`, `tcp-http.js` y `guided.js` (intérpretes y pruebas, sin Electron) · `persistence/diagnostics.js` · `ipc/handlers/diagnostics.js` · `views/diagnostics.js`.
- **Canales:** `diag:run` recibe `{ tool, params }` y valida los parámetros con el esquema de esa herramienta. Los eventos llegan por `diag:event` (`progress` con ecos, saltos, intentos o pasos, y `finished`).
- **Reutilización:**
  - El guiado usa el snapshot de red (Fase 4), la comprobación de conectividad y el ping del propio servicio.
  - `core/stats.js` concentra el cálculo de latencia y jitter que usan la prueba de Internet y el ping.

## Historial y reportes (Fase 8)

- **Módulos:**
  - `persistence/history.js`: listado con filtros y paginación, lectura por ids y borrado, sobre las tres tablas.
  - `persistence/rows.js`: conversión de filas e INSERT, compartidos por todos los repositorios.
  - `reports/definitions.js` (columnas, observaciones y limitaciones) y `reports/export.js` (CSV, JSON y HTML del PDF): todo puro.
  - `main/history.js` (servicio), `main/report-window.js` (PDF y PNG: ventana oculta sin JavaScript, sesión propia en memoria; el HTML se carga desde un archivo temporal que la sesión permite solo por su URL exacta y que se borra al terminar, porque una URL `data:` no admite más de unos 2 MB), `ipc/handlers/history.js` y `views/history.js`.
- **Seguridad de las consultas:** los nombres de tabla salen de una lista fija (`HISTORY_TABLES`). Fechas, estado e ids van siempre como parámetros de SQLite. El IPC solo acepta un tipo de prueba válido, fechas ISO 8601, ids enteros sin repetir (como máximo 500) y formatos conocidos.
- **Exportación:**
  - **Destino:** la ruta la elige el usuario en el diálogo nativo; la interfaz solo recibe el nombre del archivo guardado.
  - **Contenido:** la selección o todo lo que cumple el filtro, hasta 10 000 registros.
  - **CSV:** UTF-8 con BOM. Las celdas de texto que empiezan con `= + - @` se neutralizan con `'`, para evitar la inyección de fórmulas en planillas.
- **PDF:**
  - Se genera con `printToPDF` de Electron: A4 apaisado, con logo, metadatos, tabla, observaciones, método y limitaciones, y número de página.
  - Se arma en una ventana oculta con JavaScript desactivado y sandbox, y en una sesión propia en memoria que solo admite el documento `data:` del informe.
  - Todo el texto va escapado y el documento tiene CSP `default-src 'none'`.
- **Comparación:** de 2 a 5 pruebas de Internet o LAN, con la diferencia porcentual respecto de la referencia y su color (mejor o peor según la métrica).
- **Versión de la app:** se lee del `package.json` del proyecto, no de `app.getVersion()`, que devuelve la de Electron cuando la app se lanza desde otro punto de entrada.

## Robustez y empaquetado (Fase 9)

- **Registro técnico** (`main/logger.js`): errores internos de IPC, falla de la base de datos, excepciones no controladas y caídas de procesos. Archivo en `userData/logs`, con rotación.
- **Recuperación:** si el renderer se cae, se recarga (como máximo 3 veces por minuto). Las caídas de procesos auxiliares (GPU, red, medición) se registran sin cerrar la app.
- **Prueba de humo** (`main/smoke-test.js`, `--smoke-test=<archivo>`):
  - Funciona también en la app empaquetada: verifica aislamiento, carga desde el ASAR, script de PowerShell, base de datos, proceso de medición, carga del cliente SNMP con los cifrados de SNMPv3, PDF y que las herramientas de desarrollo estén deshabilitadas.
  - Usa un perfil temporal y no hace mediciones.
  - La autoverificación completa sigue disponible solo en desarrollo.
- **Empaquetado:**
  - `electron-builder` con la configuración en `package.json` (`build`): ASAR, ícono, metadatos del ejecutable y fuses de seguridad.
  - Se empaquetan solo `src/` (sin `.md` ni source maps), `package.json`, `LICENSE` y las dependencias de producción `ws` y `net-snmp` (con `asn1-ber` y `smart-buffer`; sin los ejemplos ni las RFC de `net-snmp`).
  - Detalle en [auditoria-seguridad.md](auditoria-seguridad.md).



- **Logo:** `src/img/V-RAPTOR.png` se muestra en la barra lateral y en "Acerca de". El protocolo `app://` monta `src/img` en `/img/` con las mismas protecciones contra path traversal; el archivo no se duplica dentro del renderer.
- **Ícono:** `src/icons/V-RAPTOR.ico` (256×256) es el ícono de la ventana y de la barra de tareas. El ícono del ejecutable y del instalador se configura en el empaquetado (Fase 10).

## Topología y segmentación (Fase 12)

Especificación y plan por bloques: [fase-12-topologia-especificacion.md](fase-12-topologia-especificacion.md). Implementado hasta el bloque 8 (relevamiento, mapa, segmentación, planificador, seguridad y simulación):

- `core/cidr.js`: cálculo de direcciones IPv4 e IPv6 con `BigInt`, todo puro. Incluye bloques CIDR (prefijo o máscara), rangos y su cobertura mínima en CIDR, relaciones (contener, solapar), hosts asignables (/31 y /127 incluidos), validación de gateway, rangos especiales (RFC 6890), la condición de alcance privado del relevamiento y el nombre de la consulta PTR (`ptrName`, para el DNS inverso, que consulta solo al DNS y no al archivo `hosts`).
- `core/dates.js`: el día local (`AAAA-MM-DD`) para las evidencias y los nombres de archivo; `toISOString()` daría el día UTC.
- `core/topology-model.js`: valores permitidos del modelo (tipos de equipo, certeza, orígenes, métodos, severidades…) y límites de alcance. Coinciden con los `CHECK` de la migración v4.
- Migración v4: ver [base-de-datos.md](base-de-datos.md#topología-y-segmentación-v4-fase-12).
- `services/topology/`: el relevamiento, sin Electron ni base de datos (todo lo externo llega inyectado, para probarlo con dobles):
  - `neighbors.js`: tabla de vecinos (ARP/NDP). Windows: `platform/win32/neighbors.ps1` por PowerShell (CIM `MSFT_NetNeighbor`). Linux: `ip -j neigh show`. Solo entradas unicast resueltas; marca las MAC administradas localmente (aleatorias).
  - `scope.js`: valida el alcance (redes, rangos o direcciones; solo privadas; IPv6 solo direcciones individuales; máximo 1024 direcciones y 32 entradas) y separa lo conectado de lo enrutado.
  - `classify.js`: tipo y sistema estimados, cada uno con sus evidencias y su certeza.
  - `discovery.js`: etapas pasiva → ICMP → segunda lectura de vecinos → TCP → DNS, con concurrencia y ritmo limitados. La cancelación devuelve lo relevado hasta ese momento.
- `main/topology.js`: valida la red, la autorización y el alcance antes de generar tráfico; registra la autorización; corre el relevamiento en el `JobManager` (una tarea a la vez, junto con las mediciones) y guarda la corrida en una transacción. El ping es de un eco por dirección con la herramienta del sistema (`PING.EXE` o `iputils`), por `safe-exec`; TCP y DNS, con Node.
- `persistence/topology.js`: redes registradas, corridas, observaciones, inventario consolidado por identidad (MAC o, si no se conoce, IP) y registro de actividad. Nunca modifica los datos que cargó el usuario.
- IPC: canales `topo:*` con esquemas cerrados; el alcance solo admite los caracteres de una dirección (dígitos, hexadecimales, `.`, `:`, `/`, `-`). Progreso y fin por el evento `topo:event`.
- `services/topology/map.js`: modelo del mapa (capas Internet → gateways → subredes → equipos, con el tipo y el fundamento de cada enlace), disposición determinista y SVG con todo el texto escapado. Desde 1.6.0 (15.6.2) recibe la correlación: clase de evidencia, troncal y discrepancias de cada enlace entre equipos (cada uno elegible por `data-link-id`), fabricante y modelo de los equipos leídos y filtros por capa (física o lógica) y por VLAN observada. El mismo SVG se muestra en la app y se exporta; el PNG se genera en una ventana oculta y aislada (`main/report-window.js`).
- `services/topology/segmentation.js`: segmentos de la red actual (observados en los relevamientos y declarados por el usuario), a cuál pertenece cada equipo, detecciones con certeza y evidencias (solapamientos, IP con varias MAC, varios gateways, críticos en segmentos de uso general, VLAN repetida) y la información que falta. El mapa usa la misma derivación, para que mapa y pestaña coincidan.
- `persistence/topology.js` guarda además los datos del usuario: nombre, VLAN configurada y notas de un segmento (tabla `segments`) y nombre, tipo, criticidad y notas de un equipo (columnas `user_*`). Los relevamientos nunca los pisan.
- `services/topology/planner.js`: el planificador, todo puro. Perfiles de fábrica, servicios de la matriz, esquema cerrado del documento de una propuesta, plantilla del caso prioritario, validación del plan completo (errores, avisos e información, cada uno con su código), sugerencias de direccionamiento y de asignación de equipos, y matriz de comunicación con denegación por defecto. El proceso principal valida; el renderer recibe los catálogos dentro del contexto de `getProposal` (no puede importar fuera de `src/renderer`).
- `persistence/topology.js` guarda los perfiles (`segment_profiles`, los de fábrica con `INSERT OR IGNORE`) y las propuestas con sus versiones (`proposals`, `proposal_versions`, inmutables). Cada versión guarda el documento y el resultado de la validación, y se anota en el registro de actividad.
- `services/topology/security.js`: hallazgos de seguridad de la red actual (a partir de la segmentación, los puertos abiertos y las verificaciones de aislamiento) y de una versión de propuesta (a partir del documento y de la confianza de los perfiles), cada uno con severidad, certeza, evidencias, impacto, recomendación y limitaciones. También la verificación de aislamiento: validación de destinos (solo privados), ejecución con ping y conexión TCP inyectados (concurrencia y ritmo limitados) e interpretación. `main/topology.js` la corre en el `JobManager` con autorización registrada y la guarda como corrida `kind = 'isolation'`, separada de los relevamientos. Los hallazgos se guardan en `findings` por huella, para conservar el estado que les asigna el usuario. Desde 1.6.0 (15.6.3), `intelFindings` suma los hallazgos de cada equipo leído (`services/intel/findings.js`) y el de velocidades distintas en las dos puntas de un enlace, que sale de la discrepancia `link-speed-mismatch` de la correlación mientras esté abierta o revisada; `getSecurity` devuelve además la lista de discrepancias con su estado.
- `services/topology/simulation.js`: simulación de una propuesta, toda pura. Compara la red actual (segmentación e inventario) con el documento: diferencias de segmentos, equipos y reglas; verificaciones previas a la aceptación (los errores de la validación bloquean; el resto son avisos) y advertencias de impacto, cada una con su certeza y sus evidencias. No guarda nada. `main/topology.js` la ofrece para una versión guardada o para la copia sin guardar (`simulate`), y `acceptProposal` vuelve a simular la versión guardada antes de marcarla en `proposals.accepted_version` (exige cero errores y avisos reconocidos); la aceptación y su retiro se anotan en `activity_log`.
- `services/topology/plan.js`: plan de implementación (estado actual, arquitectura propuesta, VLAN, direccionamiento, reglas, equipos afectados, cambios por tipo de equipo, pasos en el orden que minimiza los cortes, pruebas, rollback, avisos y limitaciones), documento de arquitectura, tablas de la propuesta y anonimización; todo puro y sin comandos de fabricantes. `reports/topology.js` convierte esos documentos en bloques (los mismos que muestra la app), HTML para el PDF y Markdown, y exporta las tablas (CSV con `csvFromColumns` de `reports/export.js`, JSON o PDF). `main/topology.js` genera el plan solo desde la versión aceptada, después de volver a simularla, lo guarda en `plans` y exporta con el diálogo del proceso principal (la interfaz nunca envía rutas), anotando cada exportación en `activity_log`.
- `services/topology/compare.js` (fase 13, 13.1): comparación entre dos relevamientos, derivada al leer desde las observaciones (`snapshotRun`, `compareRuns`, `assessComparability`); `main/topology.js` (`compareRuns`) la arma con las lecturas SNMP de cada momento, las identidades vistas antes y la línea base. No se guarda. Desde 13.2, al terminar un relevamiento completo se compara con el completo anterior y los cambios a revisar se guardan como eventos (`eventsFromComparison`, `syncEvents`), con el estado que les da el usuario; línea base en `baseline_devices` (migración v6). Desde 13.3, `withMonitor` suma a cada equipo del inventario y del mapa si está aprobado, si es nuevo y sus cambios del último relevamiento; la interfaz está en `renderer/js/views/topology-monitor.js` (pestaña Cambios). Desde 13.4, relevamientos programados: reglas puras en `services/topology/schedule.js` (vigencia, próxima corrida, qué hacer en cada momento, verificación de red), `runSchedules` en `main/topology.js` (usa `launchDiscovery`, el mismo camino que el relevamiento manual) y el temporizador en `main/monitor-scheduler.js` (cada minuto, solo con la app abierta; batería con `powerMonitor` y notificación con `Notification`, inyectadas desde `main.js`); interfaz en `renderer/js/views/topology-schedule.js`. Desde 13.5, el análisis de Seguridad recibe los equipos con su `monitor` (reglas `unknown-in-critical-segment` y `gateway-mac-changed` en `services/topology/security.js`) y `reports/topology.js` exporta la comparación (`exportComparison`: CSV, JSON, PDF y Markdown) y la línea base (tabla `baseline`).
- **SNMP (bloque 11, versión 1.3.0):**
  - `services/snmp/client.js`: cliente de solo lectura sobre `net-snmp` (11.1).
  - `services/snmp/mibs.js`: OID de las MIB de la §4 e interpretación pura (sistema, interfaces, direcciones, ARP, bridge, VLAN, tabla de reenvío, LLDP, CDP).
  - `services/snmp/collect.js`: lectura de un equipo (GET de escalares y recorrido por columna), con estado por tabla (`ok`, `unavailable`, `truncated`, `error`, `skipped`).
  - `services/snmp/run.js`: validación de destinos (privados, hasta 32) y lectura de a un equipo; `main/topology.js` (`startSnmp`) registra la autorización, corre en el `JobManager` (una tarea de topología a la vez, 10 minutos como máximo) y guarda la corrida `kind = 'snmp'` con una observación por equipo leído.
  - `services/snmp/model.js` (11.4): modelo derivado al leer desde la última lectura de cada IP (`applySnmp`): tipo de los equipos consultados, MAC por la tabla ARP, enlaces físicos (LLDP/CDP confirmados; tabla de reenvío probables o inferidos), ubicación de cada equipo (switch y puerto) y VLAN observadas. `main/topology.js` (`currentDevices`) lo aplica al inventario, el mapa, la segmentación (VLAN observadas, subred inferida, discrepancias) y la seguridad (reglas SNMP). No se guarda. Con 11.6, la simulación (`switch-ports`), el plan (puertos a cambiar, troncales, lo leído por SNMP) y las exportaciones (`snmp-vlans`, `snmp-links` y columnas SNMP del inventario) usan ese modelo; sin lecturas, quedan como en 1.2.0.
  - `main/secret-vault.js`: cifrado con `safeStorage`; informa si hay almacén seguro (en Linux, no con `basic_text`).
  - `persistence/snmp-credentials.js`: tabla `snmp_credentials` (migración v5), solo con el secreto cifrado; anota crear, cambiar y borrar en `activity_log`.
  - `main/snmp-credentials.js`: valida la credencial con el esquema del cliente, la cifra y la guarda; `resolve` la descifra solo para el proceso principal.
  - `ipc/handlers/snmp.js`: canales `snmp:*` y `window.vraptor.snmp` en el preload. La corrida usa `topo:startSnmp`, `topo:listSnmpRuns`, `topo:getSnmpRun` y `topo:cancel`; sus eventos llevan `kind = 'snmp'`.
- **Wi-Fi e informe para el cliente (fase 14, versión 1.5.0):**
  - `platform/win32/wifi-scan.ps1` y `services/wifi/` (14.1): captura de solo lectura. `ie.js` interpreta los elementos de información (canal, ancho, seguridad, estándar, carga del BSS); `capture.js`, las salidas de wlanapi, netsh y nmcli en un mismo resultado normalizado; `index.js` (`createWifiCapture`) ejecuta por `safe-exec`.
  - `persistence/wifi.js` y `main/wifi.js` (14.2): escaneos (migración v7), SSID propios, BSSID aprobados; el escaneo corre en el `JobManager` y se guarda siempre, también fallido o cancelado. Canales `wifi:*` en `ipc/handlers/wifi.js`.
  - `services/wifi/analysis.js` (14.3): análisis derivado al leer, puro (`analyzeWifi`): ocupación por banda y canal (cada BSSID una vez), superposición en 2,4 GHz y mismo canal aparte, canales cubiertos y DFS en 5 GHz, lista de 6 GHz, cobertura por punto (clasificada solo con dBm), sugerencia de canal con su cálculo y sus límites, y propios en el mismo canal. `main/wifi.js` (`analysis`) lo arma para una red (último escaneo de cada punto) o para un escaneo.
  - Interfaz y exportaciones (14.4): vista `renderer/js/views/wifi.js` (sección «Wi-Fi»): escaneo con red y punto de medición, SSID propios y BSSID aprobados de la red, análisis con el gráfico de ocupación (`chart.js`) y tablas equivalentes, redes vistas con filtros, historial y exportaciones. `reports/wifi.js` da formato al escaneo y a la cobertura (CSV, CSV en español, JSON, PDF y Markdown, con los bloques de `reports/topology.js`); `services/wifi/anonymize.js` anonimiza antes de exportar (SSID propios y vecinos, BSSID, puntos de medición e interfaz). Canales `wifi:analysis`, `wifi:exportScan` y `wifi:exportCoverage`. La vista Adaptadores muestra el canal de la conexión actual también en Windows (`parseNetshWlan`, por la etiqueta o por la posición después de la banda).
  - Seguridad (14.3): `wifiFindings` en `services/topology/security.js` (reglas `wifi-open`, `wifi-wep`, `wifi-legacy-wpa`, `wifi-no-wpa3` y `wifi-unknown-bssid-own-ssid`, solo sobre SSID propios). `main/topology.js` recibe el repositorio Wi-Fi (`wifiRepo`) y se lo pasa al análisis de la red actual; la anonimización de las exportaciones cambia los SSID propios por «Red propia N» y los puntos de medición por «Punto N» (`aliases` de `anonymize`, en una sola pasada).
  - Informe para el cliente (14.5):
    - `services/report/client-report.js` (puro): `buildClientReport` arma el documento por red con nueve secciones (resumen, inventario, seguridad, cambios, Wi-Fi, rendimiento, propuesta, conclusiones del técnico y metodología). Cada sección queda incluida, no elegida o sin datos (se omite y el índice lo dice). El resumen son frases calculadas de los datos; el rendimiento, mediana, mínimo y máximo de las pruebas completas o parciales. `clientReportBlocks` da los bloques (portada, índice y secciones numeradas) que usan la vista previa, el PDF y el Markdown; el inventario reutiliza `documentBlocks`.
    - `main/client-report.js` junta los datos: `topology.reportData` (arquitectura actual, último relevamiento, hallazgos, eventos y propuesta aceptada con su último plan), el último escaneo Wi-Fi de cada punto y las pruebas de Internet, LAN y diagnósticos que eligió el técnico (no están asociadas a una red), solo las del período. Al anonimizar, el análisis Wi-Fi pasa por `services/wifi/anonymize.js` y el resto, incluidas las conclusiones, por `anonymize` de topología; se quitan cliente, ubicación y «Elaborado por».
    - PDF A4 vertical con el nombre de la red en el encabezado y la página en el pie (`renderPdf(html, { landscape, headerText })`); también Markdown y JSON. La ruta la elige el diálogo del proceso principal.
    - `persistence/client-reports.js` (tabla `client_reports`): un borrador por red (opciones y conclusiones) y el registro de cada informe generado (opciones, formato y SHA-256 del archivo, sin copia; inmutable), anotado en `activity_log` como `report-generated` sin el texto.
    - Canales `report:*` en `ipc/handlers/report.js`; «Elaborado por» es `reportAuthor` en la configuración (hasta 120 caracteres, sin caracteres de control).
- **Network Intelligence (fase 15, versión 1.6.0):** contrato y adaptadores en [adaptadores.md](adaptadores.md); lo probado por fabricante, en [compatibilidad.md](compatibilidad.md).
  - `services/api/client.js` (15.8.1, para 1.7.0): cliente HTTPS de solo lectura de las APIs de los equipos: solo GET a las rutas del adaptador, huella SHA-256 fijada en lugar de la cadena (E-D1), `probeCertificate` para leer la huella sin enviar nada, límites de tiempo y tamaño, una petición a la vez por equipo. Todavía no lo usa ninguna pantalla. Se prueba contra un servidor HTTPS local (`tests/helpers/https-server.js`, certificados de prueba en `tests/fixtures/tls/`).
  - Credenciales de API y huellas TLS (15.8.2): `persistence/api-credentials.js` (tablas `api_credentials` y `tls_pins`, con el registro de actividad), `main/api-credentials.js` (el secreto cifrado con el mismo almacén que SNMP; `resolve` solo en el proceso principal), `main/tls-pins.js` (`probe` lee el certificado con solo el saludo TLS y lo compara con la huella aceptada; `accept` vuelve a leerlo antes de guardarla) y los canales `intel:*` (`main/ipc/handlers/intel.js`). Panel «API de los equipos» en Relevamiento (`views/topology-api.js`), debajo del de SNMP.
  - Consulta por API (15.9.1): `services/api/run.js` (destinos y lectura de cada equipo con el plan del adaptador; sin Electron ni base) y `startApi`, `listApiRuns` y `getApiRun` en `main/topology.js`, con la autorización, el registro y el guardado (corrida `kind = 'api'`, migración v9). El adaptador de Junos lee la API REST con `intel/adapters/junos-api.js` y, desde 15.9.2, el de Fortinet con `intel/adapters/fortios-api.js` (VDOM de la credencial, migración v10). Desde 15.9.3.1, lo leído por API se suma al modelo unificado y a la correlación (`intel/api-merge.js`, `repo.listApiReadings`), y el inventario lo muestra. Desde 15.9.3.2, los canales `topo:startApi`, `topo:listApiRuns` y `topo:getApiRun` y la consulta desde el panel «API de los equipos» (`views/topology-api.js`); el mapa suma los enlaces que solo informa un vecino leído por API. Desde 15.10.1, `services/intel/firewall.js` (puro) analiza las zonas y políticas de cada firewall: relaciona cada zona con los segmentos por las direcciones de sus interfaces (F-D1), marca qué se evalúa y qué queda para revisar a mano (F-D2) y qué política queda sin efecto; `security.js` suma las reglas `fw-guest-to-internal`, `fw-any-any` y `fw-no-log`, y el inventario muestra las tablas de zonas y políticas. Desde 15.10.2, `services/topology/guest-isolation.js` (puro) arma el aislamiento de invitados con sus cuatro capas (observada, inferida, recomendada y prueba activa) y su resultado; `getSecurity` lo devuelve en `guestIsolation` y la pestaña Seguridad lo muestra. El adaptador de FortiOS lee además los SSID de los AP administrados (`cmdb/wireless-controller/vap`) y la verificación de aislamiento guarda los servidores DNS del equipo en su origen. Desde 15.10.3, `firewallPlan` (`services/topology/plan.js`) analiza cada firewall con los segmentos propuestos: zonas por segmento y verificaciones previas de las políticas que contradicen la matriz, sin comandos; `comparePolicies` (`services/topology/compare.js`) compara las políticas entre la última consulta por API hasta cada relevamiento (`listApiObservations`), con el tipo informativo `api-policies-changed` (`API_DETAIL_CHANGE_KINDS`); `firewallRows` y `guestRows` (`main/topology.js`) dan las filas de las exportaciones `fw-zones`, `fw-policies` y `guest-isolation` y de las tablas del informe para el cliente; y `firewallAliases` numera los nombres de zonas y políticas para la anonimización, que los reemplaza solo como valor completo o entre comillas angulares (`exact` en `anonymize`).
  - `services/intel/contract.js` (15.1): `checkAdapter` verifica el contrato (campos, OID, tablas sin repetir las estándar, límites solo más estrictos, API solo GET).
  - `services/intel/registry.js` (15.1): `createRegistry` verifica los adaptadores al crearse y elige uno por equipo según `sysObjectID` y `sysDescr` (mayor puntaje; el genérico siempre aplica y es el respaldo). `VENDOR_ADAPTERS` tiene, desde 15.5, los de Juniper, Fortinet, Cisco y MikroTik (`services/intel/adapters/`), todos sin probar con equipo real.
  - `services/intel/adapters/generic-snmp.js` (15.1): las MIB estándar de 1.3.0, sin cambios.
  - `services/intel/model.js` (15.2): `toUnified`, modelo unificado de un equipo leído (§4 de la especificación), puro y calculado al leer, con la procedencia por bloque. Las lecturas anteriores a 1.6.0 se convierten igual.
  - Comparación, informe y exportaciones (15.6.4): `compareReadings` (`services/topology/compare.js`) compara el modelo unificado de las lecturas de un mismo equipo en los dos momentos (identificación de la misma fuente, estado y modo de interfaces físicas y agregadas, VLAN de los troncales, rutas con las dos tablas completas). Sus tipos (`SNMP_DETAIL_CHANGE_KINDS`) están fuera de `CHANGE_KINDS`, que es lo que admite `monitor_events`: nunca se marcan para revisar y no generan avisos, así que no hace falta migrar. `reports/topology.js` suma las tablas `snmp-capabilities`, `snmp-interfaces` y `discrepancies` y las columnas de identificación del inventario; `reportData` agrega `inventory.intel` (`reportIntel`) al informe para el cliente. La anonimización vacía las claves `serial` y `alias` y reemplaza en los textos los números de serie y las descripciones de interfaz (`intelAliases`).
  - Antigüedad de la tabla de reenvío (15.6.3, N-D7): `applySnmp` recibe la fecha actual y el umbral (`fdbStaleDays` de la Configuración, de 1 a 90 días, inyectado en `createTopologyService`) y marca como `historical` las ubicaciones, las VLAN observadas y los enlaces por tabla de reenvío de una lectura más vieja. `simulation.bestLocation` y los puertos compartidos no las usan, así que el plan tampoco.
  - Correlación (15.6), `services/intel/correlate.js`, pura y calculada al leer: asocia cada equipo leído con el inventario (IP, MAC de chasis o de interfaz), deduplica los enlaces que informan los dos extremos o los dos protocolos y les da su clase de evidencia (corroborada, confirmada, desconocida), tipo de enlace y troncal; arma la capa lógica (gateways por interfaz de VLAN y subredes enrutadas) y las discrepancias. `topo:getIntel` la devuelve con el estado que el usuario dio a cada discrepancia (`intel_discrepancies`).
  - Migración v8 (15.2): `api_credentials`, `tls_pins` e `intel_discrepancies`; método `api` en `observations`. Ver [base-de-datos.md](base-de-datos.md).
  - Identificación y capacidades (15.3), puras y calculadas al leer; el modelo unificado las incluye:
    - `services/intel/enterprises.js`: números de empresa de IANA de los fabricantes con adaptador (copia del registro del 2026-12-12);
    - `services/intel/identify.js`: fabricante, modelo, firmware, sistema y número de serie, con fuente y certeza;
    - `services/intel/capabilities.js`: perfil de diez capacidades con los siete estados de la especificación.
  - Lecturas nuevas (15.3): ENTITY-MIB (`entPhysicalTable`, sin los puertos ni los sensores) y `lldpPortConfigTable` se suman a las tablas estándar; `collect.js` guarda los escalares que el equipo respondió como inexistentes (`data.scalarExceptions`).
  - El cliente SNMP admite un contexto SNMPv3 por consulta (`{ context }`), en la misma sesión, con el mismo ritmo y el mismo límite de valores (15.3). Desde 15.5, con SNMPv2c, la comunidad indexada (`{ communityIndex }`: `comunidad@<VLAN>` solo para esa consulta).
  - Adaptadores de fabricante (15.5): Juniper (JUNIPER-MIB), Fortinet (FORTINET-CORE-MIB y FORTINET-FORTIGATE-MIB), Cisco (CISCO-VTP-MIB, CISCO-VLAN-MEMBERSHIP-MIB y la tabla de reenvío por VLAN) y MikroTik (MIKROTIK-MIB). `collect.js` hace las lecturas por contexto de VLAN que pide el adaptador (`snmp.contexts`, validadas por `contextPlan`) antes de las rutas y las guarda en la tabla `vlanContexts`. El adaptador puede dar el modo de cada interfaz, la clase de una interfaz, vecinos propios y datos del fabricante (`vendorDetails`); el modelo unificado los usa al leer.
  - Analizadores (15.4), puros y usados por el modelo unificado al leer:
    - `services/intel/interfaces.js`: clase y pila de interfaces y proporción de errores;
    - `services/intel/vlans.js`: modo de cada puerto y las cuatro clases de cada VLAN;
    - `services/intel/forwarding.js`: estado y antigüedad de la tabla de reenvío (N-D7);
    - `services/intel/routes.js`: redes conectadas, gateways y subredes enrutadas;
    - `services/intel/findings.js`: hallazgos de un equipo, con la forma de los de Seguridad (integrados en la pestaña Seguridad en 15.6.3).
  - Lecturas nuevas (15.4): MTU, errores y descartes, contadores de 64 bits (con respaldo de 32), `ifStackTable`, dúplex (EtherLike-MIB), los puertos y el estado de las VLAN activas, y las rutas (IP-FORWARD-MIB). Las rutas se leen al final y no se leen si el equipo informa más de 2000. Se corrigió la columna de `dot1qVlanFdbId`.
  - `services/snmp/collect.js` identifica el equipo, elige el adaptador, lee las tablas estándar más las del adaptador y lo hace interpretar; si falla, usa el genérico. El adaptador usado queda en la corrida (`details.targets[].adapter`) y en la observación (`data.adapter`).
- Vista `views/topology.js` (sección "Topología") con ocho pestañas: Relevamiento (con edición de equipos en el inventario), Cambios (`views/topology-monitor.js`), Topología (`views/topology-map.js`: zoom, desplazamiento, selección de equipos y enlaces, filtros por tipo, subred, VLAN, capa y VLAN observada, búsqueda y tabla equivalente), Segmentación (`views/topology-segments.js`), Seguridad (`views/topology-security.js`: hallazgos, discrepancias entre fuentes con su estado desde 1.6.0, propuesta y verificación de aislamiento) y Planificador (`views/topology-planner.js`: copia de trabajo validada a cada cambio; con cambios sin guardar se bloquea el cambio de propuesta, de versión y de red; debajo de la matriz, la simulación y la aceptación de `views/topology-simulation.js`) Plan de implementación (`views/topology-plan.js`: generar, ver y exportar planes; exportar la arquitectura y las tablas) e Informe (`views/topology-report.js`: secciones, período, pruebas con casillas, conclusiones, anonimización, vista previa, generación y lista de informes generados con su SHA-256). En Relevamiento, el panel SNMP (`views/topology-snmp.js`: credenciales, consulta con autorización, progreso y cancelación, consultas anteriores); el inventario muestra el switch y el puerto de cada equipo, el fabricante y modelo leídos y el detalle de lo leído de cada equipo consultado (identificación, adaptador, capacidades e interfaces unificadas desde 1.6.0).

## Pruebas automatizadas de la app real

- **Punto de entrada:** `tests/helpers/electron-entry.mjs` carga el proceso principal capturando errores de carga. Sin él, Electron muestra un diálogo modal y el proceso queda esperando.
- **Límite de tiempo:** la prueba cierra la app si se excede.
- **Sintaxis:** `tests/unit/syntax.test.js` verifica la sintaxis de todos los archivos con `node --check`.

## Interfaz (Fase 3)

- **Secciones:** Panel, Internet, Red local, Diagnóstico, Adaptadores, Historial, Configuración y Acerca de. Las secciones de módulos no implementados muestran "Módulo no implementado todavía", la fase en que llegan y su alcance, sin datos.
- **Origen de cada dato:** toda tarjeta de métrica lleva la etiqueta `SO`, `Medido` o `Usuario` (§1.3 de la especificación). Si un valor no está disponible, la tarjeta muestra el motivo y nunca un valor de relleno.
- **Panel:** el único dato real es la velocidad contratada que declara el usuario. Las tarjetas de red (Fase 4) y de medición (Fase 5) indican qué módulo las alimentará.
- **Tema:** el usuario elige Sistema, Claro u Oscuro. El main aplica `nativeTheme.themeSource`, Chromium lo refleja en `prefers-color-scheme` y el CSS cambia solo con media queries. No hay JS de tema en el renderer ni parpadeo al abrir, y la ventana nativa usa el mismo tema.
- **Configuración:** se guarda en `userData/settings.json` con un esquema cerrado (tema y velocidad contratada de bajada y subida en Mbps, o `null`; desde fases posteriores, notificaciones, «Elaborado por» y, desde 1.6.0, `fdbStaleDays`: entero de 1 a 90). La escritura es atómica. Si el archivo está dañado se respalda como `.corrupt` y se usan los valores por defecto, y las claves inválidas se descartan una por una.
- **Accesibilidad:**
  - Navegación por teclado: enlaces nativos con `aria-current`, enlace "Saltar al contenido" y foco en el título de la sección al navegar.
  - Formularios: `aria-invalid` y `aria-describedby` en los campos, y regiones `role=status` para los avisos.
  - Movimiento reducido: se respeta `prefers-reduced-motion`.
  - Contraste: verificado de forma automática (texto ≥ 4.5:1, bordes y foco ≥ 3:1) en ambos temas.
- **Ventana estrecha:** por debajo de 1100 px de ancho la barra lateral muestra solo iconos, con nombre accesible y tooltip.
- **Seguridad del DOM:** todo el contenido se crea con `textContent` y nodos, sin `innerHTML`. La CSP prohíbe estilos inline y la autoverificación comprueba que no haya violaciones en la consola.

## Flujo de una llamada IPC

1. El renderer llama a `api.app.getInfo()` ([renderer/js/api.js](../src/renderer/js/api.js)).
2. El preload invoca el canal fijo `app:getInfo`. El renderer no puede elegir el canal.
3. El router verifica que `event.senderFrame.url` pertenezca a `app://vraptor`, que llegue como mucho un argumento y que este pase el validador del canal.
4. El handler devuelve los datos. El router responde `{ ok: true, data }` o `{ ok: false, error: { code, message, detail? } }`.
5. `api.js` desempaqueta la respuesta y lanza `ApiError` con un código estable.

Los errores no controlados se registran en consola del main y llegan al renderer solo como `E_INTERNAL`, sin stack ni mensaje interno.

## Medidas de seguridad

| Medida | Dónde | Verificación |
| --- | --- | --- |
| `contextIsolation`, `sandbox`, `webSecurity`; sin `nodeIntegration` ni `webviewTag` | window.js | autoverificación (webPreferences efectivas) |
| Interfaz servida por `app://vraptor`, no por `file://`; sin path traversal; allowlist de tipos MIME | app-protocol.js | unit + autoverificación |
| CSP por cabecera y `<meta>`: sin scripts inline, `connect-src 'none'` | app-protocol.js, index.html | unit + autoverificación (fetch bloqueado) |
| Navegación, redirecciones, `window.open` y `<webview>` bloqueados | security.js | unit + autoverificación |
| Todos los permisos del navegador denegados | security.js | unit |
| Toda solicitud de red del renderer cancelada salvo `app:`/`devtools:` | security.js | unit + autoverificación |
| API de preload mínima y congelada; sin `ipcRenderer`, `require` ni `process` | preload.cjs | unit + autoverificación |
| Canales IPC con allowlist, verificación de origen y validación estricta | router.js | unit |
| Configuración con esquema cerrado: rechaza claves desconocidas, tipos y rangos inválidos | settings.js | unit + autoverificación |
| La autoverificación usa un perfil temporal y no toca la configuración del usuario | main.js | — |
| Procesos externos: allowlist por ruta absoluta, sin shell, timeout, límite de salida, terminación del árbol | safe-exec.js | integración con procesos reales |

El filtro de red de `security.js` aplica a la sesión de Chromium. Las mediciones de fases futuras
usarán la pila de red de Node (`node:net`, `node:dns`, `fetch` de Node), que no pasa por ese filtro.

## Limitaciones conocidas

- **Procesos huérfanos ante cierre abrupto:** `safe-exec` termina el árbol de procesos al cancelar, por timeout y con `killAll()`. Pero si V-RAPTOR muere de forma abrupta (p. ej. desde el Administrador de tareas), Windows no termina a los hijos. Resolverlo requiere Job Objects (API nativa); se evaluará si aparece en la práctica. En Linux pasa lo mismo ante `kill -9`: el grupo de procesos de la herramienta queda huérfano (evitarlo requiere `PR_SET_PDEATHSIG`, que Node no expone).
- **Procesos huérfanos de medición:** si el proceso principal muere de forma abrupta, Electron termina sus `utilityProcess`. Los procesos de `safe-exec` siguen teniendo la limitación ya descrita.
- **Requisitos de M-Lab pendientes para distribuir:** política de privacidad publicada y, si el uso es comercial, contacto con M-Lab. Ver la sección Prueba de Internet.
- **Logging:** los errores internos van a la consola del main. El log rotativo en `userData/logs` queda pendiente.
- **Fuses y firma:** `@electron/fuses` y la firma de código se aplican en el empaquetado (Fases 9–10).
- **`node:sqlite` experimental:** Node todavía lo marca como experimental. Se fija la versión de Electron y se cubre con pruebas para detectar cambios de API al actualizar.
