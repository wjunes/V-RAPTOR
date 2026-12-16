# Matriz de compatibilidad con equipos de red

> Versión 1.6.0 (2026-12-15). Fase 15, bloque 15.7. Especificación: [fase-15-network-intelligence-especificacion.md](fase-15-network-intelligence-especificacion.md) §11 y N-D8. Adaptadores: [adaptadores.md](adaptadores.md).

Esta matriz dice, por fabricante, modelo y firmware, **qué se probó de verdad** y qué solo con muestras.

**Regla:** ningún equipo figura como compatible sin una prueba con un equipo real. Una prueba con muestras sintéticas o con el agente de prueba local demuestra que V-RAPTOR interpreta bien lo que documenta la MIB. No demuestra que un equipo real lo publique igual.

## 1. Estado general

**Hasta hoy no se probó ningún equipo real** (N-D8: no hay equipos disponibles; respuesta del usuario del 2026-12-13). Todo lo que sigue está validado solo con:

- **Agente de prueba local:** un agente SNMP de `net-snmp` que corre en 127.0.0.1 durante las pruebas de integración, con las MIB estándar, SNMPv2c y SNMPv3, contextos y comunidad indexada. No representa a ningún fabricante.
- **Muestras sintéticas:** lecturas armadas a mano con la forma que documentan las MIB de cada fabricante. Cada una está marcada en las pruebas como **«muestra sintética, no capturada de un equipo real»**. Los OID se verificaron contra las MIB publicadas por cada fabricante (copia del repositorio de LibreNMS).

Solo Windows 11 (equipo de desarrollo). SNMP en Linux no se validó todavía.

## 2. Por fabricante

| Fabricante | Adaptador | Probado con equipo real | Validado con | Estado |
| --- | --- | --- | --- | --- |
| Cualquiera con MIB estándar | `generic-snmp` | Ninguno | Agente de prueba local (desde 1.3.0) | **Sin probar con equipo real** |
| Juniper (Junos) | `juniper` | Ninguno. Equipo de referencia para la aceptación: SRX345 | Muestras sintéticas de JUNIPER-MIB (2024-02-06); elección del adaptador con el agente local y un `sysObjectID` sintético | **Sin probar con equipo real** |
| Fortinet (FortiGate, FortiOS) | `fortinet` | Ninguno | Muestras sintéticas de FORTINET-CORE-MIB y FORTINET-FORTIGATE-MIB (2025-04-04) | **Sin probar con equipo real** |
| Cisco (IOS, IOS XE) | `cisco` | Ninguno | Muestras sintéticas de CISCO-VTP-MIB y CISCO-VLAN-MEMBERSHIP-MIB; contextos con un cliente falso; comunidad indexada y elección del adaptador con el agente local | **Sin probar con equipo real** |
| MikroTik (RouterOS) | `mikrotik` | Ninguno | Muestras sintéticas de MIKROTIK-MIB (2026-07-07); elección del adaptador con el agente local | **Sin probar con equipo real** |
| TP-Link | Sin adaptador (genérico) | Ninguno | Identificación por la tabla de empresas y ENTITY-MIB, con muestras sintéticas | **Sin probar con equipo real** |
| HPE / Aruba | Sin adaptador (genérico) | Ninguno | Igual que TP-Link | **Sin probar con equipo real** |
| Ubiquiti | Sin adaptador (genérico) | Ninguno | Igual que TP-Link | **Sin probar con equipo real** |
| Otros | Genérico | Ninguno | Agente de prueba local | **Sin probar con equipo real** |

Las APIs de los fabricantes (Juniper y Fortinet) llegan en 1.7.0:

| Fabricante | API | Equipos reales probados | Probado con | Estado |
| --- | --- | --- | --- | --- |
| Juniper (Junos) | REST de Junos, 10 RPC de consulta por GET (desde 15.9.1, sin publicar) | Ninguno | Muestras sintéticas de las respuestas JSON, armadas con las etiquetas documentadas, servidas por el servidor HTTPS local de prueba | **Sin probar con equipo real** |
| Fortinet (FortiOS) | REST de FortiOS, 9 rutas por GET con `vdom` (la de los SSID de los AP administrados desde 15.10.2), versiones 7.0 a 7.6 (desde 15.9.2, sin publicar) | Ninguno | Muestras sintéticas de las respuestas JSON, armadas con la forma de las guías de Fortinet y de bibliotecas de terceros, servidas por el servidor HTTPS local de prueba | **Sin probar con equipo real** |

