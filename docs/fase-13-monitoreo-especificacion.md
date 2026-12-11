# Fase 13: monitoreo de la red (especificación)

> Estado: **aprobada** por el usuario (2026-12-11), decisiones M-D1 a M-D8 incluidas; bloques 13.1 a 13.5 hechos y **versión 1.4.0** (2026-12-11); aceptación en la red del usuario pendiente (§12) · Versión objetivo: **1.4.0** · Base: 1.3.0 (`995ba2a`) · Sigue a [la fase 12](fase-12-topologia-especificacion.md) y a [su bloque 11 (SNMP)](fase-12-bloque-11-snmp-especificacion.md)

## 1. Objetivo

Hoy cada relevamiento actualiza el inventario, pero la app no dice **qué cambió** desde el anterior. La fase 13 agrega el seguimiento de una red en el tiempo:

1. **Comparar** dos relevamientos de la misma red: equipos nuevos, equipos que ya no responden, cambios de dirección, de MAC, de nombre, de servicios abiertos, de tipo y, con SNMP, de switch, puerto o VLAN.
2. **Línea base:** que el usuario marque qué equipos conoce y aprueba, para separar lo esperado de lo desconocido.
3. **Repetir** un relevamiento con el mismo alcance, a mano o programado mientras la app está abierta (decisión M-D2).
4. **Avisar** de los cambios que importan (equipo desconocido, MAC distinta en una IP crítica, servicio nuevo expuesto) dentro de la app y, si se aprueba, con una notificación del sistema.
5. Llevar los cambios a **Seguridad** y a las **exportaciones**.

Como en la fase 12: V-RAPTOR **no modifica ningún equipo**, releva solo redes autorizadas, clasifica por evidencia con certeza y no presenta lo parcial como completo.

## 2. Lo que ya existe (auditoría de 1.3.0)

- **Observaciones inmutables por relevamiento:** `observations` (con un disparador que impide modificarlas) guarda, por relevamiento, cada dato con su método (`interface`, `route`, `neighbor`, `icmp`, `tcp`, `dns`, `snmp`), IP, MAC y nombre. Con eso se puede reconstruir lo visto en cualquier relevamiento sin guardar nada nuevo.
- **Inventario acumulado:** `devices` tiene un equipo por identidad (`mac:…` o, sin MAC, `ip:…`), con `first_seen_at`, `last_seen_at` y `last_run_id`. Guarda **solo el último estado**: la IP anterior de un equipo no queda en `devices`, pero sí en las observaciones.
- **Evidencias por relevamiento:** `device_evidence` tiene `run_id`, de modo que el tipo estimado de cada relevamiento se puede reconstruir.
- **Relevamientos parciales:** un relevamiento sin TCP, cancelado o con errores ya se guarda como tal (`status`, `details_json`); la fase 12 conserva los puertos del último relevamiento con TCP completo.
- **Lo que no existe:** comparación entre relevamientos, línea base, relevamientos repetidos o programados, notificaciones del sistema, bandeja del sistema ni nada que corra con la ventana cerrada.

## 3. Comparación entre relevamientos

### 3.1 Qué se compara

Dos relevamientos de la misma red (**anterior** y **posterior**), elegidos por el usuario; por defecto, los dos últimos completos. La comparación **se deriva al leer** desde las observaciones (como el modelo SNMP): no se guarda.

