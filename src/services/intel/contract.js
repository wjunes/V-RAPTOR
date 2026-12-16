/**
 * Contrato de los adaptadores de fabricante (fase 15, bloque 15.1; especificación §3.1).
 * Documentado en docs/adaptadores.md.
 *
 * Un adaptador es un objeto plano. NO abre conexiones, NO escribe en la base y NO conoce el
 * mapa: declara qué leer (escalares y tablas SNMP, rutas de API) y cómo interpretarlo. El
 * núcleo ejecuta las lecturas con los clientes de solo lectura, sus límites y la cancelación.
 *
 * Campos:
 * - `id` (minúsculas, dígitos y guiones), `vendor`, `name`, `version` (entero ≥ 1).
 * - `match(identity)` → `{ score, reason }` o `null`: `score` entero de 1 a 100 (el genérico
 *   usa 0 y aplica siempre). `identity` = `{ objectId, enterprise, descr }`.
 * - `snmp.scalars`: `{ nombre: OID }` adicionales a los estándar (se leen con un GET aparte).
 * - `snmp.tables`: tablas propias, con la forma de services/snmp/mibs.js (`key`, `columns`,
 *   opcionales `fallbackFor`, `skipIfData` y `mib`, el nombre de la MIB para la procedencia).
 *   Sus `key` no pueden repetir las estándar.
 * - `normalize(raw)` → datos normalizados. Función pura: recibe `{ scalars, walks }`.
 * - Opcionales: `snmp.contexts` (función), `capabilities` (función), `api` y `limits` (solo más
 *   estrictos que los globales, §3.1).
 * - `api` (desde 15.8; completo desde 15.9.1): `{ routes, defaultPort, plan, normalize }`.
 *   - `routes`: rutas solo GET, `{ method: 'GET', path, query? }`, con `query` los nombres de los
 *     parámetros de consulta permitidos. La primera es la que se lee primero (la versión).
 *   - `defaultPort`: el puerto HTTPS si la credencial no indica otro.
 *   - `plan(first)`: función pura. Recibe el cuerpo de la primera ruta y devuelve
 *     `{ version, paths }`: la versión del sistema (texto o null) y qué rutas declaradas leer después.
 *   - `normalize({ responses, version, query })`: función pura. `responses` = `{ ruta: cuerpo }` de
 *     las rutas que respondieron; `query`, los parámetros con que se consultó (p. ej. `vdom`);
 *     devuelve la lectura de API (docs/adaptadores.md §12).
 *
 * `snmp.contexts(reading)` (desde 15.5) recibe la lectura interpretada sin los contextos y
 * devuelve las lecturas por VLAN: `[{ vlan, tables: [{ key, columns }] }]`. El núcleo las hace con
 * el contexto SNMPv3 `vlan-<vlan>` o, con SNMPv2c, con la comunidad `comunidad@<vlan>`, y se las
 * pasa a `normalize` en `raw.contexts`. Lo valida `contextPlan`.
 */

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const OID = /^\d+(\.\d+)+$/;
const TABLE_KEY = /^[A-Za-z][A-Za-z0-9]{1,63}$/;
const TABLE_FIELDS = new Set(['key', 'columns', 'fallbackFor', 'skipIfData', 'mib']);
const MIB_NAME = /^[A-Za-z][A-Za-z0-9-]{1,63}$/;
/** Máximo de lecturas por contexto en un equipo (una por VLAN activa). */
export const MAX_CONTEXTS = 128;
const ADAPTER_FIELDS = new Set(['id', 'vendor', 'name', 'version', 'match', 'snmp', 'normalize', 'capabilities', 'api', 'limits']);
const SNMP_FIELDS = new Set(['scalars', 'tables', 'contexts']);
/** Límites que un adaptador puede ajustar, solo hacia valores más estrictos. */
const LIMIT_FIELDS = new Set(['pauseMs', 'maxRepetitions', 'maxValues']);
const HTTP_METHODS = new Set(['GET']);
const ROUTE_FIELDS = new Set(['method', 'path', 'query', 'blocks']);
/** Bloques de la lectura de API que una ruta puede dar (`blocks`, desde 15.9.3.1): para el perfil de capacidades. */
export const API_BLOCKS = Object.freeze(['system', 'interfaces', 'neighbors', 'routes', 'arp', 'fdb', 'vlans', 'zones', 'policies', 'ssids']);
const API_FIELDS = new Set(['routes', 'defaultPort', 'plan', 'normalize']);
const QUERY_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Verifica que un adaptador cumpla el contrato.
 * @param {object} a
 * @param {{ reservedTableKeys?: Iterable<string>, reservedScalarOids?: Iterable<string>, generic?: boolean }} [o]
 *   claves de tabla y OID que ya usa el núcleo (las estándar); `generic` para el adaptador base.
 * @returns {string[]} problemas encontrados (vacío si cumple)
 */
