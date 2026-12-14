# Adaptadores de fabricante (Network Intelligence)

> Desde la fase 15, bloque 15.1 (versión objetivo 1.6.0). Especificación: [fase-15-network-intelligence-especificacion.md](fase-15-network-intelligence-especificacion.md) §3.1.

## 1. Para qué sirven

El núcleo de V-RAPTOR no depende de ningún fabricante. Cada fabricante se integra con un **adaptador**, que declara qué leer y cómo interpretarlo.

Un adaptador **nunca**:

- abre conexiones;
- escribe en la base de datos;
- conoce el mapa.

Las lecturas las ejecuta el núcleo con los clientes de solo lectura (`services/snmp/client.js`; para las APIs, desde 15.8, `api/client.js`), con sus límites y su cancelación.

## 2. Dónde están

| Archivo | Qué es |
| --- | --- |
| `src/services/intel/contract.js` | `checkAdapter`: verifica el contrato. `matchResult`: valida el resultado de `match()` |
| `src/services/intel/registry.js` | `createRegistry`: verifica todos los adaptadores al crearse y elige uno por equipo. `VENDOR_ADAPTERS`: los adaptadores de fabricante incluidos en la app (ninguno en 15.1) |
| `src/services/intel/adapters/generic-snmp.js` | Adaptador genérico: las MIB estándar de 1.3.0 (`services/snmp/mibs.js`), sin cambios |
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
| `normalize(raw)` | Sí | Función **pura**: recibe `{ scalars, walks }` y devuelve la lectura interpretada, con la forma de la de 1.3.0 (`interpret` de `mibs.js`, con al menos `system`), más los campos propios del fabricante. Puede sumar `identityHints` (§7). El núcleo la convierte al modelo unificado (§6) |
| `snmp.contexts(reading)` | No | Lecturas adicionales por contexto SNMPv3. Por ejemplo, la tabla de reenvío de cada VLAN en Cisco. El cliente admite el contexto desde 15.3; el núcleo ejecuta estas lecturas **desde 15.5**, con el adaptador de Cisco |
| `capabilities(reading)` | No | Expectativas del fabricante sobre las capacidades que la lectura deja como desconocidas (§8). Función pura |
| `limits` | No | Solo `pauseMs`, `maxRepetitions` y `maxValues`, y solo más estrictos que los globales. **Se aplican desde 15.5** |
| `api.routes` | No | Lista de `{ method: 'GET', path: '/…' }`: rutas fijas, absolutas y sin `..`. **Cualquier método que no sea GET se rechaza.** Se usan desde 15.8 |

Forma de cada tabla de `snmp.tables`:

- `key`: identificador de la tabla;
- `columns`: `{ nombre: OID de la columna }`;
- `fallbackFor` (opcional): la tabla se lee solo si la indicada quedó vacía;
- `skipIfData` (opcional): la tabla no se lee si la indicada tiene datos.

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
5. El adaptador interpreta todo. Si su `normalize()` lanza un error o devuelve algo sin `system`, se usa el genérico sobre las mismas lecturas y queda registrado en `adapter.fallback`: `{ from: <id>, reason: 'normalize-failed' }`.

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

## 7. Identificación

`identify(reading)` (desde 15.3) da cinco campos: fabricante, modelo, firmware, sistema operativo y número de serie. Cada uno es `{ value, source, certainty, sources, others }` o `null` si ninguna fuente lo da. Las fuentes, de mayor a menor prioridad:

| Fuente | Da | Certeza |
| --- | --- | --- |
| `snmp:sysObjectID` | Fabricante, por el número de empresa, si está en `enterprises.js` | Confirmada |
| `snmp:ENTITY-MIB` | Del chasis principal: fabricante (`entPhysicalMfgName`), modelo, firmware, versión de software (sistema) y número de serie | Confirmada |
| `identityHints` del adaptador | Lo que el adaptador interpreta de `sysDescr` (desde 15.5) | Siempre probable |
| API | Desde 1.7.0 | Confirmada |

