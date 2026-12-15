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

Hay 118 canales (2026-12-15, con los de topología de la fase 12, los de SNMP del bloque 11, los de monitoreo de la fase 13, los Wi-Fi y del informe para el cliente de la fase 14, los dos de la correlación de 15.6 y los ocho `intel:*` de las APIs de 15.8.2), todos con validador de esquema cerrado. No se aceptan propiedades desconocidas, y hay límites de longitud y de rango:

`app:getInfo` · `app:openExternal` · `settings:get/update` · `network:getSnapshot/checkConnectivity` · `internet:getState/setConsent/listServers/start/cancel` · `lan:getState/chooseIperf/clearIperf/startClient/startServer/cancel` · `diag:getState/run/cancel` · `history:list/get/delete/export` · `topo:getState/suggestScopes/previewScope/start/cancel/listNetworks/createNetwork/updateNetwork/deleteNetwork/listDevices/listRuns/getMap/exportMap/getSegmentation/saveSegment/deleteSegment/updateDevice/listProfiles/updateProfile/resetProfile/listProposals/createProposal/getProposal/updateProposal/validateProposal/saveProposalVersion/suggestAddressing/suggestAssignment/getSecurity/getProposalSecurity/setFindingStatus/startIsolation/startSnmp/listSnmpRuns/getSnmpRun/simulate/acceptProposal/withdrawAcceptance/generatePlan/listPlans/getPlan/exportPlan/exportArchitecture/exportTable/compareRuns/listBaseline/approveBaseline/removeBaseline/listEvents/setEventStatus/getMonitorSummary/listSchedules/createSchedule/updateSchedule/deleteSchedule/exportComparison` · `snmp:getStorage/listCredentials/createCredential/updateCredential/deleteCredential` · `wifi:getState/scan/cancel/listScans/getScan/deleteScan/listLocations/listSsids/addSsid/updateSsid/removeSsid/listApprovals/approveBssid/removeApproval/analysis/exportScan/exportCoverage` · `report:getContext/listCandidates/saveDraft/preview/generate/listGenerated`. Los SSID se validan por bytes (hasta 32 en UTF-8, sin caracteres de control) y los BSSID por formato; el punto de medición, hasta 80 caracteres. `wifi:analysis` exige una red o un escaneo, no los dos; las exportaciones Wi-Fi aceptan solo los formatos de una lista cerrada y la ruta se elige en el diálogo del proceso principal. El informe para el cliente acepta solo las secciones conocidas (booleanos), un período con días válidos y el comienzo no posterior al final, hasta 500 pruebas por tipo (ids), conclusiones de hasta 10 000 caracteres y los formatos PDF, Markdown y JSON; la ruta también la elige el diálogo. Las pruebas marcadas fuera del período no entran aunque se envíen. «Elaborado por» (`reportAuthor` en la configuración) admite hasta 120 caracteres, sin caracteres de control. El documento de una propuesta llega con un esquema cerrado propio (claves con formato fijo, listas y textos con límites). La verificación de aislamiento acepta solo direcciones privadas (no de enlace local ni públicas), puertos de 1 a 65535 sin repetir, hasta 32 destinos, 16 puertos por destino y 256 pruebas, y exige la autorización. La simulación no escribe; aceptar solo marca una versión de la propuesta, y el proceso principal vuelve a simularla antes (no confía en lo que muestra la interfaz). Generar un plan también vuelve a simular la versión aceptada. Las exportaciones de topología aceptan solo formatos y tipos de tabla de una lista cerrada; la ruta se elige en el diálogo del proceso principal.

**Decisiones de diseño relevantes:**

