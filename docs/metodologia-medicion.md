# Metodología de medición y origen de los datos

> Describe solo lo implementado. Actualizado al cierre de la Fase 7 (2026-11-26).

V-RAPTOR distingue siempre entre lo que **informa el sistema operativo** (`SO`), lo que **mide V-RAPTOR** (`Medido`) y lo que **declara el usuario** (`Usuario`).

## 1. Información de red (origen: SO)

### Cómo se obtiene

Un script fijo de solo lectura ([network-info.ps1](../src/platform/win32/network-info.ps1)) se ejecuta con Windows PowerShell 5.1 (`powershell.exe -NoProfile -NonInteractive -EncodedCommand`) a través de `safe-exec`:

| Dato | Fuente en Windows |
| --- | --- |
| Adaptadores, estado, MAC, velocidad de enlace, tipo de medio | CIM `MSFT_NetAdapter` (adaptadores no ocultos) |
| Direcciones IPv4/IPv6, prefijo, origen (DHCP/manual/RA) | CIM `MSFT_NetIPAddress` |
| Gateway (rutas por defecto `0.0.0.0/0` y `::/0`) | CIM `MSFT_NetRoute` |
| Métrica de interfaz, DHCP habilitado | CIM `MSFT_NetIPInterface` |
| Servidores DNS | CIM `MSFT_DNSClientServerAddress` |
| Red, categoría y conectividad según Windows (NCSI) | CIM `MSFT_NetConnectionProfile` |
| SSID, BSSID, señal, RSSI, estándar, banda | `netsh wlan show interfaces` (solo si hay Wi-Fi) |

- **Clases CIM en lugar de cmdlets:** las clases CIM se consultan directamente y no con los cmdlets `Get-Net*`. Los cmdlets cargan un módulo cada uno y tardaban de 7 a 12 s; la consulta directa tarda unos 2 s, incluido el arranque de PowerShell.
- **Enums:** se reciben como números y se traducen en [parse.js](../src/services/network-info/parse.js) según la documentación de Microsoft. Las tablas están en el encabezado de ese archivo.

### Reglas de interpretación

- **Interfaz activa:** la que tiene ruta por defecto con menor métrica efectiva (métrica de ruta + métrica de interfaz), igual que el criterio de Windows. Se prefiere IPv4. Si no hay ninguna ruta por defecto, no hay interfaz activa.
- **Tipo de conexión:** se toma de `NdisPhysicalMedium` (9 = Wi-Fi, 14 = Ethernet, 10 = Bluetooth, 8 = banda ancha móvil). Si es 0 y el adaptador es virtual, se informa como "Virtual".
- **Velocidad de enlace:** `ReceiveLinkSpeed` y `TransmitLinkSpeed` en bit/s, mostradas en Mbps o Gbps decimales. Es la velocidad negociada por el adaptador, **no** un throughput ni la velocidad de Internet. Solo se muestra si el adaptador está conectado.
- **APIPA:** una dirección `169.254.0.0/16` se marca como APIPA. Indica que el equipo no obtuvo dirección por DHCP.
- **DNS IPv6 de relleno:** Windows informa `fec0:0:0:ffff::1`, `::2` y `::3` cuando no hay DNS IPv6 configurado. Son direcciones site-local obsoletas (RFC 3879), así que se omiten.
- **Wi-Fi independiente del idioma:** la salida de `netsh` está traducida al idioma de Windows. Cada dato se reconoce por la forma de su valor (MAC, `NN%`, `802.11xx`, `N GHz`) o por etiquetas que no se traducen (`SSID`, `BSSID`, `Rssi`, `GUID`), y se asocia al adaptador por su MAC. Está probado con salidas en español y en inglés.

### Limitaciones conocidas

- **Wi-Fi en Windows 11:** desde 24H2, `netsh wlan` puede exigir que los servicios de ubicación estén activos. Si Windows no entrega los datos, la vista Adaptadores lo indica con el mensaje del sistema y no muestra SSID ni señal. El resto de la información no se ve afectada.
- **Canal Wi-Fi:** no se informa, porque su etiqueta se traduce y su valor (un número) no se puede distinguir de forma confiable de otros campos.
- **Solo Windows:** en otras plataformas el servicio devuelve un error explícito.
- **Momento de la lectura:** los datos reflejan el momento de la consulta (se indica la hora). No se actualizan solos; hay un botón "Actualizar".

## 2. Comprobación de conectividad a Internet (origen: Medido)

Comprobación ligera que se ejecuta al abrir el Panel o con "Actualizar". No es una medición de velocidad.

