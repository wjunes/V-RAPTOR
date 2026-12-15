/**
 * Cliente de la API expuesta por el preload (window.vraptor).
 * Desempaqueta el sobre { ok, data | error } y lanza ApiError con código estable.
 */
export class ApiError extends Error {
  constructor({ code, message, detail }) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.detail = detail;
  }
}

async function unwrap(promise) {
  const res = await promise;
  if (res?.ok === true) return res.data;
  throw new ApiError(res?.error ?? { code: 'E_INTERNAL', message: 'Respuesta inválida del proceso principal.' });
}

const bridge = window.vraptor;

export const api = Object.freeze({
  app: Object.freeze({
    getInfo: () => unwrap(bridge.app.getInfo()),
    openExternal: (url) => unwrap(bridge.app.openExternal({ url })),
  }),
  diag: Object.freeze({
    getState: () => unwrap(bridge.diag.getState()),
    /** @param {'ping'|'traceroute'|'dns'|'tcp'|'http'|'guided'} tool */
    run: (tool, params) => unwrap(bridge.diag.run({ tool, params })),
    cancel: (jobId) => unwrap(bridge.diag.cancel({ jobId })),
    onEvent: (callback) => bridge.diag.onEvent(callback),
  }),
  history: Object.freeze({
    /** @param {'internet'|'lan'|'diag'} kind @param {{ from?: string|null, to?: string|null, status?: string|null }} filter */
    list: (kind, filter, limit = 50, offset = 0) => unwrap(bridge.history.list({ kind, filter, limit, offset })),
    get: (kind, ids) => unwrap(bridge.history.get({ kind, ids })),
    delete: (kind, ids) => unwrap(bridge.history.delete({ kind, ids })),
    /** @param {'csv'|'csv-es'|'json'|'pdf'} format */
    export: (kind, format, { ids = null, filter = null } = {}) => unwrap(bridge.history.export({ kind, format, ids, filter })),
  }),
  internet: Object.freeze({
    getState: () => unwrap(bridge.internet.getState()),
    setConsent: (accepted) => unwrap(bridge.internet.setConsent({ accepted })),
    listServers: () => unwrap(bridge.internet.listServers()),
    /** @param {{ mode: 'auto' } | { mode: 'manual', machine: string, site: string|null }} selection */
    start: (selection) => unwrap(bridge.internet.start({ selection })),
    cancel: (jobId) => unwrap(bridge.internet.cancel({ jobId })),
    /** @returns {() => void} función para desuscribirse */
    onEvent: (callback) => bridge.internet.onEvent(callback),
  }),
  lan: Object.freeze({
    getState: () => unwrap(bridge.lan.getState()),
    chooseIperf: () => unwrap(bridge.lan.chooseIperf()),
    clearIperf: () => unwrap(bridge.lan.clearIperf()),
    /** @param {{ host: string, port: number, protocol: 'tcp'|'udp', direction: 'upload'|'download', durationS: number, streams: number, udpMbps?: number|null }} params */
    startClient: (params) => unwrap(bridge.lan.startClient(params)),
    startServer: (port) => unwrap(bridge.lan.startServer({ port })),
    cancel: (jobId) => unwrap(bridge.lan.cancel({ jobId })),
    onEvent: (callback) => bridge.lan.onEvent(callback),
  }),
  network: Object.freeze({
    getSnapshot: () => unwrap(bridge.network.getSnapshot()),
    checkConnectivity: () => unwrap(bridge.network.checkConnectivity()),
  }),
  settings: Object.freeze({
    get: () => unwrap(bridge.settings.get()),
    /** @param {{ theme?: 'system'|'light'|'dark', contractedDownloadMbps?: number|null, contractedUploadMbps?: number|null }} patch */
    update: (patch) => unwrap(bridge.settings.update(patch)),
  }),
  topo: Object.freeze({
    getState: () => unwrap(bridge.topo.getState()),
    suggestScopes: () => unwrap(bridge.topo.suggestScopes()),
    previewScope: (scope) => unwrap(bridge.topo.previewScope({ scope })),
    /** @param {{ networkId: number, scope: string[], methods: { icmp: boolean, tcp: boolean, dns: boolean }, authorization: { by: string, note: string|null, confirmed: boolean }, confirmRouted: boolean }} input */
    start: (input) => unwrap(bridge.topo.start(input)),
    cancel: (jobId) => unwrap(bridge.topo.cancel({ jobId })),
    listNetworks: () => unwrap(bridge.topo.listNetworks()),
    /** @param {{ name: string, client: string|null, location: string|null, notes: string|null }} input */
    createNetwork: (input) => unwrap(bridge.topo.createNetwork(input)),
    updateNetwork: (input) => unwrap(bridge.topo.updateNetwork(input)),
    deleteNetwork: (id) => unwrap(bridge.topo.deleteNetwork({ id })),
    listDevices: (networkId) => unwrap(bridge.topo.listDevices({ networkId })),
    listRuns: (networkId) => unwrap(bridge.topo.listRuns({ networkId })),
    getMap: (networkId, filter) => unwrap(bridge.topo.getMap({ networkId, filter })),
    exportMap: (networkId, filter, format) => unwrap(bridge.topo.exportMap({ networkId, filter, format })),
    getSegmentation: (networkId) => unwrap(bridge.topo.getSegmentation({ networkId })),
    saveSegment: (input) => unwrap(bridge.topo.saveSegment(input)),
    deleteSegment: (networkId, cidr) => unwrap(bridge.topo.deleteSegment({ networkId, cidr })),
    updateDevice: (input) => unwrap(bridge.topo.updateDevice(input)),
    listProfiles: () => unwrap(bridge.topo.listProfiles()),
    updateProfile: (input) => unwrap(bridge.topo.updateProfile(input)),
    resetProfile: (key) => unwrap(bridge.topo.resetProfile({ key })),
    listProposals: (networkId) => unwrap(bridge.topo.listProposals({ networkId })),
    createProposal: (input) => unwrap(bridge.topo.createProposal(input)),
    getProposal: (proposalId, version = null) => unwrap(bridge.topo.getProposal({ proposalId, version })),
    updateProposal: (input) => unwrap(bridge.topo.updateProposal(input)),
    validateProposal: (networkId, document) => unwrap(bridge.topo.validateProposal({ networkId, document })),
    saveProposalVersion: (proposalId, document, note) => unwrap(bridge.topo.saveProposalVersion({ proposalId, document, note })),
    suggestAddressing: (networkId, document, base) => unwrap(bridge.topo.suggestAddressing({ networkId, document, base })),
    suggestAssignment: (networkId, document) => unwrap(bridge.topo.suggestAssignment({ networkId, document })),
    getSecurity: (networkId) => unwrap(bridge.topo.getSecurity({ networkId })),
    getIntel: (networkId) => unwrap(bridge.topo.getIntel({ networkId })),
    setDiscrepancyStatus: (networkId, fingerprint, status, note) => unwrap(bridge.topo.setDiscrepancyStatus({ networkId, fingerprint, status, note })),
    getProposalSecurity: (proposalId, version = null) => unwrap(bridge.topo.getProposalSecurity({ proposalId, version })),
    simulate: (proposalId, { version = null, document = null } = {}) => unwrap(bridge.topo.simulate({ proposalId, version, document })),
    acceptProposal: (proposalId, version, acknowledgeWarnings) => unwrap(bridge.topo.acceptProposal({ proposalId, version, acknowledgeWarnings })),
    withdrawAcceptance: (proposalId) => unwrap(bridge.topo.withdrawAcceptance({ proposalId })),
    generatePlan: (proposalId) => unwrap(bridge.topo.generatePlan({ proposalId })),
    listPlans: (networkId) => unwrap(bridge.topo.listPlans({ networkId })),
    getPlan: (planId) => unwrap(bridge.topo.getPlan({ planId })),
    exportPlan: (planId, format, anonymize) => unwrap(bridge.topo.exportPlan({ planId, format, anonymize })),
    exportArchitecture: (input) => unwrap(bridge.topo.exportArchitecture(input)),
    exportTable: (input) => unwrap(bridge.topo.exportTable(input)),
    setFindingStatus: (findingId, status, note) => unwrap(bridge.topo.setFindingStatus({ findingId, status, note })),
    startIsolation: (input) => unwrap(bridge.topo.startIsolation(input)),
    startSnmp: (input) => unwrap(bridge.topo.startSnmp(input)),
    listSnmpRuns: (networkId) => unwrap(bridge.topo.listSnmpRuns({ networkId })),
    getSnmpRun: (runId) => unwrap(bridge.topo.getSnmpRun({ runId })),
    startApi: (input) => unwrap(bridge.topo.startApi(input)),
    listApiRuns: (networkId) => unwrap(bridge.topo.listApiRuns({ networkId })),
    getApiRun: (runId) => unwrap(bridge.topo.getApiRun({ runId })),
    compareRuns: (networkId, beforeRunId = null, afterRunId = null) => unwrap(bridge.topo.compareRuns({ networkId, beforeRunId, afterRunId })),
    listBaseline: (networkId) => unwrap(bridge.topo.listBaseline({ networkId })),
    approveBaseline: ({ networkId, deviceIds = null, runId = null, all = false, note = null }) => unwrap(bridge.topo.approveBaseline({ networkId, deviceIds, runId, all, note })),
    removeBaseline: (networkId, identities) => unwrap(bridge.topo.removeBaseline({ networkId, identities })),
    listEvents: (networkId, status = null) => unwrap(bridge.topo.listEvents({ networkId, status })),
    setEventStatus: (eventId, status, note = null) => unwrap(bridge.topo.setEventStatus({ eventId, status, note })),
    getMonitorSummary: () => unwrap(bridge.topo.getMonitorSummary()),
    exportComparison: (input) => unwrap(bridge.topo.exportComparison(input)),
    listSchedules: (networkId) => unwrap(bridge.topo.listSchedules({ networkId })),
    createSchedule: (input) => unwrap(bridge.topo.createSchedule(input)),
    updateSchedule: (scheduleId, { status = null, intervalMinutes = null } = {}) => unwrap(bridge.topo.updateSchedule({ scheduleId, status, intervalMinutes })),
    deleteSchedule: (scheduleId) => unwrap(bridge.topo.deleteSchedule({ scheduleId })),
    onEvent: (callback) => bridge.topo.onEvent(callback),
  }),
  /** Wi-Fi (fase 14): escaneos de solo lectura, SSID propios, BSSID aprobados, análisis y exportaciones. */
  wifi: Object.freeze({
    getState: () => unwrap(bridge.wifi.getState()),
    scan: (networkId, location) => unwrap(bridge.wifi.scan({ networkId, location })),
    cancel: (jobId) => unwrap(bridge.wifi.cancel({ jobId })),
    /** networkId: undefined = todos; null = los sin red */
    listScans: (networkId, limit = 50) => unwrap(bridge.wifi.listScans(networkId === undefined ? { limit } : { networkId, limit })),
    getScan: (scanId) => unwrap(bridge.wifi.getScan({ scanId })),
    deleteScan: (scanId) => unwrap(bridge.wifi.deleteScan({ scanId })),
    listLocations: (networkId) => unwrap(bridge.wifi.listLocations({ networkId })),
    listSsids: (networkId) => unwrap(bridge.wifi.listSsids({ networkId })),
    addSsid: (input) => unwrap(bridge.wifi.addSsid(input)),
    updateSsid: (ssidId, patch) => unwrap(bridge.wifi.updateSsid({ ssidId, ...patch })),
    removeSsid: (ssidId) => unwrap(bridge.wifi.removeSsid({ ssidId })),
    listApprovals: (networkId) => unwrap(bridge.wifi.listApprovals({ networkId })),
    approveBssid: (input) => unwrap(bridge.wifi.approveBssid(input)),
    removeApproval: (approvalId) => unwrap(bridge.wifi.removeApproval({ approvalId })),
    analysis: ({ networkId = null, scanId = null }) => unwrap(bridge.wifi.analysis({ networkId, scanId })),
    exportScan: (scanId, format, anonymize) => unwrap(bridge.wifi.exportScan({ scanId, format, anonymize })),
    exportCoverage: (networkId, format, anonymize) => unwrap(bridge.wifi.exportCoverage({ networkId, format, anonymize })),
    onEvent: (callback) => bridge.wifi.onEvent(callback),
  }),
  /** Informe para el cliente (fase 14, 14.5): borrador por red, vista previa y generación. */
  report: Object.freeze({
    getContext: (networkId) => unwrap(bridge.report.getContext({ networkId })),
    listCandidates: (period) => unwrap(bridge.report.listCandidates({ period })),
    saveDraft: (networkId, options, conclusions) => unwrap(bridge.report.saveDraft({ networkId, options, conclusions })),
    preview: (networkId, options, conclusions) => unwrap(bridge.report.preview({ networkId, options, conclusions })),
    /** @param {'pdf'|'markdown'|'json'} format */
    generate: (networkId, options, conclusions, format) => unwrap(bridge.report.generate({ networkId, options, conclusions, format })),
    listGenerated: (networkId) => unwrap(bridge.report.listGenerated({ networkId })),
  }),
  /** Credenciales SNMP (bloque 11): el secreto se envía al crear o cambiar y nunca vuelve. */
  snmp: Object.freeze({
    getStorage: () => unwrap(bridge.snmp.getStorage()),
    listCredentials: (networkId) => unwrap(bridge.snmp.listCredentials({ networkId })),
    createCredential: (input) => unwrap(bridge.snmp.createCredential(input)),
    updateCredential: (input) => unwrap(bridge.snmp.updateCredential(input)),
    deleteCredential: (id) => unwrap(bridge.snmp.deleteCredential({ id })),
  }),
  /** APIs de los equipos (15.8.2): credenciales (el secreto nunca vuelve) y huellas TLS aceptadas. */
  intel: Object.freeze({
    getApiStorage: () => unwrap(bridge.intel.getApiStorage()),
    listApiCredentials: (networkId) => unwrap(bridge.intel.listApiCredentials({ networkId })),
    createApiCredential: (input) => unwrap(bridge.intel.createApiCredential(input)),
    updateApiCredential: (input) => unwrap(bridge.intel.updateApiCredential(input)),
    deleteApiCredential: (id) => unwrap(bridge.intel.deleteApiCredential({ id })),
    listTlsPins: (networkId) => unwrap(bridge.intel.listTlsPins({ networkId })),
    probeCertificate: (input) => unwrap(bridge.intel.probeCertificate(input)),
    acceptTlsPin: (input) => unwrap(bridge.intel.acceptTlsPin(input)),
  }),
});
