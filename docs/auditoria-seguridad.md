# Auditoría de seguridad

> Fase 9 · 2026-11-26 · V-RAPTOR 0.1.0 · Electron 45.5.0

## 1. Lista de verificación de seguridad de Electron

Referencia: <https://www.electronjs.org/docs/latest/tutorial/security>.

| # | Recomendación | Estado | Cómo se cumple | Verificación automática |
| --- | --- | --- | --- | --- |
| 1 | Cargar solo contenido seguro | Cumple | La interfaz se sirve desde `app://vraptor` (archivos locales). El renderer no accede a la red: CSP `connect-src 'none'` y filtro `webRequest`. | Autoverificación: fetch externo bloqueado |
| 2 | Sin integración de Node en el renderer | Cumple | `nodeIntegration: false`, también en workers y subframes | Autoverificación y prueba de humo |
| 3 | Aislamiento de contexto | Cumple | `contextIsolation: true` | Autoverificación y prueba de humo |
| 4 | Sandbox | Cumple | `sandbox: true` en la ventana principal y en la ventana del PDF | Autoverificación y prueba de humo |
| 5 | Manejar las solicitudes de permisos | Cumple | Todos los permisos se deniegan, en la sesión principal y en la del PDF | Prueba unitaria (`security.test.js`) |
| 6 | No deshabilitar `webSecurity` | Cumple | `webSecurity: true` | Autoverificación |
| 7 | Política de seguridad de contenido (CSP) | Cumple | Cabecera y `<meta>`: `default-src 'none'`, `script-src 'self'`, sin `unsafe-inline` ni `unsafe-eval` | Prueba unitaria y consola sin violaciones |
| 8 | Sin `allowRunningInsecureContent` | Cumple | `false` | — |
| 9 | Sin funciones experimentales | Cumple | `experimentalFeatures: false` | — |
| 10 | Sin `enableBlinkFeatures` | Cumple | No se usa | Búsqueda en el código |
| 11–12 | `<webview>` | Cumple | `webviewTag: false` y `will-attach-webview` bloqueado | Prueba unitaria |
| 13 | Limitar la navegación | Cumple | `will-navigate` y `will-redirect` solo permiten `app://vraptor` | Autoverificación: navegación externa bloqueada |
| 14 | Limitar ventanas nuevas | Cumple | `setWindowOpenHandler` → `deny` | Autoverificación: `window.open` bloqueado |
| 15 | `shell.openExternal` solo con contenido confiable | Cumple | Lista fija de 3 URL de M-Lab; cualquier otra se rechaza | Autoverificación |
| 16 | Versión actual de Electron | Cumple | 45.5.0, estable vigente al 2026-11-26 | — |
| 17 | Validar el remitente de los mensajes IPC | Cumple | `event.senderFrame.url` debe ser de `app://vraptor` | Prueba unitaria (`router.test.js`) |
| 18 | Evitar `file://`; usar un protocolo propio | Cumple | Protocolo `app://` con protección contra path traversal y lista de tipos MIME | Prueba unitaria (`app-protocol.test.js`) |
| 19 | Fuses de Electron | Cumple | Ver §3 | Prueba de empaquetado |
| 20 | No exponer las API de Electron al contenido | Cumple | El preload expone funciones con nombre fijo, congeladas; ni `ipcRenderer` ni objetos de Node | Prueba unitaria y autoverificación |

## 2. Revisión del código

### Búsquedas automáticas

Sobre `src/`, excluida la biblioteca de terceros en `vendor/`.

| Búsqueda | Resultado |
| --- | --- |
| `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function` | Ningún uso. Todo el DOM se crea con `textContent` y nodos (`dom.js`). |
| `child_process`, `spawn`, `execFile`, `execSync` fuera de `safe-exec.js` | Ninguno |
| `shell.openExternal` | Solo con la lista fija |
| Escrituras a disco | Configuración (escritura atómica), base de datos, registro técnico y exportación, esta última solo en la ruta elegida en el diálogo nativo |

### Superficie IPC

Hay 25 canales, todos con validador de esquema cerrado. No se aceptan propiedades desconocidas, y hay límites de longitud y de rango:

`app:getInfo` · `app:openExternal` · `settings:get/update` · `network:getSnapshot/checkConnectivity` · `internet:getState/setConsent/listServers/start/cancel` · `lan:getState/chooseIperf/clearIperf/startClient/startServer/cancel` · `diag:getState/run/cancel` · `history:list/get/delete/export`.

**Decisiones de diseño relevantes:**

