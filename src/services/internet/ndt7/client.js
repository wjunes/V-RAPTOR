/**
 * Cliente ndt7 (protocolo v0.11, https://github.com/m-lab/ndt-server/blob/main/spec/ndt7-protocol.md)
 * sobre la biblioteca `ws`. Se ejecuta en un utilityProcess (ver worker.js).
 *
 * Por qué `ws` y no el WebSocket nativo: el WebSocket que trae Electron 45 (undici 7.30.2)
 * deja de entregar los mensajes entrantes mientras hay envío sostenido. En la subida, eso
 * dejaba al cliente sin las mediciones del servidor (verificado: 1 mensaje en vez de ~45).
 * Ver docs/dependencias.md.
 *
 * Descarga: el servidor envía mensajes binarios aleatorios ~10 s y mediciones JSON.
 *           El cliente cuenta bytes de aplicación; corta por su cuenta a los 13 s.
 * Subida:   el cliente envía mensajes binarios aleatorios durante 10 s, empezando en
 *           8 KiB y duplicando el tamaño cuando es ≤ total/16 (máximo 1 MiB), con control
 *           de búfer (bufferedAmount) para no acumular datos en memoria.
 * Errores tras el handshake (EOF, RST) se toleran y se registran como advertencia,
 * como indica el protocolo; errores antes del handshake fallan la prueba.
 */
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { ErrorCode, VRaptorError } from '../../../core/errors.js';
import { nextUploadMessageSize, parseServerMeasurement } from './metrics.js';

export const SUBPROTOCOL = 'net.measurementlab.ndt.v7';

/**
 * Abre la conexión WebSocket. Sin compresión (los datos son aleatorios) y con
 * el límite de mensaje que exige el protocolo (≥ 2^24 bytes).
 */
export function connectWs(url, { userAgent }) {
  const socket = new WebSocket(url, [SUBPROTOCOL], {
    headers: { 'User-Agent': userAgent },
    perMessageDeflate: false,
    maxPayload: 1 << 25,
  });
  // `ws` es un EventEmitter: un 'error' sin listener terminaría el proceso. Los errores
  // se manejan con onerror/onclose mientras interesan; después se ignoran.
  socket.on('error', () => {});
  return socket;
}

export const DEFAULTS = Object.freeze({
  handshakeTimeoutMs: 10000,
  downloadMaxMs: 13000,
  uploadDurationMs: 10000,
  uploadCloseGraceMs: 3000,
  progressEveryMs: 250,
  initialMessageSize: 1 << 13,
  maxMessageSize: 1 << 20,
  maxBufferedBytes: 8 << 20,
});

function openSocket({ url, userAgent, signal, handshakeTimeoutMs, connect }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new VRaptorError(ErrorCode.CANCELLED));
    let ws;
    try {
      ws = connect(url, { userAgent });
    } catch (err) {
      return reject(new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { detail: err?.message, cause: err }));
    }
    ws.binaryType = 'arraybuffer';
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      ws.onopen = ws.onerror = ws.onclose = null;
    };
    const fail = (error) => {
      cleanup();
      try {
        ws.close();
      } catch {
        /* ya cerrado */
      }
      reject(error);
    };
    const onAbort = () => fail(new VRaptorError(ErrorCode.CANCELLED));
    const timer = setTimeout(
      () => fail(new VRaptorError(ErrorCode.TIMEOUT, { message: 'El servidor de medición no respondió a tiempo.', detail: `handshake > ${handshakeTimeoutMs} ms` })),
      handshakeTimeoutMs,
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    ws.onerror = () => fail(new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'No se pudo conectar con el servidor de medición.', detail: 'error de WebSocket antes del handshake' }));
    ws.onclose = (e) => fail(new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'El servidor de medición rechazó la conexión.', detail: `cierre ${e?.code ?? '?'} antes del handshake` }));
    ws.onopen = () => {
      cleanup();
      if (ws.protocol !== SUBPROTOCOL) {
        ws.close();
        reject(new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'El servidor no habla el protocolo ndt7.', detail: `subprotocolo: ${ws.protocol || '(ninguno)'}` }));
        return;
      }
      resolve(ws);
    };
  });
}

/**
 * @returns {Promise<{ numBytes: number, elapsedMs: number, lastServer: object|null, serverMessages: number, samples: Array<{t:number, mbps:number}>, warnings: string[] }>}
 */
