# Manual de usuario de V-RAPTOR

Versión 1.7.0 · Windows 10 y 11 y Linux (desde 1.1.0): las diferencias se indican con **En Linux**. La sección Topología (1.2.0) se validó en Windows; en Linux, todavía no. La lectura por SNMP (1.3.0) se probó con un agente de prueba local, todavía no con un switch o router real. El monitoreo de la red (1.4.0, pestaña Cambios) se probó con relevamientos de prueba; la aceptación en una red real está pendiente. El análisis Wi-Fi y el informe para el cliente (1.5.0) se probaron en Windows con un escaneo real del equipo de desarrollo y con pruebas automáticas; la aceptación en la red del usuario y Linux están pendientes. Lo agregado a SNMP en 1.6.0 (identificación, capacidades, adaptadores por fabricante, correlación y discrepancias) se probó solo con datos de muestra y con el agente de prueba local, todavía no con un equipo real: ver la [matriz de compatibilidad](compatibilidad.md).

V-RAPTOR mide y diagnostica redes e Internet. Cada dato indica su origen, para no confundir lo que informa el sistema operativo con lo que se midió:

| Etiqueta | Significado |
| --- | --- |
| **SO** | Informado por el sistema operativo (por ejemplo, la velocidad de enlace del adaptador) |
| **Medido** | Medido por V-RAPTOR en una prueba |
| **Usuario** | Declarado por usted (por ejemplo, la velocidad contratada) |

## 1. Primeros pasos

1. Instale V-RAPTOR (ver [instalacion.md](instalacion.md)) y ábralo desde el menú Inicio (en Linux, desde el menú de aplicaciones o con el comando `v-raptor`).
2. En **Configuración**, elija el tema y, si la conoce, declare la **velocidad contratada** de bajada y subida. Así el Panel muestra qué porcentaje de lo contratado obtiene en cada prueba.
3. Consulte el **Panel** para ver el estado de la conexión.

Toda la aplicación se puede usar con teclado: `Tab` para avanzar, `Mayús+Tab` para retroceder y `Enter` o la barra espaciadora para activar. El botón "Saltar al contenido" aparece con el primer `Tab`.

## 2. Panel

- **Estado general:** combina lo que informa el sistema (Windows; en Linux, NetworkManager) con una comprobación de V-RAPTOR (resolución DNS y conexión al puerto 443 de Cloudflare y Google).
- **Conexión:** interfaz activa, tipo (Wi-Fi o Ethernet), velocidad de enlace, IP, gateway y DNS.
- **Rendimiento:** la última prueba de Internet y la velocidad contratada.
- **Actualizar:** vuelve a consultar.

> **Velocidad de enlace ≠ velocidad de Internet.** La velocidad de enlace es la que el adaptador negoció con el router o el punto de acceso: es un máximo teórico de la conexión local. La velocidad de Internet se mide con una prueba.

## 3. Internet

Mide la velocidad efectiva de **descarga** y **subida**, la **latencia** y el **jitter** contra un servidor de la plataforma abierta M-Lab.

1. **Antes de la primera prueba**, lea y acepte las condiciones. M-Lab publica cada resultado con su IP pública. Una prueba transfiere datos durante unos 20 segundos y puede consumir cientos de megabytes en conexiones rápidas.
2. **Servidor:** *Automático* usa el más cercano según M-Lab. *Elegir servidor* → *Buscar servidores* permite elegir otro de la lista.
3. **Iniciar prueba:** las fases son localizar servidor, latencia, descarga y subida, con la velocidad y el gráfico en vivo. Se puede **cancelar** en cualquier momento.
4. **Resultado:** download, upload, latencia, jitter, retransmisiones TCP y servidor e interfaz utilizados.

**Cómo leer el resultado:**

- **M-Lab no tiene servidores en todos los países:** desde Uruguay suelen asignarse Buenos Aires o el sur de Brasil. El resultado incluye ese tramo, también el enlace internacional, y puede diferir de pruebas contra servidores dentro de la red de su proveedor.
- **Pérdida de paquetes:** aparece como **"No medida"**, porque la prueba usa TCP y no permite medirla de forma confiable. Las retransmisiones TCP **no** equivalen a pérdida de paquetes.
- **Wi-Fi:** para una medición de referencia, use cable. En Wi-Fi los resultados varían más entre pruebas.
- **Límite:** se pueden hacer hasta 40 pruebas cada 24 horas (límite de M-Lab).
- **Redes de clientes:** M-Lab publica la IP pública de la red desde la que se hace la prueba. Si mide la red de un cliente, la IP publicada es la suya: infórmele antes.

## 4. Red local (LAN)

Mide el **throughput real entre este equipo y otro de la red local** con iperf3. **Necesita dos equipos.** Una prueba contra el router no mide la capacidad de la LAN.

**Preparación (una vez):** V-RAPTOR no incluye iperf3. Consiga un build de iperf3 3.x para Windows de una fuente de confianza (ESnet, su autor, no publica binarios para Windows) y pulse **Seleccionar iperf3.exe…**. V-RAPTOR verifica que sea iperf3 antes de usarlo.

**En Linux:** instale el paquete (`sudo apt install iperf3`); V-RAPTOR usa `/usr/bin/iperf3` sin más pasos y lo muestra como "paquete del sistema". Con **Seleccionar iperf3…** puede usar otro ejecutable; **Quitar** vuelve al del sistema. iperf3 3.16 (el de Ubuntu 24.04) entrega el resultado al final, sin progreso en vivo.

**En el otro equipo:** ejecute iperf3 en modo servidor (`iperf3 -s`) o use V-RAPTOR en modo **Servidor**.

**Modo Cliente**

1. Indique la IP o el nombre del otro equipo. Solo se admiten destinos de la red local.
2. Elija el protocolo:
   - **TCP:** capacidad máxima. Se pueden usar flujos paralelos.
   - **UDP:** indique la tasa objetivo; informa jitter y pérdida de datagramas a esa tasa.
3. Elija el sentido: *Este equipo envía* o *Este equipo recibe (-R)*.
4. Pulse **Iniciar**.

**Modo Servidor:** pulse **Iniciar** y, en el otro equipo, apunte iperf3 a una de las direcciones que muestra la pantalla. La primera vez, Windows puede pedir permiso en el Firewall: hay que permitirlo. En Linux, si hay un firewall activo (por ejemplo ufw), permita el puerto elegido por TCP y UDP; V-RAPTOR no modifica el firewall. El servidor atiende una sola prueba y se cierra; también se cierra a los 10 minutos si nadie se conecta.

**Resultado:** throughput recibido, enviado, retransmisiones (TCP) o jitter y pérdida (UDP), y velocidad de enlace del adaptador de este equipo en esa subred, con una interpretación orientativa.

## 5. Diagnóstico

| Herramienta | Para qué |
| --- | --- |
| **Diagnóstico guiado** | Revisa paso a paso adaptador, gateway, DNS, salida a Internet y acceso web, y dice en qué nivel está el problema. Detecta portales cautivos (hoteles, redes de invitados). |
| **Ping** | Comprueba si un equipo responde y con qué demora. Que **no responda no significa que esté caído**: muchos equipos bloquean el ping. |
| **Traceroute** | Muestra los equipos intermedios (saltos) hasta un destino. Los saltos con `*` que no responden son habituales. |
| **DNS** | Resuelve un nombre como lo hacen las aplicaciones (*Resolución del sistema*), o consulta un tipo de registro (A, AAAA, MX, TXT…) a un servidor DNS concreto. |
| **Conexión TCP** | Comprueba si un servicio acepta conexiones en un puerto: abierto, cerrado (rechazado), filtrado por firewall o inaccesible. |
| **HTTP(S)** | Pide una página web y mide cada fase. Informa el certificado y las redirecciones. |

Cada prueba trabaja sobre un solo destino y se puede cancelar. Los resultados se guardan en el historial.

