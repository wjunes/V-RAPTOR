/**
 * Consulta por API de los equipos (fase 15, bloque 15.9.1; §17 de la especificación, «15.9: plan y
 * decisiones»). Validación de destinos y lectura de cada equipo, de a uno. Sin Electron ni base de
 * datos: el cliente se inyecta. main/topology.js agrega la autorización, el registro y el guardado.
 *
 * Por equipo:
 * 1. Lee la primera ruta del adaptador (la versión). Si falla, el equipo queda `failed`.
 * 2. `api.plan(primera respuesta)` dice qué otras rutas leer. Las declaradas que no entran en el plan
 *    quedan `unsupported-version` («No soportada en esta versión»), sin consultarlas.
 * 3. Lee las demás de a una (el cliente pone la pausa). Una ruta con error no frena a las demás,
 *    salvo los motivos que fallarían igual en todas (credencial rechazada, TLS, sin conexión).
 * 4. `api.normalize` interpreta lo recibido. Los cuerpos crudos no salen de esta función.
 */
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { canonicalIp, isPrivateScope, parseCidr } from '../../core/cidr.js';
import { classifyIp } from '../../core/net-address.js';
import { apiPlan } from '../intel/contract.js';
import { adapterLabel } from '../intel/registry.js';
import { ApiReason } from './client.js';

/** Límites de la corrida (como SNMP): hasta 32 equipos, de a uno; la corrida entera, 10 minutos. */
export const API_RUN_LIMITS = Object.freeze({
  maxTargets: 32,
  runTimeoutMs: 10 * 60 * 1000,
});

/** Motivos que cortan la lectura del equipo: fallarían igual en las demás rutas. */
const FATAL = new Set([ApiReason.UNAUTHORIZED, ApiReason.NOT_PINNED, ApiReason.PIN_MISMATCH, ApiReason.EXPIRED, ApiReason.TLS, ApiReason.CONNECTION, ApiReason.CLOSED]);

/** Estados de una ruta en la lectura de un equipo. */
export const API_ROUTE_STATUS = Object.freeze(['ok', 'error', 'unrecognized', 'unsupported-version', 'not-read']);

/**
 * Destinos: IP literal privada (o de enlace local), sin repetir, cada una con una credencial de API
 * guardada; como máximo 32. `allowLoopback` solo en la autoverificación y las pruebas.
 * @returns {{ ok: true, targets: Array<{ ip: string, credentialId: number }> } | { ok: false, errors: string[] }}
 */
export function validateApiTargets(targets, { allowLoopback = false, maxTargets = API_RUN_LIMITS.maxTargets } = {}) {
  const errors = [];
  if (!Array.isArray(targets) || targets.length === 0) return { ok: false, errors: ['Indique al menos un equipo para consultar.'] };
  if (targets.length > maxTargets) return { ok: false, errors: [`Como máximo ${maxTargets} equipos por consulta.`] };
  const seen = new Set();
  const out = [];
  for (const t of targets) {
    const ip = canonicalIp(t?.ip);
    if (!ip) {
      errors.push(`«${String(t?.ip).slice(0, 45)}» no es una dirección IP.`);
      continue;
    }
    const block = parseCidr(`${ip}/${ip.includes(':') ? 128 : 32}`);
    const loopback = classifyIp(ip).kind === 'loopback';
    if (!(block && isPrivateScope(block)) && !(allowLoopback && loopback)) {
      errors.push(`${ip} no es una dirección privada: la API solo se consulta en redes privadas autorizadas.`);
      continue;
    }
    if (!Number.isInteger(t.credentialId) || t.credentialId < 1) {
      errors.push(`Elija una credencial de API para ${ip}.`);
      continue;
    }
    if (seen.has(ip)) {
      errors.push(`${ip} está repetida.`);
      continue;
    }
    seen.add(ip);
    out.push({ ip, credentialId: t.credentialId });
  }
  return errors.length ? { ok: false, errors } : { ok: true, targets: out };
}

/** Estado de una ruta que falló: el motivo estable del cliente y, si lo hay, el código HTTP. */
function failedRoute(err) {
  const reason = typeof err?.reason === 'string' ? err.reason : 'internal';
  const m = reason === ApiReason.HTTP_STATUS ? /:\s*(\d{3})$/.exec(String(err?.detail ?? '')) : null;
  return { status: 'error', reason, ...(m ? { httpStatus: Number(m[1]) } : {}) };
}

const isCancel = (err) => err instanceof VRaptorError && err.code === ErrorCode.CANCELLED && err.reason !== ApiReason.CLOSED;

/**
 * Lee un equipo con su cliente.
 * @param {object} o
 * @param {object} o.adapter   adaptador con `api` (contrato)
 * @param {{ get: Function, stats: Function }} o.client
 * @param {Record<string, string>} [o.query]  valores de los parámetros que declaran las rutas (p. ej. `vdom`)
 * @param {AbortSignal} [o.signal]
 * @param {(p: object) => void} [o.progress]
 * @returns {Promise<{ status: 'ok'|'partial'|'failed', reason: string|null, version: string|null,
 *   routeStatus: Record<string, object>, data: object|null, normalizeFailed: boolean }>}
 *   `routeStatus`: el estado de cada ruta declarada (API_ROUTE_STATUS). No se llama `routes` para no
 *   confundirse con la tabla de rutas de la lectura.
 *   Lanza el error de cancelación si se cancela.
 */
