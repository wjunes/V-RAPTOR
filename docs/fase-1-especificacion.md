# V-RAPTOR — Fase 1: Análisis y especificación

> Estado: **APROBADO** (2026-11-26) con las recomendaciones de la §7 · **Fases 1–10 completadas** (versión 1.0.0-rc.1) · Documento de planificación: lo implementado se describe en [arquitectura.md](arquitectura.md).
>
> Decisiones resueltas en la Fase 2:
> - **D5:** se usa `node:sqlite`, verificado en Electron 45.5.0 / Node 24.22.3 / SQLite 3.54.1. No se incorpora `better-sqlite3`.
> - **D9:** se eliminó `.dist/` (estaba vacía); el empaquetado irá a `out/`.
> - **D8 (licencia):** MIT (decidido al iniciar la Fase 3).
> - **D2 / D3 (Fase 5):** se implementó M-Lab NDT7. El jitter se mide con 10 conexiones TCP en reposo, con la fórmula de la §4.4. La pérdida de paquetes no se mide.
> - **D4 (Fase 6):** iperf3 lo provee el usuario y se verifica antes de usarlo. Las pruebas LAN solo admiten destinos de red local.
> - **Ámbito de uso (2026-11-26):** uso exclusivamente personal del autor en sus trabajos de TI; no se distribuye. No hacen falta firma de código ni política de privacidad publicada.
> - **Dependencia nueva (Fase 5, aprobada):** `ws` reemplaza al WebSocket nativo por un defecto de undici 7.30.2 en Electron 45 (ver docs/dependencias.md).

---

## 1. Alcance definitivo (propuesto)

### 1.1 Dentro del alcance de la versión 1.0

| Módulo | Incluye | Origen del dato |
| --- | --- | --- |
| Dashboard | Estado de conectividad, interfaz activa, tipo, velocidad de enlace, IP, gateway, DNS, estado de Internet, última medición | SO + V-RAPTOR (etiquetado) |
| Información de red | Adaptadores, IPv4/IPv6, máscara, MAC, gateway, DNS, estado, velocidad de enlace, SSID/señal Wi-Fi si es posible | SO |
| Medición de Internet | Download, upload, latencia, jitter y pérdida **solo si el proveedor los da de forma confiable**; servidor, ubicación, duración, estado | Medido |
| Medición LAN | iperf3 cliente/servidor, TCP, UDP, inverso, duración/streams acotados | Medido |
| Diagnóstico | Ping, tracert, DNS lookup, TCP connect, HTTP(S) connectivity, diagnóstico guiado (gateway → DNS → Internet) | Medido |
| Historial | SQLite, filtros por fecha/tipo, comparación, eliminación, exportación | Local |
| Reportes | CSV, JSON, PDF (vía `webContents.printToPDF`, sin biblioteca adicional) | Local |
| UI | Navegación lateral, tema claro/oscuro, estados de carga/error, cancelación, teclado | — |
| Distribución | Instalador Windows por usuario (sin admin), icono, versión, licencias | — |

### 1.2 Fuera del alcance de la 1.0 (explícitamente)

- Escaneo de red / descubrimiento de hosts (contradice §7 del prompt maestro).
- Captura de tráfico.
- Modificación de configuración de red.
- Actualizaciones automáticas (se evaluarán después de definir firma y canal seguro).
- Linux/macOS: la arquitectura los contempla (capa `platform/`), pero solo se implementa y valida `win32`.
- Mediciones programadas/periódicas en segundo plano.

### 1.3 Distinción de velocidades (regla transversal de UI y datos)

| Concepto | Fuente | Etiqueta en UI |
| --- | --- | --- |
| Velocidad de enlace | Adaptador (`Get-NetAdapter.LinkSpeed`) | "Enlace reportado por el SO" |
| Throughput medido | iperf3 / proveedor de Internet | "Medido por V-RAPTOR" + motor |
| Velocidad contratada | Ingresada por el usuario en Configuración | "Declarada por el usuario" |
| Velocidad efectiva de Internet | Resultado de la prueba de Internet | "Medido · servidor X" |

Cada valor almacenado lleva un campo `source` (`os` | `measured` | `user`).

---