| Prueba | Detalle |
| --- | --- |
| DNS | Resolución de `www.msftconnecttest.com` (el dominio de la detección de conectividad de Windows) con el resolvedor del sistema, es decir, con los DNS configurados. Timeout de 4 s. |
| TCP | Apertura de conexión a `1.1.1.1:443` (Cloudflare) y `8.8.8.8:443` (Google) por IP literal, sin depender del DNS. Se cierra apenas se establece y no se envían datos. Timeout de 4 s. Se informa el tiempo de establecimiento (`process.hrtime`). |

Tráfico generado: una consulta DNS y dos handshakes TCP.

### Interpretación

| Resultado | Estado |
| --- | --- |
| Algún TCP conecta y el DNS resuelve | Conectado |
| Algún TCP conecta y el DNS falla | Falla DNS |
| Algún TCP es rechazado (RST) | Restringido: un firewall o proxy podría estar bloqueando |
| Todos los TCP sin respuesta y el DNS resuelve | Restringido: posible firewall, proxy o portal cautivo |
| Todos los TCP con red inalcanzable | Sin conexión (sin ruta) |
| Sin respuesta DNS ni TCP | Sin conexión |

V-RAPTOR nunca afirma que un destino está fuera de servicio por no responder. Solo describe lo que observó desde este equipo.

El Panel muestra este resultado junto a lo que informa Windows (NCSI), para que se puedan contrastar ambas fuentes.

## 3. Prueba de Internet (origen: Medido)

### Motor y servidor

- **Protocolo:** M-Lab NDT7, versión 0.11 de la especificación (`m-lab/ndt-server/spec/ndt7-protocol.md`). Cliente propio sobre la biblioteca `ws`, que corre en un `utilityProcess` separado de la interfaz.
- **Servidor:**
  - Se pide a la Locate API v2 (`locate.measurementlab.net/v2/nearest/ndt/ndt7`), que devuelve hasta 4 servidores cercanos con un token de acceso válido unos 60 s.
  - Selección automática: se usa el primero.
  - Selección manual: el usuario elige de la lista. Al iniciar se vuelve a consultar Locate y, si ese servidor ya no está entre los cercanos, se lo pide por su sitio (`site=`).
  - Solo se aceptan URLs `wss://` de `*.measurement-lab.org`.
  - **Cobertura:** M-Lab no tiene servidores en todos los países. Verificado el 2026-11-26: no hay ninguno en Uruguay (`country=UY&strict=true` devuelve error) y los más cercanos a Montevideo son Buenos Aires y el sur de Brasil. La interfaz lo aclara junto a la selección de servidor. Medir contra servidores dentro de un país sin cobertura requiere un proveedor propio (servidor NDT o LibreSpeed), que la arquitectura de proveedores admite.
- **Identificación del cliente:** `client_name=v-raptor`, `client_version=<versión>` y User-Agent `v-raptor/<versión>`. No se envían otros datos del equipo.

### Fases y cálculos

| Fase | Método | Resultado |
| --- | --- | --- |
| Latencia en reposo | 10 aperturas de conexión TCP al puerto del servidor de medición, cada 100 ms, antes de cargar el enlace. Se cierran sin enviar datos. El tiempo SYN → SYN/ACK equivale aproximadamente a 1 RTT. | **Latencia** = mediana de las muestras. **Jitter** = media de \|RTTᵢ − RTTᵢ₋₁\| entre muestras consecutivas. |
| Descarga | El servidor envía datos aleatorios durante unos 10 s (el cliente corta a los 13 s si el servidor no lo hace). | **Download** = bytes de aplicación recibidos × 8 / tiempo del cliente desde el handshake. Se guarda como contraste el valor según el servidor (`BytesAcked / ElapsedTime`), que incluye la sobrecarga de TLS y WebSocket. |
| Subida | El cliente envía datos aleatorios durante 10 s. Los mensajes empiezan en 8 KiB y duplican su tamaño cuando son ≤ 1/16 de lo enviado, hasta 1 MiB. El búfer de envío está limitado a 8 MiB. | **Upload** = `TCPInfo.BytesReceived` × 8 / `ElapsedTime` de la última medición del servidor, como recomienda el protocolo. Se guarda como contraste el conteo del cliente. |

Otros datos que se registran:

- **Latencia mínima (servidor):** `TCPInfo.MinRTT` durante la descarga. El kernel del servidor la mide bajo carga.
- **Retransmisiones TCP:** `BytesRetrans / BytesSent` durante la descarga. **No equivale a pérdida de paquetes** y no se presenta como tal.
- **Pérdida de paquetes:** **no se mide**. NDT7 funciona sobre TCP, que retransmite lo perdido, así que no permite medirla de forma confiable. Se guarda como `NULL` y la interfaz muestra "No medida".
- **Interfaz utilizada:** la interfaz activa según la ruta por defecto de Windows al momento de la prueba.

### Progreso en vivo

- **Descarga:** bytes recibidos por el cliente, cada 250 ms.
- **Subida:** tasa que informa el servidor. El conteo del cliente exagera al principio, porque Windows acepta varios MB en el búfer del socket al instante y `bufferedAmount` no los ve. Con el conteo del cliente se llegaron a ver ~300 Mbps falsos en el primer cuarto de segundo.

### Condiciones de uso de M-Lab y consentimiento

- **Consentimiento:** antes de la primera prueba se informa que M-Lab publica los resultados como datos abiertos, incluidas la IP pública y la fecha y hora, por tiempo indefinido. El usuario puede retirar el consentimiento.
- **Límite diario:** 40 pruebas cada 24 h, el máximo de la política de uso aceptable de M-Lab para usuarios interactivos. Cuentan las pruebas que llegaron a contactar un servidor, aunque se hayan cancelado.
- **Sin pruebas automáticas:** no hay pruebas programadas ni repetidas. Cada prueba la inicia el usuario.

### Errores

| Situación | Resultado |
| --- | --- |
| Locate inaccesible, HTTP ≠ 200 (incluido 429) o sin servidores | La prueba falla con un mensaje claro y queda registrada como "Fallida". |
| Handshake WebSocket > 10 s, subprotocolo distinto o conexión rechazada | Falla la fase. |
| Corte de conexión tras el handshake | Se conservan los datos y se agrega una advertencia, como indica el protocolo. |
| Falla una sola dirección | Resultado "Parcial", con el error de esa fase. |
| Cancelación o timeout global (90 s) | Se termina el `utilityProcess` y se registra como "Cancelada" o "Tiempo agotado". |

## 4. Medición LAN con iperf3 (origen: Medido)

### Herramienta

- **Origen de iperf3:** lo provee el usuario (decisión D4). Se elige con el diálogo nativo de Windows; la interfaz nunca envía rutas.
- **Verificación:** antes de usarlo se ejecuta `--version`, que debe identificarse como `iperf 3.x`. Si falla, no se registra.
- **Formato de salida:** con iperf3 3.17 o posterior se usa `--json-stream --forceflush`, que da progreso por segundo. Con versiones anteriores se usa `-J` y el resultado llega al final.
- **Ejecución:** por `safe-exec`, sin shell, con timeout (duración + 20 s en el cliente, 10 min en el servidor) y terminación del árbol de procesos al cancelar.

### Pruebas

| Modo | Comando | Notas |
| --- | --- | --- |
| Cliente, este equipo envía | `iperf3 -c <ip> -p <puerto> -t <s> -P <n>` | TCP, 1–8 flujos |
| Cliente, este equipo recibe | igual, con `-R` | Sentido inverso |
| Cliente UDP | `-u -b <Mbps>M` | La tasa objetivo es obligatoria |
| Servidor | `iperf3 -s -1 -p <puerto>` | Atiende una sola prueba y termina |

### Resultados

- **Throughput:** `end.sum_received.bits_per_second`, medido en el extremo receptor. Se guarda también lo enviado según el emisor.
- **Retransmisiones TCP:** `sum_sent.retransmits` (del emisor; en `-R` el emisor es el otro equipo).
- **UDP:** jitter (RFC 3550, calculado por iperf3), datagramas perdidos y porcentaje de pérdida, informados por el receptor.
- **En modo servidor:** si un lado no envía, iperf3 informa 0 bytes enviados. Ese valor no se muestra como "0 Mbps".

### Reglas

- **Solo destinos de red local:** RFC 1918, enlace local, loopback, ULA o enlace local IPv6. Un nombre se resuelve antes de la prueba y se rechaza si alguna de sus direcciones no es local. iperf3 se ejecuta contra la IP resuelta.
- **Interfaz asociada:** solo el adaptador cuya subred IPv4 contiene al otro equipo. Si no hay ninguno (por ejemplo, con un router en el medio) o el destino es loopback, no se asocia interfaz ni se compara con una velocidad de enlace. Hacerlo sería engañoso: una prueba a 127.0.0.1 llegó a compararse con la Wi-Fi antes de corregirlo.
- **Interpretación orientativa:**
  - Throughput frente a la velocidad de enlace de este equipo: ≥ 85 % es el límite del enlace; < 50 % indica revisar el cableado, el switch o la carga.
  - En Wi-Fi se aclara que lo habitual es entre 50 y 70 % del enlace negociado.
  - También se señalan las retransmisiones TCP y una pérdida UDP mayor al 1 %.
  - Siempre se aclara que el otro extremo o los equipos intermedios pueden tener un enlace menor.
