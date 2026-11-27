/**
 * Servicio de diagnóstico con las herramientas REALES del sistema contra 127.0.0.1
 * (Windows: PING.EXE y TRACERT.EXE; Linux: ping y traceroute), y servidores TCP/HTTP
 * locales. Sin tráfico externo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createSafeExec, systemTools } from '../../src/platform/safe-exec.js';
import { JobManager } from '../../src/main/jobs.js';
import { createDiagnosticsService } from '../../src/main/diagnostics.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createDiagnosticsRepository } from '../../src/persistence/diagnostics.js';

// Plataformas con herramientas reales de ping y traceroute.
const realTools = process.platform === 'win32' || process.platform === 'linux';

function setup() {
  const exec = createSafeExec({ tools: realTools ? systemTools() : {} });
  const repo = createDiagnosticsRepository(openDatabase(':memory:'));
  const events = [];
  const service = createDiagnosticsService({
    exec,
    jobs: new JobManager({ maxConcurrent: 1 }),
    repo,
    networkInfo: { getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) },
    connectivity: { check: async () => ({}) },
    broadcast: (channel, payload) => events.push({ channel, ...payload }),
    lookup: async (name) => (name === 'localhost' ? [{ address: '127.0.0.1', family: 4 }] : Promise.reject(Object.assign(new Error(), { code: 'ENOTFOUND' }))),
  });
  const finished = (jobId) =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const f = events.find((e) => e.type === 'finished' && e.jobId === jobId);
        if (f) {
          clearInterval(t);
          resolve(f);
        }
      }, 20);
    });
  return { service, events, finished, exec };
}

test('ping real a 127.0.0.1 (nombre resuelto por V-RAPTOR): progreso, resultado y guardado', { skip: !realTools, timeout: 30000 }, async () => {
  const { service, events, finished } = setup();
  const { jobId } = service.run({ tool: 'ping', params: { host: 'localhost', count: 3, timeoutMs: 1000 } });
  const f = await finished(jobId);
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  const r = f.record.details.result;
  assert.equal(r.ip, '127.0.0.1');
  assert.equal(r.summary.sent, 3);
  assert.equal(r.summary.received, 3);
  assert.equal(r.status, 'ok');
  assert.equal(events.filter((e) => e.type === 'progress' && e.data.kind === 'ping').length, 3);
  assert.equal(f.record.tool, 'ping');
  assert.equal(f.record.outcome, 'ok');
  assert.equal(f.record.target, 'localhost', 'se guarda el destino tal como lo indicó el usuario');
  assert.equal(r.target, 'localhost (127.0.0.1)', 'y el detalle incluye la IP resuelta');
});

test('traceroute real a 127.0.0.1: un salto que es el destino', { skip: !realTools, timeout: 60000 }, async () => {
  const { service, finished } = setup();
  const { jobId } = service.run({ tool: 'traceroute', params: { host: '127.0.0.1', maxHops: 3, timeoutMs: 500 } });
  const f = await finished(jobId);
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  const r = f.record.details.result;
  assert.equal(r.hops.length, 1);
  assert.equal(r.hops[0].ip, '127.0.0.1');
  assert.equal(r.reached, true);
});

test('un nombre que no resuelve falla con E_DNS sin ejecutar ping', { skip: !realTools }, async () => {
  const { service, finished, exec } = setup();
  const { jobId } = service.run({ tool: 'ping', params: { host: 'no-existe.invalid', count: 1, timeoutMs: 500 } });
  const f = await finished(jobId);
  assert.equal(f.status, 'failed');
  assert.equal(f.error.code, 'E_DNS');
  assert.equal(exec.runningCount(), 0);
});

test('TCP: puerto abierto y puerto cerrado reales', async (t) => {
  const server = net.createServer((s) => s.destroy());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const open = server.address().port;
  const closedServer = net.createServer();
  await new Promise((r) => closedServer.listen(0, '127.0.0.1', r));
  const closed = closedServer.address().port;
  await new Promise((r) => closedServer.close(r));

  const { service, finished } = setup();
  let f = await finished(service.run({ tool: 'tcp', params: { host: '127.0.0.1', port: open, attempts: 2, timeoutMs: 1000 } }).jobId);
  assert.equal(f.record.details.result.connected, 2);
  assert.equal(f.record.outcome, 'ok');
  f = await finished(service.run({ tool: 'tcp', params: { host: '127.0.0.1', port: closed, attempts: 1, timeoutMs: 1000 } }).jobId);
  assert.equal(f.record.outcome, 'fail');
  assert.match(f.record.summary, /rechazó/);
});

test('HTTP: respuesta, tiempos por fase y redirección informada', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/redir') res.writeHead(302, { Location: 'http://portal.local/login' }).end();
    else res.writeHead(200, { 'Content-Type': 'text/plain', Server: 'prueba' }).end('Microsoft Connect Test');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const { service, finished } = setup();
  let f = await finished(service.run({ tool: 'http', params: { url: `${base}/` } }).jobId);
  const r = f.record.details.result;
  assert.equal(r.httpStatus, 200);
  assert.equal(r.status, 'ok', 'interpretación');
  assert.equal(r.bodyPreview, 'Microsoft Connect Test');
  assert.equal(r.headers.server, 'prueba');
  assert.ok(r.timings.connectMs >= 0 && r.timings.ttfbMs >= r.timings.connectMs);
  assert.equal(r.timings.tlsMs, null);
  assert.equal(f.record.outcome, 'ok');

  f = await finished(service.run({ tool: 'http', params: { url: `${base}/redir` } }).jobId);
  assert.equal(f.record.details.result.headers.location, 'http://portal.local/login');
  assert.match(f.record.details.result.notes.join(' '), /no se sigue/);
});

test('cancelar un ping largo termina el proceso de ping', { skip: !realTools, timeout: 30000 }, async () => {
  const { service, finished, exec } = setup();
  const { jobId } = service.run({ tool: 'ping', params: { host: '127.0.0.1', count: 50, timeoutMs: 1000 } });
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(exec.runningCount(), 1);
  service.cancel(jobId);
  const f = await finished(jobId);
  assert.equal(f.status, 'cancelled');
  assert.equal(exec.runningCount(), 0);
});

test('Linux: sin traceroute instalado se indica el paquete, sin ejecutar nada', async () => {
  const exec = createSafeExec({ tools: {} });
  const service = createDiagnosticsService({
    exec,
    jobs: new JobManager({ maxConcurrent: 1 }),
    repo: createDiagnosticsRepository(openDatabase(':memory:')),
    networkInfo: { getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) },
    connectivity: { check: async () => ({}) },
    broadcast: (channel, payload) => events.push(payload),
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    platform: 'linux',
  });
  const events = [];
  const { jobId } = service.run({ tool: 'traceroute', params: { host: '127.0.0.1', maxHops: 3, timeoutMs: 500 } });
  const f = await new Promise((resolve) => {
    const t = setInterval(() => {
      const e = events.find((x) => x.type === 'finished' && x.jobId === jobId);
      if (e) resolve((clearInterval(t), e));
    }, 20);
  });
  assert.equal(f.status, 'failed');
  assert.match(f.error.message, /instale el paquete «traceroute»/i);
});
