# Fase 14: análisis Wi-Fi e informe para el cliente (especificación)

> Estado: **aprobada** por el usuario (2026-12-11), decisiones W-D1 a W-D4 y R-D1 a R-D3 con las recomendaciones de §8; bloques 14.1 a 14.6 hechos y **versión 1.5.0** (2026-12-12) en Windows; revisión visual, aceptación en la red del usuario (§10) y Linux (§11) pendientes · Versión objetivo: **1.5.0** · Base: 1.4.0 (`232f1ac`) · Sigue a [la fase 13](fase-13-monitoreo-especificacion.md)

## 1. Objetivo

1. **Análisis Wi-Fi:** escanear las redes inalámbricas que ve este equipo (propias y vecinas), con su canal, banda, intensidad de señal y seguridad. Medir la cobertura en varios puntos del lugar, detectar superposición de canales y configuraciones inseguras, y sugerir canales con fundamento.
2. **Informe para el cliente:** un documento consolidado por red (estado, inventario, seguridad, cambios, Wi-Fi, rendimiento, propuesta y conclusiones del técnico), listo para entregar en PDF.

Siguen vigentes las reglas de siempre:

- V-RAPTOR **no modifica ningún equipo**: no cambia canales ni configura puntos de acceso, solo sugiere;
- releva solo redes autorizadas;
- toda conclusión lleva su evidencia y su certeza;
- un dato que no se midió se informa como no medido.

## 2. Lo que ya existe (auditoría de 1.4.0)

- **Windows:** `src/platform/win32/network-info.ps1` ejecuta `netsh wlan show interfaces` y `parseNetshWlan` lo interpreta sin depender del idioma. Solo describe **la conexión actual**: SSID, BSSID, señal en %, RSSI en dBm, tipo de radio y banda.
- **Linux:** `src/services/network-info/linux.js` ejecuta `nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE device wifi list --rescan no` y ya recibe **todas** las redes visibles, pero solo usa la que está en uso.
- **Informes:** cada tipo de prueba tiene su exportación (CSV, JSON, PDF) y la topología tiene sus documentos (arquitectura, plan), sus tablas y su comparación (CSV, JSON, PDF, Markdown). Los PDF se generan con `printToPDF` (`src/main/report-window.js`).
- **Lo que no existe:**
  - escaneo de redes vecinas;
  - historial de mediciones Wi-Fi;
  - un documento que junte todo lo de una red.
- **Relación entre pruebas y redes:** las pruebas de Internet, LAN y diagnóstico **no están asociadas** a una red de la topología. Solo guardan la interfaz.

### 2.1 Lo que entrega Windows (verificado el 2026-12-11 en este equipo, Windows 11 26H2)

`netsh wlan show networks mode=bssid` devuelve, por cada BSSID:

- SSID, autenticación y cifrado;
- señal en **%**, tipo de radio, banda y canal;
- cuando el punto de acceso la anuncia, la carga del BSS: estaciones conectadas y uso del canal.

**Limitaciones de netsh:**

- No hace un escaneo: muestra **el último que hizo Windows**. En la prueba vio una sola red.
- No da RSSI en dBm de las redes vecinas ni el **ancho de canal** (20, 40, 80 o 160 MHz).
- Las etiquetas vienen en el idioma de Windows («Señal», «Canal», «Banda»).

La API nativa de Wi-Fi de Windows (`wlanapi.dll`) resuelve esas tres limitaciones:

- `WlanScan` pide un escaneo nuevo;
- `WlanGetNetworkBssList` entrega el RSSI en dBm, la frecuencia y los elementos de información (IE) de cada BSSID, sin textos traducidos.

Desde PowerShell se usa con `Add-Type` y declaraciones P/Invoke. Ver la decisión W-D1.

En las versiones recientes de Windows 11, el acceso a los datos Wi-Fi puede requerir el **permiso de ubicación** para aplicaciones de escritorio. Si falta, Windows devuelve un mensaje. La app lo muestra y explica cómo habilitar el permiso, sin intentar evitarlo.