export async function collectApiDevice({ adapter, client, query = {}, signal, progress = () => {} }) {
  const declared = adapter.api.routes;
  const queryFor = (path) => {
    const names = declared.find((r) => r.path === path)?.query ?? [];
    const q = {};
    for (const n of names) if (typeof query[n] === 'string' && query[n]) q[n] = query[n];
    return Object.keys(q).length ? q : undefined;
  };
  const routes = {};
  const responses = {};
  let done = 0;
  const read = async (path, total) => {
    progress({ step: 'route', path, done, total });
    try {
      const r = await client.get(path, { query: queryFor(path), signal });
      responses[path] = r.data;
      routes[path] = { status: 'ok', bytes: r.bytes };
    } catch (err) {
      if (isCancel(err)) throw err;
      routes[path] = failedRoute(err);
    }
    done += 1;
    return routes[path];
  };

  const firstPath = declared[0].path;
  const first = await read(firstPath, declared.length);
  if (first.status !== 'ok') {
    for (const r of declared.slice(1)) routes[r.path] = { status: 'not-read', reason: first.reason };
    return { status: 'failed', reason: first.reason, version: null, routeStatus: routes, data: null, normalizeFailed: false };
  }

  let plan;
  try {
    plan = apiPlan(adapter, adapter.api.plan(responses[firstPath]));
  } catch {
    // Sin plan se leen todas: es lo mismo que no tener tabla por versión.
    plan = { version: null, paths: declared.slice(1).map((r) => r.path) };
  }
  for (const r of declared.slice(1)) if (!plan.paths.includes(r.path)) routes[r.path] = { status: 'unsupported-version' };

  let stopped = null;
  for (const path of plan.paths) {
    if (stopped) {
      routes[path] = { status: 'not-read', reason: stopped };
      continue;
    }
    const r = await read(path, plan.paths.length + 1);
    if (r.status === 'error' && FATAL.has(r.reason)) stopped = r.reason;
  }

  let data = null;
  let normalizeFailed = false;
  try {
    const out = adapter.api.normalize({ responses, version: plan.version, query: { ...query } });
    if (out && typeof out === 'object' && out.system && typeof out.system === 'object') data = out;
    else normalizeFailed = true;
  } catch {
    normalizeFailed = true;
  }
  // Una ruta que respondió pero con una forma que el adaptador no reconoce no aporta datos.
  for (const n of data?.notes ?? []) {
    if (n?.reason === 'unrecognized' && routes[n.path]?.status === 'ok') routes[n.path] = { ...routes[n.path], status: 'unrecognized' };
  }

  const planned = [firstPath, ...plan.paths];
  const allOk = planned.every((p) => routes[p].status === 'ok');
  // La primera ruta respondió: el equipo queda leído, entero o en parte.
  const status = data && allOk ? 'ok' : 'partial';
  const reason = stopped ?? (normalizeFailed ? 'normalize-failed' : allOk ? null : 'some-routes-failed');
  return { status, reason, version: plan.version, routeStatus: routes, data, normalizeFailed };
}

/**
 * Lee los equipos de a uno.
 * @param {object} o
 * @param {Array<{ ip: string, port: number, adapter: object, auth: object, pin: string|null, query?: object }>} o.targets
 *   credencial ya resuelta (con el secreto, solo en memoria)
 * @param {(opts: object) => object} o.createClient  `createApiClient` de services/api/client.js
 * @param {AbortSignal} o.signal
 * @param {(p: object) => void} [o.progress]
 * @returns {Promise<{ results: Array<object>, cancelled: boolean }>}
 */
export async function runApi({ targets, createClient, signal, progress = () => {}, clientOptions = {} }) {
  const results = [];
  let cancelled = false;
  const empty = (t, status, reason, error = null) => ({ ip: t.ip, port: t.port, adapter: adapterLabel(t.adapter), status, reason, error, version: null, routeStatus: {}, data: null, requests: 0, bytes: 0, durationMs: 0 });
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (cancelled || signal.aborted) {
      cancelled = true;
      results.push(empty(t, 'cancelled', 'aborted'));
      continue;
    }
    progress({ index: i, total: targets.length, ip: t.ip, step: 'start' });
    const t0 = Date.now();
    let client = null;
    try {
      client = createClient({ ip: t.ip, port: t.port, routes: t.adapter.api.routes, auth: t.auth, pin: t.pin, ...clientOptions });
      const r = await collectApiDevice({ adapter: t.adapter, client, query: t.query ?? {}, signal, progress: (p) => progress({ index: i, total: targets.length, ip: t.ip, ...p }) });
      results.push({ ip: t.ip, port: t.port, adapter: adapterLabel(t.adapter), status: r.status, reason: r.reason, error: null, version: r.version, routeStatus: r.routeStatus, data: r.data, ...client.stats(), durationMs: Date.now() - t0 });
    } catch (err) {
      if (isCancel(err)) {
        cancelled = true;
        results.push({ ...empty(t, 'cancelled', 'aborted'), ...(client ? client.stats() : {}), durationMs: Date.now() - t0 });
      } else {
        // Errores al crear el cliente (destino o credencial inválidos) u otros internos: sin repetir valores.
        const e = err instanceof VRaptorError ? { code: err.code, message: err.message, detail: typeof err.reason === 'string' ? err.reason : null } : { code: ErrorCode.INTERNAL, message: 'Error interno al consultar el equipo.', detail: null };
        results.push(empty(t, 'failed', err?.reason ?? 'internal', e));
      }
    } finally {
      client?.close();
    }
  }
  return { results, cancelled };
}
