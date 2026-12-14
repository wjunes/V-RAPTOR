# Fase 12, bloque 11: SNMP (especificación)

> Estado: **aprobada** por el usuario (2026-12-11), decisiones S-D1 a S-D8 incluidas; implementada por sub-bloques (§10); cerrada con la versión 1.3.0 (2026-12-11), con la aceptación en un equipo real pendiente (S-D8, §13) · Versión objetivo: **1.3.0** · Base: 1.2.0 (`66c5010`) · Parte de [la especificación de la fase 12](fase-12-topologia-especificacion.md) (T-D1, T-D2)

## 1. Objetivo

Leer por SNMP, **solo lectura**, los equipos de red administrables que el usuario autorice (switches, routers, puntos de acceso), para sumar al modelo de 1.2.0 lo que no se ve desde un solo equipo (§10.2 de la especificación de la fase 12):

1. **Inventario de equipos de red:** descripción del sistema, nombre, interfaces y sus estados.
2. **Topología física:** qué equipo está conectado a qué puerto, por LLDP (y CDP si el equipo lo publica) y por la tabla de reenvío de los switches.
3. **VLAN observadas:** las VLAN configuradas en los switches, sus puertos y los equipos vistos en cada una.

V-RAPTOR sigue sin modificar ningún equipo: **no se envía ninguna operación de escritura SNMP** (SET), no se escuchan traps y no se cambia la configuración SNMP de los equipos.

## 2. Alcance

**Incluido:**

- SNMPv2c y SNMPv3 (con SNMPv3 recomendado). Operaciones GET, GETNEXT y GETBULK.
- Las MIB estándar de la §4. CDP solo si el equipo lo publica.
- Destinos: direcciones privadas que estén en el inventario de la red o que indique el usuario, con autorización registrada como en el relevamiento.

**Excluido:**

- SET, traps, informes y cualquier escritura.
- SNMPv1: es obsoleto y no tiene GETBULK (S-D2).
- **Probar comunidades o usuarios por defecto** (por ejemplo, `public`) de forma automática: es adivinar credenciales. Solo se usan las que carga el usuario (S-D3).
- MIB propietarias de fabricantes (salvo la tabla de CDP), ENTITY-MIB (modelo y número de serie) y `sysContact` (puede contener datos personales).
  - **Cambio de la fase 15** (N-D3 y N-D9 de [fase-15-network-intelligence-especificacion.md](fase-15-network-intelligence-especificacion.md)): desde 1.6.0 se leen ENTITY-MIB, con el número de serie, y las MIB propias que declara el adaptador de cada fabricante, y hay una tabla de empresas de IANA solo para los fabricantes con adaptador. `sysContact` sigue excluido.
  - Desde 1.6.0 (bloque 15.4) también se leen MTU, contadores, errores y descartes, `ifStackTable`, el dúplex (EtherLike-MIB), los puertos de las VLAN activas y las rutas (IP-FORWARD-MIB). Ver [adaptadores.md](adaptadores.md) §9.
  - **Corrección en 15.4:** `dot1qVlanFdbId` es la columna 3 de `dot1qVlanCurrentTable` (RFC 4363). Hasta 1.5.0 se leía la 4, así que con un equipo real la VLAN de cada MAC quedaba desconocida.
- Archivo de fabricantes (OUI o números de empresa de IANA): el número de empresa de `sysObjectID` se muestra como número (T-D2).

## 3. Credenciales

- **Perfiles de credencial por red**, con nombre:
  - v2c: comunidad.
  - v3: usuario; nivel (`noAuthNoPriv`, `authNoPriv`, `authPriv`); autenticación MD5, SHA-1, SHA-224, SHA-256, SHA-384 o SHA-512; privacidad DES, AES-128 o AES-256. AES-256 tiene dos variantes de extensión de la clave que no son compatibles entre sí, y los fabricantes usan una u otra: Blumenthal (`aes256b`) y Reeder (`aes256r`). Se ofrecen las dos (decidido al implementar 11.1).
  - **DES** funciona con el motor de Electron; el Node 24 de desarrollo (OpenSSL 3) no lo trae, así que su prueba corre dentro de Electron (§9).
  - **AES-192 no se ofrece:** el motor criptográfico de Electron (BoringSSL) no lo incluye. Verificado en Electron 45.5.0: `aes-128-cfb`, `aes-256-cfb`, `des-cbc`, MD5 y la familia SHA están disponibles; `aes-192-cfb`, no.