- **Firewall:** el modo servidor puede disparar el aviso del Firewall de Windows. La interfaz lo advierte antes.

## 5. Diagnóstico (origen: Medido)

Todas las herramientas trabajan sobre un único destino, sin rangos ni barridos de puertos.

- **Resolución de nombres:** la hace V-RAPTOR antes de la prueba, así que `ping` y `tracert` reciben siempre una IP. Si el nombre no resuelve, la prueba falla con `E_DNS` sin ejecutar nada.
- **Una prueba a la vez:** se comparte el turno con las mediciones de Internet y LAN, porque un diagnóstico simultáneo alteraría sus resultados.
- **Cancelación y registro:** toda prueba es cancelable y se guarda en la tabla `diagnostics`.

| Herramienta | Implementación | Qué se informa | Límites |
| --- | --- | --- | --- |
| Ping | `PING.EXE -n N -w ms -4/-6 <ip>` | Respuestas y pérdida; tiempo mínimo, medio y máximo; jitter (misma fórmula que la prueba de Internet); TTL; equipo que informa "inaccesible" | 1–100 ecos; espera de 200–5000 ms |
| Traceroute | `TRACERT.EXE -d -h N -w ms -4/-6 <ip>` | Saltos con tres mediciones, IP y notas; si se llegó al destino | 1–30 saltos |
| DNS | `getaddrinfo` (resolución del sistema: archivo hosts y caché) o consulta DNS directa A/AAAA/CNAME/MX/TXT/NS a los servidores de Windows o a uno indicado | Registros, servidores usados, tiempo y error traducido (NXDOMAIN, SERVFAIL, timeout…) | Un nombre |
| Conexión TCP | `node:net` | Por intento: conectado, rechazado, sin respuesta o inaccesible, y tiempo de conexión | 1 puerto; 1–10 intentos |
| HTTP(S) | `node:http`/`node:https`, GET | Código, tiempos (DNS, TCP, TLS, primer byte, total), certificado (emisor, vencimiento, validez), redirección (no se sigue) | Solo http/https y sin credenciales; se leen como máximo 64 KiB |
| Diagnóstico guiado | Adaptador → gateway (ping) → DNS → TCP 443 → página de prueba de Windows (`msftconnecttest.com/connecttest.txt`) | Estado de cada nivel y conclusión: el primer nivel que falla | — |

### Lectura de `ping` y `tracert` independiente del idioma

- **Ping:**
  - El bloque de resultados va del encabezado a la primera línea en blanco, con una línea por eco.
  - Una línea es una respuesta si contiene `<IP destino>:` y un tiempo `=N ms` o `<N ms`.
  - Windows en español escribe `tiempo<1m`, sin la "s": se acepta igual.
  - Las estadísticas traducidas de Windows no se leen; V-RAPTOR calcula las suyas.
- **Traceroute:** una línea de salto empieza con su número y tiene tres mediciones (`N ms`, `<1 ms` o `*`) seguidas de la IP o de un mensaje.
- **Codificación:** la salida llega en CP850. Las palabras con acentos se alteran al leerla, pero el intérprete no depende de ellas.

### Interpretación de los diagnósticos

- **Sin respuesta al ping:** nunca se informa como "fuera de servicio". Se aclara que el ICMP puede estar filtrado y se sugiere la prueba TCP.
- **Conexión TCP:**
  - Rechazada: el equipo está accesible y no hay servicio en ese puerto.
  - Sin respuesta: un firewall descarta la conexión, o el equipo no está accesible.
  - Inaccesible: no hay ruta hacia el destino.
- **Diagnóstico guiado:**
  - Si el gateway no responde al ping, es una advertencia y no una falla, porque muchos routers no responden a ICMP; el diagnóstico continúa.
  - Una redirección o un contenido distinto en la página de prueba indica un portal cautivo o un proxy.

## 6. Validación