**En Linux:** ping y traceroute usan las herramientas del sistema, con tiempos en fracciones de milisegundo. La espera por eco o sonda se redondea a segundos enteros. En un salto de traceroute, cada sonda puede responder desde un equipo distinto: se muestran todos.

## 6. Adaptadores

Muestra todos los adaptadores de red que informa el sistema: IPv4 e IPv6, MAC, gateway, DNS, DHCP, velocidad de enlace y, en Wi-Fi, red, señal, estándar y banda. Si Windows no entrega los datos Wi-Fi (en Windows 11 puede requerir los servicios de ubicación), la vista lo indica.

**En Linux:** los datos vienen de `ip`, `/sys`, `resolvectl` y NetworkManager (`nmcli`). Se agrega el canal Wi-Fi; no se muestran la señal en dBm, el estándar 802.11 ni la categoría de red, que Linux no informa sin herramientas adicionales. Sin NetworkManager no hay datos Wi-Fi, nombre de red ni conectividad según el sistema, y la vista lo indica.

## 7. Wi-Fi

> Fase 14 (versión 1.5.0). Muestra las redes Wi-Fi que ve la placa de este equipo, propias y vecinas: canal, banda, señal y seguridad. Con escaneos en varios puntos del lugar calcula la cobertura, la ocupación de los canales y una sugerencia de canal. **Solo lectura:** V-RAPTOR no cambia la configuración de ningún punto de acceso.

1. **Escanear:** elija la red de la Topología a la que corresponde el escaneo (o *Sin red*, para un escaneo suelto) y escriba el punto de medición, por ejemplo «Recepción» u «Oficina 2, junto a la ventana». Pulse **Escanear**; tarda unos segundos y se puede cancelar. Repita en cada punto del lugar.
   - **En Windows** se pide un escaneo nuevo a la placa, con la señal en dBm, el ancho de canal y la seguridad. Si eso no es posible (por ejemplo, una política bloquea el compilador que usa PowerShell), se usan los últimos resultados que guardó Windows: sin dBm ni ancho, y la pantalla lo indica.
   - Si el equipo no tiene Wi-Fi, la placa está apagada o falta el permiso de ubicación (Windows 11), el escaneo queda como **fallido** con el mensaje del sistema. Nunca se muestra una lista vacía como si no hubiera redes.
2. **SSID propios de la red:** escriba los nombres de las redes Wi-Fi que pertenecen a la red (y marque las de invitados), o use **Es propia** en la tabla de redes vistas. Con eso se separan los puntos de acceso propios de los vecinos y Seguridad revisa su cifrado.
3. **Análisis:** con una red elegida, usa el último escaneo de cada punto; sin red, el escaneo elegido en el historial.
   - **Ocupación por canal:** gráfico y tabla por banda. En 2,4 GHz se separan las redes en el mismo canal (comparten el tiempo de aire) de las que se superponen. Sin el ancho de canal se supone 20 MHz y se dice. En 5 GHz se marcan los canales **DFS** (52 a 144).
   - **Cobertura por punto:** la mejor señal de cada SSID propio en cada punto. Con dBm se clasifica según la referencia habitual de diseño (no es una norma): buena desde −67 dBm, aceptable hasta −70, débil hasta −80 y muy débil por debajo. Con solo % no se clasifica.
   - **Sugerencia de canal:** en 2,4 GHz, el canal entre 1, 6 y 11 con menos ocupación de las redes vecinas (ponderada por su señal); en 5 GHz, el canal no DFS con menos redes. Se muestra el cálculo y su límite: es lo que vio este equipo en esos puntos y en ese momento. **Nunca se aplica**: el cambio lo hace usted en el punto de acceso, si le parece.
   - **Puntos de acceso propios en el mismo canal:** dos propios en el mismo canal con buena señal en un mismo punto, como *probable* competencia por el canal.
4. **Puntos de acceso aprobados:** un BSSID nuevo con un SSID propio aparece en Seguridad como hallazgo (puede ser un punto de acceso nuevo legítimo o uno falso) hasta que usted lo **aprueba**. El primer escaneo de la red sirve de base. Apruebe solo los que reconoce.
5. **Redes vistas:** tabla con filtros por banda y por propias o vecinas.
6. **Historial de escaneos:** ver o **borrar** un escaneo (se borra lo visto en él; no se puede deshacer).
7. **Exportar** un escaneo o la cobertura: CSV, CSV para Excel en español, JSON, PDF o Markdown. **Anonimizar** está marcado por defecto: los SSID pasan a «Red propia 1» o «Red vecina 3», los BSSID se quitan y los puntos de medición pasan a «Punto 1».

**Seguridad Wi-Fi** (en la pestaña Seguridad de la red): SSID propio sin cifrado (alta; media si es de invitados y hay una verificación de aislamiento confirmada), WEP (crítica), solo WPA o TKIP (alta), WPA2-Personal sin WPA3 (baja, informativa) y el BSSID desconocido con un SSID propio (media, *posible*). Las redes vecinas solo se informan.

La vista **Adaptadores** muestra además el canal de la conexión Wi-Fi actual.

**En Linux:** se usa NetworkManager (`nmcli`), con la señal solo en %; no se informan el estándar ni la carga del punto de acceso. Todavía no se validó en Ubuntu (pendiente).

## 8. Topología

> Fases 12, 13 y 14 (versiones 1.2.0 a 1.5.0). Tiene el **relevamiento** (qué equipos hay en una red, qué servicios ofrecen y qué tipo de equipo parece cada uno), la **lectura de switches y routers por SNMP** (VLAN, puertos y vecinos), el **mapa** de la red, el análisis de la **segmentación**, el análisis de **seguridad** con verificación de aislamiento y el **planificador** de propuestas con su **simulación** y el **plan de implementación** con las exportaciones. Desde 1.4.0, el **monitoreo**: qué cambió entre relevamientos, línea base, avisos y relevamientos programados (pestaña Cambios). Desde 1.5.0, el **informe para el cliente** (pestaña Informe).

La red elegida arriba (cliente o sitio) es común a las ocho pestañas: **Relevamiento**, **Cambios**, **Topología**, **Segmentación**, **Seguridad**, **Planificador**, **Plan de implementación** e **Informe**.

### Relevamiento

**Use el relevamiento solo en redes en las que tiene autorización.** Relevar una red ajena puede ser ilegal y disparar alertas de seguridad. V-RAPTOR solo lee y prueba: no modifica ningún equipo.

1. **Red:** con **Nueva red**, registre el cliente o sitio (nombre obligatorio; cliente, ubicación y notas opcionales). El inventario y los relevamientos quedan asociados a esa red.
2. **Alcance:** los botones muestran las subredes de este equipo; pulse uno para agregarlo. También puede escribir, una por línea, una red (`192.168.1.0/24`), un rango (`192.168.1.10-192.168.1.50` o `192.168.1.10-50`) o una dirección.
   - Solo se aceptan redes privadas (10/8, 172.16/12, 192.168/16 y sus equivalentes IPv6) y de enlace local. En IPv6, solo direcciones individuales.
   - Máximo 1024 direcciones por relevamiento; a partir de 256 se avisa que puede tardar.
   - **Revisar alcance** muestra cuántas direcciones se van a recorrer, sin enviar nada. Si alguna entrada está fuera de las subredes de este equipo (se llega a través del router), hay que confirmarlo: de esos equipos no se obtiene la MAC.
3. **Métodos**, de menor a mayor impacto. La lectura pasiva (tabla de vecinos, interfaces y rutas) se hace siempre y no genera tráfico. Se pueden desactivar el ping, la conexión TCP a 12 puertos conocidos (solo se abre la conexión, no se envían datos) y los nombres por DNS inverso (se consultan a los servidores DNS del sistema; los nombres del archivo `hosts` de este equipo no se usan).
4. **Autorización:** indique quién autorizó el relevamiento (y, si quiere, una referencia: orden de trabajo, correo) y confirme. Queda registrado junto con la fecha y el alcance.
5. **Iniciar relevamiento.** Se ve la etapa y el avance; se puede cancelar. Mientras corre, no se pueden hacer otras pruebas. El tiempo depende de cuántas direcciones haya y de cuántas respondan (todavía no se midió en una red real).

