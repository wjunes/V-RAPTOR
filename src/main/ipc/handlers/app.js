/**
 * Canales generales de la aplicación.
 * app:getInfo — versiones reales del runtime y del sistema operativo.
 */
import os from 'node:os';
import { none } from '../../../core/validation.js';

/**
 * @param {ReturnType<import('../router.js').createIpcRouter>} router
 * @param {{ name: string, version: string, isPackaged: boolean }} appMeta
 */
export function registerAppHandlers(router, appMeta) {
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
