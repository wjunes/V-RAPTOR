# Adaptadores de fabricante (Network Intelligence)

> Desde la fase 15, bloque 15.1 (versión objetivo 1.6.0). Especificación: [fase-15-network-intelligence-especificacion.md](fase-15-network-intelligence-especificacion.md) §3.1.

## 1. Para qué sirven

El núcleo de V-RAPTOR no depende de ningún fabricante. Cada fabricante se integra con un **adaptador**, que declara qué leer y cómo interpretarlo.

Un adaptador **nunca**:

- abre conexiones;
- escribe en la base de datos;
- conoce el mapa.

Las lecturas las ejecuta el núcleo con los clientes de solo lectura (`services/snmp/client.js`; para las APIs, desde 15.8, `services/api/client.js`), con sus límites y su cancelación.

## 2. Dónde están

| Archivo | Qué es |
| --- | --- |
| `src/services/intel/contract.js` | `checkAdapter`: verifica el contrato. `matchResult`: valida el resultado de `match()`. `contextPlan`: valida las lecturas por contexto (desde 15.5) |
| `src/services/intel/registry.js` | `createRegistry`: verifica todos los adaptadores al crearse y elige uno por equipo. `VENDOR_ADAPTERS`: los adaptadores de fabricante incluidos en la app (§11) |
| `src/services/intel/adapters/generic-snmp.js` | Adaptador genérico: las MIB estándar de 1.3.0 (`services/snmp/mibs.js`), sin cambios |
| `src/services/intel/adapters/juniper.js`, `fortinet.js`, `cisco.js`, `mikrotik.js` | Adaptadores de fabricante (desde 15.5, §11) |
| `src/services/intel/adapters/common.js` | Auxiliares de los adaptadores: escalares, texto y pistas de identificación |
| `src/services/intel/adapters/junos-api.js` | La API REST de Junos: rutas, plan y lectura (desde 15.9.1, §12). Es la parte `api` de `juniper` |
| `src/services/intel/adapters/fortios-api.js` | La API REST de FortiOS: rutas, plan por versión y lectura (desde 15.9.2, §12.4). Es la parte `api` de `fortinet` |
| `src/services/api/run.js` | Consulta por API: destinos, lectura de cada equipo con el plan del adaptador y estado de cada ruta (desde 15.9.1, §12) |
| `src/services/snmp/collect.js` | Lectura de un equipo: identifica, elige el adaptador, lee y lo hace interpretar |
| `src/services/intel/model.js` | `toUnified`: el modelo unificado de una lectura (§6) |
| `src/services/intel/enterprises.js` | Números de empresa de IANA de los fabricantes con adaptador o identificación (§7) |
| `src/services/intel/identify.js` | `identify`: fabricante, modelo, firmware, sistema y número de serie, con su fuente (§7) |
| `src/services/intel/capabilities.js` | `capabilityProfile`: el perfil de capacidades (§8) |
| `src/services/intel/interfaces.js` | Clase y pila de las interfaces, proporción de errores (§9) |
| `src/services/intel/vlans.js` | Modo de cada puerto y las cuatro clases de cada VLAN (§9) |
| `src/services/intel/forwarding.js` | Estado y antigüedad de la tabla de reenvío, ubicación más reciente (§9) |
| `src/services/intel/routes.js` | Redes conectadas, gateways y subredes enrutadas (§9) |
| `src/services/intel/findings.js` | Hallazgos de un equipo: errores, dúplex medio, troncales sin vecino (§9) |

## 3. Contrato

Un adaptador es un objeto plano con estos campos. Cualquier otro campo se rechaza.

| Campo | Obligatorio | Forma y reglas |
| --- | --- | --- |
| `id` | Sí | Minúsculas, dígitos y guiones, de 2 a 40 caracteres. Único. `generic-snmp` está reservado |
| `vendor`, `name` | Sí | Texto de hasta 80 caracteres: fabricante y nombre visible |
| `version` | Sí | Entero ≥ 1. Se sube cuando cambia la interpretación; queda registrado en cada lectura |
| `match(identity)` | Sí | Recibe `{ objectId, enterprise, descr }` (de `sysObjectID` y `sysDescr`). Devuelve `{ score, reason }`, con `score` entero de 1 a 100, o `null` si no aplica |
| `snmp.scalars` | Sí | `{ nombre: OID }`, escalares propios. Pueden estar vacíos. No pueden repetir los escalares estándar |
| `snmp.tables` | Sí | Lista de tablas propias, con la forma de `TABLES` en `mibs.js` (detalle abajo). Las claves no pueden repetir las estándar ni las de otro adaptador |
| `normalize(raw)` | Sí | Función **pura**: recibe `{ scalars, walks, contexts }` (`contexts` solo si el adaptador las pide) y devuelve la lectura interpretada, con la forma de la de 1.3.0 (`interpret` de `mibs.js`, con al menos `system`), más los campos propios del fabricante. Puede sumar `identityHints` (§7). El núcleo la convierte al modelo unificado (§6) |
| `snmp.contexts(reading)` | No | Lecturas por VLAN (desde 15.5). Recibe la lectura ya interpretada, sin los contextos, y devuelve `[{ vlan, tables: [{ key, columns }] }]`. Detalle en §4.1 |
| `capabilities(reading)` | No | Expectativas del fabricante sobre las capacidades que la lectura deja como desconocidas (§8). Función pura |
| `limits` | No | Solo `pauseMs`, `maxRepetitions` y `maxValues`, y solo más estrictos que los globales. El contrato los verifica, pero **el núcleo todavía no los aplica**: ningún adaptador incluido los declara. Se aplicarán con el primero que los necesite |
| `api` | No | La API del fabricante (§12). `{ routes, defaultPort, plan, normalize }`, sin otros campos (completa desde 15.9.1):<br>• `routes`: al menos una, sin repetir. Cada una es `{ method: 'GET', path: '/…', query? }`: ruta fija, absoluta, sin `..` ni consulta incrustada. `query` (desde 15.8.1) es la lista de los nombres de los parámetros de consulta permitidos (por ejemplo `['vdom']`); el cliente rechaza cualquier otro. **Cualquier método que no sea GET se rechaza**, y cualquier otro campo de la ruta también. La primera ruta es la que se lee primero.<br>• `defaultPort`: el puerto HTTPS si la credencial no indica otro.<br>• `plan(primera)`: función pura; recibe el cuerpo de la primera ruta y devuelve `{ version, paths }`, la versión del sistema y qué otras rutas declaradas leer.<br>• `normalize({ responses, version })`: función pura; recibe `{ ruta: cuerpo }` de las rutas que respondieron y devuelve la lectura de API (§12) |