- **Rutas de archivo:** la interfaz nunca envía rutas. iperf3 y la exportación usan los diálogos nativos del sistema, abiertos desde el proceso principal.
- **Procesos externos:** solo los de una lista de herramientas por ruta absoluta, sin shell, con timeout, límite de salida y terminación del árbol de procesos. iperf3, elegido por el usuario, se verifica con `--version` antes de usarlo.
- **SQL:** los nombres de tabla salen de una lista fija y todos los valores van como parámetros.
- **Destinos de red:**
  - LAN: solo direcciones locales; un nombre se resuelve antes de la prueba y se rechaza si alguna de sus direcciones no es local.
  - Diagnóstico: un único destino por prueba, sin rangos ni barridos de puertos.
  - Relevamiento de topología: solo direcciones privadas, máximo 1024 por relevamiento, autorización obligatoria y registrada, concurrencia y ritmo limitados. El alcance solo admite los caracteres de una dirección.
- **Datos del usuario en topología:** la edición de un equipo solo acepta los campos `user_*` (nombre, tipo, criticidad, notas); los campos observados no se pueden escribir desde la interfaz. Los segmentos se validan (CIDR sin bits de host, gateway dentro de la subred, VLAN 1–4094) en el proceso principal.
- **Datos exportados:** el CSV neutraliza las fórmulas; el PDF se arma en una ventana sin JavaScript, con todo el texto escapado. El HTML del PDF (y del PNG del mapa) se escribe en una carpeta temporal propia (`mkdtemp`) que se borra al terminar; la sesión aislada de esa ventana solo permite URL `data:` y la URL `file:` exacta del documento en generación, y la CSP del documento (`default-src 'none'`) impide cargar cualquier otra cosa. El Markdown escapa los caracteres de formato. La exportación anonimizada quita MAC, nombres de equipos, notas, cliente y ubicación; la Wi-Fi y el informe para el cliente, además, SSID, BSSID y puntos de medición, y el informe también «Elaborado por» (las conclusiones del técnico pasan por los mismos reemplazos). El encabezado del PDF del informe (nombre de la red) se escapa. Del informe generado se guarda solo el SHA-256, no una copia; el registro de actividad no copia las conclusiones.

- **SNMP (fase 12, bloque 11; versión 1.3.0):** `net-snmp` solo se usa a través de `services/snmp/client.js`, que expone lectura y nada más (sin SET, traps, informes, agentes ni receptores; lo verifica una prueba estática). Destinos solo como IP literal de red local; ritmo, límite de valores y cancelación en el cliente. Los errores no llevan el mensaje de `net-snmp` (podría incluir la comunidad): solo un motivo fijo. Un paquete malformado no puede terminar el proceso (oyente de `error` en la sesión). El socket UDP es solo de cliente; no se escucha en el puerto 161 ni en el 162. Desde 1.6.0 (fase 15, bloque 15.3), el contexto SNMPv3 por consulta se valida (texto imprimible de hasta 32 caracteres, solo con SNMPv3) y no cambia ni el ritmo ni el límite de valores del equipo. Desde el bloque 15.5, con SNMPv2c, la comunidad indexada (`comunidad@<VLAN>`, para la tabla de reenvío de cada VLAN en Cisco) se valida igual (VLAN de 1 a 4094, solo con SNMPv2c), se arma solo para esa consulta y la sesión vuelve a la comunidad sola al terminar, también si la consulta falla. No se guarda ni se registra. Las lecturas por VLAN de un equipo son 128 como máximo y comparten el mismo ritmo y el mismo límite de valores.
- **Cliente HTTPS de las APIs (fase 15, bloque 15.8.1; versión objetivo 1.7.0):** `services/api/client.js`, sin dependencias nuevas (`node:https`, `node:tls`, `node:crypto`).
  - Solo GET, a las rutas que declara el adaptador y con los parámetros de consulta que declara cada ruta. Sin cuerpo y sin seguir redirecciones. Solo `https:` a una IP literal local, TLS 1.2 como mínimo.
  - **Huella fijada en lugar de la cadena (decisión E-D1 de la fase 15):** los equipos usan certificados autofirmados o de una autoridad del fabricante, emitidos a un nombre. La conexión se abre con `rejectUnauthorized: false`; la petición recién se arma, sobre ese mismo socket, si el certificado presentado tiene exactamente la huella SHA-256 que aceptó el usuario y está dentro de sus fechas de validez. Si no, se cierra sin enviar nada. Sin huella aceptada no se conecta. Leer la huella para mostrarla hace solo el saludo TLS, sin petición ni credencial.
  - Límites: 10 s, 5 MB por respuesta (también sin `Content-Length`), una petición a la vez por equipo, pausa entre peticiones, cancelación.
  - Los errores tienen un motivo fijo y no repiten el cuerpo, los encabezados ni la credencial. El cuerpo crudo no sale del cliente.
  - Prueba estática (`tests/unit/api-client.test.js`): los únicos módulos con red HTTP, TLS o WebSocket son el cliente de la API, el diagnóstico HTTP y la prueba de Internet; ningún archivo usa POST, PUT, PATCH ni DELETE; el cliente de la API y el diagnóstico solo usan GET sin cuerpo; `rejectUnauthorized: false` aparece solo en esos dos (el diagnóstico no envía credenciales e informa el estado del certificado); el renderer no importa el cliente.
