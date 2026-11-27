/**
 * Servicio LAN de punta a punta con procesos reales: safe-exec ejecuta el iperf3 simulado
 * (tests/helpers/fake-iperf3.js) con Node. Sin red: los destinos son de loopback.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { createSafeExec, linuxIperfPath } from '../../src/platform/safe-exec.js';
import { JobManager } from '../../src/main/jobs.js';
import { createLanService, interfaceFor, resolveLocalTarget } from '../../src/main/lan-test.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createLanTestsRepository } from '../../src/persistence/lan-tests.js';

const FAKE = fileURLToPath(new URL('../helpers/fake-iperf3.js', import.meta.url));
const SNAPSHOT = {
  primaryIndex: 7,
  adapters: [
    { index: 7, name: 'Wi-Fi', type: 'wifi', status: 'up', linkSpeed: { receiveBps: 866.7e6 }, ipv4: [{ address: '192.168.0.6', prefixLength: 24 }] },
    { index: 1, name: 'Loopback', type: 'virtual', status: 'up', linkSpeed: { receiveBps: 1e9 }, ipv4: [{ address: '127.0.0.1', prefixLength: 8 }] },
  ],
};

function setup({ version = '3.18', iperf = true, consent, platform = 'win32', systemIperfPath = null, chooseExecutable = async () => null } = {}) {
  const exec = createSafeExec({ tools: {} });
  const db = openDatabase(':memory:');
  const repo = createLanTestsRepository(db);
  let s = { iperf3Path: null };
  const events = [];
  const service = createLanService({
    exec,
    jobs: new JobManager({ maxConcurrent: 1 }),
    settings: { get: () => s, update: (p) => (s = { ...s, ...p }) },
    repo,
    networkInfo: { getSnapshot: async () => SNAPSHOT },
    broadcast: (channel, payload) => events.push({ channel, ...payload }),
    chooseExecutable,
    platform,
    systemIperfPath,
    iperfSpecOverride: iperf ? { path: process.execPath, prefixArgs: [FAKE], env: { FAKE_IPERF_VERSION: version, FAKE_IPERF_SECOND_MS: '20' } } : null,
    lookup: async (name) => (name === 'nas.local' ? [{ address: '127.0.0.1', family: 4 }] : name === 'publico.example' ? [{ address: '8.8.8.8', family: 4 }] : Promise.reject(Object.assign(new Error('x'), { code: 'ENOTFOUND' }))),
  });
  const finished = () =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const f = events.find((e) => e.type === 'finished');
        if (f) {
          clearInterval(t);
          resolve(f);
        }
      }, 10);
    });
  return { service, events, finished, exec };
}

const CLIENT = { host: '127.0.0.1', port: 5201, protocol: 'tcp', direction: 'upload', durationS: 3, streams: 1, udpMbps: null };

test('verifica iperf3 con --version y detecta soporte de --json-stream', async () => {
  const { service } = setup();
  const st = await service.getState();
  assert.equal(st.iperf.version, 'iperf 3.18');
  assert.equal(st.iperf.jsonStream, true);
  const old = await setup({ version: '3.9' }).service.getState();
  assert.equal(old.iperf.jsonStream, false);
});

test('sin iperf3 configurado no se puede medir', async () => {
  const { service } = setup({ iperf: false });
  assert.equal((await service.getState()).iperf, null);
  await assert.rejects(service.startClient(CLIENT), /iperf3\.exe/);
  const linux = setup({ iperf: false, platform: 'linux' }).service;
  await assert.rejects(linux.startClient(CLIENT), /sudo apt install iperf3/);
});

test('Linux: sin elección del usuario se usa el iperf3 del sistema; el elegido tiene prioridad y "Quitar" vuelve al del sistema', async () => {
  const spec = (v) => ({ path: process.execPath, prefixArgs: [FAKE], env: { FAKE_IPERF_VERSION: v, FAKE_IPERF_SECOND_MS: '20' } });
  let picked = null;
  const { service } = setup({ iperf: false, platform: 'linux', systemIperfPath: spec('3.16'), chooseExecutable: async () => picked });
  let st = await service.getState();
  assert.equal(st.iperf.version, 'iperf 3.16');
  assert.equal(st.iperf.source, 'system');
  assert.equal(st.iperf.jsonStream, false, 'Ubuntu 24.04 trae 3.16: sin --json-stream');
  picked = spec('3.18');
  st = await service.chooseIperf();
  assert.equal(st.iperf.source, 'user');
  assert.equal(st.iperf.version, 'iperf 3.18');
  st = await service.clearIperf();
  assert.equal(st.iperf.source, 'system');
  assert.equal(st.iperf.version, 'iperf 3.16');
});

test('cliente TCP con --json-stream: progreso en vivo, resultado guardado e interfaz por subred', async () => {
  const { service, events, finished } = setup();
  const { jobId } = await service.startClient(CLIENT);
  const f = await finished();
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  assert.ok(events.filter((e) => e.type === 'progress' && e.jobId === jobId).length >= 3);
  const r = f.record;
  assert.equal(r.role, 'client');
  assert.equal(r.remoteHost, '127.0.0.1');
  assert.equal(r.protocol, 'tcp');
  assert.equal(r.direction, 'upload');
  assert.equal(r.receivedMbps, 898.2);
  assert.equal(r.retransmits, 2);
  assert.equal(r.interfaceName, null, 'loopback: no se asocia a ningún adaptador');
  assert.equal(r.linkSpeedMbps, null);
  assert.match(r.details.notes[0], /loopback/);
  assert.ok(!r.details.notes.some((n) => /velocidad de enlace Wi-Fi/.test(n)), 'no compara con la Wi-Fi');
  assert.equal(r.iperfVersion, 'iperf 3.18');
  assert.equal(r.details.intervals.length, 3);
  assert.ok(r.details.notes.length > 0);
});

test('destino en la subred de un adaptador: se asocia ese adaptador y se compara con su enlace', async () => {
  const { service, finished } = setup();
  await service.startClient({ ...CLIENT, host: '192.168.0.50' });
  const f = await finished();
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  assert.equal(f.record.interfaceName, 'Wi-Fi');
  assert.equal(f.record.linkSpeedMbps, 866.7);
  assert.ok(f.record.details.notes.some((n) => /velocidad de enlace Wi-Fi/.test(n)));
});

test('cliente UDP inverso con -J (versión sin --json-stream)', async () => {
  const { service, events, finished } = setup({ version: '3.9' });
  await service.startClient({ ...CLIENT, protocol: 'udp', direction: 'download', udpMbps: 50 });
  const f = await finished();
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  assert.equal(events.filter((e) => e.type === 'progress').length, 0, 'sin progreso en vivo con -J');
  assert.equal(f.record.protocol, 'udp');
  assert.equal(f.record.direction, 'download');
  assert.equal(f.record.udpTargetMbps, 50);
  assert.equal(f.record.jitterMs, 0.042);
  assert.equal(f.record.lostPercent, 0.038);
});

test('errores de iperf3 traducidos y registrados', async () => {
  for (const [host, port, code] of [['127.0.0.2', 5201, 'E_TCP_REFUSED'], ['127.0.0.3', 5201, 'E_TCP_UNREACHABLE'], ['127.0.0.1', 5299, 'E_BUSY']]) {
    const { service, finished } = setup();
    await service.startClient({ ...CLIENT, host, port });
    const f = await finished();
    assert.equal(f.status, 'failed', host);
    assert.equal(f.error.code, code, host);
    assert.equal(f.record.errorCode, code);
  }
});

test('servidor de una prueba: recibe y registra el otro extremo', async () => {
  const { service, events, finished } = setup();
  await service.startServer({ port: 5202 });
  const f = await finished();
  assert.ok(events.some((e) => e.type === 'listening'));
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  assert.equal(f.record.role, 'server');
  assert.equal(f.record.direction, 'download', 'este equipo recibe');
  assert.equal(f.record.sentMbps, null);
  assert.equal(f.record.remoteHost, '127.0.0.1');
});

test('cancelar termina iperf3 y registra la prueba como cancelada', async () => {
  const { service, finished, exec } = setup();
  const { jobId } = await service.startClient({ ...CLIENT, durationS: 60 });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(exec.runningCount(), 1);
  service.cancel(jobId);
  const f = await finished();
  assert.equal(f.status, 'cancelled');
  assert.equal(exec.runningCount(), 0);
});

test('solo destinos de red local', async () => {
  await assert.rejects(resolveLocalTarget('8.8.8.8'), (e) => e.code === 'E_INVALID_ARG' && /pública/.test(e.message));
  await assert.rejects(resolveLocalTarget('a;b'), (e) => e.code === 'E_INVALID_ARG');
  const lookup = async (n) => (n === 'nas.local' ? [{ address: '192.168.1.5', family: 4 }] : [{ address: '192.168.1.9', family: 4 }, { address: '8.8.8.8', family: 4 }]);
  assert.equal(await resolveLocalTarget('nas.local', lookup), '192.168.1.5');
  await assert.rejects(resolveLocalTarget('mixto.example', lookup), /8\.8\.8\.8/);
  await assert.rejects(resolveLocalTarget('noexiste', async () => Promise.reject(Object.assign(new Error(), { code: 'ENOTFOUND' }))), (e) => e.code === 'E_DNS');
  assert.equal(await resolveLocalTarget('192.168.0.10'), '192.168.0.10');
});

test('un nombre que resuelve a una IP pública se rechaza antes de ejecutar nada', async () => {
  const { service, exec } = setup();
  await service.getState();
  await assert.rejects(service.startClient({ ...CLIENT, host: 'publico.example' }), /no es una dirección de red local/);
  assert.equal(exec.runningCount(), 0);
});

test('interfaceFor elige por subred y si no, la activa', () => {
  assert.equal(interfaceFor(SNAPSHOT, '192.168.0.50').name, 'Wi-Fi');
  assert.equal(interfaceFor(SNAPSHOT, '192.168.0.50').linkMbps, 866.7);
  const other = interfaceFor(SNAPSHOT, '10.1.1.1');
  assert.equal(other.name, 'Wi-Fi');
  assert.equal(other.bySubnet, false);
  assert.equal(interfaceFor(null, '1.1.1.1'), null);
});

test('un ejecutable que no es iperf3 se rechaza', async () => {
  const exec = createSafeExec({ tools: {} });
  const service = createLanService({
    exec,
    jobs: new JobManager(),
    settings: { get: () => ({}), update: () => {} },
    repo: { recent: () => [] },
    networkInfo: { getSnapshot: async () => SNAPSHOT },
    broadcast: () => {},
    chooseExecutable: async () => null,
    iperfSpecOverride: { path: process.execPath, prefixArgs: ['-e', 'console.log("Microsoft Notepad 11")'] },
  });
  const st = await service.getState();
  assert.equal(st.iperf, null);
  assert.equal(st.iperfError.code, 'E_INVALID_ARG');
  assert.equal(exec.hasTool('iperf3'), false);
});

test('Linux real: cliente TCP con el iperf3 del sistema contra un servidor en loopback', { skip: process.platform !== 'linux' || !linuxIperfPath(), timeout: 60000 }, async () => {
  const port = await new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
  const serverExec = createSafeExec({ tools: { iperf3: linuxIperfPath() } });
  const server = serverExec.run('iperf3', ['-s', '-1', '-B', '127.0.0.1', '-p', String(port)], { timeoutMs: 30000 });
  await new Promise((r) => setTimeout(r, 500));
  const { service, finished } = setup({ iperf: false, platform: 'linux', systemIperfPath: linuxIperfPath() });
  assert.equal((await service.getState()).iperf.source, 'system');
  await service.startClient({ ...CLIENT, port, durationS: 2 });
  const f = await finished();
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  assert.ok(f.record.receivedMbps > 0, 'throughput medido mayor que 0');
  assert.equal((await server).exitCode, 0);
});
