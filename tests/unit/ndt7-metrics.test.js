import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  latencyStats,
  mbps,
  nextUploadMessageSize,
  parseServerMeasurement,
  retransmissionPct,
  summarizeDownload,
  summarizeUpload,
} from '../../src/services/internet/ndt7/metrics.js';

test('mbps: bits por segundo / 10^6', () => {
  assert.equal(mbps(125_000_000, 10), 100);
  assert.equal(mbps(0, 10), 0);
  for (const [b, s] of [[1, 0], [-1, 1], [NaN, 1], [1, NaN]]) assert.equal(mbps(b, s), null);
});

test('parseServerMeasurement: campos opcionales y JSON inválido', () => {
  const m = parseServerMeasurement(JSON.stringify({ ConnectionInfo: { UUID: 'u', Client: 'c:1', Server: 's:2' }, TCPInfo: { ElapsedTime: 1e6, MinRTT: 11000, BytesAcked: 5, BytesReceived: 6, BytesSent: 100, BytesRetrans: 7 } }));
  assert.deepEqual(m, { elapsedUs: 1e6, minRttUs: 11000, rttUs: null, rttVarUs: null, bytesAcked: 5, bytesReceived: 6, bytesSent: 100, bytesRetrans: 7, uuid: 'u', client: 'c:1', server: 's:2' });
  assert.equal(parseServerMeasurement('no json'), null);
  assert.equal(parseServerMeasurement('42'), null);
  const empty = parseServerMeasurement('{}');
  assert.equal(empty.minRttUs, null);
  assert.equal(parseServerMeasurement('{"AppInfo":{"ElapsedTime":5}}').elapsedUs, 5);
});

test('latencyStats: mediana y jitter (media de |Δ| consecutivos)', () => {
  const s = latencyStats([10, 12, 11, 15, 10]);
  assert.equal(s.count, 5);
  assert.equal(s.medianMs, 11);
  assert.equal(s.minMs, 10);
  assert.equal(s.maxMs, 15);
  assert.equal(s.jitterMs, (2 + 1 + 4 + 5) / 4);
  assert.equal(latencyStats([10, 20]).medianMs, 15);
  assert.equal(latencyStats([7]).jitterMs, null);
  assert.equal(latencyStats([]), null);
  assert.equal(latencyStats([NaN, -1]), null);
});

test('retransmissionPct', () => {
  assert.equal(retransmissionPct({ bytesRetrans: 5, bytesSent: 100 }), 5);
  assert.equal(retransmissionPct({ bytesRetrans: 5, bytesSent: 0 }), null);
  assert.equal(retransmissionPct(null), null);
});

test('summarizeDownload usa bytes del cliente y guarda el valor del servidor como contraste', () => {
  const d = summarizeDownload({ numBytes: 250_000_000, elapsedMs: 10_000, lastServer: { bytesAcked: 260_000_000, elapsedUs: 10_000_000, minRttUs: 11_500, bytesRetrans: 1, bytesSent: 100 } });
  assert.equal(d.mbps, 200);
  assert.equal(d.method, 'client-app-bytes');
  assert.equal(d.serverMbps, 208);
  assert.equal(d.minRttMs, 11.5);
  assert.equal(d.retransPct, 1);
  assert.equal(summarizeDownload({ numBytes: 1, elapsedMs: 1000, lastServer: null }).minRttMs, null);
});

test('summarizeUpload prefiere TCPInfo.BytesReceived del servidor y, si falta, usa el cliente', () => {
  const u = summarizeUpload({ numBytes: 60_000_000, elapsedMs: 10_000, lastServer: { bytesReceived: 50_000_000, elapsedUs: 10_000_000 } });
  assert.equal(u.mbps, 40);
  assert.equal(u.method, 'server-tcpinfo-bytes-received');
  assert.equal(u.clientMbps, 48);
  const f = summarizeUpload({ numBytes: 60_000_000, elapsedMs: 10_000, lastServer: null });
  assert.equal(f.mbps, 48);
  assert.equal(f.method, 'client-app-bytes');
});

test('nextUploadMessageSize: duplica si el tamaño es ≤ total/16, con tope', () => {
  assert.equal(nextUploadMessageSize(8192, 8192, 1 << 20), 8192);
  assert.equal(nextUploadMessageSize(8192, 8192 * 16, 1 << 20), 16384);
  assert.equal(nextUploadMessageSize(1 << 20, 1e12, 1 << 20), 1 << 20);
  assert.equal(nextUploadMessageSize(1 << 19, 1e12, 1 << 20), 1 << 20);
});