## 2. Arquitectura propuesta

### 2.1 Procesos

```
┌──────────────────────── Renderer (sandbox) ────────────────────────┐
│ HTML + CSS + JS (módulos ES), Chart.js local. Sin Node, sin IPC raw │
└───────────────▲───────────────────────────────────────┬────────────┘
                │ window.vraptor.* (API explícita)       │
┌───────────────┴──────── Preload (CommonJS, sandbox) ───▼────────────┐
│ contextBridge: funciones con nombre fijo → ipcRenderer.invoke       │
└───────────────▲───────────────────────────────────────┬────────────┘
                │ canales con allowlist + validación     │
┌───────────────┴──────────── Main process ─────────────▼────────────┐
│ ipc/router → validación → handlers → services                      │
│ JobManager (ids, cancelación, timeouts, límite de concurrencia)    │
│ persistence (SQLite) · reports · settings · security               │
└───────┬───────────────────────────────┬────────────────────────────┘
        │ utilityProcess                │ child_process.spawn (sin shell)
┌───────▼────────────┐        ┌─────────▼───────────────────────────┐
│ Worker de medición │        │ safe-exec: allowlist de ejecutables │
│ de Internet        │        │ (ping, tracert, powershell, iperf3) │
└────────────────────┘        └─────────────────────────────────────┘
```

Decisiones clave:

- **Las mediciones intensivas corren en `utilityProcess`** (proceso hijo de Electron), no en el main ni en el renderer. El main queda libre para IPC y la UI nunca se bloquea. Un worker caído no tira la aplicación.
- **El renderer nunca recibe nombres de comandos ni argumentos crudos.** Pide operaciones con nombre (`diagnostics.ping({ host, count })`); el main valida y construye el argv.
- **`safe-exec`** es el único punto que llama a `spawn`: ruta absoluta del ejecutable (`%SystemRoot%\System32\...`), `shell: false`, `windowsHide: true`, timeout obligatorio, límite de tamaño de salida y terminación del árbol de procesos (`taskkill /T /F`) al cancelar o al cerrar la app.
- **`core/` es lógica pura** (cálculo de jitter, parsers, validadores, interpretación de resultados, unidades). No importa Electron ni el SO, así que se prueba con `node:test` sin levantar Electron.
- **Proveedores intercambiables**: el motor de Internet implementa una interfaz `InternetProvider` (`listServers()`, `run(opts, signal, onProgress)`, `capabilities`). Cambiar de proveedor no toca la UI ni la persistencia. `capabilities` declara qué métricas entrega (p. ej. `jitter: false`) y la UI muestra "No medido por este motor" en lugar de un valor.

### 2.2 Seguridad de Electron (obligatoria desde la Fase 2)

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- Carga solo de archivos locales; CSP estricta: `default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'` (el renderer no hace red, la hace el main/worker).
- `will-navigate` y `setWindowOpenHandler` bloquean todo; los enlaces externos se abren con `shell.openExternal` solo para una allowlist de URL (documentación, licencias).
- `session.setPermissionRequestHandler` deniega todo (cámara, micrófono, geolocalización, etc.).
- IPC: allowlist de canales, `event.senderFrame` verificado, cada argumento validado por esquema (tipos, rangos, longitud). Lo que no valida se rechaza con `InvalidArgumentError`.
- Electron Fuses (`@electron/fuses`) en el empaquetado: desactivar `RunAsNode`, `EnableNodeCliInspectArguments`, `EnableNodeOptionsEnvironmentVariable`; activar la validación de integridad de ASAR.
- Ningún dato del usuario se envía a terceros sin consentimiento (ver §4.1: M-Lab publica los resultados).

### 2.3 Errores

Jerarquía única en `core/errors.js`: `VRaptorError` con `code` estable (`E_TIMEOUT`, `E_CANCELLED`, `E_DNS`, `E_TCP_REFUSED`, `E_TCP_UNREACHABLE`, `E_PERMISSION`, `E_PROCESS_FAILED`, `E_DB_UNAVAILABLE`, `E_INVALID_ARG`, `E_SERVER_UNREACHABLE`, `E_NO_CONNECTIVITY`), mensaje para el usuario (es) y `detail` técnico. El IPC serializa solo `{code, message, detail}`. El log técnico (archivo rotativo en `userData/logs`) no guarda IPs públicas completas ni resultados salvo en modo debug.

