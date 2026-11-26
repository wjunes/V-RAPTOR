/**
 * Cliente ndt7 contra un servidor ndt7 local (tests/helpers/fake-ndt7-server.js).
 * Duraciones acortadas; sin tráfico a Internet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeNdt7Server } from '../helpers/fake-ndt7-server.js';
import { runDownload, runUpload, SUBPROTOCOL } from '../../src/services/internet/ndt7/client.js';
import { measureIdleLatency, runInternetTest } from '../../src/services/internet/run.js';

const UA = 'v-raptor/0.1.0 (test)';
const FAST = { uploadDurationMs: 800, uploadCloseGraceMs: 1500, downloadMaxMs: 4000, progressEveryMs: 100, handshakeTimeoutMs: 1500 };

test('descarga: cuenta bytes, recibe mediciones del servidor y respeta el subprotocolo', async (t) => {
  const srv = await startFakeNdt7Server({ durationMs: 800 });
  t.after(() => srv.close());
  const progress = [];
  const r = await runDownload({ url: `${srv.baseUrl}/ndt/v7/download?access_token=x`, userAgent: UA, onProgress: (p) => progress.push(p), ...FAST });
  assert.ok(r.numBytes > 1_000_000, `bytes: ${r.numBytes}`);
  assert.ok(r.elapsedMs >= 700 && r.elapsedMs < 2500, `duración: ${r.elapsedMs}`);
  assert.ok(r.serverMessages >= 2);
  assert.equal(r.lastServer.minRttUs, 12000);
  assert.ok(progress.length >= 5);
  assert.deepEqual(r.warnings, []);
  assert.equal(srv.requests[0].protocol, SUBPROTOCOL);
  assert.equal(srv.requests[0].userAgent, UA);
  assert.equal(srv.requests[0].query.access_token, 'x');
});

test('subida: envía datos, crece el tamaño de mensaje y usa la medición del servidor', async (t) => {
  const srv = await startFakeNdt7Server({ durationMs: 5000 });
  t.after(() => srv.close());
  // 1,5 s de subida: ~6 mediciones del servidor (cada 250 ms), margen para el umbral de 3 aunque la máquina esté cargada.
  const r = await runUpload({ url: `${srv.baseUrl}/ndt/v7/upload`, userAgent: UA, ...FAST, uploadDurationMs: 1500 });
  assert.ok(r.numBytes > 1_000_000, `bytes: ${r.numBytes}`);
  assert.ok(r.lastServer.bytesReceived > 0);
  assert.ok(r.serverMessages >= 3, `mediciones del servidor durante la subida: ${r.serverMessages}`);
  assert.ok(r.maxMessageSizeUsed > 8192, 'el tamaño de mensaje creció');
  assert.ok(r.maxMessageSizeUsed <= 1 << 20);
});

test('handshake: subprotocolo rechazado, timeout y cancelación', async (t) => {
  const rejecting = await startFakeNdt7Server({ behavior: 'reject-upgrade' });
  const stalling = await startFakeNdt7Server({ behavior: 'stall' });
  t.after(() => Promise.all([rejecting.close(), stalling.close()]));

  await assert.rejects(runDownload({ url: `${rejecting.baseUrl}/ndt/v7/download`, userAgent: UA, ...FAST }), (e) => e.code === 'E_SERVER_UNREACHABLE');
  await assert.rejects(runDownload({ url: `${stalling.baseUrl}/ndt/v7/download`, userAgent: UA, ...FAST, handshakeTimeoutMs: 300 }), (e) => e.code === 'E_TIMEOUT');

  const srv = await startFakeNdt7Server({ durationMs: 5000 });
  t.after(() => srv.close());
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(runDownload({ url: `${srv.baseUrl}/ndt/v7/download`, userAgent: UA, signal: ac.signal, ...FAST }), (e) => e.code === 'E_CANCELLED');
});

test('corte abrupto a mitad de la descarga: se conservan los datos y se advierte', async (t) => {
  const srv = await startFakeNdt7Server({ durationMs: 1000, behavior: 'abort-midway' });
  t.after(() => srv.close());
  const r = await runDownload({ url: `${srv.baseUrl}/ndt/v7/download`, userAgent: UA, ...FAST });
  assert.ok(r.numBytes > 0);
  assert.ok(r.warnings.length > 0);
});

test('latencia en reposo con conexiones TCP reales', async (t) => {
  const srv = await startFakeNdt7Server();
  t.after(() => srv.close());
  const l = await measureIdleLatency({ host: '127.0.0.1', port: srv.port, samples: 5, intervalMs: 10 });
  assert.equal(l.count, 5);
  assert.equal(l.failures, 0);
  assert.ok(l.medianMs >= 0 && l.medianMs < 100);
  assert.ok(l.jitterMs >= 0);
  assert.equal(l.method, 'tcp-connect');
});

test('prueba completa: fases, eventos y resultado', async (t) => {
  // 1,5 s por fase: el progreso de la subida depende de las mediciones del servidor (cada 250 ms),
  // y con fases más cortas puede no llegar ninguna cuando la máquina está cargada.
  const srv = await startFakeNdt7Server({ durationMs: 1500 });
  t.after(() => srv.close());
  const events = [];
  const locate = async () => [
    { machine: 'mlab1-tst01.mlab-oti.measurement-lab.org', site: 'tst01', city: 'Prueba', country: 'UY', downloadUrl: `${srv.baseUrl}/ndt/v7/download`, uploadUrl: `${srv.baseUrl}/ndt/v7/upload` },
  ];
  const result = await runInternetTest(
    { selection: { mode: 'auto' }, identity: { clientName: 'v-raptor', clientVersion: '0.1.0', userAgent: UA } },
    { signal: new AbortController().signal, emit: (e) => events.push(e) },
    { locate, clientOptions: { ...FAST, uploadDurationMs: 1500 } },
  );
  assert.deepEqual(events.filter((e) => e.type === 'phase').map((e) => e.phase), ['locate', 'latency', 'download', 'upload']);
  assert.ok(events.some((e) => e.type === 'progress' && e.direction === 'download'));
  assert.ok(events.some((e) => e.type === 'progress' && e.direction === 'upload'));
  assert.equal(result.status, 'completed');
  assert.equal(result.provider, 'mlab-ndt7');
  assert.equal(result.server.site, 'tst01');
  assert.ok(result.download.mbps > 0);
  assert.ok(result.upload.mbps > 0);
  assert.equal(result.upload.method, 'server-tcpinfo-bytes-received');
  assert.equal(result.download.minRttMs, 12);
  assert.equal(result.latency.count, 10);
  assert.ok(result.durationMs > 0);
});

test('prueba completa: selección manual de un servidor que ya no está → error claro', async () => {
  const locate = async () => [{ machine: 'otro', site: null, downloadUrl: 'ws://x', uploadUrl: 'ws://x' }];
  await assert.rejects(
    runInternetTest(
      { selection: { mode: 'manual', machine: 'mlab9-zzz01.mlab-oti.measurement-lab.org', site: null }, identity: { clientName: 'v', clientVersion: '0', userAgent: UA } },
      { signal: new AbortController().signal, emit: () => {} },
      { locate },
    ),
    (e) => e.code === 'E_SERVER_UNREACHABLE' && /ya no está disponible/.test(e.message),
  );
});

test('prueba completa: cancelación durante la descarga', async (t) => {
  const srv = await startFakeNdt7Server({ durationMs: 5000 });
  t.after(() => srv.close());
  const ac = new AbortController();
  const locate = async () => [{ machine: 'm', site: null, downloadUrl: `${srv.baseUrl}/ndt/v7/download`, uploadUrl: `${srv.baseUrl}/ndt/v7/upload` }];
  const p = runInternetTest(
    { selection: { mode: 'auto' }, identity: { clientName: 'v', clientVersion: '0', userAgent: UA } },
    { signal: ac.signal, emit: (e) => e.type === 'phase' && e.phase === 'download' && setTimeout(() => ac.abort(), 200) },
    { locate, clientOptions: FAST },
  );
  await assert.rejects(p, (e) => e.code === 'E_CANCELLED');
});
