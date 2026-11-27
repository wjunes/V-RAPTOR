# Instalación y configuración

- [Windows](#requisitos)
- [Linux](#linux) (desde 1.1.0, en desarrollo)

## Requisitos

| Requisito | Detalle |
| --- | --- |
| Sistema | Windows 10 u 11 de 64 bits |
| Permisos | Usuario estándar. **No requiere administrador.** |
| Espacio | ~360 MB (Electron y Chromium; la aplicación en sí ocupa ~2 MB) |
| Componentes de Windows | Windows PowerShell 5.1, `ping`, `tracert` y `netsh` (incluidos en Windows) |
| Opcional | `iperf3.exe` 3.x para la medición LAN (no se incluye) |
| Red | Acceso a Internet para la prueba de Internet (M-Lab, puerto 443) |

## Instalar

1. Ejecute `V-RAPTOR-Setup-<versión>.exe`.
2. **Aviso de SmartScreen.** Mientras la versión no esté firmada digitalmente, Windows puede mostrar "Windows protegió su PC". Si el instalador viene de una fuente oficial, elija *Más información → Ejecutar de todas formas*.
3. Acepte la licencia (MIT), elija la carpeta (por defecto `%LOCALAPPDATA%\Programs\V-RAPTOR`) y finalice.

Se crean accesos directos en el menú Inicio y en el escritorio.

**Instalación desatendida** (por ejemplo, para distribuirla en una organización):

```bat
V-RAPTOR-Setup-1.0.0.exe /S
V-RAPTOR-Setup-1.0.0.exe /S /D=C:\Herramientas\V-RAPTOR
```

`/D` debe ir al final y sin comillas.

## Desinstalar

Desde *Configuración de Windows → Aplicaciones → V-RAPTOR → Desinstalar*, o de forma desatendida:

```bat
"%LOCALAPPDATA%\Programs\V-RAPTOR\Uninstall V-RAPTOR.exe" /S
```

La desinstalación **conserva sus datos** (historial y configuración). Para borrarlos, elimine la carpeta `%APPDATA%\V-RAPTOR`.

## Actualizar

Instale la nueva versión sobre la anterior (en Linux, con `sudo apt install` del nuevo `.deb`); los datos se conservan. Si la base de datos necesita cambios, se migra sola al abrir la app.

V-RAPTOR **no se actualiza solo**. No hay actualizaciones automáticas mientras no exista un mecanismo de distribución firmado y verificado (especificación §13).

## Configuración y datos

| Elemento | Ubicación | Notas |
| --- | --- | --- |
| Programa | `%LOCALAPPDATA%\Programs\V-RAPTOR` (o la carpeta elegida) | Incluye `LICENSE.txt` y `THIRD-PARTY-NOTICES.txt` |
| Configuración | `%APPDATA%\V-RAPTOR\settings.json` | Se edita desde la app. Si el archivo se daña, se respalda como `.corrupt` y se usan los valores por defecto. |
| Historial | `%APPDATA%\V-RAPTOR\v-raptor.db` | SQLite. Esquema en [base-de-datos.md](base-de-datos.md). |
| Registro técnico | `%APPDATA%\V-RAPTOR\logs\v-raptor.log` | Rota al superar 1 MiB |

Claves de `settings.json`: `theme` (`system`, `light`, `dark`), `contractedDownloadMbps` y `contractedUploadMbps` (número o `null`), `mlabConsentAt` (fecha de aceptación o `null`) e `iperf3Path` (ruta o `null`). Las dos últimas solo las modifica la aplicación.

## Firewall y red

| Función | Tráfico |
| --- | --- |
| Prueba de Internet | Salida HTTPS/WSS (443) hacia `locate.measurementlab.net` y servidores `*.measurement-lab.org` |
| Comprobación de conectividad | TCP 443 hacia 1.1.1.1 y 8.8.8.8; DNS y HTTP hacia `www.msftconnecttest.com` |
| LAN, modo cliente | Salida TCP/UDP hacia el puerto elegido (5201 por defecto) del otro equipo |
| LAN, modo servidor | **Entrada** en el puerto elegido. Windows pide permiso la primera vez; en Linux, si hay un firewall activo (p. ej. ufw), se debe permitir el puerto. |
| Diagnóstico | ICMP (ping y traceroute) y TCP/HTTP hacia el destino indicado |

En redes con proxy obligatorio, la prueba de Internet puede no funcionar: el cliente se conecta directamente a M-Lab.

## Linux

Desde la versión 1.1.0 (en desarrollo, fase 11). Paquete `.deb` para x64.

### Requisitos

| Requisito | Detalle |
| --- | --- |
| Sistema | **Verificado:** Ubuntu 24.04 LTS x64. **Objetivo, sin probar todavía:** Ubuntu 22.04 LTS y Debian 12. |
| Permisos | `sudo` solo para instalar o desinstalar. La aplicación se usa como usuario normal: ping usa sockets ICMP sin privilegios y traceroute, sondas UDP. |
| Espacio | ~280 MB instalada |
| Paquetes (se instalan como dependencias) | `iproute2` (`ip`), `iputils-ping` (`ping`), `traceroute` y las bibliotecas que necesita Electron |
| Recomendados, no obligatorios | `network-manager` (`nmcli`): datos Wi-Fi, nombre de la red, velocidad Wi-Fi y conectividad según el sistema. `systemd-resolved` (`resolvectl`): servidores DNS por interfaz. Ambos vienen en Ubuntu de escritorio. |
| Opcional | `iperf3` 3.x para la medición LAN: `sudo apt install iperf3` |

El paquete sugiere `iperf3` y `network-manager`, pero no los instala: en equipos que gestionan la red de otra forma, instalar NetworkManager podría cambiar su configuración.

Al instalar `iperf3`, Ubuntu pregunta si se inicia su servicio en segundo plano. V-RAPTOR no lo necesita. Si está activo, ocupa el puerto 5201 y el modo servidor de V-RAPTOR debe usar otro puerto.

### Instalar

```bash
sudo apt install ./v-raptor_1.1.0_amd64.deb
```

Se instala en `/opt/V-RAPTOR`, con el comando `v-raptor` y una entrada en el menú de aplicaciones (categoría `Network` del estándar freedesktop).

**Sandbox:** la instalación deja `chrome-sandbox` con los permisos que exige el sandbox de Chromium y, en Ubuntu 24.04, un perfil de AppArmor (`/etc/apparmor.d/v-raptor`) cuya única regla permite los espacios de nombres de usuario que usa ese sandbox. El aislamiento de procesos sigue activo; V-RAPTOR nunca se ejecuta con `--no-sandbox`.

### Desinstalar

```bash
sudo apt remove v-raptor     # conserva los datos del usuario
sudo apt purge v-raptor      # además borra el registro del paquete en dpkg
```

Ninguna de las dos borra los datos del usuario. Para borrarlos: `rm -r ~/.config/V-RAPTOR`.

### Configuración y datos

| Elemento | Ubicación |
| --- | --- |
| Programa | `/opt/V-RAPTOR` (incluye `LICENSE.txt` y `THIRD-PARTY-NOTICES.txt`) |
| Configuración | `~/.config/V-RAPTOR/settings.json` |
| Historial | `~/.config/V-RAPTOR/v-raptor.db` |
| Registro técnico | `~/.config/V-RAPTOR/logs/v-raptor.log` |

Las claves de `settings.json` son las mismas que en Windows. En Linux, `iperf3Path` es una ruta absoluta (p. ej. `/usr/local/bin/iperf3`); con `null` se usa `/usr/bin/iperf3`, si está instalado.
