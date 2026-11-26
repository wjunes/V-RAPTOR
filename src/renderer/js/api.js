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
  network: Object.freeze({
    getSnapshot: () => unwrap(bridge.network.getSnapshot()),
    checkConnectivity: () => unwrap(bridge.network.checkConnectivity()),
  }),
  settings: Object.freeze({
    get: () => unwrap(bridge.settings.get()),
    /** @param {{ theme?: 'system'|'light'|'dark', contractedDownloadMbps?: number|null, contractedUploadMbps?: number|null }} patch */
    update: (patch) => unwrap(bridge.settings.update(patch)),
  }),
});