## 3. Análisis Wi-Fi

### 3.1 Escaneo

Cada escaneo se hace a pedido del usuario, sin programación. Opcionalmente se asocia a:

- **una red de la topología**, para que entre en su informe;
- **un punto de medición** de texto libre, por ejemplo «Recepción» o «Oficina 2, junto a la ventana».

Se guarda lo siguiente:

| Dato | Windows (API, W-D1) | Windows (netsh) | Linux (nmcli) |
| --- | --- | --- | --- |
| SSID (o red oculta) | Sí | Sí | Sí |
| BSSID | Sí | Sí | Sí |
| Señal | dBm y % | Solo % | Solo % |
| Frecuencia, banda y canal principal | Sí | Banda y canal | Sí |
| Ancho de canal | De los IE (HT, VHT, HE) | No | `BANDWIDTH`, si la versión de nmcli lo ofrece (a verificar en Ubuntu 24.04) |
| Seguridad (abierta, WEP, WPA, WPA2, WPA3, Enterprise; cifrado) | De los IE (RSN, WPA) | Sí, como texto traducido | `SECURITY` |
| Estándar (802.11n/ac/ax/be) | De los IE | Sí | No |
| Estaciones y uso del canal (si el AP lo anuncia) | IE BSS Load | Sí | No |
| ¿Es la red a la que está conectado este equipo? | Sí | Sí | Sí |
| Escaneo nuevo o resultados guardados | Nuevo (`WlanScan` y espera de 4 s) | Lo último de Windows | `--rescan yes`; si el sistema no lo permite, lo último guardado, y se informa |

- **Privacidad:** se guardan solo los campos de la tabla, nunca los IE en crudo, porque pueden traer el nombre o el modelo del equipo (WPS). Los SSID y BSSID vecinos son datos de terceros: quedan en la base local y la anonimización de las exportaciones los reemplaza (§5).
- **Sin datos de la placa:** si el equipo no tiene Wi-Fi, si la placa está apagada o si falta el permiso, el escaneo se registra como **fallido**, con el mensaje del sistema. No se guarda una lista vacía como si no hubiera redes.

### 3.2 Redes propias

Por cada red de la topología, el usuario marca qué **SSID** le pertenecen, por ejemplo «Oficina» y «Oficina-Invitados». Con eso el análisis distingue puntos de acceso **propios** y **vecinos**.

No se intenta deducir que un BSSID pertenece a un equipo del inventario a partir de su MAC: en muchos equipos el BSSID es una MAC derivada y la relación no se puede afirmar.

### 3.3 Qué se analiza (se calcula al leer, no se guarda)

**Ocupación por canal y banda:**
- **2,4 GHz:** redes por canal. Se considera **superposición** cuando los canales principales están a 1, 2 o 3 canales de distancia, porque un canal de 20 MHz ocupa unos 4 canales de 5 MHz. Dos redes en **el mismo canal** comparten el tiempo de aire, que no es lo mismo que interferir, y se informa por separado.
  - Con el ancho conocido (40 MHz), la superposición se calcula sobre el rango real.
  - Sin el ancho (netsh), se asume 20 MHz y se dice.
- **5 GHz:** redes por canal principal. Con el ancho conocido se calcula qué canales cubre cada red. Los canales **DFS** (52 a 144) se marcan como informativos: el punto de acceso puede tener que dejarlos por un radar.
- **6 GHz:** se listan las redes, sin análisis de superposición, porque hay muchos canales libres y los datos son pocos.

**Cobertura por punto:** para cada SSID propio, la mejor señal en cada punto de medición.
- Con dBm se clasifica según la referencia habitual de diseño, que **no** es una norma: ≥ −67 dBm buena para voz y video; −67 a −70 aceptable para datos; −70 a −80 débil; < −80 muy débil.
- Con solo % no se clasifica, porque la relación entre % y dBm de cada sistema no está documentada. Se muestra el valor tal cual.

