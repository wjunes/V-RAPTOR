# Fase 15: Network Intelligence Multi-Vendor (especificación)

> Estado: **aprobada** por el usuario (2026-12-13), decisiones N-D1 a N-D9 de la §12 tal como están; bloques 15.1 a 15.7 hechos y **versión 1.6.0** (2026-12-15) en Windows, validada solo con muestras sintéticas y el agente de prueba local; aceptación con equipos reales, revisión visual y Linux pendientes · Versiones objetivo: **1.6.0** (núcleo multi fabricante por SNMP) y **1.7.0** (APIs de solo lectura de Juniper y Fortinet) · Base: 1.5.0 (`58d32a6`) · Amplía [el bloque 11 de la fase 12](fase-12-bloque-11-snmp-especificacion.md) (SNMP)

## 1. Objetivo

Que V-RAPTOR descubra la topología de redes empresariales con más precisión, leyendo los equipos administrables de distintos fabricantes y juntando todo en un único modelo con evidencias.

1. **Identificar cada equipo:** fabricante, modelo, firmware y sistema operativo, con su perfil de capacidades verificado.
2. **Leer más de cada equipo:**
   - interfaces físicas y lógicas;
   - VLAN de acceso y troncales;
   - tablas de reenvío con su antigüedad;
   - vecinos LLDP y CDP;
   - rutas;
   - en los firewalls, zonas y políticas.
3. **Correlacionar con evidencias:** cada enlace y cada dato importante lleva:
   - la fuente, el método, el equipo de origen y la fecha;
   - la clase de la evidencia;
   - las discrepancias entre fuentes, registradas a la vista y nunca resueltas por suposición.
4. **Usarlo en lo que ya existe:**
   - el mapa;
   - la segmentación;
   - el planificador y el plan;
   - la seguridad;
   - la comparación entre relevamientos;
   - el informe para el cliente.
   - Además, un análisis específico del **aislamiento de invitados**.
5. **Arquitectura por adaptadores:** el núcleo no depende de ningún fabricante. Cada fabricante es un adaptador que cumple un contrato común. Agregar un fabricante no obliga a tocar el núcleo.

Siguen vigentes las reglas de siempre:

- **Solo lectura:** V-RAPTOR no modifica ningún equipo, ni por SNMP (sin SET) ni por API (solo consultas, con usuarios o tokens de solo lectura).
- Solo redes y equipos autorizados, con la autorización registrada.
- Nada inventado: lo que no se leyó se informa como no leído, y una capacidad que no se comprobó no se presenta como disponible.
- Ninguna dependencia nueva sin aprobación. Esta especificación **no pide ninguna** (§10).

## 2. Lo que ya existe (auditoría de 1.5.0)

El bloque 11 (1.3.0) ya resolvió buena parte del pedido con MIB estándar. Esta fase **amplía** ese trabajo; no lo reemplaza.

| Pedido | Estado en 1.5.0 | Dónde |
| --- | --- | --- |
| SNMPv3 con autenticación y cifrado; GET, GETNEXT, GETBULK, walk | **Hecho**, también v2c; sin v1 | `services/snmp/client.js` (el único que importa `net-snmp`) |
| Credenciales protegidas | **Hecho:** `safeStorage`; sin almacén seguro no se guardan; el secreto no vuelve a la interfaz | `main/secret-vault.js`, `main/snmp-credentials.js`, tabla `snmp_credentials` (v5) |
| Tiempos de espera, reintentos, ritmo, límites, cancelación | **Hecho:** 2 s, 1 reintento, 20 ms, 50 000 valores, 32 destinos, 10 min | `client.js`, `run.js` |
| Identificación del equipo | **Parcial:** `sysDescr`, `sysName`, `sysObjectID` (empresa como número), tipo estimado (switch, router, capa 3) | `mibs.js`, `model.js` |
| Interfaces | **Parcial:** nombre, descripción, alias, tipo, estados, velocidad, MAC. **Faltan:** MTU, dúplex, contadores, errores, descartes, física o lógica | `mibs.js` (IF-MIB) |
| VLAN | **Parcial:** Q-BRIDGE (estáticas, puertos con y sin etiqueta, PVID, VLAN actual). **Faltan:** acceso o troncal, VLAN permitidas, nativa, VLAN de Cisco (no usa Q-BRIDGE) | `mibs.js`, `model.js` |
| Tablas MAC | **Parcial:** BRIDGE y Q-BRIDGE con VLAN y puerto. **Faltan:** antigüedad de la lectura, estado de la entrada, tablas por VLAN de Cisco (contexto SNMPv3) | `mibs.js`, `model.js` |
| LLDP y CDP | **Hecho:** vecinos, puertos, capacidades, dirección de administración; un enlace informado por los dos extremos queda uno solo | `mibs.js`, `model.js` |
| ARP y si enruta | **Hecho:** `ipNetToPhysicalTable` y `ipForwarding` | `mibs.js` |
| Tablas de rutas | **No** | — |
| Correlación con certeza | **Hecho:** enlace físico *confirmado* (LLDP/CDP), *probable* (una MAC en el puerto) o *inferido* (varias MAC) | `model.js` (derivado al leer, de las observaciones inmutables) |
| Discrepancias | **Parcial:** VLAN declarada distinta de la observada (`vlan-mismatch`); dos MAC distintas por ARP para la misma IP no se aplican | `model.js` |
| Mapa, segmentación, planificador, plan, seguridad, exportaciones | **Hecho** con los datos SNMP, sin comandos de fabricante (T-D6) | `services/topology/*`, vistas `topology-*` |
| Comparación entre relevamientos | **Hecho:** cambios de puerto, VLAN, nombre y enlaces LLDP/CDP | `topology/compare.js` (fase 13) |
| Verificación de aislamiento | **Hecho:** prueba activa TCP desde el segmento donde está este equipo | fase 12 (T-D7) |
| Fabricante, modelo, firmware, número de serie | **No:** ENTITY-MIB excluida (S-D5); sin tabla de empresas (T-D2) | — |
| Perfil de capacidades | **No** | — |
| Arquitectura por adaptadores | **No:** `mibs.js` es una sola interpretación genérica | — |
| APIs de fabricantes, zonas y políticas de firewall | **No** | — |
| Historial | **Hecho:** cada consulta es una corrida con sus observaciones inmutables; el modelo se deriva al leer, así que nada histórico se pierde | `discovery_runs`, `observations` |

**Lo que no hay para validar:**

- **Ningún equipo real con SNMP se probó todavía:** la aceptación del bloque 11 (S-D8) espera el **Juniper SRX345**.
- Las aceptaciones de las fases 13 (§9) y 14 (§10) también están pendientes. El pedido original dice que esta etapa empieza después de validar la anterior; ver N-D1.

## 3. Arquitectura

```text
                 ┌──────────────────── Network Intelligence Engine (núcleo, sin fabricante) ───────────────────┐
 corrida ──────► │ Motor de descubrimiento ─► Identificador ─► elige adaptadores ─► Recolectores ─► Observaciones │
 autorizada      │        (destinos, límites,    (sysObjectID,      (por capacidad)    (SNMP, API)      (inmutables) │
                 │         cancelación)           ENTITY-MIB)                                                   │
                 │                                                                                              │
 al leer ──────► │ Normalizadores ─► Analizadores (interfaces, VLAN, MAC, rutas, firewall) ─► Correlación ─►    │
                 │                    Evidencias y discrepancias ─► Modelo de topología unificado               │
                 └──────────────────────────────────────────────────────────────────────────────────────────────┘
                        ▲ contrato común                                     │
          ┌─────────────┼──────────────┬───────────────┐                     ▼
     SNMP genérico  Juniper (SNMP + REST)  Fortinet (SNMP + REST)  Cisco (SNMP)  …   Mapa, segmentación, planificador,
     (MIB estándar)                                                                  seguridad, comparación, informe
```

Se mantienen dos principios de 1.3.0:

1. **Se guarda lo leído y se deriva al leer.** Cada consulta guarda su lectura cruda normalizada como observación inmutable. Lo demás se calcula cada vez que se lee:
   - capacidades;
   - enlaces;
   - VLAN;
   - evidencias;
   - discrepancias.

   Así una lectura nueva o un adaptador mejorado no obliga a migrar datos, y el historial queda completo.
2. **Un solo módulo por protocolo habla con la red:**
   - `snmp/client.js` para SNMP;
   - un cliente HTTPS nuevo, `api/client.js`, para las APIs. Solo hace GET hacia rutas de la lista del adaptador (§7).

### 3.1 Contrato del adaptador

Cada adaptador es un módulo de `src/services/intel/adapters/` que exporta un objeto con esta forma (se documenta en `docs/adaptadores.md`):

| Campo | Qué es |
| --- | --- |
| `id`, `vendor`, `name` | Identificador estable (`generic-snmp`, `juniper`, `fortinet`, `cisco`, …), fabricante y nombre visible |
| `match(identity)` | Decide si el adaptador sirve para el equipo, a partir de `sysObjectID`, `sysDescr` y ENTITY-MIB. Devuelve `{ score, reason }`; el genérico siempre aplica con el puntaje más bajo |
| `snmp.tables` | Tablas propias del fabricante: OID, columnas y su interpretación (MIB propietarias). Se suman a las estándar |
| `snmp.contexts(reading)` | Lecturas adicionales por contexto. Por ejemplo, Cisco: la tabla de reenvío de cada VLAN con el contexto SNMPv3 `vlan-<id>` |
| `api` (opcional) | Esquema de credencial, puerto por defecto, lista cerrada de rutas GET, prueba de autenticación y de versión, y normalización de cada respuesta |
| `normalize(raw)` | Interpreta lo leído (estándar más propio). Devuelve la lectura con la forma de la de 1.3.0 (`mibs.js`), más los campos propios que sume el fabricante; el núcleo la convierte al **modelo unificado** (§4). Es una función pura |
| `capabilities(raw)` | Estado de cada capacidad (§5) según lo que se pudo leer y por qué no se pudo |
| `limits` | Ritmo y límites propios si el equipo los necesita (nunca más permisivos que los globales) |

**Reglas:**

- Un adaptador **no** abre conexiones: pide tablas o rutas, y el núcleo las ejecuta con los clientes de solo lectura, sus límites y la cancelación.
- Un adaptador **no** escribe en la base ni conoce el mapa.
- Si un adaptador falla al normalizar, el equipo queda con la lectura genérica y un aviso. Lo mismo si devuelve datos inválidos para el esquema. Los demás equipos y adaptadores siguen.
- Al cargar la app, una prueba verifica que cada adaptador cumpla el contrato: forma, funciones puras y rutas solo GET.

## 4. Modelo unificado

Es el resultado normalizado de un equipo, con la misma forma para todos los fabricantes y con su versión de esquema. **Se calcula al leer** desde la observación (`services/intel/model.js`, `toUnified`) y no se guarda. Así lo guardado sigue siendo solo lo leído y una mejora del modelo no obliga a migrar datos. Se decidió al implementar 15.2; la idea inicial era guardarlo en `data.intel`, pero eso habría duplicado cada lectura en la base.

- **Equipo:**
  - fabricante;
  - modelo, firmware, sistema operativo y número de serie;
  - nombre y descripción;
  - tiempo encendido;
  - funciones: switch, router, firewall, AP o controlador;
  - adaptador usado y su versión.
- **Interfaces:**
  - índice, nombre, descripción y alias;
  - clase: física, lógica, agregado, VLAN, túnel o *loopback*;
  - la interfaz física de la que depende (`ifStackTable` o API);
  - estados administrativo y operativo;
  - velocidad, dúplex, MTU y MAC;
  - contadores, errores y descartes;
  - modo: acceso, troncal, enrutada o desconocido;
  - VLAN nativa y VLAN permitidas;
  - zona de seguridad.
- **VLAN:**
  - id, nombre y estado;
  - puertos sin etiqueta y con etiqueta;
  - las cuatro clases de §6.2.
- **Reenvío:** MAC, VLAN, puerto, estado (`learned`, `static`, `self`, `other`) y fecha de la lectura.
- **Vecinos:**
  - protocolo (LLDP o CDP);
  - puerto local;
  - chasis, nombre, puerto y descripción remotos;
  - capacidades anunciadas;
  - plataforma (CDP);
  - dirección de administración.
- **ARP:** IP, MAC e interfaz.
- **Rutas:** destino, máscara, siguiente salto, interfaz, protocolo (`connected`, `static`, `ospf`, …) y métrica.
- **Firewall** (solo con API, §7):
  - zonas con sus interfaces;
  - políticas, de solo lectura: orden, zona e interfaz de origen y de destino, direcciones, servicios, acción y si está habilitada.
- **Procedencia:** cada bloque lleva su fuente (`snmp:<MIB>` o `api:<ruta>`), el adaptador, la fecha y el estado de la lectura (`ok`, `unavailable`, `truncated`, `error`, `skipped`), como las tablas de 1.3.0.

Las lecturas SNMP de 1.3.0 ya guardadas se siguen leyendo. El adaptador genérico las normaliza al vuelo, sin migrarlas.

## 5. Identificación y perfil de capacidades

### 5.1 Identificación

En orden:

1. **`sysObjectID`:** el número de empresa de IANA da el fabricante. Se embebe en el código una tabla **solo de los fabricantes con adaptador**, copiada del registro de IANA con la fecha de la copia. No es un archivo completo de fabricantes (T-D2 sigue vigente para el resto). Los números se verifican contra el registro al implementar.
2. **ENTITY-MIB** (`entPhysicalTable`): modelo, versión de software y de firmware, número de serie. Ver N-D3.
3. **`sysDescr`:** como evidencia de texto. Solo el adaptador del fabricante lo interpreta (por ejemplo, la versión de Junos), y siempre como *probable* si no hay otra fuente.
4. **API**, si hay credencial (§7): modelo, número de serie y versión del sistema operativo, *confirmados*.

Si dos fuentes no coinciden en el modelo o en la versión, se registra como discrepancia (§8.3).

### 5.2 Capacidades

Cada equipo leído tiene un perfil con estas capacidades:

- SNMP;
- LLDP y CDP;
- API;
- interfaces;
- VLAN;
- tablas MAC;
- ARP;
- rutas;
- zonas y políticas de firewall.

Cada capacidad tiene uno de estos estados, siempre con su motivo:

| Estado | Cuándo |
| --- | --- |
| Disponible y verificada | Se leyó con datos en esta corrida |
| Disponible, no verificada | El fabricante y el modelo suelen tenerla, pero no se leyó (por ejemplo, la tabla estaba vacía o hacía falta otra credencial) |
| No soportada | El equipo respondió que el objeto no existe (`noSuchObject`), o la API respondió que la ruta no existe |
| No habilitada | El equipo indica que la función está apagada. Por ejemplo, la tabla local de LLDP existe pero sin puertos habilitados |
| Sin credenciales | Hace falta una credencial de API que no se cargó |
| No accesible | Sin respuesta, rechazo de la credencial, sin permiso (403) o tiempo agotado |
| Desconocida | No hay datos para decidir |

**«Disponible y verificada» sale solo de una lectura real.** Lo que «suele tener» un modelo sale de la documentación del adaptador, nunca se muestra como verificado y lleva la fuente de esa expectativa.

## 6. Analizadores

### 6.1 Interfaces

- **IF-MIB**, además de lo de 1.3.0:
  - `ifMtu`;
  - contadores de 64 bits (`ifHCInOctets`, `ifHCOutOctets`, con respaldo de 32 bits);
  - `ifInErrors`, `ifOutErrors`, `ifInDiscards`, `ifOutDiscards`;
  - `ifStackTable`, para saber qué interfaz lógica cuelga de cuál.
- **Dúplex:** EtherLike-MIB `dot3StatsDuplexStatus`. Si no está, queda «no disponible», nunca supuesto.
- **Clase de la interfaz:** por `ifType`, por `ifStackTable` y, si aporta datos, por el adaptador. Por ejemplo, en Junos `ge-0/0/1` es física y `ge-0/0/1.0` es lógica.
- **Contadores:** son acumulados desde el arranque del equipo. Se muestran así, junto con `sysUpTime`, sin convertirlos en tasas. Con dos lecturas del mismo equipo, la comparación puede dar la diferencia entre las dos fechas. Si el equipo se reinició en el medio (`sysUpTime` menor), no se calcula. Ver N-D7.
- **Hallazgos nuevos:**
  - errores o descartes por encima del 1 % de los paquetes en una interfaz activa;
  - dúplex medio en un enlace de 100 Mb/s o más;
  - velocidades distintas en los dos extremos de un enlace LLDP;
  - puertos troncales sin vecino LLDP o CDP.

### 6.2 VLAN

Cuatro clases distintas, sin mezclarlas:

| Clase | Fuente |
| --- | --- |
| **Configurada** | `dot1qVlanStaticTable`; en Cisco, `vtpVlanTable` (CISCO-VTP-MIB); o la API |
| **Permitida en un troncal** | Puertos con etiqueta de Q-BRIDGE; en Cisco, `vlanTrunkPortVlansEnabled`; o la API |
| **Activa** | `dot1qVlanCurrentTable`; en Cisco, `vtpVlanState` operacional; o la API |
| **Con tráfico observado** | Hay MAC aprendidas en esa VLAN en la tabla de reenvío de la lectura |

Modo del puerto:

- **Acceso:** una sola VLAN, sin etiqueta.
- **Troncal:** con VLAN etiquetadas. Su VLAN nativa es el PVID o la VLAN sin etiqueta.
- **Desconocido:** cuando las fuentes no alcanzan para decidirlo.

En Cisco el modo sale de `vlanTrunkPortDynamicStatus`.

**Que una VLAN aparezca configurada no significa que esté operativa.** La relación subred–VLAN sigue siendo *inferida* salvo que el usuario la confirme (S-D7).

### 6.3 Tablas MAC

- Se leen BRIDGE y Q-BRIDGE, como en 1.3.0, más el **estado** de la entrada (`dot1qTpFdbStatus`). Las entradas `self` (del propio switch) no ubican equipos.
- **Cisco:** la tabla de reenvío es por VLAN. Con SNMPv3 se lee con el contexto `vlan-<id>`, que `net-snmp` ya admite (opción `context`). Con v2c se usa la comunidad indexada `comunidad@<id>`.
  - Una lectura por VLAN activa, con los mismos límites de valores de 1.3.0.
  - Si la credencial no tiene permiso en esos contextos, la capacidad queda «No accesible» con el motivo.
