/**
 * Intérpretes de ping (iputils) y traceroute de Linux con salidas reales.
 * Ver tests/fixtures/diagnostics/README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPingArgs, createPingReader, parsePingLine, pingFailure } from '../../src/services/diagnostics/ping-linux.js';
import { buildTracerouteArgs, createTracerouteReader, parseHopLine, tracerouteFailure } from '../../src/services/diagnostics/traceroute-linux.js';
import { interpretPing, summarizePing } from '../../src/services/diagnostics/ping.js';
import { interpretTraceroute } from '../../src/services/diagnostics/traceroute.js';

const fx = (name) => readFileSync(new URL(`../fixtures/diagnostics/${name}`, import.meta.url)).toString('utf8');

function feed(reader, text, chunk = 17) {
  for (let i = 0; i < text.length; i += chunk) reader.push(text.slice(i, i + chunk));
  return reader;
}

function readPing(name, ip, count) {
  const live = [];
  const r = feed(createPingReader(ip, count, (p) => live.push(p)), fx(name));
  const parsed = r.parsedCount();
  const probes = r.end();
  return { probes, live, parsed };
}

function readTrace(name) {
  const live = [];
  const hops = feed(createTracerouteReader((h) => live.push(h)), fx(name)).end();
  assert.deepEqual(live, hops, 'el progreso en vivo coincide con el resultado');
  return hops;
}

test('Linux: argumentos de ping y traceroute (espera en segundos, redondeada hacia arriba)', () => {
  assert.deepEqual(buildPingArgs({ ip: '8.8.8.8', count: 4, timeoutMs: 1000 }), ['-n', '-O', '-c', '4', '-W', '1', '-4', '8.8.8.8']);
  assert.deepEqual(buildPingArgs({ ip: '2001:db8::1', count: 2, timeoutMs: 200 }), ['-n', '-O', '-c', '2', '-W', '1', '-6', '2001:db8::1']);
  assert.deepEqual(buildPingArgs({ ip: '10.0.0.1', count: 1, timeoutMs: 1001 }), ['-n', '-O', '-c', '1', '-W', '2', '-4', '10.0.0.1']);
  assert.deepEqual(buildTracerouteArgs({ ip: '8.8.8.8', maxHops: 15, timeoutMs: 800 }), ['-n', '-q', '3', '-w', '1', '-m', '15', '-4', '8.8.8.8']);
  assert.deepEqual(buildTracerouteArgs({ ip: '::1', maxHops: 30, timeoutMs: 5000 }), ['-n', '-q', '3', '-w', '5', '-m', '30', '-6', '::1']);
});

test('Linux: ping real a loopback IPv4 e IPv6, con tiempos menores a 1 ms', () => {
  for (const [name, ip] of [['linux-ping-loopback.txt', '127.0.0.1'], ['linux-ping-ipv6-loopback.txt', '::1']]) {
    const { probes, live } = readPing(name, ip, 3);
    assert.deepEqual(live, probes);
    assert.deepEqual(probes.map((p) => p.seq), [1, 2, 3]);
    assert.ok(probes.every((p) => p.reply && p.ttl === 64 && p.timeMs > 0 && p.timeMs < 1 && p.lessThan === false), name);
    const s = summarizePing(probes, 3);
    assert.equal(s.received, 3);
    assert.equal(s.subMillisecond, false);
    assert.equal(interpretPing(s, { target: ip }).status, 'ok');
  }
  assert.equal(readPing('linux-ping-loopback.txt', '127.0.0.1', 3).probes[0].timeMs, 0.042);
});

test('Linux: ping real al gateway por Wi-Fi', () => {
  const { probes } = readPing('linux-ping-gateway.txt', '192.168.0.1', 3);
  assert.deepEqual(probes.map((p) => p.timeMs), [2.87, 6.75, 3.54]);
  assert.equal(summarizePing(probes, 3).received, 3);
});

test('Linux: sin respuesta; el último eco perdido no deja línea y se completa al terminar', () => {
  const { probes, live, parsed } = readPing('linux-ping-timeout.txt', '192.0.2.1', 3);
  assert.equal(parsed, 2);
  assert.deepEqual(live, probes);
  assert.deepEqual(probes, [1, 2, 3].map((seq) => ({ seq, reply: false, from: null })));
  const s = summarizePing(probes, 3);
  assert.equal(s.lossPercent, 100);
  assert.equal(interpretPing(s, { target: '192.0.2.1' }).status, 'fail');
  assert.equal(pingFailure({ exitCode: 1, stderr: '' }, parsed), null, 'código 1 = sin respuesta, no es error de la herramienta');
});

test('Linux: "Destination Host Unreachable" informado por el propio equipo después de "no answer yet"', () => {
  const { probes, live } = readPing('linux-ping-host-unreachable.txt', '192.168.0.250', 6);
  assert.equal(probes.length, 6);
  assert.ok(probes.every((p) => !p.reply));
  assert.deepEqual(probes.map((p) => p.from), ['192.168.0.6', '192.168.0.6', '192.168.0.6', null, null, null]);
  assert.deepEqual(live.map((p) => p.seq), [1, 2, 3, 4, 5, 6], 'cada eco se informa una sola vez en vivo');
  assert.deepEqual(summarizePing(probes, 6).unreachableFrom, ['192.168.0.6']);
});

test('Linux: sin ruta IPv6, ping falla con el motivo y no como "sin respuesta"', () => {
  const r = feed(createPingReader('2001:db8::1', 2), fx('linux-ping-no-route.stdout.txt'));
  const err = pingFailure({ exitCode: 2, stderr: fx('linux-ping-no-route.stderr.txt') }, r.parsedCount());
  assert.equal(err.code, 'E_PROCESS_FAILED');
  assert.match(err.message, /no tiene una ruta/);
  assert.match(err.detail, /Network is unreachable/);
  assert.match(pingFailure({ exitCode: 2, stderr: 'ping: socktype: SOCK_DGRAM: Operation not permitted' }, 0).message, /permisos/);
  assert.equal(pingFailure({ exitCode: 2, stderr: 'x' }, 1), null, 'con ecos interpretados se informa el resultado');
});

test('Linux: líneas de ping ajenas, de otra IP o duplicadas', () => {
  assert.equal(parsePingLine('PING 127.0.0.1 (127.0.0.1) 56(84) bytes of data.', '127.0.0.1'), null);
  assert.equal(parsePingLine('rtt min/avg/max/mdev = 0.045/0.046/0.048/0.001 ms', '127.0.0.1'), null);
  assert.equal(parsePingLine('64 bytes from 10.0.0.9: icmp_seq=1 ttl=64 time=1.0 ms', '127.0.0.1'), null);
  const r = createPingReader('127.0.0.1', 1);
  r.push('64 bytes from 127.0.0.1: icmp_seq=1 ttl=64 time=0.050 ms\n64 bytes from 127.0.0.1: icmp_seq=1 ttl=64 time=0.900 ms (DUP!)\n');
  assert.deepEqual(r.end(), [{ seq: 1, reply: true, timeMs: 0.05, lessThan: false, ttl: 64 }]);
});

test('Linux: traceroute real a loopback y a una IP que no responde', () => {
  const lo = readTrace('linux-traceroute-loopback.txt');
  assert.deepEqual(lo, [{ hop: 1, rtts: [0.035, 0.015, 0.015], ip: '127.0.0.1', ips: ['127.0.0.1'], note: null, unreachable: false }]);
  assert.equal(interpretTraceroute(lo, { ip: '127.0.0.1', maxHops: 5 }).status, 'ok');
  const silent = readTrace('linux-traceroute-silent.txt');
  assert.equal(silent.length, 6);
  assert.deepEqual(silent[2].ips, ['198.51.100.2', '198.51.100.3']);
  assert.ok(silent.slice(3).every((h) => h.ip === null && h.rtts.length === 3 && h.rtts.every((r) => r === null)));
  const i = interpretTraceroute(silent, { ip: '192.0.2.1', maxHops: 6 });
  assert.equal(i.status, 'warn');
  assert.match(i.notes.join(' '), /3 salto\(s\) no respondieron/);
});

test('Linux: traceroute real con !H: el propio equipo informa que el host es inaccesible', () => {
  const hops = readTrace('linux-traceroute-host-unreachable.txt');
  assert.deepEqual(hops, [{ hop: 1, rtts: [13.468, 13.444, 13.427], ip: '192.168.0.6', ips: ['192.168.0.6'], note: 'host inaccesible', unreachable: true }]);
  const i = interpretTraceroute(hops, { ip: '192.168.0.250', maxHops: 4 });
  assert.equal(i.status, 'fail');
  assert.match(i.notes[0], /salto 1 \(192\.168\.0\.6\) informó que no puede llegar/);
});

test('Linux: traceroute real con varias IPs por salto; el destino responde solo en la tercera sonda', () => {
  const hops = readTrace('linux-traceroute-public-1.txt');
  assert.equal(hops.length, 11);
  assert.deepEqual(hops[2], { hop: 3, rtts: [6.667, 6.645, 6.624], ip: '198.51.100.2', ips: ['198.51.100.2', '198.51.100.3'], note: null, unreachable: false });
  assert.deepEqual(hops[4].rtts, [null, 9.774, 9.755]);
  assert.equal(hops[4].ip, '198.51.100.7');
  assert.deepEqual(hops[9], { hop: 10, rtts: [12.845, 12.821, null], ip: '198.51.100.15', ips: ['198.51.100.15'], note: null, unreachable: false });
  assert.deepEqual(hops[10].ips, ['198.51.100.15', '198.51.100.16', '1.1.1.1']);
  const i = interpretTraceroute(hops, { ip: '1.1.1.1', maxHops: 20 });
  assert.equal(i.status, 'ok');
  assert.match(i.notes[0], /en 11 saltos/);

  const g = readTrace('linux-traceroute-public-2.txt');
  assert.deepEqual(g[7], { hop: 8, rtts: [null, null, 15.626], ip: '198.51.100.13', ips: ['198.51.100.13'], note: null, unreachable: false });
  assert.match(interpretTraceroute(g, { ip: '8.8.8.8', maxHops: 20 }).notes[0], /en 10 saltos/);
});

test('Linux: anotaciones de traceroute(8) (muestra sintética)', () => {
  const hops = readTrace('linux-traceroute-annotated.txt');
  assert.deepEqual(hops[1], { hop: 2, rtts: [9.12, 9.087, 9.051], ip: '198.51.100.1', ips: ['198.51.100.1'], note: 'red inaccesible', unreachable: true });
  const i = interpretTraceroute(hops, { ip: '192.0.2.77', maxHops: 30 });
  assert.equal(i.status, 'fail');
  assert.match(i.notes[0], /salto 2 \(198\.51\.100\.1\)/);
  assert.equal(parseHopLine(' 4  10.0.0.1  1.0 ms !13  1.1 ms !13  1.2 ms !13').note, 'destino inaccesible (código ICMP 13)');
});

test('Linux: líneas de traceroute que no son saltos', () => {
  assert.equal(parseHopLine('traceroute to 1.1.1.1 (1.1.1.1), 20 hops max, 60 byte packets'), null);
  assert.equal(parseHopLine(' 3  algo raro'), null);
  assert.equal(parseHopLine(' 3  1.0 ms'), null, 'medición sin IP');
  assert.deepEqual(parseHopLine(' 1  *').rtts, [null], '-q 1');
});

test('Linux: sin ruta IPv6, traceroute falla con el motivo', () => {
  const hops = feed(createTracerouteReader(), fx('linux-traceroute-no-route.stdout.txt')).end();
  assert.equal(hops.length, 0);
  const err = tracerouteFailure({ exitCode: 1, stderr: fx('linux-traceroute-no-route.stderr.txt') }, 0);
  assert.match(err.message, /no tiene una ruta/);
  assert.equal(tracerouteFailure({ exitCode: 0, stderr: '' }, 0), null);
  assert.equal(tracerouteFailure({ exitCode: 1, stderr: '' }, 3), null);
});
