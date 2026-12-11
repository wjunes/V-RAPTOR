# Procedimiento de pruebas

## Pruebas automáticas

| Comando | Duración aprox. | Cubre |
| --- | --- | --- |
| `npm run test:unit` | 10 s | Lógica pura: validación, errores, intérpretes (red de Windows y de Linux, netsh, nmcli, resolvectl, ping, tracert, traceroute, iperf3, ndt7, tabla de vecinos), cálculos (incluido CIDR, nombre PTR y día local), relevamiento de topología con dobles (incluido que una corrida sin TCP no borra lo observado), mapa, segmentación (detecciones, datos del usuario, filtros), planificador (validación del plan, plantilla, sugerencias, matriz), seguridad (reglas de hallazgos, verificación de aislamiento con dobles, estado de los hallazgos) simulación (diferencias, verificaciones, impacto, aceptación sin tocar lo observado), cliente SNMP (credenciales, destinos, OID, conversión de valores, solo lectura verificada sobre el código), credenciales SNMP con un doble de `safeStorage` (cifrado, sin almacén seguro, coherencia, registro de actividad sin secretos, canales IPC), migración v5 sobre una base 1.2.0 con datos, interpretación de las MIB con valores de muestra (tablas antiguas de IP-MIB, BRIDGE sin Q-BRIDGE, FDB id compartido, LLDP, CDP, equipo sin nada) y validación de destinos SNMP, comparación entre relevamientos (cada tipo de cambio con su certeza, comparabilidad, MAC aleatoria, relevamiento parcial, SNMP, línea base y huella de los eventos), programación (vigencia, próxima corrida, postergación, batería, verificación de red, notificación genérica y desactivable), reglas de Seguridad del monitoreo y exportación de la comparación y la línea base (con la anonimización), migración v6 y plan de implementación (secciones, orden de los pasos, sin comandos de fabricantes, anonimización, escape de HTML y Markdown, tablas en CSV, JSON y PDF, exportaciones de punta a punta con el registro de actividad), base de datos, reportes, contraste de colores, sintaxis |
| `npm test` | 2–3 min | Lo anterior, más integración con procesos reales (Windows: PowerShell, ping, tracert, tabla de vecinos comparada con ARP.EXE; Linux: ip, nmcli, resolvectl, ping, traceroute e iperf3 del sistema, tabla de vecinos comparada con /proc/net/arp; iperf3 simulado), relevamiento de topología contra 127.0.0.1, cliente SNMP contra el agente de `net-snmp` en 127.0.0.1 (v2c y v3, credenciales equivocadas, equipo sin agente, límites, ritmo y cancelación), comparación de dos relevamientos reales de 127.0.0.1 con un puerto abierto entre ambos, lectura SNMP de cada momento, eventos y línea base después de un relevamiento real (con su paso al inventario, al resumen y al mapa), exportación de la comparación y de la línea base con relevamientos reales, programación con un reloj falso (corrida real de 127.0.0.1 marcada como programada, postergación, batería, pausa, vencimiento), lectura de un switch de muestra y corrida SNMP de punta a punta (validaciones, credencial guardada y sin guardar, equipo que no responde, cancelación, sin secretos en la base) y su paso al inventario, la segmentación, la seguridad y el mapa, servidores locales (ndt7, TCP, HTTP) y rendimiento con 20 000 pruebas. Después, sola (para no medir la fluidez con otras pruebas compitiendo por CPU), la **autoverificación** de la app real (incluidas las credenciales SNMP con el `safeStorage` real y una consulta SNMPv3 con DES al agente de prueba, cuyo resultado se ve en el inventario y la segmentación, y otra iniciada desde el panel SNMP, y el monitoreo: repetir un relevamiento, comparar, aprobar en la línea base, el inventario y el Panel; crear, pausar y reanudar una programación desde la interfaz, una corrida hecha por el programador real las notificaciones en Configuración y la exportación de la comparación y de la línea base) y el cliente SNMP con el motor criptográfico de Electron, con todas las combinaciones de SNMPv3 que ofrece la app, DES incluido (`tests/e2e/`) |
| `npm run test:package` | 1 min | App empaquetada para la plataforma actual: fuses, contenido del ASAR (incluido `net-snmp`), prueba de humo, `RunAsNode`, metadatos (Windows). En Linux, si existe, el `.deb`: metadatos, contenido, permisos, script de instalación, perfil de AppArmor y fuses |
| `npm run test:installer` | 2 min | Instalación desatendida, archivos y accesos directos, prueba de humo de la app instalada, desinstalación limpia |

**Principios de las pruebas:**