- **Chasis principal:** la entrada de clase `chassis` que no está dentro de otra; si hay varias, la de menor índice. En una pila hay un chasis por miembro, y `chassisCount` dice cuántos.
- **Si dos fuentes no coinciden**, el campo toma la de mayor prioridad y la otra queda en `others`. La correlación (15.6) las convierte en discrepancias. Para el fabricante, «Juniper Networks» y «Juniper Networks, Inc.» son el mismo: lo decide el `pattern` de la tabla de empresas.
- **`identityHints`:** lista de `{ field, value, source }` que `normalize()` puede devolver. `field` es uno de los cinco campos; cualquier otro se ignora.
- **Tabla de empresas** (N-D9): solo Cisco (9), HP (11), Juniper (2636), TP-Link (11863), Fortinet (12356), Aruba (14823), MikroTik (14988), Ubiquiti (41112) y Hewlett Packard Enterprise (47196). Está copiada del registro de IANA del 2026-12-12. Broadcom (4413) no está a propósito: hay switches de varias marcas que informan el número del fabricante del chip. Para el resto de las empresas se muestra el número (T-D2).

## 8. Perfil de capacidades

`capabilityProfile(reading, { adapter, apiCredential })` (desde 15.3) da el estado de diez capacidades, con su motivo y su fuente:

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
- **Firewall:** se lee solo por API.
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
- **Clases:** `configured`, `active`, `trunkPorts` (los troncales que la llevan, con etiqueta o como nativa) y `trafficObserved` con `macCount`. Cada una es `true`, `false` o `null`. Queda en `false` solo si la tabla de esa clase se leyó con datos. Si ninguna entrada de reenvío tiene VLAN (por ejemplo, con solo BRIDGE-MIB), el tráfico por VLAN es `null`.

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

`deviceFindings` usa la forma de los hallazgos de Seguridad. Se suman a esa pestaña en 15.6.

| Regla | Cuándo | Severidad |
| --- | --- | --- |
| `interface-errors` | Interfaz activa con más del 1 % de errores o descartes (con al menos 1000 paquetes) | Media con errores; baja con solo descartes |
| `interface-half-duplex` | Interfaz activa en dúplex medio a 100 Mb/s o más | Media |
| `trunk-without-neighbor` | Troncal activo sin vecino. Solo si LLDP o CDP se leyeron; es probable si algún vecino no se pudo asociar a una interfaz | Baja |

- La huella de cada hallazgo es `<regla>:<IP>:<ifIndex>`.
- Los contadores son acumulados desde el arranque del equipo, así que una lectura sola no dice si los errores son recientes. La limitación del hallazgo lo aclara.
- El hallazgo de velocidades distintas en las dos puntas de un enlace necesita los dos equipos: se agrega con la correlación (15.6).

## 10. Cómo agregar un fabricante

1. Si el fabricante no está en `enterprises.js`, agregar su número copiado del registro de IANA y actualizar la fecha.
2. Crear `src/services/intel/adapters/<id>.js` con el objeto del contrato. No puede importar `net-snmp`, `electron`, `node:net`, `node:dgram`, `node:http(s)`, `node:tls`, `node:fs`, `node:child_process` ni nada de `persistence/`, `main/` o `platform/`. Lo verifica una prueba.
3. Agregarlo a `VENDOR_ADAPTERS` en `registry.js`.
4. Pruebas unitarias de `match()`, `normalize()` y `capabilities()` con muestras. Las muestras armadas desde documentación se marcan como **sintéticas**.
5. Anotarlo en la matriz de compatibilidad (desde 15.7) como «sin probar con equipo real» hasta que se pruebe uno.

## 11. Adaptadores incluidos

| Adaptador | Desde | Estado |
| --- | --- | --- |
| `generic-snmp`: SNMP genérico (MIB estándar) | 1.6.0 (15.1) | Es la lectura de 1.3.0. Probado con el agente de prueba local; **sin probar con equipo real** (pendiente desde 1.3.0) |
