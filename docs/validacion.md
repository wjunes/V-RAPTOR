# Validación y criterios de aceptación

> Fases 9–10 · 2026-11-26 · Pruebas de aceptación: 2026-11-27 · Versión 1.0.0 · Equipo de referencia: Windows 11 Pro (es-UY), Wi-Fi 802.11ac, conexión a Internet con salida por Buenos Aires (M-Lab)

## 1. Pruebas automáticas

| Conjunto | Comando | Contenido | Resultado |
| --- | --- | --- | --- |
| Unitarias e integración | `npm test` | 209 pruebas: intérpretes con salidas reales de Windows e iperf3, procesos reales (ping, tracert, PowerShell), servidores locales (ndt7, TCP, HTTP), base de datos, reportes, rendimiento, sintaxis | 209/209 en verde |
| Autoverificación de la app real | `npm run test:electron` (incluida en `npm test`) | 74 verificaciones dentro de Electron: seguridad, las 8 secciones, temas, pruebas de Internet, LAN y diagnóstico de punta a punta, historial, exportación (PDF real), rendimiento, registro técnico | 74/74 |
| Empaquetado | `npm run test:package` | Build `--dir`, fuses, contenido del ASAR, prueba de humo de la app empaquetada, `RunAsNode`, metadatos del ejecutable | 7/7 |
| Instalador | `npm run dist` y `npm run test:installer` | Instalación desatendida sin privilegios, archivos y licencias, accesos directos, registro de desinstalación, prueba de humo de la app instalada, desinstalación limpia | 6/6 |

## 2. Rendimiento

| Medida | Resultado | Umbral |
| --- | --- | --- |
| Arranque hasta la interfaz cargada | 1,1 s | < 8 s |
| Pausa máxima del hilo de la interfaz durante una prueba de Internet a > 2 Gbps (servidor local) | 21 ms | < 300 ms |
| Memoria total de la app (5 procesos) | ~600 MB | < 1,5 GB |
| Historial con 20 000 pruebas (27 MB): listar un mes | 5 ms | < 200 ms |
| Ídem: última página / filtro por estado / 500 puntos para el gráfico | 10 / 90 / 42 ms | < 300 / — / < 500 ms |
| Exportar 10 000 pruebas: CSV / JSON | 177 ms / 595 ms | < 3 s / < 5 s |
| HTML del PDF con 2000 filas | 59 ms | < 3 s |

Las mediciones intensivas corren en procesos separados: el `utilityProcess` para Internet y procesos hijos para iperf3, ping y tracert. La interfaz nunca ejecuta trabajo de red.

## 3. Validación de las mediciones

| Medición | Contraste | Resultado |
| --- | --- | --- |
| Información de red | `os.networkInterfaces()` de Node y `System.Net.NetworkInformation` de .NET (APIs distintas de Windows) | IPv4, MAC, gateway, DNS y velocidad de enlace coinciden (prueba automática) |
| Internet (NDT7) | Valores del cliente frente a los del servidor (TCPInfo) en pruebas reales contra M-Lab | Download 197–205 Mbps (cliente) frente a 203–210 (servidor, con sobrecarga TLS/WS); upload coherente entre extremos; latencia 15–16 ms frente a MinRTT 11–14 ms |
| LAN (iperf3) | Salidas reales de iperf 3.20 (TCP, inverso, flujos paralelos, UDP, `--json-stream`, error, servidor) | Interpretación exacta en todos los casos |
| Ping / traceroute | Salidas reales de Windows es-UY; ejecución real contra 127.0.0.1; traceroute real a 8.8.8.8 desde la app | Mismos saltos que `tracert` en la línea de comandos |
| Diagnóstico guiado | Red real | Los 5 niveles correctos |

## 4. Criterios de aceptación (especificación §15)