| Verificación | Método | Resultado (Windows 11, es-UY, 2026-11-26) |
| --- | --- | --- |
| IPv4 y MAC de cada adaptador conectado | Comparación automática con `os.networkInterfaces()` de Node (API IP Helper) | Coinciden |
| Gateway, DNS y velocidad de enlace de la interfaz activa | Comparación automática con `System.Net.NetworkInformation` de .NET (otra API de Windows) | Coinciden |
| Datos Wi-Fi | Comparación manual con `netsh wlan show interfaces` | Coinciden |
| Interpretación con escenarios no disponibles en el equipo (Ethernet + Wi-Fi, IP estática, APIPA sin gateway, adaptador deshabilitado, `netsh` en inglés, permiso de ubicación denegado) | Fixtures en `tests/fixtures/network/` (la salida real fue anonimizada) | Pruebas unitarias en verde |
| Comprobación de conectividad | Conexión real a un puerto local abierto y a otro cerrado; matriz completa de interpretación | Pruebas unitarias en verde |
| Cliente ndt7: protocolo, subprotocolo, User-Agent, errores de handshake, cortes, cancelación | Servidor ndt7 local ([tests/helpers/fake-ndt7-server.js](../tests/helpers/fake-ndt7-server.js)) | Pruebas de integración en verde |
| Prueba completa dentro de la app real (`utilityProcess`, IPC, guardado, cancelación) | Autoverificación contra el servidor ndt7 local | En verde |
| Coherencia entre los dos extremos en pruebas reales contra M-Lab (Buenos Aires, Wi-Fi) | Download cliente vs. `BytesAcked` del servidor; upload servidor vs. conteo del cliente; latencia TCP vs. `MinRTT` | Download 197–205 Mbps (cliente) vs. 203–210 (servidor, con sobrecarga TLS/WS); upload coherente entre extremos; latencia 15–16 ms vs. MinRTT 11–14 ms |

| Interpretación de iperf3 | Salidas **reales** de iperf 3.20 (Alpine, entre contenedores Docker): TCP, inverso, 2 flujos, UDP, `--json-stream`, error de conexión, servidor `-s -1` ([fixtures](../tests/fixtures/iperf3/README.md)) | Pruebas unitarias en verde |
| Servicio LAN con procesos reales | iperf3 simulado (`tests/helpers/fake-iperf3.js`) ejecutado por `safe-exec`: TCP con `--json-stream`, UDP con `-J`, errores, servidor, cancelación, asociación por subred | Pruebas de integración en verde |
| LAN de punta a punta dentro de la app | Autoverificación con el iperf3 simulado | En verde |

| Intérpretes de ping y tracert | Salidas **reales** de Windows es-UY (gateway, destino público, loopback con `tiempo<1m`, sin respuesta, traceroute) y en inglés (`<1ms`, router que informa inaccesible, IPv6 sin TTL, saltos `*`) | Pruebas unitarias en verde |
| Diagnóstico con herramientas reales | `PING.EXE` y `TRACERT.EXE` contra 127.0.0.1; TCP y HTTP contra servidores locales; cancelación de un ping largo | Pruebas de integración en verde |
| Diagnóstico guiado y traceroute en red real | Ejecutados desde la app: los 5 niveles correctos; traceroute a 8.8.8.8 en 10 saltos, igual que `tracert` en la línea de comandos | Verificado manualmente |

La prueba [tests/integration/network-info.test.js](../tests/integration/network-info.test.js) repite las comparaciones automáticas en cada `npm test`.

### Problema detectado y corregido durante la validación

Con el `WebSocket` nativo de Electron 45 (undici 7.30.2), el cliente dejaba de recibir mensajes del servidor mientras subía datos. Llegaba 1 medición en lugar de ~45, y el upload informado era el de los primeros 170 ms: 3,4 Mbps en lugar de ~35. Con undici 7.29.1 (Node 24.21) no ocurre. Se reemplazó por la biblioteca `ws`.

Para detectar una regresión, la autoverificación (que corre con el runtime real de Electron) exige al menos 3 mediciones del servidor durante la subida.

**Pendiente de aceptación manual:**

- **Información de red:** verificar en un equipo con Ethernet física y en uno con Windows en inglés.
- **LAN en Windows:** probar con un `iperf3.exe` real entre dos equipos (cliente, servidor con el aviso del firewall, TCP, UDP y sentido inverso) y contrastar con la misma prueba hecha desde la línea de comandos.
- **Prueba de Internet:** contrastar con el cliente oficial de M-Lab en <https://speed.measurementlab.net/>, alternando pruebas en las mismas condiciones (de preferencia por cable), y anotar la dispersión.