Forma de cada tabla de `snmp.tables`:

- `key`: identificador de la tabla;
- `columns`: `{ nombre: OID de la columna }`;
- `fallbackFor` (opcional): la tabla se lee solo si la indicada quedó vacía;
- `skipIfData` (opcional): la tabla no se lee si la indicada tiene datos;
- `mib` (opcional, desde 15.5): el nombre de la MIB, por ejemplo `CISCO-VTP-MIB`. Va a la procedencia (`snmp:<mib>`) y al perfil de capacidades.

`fallbackFor` y `skipIfData` solo pueden apuntar a una tabla estándar o a una anterior del mismo adaptador.

El registro llama a `checkAdapter` al crearse. Si un adaptador no cumple, la app no arranca con él, y una prueba unitaria lo detecta antes.

## 4. Cómo se elige y qué pasa si falla

1. El núcleo lee los escalares estándar en un GET. Si el equipo no responde o rechaza la credencial, la lectura termina ahí, como en 1.3.0.
2. Con `sysObjectID` (número de empresa) y `sysDescr`, el registro llama a `match()` de cada adaptador de fabricante:
   - gana el de mayor puntaje;
   - si empatan, el primero registrado;
   - si ninguno aplica, el genérico;
   - si un `match()` lanza un error, ese adaptador se ignora para ese equipo y los demás siguen.
3. Si el adaptador tiene escalares propios, se leen en un GET aparte. Un escalar que el equipo no tiene deja `adapterScalars` como «no disponible», no como error.
4. Se recorren las tablas estándar y después las del adaptador, con los mismos límites y estados por tabla (`ok`, `unavailable`, `truncated`, `error`, `skipped`).
5. Si el adaptador tiene `snmp.contexts`, se hacen las lecturas por VLAN (§4.1).
6. Al final se leen las tablas marcadas `last` (las rutas).
7. El adaptador interpreta todo. Si su `normalize()` lanza un error o devuelve algo sin `system`, se usa el genérico sobre las mismas lecturas y queda registrado en `adapter.fallback`: `{ from: <id>, reason: 'normalize-failed' }`.

### 4.1 Lecturas por contexto de VLAN (desde 15.5)

Algunos equipos dan ciertas tablas por VLAN. Por ejemplo, en Cisco la tabla de reenvío de BRIDGE-MIB de cada VLAN.

- **Cómo se pide:** `snmp.contexts(reading)` devuelve qué tablas leer en cada VLAN. `contextPlan` lo valida: VLAN de 1 a 4094 sin repetir, claves y OID válidos y, como máximo, 128 VLAN (`MAX_CONTEXTS`). Lo inválido se descarta.
- **Cómo se lee:**
  - con SNMPv3, con el contexto `vlan-<id>`;
  - con SNMPv2c, con la comunidad indexada `comunidad@<id>`. El cliente la arma para esa consulta y vuelve a la comunidad sola al terminar. La comunidad indexada nunca se guarda ni se registra.
- **Límites:** son los mismos de toda la lectura. Las lecturas por VLAN suman al mismo límite total de valores.
- **Cuándo se detiene:**
  - si la credencial no tiene permiso en un contexto, no se prueban los demás, porque fallarían igual. El resto de la lectura del equipo sigue;
  - después de tres VLAN seguidas con error;
  - una VLAN con error no frena a las demás.
- **Qué queda registrado:** la tabla `vlanContexts` de la lectura: `{ status, values, reason?, contexts, read, failed, dropped?, mib: 'BRIDGE-MIB' }`. Si `snmp.contexts` lanza un error, queda `{ status: 'error', reason: 'contexts-failed' }` y la lectura sigue.
- **Qué recibe `normalize`:** `raw.contexts` = `[{ vlan, walks }]`, con la misma forma que `raw.walks`.

## 5. Qué queda registrado

Cada equipo leído guarda `adapter`: `{ id, name, version, score, reason, fallback? }`. Queda en dos lugares:

- en el resumen de la corrida (`discovery_runs.details.targets[].adapter`);
- en la observación (`observations.data.adapter`).

La pantalla **Consultas anteriores** del panel SNMP muestra el adaptador de cada equipo, y avisa si hubo que usar el genérico.

Las consultas hechas antes de 1.6.0 no tienen ese campo: se leen igual y se interpretan con el genérico.

## 6. Modelo unificado

`services/intel/model.js` (`toUnified`, desde 15.2) convierte cada lectura guardada al modelo unificado. Es igual para todos los fabricantes y está descrito en la §4 de la especificación.

- **Se calcula al leer**, no se guarda. Las lecturas anteriores a 1.6.0 se convierten igual: quedan con el adaptador genérico, marcado `legacy`.
- **Un dato que no se leyó queda en `null`.** El motivo está en `provenance` de su bloque:
  - `ok`, `partial`, `error`, `truncated`;
  - `skipped`, si se salteó por la credencial, el límite o la falta de respuesta;
  - `unavailable`, si el equipo no lo tiene;
  - `not-read`, si V-RAPTOR todavía no lo lee.