- **Credenciales de API y huellas TLS (fase 15, bloque 15.8.2):**
  - El token o la contraseña se cifran con el mismo almacén seguro que las credenciales SNMP y solo se descifran en el proceso principal (`resolve`). Sin almacén seguro no se guardan. La interfaz recibe nombre, equipo, tipo, usuario y puerto; nunca el secreto.
  - Canales `intel:*` con esquema cerrado: adaptador de una lista cerrada (`juniper`, `fortinet`), secreto imprimible de hasta 512 caracteres, IP con solo dígitos hexadecimales, puntos y «:», huella de 64 hexadecimales en minúsculas. Los errores de validación no repiten el valor.
  - **Leer la huella** (`intel:probeCertificate`): solo IP privada o de enlace local (el bucle local, solo en la autoverificación); hace solo el saludo TLS, sin petición ni credencial.
  - **Aceptar la huella** (`intel:acceptTlsPin`): exige que el usuario marque que la comparó con la del equipo, y el proceso principal vuelve a leer el certificado: si el equipo ya no presenta esa huella, no se acepta. Aceptarla o cambiarla queda en el registro de actividad, con la huella anterior.
  - Las consultas llegan con los adaptadores (15.9).
- **Consulta por API (fase 15, bloque 15.9.1):** `services/api/run.js` y `startApi` en `main/topology.js`. Desde 15.9.3.2, canal `topo:startApi` con esquema cerrado: la interfaz envía solo la IP, el id de la credencial y la autorización (hasta 32 destinos); el secreto nunca pasa por el renderer. `topo:listApiRuns` y `topo:getApiRun` devuelven lo normalizado y el resumen de cada equipo, sin secretos (lo verifica la autoverificación). Desde 15.9.3.1, lo leído se muestra en el inventario (sin secretos: la credencial va por nombre) y los nombres que da la API se anonimizan en las exportaciones como los de SNMP.
  - Solo las rutas GET que declara el adaptador, en el orden y con el plan del adaptador; la lista cerrada de Junos tiene diez RPC de consulta (`/rpc/get-…`) y la de FortiOS (15.9.2), ocho rutas `/api/v2/monitor/…` y `/api/v2/cmdb/…`. Ninguna excepción de método: Junos acepta GET para las RPC de consulta.
  - El único parámetro de FortiOS es `vdom`, validado al guardar la credencial (1 a 31 letras, números, `_` o `-`) y con un `CHECK` en la base; el cliente lo codifica en la URL. El token nunca va en la URL.
  - Destinos: IP privada (el bucle local solo en la autoverificación y las pruebas), hasta 32, cada uno con una credencial de API de la red. La credencial se descifra solo en el proceso principal y solo para esa corrida.
  - Sin huella TLS aceptada para esa IP y ese puerto, ese equipo no se consulta: el cliente no conecta.
  - La autorización (quién autorizó y la confirmación) queda en el registro de actividad antes de enviar nada, con la IP, el puerto, el nombre de la credencial, el adaptador y si tenía huella; nunca el secreto.
  - Credencial rechazada, TLS o sin conexión cortan la lectura de ese equipo: no se insiste con las demás rutas.
  - Se guarda solo lo normalizado. El cuerpo crudo, los encabezados y la credencial no llegan a la base ni al registro (lo verifica la prueba de integración).