**Riesgos conocidos de la API de Junos sin equipo real:**

- los nombres de algunas etiquetas pueden cambiar entre versiones de Junos (por ejemplo, la interfaz local de LLDP o la zona en `show interfaces`). Una respuesta que no se reconoce deja su bloque vacío, sin suponer datos;
- cómo responde un SRX a una RPC que no aplica (código HTTP o cuerpo de error);
- si `show security policies` sin `detail` informa el registro de cada política.

**Riesgos conocidos de la API de FortiOS sin equipo real:**

- la referencia oficial pide una cuenta de desarrollador: las rutas y los campos salen de guías y bibliotecas de terceros, y cada ruta está «a verificar con un FortiGate real»;
- el dúplex del estado de una interfaz es un número: se toma 1 como completo y 0 como medio, sin verificar;
- los campos de los vecinos LLDP (`chassis_id`, `port_id`, `addresses` o `management_address`) y la forma del estado de las interfaces (objeto por nombre o lista);
- si una ruta que no existe en una versión responde 404 o una envoltura de error.

## 3. Por dato leído

Qué valida cada prueba, para todos los fabricantes.

| Dato | Fuente | Validado con |
| --- | --- | --- |
| Sistema, interfaces, direcciones, ARP, bridge, Q-BRIDGE, LLDP, CDP | MIB estándar | Agente de prueba local |
| MTU, dúplex, contadores, errores, descartes, pila de interfaces | IF-MIB, EtherLike-MIB | Muestras sintéticas y agente local |
| Rutas | IP-FORWARD-MIB | Muestras sintéticas y agente local |
| Fabricante, modelo, firmware y número de serie | `sysObjectID`, ENTITY-MIB, MIB del fabricante | Muestras sintéticas; ENTITY-MIB también con el agente local |
| VLAN y troncales de Cisco | CISCO-VTP-MIB, CISCO-VLAN-MEMBERSHIP-MIB | Muestras sintéticas |
| Tabla de reenvío por VLAN | Contexto SNMPv3 `vlan-<id>` o comunidad `comunidad@<id>` | Agente local (que se envía de verdad) y cliente falso (la lectura) |
| Perfil de capacidades, correlación y discrepancias | Calculados al leer | Muestras sintéticas y agente local |

## 4. Riesgos conocidos sin equipo real

- **Identificación:** muchos equipos informan en `sysObjectID` el número de net-snmp (8072) o el del fabricante del chip (Broadcom, 4413). Entonces el fabricante queda sin identificar, salvo que ENTITY-MIB lo diga.
- **Firmwares distintos** pueden no tener algunas tablas o darlas con otra forma. En ese caso, la capacidad queda *No soportada* o *No accesible*, no como error.
- **Cisco:** la cantidad de lecturas por VLAN y su carga en el equipo no se midieron.
- **MikroTik:** no está verificado que la interfaz de cada vecino de RouterOS coincida con `ifIndex`, así que el vecino queda sin interfaz local.
- **Tablas grandes:** la tabla de reenvío o de rutas de un equipo real puede alcanzar los límites. En ese caso, la lectura queda parcial y lo informa.

## 5. Pruebas con equipos reales

Pendientes (N-D8), en este orden, cuando haya equipos:

1. Juniper SRX345. Esta prueba también cierra la aceptación SNMP pendiente desde 1.3.0 ([validacion.md §8](validacion.md#8-snmp-fase-12-bloque-11)).
2. FortiGate.
3. TP-Link administrable.
4. Otros fabricantes.

Pasos en [validacion.md §11](validacion.md#11-network-intelligence-multi-vendor-fase-15). Cada prueba se anota en la tabla siguiente, con el modelo y el firmware exactos.

| Fecha | Fabricante | Modelo | Firmware o sistema | Versión de V-RAPTOR | SNMP (versión) | Resultado | Diferencias encontradas |
| --- | --- | --- | --- | --- | --- | --- | --- |
| — | — | — | — | — | — | Ninguna prueba hecha todavía | — |

Una lectura real se puede convertir en muestra de las pruebas solo **anonimizada y con permiso del usuario**, indicando el modelo y el firmware.
