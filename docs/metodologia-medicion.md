# Metodología de medición y origen de los datos

> Describe solo lo implementado. Actualizado al cierre de la Fase 7 (2026-11-26); análisis Wi-Fi agregado en la fase 14 (versión 1.5.0, §7).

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
- **Canal Wi-Fi** (desde 1.5.0): se lee por su etiqueta («Canal» o «Channel») o, si no la reconoce, por la posición: el número entero que sigue a la banda (`N GHz`). Hasta 1.4.0 no se informaba.
- **Plataformas:** Windows y Linux (abajo). En otras plataformas el servicio devuelve un error explícito.
- **Momento de la lectura:** los datos reflejan el momento de la consulta (se indica la hora). No se actualizan solos; hay un botón "Actualizar".

### Linux (Fase 11)

Todas las herramientas se ejecutan por `safe-exec` con `LC_ALL=C`; los archivos de `/sys` y `/etc/resolv.conf` se leen con Node. El código está en [linux.js](../src/services/network-info/linux.js).

| Dato | Fuente en Linux |
| --- | --- |
| Adaptadores, estado, MAC | `ip -j link show` (sin loopback). Estado: sin la marca `UP` → deshabilitado; `operstate` `UP` (o `UNKNOWN` con `LOWER_UP`) → conectado; `DOWN`/`DORMANT` o sin portadora → desconectado. |
| Tipo | `/sys/class/net/<if>/wireless` o `DEVTYPE=wlan` → Wi-Fi; `DEVTYPE=wwan` → banda ancha móvil; dispositivo en `/sys/devices/virtual` → virtual; `link_type` `ether` → Ethernet |
| Direcciones IPv4/IPv6 y origen | `ip -j addr show`. IPv4 `dynamic` → DHCP; IPv6 de vínculo local → automática; IPv6 `dynamic` /128 → DHCPv6; otra `dynamic` → autoconfiguración (RA); sin `dynamic` → manual |
| Gateway e interfaz activa | `ip -j route show default` y `ip -j -6 route show default`. Interfaz activa: la ruta por defecto de menor métrica entre las interfaces conectadas; se prefiere IPv4. |
| DNS | `resolvectl dns`: servidores de la interfaz y, en las conectadas, los globales (sin el sufijo `#nombre` de DNS sobre TLS). Sin `resolvectl`: los de NetworkManager por interfaz. Sin ninguno: `/etc/resolv.conf` en la interfaz activa; si solo indica `127.0.0.53`, se avisa que es el resolvedor local de systemd. |
| Velocidad de enlace | Ethernet: `/sys/class/net/<if>/speed` (Mb/s). Wi-Fi: `CAPABILITIES.SPEED` de `nmcli device show`, la tasa que usa la placa en ese momento (propiedad `Bitrate` de NetworkManager). No se usa la columna `RATE` de la lista de redes, que es el máximo que anuncia el punto de acceso: en este equipo daba 405 Mbit/s contra 866 Mb/s reales de la placa. |
| Descripción, red y conectividad según el sistema | `nmcli -t -f GENERAL,CAPABILITIES,IP4,IP6 device show`: fabricante y producto, nombre de la conexión, `IP4-CONNECTIVITY` e `IP6-CONNECTIVITY` (completa → Internet, limitada → solo red local, portal → portal cautivo, ninguna → desconectado, desconocida → sin dato). El estado general es el mejor nivel de cualquier interfaz, como en Windows. |
| Wi-Fi: SSID, BSSID, señal, canal, banda | `nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE device wifi list --rescan no`: solo la fila del punto de acceso en uso (`*`). Banda según la frecuencia: 2400–2500 MHz → 2,4 GHz; 4900–5925 → 5 GHz; 5925–7125 → 6 GHz. |

- **Sin escaneo forzado:** `--rescan no` usa la lista que ya tiene NetworkManager; las redes vecinas no se procesan.
- **Herramientas opcionales:** sin `nmcli` no hay datos Wi-Fi, descripción, nombre de red, velocidad Wi-Fi ni conectividad según el sistema; sin `resolvectl` se usan las fuentes alternativas de DNS. Lo que falta se informa en la vista Adaptadores. Sin `ip`, el servicio falla e indica el paquete (`iproute2`).
- **No disponible en Linux:** RSSI en dBm, estándar 802.11 en uso, categoría de red y métrica de interfaz de Windows. Se omiten; no se estiman.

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
- **Interfaz utilizada:** la interfaz activa según la ruta por defecto del sistema al momento de la prueba.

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

- **Origen de iperf3:** lo provee el usuario (decisión D4). Se elige con el diálogo nativo del sistema; la interfaz nunca envía rutas. En Linux, si el usuario no eligió ninguno, se usa el del paquete de la distribución (`/usr/bin/iperf3`); Ubuntu 24.04 trae 3.16, que usa `-J`.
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
- **Firewall:** el modo servidor puede disparar el aviso del Firewall de Windows. La interfaz lo advierte antes. En Linux no hay aviso del sistema: si hay un firewall activo (p. ej. ufw), se debe permitir el puerto; V-RAPTOR no lo modifica.