| # | Criterio | Estado | Evidencia |
| --- | --- | --- | --- |
| 1 | La aplicación se instala y ejecuta correctamente | Cumple en el equipo de desarrollo | Instalador NSIS por usuario verificado de forma automática (instalación, prueba de humo, desinstalación). Instalación en equipos limpios aprobada (§5, A4). |
| 2 | La interfaz no se bloquea durante las pruebas | Cumple | Pausa máxima de 21 ms durante una medición |
| 3 | Las mediciones son reales y reproducibles | Cumple | §3. Contraste con el cliente oficial de M-Lab (A1) y con iperf3 por línea de comandos (A2): §5. |
| 4 | Se diferencia Internet de LAN | Cumple | Módulos, tablas e informes separados; etiquetas de origen (SO / Medido / Usuario) |
| 5 | Los resultados incluyen unidades correctas | Cumple | Mbps = 10^6 bit/s y ms en la interfaz, las columnas de exportación y los informes |
| 6 | Los errores están controlados | Cumple | Códigos estables, mensajes en español, registro técnico y recuperación ante caídas |
| 7 | El historial funciona correctamente | Cumple | Pruebas unitarias y autoverificación (listar, filtrar, comparar, exportar, eliminar) |
| 8 | Los reportes reflejan los datos reales | Cumple | Se generan desde la base de datos; PDF revisado visualmente |
| 9 | Sin vulnerabilidades evidentes en la configuración de Electron | Cumple | [auditoria-seguridad.md](auditoria-seguridad.md): 20/20 |
| 10 | La aplicación puede empaquetarse para Windows | Cumple | `npm run test:package` y `npm run test:installer`. Sin firma digital (requiere certificado). |
| 11 | La documentación está actualizada | Cumple | README, manual de usuario, instalación y configuración, limitaciones, privacidad (borrador), especificación, arquitectura, metodología, base de datos, dependencias, auditoría, compilación, pruebas, registro de cambios y este documento |
| 12 | Las pruebas de aceptación están completadas | Cumple | §5 |

## 5. Pruebas de aceptación manuales

Requieren equipos o condiciones que no están disponibles en el entorno de desarrollo, por lo que las hizo el usuario:

1. **Internet:** alternar pruebas con <https://speed.measurementlab.net/> (cliente oficial de M-Lab) en las mismas condiciones y anotar la dispersión.
2. **LAN:** con un `iperf3.exe` real entre dos equipos, probar cliente, servidor (con el aviso del Firewall de Windows), TCP, UDP y sentido inverso, y contrastar con la misma prueba hecha desde la línea de comandos.
3. **Información de red:** un equipo con Ethernet física y uno con Windows en inglés.
4. **Instalación:** instalar, desinstalar y actualizar en un Windows 10 y un Windows 11 limpios, con un usuario sin privilegios de administrador.
5. **Accesibilidad:** recorrer todas las secciones con teclado, en tema claro y oscuro.