**Inventario:** un equipo por fila, con IP, MAC (indica si es aleatoria), nombre, tipo y sistema estimados, servicios abiertos, cómo respondió y cuándo se vio por última vez. El tipo y el sistema son **estimaciones**: cada una indica su certeza (*Confirmado*, *Probable*, *Posible* o *No verificable*) y, en **Evidencias**, en qué se basa. Por ejemplo, el gateway de la tabla de rutas es un router confirmado; los puertos 9100 y 631 abiertos indican una impresora probable.

Un relevamiento sin la conexión TCP (solo ping, o cancelado antes de esa etapa) no sabe qué puertos tiene cada equipo: actualiza cuándo se vio, pero conserva el tipo, el sistema, las evidencias y los puertos del último relevamiento completo. Si un equipo nunca se probó por TCP, la columna dice **No probados**; si la prueba quedó a medias, **(prueba incompleta)**.

**Sus datos de cada equipo:** con **Editar** (debajo de la IP) puede indicar el nombre, el tipo (reemplaza al estimado), la **criticidad** (crítico, normal o baja) y notas. Se guardan aparte de lo observado: los relevamientos siguientes no los cambian. La columna **Segmento** indica a qué segmento pertenece el equipo (ver Segmentación).

**Qué no se ve:** equipos que no responden al ping ni a las conexiones y están en otra subred; equipos detrás de un firewall; los switches no administrables. La topología física y las VLAN solo se ven si se leen los switches por SNMP (abajo). Un relevamiento cancelado o con errores se guarda como tal, con lo que se llegó a relevar.

**En Linux:** usa `ip neigh` y el `ping` del sistema (paquetes `iproute2` e `iputils-ping`). Todavía no se validó en un equipo Linux real.

#### Lectura de switches y routers (SNMP)

Panel debajo del relevamiento. Consulta switches administrables, routers y puntos de acceso que tengan SNMP habilitado, para saber **qué equipo está en qué puerto**, qué **VLAN** hay y cómo están **conectados** entre sí. **Solo lee:** usa las tablas estándar (sistema, interfaces, direcciones, ARP, bridge, VLAN, tabla de reenvío, vecinos LLDP y CDP y, desde 1.6.0, el inventario físico de ENTITY-MIB: modelo, versiones y número de serie; MTU, dúplex, contadores, errores y descartes de las interfaces; y la tabla de rutas, salvo que tenga más de 2000) por el puerto UDP 161, de a un equipo y con ritmo limitado. No cambia ninguna configuración y no prueba contraseñas ni comunidades por su cuenta: usa solo la credencial que usted indique. **Use SNMP solo en equipos que tiene autorización para consultar.**

Desde 1.6.0, con equipos **Juniper, Fortinet, Cisco y MikroTik**, V-RAPTOR lee además algunos datos de la MIB del fabricante: número de serie y versión del sistema; en FortiGate, el modo de alta disponibilidad y la cantidad de dominios virtuales; en Cisco, las VLAN y los troncales de VTP y la tabla de reenvío de cada VLAN; en MikroTik, los vecinos que ve RouterOS. En Cisco, la tabla de reenvío de cada VLAN se pide con SNMPv3 por el contexto `vlan-<número>` o, con SNMPv2c, con la comunidad `comunidad@<número>`: si la credencial no tiene permiso para eso, la tabla MAC queda como *No accesible*. **Estos adaptadores se probaron solo con datos de muestra, todavía no con un equipo real de cada marca.** Los demás equipos (TP-Link, HPE/Aruba, Ubiquiti y otros) se leen con las tablas estándar.

1. **Credenciales de esta red:** con **Nueva credencial** cargue la del equipo:
   - *SNMPv3 (recomendada)*: usuario, nivel de seguridad, autenticación (SHA-1, SHA-224, SHA-256, SHA-384, SHA-512 o MD5, antiguo) y cifrado (AES-128, AES-256 o DES, antiguo y débil), con claves de al menos 8 caracteres.
   - *SNMPv2c*: la comunidad, que viaja en texto claro por la red.

   La comunidad y las claves se guardan **cifradas** con el almacén seguro del sistema (ver Privacidad) y la pantalla nunca las vuelve a mostrar: para cambiarlas, se escriben completas de nuevo. Si el sistema no tiene almacén seguro, no se pueden guardar; se puede igual consultar con una credencial **sin guardar**, que se usa solo en esa consulta.
2. **Destinos:** una dirección por línea (se admite un comentario después de `#`), solo privadas y como máximo 32. **Agregar sugeridos del inventario** suma los routers, switches, firewalls y puntos de acceso relevados.
3. **Credencial:** una guardada o *Sin guardar (escribirla para esta consulta)*.
4. **Autorización:** quién autorizó (y una referencia opcional) y la confirmación. La consulta queda registrada con eso y con la credencial usada, sin el secreto.
5. **Iniciar consulta SNMP.** Se ve el avance por equipo y por tabla; se puede cancelar. Por equipo hay un límite de 50 000 valores y la consulta entera tiene un máximo de 10 minutos. Si un equipo no responde o rechaza la credencial, queda **parcial** con el motivo; una tabla que el equipo no tiene se indica como no disponible, no como error.

**Consultas anteriores** (al pie del panel): cada consulta con su resultado por equipo; **Ver lo leído** muestra el detalle de un equipo (sistema, interfaces, VLAN, vecinos). Desde 1.6.0 agrega la **identificación** (fabricante, modelo, firmware, sistema y número de serie, cada dato con su fuente y su certeza), el **adaptador** usado, las **capacidades** del equipo (qué se pudo leer y qué no, y por qué), una nota si la tabla de reenvío es antigua y una tabla de **interfaces** con clase, estado, velocidad y dúplex, MTU, modo, VLAN nativa y permitidas, agregado y errores.

**Qué cambia con lo leído:** se usa la última consulta de cada equipo; no se modifica lo relevado.

- **Inventario:** el equipo consultado toma su tipo según lo que publica (switch, router o switch de capa 3, *probable*), salvo que usted o el relevamiento ya lo hayan indicado con certeza. Los equipos conocidos solo por la IP toman la MAC de la tabla ARP del router. La columna **Switch y puerto (SNMP)** indica dónde se vio cada equipo: *probable* si es la única MAC de ese puerto, *inferido* si hay varias (por ejemplo, otro switch o un AP detrás). Los puertos que conectan dos switches no ubican equipos. Desde 1.6.0, la columna **Fabricante y modelo (SNMP)** muestra lo que identificó la lectura.
- **Antigüedad** (desde 1.6.0): SNMP no dice cuándo se aprendió cada MAC, así que cada ubicación lleva la fecha de la lectura que la dio. Si esa lectura tiene más días que el umbral de Configuración (7 por omisión), la ubicación se marca **Histórica**: se muestra con su fecha, pero el equipo pudo cambiar de puerto y el plan no la usa. Para actualizarla, vuelva a leer el switch.
- **Mapa, Segmentación, Seguridad y Plan:** ver cada sección.

Lo que no se ve: lo que el equipo no publica en las tablas estándar (por ejemplo, un switch sin la tabla de VLAN Q-BRIDGE no informa sus VLAN), los equipos que no transmitieron hace rato (la tabla de reenvío los olvida) y los switches no administrables.

#### API de los equipos

Panel debajo de SNMP, para leer firewalls y routers **Juniper** (Junos) y **Fortinet** (FortiOS) por su API REST, **solo con consultas de lectura** (GET): identificación, interfaces con su **zona**, vecinos LLDP, rutas, ARP, **zonas y políticas** de firewall, en Junos la tabla de reenvío y, en FortiOS (desde 1.7.0), los **SSID** de los AP administrados con su aislamiento entre clientes. No cambia ninguna configuración. **Use la API solo en equipos que tiene autorización para consultar.** **Estos adaptadores se probaron solo con datos de muestra, todavía no con un equipo real.**

