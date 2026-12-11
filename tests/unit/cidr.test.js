import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIp,
  formatIp,
  canonicalIp,
  prefixToMask,
  maskToPrefix,
  parseCidr,
  cidrOf,
  parseRange,
  rangeToCidrs,
  relation,
  overlaps,
  contains,
  usableHosts,
  broadcastOf,
  checkGateway,
  addresses,
  specialRangesOf,
  isPrivateScope,
  ptrName,
} from '../../src/core/cidr.js';
import { localDay } from '../../src/core/dates.js';

test('parseIp y formatIp: IPv4', () => {
  assert.deepEqual(parseIp('192.168.1.10'), { family: 4, value: 0xc0a8010an });
  assert.equal(formatIp(4, 0xc0a8010an), '192.168.1.10');
  for (const bad of ['', '256.1.1.1', '1.2.3', '01.2.3.4', 'a.b.c.d', ' ', null, 42]) assert.equal(parseIp(bad), null, String(bad));
});

test('parseIp y formatIp: IPv6 con forma canónica RFC 5952', () => {
  const cases = [
    ['2001:0DB8:0000:0000:0000:0000:0000:0001', '2001:db8::1'],
    ['::', '::'],
    ['::1', '::1'],
    ['fe80::1%12', 'fe80::1'],
    ['fe80::1%eth0', 'fe80::1'],
    ['2001:db8:0:0:1:0:0:1', '2001:db8::1:0:0:1'], // empate: la primera racha
    ['2001:db8:0:1:1:1:1:1', '2001:db8:0:1:1:1:1:1'], // un solo cero no se comprime
    ['::ffff:192.168.0.1', '::ffff:c0a8:1'],
    ['fd00:a::', 'fd00:a::'],
  ];
  for (const [input, expected] of cases) assert.equal(canonicalIp(input), expected, input);
  assert.equal(parseIp('2001:db8::1').family, 6);
  assert.equal(parseIp('2001:db8:::1'), null);
});

test('máscaras IPv4', () => {
  assert.equal(prefixToMask(24), '255.255.255.0');
  assert.equal(prefixToMask(0), '0.0.0.0');
  assert.equal(prefixToMask(32), '255.255.255.255');
  assert.equal(prefixToMask(33), null);
  assert.equal(maskToPrefix('255.255.255.0'), 24);
  assert.equal(maskToPrefix('255.255.252.0'), 22);
  assert.equal(maskToPrefix('255.255.255.255'), 32);
  assert.equal(maskToPrefix('0.0.0.0'), 0);
  assert.equal(maskToPrefix('255.0.255.0'), null, 'no contigua');
  assert.equal(maskToPrefix('ffff::'), null);
});

test('parseCidr: prefijo, máscara, dirección sola y bits de host', () => {
  const c = parseCidr('192.168.1.0/24');
  assert.equal(c.text, '192.168.1.0/24');
  assert.equal(c.size, 256n);
  assert.equal(c.hostBitsSet, false);
  assert.equal(formatIp(4, c.last), '192.168.1.255');

  assert.equal(parseCidr('192.168.1.0/255.255.255.0').prefix, 24);
  assert.equal(parseCidr('10.1.2.3').text, '10.1.2.3/32');
  assert.equal(parseCidr('2001:db8::1').text, '2001:db8::1/128');

  const h = parseCidr('192.168.1.77/24');
  assert.equal(h.hostBitsSet, true);
  assert.equal(h.text, '192.168.1.0/24');
  assert.equal(formatIp(4, h.address), '192.168.1.77');

  assert.equal(parseCidr('2001:db8:abcd:12::/64').size, 1n << 64n);
  assert.equal(parseCidr('0.0.0.0/0').size, 1n << 32n);

  for (const bad of ['192.168.1.0/33', '192.168.1.0/', '192.168.1.0/24/1', '192.168.1.0/255.0.255.0', 'x/24', '2001:db8::/129', '2001:db8::/ffff::', '10.0.0.0/-1', '']) {
    assert.equal(parseCidr(bad), null, bad);
  }
});