- **Credenciales SNMP (bloque 11.2):**
  - Los secretos se cifran con `safeStorage` (DPAPI en Windows, llavero en Linux) antes de llegar a la base, y solo se descifran en el proceso principal para consultar un equipo.
  - Sin almacén seguro (o en Linux con `basic_text`) no se guardan (S-D4).
  - La interfaz recibe nombre, versión, usuario, nivel y protocolos; nunca el secreto. Para cambiarlo, se escribe de nuevo.
  - Los canales tienen esquema cerrado (sin SNMPv1 ni AES-192, solo caracteres imprimibles) y los errores de validación no repiten el valor recibido.
  - El registro de actividad anota crear, cambiar y borrar sin el secreto.
  - Lo verifican las pruebas unitarias con un doble de `safeStorage` y la autoverificación con el real.
- **Corrida SNMP (bloque 11.3):**
  - Solo destinos privados, como IP literal; hasta 32, sin repetir.
  - Autorización obligatoria, registrada antes de enviar nada, con la credencial de cada destino por nombre.
  - Un equipo a la vez, con los límites de la §4 (2 s y 1 reintento, 20 ms entre pedidos, GETBULK de 20, 50 000 valores por equipo) y 10 minutos por corrida. Cancelable.
  - Las credenciales se descifran antes de empezar y solo en memoria del proceso principal. Una credencial sin guardar no se escribe en ningún lado.
  - Lo guardado (detalle de la corrida y observaciones) no incluye secretos; para el hallazgo de comunidad por defecto se guarda solo un indicador.
- **Relevamientos programados (fase 13, bloque 13.4):**
  - El temporizador vive en el proceso principal y solo corre con la app abierta: no se instala ningún servicio ni tarea del sistema, y la app no arranca sola.
  - Cada corrida usa el mismo código que la manual (`runDiscovery`, `safe-exec`, límites, cancelación). El alcance y los métodos salen del relevamiento de referencia y no se pueden cambiar desde la interfaz (`topo:updateSchedule` solo pausa, reanuda o cambia el intervalo).
  - La autorización es obligatoria y queda registrada con el intervalo y la vigencia (máximo 90 días). Cada corrida lleva la autorización de la programación y su identificador.
  - Antes de cada corrida se verifica que este equipo está en la misma red (subred del alcance y MAC del gateway del relevamiento de referencia). Si no coincide, la corrida se omite y queda registrada.
  - La notificación del sistema (`Notification` de Electron) dice solo la cantidad de cambios y el nombre de la red, sin direcciones ni equipos. Se desactiva en Configuración.

### Dependencias

| Ámbito | Resultado de `npm audit` | Tratamiento |
| --- | --- | --- |
| Producción (`ws`, `net-snmp`, `asn1-ber`, `smart-buffer`) | 0 vulnerabilidades (2026-12-11) | — |
| Desarrollo (herramientas de empaquetado) | 6 de severidad moderada (2026-11-27; 9 en la fase 9), todas por `minimatch` 7–11 (GHSA-g3hv-75wg-m249, denegación de servicio con patrones maliciosos) dentro de `electron-builder` | **Riesgo aceptado.** No se distribuye con la app y solo procesa los patrones de nuestra propia configuración. `npm audit fix --force` rompería `electron-builder`. Se revisará al actualizarlo. |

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
| Procesos hijos (ping, tracert/traceroute, iperf3, PowerShell, ip, nmcli) huérfanos si V-RAPTOR muere de forma abrupta | Terminación del árbol al cancelar, por timeout y al cerrar la app (en Linux, del grupo de procesos) | Job Objects de Windows o `PR_SET_PDEATHSIG` en Linux (requieren código nativo), si hiciera falta |
| Paquete `.deb` sin firma ni repositorio apt | Uso personal; se publica el SHA-256 | Firmar y publicar en un repositorio si se distribuye |
| Configuración, base de datos y registro sin cifrar | No contienen credenciales (las SNMP van cifradas con safeStorage). Desde la fase 14 la base guarda SSID y BSSID de redes vecinas vistas en los escaneos: datos de terceros que se difunden en cualquier caso por radio; nunca los IE en crudo; las exportaciones los anonimizan | Retención o borrado por antigüedad, si el tamaño lo pide |
| `wifi-scan.ps1` compila código P/Invoke con `Add-Type` (el compilador de .NET Framework corre como hijo de PowerShell) | Código fijo dentro del script, sin datos del usuario; solo llama a funciones de lectura de `wlanapi.dll` (`WlanOpenHandle`, `WlanEnumInterfaces`, `WlanScan`, `WlanGetNetworkBssList`, `WlanFreeMemory`, `WlanCloseHandle`); terminación del árbol al cancelar | — |
| Servicio externo M-Lab | Consentimiento; límite diario; solo URL `wss://*.measurement-lab.org` | Política de privacidad publicada (requisito de M-Lab) |