1. **Credenciales de API de esta red:** con **Nueva credencial de API** elija el equipo y la autenticación: un **token** (FortiOS) o **usuario y contraseña** (Junos). Use en el equipo un usuario o un perfil de API **de solo lectura**, limitado a la dirección de su equipo (ver la guía de abajo). El secreto se guarda **cifrado** con el almacén seguro del sistema, como el de SNMP, y la pantalla no lo vuelve a mostrar. El puerto es opcional: si queda vacío, 3443 en Junos y 443 en FortiOS. En un FortiGate con varios dominios virtuales, indique el **VDOM** (vacío: `root`).
2. **Certificado del equipo:** escriba la IP (solo direcciones privadas) y el puerto, y pulse **Leer huella**. V-RAPTOR solo hace el saludo TLS: no envía ninguna consulta ni credencial. Muestra la **huella SHA-256**, el sujeto, el emisor (y si es autofirmado) y las fechas de validez.
3. **Compare la huella** con la que muestra el equipo en su consola o su interfaz web. Si es la misma, marque la casilla y pulse **Aceptar huella**. V-RAPTOR vuelve a leer el certificado antes de guardarla: si el equipo ya presenta otro, no la acepta.

**Por qué la huella:** casi todos los equipos usan un certificado propio, que Windows no reconoce. V-RAPTOR solo se va a conectar a un equipo cuyo certificado tenga **exactamente** la huella que usted aceptó y esté vigente; si cambia, no envía nada y lo avisa. Si un equipo renovó su certificado, al leer la huella aparece **Distinta de la aceptada**: verifíquelo en el equipo antes de aceptar la nueva. Aceptar o reemplazar una huella queda en el registro de actividad.

4. **Consulta por API:** escriba la IP del equipo, elija su credencial y pulse **Agregar equipo** (hasta 32). **Agregar los equipos con huella aceptada** suma los equipos cuya huella aceptó, si una sola credencial corresponde a ese puerto. Cada equipo muestra si tiene huella aceptada para su IP y el puerto de su credencial: **sin huella, no se le envía nada**.
5. **Autorización:** quién autorizó (y una referencia opcional) y la confirmación. La consulta queda registrada con los equipos, la credencial (sin el secreto) y el VDOM.
6. **Iniciar consulta por API.** Se ve el avance por equipo y por ruta; se puede cancelar. Los equipos se leen de a uno, con pausas; la consulta entera tiene un máximo de 10 minutos. Una ruta que el equipo no tiene queda *No soportada* sin frenar a las demás; una credencial rechazada, un problema de certificado o la falta de conexión cortan ese equipo. En FortiOS anterior a 7.0 se lee solo la identificación.

**Consultas anteriores** (al pie del panel): cada consulta con su resultado por equipo, el adaptador, la versión leída y el **estado de cada ruta** (*Leída*, *Error* con el motivo, *Respuesta no reconocida*, *No soportada en esta versión* o *No se pidió*). Lo guardado es lo que interpretó V-RAPTOR: nunca la respuesta completa del equipo ni la credencial.

**Qué cambia con lo leído:** se usa la última consulta de cada equipo, junto con su última lectura SNMP. Lo de SNMP manda; la API completa lo que falta.

- **Inventario:** la columna **Fabricante y modelo (SNMP o API)** dice si el equipo se leyó por SNMP y por API o solo por API. **Ver lo leído** muestra las dos lecturas, la fuente de cada dato de la identificación (`api:` y la ruta), la **zona** y el rol de cada interfaz, las interfaces que solo vio la API y, desde 1.7.0, las tablas del firewall:
  - **Zonas:** sus interfaces con sus direcciones y el **segmento** al que corresponde cada una. El segmento sale de las direcciones de las interfaces, nunca del nombre de la zona; el uso (invitados, usuarios, servidores…) es el que usted le asignó al segmento en Segmentación.
  - **Políticas,** tal cual y en su orden: zonas, direcciones, servicios, acción, estado (habilitada, deshabilitada o *sin efecto* si una denegación anterior con todo «cualquiera» la cubre), registro (*No informado* si la respuesta no lo dice) y **evaluación**. Solo se evalúa lo que no depende de objetos: «cualquiera» es el valor literal (`all`, `ALL` o `any`). Los objetos de dirección y de servicio, NAT, otras acciones (por ejemplo `ipsec`) y las zonas sin segmento conocido quedan **Revisar a mano**, con el motivo.
- **Capacidades:** *API* y *Zonas y políticas de firewall* quedan verificadas, no soportadas o no accesibles según la última consulta.
- **Mapa:** los vecinos LLDP que informa la API también dibujan sus conexiones, con el fundamento «Vecino LLDP leído por la API del equipo».
- **Seguridad:** las discrepancias entre SNMP y la API (por ejemplo, un número de serie distinto) aparecen con las demás. Los hallazgos de interfaces siguen saliendo solo de SNMP.

**Guía: acceso de solo lectura en el equipo.** Los pasos salen de la documentación pública de cada fabricante; verifíquelos con la de su versión.

- **Junos (SRX):** un usuario de clase `read-only` (`set system login user lector class read-only authentication plain-text-password`), la API REST por HTTPS (`set system services rest https port 3443` con el certificado del equipo en `server-certificate`) y el acceso limitado a la dirección de su equipo (`set system services rest control allowed-sources <su IP>`). V-RAPTOR usa usuario y contraseña.
- **FortiOS (FortiGate):** un perfil de administrador con todos los permisos en *Lectura* (*System > Admin Profiles*), un **administrador de API REST** con ese perfil y con **hosts de confianza** limitados a la dirección de su equipo (*System > Administrators > Create New > REST API Admin*), y el token que genera. El token se envía en el encabezado, nunca en la dirección.

### Cambios

Qué cambió en la red entre un relevamiento y otro, calculado con lo observado en cada uno. El título de la pestaña indica cuántos avisos nuevos hay.

- **Avisos:** al terminar cada relevamiento completo, V-RAPTOR lo compara con el completo anterior y guarda los cambios que conviene revisar: un equipo nuevo que no está en la línea base, otra MAC en el gateway, en un equipo de infraestructura o en uno crítico, un servicio nuevo de administración o de acceso remoto (22, 80, 443, 445, 3389, 5060, 8080, 8443), un equipo crítico que no respondió y, con SNMP, un equipo crítico en otra VLAN. A cada aviso se le puede poner un estado (*Nuevo*, *Revisado* o *Esperado*) y una nota. **Mostrar** filtra por estado.
- **Comparar relevamientos:** elija el anterior y el posterior (por omisión, los dos últimos completos). Cada cambio indica su **certeza**: un equipo que no respondió nunca se da por confirmado (puede estar apagado, desconectado o bloquear el ping). Si los dos relevamientos no son comparables (otro alcance, otros métodos), se avisa antes del resultado. Los cambios de servicios se comparan solo si los dos probaron TCP; los de nombre, solo si los dos consultaron el DNS. Desde 1.6.0, si un switch o router se leyó por SNMP en los dos momentos (con la misma IP), también se comparan su **modelo, firmware o sistema** (solo si los dos datos salen de la misma fuente), el **estado y el modo** de sus interfaces físicas y agregados, las **VLAN permitidas** en cada troncal y sus **rutas** (agregadas, quitadas o con otro siguiente salto; solo si las dos tablas se leyeron completas). Estos cambios son informativos: no se marcan para revisar ni generan avisos.
- **Relevamientos de esta red:** **Repetir** carga el mismo alcance y los mismos métodos en la pestaña Relevamiento; la autorización se vuelve a pedir. **Aprobar sus equipos** pasa a la línea base los equipos de ese relevamiento.
- **Línea base:** los equipos que usted reconoce. Un equipo que no está aprobado aparece como **Desconocido** en el inventario, el mapa y los cambios: no significa que sea malicioso, solo que nadie lo reconoció. Se puede aprobar un equipo desde la comparación, los de un relevamiento o todo el inventario (con confirmación), con una nota opcional, y quitarlo después. Un equipo con MAC aleatoria puede volver con otra MAC y no coincidir.