- **Rutas de archivo:** la interfaz nunca envía rutas. iperf3 y la exportación usan los diálogos nativos de Windows, abiertos desde el proceso principal.
- **Procesos externos:** solo los de una lista de herramientas por ruta absoluta, sin shell, con timeout, límite de salida y terminación del árbol de procesos. iperf3, elegido por el usuario, se verifica con `--version` antes de usarlo.
- **SQL:** los nombres de tabla salen de una lista fija y todos los valores van como parámetros.
- **Destinos de red:**
  - LAN: solo direcciones locales; un nombre se resuelve antes de la prueba y se rechaza si alguna de sus direcciones no es local.
  - Diagnóstico: un único destino por prueba, sin rangos ni barridos de puertos.
- **Datos exportados:** el CSV neutraliza las fórmulas; el PDF se arma en una ventana sin JavaScript, con todo el texto escapado.

### Dependencias

| Ámbito | Resultado de `npm audit` | Tratamiento |
| --- | --- | --- |
| Producción (`ws`) | 0 vulnerabilidades | — |
| Desarrollo (herramientas de empaquetado) | 9 de severidad moderada, todas por `minimatch` 7–11 (GHSA-g3hv-75wg-m249, denegación de servicio con patrones maliciosos) dentro de `electron-builder` | **Riesgo aceptado.** No se distribuye con la app y solo procesa los patrones de nuestra propia configuración. `npm audit fix --force` rompería `electron-builder`. Se revisará al actualizarlo. |

## 3. Endurecimiento del ejecutable (fuses)

Se aplican al empaquetar (`electronFuses` en `package.json`) y la prueba `npm run test:package` los verifica leyéndolos del ejecutable:

| Fuse | Valor | Efecto |
| --- | --- | --- |
| `RunAsNode` | deshabilitado | `ELECTRON_RUN_AS_NODE` no convierte `V-RAPTOR.exe` en un intérprete de Node. **Verificado ejecutándolo**: arranca la app en lugar de ejecutar el código. |
| `EnableNodeOptionsEnvironmentVariable` | deshabilitado | Se ignora `NODE_OPTIONS` |
| `EnableNodeCliInspectArguments` | deshabilitado | Sin `--inspect` |
| `EnableEmbeddedAsarIntegrityValidation` | habilitado | Si el `app.asar` se modifica, la app no lo carga |
| `OnlyLoadAppFromAsar` | habilitado | No carga código fuera del ASAR |
| `EnableCookieEncryption` | habilitado | Cookies cifradas |
| `GrantFileProtocolExtraPrivileges` | deshabilitado | `file://` sin privilegios adicionales |

**En la app empaquetada:** las herramientas de desarrollo están deshabilitadas (verificado: se piden y no se abren) y la autoverificación no se puede activar.

## 4. Correcciones derivadas de esta auditoría

| Hallazgo | Corrección |
| --- | --- |
| Sin registro técnico persistente (§8) | `src/main/logger.js`: `%APPDATA%\V-RAPTOR\logs\v-raptor.log`, con rotación al superar 1 MiB. Solo eventos técnicos: no se registran resultados, IP públicas, SSID ni rutas del usuario. |
| Sin recuperación ante caídas (§9) | Si el renderer se cae, se registra y se recarga (como máximo 3 veces por minuto). Las caídas de procesos auxiliares y las excepciones no controladas se registran y la app sigue funcionando. |
| `chart.js` figuraba como dependencia de producción | Pasó a desarrollo: solo se usa como copia en `src/renderer/vendor`, y ya no se empaqueta en `node_modules`. |

## 5. Riesgos residuales

| Riesgo | Mitigación actual | Pendiente |
| --- | --- | --- |
| Ejecutable sin firma digital: Windows SmartScreen advierte al usuario | — | Fase 10: certificado de firma de código |
| El usuario elige un `iperf3.exe` malicioso | Diálogo nativo; verificación de `--version`; sin shell; argumentos construidos por V-RAPTOR | Opcional: verificar el hash de builds conocidos |
| Procesos hijos (ping, tracert, iperf3, PowerShell) huérfanos si V-RAPTOR muere de forma abrupta | Terminación del árbol al cancelar, por timeout y al cerrar la app | Job Objects de Windows (requiere código nativo), si hiciera falta |
| Configuración, base de datos y registro sin cifrar | No contienen credenciales ni datos de terceros | — |
| Servicio externo M-Lab | Consentimiento; límite diario; solo URL `wss://*.measurement-lab.org` | Política de privacidad publicada (requisito de M-Lab) |