**Sugerencia de canal (solo sugerencia, nunca se aplica):**
- **En 2,4 GHz:** el canal entre 1, 6 y 11 con menor ocupación ponderada por la señal de las redes vecinas en todos los puntos medidos.
- **En 5 GHz:** el canal no DFS con menos redes.

Junto a la sugerencia se muestra el cálculo y su límite: refleja lo que vio **este equipo en estos puntos y en ese momento**, no lo que ven los clientes ni el punto de acceso, y no mide interferencias que no son Wi-Fi.

**Puntos de acceso propios en el mismo canal:** dos BSSID propios en el mismo canal y con buena señal en el mismo punto se informan como *probable* competencia por el canal.

### 3.4 Hallazgos de Seguridad

Se integran al motor de reglas existente, sobre los SSID **propios** de la red y su último escaneo. Las redes vecinas solo se informan; no generan hallazgos.

| Regla | Severidad | Certeza |
| --- | --- | --- |
| `wifi-open`: SSID propio sin cifrado | Alta (Media si el usuario lo marcó como de invitados y el segmento tiene aislamiento) | Confirmado |
| `wifi-wep`: WEP | Crítica | Confirmado |
| `wifi-legacy-wpa`: solo WPA o TKIP | Alta | Confirmado |
| `wifi-no-wpa3`: WPA2-Personal sin WPA3 | Baja (informativa) | Confirmado |
| `wifi-unknown-bssid-own-ssid`: un BSSID con un SSID propio que no estaba en escaneos anteriores | Media | Posible: puede ser un punto de acceso nuevo legítimo o uno falso. El usuario lo puede aprobar, como la línea base de la fase 13. |

### 3.5 Interfaz

- Nueva vista **Wi-Fi** en el menú lateral:
  - botón **Escanear**, con selector de red y de punto de medición;
  - tabla de redes vistas, con filtros por banda y entre propias y vecinas;
  - gráfico de ocupación por canal, con `chart.js`, que ya es dependencia;
  - tabla de cobertura por punto;
  - sugerencia de canal con su fundamento;
  - historial de escaneos.
- La vista **Adaptadores** muestra además el canal de la conexión actual cuando el sistema lo informa.
- Exportación de un escaneo y de la cobertura: CSV, CSV en español, JSON, PDF y Markdown, con anonimización (§5).

## 4. Informe para el cliente

### 4.1 Contenido

Un documento **por red de la topología**. El usuario elige las secciones, todas marcadas por defecto si tienen datos. Una sección sin datos no se incluye vacía: se omite, y el índice lo dice.

1. **Portada:** red, cliente y ubicación (los datos de la red), fecha y «Elaborado por», un texto opcional que se guarda en Configuración.
2. **Resumen:** frases **calculadas a partir de los datos**, sin texto generado ni valoraciones. Por ejemplo: «Se relevaron 42 equipos en 3 segmentos», «7 hallazgos activos: 1 alto, 4 medios, 2 bajos», «Señal propia buena en 3 de 4 puntos medidos».
3. **Inventario:** el último relevamiento completo, con equipos por tipo y por segmento, infraestructura y lo leído por SNMP. Reutiliza `documentBlocks`.
4. **Seguridad:** hallazgos activos ordenados por severidad, con impacto, recomendación, certeza y limitaciones (todos esos campos ya existen en `findings`). Los aceptados y los falsos positivos se resumen aparte.
5. **Cambios:** eventos de monitoreo del período elegido y su estado (fase 13).
6. **Wi-Fi:** el último escaneo de cada punto de medición de la red, la cobertura, la ocupación de canales, la sugerencia y los hallazgos.
7. **Rendimiento:** pruebas de Internet, LAN y diagnósticos del período, con su resumen estadístico (mediana, mínimo y máximo de lo medido).
   - Como esas pruebas no están asociadas a una red (§2), el usuario las elige: primero un rango de fechas y después una lista con casillas.
   - El informe aclara que las eligió el técnico.