test('cidrOf: bloque desde la dirección y el prefijo de una interfaz', () => {
  assert.equal(cidrOf('192.168.10.37', 22).text, '192.168.8.0/22');
  assert.equal(cidrOf('fe80::1234', 64).text, 'fe80::/64');
  assert.equal(cidrOf('192.168.10.37', 40), null);
  assert.equal(cidrOf('nada', 24), null);
});

test('parseRange: completo, abreviado e inválido', () => {
  const r = parseRange('10.0.0.10-10.0.0.50');
  assert.equal(r.size, 41n);
  assert.equal(parseRange('10.0.0.10 - 50').text, '10.0.0.10-10.0.0.50');
  assert.equal(parseRange('2001:db8::1-2001:db8::ff').size, 255n);
  for (const bad of ['10.0.0.50-10.0.0.10', '10.0.0.1-2001:db8::1', '10.0.0.1-256', '10.0.0.1', '10.0.0.1-2-3', '2001:db8::1-ff']) {
    assert.equal(parseRange(bad), null, bad);
  }
});

test('rangeToCidrs: cobertura mínima y exacta', () => {
  assert.deepEqual(rangeToCidrs(parseRange('10.0.0.0-10.0.0.255')).map((c) => c.text), ['10.0.0.0/24']);
  assert.deepEqual(rangeToCidrs(parseRange('10.0.0.10-10.0.0.50')).map((c) => c.text), ['10.0.0.10/31', '10.0.0.12/30', '10.0.0.16/28', '10.0.0.32/28', '10.0.0.48/31', '10.0.0.50/32']);
  assert.deepEqual(rangeToCidrs(parseRange('0.0.0.0-255.255.255.255')).map((c) => c.text), ['0.0.0.0/0']);
  const r = parseRange('192.168.0.7-192.168.3.200');
  const blocks = rangeToCidrs(r);
  assert.equal(blocks.reduce((n, b) => n + b.size, 0n), r.size, 'cubre exactamente el rango');
  for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].first, blocks[i - 1].last + 1n, 'contiguos');
});

test('relation, overlaps y contains', () => {
  const a = parseCidr('10.0.0.0/16');
  const b = parseCidr('10.0.5.0/24');
  assert.equal(relation(a, b), 'contains');
  assert.equal(relation(b, a), 'contained');
  assert.equal(relation(a, parseCidr('10.0.0.0/16')), 'equal');
  assert.equal(relation(a, parseCidr('10.1.0.0/16')), 'disjoint');
  assert.equal(relation(parseRange('10.0.0.10-10.0.0.20'), parseRange('10.0.0.15-10.0.0.30')), 'overlap');
  assert.equal(relation(a, parseCidr('fd00::/8')), 'disjoint', 'familias distintas');
  assert.equal(overlaps(b, parseCidr('10.0.5.128/25')), true);
  assert.equal(overlaps(b, parseCidr('10.0.6.0/24')), false);
  assert.equal(contains(b, '10.0.5.200'), true);
  assert.equal(contains(b, '10.0.6.1'), false);
  assert.equal(contains(b, 'fd00::1'), false);
  assert.equal(contains(parseCidr('fd00:1::/64'), 'fd00:1::abcd'), true);
});

test('usableHosts y broadcastOf, incluidos /31, /32 e IPv6', () => {
  const c24 = parseCidr('192.168.1.0/24');
  const u = usableHosts(c24);
  assert.equal(u.count, 254n);
  assert.equal(formatIp(4, u.first), '192.168.1.1');
  assert.equal(formatIp(4, u.last), '192.168.1.254');
  assert.equal(formatIp(4, broadcastOf(c24)), '192.168.1.255');
  assert.equal(usableHosts(parseCidr('10.0.0.0/30')).count, 2n);
  assert.equal(usableHosts(parseCidr('10.0.0.0/31')).count, 2n);
  assert.equal(broadcastOf(parseCidr('10.0.0.0/31')), null);
  assert.equal(usableHosts(parseCidr('10.0.0.1/32')).count, 1n);
  assert.equal(usableHosts(parseCidr('fd00::/120')).count, 256n);
  assert.equal(broadcastOf(parseCidr('fd00::/120')), null);
});