- **Fuentes:** van con el nombre de la MIB (`snmp:IF-MIB`, …). Las tablas propias del adaptador aparecen en `provenance.adapterTables`.
- **Desde 15.5,** la lectura que devuelve un adaptador puede sumar:
  - `sources`: qué tablas propias dieron cada dato, `{ vlans, vlanCurrent, portVlans, fdb, neighbors: [claves] }`. Esas tablas cuentan en la procedencia del bloque y en el perfil de capacidades;
  - `portVlans`: el modo de cada interfaz, `[{ ifIndex, mode, nativeVlan, allowedVlans }]`. Tiene prioridad sobre lo que se deduce de Q-BRIDGE;
  - `interfaces[].classHint`: la clase de la interfaz, si el nombre del fabricante la dice mejor que `ifType`;
  - `fdb[].ifIndex`: la interfaz de cada entrada, cuando el puerto de bridge cambia entre VLAN;
  - `vendorNeighbors`: vecinos de una tabla propia del fabricante. Si el mismo vecino ya está por LLDP (misma MAC de chasis), no se repite;
  - `vendorDetails`: datos propios del fabricante sin lugar en el modelo común. Van en `device.vendorDetails`.
- **VLAN:** el campo `trunkPorts` de 15.4 pasó a ser `trunkInterfaces`, con `ifIndex` en lugar de puertos de bridge.
- **Desde 15.3:**
  - el equipo lleva fabricante, modelo, firmware, sistema y número de serie, y su detalle en `device.identity` (§7);
  - `provenance.device.entity` indica si se leyó ENTITY-MIB;
  - el modelo suma `capabilities`, el perfil de capacidades (§8).
- **Desde 15.4** (§9):
  - cada interfaz suma MTU, dúplex, contadores, `parentIndex`, `members` y `aggregateIndex` (pila), modo, VLAN nativa y VLAN permitidas;
  - cada VLAN suma sus cuatro clases y los troncales que la llevan;
  - cada entrada de reenvío suma `locates` (si ubica un equipo), y el modelo suma `fdbAge`;
  - `routes` y `routing` (resumen de rutas);
  - `findings`: los hallazgos del equipo.
  - `toUnified` acepta `now` (milisegundos) y `staleDays` (N-D7) para la antigüedad. Sin `now`, la antigüedad no se calcula.
- **Desde 15.9.3.1** (decisión A-D2, `services/intel/api-merge.js`), `toUnified(lectura SNMP o null, { api })` suma la última lectura por API del equipo:
  - `readings`: `{ snmp, api }`, de qué lecturas sale el modelo (la de API con su fecha, versión, puerto, adaptador, VDOM y notas);
  - identificación: la API como fuente confirmada, después de SNMP (§7);
  - cada interfaz suma `zone`, `role`, `vlan`, `source` (`snmp`, `snmp+api` o `api`) y `apiFields` (qué completó la API). Se unen por índice SNMP o por nombre; lo de SNMP manda;
  - direcciones, vecinos, rutas, ARP y reenvío salen de la API solo si SNMP no los leyó con datos; si no, la ruta de la API queda como fuente adicional en `provenance`;
  - `firewall`: `{ zones, policies, sources, addresses }`, tal cual y en su orden. `addresses` (desde 15.10.1) son las direcciones de las interfaces según la propia API, aunque el bloque de direcciones salga de SNMP: con ellas se relacionan las zonas con los segmentos. La función `firewall` se suma al equipo;
  - `ssids` (desde 15.10.2): los SSID que dio la API, tal cual; los usa el análisis del aislamiento de invitados;
  - con la lectura SNMP en null, el modelo sale solo de la API, con el adaptador que respondió;
  - los hallazgos (`findings`) siguen saliendo solo de lo leído por SNMP.

## 7. Identificación

`identify(reading)` (desde 15.3) da cinco campos: fabricante, modelo, firmware, sistema operativo y número de serie. Cada uno es `{ value, source, certainty, sources, others }` o `null` si ninguna fuente lo da. Las fuentes, de mayor a menor prioridad:

| Fuente | Da | Certeza |
| --- | --- | --- |
| `snmp:sysObjectID` | Fabricante, por el número de empresa, si está en `enterprises.js` | Confirmada |
| `snmp:ENTITY-MIB` | Del chasis principal: fabricante (`entPhysicalMfgName`), modelo, firmware, versión de software (sistema) y número de serie | Confirmada |
| `identityHints` del adaptador (desde 15.5) | Lo leído tal cual de un objeto de la MIB del fabricante (por ejemplo, `snmp:JUNIPER-MIB`) | Confirmada |
| `identityHints` del adaptador | Lo que el adaptador interpreta de `sysDescr` o de un texto libre | Probable |
| API | Desde 1.7.0 | Confirmada |

- **Chasis principal:** la entrada de clase `chassis` que no está dentro de otra; si hay varias, la de menor índice. En una pila hay un chasis por miembro, y `chassisCount` dice cuántos.
- **Si dos fuentes no coinciden**, el campo toma la de mayor prioridad y la otra queda en `others`. La correlación (15.6) las convierte en discrepancias. Para el fabricante, «Juniper Networks» y «Juniper Networks, Inc.» son el mismo: lo decide el `pattern` de la tabla de empresas.
- **`identityHints`:** lista de `{ field, value, source, certainty }` que `normalize()` puede devolver. `field` es uno de los cinco campos; cualquier otro se ignora. Una pista es confirmada solo si dice `certainty: 'confirmed'` y su fuente es `snmp:<MIB>` (no `snmp:sysDescr`). Cualquier otra es probable.
- **Tabla de empresas** (N-D9): solo Cisco (9), HP (11), Juniper (2636), TP-Link (11863), Fortinet (12356), Aruba (14823), MikroTik (14988), Ubiquiti (41112) y Hewlett Packard Enterprise (47196). Está copiada del registro de IANA del 2026-12-12. Broadcom (4413) no está a propósito: hay switches de varias marcas que informan el número del fabricante del chip. Para el resto de las empresas se muestra el número (T-D2).

## 8. Perfil de capacidades

`capabilityProfile(reading, { adapter, apiCredential, api, apiAdapter })` (desde 15.3; `api` desde 15.9.3.1) da el estado de diez capacidades, con su motivo y su fuente:

- SNMP;
- LLDP y CDP;
- API;
- interfaces y VLAN;
- tablas MAC;
- ARP;
- rutas;
- firewall.

| Estado | Cuándo, con SNMP |
| --- | --- |
| `verified` | Alguna tabla de la capacidad se leyó con datos (aunque sea en parte, por el límite). Para LLDP, también si el equipo tiene datos locales de LLDP sin vecinos |
| `unverified` | Solo la da el adaptador, con la fuente de esa expectativa |
| `unsupported` | El equipo respondió `noSuchObject` a un escalar de la MIB: `lldpLocChassisId` (LLDP) o `dot1dBaseNumPorts` sin puertos de bridge (tablas MAC) |
| `disabled` | Ningún puerto recibe LLDP (`lldpPortConfigAdminStatus`) |
| `no-credentials` | El adaptador tiene API y no hay credencial cargada (API y firewall, desde 1.7.0) |
| `unreachable` | Sin respuesta, credencial rechazada o sin permiso para la tabla |
| `unknown` | Todo lo demás. **Una tabla vacía es desconocida:** SNMP no distingue una tabla vacía de una que el equipo no tiene |

- **Rutas** (desde 15.4): como las demás tablas. Si el equipo informa más de 2000 rutas, la tabla no se lee, pero la capacidad queda `verified`: la cantidad informada prueba que tiene rutas.
- **Tablas del adaptador** (desde 15.5): las que el adaptador declara en `sources` cuentan para las VLAN y las tablas MAC como las estándar, con su MIB como fuente.
- **Tablas MAC por VLAN** (desde 15.5): con `vlanContexts` leída con datos, la capacidad queda `verified` con cuántas VLAN se leyeron. Si la credencial no tiene permiso en los contextos o el equipo no responde en ellos, queda `unreachable` con el motivo.
- **Firewall:** se lee solo por API.
- **Con la última consulta por API** (desde 15.9.3.1):
  - `api`: verificada con la ruta del sistema; no accesible si la última consulta falló por credencial, permiso, TLS o conexión, aunque haya una lectura anterior;
  - `firewall`: verificada si se leyeron zonas o políticas; no soportada con 404 o una versión no contemplada; no accesible con 401 o 403. Sale de `routeStatus` y de los `blocks` de cada ruta (§12);
  - las demás capacidades que SNMP no verificó y la API leyó con datos quedan verificadas, con la fuente `api:<ruta>`.
- **Lecturas anteriores a 1.6.0:** no tienen el estado de cada tabla; el SNMP queda verificado y el resto desconocido.
- **`capabilities()` del adaptador:**
  - solo cambia capacidades que la lectura deja en `unknown`;
  - nunca puede dar `verified`;
  - un `unverified` sin `source` se ignora;
  - si la función lanza un error, se ignora y el perfil queda igual.

## 9. Analizadores

Desde 15.4 (§6 de la especificación). Son funciones puras sobre la lectura y el modelo unificado los usa al leer.

### 9.1 Lecturas que agregan

| Tabla (clave) | MIB | Qué da |
| --- | --- | --- |
| `ifTable` (columnas nuevas) | IF-MIB | MTU, errores y descartes de entrada y de salida |
| `ifHCCounters` | IF-MIB (`ifXTable`) | Contadores de 64 bits: octetos y paquetes (unicast, multicast y broadcast) |
| `ifCounters` | IF-MIB (`ifTable`) | Contadores de 32 bits; se leen solo si no hay de 64 |
| `ifStackTable` | IF-MIB | Qué interfaz va sobre cuál (solo las filas activas) |
| `dot3StatsTable` | EtherLike-MIB | Dúplex (`dot3StatsDuplexStatus`) |
| `dot1qVlanCurrentTable` (columnas nuevas) | Q-BRIDGE-MIB | Puertos de salida y sin etiqueta de cada VLAN activa, y su estado |
| `inetCidrRouteTable` | IP-FORWARD-MIB | Rutas IPv4 e IPv6: destino, prefijo, siguiente salto, interfaz, tipo, protocolo y métrica |
| `ipCidrRouteTable` | IP-FORWARD-MIB | Rutas IPv4, la tabla anterior; solo si la actual no tiene datos |

- **Corrección:** `dot1qVlanFdbId` es la columna 3 de `dot1qVlanCurrentTable` (RFC 4363). Hasta 1.5.0 se leía la 4, que es la lista de puertos. Por eso, con un equipo real, la VLAN de cada MAC quedaba desconocida. El agente de prueba tenía el mismo error, así que las pruebas no lo detectaban.
- **Contadores:** se guardan como texto decimal, porque un Counter64 no entra exacto en un número de JavaScript. Los paquetes son la suma de unicast, multicast y broadcast; si falta alguno, quedan en `null`.
- **Rutas:** se leen al final, después de las tablas del adaptador. Si `inetCidrRouteNumber` (o `ipCidrRouteNumber`) informa más de `MAX_ROUTES` (2000), la tabla no se lee: queda `skipped` con el motivo `too-large` y la cantidad. El protocolo se guarda con el nombre del registro de IANA, salvo `local`, que queda como `connected`, y `netmgmt`, que queda como `static`.

### 9.2 Interfaces

- **Clase:** primero por `ifType`. Una interfaz que va sobre una física o sobre un agregado pasa a ser `logical`, salvo que sea una VLAN.
- **Pila:** `parentIndex` es la interfaz de la que depende (si es una sola). Un agregado lista sus miembros en `members`, y cada miembro lo indica en `aggregateIndex`.
- **Modo:**
  - un puerto de bridge es `access`, `trunk` o `unknown`, según §9.3;
  - una interfaz física, lógica o agregada con dirección IP y que no es puerto de bridge es `routed`;
  - en las demás, el modo no aplica (`null`).
- **Proporción de errores:** errores o descartes sobre los paquetes de la misma dirección. Solo con al menos 1000 paquetes: con menos, un error suelto daría un porcentaje alto sin significado.

### 9.3 VLAN