- **Relevamientos programados:** repiten un relevamiento completo de referencia (mismo alcance, mismos métodos) cada cierto tiempo (de 1 hora a 1 semana) hasta una fecha (como máximo 90 días). Hay que indicar quién autorizó y confirmarlo. Funcionan **solo mientras V-RAPTOR está abierto**: no se instala ningún servicio. Si la app estuvo cerrada, la corrida pendiente se hace una sola vez al abrirla.
  - Antes de cada corrida, V-RAPTOR verifica que este equipo sigue en la misma red: tiene que estar conectado a una subred del alcance, y el gateway tiene que tener la misma MAC que en el relevamiento de referencia. Si no (por ejemplo, la notebook está en la red de otro cliente), la corrida se **omite** y queda anotada en *Últimas corridas omitidas*.
  - Si hay otra prueba en curso, espera a que termine. Con el equipo funcionando a batería, la corrida se omite.
  - Se puede **pausar**, **reanudar** y **eliminar**. Al pasar la fecha, se detiene sola (*Vencida*). Para cambiar el alcance, elimínela y cree otra con una autorización nueva.
  - Una corrida programada que empieza con la pestaña Relevamiento abierta se ve ahí y se puede cancelar. En la lista de relevamientos aparece como *Programado*.
  - Si una corrida detecta cambios para revisar, o si la programación vence, aparece una **notificación del sistema** con la cantidad y el nombre de la red (sin direcciones ni equipos). Se desactiva en Configuración.

**Exportar la comparación:** debajo del resultado, en PDF, Markdown, CSV (para Excel en español o estándar) o JSON, con los dos relevamientos elegidos. Incluye los relevamientos comparados, la comparabilidad, el resumen, cada cambio con su certeza y las limitaciones. La casilla **Anonimizar** funciona como en el Plan de implementación. La línea base se exporta desde *Exportar datos* en el Plan de implementación.

**Políticas de firewall** (desde 1.7.0): si un firewall se consultó por API antes de cada relevamiento, la comparación suma las políticas agregadas, quitadas y cambiadas (acción, estado, zonas, direcciones, servicios, registro, NAT o posición), por su id o por su nombre. Se usa la última consulta por API hasta cada relevamiento; debajo del resultado dice en cuántos equipos se compararon. Es informativo: no pide revisión ni genera avisos.

En el inventario, las columnas **Línea base** y **Cambios** muestran lo mismo por equipo. En el mapa, los equipos nuevos del último relevamiento llevan la marca **NUEVO** y los desconocidos otro borde; el filtro *Solo los equipos que no están en la línea base* deja solo esos (y el gateway). En el **Panel**, la tarjeta **Cambios sin revisar** muestra los avisos nuevos de cada red.

### Topología

Mapa lógico armado con los relevamientos de la red: Internet arriba, después el gateway, las subredes y, dentro de cada subred, sus equipos. Este equipo y el gateway se destacan con otro color.

- **Conexiones:** cada línea tiene un tipo, que se ve en la leyenda: *lógico confirmado* (línea continua, por ejemplo, el gateway de la subred según la tabla de rutas), *inferido* (discontinua, por ejemplo, la salida a Internet, que el relevamiento no verifica) o *desconocido* (punteada).
- **Conexiones físicas** (con SNMP, curvas): *físico confirmado* entre equipos que se anuncian por LLDP o CDP; *físico probable* cuando el puerto del switch tiene una sola MAC; *inferido* cuando tiene varias. Cada una indica el puerto de cada extremo, también en las propiedades del equipo y en la tabla **Enlaces entre equipos (lectura SNMP)**. **Vecinos LLDP/CDP no relevados** lista los equipos que un switch anuncia por LLDP o CDP y no están en el inventario.
- **Evidencia de cada conexión física** (desde 1.6.0): *corroborada* cuando la confirman dos fuentes independientes (por ejemplo, los dos extremos por LLDP, o un extremo por LLDP y la MAC del otro en la tabla de reenvío de ese puerto), con un círculo en el medio de la línea; *confirmada* con una sola fuente directa; *inferida* cuando sale solo de la tabla de reenvío. LLDP y CDP del mismo equipo cuentan como una sola fuente. Una conexión con **discrepancias** abiertas o revisadas (por ejemplo, velocidad o VLAN nativa distintas en las dos puntas) lleva un **«!»**; las que usted dio por esperadas o falsas no se marcan. Las conexiones físicas se pueden **elegir** (clic o `Tab` y `Enter`): el panel muestra la evidencia, el tipo de enlace, el troncal con sus VLAN permitidas, cada fuente con su fecha y las discrepancias. El estado de una discrepancia se cambia en la pestaña Seguridad.
- **Equipos leídos por SNMP:** sus propiedades muestran fabricante, modelo, firmware, las VLAN observadas y los gateways que alojan (interfaces de VLAN o subinterfaces).
- **Equipos relevados a través del router** se agrupan por la entrada del alcance, con borde punteado: su subred real no se conoce.
- **Una subred no es necesariamente una VLAN:** el mapa no lo supone.
- **Usar el mapa:** rueda del mouse o botones **+** y **−** para el zoom; arrastrar para moverlo; **Ajustar** para verlo completo. Con el teclado: `Tab` recorre los elementos, `Enter` los selecciona, las flechas desplazan. Al seleccionar un elemento, el panel de la derecha muestra sus datos y sus conexiones, cada una con el motivo por el que se dibuja.
- **Buscar** por IP, nombre o MAC: resalta las coincidencias y centra el mapa en la primera.
- **Filtros:** por tipo de equipo, por subred o grupo y por VLAN (las que usted indicó en Segmentación). El gateway se muestra siempre. Desde 1.6.0, por **capa** (*Física*: solo las conexiones entre equipos; *Lógica*: solo subredes y gateways) y por **VLAN observada** por SNMP: deja las conexiones que llevan esa VLAN y atenúa los equipos que no se vieron en ella. Un equipo que no informa VLAN queda atenuado aunque esté en ella. Las zonas de firewall leídas por API se ven en el inventario; el mapa todavía no las filtra.
- Los segmentos con nombre o VLAN los muestran en su encabezado. Los segmentos que usted declaró tienen borde punteado y sus conexiones son *inferidas*: no se observaron desde este equipo.
- **Tabla:** la misma información en forma de tabla, útil con lector de pantalla.
- **Exportar SVG o PNG:** guarda el mapa tal como está filtrado. El archivo contiene direcciones y nombres de la red del cliente: compártalo solo con quien corresponda.

### Segmentación

Analiza cómo está dividida la red hoy. **Una subred no es necesariamente una VLAN**, y desde un solo equipo no se ve si hay filtrado entre segmentos ni entre equipos del mismo segmento.

- **Segmentos:** cada uno con su subred, origen, VLAN, gateway, rango de direcciones asignables (y broadcast), sus equipos con el porcentaje del rango que ocupan, y si se relevó (completo o en parte).
  - *Observado*: subred de una interfaz de este equipo en algún relevamiento, con el gateway de su tabla de rutas.
  - *Declarado por el usuario*: con **Declarar segmento** indique una subred que conoce pero que no se ve desde este equipo (por ejemplo, la de los servidores, a la que se llega a través del router), con nombre, VLAN, gateway y notas opcionales. Los equipos del inventario que estén dentro pasan a ese segmento. En **Equipos sin segmento conocido**, el botón **Declarar como segmento** completa la subred por usted.
  - Con **Editar**, a un segmento observado solo se le agregan nombre, VLAN y notas; **Quitar mis datos** los borra. Un segmento declarado se puede **eliminar**.
