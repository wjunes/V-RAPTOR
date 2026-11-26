# Arquitectura implementada

> Describe solo lo que existe en el código. Actualizado al cierre de la Fase 5 (2026-11-26).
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
│   ├── safe-exec.js      único punto que ejecuta procesos externos
│   └── win32/network-info.ps1   script fijo de solo lectura (CIM + netsh)
├── services/
│   ├── network-info/     index.js (ejecución, deduplicación) · parse.js (interpretación pura)
│   ├── connectivity.js   comprobación DNS + TCP 443 e interpretación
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

## Interfaz (Fase 3)

- **Secciones:** Panel, Internet, Red local, Diagnóstico, Adaptadores, Historial, Configuración y Acerca de. Las secciones de módulos no implementados muestran "Módulo no implementado todavía", la fase en que llegan y su alcance, sin datos.
- **Origen de cada dato:** toda tarjeta de métrica lleva la etiqueta `SO`, `Medido` o `Usuario` (§1.3 de la especificación). Si un valor no está disponible, la tarjeta muestra el motivo y nunca un valor de relleno.
- **Panel:** el único dato real es la velocidad contratada que declara el usuario. Las tarjetas de red (Fase 4) y de medición (Fase 5) indican qué módulo las alimentará.
- **Tema:** el usuario elige Sistema, Claro u Oscuro. El main aplica `nativeTheme.themeSource`, Chromium lo refleja en `prefers-color-scheme` y el CSS cambia solo con media queries. No hay JS de tema en el renderer ni parpadeo al abrir, y la ventana nativa usa el mismo tema.
- **Configuración:** se guarda en `userData/settings.json` con un esquema cerrado (tema y velocidad contratada de bajada y subida en Mbps, o `null`). La escritura es atómica. Si el archivo está dañado se respalda como `.corrupt` y se usan los valores por defecto, y las claves inválidas se descartan una por una.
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

- **Procesos huérfanos ante cierre abrupto:** `safe-exec` termina el árbol de procesos al cancelar, por timeout y con `killAll()`. Pero si V-RAPTOR muere de forma abrupta (p. ej. desde el Administrador de tareas), Windows no termina a los hijos. Resolverlo requiere Job Objects (API nativa); se evaluará si aparece en la práctica.
- **Procesos huérfanos de medición:** si el proceso principal muere de forma abrupta, Electron termina sus `utilityProcess`. Los procesos de `safe-exec` siguen teniendo la limitación ya descrita.
- **Requisitos de M-Lab pendientes para distribuir:** política de privacidad publicada y, si el uso es comercial, contacto con M-Lab. Ver la sección Prueba de Internet.
- **Logging:** los errores internos van a la consola del main. El log rotativo en `userData/logs` queda pendiente.
- **Fuses y firma:** `@electron/fuses` y la firma de código se aplican en el empaquetado (Fases 9–10).
- **`node:sqlite` experimental:** Node todavía lo marca como experimental. Se fija la versión de Electron y se cubre con pruebas para detectar cambios de API al actualizar.
