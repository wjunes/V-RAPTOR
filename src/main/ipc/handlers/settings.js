/**
 * settings:get    — configuración actual.
 * settings:update — actualización parcial validada; devuelve la configuración resultante.
 */
import { none } from '../../../core/validation.js';
import { validateSettingsPatch } from '../../settings.js';

export function registerSettingsHandlers(router, store) {
  router.register('settings:get', { validate: none(), handler: () => store.get() });
  router.register('settings:update', { validate: validateSettingsPatch, handler: (patch) => store.update(patch) });
}