- **VLAN:** la que usted indica queda como *configurada*. Con SNMP, la tabla **VLAN observadas** muestra las que tienen los switches consultados: número, nombre, switch, puertos sin etiqueta y con etiqueta, equipos y la subred inferida por los equipos que están en ella. Junto a cada subred, **Adoptar como VLAN del segmento** la copia como VLAN configurada de ese segmento (se conservan el nombre y las notas); no cambia nada en el switch. Si la VLAN configurada y la observada no coinciden, se marca como detección (*probable*).
- **Uso del segmento:** con **Editar** se le indica un perfil (por ejemplo, Gestión de infraestructura o Usuarios). Lo usa Seguridad para saber cuál es la VLAN de gestión, y el Planificador al copiar la segmentación actual.
- **Detecciones**, cada una con su certeza (*Confirmado*, *Probable*, *Posible*), sus evidencias y sus limitaciones: segmentos que se solapan; una IP vista con más de una MAC; varios gateways o routers en un segmento; equipos críticos junto a equipos de uso general (estaciones de trabajo, IoT, equipos con MAC aleatoria). La criticidad la indica usted en el inventario; si no la indicó, un servidor se toma como *posiblemente* crítico. *Revisar* marca lo que conviene mirar; *Informativo*, lo que puede ser normal.
- **Información que falta:** segmentos no relevados o relevados en parte, relevamientos incompletos o sin ping, segmentos sin gateway y equipos cuya subred no se conoce. Que no haya detecciones no garantiza que la segmentación sea correcta.

### Seguridad

- **Hallazgos de la red actual:** condiciones de riesgo según lo relevado: equipos críticos junto a equipos de uso general, conflictos de direcciones, equipos críticos sin segmento conocido, servicios expuestos (escritorio remoto, recursos compartidos, SSH, administración web sin cifrar, cámaras, telefonía) y el resultado de las verificaciones de aislamiento. Con SNMP se suman: equipos que responden por SNMPv2c (sin cifrar), equipos que aceptan una comunidad por defecto (`public` o `private`, si fue la que usted usó), equipos de usuarios o invitados en la VLAN de gestión (la de los segmentos con uso Administración o Gestión de infraestructura) y equipos finales en la VLAN 1. Con la línea base y la comparación de la pestaña Cambios se suman: **equipos desconocidos en un segmento crítico o de gestión** (los segmentos con uso Administración, Gestión de infraestructura o Servidores críticos; solo si la red tiene línea base) y **cambio de MAC en un gateway** entre los dos últimos relevamientos completos (probable: puede ser un reemplazo del router). Desde 1.6.0, con lo leído por SNMP se suman: **interfaces con errores o descartes** por encima del 1 % de los paquetes, **enlaces en dúplex medio** a 100 Mb/s o más, **troncales sin vecino LLDP ni CDP** y **enlaces con velocidades distintas en las dos puntas** (este último, mientras la discrepancia esté abierta o revisada). Desde 1.7.0, con las políticas leídas por API de un firewall: una **política que permite de invitados a redes internas** (de la zona de un segmento no confiable a la de uno interno, crítico o de gestión; confirmada si origen y destino son «cualquiera», probable con objetos), una **política que permite todo** (cualquier origen, destino y servicio hacia una red interna o hacia cualquier zona; la salida a Internet no se marca) y una **política que permite sin registrar** (solo si la respuesta del equipo lo dice). Para las dos primeras, los segmentos tienen que tener su uso indicado en Segmentación. Cada uno tiene:
  - **Severidad** (crítica, alta, media, baja, informativa): qué tan grave sería.
  - **Certeza** (confirmado, probable, posible, no verificable): cuánto está probado. Un puerto abierto está confirmado, pero eso **no es una vulnerabilidad confirmada**: V-RAPTOR no identifica el software.
  - En **Evidencias, impacto y recomendación**: el detalle, las limitaciones y el **estado**. Márquelo como *riesgo aceptado*, *resuelto* o *falso positivo* (con una nota que diga por qué). El estado se conserva cuando el análisis se repite. Con **Mostrar** elige qué estados ver.
- **Discrepancias entre fuentes** (desde 1.6.0, con lecturas SNMP): datos que dos fuentes informan distinto, con las dos versiones y su fuente. Por ejemplo: un vecino LLDP en un puerto y su MAC en la tabla de reenvío de otro, velocidad, VLAN nativa o VLAN permitidas distintas en las dos puntas de un enlace, dos fuentes confirmadas con distinto modelo o firmware, o un nombre anunciado por LLDP distinto del del inventario. Márquela como *revisada*, *esperada* o *falsa*, con una nota opcional, y pulse **Guardar estado**. Las esperadas y las falsas dejan de marcarse con «!» en el mapa y no dan hallazgos; el estado se conserva mientras la discrepancia siga existiendo en los datos. Con **Mostrar** elige ver las abiertas y revisadas, todas, o las esperadas y falsas.
- **Hallazgos de una propuesta:** los de la última versión de la propuesta elegida: invitados con acceso a segmentos internos, administración accesible desde redes no confiables o desde Internet, "Todo el tráfico" entre segmentos, administración sin cifrar, reglas repetidas, segmentos de invitados sin aislamiento, críticos sin registro de accesos o mal asignados, conflictos de direcciones.
- **Verificación de aislamiento:** la única forma de comprobar, desde un solo equipo, que un segmento está realmente separado.
  1. Conecte este equipo al segmento que debería estar aislado (por ejemplo, el Wi-Fi de invitados). La pantalla muestra a qué subred está conectado ahora.
  2. Indique un nombre para ese segmento y su confianza (no confiable, restringido o interno).
  3. Escriba los destinos internos, uno por línea: `192.168.1.10` (puertos por defecto) o `192.168.1.10 22,443 # servidor`. **Agregar destinos sugeridos** suma los gateways, servidores, equipos de infraestructura y críticos del inventario. Solo se admiten direcciones privadas.
  4. Complete la autorización e inicie. Se hace un ping y una conexión TCP a cada puerto, sin enviar datos.
  5. Resultado por puerto: *Abierto* (el destino es alcanzable: el aislamiento no funciona), *Cerrado (respondió)* (respondió el destino o un firewall que rechaza), *Sin respuesta* (bloqueado, o el destino estaba apagado).
  6. Para confirmar un bloqueo, repita la verificación desde un segmento interno: si desde ahí los destinos responden, el bloqueo de la primera queda **confirmado**.

  En el gateway del propio segmento, DNS y ping son normales y no se cuentan. Las verificaciones quedan guardadas con la subred desde la que se hicieron y, desde 1.7.0, con los servidores DNS que usaba este equipo.
- **Aislamiento de invitados** (desde 1.7.0): por cada segmento con un uso no confiable (Invitados u otro perfil propio no confiable, indicado en Segmentación), un resultado y **cuatro capas** separadas, en **Las cuatro capas**:
  - **Configuración observada:** la VLAN del segmento, las zonas de los firewalls leídos por API que le corresponden, las políticas desde esas zonas (las que aceptan hacia segmentos internos, críticos o de gestión, las que lo deniegan y las demás), DNS y DHCP, y el **aislamiento entre clientes** de los SSID asociados (solo lo informa la API de FortiOS con AP administrados).
  - **Configuración inferida:** por ejemplo, qué equipo leído tiene interfaces en la subred de invitados y en una interna (enruta entre ellas), o que no se conoce ninguno.
  - **Política recomendada:** las reglas de la propuesta aceptada para ese segmento o, si no hay, el perfil del segmento.
  - **Prueba activa:** la última verificación de aislamiento hecha desde esa subred con confianza «no confiable», con los destinos alcanzados y el DNS que usaba el equipo (si es interno, se avisa como dependencia). **Ir a la verificación de aislamiento** lleva al formulario.

  Resultados: *No aislado (verificado)*, *Aislado para lo probado (verificado)*, *La configuración permite acceso interno, sin prueba*, *Configuración compatible con aislamiento, sin prueba*, *La configuración y la prueba no coinciden* o *Sin datos*. **Sin una verificación hecha desde el segmento, nunca dice «aislado»:** tener VLAN o zonas distintas no lo prueba.

