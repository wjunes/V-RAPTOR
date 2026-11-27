# Registro de dependencias

| Paquete | Versión | Tipo | Licencia | Motivo | Alternativa nativa evaluada | Incorporado |
| --- | --- | --- | --- | --- | --- | --- |
| `electron` | 45.5.0 (exacta) | dev | MIT | Runtime de la aplicación | — | Fase 2 |
| `chart.js` | 4.6.2 (exacta) | dev (se copia a `src/renderer/vendor`) | MIT | Gráficos de throughput y de evolución | Canvas/SVG a mano: más código y más errores de escalas | Fase 5; pasó a dev en la Fase 9 |
| `ws` | 8.23.0 (exacta) | runtime (proceso de medición) | MIT | Cliente WebSocket del protocolo ndt7 | `WebSocket` nativo de Node. Descartado: ver abajo | Fase 5 (aprobado por el usuario) |
| `electron-builder` | 26.18.0 (exacta) | dev | MIT | Empaquetado, fuses de seguridad y, en la Fase 10, el instalador | Electron Forge (decisión D6) | Fase 9 |

## Por qué `ws` y no el `WebSocket` nativo

El `WebSocket` nativo (undici) que trae Electron 45.5.0 (Node 24.22.3, undici 7.30.2) deja de entregar los mensajes entrantes mientras hay envío sostenido.

- **Efecto:** en la subida ndt7 el cliente recibió 1 medición del servidor en lugar de ~45, y el upload informado fue de 3,4 Mbps en lugar de ~35.
- **Comprobación:**
  - Con undici 7.29.1 (Node 24.21.0) no ocurre.
  - Achicar el búfer de envío hace que los mensajes lleguen, pero con segundos de retraso y midiendo un tercio de la velocidad.
  - Con `ws` 8.23.0, en las mismas condiciones, llegan ~45 mediciones regulares.
- **Configuración usada:** sin `permessage-deflate` y con `maxPayload` de 32 MiB (el protocolo exige ≥ 16 MiB). Los módulos nativos opcionales (`bufferutil`, `utf-8-validate`) no se instalan.

## Cómo llega Chart.js a la interfaz

La interfaz solo puede cargar archivos de `app://`. `scripts/vendor.js` (en `postinstall`) copia `chart.umd.min.js` y su licencia a `src/renderer/vendor/chart/`, carpeta que no se versiona. Se carga a demanda solo en la vista Internet.

## Módulos integrados utilizados (sin dependencia externa)

| Módulo | Uso |
| --- | --- |
| `node:sqlite` | Persistencia local. Reemplaza a `better-sqlite3` (decisión D5, verificado en Electron 45.5.0) |
| `node:test` | Pruebas unitarias e integración |
| `node:child_process` | Solo desde `src/platform/safe-exec.js` |
| `fetch` (Node) | Locate API de M-Lab |
| `utilityProcess` (Electron) | Proceso aislado para la medición de Internet |

## Herramientas del sistema operativo utilizadas

Incluidas en Windows 10/11. Se ejecutan solo mediante `safe-exec`, por ruta absoluta en `%SystemRoot%\System32`.

| Herramienta | Uso | Desde |
| --- | --- | --- |
| `WindowsPowerShell\v1.0\powershell.exe` (5.1) | Script de solo lectura de información de red (CIM) | Fase 4 |
| `netsh.exe` (invocado dentro del script) | `wlan show interfaces` para datos Wi-Fi | Fase 4 |

### Linux (Fase 11)

Se ejecutan solo mediante `safe-exec`, por la primera de una lista de rutas absolutas fijas que exista (sin `PATH`), con `LC_ALL=C`. Ninguna requiere privilegios.

| Herramienta | Rutas candidatas | Paquete Debian/Ubuntu | Uso | En el `.deb` |
| --- | --- | --- | --- | --- |
| `ip` | `/usr/sbin/ip`, `/usr/bin/ip`, `/sbin/ip` | `iproute2` | Adaptadores, direcciones y rutas (`-j`, JSON) | `Depends` |
| `ping` | `/usr/bin/ping`, `/bin/ping` | `iputils-ping` | Ping (sockets ICMP sin privilegios) | `Depends` |
| `traceroute` | `/usr/bin/traceroute`, `/usr/sbin/traceroute` | `traceroute` | Traceroute (sondas UDP) | `Depends` |
| `nmcli` | `/usr/bin/nmcli` | `network-manager` | Wi-Fi, descripción, nombre de red, velocidad Wi-Fi, conectividad | `Suggests` (opcional) |
| `resolvectl` | `/usr/bin/resolvectl` | `systemd-resolved` | DNS por interfaz | — (opcional; sin él se usa NetworkManager o `/etc/resolv.conf`) |

Además se leen con Node, sin procesos: `/sys/class/net/<if>/{wireless,uevent,speed}` y `/etc/resolv.conf`.

## Herramientas provistas por el usuario

| Herramienta | Uso | Notas |
| --- | --- | --- |
| `iperf3.exe` (3.x, BSD-3) | Medición LAN | No se incluye con V-RAPTOR (D4). Se elige con el diálogo nativo y se verifica con `--version`. ESnet no publica binarios para Windows. |
| `iperf3` (Linux) | Medición LAN | Paquete `iperf3` de la distribución (`Suggests` del `.deb`): se usa `/usr/bin/iperf3` si el usuario no eligió otro ejecutable. También se verifica con `--version`. |

## Herramientas de desarrollo (no se distribuyen)

| Herramienta | Uso |
| --- | --- |
| Docker + `alpine:3` con el paquete `iperf3` | Generar las salidas reales de iperf3 usadas como fixtures (`tests/fixtures/iperf3/`) |
| `fpm` y `7zip` (los descarga electron-builder al generar el `.deb`) | Armar el paquete de Linux. No son dependencias del proyecto ni se distribuyen. |
| `dpkg-deb` | Verificar el `.deb` en `npm run test:package` |

## Servicios externos

| Servicio | Uso | Condiciones |
| --- | --- | --- |
| M-Lab Locate API v2 y servidores ndt7 | Prueba de Internet | [Política de uso aceptable](https://www.measurementlab.net/aup/) y [privacidad](https://www.measurementlab.net/privacy/). Los resultados son públicos e incluyen la IP. Máximo 40 pruebas por usuario por día. Las integraciones comerciales deben contribuir a la plataforma; V-RAPTOR es de uso personal y no se distribuye (ver [compilacion.md](compilacion.md#ámbito-de-uso-y-requisitos-decisión-del-2026-11-26)). |

## Auditoría de dependencias

- **Producción** (`npm audit --omit=dev`): 0 vulnerabilidades.
- **Desarrollo:** 6 avisos de severidad moderada (2026-11-27; eran 9 en la fase 9, por la misma causa) por `minimatch` dentro de `electron-builder`. Es un riesgo aceptado, porque no se distribuye y solo procesa nuestra propia configuración (detalle en [auditoria-seguridad.md](auditoria-seguridad.md)).
- **Scripts de instalación:** npm 12 no ejecuta los de las dependencias. El script omitido de `electron-winstaller` corresponde a Squirrel, que no se usa.
