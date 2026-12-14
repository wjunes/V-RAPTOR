/**
 * Lectura de un equipo por SNMP (fase 12, bloque 11.3; especificación §4).
 *
 * Usa un cliente de services/snmp/client.js, ya creado con sus límites (ritmo, valores,
 * cancelación). Primero un GET de los escalares; si el equipo no responde o rechaza la
 * credencial, no se sigue. Después recorre cada columna de las tablas de mibs.js:
 * - una tabla vacía o inexistente queda "no disponible" (no es un error);
 * - un error en una tabla se registra y se sigue con la siguiente, salvo que sea de
 *   credencial, o que el equipo deje de responder (dos tiempos agotados seguidos);
 * - al alcanzar el límite de valores, la lectura de ese equipo termina como parcial.
 * La cancelación se propaga (E_CANCELLED).
 *
 * Desde la fase 15 (bloque 15.1) la lectura pasa por un adaptador (services/intel): con los
 * escalares se identifica el equipo y el registro elige el adaptador; se leen las tablas
 * estándar más las del adaptador, y el adaptador interpreta todo. Si el adaptador falla al
 * interpretar, se usa el genérico (MIB estándar) y se informa en `adapter.fallback`.
 *
 * Desde 15.3 la lectura guarda además `scalarExceptions`: los escalares que el equipo respondió
 * como inexistentes (`noSuchObject`, `noSuchInstance`), por nombre. El perfil de capacidades los
 * usa para distinguir «no soportada» de «desconocida».
 *
 * Desde 15.4 las rutas se leen al final, después de las tablas del adaptador. Si el equipo informa
 * más rutas que `MAX_ROUTES` (mibs.js), la tabla no se lee: queda `skipped` con el motivo
 * `too-large` y la cantidad informada (§6.4).
 *
 * Desde 15.5, si el adaptador declara `snmp.contexts`, después de sus tablas se hacen las lecturas
 * por VLAN (contexto SNMPv3 `vlan-<id>` o comunidad v2c `comunidad@<id>`), con el mismo ritmo y el
 * mismo límite de valores. El resultado queda en `tables.vlanContexts` y lo leído se le pasa a
 * `normalize` en `raw.contexts` (`[{ vlan, walks }]`).
 */
import { ErrorCode } from '../../core/errors.js';
import { adapterLabel, createRegistry } from '../intel/registry.js';
import { contextPlan } from '../intel/contract.js';
import { Reason, isException } from './client.js';
import { SCALARS, TABLES, interpret } from './mibs.js';

let defaultRegistry = null;
const registryOrDefault = (r) => r ?? (defaultRegistry ??= createRegistry());

/** Estado de cada tabla: ok, unavailable (vacía o inexistente), truncated, error, skipped. */
export const TABLE_STATUS = Object.freeze(['ok', 'unavailable', 'truncated', 'error', 'skipped']);

const MAX_CONSECUTIVE_TIMEOUTS = 2;

/**
 * @param {ReturnType<import('./client.js').createClient>} client
 * @param {{ progress?: (p: { step: string, values: number }) => void, now?: () => number,
 *   registry?: ReturnType<typeof createRegistry> }} [o]
 * @returns {Promise<{ status: 'ok'|'partial'|'failed', reason: string|null, error: object|null,
 *   tables: Record<string, { status: string, values: number, reason?: string }>, data: object|null,
 *   adapter: object|null, requests: number, values: number, truncated: boolean, durationMs: number }>}
 */