- **Pertenencia de cada puerto:** sale de las VLAN activas si esa tabla trae puertos; si no, de las configuradas.
- **Modo del puerto:**
  - troncal si lleva alguna VLAN con etiqueta. Su VLAN nativa es el PVID; sin PVID, la única VLAN sin etiqueta;
  - acceso si lleva una sola VLAN y sin etiqueta;
  - desconocido en cualquier otro caso. Por ejemplo, si lleva varias VLAN sin etiqueta o si no hay datos de Q-BRIDGE.
- **Clases:** `configured`, `active`, `trunkInterfaces` (los `ifIndex` de los troncales que la llevan, con etiqueta o como nativa) y `trafficObserved` con `macCount`. Cada una es `true`, `false` o `null`. Queda en `false` solo si la tabla de esa clase se leyó con datos. Si ninguna entrada de reenvío tiene VLAN (por ejemplo, con solo BRIDGE-MIB), el tráfico por VLAN es `null`.

### 9.4 Tabla de reenvío

- **Estado:** `learned`, `static` (`mgmt` en la MIB), `self` u `other`. Las entradas `invalid` se descartan.
- **`locates`:** solo las entradas `learned`, `other` o sin estado ubican equipos, como en 1.3.0.
- **Antigüedad:** `forwardingAge` da la edad en días y si la lectura ya es histórica. El umbral es de 7 días, configurable de 1 a 90 (N-D7).
- **Varias lecturas del mismo switch:** `latestLocations` da la ubicación más reciente de cada MAC, y la anterior si estaba en otro puerto. La pantalla, el plan y la comparación las usan desde 15.6.

### 9.5 Rutas

`routingSummary` da:

- las redes conectadas, por la tabla de rutas y por las direcciones del equipo;
- los gateways por omisión;
- las subredes que el equipo enruta hacia otro, con su protocolo.

Las rutas `reject` y `blackhole` no cuentan.

### 9.6 Hallazgos

`deviceFindings` usa la forma de los hallazgos de Seguridad. Desde 15.6.3 están en esa pestaña, junto con el de velocidades distintas en las dos puntas de un enlace, que sale de la discrepancia de la correlación mientras esté abierta o revisada.

| Regla | Cuándo | Severidad |
| --- | --- | --- |
| `interface-errors` | Interfaz activa con más del 1 % de errores o descartes (con al menos 1000 paquetes) | Media con errores; baja con solo descartes |
| `interface-half-duplex` | Interfaz activa en dúplex medio a 100 Mb/s o más | Media |
| `trunk-without-neighbor` | Troncal activo sin vecino. Solo si LLDP o CDP se leyeron; es probable si algún vecino no se pudo asociar a una interfaz | Baja |

- La huella de cada hallazgo es `<regla>:<IP>:<ifIndex>`.
- Los contadores son acumulados desde el arranque del equipo, así que una lectura sola no dice si los errores son recientes. La limitación del hallazgo lo aclara.
- El hallazgo de velocidades distintas en las dos puntas de un enlace necesita los dos equipos: se agrega con la correlación (15.6).

### 9.7 Correlación entre equipos (desde 15.6)

`services/intel/correlate.js` (`correlate`) cruza la última lectura de cada equipo, ya en el modelo unificado. Es pura y se calcula al leer.

- **Lecturas:** la última SNMP y, desde 15.9.3.1, la última por API de cada IP (`apiReadings`), unidas en un solo modelo por IP. Una IP leída solo por API también es un equipo leído; una IP con intentos por API fallidos y sin lectura, no.
- **Asociación con el inventario:** por IP de administración, MAC de chasis o MAC de una interfaz (`matchedBy`). Dos lecturas del mismo equipo por IP distintas se reconocen por el número de serie confirmado o la MAC de chasis (`sameAs`).
- **Enlaces:** los que informan LLDP, CDP o la tabla de vecinos del fabricante. Se agrupan por pareja de equipos e interfaces, así que el informe de los dos extremos o de los dos protocolos queda en un solo enlace con todas sus evidencias (`{ source, method, origin, runId, observedAt, detail }`).
- **Clase de evidencia:**
  - **corroborada:** un protocolo de vecinos más otra fuente independiente: el otro extremo, o la MAC del otro extremo aprendida en ese mismo puerto (o en su agregado). LLDP y CDP del mismo extremo no son independientes: el enlace queda confirmado;
  - **confirmada:** una sola fuente directa;
  - **desconocida:** hay un vecino, pero sin nombre, MAC ni dirección;
  - **inferida:** los enlaces que salen solo de la tabla de reenvío. Los sigue armando `applySnmp` (1.3.0), con su certeza.
  - Los puertos con MAC aprendidas que ningún equipo del inventario ni ningún equipo leído reconoce, y sin vecino, van a `unknownPorts` como desconocidos.
- **Tipo de enlace:** `switch-switch`, `router`, `firewall`, `access-point`, `end-device` u `other`. Sale del tipo del inventario, de las funciones de la lectura o de las capacidades que anuncia el vecino. Si alguna punta es troncal, el enlace lleva sus VLAN permitidas: las de las dos puntas, o las de la que se conoce.
- **Capa lógica:** gateways por interfaz de VLAN o subinterfaz (la VLAN es confirmada en una SVI como `Vlan20` y probable en `irb.20` o `ge-0/0/1.20`) y las subredes que enruta cada equipo.
- **Discrepancias:** cada una con su huella, las dos versiones y su fuente. Su estado (`open`, `reviewed`, `expected`, `false-positive`) lo da el usuario y se guarda por huella en `intel_discrepancies`.

| Tipo | Cuándo |
| --- | --- |
| `neighbor-port-mismatch` | Un vecino por LLDP o CDP en un puerto y la MAC de su chasis aprendida en otro puerto que no es del mismo agregado ni de otro enlace con ese vecino |
| `identity-mismatch` | Dos fuentes **confirmadas** dan distinto fabricante, modelo, firmware, sistema o número de serie. Una fuente probable distinta no es discrepancia |
| `link-speed-mismatch` | Las dos puntas activas de un enlace con velocidades distintas |
| `native-vlan-mismatch` | Dos troncales enfrentados con distinta VLAN nativa |
| `allowed-vlans-mismatch` | Una VLAN permitida en una punta de un troncal y no en la otra |
| `neighbor-name-mismatch` | El nombre que anuncia un vecino no leído no es el nombre DNS o NetBIOS del inventario (se compara sin el dominio) |

