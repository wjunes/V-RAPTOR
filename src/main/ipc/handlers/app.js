/**
 * Canales generales de la aplicación.
 * app:getInfo — versiones reales del runtime y del sistema operativo.
 */
import os from 'node:os';
import { none, object, oneOf } from '../../../core/validation.js';

/** Únicas URL externas que la interfaz puede abrir (en el navegador del sistema). */
export const EXTERNAL_LINKS = Object.freeze([
  'https://www.measurementlab.net/privacy/',
  'https://www.measurementlab.net/aup/',
  'https://www.measurementlab.net/about/',
]);

/**
 * @param {ReturnType<import('../router.js').createIpcRouter>} router
 * @param {{ name: string, version: string, isPackaged: boolean }} appMeta
 * @param {{ openExternal?: (url: string) => Promise<void> }} [deps]
 */
export function registerAppHandlers(router, appMeta, { openExternal = async () => {} } = {}) {
  router.register('app:openExternal', {
    validate: object({ url: oneOf(EXTERNAL_LINKS) }),
    handler: async ({ url }) => {
      await openExternal(url);
      return true;
    },
  });
  router.register('app:getInfo', {
    validate: none(),
    handler: () => ({
      name: appMeta.name,
      version: appMeta.version,
      isPackaged: appMeta.isPackaged,
      electron: process.versions.electron ?? null,
      node: process.versions.node,
      chrome: process.versions.chrome ?? null,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
    }),
  });
}
