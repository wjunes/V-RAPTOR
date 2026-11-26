/**
 * Canales de la prueba de Internet.
 *  internet:getState     consentimiento, conteo diario, prueba en curso, últimos resultados
 *  internet:setConsent   { accepted }
 *  internet:listServers  servidores M-Lab cercanos (sin tokens: solo para elegir)
 *  internet:start        { selection: { mode: 'auto' } | { mode: 'manual', machine, site } } → { jobId }
 *  internet:cancel       { jobId }
 * Los eventos de progreso llegan por 'internet:event' (ver preload).
 */
import { boolean, none, nullable, object, oneOf, string } from '../../../core/validation.js';

const machine = string({ minLength: 3, maxLength: 253, pattern: /^[a-z0-9][a-z0-9.-]*$/i });
const site = nullable(string({ maxLength: 8, pattern: /^[a-z]{3}\d{2}$/ }));
const auto = object({ mode: oneOf(['auto']) });
const manual = object({ mode: oneOf(['manual']), machine, site });

function selection(value, path) {
  return value?.mode === 'manual' ? manual(value, path) : auto(value, path);
}

const jobId = string({ minLength: 36, maxLength: 36, pattern: /^[0-9a-f-]{36}$/ });

export function registerInternetHandlers(router, { service, listServers }) {
  router.register('internet:getState', { validate: none(), handler: () => service.getState() });
  router.register('internet:setConsent', { validate: object({ accepted: boolean() }), handler: ({ accepted }) => service.setConsent(accepted) });
  router.register('internet:listServers', {
    validate: none(),
    handler: async () => (await listServers()).map(({ machine: m, site: s, city, country }) => ({ machine: m, site: s, city, country })),
  });
  router.register('internet:start', { validate: object({ selection }), handler: (input) => service.start(input) });
  router.register('internet:cancel', { validate: object({ jobId }), handler: (input) => service.cancel(input.jobId) });
}
