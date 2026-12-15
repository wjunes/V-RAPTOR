# Política de privacidad de V-RAPTOR

> **Uso actual: personal (2026-11-26).** V-RAPTOR no se distribuye a terceros, por lo que no es necesario publicar esta política; se conserva como documentación interna de qué datos maneja la app. Si se distribuye, aplica la nota siguiente.
>
> **BORRADOR PARA REVISIÓN LEGAL.** Describe con exactitud qué hace la versión 1.6.0 con los datos, pero no fue revisado por un profesional del derecho. La Política de uso aceptable de M-Lab exige que los clientes de terceros mantengan una política de privacidad **publicada**, coherente con la de M-Lab y que informe cómo ejercer los derechos del RGPD/GDPR. Antes de distribuir V-RAPTOR hay que completar los datos marcados con [COMPLETAR], revisarla y publicarla en una dirección web.

**Responsable:** [COMPLETAR: razón social, domicilio y correo de contacto]
**Vigencia:** [COMPLETAR: fecha de publicación]

## 1. Qué es V-RAPTOR

V-RAPTOR es una aplicación de escritorio para Windows y Linux que mide y diagnostica redes e Internet. Funciona en su equipo. **No tiene servidores propios, no tiene cuentas de usuario y no envía estadísticas de uso ni telemetría.**

## 2. Datos que se guardan en su equipo