### Planificador

Sirve para diseñar cómo debería quedar la red. **Una propuesta no modifica nada**: es un documento para revisar y, más adelante, simular y convertir en un plan de implementación.

1. **Nueva propuesta:** póngale nombre y elija el punto de partida:
   - *Plantilla recomendada*: Administración, Servidores críticos, Usuarios e Invitados, con reglas mínimas (invitados solo a Internet, DHCP y DNS; administración con protocolos seguros). Revise cada regla: la plantilla no conoce su red.
   - *Copia de la segmentación actual*: las subredes, VLAN y equipos de la pestaña Segmentación.
   - *Vacía*.
2. **Segmentos propuestos:** con **Agregar segmento** o **Editar**, indique nombre, perfil, VLAN, subred IPv4, gateway, prefijo IPv6 (opcional, /64), descripción, aislamiento entre clientes y registro de accesos. **Sugerir direccionamiento** completa las subredes que faltan dentro del bloque base que usted indique (por defecto 10.20.0.0/16), sin pisar las actuales; muestra la sugerencia y la aplica solo si usted la confirma.
3. **Equipos asignados:** elija el segmento de cada equipo del inventario, o use **Sugerir asignación** (según el tipo de cada equipo y los tipos de cada perfil; los de tipo desconocido quedan sin asignar).
4. **Matriz de comunicación:** todo lo que no permite una regla está **denegado**. Para agregar una regla elija origen, destino (un segmento, Internet o *Gateway del segmento*: los servicios del propio router), los servicios y una **justificación** de al menos 10 caracteres. Las celdas verdes son lo permitido.
5. **Validación:** a cada cambio se revisa el plan completo. Los *errores* (subredes que se solapan, gateway fuera de la subred, VLAN repetidas, rangos chicos, reglas sin justificación…) impiden aceptar la propuesta; los *avisos* (sin VLAN, VLAN 1, rango justo, un equipo crítico sin asignar…) conviene entenderlos.
6. **Guardar como versión N:** cada vez se crea una versión nueva; las anteriores no cambian y se pueden abrir desde **Versión**. Puede guardar con errores para no perder el trabajo. Mientras haya cambios sin guardar no se puede cambiar de propuesta, de versión ni de red; **Descartar cambios** vuelve a la versión abierta.
7. **Archivar** deja la propuesta en solo lectura (se puede desarchivar).
8. **Simulación y aceptación** (debajo de la matriz): **Simular** compara la red actual (último relevamiento y segmentación) con la versión abierta, o con los cambios sin guardar si los hay. Solo calcula: no cambia la red ni lo relevado. Muestra:
   - **Segmentos:** cuáles son nuevos, cuáles conservan una subred actual (con los cambios de gateway o VLAN) y cuáles la cambian; qué subredes actuales dejan de usarse.
   - **Equipos:** cuántos quedan en su subred, cuáles cambian de segmento o de dirección y cuáles quedan sin asignar.
   - **Reglas:** un resumen de las propuestas. Las reglas que aplica hoy la red no se ven desde un solo equipo.
   - **Verificaciones antes de aceptar:** los *errores* del plan (impiden aceptar) y avisos como una VLAN que hoy usa otra subred, un gateway propuesto que hoy tiene otro equipo, segmentos sin ninguna regla de salida, equipos que podrían ser críticos sin asignar o **dependencias de servicios** (por ejemplo, una impresora o un servidor DNS que deja de estar al alcance de los equipos que hoy comparten su segmento).
   - **Impacto:** DHCP (ámbitos nuevos o relay), DNS y Active Directory, VoIP (VLAN de voz, LLDP-MED), cámaras y grabador, sistemas de control, administración remota (incluido si este equipo perdería el acceso al router) y equipos que cambian de dirección.

   Cada punto indica su certeza: lo que depende de quién usa cada servicio o de qué equipos usan DHCP es *posible*, no confirmado. Para **aceptar** una versión, tiene que estar guardada, sin errores, recién simulada y con la casilla *Revisé los avisos* marcada. Aceptar solo marca la versión (aparece en la lista de propuestas) y queda en el registro de actividad; **Retirar la aceptación** la desmarca.

**Perfiles de segmento** (al pie): los 10 perfiles (Administración, Servidores críticos, Invitados, Usuarios, Gestión de infraestructura, IoT, CCTV, VoIP, Laboratorio, DMZ) con sus valores por defecto. Puede editarlos o restablecer los de fábrica; los cambios no alteran las propuestas existentes.

### Plan de implementación

Convierte una propuesta aceptada en un documento para aplicarla. **No cambia nada en la red** y no incluye comandos de configuración: dice qué hay que hacer, no cómo se hace en cada marca de equipo. Todo plan empieza con el aviso *Propuesta que requiere revisión técnica*.

1. **Generar:** elija una propuesta con versión aceptada (las que no tienen no aparecen) y pulse **Generar plan**. Antes se vuelve a simular la versión con el inventario de ese momento: si ahora tiene errores, hay que revisarla y aceptarla otra vez. Cada generación queda guardada; las anteriores no cambian.
2. **Ver:** elija un plan de la lista. Muestra el estado actual, la arquitectura propuesta, las VLAN, el direccionamiento (gateway y rango de DHCP), las reglas, los equipos afectados (dirección de hoy y propuesta), los cambios en switches, routers y firewalls, puntos de acceso y SSID de invitados, los **pasos**, las **pruebas de validación**, el **rollback**, los avisos de la simulación, un resumen de los hallazgos de seguridad y las limitaciones.
3. **Pasos:** están en el orden que minimiza los cortes. Primero la preparación (respaldos, ventana de mantenimiento, acceso de administración); después se crea lo nuevo (VLAN, interfaces, DHCP, reglas y *reglas de transición* que mantienen la comunicación actual), sin corte; luego se migra segmento por segmento, de lo menos a lo más crítico; al final se quitan las reglas de transición, se verifica el aislamiento (pestaña Seguridad) y se retiran las subredes viejas. Lo actual sigue funcionando hasta el final, y por eso se puede volver atrás en cualquier paso.
Con SNMP, el plan también muestra lo leído de cada switch, el **switch y puerto** de cada equipo afectado y los **puertos a cambiar** (VLAN de hoy y nueva), con un aviso cuando un puerto tiene equipos que van a segmentos distintos (la simulación también lo avisa). Los pasos de migración nombran el puerto; los troncales observados se listan, porque las VLAN nuevas tienen que pasar por ellos. Desde 1.6.0, una ubicación **histórica** (de una lectura más vieja que el umbral de Configuración) no se usa: esos equipos aparecen sin puerto y la simulación avisa cuántos hay, para que vuelva a leer el switch.
Con un firewall consultado por API (desde 1.7.0), el plan dice qué zona y qué interfaces sirven hoy la subred de cada segmento propuesto (por sus direcciones, no por el nombre de la zona), o que ninguna y hay que crearla. Suma el paso **Revisar las políticas actuales del firewall** con cada política habilitada que contradice la matriz: acepta entre dos segmentos que la matriz no comunica, acepta cualquier servicio donde la matriz permite solo algunos, o deniega todo donde la matriz permite. Una política con objetos de dirección o de servicio que no se leyeron se compara por sus zonas, y lo dice.
4. **Exportar el plan:** PDF (para leer o imprimir), Markdown (para editarlo) o JSON.
5. **Exportar datos:** la arquitectura actual y propuesta (PDF, JSON o Markdown), el inventario (con el switch, el puerto y la VLAN observada de cada equipo), los hallazgos, la tabla de VLAN, el plan de direccionamiento, la matriz de comunicación, las **VLAN observadas**, los **enlaces físicos**, desde 1.6.0 las **capacidades** y las **interfaces** de los equipos leídos y las **discrepancias entre fuentes**, desde 1.7.0 las **zonas** y las **políticas de firewall** leídas por API (con su evaluación) y el **aislamiento de invitados** con sus cuatro capas, o la **línea base** (CSV, CSV para Excel en español, JSON o PDF). El inventario exportado suma el fabricante, el modelo, el firmware y el número de serie leídos por SNMP. Para lo que depende de una propuesta, elija cuál: se usa su versión aceptada o, si no tiene, la última.