## 5. Diagnóstico (origen: Medido)

Todas las herramientas trabajan sobre un único destino, sin rangos ni barridos de puertos.

- **Resolución de nombres:** la hace V-RAPTOR antes de la prueba, así que `ping` y `tracert` (o `traceroute`) reciben siempre una IP. Si el nombre no resuelve, la prueba falla con `E_DNS` sin ejecutar nada.
- **Una prueba a la vez:** se comparte el turno con las mediciones de Internet y LAN, porque un diagnóstico simultáneo alteraría sus resultados.
- **Cancelación y registro:** toda prueba es cancelable y se guarda en la tabla `diagnostics`.

| Herramienta | Implementación | Qué se informa | Límites |
| --- | --- | --- | --- |
| Ping | Windows: `PING.EXE -n N -w ms -4/-6 <ip>`. Linux: `ping -n -O -c N -W s -4/-6 <ip>` | Respuestas y pérdida; tiempo mínimo, medio y máximo; jitter (misma fórmula que la prueba de Internet); TTL; equipo que informa "inaccesible" | 1–100 ecos; espera de 200–5000 ms |
| Traceroute | Windows: `TRACERT.EXE -d -h N -w ms -4/-6 <ip>`. Linux: `traceroute -n -q 3 -w s -m N -4/-6 <ip>` (sondas UDP) | Saltos con tres mediciones, IP (en Linux, todas las que respondieron) y notas; si se llegó al destino | 1–30 saltos |
| DNS | `getaddrinfo` (resolución del sistema: archivo hosts y caché) o consulta DNS directa A/AAAA/CNAME/MX/TXT/NS a los servidores del sistema o a uno indicado | Registros, servidores usados, tiempo y error traducido (NXDOMAIN, SERVFAIL, timeout…) | Un nombre |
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

### Lectura de `ping` y `traceroute` en Linux

Se ejecutan con `LC_ALL=C`, así que la salida está siempre en inglés. Código: [ping-linux.js](../src/services/diagnostics/ping-linux.js) y [traceroute-linux.js](../src/services/diagnostics/traceroute-linux.js).

- **Espera:** `-W` y `-w` van en segundos enteros; los milisegundos indicados se redondean hacia arriba (200 ms → 1 s).
- **Ping:**
  - Respuesta: `N bytes from <ip>: icmp_seq=N ttl=N time=N ms`. Se usa la primera respuesta de cada eco; los duplicados (`DUP!`) se ignoran.
  - Eco perdido: con `-O`, ping escribe `no answer yet for icmp_seq=N`. Sin esa opción los ecos perdidos no dejan ninguna línea y no se podrían mostrar en vivo. El último eco perdido no deja línea: se completa al terminar.
  - `From <ip> icmp_seq=N <mensaje>` (p. ej. `Destination Host Unreachable`) agrega quién informó que el destino es inaccesible. Si lo informa el propio equipo, es que nadie respondió en la red local (sin respuesta ARP).
  - Cada eco se informa una sola vez en vivo; si después llega más información de ese eco, se corrige en el resultado final.
  - Código de salida 2 sin ecos (sin ruta, sin permisos): se informa el error de ping, no "sin respuesta".
  - Las estadísticas de ping no se leen; V-RAPTOR calcula las suyas, igual que en Windows.
- **Traceroute:**
  - La IP va antes de las mediciones y cada sonda puede responder desde una IP distinta: `3  198.51.100.2  6.667 ms 198.51.100.3  6.645 ms`. Una medición sin IP propia viene de la última IP escrita. El salto guarda todas las IPs; el destino se considera alcanzado si cualquier sonda respondió desde él.
  - Las anotaciones de traceroute(8) (`!H` host, `!N` red, `!P` protocolo, `!X` prohibido por el administrador, `!<n>` código ICMP…) marcan el salto como "no puede llegar al destino".
  - Código de salida distinto de 0 sin saltos (p. ej. sin ruta IPv6): se informa el error.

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

**Linux (Ubuntu 24.04.5, Wi-Fi, 2026-11-27):**

| Verificación | Método | Resultado |
| --- | --- | --- |
| Adaptadores, IPv4, IPv6, MAC y gateway IPv4 | Comparación automática con `/sys/class/net`, `os.networkInterfaces()` de Node (getifaddrs) y `/proc/net/route` | Coinciden |
| Snapshot completo | Comparación manual con `ip addr`, `ip route`, `resolvectl dns` y `nmcli device show` | Coinciden |
| Interpretación sin `nmcli`/`resolvectl`, con Ethernet, bridge virtual e interfaz deshabilitada | Variantes derivadas de la salida real y un caso **sintético** (este equipo no tiene Ethernet) | Pruebas unitarias en verde |
| Intérpretes de ping y traceroute | Salidas **reales** (loopback IPv4/IPv6, gateway, sin respuesta, `Destination Host Unreachable`, `!H`, rutas a 1.1.1.1 y 8.8.8.8 con varias IPs por salto, sin ruta IPv6); `!N` sintético ([fixtures](../tests/fixtures/diagnostics/README.md)) | Pruebas unitarias en verde |
| Diagnóstico con herramientas reales | `ping` y `traceroute` contra 127.0.0.1, cancelación de un ping largo | Pruebas de integración en verde |
| iperf3 del sistema | `/usr/bin/iperf3` 3.16, cliente y servidor en loopback | Prueba de integración en verde |
| App completa | Autoverificación de Electron en Linux | En verde |