| Cambio | Cómo se detecta | Certeza |
| --- | --- | --- |
| **Equipo nuevo** | Identidad presente en el posterior y en ningún relevamiento anterior de la red | Confirmado |
| **Equipo que volvió** | Presente en el posterior, ausente en el anterior, visto antes | Confirmado |
| **Equipo que no respondió** | Presente en el anterior, ausente en el posterior, **y** su IP estaba dentro del alcance del posterior **y** el posterior usó los mismos métodos de presencia (ping o tabla de vecinos) | *Probable* (puede estar apagado o bloquear el ping); *No verificable* si su IP quedó fuera del alcance o el método no se usó |
| **Cambio de IP** | Misma MAC (no aleatoria) con otra IP | Confirmado |
| **Cambio de MAC en una IP** | Misma IP con otra MAC | Confirmado como observación. Puede ser un reemplazo de equipo, un DHCP que reasignó o una suplantación: se marca *Revisar* si el equipo es crítico, gateway o infraestructura |
| **Nombre distinto** | Otro nombre DNS o de sistema (SNMP) | Confirmado |
| **Servicio nuevo o cerrado** | Puertos abiertos distintos, solo si **los dos** completaron la etapa TCP | Confirmado; si alguno no la completó, *No verificable* y no se lista como cambio |
| **Tipo estimado distinto** | Otro tipo en las evidencias de cada relevamiento | La certeza más baja de las dos |
| **Con SNMP:** otro switch o puerto, otra VLAN observada, enlace físico nuevo o perdido | Lecturas SNMP más cercanas a cada relevamiento (§3.3) | La certeza de la ubicación (probable o inferida) |

**MAC aleatoria:** un equipo con MAC aleatoria (bit de administración local) que cambia de MAC aparece como uno nuevo y uno que no respondió. La comparación lo dice en lugar de ocultarlo: los dos se marcan *posiblemente el mismo equipo* si comparten IP o nombre.

### 3.2 Comparabilidad

Antes de listar cambios se informa si los dos relevamientos son comparables:

- **Alcance:** si no es el mismo, se dice qué parte no se superpone; los equipos fuera de la parte común no se cuentan como desaparecidos.
- **Métodos:** si uno usó ping y el otro no, o uno completó TCP y el otro no, se indica qué cambios no se pueden afirmar.
- **Interfaz y subred de este equipo:** si el equipo estaba conectado a otra subred (por ejemplo, Wi-Fi en uno y cable en otro), se avisa: cambia lo que se ve de la tabla de vecinos.
- **Estado:** un relevamiento cancelado, con error o parcial se puede comparar, pero lo que no llegó a relevar no cuenta como ausente.

### 3.3 SNMP

Para cada relevamiento se usa la última lectura SNMP de cada equipo **anterior** a su fin (o la más cercana posterior, dentro de una ventana, decisión M-D6). Si no hay lecturas en los dos momentos, la parte SNMP de la comparación no se muestra.

## 4. Línea base

- Por red, el usuario **aprueba** equipos: uno por uno, todos los del inventario o todos los de un relevamiento. La aprobación queda con fecha y una nota opcional.
- Un equipo **no aprobado** se marca *desconocido* en el inventario, el mapa y la comparación. Esto no significa que sea malicioso: solo que nadie lo reconoció.
- La identidad de la línea base es la del inventario (`mac:…` o `ip:…`). Un equipo con MAC aleatoria se puede aprobar, con el aviso de que su próxima MAC no va a coincidir.
- Quitar la aprobación es posible y queda en el registro de actividad.

## 5. Relevamiento repetido y programado

### 5.1 Repetir

**Repetir relevamiento** en la lista de relevamientos: mismo alcance y mismos métodos que uno anterior, con una autorización nueva (como hoy). Al terminar, se abre la comparación con el que se repitió.

### 5.2 Programado (decisión M-D2)

Opción propuesta: **solo mientras la app está abierta**. No se instala un servicio ni una tarea del sistema y la app no arranca sola.

- **Programación por red:** relevamiento de referencia (alcance y métodos), intervalo (mínimo 1 hora; decisión M-D3), y **vigencia** (fecha hasta la que vale la autorización, máximo 90 días). Sin vigencia no se puede programar.
- **Autorización:** se pide una vez para la programación, con quién autorizó, referencia, intervalo y vigencia. Cada relevamiento programado queda registrado como cualquier otro, con `authorized_by` de la programación y una marca de que fue automático.
- **Verificación de red antes de cada corrida** (para no relevar por error otra red, por ejemplo con una notebook en la red de otro cliente): este equipo tiene que estar conectado a una subred del alcance **y** el gateway tiene que tener la MAC observada en el relevamiento de referencia. Si no coincide, la corrida no se hace y se registra *omitida: no está conectado a esta red*.
- **No se superpone** con otra prueba (Internet, LAN, diagnóstico, relevamiento, SNMP): si hay una en curso, se posterga hasta que termine. Tampoco corre si el equipo está con batería baja o en ahorro de energía (decisión M-D3).
- **Se puede pausar** y **cancelar** en cualquier momento. Vencida la vigencia, la programación se detiene sola y lo avisa.
- **Sin SNMP programado** en esta fase: la consulta SNMP sigue siendo manual (M-D4).