- **Guardado** (§6 de la especificación de la fase 12): los secretos (comunidad, claves de autenticación y privacidad) se cifran con `safeStorage` de Electron (DPAPI en Windows; llavero del sistema en Linux). Si no hay almacén seguro (`safeStorage` no disponible o, en Linux, el modo `basic_text`), **no se guardan**: se usan solo en memoria durante la corrida y se avisa.
- **El secreto no vuelve a la interfaz:** después de guardarlo, el renderer solo recibe nombre, versión, usuario, niveles y protocolos. Para cambiar un secreto se escribe de nuevo.
- Nunca aparecen en exportaciones, registros técnicos ni en el registro de actividad (que anota crear, cambiar, borrar y usar una credencial, sin el secreto).
- SNMPv2c: aviso de que la comunidad viaja en texto claro por la red.

## 4. Qué se lee

| MIB | Objetos | Para qué |
| --- | --- | --- |
| SNMPv2-MIB | `sysDescr`, `sysObjectID`, `sysUpTime`, `sysName`, `sysLocation`, `sysServices` | Identificar el equipo |
| IF-MIB | `ifTable`/`ifXTable`: índice, nombre, descripción, alias, tipo, estado administrativo y operativo, velocidad, MAC | Puertos e interfaces |
| IP-MIB | `ipAddressTable` (o `ipAddrTable`), `ipNetToPhysicalTable` (o `ipNetToMediaTable`), `ipForwarding` | Direcciones del equipo; tabla ARP del router (MAC de equipos en otras subredes); si enruta |
| BRIDGE-MIB | `dot1dBasePortTable`, `dot1dTpFdbTable` | Puerto de bridge → interfaz; MAC aprendidas por puerto |
| Q-BRIDGE-MIB | `dot1qVlanStaticTable` (nombre, puertos de salida y sin etiqueta), `dot1qPvid`, `dot1qTpFdbTable` | VLAN configuradas, sus puertos y MAC por VLAN y puerto |
| LLDP-MIB | `lldpLocPortTable`, `lldpRemTable`, `lldpRemManAddrTable` | Vecinos directos: chasis, puerto, nombre y dirección de administración |
| CISCO-CDP-MIB | `cdpCacheTable` | Vecinos por CDP, si el equipo lo publica |

**Límites por defecto:** un equipo a la vez; GETBULK con 20 repeticiones; 2 s de espera y 1 reintento por pedido; 20 ms entre pedidos; como máximo 50 000 valores por equipo; 32 destinos por corrida; 10 minutos por corrida. Cancelable en cualquier momento, como el relevamiento. Las tablas grandes (la de reenvío de un switch con muchos equipos) se leen igual, con el ritmo limitado para no cargar la CPU del equipo consultado.

Si un objeto no existe en el equipo (`noSuchObject`), se registra como "no disponible", no como error. Si el equipo no responde o rechaza la credencial, la corrida queda **parcial** para ese destino, con el motivo (sin respuesta, autenticación, tiempo de espera).

## 5. Cómo entra en el modelo (por evidencia, con certeza)

Lo leído se guarda en `observations` (inmutable), con el método `snmp`. Todo lo demás se deriva al leer, como en 1.2.0:

- **Tipo del equipo consultado:** si tiene puertos de bridge (`dot1dBaseNumPorts` > 0), switch *probable*; si `ipForwarding` = 1, router *probable*; los dos datos juntos, switch de capa 3 *probable*. `sysDescr` queda como evidencia de texto, sin interpretarlo por fabricante. El tipo que indicó el usuario sigue teniendo prioridad.
- **Enlaces físicos:**
  - **LLDP o CDP:** el equipo informa un vecino en un puerto concreto → enlace `physical`, origen `observed`, *confirmado*. Se asocia al equipo del inventario por MAC de chasis o por dirección de administración. Si no está en el inventario, aparece como "vecino LLDP no relevado".
  - **Tabla de reenvío:** una MAC aprendida en un puerto que no tiene vecino LLDP y en el que se ve **solo esa MAC** → enlace `physical`, *probable* (puede haber un switch no administrable o un AP en el medio). Un puerto con varias MAC y sin vecino LLDP → enlace `inferred`: "detrás de este puerto hay N equipos; posible switch no administrable o AP".
  - Un puerto con vecino LLDP hacia otro switch es un enlace entre switches (troncal); sus MAC no se usan para ubicar equipos finales.
- **VLAN:**
  - Las VLAN de `dot1qVlanStaticTable` son *observadas* en ese switch, con nombre y puertos (con y sin etiqueta).
  - La VLAN de cada equipo es *observada* cuando su MAC aparece en la tabla de reenvío de esa VLAN.
  - **Una subred no es una VLAN** (§3.4 de la fase 12): la relación entre una subred y una VLAN es **inferida** cuando los equipos de esa subred aparecen en esa VLAN, con esa evidencia y la cantidad de equipos. Solo pasa a *configurada* si el usuario la confirma. Si la VLAN que declaró el usuario no coincide con la observada, es una detección.
