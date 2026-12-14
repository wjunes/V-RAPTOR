/**
 * Cliente SNMP de solo lectura (fase 12, bloque 11.1): validación, conversiones y
 * verificación estática de que la app no escribe por SNMP ni crea agentes o receptores.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  normalizeCredential, checkTarget, checkOid, compareOid, inSubtree, toValue, snmpError, Reason, createClient,
  AUTH_PROTOCOLS, PRIV_PROTOCOLS, privAvailable,
} from '../../src/services/snmp/client.js';
import { serializeError } from '../../src/core/errors.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const v3 = { version: '3', user: 'admin', level: 'authPriv', authProtocol: 'sha256', authKey: 'clave-auth-1', privProtocol: 'aes128', privKey: 'clave-priv-1' };

test('credenciales v2c: comunidad imprimible de 1 a 255 caracteres, sin campos extra', () => {
  assert.deepEqual(normalizeCredential({ version: '2c', community: 'abc' }), { version: '2c', community: 'abc' });
  for (const bad of [
    { version: '2c', community: '' },
    { version: '2c', community: 'a'.repeat(256) },
    { version: '2c', community: 'con\nsalto' },
    { version: '2c', community: 'x', user: 'y' },
    { version: '1', community: 'x' },
    { version: 2, community: 'x' },
    null,
  ]) assert.throws(() => normalizeCredential(bad), { code: 'E_INVALID_ARG' }, JSON.stringify(bad));
});

test('credenciales v3: nivel, protocolos y claves según el nivel', () => {
  const n = normalizeCredential(v3);
  assert.equal(n.version, '3');
  assert.equal(n.user.name, 'admin');
  assert.equal(n.user.authKey, 'clave-auth-1');
  assert.equal(n.user.privKey, 'clave-priv-1');
  assert.deepEqual(normalizeCredential({ version: '3', user: 'x', level: 'noAuthNoPriv' }).user, { name: 'x', level: 1 });
  for (const auth of AUTH_PROTOCOLS) assert.doesNotThrow(() => normalizeCredential({ ...v3, authProtocol: auth }));
  for (const priv of PRIV_PROTOCOLS) {
    if (privAvailable(priv)) assert.doesNotThrow(() => normalizeCredential({ ...v3, privProtocol: priv }));
    else assert.throws(() => normalizeCredential({ ...v3, privProtocol: priv }), { detail: 'invalid: privProtocol-unavailable' });
  }
  // AES-128 y AES-256 están en todos los motores donde corre la app; DES, en Electron (BoringSSL).
  assert.equal(privAvailable('aes128') && privAvailable('aes256b') && privAvailable('aes256r'), true);
  for (const bad of [
    { ...v3, privProtocol: 'aes192' }, // no disponible en Electron (BoringSSL)
    { ...v3, authProtocol: 'none' },
    { ...v3, authKey: 'corta' }, // menos de 8 caracteres
    { ...v3, privKey: undefined },
    { ...v3, level: 'authNoPriv' }, // trae privacidad sin pedirla
    { version: '3', user: 'x', level: 'noAuthNoPriv', authKey: 'clave-auth-1' },
    { ...v3, user: '' },
    { ...v3, user: 'a'.repeat(33) },
    { ...v3, level: 'otro' },
    { ...v3, extra: 1 },
  ]) assert.throws(() => normalizeCredential(bad), { code: 'E_INVALID_ARG' }, JSON.stringify(bad));
});

test('destinos: solo IP literal de red local', () => {
  assert.equal(checkTarget('192.168.0.1'), 'udp4');
  assert.equal(checkTarget('10.1.2.3'), 'udp4');
  assert.equal(checkTarget('127.0.0.1'), 'udp4');
  assert.equal(checkTarget('fd00::1'), 'udp6');
  for (const bad of ['8.8.8.8', '2001:4860:4860::8888', 'router.local', '', 'fe80::1%eth0', 42, undefined]) {
    assert.throws(() => checkTarget(bad), { code: 'E_INVALID_ARG' }, String(bad));
  }
});

test('createClient rechaza parámetros fuera de los límites', () => {
  const base = { target: '127.0.0.1', credential: { version: '2c', community: 'x' } };
  for (const extra of [{ port: 0 }, { port: 70000 }, { timeoutMs: 100 }, { retries: 9 }, { pauseMs: -1 }, { maxRepetitions: 100 }, { maxValues: 50001 }, { signal: {} }]) {
    assert.throws(() => createClient({ ...base, ...extra }), { code: 'E_INVALID_ARG' }, JSON.stringify(extra));
  }
});

test('OID: validación, orden numérico y subárbol', () => {
  assert.equal(checkOid('1.3.6.1.2.1.1.1.0'), '1.3.6.1.2.1.1.1.0');
  for (const bad of ['', '1', '.1.3', '1.3.', '1.03', '3.1', 'iso.3', '1.3.99999999999']) assert.throws(() => checkOid(bad), { code: 'E_INVALID_ARG' }, bad);
  assert.equal(compareOid('1.3.6.1.2.1.2.2.1.10.9', '1.3.6.1.2.1.2.2.1.10.10') < 0, true);
  assert.equal(compareOid('1.3.6.1', '1.3.6.1.1') < 0, true);
  assert.equal(compareOid('1.3.6.2', '1.3.6.1.9') > 0, true);
  assert.equal(compareOid('1.3.6', '1.3.6'), 0);
  assert.equal(inSubtree('1.3.6.1.2.1.2', '1.3.6.1.2.1.2.2.1.1.1'), true);
  assert.equal(inSubtree('1.3.6.1.2.1.2', '1.3.6.1.2.1.20.1'), false);
  assert.equal(inSubtree('1.3.6.1.2.1.2', '1.3.6.1.2.1.2'), false);
});

test('conversión de valores a objetos serializables', () => {
  assert.deepEqual(toValue({ oid: '1.1', type: 4, value: Buffer.from([0x02, 0xab]) }), { oid: '1.1', type: 'octets', value: '02ab' });
  assert.deepEqual(toValue({ oid: '1.1', type: 2, value: -5 }), { oid: '1.1', type: 'integer', value: -5 });
  assert.deepEqual(toValue({ oid: '1.1', type: 70, value: Buffer.from('00ffffffffffffffff', 'hex') }), { oid: '1.1', type: 'counter64', value: '18446744073709551615' });
  assert.deepEqual(toValue({ oid: '1.1', type: 64, value: '10.0.0.1' }), { oid: '1.1', type: 'ip', value: '10.0.0.1' });
  assert.deepEqual(toValue({ oid: '1.1', type: 128, value: null }), { oid: '1.1', type: 'noSuchObject', value: null });
  assert.deepEqual(toValue({ oid: '1.1', type: 130 }), { oid: '1.1', type: 'endOfMibView', value: null });
  assert.equal(JSON.parse(JSON.stringify(toValue({ oid: '1.1', type: 70, value: Buffer.alloc(0) }))).value, '0');
});

test('los errores SNMP solo llevan un motivo estable', () => {
  const e = snmpError(Reason.AUTH, 'wrongDigest');
  assert.deepEqual(serializeError(e), { code: 'E_PERMISSION', message: 'El equipo rechazó la credencial SNMP.', detail: 'auth: wrongDigest' });
  assert.equal(snmpError(Reason.TIMEOUT).code, 'E_TIMEOUT');
  assert.equal(snmpError(Reason.ABORTED).code, 'E_CANCELLED');
});

function collect(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'vendor') collect(full, out); } else if (/\.(c|m)?js$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('solo lectura por construcción: la app no escribe por SNMP ni crea agentes ni receptores', () => {
  const files = collect(path.join(ROOT, 'src'));
  const client = path.join(ROOT, 'src', 'services', 'snmp', 'client.js');
  const importers = files.filter((f) => /from\s+['"]net-snmp['"]|require\(\s*['"]net-snmp['"]\s*\)|import\(\s*['"]net-snmp['"]\s*\)/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(importers.map((f) => path.relative(ROOT, f)), [path.relative(ROOT, client)], 'net-snmp solo se importa desde services/snmp/client.js');

  const forbidden = /\b(createAgent|createReceiver|createSubagent|createModuleStore|createMib)\b|\.(set|trap|inform)\s*\(|\b(SetRequestPdu|TrapPdu|TrapV2Pdu|InformRequestPdu)\b/;
  const source = readFileSync(client, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.equal(forbidden.test(source), false, 'el cliente no usa set, traps, informes, agentes ni receptores');
  for (const f of files) {
    if (f === client) continue;
    const s = readFileSync(f, 'utf8');
    if (/snmp/i.test(s)) assert.equal(/\b(createAgent|createReceiver|createSubagent)\b/.test(s), false, path.relative(ROOT, f));
  }
  // El renderer y el preload no lo importan (ni nada de services/snmp).
  for (const f of files.filter((x) => x.includes(`${path.sep}renderer${path.sep}`) || x.includes(`${path.sep}preload${path.sep}`))) {
    assert.equal(/net-snmp|services\/snmp/.test(readFileSync(f, 'utf8')), false, path.relative(ROOT, f));
  }
});

test('el objeto cliente solo expone métodos de lectura', () => {
  const c = createClient({ target: '127.0.0.1', port: 1, credential: { version: '2c', community: 'x' } });
  try {
    assert.deepEqual(Object.keys(c).sort(), ['close', 'get', 'getBulk', 'getNext', 'stats', 'version', 'walk']);
    // `version` (15.5) solo dice si usar contexto (v3) o comunidad indexada (v2c): ningún secreto.
    assert.equal(c.version, '2c');
    assert.equal(JSON.stringify(c).includes('"x"'), false);
    assert.equal(Object.isFrozen(c), true);
  } finally {
    c.close();
  }
});
