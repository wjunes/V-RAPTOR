# Instalación y configuración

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
V-RAPTOR-Setup-1.0.0-rc.1.exe /S
V-RAPTOR-Setup-1.0.0-rc.1.exe /S /D=C:\Herramientas\V-RAPTOR
```

`/D` debe ir al final y sin comillas.

## Desinstalar

Desde *Configuración de Windows → Aplicaciones → V-RAPTOR → Desinstalar*, o de forma desatendida:

```bat
"%LOCALAPPDATA%\Programs\V-RAPTOR\Uninstall V-RAPTOR.exe" /S
```

La desinstalación **conserva sus datos** (historial y configuración). Para borrarlos, elimine la carpeta `%APPDATA%\V-RAPTOR`.

## Actualizar

Instale la nueva versión sobre la anterior; los datos se conservan. Si la base de datos necesita cambios, se migra sola al abrir la app.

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
| LAN, modo servidor | **Entrada** en el puerto elegido. Windows pide permiso la primera vez. |
| Diagnóstico | ICMP (ping y traceroute) y TCP/HTTP hacia el destino indicado |

En redes con proxy obligatorio, la prueba de Internet puede no funcionar: el cliente se conecta directamente a M-Lab.