test('checkGateway', () => {
  const c = parseCidr('192.168.1.0/24');
  assert.equal(checkGateway(c, '192.168.1.1'), 'ok');
  assert.equal(checkGateway(c, '192.168.1.254'), 'ok');
  assert.equal(checkGateway(c, '192.168.1.0'), 'network');
  assert.equal(checkGateway(c, '192.168.1.255'), 'broadcast');
  assert.equal(checkGateway(c, '192.168.2.1'), 'outside');
  assert.equal(checkGateway(c, 'fd00::1'), 'family');
  assert.equal(checkGateway(c, 'x'), 'invalid');
  assert.equal(checkGateway(parseCidr('10.0.0.0/31'), '10.0.0.0'), 'ok', '/31 no tiene red ni broadcast');
  assert.equal(checkGateway(parseCidr('fd00::/64'), 'fd00::1'), 'ok');
});

test('addresses: recorre solo direcciones asignables y exige un máximo', () => {
  assert.deepEqual([...addresses(parseCidr('10.0.0.0/30'), { max: 10 })], ['10.0.0.1', '10.0.0.2']);
  assert.deepEqual([...addresses(parseRange('10.0.0.254-10.0.1.1'), { max: 10 })], ['10.0.0.254', '10.0.0.255', '10.0.1.0', '10.0.1.1']);
  assert.equal([...addresses(parseCidr('192.168.0.0/22'), { max: 1024 })].length, 1022);
  assert.throws(() => [...addresses(parseCidr('10.0.0.0/16'), { max: 1024 })], RangeError);
  assert.throws(() => [...addresses(parseCidr('10.0.0.0/30'), {})], TypeError);
});

test('rangos especiales y alcance privado', () => {
  const kinds = (t) => specialRangesOf(parseCidr(t) ?? parseRange(t)).map((s) => s.kind);
  assert.deepEqual(kinds('192.168.1.0/24'), ['private']);
  assert.deepEqual(kinds('100.64.1.0/24'), ['shared']);
  assert.deepEqual(kinds('224.0.0.0/24'), ['multicast']);
  assert.deepEqual(kinds('8.8.8.0/24'), []);
  assert.ok(kinds('0.0.0.0/0').includes('loopback'));

  for (const t of ['192.168.1.0/24', '10.20.0.0/22', '172.16.5.0/24', '169.254.0.0/16', 'fd12:3456::/64', 'fe80::/64', '192.168.1.10-192.168.1.20']) {
    assert.equal(isPrivateScope(parseCidr(t) ?? parseRange(t)), true, t);
  }
  for (const t of ['8.8.8.0/24', '0.0.0.0/0', '172.15.0.0/16', '172.0.0.0/8', '100.64.0.0/24', '2001:db8::/64', '192.168.255.250-192.169.0.5']) {
    assert.equal(isPrivateScope(parseCidr(t) ?? parseRange(t)), false, t);
  }
});

test('ptrName: nombre de la consulta PTR (IPv4 e IPv6), sin aceptar texto que no sea una IP', () => {
  assert.equal(ptrName('192.168.0.4'), '4.0.168.192.in-addr.arpa');
  assert.equal(ptrName('2001:db8::1'), '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa');
  assert.equal(ptrName('fe80::1%12'), '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.e.f.ip6.arpa');
  for (const bad of ['', 'host.local', '192.168.0', null]) assert.equal(ptrName(bad), null, String(bad));
});

test('localDay: el día según la zona horaria del equipo, no el de UTC', () => {
  // 22:30 y 00:10 locales: en zonas al oeste de UTC, toISOString() ya da otro día.
  assert.equal(localDay(new Date(2026, 11, 10, 22, 30)), '2026-12-10');
  assert.equal(localDay(new Date(2026, 11, 11, 0, 10)), '2026-12-11');
  assert.equal(localDay(new Date(2026, 11, 10, 22, 30).toISOString()), '2026-12-10');
  for (const bad of ['', 'no es fecha', null, undefined]) assert.equal(localDay(bad), null, String(bad));
});