La diferencia entre la VLAN que declaró el usuario y la observada sigue en la segmentación (`vlan-mismatch`, fase 12).

**Vecinos leídos por API en el mapa (15.9.3.2).** Un enlace que solo informa un vecino leído por API (evidencia `API (vecinos LLDP)`) entre dos equipos del inventario se suma al mapa como conexión física confirmada, aunque `applySnmp` no lo tenga; si SNMP ya dibuja ese par, no se repite.

**En el inventario y el mapa (15.6.2).** `topo:listDevices` agrega a cada equipo leído un resumen (`intel`): identificación con fuente y certeza, adaptador, capacidades, antigüedad de la tabla de reenvío, interfaces unificadas y VLAN. `buildTopologyModel` recibe la correlación y, por cada pareja de equipos del inventario, suma a los enlaces LLDP y CDP de `applySnmp` su clase de evidencia (confirmada si la correlación no tiene el enlace), tipo, troncal, evidencias y discrepancias; los enlaces que salen solo de la tabla de reenvío quedan como inferidos. El mapa marca solo las discrepancias abiertas o revisadas.

## 10. Cómo agregar un fabricante

1. Si el fabricante no está en `enterprises.js`, agregar su número copiado del registro de IANA y actualizar la fecha.
2. Crear `src/services/intel/adapters/<id>.js` con el objeto del contrato. No puede importar `net-snmp`, `electron`, `node:net`, `node:dgram`, `node:http(s)`, `node:tls`, `node:fs`, `node:child_process` ni nada de `persistence/`, `main/` o `platform/`. Lo verifica una prueba.
3. Agregarlo a `VENDOR_ADAPTERS` en `registry.js`.
4. Pruebas unitarias de `match()`, `normalize()` y `capabilities()` con muestras (ver `tests/unit/intel-adapters.test.js`). Las muestras armadas desde documentación se marcan como **sintéticas**.
5. Anotarlo en la [matriz de compatibilidad](compatibilidad.md) como «sin probar con equipo real» hasta que se pruebe uno.

## 11. Adaptadores incluidos

| Adaptador | Desde | Estado |
| --- | --- | --- |
| `generic-snmp`: SNMP genérico (MIB estándar) | 1.6.0 (15.1) | Es la lectura de 1.3.0. Probado con el agente de prueba local; **sin probar con equipo real** (pendiente desde 1.3.0) |
| `juniper`: Juniper Junos (SNMP y, desde 15.9.1, API REST) | 1.6.0 (15.5) | Muestras sintéticas de SNMP y de la API; **sin probar con equipo real** |
| `fortinet`: Fortinet FortiGate (SNMP y, desde 15.9.2, API REST) | 1.6.0 (15.5) | Muestras sintéticas de SNMP y de la API; **sin probar con equipo real** |
| `cisco`: Cisco IOS / IOS XE (SNMP) | 1.6.0 (15.5) | Muestras sintéticas y un cliente falso para los contextos; **sin probar con equipo real** |
| `mikrotik`: MikroTik RouterOS (SNMP) | 1.6.0 (15.5) | Muestras sintéticas; **sin probar con equipo real** |

Las muestras se armaron a mano con la forma que documentan las MIB de cada fabricante. No se capturaron de un equipo real (N-D8). Lo probado por fabricante, modelo y firmware está en la [matriz de compatibilidad](compatibilidad.md). Los OID se verificaron contra las MIB publicadas por cada fabricante, en la copia del repositorio de LibreNMS.

### 11.1 Qué lee cada uno

Todos leen además lo estándar, como el genérico. Lo que dice `sysDescr` es siempre probable.

| Adaptador | Elige con | Lee además | Da |
| --- | --- | --- | --- |
| `juniper` | Empresa 2636 (80); `sysDescr` con «Juniper Networks» (40) | JUNIPER-MIB (2024-02-06): `jnxBoxDescr`, `jnxBoxSerialNo`, `jnxBoxRevision` | Número de serie confirmado. Modelo probable (`jnxBoxDescr` puede ser una descripción, no el modelo exacto, y el de `sysDescr`). Junos probable, de `sysDescr`. Clase de las interfaces por el nombre de Junos. `vendorDetails`: descripción y revisión del chasis |
| `fortinet` | Empresa 12356 (80) | FORTINET-CORE-MIB: `fnSysSerial`. FORTINET-FORTIGATE-MIB (2025-04-04): `fgSysVersion`, `fgVdNumber`, `fgHaSystemMode` | Número de serie y FortiOS confirmados. `vendorDetails`: modo de alta disponibilidad y cantidad de VDOM. El modelo sale de ENTITY-MIB, no de `fgModel` (un OID por modelo) |
| `cisco` | Empresa 9 (80); `sysDescr` con «Cisco IOS» o «Cisco NX-OS» (40) | CISCO-VTP-MIB: `vtpVlanTable` y `vlanTrunkPortTable`. CISCO-VLAN-MEMBERSHIP-MIB: `vmVlan`. BRIDGE-MIB por VLAN (§4.1) | VLAN configuradas y su estado (solo las Ethernet; una suspendida no es activa). Modo de cada interfaz: troncal con VLAN nativa y permitidas, o acceso. Tabla de reenvío de cada VLAN operativa, con su VLAN e interfaz. Sistema (IOS, IOS XE, IOS XR, NX-OS) probable, de `sysDescr` |
| `mikrotik` | Empresa 14988 (80); `sysDescr` que empieza con «RouterOS» (40) | MIKROTIK-MIB (2026-07-07): `mtxrLicVersion`, `mtxrSerialNumber`, `mtxrFirmwareVersion` y la tabla de vecinos | RouterOS, número de serie y firmware confirmados. Modelo probable, de `sysDescr`. Vecinos de RouterOS (MNDP, CDP y LLDP juntos), sin interfaz local |

