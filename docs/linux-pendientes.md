# Pendientes en Linux (fases 11 a 15)

> Estado al 2026-12-16, con la versión 1.7.0 cerrada en Windows. Linux validado hasta 1.1.0 (fase 11, Ubuntu 24.04.5 LTS). Este documento reúne en un solo lugar lo que falta hacer en Linux. El detalle de cada paso sigue en la especificación de cada fase, que manda si hay diferencias.

**Cómo se trabaja:** directamente en el equipo Ubuntu 24.04, con Claude Code ahí (decisión L-D3 de la fase 11 y del 2026-12-12 en la fase 14). Valen las mismas reglas de [CLAUDE.md](../CLAUDE.md):

- **datos:** nada inventado ni simulado; las muestras reales se anonimizan antes de agregarlas;
- **dependencias:** ninguna nueva sin aprobación;
- **seguridad y procesos:** seguridad de Electron sin cambios; procesos externos solo por `safe-exec`;
- **validación y commits:** cada paso se valida antes de dar algo por terminado, y el commit lo autoriza el usuario.

## 0. Preparación

Si el equipo ya tiene el clon de la fase 11:

```bash
cd ~/V-RAPTOR
git pull
npm ci
npm test
```

Si no, seguir la §10 de [fase-11-linux-especificacion.md](fase-11-linux-especificacion.md#10-preparación-del-equipo-linux): paquetes `iproute2`, `iputils-ping`, `traceroute`, `iperf3`, Node 24 con nvm y el clon en `~/V-RAPTOR` (no en la partición NTFS).

**Resultado esperado de `npm test`:**

- las pruebas exclusivas de Windows se omiten y las exclusivas de Linux corren;
- en Windows, 1.7.0 dio 719 pruebas (714 pasan, 5 omitidas) y las 2 de Electron;
- anotar las diferencias: una falla que solo aparece en Linux es lo primero que hay que resolver.

**Llavero:** las credenciales SNMP y de API solo se guardan con un llavero real (GNOME Keyring o KWallet), nunca en modo `basic_text`. En Ubuntu de escritorio el llavero está; verificarlo antes de los pasos de SNMP y API.

## 1. Orden sugerido

| # | Qué | Fase | Detalle |
| --- | --- | --- | --- |
| 1 | Pruebas automáticas, autoverificación y paquete con 1.7.0 | todas | §0 y §8 de este documento |
| 2 | Relevamiento de topología en una red real | 12 (1.2.0) | §2 |
| 3 | SNMP con el agente de prueba local y `safeStorage` con y sin llavero | 12, bloque 11 (1.3.0) | §3 |
| 4 | Monitoreo: programación, verificación de red, batería y notificación | 13 (1.4.0) | §4 |
| 5 | Wi-Fi con `nmcli` real e informe para el cliente | 14 (1.5.0) | §5 |
| 6 | Network Intelligence: SNMP por fabricante y API | 15 (1.6.0 y 1.7.0) | §6 |
| 7 | Pendientes de la fase 11: LAN entre dos equipos y Ethernet física | 11 (1.1.0) | §7 |
| 8 | `.deb` 1.7.0, instalación y actualización | todas | §8 |

## 2. Relevamiento (fase 12, 1.2.0)

Detalle completo: §11 de [fase-12-topologia-especificacion.md](fase-12-topologia-especificacion.md#11-pendientes-en-linux). El código de Linux está escrito y probado con una muestra de WSL, pero no se ejecutó en un Linux real.

1. **Muestra real de la tabla de vecinos:**
   - en una red física, `ip -j neigh show > /tmp/linux-neighbors.json`;
   - anonimizarla con el criterio del README de `tests/fixtures/topology/`;
   - agregarla con su prueba en `tests/unit/topology-discovery.test.js`;
   - prestar atención a las entradas con varios indicadores, `NOARP` o `PERMANENT`, y a los vecinos IPv6.
2. **Pruebas:**
   - `node --test tests/integration/topology.test.js` compara la tabla de vecinos con `/proc/net/arp` y hace un ping real con iputils;
   - `npm run test:electron`;
   - `npm run package:linux && npm run test:package`.
   - Abrir el PDF del plan y el PNG del mapa que genera la autoverificación, y comprobar que salen completos.
3. **De punta a punta en la red propia:**
   - relevar la subred de la interfaz activa;
   - comparar las MAC con `ip neigh`;
   - cancelar a mitad;
   - revisar Segmentación, la verificación de aislamiento, el Planificador y el plan (PDF, Markdown y JSON, con y sin anonimizar);
   - hacer un relevamiento solo con ping;
   - comprobar que los nombres salen del DNS y no de `/etc/hosts`;
   - comprobar que no hay interfaces virtuales (Docker, `virbr0`) como segmentos;
   - anotar el tiempo de una /24.
4. Al terminar, cambiar el bloque 3 de la §9 de esa especificación a «Hecho en Windows y Linux».

## 3. SNMP (fase 12, bloque 11, 1.3.0)

Detalle: [fase-12-bloque-11-snmp-especificacion.md](fase-12-bloque-11-snmp-especificacion.md), §9 y riesgo 4 de la §11.

1. `npm test` corre la integración con el agente SNMP local (v2c y v3 `authPriv`). La autoverificación de Electron repite la corrida con el motor criptográfico de Electron y guarda la credencial con `safeStorage` real.
2. **Con llavero:**
   - crear una credencial SNMPv3 desde el panel;
   - consultar 127.0.0.1 con el agente de prueba;
   - verificar que el secreto no aparece en la interfaz, la base ni los registros.
3. **Sin llavero** (por ejemplo, una sesión sin GNOME Keyring desbloqueado, o con `--password-store=basic`):
   - la app explica el motivo y no deja crear la credencial (S-D4);
   - no tiene que guardarse nada en claro.
4. Anotar en `docs/validacion.md` §8 que SNMP se validó en Linux con el agente local. La aceptación con un equipo real (S-D8) sigue pendiente en las dos plataformas.

## 4. Monitoreo (fase 13, 1.4.0)

Detalle de la aceptación: [validacion.md §9](validacion.md#9-monitoreo-de-la-red-fase-13). En Linux, además:

1. **Comparación y línea base:**
   - dos relevamientos con un cambio provocado (un equipo que se apaga o uno nuevo);
   - revisar la pestaña Cambios, la línea base y la tarjeta del Panel.
2. **Relevamiento programado:**
   - crearlo con un intervalo corto;
   - comprobar que corre con la app abierta;
   - comprobar que se omite en otra red: la verificación usa la MAC del gateway en la tabla de vecinos, con `ip neigh`.
3. **Batería:** la omisión con el equipo a batería usa `powerMonitor.isOnBatteryPower()` de Electron. En una notebook, probar enchufada y a batería. En un equipo de escritorio, anotar que no aplica.
4. **Notificación del sistema:**
   - con cambios detectados, tiene que aparecer en el centro de notificaciones de GNOME, solo con la cantidad y el nombre de la red;
   - comprobar que se desactiva en Configuración.

## 5. Wi-Fi e informe para el cliente (fase 14, 1.5.0)

Detalle completo: §11 de [fase-14-wifi-informe-especificacion.md](fase-14-wifi-informe-especificacion.md#11-trabajo-en-linux-ubuntu-2404-después-de-cerrar-windows).

1. **Salida real de nmcli,** con la radio encendida:
   - `nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,BANDWIDTH,SIGNAL,SECURITY,DEVICE device wifi list --rescan yes` (y `--rescan no`), y `nmcli --version`;
   - anotar si existe la columna `BANDWIDTH` y si `--rescan yes` funciona sin privilegios.
2. **Muestra anonimizada:**
   - guardarla en `tests/fixtures/wifi/nmcli-ubuntu-24.04.txt`, con las reglas del README de esa carpeta (SSID propios → «RedEjemplo», vecinos → «Vecina-N», BSSID → `02:00:00:00:00:NN` con `\:`);
   - agregar su prueba en `tests/unit/wifi-capture.test.js`;
   - corregir `parseNmcliScan` o `nmcliSecurity` si la salida real difiere;
   - la muestra `NMCLI_SAMPLE` sigue rotulada «SINTÉTICO».
3. **Escaneo real:**
   - `VRAPTOR_WIFI_REAL=1 npm test` y un escaneo desde la vista Wi-Fi;
   - la fuente tiene que ser `nmcli` y la señal tiene que estar solo en %, sin clasificar la cobertura;
   - el canal y la banda tienen que coincidir con el punto de acceso propio.
4. **Reglas Wi-Fi** con la seguridad que informa nmcli (TKIP no se detecta).
5. **Informe para el cliente en Linux:** vista previa, PDF, Markdown y JSON, con y sin anonimizar.

## 6. Network Intelligence (fase 15, 1.6.0 y 1.7.0)

Detalle: [fase-15-network-intelligence-especificacion.md](fase-15-network-intelligence-especificacion.md) §17 y [validacion.md §11](validacion.md#11-network-intelligence-multi-vendor-fase-15). Sin equipos reales: en Linux se valida lo mismo que en Windows, con las muestras sintéticas, el agente SNMP local y el servidor HTTPS local de prueba.

1. **SNMP por fabricante** (1.6.0):
   - las pruebas de adaptadores, identificación, capacidades, correlación y discrepancias corren en `npm test`;
   - revisar en la app, con el agente local: Ver lo leído, el inventario con fabricante y modelo, el mapa con la evidencia de los enlaces, las discrepancias en Seguridad y el umbral de antigüedad en Configuración.
2. **API** (1.7.0):
   - la autoverificación de Electron consulta el servidor HTTPS local con las muestras de FortiOS;
   - en Linux, verificar que la huella del certificado se lee con solo el saludo TLS y que la credencial de API se guarda con el llavero (y no sin él, como en §3);
   - revisar el panel «API de los equipos», las tablas de zonas y políticas, el aislamiento de invitados en Seguridad y las exportaciones nuevas (`fw-zones`, `fw-policies`, `guest-isolation`), con y sin anonimizar;
   - en las anonimizadas, buscar los nombres de zonas y políticas en el texto: no tienen que aparecer.
3. **Verificación de aislamiento:** en Linux, el origen tiene que guardar los servidores DNS de este equipo (F-D6). Compararlos con `resolvectl status`: con systemd-resolved, el DNS del sistema puede ser `127.0.0.53`. Anotar qué se registra y si hace falta leer el DNS real de la interfaz.
4. La aceptación con equipos reales (SRX345, FortiGate, TP-Link) sigue pendiente en las dos plataformas; cuando se haga, puede ser desde Linux.

## 7. Pendientes de la fase 11 (1.1.0)

Detalle: [validacion.md §6](validacion.md#6-linux-fase-11).

- **L2,** LAN con iperf3 real entre dos equipos: necesita un segundo equipo en la red (Windows o Linux) con `iperf3 -s`. Probar como cliente y como servidor, con TCP y UDP.
- **L3 con Ethernet física:** la información de red de un adaptador cableado (velocidad de enlace, dúplex, gateway, DNS), contrastada con `ip -j addr`, `/sys/class/net/<interfaz>/speed` y `resolvectl`. Necesita un equipo con Ethernet o un adaptador USB.
- Ubuntu 22.04 y Debian 12 siguen sin probar (objetivo L-D1).

## 8. Paquete 1.7.0

1. `npm run dist:linux` genera `out/v-raptor_1.7.0_amd64.deb`; `npm run test:package` verifica la app desempaquetada y el `.deb`.
2. **Actualización** desde la versión instalada (1.1.0 o la que haya) con `sudo apt install ./out/v-raptor_1.7.0_amd64.deb`:
   - la app muestra 1.7.0;
   - el historial y las redes se conservan, con las migraciones de la base hasta la v10;
   - `chrome-sandbox` queda con 0755 y el perfil de AppArmor sigue aplicado;
   - el renderer corre con `Seccomp: 2`.
3. Desinstalar y volver a instalar, como en L4.

## 9. Al terminar

- Registrar los resultados en `docs/validacion.md`: una sección «Linux, 1.2.0 a 1.7.0», o una fila de Linux en la sección de cada fase.
- Quitar los «pendiente» de Linux de cada especificación, de `tests/fixtures/wifi/README.md`, de este documento y de `CLAUDE.md`.
- Actualizar README, limitaciones y CHANGELOG si cambia algo para Linux. Por ejemplo, una versión de corrección si aparece un error.
- Pedir al usuario la validación y la autorización del commit.
