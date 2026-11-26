/**
 * Intérpretes de ping y tracert con salidas reales de Windows en español (CP850, leídas
 * como UTF-8 igual que en la app) y salidas en inglés. Ver tests/fixtures/diagnostics/README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPingArgs, createPingReader, interpretPing, parsePingLine, summarizePing } from '../../src/services/diagnostics/ping.js';
import { buildTracerouteArgs, createTracerouteReader, interpretTraceroute, parseHopLine } from '../../src/services/diagnostics/traceroute.js';

const fx = (name) => readFileSync(new URL(`../fixtures/diagnostics/${name}`, import.meta.url)).toString('utf8');

function readPing(name, ip, chunk = 23) {
  const live = [];
  const r = createPingReader(ip, (p) => live.push(p));
  const text = fx(name);
  for (let i = 0; i < text.length; i += chunk) r.push(text.slice(i, i + chunk));
  const probes = r.end();
  assert.deepEqual(live, probes, 'el progreso en vivo coincide con el resultado');
  return probes;
}

test('argumentos de ping y tracert', () => {
  assert.deepEqual(buildPingArgs({ ip: '8.8.8.8', count: 4, timeoutMs: 1000 }), ['-n', '4', '-w', '1000', '-4', '8.8.8.8']);
  assert.deepEqual(buildPingArgs({ ip: '2001:db8::1', count: 2, timeoutMs: 500 }), ['-n', '2', '-w', '500', '-6', '2001:db8::1']);
  assert.deepEqual(buildTracerouteArgs({ ip: '8.8.8.8', maxHops: 15, timeoutMs: 800 }), ['-d', '-h', '15', '-w', '800', '-4', '8.8.8.8']);
});

test('ping real en español al gateway: 3 de 3', () => {
  const probes = readPing('ping-es-gateway.txt', '192.168.0.1');
  assert.deepEqual(probes.map((p) => [p.seq, p.reply, p.timeMs, p.ttl]), [[1, true, 1, 64], [2, true, 2, 64], [3, true, 1, 64]]);
  const s = summarizePing(probes, 3);
  assert.equal(s.received, 3);
  assert.equal(s.lossPercent, 0);
  assert.equal(s.minMs, 1);
  assert.equal(s.maxMs, 2);
  assert.equal(s.jitterMs, 1);
  assert.equal(interpretPing(s, { target: '192.168.0.1' }).status, 'ok');
});

test('ping real en español a loopback: Windows escribe "tiempo<1m"', () => {
  const probes = readPing('ping-es-loopback.txt', '127.0.0.1');
  assert.deepEqual(probes.map((p) => [p.reply, p.timeMs, p.lessThan, p.ttl]), [[true, 1, true, 128], [true, 1, true, 128]]);
});

test('ping real en español sin respuesta: no afirma que el destino esté caído', () => {
  const probes = readPing('ping-es-timeout.txt', '192.0.2.1');
  assert.equal(probes.length, 2);
  assert.ok(probes.every((p) => !p.reply && p.from === null));
  const s = summarizePing(probes, 2);
  assert.equal(s.lossPercent, 100);
  assert.equal(s.avgMs, null);
  const i = interpretPing(s, { target: '192.0.2.1' });
  assert.equal(i.status, 'fail');
  assert.match(i.notes.join(' '), /no significa que esté fuera de servicio/);
});

test('ping en inglés: <1ms, timeout y "host inaccesible" desde el router', () => {
  const probes = readPing('ping-en-mixed.txt', '192.0.2.10', 7);
  assert.deepEqual(probes.map((p) => p.reply), [true, false, false, true]);
  assert.equal(probes[0].lessThan, true);
  assert.equal(probes[0].timeMs, 1);
  assert.equal(probes[2].from, '192.168.1.1');
  const s = summarizePing(probes, 4);
  assert.equal(s.received, 2);
  assert.equal(s.lossPercent, 50);
  assert.deepEqual(s.unreachableFrom, ['192.168.1.1']);
  const i = interpretPing(s, { target: '192.0.2.10' });
  assert.equal(i.status, 'warn');
  assert.ok(i.notes.some((n) => /192\.168\.1\.1/.test(n)));
  assert.ok(i.notes.some((n) => /resolución de 1 ms/.test(n)));
});

test('ping IPv6 (sin TTL) y líneas que no son respuestas', () => {
  const probes = readPing('ping-en-ipv6.txt', '2001:db8::10');
  assert.deepEqual(probes.map((p) => [p.reply, p.timeMs, p.ttl]), [[true, 14, null], [true, 15, null]]);
  // La línea de estadísticas contiene la IP y "ms" pero está fuera del bloque de resultados.
  assert.equal(parsePingLine('    Minimum = 14ms, Maximum = 15ms, Average = 14ms', '2001:db8::10').reply, false);
});

test('tracert real en español', () => {
  const hops = [];
  const r = createTracerouteReader((h) => hops.push(h));
  r.push(fx('tracert-es.txt'));
  assert.deepEqual(r.end(), hops);
  assert.equal(hops.length, 6);
  assert.deepEqual(hops[0], { hop: 1, rtts: [1, 1, 1], ip: '192.168.0.1', note: null });
  assert.equal(hops[5].ip, '203.0.113.5');
  assert.deepEqual(hops[5].rtts, [17, 18, 16]);
  const i = interpretTraceroute(hops, { ip: '8.8.8.8', maxHops: 6 });
  assert.equal(i.reached, false);
  assert.equal(i.status, 'warn');
});

test('tracert en inglés: <1 ms, saltos sin respuesta y red inaccesible', () => {
  const r = createTracerouteReader();
  r.push(fx('tracert-en-unreachable.txt'));
  const hops = r.end();
  assert.deepEqual(hops[0].rtts, [1, 1, 1]);
  assert.deepEqual(hops[1], { hop: 2, rtts: [null, null, null], ip: null, note: 'Request timed out.' });
  assert.deepEqual(hops[2].rtts, [9, null, 10]);
  assert.equal(hops[3].ip, '192.168.1.1');
  assert.match(hops[3].note, /unreachable/);
  const i = interpretTraceroute(hops, { ip: '192.0.2.50', maxHops: 30 });
  assert.equal(i.status, 'fail');
  assert.ok(i.notes.some((n) => /1 salto\(s\) no respondieron/.test(n)));
});

test('tracert: destino alcanzado y líneas ajenas', () => {
  assert.equal(parseHopLine('Traza a 8.8.8.8 sobre caminos de 30 saltos como máximo.'), null);
  assert.equal(parseHopLine(''), null);
  const hops = [parseHopLine('  1    <1 ms    <1 ms    <1 ms  192.168.1.1'), parseHopLine('  2    12 ms    11 ms    12 ms  8.8.8.8')];
  const i = interpretTraceroute(hops, { ip: '8.8.8.8', maxHops: 30 });
  assert.equal(i.status, 'ok');
  assert.match(i.notes[0], /2 saltos/);
});
