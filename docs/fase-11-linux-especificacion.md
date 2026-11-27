# Fase 11: adaptación a Linux (especificación)

> Estado: **APROBADO** (2026-11-27) · **1.1.0 publicada para Linux** (2026-11-27) con las decisiones de la §8; L-D3 modificada: se trabaja directamente en un Linux real · Versión objetivo: **1.1.0** · Ámbito: uso personal (ver [compilacion.md](compilacion.md#ámbito-de-uso-y-requisitos-decisión-del-2026-11-26))

## 1. Objetivo

Que V-RAPTOR funcione en Linux con las mismas funciones que en Windows y se instale con un paquete propio. Windows debe seguir funcionando exactamente igual: todas sus pruebas siguen en verde.

## 2. Qué cambia y qué no

Relevamiento del código actual (1.0.0):

| Área | Situación en Linux | Trabajo |
| --- | --- | --- |
| Medición de Internet (NDT7), historial, base de datos, reportes, exportación, interfaz | Código Node/Electron sin dependencias del sistema | Ninguno, salvo textos |
| `safe-exec` | Ya termina el grupo de procesos en POSIX (`detached` + `kill(-pid)`) | Allowlist de herramientas de Linux |
| Información de red | Solo Windows (PowerShell + CIM + `netsh`); en Linux hoy falla con un error controlado | **Nuevo recolector** |
| Ping | Argumentos e intérprete de `PING.EXE` | **Nuevo** constructor de argumentos e intérprete |
| Traceroute | Argumentos e intérprete de `TRACERT.EXE` | **Nuevo** constructor de argumentos e intérprete |
| DNS, TCP, HTTP, diagnóstico guiado | Node puro | Ninguno (el guiado usa el snapshot de red) |
| iperf3 | El usuario elige un `.exe`; la configuración solo admite rutas `C:\...\x.exe` | Detectar `/usr/bin/iperf3` y admitir rutas absolutas POSIX |
| Textos de la interfaz y los informes | 51 líneas mencionan "Windows" en 21 archivos (algunas son comentarios) | Texto según la plataforma ("el sistema") |
| Empaquetado | Solo NSIS | Destinos Linux en electron-builder |
| Pruebas de empaquetado | Verifican el `.exe` y el instalador NSIS | Equivalentes para Linux |

## 3. Diseño

### 3.1 Herramientas permitidas en Linux

Igual que en Windows: rutas absolutas fijas, sin búsqueda en `PATH` y sin shell. Para cada herramienta se usa el primer candidato que exista:

| Herramienta | Candidatos | Paquete (Debian/Ubuntu) | Obligatoria |
| --- | --- | --- | --- |
| `ip` | `/usr/sbin/ip`, `/usr/bin/ip`, `/sbin/ip` | `iproute2` | Sí |
| `ping` | `/usr/bin/ping`, `/bin/ping` | `iputils-ping` | Sí |
| `traceroute` | `/usr/bin/traceroute`, `/usr/sbin/traceroute` | `traceroute` | Sí (dependencia del `.deb`) |
| `nmcli` | `/usr/bin/nmcli` | `network-manager` | No: sin él, sin datos Wi-Fi ni DHCP detallado |
| `resolvectl` | `/usr/bin/resolvectl` | `systemd-resolved` | No: sin él, se lee `/etc/resolv.conf` |
| `iperf3` | `/usr/bin/iperf3` o la ruta que elija el usuario | `iperf3` | No (solo para LAN) |

Todas se ejecutan con `LC_ALL=C` para que la salida no dependa del idioma. Ninguna requiere privilegios de administrador: ping usa sockets ICMP sin privilegios y traceroute usa UDP, su modo por defecto.

### 3.2 Información de red

Mismo snapshot normalizado que en Windows, para que la interfaz, el panel, el diagnóstico guiado y la LAN no cambien:

| Dato | Fuente |
| --- | --- |
| Adaptadores, estado, MAC, MTU | `ip -j link show` y `/sys/class/net/<if>/{operstate,carrier,address}` |
| Tipo (Ethernet, Wi-Fi, virtual) | `/sys/class/net/<if>/wireless` (Wi-Fi), `/sys/class/net/<if>/device` (físico), `type` |
| Velocidad de enlace | Ethernet: `/sys/class/net/<if>/speed`. Wi-Fi: `nmcli` |
| Direcciones IPv4/IPv6, prefijo, DHCP/SLAAC | `ip -j addr show` (marca `dynamic`) |
| Gateway y métrica | `ip -j route show default` y `ip -j -6 route show default` |
| DNS por interfaz | `resolvectl dns`. Sin él: `/etc/resolv.conf`. Si solo aparece `127.0.0.53`, se indica que es el resolvedor local de systemd. |
| Wi-Fi: SSID, BSSID, señal, canal, banda, velocidad | `nmcli -t -f ... device wifi list` y `nmcli -t device show` |
| Estado de Internet según el sistema | `nmcli networking connectivity`, si existe. Si no, solo la comprobación propia de V-RAPTOR. |

Los archivos de `/sys` se leen con Node, sin procesos. Los intérpretes son funciones puras, probadas con salidas reales.

Ajustes al implementar (paso 4):

- **Velocidad Wi-Fi:** `CAPABILITIES.SPEED` de `nmcli device show` (tasa que usa la placa en ese momento, igual que Windows). La columna `RATE` de la lista de redes es el máximo que anuncia el punto de acceso y no se usa.
- **Conectividad según el sistema:** `GENERAL.IP4-CONNECTIVITY` y `GENERAL.IP6-CONNECTIVITY` de cada dispositivo; el estado general es el mejor nivel, como en Windows. No hace falta `nmcli networking connectivity`. Se agrega el nivel "portal cautivo", que Windows no informa.
- **DNS:** `resolvectl dns` (servidores de la interfaz más los globales, en las interfaces conectadas); sin él, los de NetworkManager por interfaz; sin ninguno de los dos, `/etc/resolv.conf` en la interfaz activa.
- **Descripción del adaptador:** fabricante y producto según NetworkManager. **Canal Wi-Fi:** se muestra (Windows no lo informaba).
- **No disponibles en Linux** sin herramientas adicionales: RSSI en dBm, estándar 802.11 en uso, categoría de red y métrica de interfaz de Windows. Se omiten; no se estiman.
- La lista Wi-Fi se pide con `--rescan no` (no fuerza un escaneo) y solo se conserva el punto de acceso en uso.

### 3.3 Ping y traceroute

- **Ping:** `ping -n -O -c <n> -W <s> -4|-6 <ip>`. `-W` va en segundos: el timeout en ms se redondea hacia arriba. `-O` (agregado al implementar) hace que ping escriba `no answer yet for icmp_seq=N` por cada eco perdido; sin esa opción, los ecos perdidos no dejan ninguna línea y no se podrían mostrar en vivo. Intérprete de las líneas `bytes from <ip>: icmp_seq=N ttl=N time=N ms`, `no answer yet` y `From <ip> icmp_seq=N <mensaje>`; las estadísticas se calculan aparte, como en Windows. Con código 2 y sin ecos (sin ruta, sin permisos) se informa el error de ping, no "sin respuesta".
- **Traceroute:** `traceroute -n -q 3 -w <s> -m <saltos> -4|-6 <ip>`. Intérprete de las líneas `N  <ip>  N ms  N ms  N ms`. A diferencia de tracert, en Linux la IP va antes de las mediciones y cada sonda puede venir de una IP distinta: el salto guarda todas (`ips`) y se considera alcanzado el destino si cualquiera de las sondas respondió desde él. Las anotaciones `!H`, `!N`, etc. se informan como salto que no puede llegar al destino.
- Si falta `ping` o `traceroute`, el diagnóstico indica qué paquete instalar.
- Siguen igual: V-RAPTOR resuelve el nombre, el comando recibe siempre una IP, hay límites, cancelación y resultados en vivo.

### 3.4 iperf3

- Se usa `/usr/bin/iperf3` si existe; también se puede elegir otro ejecutable. En ambos casos se verifica con `--version`, como hoy.
- La validación de `iperf3Path` en la configuración admite rutas absolutas POSIX solo en Linux.
- El diálogo de selección no filtra por extensión en Linux.
- Implementado (paso 5): la ruta elegida por el usuario tiene prioridad; "Quitar" vuelve al de `/usr/bin/iperf3`, que la interfaz muestra como "paquete del sistema". Sin ninguno, se indica el paquete a instalar. La ruta en disco debe ser absoluta y sin segmentos `.` ni `..`.
- Ubuntu 24.04 trae iperf3 3.16, sin `--json-stream` (3.17 o posterior): el resultado se ve al final de la prueba, sin progreso en vivo.
- Si el puerto 5201 está ocupado, el mensaje sugiere revisar el servicio `iperf3` del sistema, que el paquete puede dejar activo. El aviso de firewall menciona ufw; V-RAPTOR no modifica el firewall.

### 3.5 Textos

Un módulo de etiquetas por plataforma reemplaza "Windows" por el nombre correcto: "Windows" o "el sistema (Linux)". Lo mismo en los informes PDF/CSV, en el método y en las limitaciones. Los textos en Windows no cambian.

### 3.6 Datos y registro

Electron usa `~/.config/V-RAPTOR/`: base de datos, configuración y `logs/`. Los documentos lo indicarán junto a `%APPDATA%\V-RAPTOR`.

## 4. Empaquetado

| Formato | Uso | Notas |
| --- | --- | --- |
| **`.deb`** (recomendado) | Ubuntu 22.04/24.04, Debian 12, Mint | Declara las dependencias (`iproute2`, `iputils-ping`, `traceroute`). Instala `chrome-sandbox` con el permiso que exige el sandbox de Chromium. |
| AppImage (opcional) | Cualquier distribución, sin instalar | En Ubuntu 24.04, AppArmor restringe los espacios de nombres que usa el sandbox de Chromium: la AppImage puede no arrancar sin un perfil de AppArmor. **No se desactivará el sandbox** (`--no-sandbox`) para resolverlo. |

- Arquitectura: x64.
- Mismos fuses que en Windows.
- Ícono PNG de 512×512 (se puede generar desde `src/img/V-RAPTOR.png`, a confirmar).
- Entrada de menú en la categoría *Network*.

**Fuera de alcance:** RPM (Fedora), Flatpak, Snap, ARM64 y macOS. Se pueden agregar más adelante.

## 5. Entorno de compilación y prueba

| Paso | Dónde | Por qué |
| --- | --- | --- |
| Desarrollo, pruebas unitarias y de integración, compilación del `.deb` | **WSL 2 (Ubuntu)**, con el repositorio clonado en `~/V-RAPTOR` y no en `/mnt/d` | Linux real: Node, `ip`, `ping` y `traceroute` reales. `/mnt/d` es lento y tiene problemas de permisos. |
| Autoverificación de la app (Electron) | WSL 2 con WSLg | Interfaz gráfica disponible |
| Muestras para pruebas (fixtures) | WSL para `ip`, `ping`, `traceroute`, `resolvectl`. **Un Linux real con Wi-Fi** para `nmcli` | En WSL la red es virtual: no hay Wi-Fi ni Ethernet física. |
| Pruebas de aceptación | **Equipo Linux real** (o máquina virtual con adaptador en modo puente) | Las mediciones y diagnósticos en WSL no representan una máquina Linux. |
| Instalador de Windows | Windows, como hoy | Sin cambios |

## 6. Pruebas

- **Unitarias:** intérpretes de `ip -j`, `/sys`, `resolvectl`, `/etc/resolv.conf`, `nmcli`, ping y traceroute de Linux, con salidas reales guardadas como fixtures.
- **Integración en Linux:** ping, traceroute e `ip` reales contra `127.0.0.1`. En Windows, estas pruebas se saltan y viceversa.
- **Autoverificación de Electron:** la misma, ejecutada también en Linux.
- **Empaquetado Linux:** contenido y fuses del ASAR, metadatos del `.deb` (`dpkg-deb -I`), permisos de `chrome-sandbox`, prueba de humo de la app desempaquetada.
- **Aceptación manual en Linux real (L1–L5):**
  - L1: Internet frente a speed.measurementlab.net.
  - L2: LAN con iperf3.
  - L3: Adaptadores frente a `ip addr` y `nmcli` (Ethernet y Wi-Fi).
  - L4: instalar, actualizar y desinstalar el `.deb`.
  - L5: teclado y temas.

## 7. Seguridad

- Se mantiene todo lo de [auditoria-seguridad.md](auditoria-seguridad.md): sandbox, aislamiento, CSP, IPC validado y fuses.
- Sin shell y sin `PATH`: solo rutas absolutas de la tabla 3.1.
- No se usa `sudo` ni capacidades especiales. Si ping no tiene permiso en una distribución, se informa el error y no se pide elevar privilegios.
- La auditoría se repite en Linux.

## 8. Decisiones a aprobar

- **L-D1, distribuciones:** Ubuntu 22.04 y 24.04 LTS y Debian 12, x64. *Recomendado.*
- **L-D2, formato:** `.deb` primero; AppImage solo si funciona con el sandbox activo. *Recomendado.*
- **L-D3, entorno:** ~~desarrollar y compilar en WSL 2 (Ubuntu); validar en un Linux real.~~ **Decisión del usuario:** desarrollar, compilar y validar directamente en un equipo con Linux real (arranque doble). La §5 queda como referencia: WSL ya no es necesario y las muestras de `nmcli` se toman en el mismo equipo.
- **L-D4, traceroute:** usar el paquete `traceroute` como dependencia del `.deb`, en lugar de `tracepath`, que viene preinstalado pero da menos datos (una sonda por salto). *Recomendado.*
- **L-D5, versión:** 1.1.0 (función nueva, compatible). *Recomendado.*

## 9. Plan de trabajo

1. Preparar el equipo Linux (ver §10) y correr las pruebas actuales (se espera que pasen las que no dependen de Windows).
2. Herramientas de Linux en `safe-exec` y textos por plataforma.
3. Ping y traceroute de Linux, con fixtures reales.
4. Recolector de información de red de Linux, con fixtures. El usuario aporta la salida de `nmcli` de un equipo con Wi-Fi.
5. iperf3 en Linux.
6. Empaquetado `.deb` y sus pruebas.
7. Documentación: instalación, compilación, manual, limitaciones, privacidad y arquitectura.
8. Validación en Linux real (L1–L5) y publicación de 1.1.0.

### Avance

Equipo de trabajo: Ubuntu 24.04.5 LTS, x64, Node 24.13.0, con Wi-Fi (`wlp2s0`) y sin Ethernet. El sandbox de Chromium funciona en desarrollo sin `--no-sandbox`: el renderer corre con seccomp y en su propio espacio de nombres de usuario, verificado en `/proc`.

| Paso | Estado | Notas |
| --- | --- | --- |
| 1 | Hecho (2026-11-27) | Fallas iniciales: faltaba `npm ci`; la prueba de timeout de `safe-exec` fallaba por carga de CPU (se amplió el margen); `app-protocol` aceptaba `\` en Linux como carácter de nombre (no salía de la raíz, pero ahora se rechaza en todas las plataformas). |
| 2 | Hecho (2026-11-27) | `linuxSystemTools()` y `systemTools()` en `safe-exec`, con `LC_ALL=C`. Textos por plataforma en `src/renderer/js/lib/platform.js` (main y renderer); el renderer recibe la plataforma por `app:getInfo`. En Linux se usa "el sistema". |
| 3 | Hecho (2026-11-27) | `ping-linux.js` y `traceroute-linux.js`, con muestras reales (ver `tests/fixtures/diagnostics/README.md`); integración real contra 127.0.0.1. Tiempos menores a 1 ms con dos cifras significativas en la interfaz. |
| 4 | Hecho (2026-11-27) | `src/services/network-info/linux.js`. Muestra real anonimizada; integración real contrastada con `os.networkInterfaces()`, `/sys/class/net` y `/proc/net/route`. La autoverificación de Electron pasa completa en Linux. Falta una muestra real con Ethernet (L3). |
| 5 | Hecho (2026-11-27) | iperf3 del sistema o elegido por el usuario; prueba real con `/usr/bin/iperf3` (3.16) contra loopback. Falta la prueba entre dos equipos (L2). |
| 6 | Hecho (2026-11-27) | `npm run dist:linux` genera `out/v-raptor_<versión>_amd64.deb` (~100 MB). Ícono: `src/img/V-RAPTOR.png` (ya es de 512×512). `Depends` agrega `iproute2`, `iputils-ping` y `traceroute`; `iperf3` y `network-manager` van en `Suggests` (no en `Recommends`, para que apt no instale NetworkManager en equipos que gestionan la red de otra forma). electron-builder instala `chrome-sandbox` con 0755 si el kernel permite espacios de nombres de usuario (4755 si no) y un perfil de AppArmor cuya única regla es `userns` (Ubuntu 24.04): el sandbox sigue activo. `npm run test:package` verifica la app desempaquetada (fuses, ASAR, prueba de humo, `ELECTRON_RUN_AS_NODE`) y el `.deb` (metadatos, contenido, permisos, postinst, perfil y fuses). L4 parcial (2026-11-27, Ubuntu 24.04.5): instalación y desinstalación con apt correctas; con la app abierta desde el menú, el renderer corre con seccomp (2) y en su propio espacio de nombres de usuario, sin `--no-sandbox`; `chrome-sandbox` queda en 0755 y el perfil `/etc/apparmor.d/v-raptor` se aplica al proceso. Falta la actualización: se probará instalando 1.1.0 sobre 1.0.0 (paso 8). |
| 7 | Hecho (2026-11-27) | Actualizados README, instalación (sección Linux), compilación, manual, limitaciones, privacidad, arquitectura, metodología, dependencias, base de datos, auditoría de seguridad (§6 Linux), pruebas (L1–L5), validación (§6 Linux) y registro de cambios (sección sin publicar). CLAUDE.md: comandos de Linux. |
| 8 | Hecho para Linux (2026-11-27) | L1, L3 (Wi-Fi) y L5 aprobadas por el usuario; L4 aprobada, incluida la actualización de 1.0.0 a 1.1.0 con el historial conservado; L2 no realizada (sin segundo equipo en red). El usuario decidió publicar con L2 y Ethernet pendientes. El instalador de Windows 1.1.0 queda pendiente de las pruebas en Windows. Detalle en [validacion.md](validacion.md#6-linux-fase-11). |

## 10. Preparación del equipo Linux

En Ubuntu o Debian:

```bash
# Herramientas de red que usa V-RAPTOR (nmcli viene con NetworkManager, ya instalado en Ubuntu de escritorio)
sudo apt update
sudo apt install -y git curl iproute2 iputils-ping traceroute iperf3

# Node 24 (mismo major que en Windows): con nvm, sin tocar el Node del sistema
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 24

# Proyecto (en el disco de Linux, no en la partición NTFS de Windows)
git clone https://github.com/wjunes/V-RAPTOR.git ~/V-RAPTOR
cd ~/V-RAPTOR
npm ci
npm test
```

La partición NTFS de Windows no conserva permisos ni enlaces de Linux y es más lenta: por eso el clon va en `~/`.