- **Antigüedad:** SNMP no informa la edad de una entrada. Lo único seguro es la fecha de la lectura. Por eso:
  - la ubicación de un equipo lleva la fecha de la lectura que la dio;
  - pasado un umbral (N-D7), la ubicación se muestra como **histórica**, no como actual, y no se usa para el plan;
  - si dos lecturas del mismo switch lo ubican en puertos distintos, vale la más reciente y el cambio va a la comparación, como en la fase 13.

### 6.4 Rutas

- `inetCidrRouteTable` (IP-FORWARD-MIB), con `ipCidrRouteTable` como respaldo, o la API.
- **Para qué se usan:**
  - identificar gateways y las subredes que enruta cada equipo;
  - analizar caminos entre segmentos (§9).
- **Límite:** las tablas de rutas de Internet completas (BGP) no se leen. Si la tabla supera el límite de valores, se corta, queda `truncated` y se informa.

### 6.5 Firewall

- **Origen:** zonas y políticas salen **solo de la API** (§7). Por SNMP los fabricantes exponen contadores de políticas, no su definición completa.
- **Qué se muestra:** las políticas se listan tal cual, en su orden, sin reescribirlas.
- **Qué se evalúa automáticamente:** solo lo que se puede afirmar sin interpretar objetos:
  - política habilitada que permite de una zona de invitados a una zona interna;
  - política *any-any* que acepta;
  - política sin registro.
- **Qué no se evalúa:** grupos de direcciones, servicios personalizados, NAT y horarios. Se marcan como «revisar a mano», sin resultado supuesto.

## 7. APIs de fabricantes (1.7.0)

### 7.1 Reglas comunes

- **Cliente propio `api/client.js`:**
  - usa `node:https`, que ya se usa en los diagnósticos. No suma ninguna dependencia;
  - solo GET, y solo a rutas que el adaptador declara;
  - nunca POST, PUT, PATCH ni DELETE;
  - una prueba estática lo verifica, como la de SNMP.
- **Excepciones de método:** si un fabricante exige POST para una consulta, se documenta como excepción con la ruta exacta y se pide aprobación. Puede pasar con la API REST de Junos, que acepta GET para las RPC de consulta; se confirma con el equipo. Una RPC de consulta de Junos es de solo lectura por definición y se limita a la lista de §7.2.
- **Destinos y límites:**
  - los mismos de SNMP: privados, del inventario o indicados, hasta 32, con autorización registrada;
  - una petición a la vez por equipo;
  - 10 s de espera;
  - 5 MB por respuesta como máximo.
- **TLS:**
  - siempre se valida el certificado;
  - la mayoría de los equipos usa un certificado propio (autofirmado). Para esos casos, la primera conexión muestra la **huella SHA-256** y el usuario la compara con la del equipo antes de aceptarla. La huella aceptada queda fijada para ese equipo (N-D5);
  - nunca se desactiva la validación;
  - si la huella cambia, la consulta se detiene con un aviso;
  - sin HTTP en claro.
- **Credenciales de API:**
  - token, o usuario y contraseña, con `safeStorage` como las de SNMP. Tabla nueva en la migración v8;
  - nunca en exportaciones ni en registros;
  - la guía de configuración explica cómo crear en cada equipo un usuario o token **de solo lectura**, con los hosts de confianza limitados al equipo del técnico.
- **Cuando la API pide autenticación:** si devuelve un permiso que no es de solo lectura (por ejemplo, el perfil del token informa escritura), V-RAPTOR avisa y recomienda un perfil de solo lectura. No usa ese permiso para nada.
- **Procedencia:** cada respuesta normalizada guarda la ruta, la versión del sistema informada y la fecha. El cuerpo crudo no se guarda, solo lo normalizado.

### 7.2 Juniper (prioridad 1, equipo de referencia SRX345)

| Aspecto | Propuesta (a verificar con el SRX345 real) |
| --- | --- |
| SNMP estándar | SNMPv3, IF-MIB, LLDP-MIB, IP-MIB, IP-FORWARD-MIB, ENTITY-MIB; Q-BRIDGE en el modo de switching Ethernet del SRX |
| MIB de Juniper | JUNIPER-MIB (`jnxBoxDescr`, `jnxBoxSerialNo`, contenidos del chasis) para el modelo y el número de serie; productos por `sysObjectID` bajo la empresa 2636 |
| API | **REST de Junos** (`system services rest https`), con un usuario de clase `read-only` y estas RPC de consulta: `get-software-information`, `get-chassis-inventory`, `get-interface-information`, `get-lldp-neighbors-information`, `get-ethernet-switching-table-information`, `get-route-information`, `get-zones-information`, `get-firewall-policies`. Respuesta en JSON |
| NETCONF | **Fuera de esta fase:** va sobre SSH y Node no trae un cliente SSH, así que haría falta una dependencia nueva (N-D4). Las mismas RPC se piden por la API REST |
| Particularidades | Interfaces físicas (`ge-0/0/N`) y lógicas (`.unidad`); zonas de seguridad con sus interfaces; VLAN de `ethernet-switching`; interfaces `irb` como gateways de VLAN; clúster de chasis si existe (`reth`, nodos) |

### 7.3 Fortinet FortiGate (prioridad 2)

| Aspecto | Propuesta (a verificar con un FortiGate real) |
| --- | --- |
| SNMP estándar | SNMPv3, IF-MIB, IP-MIB; LLDP según la versión de FortiOS y si está activo en la interfaz |
| MIB de Fortinet | FORTINET-FORTIGATE-MIB para el modelo, la versión y el número de serie (empresa 12356) |
| API | **REST de FortiOS** con un administrador de API y un perfil de solo lectura. Token en el encabezado `Authorization: Bearer`, con hosts de confianza. Rutas de consulta de estado del sistema, interfaces, zonas, políticas de firewall, rutas, vecinos LLDP y switches o AP administrados (FortiSwitch, FortiAP), según la versión |
| Particularidades | Las rutas y los campos cambian entre versiones de FortiOS. El adaptador lee la versión primero y usa una tabla de rutas por rango de versión. Una ruta que no existe en esa versión deja la capacidad como «No soportada», no como error. VDOM: se lee solo el VDOM que indique el usuario (por defecto `root`) |

### 7.4 Otros fabricantes

| Fabricante | En esta fase | Más adelante (con un equipo real disponible) |
| --- | --- | --- |
| **Cisco** | Adaptador SNMP: CDP (ya existe), CISCO-VTP-MIB (VLAN y troncales), tablas por contexto de VLAN, ENTITY-MIB | RESTCONF (IOS XE) o NX-API |
| **MikroTik** | Adaptador SNMP: identificación (empresa 14988) y LLDP o MNDP según lo publique | API REST de RouterOS 7 (HTTPS, GET, grupo `read`); la API binaria de RouterOS 6 queda afuera |
| **TP-Link** | Solo SNMP genérico, con identificación por empresa | Omada (controlador), si hay un equipo |
| **HPE / Aruba** | SNMP genérico más identificación | API REST de AOS-CX |
| **Ubiquiti** | SNMP genérico más identificación | API de UniFi Network con clave de API |
| **Cualquier otro** | Adaptador SNMP genérico (MIB estándar) | Un adaptador nuevo sin tocar el núcleo |

**Regla:** un adaptador o una API se marcan como compatibles solo cuando se probaron con un equipo real. Hasta entonces, la matriz de compatibilidad (§11) los muestra como «solo datos de muestra» o «sin probar».

## 8. Evidencias, correlación y discrepancias

### 8.1 Clases de evidencia

Se suman a la certeza que ya existe (`confirmed`, `probable`, `possible`), sin reemplazarla:

| Clase | Cuándo | Certeza equivalente de 1.5.0 |
| --- | --- | --- |
| **Confirmada** | Una fuente directa lo informa. Por ejemplo, LLDP en el puerto, o la API | `confirmed` |
| **Corroborada** | Confirmada por **dos o más fuentes independientes que coinciden**. Por ejemplo, LLDP desde los dos extremos, o LLDP más la tabla de reenvío | `confirmed`, con la lista de fuentes |
| **Inferida** | Se deduce de datos indirectos. Por ejemplo, una sola MAC en un puerto, o la subred que corresponde a una VLAN | `probable` o `possible` (se conserva el nivel) |
| **Desconocida** | Se sabe que hay algo, pero no qué. Por ejemplo, un puerto con MAC sin identificar, o un vecino sin datos | — |

Cada evidencia lleva:

- la fuente (`lldp`, `cdp`, `fdb`, `arp`, `api`, `route`, `user`, `discovery`);
- el método;
- el equipo de origen;
- la corrida y la fecha;
- el detalle.

**Una conexión física nunca es confirmada si solo sale de datos indirectos.**

### 8.2 Correlación

Amplía `applySnmp` en un motor `intel/correlate.js`, puro y derivado al leer, que:

- **Asocia equipos** leídos por SNMP o API con el inventario por IP de administración, MAC de chasis, MAC de puerto y número de serie.
- **Deduplica enlaces** informados desde los dos extremos, ya sea por LLDP, por CDP o por los dos protocolos a la vez.
- **Distingue tipos de enlace:**
  - entre switches;
  - de router;
  - de firewall;
  - de AP;
  - hacia equipos finales;
  - troncales, con sus VLAN permitidas.
- **Agrega la capa lógica:**
  - gateways por interfaz `irb`, `vlan` o subinterfaz;
  - zonas;
  - rutas entre subredes.

### 8.3 Discrepancias

Una discrepancia es una diferencia entre fuentes que **no se resuelve sola**. Se muestra con las dos versiones y su evidencia, y el usuario la marca como revisada, esperada o falsa. El estado se guarda como el de los hallazgos (huella por red; migración v8).

**Ejemplos:**

- LLDP dice que el equipo A está en el puerto 5 y la tabla de reenvío lo ubica en el puerto 7;
- el modelo informado por ENTITY-MIB no coincide con el de la API;
- las dos puntas de un enlace informan velocidades o VLAN nativas distintas;
- un vecino LLDP anuncia un nombre distinto del que tiene el inventario;
- una VLAN figura permitida en un extremo de un troncal y no en el otro;
- la VLAN que declaró el usuario no es la observada (`vlan-mismatch`, que ya existe).

## 9. Integración con lo que ya existe

- **Inventario:**
  - fabricante, modelo y firmware;
  - perfil de capacidades con sus estados y motivos;
  - interfaces con su clase, modo, VLAN, contadores y zona.
- **Mapa:**
  - enlaces con su clase de evidencia (confirmada, corroborada, inferida, desconocida), dibujados como hoy (línea, trazos, punteada) más una marca para «corroborada»;
  - al elegir un enlace, sus evidencias y discrepancias;
  - filtros por VLAN, por zona y por capa (física o lógica);
  - firewalls y AP con su función.
- **Comparación (fase 13):** se suman cambios de firmware o modelo, interfaces que cambian de estado o de modo, VLAN permitidas en troncales, rutas y políticas (agregadas, quitadas, cambiadas).
- **Segmentación y planificador:**
  - qué switches y troncales transportan cada VLAN;
  - puertos de AP;
  - gateways por segmento;
  - caminos entre segmentos según las rutas y las políticas leídas;
  - equipos críticos;
  - exposición de redes internas.
  - El plan sigue **sin comandos de fabricante** (T-D6, N-D6). Puede listar los cambios con los nombres de interfaz y zona del fabricante, y la verificación previa que pide cada uno.
- **Aislamiento de invitados:** un análisis nuevo que separa cuatro cosas y no las mezcla:

  | | Qué es |
  | --- | --- |
  | Configuración observada | VLAN, zonas, rutas y políticas leídas de los equipos |
  | Configuración inferida | Por ejemplo: no hay ruta conocida entre los segmentos |
  | Política recomendada | La del perfil de invitados del planificador (fase 12) |
  | Resultado de la prueba activa | La verificación de aislamiento que ya existe (T-D7), hecha desde el segmento de invitados, o «sin prueba» |

  Revisa:
  - invitados hacia servidores, administración y redes críticas;
  - DNS y DHCP permitidos;
  - aislamiento entre clientes en el AP, si la API lo informa;
  - dependencias: los invitados usan el DNS interno.

  **Tener VLAN distintas no prueba que haya aislamiento:** sin prueba activa, el resultado como mucho dice «configuración compatible con aislamiento, sin prueba».
- **Seguridad:** las reglas nuevas de §6.1, §6.5 y del aislamiento, con la estructura de 1.2.0, más estas:
  - SNMP sin cifrado en un equipo que admite v3 con cifrado;
  - API habilitada con un perfil de escritura (se avisa; V-RAPTOR no lo usa).
- **Informe para el cliente y exportaciones:**
  - la sección de inventario suma fabricante, modelo y firmware;
  - tablas nuevas de capacidades, interfaces, discrepancias y aislamiento;
  - la anonimización quita además los números de serie, los nombres de zona y de política, y las descripciones de interfaz.

## 10. Persistencia, seguridad y dependencias

### 10.1 Persistencia (migración v8)

- **Observaciones:**
  - `observations.method` admite `api`;
  - las lecturas SNMP guardan lo leído y el adaptador usado (`data.adapter`); el modelo unificado se calcula al leer (§4);
  - las de antes se normalizan al vuelo.
- **Credenciales de API:** tabla `api_credentials` (red, nombre, adaptador, tipo `token` o `basic`, usuario, `secret_blob` cifrado, puerto). No hay ninguna columna con un secreto en claro.
- **Huellas TLS aceptadas:** tabla `tls_pins` (red, IP, puerto, huella SHA-256, fecha y nota). Al cambiar la huella, se pide aceptarla de nuevo y queda registrado en `activity_log`.
- **Discrepancias:** tabla `intel_discrepancies` (red, huella, estado `open`, `reviewed`, `expected` o `false-positive`, nota). Solo guarda el estado que asignó el usuario; la discrepancia misma se recalcula al leer.
- **Auditoría:** `activity_log.action` suma `api-credential-*`, `tls-pin-accepted` y `tls-pin-changed`. La corrida registra los adaptadores y los métodos usados.
- **Historial:** se conserva, igual que hoy. Ninguna lectura borra otra, y lo observado, lo inferido (derivado al leer) y lo propuesto (`proposals`) siguen separados.

### 10.2 Seguridad

- **Procesos:**
  - SNMP y HTTPS corren solo en el proceso principal;
  - el renderer no importa los clientes;
  - no se abre ningún puerto para escuchar.
- **IPC:** canales nuevos `intel:*`, con esquemas cerrados y los errores sin repetir valores. Se actualiza `docs/auditoria-seguridad.md`.
- **Pruebas estáticas:** ningún archivo de la app llama a SET de SNMP ni a métodos de escritura HTTP; los adaptadores solo declaran GET.
- **Registros técnicos:** filtrados. No llevan secretos, tokens, encabezados `Authorization` ni cuerpos de respuesta.
- **Carga en los equipos:** el ritmo y los límites de 1.3.0 también aplican a la API. Las lecturas por contexto de VLAN suman pedidos, así que respetan el mismo límite total de valores.

### 10.3 Dependencias

**Ninguna nueva.** Esta fase usa:

- `net-snmp`, ya aprobada, con contexto SNMPv3 incluido;
- `node:https` y `node:crypto` (huellas);
- el JSON de las APIs.

NETCONF y SSH quedan afuera (N-D4).

## 11. Pruebas y validación multi fabricante

- **Unitarias:**
  - el contrato de cada adaptador;
  - la normalización de cada tabla y de cada respuesta de API, con muestras;
  - capacidades con cada estado;
  - correlación, clases de evidencia y discrepancias;
  - antigüedad de las tablas de reenvío;
  - aislamiento con sus cuatro capas;
  - la prueba estática de solo lectura (SNMP y HTTP).
- **Muestras:** las de cada fabricante se arman desde la documentación pública de sus MIB y APIs. Cada una se marca en el archivo y en las pruebas como **«muestra sintética, no capturada de un equipo real»**.
  - Cuando se pruebe un equipo real, su lectura puede convertirse en muestra, **anonimizada y con permiso del usuario**, indicando modelo y firmware.
- **Integración:**
  - el agente de `net-snmp` con perfiles sintéticos por fabricante: Juniper, Fortinet y Cisco con contextos de VLAN;
  - un servidor HTTPS local de prueba con un certificado propio, para la API: huella, cambio de huella, 401, 403, ruta inexistente, versión distinta, respuesta demasiado grande y tiempo agotado.
  - Nada sale de este equipo.
- **Autoverificación de Electron:** SNMPv3 con contexto, la API contra el servidor local con huella fijada, y las pantallas nuevas.
- **Aceptación con equipos reales** (N-D8):
  1. Juniper SRX345, cuando esté disponible. Esta prueba también cierra la aceptación SNMP pendiente del bloque 11 (§8 de validacion.md).
  2. FortiGate.
  3. TP-Link administrable.
  4. Luego otros fabricantes.
- **Matriz de compatibilidad** (`docs/compatibilidad.md`): por fabricante, modelo y firmware, qué se probó de verdad, con la fecha y el resultado, y qué solo con muestras. Nada figura como compatible sin una prueba real.
- **Linux:** al final, en Ubuntu 24.04, como en las fases anteriores.

## 12. Decisiones para aprobar

| # | Decisión propuesta | Recomendación |
| --- | --- | --- |
| N-D1 | **Empezar ahora**, aunque las aceptaciones de las fases 13 y 14 y la del SNMP real sigan pendientes. Son independientes, salvo la de SNMP, que se hace con el mismo SRX345 | Sí, por decisión del usuario del 2026-12-12 |
| N-D2 | **Dos versiones:** 1.6.0 con el núcleo, el modelo y los adaptadores SNMP (bloques 15.1 a 15.7); 1.7.0 con las APIs de Juniper y Fortinet, firewall y aislamiento de invitados (15.8 a 15.11). El resto de las APIs, cuando haya equipos reales | Sí: cada versión se puede validar por sí sola |
| N-D3 | **Leer ENTITY-MIB y el número de serie**, que S-D5 excluía. El número de serie se muestra y se exporta, y se quita al anonimizar. `sysContact` sigue excluido | Sí: sin modelo y firmware no hay perfil de capacidades confiable |
| N-D4 | **Sin NETCONF ni SSH en esta fase:** haría falta una dependencia nueva (por ejemplo `ssh2`). Junos se lee por su API REST | Sí; se revisa si el SRX345 real no alcanza con REST |
| N-D5 | **TLS:** validación siempre; los certificados propios del equipo se aceptan solo fijando la huella SHA-256 que confirma el usuario | Sí |
| N-D6 | **Sin comandos de fabricante** en el plan (se mantiene T-D6). La generación de configuración, si algún día se hace, es una etapa aparte, con aprobación y vuelta atrás | Sí |
| N-D7 | **Antigüedad y contadores:** una ubicación por tabla de reenvío se muestra como histórica pasados **7 días** (configurable de 1 a 90); los contadores se muestran acumulados, sin tasas en esta fase | Sí |
| N-D8 | **Equipos para la aceptación:** no hay ninguno disponible hoy (respuesta del usuario, 2026-12-13). El SRX345, el FortiGate y el TP-Link se prueban cuando se consigan. Mientras tanto, cada adaptador se cierra validado solo con muestras sintéticas y figura como **«sin probar con equipo real»** en la matriz de compatibilidad; los criterios que dependen de un equipo real quedan pendientes (§14) | Definida por el usuario |
| N-D9 | **Tabla de empresas embebida** solo con los fabricantes con adaptador, copiada del registro de IANA con la fecha (T-D2 sigue para el resto) | Sí |