Precisiones:

- **Cisco:**
  - si el equipo también tiene Q-BRIDGE-MIB, valen sus VLAN y no se hacen lecturas por VLAN;
  - un troncal suele permitir de 1 a 4094: se guardan solo las VLAN permitidas que existen en VTP. Sin la tabla de VTP, las permitidas quedan sin determinar;
  - el número de puerto de bridge puede cambiar entre VLAN, así que cada entrada guarda su `ifIndex`.
- **MikroTik:** la interfaz local de cada vecino (`mtxrNeighborInterfaceID`) es un índice propio de RouterOS. No está verificado que coincida con `ifIndex`, así que el vecino queda sin interfaz local. `mtxrNeighborSoftwareID` (el identificador de licencia del vecino) no se lee.

### 11.2 Fabricantes sin adaptador

TP-Link, HPE/Aruba y Ubiquiti no tienen adaptador. Se identifican por el número de empresa de IANA y por ENTITY-MIB (§7), y se leen con el genérico.

Límites de la identificación:

- **Muchos equipos no informan su empresa en `sysObjectID`.** Algunos Ubiquiti y otros informan el OID de net-snmp (8072), y varios switches informan el de Broadcom (4413), el fabricante del chip. En esos casos el fabricante queda sin identificar, salvo que ENTITY-MIB lo diga. Ninguno de los dos números está en la tabla de empresas a propósito.
- Con el OID de net-snmp, Juniper, Cisco y MikroTik todavía se pueden elegir por `sysDescr`, con puntaje 40.
- **El modelo y la versión** salen solo de ENTITY-MIB. Si el equipo no la tiene, quedan vacíos.

## 12. Consulta por API (desde 15.9.1)

Las APIs de los equipos se leen solo con GET, con la huella TLS aceptada (E-D1) y con una credencial de API de solo lectura. Lo hace `services/api/run.js` con el cliente de `services/api/client.js`. El adaptador solo declara las rutas e interpreta lo recibido.

### 12.1 Cómo se lee un equipo

1. **La primera ruta** (`routes[0]`) da la versión. Si falla, el equipo queda `failed` y no se pide nada más.
2. **`plan(cuerpo de la primera)`** dice qué otras rutas leer. Las declaradas que no están en el plan quedan `unsupported-version` («No soportada en esta versión»), sin pedirlas. Si `plan` lanza un error, se leen todas.
3. **Las demás** se piden de a una, con la pausa del cliente y los parámetros que declara cada ruta. Una ruta con error no frena a las demás. Los motivos que fallarían igual en todas cortan el equipo, y las rutas que faltan quedan `not-read` con ese motivo:
   - credencial rechazada;
   - huella distinta, sin huella o certificado vencido;
   - error de TLS;
   - sin conexión.
4. **`normalize`** recibe solo lo que respondió. Si lanza un error o devuelve algo sin `system`, el equipo queda parcial y sin datos (`normalize-failed`).

Estado de cada ruta (`routeStatus`):

| Estado | Cuándo |
| --- | --- |
| `ok` | Respondió y el adaptador la interpretó |
| `error` | El cliente dio un error: `reason` es su motivo (`not-found` es «No soportada», `forbidden` es «sin permiso para esa ruta»…) y `httpStatus`, el código si es otro |
| `unrecognized` | Respondió, pero con una forma que el adaptador no reconoce (`notes` de la lectura) |
| `unsupported-version` | El plan no la incluye para esa versión |
| `not-read` | No se pidió porque la primera falló o algo cortó el equipo |

El estado del equipo es `ok` si todas las rutas del plan quedaron `ok`. Es `partial` si la primera respondió pero alguna otra no, y `failed` si la primera no respondió.

### 12.2 La lectura de API

Es lo que devuelve `normalize` y lo que se guarda en la observación (`method = 'api'`), junto con `status`, `port`, `adapter`, `version` y `routeStatus`. Cada bloque es `null` si su ruta no respondió o no se reconoció: nunca se supone un dato.

| Campo | Forma |
| --- | --- |
| `schema` | 1 |
| `system` | `{ name, model, version, serial, … }` |
| `identityHints` | Como en SNMP (§7), con la fuente `api:<ruta>` y certeza confirmada |
| `interfaces` | `{ name, snmpIndex, class, parent, vlan, members, descr, adminStatus, operStatus, speedMbps, duplex, mtu, mac, zone, addresses: [{ ip, prefix }], counters }`. `parent` es el nombre de la física de la que depende; `vlan`, el número de una interfaz VLAN; `members`, las de un agregado. FortiOS suma `role` (`lan`, `wan`, `dmz`…). Los contadores son texto decimal, como en SNMP |
| `neighbors` | `{ protocol: 'lldp', localPortName, remoteChassisIdSubtype, remoteChassisId, remotePortIdSubtype, remotePortId, remotePortDesc, remoteName, managementAddresses }`. Los subtipos usan los nombres de LLDP-MIB |
| `routes` | `{ table, dest, prefix, nextHop, interface, proto, type, preference, metric }`. El protocolo usa los nombres de SNMP (`connected`, `static`, `ospf`…). Una ruta de descarte es `blackhole` |
| `arp` | `{ ip, mac, interface }` |
| `fdb` | `{ mac, vlanName, vlan, interface, status }` |
| `vlans` | `{ id, name, interfaces: [{ name, tagged }] }` |
| `zones` | `{ name, interfaces }` |
| `policies` | `{ order, name, id, global, fromZones, toZones, sources, destinations, services, action, vendorAction, enabled, log, nat }`, tal cual y en su orden (§6.5 de la especificación). `action` es `permit`, `deny` o null; `vendorAction`, la del equipo tal cual. `log` y `nat` son null si la respuesta no lo dice. FortiOS suma `logMode` |
| `ssids` | (desde 15.10.2) `{ name, ssid, security, vlan, clientIsolation, broadcast }`: los SSID de los AP administrados. `clientIsolation` es el aislamiento entre clientes del mismo SSID; null si la respuesta no lo dice. Solo FortiOS; en Junos, null |
| `sources` | Qué ruta dio cada bloque (`api:<ruta>`) |
| `notes` | `{ block, path?, reason, count?, version? }`: `unrecognized`, `too-large` (más de 2000 rutas, no se guarda ninguna, como en SNMP), `truncated` (más de 10 000 filas en una lista) o `untested-version` (FortiOS posterior a 7.6) |

