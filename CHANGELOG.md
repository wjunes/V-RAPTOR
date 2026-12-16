# Registro de cambios

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versionado [semántico](https://semver.org/lang/es/).

## [Sin publicar]

## [1.7.0] - 2026-12-16

Para Windows. **Ningún equipo real se probó todavía** (N-D8): las APIs de Junos y FortiOS se validaron solo con muestras sintéticas de sus respuestas, servidas por un servidor HTTPS local de prueba. Lo probado está en la [matriz de compatibilidad](docs/compatibilidad.md). La aceptación con un Juniper SRX345 y un FortiGate reales, la revisión visual de las pantallas nuevas y Linux están pendientes (ver [validacion.md §11](docs/validacion.md#11-network-intelligence-multi-vendor-fase-15)).

### Agregado

- **APIs de los fabricantes, solo lectura** (fase 15, bloques 15.8 a 15.10; ver [la especificación](docs/fase-15-network-intelligence-especificacion.md)):
  - 15.8: **cliente HTTPS de solo lectura** (solo GET a rutas fijas del adaptador, a una IP privada, sin dependencias nuevas). La validación del certificado es su **huella SHA-256 fijada**: el usuario la compara con la del equipo y la acepta; sin huella aceptada no se envía nada. **Credenciales de API** cifradas con el almacén seguro del sistema, como las de SNMP, y panel «API de los equipos» en Relevamiento.
  - 15.9: **consulta por API** con autorización y registro, y adaptadores de la **API REST de Junos** (10 RPC) y de **FortiOS** (9 rutas, plan por versión de 7.0 a 7.6, VDOM en la credencial). Migraciones v9 y v10 de la base. Lo leído por API se suma al modelo unificado: identificación confirmada, zona de cada interfaz, vecinos LLDP en el mapa, firewall, y equipos leídos solo por API en el inventario.
  - 15.10: **análisis de firewall:** cada zona se relaciona con los segmentos por las direcciones de sus interfaces, no por su nombre; «cualquiera» es solo el valor literal y los demás objetos quedan para revisar a mano; políticas sin efecto; reglas de Seguridad `fw-guest-to-internal`, `fw-any-any` y `fw-no-log`; tablas de zonas y políticas en el inventario.
  - 15.10: **aislamiento de invitados** con cuatro capas (configuración observada, inferida, política recomendada y prueba activa) y seis resultados; «aislado» solo con una verificación hecha desde el segmento. SSID de los AP administrados por FortiOS con su aislamiento entre clientes, y servidores DNS del origen en la verificación de aislamiento.
  - 15.10: en el **plan**, la zona que sirve hoy cada segmento propuesto y las políticas que contradicen la matriz, para revisar antes de aplicar; en la **comparación** entre relevamientos, las políticas agregadas, quitadas y cambiadas (informativo); en el **informe para el cliente** y las **exportaciones**, zonas, políticas y aislamiento de invitados. La anonimización cambia los nombres de zonas y políticas por «[zona N]» y «[política N]».

### Pendiente

- Detectar una credencial de API con permiso de escritura (F-D3): queda para cuando haya un equipo real, porque las rutas para leerlo no se pudieron verificar. La guía del manual pide un usuario o token de solo lectura.

## [1.6.0] - 2026-12-15

Para Windows. **Ningún equipo real se probó todavía** (N-D8): los adaptadores de Juniper, Fortinet, Cisco y MikroTik se validaron solo con muestras sintéticas armadas desde la documentación de sus MIB, y lo estándar con el agente SNMP de prueba local. Lo que se probó, por fabricante, está en la [matriz de compatibilidad](docs/compatibilidad.md). La aceptación con equipos reales (SRX345, FortiGate, TP-Link) y SNMP en Linux están pendientes (ver [validacion.md §11](docs/validacion.md#11-network-intelligence-multi-vendor-fase-15)).

### Agregado

- **Network Intelligence Multi-Vendor** (fase 15; ver [la especificación](docs/fase-15-network-intelligence-especificacion.md)):
  - 15.1: **arquitectura por adaptadores** con un contrato verificado al arrancar ([adaptadores.md](docs/adaptadores.md)). La lectura SNMP de 1.3.0 pasa a ser el adaptador genérico, sin cambiar resultados.
  - 15.2: **modelo unificado** de cada equipo leído, calculado al leer, con la procedencia de cada bloque; las lecturas anteriores se convierten igual. Migración v8 de la base (método `api`, credenciales de API, huellas TLS y estado de las discrepancias).
  - 15.3: **identificación** del fabricante, modelo, firmware, sistema y número de serie, cada dato con su fuente y su certeza (número de empresa de IANA y ENTITY-MIB), y **perfil de capacidades** de cada equipo (qué se pudo leer y qué no, y por qué). Contexto SNMPv3 por consulta.
  - 15.4: **analizadores** de interfaces (clase física o lógica, pila, MTU, dúplex, contadores, errores y descartes), VLAN (modo de cada puerto y cuatro clases de VLAN), tabla de reenvío con su antigüedad y **rutas** (IP-FORWARD-MIB).
  - 15.5: **adaptadores SNMP de Juniper, Fortinet, Cisco y MikroTik** (número de serie y versión del sistema; en FortiGate, alta disponibilidad y dominios virtuales; en Cisco, VLAN y troncales de VTP y la tabla de reenvío de cada VLAN, por contexto SNMPv3 o comunidad indexada; en MikroTik, los vecinos de RouterOS). TP-Link, HPE/Aruba y Ubiquiti se identifican y se leen con el genérico.
  - 15.6: **correlación entre equipos** con clase de evidencia (corroborada, confirmada o inferida) y **discrepancias entre fuentes** con su estado (abierta, revisada, esperada o falsa) y una nota.
    - En el inventario y el mapa: la evidencia de cada enlace, el troncal y sus VLAN, las discrepancias y filtros por capa y por VLAN observada.
    - En Seguridad: hallazgos de interfaces con errores, dúplex medio, troncales sin vecino y velocidades distintas en las dos puntas, y la lista de discrepancias.
    - **Antigüedad** de la tabla de reenvío: una ubicación de una lectura más vieja que el umbral (7 días por omisión, de 1 a 90 en Configuración) se muestra como histórica y el plan no la usa.
    - En la comparación entre relevamientos: modelo, firmware o sistema, estado y modo de las interfaces, VLAN de los troncales y rutas, como cambios informativos.
    - En el informe para el cliente y las exportaciones: identificación, capacidades, interfaces y discrepancias. La anonimización quita también los números de serie y las descripciones de interfaz.
- **Matriz de compatibilidad** ([compatibilidad.md](docs/compatibilidad.md)): qué se probó con equipo real y qué solo con muestras. Nada figura como compatible sin una prueba real.

### Corregido

- La VLAN de cada MAC en la tabla de reenvío de Q-BRIDGE: se leía la columna 4 de `dot1qVlanCurrentTable` en lugar de la 3 (`dot1qVlanFdbId`, RFC 4363). Con un equipo real, la VLAN quedaba desconocida. El agente de prueba tenía el mismo error, así que las pruebas no lo detectaban.

## [1.5.0] - 2026-12-12

Para Windows. El escaneo se validó con la radio real del equipo de desarrollo y la app completa, con la muestra real anonimizada; la aceptación en la red del usuario (varios puntos de medición y el informe revisado) está pendiente (ver [validacion.md §10](docs/validacion.md#10-análisis-wi-fi-e-informe-para-el-cliente-fase-14)). El Wi-Fi en Linux (salida real de `nmcli`) se valida en Ubuntu: ver la §11 de [la especificación](docs/fase-14-wifi-informe-especificacion.md).

### Agregado

- **Análisis Wi-Fi** (fase 14; ver [la especificación](docs/fase-14-wifi-informe-especificacion.md)):
  - 14.1: **escaneo de solo lectura** de las redes que ve la placa, propias y vecinas. En Windows con la API nativa (`wlanapi.dll`): escaneo nuevo, señal en dBm, ancho de canal, seguridad, estándar y carga del punto de acceso, sin depender del idioma; si no se puede, respaldo con `netsh` (lo último que vio Windows, sin dBm ni ancho), informado. En Linux con `nmcli`. Los elementos de información no se guardan en crudo.
  - 14.2: migración v7 de la base: escaneos (también los fallidos o cancelados, con el motivo; nunca una lista vacía como si no hubiera redes), SSID propios de cada red y BSSID aprobados. Canales `wifi:*`.
  - 14.3: **análisis** derivado al leer: ocupación por canal y banda (superposición en 2,4 GHz y mismo canal aparte, canales cubiertos y DFS en 5 GHz), **cobertura por punto de medición** clasificada solo con dBm, **sugerencia de canal** con su cálculo y sus límites (nunca se aplica) y puntos de acceso propios en el mismo canal. Reglas de **Seguridad Wi-Fi** sobre los SSID propios: red abierta, WEP, solo WPA o TKIP, WPA2 sin WPA3 y BSSID desconocido con un SSID propio.
  - 14.4: **vista Wi-Fi**: escaneo con red y punto de medición, SSID propios (también desde la tabla de redes vistas), BSSID aprobados, gráfico de ocupación, cobertura, sugerencia, redes vistas con filtros, historial y **exportación** del escaneo y de la cobertura (CSV, CSV en español, JSON, PDF y Markdown), anonimizada por defecto (SSID, BSSID y puntos de medición). La vista **Adaptadores** muestra el canal de la conexión Wi-Fi actual también en Windows.
- **Informe para el cliente** (14.5): pestaña **Informe** en Topología. Un documento por red con resumen calculado de los datos, inventario, seguridad, cambios, Wi-Fi, rendimiento (las pruebas que elige el técnico en un período, con mediana, mínimo y máximo), propuesta aceptada, conclusiones del técnico (rotuladas como tales) y metodología y limitaciones; una sección sin datos se omite y el índice lo dice. Vista previa, PDF A4 vertical con el nombre de la red y la página, Markdown y JSON, anonimización, borrador por red y registro de cada informe generado con su SHA-256 (sin copia). «Elaborado por» en Configuración.

## [1.4.0] - 2026-12-11

Para Windows. El monitoreo se validó con relevamientos de prueba y la autoverificación; la aceptación en una red real está pendiente (ver [validacion.md §9](docs/validacion.md#9-monitoreo-de-la-red-fase-13)). En Linux, el monitoreo, SNMP y el relevamiento de topología todavía no se validaron en un equipo real.

### Agregado

- **Monitoreo de la red** (fase 13; ver [la especificación](docs/fase-13-monitoreo-especificacion.md)):
  - 13.1: **comparación entre dos relevamientos** de la misma red, derivada de lo observado: equipos nuevos, que volvieron o que no respondieron (nunca confirmado), cambios de IP, de MAC en una IP, de nombre, de servicios y de tipo, y con SNMP de puerto, VLAN, nombre del sistema y enlaces LLDP/CDP; con la certeza de cada cambio y los avisos de comparabilidad. Todavía sin pantalla.
  - 13.2: migración v6 de la base, **línea base** (equipos aprobados de cada red) y **eventos**: al terminar un relevamiento completo, los cambios que conviene revisar (equipo nuevo no aprobado, MAC distinta en el gateway, infraestructura o un equipo crítico, servicio nuevo de administración o acceso remoto, crítico que no respondió) quedan guardados con su estado (nuevo, revisado, esperado).
  - 13.3: **pestaña Cambios** en Topología (avisos con su estado, comparación de dos relevamientos, lista de relevamientos con **Repetir** y línea base); columnas **Línea base** y **Cambios** en el inventario; marca **NUEVO** y filtro de equipos desconocidos en el mapa; tarjeta **Cambios sin revisar** en el Panel.
  - 13.4: **relevamientos programados** (solo con la app abierta): desde un relevamiento completo de referencia, cada 1 hora a 1 semana y con una vigencia de hasta 90 días, con autorización; antes de cada corrida se verifica que el equipo está en la misma red (subred del alcance y MAC del gateway); no se superpone con otra prueba ni corre con batería; pausar, reanudar y eliminar. **Notificación del sistema** genérica (cantidad de cambios y nombre de la red), desactivable en Configuración.
  - 13.5: reglas de **Seguridad** nuevas: equipos desconocidos en un segmento crítico o de gestión (con línea base) y cambio de MAC en un gateway. **Exportación** de la comparación (PDF, Markdown, CSV y JSON) desde la pestaña Cambios y de la línea base (CSV, JSON y PDF), con la anonimización.

## [1.3.0] - 2026-12-11

Para Windows. SNMP se validó con un agente de prueba local; la aceptación con un switch o router real está pendiente (ver [validacion.md §8](docs/validacion.md#8-snmp-fase-12-bloque-11)). En Linux, SNMP y el relevamiento de topología todavía no se validaron en un equipo real.

### Agregado

- **SNMP de solo lectura** (fase 12, bloque 11; ver [la especificación](docs/fase-12-bloque-11-snmp-especificacion.md)):
  - 11.1: dependencia `net-snmp` 3.29.3 (MIT) y cliente SNMPv2c/v3 de **solo lectura** (GET, GETNEXT, GETBULK y recorrido de tablas) con ritmo, límite de valores, cancelación y errores sin datos sensibles.
  - 11.2: migración v5 de la base (corridas y observaciones SNMP, credenciales) y **credenciales SNMP** por red con los secretos cifrados por `safeStorage`; sin almacén seguro no se guardan. La interfaz nunca recibe el secreto. Canales `snmp:*`.
  - 11.3: lectura de las MIB estándar (sistema, interfaces, direcciones, ARP, bridge, VLAN, tabla de reenvío, LLDP y CDP) y **corrida SNMP** de solo lectura con autorización registrada, destinos privados (hasta 32), un equipo a la vez, límites, cancelación y credencial guardada o sin guardar. Se guarda lo leído.
  - 11.4: lo leído entra en el **modelo** (se deriva al leer): tipo del equipo consultado (switch, router o switch de capa 3, *probable*), MAC de la tabla ARP para equipos conocidos solo por IP, **enlaces físicos** por LLDP/CDP (confirmados) y por la tabla de reenvío (probables o inferidos), ubicación de cada equipo (switch y puerto), **VLAN observadas** con su subred inferida, discrepancia con la VLAN indicada y hallazgos nuevos (SNMPv2c, comunidad por defecto, usuarios en la VLAN de gestión, equipos finales en la VLAN 1).
  - 11.5: **interfaz SNMP**: panel en Relevamiento (credenciales, consulta con autorización, progreso, cancelación y consultas anteriores), switch y puerto de cada equipo y detalle de lo leído en el inventario, enlaces físicos con sus puertos y vecinos no relevados en el mapa, VLAN observadas en Segmentación (con la opción de adoptarlas como configuradas) y uso (perfil) de cada segmento.
  - 11.6: el **plan** lista los puertos de switch a cambiar (VLAN de hoy y nueva), los troncales observados y lo leído por SNMP; la **simulación** avisa cuando un puerto tiene equipos que van a segmentos distintos; la propuesta desde la red actual toma el uso y la VLAN observada; el inventario exportado suma switch, puerto y VLAN observadas, y hay dos tablas nuevas (VLAN observadas y enlaces físicos).

## [1.2.0] - 2026-12-10

Para Windows. En Linux, el relevamiento de topología todavía no se validó en un equipo real: ver la §11 de [la especificación de la fase 12](docs/fase-12-topologia-especificacion.md#11-pendientes-en-linux).

### Agregado

- **Desarrollado por:** logo del autor en la barra superior y en "Acerca de".
- **Topología y segmentación** (fase 12, sin SNMP):
  - Modelo de datos (migración v4 de la base) y cálculo de direcciones IPv4/IPv6.
  - Sección **Topología** con el relevamiento de redes autorizadas: redes registradas, alcance validado (solo redes privadas, máximo 1024 direcciones), autorización registrada, etapas pasiva (tabla de vecinos), ping, conexión TCP a 12 puertos y DNS inverso, con límites de concurrencia y ritmo, y cancelación. Inventario con tipo y sistema estimados, cada uno con su certeza y sus evidencias. Validado en Windows; en Linux, pendiente.
  - Pestaña **Topología**: mapa lógico (Internet, gateways, subredes y equipos) donde cada conexión indica su tipo y su fundamento. Zoom, desplazamiento, selección con panel de propiedades, búsqueda, filtros (tipo, subred y VLAN), vista de tabla equivalente y exportación a SVG y PNG.
  - Pestaña **Segmentación**: segmentos observados y declarados por el usuario, con rango, gateway, VLAN configurada y equipos; detecciones con certeza y evidencias (solapamientos, IP con varias MAC, varios gateways, equipos críticos en segmentos de uso general, VLAN repetida) e información que falta.
  - Inventario: el usuario puede indicar nombre, tipo, criticidad y notas de cada equipo; los relevamientos no los cambian. Columna con el segmento de cada equipo.
  - Pestaña **Seguridad**: hallazgos de la red actual y de las propuestas con severidad, certeza, evidencias, impacto, recomendación y limitaciones, y un estado que asigna el usuario y se conserva entre análisis. **Verificación de aislamiento**: desde el segmento al que está conectado el equipo, ping y conexión TCP a destinos internos (solo privados, con autorización registrada); un destino que responde confirma que el aislamiento no funciona.
  - Pestaña **Planificador**: propuestas de segmentación con versiones inmutables (vacía, plantilla de invitados separados del tráfico crítico o copia de la segmentación actual); segmentos con perfil, VLAN, IPv4, gateway e IPv6; asignación de equipos; matriz de comunicación con denegación por defecto y una justificación por regla; validación del plan completo; sugerencias de direccionamiento y asignación que el usuario confirma; 10 perfiles de segmento editables. No modifica la red.
  - **Simulación y aceptación** (en el Planificador): compara la red actual con una versión o con los cambios sin guardar (segmentos nuevos, conservados o que cambian, subredes que dejan de usarse, equipos que cambian de segmento o de dirección, reglas); verificaciones previas (VLAN, solapamientos, gateways, segmentos sin salida, reglas, críticos sin asignar, dependencias de servicios) e impacto (DHCP, DNS y Active Directory, VoIP, cámaras y NVR, sistemas de control, administración remota, cambio de direccionamiento). Aceptar exige una versión guardada sin errores y los avisos reconocidos; queda en el registro de actividad. No escribe en los datos observados.
  - Pestaña **Plan de implementación**: genera, desde la versión aceptada de una propuesta, un plan neutral respecto del fabricante y marcado como propuesta que requiere revisión técnica (estado actual, arquitectura propuesta, VLAN, direccionamiento, reglas, equipos afectados, cambios en switches, routers, firewalls y puntos de acceso, SSID de invitados, pasos en el orden que minimiza los cortes, pruebas de validación y rollback). Los planes quedan guardados.
  - **Exportación** del plan y de la arquitectura actual y propuesta (PDF, JSON y Markdown) y del inventario, los hallazgos, la tabla de VLAN, el plan de direccionamiento y la matriz de comunicación (CSV, CSV para Excel en español, JSON y PDF), con opción de **anonimizar**. Cada exportación queda en el registro de actividad.

### Corregido

- Topología, encontrado en la aceptación en una red real:
  - Los nombres por DNS inverso podían salir del archivo `hosts` local (por ejemplo, los que escribe Docker Desktop) en vez del DNS. Ahora es una consulta PTR a los servidores DNS del sistema.
  - Un relevamiento sin la etapa TCP completa (solo ping, o cancelado) dejaba los equipos sin puertos y con el tipo sin evidencias, y los hallazgos de puertos desaparecían. Ahora conserva lo observado por el último relevamiento con TCP completo e indica «No probados» cuando nunca se probaron.
  - Los adaptadores virtuales internos del equipo (Hyper-V, WSL, Docker) aparecían como segmentos de la red y en el origen de la verificación de aislamiento.
- Fechas de las evidencias y de los nombres de los archivos exportados (también los del historial): se usaba el día UTC, y lo hecho de noche salía con la fecha del día siguiente. Ahora, el día local.
- PDF grandes: un informe de más de 1,5 MB aproximadamente (por ejemplo, el historial con muchos registros) fallaba con `ERR_INVALID_URL` por el límite de las URL `data:`. Ahora el documento se carga desde un archivo temporal que se borra al terminar.

- Exportación del mapa a PNG: en Windows 11 con aceleración por GPU, la captura fallaba con `UnknownVizError`. Ahora se espera el primer cuadro antes de capturar.

## [1.1.0] - 2026-11-27

Publicada para Linux (`.deb`). El instalador de Windows 1.1.0 se validó después, el 2026-12-10, con las pruebas automáticas de instalación.

### Agregado

- **Linux** (fase 11): misma funcionalidad que en Windows, con paquete `.deb` para x64. Verificado en Ubuntu 24.04; Ubuntu 22.04 y Debian 12 todavía sin probar.
  - Información de red con `ip`, `/sys`, `resolvectl` y NetworkManager (`nmcli`), incluido el canal Wi-Fi.
  - Ping y traceroute con las herramientas del sistema, con tiempos en fracciones de milisegundo y varias IPs por salto.
  - iperf3 del paquete de la distribución, detectado sin configuración.
  - Sandbox de Chromium activo, con el perfil de AppArmor que exige Ubuntu 24.04.
- **Diagnóstico:** si falta ping o traceroute, o no pueden ejecutarse (sin ruta, sin permisos), se informa el motivo en lugar de "sin respuesta".

### Cambiado

- Los textos dicen "el sistema" en lugar de "Windows" en Linux. En Windows no cambian.
- Los tiempos menores a 1 ms se muestran con dos cifras significativas en lugar de "0".

### Seguridad

- El protocolo interno `app://` rechaza la barra invertida en todas las plataformas.

### Validación

- Ubuntu 24.04.5: `npm test` y `npm run test:package` en verde. Pruebas de aceptación L1, L3 (Wi-Fi), L4 y L5 aprobadas. **Sin realizar:** L2 (LAN entre dos equipos) y L3 con Ethernet física. Ver [docs/validacion.md](docs/validacion.md#6-linux-fase-11).

## [1.0.0] - 2026-11-27

Primera versión estable. Mismas funciones que 1.0.0-rc.1, con estos cambios:

### Cambiado

- **Internet:** el consentimiento y el manual advierten que, si se mide la red de un cliente, M-Lab publica la IP pública de esa red.
- **Documentación:** ámbito de uso personal (sin distribución a terceros), con sus consecuencias sobre la firma de código, la política de privacidad y M-Lab.

### Validación

- Pruebas de aceptación manuales A1 a A5 aprobadas (ver [docs/validacion.md](docs/validacion.md)).

## [1.0.0-rc.1] - 2026-11-26

Primera versión candidata. Pasa a 1.0.0 cuando se completen las pruebas de aceptación manuales ([docs/pruebas.md](docs/pruebas.md)).

### Agregado

- **Panel:** estado de la conexión (según Windows y comprobación propia), interfaz activa, velocidad de enlace, IP, gateway y DNS, última medición y velocidad contratada. Cada dato indica su origen (SO / Medido / Usuario).
- **Internet:** prueba de download, upload, latencia y jitter con M-Lab NDT7. Selección automática o manual del servidor, progreso en vivo, cancelación, consentimiento previo y límite de 40 pruebas cada 24 horas.
- **Red local:** medición de throughput con iperf3 (provisto por el usuario), como cliente (TCP/UDP, normal o inverso, flujos paralelos) o servidor de una prueba. Solo destinos de red local.
- **Diagnóstico:** diagnóstico guiado (adaptador → gateway → DNS → Internet → web, con detección de portal cautivo), ping, traceroute, DNS, conexión TCP y HTTP(S) con tiempos por fase.
- **Adaptadores:** información completa de los adaptadores según Windows, incluidos los datos Wi-Fi.
- **Historial:** filtros por fecha y estado, gráfico de evolución, comparación de 2 a 5 pruebas, eliminación y exportación a CSV (estándar y Excel en español), JSON y PDF, con método y limitaciones de la medición.
- **Configuración:** tema (sistema, claro u oscuro) y velocidad contratada.
- **Instalador de Windows:** por usuario, sin privilegios de administrador, en español, con licencias de terceros.
- **Registro técnico** de errores en `%APPDATA%\V-RAPTOR\logs`.

### Seguridad

- **Configuración de Electron:** cumple los 20 puntos de la lista de verificación oficial: aislamiento, sandbox, CSP, protocolo propio, IPC validado y sin navegación ni ventanas externas.
- **Ejecutable endurecido** con fuses: sin `RunAsNode`, integridad del ASAR, carga solo desde el ASAR y DevTools deshabilitadas.
- **Procesos externos:** solo los de una lista de herramientas, por ruta absoluta y sin shell. Consultas SQL parametrizadas. Exportaciones protegidas contra inyección de fórmulas.

### Limitaciones conocidas

Ver [docs/limitaciones.md](docs/limitaciones.md).
