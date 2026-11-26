/**
 * Punto de entrada del utilityProcess de medición de Internet.
 *
 * Aísla la prueba del proceso principal: la interfaz y el IPC siguen fluidos y,
 * si la medición falla o se cuelga, el proceso principal la termina sin afectar a la app.
 *
 * Mensajes recibidos:  { type: 'run', params }  ·  { type: 'cancel' }
 * Mensajes enviados:   { type: 'event', event } · { type: 'result', result } · { type: 'error', error }
 *
 * params.testServer (solo autoverificación): servidor ndt7 local ws://127.0.0.1 en lugar de Locate.
 */
import { serializeError, ErrorCode, VRaptorError } from '../../core/errors.js';
import { runInternetTest } from './run.js';

const port = process.parentPort;
const controller = new AbortController();
let started = false;

function testServerLocate(testServer) {
  const base = new URL(testServer.baseUrl);
  if (base.protocol !== 'ws:' || base.hostname !== '127.0.0.1') {
    throw new VRaptorError(ErrorCode.FORBIDDEN, { detail: 'servidor de prueba no permitido' });
  }
  return async () => [
    { machine: 'local-selftest', site: null, city: 'Local', country: null, downloadUrl: `${testServer.baseUrl}/ndt/v7/download`, uploadUrl: `${testServer.baseUrl}/ndt/v7/upload` },
  ];
}

port.on('message', ({ data }) => {
  if (data?.type === 'cancel') {
    controller.abort();
    return;
  }
  if (data?.type !== 'run' || started) return;
  started = true;
  const { testServer, clientOptions, ...params } = data.params;
  let deps = {};
  try {
    if (testServer) deps = { locate: testServerLocate(testServer), clientOptions };
  } catch (err) {
    port.postMessage({ type: 'error', error: serializeError(err) });
    return;
  }
  runInternetTest(params, { signal: controller.signal, emit: (event) => port.postMessage({ type: 'event', event }) }, deps).then(
    (result) => port.postMessage({ type: 'result', result }),
    (err) => port.postMessage({ type: 'error', error: serializeError(err) }),
  );
});