---

## 3. Estructura de directorios propuesta

```
V-RAPTOR/
├── package.json
├── README.md
├── LICENSE                       (a definir, §6)
├── docs/
│   ├── fase-1-especificacion.md  (este documento)
│   ├── arquitectura.md           (se crea en Fase 2, refleja código real)
│   ├── metodologia-medicion.md   (Fases 5–7)
│   ├── base-de-datos.md          (Fase 8)
│   └── dependencias.md           (registro: qué, por qué, versión, licencia)
├── src/
│   ├── main/
│   │   ├── main.js               ciclo de vida de la app
│   │   ├── window.js             BrowserWindow + webPreferences seguras
│   │   ├── security.js           CSP, navegación, permisos
│   │   ├── jobs.js               JobManager: ids, AbortController, timeouts, concurrencia
│   │   └── ipc/
│   │       ├── router.js         registro de canales + validación + mapeo de errores
│   │       └── handlers/         network.js, internet.js, lan.js, diagnostics.js,
│   │                             history.js, reports.js, settings.js
│   ├── preload/
│   │   └── preload.cjs           única superficie expuesta al renderer
│   ├── core/                     lógica pura, sin Electron ni SO
│   │   ├── errors.js
│   │   ├── validation.js         host, IP, puerto, rangos
│   │   ├── stats.js              media, mediana, percentiles, jitter
│   │   ├── units.js              bits/bytes, Mbps
│   │   └── interpret.js          interpretación técnica de diagnósticos
│   ├── platform/
│   │   ├── safe-exec.js          spawn controlado + kill tree
│   │   └── win32/                network-info.ps1, parsers de ping/tracert
│   ├── services/
│   │   ├── network-info.js
│   │   ├── internet/
│   │   │   ├── provider.js       interfaz + registro de proveedores
│   │   │   ├── worker.js         entrada del utilityProcess
│   │   │   └── providers/        un archivo/carpeta por proveedor aprobado
│   │   ├── lan/iperf3.js         runner + parser JSON (-J)
│   │   └── diagnostics/          ping.js, traceroute.js, dns.js, tcp.js, http.js
│   ├── persistence/
│   │   ├── db.js                 apertura, PRAGMAs, migraciones
│   │   ├── migrations/           001_init.sql, 002_...
│   │   └── repositories.js
│   ├── reports/                  csv.js, json.js, pdf.js (+ plantilla HTML)
│   └── renderer/
│       ├── index.html
│       ├── styles/               tokens.css (temas), base.css, components.css
│       ├── js/                   app.js, router.js, api.js, views/, components/
│       └── vendor/               chart.js copiado desde node_modules por script
├── resources/                    icon.ico, (iperf3 si se aprueba empaquetarlo)
└── tests/
    ├── unit/                     node:test sobre core/ y parsers
    ├── integration/              servicios reales (DNS, TCP, iperf3 en loopback)
    ├── fixtures/                 salidas reales de ping/tracert/PS en es-ES, en-US
    └── e2e/                      (Fase 9, si se aprueba Playwright)
```

Notas:
- Main y renderer en **ESM**; el preload es **CommonJS** porque los preloads con `sandbox: true` no admiten ESM.
- Sin bundler (webpack/vite): no hace falta con JS nativo y módulos ES.
- La carpeta existente `.dist/` está vacía; propongo eliminarla y usar `out/` (ignorado por git) para el empaquetado. **Confirmar si tiene otro propósito.**

---

## 4. Evaluación de motores

### 4.1 Medición de Internet

