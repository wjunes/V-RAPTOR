import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { JobManager } from '../../src/main/jobs.js';
import { createInternetTestService, DAILY_LIMIT } from '../../src/main/internet-test.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createInternetTestsRepository, toRow } from '../../src/persistence/internet-tests.js';

const RESULT = {
  provider: 'mlab-ndt7',
  status: 'completed',
  startedAt: '2026-11-26T15:00:00.000Z',
  durationMs: 25000,
  server: { machine: 'mlab1-eze01.mlab-oti.measurement-lab.org', site: 'eze01', city: 'Buenos Aires', country: 'AR' },
  latency: { method: 'tcp-connect', samples: [12, 13], failures: 0, port: 443, count: 2, medianMs: 12.5, jitterMs: 1 },
  download: { mbps: 197.1234, serverMbps: 203, minRttMs: 11.46, retransPct: 6.66, samples: [{ t: 250, mbps: 100.12345 }] },
  upload: { mbps: 35.4, clientMbps: 41.1, method: 'server-tcpinfo-bytes-received', samples: [{ t: 250, mbps: 30 }] },
  errors: { download: null, upload: null },
  warnings: [],
};

/** utilityProcess simulado: responde según `script`. */
function fakeFork(script) {
  const children = [];
  const fork = () => {
    const child = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      setImmediate(() => child.emit('exit', null));
    };
    child.postMessage = (msg) => setImmediate(() => script(child, msg));
    children.push(child);
    return child;
  };
  return { fork, children };
}

function setup({ script, consent = '2026-11-26T14:00:00.000Z', now } = {}) {
  const db = openDatabase(':memory:');
  const repo = createInternetTestsRepository(db);
  let s = { mlabConsentAt: consent };
  const settings = { get: () => s, update: (p) => (s = { ...s, ...p }) };
  const events = [];
  const { fork, children } = fakeFork(script ?? ((c) => c.emit('message', { type: 'result', result: RESULT })));
  const service = createInternetTestService({
    jobs: new JobManager({ maxConcurrent: 1 }),
    fork,
    workerPath: 'worker.js',
    repo,
    settings,
    networkInfo: { getSnapshot: async () => ({ primaryIndex: 3, adapters: [{ index: 3, name: 'Wi-Fi', type: 'wifi' }] }) },
    broadcast: (channel, payload) => events.push({ channel, ...payload }),
    identity: { clientName: 'v-raptor', clientVersion: '0.1.0', userAgent: 'v-raptor/0.1.0' },
    now,
  });
  const finished = () =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const f = events.find((e) => e.type === 'finished');
        if (f) {
          clearInterval(t);
          resolve(f);
        }
      }, 5);
    });
  return { service, repo, events, children, finished, settings: () => s, db };
}

test('exige consentimiento antes de medir', () => {
  const { service } = setup({ consent: null });
  assert.throws(() => service.start({ selection: { mode: 'auto' } }), (e) => e.code === 'E_CONSENT_REQUIRED');
});

test('setConsent guarda la fecha y permite retirarlo', () => {
  const { service, settings } = setup({ consent: null, now: () => new Date('2026-11-26T16:00:00Z') });
  assert.equal(service.setConsent(true).consentAt, '2026-11-26T16:00:00.000Z');
  assert.equal(settings().mlabConsentAt, '2026-11-26T16:00:00.000Z');
  assert.equal(service.setConsent(false).consentAt, null);
});

test('prueba completa: reenvía eventos, guarda el registro con la interfaz y lo informa', async () => {
  const { service, events, finished, repo } = setup({
    script: (c, msg) => {
      assert.equal(msg.type, 'run');
      assert.deepEqual(msg.params.selection, { mode: 'auto' });
      assert.equal(msg.params.identity.clientName, 'v-raptor');
      c.emit('message', { type: 'event', event: { type: 'phase', phase: 'download' } });
      c.emit('message', { type: 'result', result: RESULT });
    },
  });
  const { jobId } = service.start({ selection: { mode: 'auto' } });
  const f = await finished();
  assert.ok(events.some((e) => e.channel === 'internet:event' && e.jobId === jobId && e.type === 'phase'));
  assert.equal(f.status, 'completed');
  assert.equal(f.record.downloadMbps, 197.123);
  assert.equal(f.record.uploadMbps, 35.4);
  assert.equal(f.record.latencyMs, 12.5);
  assert.equal(f.record.packetLossPct, null);
  assert.equal(f.record.interfaceName, 'Wi-Fi');
  assert.equal(f.record.serverSite, 'eze01');
  assert.deepEqual(f.record.details.download.samples, [[250, 100.123]]);
  assert.equal(repo.recent().length, 1);
  assert.equal(service.getState().lastValid.id, f.record.id);
});