8. **Propuesta:** si hay una propuesta aceptada, un resumen (segmentos, VLAN, cantidad de pasos y equipos afectados) y la indicación de que el plan completo es un documento aparte. El plan no se copia entero.
9. **Conclusiones y recomendaciones del técnico:** texto libre escrito por el usuario. Es la **única** parte con texto que no sale de los datos, y se rotula como tal.
10. **Metodología y limitaciones:** cómo se midió cada sección y las limitaciones de cada herramienta. Ya existen en `definitions.js`, en los documentos de topología y en §3.

### 4.2 Formatos y guardado

- **PDF**, el entregable principal: tamaño A4 vertical, índice, encabezado con el nombre de la red, pie con la página y logo de V-RAPTOR (decisión R-D2).
- **Markdown y JSON**, el segundo con los mismos datos estructurados.
- **Anonimización:** la misma de las exportaciones de topología y de la fase 13, ampliada a los SSID y BSSID (§5).
- **Borrador por red:** se guardan las conclusiones, las secciones elegidas, el período y las pruebas marcadas, para que generar el informe otra vez dé el mismo resultado.
- **Registro de informes generados:** fecha, secciones, período y huella SHA-256 del PDF. No se guarda una copia del archivo.

### 4.3 Interfaz

En **Topología**, pestaña **Informe** de cada red: el formulario de secciones, el período, las pruebas, las conclusiones y la anonimización, una **vista previa** en HTML dentro de la app y el botón **Generar**.

## 5. Anonimización

A lo que ya se anonimiza (IP, MAC, nombres y notas) se suman:
- los **SSID**, propios y vecinos, que pasan a «Red propia 1» y «Red vecina 3»;
- los **BSSID**, con la misma regla de MAC.

Se anonimizan además los datos de portada (cliente, ubicación, «Elaborado por») y los **puntos de medición**, que pasan a «Punto 1».

## 6. Base de datos (migración v7)

| Tabla | Contenido |
| --- | --- |
| `wifi_scans` | Un registro por escaneo con estos datos: `network_id` (opcional, `ON DELETE SET NULL`), punto de medición, interfaz, fuente (`wlanapi`, `netsh` o `nmcli`), escaneo nuevo o guardado, estado, mensaje, inicio y fin. |
| `wifi_bss` | Un registro por BSSID visto en un escaneo, `ON DELETE CASCADE`, con los campos de §3.1. **Inmutable**, con el disparador de `observations`. |
| `network_ssids` | SSID propios de cada red: nombre, nota de invitados y fecha. |
| `wifi_bssid_approvals` | BSSID aprobados para la regla `wifi-unknown-bssid-own-ssid`. |
| `client_reports` | Por red: borrador (conclusiones, secciones, período, pruebas) e historial de informes generados (fecha, opciones, SHA-256). |

- Sin retención automática, igual que la decisión M-D7.
- El usuario puede borrar escaneos.

## 7. Seguridad de Electron y procesos

- **Windows:**
  - un script de PowerShell aparte, `wifi-scan.ps1`, que se pasa codificado como hoy;
  - debe entrar en el límite de `safe-exec.js` (`MAX_ARG_LENGTH` de 16 384 caracteres);
  - si no entra, se sube el límite dentro de `MAX_COMMAND_LINE`, y el cambio se documenta en `docs/auditoria-seguridad.md`;
  - `Add-Type` compila el código P/Invoke con el compilador de .NET Framework que trae Windows, como un proceso hijo de PowerShell. Es el mismo caso que `netsh`, que hoy ya se lanza desde el script.
- **Linux:** `nmcli`, que ya está en la lista permitida. Ninguna herramienta nueva (`iw` necesita privilegios de administrador para escanear).
- Ninguna dependencia nueva, ningún canal IPC sin validar sus argumentos y ningún cambio en el sandbox, el aislamiento ni los fuses.