export function checkAdapter(a, { reservedTableKeys = [], reservedScalarOids = [], generic = false } = {}) {
  const errors = [];
  if (!isPlainObject(a)) return ['el adaptador no es un objeto'];
  for (const k of Object.keys(a)) if (!ADAPTER_FIELDS.has(k)) errors.push(`campo desconocido «${k}»`);
  if (typeof a.id !== 'string' || !ID.test(a.id)) errors.push('id inválido (minúsculas, dígitos y guiones)');
  for (const k of ['vendor', 'name']) if (typeof a[k] !== 'string' || !a[k].trim() || a[k].length > 80) errors.push(`${k} inválido`);
  if (!Number.isInteger(a.version) || a.version < 1) errors.push('version debe ser un entero ≥ 1');
  if (typeof a.match !== 'function') errors.push('falta match()');
  if (typeof a.normalize !== 'function') errors.push('falta normalize()');
  if (a.capabilities !== undefined && typeof a.capabilities !== 'function') errors.push('capabilities debe ser una función');

  // SNMP: escalares y tablas.
  const reservedKeys = new Set(reservedTableKeys);
  const reservedOids = new Set(reservedScalarOids);
  if (!isPlainObject(a.snmp)) errors.push('falta snmp');
  else {
    for (const k of Object.keys(a.snmp)) if (!SNMP_FIELDS.has(k)) errors.push(`snmp: campo desconocido «${k}»`);
    if (!isPlainObject(a.snmp.scalars)) errors.push('snmp.scalars debe ser un objeto');
    else {
      for (const [name, oid] of Object.entries(a.snmp.scalars)) {
        if (typeof oid !== 'string' || !OID.test(oid)) errors.push(`snmp.scalars.${name}: OID inválido`);
        else if (!generic && reservedOids.has(oid)) errors.push(`snmp.scalars.${name}: el OID ya lo lee el núcleo`);
      }
    }
    if (!Array.isArray(a.snmp.tables)) errors.push('snmp.tables debe ser una lista');
    else {
      const keys = new Set();
      for (const t of a.snmp.tables) {
        if (!isPlainObject(t) || typeof t.key !== 'string' || !TABLE_KEY.test(t.key)) {
          errors.push('snmp.tables: tabla sin key válida');
          continue;
        }
        for (const k of Object.keys(t)) if (!TABLE_FIELDS.has(k)) errors.push(`tabla ${t.key}: campo desconocido «${k}»`);
        if (keys.has(t.key)) errors.push(`tabla ${t.key}: repetida`);
        if (!generic && reservedKeys.has(t.key)) errors.push(`tabla ${t.key}: la clave ya la usa el núcleo`);
        keys.add(t.key);
        if (t.mib !== undefined && (typeof t.mib !== 'string' || !MIB_NAME.test(t.mib))) errors.push(`tabla ${t.key}: mib inválida`);
        if (!isPlainObject(t.columns) || Object.keys(t.columns).length === 0) errors.push(`tabla ${t.key}: sin columnas`);
        else for (const [c, oid] of Object.entries(t.columns)) if (typeof oid !== 'string' || !OID.test(oid)) errors.push(`tabla ${t.key}.${c}: OID inválido`);
        for (const ref of ['fallbackFor', 'skipIfData']) {
          if (t[ref] !== undefined && !(keys.has(t[ref]) || reservedKeys.has(t[ref]))) errors.push(`tabla ${t.key}: ${ref} apunta a una tabla anterior inexistente`);
        }
      }
    }
    if (a.snmp.contexts !== undefined && typeof a.snmp.contexts !== 'function') errors.push('snmp.contexts debe ser una función');
  }

  // Límites: solo campos conocidos y números positivos (el núcleo toma el mínimo con los globales).
  if (a.limits !== undefined) {
    if (!isPlainObject(a.limits)) errors.push('limits debe ser un objeto');
    else for (const [k, v] of Object.entries(a.limits)) {
      if (!LIMIT_FIELDS.has(k)) errors.push(`limits.${k}: no se puede ajustar`);
      else if (!Number.isInteger(v) || v < (k === 'pauseMs' ? 0 : 1)) errors.push(`limits.${k}: valor inválido`);
    }
  }

  // API (desde 15.8): solo GET a rutas relativas fijas; desde 15.9.1, con puerto, plan y normalize.
  if (a.api !== undefined) {
    if (!isPlainObject(a.api) || !Array.isArray(a.api.routes) || a.api.routes.length === 0) errors.push('api.routes debe ser una lista con al menos una ruta');
    else {
      for (const k of Object.keys(a.api)) if (!API_FIELDS.has(k)) errors.push(`api: campo desconocido «${k}»`);
      if (!Number.isInteger(a.api.defaultPort) || a.api.defaultPort < 1 || a.api.defaultPort > 65535) errors.push('api.defaultPort debe ser un puerto');
      if (typeof a.api.plan !== 'function') errors.push('falta api.plan()');
      if (typeof a.api.normalize !== 'function') errors.push('falta api.normalize()');
      const paths = a.api.routes.map((r) => r?.path);
      if (new Set(paths).size !== paths.length) errors.push('api: ruta repetida');
    }
    if (isPlainObject(a.api) && Array.isArray(a.api.routes)) for (const r of a.api.routes) {
      if (!isPlainObject(r) || typeof r.path !== 'string' || !r.path.startsWith('/') || /[\s?#]|\.\./.test(r.path) || Object.keys(r).some((k) => !ROUTE_FIELDS.has(k))) errors.push('api: ruta inválida');
      else if (r.query !== undefined && (!Array.isArray(r.query) || !r.query.every((q) => typeof q === 'string' && QUERY_NAME.test(q)))) errors.push(`api ${r.path}: parámetros de consulta inválidos`);
      else if (r.blocks !== undefined && (!Array.isArray(r.blocks) || !r.blocks.every((b) => API_BLOCKS.includes(b)))) errors.push(`api ${r.path}: bloques inválidos`);
      else if (!HTTP_METHODS.has(r.method)) errors.push(`api ${r.path}: método ${String(r.method)} no permitido (solo GET)`);
    }
  }
  return errors;
}

/**
 * Valida el resultado de `api.plan()`: la versión (texto de hasta 80 caracteres o null) y las rutas
 * a leer después de la primera, solo entre las declaradas, sin repetir y sin la primera.
 * Lo inválido se descarta.
 */
export function apiPlan(adapter, result) {
  const declared = adapter.api.routes.map((r) => r.path);
  const first = declared[0];
  const version = typeof result?.version === 'string' && result.version.trim() ? result.version.trim().slice(0, 80) : null;
  const paths = [];
  for (const p of Array.isArray(result?.paths) ? result.paths : []) {
    if (typeof p === 'string' && p !== first && declared.includes(p) && !paths.includes(p)) paths.push(p);
  }
  return { version, paths };
}

/** Normaliza el resultado de match(): `{ score, reason }` válido o null. */
export function matchResult(m) {
  if (!m || !Number.isInteger(m.score) || m.score < 1 || m.score > 100) return null;
  return { score: m.score, reason: typeof m.reason === 'string' ? m.reason.slice(0, 200) : '' };
}

/**
 * Valida el resultado de `snmp.contexts()`: lista de `{ vlan, tables }`, con VLAN de 1 a 4094 sin
 * repetir y tablas con `key` y columnas de OID válidos. Lo inválido se descarta; como máximo
 * MAX_CONTEXTS. Devuelve `{ plan, dropped }` (`dropped`: cuántas se descartaron por el máximo).
 */
export function contextPlan(list) {
  if (!Array.isArray(list)) return { plan: [], dropped: 0 };
  const seen = new Set();
  const plan = [];
  for (const c of list) {
    if (!isPlainObject(c) || !Number.isInteger(c.vlan) || c.vlan < 1 || c.vlan > 4094 || seen.has(c.vlan) || !Array.isArray(c.tables)) continue;
    const tables = c.tables.filter((t) => isPlainObject(t) && typeof t.key === 'string' && TABLE_KEY.test(t.key) && isPlainObject(t.columns)
      && Object.keys(t.columns).length > 0 && Object.values(t.columns).every((oid) => typeof oid === 'string' && OID.test(oid)));
    if (tables.length === 0) continue;
    seen.add(c.vlan);
    plan.push({ vlan: c.vlan, tables: tables.map((t) => ({ key: t.key, columns: { ...t.columns } })) });
  }
  return { plan: plan.slice(0, MAX_CONTEXTS), dropped: Math.max(0, plan.length - MAX_CONTEXTS) };
}