- **Tabla ARP del router:** agrega MAC a equipos de subredes enrutadas (que en 1.2.0 se conocían solo por IP), con origen `observed`.
- **Hallazgos nuevos** (pestaña Seguridad, con la misma estructura de 1.2.0):
  - El equipo responde por SNMPv2c: comunidad en texto claro (media).
  - La credencial que funcionó es una comunidad conocida por defecto (`public`, `private`): alta. Solo se sabe porque el usuario la cargó; no se prueba sola.
  - Equipos de usuarios o invitados vistos en la VLAN de un segmento de gestión (media).
  - VLAN 1 con equipos finales (baja, informativa).
  - Equipos críticos y de uso general en la misma VLAN observada: la detección de 1.2.0 pasa de *posible* a *confirmada* cuando lo prueba la tabla de reenvío.
- **Planificador, simulación y plan:** el plan puede listar los puertos concretos de cada VLAN y el puerto de switch de cada equipo afectado, todavía sin comandos (T-D6). Si no hay datos SNMP, todo funciona como en 1.2.0.

## 6. Persistencia (migración v5)

- `snmp_credentials`: red, nombre, versión, usuario, nivel, protocolos de autenticación y privacidad, `secret_blob` (solo el texto cifrado por `safeStorage`), fechas. Sin secretos en claro en ninguna columna.
- `discovery_runs.kind` admite `snmp`; `observations.method` admite `snmp`.
- `activity_log.action` admite `credential-created`, `credential-updated` y `credential-deleted` (sin el secreto). El uso de una credencial queda en la autorización de la corrida (`run-authorized`, con el nombre de la credencial).
- `links` ya admite `physical` e `inferred` con origen `observed`/`inferred`; `segments.vlan_origin` ya admite `observed` (migración v4).
- `topology-model.js` y la prueba de esquema se actualizan juntos, como pide ese archivo.

## 7. Interfaz

- **Topología → Relevamiento:** panel **SNMP** con las credenciales de la red (crear, cambiar, borrar), los destinos (sugeridos: gateways, switches, routers y AP del inventario; o direcciones escritas), la autorización, el progreso por destino y la cancelación.
- **Inventario:** en el detalle de un equipo consultado, sistema, interfaces, VLAN y vecinos; en cada equipo final, el switch y el puerto donde se lo vio.
- **Mapa:** los enlaces físicos con el puerto en cada extremo; los enlaces inferidos con línea punteada, como en 1.2.0.
- **Segmentación:** tabla de VLAN observadas (VLAN, nombre, switch, puertos, equipos, subred inferida) y las discrepancias con lo declarado.
- **Seguridad:** las reglas nuevas de la §5.

## 8. Seguridad del módulo

- **Solo lectura por construcción:** la app usa `net-snmp` a través de un módulo propio que solo expone `get`, `getNext`, `getBulk` y `walk`. Una prueba verifica que ningún archivo de la app llame a `set`, a la creación de agentes ni a la recepción de traps (el agente de `net-snmp` se usa solo en las pruebas).
- **No abre puertos para escuchar:** solo un socket UDP de cliente hacia el puerto 161 de los destinos autorizados.
- Destinos solo privados, máximo 32, autorización obligatoria y registrada (T-D4).
- La dependencia corre solo en el proceso principal; el renderer no la importa.
- Credenciales: §3. Los mensajes de error de `net-snmp` se filtran para que no incluyan secretos.
- Riesgo de carga en equipos débiles: ritmo y límites de la §4.

## 9. Pruebas

- **Unitarias:** interpretación de cada tabla de la §4 con valores de muestra; derivación de enlaces y VLAN con su certeza; reglas de hallazgos nuevas; credenciales con un `safeStorage` doble (incluido el caso sin almacén seguro); esquemas IPC cerrados.
- **Integración:** el agente que trae `net-snmp`, en 127.0.0.1 y en un puerto alto, cargado con datos de muestra: corrida completa con v2c y con v3 `authPriv` (SHA-256 y AES-128), credencial equivocada, equipo sin respuesta, cancelación y límites. Nada sale de este equipo.
- **Autoverificación de Electron:** la misma corrida contra el agente local, para probar el cifrado de SNMPv3 con el motor criptográfico de Electron (no el de Node), y el guardado con `safeStorage` real.
- **Aceptación:** en un equipo con SNMP de la red del usuario (S-D8).
- **Linux:** lo mismo cuando se valide el §11 de la fase 12, incluido `safeStorage` con y sin llavero.

## 10. Plan por sub-bloques

No se avanza sin validar el anterior.