## 6. Avisos

- **Dentro de la app:** un indicador en la sección Topología y en el Panel con la cantidad de cambios sin revisar de la última comparación, y una lista de **eventos** (cambio, red, relevamiento, fecha y estado: *nuevo*, *revisado*, *esperado*).
- **Qué genera un aviso** (lo demás se ve en la comparación, sin aviso): equipo nuevo desconocido; MAC distinta en un gateway, infraestructura o equipo crítico; servicio nuevo de administración o de acceso remoto (los de las reglas de Seguridad); equipo crítico que no respondió (probable); con SNMP, un equipo crítico en otra VLAN.
- **Notificación del sistema** (decisión M-D5): `Notification` de Electron, solo con el texto genérico "V-RAPTOR detectó N cambios en la red X" (sin IP, MAC ni nombres, porque la notificación queda en el centro de notificaciones del sistema). Desactivable en Configuración.
- **Nada sale de este equipo:** sin correo, webhooks ni servicios externos.
- El estado de cada evento se conserva, como el de los hallazgos de Seguridad.

## 7. Integración con lo existente

- **Inventario:** columnas *Línea base* (aprobado o desconocido) y *Cambios* (desde el relevamiento anterior).
- **Mapa:** filtro *solo desconocidos* y marca de los equipos nuevos de la última comparación.
- **Seguridad:** reglas nuevas *equipo desconocido en un segmento crítico o de gestión* (alta, confirmado que no está aprobado) y *cambio de MAC en un gateway* (alta, probable: puede ser un reemplazo legítimo).
- **Exportaciones:** la comparación (PDF, Markdown, CSV y JSON) y la línea base (CSV y JSON), con la anonimización actual.
- **Plan de implementación:** sin cambios.

## 8. Persistencia (migración v6)

| Tabla | Contenido |
| --- | --- |
| `baseline_devices` | `network_id`, `identity`, `approved_at`, `note`; única por red e identidad |
| `monitor_schedules` | `network_id`, relevamiento de referencia (alcance y métodos), intervalo, vigencia, autorización, MAC del gateway esperada, estado (activa, pausada, vencida), próxima corrida |
| `monitor_events` | `network_id`, relevamientos comparados, tipo de cambio, identidad, `fingerprint` estable, certeza, estado (`new`, `reviewed`, `expected`), nota, fechas |
| `discovery_runs` | columna nueva `schedule_id` (nula en los manuales) |
| `activity_log` | acciones nuevas: `baseline-approved`, `baseline-removed`, `schedule-created`, `schedule-updated`, `schedule-deleted`, `run-skipped` |

Los eventos se guardan solo para conservar su estado: el cambio en sí sigue saliendo de las observaciones. Eliminar una red borra todo lo anterior (en cascada).

**Crecimiento de la base:** cada relevamiento programado guarda sus observaciones. El tamaño por relevamiento no se midió todavía: se mide en el bloque 13.1 con la red del usuario y, si hace falta, se agrega una **retención** (decisión M-D7).

## 9. Seguridad del módulo

- Sin dependencias nuevas.
- Las corridas programadas usan el mismo código que las manuales (`runDiscovery`, `safe-exec`, límites, cancelación); ningún camino nuevo de ejecución de procesos.
- El temporizador vive en el proceso principal; el renderer solo ve y cambia la programación por IPC con esquemas cerrados.
- Destinos solo privados y dentro del alcance aprobado; el alcance de una programación no se puede cambiar sin una autorización nueva.
- Las notificaciones no incluyen datos de la red.

