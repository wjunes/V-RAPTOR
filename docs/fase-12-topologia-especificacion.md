# Fase 12: Topología y segmentación (especificación)

> Estado: **APROBADO** (2026-12-10) con las decisiones de la §8 · Versiones objetivo: **1.2.0** (sin SNMP) y **1.3.0** (SNMP) · Base: 1.1.0 (`973d023`) · **1.2.0 cerrada en Windows** (2026-12-10, bloque 10); Linux pendiente (§11)

## 1. Objetivo

Ampliar V-RAPTOR de medición y diagnóstico a **análisis y planificación de infraestructura**:

1. Relevar una red autorizada.
2. Representar la topología conocida.
3. Analizar la segmentación.
4. Detectar riesgos.
5. Diseñar una arquitectura segmentada, con prioridad en **separar invitados del tráfico crítico**.
6. Simularla.
7. Documentar su implementación.

**V-RAPTOR no modifica ningún equipo de red.** Solo releva, analiza, diseña, simula y documenta. Aplicar cambios reales queda fuera de alcance: sería una función futura independiente.

## 2. Auditoría de 1.1.0 (resumen)

| Área | Estado |
| --- | --- |
| Arquitectura | Electron 45: main, preload con sandbox, renderer; protocolo `app://`, CSP y fuses |
| Navegación | 8 secciones en `src/renderer/js/routes.js` |
| IPC | 27 canales con esquemas cerrados y verificación de origen |
| Procesos | `safe-exec`: allowlist por ruta absoluta, sin shell. Windows: `ping`, `tracert`, `powershell`. Linux: `ip`, `ping`, `traceroute`, `nmcli`, `resolvectl` |
| Tareas | `JobManager`: cancelación, timeout, progreso; una tarea a la vez |
| Datos | SQLite (`node:sqlite`), migraciones v1–v3 |
| Exportación | CSV (dos variantes), JSON y PDF |
| Visualización | Chart.js; no hay librería de grafos |
| Dependencias | `ws`; desarrollo: `electron`, `electron-builder`, `chart.js` |

### 2.1 Reutilizable sin cambios

| Componente | Uso en el módulo |
| --- | --- |
| `safe-exec` | Ping del barrido; lectura de la tabla de vecinos (`ip`, `powershell` ya permitidos) |
| `JobManager` | Cancelación, timeout y progreso del relevamiento |
| Router IPC y `validation.js` | Canales `topo:*` con el mismo nivel de validación |
| `network-info` (Windows y Linux) | Interfaces, subredes, gateways y DNS: el alcance inicial |
| `connectivity.tcpProbe` | Comprobación de servicios por conexión TCP |
| `ping.js`, `ping-linux.js` | Presencia ICMP y tiempo de respuesta |
| `net-address.classifyIp` | Base del control de alcance |
| `report-window`, `export.js` | Exportación |
| Componentes y estilos del renderer | Estados, tarjetas, íconos, temas y tokens |

### 2.2 A modificar

| Componente | Cambio |
| --- | --- |
| `src/core/cidr.js` (nuevo; `net-address.js` queda sin cambios) | Cálculo CIDR IPv4 e IPv6: interpretar, contener, solapar, red y broadcast, cantidad de hosts, rangos, rangos especiales |
| `src/services/diagnostics/dns.js` | Resolución inversa (`dns.reverse`) |
| `network-info.ps1` y `network-info/linux.js` | Tabla de vecinos: `MSFT_NetNeighbor` en Windows; `ip -j neigh` en Linux |
| `src/persistence/migrations.js` | Migración v4 (§4) |
| `src/reports/` | Tipos nuevos; plantilla de documento con secciones para el plan |
| `routes.js`, `preload.cjs`, `icons.js` | Sección nueva y canales `topo:*` |
| `src/renderer/js/lib/labels.js` | Origen del dato: se suman **Observado / Inferido / Propuesto** a SO / Medido / Usuario |

## 3. Diseño funcional

### 3.1 Interfaz

Una sola entrada en la barra lateral: **Topología y segmentación**. Tiene seis pestañas:

| Pestaña | Contenido |
| --- | --- |
| Relevamiento | Alcance, autorización, progreso, inventario |
| Topología | Mapa y vista de tabla equivalente |
| Segmentación | Segmentos observados, VLAN, conflictos |
| Seguridad | Hallazgos de la red actual y de la propuesta |
| Planificador | Segmentos, VLAN, perfiles, matriz de comunicación, simulación |
| Plan de implementación | Documento generado, pruebas y rollback |

Todo el trabajo se organiza por **red registrada** (cliente o sitio), que agrupa relevamientos, propuestas y planes.

### 3.2 Relevamiento

**Alcance:**

- Por defecto, solo subredes privadas (RFC 1918, ULA, enlace local) **conectadas directamente** a una interfaz del equipo.
- Otras subredes privadas, accesibles por rutas, requieren confirmación explícita.
- Nunca direcciones públicas.
- Tamaño: aviso a partir de /24, máximo /22 (1024 direcciones).
- Formas de indicar el alcance: interfaz, subred, rango, lista de destinos o red registrada.
- Cada relevamiento exige un **registro de autorización**: red, quién autorizó, fecha y alcance. Queda guardado.

**Etapas, de menor a mayor impacto** (se pueden desactivar las activas):

1. **Pasiva**, sin tráfico: interfaces, rutas, tabla de vecinos, gateway, DNS.
2. **ICMP**: un `ping` por dirección, con concurrencia limitada (8–16) y ritmo máximo. Después se vuelve a leer la tabla de vecinos. Los equipos del mismo segmento que bloquean el ping igual responden ARP y aparecen.
3. **TCP**: solo se abre la conexión, sin enviar datos, a una lista corta y fija de puertos: 22, 53, 80, 443, 445, 3389, 631, 9100, 554, 5060, 8080 y 8443.
4. **Nombres**: resolución inversa.

**Datos por equipo:** IP, MAC, nombre, fabricante (no identificado en 1.2.0), tipo y sistema operativo estimados con evidencia, disponibilidad, tiempo de respuesta, servicios, segmento y fecha.

**Clasificación por evidencia:** cada conclusión registra sus evidencias y un nivel de confianza. Nunca se clasifica solo por la IP o el fabricante. Ejemplos:

| Evidencia | Clasificación |
| --- | --- |
| Gateway en la tabla de rutas | Router **confirmado** |
| 9100 + 631 abiertos | Impresora **probable** |
| 554 abierto | Cámara IP **posible** |
| MAC con el bit de administración local | "MAC aleatoria", sin fabricante |

**Limitaciones visibles en la pantalla:**

- Un equipo puede estar conectado y no responder a ICMP.
- Un firewall puede bloquear las consultas.
- Las VLAN impiden ver otros segmentos.
- Los switches no administrables ocultan las conexiones físicas.
- Desde un solo equipo no se deduce la topología física completa.

Un relevamiento parcial nunca se presenta como completo.

### 3.3 Topología

- **Mapa SVG propio**, sin librería.
- Disposición por capas: Internet → gateways → segmentos → equipos.
- Estilos de enlace:

  | Tipo | Estilo |
  | --- | --- |
  | Físico confirmado | Línea continua gruesa |
  | Lógico confirmado | Línea continua fina |
  | Inferido | Discontinua |
  | Desconocido | Punteada gris |
  | Propuesto | Raya y punto, color de acento |

- En 1.2.0 no hay enlaces físicos confirmados: requieren SNMP y llegan en 1.3.0.
- Interacción: zoom, desplazamiento, selección y panel de propiedades; filtros por tipo, VLAN y subred; búsqueda por IP o nombre; categorías visibles u ocultas; actualizar; exportar.
- **Vista de tabla equivalente**, para teclado y lectores de pantalla.

### 3.4 Segmentación

Detecta:

- Subredes, rangos y gateways observados.
- Equipos por segmento.
- Segmentos sin información suficiente.
- Solapamientos.
- Una IP con más de una MAC.
- Varios gateways en un segmento.
- Equipos críticos en segmentos de uso general. La criticidad la marca el usuario o se infiere con su confianza.

**Una subred no se trata como VLAN.** Una VLAN declarada por el usuario es *configurada*; una deducida de otros datos es *inferida*. En 1.3.0 se suman las VLAN *observadas* por SNMP.

### 3.5 Planificador

- **Segmento:** nombre, VLAN ID, subred IPv4, IPv6 opcional, gateway, prefijo, tipo, descripción, equipos asignados, política.
- **Perfiles iniciales configurables:** Administración, Servidores críticos, Invitados, Usuarios, Gestión de infraestructura, IoT, CCTV, VoIP, Laboratorio, DMZ.
- **Validaciones** (funciones puras):
  - VLAN de 1 a 4094, con aviso para la 1 y para 1002–1005.
  - Solapamientos entre segmentos y con lo existente.
  - Gateway dentro de la subred, que no sea ni la red ni el broadcast.
  - Rangos reservados: loopback, multicast, 169.254/16; aviso para 100.64/10.
  - Tamaño del rango frente a la cantidad de equipos.
  - IPv6 con /64.
- **Matriz de comunicación con denegación por defecto.** Cada permiso es explícito y cada excepción exige una justificación escrita.
- Nunca se asignan direcciones sin validar el plan completo. Las sugerencias las confirma el usuario.
- **Plantilla para el caso prioritario**, que el usuario puede editar:
  - **Invitados:** Internet; DHCP y DNS; portal cautivo si existe; aislamiento entre clientes; sin acceso a redes internas ni de gestión.
  - **Infraestructura crítica:** acceso restringido, reglas explícitas, registro de accesos.
  - **Administración:** solo personal autorizado, protocolos seguros.

### 3.6 Análisis de seguridad

Cada hallazgo tiene identificador, descripción, evidencia, severidad, impacto, recomendación, estado, limitaciones y **certeza**: Confirmado, Probable, Posible o No verificable. Una condición de riesgo potencial no se presenta como vulnerabilidad confirmada.

Reglas iniciales:

- Invitados con acceso interno.
- Servidores críticos en segmentos de usuarios.
- Administración accesible desde redes no confiables.
- Segmentos sin aislamiento.
- Reglas demasiado permisivas o contradictorias.
- Direccionamiento conflictivo.
- Equipos críticos sin segmento.
- Servicios expuestos que conviene revisar.

**Verificación de aislamiento.** Con el equipo conectado a un segmento, por ejemplo la red de invitados, V-RAPTOR intenta conexiones TCP a los destinos internos que indique el usuario (gateways, servidores, gestión). Si un destino responde, el hallazgo pasa a **Confirmado**. Es la única forma de confirmar el aislamiento desde un solo equipo.

### 3.7 Simulación

- Compara la arquitectura actual con la propuesta: segmentos nuevos, equipos reasignados, reglas, cambios de direccionamiento.
- **No escribe nunca en los datos observados.**
- Antes de aceptar la propuesta verifica:
  - Conflictos de VLAN.
  - Solapamientos.
  - Gateways.
  - Segmentos sin salida.
  - Reglas contradictorias.
  - Equipos críticos sin asignar.
  - Dependencias de servicios.
- Advierte del impacto sobre:
  - DHCP: hace falta *relay* o `ip helper` si el servidor queda en otro segmento.
  - DNS y Active Directory.
  - VoIP: VLAN de voz, LLDP-MED.
  - Cámaras y NVR.
  - Sistemas de control.
  - Administración remota.

### 3.8 Plan de implementación

- **Contenido:** estado actual, arquitectura propuesta, VLAN, rangos, gateways, reglas, equipos afectados, cambios en switches, routers, firewalls y puntos de acceso, SSID de invitados, pruebas de validación y **rollback**.
- **Orden de los pasos:** el que minimiza los cortes.
- **Neutral respecto del fabricante**, sin comandos de configuración. Todo el documento está marcado como *propuesta que requiere revisión técnica*.

## 4. Persistencia (migración v4)

Cada dato tiene un origen explícito: **observado**, **inferido**, **usuario** o **propuesto**. Una simulación nunca sobrescribe datos observados.

| Tabla | Contenido |
| --- | --- |
| `networks` | Redes o sitios registrados (cliente, ubicación, notas) |
| `discovery_runs` | Alcance, autorización, métodos, límites, estado, duración |
| `observations` | Observaciones crudas e inmutables: IP, MAC, nombre, método, tiempo |
| `segments` | Segmentos de la red actual (observados o del usuario), con VLAN y su origen |
| `devices`, `device_evidence` | Inventario consolidado; clasificación inferida con evidencias; los datos del usuario, en campos propios |
| `links` | Enlaces que no se pueden recalcular: tipo (físico, lógico, inferido, desconocido) y origen. Los propuestos van en la propuesta |
| `proposals`, `proposal_versions` | Versiones inmutables: cada edición crea una nueva. Segmentos, VLAN y reglas en JSON validado por esquema |
| `segment_profiles` | Perfiles configurables |
| `findings` | Asociados a un relevamiento o a una versión de propuesta |
| `plans` | Documentos generados a partir de una versión de propuesta |
| `activity_log` | Relevamientos, autorizaciones, exportaciones |

## 5. Exportación

| Qué | Formatos |
| --- | --- |
| Inventario, tabla de VLAN, plan de direccionamiento, matriz de comunicación, hallazgos | CSV, JSON, PDF |
| Topología | SVG, PNG |
| Arquitectura actual y propuesta, plan de implementación | PDF, JSON, **Markdown** (para editar el plan) |

Opcional: exportación **anonimizada**, sin MAC ni nombres.

## 6. Seguridad del módulo

- Control de alcance y registro de autorización (§3.2).
- Concurrencia y ritmo limitados, timeouts y cancelación.
- Procesos solo por `safe-exec`; sin herramientas nuevas en la allowlist en 1.2.0.
- Ninguna configuración se aplica a equipos.
- Registro de actividad.
- Credenciales (1.3.0): solo con `safeStorage` de Electron. Si el sistema no tiene un almacén seguro, por ejemplo Linux sin llavero, **no se guardan**.
- SNMPv3 preferido sobre v2c.
- El inventario de redes de clientes queda en la base local, que no está cifrada. Esto se documenta en [privacidad.md](privacidad.md).

## 7. Pruebas

- **Unitarias:**
  - Cálculo CIDR, solapamientos, VLAN, gateways.
  - Matriz y reglas de aislamiento.
  - Clasificador.
  - Simulación (diferencias y advertencias).
  - Reglas de hallazgos.
  - Generador del plan.
  - Exportación.
- **Integración:**
  - Persistencia y migración v4 sobre una base 1.1.0.
  - Relevamiento con fixtures reales de tablas de vecinos y rutas (Windows y Linux).
  - Servidores TCP locales.
  - Cancelación y límites.
- **Seguridad de IPC:** los canales `topo:*` rechazan argumentos fuera de esquema y alcances no permitidos.
- **Autoverificación de Electron:** se amplía con el módulo nuevo.
- **No se usan redes de terceros.** La aceptación se hace en una red propia.

## 8. Decisiones aprobadas (2026-12-10)

| # | Decisión |
| --- | --- |
| T-D1 | Dos versiones: 1.2.0 sin SNMP; 1.3.0 con SNMP (inventario de switches, LLDP-MIB para la topología física, Q-BRIDGE-MIB para las VLAN). |
| T-D2 | Ninguna dependencia nueva en 1.2.0. `net-snmp` se decide en 1.3.0. Sin archivo OUI de fabricantes en 1.2.0. |
| T-D3 | Mapa con SVG propio. |
| T-D4 | Alcance: solo redes privadas, directamente conectadas por defecto, máximo /22, autorización obligatoria. |
| T-D5 | Nombres en español (§3.1). |
| T-D6 | Plan neutral respecto del fabricante, sin comandos. |
| T-D7 | Verificación de aislamiento incluida. |
| T-D8 | Formatos actuales más SVG/PNG (mapa) y Markdown (plan). |