| Sub-bloque | Contenido |
| --- | --- |
| 11.1 ✔ | Dependencia `net-snmp`, módulo de solo lectura, agente de prueba local, documentación de la dependencia. **Hecho** (2026-12-11): ver §13 |
| 11.2 ✔ | Migración v5 y credenciales con `safeStorage` (IPC, repositorio, pruebas). **Hecho** (2026-12-11): ver §13 |
| 11.3 ✔ | Consulta e interpretación de las MIB de la §4; corrida SNMP con autorización, límites y cancelación. **Hecho** (2026-12-11): ver §13 |
| 11.4 ✔ | Modelo: tipo del equipo, enlaces físicos, VLAN observadas, tabla ARP del router, detecciones y hallazgos. **Hecho** (2026-12-11): ver §13 |
| 11.5 ✔ | Interfaz: panel SNMP, inventario, mapa, segmentación y seguridad. **Hecho** (2026-12-11): ver §13 |
| 11.6 ✔ | Planificador, plan y exportaciones con los datos SNMP. **Hecho** (2026-12-11): ver §13 |
| 11.7 ✔ | Validación final y aceptación; versión 1.3.0. **Hecho** (2026-12-11), aceptación en un equipo real pendiente: ver §13 |

## 11. Decisiones a aprobar

| # | Decisión propuesta |
| --- | --- |
| S-D1 | **Dependencia `net-snmp` 3.29.x** (MIT; depende de `asn1-ber` y `smart-buffer`, ambas MIT y sin dependencias; JavaScript puro, sin módulos nativos; última versión del 2026-11-18). La alternativa, implementar SNMPv2c/v3 (codificación BER, USM, cifrado) desde cero, es mucho código criptográfico propio sin necesidad. |
| S-D2 | SNMPv2c y SNMPv3; sin SNMPv1. |
| S-D3 | Sin prueba automática de comunidades o usuarios por defecto: solo credenciales que carga el usuario. |
| S-D4 | Secretos solo con `safeStorage`; sin almacén seguro, se usan en memoria durante la corrida y no se guardan. |
| S-D5 | MIB de la §4; CDP solo si el equipo lo publica; sin ENTITY-MIB ni `sysContact`. |
| S-D6 | Destinos privados, del inventario o indicados, máximo 32 por corrida, con autorización registrada. |
| S-D7 | La relación subred–VLAN es *inferida* (nunca *confirmada*) salvo que el usuario la confirme. |
| S-D8 | **Aceptación:** hace falta al menos un equipo con SNMP en una red propia (switch administrable, router o AP). Si no hay ninguno, 1.3.0 se valida solo con el agente local y la aceptación en un equipo real queda pendiente, como en Linux. |

## 12. Riesgos

1. **Agentes SNMP con errores o incompletos** en equipos domésticos y de gama baja (tablas vacías, índices inconsistentes): cada tabla se interpreta por separado y lo que falta se informa como "no disponible".
2. **Tablas de reenvío grandes:** límite de valores por equipo y ritmo; si se alcanza el límite, la corrida queda parcial para ese equipo.
3. **SNMPv3:** el descubrimiento del motor y la sincronización de tiempo (USM) pueden fallar en equipos mal configurados; el error se informa con su motivo.
4. **Linux sin llavero:** las credenciales no se guardan (S-D4).
5. **Sin equipo real para la aceptación** (S-D8).

## 13. Estado de los sub-bloques

### 11.1 (2026-12-11)

- **Dependencia:** `net-snmp` 3.29.3, versión exacta, con `asn1-ber` 1.2.2 y `smart-buffer` 4.2.0. `npm audit --omit=dev`: 0 vulnerabilidades. Registrada en [dependencias.md](dependencias.md); licencias en `THIRD-PARTY-NOTICES.txt`.
- **Cliente** `src/services/snmp/client.js`, el único que importa `net-snmp`:
  - expone solo `get`, `getNext`, `getBulk`, `walk`, `stats` y `close`;
  - acepta credenciales v2c y v3 con un esquema cerrado, y destinos solo como IP literal de red local;
  - aplica los límites de la §4: una consulta a la vez por equipo, 20 ms entre consultas, GETBULK de 20, 2 s de espera y 1 reintento, 50 000 valores por equipo (el `walk` queda `truncated`);
  - se cancela con un `AbortSignal`;
  - convierte los valores a objetos serializables (cadenas en hexadecimal, Counter64 como texto decimal, `noSuchObject` como tipo y no como error);
  - devuelve errores con motivo fijo (`timeout`, `auth` con el motivo USM, `agent-error`, `protocol`, `socket`, `aborted`, `closed`), sin el texto de `net-snmp`.
