/**
 * network:getSnapshot       — información de adaptadores reportada por Windows.
 * network:checkConnectivity — comprobación ligera de Internet (DNS + TCP 443), medida por V-RAPTOR.
 */
import { none } from '../../../core/validation.js';

export function registerNetworkHandlers(router, { networkInfo, connectivity }) {
  router.register('network:getSnapshot', { validate: none(), handler: () => networkInfo.getSnapshot() });
  router.register('network:checkConnectivity', { validate: none(), handler: () => connectivity.check() });
}