**Anonimizar** (casilla en cada exportación) quita las MAC, los nombres de los equipos (también dentro de los textos), las notas, el cliente y la ubicación, los números de serie y las descripciones de interfaz (desde 1.6.0), los nombres de zonas y de políticas de firewall (desde 1.7.0: pasan a «[zona 1]» y «[política 1]»), y llama a la red "Red (anonimizada)". Las IP quedan, porque sin ellas el plan no sirve. **No revisa lo que usted escribió** en el nombre o la descripción de una propuesta o de un segmento: revíselos antes de compartir el archivo.

Usted elige dónde guardar cada archivo. Cada exportación queda en el registro de actividad.

### Informe

Un documento de la red para entregar al cliente, con lo medido en V-RAPTOR. **No cambia nada en la red.**

1. **Secciones:** resumen, inventario, seguridad, cambios, Wi-Fi, rendimiento, propuesta, conclusiones del técnico y metodología y limitaciones. Todas vienen marcadas. Una sección elegida que no tiene datos no aparece vacía: se omite, y el índice dice por qué.
2. **Período:** limita los cambios y las pruebas a esos días. Vacío, sin límite.
3. **Pruebas de rendimiento:** las pruebas de Internet, LAN y diagnósticos no quedan asociadas a una red, así que usted marca las que se hicieron en esta (se ofrecen las del período). Las marcadas que quedan fuera del período no entran. El informe aclara que las eligió el técnico. Se resumen con la mediana, el mínimo y el máximo de las pruebas completas o parciales.
4. **Conclusiones y recomendaciones:** texto libre. Es lo **único** del informe que no sale de los datos, y se rotula así.
5. **Anonimizar:** quita el nombre de la red, el cliente, la ubicación, «Elaborado por», las MAC, los nombres de los equipos y, desde 1.6.0, los números de serie y las descripciones de interfaz (también dentro de los textos); desde 1.7.0, los nombres de zonas y de políticas de firewall pasan a «[zona 1]» y «[política 1]»; los SSID pasan a «Red propia 1» o «Red vecina 3», los BSSID se quitan y los puntos de medición pasan a «Punto 1». Los mismos reemplazos se aplican a sus conclusiones, pero revíselas: un dato que no es un nombre conocido por V-RAPTOR no se reemplaza.
6. **Vista previa:** muestra el informe tal como va a quedar, con las opciones elegidas.
7. **Generar informe:** en PDF (A4 vertical, con el nombre de la red arriba y la página abajo), Markdown (para editarlo) o JSON. Usted elige dónde guardarlo.

Con lecturas SNMP (desde 1.6.0), el inventario del informe suma el fabricante, el modelo, el firmware y el número de serie de cada equipo leído, sus **capacidades** (qué se pudo leer y qué no), un resumen de sus **interfaces** (cuántas hay, activas, troncales, de acceso y en dúplex medio) y las **discrepancias entre fuentes** con su estado. El detalle de cada interfaz se exporta desde el Plan de implementación. Con firewalls consultados por API (desde 1.7.0), suma las **zonas** y las **políticas de firewall** con su evaluación, y la sección Seguridad, el **aislamiento de invitados** de cada segmento con su resultado y sus cuatro capas.

El resumen son frases calculadas a partir de los datos, por ejemplo «7 hallazgos activos: 1 alto, 4 medios, 2 bajos» o «Señal propia buena en 3 de 4 puntos medidos». De la propuesta aceptada se resume la versión y su plan; el plan completo es un documento aparte (pestaña Plan de implementación).

**Borrador:** **Guardar borrador** guarda las opciones y las conclusiones de la red; generar también lo guarda. **Informes generados:** de cada uno queda la fecha, el formato, las opciones y la huella SHA-256 del archivo (sirve para comprobar que el archivo entregado no cambió), no una copia.

«Elaborado por» (su nombre o el de su empresa) se escribe en Configuración.

## 9. Historial

1. Elija el tipo (**Internet**, **Red local** o **Diagnóstico**) y, si quiere, filtre por fechas y estado.
2. **Comparar:** marque entre 2 y 5 pruebas de Internet o LAN. Se muestran lado a lado, con la diferencia respecto de la primera (verde mejor, rojo peor).
3. **Eliminar:** marque las pruebas y confirme. No se puede deshacer.
4. **Exportar** la selección o todo lo filtrado:
   - **CSV (Excel en español):** se abre directamente en columnas.
   - **CSV estándar:** separador `,` y punto decimal, para otros programas.
   - **JSON:** datos completos, para integraciones.
   - **PDF:** informe con tabla, observaciones, método y limitaciones.

## 10. Configuración

| Opción | Efecto |
| --- | --- |
| Tema | Según el sistema, claro u oscuro |
| Velocidad contratada | Referencia para comparar las mediciones. Vacío = no declarada. |
| Notificaciones | Notificación del sistema cuando un relevamiento programado detecta cambios para revisar o vence una programación. Activada por defecto. |
| Tabla de reenvío (SNMP) | Días hasta que la ubicación de un equipo por la tabla de reenvío se considera histórica (de 1 a 90; 7 por omisión). Una ubicación histórica se muestra con su fecha, pero el plan no la usa. |
| Informe para el cliente | «Elaborado por» de la portada del informe (hasta 120 caracteres). No aparece en el informe anonimizado. |

## 11. Problemas frecuentes

| Situación | Qué hacer |
| --- | --- |
| Windows muestra "Windows protegió su PC" al instalar | La versión no está firmada digitalmente. Elija *Más información → Ejecutar de todas formas*, solo si descargó el instalador de una fuente oficial. |
| La prueba de Internet dice que M-Lab no está disponible | Reintente en unos minutos. Si persiste, ejecute el **diagnóstico guiado**. |
| El escaneo Wi-Fi falla o dice que usó los resultados guardados por Windows | Verifique que la placa Wi-Fi esté encendida y que los servicios de ubicación estén activos. Si una política de la organización bloquea el compilador que usa PowerShell (o PowerShell está en modo de lenguaje restringido), no se puede pedir un escaneo nuevo: en el segundo caso tampoco corre el resto de la información de red. |
| No aparecen los datos Wi-Fi | Windows: active los servicios de ubicación (Configuración → Privacidad y seguridad → Ubicación). Linux: verifique que NetworkManager esté instalado y en ejecución (`nmcli general status`). |
| La prueba LAN dice "No hay un servidor iperf3 escuchando" | Inicie el servidor en el otro equipo y verifique la IP y el puerto (5201 por defecto). |
| El otro equipo no se conecta al servidor de V-RAPTOR | Permita iperf3 en el Firewall de Windows de este equipo. En Linux, permita el puerto en el firewall (por ejemplo `sudo ufw allow 5201`). |
| Linux: "El puerto 5201 ya está en uso" | Probablemente está activo el servicio iperf3 del sistema (`systemctl status iperf3`). Elija otro puerto o detenga ese servicio. |
| Linux: "ping/traceroute no está instalado" | Instale el paquete indicado en el mensaje (`sudo apt install iputils-ping traceroute`). |
| Algo no funciona como se espera | Envíe a soporte el archivo `%APPDATA%\V-RAPTOR\logs\v-raptor.log` (en Linux, `~/.config/V-RAPTOR/logs/v-raptor.log`). Contiene solo información técnica. |

## 12. Privacidad

Ver la sección **Acerca de** en la aplicación y la [política de privacidad](privacidad.md).