- **Comportamiento observado en el agente de prueba:** con una clave de autenticación o de privacidad equivocada, el agente no responde, en vez de enviar un informe USM. Por eso "sin respuesta" incluye credenciales incorrectas en el mensaje. Un usuario desconocido o un nivel no admitido sí se informan como credencial rechazada.
- **Pruebas:**
  - unitarias, en `tests/unit/snmp-client.test.js`, incluida la verificación estática de solo lectura;
  - de integración contra el agente de `net-snmp` en 127.0.0.1, en `tests/integration/snmp-client.test.js`;
  - con el motor criptográfico de Electron, en `tests/e2e/snmp-electron.test.js`: v2c y las 7 combinaciones v3 de prueba, DES incluido, todas correctas;
  - la prueba de humo de la app empaquetada carga el cliente y verifica los cifrados.
  - Resultados: `npm test` con 366 pruebas, 362 pasan y 4 se omiten (3 de Linux y DES con el Node de desarrollo); `npm run test:package` aprobado.

### 11.2 (2026-12-11)

- **Migración v5:**
  - Reconstruye `discovery_runs` (`kind = 'snmp'`), `observations` (`method = 'snmp'`) y `activity_log` (`credential-created/updated/deleted`). SQLite no permite cambiar un CHECK.
  - Las claves foráneas se desactivan durante la migración, para que el borrado de la tabla vieja no se propague en cascada. Antes de confirmar se verifica `PRAGMA foreign_key_check` (`rebuildsTables` en `db.js`).
  - Crea `snmp_credentials`, con CHECK de coherencia entre versión, nivel y protocolos.
  - Probada sobre una base 1.2.0 con datos: mismas filas, índices, disparadores y cascadas.
- **Credenciales:**
  - `main/secret-vault.js` cifra con `safeStorage`: DPAPI en Windows; en Linux, solo con un llavero real, nunca con `basic_text`.
  - `persistence/snmp-credentials.js` guarda solo el blob cifrado.
  - `main/snmp-credentials.js` valida con el esquema del cliente. Su función `resolve`, que descifra, solo la usa el proceso principal; detecta además `public` y `private` para el hallazgo de la §5.
  - Canales `snmp:getStorage/listCredentials/createCredential/updateCredential/deleteCredential`, con esquema cerrado. Los errores no repiten el valor recibido.
  - El secreto se reemplaza completo, nunca se edita. Si no se puede descifrar (base copiada de otro usuario o equipo), se pide escribirlo de nuevo.
- **Pruebas:**
  - Unitarias con un doble de `safeStorage`, incluidos los casos sin almacén seguro y con `basic_text`.
  - Autoverificación con el `safeStorage` real (DPAPI): crear v3 (SHA-256 y DES) y v2c, renombrar, comprobar que el secreto no vuelve a la interfaz y que el proceso principal lo descifra.
  - `npm test`: 378 pruebas, 374 pasan y 4 se omiten (las mismas de 11.1).

### 11.3 (2026-12-11)

- **Interpretación** (`services/snmp/mibs.js`, pura):
  - **Sistema:** sin `sysContact`. El número de empresa de `sysObjectID` se muestra como número.
  - **Interfaces:** `ifHighSpeed` tiene prioridad sobre `ifSpeed`.
  - **IP-MIB:** las tablas modernas, con las antiguas como respaldo. En la ARP se descartan las entradas inválidas.
  - **BRIDGE y Q-BRIDGE:** PortList en puertos; FDB id convertido en VLAN solo si `dot1qVlanCurrentTable` lo asocia a una única VLAN. Si no, la VLAN queda desconocida, no supuesta.
  - **LLDP:** identificadores según su subtipo, capacidades y direcciones de administración tomadas del índice.
  - **CDP.**
- **Lectura de un equipo** (`collect.js`):
  - un GET de escalares y luego un recorrido por columna, solo de las columnas que se usan;
  - no se leen las tablas antiguas si están las nuevas, ni la de reenvío de BRIDGE si está la de Q-BRIDGE;
  - estado por tabla: `ok`, `unavailable` (vacía o inexistente: no es error), `truncated`, `error` y `skipped`;
  - si falla el primer GET, el equipo queda `failed` sin seguir; un error de credencial o dos tiempos agotados seguidos cortan la lectura de ese equipo (`partial`); el límite de valores también la corta.
- **Corrida** (`run.js` y `main/topology.js`, `startSnmp`):
  - destinos privados, sin repetir, hasta 32;
  - credencial guardada por destino o una sin guardar, que solo vive en memoria;
  - autorización registrada antes de enviar nada;
  - un equipo a la vez y una tarea de topología a la vez; 10 minutos como máximo; cancelable, y los equipos que faltaban quedan como cancelados;
  - estado `completed`, `partial`, `failed`, `cancelled` o `timeout`;
  - se guarda como `kind = 'snmp'`, con una observación por equipo leído, sin secretos;
  - no toca el inventario ni el mapa: eso es 11.4.