## 10. Pruebas

- **Unitarias:** comparación con observaciones de muestra (cada fila de la §3.1, comparabilidad de la §3.2, MAC aleatoria, relevamiento parcial), línea base, generación de eventos con `fingerprint` estable, cálculo de la próxima corrida, vigencia, verificación de red, postergación por otra prueba.
- **Integración:** migración v6 sobre una base 1.3.0 con datos; dos relevamientos reales contra 127.0.0.1 con un servicio que se abre entre ambos; programación con un reloj falso (sin esperar horas).
- **Autoverificación de Electron:** comparación, línea base, programación con intervalo de prueba, notificación (sin mostrarla) y exportación.
- **Aceptación:** en la red propia del usuario, con una programación real de al menos un día y un cambio provocado a propósito (por ejemplo, conectar un equipo nuevo).

## 11. Decisiones aprobadas (2026-12-11)

| Id | Propuesta |
| --- | --- |
| M-D1 | Versión **1.4.0**, sin dependencias nuevas. |
| M-D2 | Relevamiento programado **solo con la app abierta**, sin servicio ni tarea del sistema. (Alternativa descartada: tarea programada de Windows/cron, que corre sin que nadie mire y complica la autorización.) |
| M-D3 | Intervalo mínimo **1 hora**; vigencia máxima **90 días**; no corre con batería baja ni en ahorro de energía. |
| M-D4 | **Sin SNMP programado** en esta fase: solo manual. |
| M-D5 | **Notificación del sistema** genérica (sin datos de la red), desactivable. |
| M-D6 | Ventana para asociar una lectura SNMP a un relevamiento: la última anterior a su fin, o hasta **1 hora** después. |
| M-D7 | Retención: ninguna por defecto; se decide en 13.1 con el tamaño medido. **Decidido** (2026-12-11, con la medición del 13.1): sin retención automática; se revisa en la aceptación (13.6). |
| M-D8 | Aceptación en la red propia del usuario (§10). |

## 12. Plan por bloques

No se avanza sin validar el anterior.

| Bloque | Contenido |
| --- | --- |
| 13.1 ✔ | Comparación derivada al leer (§3) con pruebas; medición del tamaño de un relevamiento. **Hecho** (2026-12-11): ver §14 |
| 13.2 ✔ | Migración v6, línea base y eventos (§4, §6 sin notificación). **Hecho** (2026-12-11): ver §14 |
| 13.3 ✔ | Interfaz: comparación, línea base, repetir relevamiento, inventario y mapa. **Hecho** (2026-12-11): ver §14 |
| 13.4 ✔ | Programación (§5.2) y notificación del sistema. **Hecho** (2026-12-11): ver §14 |
| 13.5 ✔ | Seguridad y exportaciones (§7). **Hecho** (2026-12-11): ver §14 |
| 13.6 | Validación final, aceptación y versión 1.4.0. **Versión 1.4.0** (2026-12-11) con la validación automática; aceptación en la red del usuario **pendiente**: ver §14 |

## 13. Riesgos

1. **Falsos "desaparecidos":** equipos que bloquean el ping o están apagados. Mitigación: certeza *probable* y la comparabilidad de la §3.2.
2. **MAC aleatorias** (teléfonos y notebooks modernos): ruido de nuevos y desaparecidos. Mitigación: §3.1, aviso explícito, línea base por IP o nombre como alternativa a evaluar en 13.2.
3. **Relevar otra red por error** con una programación activa. Mitigación: verificación de red de la §5.2.
4. **Crecimiento de la base** con relevamientos frecuentes: §8 y M-D7.
5. **Carga en la red** por relevamientos repetidos: intervalo mínimo y los mismos límites de ritmo de la fase 12.

## 14. Estado de los bloques

### 13.1 (2026-12-11)