**Descartado:** captura directa de LLDP/CDP. Necesita Npcap/libpcap, módulos nativos y privilegios de administrador. En 1.3.0, LLDP y CDP se leen por SNMP de los switches administrables.

## 9. Plan por bloques

No se avanza al bloque siguiente sin validar el anterior.

| Bloque | Contenido | Versión |
| --- | --- | --- |
| 0 | Base: `git pull`; validación de 1.1.0 en Windows | — |
| 1 | Auditoría y esta especificación | — |
| 2 | Modelo de datos, migración v4, cálculo CIDR. **Hecho** (2026-12-10): ver [base-de-datos.md](base-de-datos.md#topología-y-segmentación-v4-fase-12) | 1.2.0 |
| 3 | Relevamiento. **Hecho en Windows** (2026-12-10): ver §9.1. En Linux falta validarlo: ver §11 | 1.2.0 |
| 4 | Topología (mapa y tabla). **Hecho** (2026-12-10): ver §9.2 | 1.2.0 |
| 5 | Segmentación. **Hecho** (2026-12-10): ver §9.3 | 1.2.0 |
| 6 | Planificador. **Hecho** (2026-12-10): ver §9.4 | 1.2.0 |
| 7 | Análisis de seguridad y verificación de aislamiento. **Hecho** (2026-12-10): ver §9.5 | 1.2.0 |
| 8 | Simulación. **Hecho** (2026-12-10): ver §9.6 | 1.2.0 |
| 9 | Plan de implementación y exportación. **Hecho** (2026-12-10): ver §9.7 | 1.2.0 |
| 10 | Validación final y aceptación en una red propia. **Hecho en Windows** (2026-12-10): ver §9.8 | 1.2.0 |
| 11 | SNMP. **Hecho en Windows** (2026-12-11), sin aceptación en un equipo real: ver [la especificación del bloque 11](fase-12-bloque-11-snmp-especificacion.md#13-estado-de-los-sub-bloques) | 1.3.0 |

### 9.1 Bloque 3: lo implementado

| Pieza | Archivo |
| --- | --- |
| Tabla de vecinos (Windows: CIM `MSFT_NetNeighbor`; Linux: `ip -j neigh show`) | `src/platform/win32/neighbors.ps1`, `src/services/topology/neighbors.js` |
| Alcance: validación, subredes conectadas, enrutado, límites | `src/services/topology/scope.js` |
| Clasificación por evidencia | `src/services/topology/classify.js` |
| Motor del relevamiento (etapas, concurrencia, ritmo, cancelación) | `src/services/topology/discovery.js` |
| Servicio del proceso principal, ping de un eco, DNS inverso | `src/main/topology.js` |
| Repositorio (redes, corridas, inventario, actividad) | `src/persistence/topology.js` |
| Canales IPC `topo:*` y evento `topo:event` | `src/main/ipc/handlers/topology.js`, `src/preload/preload.cjs` |
| Vista "Topología" | `src/renderer/js/views/topology.js` |

Diferencias con §3.1 y §3.2, a resolver en los bloques siguientes:

- La vista era una sola página (red, alcance, autorización, inventario). Las pestañas llegaron con el bloque 4.
- El inventario no permitía editar nombre, tipo ni criticidad (columnas `user_*`): resuelto en el bloque 5.
- El "segmento" de cada equipo: resuelto en el bloque 5.

Parámetros del relevamiento (valores de `DEFAULT_LIMITS`): 16 pings y 16 conexiones TCP simultáneas, 15 ms como mínimo entre sondas (~65 por segundo), 1 s de espera por ping, 0,8 s por conexión TCP, 1,5 s por consulta DNS; la corrida entera tiene un límite de 20 minutos. Las MAC de las subredes conectadas salen de la tabla de vecinos, que se lee antes y después del barrido.

Validación en Windows 11 (2026-12-10): `npm test` (278 pruebas, 3 saltadas por ser de Linux), autoverificación de Electron con relevamiento de punta a punta contra 127.0.0.1, y `npm run test:package`. La prueba de integración compara la tabla de vecinos real con `ARP.EXE`. **Todavía no se relevó una red real** desde la app: queda para la aceptación del bloque 10.

### 9.2 Bloque 4: lo implementado

| Pieza | Archivo |
| --- | --- |
| Modelo, disposición y SVG del mapa (funciones puras) | `src/services/topology/map.js` |
| Servicio: `getMap` y `exportMap` (SVG y PNG, con diálogo de guardado en el proceso principal) | `src/main/topology.js` |
| PNG: el SVG se dibuja en una ventana oculta y aislada (sin JavaScript, sesión propia, sin red), como el PDF | `src/main/report-window.js` |
| Canales `topo:getMap` y `topo:exportMap` | `src/main/ipc/handlers/topology.js` |
| Pestañas "Relevamiento" y "Topología"; panel del mapa | `src/renderer/js/views/topology.js`, `src/renderer/js/views/topology-map.js` |

Decisiones tomadas al implementarlo, dentro de §3.3:

- **Segmentos del mapa:** las subredes IPv4 de las interfaces de este equipo registradas en cada relevamiento. Solo se muestran las que entraron en algún alcance o tienen equipos: una subred que nunca se relevó (por ejemplo, la de Hyper-V) no aparece como vacía.
- **Equipos fuera de esas subredes** (relevados a través del router): se agrupan por la entrada del alcance, con la nota "la subred real no se conoce". Los que no tienen ni subred ni entrada (por ejemplo, IPv6) van a "Sin subred conocida".
- **Enlaces y su fundamento:**

  | Enlace | Tipo | Fundamento |
  | --- | --- | --- |
  | Internet–gateway | Inferido | Ruta predeterminada; el relevamiento no verifica la salida a Internet |
  | Gateway–subred | Lógico confirmado | Gateway predeterminado de la interfaz (tabla de rutas) |
  | Gateway–grupo enrutado | Inferido | Se llegó a través del router; puede haber más routers en el camino |
  | Subred–equipo | Lógico confirmado | La IP está dentro de la subred (en el mapa, por contención) |
  | Grupo–equipo | Desconocido | No se conocen la subred ni el camino |

- **El SVG lo genera el proceso principal** y es el mismo que se exporta. La interfaz lo importa como XML (nunca como HTML). Todo el texto va escapado (los nombres DNS vienen de la red y no son confiables). Usa atributos de presentación, no estilos en línea, para respetar la CSP. En la app, la hoja de estilos adapta los colores al tema oscuro.
- **Interacción:** zoom (botones, rueda y teclas + y −), desplazamiento (arrastre y flechas), selección con clic o con Tab y Enter, panel de propiedades con las conexiones y su fundamento, búsqueda por IP, nombre o MAC, filtros por tipo y por subred o grupo, y vista de tabla equivalente. Los gateways se muestran siempre.
- **Filtro por VLAN:** no hay VLAN registradas todavía; llega con el bloque 5.
- Cada exportación queda en el registro de actividad.

### 9.3 Bloque 5: lo implementado

| Pieza | Archivo |
| --- | --- |
| Segmentos (observados y declarados), pertenencia de cada equipo, detecciones e información que falta (funciones puras) | `src/services/topology/segmentation.js` |
| El mapa usa la misma derivación de segmentos: nombre, VLAN configurada, segmentos declarados, filtro por VLAN | `src/services/topology/map.js` |
| Servicio: `getSegmentation`, `saveSegment`, `deleteSegment`, `updateDevice`; el inventario informa el segmento de cada equipo | `src/main/topology.js` |
| Repositorio: segmentos del usuario, datos del usuario de un equipo, pares IP–MAC de la tabla de vecinos | `src/persistence/topology.js` |
| Canales `topo:getSegmentation`, `topo:saveSegment`, `topo:deleteSegment`, `topo:updateDevice` | `src/main/ipc/handlers/topology.js` |
| Pestaña "Segmentación"; edición de equipos en el inventario | `src/renderer/js/views/topology-segments.js`, `src/renderer/js/views/topology.js` |

Sin migración nueva: alcanzan las tablas `segments` y `devices` (columnas `user_*`) de la v4. Las ediciones del usuario no se anotan en el registro de actividad: la v4 no tiene esas acciones y agregarlas exigiría una migración; el registro sigue cubriendo relevamientos, autorizaciones y exportaciones (§4).

Decisiones tomadas al implementarlo, dentro de §3.4:

- **Origen de los segmentos.** *Observado*: subred IPv4 de una interfaz de este equipo en algún relevamiento, con los gateways de su tabla de rutas. *Declarado por el usuario*: una subred que el usuario conoce y no se observa desde este equipo (por ejemplo, una a la que se llega a través del router); los equipos del inventario que caen dentro pasan a ese segmento. Sobre un segmento observado, el usuario solo agrega nombre, VLAN y notas; la subred, el gateway y los equipos salen de los relevamientos.
- **Validación de un segmento declarado:** notación CIDR sin bits de host, prefijo /8–/30 (IPv4) o /16–/64 (IPv6), gateway dentro de la subred y distinto de la red y del broadcast.
- **VLAN.** La que indica el usuario queda como *configurada* (`vlan_origin = 'user'`) y se muestra como no verificada. En 1.2.0 no hay ningún dato del que inferir una VLAN, así que ninguna se marca como *inferida*. Las *observadas* llegan con SNMP (1.3.0).
- **Criticidad.** La indica el usuario en el inventario. Si no la indicó, un equipo de tipo servidor se considera *posiblemente* crítico.
- **Equipo de uso general:** estación de trabajo, IoT, o tipo desconocido con MAC aleatoria (habitual en teléfonos y portátiles personales). Este equipo y el gateway del segmento no se cuentan.
- **Detecciones**, cada una con certeza, evidencias y limitaciones:

  | Detección | Certeza |
  | --- | --- |
  | Dos segmentos se solapan | Confirmado (dato observado o declarado; si es declarado, puede ser un error de carga) |
  | Una IP con dos MAC en el mismo relevamiento | Probable (conflicto de direcciones; también lo producen el proxy ARP y los pares de alta disponibilidad) |
  | Una IP con otra MAC en otro relevamiento | Posible, informativa (reasignación de DHCP o equipo reemplazado) |
  | Dos gateways en la tabla de rutas para un segmento | Confirmado |
  | El gateway cambió entre relevamientos | Posible, informativa |
  | Otro equipo clasificado como router en el segmento | Posible; probable si el tipo lo indicó el usuario |
  | Equipos críticos con equipos de uso general en el mismo segmento | Probable si la criticidad la indicó el usuario; posible si es inferida. Estar en la misma subred no prueba que se comuniquen (aislamiento de clientes) |
  | La misma VLAN en varios segmentos | Confirmado, informativa (puede ser válido) |

- **Información que falta**, por segmento: no relevado, relevado en parte (direcciones cubiertas por los alcances), ningún relevamiento completo, relevado sin ping, sin gateway, segmento declarado relevado a través del router (sin MAC). Y por grupo: equipos relevados a través del router sin segmento declarado, equipos sin subred conocida.
- **Pares IP–MAC:** salen de las observaciones de la tabla de vecinos (`method = 'neighbor'`), no del inventario consolidado, para no perder los cambios entre relevamientos.

Corrección en el PNG del mapa (bloque 4): en Windows 11 con aceleración por GPU, `capturePage` en la ventana fuera de pantalla empezó a fallar con `UnknownVizError` (también con el código del bloque 4). Se espera el primer cuadro (`paint`) antes de capturar, con un máximo de 5 s.

Validación en Windows 11 (2026-12-10): `npm test` (298 pruebas, 3 saltadas por ser de Linux; 8 nuevas de segmentación) y autoverificación de Electron (95 verificaciones; las nuevas declaran un segmento con VLAN desde la interfaz, filtran el mapa por VLAN, marcan un equipo como crítico y comprueban los rechazos de IPC). Las pantallas se revisaron con un perfil temporal sembrado con la muestra de vecinos de las pruebas. **No se usó ninguna red real.**

### 9.4 Bloque 6: lo implementado

| Pieza | Archivo |
| --- | --- |
| Perfiles de fábrica, servicios de la matriz, esquema del documento de una propuesta, plantilla, validación del plan completo, sugerencias de direccionamiento y de asignación de equipos, matriz de comunicación (funciones puras) | `src/services/topology/planner.js` |
| Servicio: perfiles (`listProfiles`, `updateProfile`, `resetProfile`), propuestas (`listProposals`, `createProposal`, `getProposal`, `updateProposal`, `saveProposalVersion`), `validateProposal`, `suggestAddressing`, `suggestAssignment` | `src/main/topology.js` |
| Repositorio: perfiles, propuestas y versiones; cada versión anota `proposal-version-created` en el registro de actividad | `src/persistence/topology.js` |
| 11 canales `topo:*` nuevos con esquemas cerrados; el documento de la propuesta se valida con su propio esquema (`PROPOSAL_DOCUMENT`) | `src/main/ipc/handlers/topology.js` |
| Pestaña "Planificador" | `src/renderer/js/views/topology-planner.js` |

Sin migración nueva: alcanzan las tablas `segment_profiles`, `proposals` y `proposal_versions` de la v4.

Decisiones tomadas al implementarlo, dentro de §3.5:

- **Documento de una propuesta** (versión de esquema 1): segmentos (clave, nombre, perfil, VLAN, subred IPv4, gateway, prefijo IPv6, descripción, aislamiento entre clientes, registro de accesos, equipos asignados), reglas (origen, destino, servicios, justificación) y notas. Se guarda entero en cada versión.
- **Versiones inmutables.** "Guardar" crea siempre una versión nueva (un *trigger* impide modificar las anteriores). Se puede partir de una versión vieja: el resultado es una versión nueva. Se puede guardar un plan con errores para no perder el trabajo; la aceptación (que exigirá un plan sin errores) llega con la simulación (bloque 8). Una propuesta archivada queda de solo lectura hasta desarchivarla.
- **Punto de partida:** vacía, la plantilla del caso prioritario (Administración, Servidores críticos, Usuarios e Invitados, con 9 reglas mínimas, cada una marcada "revise si corresponde a esta red") o una copia de la segmentación actual (subredes, VLAN configuradas y equipos de la pestaña Segmentación).
- **Matriz de denegación por defecto.** Origen: un segmento o Internet. Destino: un segmento, Internet o *Gateway del segmento* (los servicios del propio router, como DHCP y DNS). 15 servicios con sus puertos (de "Todo el tráfico" a LDAP). Cada regla exige una justificación de al menos 10 caracteres. El tráfico dentro de un segmento se controla con la opción de aislamiento entre clientes, no con reglas.
- **Validación del plan completo**, en el proceso principal, a cada cambio:
  - *Errores* (impiden aceptar): claves o nombres repetidos, sin segmentos, VLAN repetida, subred IPv4 faltante, inválida, con bits de host o fuera de /16–/30, rango chico para los equipos asignados, gateway faltante, fuera de la subred o igual a la red o al broadcast, IPv6 inválida o distinta de /64, solapamientos entre segmentos, rangos reservados (loopback, multicast, 169.254/16…), un equipo en dos segmentos, reglas con extremos inexistentes, desde el gateway, de un segmento a sí mismo o sin justificación.
  - *Avisos*: perfil desconocido, sin VLAN, VLAN 1 o 1002–1005, rango justo (menos de 25 % libre), 100.64/10 u otros rangos especiales, subred pública, solapamiento con una subred actual distinta, equipo que ya no está en el inventario, equipo crítico sin asignar, reglas desde Internet hacia adentro, reglas repetidas.
  - *Información*: subredes actuales reutilizadas, equipos sin asignar, "Todo el tráfico" junto con otros servicios.
- **Sugerencias.** *Direccionamiento*: dentro de un bloque privado que indica el usuario (por defecto 10.20.0.0/16), asigna a los segmentos sin subred el prefijo del perfil o el que alcance para sus equipos con margen, evitando las subredes actuales y las ya asignadas; gateway = primera dirección asignable; VLAN = la del perfil o la siguiente decena libre. *Asignación*: cada equipo sin asignar va al segmento cuyo perfil incluye su tipo; si el tipo es desconocido, no se asigna. Las dos se muestran antes y se aplican solo si el usuario las confirma; nunca se aplican sin validar el resultado.
- **Perfiles:** los 10 de §3.5, editables (nombre, descripción, confianza, prefijo, VLAN, aislamiento, registro, acceso a Internet, tipos de equipo). "Restablecer" vuelve a los valores de fábrica. Editar un perfil no cambia las propuestas existentes.
- **Nada de esto toca la red.** Mientras haya cambios sin guardar, no se puede cambiar de propuesta, de versión ni de red.

Validación en Windows 11 (2026-12-10): `npm test` (305 pruebas, 3 saltadas por ser de Linux; 10 nuevas del planificador) y autoverificación de Electron (101 verificaciones; las nuevas crean una propuesta desde la plantilla, aplican la sugerencia de direccionamiento, agregan una regla, guardan la versión 2 comprobando que la 1 no cambió, y verifican los rechazos de IPC y el error de una regla sin justificación). Las pantallas se revisaron con un perfil temporal sembrado. **No se usó ninguna red real.**

### 9.5 Bloque 7: lo implementado

| Pieza | Archivo |
| --- | --- |
| Reglas de hallazgos de la red actual y de una propuesta, interpretación y ejecución de la verificación de aislamiento, validación de destinos (funciones puras; la ejecución recibe el ping y la conexión TCP inyectados) | `src/services/topology/security.js` |
| Servicio: `getSecurity`, `getProposalSecurity`, `setFindingStatus`, `startIsolation` (en el `JobManager`, con autorización registrada; se cancela con `topo:cancel`) | `src/main/topology.js` |
| Repositorio: hallazgos con su estado (`syncFindings`, `setFindingStatus`); las corridas `kind = 'isolation'` quedan separadas de los relevamientos | `src/persistence/topology.js` |
| Canales `topo:getSecurity`, `topo:getProposalSecurity`, `topo:setFindingStatus`, `topo:startIsolation` | `src/main/ipc/handlers/topology.js` |
| Pestaña "Seguridad" (entre Segmentación y Planificador, como en §3.1) | `src/renderer/js/views/topology-security.js` |

Sin migración nueva: alcanzan las tablas `findings` y `discovery_runs` (`kind = 'isolation'`) de la v4.

Decisiones tomadas al implementarlo, dentro de §3.6:

- **Certeza y severidad son independientes.** La certeza dice cuánto está probado el hecho; la severidad, qué tan grave sería. Un puerto abierto está *confirmado* (aceptó la conexión), pero no es una vulnerabilidad confirmada: no se identifica el software ni su versión, y así lo dicen sus limitaciones.
- **Red actual** (de los relevamientos, la segmentación y las verificaciones):

  | Regla | Origen | Severidad |
  | --- | --- | --- |
  | Equipos críticos en segmentos de usuarios | Detección "críticos en uso general" de la segmentación | Alta si la criticidad la indicó el usuario; media si es inferida |
  | Direccionamiento conflictivo | Solapamientos, IP con varias MAC en un relevamiento, varios gateways | Media; baja para varios gateways |
  | Equipos críticos sin segmento | Críticos en un grupo sin subred conocida | Baja (lo confirmado es la falta de información) |
  | Servicios expuestos que conviene revisar | Puertos abiertos: RDP, SMB (media; baja en servidores), SSH, HTTP de administración en equipos de infraestructura, RTSP en cámaras, SIP | Media o baja; sube a media si el equipo es crítico. Este equipo no se cuenta |
  | Aislamiento no efectivo (verificado) | Verificación de aislamiento | Ver abajo |

- **Propuesta** (del documento y de la confianza de cada perfil): invitados con acceso a un segmento (alta); administración accesible desde un segmento no confiable, restringido o desde Internet, incluido el gateway con servicios de administración (crítica desde Internet, alta desde no confiable, media desde restringido); acceso desde Internet hacia adentro (alta; media hacia una DMZ con servicios concretos); "Todo el tráfico" entre segmentos (alta hacia críticos o gestión, media en otro caso); HTTP o SNMP hacia la gestión (baja); reglas repetidas o superpuestas (baja); segmento no confiable sin aislamiento entre clientes (media); gestión o críticos sin registro de accesos (baja); críticos asignados a segmentos de menor confianza (alta en no confiable, media en otro caso); críticos sin asignar (media); conflictos de direccionamiento de la validación (alta; solapamiento con la red actual, media). Lo que dice el documento está *confirmado* como diseño; si se cumple en la red, solo se sabe al implementarla. **En una matriz de solo permisos no puede haber reglas contradictorias**: la regla correspondiente detecta reglas repetidas o superpuestas.
- **Estado de los hallazgos.** El usuario marca cada uno como abierto, riesgo aceptado, resuelto o falso positivo (este último exige una nota). La huella identifica el hallazgo entre análisis: al repetir el análisis se actualiza el contenido y se conserva el estado. Los que ya no se detectan no se muestran, pero su fila queda: si reaparecen, vuelven con su estado. Los de una propuesta se guardan por versión.
- **Verificación de aislamiento:**
  - El usuario indica el segmento al que está conectado este equipo (nombre y confianza: no confiable, restringido o interno) y hasta 32 destinos privados (no de enlace local), cada uno con hasta 16 puertos (por defecto 22, 53, 80, 443, 445, 3389, 8080 y 8443), con un máximo de 256 pruebas. La interfaz sugiere los gateways, servidores, equipos de infraestructura y críticos del inventario.
  - Por destino: un ping (opcional) y una conexión TCP por puerto, sin enviar datos; concurrencia 4, 50 ms entre arranques, 2 s por conexión. Exige autorización (queda en el registro de actividad, como el relevamiento) y ocupa el `JobManager`: no corre junto con un relevamiento ni con una medición.
  - Se guardan la subred y el gateway de este equipo en ese momento, los destinos y el resultado de cada prueba. No se modifica el inventario ni cuenta como relevamiento.
  - Interpretación: puerto abierto o ping respondido = destino alcanzable (*confirmado*; severidad alta desde un segmento no confiable, media desde uno restringido, baja desde uno interno; un nivel menos si solo respondió el ping). Puerto que responde "cerrado" sin otra señal = *posible* (pudo responder un firewall que rechaza). En el gateway del propio segmento, DNS y ping son esperables y no cuentan.
  - Sin respuesta de ningún destino: hallazgo informativo "aislamiento verificado", *posible* si nada lo controla, *probable* si algunos destinos respondieron desde otro segmento y *confirmado* si todos (así se descarta que estuvieran apagados). Cuenta la última verificación de cada origen.

Validación en Windows 11 (2026-12-10): `npm test` (315 pruebas, 3 saltadas por ser de Linux; 10 nuevas de seguridad) y autoverificación de Electron (107 verificaciones; las nuevas abren la pestaña, hacen una verificación de aislamiento contra 127.0.0.1 desde la interfaz (el ping respondido da un hallazgo confirmado), le asignan un estado que se conserva, analizan la propuesta y comprueban los rechazos de IPC). Las pantallas se revisaron con un perfil temporal sembrado. **No se usó ninguna red real.**

### 9.6 Bloque 8: lo implementado

| Pieza | Archivo |
| --- | --- |
| Diferencias entre la red actual y una propuesta, verificaciones previas a la aceptación e impacto (funciones puras; no guardan nada) | `src/services/topology/simulation.js` |
| Servicio: `simulate` (versión guardada o copia sin guardar), `acceptProposal`, `withdrawAcceptance` | `src/main/topology.js` |
| Repositorio: `acceptVersion` (marca `proposals.accepted_version` y anota `proposal-accepted` en el registro de actividad, en una transacción) | `src/persistence/topology.js` |
| Canales `topo:simulate`, `topo:acceptProposal`, `topo:withdrawAcceptance` | `src/main/ipc/handlers/topology.js` |
| Sección "Simulación y aceptación" del Planificador, debajo de la matriz (como en §3.1) | `src/renderer/js/views/topology-simulation.js` |

Sin migración nueva: alcanzan `proposals.accepted_version` y la acción `proposal-accepted` de la v4.

Decisiones tomadas al implementarlo, dentro de §3.7:

- **Qué es "la red actual":** la segmentación del bloque 5 (segmentos observados y declarados, con su VLAN configurada y su gateway) y el inventario, con los puertos abiertos del último relevamiento de cada equipo. **Las reglas actuales no se conocen** (no se ven desde un solo equipo): la comparación de reglas es un resumen de las propuestas, y así lo dice la pantalla.
- **Diferencias:** cada segmento propuesto es *nuevo*, *se conserva* (misma subred que uno actual; se señalan los cambios de gateway y de VLAN) o *cambia la subred* (se solapa con una actual sin ser igual); las subredes actuales que ningún segmento usa *dejan de usarse*, y las que se solapan *se reemplazan*. Cada equipo queda en su subred, cambia de segmento (con o sin cambio de dirección; si el segmento todavía no tiene subred, "no se sabe") o queda sin asignar.
- **Verificaciones previas.** Todos los errores de la validación del plan completo (bloque 6) **bloquean** la aceptación; sus avisos se muestran agrupados por área. Además, como avisos:
  - *VLAN*: una VLAN propuesta que hoy está indicada en otra subred (*probable*: la VLAN actual es la que indicó el usuario).
  - *Gateways*: un gateway propuesto que hoy usa un equipo que no es de infraestructura ni gateway.
  - *Segmentos sin salida*: sin ninguna regla de salida, o sin salida a Internet cuando su perfil la sugiere.
  - *Reglas contradictorias*: en una matriz de solo permisos no las hay (§9.5); se muestran las repetidas o superpuestas de la validación.
  - *Críticos sin asignar*: los indicados por el usuario (validación) y los servidores, cuya criticidad es inferida (*posible*).
  - *Dependencias de servicios*: un equipo con un puerto de DNS, SMB, impresión, RTSP o SIP abierto (o web, si es servidor) y los equipos que hoy comparten su segmento; si en la propuesta quedan en otro segmento sin una regla que permita ese servicio, o en el mismo con aislamiento entre clientes, es un aviso *posible* (no se sabe quién usa cada servicio).
- **Impacto** (§3.7), cada punto con su certeza y sus evidencias: DHCP (segmentos nuevos con equipos: ámbito o relay; segmentos sin regla de DHCP hacia el gateway), DNS y Active Directory (segmentos sin ninguna vía de DNS; equipos con DNS abierto que podrían ser servidores DNS o, con SMB, controladores de dominio, *posible*), VoIP (teléfonos o perfil VoIP: VLAN de voz, LLDP-MED, QoS), cámaras y NVR (cámaras que cambian de dirección; segmentos de cámaras sin RTSP desde otro segmento), sistemas de control (equipos IoT o críticos de tipo desconocido que cambian de subred), administración remota (este equipo sin acceso de administración al gateway; equipos de infraestructura a los que no llega ningún segmento de administración; equipos con SSH o RDP que cambian de dirección) y cambio de direccionamiento (cuántos equipos y cuáles son de tipos que suelen tener dirección fija).
- **Aceptación:** solo de una versión **guardada**, de una propuesta no archivada. El proceso principal vuelve a simularla con el inventario del momento y exige cero errores y, si hay avisos, la confirmación explícita del usuario. Marca `accepted_version` y anota `proposal-accepted` con un resumen; retirar la aceptación la deja vacía y anota la misma acción con `withdrawn`. Una propuesta tiene a lo sumo una versión aceptada; aceptar otra la reemplaza. El plan de implementación (bloque 9) partirá de la versión aceptada.
- **No escribe en los datos observados**: la simulación no guarda nada (ni siquiera su resultado: se recalcula). Una prueba compara el inventario, las corridas, los segmentos y las observaciones antes y después de simular, aceptar y retirar.

Validación en Windows 11 (2026-12-10): `npm test` (323 pruebas, 3 saltadas por ser de Linux; 8 nuevas de simulación) y autoverificación de Electron (110 verificaciones; las nuevas simulan la versión 2 desde el Planificador, la aceptan desde la interfaz comprobando que el inventario y las corridas no cambian, y verifican que IPC rechace aceptar una versión con errores y los argumentos fuera de esquema). Las pantallas se revisaron con un perfil temporal sembrado. **No se usó ninguna red real.**

### 9.7 Bloque 9: lo implementado

| Pieza | Archivo |
| --- | --- |
| Plan de implementación, arquitectura actual y propuesta, tablas de la propuesta (VLAN, direccionamiento, reglas) y anonimización (funciones puras) | `src/services/topology/plan.js` |
| Bloques de documento (los mismos para la pantalla, el PDF y el Markdown), HTML, Markdown, tablas exportables y nombres de archivo | `src/reports/topology.js` |
| CSV con columnas genéricas (`csvFromColumns`), compartido con el historial | `src/reports/export.js` |
| Servicio: `generatePlan`, `listPlans`, `getPlan`, `exportPlan`, `exportArchitecture`, `exportTable` | `src/main/topology.js` |
| Repositorio: `savePlan` (fila en `plans` y `plan-generated` en el registro, en una transacción), `listPlans`, `getPlan` | `src/persistence/topology.js` |
| Canales `topo:generatePlan`, `topo:listPlans`, `topo:getPlan`, `topo:exportPlan`, `topo:exportArchitecture`, `topo:exportTable` | `src/main/ipc/handlers/topology.js` |
| Pestaña "Plan de implementación": generar, ver y exportar planes; exportar la arquitectura y las tablas | `src/renderer/js/views/topology-plan.js` |
| Carga del HTML de los PDF y PNG desde un archivo temporal | `src/main/report-window.js` |

Sin migración nueva: alcanzan la tabla `plans` y las acciones `plan-generated` y `export` de la v4.

Decisiones tomadas al implementarlo, dentro de §3.8 y §5:

- **Solo desde la versión aceptada** (bloque 8). Antes de generar, el proceso principal vuelve a simularla con el inventario del momento: si ahora tiene errores (por ejemplo, porque el inventario cambió), se rechaza y hay que revisarla y aceptarla de nuevo. Cada generación guarda un documento nuevo en `plans` (los anteriores no cambian) con la versión de la app y la fecha.
- **Lo que se ve es lo que se exporta:** la pantalla muestra los mismos bloques (títulos, párrafos, listas y tablas) con los que se arman el PDF y el Markdown. El JSON es el documento guardado.
- **Contenido** (§3.8): aviso de *propuesta que requiere revisión técnica* al principio, base (versión, fecha de aceptación, relevamientos usados), estado actual, arquitectura propuesta, VLAN, direccionamiento con gateways y rangos de DHCP, reglas, equipos afectados (con la dirección de hoy y la propuesta), equipos sin asignar, cambios por tipo de equipo (switches, routers y firewalls, puntos de acceso, SSID de invitados), pasos, pruebas de validación, rollback, avisos de la simulación, resumen de hallazgos de seguridad y limitaciones (lo que no se ve desde un solo equipo).
- **Orden de los pasos** (el que minimiza los cortes):
  1. *Preparación*: respaldar configuraciones, acordar la ventana de mantenimiento y, si el equipo de trabajo cambia de segmento o falta acceso de administración, asegurarlo antes.
  2. *Creación*, sin corte: VLAN, interfaces y gateways, DHCP, y las reglas propuestas **más reglas de transición** que mantienen la comunicación actual mientras conviven las dos redes.
  3. *Migración*, segmento por segmento, en orden de confianza: gestión, no confiable, restringido, interno, crítico. Lo menos crítico primero, para detectar problemas antes de tocar lo importante. Cada paso lista sus equipos, los que hay que cambiar a mano (tipos que suelen tener la dirección fija) y sus pruebas.
  4. *Cierre del acceso*: quitar las reglas de transición y verificar el aislamiento (con la verificación del bloque 7).
  5. *Limpieza*: retirar las subredes que dejan de usarse y volver a relevar.
- **Rollback:** se apoya en que la configuración actual sigue activa hasta el final; cada fase dice cómo volver atrás, y el último recurso es restaurar los respaldos del primer paso.
- **Neutral respecto del fabricante:** ningún comando ni sintaxis de configuración. Una prueba revisa que el texto no contenga comandos típicos de los fabricantes más comunes.
- **Exportación** (§5): plan y arquitectura en PDF, JSON y Markdown; inventario, hallazgos, tabla de VLAN, plan de direccionamiento y matriz de comunicación en CSV, CSV para Excel en español (`;` y BOM), JSON y PDF. La arquitectura y las tablas de la propuesta usan la versión elegida o, si no se elige, la aceptada o la última. **La ruta la elige siempre el usuario en un diálogo del proceso principal**: la interfaz nunca envía rutas. Cada exportación se anota como `export` en el registro de actividad, con qué se exportó, el formato y si fue anonimizada.
- **Anonimización** (opcional): quita las MAC, los nombres de los equipos (los que puso el usuario y los observados, también dentro de los textos), las notas, el cliente y la ubicación, y reemplaza el nombre de la red por "Red (anonimizada)". Conserva las IP, porque sin ellas el plan no sirve. **No revisa texto libre** que no sea uno de esos nombres conocidos (por ejemplo, el nombre o la descripción de una propuesta escritos por el usuario).
- **PDF grandes (corrección de una limitación anterior):** los PDF y PNG se generaban cargando el HTML como URL `data:`, que Chromium limita a unos 2 MB; con el logo (unos 0,75 MB) un informe de más de unos 1,5 MB fallaba con `ERR_INVALID_URL`. Afectaba también al PDF del historial con muchos registros. Ahora el HTML se escribe en una carpeta temporal propia, la sesión aislada permite **solo esa URL exacta** mientras se genera y la carpeta se borra al terminar. Se probó con un HTML de 2,75 MB.

Validación en Windows 11 (2026-12-10): `npm test` (335 pruebas, 3 saltadas por ser de Linux; 9 nuevas del plan y las exportaciones) y autoverificación de Electron (115 verificaciones). Las verificaciones nuevas generan un plan desde la pestaña, lo muestran, lo exportan a Markdown anonimizado desde la interfaz y a PDF, exportan el inventario a CSV para Excel desde la interfaz y la tabla de VLAN a JSON, y verifican que IPC rechace formatos desconocidos, la matriz sin propuesta y argumentos fuera de esquema (como una ruta). Las pantallas se revisaron con un perfil temporal sembrado. **No se usó ninguna red real.**

### 9.8 Bloque 10: validación final y aceptación

**Aceptación en la red propia del usuario** (2026-12-10, autorizada por él): Windows 11, Wi-Fi, 192.168.0.0/24. Se usaron los servicios reales de la app (los del proceso principal: `safe-exec`, tabla de vecinos, ping del sistema, conexión TCP, DNS e información de red) desde un script, con una base de datos aparte; el perfil del usuario no se tocó. Resultados de la última corrida, con las correcciones de abajo:

| Verificación | Resultado |
| --- | --- |
| Alcance sugerido | 192.168.0.0/24 (Wi-Fi), 254 direcciones; los adaptadores virtuales de Hyper-V y WSL aparecen marcados como virtuales y demasiado grandes (/20) |
| Relevamiento completo (ping, TCP a 12 puertos, DNS inverso) | Completo en 22,6, 23,7 y 24,1 s (tres corridas con la duración registrada); 253 direcciones sondeadas, 8 equipos, 10 puertos abiertos |
| Gateway y este equipo | 192.168.0.1: router *confirmado* (gateway de la tabla de rutas); 192.168.0.10: Windows *confirmado* (informado por el sistema) |
| Frente a `ARP.EXE` | Todas las IP de `ARP.EXE` están en el inventario, con la misma MAC. Los equipos que el inventario tiene de más respondieron al ping y ya no estaban en `ARP.EXE` al leerlo al final (las entradas vencen) |
| Clasificación | Dos cámaras IP (puerto 554, RTSP) y el gateway; el resto, *no verificable* (sin puertos que indiquen el tipo) |
| Segmentación | Un segmento observado, 192.168.0.0/24 con su gateway; sin detecciones |
| Seguridad | 6 hallazgos de servicios expuestos (SMB y SSH en un equipo, HTTP y RTSP en las cámaras, HTTP en el gateway), todos con la evidencia del puerto que aceptó la conexión |
| Verificación de aislamiento (origen «interno») | Gateway: ping y 53, 80 y 443 abiertos; otro equipo: responde al ping, los 4 puertos sin respuesta. Coincide con el relevamiento. Hallazgos: gateway alcanzable por 80 y 443 (bajo) y el otro equipo por ping (informativo) |
| Planificador | Plantilla, direccionamiento sugerido sobre 10.20.0.0/16 y asignación sugerida (este equipo a «Usuarios»; las cámaras y los equipos de tipo desconocido, sin asignar, porque la plantilla no tiene un segmento para ellos) |
| Simulación y aceptación | 0 errores, 2 avisos reconocidos; impacto: DHCP de un segmento nuevo, este equipo sin acceso de administración al gateway, 2 cámaras, 1 cambio de subred |
| Plan | Generado desde la versión aceptada (12 pasos); exportado a Markdown y JSON, normal y anonimizado. Los anonimizados no contienen MAC, nombres de equipos ni el nombre de la red |
| Cancelación | Corrida «Cancelada» a los ~10 s con lo relevado; el inventario conserva tipos y puertos (ver abajo) |
| Registro de actividad | Autorizaciones, corridas, versiones, aceptación, plan y exportaciones |

**Errores encontrados y corregidos** (los tres eran de bloques anteriores y no aparecían con las pruebas en 127.0.0.1):

1. **DNS inverso desde el archivo hosts.** `resolver.reverse` (gethostbyaddr de c-ares) lee antes el archivo `hosts` local: Docker Desktop había escrito ahí `192.168.0.4 gateway.docker.internal` y ese nombre aparecía como si lo diera el DNS, también en un hallazgo. Ahora es una consulta PTR (`resolvePtr` sobre `in-addr.arpa` / `ip6.arpa`, `ptrName` en `core/cidr.js`) a los servidores DNS del sistema. Verificado: 192.168.0.4 ya no tiene nombre y 1.1.1.1 sigue dando `one.one.one.one`.
2. **Una corrida sin TCP borraba lo observado.** El inventario muestra los datos de la última corrida en que se vio cada equipo; una corrida solo con ping, o cancelada antes de la etapa TCP, dejaba la lista de puertos vacía (como si no hubiera ninguno abierto), las cámaras volvían a «desconocido» y los hallazgos de puertos desaparecían. Ahora, si la corrida no completó la etapa TCP y los datos del equipo vienen de una que sí, solo se actualiza su presencia (visto por última vez, MAC, nombre): se conservan tipo, sistema, evidencias, puertos y ping de esa corrida. Si la IP cambió, se reemplaza todo (los puertos anteriores ya no se pueden atribuir). `listDevices` agrega `tcpProbed`; el inventario, el mapa y las exportaciones dicen «No probados» o «(prueba incompleta)» en vez de una lista vacía.
3. **Fechas en UTC.** Las evidencias («relevamiento del …») y los nombres de los archivos exportados (también los del historial) usaban el día UTC: en Uruguay, lo hecho después de las 21:00 salía con la fecha del día siguiente. Ahora usan el día local (`core/dates.js`).

Además, **adaptadores virtuales internos**: los switches virtuales de Hyper-V y WSL de este equipo aparecían como segmentos observados de la red relevada y en el origen de la verificación de aislamiento. Ahora se omiten, salvo que tengan gateway (por ejemplo, una VPN) o que el relevamiento haya salido por ellos. En la segmentación se filtra al leer, así que también vale para corridas anteriores.

**Pruebas automáticas** después de las correcciones (Windows 11): ver los números en [validacion.md](validacion.md#7-topología-y-segmentación-fase-12). Pruebas nuevas: `ptrName`, `localDay`, la conservación de lo observado ante una corrida sin TCP y el filtro de adaptadores virtuales.

**Pendiente:** revisar en la interfaz de la app (`npm start`) una red real relevada desde ahí, con el PDF del plan; y todo el §11 en Linux.

## 10. Riesgos

1. **Tamaño:** mayor que las fases 1 a 10 juntas. Por eso el corte en dos versiones.
2. **Lo que no se ve desde un solo equipo:** VLAN, topología física y filtrado entre segmentos. Se indica siempre.
3. **Alertas en redes de clientes:** un barrido puede disparar un IDS. Se mitiga con límites de ritmo, autorización y aviso previo.
4. **Rendimiento:** un proceso `ping` por dirección. Con concurrencia de 16, una /22 tarda entre 1 y 2 minutos.
5. **Datos sensibles** en la base local (§6).
6. **Una tarea a la vez:** el relevamiento bloquea las demás pruebas mientras corre.

## 11. Pendientes en Linux

El bloque 3 se desarrolló y validó en Windows. El código de Linux está escrito y probado con una muestra de WSL, pero **no se ejecutó en un Linux real**. En Ubuntu 24.04, con el repositorio actualizado (`git pull`), hay que repetir lo mismo que se hizo en Windows.

**1. Muestra real de la tabla de vecinos.** En una red física (no WSL), después de un poco de uso de la red:

```bash
ip -j neigh show > /tmp/linux-neighbors.json
```

Anonimizarla antes de agregarla a `tests/fixtures/topology/`, con el mismo criterio que la de Windows (ver el README de esa carpeta): MAC universales → `00:00:5e:00:53:NN`, administradas localmente → `02:00:5e:00:53:NN` (conservar el bit), IPv6 que contengan partes de una MAC o de una dirección global → reemplazarlas. Las IPv4 privadas pueden quedar. Agregar en `tests/unit/topology-discovery.test.js` una prueba con la muestra (como la de Windows) y reemplazar o complementar `linux-wsl-neighbors.json`. Fijarse en particular en:

- entradas con varios indicadores (`"state": ["STALE"]` junto a `"router": null`),
- entradas `NOARP` o `PERMANENT`,
- vecinos IPv6 resueltos (`fe80::…` con `lladdr`), que en Windows no aparecieron.

**2. Pruebas automáticas.**

```bash
npm test
node --test tests/integration/topology.test.js
```

En Linux, `tests/integration/topology.test.js` compara la tabla de vecinos con `/proc/net/arp`, hace un ping real a 127.0.0.1 con `iputils-ping` y corre el servicio completo. Si falta `ping` o `ip`, la prueba falla con el nombre del paquete: instalar `iputils-ping` e `iproute2`.

**3. Autoverificación y paquete.**

```bash
npm run test:electron
npm run package:linux && npm run test:package
```

La autoverificación releva 127.0.0.1 desde la interfaz (sección Topología), muestra el mapa y lo exporta a SVG y PNG, declara un segmento con VLAN en la pestaña Segmentación, marca un equipo como crítico en el inventario crea y guarda una propuesta en el Planificador hace una verificación de aislamiento contra 127.0.0.1 en la pestaña Seguridad (con el ping de iputils) simula y acepta la propuesta en el Planificador, y genera el plan de implementación y lo exporta (Markdown anonimizado y PDF), además del inventario en CSV y la tabla de VLAN en JSON. Abrir el PDF del plan exportado (en la carpeta de la autoverificación) y comprobar que se ve completo, con el logo: en Linux, el HTML se carga desde un archivo temporal en `/tmp`. El PNG se genera en una ventana oculta fuera de pantalla (`offscreen`), esperando el primer cuadro antes de capturar (ver §9.3): confirmar que en Linux la imagen sale completa (abrirla, no solo verificar que exista).

**4. Relevamiento de punta a punta en la red propia** (manual). Con la app (`npm start` o el `.deb`):

1. Registrar una red ("Casa", por ejemplo).
2. Elegir la subred sugerida de la interfaz activa (Wi-Fi o Ethernet).
3. Revisar el alcance, completar la autorización e iniciar.
4. Comprobar:
   - que el gateway aparece como router confirmado y este equipo con sistema Linux confirmado;
   - que los equipos que no responden al ping aparecen igual si están en la tabla de vecinos (comparar con `ip neigh`);
   - que las MAC coinciden con `ip neigh`;
   - que cancelar a mitad deja la corrida como "Cancelada" con lo relevado;
   - en la pestaña Segmentación, que la subred aparece como observada con su gateway, y que no hay detecciones sin fundamento (revisar las evidencias de cada una);
   - el tiempo total para una /24 (anotarlo en `docs/validacion.md`);
   - en la pestaña Seguridad, una verificación de aislamiento hacia el gateway y otro equipo de la red, revisando que los resultados (abierto, cerrado, sin respuesta) coincidan con lo esperado;
   - en el Planificador, una propuesta desde la plantilla con direccionamiento y equipos asignados: simularla y revisar que los equipos que cambian de dirección, este equipo y las dependencias detectadas correspondan a la red.
   - aceptar esa propuesta, generar el plan en la pestaña "Plan de implementación" y exportarlo a PDF, Markdown y JSON, con y sin anonimizar: el PDF y el Markdown deben abrirse bien, y el anonimizado no debe contener MAC ni nombres de equipos;
   - después, un relevamiento solo con ping (o cancelado antes de la etapa TCP): el inventario debe conservar los tipos y los puertos del relevamiento completo (§9.8);
   - que los nombres por DNS inverso salgan del DNS y no de `/etc/hosts` (agregar una línea de prueba en `/etc/hosts` para una IP de la red y comprobar que no aparece), y que las interfaces virtuales (Docker, `virbr0`) no aparezcan como segmentos.

**5. Diferencias esperables con Windows**, a confirmar:

- `ping -c 1 -W 1` espera en segundos enteros: con el límite de 1 s, el barrido de una /24 tarda lo mismo que en Windows o un poco más.
- El TTL de las respuestas es el del equipo remoto, igual que en Windows.
- Linux no necesita permisos especiales para leer la tabla de vecinos ni para el ping de iputils (usa sockets ICMP sin privilegios en Ubuntu 24.04). Si en otra distribución falla por permisos, se informa como error del ping.

Cuando todo esto pase, cambiar el estado del bloque 3 en §9 a "Hecho en Windows y Linux".