- **Datos reales:** los intérpretes se prueban con **salidas reales** guardadas en `tests/fixtures/`: Windows en español (CP850), Linux (Ubuntu 24.04, `LC_ALL=C`), iperf 3.20 y la red de los equipos de desarrollo, anonimizada. También con casos sintéticos para situaciones que no se pudieron reproducir, señalados en los README de cada carpeta.
- **Sin tráfico a Internet:** ninguna prueba automática lo genera. Se usan servidores locales y un iperf3 simulado.
- **Sin procesos colgados:** la autoverificación corre en un perfil temporal y tiene límite de tiempo; los errores de carga se informan como fallas.

## Pruebas de aceptación manuales

Registrar en cada una: fecha, equipo, versión de Windows, tipo de conexión y resultado. Las de Linux están en [su propia sección](#pruebas-de-aceptación-en-linux-fase-11).

### A1. Prueba de Internet frente al cliente oficial de M-Lab

1. Conectar el equipo por cable, si es posible, y cerrar otras aplicaciones que usen la red.
2. Alternar 3 pruebas en V-RAPTOR (sección Internet) con 3 en <https://speed.measurementlab.net/>, usando el mismo servidor si es posible.
3. **Criterio:** la mediana de download y upload de V-RAPTOR está dentro de ±10 % de la del cliente oficial; la latencia, dentro de ±5 ms.

### A2. Medición LAN con iperf3 real

1. En el equipo B, ejecutar `iperf3 -s`. En el equipo A, configurar `iperf3.exe` en V-RAPTOR.
2. Desde A, probar TCP envía, TCP recibe (-R), TCP con 4 flujos y UDP a 100 Mbps.
3. Repetir cada prueba con `iperf3 -c <B> [opciones]` en la línea de comandos de A.
4. Invertir los roles: V-RAPTOR en modo **Servidor** en A y `iperf3 -c <A>` en B. Verificar el aviso del Firewall de Windows.
5. **Criterio:** los resultados de V-RAPTOR coinciden con los de la línea de comandos dentro de la variación normal entre corridas (±5 %).

### A3. Información de red

1. En un equipo con **Ethernet física** y en uno con **Windows en inglés**, abrir Adaptadores.
2. Comparar con `ipconfig /all` y `Get-NetAdapter`.
3. **Criterio:** coinciden IP, máscara, gateway, DNS, MAC y velocidad de enlace.

### A4. Instalación en equipos limpios

1. En Windows 10 y Windows 11 recién instalados, con un usuario **estándar**: instalar, abrir, hacer una prueba de cada tipo, actualizar con un instalador de versión superior y desinstalar.
2. **Criterio:**
   - No se piden permisos de administrador.
   - Los datos se conservan al actualizar.
   - La desinstalación no deja el programa ni los accesos directos.

### A5. Accesibilidad

1. Recorrer todas las secciones solo con teclado.
2. Verificar el modo oscuro y el claro.
3. **Criterio:** todas las acciones son alcanzables y el foco siempre es visible.

## Pruebas de aceptación en Linux (Fase 11)

En un equipo Linux real (no en una máquina virtual sin adaptador en modo puente). Registrar: fecha, distribución y versión, tipo de conexión y resultado.

### L1. Internet frente al cliente oficial de M-Lab

Igual que A1, con la app instalada desde el `.deb`.

### L2. Medición LAN con iperf3 real

Igual que A2, con el `iperf3` del paquete de la distribución en el equipo Linux:

- Verificar que V-RAPTOR lo detecta como "paquete del sistema" sin elegir nada.
- En modo **Servidor**, si hay un firewall activo (por ejemplo ufw), comprobar que sin permitir el puerto el otro equipo no conecta, y que con `sudo ufw allow <puerto>` sí.

### L3. Información de red

1. Con Wi-Fi y con **Ethernet física**, abrir Adaptadores.
2. Comparar con `ip addr`, `ip route`, `resolvectl dns` y `nmcli device show`.
3. **Criterio:** coinciden IP, máscara, gateway, DNS, MAC, velocidad de enlace y, en Wi-Fi, SSID, señal, canal y banda.

### L4. Instalar, actualizar y desinstalar el `.deb`

1. `sudo apt install ./v-raptor_<versión>_amd64.deb`. Abrir la app desde el menú de aplicaciones.
2. Con la app abierta, verificar el sandbox: el proceso `--type=renderer` de `/opt/V-RAPTOR/v-raptor` debe tener `Seccomp: 2` en `/proc/<pid>/status`; `ls -l /opt/V-RAPTOR/chrome-sandbox /etc/apparmor.d/v-raptor`.
3. Hacer una prueba de cada tipo.
4. Instalar una versión superior sobre la anterior y verificar que el historial se conserva.
5. `sudo apt remove v-raptor`.
6. **Criterio:** la app se usa sin `sudo`; el sandbox está activo; los datos se conservan al actualizar; la desinstalación quita `/opt/V-RAPTOR`, `/usr/bin/v-raptor`, la entrada de menú y el perfil de AppArmor, y conserva `~/.config/V-RAPTOR`.

### L5. Accesibilidad

Igual que A5, en el escritorio de Linux.