| Dato | Para qué | Dónde |
| --- | --- | --- |
| Resultados de pruebas de Internet, LAN y diagnósticos (fecha, valores medidos, servidor, destino indicado, nombre y tipo del adaptador de red usado) | Historial, comparación y exportación | Base de datos local `%APPDATA%\V-RAPTOR\v-raptor.db` (Linux: `~/.config/V-RAPTOR/v-raptor.db`) |
| Topología: redes registradas (nombre, cliente, ubicación, notas), relevamientos (alcance, quién los autorizó, fecha), inventario de equipos (IP, MAC, nombres, servicios abiertos, clasificación), los datos que usted agrega (nombre, tipo, criticidad y notas de un equipo; nombre, VLAN, gateway y notas de un segmento), credenciales SNMP que usted carga (nombre, versión, usuario, nivel y protocolos; la comunidad y las claves solo cifradas con el almacén seguro del sistema, ver abajo), credenciales de API que usted carga (desde 1.7.0: nombre, equipo, tipo, usuario y puerto; el token o la contraseña solo cifrados, como los de SNMP), las huellas de los certificados que usted acepta (IP, puerto, huella, nota y fecha), consultas SNMP (destinos, quién las autorizó, la credencial usada sin el secreto y lo leído de cada equipo: nombre, descripción y ubicación del sistema, interfaces, direcciones, VLAN, MAC aprendidas por puerto, tabla ARP y vecinos LLDP/CDP; desde 1.6.0, también el modelo, las versiones de software y de firmware y el **número de serie** del equipo y de sus módulos y fuentes, según ENTITY-MIB; los contadores de tráfico y errores de cada interfaz; y la tabla de rutas; con equipos Juniper, Fortinet, Cisco y MikroTik, también lo leído de la MIB del fabricante: número de serie y versión del sistema, modo de alta disponibilidad y cantidad de dominios virtuales en FortiGate, VLAN, troncales y tabla de reenvío de cada VLAN en Cisco, y los vecinos de RouterOS con su nombre, MAC, dirección, plataforma y versión en MikroTik), propuestas de segmentación con sus versiones, perfiles de segmento, hallazgos de seguridad con el estado que usted les asigna, verificaciones de aislamiento (destinos, resultados y la subred de este equipo), la versión aceptada de cada propuesta, los planes de implementación generados, la línea base (equipos que usted aprueba, con fecha y nota), los avisos de cambios con el estado que usted les asigna, el estado y la nota que usted da a cada discrepancia entre fuentes (desde 1.6.0), los relevamientos programados (alcance, frecuencia, vigencia, quién los autorizó y la MAC del gateway esperada), los borradores del informe para el cliente (opciones y conclusiones que usted escribe) y el registro de cada informe generado (fecha, formato, opciones y huella SHA-256, sin copia del archivo) y registro de actividad (incluidas las exportaciones y las corridas programadas omitidas) |
| Escaneos Wi-Fi (desde 1.5.0, solo los que usted inicia): por cada red vista, propia o **vecina**, el nombre (SSID), el identificador del punto de acceso (BSSID), la señal, el canal, la banda, el ancho, la seguridad, el estándar y la carga que anuncia; el punto de medición que usted escribe, la interfaz de este equipo y el mensaje del sistema si falló. También los SSID que usted marca como propios y los BSSID que aprueba. No se guardan los elementos de información en crudo, que pueden traer el nombre o el modelo de un equipo | Análisis de cobertura y canales, hallazgos de Seguridad e informe | La misma base de datos local | Inventario, comparación entre relevamientos y constancia de la autorización | La misma base de datos local |
| Configuración (tema, velocidad contratada que usted declara, fecha de aceptación de las condiciones de M-Lab, ubicación de iperf3, notificaciones y «Elaborado por» del informe) | Funcionamiento de la app | `%APPDATA%\V-RAPTOR\settings.json` (Linux: `~/.config/V-RAPTOR/settings.json`) |
| Registro técnico de errores | Diagnóstico de fallas de la aplicación | `%APPDATA%\V-RAPTOR\logs\` (Linux: `~/.config/V-RAPTOR/logs/`) |

**Qué no se guarda:** su dirección IP pública ni la dirección MAC del equipo. La vista Adaptadores muestra la red Wi-Fi conectada (SSID, BSSID, señal y canal) sin guardarla. Excepciones: en un relevamiento de topología, si este equipo está dentro del alcance, se registra como un equipo más del inventario, con su IP y su MAC; y un **escaneo Wi-Fi** que usted inicia guarda las redes vistas, también las **vecinas** (ver la tabla). Las redes vecinas son datos de terceros: quedan solo en este equipo, puede borrar el escaneo desde la vista Wi-Fi, y las exportaciones y el informe anonimizados las reemplazan («Red vecina 3», sin BSSID).

**Redes de clientes:** el inventario de la sección Topología describe redes de terceros (direcciones, MAC, nombres y servicios de sus equipos). La base de datos **no está cifrada**: proteja el equipo (cuenta con contraseña, cifrado de disco como BitLocker o LUKS) y elimine la red desde la sección Topología cuando ya no la necesite. Los mapas exportados (SVG o PNG), los planes, la arquitectura y las tablas contienen direcciones, MAC y nombres de los equipos: trátelos con el mismo cuidado. Los planes, la arquitectura y las tablas se pueden exportar **anonimizados** (sin MAC, nombres de equipos, notas, cliente ni ubicación; las IP quedan); los nombres y descripciones que usted escribió en las propuestas no se revisan. Desde 1.6.0, la anonimización también quita los números de serie y las descripciones de interfaz leídos por SNMP, también dentro de los textos, y la nota de cada discrepancia. Las exportaciones Wi-Fi y el informe para el cliente anonimizados también reemplazan los SSID, quitan los BSSID y cambian los puntos de medición por «Punto N»; el informe quita además «Elaborado por», y en sus conclusiones solo se reemplazan los nombres que V-RAPTOR conoce. Para generar un PDF, el documento se escribe un momento en una carpeta temporal del sistema y se borra al terminar. **Credenciales SNMP y de API:** la comunidad, las claves, el token y la contraseña se guardan cifrados con el almacén seguro del sistema (DPAPI de su cuenta en Windows, el llavero en Linux), no en la base en claro, y no aparecen en la interfaz, las exportaciones ni los registros. Si el sistema no tiene almacén seguro, no se guardan. Eliminar una red borra sus credenciales. Eliminar una red borra su inventario y sus relevamientos; el registro de actividad (qué se hizo, cuándo y quién lo autorizó) se conserva.

Usted puede eliminar resultados desde la sección Historial. También puede borrar todos los datos eliminando la carpeta `%APPDATA%\V-RAPTOR` (Linux: `~/.config/V-RAPTOR`). Desinstalar la aplicación **no** borra esa carpeta, para no perder su historial sin aviso.

**Notificaciones del sistema** (desde 1.4.0): cuando un relevamiento programado detecta cambios o vence una programación, V-RAPTOR muestra una notificación que queda en el centro de notificaciones del sistema operativo. Dice solo la cantidad de cambios y el nombre que usted le dio a la red, sin direcciones ni equipos. Se desactiva en Configuración. No sale de este equipo.

## 3. Datos que salen de su equipo

| Cuándo | Destino | Qué se transmite |
| --- | --- | --- |
| Prueba de Internet (solo si usted la inicia y aceptó las condiciones) | M-Lab (Measurement Lab), servicio de localización `locate.measurementlab.net` y sus servidores de medición | Lo necesario para la prueba: datos de prueba aleatorios, el nombre y la versión de V-RAPTOR (`client_name`, `client_version`, `User-Agent`) y, como en cualquier conexión a Internet, su dirección IP pública. **M-Lab publica los resultados como datos abiertos, junto con su dirección IP pública y la fecha y hora, y los conserva por tiempo indefinido.** Ver la [Política de privacidad de M-Lab](https://www.measurementlab.net/privacy/). |
| Panel y diagnóstico guiado | `1.1.1.1` (Cloudflare), `8.8.8.8` (Google): apertura de una conexión al puerto 443 sin enviar datos. `www.msftconnecttest.com` (Microsoft): resolución DNS y descarga de la página de prueba de conectividad de Windows. | Su IP pública (inherente a la conexión) |
| Herramientas de diagnóstico (ping, traceroute, DNS, TCP, HTTP) y pruebas LAN | Solo el destino que usted indica | Tráfico de la prueba |
| Verificación de aislamiento (solo si usted la inicia) | Las direcciones privadas que usted indica como destinos | Un ping y la apertura de conexiones TCP (sin enviar datos) a los puertos indicados |
| Escaneo Wi-Fi (solo si usted lo inicia) | Por radio, a los puntos de acceso cercanos; no usa la red | La placa pide a los puntos de acceso que se anuncien (sondeos 802.11, como hace el sistema al buscar redes). No se conecta a ninguna red ni envía datos |
| Relevamiento de topología (solo si usted lo inicia) | Las direcciones privadas del alcance que usted indica; para los nombres, los servidores DNS configurados en el sistema | Un ping por dirección, la apertura de conexiones TCP (sin enviar datos) y consultas de DNS inverso. Si el DNS del sistema es un servicio externo (por ejemplo, 8.8.8.8), esas consultas le revelan las direcciones privadas de los equipos encontrados; desactive "Nombres por DNS inverso" si no lo quiere. |

V-RAPTOR no envía a M-Lab ni a ningún tercero datos sobre su equipo más allá de lo indicado. Tampoco envía sus resultados guardados, su configuración ni el registro técnico.

## 4. Consentimiento para la prueba de Internet

Antes de la primera prueba de Internet, V-RAPTOR informa que M-Lab publica los resultados con la IP pública y pide su aceptación. Puede retirar el consentimiento en cualquier momento desde la sección Internet; a partir de ahí no se realizan más pruebas hasta que vuelva a aceptar. Retirarlo no elimina los datos que M-Lab ya publicó. Para eso, M-Lab ofrece procedimientos de anonimización a pedido: ver su política.

V-RAPTOR limita las pruebas a 40 cada 24 horas, como establece la Política de uso aceptable de M-Lab, y no realiza pruebas automáticas.

## 5. Sus derechos

- **Sobre los datos guardados en su equipo:** usted tiene el control total y puede consultarlos, exportarlos y eliminarlos desde la aplicación o borrando la carpeta indicada. El responsable de V-RAPTOR no tiene acceso a ellos.
- **Sobre los datos publicados por M-Lab:** el responsable de esos datos es M-Lab. El acceso, la rectificación, la oposición y la anonimización se gestionan ante M-Lab según su política (privacy@measurementlab.net).
- **Personas en la Unión Europea (RGPD/GDPR):** [COMPLETAR: base legal (consentimiento para la prueba de Internet), datos de contacto del responsable y, si corresponde, de su representante en la UE, y derecho a presentar una reclamación ante la autoridad de control].

## 6. Menores

Los servicios de M-Lab no están dirigidos a menores de 16 años. La prueba de Internet no debe ser realizada por menores de esa edad.

## 7. Cambios

Cualquier cambio en el tratamiento de datos se reflejará en esta política y en el registro de cambios (`CHANGELOG.md`) de la versión correspondiente.