| Opción | Licencia / condiciones | Métricas | Servidores | Costo | Observaciones |
| --- | --- | --- | --- | --- | --- |
| **M-Lab NDT7** | Protocolo abierto, clientes oficiales Apache-2.0. Locate API v2 con tokens; existe registro de integraciones con mayor límite de uso. **Todos los resultados se publican como datos abiertos (incluida la IP del cliente).** | Download, upload, latencia (MinRTT de TCP_INFO del servidor), retransmisiones | Red global de M-Lab; Locate devuelve los cercanos con ubicación | 0 | Uso previsto para clientes de terceros. Requiere consentimiento explícito del usuario por la publicación de datos. Jitter y pérdida de paquetes no se entregan de forma directa. |
| Cloudflare (speed.cloudflare.com, `@cloudflare/speedtest` MIT) | La biblioteca es MIT, pero **no hay condiciones claras** para usar sus endpoints desde una app de terceros. Hay que verificarlo. | Down, up, latencia, jitter; pérdida solo con servidor TURN propio | Anycast; sin selección manual | 0 | Descartado hasta tener autorización explícita. |
| Ookla Speedtest CLI | EULA propietaria: redistribuirla o usarla comercialmente exige un acuerdo | Completo | Muy amplia | Licencia | Descartado sin acuerdo comercial. |
| LibreSpeed / servidor NDT propio | LGPL (LibreSpeed) / Apache (ndt-server) | Down, up, latencia, jitter | Los que administre el proyecto | VPS + tráfico | Opción para clientes empresariales y para resultados privados. |

**Recomendación:** implementar en la Fase 5 **un único proveedor, M-Lab NDT7**, con un cliente propio sobre el `WebSocket` nativo de Node dentro del `utilityProcess` (protocolo documentado, unas pocas centenas de líneas, cero dependencias) y validarlo contra el cliente oficial `ndt7-client-go`. Hacer explícito en la UI y en los reportes:
- "Jitter: no disponible con NDT7." Una alternativa honesta es medir la latencia en reposo con N conexiones TCP al mismo servidor antes de la prueba y calcular el jitter sobre esas muestras, documentando el método. **Decisión pendiente D3.**
- "Pérdida de paquetes: no medida." NDT7 es TCP; las retransmisiones no equivalen a pérdida de paquetes y no se presentarán como tal.
- Pantalla de consentimiento previa: "Los resultados y tu IP pública se publican como datos abiertos de M-Lab."

LibreSpeed/servidor propio queda como segundo proveedor futuro, con la interfaz ya preparada.

### 4.2 LAN: iperf3

- Licencia BSD-3. **ESnet no publica binarios oficiales para Windows**; los que circulan son de terceros (builds con Cygwin/MSYS2).
- Integración: `iperf3 -J` (salida JSON, sin parsear texto), con `-c/-s`, `-u`, `-R`, `-t` (1–60 s), `-P` (1–8), `-b` para UDP (con tope), puerto validado. Siempre se ejecuta vía `safe-exec`, con kill tree al cancelar.
- Modo servidor: el Firewall de Windows pedirá permiso la primera vez (diálogo del sistema, puede requerir admin). Hay que explicarlo antes de iniciar. El servidor se cierra al terminar o al cancelar, nunca queda residente.
- UI: "Esta prueba requiere V-RAPTOR o iperf3 en modo servidor en otro equipo." Una prueba contra el gateway no se presenta como throughput LAN.
- **Decisión pendiente D4:** empaquetar un build verificado (hash SHA-256 fijado, licencia incluida) o pedir al usuario la ruta de su iperf3.

### 4.3 Información de red en Windows

- `os.networkInterfaces()` (nativo) da IP, máscara, MAC e IPv6, pero **no** gateway, DNS, velocidad ni tipo de medio.
- Para eso: **un script PowerShell fijo** incluido en la app (`Get-NetAdapter`, `Get-NetIPConfiguration`, `Get-DnsClientServerAddress`) con `ConvertTo-Json`, ejecutado con `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File`. JSON en lugar de texto evita el problema de los Windows en otros idiomas. Costo: ~0,5–1 s por consulta, que se cachea y se refresca a pedido.
- Wi-Fi (SSID, señal, banda): `netsh wlan show interfaces` tiene **salida localizada**. Se parseará con fixtures en es/en y, si no es confiable, se mostrará "no disponible".
- Se descarta `systeminformation` (npm) porque usa los mismos comandos y agrega una dependencia grande.

### 4.4 Diagnóstico

