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
 */
import { ErrorCode } from '../../core/errors.js';
import { Reason } from './client.js';
import { SCALARS, TABLES, interpret } from './mibs.js';

/** Estado de cada tabla: ok, unavailable (vacía o inexistente), truncated, error, skipped. */
export const TABLE_STATUS = Object.freeze(['ok', 'unavailable', 'truncated', 'error', 'skipped']);

const MAX_CONSECUTIVE_TIMEOUTS = 2;

/**
 * @param {ReturnType<import('./client.js').createClient>} client
 * @param {{ progress?: (p: { step: string, values: number }) => void, now?: () => number }} [o]
 * @returns {Promise<{ status: 'ok'|'partial'|'failed', reason: string|null, error: object|null,
 *   tables: Record<string, { status: string, values: number, reason?: string }>, data: object|null,
 *   requests: number, values: number, truncated: boolean, durationMs: number }>}
 */
export async function collectDevice(client, { progress = () => {}, now = () => performance.now() } = {}) {
  const t0 = now();
  const tables = {};
  const finish = (status, reason, error, data) => ({
    status,
    reason,
    error,
    tables,
    data,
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

  // 2. Tablas, una columna a la vez.
  const walks = {};
  let timeouts = 0;
  let stop = null;
  for (const table of TABLES) {
    if (stop) {
      tables[table.key] = { status: 'skipped', values: 0, reason: stop };
      continue;
    }
    if (table.fallbackFor && tables[table.fallbackFor]?.status === 'ok') {
      tables[table.key] = { status: 'skipped', values: 0, reason: 'not-needed' };
      continue;
    }
    if (table.skipIfData && tables[table.skipIfData]?.status === 'ok') {
      tables[table.key] = { status: 'skipped', values: 0, reason: 'not-needed' };
      continue;
    }
    progress({ step: table.key, values: client.stats().values });
    let count = 0;
    let status = 'ok';
    let reason;
    for (const oid of Object.values(table.columns)) {
      try {
        const r = await client.walk(oid);
        walks[oid] = r;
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
        if (err.reason === Reason.AUTH) stop = 'auth';
        else if (timeouts >= MAX_CONSECUTIVE_TIMEOUTS) stop = 'unresponsive';
        break;
      }
    }
    if (status === 'ok' && count === 0) status = 'unavailable';
    tables[table.key] = { status, values: count, ...(reason ? { reason } : {}) };
  }

  const data = interpret({ scalars, walks });
  const problems = Object.values(tables).some((t) => t.status === 'error' || t.status === 'truncated');
  return finish(problems ? 'partial' : 'ok', stop ?? (problems ? 'table-error' : null), null, data);
}