## 13. Bloques

No se avanza sin validar el anterior. La tabla muestra a qué bloques del pedido original corresponde cada uno.

| Bloque | Contenido | Pedido original | Versión |
| --- | --- | --- | --- |
| 15.1 ✔ | **Hecho** (2026-12-13), ver §17. Núcleo y contrato de adaptadores; el SNMP de 1.3.0 pasa a ser el adaptador genérico **sin cambiar resultados** (las pruebas actuales siguen pasando igual); documento `adaptadores.md` | 1 | 1.6.0 |
| 15.2 ✔ | **Hecho** (2026-12-13), ver §17. Modelo unificado (§4), normalización de las lecturas viejas, migración v8 (las tablas de §10.1, aunque las de API se usen desde 15.8) | 2 | 1.6.0 |
| 15.3 ✔ | **Hecho** (2026-12-13), ver §17. Identificación (empresas, ENTITY-MIB) y perfil de capacidades; contexto SNMPv3 en el cliente | 3 | 1.6.0 |
| 15.4 ✔ | **Hecho** (2026-12-14), ver §17. Analizadores de interfaces, VLAN (cuatro clases, modo de puerto), tabla MAC con antigüedad y rutas | 7, 8, 9 | 1.6.0 |
| 15.5 ✔ | **Hecho** (2026-12-14), ver §17. Adaptadores SNMP de Juniper, Fortinet y Cisco (VTP, contextos), e identificación de MikroTik, TP-Link, HPE/Aruba y Ubiquiti | 4, 5, 6 (SNMP) | 1.6.0 |
| 15.6 ✔ | **Hecho** (2026-12-15), en cuatro sub-bloques (ver §17): 15.6.1 ✔ (motor de correlación y discrepancias), 15.6.2 ✔ (inventario y mapa), 15.6.3 ✔ (Seguridad, discrepancias y antigüedad de la tabla MAC), 15.6.4 ✔ (comparación, informe y exportaciones). Correlación, clases de evidencia y discrepancias; integración con inventario, mapa, comparación, seguridad y exportaciones | 10, 11 | 1.6.0 |
| 15.7 ✔ | **Hecho** (2026-12-15), ver §17. Validación final, documentación y matriz de compatibilidad (`compatibilidad.md`); versión 1.6.0 | 13, 14 (parcial) | 1.6.0 |
| 15.8 | Cliente HTTPS de solo lectura, credenciales de API, huellas TLS, servidor de prueba | 4, 5 (API) | 1.7.0 |
| 15.9 | En tres sub-bloques (ver §17): 15.9.1 ✔ (consulta por API y adaptador de Junos), 15.9.2 ✔ (adaptador de FortiOS), 15.9.3 en dos sub-bloques: 15.9.3.1 ✔ (lo leído por API en el modelo unificado) y 15.9.3.2 ✔ (pantalla). API REST de Junos (SRX) y de FortiOS: inventario, interfaces, LLDP, rutas, zonas y políticas | 4, 5 (API) | 1.7.0 |
| 15.10 | En tres sub-bloques (ver §17): 15.10.1 ✔ (análisis de las políticas), 15.10.2 ✔ (aislamiento de invitados), 15.10.3 ✔ (planificador, comparación, informe y exportaciones). Análisis de firewall, aislamiento de invitados con sus cuatro capas, integración con el planificador y el informe | 12, §16 | 1.7.0 |
| 15.11 ✔ | **Hecho** (2026-12-16), ver §17. Validación final; versión 1.7.0 | 13, 14 | 1.7.0 |

Las APIs de los demás fabricantes (bloque 6 del pedido original) se especifican aparte cuando haya un equipo real de cada uno.

## 14. Criterios de aceptación

Los 18 criterios del pedido original, con estas precisiones:

- **«Se pueden consultar equipos Juniper y Fortinet»:** se cumple con un equipo real. Si no hay equipo, el criterio queda **pendiente**, no aprobado con muestras.
- **«No se modifican configuraciones reales»:** lo demuestran las pruebas estáticas de solo lectura (SNMP y HTTP) y la lista cerrada de rutas de cada adaptador.
- **«La documentación coincide»:** se cumple con la matriz de compatibilidad que separa lo probado con equipo real de lo probado con muestras.

## 15. Riesgos

1. **Sin equipos reales:** los adaptadores de fabricante solo se pueden probar con muestras armadas desde la documentación. Pueden fallar con firmwares reales; por eso la matriz de compatibilidad no los da por compatibles.
2. **Diferencias entre versiones** de Junos y FortiOS en rutas y campos: tabla por rango de versión y capacidad «No soportada» en lugar de error.
3. **Carga en los equipos:** las lecturas por contexto de VLAN en Cisco multiplican los pedidos. Se mantienen los límites de 1.3.0 y la lectura queda parcial si se alcanzan.
4. **Políticas de firewall complejas:** solo se evalúa lo evidente; el resto queda marcado para revisar a mano.
5. **Certificados autofirmados:** la fijación de la huella depende de que el usuario la compare con la del equipo. La guía explica dónde verla en cada fabricante.
6. **Alcance grande:** por eso se divide en dos versiones (N-D2), cada una con su validación.

## 16. Fuera de alcance

- Cualquier escritura o cambio de configuración: SET, POST de cambios, comandos o scripts.
- NETCONF y SSH (N-D4).
- La API binaria de RouterOS 6.
- Recibir traps o syslog.
- Las tablas de rutas de Internet completas.
- Monitoreo continuo de contadores o tasas (N-D7).
- Las APIs de Cisco, MikroTik, TP-Link (Omada), HPE/Aruba y Ubiquiti hasta que haya un equipo real.

## 17. Estado de los bloques

### 15.1 (2026-12-13)

- **Contrato** (`services/intel/contract.js`): `checkAdapter` verifica:
  - campos e identificador;
  - OID y tablas, sin repetir las estándar;
  - límites, solo más estrictos;
  - API, solo GET a rutas fijas.

  Detalle en [adaptadores.md](adaptadores.md).
- **Registro** (`services/intel/registry.js`):
  - verifica cada adaptador al crearse;
  - elige uno por equipo según `sysObjectID` y `sysDescr`: gana el mayor puntaje; si empatan, el primero registrado; si ninguno aplica, el genérico;
  - un `match()` que lanza un error se ignora para ese equipo;
  - no hay dos tablas con la misma clave entre adaptadores.
  - `VENDOR_ADAPTERS` está vacío hasta 15.5.
- **Adaptador genérico** (`adapters/generic-snmp.js`): la interpretación de 1.3.0 (`mibs.js`), sin cambios.
- **Lectura** (`snmp/collect.js`):
  1. escalares estándar;
  2. elección del adaptador;
  3. escalares propios del adaptador, en un GET aparte;
  4. tablas estándar más las del adaptador;
  5. interpretación por el adaptador. Si falla o devuelve algo sin `system`, se usa el genérico y queda en `adapter.fallback`.
- **Registro del adaptador:** el usado (`id`, `name`, `version`, `score`, `reason`) queda en la corrida (`details.targets[].adapter`) y en la observación (`data.adapter`). El panel SNMP lo muestra en «Consultas anteriores». Las consultas anteriores a 1.6.0 no lo tienen y se leen igual.
- **Sin cambios en los resultados:** las pruebas de 1.3.0 pasan igual, y una prueba de integración confirma que, sin adaptadores de fabricante, se leen las mismas 16 tablas estándar.
- **Pruebas:**
  - unitarias, en `tests/unit/intel-contract.test.js`:
    - el contrato con cada tipo de error;
    - la API solo GET;
    - el registro: puntaje, error en `match()`, ids y tablas repetidos;
    - una prueba estática de que `services/intel/` no importa módulos de red, de la base, de la plataforma ni de Electron;
  - de integración, en `tests/integration/snmp-run.test.js`, contra el agente local con un adaptador ficticio: escalar propio no disponible, tabla propia, e interpretación fallida que cae al genérico;
  - autoverificación de Electron: el adaptador genérico queda en la corrida y en la pantalla.
- **Resultado:** `npm test` con 518 pruebas: 513 pasan, 0 fallan y 5 se omiten (las mismas de 1.5.0); la autoverificación de Electron pasa.
  - En la primera corrida, la prueba que compara la información de red con el sistema en vivo falló una vez, mientras PowerShell preparaba sus módulos por primera vez. Al repetirla pasó, y la corrida completa siguiente también. No tiene relación con este bloque.

### 15.2 (2026-12-13)

- **Modelo unificado** (`services/intel/model.js`, `toUnified`, puro, esquema 1):
  - **Qué entra:** la lectura de una observación SNMP. Las anteriores a 1.6.0 también entran, sin adaptador ni estado por tabla: quedan como el genérico, marcadas `legacy`.
  - **Bloques:**
    - **equipo:** nombre, descripción, empresa, funciones (switch por BRIDGE-MIB, router por `ipForwarding`) y MAC de chasis;
    - **interfaces:** clase por `ifType` (física, VLAN, agregado, túnel, *loopback*, virtual, bridge u otra) y puerto de bridge;
    - **direcciones** y **ARP**;
    - **VLAN:** puertos sin etiqueta, con etiqueta y por PVID;
    - **reenvío:** con la interfaz que sale del puerto de bridge;
    - **vecinos:** LLDP y CDP en una sola lista. El puerto local de LLDP se asocia a una interfaz solo si su identificador o descripción coincide con el nombre de una;
    - **rutas** y **firewall**.
  - **Lo que todavía no se lee queda en `null`, nunca supuesto:**
    - fabricante, modelo, firmware y número de serie (15.3);
    - MTU, dúplex, contadores, modo del puerto y VLAN activa (15.4);
    - rutas (15.4);
    - firewall (15.9).
  - **Procedencia por bloque:**
    - el estado combinado de sus tablas: `ok`, `partial`, `error`, `truncated`, `skipped` (salteada por la credencial, el límite o la falta de respuesta), `unavailable` o `not-read` (V-RAPTOR todavía no lo lee);
    - las fuentes leídas, con el nombre de la MIB (`snmp:IF-MIB`, `snmp:LLDP-MIB`, …);
    - aparte, las tablas propias del adaptador.
- **Cambio respecto de la especificación (§4):** el modelo no se guarda en `data.intel`, se calcula al leer, como el resto del modelo desde 1.3.0. Así la base no duplica cada lectura y las lecturas viejas se leen igual. `normalize()` devuelve la lectura con la forma de 1.3.0 más los campos propios del fabricante.
- **Migración v8** (`network-intelligence`):
  - `observations.method` admite `api`;
  - `activity_log` suma `api-credential-created/updated/deleted`, `tls-pin-accepted` y `tls-pin-changed`. Las dos tablas se reconstruyen sin cambiar filas, índices ni disparadores;
  - **`api_credentials`:**
    - el secreto solo cifrado;
    - el usuario si y solo si el tipo es `basic`;
    - el id del adaptador válido y el puerto de 1 a 65535;
    - el nombre único por red;
  - **`tls_pins`:** SHA-256 en hexadecimal en minúsculas, una por red, IP y puerto;
  - **`intel_discrepancies`:** estado `open`, `reviewed`, `expected` o `false-positive`, con la huella única por red.
  - Borrar la red borra todo lo suyo.
  - Constantes nuevas en `core/topology-model.js`: `API_AUTH_KINDS`, `DISCREPANCY_STATUS`, `OBSERVATION_METHODS` con `api` y las acciones nuevas.
  - Las tablas nuevas todavía no se usan: credenciales y huellas desde 15.8, discrepancias desde 15.6.
- **Pruebas:**
  - unitarias, en `tests/unit/intel-model.test.js`, con 11 pruebas y lecturas de muestra sintéticas:
    - clases de interfaz;
    - VLAN, reenvío y vecinos;
    - cada estado de procedencia;
    - las tablas del adaptador y el genérico usado como respaldo;
    - una lectura anterior a 1.6.0 y una lectura vacía;
    - que la función no modifica la lectura;
  - de integración: la lectura del agente local pasa al modelo unificado sin perder interfaces, VLAN, reenvío ni vecinos;
  - esquema: la migración v8 sobre una base 1.5.0 con datos (mismas filas en observaciones y registro), las restricciones nuevas y el borrado en cascada. Los CHECK coinciden con `topology-model.js`.
- **Resultado:** `npm test` con 531 pruebas: 526 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa, con la base nueva en el esquema v8.

### 15.3 (2026-12-13)

- **Lecturas nuevas** (`snmp/mibs.js`), sumadas a las tablas estándar:
  - **ENTITY-MIB** (`entPhysicalTable`, N-D3): descripción, contenedor, clase, nombre, revisiones de hardware, firmware y software, número de serie, fabricante y modelo. No se leen `entPhysicalAlias` ni `entPhysicalAssetID`, que escribe el administrador. Las entradas de puertos y sensores no se guardan (hay una por puerto y no identifican el equipo): solo se cuentan;
  - **`lldpPortConfigTable`:** si cada puerto envía o recibe LLDP. Se agregó para poder decir «No habilitada» (§5.2) con un dato leído;
  - **escalares inexistentes:** `collect.js` guarda en `data.scalarExceptions` los que el equipo respondió como `noSuchObject` o `noSuchInstance`. Es lo único que permite decir «No soportada».
- **Tabla de empresas** (`intel/enterprises.js`, N-D9):
  - Cisco (9), HP (11), Juniper (2636), TP-Link (11863), Fortinet (12356), Aruba (14823), MikroTik (14988), Ubiquiti (41112) y Hewlett Packard Enterprise (47196);
  - verificados contra el registro de IANA del 2026-12-12, consultado el 2026-12-13;
  - Broadcom (4413) queda afuera a propósito: switches de varias marcas informan el número del fabricante del chip.
- **Identificación** (`intel/identify.js`, §5.1):
  - fabricante por la empresa de `sysObjectID`;
  - modelo, firmware, sistema (versión de software) y número de serie del chasis principal según ENTITY-MIB;
  - lo que el adaptador interprete de `sysDescr` (`identityHints`, desde 15.5), siempre probable;
  - cada campo con su fuente y su certeza. Si dos fuentes no coinciden, la de menor prioridad queda en `others` para las discrepancias de 15.6.
- **Perfil de capacidades** (`intel/capabilities.js`, §5.2): diez capacidades con los siete estados, cada una con motivo y fuente.
  - «Disponible y verificada» sale solo de una tabla leída con datos.
  - **Una tabla vacía queda «Desconocida»**, no «No soportada»: SNMP no distingue una tabla vacía de una que el equipo no tiene. «No soportada» sale solo de un `noSuchObject` (LLDP-MIB o BRIDGE-MIB).
  - Las expectativas del adaptador (`capabilities()`) solo completan lo desconocido, nunca como verificado y siempre con su fuente.
- **Modelo unificado:** el equipo toma fabricante, modelo, firmware, sistema y número de serie de la identificación (con el detalle en `device.identity`), y el modelo suma `capabilities`.
- **Contexto SNMPv3** (`snmp/client.js`):
  - `get`, `getNext`, `getBulk` y `walk` aceptan `{ context }`;
  - se usa la misma sesión, así que se comparten el ritmo y el límite de valores del equipo (§10.2);
  - solo con SNMPv3: con v2c es un error de parámetros;
  - el contexto se valida (hasta 32 caracteres imprimibles, sin espacios) y se restablece al terminar cada consulta.
  - **Las lecturas por contexto de los adaptadores (`snmp.contexts`) las ejecuta el núcleo desde 15.5**, con el adaptador de Cisco, que es el que las usa.
- **Todavía no se muestra en pantalla:** la identificación y las capacidades se integran al inventario y al mapa en 15.6. El número de serie no sale en ninguna exportación hasta entonces; ahí se agrega con su anonimización (§9).
- **Pruebas:**
  - unitarias, en `tests/unit/intel-identity.test.js`, con muestras sintéticas:
    - la tabla de empresas;
    - ENTITY-MIB y la configuración de LLDP;
    - la identificación: fuentes que coinciden y que no, pilas;
    - cada estado de capacidad;
    - las expectativas del adaptador y sus límites;
  - una prueba del modelo unificado con identificación y capacidades;
  - de integración con el agente local, que ahora tiene filas sintéticas de ENTITY-MIB y de configuración de LLDP:
    - lectura de las 18 tablas estándar;
    - identificación y perfil completo;
    - el contexto SNMPv3 con un segundo agente detrás de un contexto: GET y GETNEXT, vuelta al contexto por defecto, contexto inválido o con v2c.
  - **Limitación del agente de prueba:** el agente de net-snmp no reenvía GETBULK por contexto (lo vuelve a codificar sin sus parámetros). Para `walk` y `getBulk` se verifica que el pedido que sale lleve el contexto, con un socket UDP local.
- **Resultado:** `npm test` con 550 pruebas: 545 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa, leyendo ya ENTITY-MIB y la configuración de LLDP del agente de prueba.

### 15.4 (2026-12-14)

- **Lecturas nuevas** (`snmp/mibs.js`), verificadas contra las RFC 2863 (IF-MIB), 3635 (EtherLike-MIB), 4363 (Q-BRIDGE-MIB) y 4292 (IP-FORWARD-MIB), y el registro IANAipRouteProtocol:
  - **interfaces:** MTU, errores y descartes de entrada y de salida, contadores de 64 bits (`ifHCCounters`) con los de 32 como respaldo (`ifCounters`), `ifStackTable` y el dúplex (`dot3StatsTable`);
  - **VLAN activas:** los puertos de salida y sin etiqueta y el estado de cada una (`dot1qVlanCurrentTable`);
  - **rutas:** `inetCidrRouteTable` (IPv4 e IPv6), con `ipCidrRouteTable` como respaldo.
