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
 *  topo:getSegmentation { networkId } → segmentos, grupos, detecciones e información faltante
 *  topo:saveSegment     { networkId, cidr, name, gateway, vlanId, notes, profileKey? } → anotación o segmento declarado
 *  topo:deleteSegment   { networkId, cidr }
 *  topo:updateDevice    { id, userName?, userType?, userCriticality?, userNotes? } → datos del usuario
 *  Planificador (bloque 6). El documento de una propuesta tiene esquema cerrado (planner.PROPOSAL_DOCUMENT):
 *  topo:listProfiles · topo:updateProfile { key, name, description, defaults } · topo:resetProfile { key }
 *  topo:listProposals { networkId } · topo:createProposal { networkId, name, description, start }
 *  topo:getProposal { proposalId, version } · topo:updateProposal { proposalId, name?, description?, archived? }
 *  topo:validateProposal { networkId, document } · topo:saveProposalVersion { proposalId, document, note }
 *  topo:suggestAddressing { networkId, document, base } · topo:suggestAssignment { networkId, document }
 *  Seguridad (bloque 7):
 *  topo:getSecurity { networkId } → hallazgos de la red actual, verificaciones y destinos sugeridos
 *  topo:getProposalSecurity { proposalId, version } → hallazgos de una versión de propuesta
 *  Simulación (bloque 8). No escribe en los datos observados; aceptar solo marca la versión:
 *  topo:simulate { proposalId, version, document } (document: copia sin guardar, o null)
 *  topo:acceptProposal { proposalId, version, acknowledgeWarnings } · topo:withdrawAcceptance { proposalId }
 *  Plan de implementación y exportación (bloque 9). La ruta del archivo la elige el usuario en el
 *  diálogo nativo; la interfaz nunca envía rutas:
 *  topo:generatePlan { proposalId } · topo:listPlans { networkId } · topo:getPlan { planId }
 *  topo:exportPlan { planId, format, anonymize } · topo:exportArchitecture { networkId, proposalId, version, format, anonymize }
 *  topo:exportTable { networkId, kind, proposalId, version, format, anonymize }
 *  topo:exportComparison { networkId, beforeRunId, afterRunId, format, anonymize } (fase 13.5)
 *  topo:setFindingStatus { findingId, status, note } → estado que asigna el usuario
 *  Network Intelligence (fase 15, bloque 15.6), derivado al leer:
 *  topo:getIntel { networkId } → enlaces con su clase de evidencia, capa lógica y discrepancias
 *  topo:setDiscrepancyStatus { networkId, fingerprint, status, note } → estado que asigna el usuario
 *  topo:startIsolation { networkId, origin, targets, icmp, authorization } → { jobId } (se cancela con topo:cancel)
 *  SNMP (bloque 11.3), de solo lectura; se cancela con topo:cancel:
 *  topo:startSnmp { networkId, targets: [{ ip, credentialId|null }], credential|null, authorization } → { jobId }
 *  topo:listSnmpRuns { networkId } · topo:getSnmpRun { runId } → corrida y lo leído de cada equipo
 *  API de los equipos (fase 15, bloque 15.9.3.2), de solo lectura (GET); se cancela con topo:cancel:
 *  topo:startApi { networkId, targets: [{ ip, credentialId }], authorization } → { jobId, targets }
 *  topo:listApiRuns { networkId } · topo:getApiRun { runId } → corrida y lo normalizado de cada equipo
 *  Monitoreo (fase 13.3). La comparación se deriva al leer; la línea base y el estado de los eventos los da el usuario:
 *  topo:compareRuns { networkId, beforeRunId, afterRunId } (ids nulos: los dos últimos completos)
 *  topo:listBaseline { networkId } · topo:approveBaseline { networkId, deviceIds, runId, all, note }
 *  topo:removeBaseline { networkId, identities } · topo:listEvents { networkId, status }
 *  topo:setEventStatus { eventId, status, note } · topo:getMonitorSummary → eventos nuevos por red
 *  topo:listSchedules { networkId } · topo:createSchedule { networkId, referenceRunId, intervalMinutes, validUntil, authorization }
 *  topo:updateSchedule { scheduleId, status, intervalMinutes } (pausar, reanudar, intervalo) · topo:deleteSchedule { scheduleId }
 * Eventos: 'topo:event' (ver preload); los de la verificación llevan kind = 'isolation'; los de SNMP, 'snmp'; los de la API, 'api'.
 */
