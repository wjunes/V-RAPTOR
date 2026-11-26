/**
 * Servidor ndt7 mínimo para pruebas (ws:// sin TLS, solo loopback).
 *
 * Implementa lo necesario del protocolo ndt7 v0.11 y de RFC 6455 para ejercitar
 * el cliente de V-RAPTOR sin depender de M-Lab:
 *  - /ndt/v7/download: envía mensajes binarios aleatorios y mediciones JSON (TCPInfo).
 *  - /ndt/v7/upload: cuenta los bytes recibidos y envía mediciones JSON.
 *  - Exige el subprotocolo net.measurementlab.ndt.v7 y registra User-Agent y parámetros.
 * También sirve para medir el techo de rendimiento del cliente por loopback.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const SUBPROTOCOL = 'net.measurementlab.ndt.v7';

function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

const closeFrame = (code = 1000) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(code);
  return frame(0x8, b);
};

/** Parser incremental de tramas enmascaradas del cliente. */
function createParser(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(off + maskLen + len);
      onFrame(opcode, payload);
    }
  };
}

/**
 * @param {object} [opts]
 * @param {number} [opts.durationMs]          duración de cada prueba
 * @param {number} [opts.chunkSize]           tamaño de los mensajes binarios de descarga
 * @param {number} [opts.measurementEveryMs]
 * @param {number} [opts.minRttUs]            MinRTT informado (µs)
 * @param {'normal'|'reject-upgrade'|'stall'|'abort-midway'} [opts.behavior]
 */
export async function startFakeNdt7Server({ durationMs = 1500, chunkSize = 1 << 16, measurementEveryMs = 250, minRttUs = 12000, behavior = 'normal' } = {}) {
  const requests = [];
  const sockets = new Set();
  const random = crypto.randomBytes(chunkSize);
  const server = http.createServer((_req, res) => res.writeHead(404).end());

  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const url = new URL(req.url, 'http://localhost');
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), userAgent: req.headers['user-agent'], protocol: req.headers['sec-websocket-protocol'] });

    const protocols = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim());
    if (behavior === 'reject-upgrade' || !protocols.includes(SUBPROTOCOL) || !['/ndt/v7/download', '/ndt/v7/upload'].includes(url.pathname)) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    if (behavior === 'stall') return; // nunca responde al handshake

    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${SUBPROTOCOL}\r\n\r\n`);
    socket.setNoDelay(true);

    const start = process.hrtime.bigint();
    const elapsedUs = () => Number((process.hrtime.bigint() - start) / 1000n);
    let received = 0;
    let sent = 0;
    let closed = false;
    const measurement = () =>
      frame(
        0x1,
        Buffer.from(
          JSON.stringify({
            ConnectionInfo: { Client: `${socket.remoteAddress}:${socket.remotePort}`, Server: `127.0.0.1:${server.address().port}`, UUID: 'fake-uuid-1234' },
            Origin: 'server',
            Test: url.pathname.endsWith('download') ? 'download' : 'upload',
            TCPInfo: { ElapsedTime: elapsedUs(), BytesAcked: sent, BytesSent: sent, BytesRetrans: Math.floor(sent * 0.001), BytesReceived: received, MinRTT: minRttUs, RTT: minRttUs + 3000, RTTVar: 1500 },
          }),
        ),
      );
    const finish = () => {
      if (closed) return;
      closed = true;
      clearInterval(meter);
      clearTimeout(stopTimer);
      if (!socket.destroyed) {
        socket.write(measurement());
        socket.end(closeFrame());
      }
    };
    const meter = setInterval(() => !closed && !socket.destroyed && socket.write(measurement()), measurementEveryMs);
    const stopTimer = setTimeout(finish, durationMs);

    socket.on('data', createParser((opcode, payload) => {
      if (opcode === 0x2) received += payload.length;
      else if (opcode === 0x8) finish();
      else if (opcode === 0x9 && !socket.destroyed) socket.write(frame(0xa, payload));
    }));

    if (url.pathname.endsWith('download')) {
      const pump = () => {
        while (!closed && !socket.destroyed) {
          if (behavior === 'abort-midway' && elapsedUs() > (durationMs * 1000) / 2) {
            closed = true;
            clearInterval(meter);
            clearTimeout(stopTimer);
            socket.destroy();
            return;
          }
          sent += random.length;
          if (!socket.write(frame(0x2, random))) {
            socket.once('drain', pump);
            return;
          }
        }
      };
      setImmediate(pump);
    }
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    port,
    baseUrl: `ws://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}