- **`services/topology/compare.js`** (puro):
  - `snapshotRun({ run, observations })` reconstruye un relevamiento desde sus observaciones: presencia y con qué método se vio cada equipo, MAC (y si es aleatoria), puertos abiertos, nombres DNS, si es este equipo o un gateway, y el tipo, recalculado con `classifyDevice` sobre los mismos hechos. El alcance se vuelve a analizar desde el texto guardado.
  - `compareRuns({ before, after, earlier, inventory, snmp })` devuelve `comparability`, `changes` (cada uno con `kind`, identidad, equipo, certeza, `review`, detalle y lo de antes y después), `outOfScope`, `counts`, `review`, `unchanged` y `snmp`. Lo que hay que revisar va primero.
  - `assessComparability(before, after)`: alcance (distinto o sin superposición), ping, TCP, DNS, subred de este equipo y estado de cada relevamiento.
- **Reglas aplicadas** (precisan la §3.1):
  - Emparejamiento por MAC; por IP si uno de los dos no tiene MAC. Una MAC distinta en la misma IP es **un** cambio (`mac-changed`), a revisar en un gateway, infraestructura o un equipo crítico.
  - *No respondió*: **probable** si antes se lo vio por ping o TCP y el posterior usó ese método; **posible** si solo se lo vio en la tabla de vecinos (sus entradas vencen); **no verificable** si el posterior no usó el método. Nunca confirmado. Fuera del alcance del posterior va a `outOfScope`, no a los cambios.
  - Nuevo frente a *volvió*: según las MAC (o las IP, sin MAC) vistas en relevamientos anteriores de la red.
  - Servicios solo si los dos completaron TCP; tipo solo si los dos completaron TCP o ninguno; nombres solo si los dos completaron DNS.
  - A revisar: equipo nuevo (todavía no hay línea base), MAC distinta en gateway, infraestructura o crítico, crítico que no respondió, puertos nuevos de administración o acceso remoto (22, 80, 443, 445, 3389, 5060, 8080, 8443) y, con SNMP, un crítico en otra VLAN.
  - SNMP: con lecturas para los dos momentos (M-D6: la última anterior al fin de cada relevamiento o, si no hay, la primera dentro de la hora siguiente). Ubicación y VLAN solo si las dos lecturas ubican al equipo; enlaces solo LLDP/CDP; nombre del sistema.
- **Repositorio:** `listSnmpReadings(networkId, { at, graceMs })` y `listSeenIdentities(networkId, beforeIso)`.
- **Servicio:** `compareRuns({ networkId, beforeRunId, afterRunId })` en `main/topology.js`; sin ids, los dos últimos relevamientos completos. Todavía sin canal IPC ni pantalla (13.3).
- **Pruebas:** 8 unitarias (`tests/unit/topology-compare.test.js`) y 2 de integración (`tests/integration/topology.test.js`): dos relevamientos reales de 127.0.0.1 con un puerto abierto entre ambos, y la lectura SNMP de cada momento.
- **Tamaño de un relevamiento (M-D7):** medido en una base de muestra (cargada con los datos de prueba de la fase 12, no con una red real): un relevamiento con 7 equipos, 17 observaciones y 8 evidencias ocupa unos **4 KB** en el archivo, con los índices (relevamiento duplicado 200 veces y compactado). Unos 580 bytes por equipo. Estimación por cálculo, no medida: un relevamiento por hora durante 90 días (2160) con 7 equipos son unos 9 MB; con 100 equipos, unos 125 MB. La retención se decide al hacer 13.2 con este dato; la medición en una red real queda para la aceptación (13.6).

### 13.2 (2026-12-11)