La prueba [tests/integration/network-info.test.js](../tests/integration/network-info.test.js) repite las comparaciones automáticas en cada `npm test`, en Windows y en Linux.

### Problema detectado y corregido durante la validación

Con el `WebSocket` nativo de Electron 45 (undici 7.30.2), el cliente dejaba de recibir mensajes del servidor mientras subía datos. Llegaba 1 medición en lugar de ~45, y el upload informado era el de los primeros 170 ms: 3,4 Mbps en lugar de ~35. Con undici 7.29.1 (Node 24.21) no ocurre. Se reemplazó por la biblioteca `ws`.

Para detectar una regresión, la autoverificación (que corre con el runtime real de Electron) exige al menos 3 mediciones del servidor durante la subida.

**Pendiente de aceptación manual:**

- **Información de red:** verificar en un equipo con Ethernet física y en uno con Windows en inglés. En Linux, con Ethernet física (L3).
- **LAN en Windows:** probar con un `iperf3.exe` real entre dos equipos (cliente, servidor con el aviso del firewall, TCP, UDP y sentido inverso) y contrastar con la misma prueba hecha desde la línea de comandos.
- **Prueba de Internet:** contrastar con el cliente oficial de M-Lab en <https://speed.measurementlab.net/>, alternando pruebas en las mismas condiciones (de preferencia por cable), y anotar la dispersión.

## 7. Análisis Wi-Fi (origen: SO; fase 14)

### Captura

| Plataforma | Fuente | Qué da |
| --- | --- | --- |
| Windows | `wifi-scan.ps1` con la API nativa (`wlanapi.dll`, por `Add-Type`): `WlanScan`, espera de 4 s y `WlanGetNetworkBssList` | Escaneo nuevo. Por BSSID: SSID, RSSI en dBm, señal en %, frecuencia, y de los elementos de información (IE): canal y ancho (HT, VHT, HE), seguridad (RSN y WPA: protocolo, autenticación, cifrados), estándar y carga del BSS (estaciones y uso del canal). Sin textos traducidos |
| Windows (respaldo) | `netsh wlan show networks mode=bssid`, si `Add-Type` falla | Lo último que escaneó Windows (no es un escaneo nuevo), con la señal solo en % y sin ancho de canal; se informa como tal |
| Linux | `nmcli` con todas las redes de la lista | Señal en %, canal, frecuencia y seguridad. Pendiente de validar con una salida real de Ubuntu 24.04 |

Los IE se interpretan y se descartan: no se guardan en crudo (pueden traer el nombre o el modelo del equipo). Un escaneo sin placa, con la placa apagada o sin permiso queda **fallido**, con el mensaje del sistema.

### Análisis (se calcula al leer, no se guarda)

- **Ocupación:** cada BSSID cuenta una vez aunque se vea desde varios puntos. En 2,4 GHz el rango de cada red se calcula en canales de 5 MHz (20 MHz = ±2 canales; con 40 MHz, el rango real); dos redes se **superponen** si sus rangos se cruzan sin tener el mismo canal principal, y las del **mismo canal** se informan aparte (comparten el tiempo de aire). Sin ancho conocido se supone 20 MHz y se dice. En 5 GHz se calculan los canales de 20 MHz que cubre cada red, y se marcan los DFS (52 a 144). En 6 GHz solo se listan.
- **Cobertura:** para cada SSID propio, la mejor señal en cada punto (el último escaneo de cada punto). Se clasifica solo con dBm: ≥ −67 buena, ≥ −70 aceptable, ≥ −80 débil, menos, muy débil (referencia habitual de diseño, no una norma). Con solo % no se clasifica: la relación entre % y dBm de cada sistema no está documentada.
- **Sugerencia de canal:** en 2,4 GHz, entre 1, 6 y 11, el de menor suma de la señal en % de las redes vecinas que lo ocupan o se le superponen, en todos los puntos; en 5 GHz, el canal no DFS (36 a 48 y 149 a 165) cubierto por menos redes vecinas y, a igual cantidad, el de menor suma de señal. Se muestra el cálculo, el canal actual de las redes propias y el límite: refleja lo que vio este equipo en esos puntos y en ese momento.
- **Propios en el mismo canal:** dos BSSID propios en el mismo canal con señal buena en un mismo punto, como *probable* competencia; si difieren solo en el último byte, se aclara que pueden ser radios del mismo equipo.
- **Seguridad:** reglas sobre los SSID propios y su último escaneo; las redes vecinas no generan hallazgos. El primer escaneo de la red es la base de la regla de BSSID desconocido.
