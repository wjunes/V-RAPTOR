# Muestras de escaneo Wi-Fi (fase 14)

| Archivo | Origen |
| --- | --- |
| `win-wlanapi-es.json` | **Real**: salida de `src/platform/win32/wifi-scan.ps1` (fuente `wlanapi`, escaneo nuevo) en Windows 11 26H2 en español, placa Realtek 8822CE, 2026-12-11. 14 BSSID en 2,4 y 5 GHz, 3 de ellos ocultos. |
| `netsh-networks-es.txt` | **Real**: `netsh wlan show networks mode=bssid` en el mismo equipo, después del escaneo anterior. Muestra una sola red: netsh lista lo que Windows tiene guardado, no escanea. |

**Anonimización** (las redes vecinas son datos de terceros):

- **SSID:** las redes propias pasan a «RedEjemplo» y «RedEjemplo-5G», y las vecinas a «Vecina-N». Se conserva el `&` de una de ellas para probar caracteres especiales. Las redes ocultas quedan ocultas.
- **BSSID:** pasan a `02:00:00:00:00:NN`, en el orden en que aparecen. La MAC de la placa pasa a `02:00:5e:00:00:01` y el GUID de la interfaz a `00000000-0000-4000-8000-000000000001`.
- **Elementos de información:**
  - el contenido del IE de SSID (0) se reemplaza por el SSID anonimizado;
  - se eliminan el Mesh ID (114) y todos los elementos de fabricante (221), salvo WPA (`00-50-F2` tipo 1) y WMM (`00-50-F2` tipo 2), porque WPS y otros pueden traer nombres, modelos o números de serie;
  - el resto de los IE (canal, HT, VHT, HE, RSN, carga del BSS, país, etc.) son los reales.
- **Valores del escaneo:** RSSI, calidad, frecuencia, tipo de PHY y capacidades son los reales.

Las muestras se generaron con un script que no se versiona; reemplaza en los textos de `netsh` las mismas cadenas de la tabla anterior.

**Pendiente:** salida real de `nmcli … device wifi list` con todas las redes en Ubuntu 24.04. Se captura al terminar la fase en Windows, desde el propio Ubuntu (pasos en `docs/fase-14-wifi-informe-especificacion.md` §11). Hasta tenerla, `tests/unit/wifi-capture.test.js` usa una muestra **sintética**, rotulada así.
