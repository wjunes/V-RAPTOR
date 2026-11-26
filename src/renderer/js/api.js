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
  }),
  settings: Object.freeze({
    get: () => unwrap(bridge.settings.get()),
    /** @param {{ theme?: 'system'|'light'|'dark', contractedDownloadMbps?: number|null, contractedUploadMbps?: number|null }} patch */
    update: (patch) => unwrap(bridge.settings.update(patch)),
  }),
});