- **Corrección de un error de 1.3.0:** `dot1qVlanFdbId` es la columna 3 de `dot1qVlanCurrentTable`, y se leía la 4 (la lista de puertos). Con un equipo real, la VLAN de cada MAC quedaba siempre desconocida. El agente de prueba tenía la misma columna equivocada, así que las pruebas no lo detectaban. Ahora el agente sigue la RFC y una prueba fija el número de columna.
- **Contadores:** se guardan como texto decimal, porque un Counter64 no entra exacto en un número de JavaScript. Se muestran acumulados, sin tasas (N-D7).
- **Rutas:**
  - se leen al final, después de las tablas del adaptador, para que una tabla grande no deje sin leer a las demás;
  - **cambio respecto de §6.4:** si el equipo informa más de 2000 rutas (`inetCidrRouteNumber` o `ipCidrRouteNumber`), la tabla no se lee. Queda salteada con el motivo y la cantidad, en lugar de recorrerla hasta el límite de 50 000 valores. Así una tabla de Internet completa no carga el equipo ni deja la lectura parcial;
  - la capacidad «Rutas» queda verificada igual, con la cantidad como motivo.
- **Analizadores** (puros; el modelo unificado los usa al leer):
  - `intel/interfaces.js`:
    - clase por `ifType` y por la pila: una interfaz sobre una física es lógica;
    - de qué interfaz depende cada una y los miembros de cada agregado;
    - proporción de errores y descartes;
  - `intel/vlans.js`:
    - modo de cada puerto: acceso, troncal o desconocido; enrutada para una interfaz con dirección IP que no es puerto de bridge;
    - VLAN nativa y VLAN permitidas;
    - las cuatro clases de cada VLAN, cada una `true`, `false` o `null` (`false` solo si la tabla se leyó con datos);
  - `intel/forwarding.js`:
    - estado de cada entrada: `learned`, `static`, `self` u `other`, sin las inválidas;
    - si la entrada ubica un equipo;
    - antigüedad con el umbral de N-D7 (7 días, de 1 a 90);
    - ubicación más reciente de cada MAC entre varias lecturas del mismo switch;
  - `intel/routes.js`: redes conectadas, gateways por omisión y subredes enrutadas;
  - `intel/findings.js`: errores o descartes por encima del 1 %, dúplex medio a 100 Mb/s o más, y troncales activos sin vecino LLDP ni CDP. Tienen la forma de los hallazgos de Seguridad.
- **Precisiones:**
  - la proporción de errores se evalúa solo con al menos 1000 paquetes, para que un error suelto no dé un porcentaje alto;
  - un troncal sin vecino se informa solo si LLDP o CDP se leyeron en ese equipo. Si algún vecino no se pudo asociar a una interfaz, es *probable*, no confirmado;
  - un troncal también «permite» su VLAN nativa.
- **Lo que queda para 15.6:**
  - los hallazgos en la pestaña de Seguridad;
  - la antigüedad en la pantalla y en el plan, y el umbral en la configuración;
  - el hallazgo de velocidades distintas en las dos puntas de un enlace, porque necesita la correlación entre equipos;
  - los cambios de modo, VLAN y rutas en la comparación.
- **Pantalla SNMP:** suma los nombres de las tablas nuevas y de las de 15.3, que faltaban, y el motivo «Demasiadas filas: no se lee».
- **Pruebas:**
  - unitarias, en `tests/unit/intel-analyzers.test.js`, 16 pruebas con muestras sintéticas:
    - columna corregida y VLAN activas;
    - contadores de 64 bits exactos y respaldo de 32;
    - MTU, dúplex y pila;
    - índices de rutas IPv4 e IPv6, la tabla anterior y protocolos;
    - tabla de rutas demasiado grande, con un cliente falso;
    - clases y agregados;
    - proporción de errores;
    - modo del puerto y clases de VLAN;
    - antigüedad y ubicación más reciente;
    - resumen de rutas;
    - cada hallazgo y sus límites;
    - una lectura anterior a 1.6.0;
  - de integración con el agente local, que ahora tiene datos sintéticos de tipo, MTU, velocidad, estado, contadores de 32 bits, dúplex, VLAN activas con puertos y tres rutas: interfaces, modos, clases de VLAN, VLAN de cada MAC, antigüedad, rutas y los tres hallazgos esperados.
  - La muestra de Counter64 del agente pasó a un OID de la empresa de prueba, para no mezclarse con `ifXTable`.
- **Resultado:** `npm test` con 567 pruebas: 562 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa.

### 15.5 (2026-12-14)

**Ningún adaptador se probó con un equipo real (N-D8).** Las muestras son sintéticas: se armaron a mano con la forma que documentan las MIB, no se capturaron de un equipo. Los OID se verificaron contra las MIB publicadas por cada fabricante (copia del repositorio de LibreNMS): JUNIPER-MIB (2024-02-06), FORTINET-CORE-MIB, FORTINET-FORTIGATE-MIB (2025-04-04), CISCO-VTP-MIB, CISCO-VLAN-MEMBERSHIP-MIB y MIKROTIK-MIB (2026-07-07).

- **Adaptadores** (`services/intel/adapters/`), detalle en `adaptadores.md` §11:
  - **Juniper:** número de serie de JUNIPER-MIB (confirmado); modelo y Junos probables; clase de las interfaces por el nombre de Junos (unidades lógicas, `irb`, `ae`, `reth`, `lo0`, túneles); descripción y revisión del chasis;
  - **Fortinet:** número de serie y FortiOS (confirmados); modo de alta disponibilidad y cantidad de VDOM. El modelo sale de ENTITY-MIB, no de `fgModel`, que tiene un OID por modelo;
  - **Cisco:** VLAN y su estado por VTP (solo las Ethernet; una suspendida es configurada y no activa), modo de cada interfaz por `vlanTrunkPortDynamicStatus` y `vmVlan`, y la tabla de reenvío de cada VLAN operativa;
  - **MikroTik** (más que la identificación prevista): RouterOS, número de serie y firmware (confirmados), modelo probable y los vecinos de RouterOS, que reúnen MNDP, CDP y LLDP.
- **TP-Link, HPE/Aruba y Ubiquiti:** sin adaptador; se identifican por la tabla de empresas y ENTITY-MIB (15.3). Queda documentado que muchos equipos informan el OID de net-snmp (8072) o el de Broadcom (4413), y entonces el fabricante queda sin identificar salvo por ENTITY-MIB.
- **Lecturas por contexto de VLAN** (§6.3): el núcleo las ejecuta con lo que pide el adaptador (`snmp.contexts`, validado por `contextPlan`, hasta 128 VLAN), después de las tablas del adaptador y antes de las rutas:
  - con SNMPv3, el contexto `vlan-<id>`; con SNMPv2c, la comunidad indexada `comunidad@<id>`, que el cliente arma solo para esa consulta y no guarda;
  - un rechazo de la credencial detiene los contextos, no la lectura del equipo; tres VLAN seguidas con error también los detienen;
  - el resultado queda en la tabla `vlanContexts`. Con datos, la capacidad «Tablas MAC» queda verificada; sin permiso, «No accesible» con el motivo.
- **Contrato:** las tablas de un adaptador pueden llevar `mib` (para la procedencia y las capacidades), y `normalize` recibe `contexts`. La lectura puede sumar `sources`, `portVlans`, `classHint`, `fdb[].ifIndex`, `vendorNeighbors` y `vendorDetails` (`adaptadores.md` §6).
- **Identificación:** una pista leída tal cual de la MIB del fabricante (`snmp:<MIB>`, marcada `confirmed`) es confirmada; lo de `sysDescr` sigue siendo probable.
- **Cambio en el modelo:** las clases de VLAN dan `trunkInterfaces` (`ifIndex`) en lugar de `trunkPorts` (puertos de bridge), porque en Cisco el modo se conoce por interfaz.
- **Cambio respecto de §3.1:** los `limits` del adaptador se verifican en el contrato pero todavía no se aplican, porque ningún adaptador incluido los declara. Se aplicarán con el primero que los necesite.
- **Pantalla SNMP:** suma los nombres de las tablas de los adaptadores, «Tablas por VLAN (contextos)» y el motivo de un plan de contextos que falla.
- **Pruebas:**
  - unitarias, `tests/unit/intel-adapters.test.js` (10 pruebas): contrato y elección de cada adaptador, plan de contextos, cada adaptador con su muestra, Cisco en el modelo unificado (modos, VLAN, reenvío, capacidades y procedencia) e identificación confirmada o probable;
  - unitarias, `tests/unit/snmp-collect-contexts.test.js` (4 pruebas), con un cliente falso: comunidad indexada y contexto, rechazo de la credencial, errores seguidos y un plan que falla;
  - de integración con el agente local: la comunidad indexada se envía de verdad (el agente acepta `comunidad@20` y no la comunidad sola), índices inválidos, y la elección del adaptador por un `sysObjectID` sintético de Juniper, Cisco y MikroTik, con lo estándar leído igual.
- **Resultado:** `npm test` con 584 pruebas: 579 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa.

### 15.6: sub-bloques

El bloque toca el motor y casi todas las pantallas de Topología. Se divide en cuatro sub-bloques, cada uno con sus pruebas y la validación del usuario antes del siguiente:

| Sub-bloque | Contenido |
| --- | --- |
| 15.6.1 ✔ | Motor de correlación `intel/correlate.js` (§8): asociación con el inventario, enlaces con su clase de evidencia, tipo de enlace y troncal, capa lógica y discrepancias. Estado de las discrepancias por huella (`intel_discrepancies`) y canales `topo:getIntel` y `topo:setDiscrepancyStatus` |
| 15.6.2 ✔ | Inventario (fabricante, modelo, firmware, capacidades e interfaces) y mapa (clase de evidencia de cada enlace con la marca de «corroborada», evidencias y discrepancias al elegirlo, filtros por VLAN y por capa) |
| 15.6.3 ✔ | Seguridad: los hallazgos de 15.4, la velocidad distinta en las dos puntas de un enlace y la lista de discrepancias con su estado. Antigüedad de la tabla MAC en la pantalla y en el plan (una ubicación histórica no se usa), y el umbral de días en la Configuración (N-D7) |
| 15.6.4 ✔ | Comparación (firmware o modelo, estado y modo de las interfaces, VLAN permitidas en troncales, rutas), informe para el cliente y exportaciones (fabricante, modelo y firmware; capacidades, interfaces y discrepancias; anonimización de números de serie y descripciones de interfaz) |

### 15.6.1 (2026-12-14)

- **Motor** `services/intel/correlate.js`, puro y calculado al leer, detalle en `adaptadores.md` §9.7:
  - asocia cada equipo leído con el inventario por IP, MAC de chasis o MAC de interfaz, y reconoce dos lecturas del mismo equipo por el número de serie confirmado o la MAC de chasis;
  - arma los enlaces de LLDP, CDP y la tabla de vecinos del fabricante, deduplicados entre los dos extremos y los dos protocolos, con su lista de evidencias;
  - clase de evidencia: corroborada, confirmada o desconocida; las inferidas siguen saliendo de `applySnmp`;
  - tipo de enlace, troncal con sus VLAN permitidas, capa lógica (gateways por interfaz de VLAN o subinterfaz, subredes enrutadas) y puertos con MAC desconocidas;
  - seis tipos de discrepancia: vecino y tabla de reenvío en puertos distintos, identidad entre fuentes confirmadas, velocidad, VLAN nativa y VLAN permitidas entre las puntas de un troncal, y nombre anunciado distinto del del inventario.
- **Precisiones:**
  - **cambio respecto de §8.2:** el motor no reemplaza a `applySnmp`, que sigue alimentando el mapa, la segmentación y la seguridad como en 1.3.0. Se calcula al lado y su resultado se suma a esas pantallas en 15.6.2 a 15.6.4. Así no cambian los resultados de lo que ya está validado;
  - LLDP y CDP del mismo extremo no son fuentes independientes: el enlace queda confirmado, no corroborado;
  - la MAC del otro extremo en la tabla de reenvío de ese puerto corrobora también un enlace hacia un equipo no leído (por la MAC del inventario o la de chasis que anuncia);
  - una pista probable distinta de un valor confirmado no es discrepancia.
- **Estado de las discrepancias:** `topo:setDiscrepancyStatus` guarda `reviewed`, `expected` o `false-positive` (o vuelve a `open`) con una nota, solo para una discrepancia que existe en los datos actuales. Eliminar la red lo borra.
- **Pruebas:**
  - unitarias, `tests/unit/intel-correlate.test.js` (8 pruebas), con una red sintética de dos switches leídos, un AP y un PC: asociación, enlace corroborado y deduplicado, enlace de AP y vecino desconocido, las seis discrepancias y su estado por huella, capa lógica, puertos desconocidos y antigüedad, y los auxiliares;
  - de integración, en `tests/integration/topology.test.js`: el servicio con la base en memoria, el estado guardado y reemplazado, una huella inexistente y el borrado con la red;
  - el esquema del canal nuevo en `tests/unit/topology-map.test.js`.
- **Resultado:** `npm test` con 593 pruebas: 588 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa.

### 15.6.2 (2026-12-14)

- **Inventario:** `topo:listDevices` agrega `intel` a cada equipo leído (identificación con fuente y certeza, adaptador, capacidades, antigüedad de la tabla de reenvío, interfaces unificadas y VLAN). Columna **Fabricante y modelo (SNMP)**; en **Ver lo leído**, la identificación, el adaptador, las capacidades, la nota de tabla de reenvío antigua y la tabla de interfaces unificadas.
- **Mapa** (`services/topology/map.js` y `views/topology-map.js`):
  - cada enlace entre equipos lleva su clase de evidencia, tipo, troncal, evidencias y discrepancias; se puede elegir con el mouse o el teclado y el panel muestra todo eso;
  - marca de «corroborada» (círculo en el medio) y de discrepancia («!»), las dos en la leyenda;
  - los equipos leídos muestran fabricante, modelo, firmware, VLAN observadas y los gateways que alojan;
  - filtros por **capa** (física: solo enlaces entre equipos; lógica: solo subredes y gateways) y por **VLAN observada** (enlaces que la llevan; los demás equipos, atenuados);
  - el canal `topo:getMap` acepta `layer` y `observedVlan` (1 a 4094) en el filtro, con esquema cerrado.
- **Precisiones:**
  - los enlaces que salen solo de la tabla de reenvío son **inferidos**, aunque `applySnmp` los llame «físico probable»: la tabla sola es evidencia indirecta (§8.1);
  - el mapa marca y cuenta solo las discrepancias **abiertas o revisadas**; el estado se cambia en Seguridad (15.6.3);
  - **sin filtro por zona:** las zonas de firewall llegan con la API (1.7.0, 15.9);
  - la correlación se pide solo si la red tiene lecturas SNMP; sin ellas el mapa es el de 1.5.0;
  - **corrección:** el nodo de un gateway de la tabla de rutas que no está en el inventario no tenía VLAN observadas, y la lista de VLAN del filtro recibía un valor vacío. La prueba nueva lo detectó.
- **Pruebas:**
  - unitarias, en `tests/unit/topology-map.test.js` (3 nuevas): clase de evidencia, troncal y discrepancias en el modelo y en el SVG (marcas solo para abiertas o revisadas), enlaces inferidos de la tabla de reenvío, mapa sin correlación, capas, VLAN observada con atenuación y el esquema del canal;
  - `tests/unit/intel-labels.test.js`: las etiquetas del renderer cubren todos los valores del servicio (capacidades, estados, clases de interfaz, modos, campos de identificación, clases de evidencia, tipos de enlace y de discrepancia y sus estados);
  - de integración, en `tests/integration/topology.test.js`: el inventario con `intel` y el mapa con la correlación y la capa física, con la base en memoria;
  - prueba de formato del agrupamiento de VLAN en rangos (`lib/format.js`).
- **Resultado:** `npm test` con 598 pruebas: 593 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa. **Pendiente:** la revisión visual del inventario y el mapa con lecturas SNMP (con el agente de prueba local, no hay equipos reales).

### 15.6.3 (2026-12-14)

- **Seguridad** (`services/topology/security.js`, `intelFindings`):
  - los hallazgos de 15.4 de cada equipo leído (errores o descartes, dúplex medio, troncales sin vecino), con la referencia al equipo del inventario;
  - **velocidades distintas en las dos puntas de un enlace** (`link-speed-mismatch`), con la misma huella que la discrepancia. Certeza *confirmada* si el enlace está corroborado y *probable* si tiene una sola fuente, porque el enlace podría estar mal asociado;
  - `getSecurity` devuelve también las discrepancias con su estado.
- **Pestaña Seguridad:** sección **Discrepancias entre fuentes**, entre los hallazgos de la red actual y los de la propuesta. Cada discrepancia muestra las dos versiones con su fuente, el estado, la nota y la fecha del cambio, con un control para cambiar el estado (`topo:setDiscrepancyStatus`). Filtro: abiertas y revisadas (por omisión), todas, o esperadas y falsas.
- **Antigüedad de la tabla de reenvío** (N-D7):
  - `applySnmp` recibe `now` y `staleDays`. Las ubicaciones, las VLAN observadas de cada equipo y los enlaces por tabla de reenvío llevan la fecha de la lectura y `historical`. El fundamento del enlace y una nota del modelo lo dicen;
  - el inventario muestra la ubicación con la marca **Histórica** y su fecha;
  - la simulación (`bestLocation` y puertos compartidos) no usa una ubicación histórica, así que el plan tampoco. Un aviso cuenta los equipos que cambian de segmento con solo una ubicación histórica, y las limitaciones del plan lo explican;
  - **Configuración:** `fdbStaleDays` (entero de 1 a 90, 7 por omisión), panel **Tabla de reenvío (SNMP)**. El servicio de Topología lo recibe inyectado y lo usa también en la correlación.
- **Precisiones:**
  - el hallazgo de velocidades depende del estado de la discrepancia: si el usuario la marca como esperada o falsa, deja de informarse. Así no hay dos estados para el mismo hecho;
  - las otras cinco discrepancias se listan, pero no dan hallazgos: son diferencias entre fuentes, no condiciones de riesgo;
  - las VLAN observadas históricas siguen contando para la segmentación y las reglas de VLAN de Seguridad, como en 1.3.0. Solo el plan deja de usar las ubicaciones históricas, como pide §6.3.
- **Pruebas:**
  - unitarias, `tests/unit/intel-security.test.js` (4 pruebas, correlación sintética): nombres de las reglas, hallazgos de cada equipo con su referencia, velocidades según el estado y la clase de evidencia, y el análisis con y sin correlación;
  - en `tests/unit/snmp-plan.test.js`: ubicación histórica a los 10 días con umbral 7 (inventario, enlaces, nota, simulación y plan), vigente con umbral 30 y sin fecha actual;
  - en `tests/unit/settings.test.js`: el umbral de 1 a 90, entero;
  - de integración, en `tests/integration/topology.test.js`: Seguridad con la discrepancia revisada y el hallazgo de velocidades, que desaparece al marcarla falsa, y el umbral inyectado (30 días).