import { arrayOf, boolean, integer, none, nullable, object, oneOf, optional, string } from '../../../core/validation.js';
import { CRITICALITY, DEVICE_TYPES, EVENT_STATUS, FINDING_STATUS, SCHEDULE_LIMITS, SCOPE_LIMITS } from '../../../core/topology-model.js';
import { ISOLATION_LIMITS } from '../../../services/topology/security.js';
import { PROFILE_DEFAULTS, PROPOSAL_DOCUMENT } from '../../../services/topology/planner.js';
import { TABLE_KINDS } from '../../../reports/topology.js';
import { MAX_ENTRIES } from '../../../services/topology/scope.js';
import { SNMP_LIMITS } from '../../../services/snmp/run.js';
import { API_RUN_LIMITS } from '../../../services/api/run.js';
import { CREDENTIAL } from './snmp.js';
import { DISCREPANCY_STATUSES } from '../../../services/intel/correlate.js';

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
// VLAN del filtro del mapa: 1–4094, o 0 = sin VLAN indicada.
const mapFilter = object({
  types: nullable(arrayOf(oneOf(DEVICE_TYPES), { maxLength: DEVICE_TYPES.length })),
  segments: nullable(arrayOf(segmentId, { maxLength: 200 })),
  vlans: optional(nullable(arrayOf(integer({ min: 0, max: 4094 }), { maxLength: 200 }))),
  unknownOnly: optional(boolean()),
  // Desde 15.6.2: capa (física o lógica) y VLAN observada.
  layer: optional(nullable(oneOf(['physical', 'logical']))),
  observedVlan: optional(nullable(integer({ min: 1, max: 4094 }))),
});
// Identidad de un equipo en la línea base: 'mac:<MAC>' o 'ip:<IP>'.
const identity = string({ minLength: 5, maxLength: 60, pattern: /^(mac|ip):[0-9A-Fa-f.:]+$/ });
// Subred en notación CIDR (la validación completa está en segmentation.validateSegmentInput).
const cidr = string({ minLength: 3, maxLength: 50, pattern: /^[0-9A-Fa-f.:]+\/\d{1,3}$/ });
const interval = integer({ min: SCHEDULE_LIMITS.minIntervalMinutes, max: SCHEDULE_LIMITS.maxIntervalMinutes });
const ipText = string({ minLength: 2, maxLength: 45, pattern: /^[0-9A-Fa-f.:]+$/ });
const authorization = object({ by: string({ minLength: 1, maxLength: 120, pattern: /\S/ }), note: nullable(string({ maxLength: 500 })), confirmed: boolean() });