## 8. Decisiones para aprobar

| Id | Decisión | Recomendación |
| --- | --- | --- |
| **W-D1** | Cómo escanear en Windows | **API nativa** (`WlanScan` y `WlanGetNetworkBssList` desde PowerShell con `Add-Type`). Escanea en el momento, da dBm y ancho de canal y no depende del idioma. Si `Add-Type` falla (por ejemplo, una política bloquea el compilador), el escaneo cae a `netsh` y se informa como parcial: sin dBm, sin ancho y con los resultados guardados por Windows. La otra opción es usar solo `netsh`: es más simple, pero con las limitaciones de §2.1 y sin clasificación de cobertura. |
| **W-D2** | Clasificación de la señal | Solo con dBm, con los umbrales de §3.3 rotulados como referencia de diseño. Con % no se clasifica. |
| **W-D3** | Redes vecinas en las exportaciones | Se incluyen y la anonimización las reemplaza. |
| **W-D4** | Escaneo programado | Fuera de esta fase. |
| **R-D1** | Pruebas en el informe | Rango de fechas y casillas, aclarado en el informe (§4.1, punto 7). |
| **R-D2** | Logo del informe | El de V-RAPTOR. Un logo propio, elegido como archivo, queda para más adelante. |
| **R-D3** | Texto del técnico | Una sola sección libre (conclusiones y recomendaciones). El resto sale de los datos. |

## 9. Bloques

Cada bloque se valida y se autoriza su commit antes de seguir.

