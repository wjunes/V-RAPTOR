/**
 * Interpretación de salidas REALES de iperf3 3.20 (tests/fixtures/iperf3/README.md).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildClientArgs,
  buildServerArgs,
  capabilities,
  createStreamCollector,
  interpretLan,
  mapIperfError,
  parseResult,
  parseVersion,
} from '../../src/services/lan/iperf3.js';

const fx = (name) => readFileSync(new URL(`../fixtures/iperf3/${name}`, import.meta.url), 'utf8');
const json = (name) => JSON.parse(fx(name));
const near = (a, b, eps = 0.01) => Math.abs(a - b) < eps;

test('parseVersion y capacidades', () => {
  const v = parseVersion(fx('version.txt'));
  assert.deepEqual(v, { major: 3, minor: 20, patch: 0, text: 'iperf 3.20' });
  assert.deepEqual(capabilities(v), { supported: true, jsonStream: true });
  assert.deepEqual(capabilities(parseVersion('iperf 3.1.3')), { supported: true, jsonStream: false });
  assert.deepEqual(capabilities(parseVersion('iperf 3.17')), { supported: true, jsonStream: true });
  assert.equal(parseVersion('iperf version 2.1.9 (14 March 2023) pthreads'), null, 'iperf2 no se reconoce como iperf3');
  assert.equal(parseVersion('notepad'), null);
});

test('argumentos del cliente y del servidor', () => {
  const base = { host: '192.168.1.20', port: 5201, protocol: 'tcp', direction: 'upload', durationS: 10, streams: 2 };
  assert.deepEqual(buildClientArgs(base, true), ['-c', '192.168.1.20', '-p', '5201', '-t', '10', '-P', '2', '--json-stream', '--forceflush']);
  assert.deepEqual(buildClientArgs({ ...base, direction: 'download' }, false), ['-c', '192.168.1.20', '-p', '5201', '-t', '10', '-P', '2', '-J', '-R']);
  assert.deepEqual(buildClientArgs({ ...base, protocol: 'udp', streams: 1, udpMbps: 50 }, false).slice(-3), ['-u', '-b', '50M']);
  assert.deepEqual(buildServerArgs({ port: 5202 }, false), ['-s', '-1', '-p', '5202', '-J']);
});

test('TCP normal (real)', () => {
  const r = parseResult(json('tcp.json'));
  assert.equal(r.protocol, 'tcp');
  assert.equal(r.version, 'iperf 3.20');
  assert.equal(r.reverse, false);
  assert.equal(r.streams, 1);
  assert.equal(r.durationS, 3);
  assert.ok(near(r.receivedMbps, 9443.26));
  assert.ok(near(r.sentMbps, 9443.518));
  assert.equal(r.retransmits, 1);
  assert.equal(r.jitterMs, null);
  assert.equal(r.intervals.length, 3);
  assert.deepEqual(r.intervals[0], [1001, 9856.4]);
  assert.equal(r.remote, '172.18.0.2:5201');
});

test('TCP inverso y con 2 flujos (real)', () => {
  const rev = parseResult(json('tcp-reverse.json'));
  assert.equal(rev.reverse, true);
  assert.equal(rev.retransmits, 1581, 'retransmisiones del emisor (el servidor en -R)');
  const p2 = parseResult(json('tcp-p2.json'));
  assert.equal(p2.streams, 2);
  assert.ok(near(p2.receivedMbps, 15539.6));
});

test('UDP (real): jitter y pérdida desde el receptor', () => {
  const r = parseResult(json('udp.json'));
  assert.equal(r.protocol, 'udp');
  assert.ok(near(r.receivedMbps, 49.9925));
  assert.ok(near(r.jitterMs, 0.0276, 0.001));
  assert.equal(r.lostPercent, 0);
  assert.equal(r.lostPackets, 0);
  assert.equal(r.packets, 12954);
  assert.equal(r.retransmits, null);
});

test('servidor de una prueba (real): no informa "enviado" como 0 Mbps', () => {
  const r = parseResult(json('server-oneoff.json'));
  assert.equal(r.sentMbps, null);
  assert.ok(near(r.receivedMbps, 6420.767));
  assert.equal(r.remote, '172.18.0.3:51126');
});

test('--json-stream (real): progreso por intervalo y resultado equivalente a -J', () => {
  const progress = [];
  const c = createStreamCollector((p) => progress.push(p));
  const text = fx('tcp-stream.jsonl');
  // Se entrega en trozos arbitrarios, como llega por stdout.
  for (let i = 0; i < text.length; i += 97) c.push(text.slice(i, i + 97));
  assert.equal(progress.length, 3);
  assert.equal(progress[0].t, 1004);
  const r = parseResult(c.result());
  assert.ok(near(r.receivedMbps, 7981.268));
  assert.equal(r.retransmits, 93);

  const u = createStreamCollector();
  u.push(fx('udp-reverse-stream.jsonl'));
  const ur = parseResult(u.result());
  assert.equal(ur.protocol, 'udp');
  assert.equal(ur.reverse, true);
  assert.ok(near(ur.jitterMs, 0.02516, 0.001));
});

test('errores (reales): -J y --json-stream', () => {
  assert.throws(() => parseResult(json('error-refused.json')), /Connection refused/);
  const c = createStreamCollector();
  c.push(fx('error-refused-stream.jsonl'));
  assert.match(c.result().error, /Connection refused/);
});

test('mapIperfError traduce los errores habituales', () => {
  const ctx = { host: '192.168.1.20', port: 5201 };
  assert.equal(mapIperfError(json('error-refused.json').error, ctx).code, 'E_TCP_REFUSED');
  assert.match(mapIperfError('Connection refused', ctx).message, /192\.168\.1\.20:5201/);
  assert.equal(mapIperfError('unable to connect to server: Connection timed out', ctx).code, 'E_TCP_UNREACHABLE');
  assert.equal(mapIperfError('No route to host', ctx).code, 'E_TCP_UNREACHABLE');
  assert.equal(mapIperfError('the server is busy running a test. try again later', ctx).code, 'E_BUSY');
  assert.equal(mapIperfError('unable to start listener for connections: Address already in use', { port: 5201 }).code, 'E_BUSY');
  assert.equal(mapIperfError('algo raro', ctx).code, 'E_PROCESS_FAILED');
});

test('interpretación orientativa', () => {
  const tcp = parseResult(json('tcp.json'));
  const eth = interpretLan({ ...tcp, receivedMbps: 940, retransmits: 0 }, { type: 'ethernet', linkMbps: 1000 });
  assert.match(eth[0], /cerca del máximo del enlace \(94 %\)/);
  const slow = interpretLan({ ...tcp, receivedMbps: 300, retransmits: 5 }, { type: 'ethernet', linkMbps: 1000 });
  assert.match(slow[0], /solo el 30 %/);
  assert.ok(slow.some((n) => /5 retransmisiones/.test(n)));
  const wifi = interpretLan({ ...tcp, receivedMbps: 400, retransmits: 0 }, { type: 'wifi', linkMbps: 866.7 });
  assert.match(wifi[0], /Wi-Fi/);
  const udp = interpretLan({ ...parseResult(json('udp.json')), lostPercent: 2.5 }, null);
  assert.ok(udp.some((n) => /2\.50 %/.test(n)));
  assert.deepEqual(interpretLan({ ...tcp, retransmits: 0 }, null), [], 'sin datos del enlace no se interpreta');
});