- **Agente de prueba:** ahora simula un switch de capa 3 de muestra, con 4 puertos, VLAN 1 y 20, tabla de reenvío, vecino LLDP, dirección propia y ARP, con índices compuestos como los de un equipo real. Lo usan las pruebas de integración y la autoverificación (importado desde `tests/` solo en desarrollo, como el servidor ndt7 de prueba).
- **Pruebas:**
  - unitarias del intérprete con valores armados según cada MIB;
  - integración: lectura completa, límite, equipo sin respuesta y la corrida del servicio (validaciones, credencial guardada y sin guardar, cancelación, sin secretos en la base);
  - autoverificación: SNMPv3 con DES y credencial guardada, de punta a punta en la app real.
  - `npm test`: 396 pruebas, 392 pasan y 4 se omiten (las mismas); `test:package` aprobado.
- **Corrección en la interfaz:** la vista de relevamiento ignoraba solo los eventos de aislamiento. Los de SNMP rompían su barra de progreso (lo detectó la autoverificación). Ahora solo atiende los de relevamiento.

### 11.4 (2026-12-11)

- **Decisión de diseño: se deriva al leer, no se guarda.** El modelo SNMP (`services/snmp/model.js`, `applySnmp`, puro) se calcula cada vez desde la última lectura SNMP de cada IP (`listSnmpReadings` del repositorio). No escribe en `devices` ni en `links`: así una lectura nueva o un relevamiento nuevo lo cambian sin migrar datos, y lo observado en la base (las observaciones) sigue siendo la única fuente. La tabla `links` queda para un uso futuro.
- **Tipo del equipo consultado:**
  - con puertos de bridge, switch *probable*; con `ipForwarding` = 1, router *probable*; con las dos cosas, switch de capa 3 *probable*;
  - queda como evidencia `snmp` del equipo;
  - el tipo que indicó el usuario y un tipo inferido *confirmado* tienen prioridad;
  - el equipo se asocia al inventario por la IP consultada; un equipo leído que no está en el inventario se informa ("releve su subred").
- **Tabla ARP de los equipos leídos:** agrega la MAC a equipos del inventario que no la tenían (origen `snmp-arp`, con evidencia). Si dos lecturas dan MAC distintas para la misma IP, no se agrega.
- **Enlaces:**
  - LLDP o CDP: físico *confirmado*, asociado por MAC de chasis o de puerto, dirección de administración o chasis de tipo dirección de red. Si los dos extremos lo informan, queda un solo enlace con los dos puertos. Un vecino que no está en el inventario queda como "vecino LLDP no relevado", con sus datos.
  - Tabla de reenvío, en un puerto sin vecino LLDP/CDP: una sola MAC, físico *probable*; varias, *inferido* ("N equipos; posible switch no administrable o AP"). Si la tabla de reenvío se leyó incompleta, la única MAC de un puerto también queda como *inferido*.
  - Las MAC de un puerto con vecino (troncal) no ubican equipos; las propias del switch y las entradas `self` o `invalid` no cuentan.
  - Cada equipo final lleva su ubicación: switch, puerto (con el nombre de la interfaz), VLAN y certeza.
- **VLAN:**
  - las de `dot1qVlanStaticTable`, por switch, con nombre y puertos con y sin etiqueta;
  - la VLAN de cada equipo, por su MAC en la tabla de reenvío (en cualquier puerto, también troncales);
  - las MAC sin relevar de cada VLAN se cuentan.
- **Segmentación:**
  - tabla de VLAN observadas con las subredes de sus equipos (relación *inferida*, con la cantidad de equipos);
  - cada segmento lleva sus VLAN observadas;
  - detección nueva `vlan-mismatch` (*probable*) cuando la VLAN indicada no aparece entre las observadas de sus equipos;
  - críticos con uso general: *confirmado* si la tabla de reenvío los muestra en la misma VLAN y la criticidad la indicó el usuario; *probable* si la criticidad es inferida.
- **Seguridad:** reglas nuevas, con la estructura de 1.2.0:
  - `snmp-v2c` (media, confirmada);
  - `snmp-default-community` (alta, confirmada; se aclara que se sabe porque el usuario cargó esa credencial);
  - `untrusted-in-management-vlan` (media): equipos de uso general, o de un segmento de usuarios o invitados, vistos en la VLAN de un segmento con perfil de gestión o de infraestructura;
  - `vlan1-endpoints` (baja, informativa).
  - Además, "críticos en segmentos de usuarios" pasa a severidad alta cuando la detección está confirmada.