| Herramienta | Implementación | Limitación documentada |
| --- | --- | --- |
| Ping | `ping.exe` del sistema (ICMP crudo requiere privilegios en Node). Parser tolerante al idioma (`TTL=`, `[=<]\d+ms`) | Resolución de 1 ms en Windows. Sin respuesta ICMP ≠ host caído |
| Traceroute | `tracert.exe -d -h N -w ms` | Saltos con `*` = sin respuesta ICMP, no necesariamente una falla |
| DNS | `node:dns` (`Resolver` con servidor elegido; `lookup` = resolución del SO) | Distingue NXDOMAIN, SERVFAIL, timeout y servidor inalcanzable |
| TCP | `node:net` con `process.hrtime` | Distingue ECONNREFUSED (host vivo, puerto cerrado), timeout (filtrado/firewall) y EHOSTUNREACH/ENETUNREACH |
| HTTP(S) | `node:https`/`fetch` con tiempos por fase (DNS, TCP, TLS, TTFB) | Solo HEAD/GET a URL validadas por el usuario |
| Diagnóstico guiado | Secuencia: adaptador → gateway → DNS → TCP 443 a destinos conocidos → HTTP | Interpretación basada en reglas, explicada en el resultado |

Límites para evitar abuso: un destino por prueba, ping ≤ 100 paquetes, intervalo ≥ 200 ms, tracert ≤ 30 saltos, sin rangos de IP.

**Jitter (método propuesto):** media del valor absoluto de las diferencias entre RTT consecutivos, `J = Σ|RTTᵢ − RTTᵢ₋₁| / (n−1)`. Se documenta junto al resultado. Se descarta la variante suavizada de RFC 3550 por ser menos intuitiva para el usuario. **Confirmar (D3).**

### 4.5 Persistencia: SQLite

| Opción | Pros | Contras |
| --- | --- | --- |
| **`node:sqlite`** (integrado en Node 22.5+; Electron 45 trae Node 24) | Cero dependencias, sin módulos nativos ni rebuild | API marcada como experimental/RC en Node; hay que verificar que esté habilitada en el binario de Electron |
| `better-sqlite3` | Madura y muy usada, MIT | Módulo nativo: hay que recompilarlo para cada versión de Electron (`@electron/rebuild`) |
| `sql.js` (WASM) | Sin nativos | Base en memoria, persistencia manual, peor para historial |

**Recomendación:** `node:sqlite` si la prueba de concepto de la Fase 2 confirma que funciona en el main de Electron 45 en Windows; si no, `better-sqlite3`. El acceso queda detrás de `persistence/db.js`, así que cambiar de opción no afecta al resto.

Esquema inicial (borrador): `schema_version`, `tests` (id, type `internet|lan|diagnostic`, tool, started_at, duration_ms, status, error_code, interface_id, server_json, params_json), `internet_results`, `lan_results`, `diagnostic_results`, `settings`. Migraciones numeradas, dentro de una transacción, con versión registrada.

---

## 5. Dependencias propuestas

| Paquete | Tipo | Motivo | Licencia | Alternativa nativa |
| --- | --- | --- | --- | --- |
| `electron` (45.x) | dev | Runtime | MIT | — |
| `chart.js` (4.x) | runtime (vendorizado) | Gráficos de historial y throughput | MIT | Canvas/SVG a mano: más código y más errores |
| Empaquetador: `electron-builder` **o** Electron Forge | dev | Instalador Windows | MIT | — (**D6**) |
| `@electron/fuses` | dev | Endurecer el binario | MIT | — |
| `better-sqlite3` | runtime, **condicional** | Solo si falla `node:sqlite` | MIT | `node:sqlite` |
| iperf3 (binario) | recurso, **condicional** | Throughput LAN | BSD-3 | — (**D4**) |
| Playwright | dev, **condicional (Fase 9)** | E2E de Electron | Apache-2.0 | Pruebas manuales |

Pruebas unitarias e integración con **`node:test`** (integrado). PDF con **`printToPDF`** de Electron (integrado). Cada versión se fija en `package-lock.json` y se registra en `docs/dependencias.md`.

---

## 6. Riesgos técnicos

