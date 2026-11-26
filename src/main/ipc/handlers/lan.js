/**
 * Canales de la medición LAN (iperf3).
 *  lan:getState      iperf3 configurado, prueba en curso, últimos resultados
 *  lan:chooseIperf   abre el diálogo nativo para elegir iperf3.exe (la interfaz no envía rutas)
 *  lan:clearIperf    olvida la ruta configurada
 *  lan:startClient   { host, port, protocol, direction, durationS, streams, udpMbps } → { jobId }
 *  lan:startServer   { port } → { jobId }
 *  lan:cancel        { jobId }
 * Eventos: 'lan:event' (ver preload).
 */
import { integer, none, nullable, number, object, oneOf, optional, string } from '../../../core/validation.js';

const jobId = string({ minLength: 36, maxLength: 36, pattern: /^[0-9a-f-]{36}$/ });

export const validateClient = object({
  host: string({ minLength: 1, maxLength: 253, pattern: /^[A-Za-z0-9.:%-]+$/ }),
  port: integer({ min: 1, max: 65535 }),
  protocol: oneOf(['tcp', 'udp']),
  direction: oneOf(['upload', 'download']),
  durationS: integer({ min: 1, max: 60 }),
  streams: integer({ min: 1, max: 8 }),
  udpMbps: optional(nullable(number({ min: 0.1, max: 10000 }))),
});

export function registerLanHandlers(router, service) {
  router.register('lan:getState', { validate: none(), handler: () => service.getState() });
  router.register('lan:chooseIperf', { validate: none(), handler: () => service.chooseIperf() });
  router.register('lan:clearIperf', { validate: none(), handler: () => service.clearIperf() });
  router.register('lan:startClient', { validate: validateClient, handler: (input) => service.startClient(input) });
  router.register('lan:startServer', { validate: object({ port: integer({ min: 1024, max: 65535 }) }), handler: (input) => service.startServer(input) });
  router.register('lan:cancel', { validate: object({ jobId }), handler: (input) => service.cancel(input.jobId) });
}