El procedimiento detallado de cada prueba está en [pruebas.md](pruebas.md#pruebas-de-aceptación-manuales).

### Resultados registrados

| Prueba | Fecha | Condiciones | Resultado |
| --- | --- | --- | --- |
| A1. Internet frente al cliente oficial de M-Lab | 2026-11-27 | Equipo de desarrollo, Windows 11, versión 1.0.0-rc.1. Mismo servidor de M-Lab en Buenos Aires para ambos clientes. | **Aprobada por el usuario.** Diferencias muy pequeñas, compatibles con la variación normal entre mediciones sucesivas. No se registraron los valores individuales, por lo que el criterio numérico (±10 % en las medianas, ±5 ms de latencia) se evaluó de forma visual y no calculada. |
| A2. LAN con iperf3 real | 2026-11-27 | Versión 1.0.0-rc.1 | **Aprobada por el usuario.** |
| A3. Información de red | 2026-11-27 | Versión 1.0.0-rc.1 | **Aprobada por el usuario.** |
| A4. Instalación en equipos limpios | 2026-11-27 | Versión 1.0.0-rc.1 | **Aprobada por el usuario.** |
| A5. Accesibilidad | 2026-11-27 | Versión 1.0.0-rc.1 | **Aprobada por el usuario.** |

En A2 a A5 el usuario informó el resultado ("pruebas realizadas satisfactoriamente"), sin el detalle de equipos ni valores medidos. Respecto de 1.0.0-rc.1, la versión 1.0.0 solo cambia el número de versión, el aviso del consentimiento de la prueba de Internet y la documentación.

**Instalador de Windows 1.1.0** (2026-12-10, Windows 11, equipo de desarrollo): `npm test`, `npm run test:package` y `npm run test:installer` aprobadas. Instalador `out/V-RAPTOR-Setup-1.1.0.exe`, SHA-256 `b991075c752d4604c166acefd0ac6506da98f10b301a6de2affa71533b39ffcf`. La prueba del instalador cubre la instalación silenciosa sin privilegios, archivos y metadatos, accesos directos, la prueba de humo de la app instalada y la desinstalación limpia. Las pruebas manuales A1 a A5 no se repitieron con 1.1.0.

## 6. Linux (Fase 11)

Estado al 2026-11-27, en el equipo de trabajo: Ubuntu 24.04.5 LTS x64, Wi-Fi 5 GHz, sin Ethernet.

| Verificación | Resultado |
| --- | --- |
| `npm test` (unitarias, integración y autoverificación de Electron) | 240 pasan, 0 fallan, 2 omitidas (exclusivas de Windows) |
| `npm run test:package` (app desempaquetada y `.deb`) | En verde |
| Información de red frente a fuentes independientes | Coinciden (ver [metodologia-medicion.md](metodologia-medicion.md#6-validación)) |

| Prueba de aceptación ([pruebas.md](pruebas.md#pruebas-de-aceptación-en-linux-fase-11)) | Fecha | Resultado |
| --- | --- | --- |
| L1. Internet frente al cliente oficial de M-Lab | 2026-11-27 | **Aprobada por el usuario** ("perfecto"). No se registraron los valores individuales: el criterio numérico se evaluó de forma visual, como en A1. |
| L2. LAN con iperf3 real entre dos equipos | — | **No realizada:** no había un segundo equipo en red disponible. Solo se probó en loopback con `/usr/bin/iperf3` 3.16 (prueba de integración). |
| L3. Información de red | 2026-11-27 | **Aprobada por el usuario con Wi-Fi.** También verificada de forma automática. Falta Ethernet física: el equipo no tiene. |
| L4. Instalar, actualizar y desinstalar | 2026-11-27 | **Aprobada.** Instalación y desinstalación de 1.0.0 correctas; sandbox activo en la app instalada (renderer con `Seccomp: 2`, `chrome-sandbox` 0755, perfil de AppArmor aplicado). Actualización de 1.0.0 a 1.1.0 con apt (registro de dpkg): la app muestra la versión 1.1.0 y el historial se conserva (verificado en la base de datos). En 1.1.0, `chrome-sandbox` y el perfil de AppArmor quedan igual que en 1.0.0; el sandbox en ejecución se verificó en 1.0.0. |
| L5. Accesibilidad | 2026-11-27 | **Aprobada por el usuario:** teclado y temas claro y oscuro. |

**Sin probar:** Ubuntu 22.04 y Debian 12, que la especificación incluye como objetivo (L-D1).

## 7. Topología y segmentación (Fase 12)

Versión 1.2.0, Windows 11 (equipo de desarrollo), 2026-12-10.

| Verificación | Resultado |
| --- | --- |
| `npm test` (unitarias, integración y autoverificación de Electron) | 339 pruebas: 336 pasan, 0 fallan, 3 omitidas (exclusivas de Linux); autoverificación de Electron en verde (115 verificaciones) |
| Aceptación en la red propia del usuario (bloque 10) | Aprobada, con tres errores encontrados y corregidos: detalle en [fase-12-topologia-especificacion.md](fase-12-topologia-especificacion.md#98-bloque-10-validación-final-y-aceptación) |
| Tiempo de relevamiento de una /24 (ping, TCP y DNS) | 22,6, 23,7 y 24,1 s en tres corridas (Wi-Fi, 8 equipos) |
| Instalador de Windows 1.2.0 | `npm run test:package` (7 pasan, 1 omitida) y `npm run test:installer` aprobadas. `out/V-RAPTOR-Setup-1.2.0.exe`, SHA-256 `27c340270d34c498134f3424bb8f6e241e3d470fc15146964b8dc2eaa2fe5bb7`. Las pruebas manuales A1 a A5 no se repitieron con 1.2.0 |

**Sin probar:** el relevamiento en un Linux real (§11 de la especificación) y una red con VLAN o con más de una subred.

## 8. SNMP (fase 12, bloque 11)

Versión 1.3.0, Windows 11 (equipo de desarrollo), 2026-12-11.

| Verificación | Resultado |
| --- | --- |
| `npm test` (unitarias, integración y autoverificación de Electron) | 413 pruebas: 409 pasan, 0 fallan, 4 omitidas (3 exclusivas de Linux y DES con el Node de desarrollo, que se prueba con Electron); pruebas del cliente SNMP con Electron 2/2; autoverificación de Electron 131/131. En una primera corrida falló una vez, por tiempo, la prueba de información de red (la consulta de PowerShell tardó 16,8 s); repetida, pasó: no tiene relación con SNMP |
| Agente SNMP de prueba local (127.0.0.1) | SNMPv2c y SNMPv3 con todas las combinaciones de autenticación y cifrado que ofrece la app, credencial equivocada, equipo sin agente, límites, ritmo, cancelación, credenciales con el `safeStorage` real y lo leído en el inventario, el mapa, la segmentación, la seguridad, el plan y las exportaciones |
| Instalador de Windows 1.3.0 | `npm run test:package` (7 pasan, 1 omitida: el `.deb`) y `npm run test:installer` (6/6) aprobadas. `out/V-RAPTOR-Setup-1.3.0.exe`, SHA-256 `8b6af9e8cc268f6dcf58a674a56d4d3baa7c01a01ac92a82d052877f9aa36893` |
| Aceptación con un equipo SNMP real (S-D8) | **Pendiente:** no hubo un switch, router o AP con SNMP disponible. 1.3.0 se valida solo con el agente de prueba local |

**Sin probar:** un equipo real (tipos de equipo, MIB parciales o con particularidades del fabricante, tablas de reenvío grandes, carga sobre la CPU del equipo consultado), SNMP en Linux (incluido `safeStorage` con y sin llavero) y la revisión visual de las pantallas nuevas (panel SNMP, columna del inventario, enlaces en el mapa).

**Pasos de la aceptación pendiente:** en una red propia con un equipo con SNMP, cargar la credencial (preferentemente SNMPv3) en el panel SNMP, consultar el equipo con la autorización, y revisar el detalle de lo leído, la columna Switch y puerto del inventario, los enlaces y vecinos en el mapa, las VLAN observadas en Segmentación y los hallazgos SNMP en Seguridad. Anotar aquí lo que no coincida con la configuración real del equipo.

## 9. Monitoreo de la red (fase 13)

Versión 1.4.0, Windows 11 (equipo de desarrollo), 2026-12-11.

| Verificación | Resultado |
| --- | --- |
| `npm test` (unitarias, integración y autoverificación de Electron) | 442 pruebas: 438 pasan, 0 fallan, 4 omitidas (las mismas de 1.3.0); pruebas del cliente SNMP con Electron 2/2; autoverificación de Electron 145/145 |
| Relevamientos reales de 127.0.0.1 | Comparación con un servicio que se abre entre dos relevamientos, eventos y línea base, inventario, resumen y mapa, exportación de la comparación y de la línea base, y programación con un reloj falso (corrida hecha por el programador, postergación, batería, pausa, vencimiento) |
| Autoverificación con la app real | Repetir, comparar, aprobar en la línea base, inventario y Panel; crear, pausar y reanudar una programación desde la interfaz; una corrida hecha por el programador real (con la próxima corrida adelantada); notificaciones en Configuración; exportación de la comparación y de la línea base |
| Instalador de Windows 1.4.0 | `npm run test:package` (7 pasan, 1 omitida: el `.deb`) y `npm run test:installer` (6/6) aprobadas. `out/V-RAPTOR-Setup-1.4.0.exe`, SHA-256 `5075d85843501391cd566f3a65eb415d2ef0db92c915f8f34e33f097f3cba9bb` |
| Pantallas | Revisadas con capturas de una base de muestra (relevamientos cargados con datos de prueba): pestaña Cambios, inventario, Panel, programación y Configuración |
| Aceptación en la red del usuario (M-D8) | **Pendiente** |

**Sin probar:** el monitoreo en una red real; la notificación real del sistema (en la autoverificación se registra sin mostrarse); las reglas de Seguridad del monitoreo con datos reales (127.0.0.1 no tiene gateway ni segmento de gestión: se prueban con datos de prueba); la verificación de red con un gateway real; el tamaño de la base con relevamientos frecuentes en una red real (M-D7); el monitoreo en Linux.

**Pasos de la aceptación pendiente** (en la red propia, con la versión instalada):

1. En Topología, relevar la red (con ping y TCP) y, en la pestaña Cambios, aprobar el inventario en la línea base.
2. Programar relevamientos cada 1 hora con una vigencia de al menos dos días, desde ese relevamiento. Confirmar que la sección muestra la MAC del gateway esperada.
3. Dejar la app abierta al menos un día. Provocar un cambio a propósito: conectar un equipo que no estaba (por ejemplo, un teléfono con la MAC aleatoria desactivada para esa red) o abrir un servicio en un equipo (por ejemplo, el escritorio remoto).
4. Revisar:
   - que aparezca la notificación del sistema, sin direcciones ni equipos;
   - el aviso en la pestaña Cambios y en el Panel;
   - la marca NUEVO en el mapa y el filtro de desconocidos;
   - la comparación de los dos relevamientos y su exportación.
5. Con la notebook en otra red (o sin conexión), confirmar que la corrida se omite con el motivo en *Últimas corridas omitidas*. Con el equipo a batería, que se omite por batería.
6. Anotar el tamaño de `v-raptor.db` (en `%APPDATA%\V-RAPTOR`) antes y después del día de programación, para revisar la retención (M-D7).
7. Anotar aquí lo que no coincida con lo que pasó en la red.

## 10. Análisis Wi-Fi e informe para el cliente (fase 14)

Versión 1.5.0, Windows 11 26H2 (equipo de desarrollo), 2026-12-12.

| Verificación | Resultado |
| --- | --- |
| `npm test` (unitarias, integración y autoverificación de Electron) | 504 pruebas: 499 pasan, 0 fallan, 5 omitidas (las 4 de 1.4.0 y el escaneo con la radio real, que corre solo con `VRAPTOR_WIFI_REAL=1`); pruebas del cliente SNMP con Electron 2/2; autoverificación de Electron 157/157 |
| Escaneo real con la radio de este equipo (`VRAPTOR_WIFI_REAL=1`) | Aprobado: escaneo nuevo con la API nativa en unos 7 s (en 14.1 se vieron 14 BSSID en 2,4 y 5 GHz; `netsh` mostraba 1). El respaldo con `netsh` se verificó simulando la falla de `Add-Type` |
| Autoverificación con la app real | Escaneo desde la vista Wi-Fi con una captura de prueba hecha con la muestra real anonimizada (sin usar la radio), SSID propio marcado desde la tabla, cobertura, sugerencia, gráfico, regla de Seguridad, exportaciones anonimizadas; pestaña Informe con vista previa, PDF generado desde la interfaz con su SHA-256 registrado igual al del archivo, borrador y «Elaborado por» en Configuración |
| Instalador de Windows 1.5.0 | `npm run test:package` (7 pasan, 1 omitida: el `.deb`) y `npm run test:installer` (6/6) aprobadas. `out/V-RAPTOR-Setup-1.5.0.exe`, SHA-256 `28494da8351bf847c66413f8a7ff636d2290563f8900716b39f7e7216bea3824` |
| Pantallas (vista Wi-Fi con un escaneo real, pestaña Informe y PDF del informe) | **Pendiente** de revisión visual por el usuario |
| Aceptación en la red del usuario | **Pendiente** |

**Sin probar:** el escaneo en varios puntos de una red real y su contraste con la configuración del punto de acceso; un punto de acceso que anuncie la carga del BSS; redes de 6 GHz; WPA3 y Enterprise con equipos reales; el modo de lenguaje restringido de PowerShell (documentado: no corre ningún script de V-RAPTOR); el Wi-Fi en Linux con una salida real de `nmcli` (se hace en Ubuntu, §11 de la especificación de la fase 14).

**Pasos de la aceptación pendiente** (§10 de la especificación, en la red propia y con la versión instalada):

1. En Wi-Fi, elegir la red de la Topología, marcar sus SSID propios y escanear en al menos 3 puntos, con el nombre de cada punto.
2. Contrastar con la configuración del punto de acceso (consultada a mano, sin modificarla): canal, banda, ancho y seguridad de cada SSID propio.
3. Revisar la cobertura por punto, la ocupación de canales, la sugerencia y los hallazgos Wi-Fi en Seguridad.
4. En Topología, pestaña Informe, escribir «Elaborado por» en Configuración, elegir el período y las pruebas, escribir las conclusiones, generar el PDF con todas las secciones y revisarlo impreso o en pantalla: datos correctos y nada inventado.
5. Generar la versión anonimizada (PDF y Markdown) y buscar en el texto el nombre de la red, del cliente, los SSID, los puntos de medición y los nombres de los equipos: no tiene que aparecer ninguno.
6. Anotar aquí lo que no coincida.

## 11. Network Intelligence Multi-Vendor (fase 15)

Versión 1.6.0, Windows 11 (equipo de desarrollo), 2026-12-15. **Ningún equipo real** (N-D8): lo probado por fabricante está en la [matriz de compatibilidad](compatibilidad.md).

| Verificación | Resultado |
| --- | --- |
| Pruebas unitarias y de integración (`npm test`, primera etapa) | 614 pruebas: 608 pasan, 1 falla, 5 omitidas (las mismas de 1.5.0). La que falla es la de información de red, por tiempo: la consulta de PowerShell tardó 16,5 s con el equipo al 100 % de CPU por otros programas. Repetida sola, pasó. No tiene relación con la fase 15 |
| Pruebas del cliente SNMP con Electron | 2/2 |
| Autoverificación de Electron | **Aprobada** el 2026-12-15, después de reiniciar el equipo: `npm test` completo en 111 s, con 633 pruebas de unitarias e integración (628 pasan, 0 fallan, 5 omitidas, ya con el cliente de la API de 15.8.1) y las 2 de Electron. Antes se había cortado cinco veces por tiempo: WMI estaba casi colgado (una consulta CIM tardaba de 29 a 38 s y `taskkill` 36 s), lo que demoraba la información de red, la terminación de procesos y el arranque de la app. La autoverificación de 1.5.0 tampoco terminaba en esas condiciones. No era una regresión |
| Muestras sintéticas y agente de prueba local | Adaptadores de Juniper, Fortinet, Cisco y MikroTik, identificación, capacidades, analizadores, contextos de VLAN, correlación, discrepancias, comparación, informe y exportaciones. Ver el estado de cada bloque en la §17 de [la especificación](fase-15-network-intelligence-especificacion.md) |
| Instalador de Windows 1.6.0 | `npm run test:package` (7 pasan, 1 omitida: el `.deb`; en una primera corrida la prueba de humo se cortó a los 90 s por la misma carga, y sola pasó 14/14 en 49 s) y `npm run test:installer` (6/6) aprobadas. `out/V-RAPTOR-Setup-1.6.0.exe`, SHA-256 `e800e7f3f4a90669099e9b622bfdc19a5704278086003307011a12e86416835c` |
| Pantallas de 15.6 (inventario, mapa, Seguridad, Configuración, comparación, informe y exportaciones) | **Pendiente** de revisión visual por el usuario |
| Aceptación con equipos reales (N-D8) | **Pendiente:** no hay equipos disponibles |

**Sin probar:** cualquier equipo real de cualquier fabricante (identificación, tablas propias, contextos de VLAN de Cisco y su carga en el equipo, tablas grandes); SNMP en Linux.

**Pasos de la aceptación pendiente** (con la versión instalada, en una red autorizada, por cada equipo: primero un Juniper SRX345, después un FortiGate y un switch TP-Link administrable):

1. Cargar la credencial SNMP del equipo, preferentemente SNMPv3 de solo lectura, y consultarlo con la autorización. Con Cisco, usar una credencial con acceso a los contextos `vlan-<número>` (SNMPv3) o a la comunidad indexada (SNMPv2c).
2. En **Ver lo leído**, contrastar con la configuración del equipo (consultada a mano, sin modificarla):
   - la identificación: fabricante, modelo, firmware, sistema y número de serie;
   - el adaptador elegido y las capacidades;
   - las interfaces: estado, velocidad, dúplex, modo, VLAN nativa y permitidas;
   - las VLAN, la tabla de reenvío y las rutas.
3. Revisar el inventario, el mapa (evidencia de los enlaces y discrepancias), Seguridad (hallazgos y discrepancias) y el plan.
4. Leer el equipo otra vez después de cambiar algo a propósito en un puerto de prueba (por ejemplo, desconectar un cable) y revisar la comparación en la pestaña Cambios.
5. Generar el informe para el cliente y las exportaciones anonimizadas, y buscar en el texto el número de serie y las descripciones de interfaz: no tienen que aparecer.
6. Anotar el resultado en la tabla de la §5 de [compatibilidad.md](compatibilidad.md), con el modelo y el firmware exactos, y aquí lo que no coincida. Con el SRX345 se cierra también la aceptación SNMP pendiente de la §8.

**Versión 1.7.0** (APIs de Junos y FortiOS, firewall y aislamiento de invitados), Windows 11 (equipo de desarrollo), 2026-12-16. **Ningún equipo real** (N-D8).

| Verificación | Resultado |
| --- | --- |
| Pruebas unitarias y de integración (`npm test`, primera etapa) | 719 pruebas: 714 pasan, 0 fallan, 5 omitidas (las mismas de 1.6.0) |
| Pruebas de Electron (autoverificación y cliente SNMP) | 2/2. La autoverificación hace 171 verificaciones, entre ellas la consulta por API a un servidor HTTPS local con las muestras sintéticas de FortiOS (las 9 rutas por GET con `?vdom=root`), el análisis de firewall, el aislamiento de invitados y las exportaciones anonimizadas de zonas y políticas |
| Muestras sintéticas y servidor HTTPS local de prueba | Cliente de solo lectura con huella fijada, credenciales de API, adaptadores de Junos y FortiOS, modelo unificado, análisis de firewall, aislamiento de invitados, plan, comparación, informe y exportaciones. Ver el estado de cada bloque en la §17 de [la especificación](fase-15-network-intelligence-especificacion.md) |
| Instalador de Windows 1.7.0 | `npm run test:package` (7 pasan, 1 omitida: el `.deb`) y `npm run test:installer` (6/6) aprobadas. `out/V-RAPTOR-Setup-1.7.0.exe`, SHA-256 `1fbf0893ae4c66b8a15cbb6b0a809ac6459daa53df377d68a5099088fc5f9f6d` |
| Pantallas de 15.8 a 15.10 (panel «API de los equipos», tablas de zonas y políticas, aislamiento de invitados en Seguridad, plan, informe y exportaciones) | **Pendiente** de revisión visual por el usuario |
| Aceptación con equipos reales (N-D8) | **Pendiente:** no hay equipos disponibles |

**Sin probar:** cualquier respuesta real de Junos o FortiOS (rutas, campos, códigos de error, versiones), la detección de una credencial con permiso de escritura (F-D3) y la API en Linux.

**Pasos de la aceptación por API (1.7.0, desde 15.9.3.2),** con el SRX345 y el FortiGate, en una red autorizada:

1. Configurar en el equipo el acceso de solo lectura según la guía del manual (Junos: usuario `read-only` y `allowed-sources`; FortiOS: administrador de API REST con perfil de lectura y hosts de confianza).
2. En el panel «API de los equipos», cargar la credencial (con el VDOM en el FortiGate), leer la huella, **compararla con la que muestra el equipo** y aceptarla.
3. Consultar el equipo con la autorización y revisar en «Consultas anteriores» el estado de cada ruta: anotar las que den *Error*, *Respuesta no reconocida* o *No soportada*, con el código HTTP.
4. En **Ver lo leído**, contrastar con el equipo (consultado a mano, sin modificarlo): identificación, zona de cada interfaz, rutas, vecinos LLDP y cantidad de zonas y políticas. En FortiOS, verificar en especial el dúplex (el número 1 se toma como completo, sin verificar) y los campos de LLDP.
5. Con SNMP y API del mismo equipo, revisar en Seguridad que no haya discrepancias de identificación falsas, y en el mapa los enlaces de los vecinos.
6. **Políticas (desde 15.10.1):** con los segmentos de la red y su uso indicados en Segmentación, comparar la tabla de zonas y políticas de «Ver lo leído» con la configuración del equipo (orden, zonas, acción, estado y registro), revisar que cada zona tenga el segmento correcto y que los hallazgos de firewall de Seguridad correspondan a políticas reales. Anotar los valores literales de «cualquiera» que use el equipo si no son `all`, `ALL` o `any`.
7. **Aislamiento de invitados (desde 15.10.2):** con el segmento de invitados indicado en Segmentación, revisar en Seguridad las cuatro capas; en el FortiGate, comparar el aislamiento entre clientes de cada SSID con su configuración (`intra-vap-privacy`) y anotar si la ruta de los SSID responde. Conectar este equipo a la red de invitados, hacer la verificación de aislamiento y confirmar que el resultado pasa a «verificado» y que el DNS registrado es el que reciben los invitados.
8. **Plan, comparación e informe (desde 15.10.3):** con una propuesta aceptada, generar el plan y revisar que la zona de cada segmento propuesto y las verificaciones previas de las políticas coincidan con la configuración del equipo; cambiar una política en el equipo (por ejemplo, en una política de prueba deshabilitada), consultarlo otra vez, relevar y comparar en Cambios; exportar zonas, políticas y aislamiento anonimizados y revisar que no quede ningún nombre de zona ni de política.
9. Anotar el resultado en la tabla de la API de [compatibilidad.md](compatibilidad.md) y aquí lo que no coincida.