| # | Riesgo | Impacto | Mitigación |
| --- | --- | --- | --- |
| R1 | `node:sqlite` no disponible o inestable en Electron | Medio | Prueba de concepto en la Fase 2; plan B con `better-sqlite3` |
| R2 | Salidas localizadas de `ping`/`tracert`/`netsh` | Alto | JSON vía PowerShell donde sea posible; parsers con fixtures multi-idioma; "no disponible" antes que un dato erróneo |
| R3 | Cambios en las políticas o límites de M-Lab (tokens, cuotas) | Medio | Interfaz de proveedor; registrar la integración; manejo explícito de `E_SERVER_UNREACHABLE` y 429 |
| R4 | Privacidad: M-Lab publica la IP y los resultados | Alto (legal/confianza) | Consentimiento explícito y revocable; alternativa con servidor propio |
| R5 | iperf3 para Windows sin binario oficial | Medio | Build verificado por hash o ruta provista por el usuario; validar contra la versión de Linux |
| R6 | Firewall de Windows en modo servidor iperf3 | Medio | Explicación previa; sin reglas permanentes; documentar |
| R7 | Procesos huérfanos (iperf3, ping, PowerShell) | Medio | Kill tree en cancelación, `before-quit` y caída del worker; pruebas específicas |
| R8 | Precisión de la medición con un cliente NDT7 propio | Alto | Validación cruzada con `ndt7-client-go` y otro medidor; documentar la dispersión aceptable |
| R9 | Firma de código: sin certificado, SmartScreen advierte | Medio (distribución) | Evaluar en la Fase 10 (certificado OV/EV o Azure Trusted Signing) |
| R10 | El throughput en Wi-Fi varía mucho entre pruebas | Bajo | Mostrar la variabilidad; recomendar repetir y usar cable para la referencia |

---

## 7. Decisiones pendientes (requieren su aprobación)

| ID | Decisión | Recomendación |
| --- | --- | --- |
| **D1** | ¿Se aprueban el alcance (§1) y lo que queda fuera? | Sí, tal como está |
| **D2** | Proveedor de Internet para la 1.0 | M-Lab NDT7 con cliente propio y consentimiento; servidor propio como opción futura |
| **D3** | Jitter: ¿medirlo con sondas TCP propias antes de NDT7 o mostrarlo como "no disponible"? ¿Se aprueba la fórmula de §4.4? | Sondas TCP propias, con el método documentado |
| **D4** | iperf3: ¿empaquetado o ruta provista por el usuario? | Ruta del usuario en la 1.0 (menos riesgo legal y de soporte); empaquetarlo después |
| **D5** | SQLite: `node:sqlite` con plan B `better-sqlite3` | Aprobar la prueba de concepto en la Fase 2 |
| **D6** | Empaquetador: electron-builder (NSIS, instalación por usuario) o Electron Forge (Squirrel/WiX) | electron-builder + NSIS por usuario |
| **D7** | Idioma de la UI: ¿solo español o es/en con i18n desde el inicio? | Español, con textos centralizados para poder traducir después |
| **D8** | Licencia del proyecto (propietaria / MIT / GPL…) | Su decisión. Afecta el uso de componentes LGPL |
| **D9** | ¿Qué es la carpeta `.dist/`? ¿Se puede eliminar? | Eliminarla; empaquetar en `out/` |
| **D10** | ¿Destinos por defecto del diagnóstico guiado (p. ej. DNS públicos 1.1.1.1 / 8.8.8.8 y TCP 443)? | Sí, configurables, solo pruebas ligeras |

---

## 8. Plan de la Fase 2 (si se aprueba)

1. `package.json`, Electron 45 fijado, scripts `start`/`test`.
2. `main.js`, `window.js`, `security.js` con toda la configuración de §2.2.
3. `preload.cjs` + `ipc/router.js` con un único canal de prueba real (`app.getInfo` → versiones de Electron/Node/Chrome).
4. `safe-exec.js` + JobManager con pruebas de cancelación y kill tree.
5. Prueba de concepto de `node:sqlite` en el main (D5).
6. Pruebas: `node:test` para validación y errores; verificación manual de que el renderer no tiene acceso a `require`, `process` ni `ipcRenderer`.

Criterio de cierre de la Fase 2: la app abre en Windows 10/11, la auditoría de `webPreferences` pasa, todas las pruebas están en verde y la prueba de concepto de SQLite está documentada.
