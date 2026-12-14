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
| `normalize(raw)` | Sí | Función **pura**: recibe `{ scalars, walks }` y devuelve la lectura interpretada, con la forma de la de 1.3.0 (`interpret` de `mibs.js`, con al menos `system`), más los campos propios del fabricante. El núcleo la convierte al modelo unificado (§5) |
| `snmp.contexts(reading)` | No | Lecturas adicionales por contexto SNMPv3. Por ejemplo, la tabla de reenvío de cada VLAN en Cisco. **Se ejecuta desde 15.3** |
| `capabilities(raw)` | No | Estado de cada capacidad. **Desde 15.3** |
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

## 7. Cómo agregar un fabricante

1. Crear `src/services/intel/adapters/<id>.js` con el objeto del contrato. No puede importar `net-snmp`, `electron`, `node:net`, `node:dgram`, `node:http(s)`, `node:tls`, `node:fs`, `node:child_process` ni nada de `persistence/`, `main/` o `platform/`. Lo verifica una prueba.
2. Agregarlo a `VENDOR_ADAPTERS` en `registry.js`.
3. Pruebas unitarias de `match()` y `normalize()` con muestras. Las muestras armadas desde documentación se marcan como **sintéticas**.
4. Anotarlo en la matriz de compatibilidad (desde 15.7) como «sin probar con equipo real» hasta que se pruebe uno.

## 8. Adaptadores incluidos

| Adaptador | Desde | Estado |
| --- | --- | --- |
| `generic-snmp`: SNMP genérico (MIB estándar) | 1.6.0 (15.1) | Es la lectura de 1.3.0. Probado con el agente de prueba local; **sin probar con equipo real** (pendiente desde 1.3.0) |