| Bloque | Contenido |
| --- | --- |
| **14.1** | **Hecho.** Captura: `wifi-scan.ps1` y su intérprete, lectura de los IE (canal, ancho, seguridad, estándar, carga del BSS) y `nmcli` con todas las redes. Pruebas unitarias con salidas **reales** capturadas en este equipo y, para Linux, en Ubuntu 24.04. Si no se pueden capturar, quedan pendientes y se dice. Resultado: escaneo real verificado en Windows 11 26H2 (14 BSSID en 2,4 y 5 GHz con la API; `netsh` mostraba 1), en unos 7 s; respaldo con `netsh` verificado simulando la falla de `Add-Type`. En modo de lenguaje restringido de PowerShell no corre ningún script de V-RAPTOR (`New-Object` falla), tampoco este. **Pendiente:** salida real de `nmcli` en Ubuntu 24.04, que se hará en Ubuntu al terminar Windows (§11); hoy se prueba con una muestra sintética rotulada. |
| **14.2** | **Hecho.** Migración v7, persistencia, servicio de escaneo (con `jobs`, cancelable) y canales IPC. Pruebas de integración. Resultado: `src/persistence/wifi.js`, `src/main/wifi.js` y 14 canales `wifi:*` (99 en total); todo escaneo se guarda, también el fallido o cancelado. Prueba con la radio real opcional (`VRAPTOR_WIFI_REAL=1`), verificada en este equipo. La autoverificación todavía no escanea: se agrega con la vista en 14.4. |
| **14.3** | **Hecho.** Análisis derivado: ocupación, superposición, cobertura por punto, sugerencia de canal y reglas de Seguridad Wi-Fi. Pruebas unitarias. Resultado: `services/wifi/analysis.js` (puro) y `wifiFindings` en `services/topology/security.js`; el canal IPC del análisis llega con la vista en 14.4. Criterios fijados al implementar: cada BSSID cuenta una vez aunque se vea desde varios puntos; la ponderación de la sugerencia usa la señal en % (la única que dan las tres fuentes), sumada en cada punto; el primer escaneo de la red hace de línea base para `wifi-unknown-bssid-own-ssid`; `wifi-legacy-wpa` incluye WPA2 con TKIP admitido (nmcli no informa el cifrado, así que en Linux TKIP no se detecta); `wifi-open` de invitados baja a Media solo si hay una verificación de aislamiento confirmada desde un origen no confiable y ningún destino alcanzado desde uno, y se aclara que no se sabe si se hizo desde ese SSID; dos BSSID propios en el mismo canal que difieren solo en el último byte se marcan como posible mismo equipo. La anonimización de los hallazgos ya cambia SSID propios y puntos de medición (§5). |
| **14.4** | **Hecho.** Vista Wi-Fi, SSID propios en la red, canal en Adaptadores y exportaciones del escaneo. Autoverificación. Resultado: sección «Wi-Fi» (`views/wifi.js`) con escaneo, SSID propios y aprobados de la red (se pueden marcar desde la tabla de redes vistas), análisis con gráfico de ocupación y tablas, cobertura, sugerencia, historial y exportaciones del escaneo y de la cobertura en los cinco formatos, anonimizadas por defecto (§5; la interfaz de este equipo y los mensajes del sistema también se quitan). Canales `wifi:analysis`, `wifi:exportScan` y `wifi:exportCoverage` (102 en total). El canal de la conexión actual en Adaptadores ya existía en Linux; en Windows se lee de `netsh wlan show interfaces` sin depender del idioma. La autoverificación escanea con una captura de prueba hecha con la muestra real anonimizada (sin usar la radio), marca el SSID propio desde la tabla, comprueba la cobertura, la sugerencia, la regla de Seguridad y las exportaciones anonimizadas. |
| **14.5** | **Hecho.** Informe para el cliente: modelo del informe (función pura), bloques, PDF, Markdown y JSON, borrador e historial, pestaña Informe con vista previa y anonimización. Pruebas unitarias, de integración y autoverificación. Resultado: `services/report/client-report.js` (puro), `main/client-report.js`, `persistence/client-reports.js`, pestaña «Informe» de Topología (`views/topology-report.js`) y «Elaborado por» en Configuración. Seis canales `report:*` (108 en total). Criterios fijados al implementar: el SHA-256 se registra del archivo generado en cualquiera de los tres formatos (no solo del PDF); al generar se guarda el borrador con las opciones usadas, también si después se cancela el diálogo; las pruebas marcadas fuera del período no entran; las medianas usan solo pruebas completas o parciales; la sección Inventario usa el estado actual de la arquitectura sin repetir los hallazgos (van en Seguridad); de la propuesta se resume la versión aceptada y su último plan, sin copiarlo. La autoverificación arma la vista previa con el Wi-Fi de la muestra, genera el PDF desde la interfaz y comprueba que el SHA-256 registrado coincide con el archivo. |
| **14.6** | **Hecho.** Validación final (`npm test`, `test:package`, `test:installer`), documentación (manual, limitaciones, privacidad, arquitectura, base de datos, auditoría de seguridad, CHANGELOG) y versión 1.5.0. Resultado: `npm test` (504 pruebas, 499 pasan, 5 omitidas; autoverificación 157/157), escaneo real con la radio de este equipo, `test:package` (7 de 8, el `.deb` omitido) y `test:installer` (6/6) aprobadas; `out/V-RAPTOR-Setup-1.5.0.exe`. Documentación: manual (sección Wi-Fi y pestaña Informe), limitaciones (Wi-Fi, informe y modo de lenguaje restringido de PowerShell), privacidad (los escaneos guardan redes vecinas), metodología (§7, análisis Wi-Fi), base de datos, README y CHANGELOG. Ver [validacion.md §10](validacion.md#10-análisis-wi-fi-e-informe-para-el-cliente-fase-14). **Pendiente:** revisión visual de las pantallas, aceptación en la red del usuario (§10) y Linux (§11). |

## 10. Aceptación en la red del usuario

1. Escanear en al menos 3 puntos de su red y confirmar canales y bandas contra la configuración de su punto de acceso, que se consulta a mano sin modificarla.
2. Confirmar que el ancho de canal y la seguridad informados coinciden con esa configuración.
3. Generar el informe de su red con todas las secciones y revisarlo impreso o en pantalla: datos correctos, nada inventado y anonimización completa en la versión anonimizada.
4. Linux: escaneo con `nmcli` en Ubuntu 24.04 (§11).

## 11. Trabajo en Linux (Ubuntu 24.04), después de cerrar Windows

**Decisión del usuario (2026-12-12):** la fase se termina primero en Windows (bloques 14.4 a 14.6). Después se trabaja directamente en el equipo Ubuntu 24.04, con Claude Code ahí, como en la fase 11 (`docs/validacion.md` §6). Hasta entonces, en Windows no se intenta capturar ni simular salidas de Linux.

Qué hay que hacer en Ubuntu, en este orden:

1. **Preparar:** `git pull`, `npm ci` y `npm test`. Las pruebas exclusivas de Windows se omiten.
2. **Capturar la salida real de nmcli** con todas las redes, con la radio encendida y conectada a la red propia. Son los mismos comandos que ejecuta `src/services/wifi/index.js`:

   ```sh
   nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,BANDWIDTH,SIGNAL,SECURITY,DEVICE device wifi list --rescan yes
   nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,BANDWIDTH,SIGNAL,SECURITY,DEVICE device wifi list --rescan no
   nmcli --version
   ```

   - Verificar si la versión de nmcli de Ubuntu 24.04 ofrece la columna `BANDWIDTH`. Si no la ofrece, repetir sin ella (`NMCLI_FIELDS_NO_BANDWIDTH`) y anotarlo en §3.1.
   - Anotar si `--rescan yes` funciona sin privilegios o si lo rechaza la política de NetworkManager, con el mensaje exacto.
3. **Guardar la muestra anonimizada** en `tests/fixtures/wifi/nmcli-ubuntu-24.04.txt`, con las mismas reglas de `tests/fixtures/wifi/README.md`:
   - SSID propios → «RedEjemplo»; vecinos → «Vecina-N»;
   - BSSID → `02:00:00:00:00:NN`, con los `:` escapados como `\:`, igual que nmcli;
   - lo demás, real.

   Registrar el origen en ese README.
4. **Reemplazar la muestra sintética.** En `tests/unit/wifi-capture.test.js`, la constante `NMCLI_SAMPLE` está rotulada «SINTÉTICO». Agregar una prueba con la muestra real. Si la salida real difiere de lo supuesto, corregir `parseNmcliScan` o `nmcliSecurity` en `src/services/wifi/capture.js`. Se puede conservar la sintética solo para los casos que la real no tenga (por ejemplo, Enterprise o un SSID con `:`), y debe seguir rotulada.
5. **Escaneo real desde la app:** `VRAPTOR_WIFI_REAL=1 npm test` (la prueba opcional de `tests/integration/wifi-service.test.js`) y un escaneo desde la vista Wi-Fi. Verificar lo siguiente:
   - que la fuente sea `nmcli`;
   - que el escaneo sea nuevo o, si no lo es, que se informe;
   - que la señal esté solo en % y la cobertura no se clasifique;
   - que el canal y la banda coincidan con la configuración del punto de acceso propio, consultada a mano sin modificarla.
6. **Reglas y análisis:** confirmar que las reglas Wi-Fi funcionan con la seguridad que informa nmcli (sin cifrado: TKIP no se detecta, §9, bloque 14.3).
7. **Informe y empaquetado:** informe para el cliente en Linux, `npm run test:package` y `.deb` (`npm run dist:linux`).
8. **Registrar** los resultados en `docs/validacion.md` (sección de la fase 14, Linux), quitar los «pendiente» de esta especificación, de `tests/fixtures/wifi/README.md` y de `CLAUDE.md`, y pedir al usuario la validación y la autorización del commit.

## 12. Fuera de alcance

- Cambiar la configuración de puntos de acceso o routers.
- Mapas de calor sobre un plano.
- Escaneo programado.
- Análisis de espectro (interferencias que no son Wi-Fi).
- Captura de tráfico o modo monitor.
- Logo propio en el informe.
- Envío del informe por correo.