export const SCHEMAS = Object.freeze({
  previewScope: object({ scope }),
  start: object({
    networkId: id,
    scope,
    methods: object({ icmp: boolean(), tcp: boolean(), dns: boolean() }),
    authorization,
    confirmRouted: boolean(),
  }),
  createNetwork: object({ name, client: shortText, location: shortText, notes }),
  updateNetwork: object({ id, name: optional(name), client: optional(shortText), location: optional(shortText), notes: optional(notes) }),
  byId: object({ id }),
  byNetwork: object({ networkId: id }),
  getMap: object({ networkId: id, filter: mapFilter }),
  exportMap: object({ networkId: id, filter: mapFilter, format: oneOf(['svg', 'png']) }),
  saveSegment: object({ networkId: id, cidr, name: nullable(string({ maxLength: 80 })), gateway: nullable(ipText), vlanId: nullable(integer({ min: 1, max: 4094 })), notes, profileKey: optional(nullable(string({ minLength: 1, maxLength: 40, pattern: /^[a-z][a-z0-9-]*$/ }))) }),
  deleteSegment: object({ networkId: id, cidr }),
  updateProfile: object({ key: string({ minLength: 1, maxLength: 40, pattern: /^[a-z][a-z0-9-]*$/ }), name, description: nullable(string({ maxLength: 500 })), defaults: PROFILE_DEFAULTS }),
  resetProfile: object({ key: string({ minLength: 1, maxLength: 40, pattern: /^[a-z][a-z0-9-]*$/ }) }),
  createProposal: object({ networkId: id, name, description: nullable(string({ maxLength: 500 })), start: oneOf(['empty', 'template', 'current']) }),
  getProposal: object({ proposalId: id, version: nullable(integer({ min: 1 })) }),
  updateProposal: object({ proposalId: id, name: optional(name), description: optional(nullable(string({ maxLength: 500 }))), archived: optional(boolean()) }),
  validateProposal: object({ networkId: id, document: PROPOSAL_DOCUMENT }),
  saveProposalVersion: object({ proposalId: id, document: PROPOSAL_DOCUMENT, note: nullable(string({ maxLength: 500 })) }),
  suggestAddressing: object({ networkId: id, document: PROPOSAL_DOCUMENT, base: cidr }),
  suggestAssignment: object({ networkId: id, document: PROPOSAL_DOCUMENT }),
  getProposalSecurity: object({ proposalId: id, version: nullable(integer({ min: 1 })) }),
  simulate: object({ proposalId: id, version: nullable(integer({ min: 1 })), document: nullable(PROPOSAL_DOCUMENT) }),
  acceptProposal: object({ proposalId: id, version: integer({ min: 1 }), acknowledgeWarnings: boolean() }),
  withdrawAcceptance: object({ proposalId: id }),
  generatePlan: object({ proposalId: id }),
  listPlans: object({ networkId: id }),
  getPlan: object({ planId: id }),
  exportPlan: object({ planId: id, format: oneOf(['pdf', 'json', 'markdown']), anonymize: boolean() }),
  exportArchitecture: object({ networkId: id, proposalId: nullable(id), version: nullable(integer({ min: 1 })), format: oneOf(['pdf', 'json', 'markdown']), anonymize: boolean() }),
  exportTable: object({ networkId: id, kind: oneOf(TABLE_KINDS), proposalId: nullable(id), version: nullable(integer({ min: 1 })), format: oneOf(['csv', 'csv-es', 'json', 'pdf']), anonymize: boolean() }),
  exportComparison: object({ networkId: id, beforeRunId: nullable(id), afterRunId: nullable(id), format: oneOf(['csv', 'csv-es', 'json', 'pdf', 'markdown']), anonymize: boolean() }),
  setFindingStatus: object({ findingId: id, status: oneOf(FINDING_STATUS), note: nullable(string({ maxLength: 500 })) }),
  setDiscrepancyStatus: object({ networkId: id, fingerprint: string({ minLength: 3, maxLength: 300, pattern: /^[a-z-]+:[\x21-\x7e]+$/ }), status: oneOf(DISCREPANCY_STATUSES), note: nullable(string({ maxLength: 500 })) }),
  startIsolation: object({
    networkId: id,
    origin: object({ label: string({ minLength: 1, maxLength: 80, pattern: /\S/ }), trust: oneOf(['untrusted', 'restricted', 'internal']) }),
    targets: arrayOf(object({ ip: ipText, label: nullable(string({ maxLength: 80 })), ports: arrayOf(integer({ min: 1, max: 65535 }), { minLength: 1, maxLength: ISOLATION_LIMITS.maxPortsPerTarget }) }), { minLength: 1, maxLength: ISOLATION_LIMITS.maxTargets }),
    icmp: boolean(),
    authorization,
  }),
  startSnmp: object({
    networkId: id,
    targets: arrayOf(object({ ip: ipText, credentialId: nullable(id) }), { minLength: 1, maxLength: SNMP_LIMITS.maxTargets }),
    credential: nullable(CREDENTIAL),
    authorization,
  }),
  getSnmpRun: object({ runId: id }),
  startApi: object({
    networkId: id,
    targets: arrayOf(object({ ip: ipText, credentialId: id }), { minLength: 1, maxLength: API_RUN_LIMITS.maxTargets }),
    authorization,
  }),
  getApiRun: object({ runId: id }),
  compareRuns: object({ networkId: id, beforeRunId: nullable(id), afterRunId: nullable(id) }),
  approveBaseline: object({ networkId: id, deviceIds: nullable(arrayOf(id, { minLength: 1, maxLength: SCOPE_LIMITS.maxAddresses })), runId: nullable(id), all: boolean(), note: nullable(string({ maxLength: 500 })) }),
  removeBaseline: object({ networkId: id, identities: arrayOf(identity, { minLength: 1, maxLength: SCOPE_LIMITS.maxAddresses }) }),
  listEvents: object({ networkId: id, status: nullable(oneOf(EVENT_STATUS)) }),
  setEventStatus: object({ eventId: id, status: oneOf(EVENT_STATUS), note: nullable(string({ maxLength: 500 })) }),
  createSchedule: object({ networkId: id, referenceRunId: id, intervalMinutes: interval, validUntil: string({ minLength: 20, maxLength: 30, pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/ }), authorization }),
  // Desde la interfaz solo se pausa o se reanuda: el vencimiento lo decide el programador.
  updateSchedule: object({ scheduleId: id, status: nullable(oneOf(['active', 'paused'])), intervalMinutes: nullable(interval) }),
  bySchedule: object({ scheduleId: id }),
  updateDevice: object({
    id,
    userName: optional(nullable(string({ maxLength: 80 }))),
    userType: optional(nullable(oneOf(DEVICE_TYPES))),
    userCriticality: optional(nullable(oneOf(CRITICALITY))),
    userNotes: optional(notes),
  }),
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
  router.register('topo:getSegmentation', { validate: SCHEMAS.byNetwork, handler: (input) => service.getSegmentation(input) });
  router.register('topo:saveSegment', { validate: SCHEMAS.saveSegment, handler: (input) => service.saveSegment(input) });
  router.register('topo:deleteSegment', { validate: SCHEMAS.deleteSegment, handler: (input) => service.deleteSegment(input) });
  router.register('topo:updateDevice', { validate: SCHEMAS.updateDevice, handler: (input) => service.updateDevice(input) });
  router.register('topo:listProfiles', { validate: none(), handler: () => service.listProfiles() });
  router.register('topo:updateProfile', { validate: SCHEMAS.updateProfile, handler: (input) => service.updateProfile(input) });
  router.register('topo:resetProfile', { validate: SCHEMAS.resetProfile, handler: (input) => service.resetProfile(input) });
  router.register('topo:listProposals', { validate: SCHEMAS.byNetwork, handler: (input) => service.listProposals(input) });
  router.register('topo:createProposal', { validate: SCHEMAS.createProposal, handler: (input) => service.createProposal(input) });
  router.register('topo:getProposal', { validate: SCHEMAS.getProposal, handler: (input) => service.getProposal(input) });
  router.register('topo:updateProposal', { validate: SCHEMAS.updateProposal, handler: (input) => service.updateProposal(input) });
  router.register('topo:validateProposal', { validate: SCHEMAS.validateProposal, handler: (input) => service.validateProposal(input) });
  router.register('topo:saveProposalVersion', { validate: SCHEMAS.saveProposalVersion, handler: (input) => service.saveProposalVersion(input) });
  router.register('topo:suggestAddressing', { validate: SCHEMAS.suggestAddressing, handler: (input) => service.suggestAddressing(input) });
  router.register('topo:getSecurity', { validate: SCHEMAS.byNetwork, handler: (input) => service.getSecurity(input) });
  router.register('topo:getProposalSecurity', { validate: SCHEMAS.getProposalSecurity, handler: (input) => service.getProposalSecurity(input) });
  router.register('topo:simulate', { validate: SCHEMAS.simulate, handler: (input) => service.simulate(input) });
  router.register('topo:acceptProposal', { validate: SCHEMAS.acceptProposal, handler: (input) => service.acceptProposal(input) });
  router.register('topo:withdrawAcceptance', { validate: SCHEMAS.withdrawAcceptance, handler: (input) => service.withdrawAcceptance(input) });
  router.register('topo:generatePlan', { validate: SCHEMAS.generatePlan, handler: (input) => service.generatePlan(input) });
  router.register('topo:listPlans', { validate: SCHEMAS.listPlans, handler: (input) => service.listPlans(input) });
  router.register('topo:getPlan', { validate: SCHEMAS.getPlan, handler: (input) => service.getPlan(input) });
  router.register('topo:exportPlan', { validate: SCHEMAS.exportPlan, handler: (input) => service.exportPlan(input) });
  router.register('topo:exportArchitecture', { validate: SCHEMAS.exportArchitecture, handler: (input) => service.exportArchitecture(input) });
  router.register('topo:exportTable', { validate: SCHEMAS.exportTable, handler: (input) => service.exportTable(input) });
  router.register('topo:exportComparison', { validate: SCHEMAS.exportComparison, handler: (input) => service.exportComparison(input) });
  router.register('topo:getIntel', { validate: SCHEMAS.byNetwork, handler: (input) => service.getIntel(input) });
  router.register('topo:setDiscrepancyStatus', { validate: SCHEMAS.setDiscrepancyStatus, handler: (input) => service.setDiscrepancyStatus(input) });
  router.register('topo:setFindingStatus', { validate: SCHEMAS.setFindingStatus, handler: (input) => service.setFindingStatus(input) });
  router.register('topo:startIsolation', { validate: SCHEMAS.startIsolation, handler: (input) => service.startIsolation(input) });
  router.register('topo:startSnmp', { validate: SCHEMAS.startSnmp, handler: (input) => service.startSnmp(input) });
  router.register('topo:listSnmpRuns', { validate: SCHEMAS.byNetwork, handler: (input) => service.listSnmpRuns(input) });
  router.register('topo:getSnmpRun', { validate: SCHEMAS.getSnmpRun, handler: (input) => service.getSnmpRun(input) });
  router.register('topo:startApi', { validate: SCHEMAS.startApi, handler: (input) => service.startApi(input) });
  router.register('topo:listApiRuns', { validate: SCHEMAS.byNetwork, handler: (input) => service.listApiRuns(input) });
  router.register('topo:getApiRun', { validate: SCHEMAS.getApiRun, handler: (input) => service.getApiRun(input) });
  router.register('topo:compareRuns', { validate: SCHEMAS.compareRuns, handler: (input) => service.compareRuns(input) });
  router.register('topo:listBaseline', { validate: SCHEMAS.byNetwork, handler: (input) => service.listBaseline(input) });
  router.register('topo:approveBaseline', { validate: SCHEMAS.approveBaseline, handler: (input) => service.approveBaseline(input) });
  router.register('topo:removeBaseline', { validate: SCHEMAS.removeBaseline, handler: (input) => service.removeBaseline(input) });
  router.register('topo:listEvents', { validate: SCHEMAS.listEvents, handler: (input) => service.listEvents(input) });
  router.register('topo:setEventStatus', { validate: SCHEMAS.setEventStatus, handler: ({ eventId, ...rest }) => service.setEventStatus({ id: eventId, ...rest }) });
  router.register('topo:getMonitorSummary', { validate: none(), handler: () => service.getMonitorSummary() });
  router.register('topo:listSchedules', { validate: SCHEMAS.byNetwork, handler: (input) => service.listSchedules(input) });
  router.register('topo:createSchedule', { validate: SCHEMAS.createSchedule, handler: (input) => service.createSchedule(input) });
  router.register('topo:updateSchedule', { validate: SCHEMAS.updateSchedule, handler: (input) => service.updateSchedule(input) });
  router.register('topo:deleteSchedule', { validate: SCHEMAS.bySchedule, handler: (input) => service.deleteSchedule(input) });
  router.register('topo:suggestAssignment', { validate: SCHEMAS.suggestAssignment, handler: (input) => service.suggestAssignment(input) });
}
