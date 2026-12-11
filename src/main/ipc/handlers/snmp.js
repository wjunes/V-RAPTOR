/**
 * Canales de SNMP (fase 12, bloque 11). Credenciales (11.2):
 *  snmp:getStorage        → { available, reason }: si hay almacén seguro para guardar credenciales
 *  snmp:listCredentials   { networkId } → sin secretos
 *  snmp:createCredential  { networkId, name, credential }
 *  snmp:updateCredential  { id, name?, credential? } (el secreto se escribe completo de nuevo)
 *  snmp:deleteCredential  { id }
 * `credential` tiene esquema cerrado; la coherencia entre versión, nivel y protocolos la
 * verifica normalizeCredential (services/snmp/client.js). Los errores de validación nunca
 * incluyen el valor recibido.
 */
import { integer, none, object, oneOf, optional, string } from '../../../core/validation.js';
import { SNMP_AUTH_PROTOCOLS, SNMP_LEVELS, SNMP_PRIV_PROTOCOLS, SNMP_VERSIONS } from '../../../core/topology-model.js';

const id = integer({ min: 1 });
const name = string({ minLength: 1, maxLength: 80, pattern: /\S/ });
const printable = (min, max) => string({ minLength: min, maxLength: max, pattern: /^[\x20-\x7e]+$/ });

export const CREDENTIAL = object({
  version: oneOf(SNMP_VERSIONS),
  community: optional(printable(1, 255)),
  user: optional(printable(1, 32)),
  level: optional(oneOf(SNMP_LEVELS)),
  authProtocol: optional(oneOf(SNMP_AUTH_PROTOCOLS)),
  authKey: optional(printable(8, 255)),
  privProtocol: optional(oneOf(SNMP_PRIV_PROTOCOLS)),
  privKey: optional(printable(8, 255)),
});

export const SCHEMAS = Object.freeze({
  listCredentials: object({ networkId: id }),
  createCredential: object({ networkId: id, name, credential: CREDENTIAL }),
  updateCredential: object({ id, name: optional(name), credential: optional(CREDENTIAL) }),
  deleteCredential: object({ id }),
});

export function registerSnmpHandlers(router, credentials) {
  router.register('snmp:getStorage', { validate: none(), handler: () => credentials.storage() });
  router.register('snmp:listCredentials', { validate: SCHEMAS.listCredentials, handler: (input) => credentials.list(input) });
  router.register('snmp:createCredential', { validate: SCHEMAS.createCredential, handler: (input) => credentials.create(input) });
  router.register('snmp:updateCredential', { validate: SCHEMAS.updateCredential, handler: (input) => credentials.update(input) });
  router.register('snmp:deleteCredential', { validate: SCHEMAS.deleteCredential, handler: (input) => credentials.delete(input) });
}
