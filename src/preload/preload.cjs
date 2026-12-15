/**
 * Preload de V-RAPTOR (CommonJS: los preloads con sandbox no admiten ESM).
 *
 * Única superficie expuesta al renderer: window.vraptor.
 * - Cada función invoca un canal con nombre fijo; el renderer no puede elegir canales.
 * - No se exponen ipcRenderer, require, process ni ningún objeto de Node/Electron.
 * - Las respuestas llegan como sobre { ok, data | error } y se desempaquetan en renderer/js/api.js.
 *
 * Mantener sincronizada la lista de canales con los handlers del main
 * (tests/unit/preload-channels.test.js lo verifica).
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (arg) =>
  arg === undefined ? ipcRenderer.invoke(channel) : ipcRenderer.invoke(channel, arg);

/**
 * Suscripción a un canal de eventos fijo. El callback recibe solo los datos
 * (nunca el objeto IpcRendererEvent). Devuelve la función para desuscribirse.
 */
const subscribe = (channel) => (callback) => {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const api = Object.freeze({
  app: Object.freeze({
    getInfo: invoke('app:getInfo'),
    openExternal: invoke('app:openExternal'),
  }),
  diag: Object.freeze({
    getState: invoke('diag:getState'),
    run: invoke('diag:run'),
    cancel: invoke('diag:cancel'),
    onEvent: subscribe('diag:event'),
  }),
  history: Object.freeze({
    list: invoke('history:list'),
    get: invoke('history:get'),
    delete: invoke('history:delete'),
    export: invoke('history:export'),
  }),
  internet: Object.freeze({
    getState: invoke('internet:getState'),
    setConsent: invoke('internet:setConsent'),
    listServers: invoke('internet:listServers'),
    start: invoke('internet:start'),
    cancel: invoke('internet:cancel'),
    onEvent: subscribe('internet:event'),
  }),
  lan: Object.freeze({
    getState: invoke('lan:getState'),
    chooseIperf: invoke('lan:chooseIperf'),
    clearIperf: invoke('lan:clearIperf'),
    startClient: invoke('lan:startClient'),
    startServer: invoke('lan:startServer'),
    cancel: invoke('lan:cancel'),
    onEvent: subscribe('lan:event'),
  }),
  network: Object.freeze({
    getSnapshot: invoke('network:getSnapshot'),
    checkConnectivity: invoke('network:checkConnectivity'),
  }),
  settings: Object.freeze({
    get: invoke('settings:get'),
    update: invoke('settings:update'),
  }),
  topo: Object.freeze({
    getState: invoke('topo:getState'),
    suggestScopes: invoke('topo:suggestScopes'),
    previewScope: invoke('topo:previewScope'),
    start: invoke('topo:start'),
    cancel: invoke('topo:cancel'),
    listNetworks: invoke('topo:listNetworks'),
    createNetwork: invoke('topo:createNetwork'),
    updateNetwork: invoke('topo:updateNetwork'),
    deleteNetwork: invoke('topo:deleteNetwork'),
    listDevices: invoke('topo:listDevices'),
    listRuns: invoke('topo:listRuns'),
    getMap: invoke('topo:getMap'),
    exportMap: invoke('topo:exportMap'),
    getSegmentation: invoke('topo:getSegmentation'),
    saveSegment: invoke('topo:saveSegment'),
    deleteSegment: invoke('topo:deleteSegment'),
    updateDevice: invoke('topo:updateDevice'),
    listProfiles: invoke('topo:listProfiles'),
    updateProfile: invoke('topo:updateProfile'),
    resetProfile: invoke('topo:resetProfile'),
    listProposals: invoke('topo:listProposals'),
    createProposal: invoke('topo:createProposal'),
    getProposal: invoke('topo:getProposal'),
    updateProposal: invoke('topo:updateProposal'),
    validateProposal: invoke('topo:validateProposal'),
    saveProposalVersion: invoke('topo:saveProposalVersion'),
    suggestAddressing: invoke('topo:suggestAddressing'),
    suggestAssignment: invoke('topo:suggestAssignment'),
    getSecurity: invoke('topo:getSecurity'),
    getProposalSecurity: invoke('topo:getProposalSecurity'),
    simulate: invoke('topo:simulate'),
    acceptProposal: invoke('topo:acceptProposal'),
    withdrawAcceptance: invoke('topo:withdrawAcceptance'),
    generatePlan: invoke('topo:generatePlan'),
    listPlans: invoke('topo:listPlans'),
    getPlan: invoke('topo:getPlan'),
    exportPlan: invoke('topo:exportPlan'),
    exportArchitecture: invoke('topo:exportArchitecture'),
    exportTable: invoke('topo:exportTable'),
    setFindingStatus: invoke('topo:setFindingStatus'),
    getIntel: invoke('topo:getIntel'),
    setDiscrepancyStatus: invoke('topo:setDiscrepancyStatus'),
    startIsolation: invoke('topo:startIsolation'),
    startSnmp: invoke('topo:startSnmp'),
    listSnmpRuns: invoke('topo:listSnmpRuns'),
    getSnmpRun: invoke('topo:getSnmpRun'),
    startApi: invoke('topo:startApi'),
    listApiRuns: invoke('topo:listApiRuns'),
    getApiRun: invoke('topo:getApiRun'),
    compareRuns: invoke('topo:compareRuns'),
    listBaseline: invoke('topo:listBaseline'),
    approveBaseline: invoke('topo:approveBaseline'),
    removeBaseline: invoke('topo:removeBaseline'),
    listEvents: invoke('topo:listEvents'),
    setEventStatus: invoke('topo:setEventStatus'),
    getMonitorSummary: invoke('topo:getMonitorSummary'),
    exportComparison: invoke('topo:exportComparison'),
    listSchedules: invoke('topo:listSchedules'),
    createSchedule: invoke('topo:createSchedule'),
    updateSchedule: invoke('topo:updateSchedule'),
    deleteSchedule: invoke('topo:deleteSchedule'),
    onEvent: subscribe('topo:event'),
  }),
  wifi: Object.freeze({
    getState: invoke('wifi:getState'),
    scan: invoke('wifi:scan'),
    cancel: invoke('wifi:cancel'),
    listScans: invoke('wifi:listScans'),
    getScan: invoke('wifi:getScan'),
    deleteScan: invoke('wifi:deleteScan'),
    listLocations: invoke('wifi:listLocations'),
    listSsids: invoke('wifi:listSsids'),
    addSsid: invoke('wifi:addSsid'),
    updateSsid: invoke('wifi:updateSsid'),
    removeSsid: invoke('wifi:removeSsid'),
    listApprovals: invoke('wifi:listApprovals'),
    approveBssid: invoke('wifi:approveBssid'),
    removeApproval: invoke('wifi:removeApproval'),
    analysis: invoke('wifi:analysis'),
    exportScan: invoke('wifi:exportScan'),
    exportCoverage: invoke('wifi:exportCoverage'),
    onEvent: subscribe('wifi:event'),
  }),
  report: Object.freeze({
    getContext: invoke('report:getContext'),
    listCandidates: invoke('report:listCandidates'),
    saveDraft: invoke('report:saveDraft'),
    preview: invoke('report:preview'),
    generate: invoke('report:generate'),
    listGenerated: invoke('report:listGenerated'),
  }),
  snmp: Object.freeze({
    getStorage: invoke('snmp:getStorage'),
    listCredentials: invoke('snmp:listCredentials'),
    createCredential: invoke('snmp:createCredential'),
    updateCredential: invoke('snmp:updateCredential'),
    deleteCredential: invoke('snmp:deleteCredential'),
  }),
  intel: Object.freeze({
    getApiStorage: invoke('intel:getApiStorage'),
    listApiCredentials: invoke('intel:listApiCredentials'),
    createApiCredential: invoke('intel:createApiCredential'),
    updateApiCredential: invoke('intel:updateApiCredential'),
    deleteApiCredential: invoke('intel:deleteApiCredential'),
    listTlsPins: invoke('intel:listTlsPins'),
    probeCertificate: invoke('intel:probeCertificate'),
    acceptTlsPin: invoke('intel:acceptTlsPin'),
  }),
});

contextBridge.exposeInMainWorld('vraptor', api);