## 6. Linux (Fase 11)

Revisión de la adaptación a Linux · 2026-11-27 · Ubuntu 24.04.5 · Electron 45.5.0.

| Aspecto | Resultado | Verificación |
| --- | --- | --- |
| Lista de verificación de Electron (§1) | Sin cambios: el código de la ventana, la sesión, el protocolo, la CSP y el IPC es el mismo en ambas plataformas | Autoverificación de Electron en Linux en verde |
| Sandbox de Chromium en desarrollo | Activo sin `--no-sandbox`: el renderer corre con seccomp en modo filtro y en su propio espacio de nombres de usuario | Inspección de `/proc/<pid>/status` y `/proc/<pid>/ns/user` |
| Sandbox en la app instalada con el `.deb` | Activo. `chrome-sandbox` queda en 0755 (sandbox por espacios de nombres, sin setuid); si el kernel no los permite, el script de instalación lo deja en 4755 (sandbox setuid). En Ubuntu 24.04 se instala `/etc/apparmor.d/v-raptor`, cuya **única regla es `userns`**: autoriza al ejecutable de `/opt/V-RAPTOR` a crear los espacios de nombres que usa el sandbox, como el perfil de Chrome. No relaja nada más. | Prueba L4 (renderer con `Seccomp: 2`, perfil aplicado al proceso) y `npm run test:package` (contenido del perfil y del script de instalación) |
| Fuses | Los mismos que en Windows, aplicados al ejecutable `v-raptor` | `npm run test:package`: en la app desempaquetada y en el ejecutable del `.deb`; `ELECTRON_RUN_AS_NODE` no ejecuta código |
| Procesos externos | Allowlist por rutas absolutas fijas (`linuxSystemTools()`), sin `PATH` ni shell, con `LC_ALL=C`. Ninguna herramienta requiere `sudo` ni capacidades: ping usa sockets ICMP sin privilegios y traceroute, UDP. Si una herramienta falta o no tiene permisos, se informa y no se pide elevar privilegios. | Pruebas unitarias e integración con las herramientas reales |
| Ruta de iperf3 | En disco solo se acepta una ruta absoluta POSIX sin `.` ni `..` (`iperfPathPattern`); siempre viene del diálogo nativo y se verifica con `--version` | Prueba unitaria |
| Protocolo `app://` | Ahora se rechaza `\` en la ruta en todas las plataformas. En Linux no permitía salir de la carpeta (es un carácter de nombre), pero la regla ya no depende de la plataforma. | Prueba unitaria |
| Lectura de `/sys` y `/etc/resolv.conf` | Solo lectura, con Node, de rutas fijas construidas con el nombre de interfaz que informa `ip` | Revisión de código |
| Permisos de los archivos del `.deb` | Todo pertenece a root; ningún archivo es escribible por cualquier usuario ni llega con setuid desde el paquete | `npm run test:package` |
| Redes Wi-Fi vecinas | No se fuerza un escaneo (`--rescan no`) y solo se usa el punto de acceso en uso | Prueba unitaria |
