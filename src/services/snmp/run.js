/**
 * Corrida SNMP (fase 12, bloque 11.3; especificación §4 y §8): validación de destinos y
 * lectura de cada equipo, de a uno. Sin Electron ni base de datos: el cliente se inyecta.
 * main/topology.js agrega la autorización, el registro y el guardado.
 */
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { canonicalIp, isPrivateScope, parseCidr } from '../../core/cidr.js';
import { classifyIp } from '../../core/net-address.js';
import { LIMITS as CLIENT_LIMITS } from './client.js';
import { collectDevice } from './collect.js';

/** Límites por defecto (§4). Un equipo a la vez; la corrida entera, 10 minutos. */
export const SNMP_LIMITS = Object.freeze({
  maxTargets: 32,
  timeoutMs: CLIENT_LIMITS.timeoutMs.default,
  retries: CLIENT_LIMITS.retries.default,
  pauseMs: CLIENT_LIMITS.pauseMs.default,
  maxRepetitions: CLIENT_LIMITS.maxRepetitions.default,
  maxValues: CLIENT_LIMITS.maxValues.default,
  runTimeoutMs: 10 * 60 * 1000,
});

/**
 * Destinos: IP literal privada (o de enlace local), sin repetir, como máximo 32 (S-D6).
 * `allowLoopback` solo en la autoverificación.
 * @returns {{ ok: true, targets: Array<{ ip: string, credentialId: number|null }> } | { ok: false, errors: string[] }}
 */
export function validateSnmpTargets(targets, { allowLoopback = false, maxTargets = SNMP_LIMITS.maxTargets } = {}) {
  const errors = [];
  if (!Array.isArray(targets) || targets.length === 0) return { ok: false, errors: ['Indique al menos un equipo para consultar.'] };
  if (targets.length > maxTargets) return { ok: false, errors: [`Como máximo ${maxTargets} equipos por consulta.`] };
  const seen = new Set();
  const out = [];
  for (const t of targets) {
    const ip = canonicalIp(t.ip);
    if (!ip) {
      errors.push(`«${String(t.ip).slice(0, 45)}» no es una dirección IP.`);
      continue;
    }
    const block = parseCidr(`${ip}/${ip.includes(':') ? 128 : 32}`);
    const loopback = classifyIp(ip).kind === 'loopback';
    if (!(block && isPrivateScope(block)) && !(allowLoopback && loopback)) {
      errors.push(`${ip} no es una dirección privada: SNMP solo se consulta en redes privadas autorizadas.`);
      continue;
    }
    if (seen.has(ip)) {
      errors.push(`${ip} está repetida.`);
      continue;
    }
    seen.add(ip);
    out.push({ ip, credentialId: t.credentialId ?? null });
  }
  return errors.length ? { ok: false, errors } : { ok: true, targets: out };
}

/**
 * Lee los equipos de a uno.
 * @param {object} o
 * @param {Array<{ ip: string, credential: object }>} o.targets  credencial ya resuelta (con secretos)
 * @param {(opts: object) => object} o.createClient
 * @param {AbortSignal} o.signal
 * @param {object} [o.limits]
 * @param {number} [o.port]  161; otro solo en pruebas
 * @param {(p: object) => void} [o.progress]
 * @param {object} [o.registry]  registro de adaptadores (services/intel/registry.js); por defecto, el de la app
 * @returns {Promise<{ results: Array<object>, cancelled: boolean }>}  un resultado por destino;
 *   los que no se llegaron a leer por cancelación quedan con status 'cancelled'.
 */
export async function runSnmp({ targets, createClient, signal, limits = SNMP_LIMITS, port = 161, progress = () => {}, registry }) {
  const results = [];
  let cancelled = false;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (cancelled || signal.aborted) {
      cancelled = true;
      results.push({ ip: t.ip, status: 'cancelled', reason: 'aborted', error: null, tables: {}, data: null, adapter: null, requests: 0, values: 0, truncated: false, durationMs: 0 });
      continue;
    }
    progress({ index: i, total: targets.length, ip: t.ip, step: 'start', values: 0 });
    let client = null;
    try {
      client = createClient({
        target: t.ip,
        port,
        credential: t.credential,
        signal,
        timeoutMs: limits.timeoutMs,
        retries: limits.retries,
        pauseMs: limits.pauseMs,
        maxRepetitions: limits.maxRepetitions,
        maxValues: limits.maxValues,
      });
      const r = await collectDevice(client, { registry, progress: (p) => progress({ index: i, total: targets.length, ip: t.ip, ...p }) });
      results.push({ ip: t.ip, ...r });
    } catch (err) {
      if (err instanceof VRaptorError && err.code === ErrorCode.CANCELLED) {
        cancelled = true;
        results.push({ ip: t.ip, status: 'cancelled', reason: 'aborted', error: null, tables: {}, data: null, adapter: null, ...(client ? client.stats() : { requests: 0, values: 0 }), truncated: false, durationMs: 0 });
      } else {
        const e = err instanceof VRaptorError ? { code: err.code, message: err.message, detail: err.detail ?? null } : { code: ErrorCode.INTERNAL, message: 'Error interno al consultar el equipo.', detail: null };
        results.push({ ip: t.ip, status: 'failed', reason: err?.reason ?? 'internal', error: e, tables: {}, data: null, adapter: null, requests: 0, values: 0, truncated: false, durationMs: 0 });
      }
    } finally {
      client?.close();
    }
  }
  return { results, cancelled };
}

/** Estado de la corrida a partir de los resultados por destino. */
export function runStatus(results, { aborted = false, timedOut = false } = {}) {
  if (timedOut) return 'timeout';
  if (aborted) return 'cancelled';
  if (results.every((r) => r.status === 'ok')) return 'completed';
  if (results.every((r) => r.status === 'failed')) return 'failed';
  return 'partial';
}