- **Migración v6** (`monitoring`): tablas `baseline_devices`, `monitor_events` y `monitor_schedules` (esta última se usa desde 13.4), columna `discovery_runs.schedule_id` y `activity_log` reconstruida con las acciones nuevas. Constantes en `core/topology-model.js` (`CHANGE_KINDS`, `EVENT_STATUS`, `SCHEDULE_STATUS`, `SCHEDULE_LIMITS`), con la prueba de que coinciden con los `CHECK`.
- **Línea base** (§4): `approveBaseline` por equipos del inventario, por todo el inventario o por todos los equipos de un relevamiento (reconstruido desde sus observaciones); `removeBaseline`; `listBaseline`. Lo ya aprobado conserva su fecha. Cada aprobación y cada quita queda en el registro de actividad, con las identidades.
- **Comparación con línea base:** cada cambio indica si el equipo está aprobado (`device.approved`); un equipo nuevo aprobado deja de marcarse para revisar. Un equipo sin MAC se busca también por `ip:…`.
- **Eventos** (§6, sin notificación): `eventsFromComparison` toma los cambios a revisar y les da una huella estable (nuevo: la identidad; MAC distinta: IP y par de MAC; puertos nuevos: identidad y puertos; VLAN: identidad y par de VLAN; los demás, también el relevamiento posterior). `syncEvents` los guarda conservando el estado y la nota de los ya conocidos. `listEvents`, `countEvents`, `setEventStatus` (`new`, `reviewed`, `expected`).
- **Al terminar un relevamiento completo**, el servicio lo compara con el completo anterior y guarda los eventos; el evento `finished` lleva `monitor` (`created`, `total`, `review`). Un error en esta parte no invalida el relevamiento.
- **Retención (M-D7):** sin retención automática.
- Todavía sin canales IPC ni pantalla (13.3).
- **Pruebas:** esquema (migración v6 desde una base 1.3.0 con datos, restricciones, `CHECK` contra las constantes, borrado en cascada), 2 unitarias más de la comparación (línea base y huella de los eventos) y 1 de integración (relevamientos reales de 127.0.0.1 con un servicio de administración abierto entre ambos: evento generado, línea base, estado conservado, registro de actividad).

### 13.3 (2026-12-11)

- **Canales IPC** (7 nuevos, 80 en total), con esquema cerrado: `topo:compareRuns`, `topo:listBaseline`, `topo:approveBaseline` (por identidades, por un relevamiento o todo el inventario; nota de hasta 500 caracteres), `topo:removeBaseline`, `topo:listEvents` (filtro por estado), `topo:setEventStatus` y `topo:getMonitorSummary`. Las identidades se aceptan solo con la forma `mac:…` o `ip:…`. El filtro del mapa suma `unknownOnly`.
- **Pestaña Cambios** (segunda de Topología, con la cantidad de avisos nuevos en el título): avisos con su estado y nota; comparación de dos relevamientos elegidos (por omisión, los dos últimos completos) con los avisos de comparabilidad, cada cambio con su certeza, si está en la línea base y **Aprobar** para un equipo desconocido; la lista de relevamientos de la red con **Repetir** (carga el mismo alcance y los mismos métodos en Relevamiento; la autorización se vuelve a pedir) y **Aprobar sus equipos**; y la línea base con su nota, **Aprobar todo el inventario** (con confirmación) y **Quitar**.
- **Inventario:** columnas **Línea base** (aprobado, desconocido o sin línea base) y **Cambios** (los del último relevamiento completo frente al anterior). Al terminar un relevamiento, el resultado indica cuántos avisos nuevos generó, con un enlace a la pestaña.
- **Mapa:** marca **NUEVO** en los equipos nuevos del último relevamiento y borde de otro color en los que no están en la línea base (también en el texto para lector de pantalla); filtro *Solo los equipos que no están en la línea base* (el gateway se muestra siempre).
- **Panel:** tarjeta **Cambios sin revisar** con la cantidad por red y el enlace a Topología.
- **Pruebas:** 2 unitarias (filtro y marcas del mapa; esquemas de los canales nuevos), la de integración de eventos suma el inventario, el resumen y el mapa, y la autoverificación recorre Repetir, la comparación, la línea base, el inventario y el Panel (7 verificaciones «Monitoreo»). Pantallas revisadas con capturas de una base de muestra (dos relevamientos con dobles; no es una red real).

