/**
 * Canales de las APIs de los equipos (fase 15, bloque 15.8.2; especificación §7.1 y §10.2).
 * Credenciales de API (el secreto se escribe completo y nunca vuelve a la interfaz):
 *  intel:getApiStorage        → { available, reason }
 *  intel:listApiCredentials   { networkId } → sin secretos
 *  intel:createApiCredential  { networkId, name, port, credential }
 *  intel:updateApiCredential  { id, name?, port?, credential? }
 *  intel:deleteApiCredential  { id }
 * Huellas TLS (N-D5, E-D1):
 *  intel:listTlsPins          { networkId }
 *  intel:probeCertificate     { networkId, ip, port } → certificado y comparación con la aceptada (solo el saludo TLS)
 *  intel:acceptTlsPin         { networkId, ip, port, sha256, note }
 * `credential` tiene esquema cerrado: `{ adapter, kind: 'token', secret }` o
 * `{ adapter, kind: 'basic', user, secret }`. Los errores de validación nunca incluyen el valor.
 */
import { integer, none, nullable, object, oneOf, optional, string } from '../../../core/validation.js';
import { API_ADAPTERS, API_AUTH_KINDS } from '../../../core/topology-model.js';

const id = integer({ min: 1 });
const name = string({ minLength: 1, maxLength: 80, pattern: /\S/ });
const port = integer({ min: 1, max: 65535 });
const printable = (min, max) => string({ minLength: min, maxLength: max, pattern: /^[\x20-\x7e]+$/ });

export const API_CREDENTIAL = object({
  adapter: oneOf(API_ADAPTERS),
  kind: oneOf(API_AUTH_KINDS),
  user: optional(printable(1, 64)),
  secret: printable(1, 512),
});

const ip = string({ minLength: 2, maxLength: 45, pattern: /^[0-9A-Fa-f.:]+$/ });
/** VDOM de FortiOS (15.9.2); el servicio exige además que la credencial sea de `fortinet`. */
const vdom = string({ minLength: 1, maxLength: 31, pattern: /^[A-Za-z0-9_-]+$/ });
const sha256 = string({ minLength: 64, maxLength: 64, pattern: /^[0-9a-f]{64}$/ });

export const SCHEMAS = Object.freeze({
  listApiCredentials: object({ networkId: id }),
  createApiCredential: object({ networkId: id, name, port: nullable(port), vdom: optional(nullable(vdom)), credential: API_CREDENTIAL }),
  updateApiCredential: object({ id, name: optional(name), port: optional(nullable(port)), vdom: optional(nullable(vdom)), credential: optional(API_CREDENTIAL) }),
  deleteApiCredential: object({ id }),
  listTlsPins: object({ networkId: id }),
  probeCertificate: object({ networkId: id, ip, port }),
  acceptTlsPin: object({ networkId: id, ip, port, sha256, note: nullable(string({ maxLength: 500 })) }),
});

export function registerIntelHandlers(router, { apiCredentials, tlsPins }) {
  router.register('intel:getApiStorage', { validate: none(), handler: () => apiCredentials.storage() });
  router.register('intel:listApiCredentials', { validate: SCHEMAS.listApiCredentials, handler: (input) => apiCredentials.list(input) });
  router.register('intel:createApiCredential', { validate: SCHEMAS.createApiCredential, handler: (input) => apiCredentials.create(input) });
  router.register('intel:updateApiCredential', { validate: SCHEMAS.updateApiCredential, handler: (input) => apiCredentials.update(input) });
  router.register('intel:deleteApiCredential', { validate: SCHEMAS.deleteApiCredential, handler: (input) => apiCredentials.delete(input) });
  router.register('intel:listTlsPins', { validate: SCHEMAS.listTlsPins, handler: (input) => tlsPins.list(input) });
  router.register('intel:probeCertificate', { validate: SCHEMAS.probeCertificate, handler: (input) => tlsPins.probe(input) });
  router.register('intel:acceptTlsPin', { validate: SCHEMAS.acceptTlsPin, handler: (input) => tlsPins.accept({ ...input, note: input.note?.trim() || null }) });
}
