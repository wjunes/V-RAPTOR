/**
 * Canales de topología y segmentación (fase 12).
 *  topo:getState        relevamiento en curso, puertos y límites
 *  topo:suggestScopes   subredes de las interfaces activas
 *  topo:previewScope    { scope } → análisis del alcance (sin generar tráfico)
 *  topo:start           { networkId, scope, methods, authorization, confirmRouted } → { jobId }
 *  topo:cancel          { jobId }
 *  topo:listNetworks · topo:createNetwork · topo:updateNetwork · topo:deleteNetwork
 *  topo:listDevices     { networkId }
 *  topo:listRuns        { networkId }
 *  topo:getMap          { networkId, filter } → modelo, SVG y tamaño del mapa
 *  topo:exportMap       { networkId, filter, format: 'svg'|'png' } → diálogo de guardado en el main
 * Eventos: 'topo:event' (ver preload).
 */
import { arrayOf, boolean, integer, none, nullable, object, oneOf, optional, string } from '../../../core/validation.js';
import { DEVICE_TYPES } from '../../../core/topology-model.js';
import { MAX_ENTRIES } from '../../../services/topology/scope.js';

const id = integer({ min: 1 });
const jobId = string({ minLength: 36, maxLength: 36, pattern: /^[0-9a-f-]{36}$/ });
// Una entrada de alcance: dígitos, letras hexadecimales, '.', ':', '/', '-' y espacios.
const scopeEntry = string({ minLength: 1, maxLength: 100, pattern: /^[0-9A-Fa-f.:/\- ]+$/ });
const scope = arrayOf(scopeEntry, { minLength: 1, maxLength: MAX_ENTRIES });
const name = string({ minLength: 1, maxLength: 80, pattern: /\S/ });
const shortText = nullable(string({ maxLength: 120 }));
const notes = nullable(string({ maxLength: 2000 }));
// Identificadores de segmento o grupo del mapa: 's:<cidr>', 'g:<entrada del alcance>' o 'g:unknown'.
const segmentId = string({ minLength: 3, maxLength: 110, pattern: /^(s:|g:)[0-9A-Fa-f.:/\-a-z]+$/ });
const mapFilter = object({ types: nullable(arrayOf(oneOf(DEVICE_TYPES), { maxLength: DEVICE_TYPES.length })), segments: nullable(arrayOf(segmentId, { maxLength: 200 })) });

export const SCHEMAS = Object.freeze({
  previewScope: object({ scope }),
  start: object({
    networkId: id,
    scope,
    methods: object({ icmp: boolean(), tcp: boolean(), dns: boolean() }),
    authorization: object({ by: string({ minLength: 1, maxLength: 120, pattern: /\S/ }), note: nullable(string({ maxLength: 500 })), confirmed: boolean() }),
    confirmRouted: boolean(),
  }),
  createNetwork: object({ name, client: shortText, location: shortText, notes }),
  updateNetwork: object({ id, name: optional(name), client: optional(shortText), location: optional(shortText), notes: optional(notes) }),
  byId: object({ id }),
  byNetwork: object({ networkId: id }),
  getMap: object({ networkId: id, filter: mapFilter }),
  exportMap: object({ networkId: id, filter: mapFilter, format: oneOf(['svg', 'png']) }),
});

export function registerTopologyHandlers(router, service) {
  router.register('topo:getState', { validate: none(), handler: () => service.getState() });
  router.register('topo:suggestScopes', { validate: none(), handler: () => service.suggestScopes() });
  router.register('topo:previewScope', { validate: SCHEMAS.previewScope, handler: (input) => service.previewScope(input) });
  router.register('topo:start', { validate: SCHEMAS.start, handler: (input) => service.start(input) });
  router.register('topo:cancel', { validate: object({ jobId }), handler: (input) => service.cancel(input.jobId) });
  router.register('topo:listNetworks', { validate: none(), handler: () => service.listNetworks() });
  router.register('topo:createNetwork', { validate: SCHEMAS.createNetwork, handler: (input) => service.createNetwork(input) });
  router.register('topo:updateNetwork', { validate: SCHEMAS.updateNetwork, handler: (input) => service.updateNetwork(input) });
  router.register('topo:deleteNetwork', { validate: SCHEMAS.byId, handler: (input) => service.deleteNetwork(input) });
  router.register('topo:listDevices', { validate: SCHEMAS.byNetwork, handler: (input) => service.listDevices(input) });
  router.register('topo:listRuns', { validate: SCHEMAS.byNetwork, handler: (input) => service.listRuns(input) });
  router.register('topo:getMap', { validate: SCHEMAS.getMap, handler: (input) => service.getMap(input) });
  router.register('topo:exportMap', { validate: SCHEMAS.exportMap, handler: (input) => service.exportMap(input) });
}