### 13.4 (2026-12-11)

- **Reglas** (`services/topology/schedule.js`, puro): intervalo de 1 hora a 7 días (`SCHEDULE_LIMITS.maxIntervalMinutes`, nuevo) y vigencia futura de hasta 90 días en la que entre al menos una corrida; próxima corrida = ahora + intervalo, o ninguna si pasa la vigencia; en cada momento, *esperar*, *vencer*, *postergar* (otra prueba en curso), *omitir* (batería) o *correr*.
- **Verificación de red** antes de cada corrida, con la información de red y la tabla de vecinos de ese momento: alguna entrada del alcance tiene que estar en una subred de este equipo y el gateway de esa interfaz tiene que tener la MAC del gateway observado en el relevamiento de referencia. Si no hay gateway, si la tabla de vecinos no tiene su MAC o si es otra, la corrida se omite y queda en la actividad (`run-skipped`, con el motivo). Solo un alcance de 127.0.0.1 (admitido únicamente en las pruebas) se verifica sin gateway.
- **Servicio** (`main/topology.js`): `createSchedule` desde un relevamiento completo de referencia (mismo alcance y mismos métodos; la MAC del gateway sale de sus observaciones y sin ella no se puede programar), con autorización (quién, referencia, confirmación), una sola programación no vencida por red; `updateSchedule` (pausar, reanudar, intervalo; el alcance no se cambia); `deleteSchedule` (las corridas se conservan sin la programación); `runSchedules` hace como mucho una corrida por paso con `launchDiscovery`, el mismo camino que el relevamiento manual. Las corridas llevan `schedule_id` y la autorización de la programación; sus eventos de progreso, `scheduleId`.
- **Precisiones respecto de la §5.2:**
  - Una corrida que se perdió con la app cerrada se hace una sola vez al abrirla; no se recuperan todas.
  - Con otra prueba en curso, la corrida se posterga al minuto siguiente (no se pierde). Con batería, se omite esa vez.
  - *Ahorro de energía*: Electron no tiene una consulta del modo de ahorro de energía. Se cubre no corriendo con batería, que es cuando el sistema lo activa por defecto. No se detecta un ahorro de energía activado a mano con el equipo enchufado.
  - Al reanudar, la próxima corrida es ahora + intervalo. Si ya no entra en la vigencia, la programación vence.
- **Programador** (`main/monitor-scheduler.js`): revisa cada minuto, solo con la app abierta (no se instala nada en el sistema); batería con `powerMonitor.isOnBatteryPower()`. **Notificación** (`Notification` de Electron, M-D5): «V-RAPTOR detectó N cambio(s) en la red X» cuando una corrida genera avisos nuevos, y «Venció la programación de relevamientos de la red X». Nunca con direcciones ni equipos. Se desactiva en Configuración (`monitorNotifications`, activada por defecto); al hacer clic, trae la ventana al frente.
- **Interfaz:** sección *Relevamientos programados* en la pestaña Cambios (formulario con relevamiento de referencia, frecuencia, vigencia y autorización; estado, próxima corrida, MAC del gateway esperada, últimas omisiones, pausar, reanudar y eliminar con confirmación). Una corrida programada en curso se ve en Relevamiento y se puede cancelar. En Configuración, la opción *Notificaciones*.
- **Canales IPC** (4 nuevos, 84 en total): `topo:listSchedules`, `topo:createSchedule`, `topo:updateSchedule` (solo `active` o `paused`), `topo:deleteSchedule`.
- **Pruebas:** 7 unitarias (`tests/unit/topology-schedule.test.js`): vigencia, próxima corrida, decisión, verificación de red, gateway de referencia, programador con dobles y esquemas IPC. 1 de integración con un reloj falso: corrida real de 127.0.0.1 hecha por el programador, postergación, omisión por batería, pausa, reanudación, vencimiento y registro de actividad. La autoverificación crea, pausa y reanuda una programación desde la interfaz, hace una corrida con el programador real (adelantando la próxima corrida) y desactiva y activa las notificaciones. En la autoverificación las notificaciones se registran sin mostrarse. La corrida no generó cambios, así que se verificó que no hubo notificación; el texto de la notificación se prueba en las unitarias.
- **Pendiente para la aceptación (13.6):** una programación real de al menos un día en la red del usuario, con un cambio provocado (§10), y ver la notificación real del sistema.

