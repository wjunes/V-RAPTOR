import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIp, isValidHostname } from '../../src/core/net-address.js';

test('direcciones de red local', () => {
  for (const ip of ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254', '192.168.1.20', '169.254.10.20', '127.0.0.1', '::1', 'fe80::1', 'fe80::1%12', 'fd12:3456::1', 'fc00::1', '::ffff:192.168.0.1']) {
    assert.equal(classifyIp(ip).local, true, ip);
  }
});

test('direcciones públicas o inválidas', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '100.64.0.1', '2001:db8::1', '2800:a4::1', '::ffff:8.8.8.8', 'nada', '', '999.1.1.1']) {
    assert.equal(classifyIp(ip).local, false, ip);
  }
  assert.equal(classifyIp('8.8.8.8').kind, 'pública');
  assert.equal(classifyIp('x').kind, 'inválida');
});

test('nombres de host', () => {
  for (const h of ['nas', 'nas.local', 'pc-oficina', 'srv01.lan.example']) assert.equal(isValidHostname(h), true, h);
  for (const h of ['', '-a', 'a-', 'a..b', 'a b', 'a;rm', 'http://x', 'x'.repeat(254), `${'a'.repeat(64)}.lan`]) assert.equal(isValidHostname(h), false, h);
});