test('error del worker → registro fallido con el mensaje', async () => {
  const { service, finished, repo } = setup({
    script: (c) => c.emit('message', { type: 'error', error: { code: 'E_SERVER_UNREACHABLE', message: 'No se pudo contactar al servicio de localización de M-Lab.' } }),
  });
  service.start({ selection: { mode: 'auto' } });
  const f = await finished();
  assert.equal(f.status, 'failed');
  assert.equal(f.record.errorCode, 'E_SERVER_UNREACHABLE');
  assert.equal(repo.lastValid(), null, 'una prueba fallida no cuenta como última medición válida');
});

test('cancelar termina el proceso de medición y guarda la prueba como cancelada', async () => {
  const { service, finished, children } = setup({ script: () => {} });
  const { jobId } = service.start({ selection: { mode: 'auto' } });
  assert.equal(service.getState().runningJobId, jobId);
  assert.throws(() => service.start({ selection: { mode: 'auto' } }), (e) => e.code === 'E_BUSY');
  assert.deepEqual(service.cancel(jobId), { cancelled: true });
  const f = await finished();
  assert.equal(f.status, 'cancelled');
  assert.equal(children[0].killed, true);
  assert.equal(service.getState().runningJobId, null);
});

test('una prueba cancelada después de contactar el servidor lo registra y cuenta para el límite', async () => {
  const { service, finished } = setup({
    script: (c) => c.emit('message', { type: 'event', event: { type: 'server', server: RESULT.server } }),
  });
  const { jobId } = service.start({ selection: { mode: 'auto' } });
  await new Promise((r) => setTimeout(r, 20));
  service.cancel(jobId);
  const f = await finished();
  assert.equal(f.status, 'cancelled');
  assert.equal(f.record.serverMachine, RESULT.server.machine);
  assert.equal(service.getState().dailyCount, 1);
});

test('si el proceso de medición muere, la prueba falla con E_PROCESS_FAILED', async () => {
  const { service, finished } = setup({ script: (c) => c.emit('exit', 1) });
  service.start({ selection: { mode: 'auto' } });
  const f = await finished();
  assert.equal(f.status, 'failed');
  assert.equal(f.error.code, 'E_PROCESS_FAILED');
});

test(`límite de ${DAILY_LIMIT} pruebas en 24 h (solo cuentan las que contactaron un servidor)`, () => {
  const now = () => new Date('2026-11-26T18:00:00Z');
  const { service, repo } = setup({ now });
  for (let i = 0; i < DAILY_LIMIT; i++) repo.save(toRow({ result: { ...RESULT, startedAt: '2026-11-26T10:00:00.000Z' }, iface: null }));
  repo.save(toRow({ result: null, error: { code: 'E_SERVER_UNREACHABLE', message: 'x' }, status: 'failed', startedAt: '2026-11-26T11:00:00.000Z', provider: 'mlab-ndt7' }));
  assert.equal(service.getState().dailyCount, DAILY_LIMIT);
  assert.throws(() => service.start({ selection: { mode: 'auto' } }), (e) => e.code === 'E_LIMIT');
});

test('las pruebas de hace más de 24 h no cuentan para el límite', () => {
  const { service, repo } = setup({ now: () => new Date('2026-11-27T18:00:00Z') });
  for (let i = 0; i < DAILY_LIMIT; i++) repo.save(toRow({ result: { ...RESULT, startedAt: '2026-11-26T10:00:00.000Z' } }));
  assert.equal(service.getState().dailyCount, 0);
});