- **Mapa:**
  - enlaces físicos confirmados, físicos probables (línea con trazos, entrada `physical-probable` de la leyenda) e inferidos entre equipos del mapa, con el puerto de cada extremo;
  - la leyenda suma las dos entradas físicas solo si hay enlaces físicos;
  - la nota cambia según haya o no lecturas SNMP;
  - los vecinos no relevados van en `model.snmp` para la interfaz (11.5).
  - El dibujo de esos enlaces es provisorio: 11.5 lo revisa en la interfaz.
- **Integración:** `main/topology.js` (`currentDevices`) aplica el modelo al inventario, el mapa, la segmentación, la seguridad y el contexto del planificador. Sin lecturas SNMP, todo queda como en 1.2.0.
- **Pruebas:**
  - unitarias (`tests/unit/snmp-model.test.js`): tipo, prioridad del usuario, ARP, cada clase de enlace, troncal, tabla incompleta, LLDP informado por los dos extremos, VLAN y subredes, discrepancia, críticos confirmados, reglas de seguridad, mapa y filtro;
  - integración: corrida SNMP contra el agente y después inventario, segmentación, seguridad y mapa, verificando que el inventario de la base no cambia;
  - autoverificación: el inventario y la segmentación de la app real usan lo leído (125 de 125).
  - `npm test`: 407 pruebas, 403 pasan y 4 se omiten (las mismas).

### 11.5 (2026-12-11)

- **Panel SNMP** (`views/topology-snmp.js`), en la pestaña Relevamiento, entre el relevamiento y el inventario:
  - **Credenciales de la red:** lista sin secretos (versión, usuario, nivel, protocolos; aviso «Sin cifrar» en v2c y en v3 sin cifrado), crear, cambiar y eliminar con confirmación.
    - Al cambiar, el nombre se edita solo; la definición y el secreto se escriben completos de nuevo si se marca la opción.
    - Los campos de secretos son de tipo contraseña y se borran después de guardar, de cancelar o de iniciar la consulta.
    - Sin almacén seguro se explica el motivo (sin llavero en Linux: modo `basic_text`) y no se puede crear una credencial.
  - **Consulta:**
    - destinos escritos, una IP por línea con comentarios después de «#», hasta 32;
    - «Agregar sugeridos del inventario»: routers, switches, firewalls, AP y equipos ya consultados;
    - una credencial guardada, o una sin guardar escrita para esa consulta;
    - autorización obligatoria, progreso por equipo y paso (tabla que se lee), cancelación y resultado por equipo con su motivo.
    - Mientras corre no se puede cambiar de red.
  - **Consultas anteriores:** por equipo, la credencial (nombre y versión, y si estaba guardada), el resultado con su motivo, el estado de las tablas, y los pedidos, valores y duración.
- **Inventario:**
  - columna «Switch y puerto (SNMP)» con el switch, el puerto, la VLAN y la certeza de cada ubicación, más un aviso cuando hay otros equipos en el mismo puerto;
  - en los equipos consultados, una marca y el resumen de la lectura;
  - «Ver lo leído» abre el detalle desde la corrida: descripción, ubicación, empresa, tipo estimado con su evidencia, enrutamiento, interfaces, VLAN con sus puertos, vecinos LLDP/CDP y la cantidad de entradas de reenvío y ARP.
  - La MAC agregada por la tabla ARP se marca como tal.
- **Mapa:**
  - los enlaces entre equipos se dibujan como curvas por debajo de los recuadros, para no taparlos;
  - en las propiedades, cada conexión lleva los puertos («puerto local → puerto remoto»);
  - la vista de tabla suma «Enlaces entre equipos (lectura SNMP)», con los dos extremos, sus puertos, el tipo y el fundamento, y la lista de vecinos LLDP/CDP no relevados.
- **Segmentación:**
  - en la columna VLAN de cada segmento, sus VLAN observadas;
  - tabla «VLAN observadas (SNMP)»: nombre, switches con puertos sin y con etiqueta, equipos, MAC sin relevar y subred *inferida*, con un botón para adoptarla como VLAN configurada del segmento (S-D7: solo pasa a configurada si el usuario lo decide);
  - la discrepancia aparece entre las detecciones.
- **Uso del segmento (corrección del 11.4):** la regla «usuarios en la VLAN de gestión» necesita saber cuál es el segmento de gestión, pero la columna `segments.profile_key` (v4) no se podía cargar desde la interfaz. El formulario del segmento suma «Uso del segmento», un perfil del Planificador.
  - `topo:saveSegment` admite `profileKey`, opcional: si no se envía, se conserva el actual.
  - El servicio rechaza un perfil inexistente.