### 13.5 (2026-12-11)

- **Seguridad** (`services/topology/security.js`; el servicio pasa los equipos con su `monitor`, la línea base y la comparación de los dos últimos relevamientos completos):
  - `unknown-in-critical-segment`: equipos no aprobados en un segmento con perfil Administración, Gestión de infraestructura o Servidores críticos, según la asignación por IP de Segmentación. Alta, *confirmado* que no está aprobado (las limitaciones dicen que no significa malicioso). Solo si la red tiene línea base. Este equipo no cuenta. Un hallazgo por segmento.
  - `gateway-mac-changed`: un cambio `mac-changed` en un equipo que era gateway en alguno de los dos relevamientos (la comparación ahora lo marca con `gateway`). Alta, *probable*: un reemplazo del router o una dirección virtual (VRRP/HSRP) también cambian la MAC. La huella incluye la IP y el par de MAC.
- **Exportaciones** (`reports/topology.js`):
  - `topo:exportComparison` (1 canal nuevo, 85 en total). Exporta la comparación de dos relevamientos (o de los dos últimos completos): CSV (Excel en español o estándar) y JSON con una fila por cambio (revisar, cambio, IP, MAC, nombre, línea base, certeza, detalle, posiblemente el mismo equipo), y en JSON también los relevamientos, la comparabilidad, el resumen, lo fuera del alcance y SNMP. PDF y Markdown como documento con esas secciones y las limitaciones. Se exporta desde la pestaña Cambios.
  - La línea base es una tabla más de `topo:exportTable` (`baseline`): identidad, IP y nombre del inventario, fecha y nota, en CSV, JSON y PDF (la especificación pedía CSV y JSON; el PDF sale del mismo mecanismo). Se exporta desde *Exportar datos* en el Plan de implementación.
  - **Anonimización:** la misma de siempre. Quita las MAC (también dentro de los textos), los nombres de los equipos, las notas (también la nota de la aprobación), el cliente y la ubicación, y cambia el nombre de la red. Las IP quedan.
  - Cada exportación queda en el registro de actividad (`cambios`, `linea-base`).
- **Pruebas:** 5 unitarias (`tests/unit/topology-monitor-export.test.js`): las dos reglas (y cuándo no aplican), la comparación en los cuatro formatos, la anonimización en todos, la línea base y los esquemas IPC. La de integración de eventos suma la exportación de la comparación (Markdown y JSON anonimizado) y de la línea base con relevamientos reales, y el análisis de Seguridad con lo del monitoreo. La autoverificación exporta la comparación desde la pestaña (Markdown) y la línea base anonimizada. Las dos reglas de Seguridad no se ven en la autoverificación ni en la integración (127.0.0.1 no tiene gateway ni segmento de gestión): se prueban con datos de prueba en las unitarias.

### 13.6 (2026-12-11)

- **Versión 1.4.0.** `npm test` (442 pruebas: 438 pasan, 4 omitidas; autoverificación 145/145), `npm run test:package` y `npm run test:installer` aprobadas. Detalle y SHA-256 del instalador en [validacion.md §9](validacion.md#9-monitoreo-de-la-red-fase-13).
- **Documentación de la versión:** README, manual, limitaciones (monitoreo), privacidad (línea base, avisos, programaciones y notificaciones), arquitectura, base de datos y registro de cambios.
- **Pendiente:**
  - la aceptación en la red del usuario (M-D8), con los pasos de validacion.md §9: una programación de al menos un día, un cambio provocado, la notificación real, la omisión por otra red y por batería, y el tamaño de la base para revisar la retención (M-D7);
  - el monitoreo en Linux.