export async function collectDevice(client, { progress = () => {}, now = () => performance.now(), registry } = {}) {
  const t0 = now();
  const tables = {};
  let adapter = null;
  const finish = (status, reason, error, data) => ({
    status,
    reason,
    error,
    tables,
    data,
    adapter,
    ...client.stats(),
    truncated: Object.values(tables).some((t) => t.status === 'truncated'),
    durationMs: Math.round(now() - t0),
  });

  // 1. Escalares en un solo GET: identifica el equipo y comprueba la credencial.
  progress({ step: 'system', values: client.stats().values });
  let scalars;
  try {
    scalars = await client.get(Object.values(SCALARS));
  } catch (err) {
    if (err.code === ErrorCode.CANCELLED && err.reason === Reason.ABORTED) throw err;
    return finish('failed', err.reason ?? 'protocol', { code: err.code, message: err.message, detail: err.detail ?? null }, null);
  }

  // 2. Adaptador según la identidad del equipo; sus escalares propios, en un GET aparte.
  const reg = registryOrDefault(registry);
  const identity = interpret({ scalars, walks: {} }).system;
  const chosen = reg.select({ objectId: identity.objectId, enterprise: identity.enterprise, descr: identity.descr });
  let selected = chosen.adapter;
  const extraOids = Object.values(selected.snmp.scalars);
  if (extraOids.length) {
    progress({ step: 'adapterScalars', values: client.stats().values });
    try {
      const extra = await client.get(extraOids);
      scalars = [...scalars, ...extra];
      tables.adapterScalars = { status: extra.some((v) => !/^(noSuchObject|noSuchInstance|endOfMibView)$/.test(v.type)) ? 'ok' : 'unavailable', values: extra.length };
    } catch (err) {
      if (err.code === ErrorCode.CANCELLED && err.reason === Reason.ABORTED) throw err;
      tables.adapterScalars = { status: 'error', values: 0, reason: err.reason ?? 'protocol' };
    }
  }

  // 3. Tablas, una columna a la vez: las estándar, las del adaptador, las lecturas por contexto de
  // VLAN del adaptador y, al final, las marcadas `last` (rutas), para que una tabla grande no deje
  // sin leer a las demás.
  const walks = {};
  const contexts = [];
  let timeouts = 0;
  let stop = null;
  const scalarValue = (name) => {
    const v = scalars.find((x) => x.oid === SCALARS[name]);
    return v && (v.type === 'gauge' || v.type === 'integer') && Number.isInteger(v.value) ? v.value : null;
  };
  /**
   * Lee las columnas de una tabla y guarda lo leído en `into`. En un contexto (`opts`), un rechazo
   * de la credencial no detiene la lectura del equipo: es un permiso que falta solo en ese contexto.
   */
  async function readColumns(table, into, opts) {
    let count = 0;
    let status = 'ok';
    let reason;
    for (const oid of Object.values(table.columns)) {
      try {
        const r = await client.walk(oid, opts);
        into[oid] = r;
        count += r.values.length;
        timeouts = 0;
        if (r.truncated) {
          status = 'truncated';
          stop = 'limit';
          break;
        }
      } catch (err) {
        if (err.code === ErrorCode.CANCELLED && err.reason === Reason.ABORTED) throw err;
        status = 'error';
        reason = err.reason ?? 'protocol';
        if (err.reason === Reason.TIMEOUT) timeouts++;
        if (err.reason === Reason.AUTH && !opts) stop = 'auth';
        else if (timeouts >= MAX_CONSECUTIVE_TIMEOUTS) stop = 'unresponsive';
        break;
      }
    }
    if (status === 'ok' && count === 0) status = 'unavailable';
    return { status, values: count, ...(reason ? { reason } : {}) };
  }

  async function readTable(table) {
    if (stop) {
      tables[table.key] = { status: 'skipped', values: 0, reason: stop };
      return;
    }
    // El respaldo no se lee si la tabla principal tuvo datos, ni si se salteó por grande.
    const main = table.fallbackFor ? tables[table.fallbackFor] : null;
    if (main && (main.status === 'ok' || main.reason === 'too-large')) {
      tables[table.key] = { status: 'skipped', values: 0, reason: 'not-needed' };
      return;
    }
    const rowCount = table.rowCountScalar ? scalarValue(table.rowCountScalar) : null;
    if (rowCount !== null && rowCount > table.maxRows) {
      tables[table.key] = { status: 'skipped', values: 0, reason: 'too-large', rows: rowCount };
      return;
    }
    if (table.skipIfData && tables[table.skipIfData]?.status === 'ok') {
      tables[table.key] = { status: 'skipped', values: 0, reason: 'not-needed' };
      return;
    }
    progress({ step: table.key, values: client.stats().values });
    tables[table.key] = { ...(await readColumns(table, walks)), ...(table.mib ? { mib: table.mib } : {}) };
  }

  /**
   * Lecturas por contexto de VLAN (15.5): el adaptador dice qué leer en cada VLAN a partir de la
   * lectura ya interpretada. Con SNMPv3 se usa el contexto `vlan-<id>`; con v2c, la comunidad
   * `comunidad@<id>`. Se detiene ante un rechazo de la credencial (los demás contextos fallarían
   * igual) o después de tres contextos seguidos con error.
   */
  async function readContexts() {
    if (typeof selected.snmp.contexts !== 'function') return;
    let planned;
    try {
      planned = contextPlan(selected.snmp.contexts(selected.normalize({ scalars, walks })));
    } catch {
      tables.vlanContexts = { status: 'error', values: 0, reason: 'contexts-failed' };
      return;
    }
    if (planned.plan.length === 0) return;
    const summary = { contexts: planned.plan.length, read: 0, failed: 0, ...(planned.dropped ? { dropped: planned.dropped } : {}) };
    if (stop) {
      tables.vlanContexts = { status: 'skipped', values: 0, reason: stop, ...summary };
      return;
    }
    let values = 0;
    let lastReason = null;
    let failedInRow = 0;
    let truncated = false;
    for (const c of planned.plan) {
      if (stop || lastReason === Reason.AUTH || failedInRow >= 3) break;
      progress({ step: 'vlanContexts', values: client.stats().values });
      const opts = client.version === '3' ? { context: `vlan-${c.vlan}` } : { communityIndex: c.vlan };
      const w = {};
      let error = null;
      for (const t of c.tables) {
        const r = await readColumns(t, w, opts);
        values += r.values;
        if (r.status === 'truncated') truncated = true;
        if (r.status === 'error') error = r.reason;
        if (error || stop) break;
      }
      contexts.push({ vlan: c.vlan, walks: w });
      if (error) {
        summary.failed++;
        failedInRow++;
        lastReason = error;
      } else {
        summary.read++;
        failedInRow = 0;
      }
    }
    let status;
    if (summary.read === 0 && summary.failed === 0) status = 'skipped';
    else if (values > 0) status = truncated ? 'truncated' : 'ok';
    else if (summary.read > 0) status = 'unavailable';
    else status = 'error';
    const reason = status === 'skipped' ? stop : summary.failed ? lastReason : null;
    tables.vlanContexts = { status, values, ...(reason ? { reason } : {}), ...summary, mib: 'BRIDGE-MIB' };
  }

  for (const table of [...TABLES.filter((t) => !t.last), ...selected.snmp.tables]) await readTable(table);
  await readContexts();
  for (const table of TABLES.filter((t) => t.last)) await readTable(table);

  // 4. Interpretación por el adaptador; si falla, la genérica (los datos estándar se leyeron igual).
  let data;
  let fallback = null;
  try {
    data = selected === reg.generic ? interpret({ scalars, walks }) : selected.normalize({ scalars, walks, contexts });
    if (!data || typeof data !== 'object' || !data.system) throw new Error('resultado sin la forma esperada');
  } catch {
    fallback = { from: selected.id, reason: 'normalize-failed' };
    selected = reg.generic;
    data = interpret({ scalars, walks });
  }
  const names = new Map([...Object.entries(SCALARS), ...Object.entries(chosen.adapter.snmp.scalars)].map(([n, oid]) => [oid, n]));
  data = { ...data, scalarExceptions: Object.fromEntries(scalars.filter(isException).map((v) => [names.get(v.oid) ?? v.oid, v.type])) };
  adapter = adapterLabel(selected, fallback ? { fallback } : { score: chosen.score, reason: chosen.reason });
  const problems = Object.values(tables).some((t) => t.status === 'error' || t.status === 'truncated');
  return finish(problems ? 'partial' : 'ok', stop ?? (problems ? 'table-error' : null), null, data);
}