- **Seguridad:** las reglas nuevas aparecen solas (mismo formato de 1.2.0); se agrega una limitación que explica de dónde salen los hallazgos SNMP y cuál es la VLAN de gestión.
- **Pruebas:**
  - integración: el uso del segmento (guardar, conservar, rechazar, quitar) y el hallazgo de la VLAN de gestión con él;
  - autoverificación, 130 de 130: el panel con las credenciales y las consultas, sin secretos en pantalla; una consulta iniciada desde el panel; el detalle de lo leído desde el inventario; el vecino no relevado en el mapa y las VLAN observadas en la segmentación.
  - `npm test`: 407 pruebas, 403 pasan y 4 se omiten (las mismas).

### 11.6 (2026-12-11)

- **Simulación** (`simulation.js`):
  - cada equipo que se mueve lleva su ubicación conocida (switch, puerto, VLAN de hoy, certeza; la probable antes que la inferida);
  - área nueva **Puertos de switch**:
    - aviso (*probable*) cuando en un mismo puerto hay equipos que van a segmentos distintos: un puerto de acceso lleva una sola VLAN sin etiquetar, así que detrás hay un switch no administrable o un AP que habrá que reemplazar, configurar con una red por VLAN o recablear;
    - información de cuántos de los equipos que se mueven tienen puerto conocido.
  - Como todo aviso, hay que reconocerlo para aceptar.
- **Plan** (`plan.js`), sin comandos de fabricante:
  - **Equipos afectados:** columna «Switch y puerto (SNMP)».
  - **Puertos a cambiar:** switch, puerto, VLAN de hoy (para volver atrás), VLAN nueva sin etiquetar, segmento, equipos y certeza. Un puerto con equipos de segmentos distintos queda marcado («Varias: ver avisos») y no se le asigna VLAN.
  - **Troncales observados:** enlaces LLDP/CDP entre equipos de infraestructura, y hacia vecinos no relevados, por los que hay que llevar las VLAN etiquetadas.
  - Los pasos de migración nombran el switch y el puerto de cada equipo; el rollback remite a «Puertos a cambiar».
  - **Estado actual:** «Leído por SNMP», con los switches leídos (tipo estimado, VLAN, fecha) y las VLAN observadas con su subred inferida. También en el documento de arquitectura.
  - Limitaciones: los puertos salen de la última lectura y hay que verificarlos en el lugar antes de cambiarlos.
- **Planificador:**
  - una propuesta «desde la red actual» toma el uso indicado de cada segmento como perfil;
  - toma la VLAN observada como VLAN del segmento solo si el usuario no indicó una y todos los equipos con VLAN conocida están en la misma. Así lo aclara la descripción del segmento («relación inferida»).
- **Exportaciones:**
  - el inventario suma «Switch y puerto (SNMP)», «VLAN observadas (SNMP)» y «Consultado por SNMP»;
  - dos tablas nuevas, en CSV, JSON y PDF: **VLAN observadas (SNMP)** (`snmp-vlans`) y **Enlaces físicos (SNMP)** (`snmp-links`), con los vecinos no relevados.
  - La anonimización quita además los nombres de sistema de los equipos leídos y de sus vecinos.
- **Sin datos SNMP**, el plan, la simulación y las exportaciones quedan como en 1.2.0. Lo verifica una prueba.
- **Pruebas:**
  - unitarias (`tests/unit/snmp-plan.test.js`):
    - simulación con un puerto repartido entre dos segmentos;
    - plan con puertos, conflicto, troncal y VLAN observadas, sin comandos;
    - sin SNMP;
    - arquitectura;
    - copia de la red actual;
    - tablas nuevas y su esquema IPC.
  - Autoverificación, 131 de 131: exporta las VLAN observadas (CSV) y los enlaces físicos (JSON anonimizado, sin los nombres de sistema).
  - `npm test`: 413 pruebas, 409 pasan y 4 se omiten (las mismas).

### 11.7 (2026-12-11)

- **Versión 1.3.0:** `package.json`, CHANGELOG, README, CLAUDE.md, el manual de usuario (lectura de switches y routers por SNMP y su efecto en el mapa, la segmentación, la seguridad y el plan), limitaciones, privacidad (lo que se guarda de cada consulta SNMP), arquitectura, base de datos y auditoría de seguridad.
- **Validación:** `npm test` (413 pruebas: 409 pasan, 4 omitidas), autoverificación 131/131, `test:package` y `test:installer` aprobadas. Detalle en [validacion.md §8](validacion.md#8-snmp-fase-12-bloque-11).
- **Aceptación con un equipo real (S-D8): pendiente.** No hubo un equipo con SNMP disponible; por decisión del usuario, 1.3.0 se cierra validada con el agente de prueba local, como Linux en 1.1.0. Los pasos para hacerla están en validacion.md §8.
- **Pendiente también:** la revisión visual de las pantallas nuevas y SNMP en Linux.
