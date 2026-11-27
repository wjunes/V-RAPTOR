# Muestras de información de red

Las muestras de Windows (`win-*.json`, `netsh-*.txt`) se describen en las pruebas que las usan (`tests/unit/network-parse.test.js`).

## Linux (fase 11)

| Archivo | Origen |
| --- | --- |
| `linux-wifi-nm.json` | **Real**: resultado de `collectLinuxRaw()` en Ubuntu 24.04.5 (NetworkManager 1.46, systemd-resolved), Wi-Fi a 5 GHz, sin Ethernet. Anonimizado: SSID y nombre de la conexión (`red-ejemplo-5G`), MAC (`02:00:00:00:00:01`), BSSID (`02:00:00:00:AA:01`), IPv6 de vínculo local y UUID de NetworkManager. De la lista Wi-Fi solo se conserva el punto de acceso en uso. Las IPv4 privadas son las reales. |

Otros casos de `tests/unit/network-linux.test.js` se arman en la propia prueba:

- **Derivados de la muestra real**, quitando las salidas de `nmcli` o `resolvectl` (lo mismo que se obtiene si esas herramientas no están instaladas).
- **Sintético** (rotulado así en la prueba): Ethernet activa, Wi-Fi desconectada, bridge virtual e interfaz deshabilitada. Este equipo no tiene Ethernet; se reemplazará por una muestra real en la aceptación L3.