export async function runDownload({ url, userAgent, signal, onProgress = () => {}, connect = connectWs, ...opts }) {
  const o = { ...DEFAULTS, ...opts };
  const ws = await openSocket({ url, userAgent, signal, handshakeTimeoutMs: o.handshakeTimeoutMs, connect });
  const t0 = performance.now();
  const elapsed = () => performance.now() - t0;
  let numBytes = 0;
  let lastServer = null;
  let serverMessages = 0;
  const samples = [];
  const warnings = [];

  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearInterval(meter);
      clearTimeout(hardStop);
      signal?.removeEventListener('abort', onAbort);
      ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        /* ya cerrado */
      }
      if (error) reject(error);
      else resolve({ numBytes, elapsedMs: elapsed(), lastServer, serverMessages, samples, warnings });
    };
    const onAbort = () => finish(new VRaptorError(ErrorCode.CANCELLED));
    signal?.addEventListener('abort', onAbort, { once: true });

    const meter = setInterval(() => {
      const t = elapsed();
      const sample = { t: Math.round(t), mbps: (numBytes * 8) / (t / 1000) / 1e6 };
      samples.push(sample);
      onProgress(sample);
    }, o.progressEveryMs);
    const hardStop = setTimeout(() => {
      warnings.push('El servidor no cerró la descarga; el cliente la terminó a los 13 s.');
      finish();
    }, o.downloadMaxMs);

    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        numBytes += Buffer.byteLength(e.data);
        const m = parseServerMeasurement(e.data);
        if (m) {
          lastServer = m;
          serverMessages++;
        }
      } else {
        numBytes += e.data.byteLength;
      }
    };
    ws.onerror = () => warnings.push('Error de conexión durante la descarga (se conservan los datos recibidos).');
    ws.onclose = (e) => {
      if (e.code !== 1000 && e.code !== 1005) warnings.push(`La descarga terminó con cierre ${e.code}.`);
      finish();
    };
  });
}

/**
 * @returns {Promise<{ numBytes: number, elapsedMs: number, lastServer: object|null, serverMessages: number, samples: Array<{t:number, mbps:number}>, warnings: string[], maxMessageSizeUsed: number }>}
 */
export async function runUpload({ url, userAgent, signal, onProgress = () => {}, connect = connectWs, ...opts }) {
  const o = { ...DEFAULTS, ...opts };
  const ws = await openSocket({ url, userAgent, signal, handshakeTimeoutMs: o.handshakeTimeoutMs, connect });
  const payload = randomBytes(o.maxMessageSize);
  const t0 = performance.now();
  const elapsed = () => performance.now() - t0;
  let queued = 0;
  let size = o.initialMessageSize;
  let maxUsed = size;
  let lastServer = null;
  let serverMessages = 0;
  let sending = true;
  const samples = [];
  const warnings = [];
  const drained = () => Math.max(0, queued - (ws.bufferedAmount ?? 0));

  return new Promise((resolve, reject) => {
    let done = false;
    let sendTimer = null;
    let graceTimer = null;
    let numBytesAtStop = null;
    let elapsedAtStop = null;

    const finish = (error) => {
      if (done) return;
      done = true;
      sending = false;
      clearTimeout(sendTimer);
      clearTimeout(stopTimer);
      clearTimeout(graceTimer);
      clearInterval(meter);
      signal?.removeEventListener('abort', onAbort);
      ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {
        /* ya cerrado */
      }
      if (error) reject(error);
      else
        resolve({
          numBytes: numBytesAtStop ?? drained(),
          elapsedMs: elapsedAtStop ?? elapsed(),
          lastServer,
          serverMessages,
          samples,
          warnings,
          maxMessageSizeUsed: maxUsed,
        });
    };
    const onAbort = () => finish(new VRaptorError(ErrorCode.CANCELLED));
    signal?.addEventListener('abort', onAbort, { once: true });

    const pump = () => {
      if (!sending || ws.readyState !== 1) return;
      while (sending && ws.bufferedAmount < o.maxBufferedBytes) {
        ws.send(payload.subarray(0, size));
        queued += size;
        size = nextUploadMessageSize(size, queued, o.maxMessageSize);
        maxUsed = Math.max(maxUsed, size);
      }
      sendTimer = setTimeout(pump, 1);
    };

    // Progreso en vivo con la tasa que informa el servidor (bytes realmente recibidos).
    // El conteo del cliente exagera al principio: el sistema operativo acepta varios MB en el
    // búfer del socket al instante y bufferedAmount no los ve. Sin medición del servidor, no se informa.
    const meter = setInterval(() => {
      if (!lastServer?.bytesReceived || !lastServer.elapsedUs) return;
      const sample = { t: Math.round(lastServer.elapsedUs / 1000), mbps: (lastServer.bytesReceived * 8) / lastServer.elapsedUs };
      if (samples.at(-1)?.t === sample.t) return;
      samples.push(sample);
      onProgress(sample);
    }, o.progressEveryMs);

    // A los 10 s se deja de enviar; se espera el cierre del servidor (con su última medición).
    const stopTimer = setTimeout(() => {
      sending = false;
      numBytesAtStop = drained();
      elapsedAtStop = elapsed();
      try {
        ws.close(1000);
      } catch {
        /* ya cerrado */
      }
      graceTimer = setTimeout(() => finish(), o.uploadCloseGraceMs);
    }, o.uploadDurationMs);

    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') {
        warnings.push('El servidor envió datos binarios durante la subida (no permitido por el protocolo).');
        finish();
        return;
      }
      const m = parseServerMeasurement(e.data);
      if (m) {
        lastServer = m;
        serverMessages++;
      }
    };
    ws.onerror = () => warnings.push('Error de conexión durante la subida (se conservan los datos enviados).');
    ws.onclose = (e) => {
      if (sending && e.code !== 1000) warnings.push(`La subida terminó antes de tiempo (cierre ${e.code}).`);
      if (sending) {
        sending = false;
        numBytesAtStop = drained();
        elapsedAtStop = elapsed();
      }
      finish();
    };

    pump();
  });
}