Desde 15.9.3.1 lo leído por API se suma al modelo unificado (§6, decisión A-D2).

**`blocks` de una ruta** (desde 15.9.3.1): los bloques de la lectura que da (`system`, `interfaces`, `neighbors`, `routes`, `arp`, `fdb`, `vlans`, `zones`, `policies` y, desde 15.10.2, `ssids`). Opcional; el perfil de capacidades lo usa para decir por qué falta un bloque (§8).

### 12.3 Junos (`junos-api.js`)

API REST de Junos (`system services rest https`), puerto 3443 por omisión, autenticación Basic con un usuario de clase `read-only`. Diez RPC por GET, sin parámetros y sin tabla por versión:

| Ruta | Da |
| --- | --- |
| `/rpc/get-software-information` | Nombre, modelo y versión de Junos. Va primero. Con dos motores de ruteo, la del primero |
| `/rpc/get-chassis-inventory` | Número de serie y descripción del chasis |
| `/rpc/get-interface-information` | Interfaces físicas y lógicas, con el índice SNMP, la zona y las direcciones |
| `/rpc/get-lldp-neighbors-information` | Vecinos LLDP (la interfaz local en `lldp-local-port-id` o, en versiones anteriores, `lldp-local-interface`) |
| `/rpc/get-route-information` | La ruta activa de cada destino, de todas las tablas |
| `/rpc/get-arp-table-information` | ARP |
| `/rpc/get-ethernet-switching-table-information` | Tabla de reenvío (ELS o la forma anterior); solo en modo de switching |
| `/rpc/get-vlan-information` | VLAN con sus interfaces (ELS o la forma anterior) |
| `/rpc/get-zones-information` | Zonas de seguridad con sus interfaces |
| `/rpc/get-firewall-policies` | Políticas de seguridad por par de zonas y globales, en orden |

- **Formato:** el JSON de Junos envuelve cada valor: `{"host-name":[{"data":"srx"}]}`. `text`, `list` y `first` lo leen.
- **Identificación:** modelo y Junos de `get-software-information`, número de serie de `get-chassis-inventory`, confirmados.
- **Zona de una interfaz:** la de `get-zones-information`; si esa ruta no respondió, `logical-interface-zone-name` de `get-interface-information`.
- **Muestras sintéticas** en `tests/fixtures/api/junos/` (no capturadas de un equipo real).

### 12.4 FortiOS (`fortios-api.js`)

API REST de FortiOS, puerto 443 por omisión, con un administrador de API de perfil de solo lectura y hosts de confianza. El token va en `Authorization: Bearer`, nunca en la URL. Ocho rutas por GET, todas con `?vdom=`: el de la credencial o `root`.

| Ruta | Da |
| --- | --- |
| `/api/v2/monitor/system/status` | Nombre, modelo, número de serie y versión. Va primero |
| `/api/v2/cmdb/system/interface` | Configuración de las interfaces: tipo, VLAN e interfaz padre, miembros, dirección, rol, alias y descripción, MTU y VDOM |
| `/api/v2/monitor/system/interface` | Estado, velocidad, dúplex, MAC y contadores |
| `/api/v2/cmdb/system/zone` | Zonas con sus interfaces |
| `/api/v2/cmdb/firewall/policy` | Políticas en orden |
| `/api/v2/monitor/router/ipv4` | Rutas IPv4 activas |
| `/api/v2/monitor/network/lldp/neighbors` | Vecinos LLDP |
| `/api/v2/monitor/network/arp` | ARP |
| `/api/v2/cmdb/wireless-controller/vap` | (desde 15.10.2, F-D4) SSID de los AP administrados: VLAN, seguridad y aislamiento entre clientes (`intra-vap-privacy`). **A verificar con un FortiGate real**; con 404 queda «No soportada» |

- **Envoltura:** solo se interpreta una respuesta con `status: 'success'` y `results`. El número de serie y la versión salen de la envoltura de `system/status`; el modelo es `model_name-model_number` (por ejemplo, FortiGate-60F).
- **Versiones (A-D3):** de 7.0 a 7.6, todas las rutas. Antes de 7.0 o sin versión reconocible, solo el estado. Después de 7.6, todas, con la nota `untested-version`.
- **Interfaces:** se dejan las del VDOM leído. La configuración y el estado se unen por nombre; sin estado, quedan sin estado operativo, velocidad ni contadores. La clase sale del tipo: `hard-switch` y `switch` son `bridge`; `aggregate` y `redundant`, `aggregate`; `tunnel` y `ssl`, `tunnel`; `vdom-link`, `virtual`. El dúplex (1 completo, 0 medio) está **sin verificar con un equipo real**.
- **Políticas:** `accept` es `permit` y `deny` es `deny`; otra acción (`ipsec`…) queda en null con `vendorAction`. `logtraffic` `all` o `utm` es registro; `disable`, sin registro.
- **LLDP:** sin subtipos en la respuesta. Un valor con forma de MAC queda `macAddress`.
- **No da** tabla de reenvío ni VLAN como bloque: `fdb` y `vlans` quedan en null. Las VLAN están en las interfaces.
- **Las rutas salen de guías y bibliotecas de terceros**, no de la referencia oficial (pide cuenta de desarrollador): cada una queda «a verificar con un FortiGate real».
- **Muestras sintéticas** en `tests/fixtures/api/fortios/` (no capturadas de un equipo real).