- **Resultado:** `npm test` con 604 pruebas: 599 pasan, 0 fallan y 5 se omiten (las mismas); la autoverificación de Electron pasa. **Pendiente:** la revisión visual de la pestaña Seguridad, del inventario con una ubicación histórica y de la Configuración.

### 15.6.4 (2026-12-15)

- **Comparación** (`services/topology/compare.js`, `compareReadings`): para cada equipo leído por SNMP en los dos momentos (misma IP), con el modelo unificado:
  - **identificación** (`snmp-identity-changed`): fabricante, modelo, firmware y sistema, solo si los dos valores salen de la misma fuente; sin distinguir mayúsculas ni espacios;
  - **interfaces** (`snmp-interface-changed`): estado (activa o caída) y modo (acceso, troncal o enrutada) de las físicas y los agregados, emparejadas por nombre si es único y si no por índice. Un cambio por equipo con la lista; el texto muestra hasta 10;
  - **troncales** (`snmp-trunk-vlans-changed`): VLAN agregadas y quitadas, solo si el puerto era troncal en los dos momentos;
  - **rutas** (`snmp-routes-changed`): redes agregadas, quitadas o con otro siguiente salto (incluida la ruta por omisión), solo si las dos tablas se leyeron completas.
- **Informe para el cliente:** el inventario suma el fabricante, el modelo, el firmware y el número de serie de cada equipo leído (en el documento de arquitectura, desde `applySnmp` con `identify`), la tabla de capacidades, un resumen de las interfaces físicas y agregadas por equipo y las discrepancias con su estado.
- **Exportaciones:** tablas nuevas **Capacidades**, **Interfaces** y **Discrepancias entre fuentes**; el inventario suma fabricante, modelo, firmware y número de serie.
- **Anonimización:** vacía las claves `serial` y `alias` (descripción de interfaz) y reemplaza en los textos los números de serie (de todas las fuentes) por «[número de serie]» y las descripciones por «[descripción]». Una descripción igual al nombre de una interfaz, o de menos de 3 caracteres, no se reemplaza, para no borrar los nombres de los puertos. La nota del usuario de cada discrepancia se exporta como nota y se quita.
- **Precisiones:**
  - **cambio respecto de §9:** los cambios nuevos de la comparación son **informativos**: no se marcan para revisar y no generan avisos. Así `monitor_events` no cambia y no hace falta una migración. Sus tipos están en `SNMP_DETAIL_CHANGE_KINDS`, aparte de `CHANGE_KINDS`;
  - **las políticas** de firewall se suman a la comparación con la API (1.7.0), y las tablas de **aislamiento** con su análisis (15.10);
  - el informe no lleva el detalle de cada interfaz (un switch de 48 puertos lo haría ilegible): se exporta como tabla;
  - una identificación de fuentes distintas en los dos momentos (por ejemplo, una lectura de antes de 1.6.0 y una nueva) no se compara, porque el formato del dato puede cambiar sin que cambie el equipo.
- **Pruebas:**
  - unitarias, `tests/unit/compare-intel.test.js` (7 pruebas, muestras sintéticas): tipos de cambio, sin diferencias, identificación (misma fuente, otra fuente, mayúsculas), interfaces por nombre con otro índice y sin las lógicas, troncales, más de 10 cambios, rutas (tabla ausente y cortada) y `compareRuns` de punta a punta sin avisos;
  - en `tests/unit/client-report.test.js`: el inventario con capacidades, interfaces y discrepancias, y anonimizado; `intelAliases` y la anonimización de las claves y de los textos;
  - en `tests/unit/intel-labels.test.js`: las etiquetas de los reportes cubren los valores del servicio y los tipos de cambio tienen el mismo texto en la interfaz y en los reportes;
  - de integración: las tres tablas nuevas y el inventario exportados, con y sin anonimizar, y los datos del informe.
- **Resultado:** `npm test`: las pruebas unitarias y de integración pasan (614: 609 pasan, 0 fallan, 5 se omiten). Ver la autoverificación de Electron en el informe del sub-bloque. **Pendiente:** la revisión visual de la comparación, el informe y las exportaciones.

### 15.7 (2026-12-15)

