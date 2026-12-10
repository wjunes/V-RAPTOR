# Fase 12: Topología y segmentación (especificación)

> Estado: **APROBADO** (2026-12-10) con las decisiones de la §8 · Versiones objetivo: **1.2.0** (sin SNMP) y **1.3.0** (SNMP) · Base: 1.1.0 (`973d023`)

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
| 5 | Segmentación | 1.2.0 |
| 6 | Planificador | 1.2.0 |
| 7 | Análisis de seguridad y verificación de aislamiento | 1.2.0 |
| 8 | Simulación | 1.2.0 |
| 9 | Plan de implementación y exportación | 1.2.0 |
| 10 | Validación final y aceptación en una red propia | 1.2.0 |
| 11 | SNMP | 1.3.0 |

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

- La vista es una sola página (red, alcance, autorización, inventario). Las pestañas llegan con el bloque 4, cuando haya más de una.
- El inventario todavía no permite editar nombre, tipo ni criticidad (columnas `user_*`): bloque 5.
- El "segmento" de cada equipo llega con el bloque 5.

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

La autoverificación releva 127.0.0.1 desde la interfaz (sección Topología), muestra el mapa y lo exporta a SVG y PNG. El PNG se genera en una ventana oculta fuera de pantalla (`offscreen`): confirmar que en Linux la imagen sale completa (abrirla, no solo verificar que exista).

**4. Relevamiento de punta a punta en la red propia** (manual). Con la app (`npm start` o el `.deb`):

1. Registrar una red ("Casa", por ejemplo).
2. Elegir la subred sugerida de la interfaz activa (Wi-Fi o Ethernet).
3. Revisar el alcance, completar la autorización e iniciar.
4. Comprobar:
   - que el gateway aparece como router confirmado y este equipo con sistema Linux confirmado;
   - que los equipos que no responden al ping aparecen igual si están en la tabla de vecinos (comparar con `ip neigh`);
   - que las MAC coinciden con `ip neigh`;
   - que cancelar a mitad deja la corrida como "Cancelada" con lo relevado;
   - el tiempo total para una /24 (anotarlo en `docs/validacion.md`).

**5. Diferencias esperables con Windows**, a confirmar:

- `ping -c 1 -W 1` espera en segundos enteros: con el límite de 1 s, el barrido de una /24 tarda lo mismo que en Windows o un poco más.
- El TTL de las respuestas es el del equipo remoto, igual que en Windows.
- Linux no necesita permisos especiales para leer la tabla de vecinos ni para el ping de iputils (usa sockets ICMP sin privilegios en Ubuntu 24.04). Si en otra distribución falla por permisos, se informa como error del ping.

Cuando todo esto pase, cambiar el estado del bloque 3 en §9 a "Hecho en Windows y Linux".
