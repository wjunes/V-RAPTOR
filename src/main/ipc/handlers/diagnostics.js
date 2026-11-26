/**
 * Canales de diagnóstico.
 *  diag:getState  prueba en curso y últimos diagnósticos
 *  diag:run       { tool, params } → { jobId }   (parámetros validados por herramienta)
 *  diag:cancel    { jobId }
 * Eventos: 'diag:event' (ver preload).
 */
import net from 'node:net';
import { ErrorCode, VRaptorError } from '../../../core/errors.js';
import { isValidHostname } from '../../../core/net-address.js';
import { integer, none, nullable, object, oneOf, string } from '../../../core/validation.js';
import { RECORD_TYPES } from '../../../services/diagnostics/dns.js';

/** IP o nombre de host válido. */
function host(value, path) {
  const v = string({ minLength: 1, maxLength: 253, pattern: /^[A-Za-z0-9.:%-]+$/ })(value, path);
  if (!net.isIP(v) && !isValidHostname(v)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique una dirección IP o un nombre de equipo válido.', detail: path });
  return v;
}

function ipAddress(value, path) {
  const v = string({ maxLength: 45 })(value, path);
  if (!net.isIP(v)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El servidor DNS debe ser una dirección IP.', detail: path });
  return v;
}

function hostname(value, path) {
  const v = string({ minLength: 1, maxLength: 253 })(value, path);
  if (!isValidHostname(v.replace(/\.$/, ''))) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique un nombre de dominio válido.', detail: path });
  return v;
}

export const PARAMS = Object.freeze({
  ping: object({ host, count: integer({ min: 1, max: 100 }), timeoutMs: integer({ min: 200, max: 5000 }) }),
  traceroute: object({ host, maxHops: integer({ min: 1, max: 30 }), timeoutMs: integer({ min: 200, max: 5000 }) }),
  dns: object({ name: hostname, type: oneOf(RECORD_TYPES), server: nullable(ipAddress) }),
  tcp: object({ host, port: integer({ min: 1, max: 65535 }), attempts: integer({ min: 1, max: 10 }), timeoutMs: integer({ min: 500, max: 10000 }) }),
  http: object({ url: string({ minLength: 8, maxLength: 2048, pattern: /^https?:\/\//i }) }),
  guided: object({}),
});

export function validateRun(value, path = '') {
  const base = object({ tool: oneOf(Object.keys(PARAMS)), params: (v) => v })(value, path);
  return { tool: base.tool, params: PARAMS[base.tool](base.params, 'params') };
}

const jobId = string({ minLength: 36, maxLength: 36, pattern: /^[0-9a-f-]{36}$/ });

export function registerDiagnosticsHandlers(router, service) {
  router.register('diag:getState', { validate: none(), handler: () => service.getState() });
  router.register('diag:run', { validate: validateRun, handler: (input) => service.run(input) });
  router.register('diag:cancel', { validate: object({ jobId }), handler: (input) => service.cancel(input.jobId) });
}