- **Matriz de compatibilidad** (`docs/compatibilidad.md`): estado por fabricante, por dato leído, riesgos conocidos sin equipo real y la tabla donde se anota cada prueba con un equipo real (fecha, modelo, firmware, versión de V-RAPTOR, SNMP, resultado y diferencias). Hoy no tiene ninguna: todo figura como **«sin probar con equipo real»**.
- **Documentación:** CHANGELOG (1.6.0), README, manual, limitaciones (lo que leen los adaptadores, la identificación, la antigüedad, la correlación y los contadores), privacidad (la anonimización de los números de serie, las descripciones de interfaz y las notas de las discrepancias), arquitectura, base de datos, `adaptadores.md` (enlace a la matriz) y [validacion.md §11](validacion.md#11-network-intelligence-multi-vendor-fase-15), con los pasos de la aceptación con equipos reales.
- **Versión 1.6.0** en `package.json`.
- **Resultado:** ver [validacion.md §11](validacion.md#11-network-intelligence-multi-vendor-fase-15). Las pruebas unitarias, de integración, de empaquetado y del instalador pasan. La autoverificación de Electron pasó después de reiniciar el equipo (WMI estaba casi colgado; ver validacion.md). **Pendientes:**
  - la revisión visual de 15.6;
  - la aceptación con equipos reales (N-D8);
  - SNMP en Linux.

### 15.8: plan y decisiones (aprobados el 2026-12-15)

**Sin equipos reales.** Todo se prueba contra un servidor HTTPS local de prueba. Las APIs de Junos y FortiOS (las rutas, el formato de las respuestas y su lectura) llegan en 15.9.

**Sub-bloques** (cada uno se valida y se autoriza su commit antes de seguir):

| Sub-bloque | Contenido |
| --- | --- |
| 15.8.1 | **Cliente HTTPS de solo lectura** (`services/api/client.js`) y **servidor de prueba** (`tests/helpers/https-server.js`), con pruebas unitarias, de integración y la prueba estática de solo lectura. Sin pantalla |
| 15.8.2 | **Credenciales de API** (`main/api-credentials.js`, con el mismo almacén seguro que SNMP) y **huellas TLS aceptadas** (`tls_pins`), canales `intel:*`, registro de actividad, panel en Relevamiento para cargarlas y para ver y aceptar la huella de un equipo, auditoría de seguridad y autoverificación |

**15.8.1, el cliente:**

- Solo `GET`. La ruta tiene que estar en la lista `api.routes` del adaptador: rutas fijas, absolutas y sin `..`, como ya verifica el contrato. Los parámetros de consulta también son fijos, salvo los que el adaptador declare.
- Solo `https:`, a una **IP privada literal** (las mismas reglas que SNMP: sin nombres, sin IP públicas; el bucle local solo en las pruebas). Puerto 443 por omisión o el de la credencial.
- TLS 1.2 como mínimo. Sin redirecciones: un 3xx se informa como error, no se sigue.
- Límites: 10 s por petición (conexión y respuesta), 5 MB por respuesta (se corta al pasarlo), una petición a la vez por equipo, la misma pausa de 20 ms entre peticiones y cancelación.
- Respuesta: solo JSON. El cuerpo crudo no se guarda ni se registra.
- Errores con un motivo fijo, sin repetir el cuerpo ni los encabezados: `unauthorized` (401), `forbidden` (403), `not-found` (404, o sea «No soportada» en esa versión), `http-status` (otro código), `too-large`, `timeout`, `not-json`, `tls-pin-mismatch`, `tls-not-pinned`, `tls-expired`, `tls-error`, `connection`, `cancelled`.
- Autenticación: `Authorization: Bearer <token>` o `Basic`. El encabezado nunca se registra ni sale en un error.
- **Prueba estática:** ningún archivo de `src/` usa `method` distinto de `GET` con `node:http(s)`, ni `request` con cuerpo; los adaptadores solo declaran `GET`.

**Decisión E-D1: cómo se valida un certificado propio del equipo (N-D5).**

- **El problema:** los equipos usan casi siempre un certificado autofirmado, o firmado por una autoridad del fabricante que el sistema no conoce, y emitido a un nombre, no a la IP. Con la validación normal de Node, que verifica la cadena hasta una autoridad conocida y el nombre, **ninguno** pasa. Node no permite agregar «confiar en este certificado aunque no sea una autoridad» sin apagar esa verificación.
- **Propuesta:** la huella SHA-256 fijada **es** la validación.
  1. **Leer la huella:** una conexión TLS que solo hace el saludo, lee el certificado y se cierra. No envía ninguna petición ni credencial. La pantalla muestra la huella, el sujeto, el emisor y las fechas, y el usuario la compara con la del equipo antes de aceptarla.
  2. **Cada consulta:** la petición sale solo si el certificado que presenta el equipo en esa misma conexión tiene exactamente la huella aceptada y está dentro de sus fechas de validez. Si no, la conexión se cierra antes de enviar nada (`tls-pin-mismatch` o `tls-expired`). Técnicamente, la verificación de la cadena de Node queda en manos del cliente (`rejectUnauthorized: false` con la comprobación propia antes de enviar).
  3. **Sin huella aceptada no se envía nada**, aunque el certificado sea válido para el sistema. Así todos los equipos se tratan igual y una IP no se confunde con un nombre.
- **Por qué es seguro:** aceptar un único certificado exacto es más estricto que aceptar cualquiera firmado por una autoridad conocida. Un atacante en el medio tendría que presentar ese mismo certificado, y sin su clave privada no completa el saludo TLS.
- **Qué cambia respecto de la §7.1:** «nunca se desactiva la validación» pasa a ser «nunca se envía nada a un certificado que no sea exactamente el aceptado». La auditoría de seguridad lo documenta, y una prueba estática verifica que `rejectUnauthorized: false` aparece solo en el cliente de la API, junto a la comprobación de la huella.

**Decisión E-D2: certificados de prueba.**

- Un certificado autofirmado y su clave, **solo para las pruebas**, en `tests/fixtures/tls/`, generados una vez con OpenSSL y rotulados como tales; un segundo certificado para el cambio de huella; un tercero vencido.
- No entran en el paquete de la app: la prueba del ASAR ya rechaza `tests/`.
- Node no puede generar certificados X.509 sin una dependencia, y generarlos en cada prueba obligaría a tener OpenSSL instalado.

**Pruebas de integración** contra el servidor local (§11): huella correcta, huella cambiada, sin huella, certificado vencido, 401, 403, ruta inexistente, una versión distinta (la respuesta trae otra versión), respuesta demasiado grande, tiempo agotado, no JSON, redirección y cancelación. Ninguna sale del equipo.

### 15.8.1 (2026-12-15)

- **Cliente** (`services/api/client.js`):
  - `createApiClient({ ip, port, routes, auth, pin })`: un cliente por equipo, con `get(path, { query, signal })`, `stats()` y `close()`. Nada más;
  - `probeCertificate({ ip, port })`: huella, sujeto, emisor, fechas y si es autofirmado, con solo el saludo TLS;
  - `verifyPinned`: la huella exacta y las fechas de validez. La petición se arma recién después, sobre el mismo socket;
  - motivos de error: `invalid`, `route-not-declared`, `tls-not-pinned`, `tls-pin-mismatch`, `tls-expired` (también un certificado todavía no válido), `tls-error`, `connection`, `timeout`, `unauthorized`, `forbidden`, `not-found`, `redirect`, `http-status` (con el código), `too-large`, `not-json`, `cancelled` y `closed`.
- **Contrato:** una ruta de `api.routes` puede llevar `query`, los nombres de los parámetros de consulta permitidos (por ejemplo `vdom` en FortiOS). Una ruta con la consulta incrustada o con otro campo se rechaza.
- **Servidor de prueba** (`tests/helpers/https-server.js`): en 127.0.0.1, con los certificados de `tests/fixtures/tls/`. Registra cada petición, para comprobar que con una huella equivocada no llega ninguna.
- **Precisiones:**
  - **E-D2:** no hay un certificado vencido aparte. Las fechas se prueban con el reloj que recibe el cliente, con el mismo certificado (vencido y todavía no válido);
  - **la prueba estática** admite `rejectUnauthorized: false` en dos archivos: el cliente de la API y el diagnóstico HTTP de 1.0.0, que no envía credenciales e informa el estado del certificado. Los únicos módulos con red HTTP, TLS o WebSocket son esos dos y la prueba de Internet; uno nuevo tiene que revisarse;
  - **«versión distinta»** (§11): el cliente entrega la respuesta tal cual. Interpretar la versión y elegir las rutas por versión es del adaptador (15.9);
  - una petición pasa por una conexión TLS nueva cada vez, así que la huella se verifica en todas.
- **Pruebas:**
  - unitarias, `tests/unit/api-client.test.js` (8 pruebas): la prueba estática de solo lectura, los métodos del cliente, los destinos, las rutas, una ruta o un parámetro no declarados sin conectar, sin huella sin conectar, la autenticación sin repetir el secreto y la huella con las fechas;
  - de integración, `tests/integration/api-client.test.js` (11 pruebas, respuestas sintéticas): la huella sin enviar nada, GET con token y con usuario, la huella cambiada (el servidor no recibe nada), fuera de fechas, 401, 403, 404, 500, redirección, no JSON, errores sin el token ni el cuerpo, respuesta demasiado grande con y sin `Content-Length`, tiempo agotado, cancelación, sin servicio en el puerto y una petición a la vez con la pausa;
  - en `tests/unit/intel-contract.test.js`: `query` en las rutas.
- **Resultado:** `npm test` completo: 633 pruebas de unitarias e integración (628 pasan, 0 fallan, 5 se omiten, las mismas) y las 2 de Electron, con la autoverificación.

### 15.8.2 (2026-12-15)

- **Credenciales de API** (`persistence/api-credentials.js`, `main/api-credentials.js`):
  - token, o usuario y contraseña, para los adaptadores `juniper` y `fortinet` (`API_ADAPTERS`), con un puerto opcional (443 por omisión);
  - el secreto se cifra con el mismo almacén seguro que SNMP; sin almacén seguro no se guarda. La interfaz recibe nombre, equipo, tipo, usuario y puerto, nunca el secreto;
  - `resolve` (solo proceso principal) da la autenticación para el cliente de 15.8.1;
  - registro de actividad: `api-credential-created`, `-updated` (con qué cambió) y `-deleted`, sin el secreto.
- **Huellas TLS** (`main/tls-pins.js`):
  - `probe`: solo IP privada o de enlace local; el certificado con solo el saludo TLS y su comparación con la huella aceptada: `new`, `same` o `changed`;
  - `accept`: vuelve a leer el certificado y exige que el equipo presente esa misma huella; la misma huella otra vez solo cambia la nota; una distinta reemplaza la anterior;
  - registro de actividad: `tls-pin-accepted` y `tls-pin-changed` (con la huella anterior).
- **Canales** `intel:*` (8; 118 en total): `getApiStorage`, `listApiCredentials`, `createApiCredential`, `updateApiCredential`, `deleteApiCredential`, `listTlsPins`, `probeCertificate` y `acceptTlsPin`, con esquemas cerrados.
- **Panel «API de los equipos (solo lectura)»** en Relevamiento (`views/topology-api.js`), debajo de SNMP:
  - credenciales de la red;
  - leer la huella de un equipo: huella en pares hexadecimales, sujeto, emisor, si es autofirmado, fechas y estado;
  - aceptarla solo después de marcar que se comparó con la del equipo, con una nota opcional;
  - huellas aceptadas.
- **Precisiones:**
  - **no hay acción para olvidar una huella:** `activity_log` no tiene una acción para eso y agregarla requiere una migración. Una huella se reemplaza aceptando la nueva, y se borra con la red;
  - **leer la huella no registra una autorización:** es solo el saludo TLS, sin petición ni credencial. La autorización se registra al consultar (15.9), como en SNMP;
  - el panel dice que todavía no se consulta ningún equipo por API.
- **Pruebas:**
  - unitarias, `tests/unit/api-credentials.test.js` (8 pruebas): el secreto cifrado, fuera de la lista, de la base en claro y del registro; cambiar sin tocar el secreto y reemplazarlo; nombre repetido, red inexistente, borrar y la cascada con la red; sin almacén seguro; el esquema cerrado de la definición; aceptar, repetir y cambiar huellas con el registro; el servicio de huellas (destino privado y la huella que el equipo ya no presenta); los canales `intel:*`, sin repetir el secreto en el error;
  - de integración, `tests/integration/tls-pins.test.js`: con el servidor local, leer la huella sin enviar nada, aceptarla, consultar con la credencial guardada y la huella aceptada, el cambio de certificado (distinta, la consulta no envía nada, no se vuelve a fijar la vieja) y reemplazarla;
  - autoverificación de Electron (4 controles nuevos, 162 en total): la credencial desde el panel sin el secreto en pantalla, la huella leída y mostrada sin que el servidor reciba nada, aceptada solo después de confirmar la comparación, la dirección pública rechazada y el token descifrado con el `safeStorage` real.
- **Resultado:** `npm test` completo en 94 s: 642 pruebas de unitarias e integración (637 pasan, 0 fallan, 5 se omiten, las mismas) y las 2 de Electron, con la autoverificación 162/162. **Pendiente:** la revisión visual del panel.

### 15.9: plan y decisiones (aprobados el 2026-12-15)

**Sin equipos reales.** Las rutas y el formato de las respuestas salen de la documentación pública de cada fabricante. Las respuestas de prueba son **muestras sintéticas, no capturadas de un equipo real**, y los dos adaptadores quedan «sin probar con equipo real» en la matriz de compatibilidad.

**Fuentes consultadas (2026-12-15):**

- **Junos:** la guía de la API REST de Juniper. Documenta `GET https://equipo:puerto/rpc/<rpc>` para las RPC de consulta, con la respuesta en JSON pidiendo `Accept: application/json`, y el puerto HTTPS 3443 por omisión (`set system services rest https port`).
- **FortiOS:** la referencia oficial de la API pide una cuenta de desarrollador de Fortinet (FNDN), así que no se pudo leer. Las rutas salen de las guías de administración de Fortinet y de bibliotecas de terceros que las usan. Cada ruta de FortiOS queda marcada «a verificar con un FortiGate real».

**Sin excepción de método:** Junos documenta GET para las RPC de consulta, así que **todo es GET**, como pide §7.1. No hace falta aprobar ninguna excepción de POST.

**Sub-bloques** (cada uno se valida y se autoriza su commit antes de seguir):

| Sub-bloque | Contenido |
| --- | --- |
| 15.9.1 | **Consulta por API y adaptador de Junos:** contrato de la parte de API de un adaptador, corrida de consulta por API (autorización, registro, límites, cancelación y guardado), migración v9 (A-D1) y el adaptador de Junos con sus muestras. Sin pantalla nueva |
| 15.9.2 | **Adaptador de FortiOS:** tabla de rutas por rango de versión (A-D3), VDOM y sus muestras |
| 15.9.3 | **Modelo unificado y pantalla:** lo leído por API se suma al modelo unificado (A-D2): identificación, interfaces con su zona, vecinos, rutas, ARP y el bloque de firewall; capacidades API y firewall; consulta por API desde el panel «API de los equipos», consultas anteriores y autoverificación |

**15.9.1, la consulta:**

- **Contrato:** la parte `api` de un adaptador suma, además de `routes`:
  - `defaultPort`: el puerto si la credencial no indica otro (Junos 3443, FortiOS 443). Hoy el puerto por omisión es 443 para todos (`DEFAULT_API_PORT`); pasa a ser el del adaptador;
  - `plan(version)`: función pura que, con la versión leída en la primera ruta, devuelve qué rutas declaradas leer. Si la versión no está contemplada, devuelve solo la primera y el resto queda «No soportada en esta versión»;
  - `normalize(raw)`: función pura, como la de SNMP. Recibe `{ responses: { ruta: cuerpo | { error } }, version }` y devuelve la lectura de API. No abre conexiones, como los adaptadores SNMP (la prueba de importaciones ya lo verifica).
- **Destinos:** IP privada literal con una credencial de API de la red; hasta 32; la huella TLS aceptada para esa IP y ese puerto es obligatoria. Sin huella, ese equipo falla con `tls-not-pinned` antes de enviar nada y los demás siguen.
- **Autorización:** la misma de SNMP (quién autorizó, confirmación y nota), registrada antes de enviar nada (`run-authorized`). Registra la IP, el nombre de la credencial, el adaptador y el puerto, nunca el secreto.
- **Ritmo:** un equipo a la vez, las rutas de a una con la pausa del cliente, 10 s por ruta, 5 MB por respuesta, la corrida entera 10 minutos como SNMP, y cancelación.
- **Errores por ruta:** cada ruta guarda su estado con los motivos del cliente: `ok`, `not-found` (No soportada), `forbidden` (el perfil no da permiso para esa ruta), `too-large`, `timeout`, etc. Una ruta con error no frena a las demás, salvo `unauthorized`, `tls-*` y `connection`, que cortan ese equipo porque fallarían igual.
- **Qué se guarda:** una observación `method = 'api'` por equipo con lo normalizado, el estado de cada ruta, la versión leída, el adaptador y su versión. **El cuerpo crudo no se guarda ni se registra** (§7.1).

**Decisión A-D1: dónde queda la corrida de API.**

- **El problema:** `discovery_runs.kind` hoy admite `discovery`, `isolation` y `snmp`. La migración v8 preparó `observations.method = 'api'`, pero no un tipo de corrida para la API.
- **Propuesta:** **migración v9** que suma `api` a `discovery_runs.kind`, reconstruyendo la tabla como en v5. Así las consultas por API se listan aparte, no se mezclan con las SNMP y cada una registra su autorización. No cambia ningún dato guardado.
- **Alternativa descartada:** guardar la consulta por API como corrida `snmp` con el método `api`. Evita la migración, pero la corrida diría SNMP sin serlo y todas las consultas de lecturas SNMP tendrían que filtrar el método.

**Junos (15.9.1).** Usuario de clase `read-only`, autenticación Basic (usuario y contraseña), `system services rest https` con un certificado del equipo y `control allowed-sources` limitado al equipo del técnico. RPC por GET, sin parámetros:

| Ruta | Equivale a | Da |
| --- | --- | --- |
| `/rpc/get-software-information` | `show version` | Nombre, modelo y versión de Junos. Se lee primero |
| `/rpc/get-chassis-inventory` | `show chassis hardware` | Número de serie y descripción del chasis |
| `/rpc/get-interface-information` | `show interfaces` | Interfaces físicas y lógicas: estados, velocidad, MTU, MAC, contadores, direcciones, **`snmp-index`** (para unirlas con `ifIndex`) y **zona de seguridad** de cada unidad lógica |
| `/rpc/get-lldp-neighbors-information` | `show lldp neighbors` | Vecinos LLDP |
| `/rpc/get-route-information` | `show route` | Rutas de todas las tablas, con protocolo y siguiente salto |
| `/rpc/get-arp-table-information` | `show arp` | ARP |
| `/rpc/get-ethernet-switching-table-information` | `show ethernet-switching table` | Tabla de reenvío, solo en modo de switching. Si no aplica, «No soportada» |
| `/rpc/get-vlan-information` | `show vlans` | VLAN con sus interfaces |
| `/rpc/get-zones-information` | `show security zones` | Zonas con sus interfaces |
| `/rpc/get-firewall-policies` | `show security policies` | Políticas en orden: zonas de origen y destino, direcciones, aplicaciones, acción, si está habilitada y si registra |

- **Formato:** el JSON de Junos envuelve cada valor en listas (`{"software-information":[{"host-name":[{"data":"srx"}]}]}`). Un auxiliar puro lo aplana y la prueba lo cubre con las formas documentadas.
- **Sin tabla por versión:** estas RPC existen en todas las versiones de Junos que tiene un SRX345. Si una no existe, el equipo responde con error y queda «No soportada».
- **Rutas:** con más de 2000 rutas, la tabla se descarta como en SNMP (`too-large` con la cantidad); si la respuesta pasa los 5 MB, el cliente la corta.
- **Lo que no se lee:** el clúster de chasis (nodos y estado), que queda para cuando haya un equipo real en clúster; las interfaces `reth` se clasifican igual por el nombre.

**FortiOS (15.9.2).** Administrador de API con un perfil de solo lectura y hosts de confianza, token en `Authorization: Bearer` (nunca en la URL). Todas las rutas llevan `vdom`: el que indique el usuario en la credencial, `root` por omisión. La definición de la credencial de 15.8.2 (esquema cerrado) suma `vdom`, opcional y solo para `fortinet`, con su campo en el panel. La envoltura de cada respuesta trae `version`, `build` y `serial`.

| Ruta | Da |
| --- | --- |
| `/api/v2/monitor/system/status` | Nombre, modelo, número de serie y versión de FortiOS. Se lee primero |
| `/api/v2/cmdb/system/interface` | Configuración de las interfaces: tipo (física, VLAN, agregado, túnel, *loopback*), VLAN e interfaz padre, miembros de un agregado, dirección, rol, alias y descripción |
| `/api/v2/monitor/system/interface` | Estado, velocidad, dúplex, MAC y contadores |
| `/api/v2/cmdb/system/zone` | Zonas con sus interfaces |
| `/api/v2/cmdb/firewall/policy` | Políticas en orden: interfaces o zonas de origen y destino, direcciones, servicios, acción, estado, registro y NAT (NAT se muestra y no se evalúa, §6.5) |
| `/api/v2/monitor/router/ipv4` | Tabla de rutas IPv4 activa |
| `/api/v2/monitor/network/lldp/neighbors` | Vecinos LLDP (si LLDP está habilitado en la interfaz) |
| `/api/v2/monitor/network/arp` | ARP |

- **Las interfaces** se unen con las de SNMP por el nombre (en FortiOS, `ifName` es el nombre de la interfaz). Si no coincide, la interfaz queda solo con lo de la API.
- **FortiSwitch y FortiAP administrados** (`switch-controller`, `wifi`): pasan a 15.10, donde se usan para el aislamiento de invitados en el AP. Así 15.9 se queda con lo que pide su fila de §13.

**Decisión A-D3: versiones de FortiOS contempladas.**

- **Propuesta:** se contemplan **FortiOS 7.0, 7.2, 7.4 y 7.6** con la misma tabla de rutas, porque las rutas de arriba existen en todas según las fuentes. Con una versión anterior a 7.0 se lee solo `system/status`, y el resto queda «No soportada en esta versión», no como error. Una versión posterior a 7.6 se lee con la tabla de 7.6 y queda marcada como «versión no probada».
- **Por qué:** 6.4 y anteriores ya no tienen soporte de Fortinet, y `network/arp` no existe antes de 6.4. Una ruta que devuelve 404 en una versión contemplada queda «No soportada», sin romper la lectura.

**Decisión A-D2: cómo se juntan SNMP y API en el modelo unificado (15.9.3).**

- **Propuesta:** el modelo de un equipo sale de su última lectura SNMP **y** de su última lectura por API, cada una con su fuente (`snmp:<MIB>` o `api:<ruta>`):
  - **identificación:** la API entra como fuente **confirmada** (§5.1 ya la prevé). Si contradice a otra confirmada, es una discrepancia `identity-mismatch`, con el motor de 15.6;
  - **interfaces:** se unen por `snmp-index` en Junos y por nombre en FortiOS. Lo de SNMP sigue mandando en los campos que ya tiene; la API completa los que faltan (sobre todo la **zona**) y suma las interfaces que SNMP no vio;
  - **vecinos, rutas, ARP y reenvío:** si SNMP no los leyó con datos, se toman de la API; si los dos los tienen, vale SNMP y la API queda como fuente adicional en la procedencia. Los vecinos LLDP de la API son el mismo extremo que los de SNMP, así que no cuentan como evidencia independiente (15.6);
  - **firewall:** solo de la API: zonas con sus interfaces y políticas tal cual, en su orden;
  - **un equipo leído solo por API** (sin SNMP) también tiene modelo, con las interfaces por nombre.
- **Capacidades:** `api` y `firewall` pasan a `verified` con la ruta que las dio, `unsupported` con 404, `unreachable` con 401, 403 o sin conexión.
- **Lo que queda para 15.10:** el análisis de las políticas, el aislamiento de invitados, la comparación de políticas, el informe y las exportaciones con zonas y políticas, y la regla de Seguridad de API con permiso de escritura. **En 15.9 no se detecta si la credencial tiene permiso de escritura:** ninguna de las rutas de arriba lo informa sin leer la configuración de usuarios. La guía insiste en crear un usuario o un token de solo lectura.

**Pantalla (15.9.3),** en el panel «API de los equipos»:

- **Consultar por API:** elegir equipos (IP y credencial), con aviso si falta la huella aceptada; la autorización como en SNMP; progreso por ruta y cancelación;
- **Consultas anteriores:** por equipo, el adaptador, la versión leída y el estado de cada ruta;
- **Inventario:** la fuente `api:` en la identificación y la zona de cada interfaz;
- **Manual:** la guía de configuración de cada fabricante.

**Pruebas:**

- unitarias: el contrato de `api` (`defaultPort`, `plan`, `normalize`), el aplanado del JSON de Junos, `plan` por versión de FortiOS, `normalize` de cada ruta con las muestras sintéticas, la unión SNMP y API, y la prueba estática de solo lectura con las rutas nuevas;
- de integración, con el servidor HTTPS de prueba sirviendo las muestras: una consulta completa por fabricante, la huella faltante o cambiada (sin enviar nada), una ruta 404 («No soportada»), 403 en una ruta (las demás siguen), 401 (corta el equipo), una versión no contemplada, una respuesta demasiado grande, cancelación y que el cuerpo crudo no queda en la base ni en el registro;
- de la migración v9: una base v8 con corridas y observaciones migra sin perder nada;
- autoverificación de Electron: una consulta por API desde el panel contra el servidor local.

### 15.9.1 (2026-12-15)

- **Contrato** (`intel/contract.js`): la parte `api` de un adaptador es `{ routes, defaultPort, plan, normalize }`, con al menos una ruta, sin rutas repetidas y sin otros campos. `apiPlan` valida lo que devuelve `plan`: solo rutas declaradas, sin la primera ni repetidas.
- **Migración v9** (A-D1): `discovery_runs.kind` admite `api`. La tabla se reconstruye con las mismas columnas y sus claves foráneas, sin cambiar ningún dato.
- **Consulta** (`services/api/run.js` y `startApi` en `main/topology.js`):
  - **destinos:** IP privada con una credencial de API guardada de la red, hasta 32. Antes de enviar nada se valida que la credencial sea de la red y que su adaptador tenga API;
  - **puerto:** el de la credencial o el del adaptador. Sin huella aceptada para esa IP y ese puerto, el equipo queda `tls-not-pinned` sin enviar nada;
  - **autorización:** se registra antes de enviar nada (`run-authorized` con `kind: 'api'`, IP, puerto, credencial, adaptador y si tiene huella). La corrida se guarda con `kind = 'api'` y `methods = ['api']`;
  - **por equipo:** la primera ruta da la versión; si falla, no se pide nada más. Las demás se piden de a una. Una ruta con error no frena a las otras, salvo credencial rechazada, TLS o sin conexión;
  - **observación** `method = 'api'`: lo normalizado, la versión, el puerto, el adaptador y el estado de cada ruta (`routeStatus`): `ok`, `error` (con el motivo del cliente y el código HTTP si lo hay), `unrecognized`, `unsupported-version` o `not-read`. El cuerpo crudo no se guarda ni se registra;
  - `listApiRuns` y `getApiRun`. **Todavía sin canal IPC ni pantalla** (15.9.3).
- **Adaptador de Junos** (`intel/adapters/junos-api.js`, como `api` del adaptador `juniper`): las 10 RPC del plan, puerto 3443, sin tabla por versión. Lee el JSON de Junos (valores en listas con `data`) y da la lectura de API descrita en `adaptadores.md` §12:
  - sistema e identificación confirmada con la fuente `api:<ruta>`: modelo, Junos y número de serie;
  - interfaces físicas y lógicas con su índice SNMP, zona y direcciones;
  - vecinos LLDP, rutas, ARP, tabla de reenvío y VLAN, en las formas de ELS y la anterior;
  - zonas y políticas en su orden.
- **Precisiones:**
  - **`plan` recibe el cuerpo de la primera ruta**, no la versión ya leída: así cada adaptador lee la versión a su manera;
  - **el estado de cada ruta se llama `routeStatus`** y no `routes`, que es la tabla de rutas de la lectura;
  - **error de Junos:** una RPC que no existe o no aplica (por ejemplo, la tabla de reenvío fuera del modo de switching) puede responder con un código distinto de 404 o con un cuerpo de error. En el primer caso queda `error` con su código; en el segundo, `unrecognized`. Solo el 404 se lee como «No soportada»; cómo responde un SRX real se anota en la matriz de compatibilidad;
  - **zona:** la de `show security zones` manda; si esa ruta no respondió, la de `show interfaces` (`logical-interface-zone-name`);
  - **registro de una política:** `log` es `true` solo si la salida lo muestra; si no, queda en null y no se afirma «sin registro» (§6.5, 15.10);
  - **ARP y reenvío:** se quita el puerto entre corchetes de la interfaz de una VLAN (`irb.20 [ge-0/0/2.0]`); la tabla de reenvío de ELS da la VLAN por nombre y el número sale de `show vlans`;
  - **límites de la lectura:** más de 2000 rutas no se guardan (nota `too-large` con la cantidad); cada lista, como máximo 10 000 filas (nota `truncated`);
  - **perfil de capacidades:** como el adaptador de Juniper ahora tiene API, el perfil de un equipo Juniper dice «sin credenciales» solo si la red no tiene una credencial de API de Juniper; si la tiene, «credencial cargada, sin consulta por API todavía». La consulta por API todavía no cambia el perfil (15.9.3);
  - **clúster de chasis:** con dos motores de ruteo, la versión sale del primero (`multi-routing-engine-results`); el resto del clúster no se lee.
- **Muestras** (`tests/fixtures/api/junos/`, una por RPC): sintéticas, no capturadas de un equipo real, armadas con la forma del JSON de Junos y las etiquetas XML documentadas. Cada una lleva el campo `_muestra` con esa aclaración.
- **Pruebas:**
  - unitarias:
    - `tests/unit/junos-api.test.js` (8 pruebas): la parte `api` del adaptador, el JSON de Junos, el plan, la versión en sus tres formas, la lectura completa de las muestras, las formas anteriores, una respuesta con otra forma y más de 2000 rutas;
    - `tests/unit/api-run.test.js` (8 pruebas): destinos, orden y parámetros, la primera ruta con error, errores por ruta, los motivos que cortan, el plan por versión, `normalize` con error y la cancelación;
    - en `intel-contract.test.js`, el contrato de `api` y `apiPlan`; en `topology-schema.test.js`, la migración v9; en `intel-identity.test.js`, la credencial de API por adaptador en el perfil;
  - de integración, `tests/integration/api-run.test.js` (5 pruebas), con el servidor HTTPS local sirviendo las muestras:
    - una consulta completa (solo GET, en orden, lo guardado sin el cuerpo crudo ni la contraseña, la autorización y el fin en el registro);
    - sin huella y con el certificado cambiado, sin enviar nada;
    - 404, 403 y una forma no reconocida, con el resto leído, y la credencial rechazada que corta el equipo;
    - las validaciones antes de enviar nada;
    - el puerto 3443 por omisión y la cancelación.
- **Resultado:** `npm test` completo: 667 pruebas de unitarias e integración (662 pasan, 0 fallan, 5 se omiten, las mismas) y las 2 de Electron, con la autoverificación.

### 15.9.2 (2026-12-15)

- **Adaptador de FortiOS** (`intel/adapters/fortios-api.js`, como `api` del adaptador `fortinet`): las 8 rutas del plan, todas por GET y con el parámetro `vdom`, puerto 443 y token en `Authorization: Bearer`. Da la lectura de API descrita en `adaptadores.md` §12:
  - sistema e identificación confirmada con la fuente `api:<ruta>`: modelo, FortiOS y número de serie;
  - interfaces del VDOM leído, con la configuración y el estado unidos por nombre, la zona, el rol, la VLAN y su interfaz padre, y los miembros de un agregado;
  - zonas, políticas en su orden, rutas IPv4 activas, vecinos LLDP y ARP. FortiOS no da tabla de reenvío ni VLAN en estas rutas: quedan en null.
- **Versiones (A-D3):** `plan` lee la versión de la envoltura de `system/status`. De 7.0 a 7.6 se leen todas las rutas. Antes de 7.0, o si la versión no se reconoce, solo el estado, y el resto queda `unsupported-version`. Después de 7.6 se lee todo, con la nota `untested-version`.
- **VDOM (migración v10):** `api_credentials` suma la columna `vdom`: opcional, de 1 a 31 letras, números, `_` o `-`, y solo para `fortinet`. Sin VDOM se consulta `root`.
  - Si la credencial deja de ser de Fortinet, el VDOM se borra. El registro de actividad anota el VDOM y, al cambiarlo, `changed: ['vdom']`;
  - el panel «API de los equipos» muestra el campo solo para Fortinet, y el puerto por omisión de cada adaptador (Junos 3443, FortiOS 443);
  - la autorización registrada y lo que devuelve `startApi` llevan el VDOM de cada destino de Fortinet.
- **Precisiones:**
  - **la consulta pasa los parámetros a `normalize`** (`query`): FortiOS los necesita para quedarse con las interfaces del VDOM leído, porque `cmdb/system/interface` trae las de todos;
  - **la interfaz de la lectura de API suma** `vlan` y `members` (también en Junos, en null y vacío) y, solo en FortiOS, `role`;
  - **una política** guarda `vendorAction` (la acción tal cual) y, en FortiOS, `logMode`. Una acción que no es aceptar ni denegar (por ejemplo, `ipsec`) queda con `action` en null. `logtraffic` `all` o `utm` es `log: true`; `disable` es `false`;
  - **dúplex:** el estado de una interfaz trae un número. Se toma 1 como completo y 0 como medio, **sin verificar con un equipo real**;
  - **LLDP:** FortiOS no informa el subtipo del chasis ni del puerto. Un valor con forma de MAC queda `macAddress`; el resto, sin subtipo. Las direcciones de administración pueden venir en `addresses` o en `management_address`;
  - **rutas:** el protocolo `connect` es `connected`, y el gateway 0.0.0.0 no es un siguiente salto;
  - **la envoltura:** solo una respuesta con `status: 'success'` y `results` se interpreta. Cualquier otra queda `unrecognized`.
- **Muestras** (`tests/fixtures/api/fortios/`, una por ruta): sintéticas, no capturadas de un equipo real. Hay una interfaz de otro VDOM, una VLAN de invitados con su zona, una política `ipsec` y una con registro `utm`.
- **Pruebas:**
  - unitarias:
    - `tests/unit/fortios-api.test.js` (8 pruebas): la parte `api` del adaptador, la envoltura y la versión, el plan por versión, la lectura completa de las muestras, otro VDOM, respuestas con otra forma y versión posterior a 7.6, solo el estado y más de 2000 rutas, y LLDP;
    - en `api-credentials.test.js`, el VDOM en la credencial y en los canales; en `intel-labels.test.js`, que el puerto por omisión del renderer coincide con el de cada adaptador; en `topology-schema.test.js`, la migración v10;
  - de integración, en `tests/integration/api-run.test.js`, una consulta completa a un FortiGate: `?vdom=root` en cada petición, la interfaz de otro VDOM fuera, el token fuera de la base y del registro, y una versión anterior a 7.0 que lee solo el estado.
- **Resultado:** `npm test` completo: 679 pruebas de unitarias e integración (674 pasan, 0 fallan, 5 se omiten, las mismas que antes) y las 2 de Electron, con la autoverificación.

### 15.9.3: sub-bloques (aprobados el 2026-12-15)

| Sub-bloque | Contenido |
| --- | --- |
| 15.9.3.1 | **Lo leído por API en el modelo unificado** (A-D2): identificación confirmada, interfaces con su zona, lo que SNMP no leyó, bloque de firewall, capacidades `api` y `firewall`, equipos leídos solo por API, discrepancia de identificación; el inventario muestra de qué lectura sale cada dato y la zona de cada interfaz |
| 15.9.3.2 | **Pantalla:** canales IPC, consulta por API desde el panel «API de los equipos» con autorización, progreso y cancelación, consultas anteriores, manual y autoverificación de Electron |

### 15.9.3.1 (2026-12-15)

- **Unión** (`intel/api-merge.js`, usado por `toUnified`): el modelo de un equipo sale de su última lectura SNMP y de su última lectura por API (`repo.listApiReadings`), con la fuente de cada dato:
  - **identificación:** las pistas de la API (`api:<ruta>`) y el fabricante del adaptador que respondió entran como fuentes confirmadas, después de las de SNMP. Si contradicen a otra confirmada, la correlación da `identity-mismatch`;
  - **interfaces:** se unen por índice SNMP (Junos) o por nombre (FortiOS). Lo de SNMP manda; la API completa lo que falta (descripción, estados, velocidad, dúplex, MTU, MAC, contadores) y suma la zona, el rol y la VLAN. Las que SNMP no vio se suman con el índice que informa la API, o sin índice. Cada interfaz dice su origen (`snmp`, `snmp+api` o `api`) y qué campos completó la API (`apiFields`);
  - **direcciones, vecinos, rutas, ARP y reenvío:** si SNMP no los leyó con datos, salen de la API; si los leyó, vale SNMP y la ruta de la API se suma a las fuentes de la procedencia;
  - **firewall:** zonas y políticas tal cual, en su orden, con las rutas que las dieron. El equipo suma la función `firewall` y sus enlaces son de tipo firewall;
  - **un equipo leído solo por API** tiene modelo con el adaptador que respondió. Es router si tiene rutas que no son conectadas.
- **Perfil de capacidades:**
  - `api` verificada con la ruta del sistema; no accesible si la última consulta falló por credencial, permiso, TLS o conexión (aunque haya una lectura anterior, que se sigue usando);
  - `firewall` verificada con las rutas de zonas y políticas; no soportada con 404 o una versión no contemplada; no accesible con 401 o 403;
  - interfaces, LLDP, ARP, rutas, tablas MAC y VLAN que SNMP no verificó y la API leyó con datos quedan verificadas con la fuente `api:<ruta>`.
- **Contrato:** cada ruta de la parte `api` de un adaptador puede declarar `blocks`, los bloques de la lectura que da. Con eso, el perfil sabe por qué falta un bloque. Junos y FortiOS los declaran.
- **Lecturas** (`repo.listApiReadings`): por IP, la última observación por API con datos y el último intento, también si falló sin datos (del resumen de la corrida). No se guarda nada nuevo.
- **Servicio:** la correlación recibe las lecturas por API y se calcula si hay lecturas SNMP **o** por API: inventario, mapa, Seguridad, exportaciones, informe y anonimización (que suma los nombres que dio la API).
- **Inventario:**
  - la columna «Fabricante y modelo (SNMP o API)» dice si el equipo se leyó por SNMP y API o solo por API;
  - un equipo leído solo por API tiene su botón «Ver lo leído»;
  - en lo leído: las lecturas que dieron el modelo (fecha, versión y VDOM de la de API), las fuentes `api:` de la identificación, la zona y el rol de cada interfaz, el origen de las interfaces y un resumen del firewall (cuántas zonas y políticas).
- **Precisiones:**
  - **los hallazgos siguen saliendo solo de SNMP.** Una interfaz que solo vio la API, o un dato que completó la API, no da hallazgos: el dúplex medio de FortiOS está sin verificar y el análisis de lo leído por API es de 15.10;
  - **las VLAN de la API no se suman todavía:** A-D2 no las incluye y las clases de VLAN dependen de Q-BRIDGE;
  - **vecinos leídos por API:** son el mismo extremo que informaría LLDP-MIB, así que solo se usan si SNMP no leyó vecinos. Su evidencia dice «API (vecinos LLDP)». Sin índice SNMP, el extremo del enlace lleva el nombre del puerto;
  - **la tabla de reenvío de la API** usa la fecha de la consulta por API para su antigüedad;
  - **el mapa** todavía dibuja solo los enlaces de las lecturas SNMP. Un enlace que sale de un vecino leído por API está en la correlación, el inventario y Seguridad, pero no en el mapa: queda para 15.9.3.2.
- **Pruebas:**
  - unitarias, `tests/unit/intel-api-model.test.js` (7 pruebas): un FortiGate leído solo por API, SNMP y API del mismo SRX, el dúplex completado por la API que no da hallazgos, las capacidades por el estado de las rutas y la última consulta, la discrepancia de identificación, la correlación con un equipo leído solo por API (enlace de firewall con el nombre del puerto) y la unión de interfaces;
  - de integración, en `tests/integration/api-run.test.js`: el intento fallido en `listApiReadings`, y el FortiGate leído en `getIntel` con su zona, su firewall y, tras una lectura de FortiOS 6.4, el firewall no soportado.
- **Resultado:** `npm test` completo: 686 pruebas de unitarias e integración (681 pasan, 0 fallan, 5 se omiten, las mismas que antes) y las 2 de Electron, con la autoverificación.

### 15.9.3.2 (2026-12-15)

- **Canales IPC** (`main/ipc/handlers/topology.js`, esquema cerrado): `topo:startApi { networkId, targets: [{ ip, credentialId }], authorization }` (hasta 32 destinos), `topo:listApiRuns { networkId }` y `topo:getApiRun { runId }`. Se cancela con `topo:cancel`; los eventos van por `topo:event` con `kind: 'api'`. La interfaz envía solo la IP y el id de la credencial: el secreto nunca pasa por el renderer.
- **Panel «API de los equipos»** (`views/topology-api.js`), debajo de las credenciales y las huellas:
  - **equipos:** IP y credencial, hasta 32 y sin repetir. Cada uno muestra si tiene huella aceptada para su IP y el puerto de su credencial; sin huella se puede agregar igual, pero se avisa que no se le enviará nada. «Agregar los equipos con huella aceptada» suma los de las huellas aceptadas que corresponden a una sola credencial por el puerto;
  - **autorización** como en SNMP; **progreso** por equipo y por ruta (`Equipo 1 de 2 (IP) · leyendo /ruta (3 de 7)`), **cancelación** y el resultado por equipo con su motivo;
  - **consultas anteriores:** las últimas 10, por equipo: IP y puerto, nombre y modelo, adaptador, credencial y VDOM, resultado y motivo, versión, el **estado de cada ruta** (resumen y detalle con el motivo y el código HTTP) y pedidos, bytes y duración;
  - mientras corre una consulta no se cambia de red; al terminar se actualizan el inventario y el mapa.
- **Mapa** (`services/topology/map.js`): un enlace que solo informa un vecino leído por API (evidencia «API (vecinos LLDP)») entre dos equipos del inventario se dibuja como conexión física confirmada, con sus puertos, su clase de evidencia, su tipo y el fundamento «Vecino LLDP leído por la API del equipo». Si SNMP ya dibuja ese par, no se repite. Sigue los filtros de capa y de VLAN observada. Esto completa lo que quedó pendiente en 15.9.3.1.
- **Manual:** la sección «API de los equipos» con la consulta, las consultas anteriores, qué cambia con lo leído y una guía del acceso de solo lectura en Junos (usuario `read-only`, `system services rest https`, `control allowed-sources`) y en FortiOS (perfil de solo lectura, administrador de API REST con hosts de confianza y token), tomada de la documentación pública de cada fabricante y para verificar con la de cada versión.
- **Autoverificación de Electron:** el servidor HTTPS local sirve las muestras sintéticas de FortiOS y acepta el token de prueba. Desde el panel: la credencial, la huella, el equipo, la autorización y la consulta. Verifica:
  - que se rechaza sin autorización y a una dirección pública;
  - que el servidor recibió solo las 8 rutas de FortiOS, por GET, con `?vdom=root` y la credencial, y ninguna petición al leer la huella;
  - la consulta en «Consultas anteriores», con el adaptador y las 8 rutas leídas;
  - que el token no está en lo guardado ni en la pantalla;
  - el equipo 127.0.0.1 con lectura SNMP (agente de prueba) y por API (FortiGate de muestra) en el modelo unificado, con la zona y las 5 políticas.
- **Pruebas:** en `topology-map.test.js`, el enlace leído por API en el mapa (dibujado, con sus puertos y su tipo, sin repetir un par que ya dibuja SNMP y fuera de la capa lógica).
- **Precisiones:**
  - **la credencial se elige por equipo**, no una para toda la consulta como en SNMP: un SRX y un FortiGate usan credenciales distintas;
  - **sin huella, el equipo se puede agregar igual:** el servicio lo deja `tls-not-pinned` sin enviar nada, y el panel lo avisa antes.
- **Resultado:** `npm test` completo: 687 pruebas de unitarias e integración (682 pasan, 0 fallan, 5 se omiten, las mismas que antes) y las 2 de Electron, con la autoverificación, que incluye las verificaciones nuevas de la consulta por API. En la primera corrida, la verificación de fluidez de la interfaz marcó una pausa de 960 ms con el equipo cargado; al repetir la etapa de Electron pasó. **Pendiente:** la revisión visual del panel de consulta y de las consultas anteriores.

### 15.10: plan y decisiones (aprobados el 2026-12-15)

**Sin equipos reales.** Todo se valida con las muestras sintéticas de Junos y FortiOS. Lo que depende de cómo responde un equipo real queda «sin probar con equipo real» en la matriz de compatibilidad.

**Sub-bloques** (cada uno se valida y se autoriza su commit antes de seguir):

| Sub-bloque | Contenido |
| --- | --- |
| 15.10.1 | **Análisis de las políticas** (§6.5): módulo puro `intel/firewall.js`, zonas relacionadas con segmentos (F-D1), qué se evalúa y qué queda para revisar a mano (F-D2), tres reglas de Seguridad y la tabla de políticas en el inventario |
| 15.10.2 | **Aislamiento de invitados con sus cuatro capas** (§9): módulo puro `topology/guest-isolation.js`, aislamiento entre clientes en el AP de FortiOS (F-D4), el DNS del origen en las verificaciones nuevas (F-D6), resultado por segmento (F-D5) y su sección en la pestaña Seguridad |
| 15.10.3 | **Planificador, comparación, informe y exportaciones:** el plan con las zonas, las interfaces y las políticas leídas; la comparación de políticas entre dos consultas por API; el informe y las exportaciones con zonas, políticas y aislamiento; la anonimización de los nombres de zona y de política |

**15.10.1, el análisis de las políticas:**

- **Zona → segmento (F-D1):** una zona corresponde a un segmento si alguna de sus interfaces tiene una dirección leída dentro de la subred del segmento. El tipo del segmento sale del perfil que le asignó el usuario (invitados, usuarios, servidores críticos, gestión…). Una zona sin direcciones, o con direcciones fuera de los segmentos conocidos, queda «sin segmento» y sus políticas no se usan para las reglas de abajo.
- **Qué se evalúa (F-D2):** solo lo que se afirma sin interpretar objetos. «Cualquiera» es `all` en las direcciones y `ALL` en los servicios de FortiOS, y `any` en Junos. Cualquier otro nombre es un objeto que no se leyó: la política se muestra y queda «revisar a mano» con el motivo (objetos de dirección o de servicio, NAT, acción que no es aceptar ni denegar). Nunca se supone el contenido de un objeto.
- **Reglas nuevas de Seguridad** (con la estructura de 1.2.0, solo políticas habilitadas):
  - `fw-guest-to-internal`: una política que acepta desde una zona de un segmento de invitados hacia una zona de un segmento interno, crítico o de gestión. Severidad alta. Certeza confirmada si origen y destino son «cualquiera»; probable si son objetos (no se sabe a qué direcciones llegan);
  - `fw-any-any`: una política que acepta de cualquier origen a cualquier destino con cualquier servicio. Severidad media; alta si además va de invitados a interno;
  - `fw-no-log`: una política que acepta y **dice** que no registra (`log: false`). Si la respuesta no lo dice (`null`), no se afirma nada. Severidad baja.
- **Inventario,** en lo leído de un firewall: la tabla de zonas (interfaces y segmento) y la de políticas en su orden, con origen, destino, servicios, acción, estado, registro y la evaluación (evaluada, o revisar a mano y por qué).
- **Los hallazgos de interfaces** (dúplex medio, errores) siguen saliendo solo de SNMP (15.9.3.1).
- **«SNMP sin cifrado» (§9)** ya lo cubre la regla `snmp-v2c` de 1.3.0: no se agrega otra.

**15.10.2, el aislamiento de invitados:** para cada segmento con un perfil de confianza «no confiable» (el de invitados u otro del usuario), cuatro capas que no se mezclan:

| Capa | De dónde sale |
| --- | --- |
| Configuración observada | VLAN del segmento (indicada o vista en la tabla de reenvío), zonas que le corresponden (F-D1) y políticas leídas desde esa zona: hacia segmentos internos, críticos y de gestión; DNS y DHCP permitidos; aislamiento entre clientes del SSID en el AP, si la API lo informa (F-D4) |
| Configuración inferida | Lo que se deduce, dicho como inferido: por ejemplo, «el firewall tiene interfaces en las dos subredes, así que el tráfico pasa por sus políticas», o «no hay ruta conocida entre los dos segmentos» |
| Política recomendada | La del perfil de invitados del planificador (solo Internet, DHCP y DNS, aislamiento entre clientes) o, si hay una propuesta aceptada, sus reglas desde ese segmento |
| Prueba activa | La última verificación de aislamiento (T-D7) desde un origen no confiable cuya subred es la del segmento, o «sin prueba» |

- **Qué revisa:** invitados hacia servidores, gestión y redes críticas; DNS y DHCP; aislamiento entre clientes en el AP; si los invitados usan un DNS interno (F-D6).
- **Resultado por segmento (F-D5):** «no aislado (verificado)», «aislado para lo probado (verificado)», «la configuración permite acceso interno, sin prueba», «configuración compatible con aislamiento, sin prueba», «la configuración y la prueba no coinciden» o «sin datos». **Sin prueba activa nunca dice aislado** (§9).
- **Pantalla:** sección «Aislamiento de invitados» en la pestaña Seguridad, con las cuatro capas por segmento, cada dato con su fuente y su fecha, y el acceso a la verificación de aislamiento.

**15.10.3, el resto:**

- **Plan (sin comandos, N-D6):** para cada segmento propuesto, las interfaces y zonas del firewall leído que hoy atienden su subred, y una verificación previa por cada política leída que contradice la matriz (por ejemplo, «la política 7 acepta de invitados a servidores: revisarla antes de aplicar»). Los nombres son los del equipo.
- **Comparación (fase 13):** entre dos consultas por API del mismo equipo, políticas agregadas, quitadas y cambiadas (acción, estado, origen, destino o servicios), por su identificador o, si no tiene, por su nombre. Informativa, como la de 15.6.4.
- **Informe y exportaciones:** tablas de zonas, de políticas con su evaluación y del aislamiento de invitados con las cuatro capas. La anonimización quita además los nombres de zona y de política (§9).

**Decisiones para aprobar:**

| # | Decisión propuesta | Recomendación |
| --- | --- | --- |
| F-D1 | **Zona → segmento por las direcciones leídas** de sus interfaces dentro de la subred del segmento. El nombre de la zona («guest», «invitados») no se usa para decidir | Sí: el nombre es una convención, no un dato |
| F-D2 | **«Cualquiera» solo con los valores literales** (`all` y `ALL` en FortiOS, `any` en Junos). Los demás objetos no se leen ni se interpretan: «revisar a mano» | Sí (§6.5) |
| F-D3 | **Credencial con permiso de escritura: queda para cuando haya un equipo real.** Detectarlo exige leer la configuración de usuarios o perfiles con rutas que no se pudieron verificar: la referencia de FortiOS pide una cuenta de Fortinet, y no se encontró documentada una RPC de Junos que informe el permiso del propio usuario. Una ruta supuesta podría dar un «solo lectura» falso. La regla queda documentada como pendiente y la guía sigue pidiendo un usuario o token de solo lectura | Sí: mejor pendiente que un dato no verificado |
| F-D4 | **Una ruta GET nueva en FortiOS:** `/api/v2/cmdb/wireless-controller/vap` (los SSID de los AP administrados, con su VLAN y el aislamiento entre clientes, `intra-vap-privacy`), marcada «a verificar con un FortiGate real». Con 404 queda «No soportada», sin romper la lectura. La lista de FortiSwitch y FortiAP administrados no se lee en 1.7.0, porque el análisis no la usa | Sí |
| F-D5 | **Resultados del aislamiento** con los seis estados de arriba; «aislado» solo con prueba activa | Sí (§9) |
| F-D6 | **DNS del origen:** las verificaciones de aislamiento nuevas guardan los servidores DNS que usaba este equipo en ese momento. Si uno está en un segmento interno, se informa como dependencia. Las verificaciones anteriores dicen «no registrado» | Sí: muestra qué DNS reciben los invitados sin leer el DHCP |

**Pruebas:**

- unitarias: zona → segmento, la evaluación de cada política (literales, objetos, NAT, acción desconocida, registro `null`), las tres reglas, las cuatro capas y cada resultado del aislamiento, la ruta de los SSID de FortiOS con su muestra sintética, la comparación de políticas y la anonimización;
- de integración: la consulta a FortiOS con la ruta nueva (y con 404), y `getSecurity` con un FortiGate de muestra que acepta de invitados a servidores;
- autoverificación de Electron: la tabla de políticas, la regla `fw-guest-to-internal` en Seguridad y la sección de aislamiento.

### 15.10.1 (2026-12-15)

- **Análisis** (`intel/firewall.js`, puro): `analyzeFirewall` y `analyzeFirewalls` sobre los equipos de la correlación, con los segmentos de la segmentación y la confianza de sus perfiles:
  - **zona → segmento (F-D1):** por las direcciones de las interfaces de la zona dentro de la subred del segmento. Valen las que dio la API con el firewall (`firewall.addresses`, nuevo en el modelo unificado) y las del modelo (SNMP por índice, API por nombre), sin repetir. El nombre de la zona no se usa;
  - **origen y destino de una política:** una zona, una interfaz (FortiOS usa `srcintf` y `dstintf`, que pueden ser interfaces) o «cualquier zona» (la interfaz `any` de FortiOS, o una política global de Junos sin zonas). Un nombre que no es zona ni interfaz queda como desconocido;
  - **evaluación (F-D2):** «cualquiera» es el valor literal (`all`, `any`, `any-ipv4`, `any-ipv6` en direcciones; `all` o `any` en servicios, sin distinguir mayúsculas). Quedan **para revisar a mano**, con el motivo: objetos de dirección de origen o de destino, objetos de servicio, NAT, una acción que no es aceptar ni denegar y las zonas sin segmento conocido;
  - **sin efecto:** una política que queda cubierta por una denegación anterior, habilitada, con todo «cualquiera» y con las mismas zonas o «cualquier zona». Es lo único del orden que se evalúa.
- **Reglas de Seguridad** (`security.js`, `firewallFindings`), solo con políticas habilitadas que aceptan y tienen efecto:
  - `fw-guest-to-internal` (alta): de un segmento no confiable a uno interno, crítico o de gestión. Confirmada con origen y destino «cualquiera» y zonas explícitas; probable con objetos o con «cualquier zona». Lo no evaluado va a las limitaciones;
  - `fw-any-any` (media, confirmada): todo «cualquiera» hacia cualquier zona o hacia un segmento interno, crítico, de gestión o restringido. **La salida a Internet** (destino sin segmento conocido) **no se marca**, y si ya es `fw-guest-to-internal` no se repite;
  - `fw-no-log` (baja, confirmada): la respuesta dice `log: false`. Con `null` no se afirma nada.
  - `getSecurity` pasa los perfiles; la huella es `<regla>:<IP>:<id, nombre u orden de la política>`.
- **Inventario:** «Ver lo leído» suma las tablas **Zonas** (interfaces con sus direcciones y el segmento) y **Políticas** (orden, nombre e id, zonas, direcciones, servicios, acción, estado, registro y evaluación con el motivo). Las etiquetas están duplicadas en `renderer/js/lib/labels.js` (`FW_ACTION`, `FW_EVALUATION`, `FW_UNEVALUATED`) y una prueba exige que coincidan con las del servicio.
- **Precisiones:**
  - **las reglas que dependen de los segmentos** (`fw-guest-to-internal` y `fw-any-any`) necesitan que el usuario haya indicado el uso de cada segmento en Segmentación. Sin eso solo sale `fw-no-log`;
  - **un perfil propio** con confianza «no confiable» cuenta como invitados, igual que el de invitados;
  - **la correlación** devuelve ahora las direcciones de cada equipo (`addresses`), para relacionar las zonas.
- **Muestras:** sin cambios en `tests/fixtures/api/`. La prueba de integración y la autoverificación agregan en memoria una política sintética que acepta de invitados a la LAN sin registrar (id 99).
- **Pruebas:**
  - unitarias, `tests/unit/intel-firewall.test.js` (8 pruebas): zona → segmento (también con las direcciones de la API y sin usar el nombre), origen o destino como interfaz, «cualquier zona» y nombres desconocidos, la evaluación de cada aspecto, las políticas sin efecto, las tres reglas con su certeza, un perfil propio no confiable, las muestras de FortiOS y Junos por la correlación (sin hallazgos tal cual; con la política agregada antes o después de la que deniega) y las etiquetas del renderer;
  - de integración, en `tests/integration/api-run.test.js`: una consulta a un FortiGate de muestra con la política agregada; sin segmentos solo sale `fw-no-log`, y con la oficina y los invitados declarados, también `fw-guest-to-internal` confirmada;
  - autoverificación de Electron: la tabla de zonas y la de políticas en «Ver lo leído», en su orden y con su evaluación; al final, con los dos segmentos declarados, los dos hallazgos en Seguridad. El FortiGate de muestra tiene ahora 6 políticas.
- **Resultado:** `npm test` completo: 696 pruebas de unitarias e integración (691 pasan, 0 fallan, 5 se omiten, las mismas que antes) y las 2 de Electron, con la autoverificación (168 verificaciones). Una corrida anterior de la etapa de Electron se cortó a los 150 s por el entorno; repetida a mano terminó en 61 s con todo aprobado, y en `npm test` también pasó. **Pendiente:** la revisión visual de las tablas de zonas y políticas.

### 15.10.2 (2026-12-16)

- **SSID de FortiOS (F-D4):** el adaptador lee una ruta más, `GET /api/v2/cmdb/wireless-controller/vap` (con `vdom`, en el mismo plan de 7.0 a 7.6), **a verificar con un FortiGate real**. La lectura de API suma `ssids`: `{ name, ssid, security, vlan, clientIsolation, broadcast }`; `intra-vap-privacy` `enable` es aislamiento entre clientes y `disable` no; si no viene, null. En Junos, `ssids` es null. El bloque `ssids` se suma a los del contrato, y el modelo unificado y la correlación devuelven los SSID de cada equipo.
- **DNS del origen (F-D6):** la verificación de aislamiento guarda en `details.origin.dnsServers` los servidores DNS (IPv4 e IPv6) de los adaptadores activos de este equipo. Las verificaciones anteriores no los tienen y se muestran como «no registrado».
- **Análisis** (`topology/guest-isolation.js`, puro): `analyzeGuestIsolation` por cada segmento con confianza «no confiable», con las cuatro capas de §9:
  - **observada:** la VLAN del segmento; las zonas de los firewalls leídos con direcciones en su subred (F-D1); desde esas zonas, las políticas habilitadas y con efecto que aceptan hacia segmentos internos, críticos o de gestión, las que lo deniegan y las demás; DNS (permitido si alguna política acepta cualquier servicio; *posible por el nombre* si un servicio se llama DNS, sin leer su definición); DHCP (tráfico al propio gateway, no se evalúa con las políticas); y el aislamiento entre clientes de los SSID asociados al segmento por su VLAN (la indicada o la de una interfaz VLAN leída con dirección en la subred) o por una interfaz con el nombre del SSID;
  - **inferida:** para cada segmento interno, qué equipo leído tiene direcciones en las dos subredes («el tráfico pasa por él y por sus políticas» si es un firewall leído; si no, «no se sabe si filtra») o que no se conoce ninguno; y si la configuración leída permite el acceso o es compatible con aislamiento;
  - **recomendada:** las reglas desde ese segmento de la propuesta aceptada (el segmento se busca por su subred) o, sin propuesta, el perfil del segmento;
  - **prueba activa:** la última verificación completa o parcial desde un origen «no confiable» con una dirección en la subred, con los destinos alcanzados, sin respuesta y con puerto cerrado, y el DNS como dependencia (interno, del propio segmento, ninguno o no registrado).
- **Resultado (F-D5):** con prueba y algún destino alcanzado, *no aislado (verificado)*; con prueba sin destinos alcanzados, *aislado para lo probado (verificado)* o, si la configuración leída permite el acceso, *la configuración y la prueba no coinciden*; sin prueba, *la configuración permite acceso interno*, *configuración compatible con aislamiento* o *sin datos*. Cada resultado lleva sus notas: sin prueba nunca dice aislado.
- **Servicio:** `getSecurity` devuelve `guestIsolation` (`{ segments, limitations }`), con la propuesta aceptada de la red si la hay.
- **Pantalla:** sección **Aislamiento de invitados** en la pestaña Seguridad, entre las discrepancias y la propuesta: por segmento, el resultado y «Las cuatro capas» (abiertas si el resultado pide atención), cada dato con su fuente, y **Ir a la verificación de aislamiento**, que completa el nombre del segmento y la confianza «no confiable». Sin segmentos no confiables, pide indicarlo en Segmentación.
- **Precisiones:**
  - **no se agregó una regla de Seguridad nueva:** el acceso verificado ya es `isolation-breach` y el de la configuración, `fw-guest-to-internal`. La sección los reúne por segmento;
  - **los segmentos internos** son los de uso interno, crítico o de gestión (como en 15.10.1); los restringidos (IoT, cámaras, DMZ) no se evalúan como destino de los invitados;
  - **la etiqueta de cada resultado** está duplicada en `renderer/js/lib/labels.js` (`GUEST_RESULT`) y una prueba exige que coincidan.
- **Muestras:** `tests/fixtures/api/fortios/ssids.json`, sintética: el SSID de la oficina sin aislamiento, el de invitados en la VLAN 20 con aislamiento y uno abierto sin el campo (queda no informado).
- **Pruebas:**
  - unitarias, `tests/unit/guest-isolation.test.js` (6 pruebas): sin segmentos no confiables, el FortiGate de muestra sin prueba (las cuatro capas, el SSID asociado por la VLAN de la interfaz), la política que acepta hacia la oficina, la prueba activa (no aislado con DNS interno, aislado, no coinciden, sin DNS), qué verificación cuenta (la última desde la subred y no confiable) y la propuesta aceptada, y sin firewall leído; en `fortios-api.test.js`, la ruta nueva y los SSID; en `topology-security.test.js`, el DNS guardado en el origen;
  - de integración, en `tests/integration/api-run.test.js`: el FortiGate de muestra con la política agregada da *la configuración permite acceso interno* y el SSID con aislamiento;
  - autoverificación de Electron: la sección en la pestaña (vacía hasta indicar el segmento de invitados), las 9 rutas de FortiOS y, al final, el segmento de invitados con sus cuatro capas, la política, el SSID y el DNS registrado en la verificación. Como la verificación se hace desde la subred real de este equipo, si fuera 192.168.20.0/24 el resultado esperado es *no aislado*.
- **Resultado:** `npm test` completo: 702 pruebas de unitarias e integración (697 pasan, 0 fallan, 5 se omiten, las mismas que antes) y las 2 de Electron, con la autoverificación (170 verificaciones). **Pendiente:** la revisión visual de la sección de aislamiento de invitados.

### 15.10.3 (2026-12-16)

- **Plan (sin comandos, N-D6):** `buildPlan` recibe la correlación (`intel`) y `firewallPlan` (en `topology/plan.js`) analiza cada firewall leído por API con los **segmentos propuestos** en lugar de los actuales (el mismo `analyzeFirewall` de 15.10.1, F-D1 y F-D2):
  - **zonas por segmento propuesto:** en «Routers y firewalls», qué zona (y con qué interfaces) sirve hoy la subred de cada segmento propuesto, o que ninguna interfaz tiene hoy una dirección en ella y hay que crearla;
  - **verificaciones previas,** solo de políticas habilitadas y con efecto: `permit-outside-matrix` (acepta entre dos segmentos propuestos sin una regla de la matriz), `permit-wider-services` (la matriz lo permite con servicios concretos y la política acepta literalmente cualquiera) y `deny-blocks-matrix` (deniega todo, con origen, destino y servicios literales, entre dos segmentos que la matriz comunica). Una política con objetos sin leer se compara por sus zonas y lo dice;
  - **paso nuevo** de preparación, «Revisar las políticas actuales del firewall», con las verificaciones, y una limitación más. En el documento: `changes.firewall` (`{ available, devices: [{ ip, name, vdom, observedAt, label, segments, prechecks }] }`) y una sección por firewall en «Cambios por tipo de equipo».
- **Comparación (fase 13):** `comparePolicies` (en `topology/compare.js`) da las políticas agregadas, quitadas y cambiadas entre dos lecturas del mismo equipo, por su id o, si no tiene, por su nombre (sin id ni nombre no se compara). Los campos son acción (la del equipo tal cual: `deny` → `reject` es un cambio), estado, zonas de origen y destino, direcciones, servicios, registro y NAT; el cambio de posición va aparte. `compareRuns` recibe `api` (la última consulta por API de cada equipo hasta cada relevamiento, `listApiObservations`, con la misma tolerancia que SNMP) y suma el tipo de detalle `api-policies-changed` (`API_DETAIL_CHANGE_KINDS`), **informativo:** no pide revisión ni genera avisos. La pestaña Cambios dice cuántos equipos se compararon por API, y la exportación de la comparación lo incluye.
- **Informe para el cliente:** en Inventario, las tablas «Zonas de firewall (API)» y «Políticas de firewall (API)» con su evaluación; en Seguridad, «Aislamiento de invitados» con el resultado y las cuatro capas de cada segmento. El aislamiento basta para incluir la sección Seguridad.
- **Exportaciones** (pestaña Plan, CSV, JSON y PDF): `fw-zones` (zonas, interfaces con sus direcciones y segmentos), `fw-policies` (políticas en su orden con origen, destino, servicios, acción, estado, registro, NAT, segmentos y evaluación) y `guest-isolation` (resultado y cuatro capas por segmento). Las filas salen de `firewallRows` y `guestRows` (`main/topology.js`).
- **Anonimización (§9):** `anonymize` acepta `exact`, reemplazos que se aplican solo al valor completo o entre comillas angulares, porque los nombres de zona suelen ser cortos («lan» suelto también está en «plan»). `firewallAliases` numera los nombres de zonas («[zona 1]») y de políticas («[política 1]»); el mismo nombre en dos equipos lleva el mismo número. Los textos que nombran zonas y políticas las ponen entre «» (también la lista de zonas de destino del aislamiento de invitados).
- **Etiquetas:** `INTEL_LABEL` suma `fwAction`, `fwEvaluation`, `fwUnevaluated` y `guestResult`, iguales a las de la interfaz (una prueba lo exige), y `CHANGE_KIND_LABEL` y `CHANGE_KIND` suman «Políticas de firewall distintas (API)».
- **Pruebas:**
  - unitarias: `compare-api.test.js` (7: agregadas, quitadas y cambiadas por id y por nombre, la acción del equipo, sin cambios, la comparación con una consulta por API en cada momento sin avisos, la misma consulta y sin consultas), `plan-firewall.test.js` (4: sin firewall el plan no cambia, zonas por segmento propuesto, las tres verificaciones previas y el informe del plan con su anonimización) y `firewall-report.test.js` (6: etiquetas, filas de zonas y políticas, tabla del aislamiento, tipos exportables y esquema IPC, anonimización y el informe para el cliente);
  - autoverificación de Electron: al final, con los segmentos de oficina e invitados, la exportación de las políticas anonimizada (las 6 políticas del FortiGate de muestra con «[política N]» y «[zona N]», sin los nombres) y la del aislamiento de invitados.
- **Resultado:** `npm test` completo: 719 pruebas de unitarias e integración (714 pasan, 0 fallan, 5 se omiten, las mismas que antes) y las 2 de Electron, con la autoverificación (171 verificaciones). **Pendiente:** la revisión visual del plan, del informe y de las exportaciones con zonas, políticas y aislamiento de invitados.

### 15.11 (2026-12-16)

- **Documentación:** CHANGELOG (1.7.0), README, manual, limitaciones (lo que leen las APIs, objetos sin leer, zona → segmento, aislamiento solo con prueba, F-D3 pendiente), privacidad (lo guardado de las consultas por API, el DNS de la verificación de aislamiento, la anonimización de zonas y políticas, y lo que sale del equipo en una lectura SNMP y en una consulta por API), matriz de compatibilidad, base de datos y auditoría de seguridad.
- **Versión 1.7.0** en `package.json`.
- **Resultado:** ver [validacion.md §11](validacion.md#11-network-intelligence-multi-vendor-fase-15). Las pruebas unitarias, de integración, de Electron (con la autoverificación), de empaquetado y del instalador pasan. **Pendientes:**
  - la revisión visual de las pantallas de 15.8 a 15.10;
  - la aceptación con un SRX345 y un FortiGate reales (N-D8), con la detección de una credencial con permiso de escritura (F-D3);
  - la API en Linux.
