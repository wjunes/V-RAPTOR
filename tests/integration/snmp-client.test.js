/**
 * Cliente SNMP contra el agente de prueba de net-snmp en 127.0.0.1 (fase 12, bloque 11.1).
 * Nada sale de este equipo.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, privAvailable } from '../../src/services/snmp/client.js';
import { serializeError } from '../../src/core/errors.js';
import { startAgent, freeUdpPort, COMMUNITY, USERS, SYS_DESCR, IF_ROWS } from '../helpers/snmp-agent.js';

const SYS_DESCR_OID = '1.3.6.1.2.1.1.1.0';
const IF_ENTRY = '1.3.6.1.2.1.2.2.1';
const IF_COLUMNS = 4;
const fromHex = (h) => Buffer.from(h, 'hex').toString('utf8');

let agent;
before(async () => { agent = await startAgent(); });
after(async () => { await agent.close(); });

const open = (credential, extra = {}) => createClient({ target: '127.0.0.1', port: agent.port, credential, ...extra });
const v2c = { version: '2c', community: COMMUNITY };
const v3 = (key) => ({ version: '3', ...USERS[key] });

async function withClient(credential, fn, extra) {
  const c = open(credential, extra);
  try { return await fn(c); } finally { c.close(); }
}

test('v2c: GET de escalares, objeto inexistente como noSuchObject y Counter64', async () => {
  await withClient(v2c, async (c) => {
    const [descr, objectId, upTime, missing, hc] = await c.get([SYS_DESCR_OID, '1.3.6.1.2.1.1.2.0', '1.3.6.1.2.1.1.3.0', '1.3.6.1.2.1.1.9.0', '1.3.6.1.2.1.31.1.1.1.6.1.0']);
    assert.equal(fromHex(descr.value), SYS_DESCR);
    assert.deepEqual(objectId, { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.99999.1' });
    assert.deepEqual(upTime, { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 123456 });
    assert.equal(missing.type, 'noSuchObject');
    assert.deepEqual(hc, { oid: '1.3.6.1.2.1.31.1.1.1.6.1.0', type: 'counter64', value: '72057594037927936' });
  });
});

test('v2c: GETNEXT y GETBULK', async () => {
  await withClient(v2c, async (c) => {
    const [next] = await c.getNext(['1.3.6.1.2.1.1.1']);
    assert.equal(next.oid, SYS_DESCR_OID);
    const { scalars, columns } = await c.getBulk(['1.3.6.1.2.1.1.1', `${IF_ENTRY}.2`], 1, 5);
    assert.equal(scalars[0].oid, SYS_DESCR_OID);
    // El agente puede devolver menos repeticiones que las pedidas; nunca más, y en orden.
    const names = columns[0].map((v) => fromHex(v.value));
    assert.ok(names.length >= 1 && names.length <= 5, String(names.length));
    assert.deepEqual(names, ['puerto-1', 'puerto-2', 'puerto-3', 'puerto-4', 'puerto-5'].slice(0, names.length));
  });
});

test('v2c: walk de una tabla completa en varias consultas y de un subárbol inexistente', async () => {
  await withClient(v2c, async (c) => {
    const { values, truncated } = await c.walk(IF_ENTRY);
    assert.equal(truncated, false);
    assert.equal(values.length, IF_ROWS * IF_COLUMNS);
    assert.ok(values.every((v) => v.oid.startsWith(`${IF_ENTRY}.`)));
    assert.equal(values[0].oid, `${IF_ENTRY}.1.1`);
    assert.deepEqual(values.find((v) => v.oid === `${IF_ENTRY}.6.7`), { oid: `${IF_ENTRY}.6.7`, type: 'octets', value: '020000000007' });
    assert.ok(c.stats().requests >= Math.ceil((IF_ROWS * IF_COLUMNS) / 20));
    assert.deepEqual(await c.walk('1.3.6.1.2.1.99'), { values: [], truncated: false });
  });
});

test('límite de valores por equipo: el walk queda truncado', async () => {
  await withClient(v2c, async (c) => {
    const r = await c.walk(IF_ENTRY);
    assert.equal(r.truncated, true);
    assert.equal(r.values.length, 50);
    assert.deepEqual(await c.walk('1.3.6.1.2.1.1'), { values: [], truncated: true });
    assert.equal(c.stats().values, 50);
  }, { maxValues: 50 });
});

test('ritmo: pausa mínima entre consultas y una consulta a la vez', async () => {
  await withClient(v2c, async (c) => {
    const t0 = Date.now();
    await c.walk(IF_ENTRY);
    const { requests } = c.stats();
    assert.ok(Date.now() - t0 >= (requests - 1) * 60, `${requests} consultas en ${Date.now() - t0} ms`);
    const first = c.get([SYS_DESCR_OID]);
    await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_INVALID_ARG', detail: 'invalid: concurrent' });
    await first;
  }, { pauseMs: 60 });
});

// DES: Node 24 (OpenSSL 3) no trae des-cbc; se prueba en Electron (tests/e2e/snmp-electron.test.js).
for (const key of ['noauth', 'sha1auth', 'sha256aes128', 'md5des', 'sha224aes128', 'sha512aes256b', 'sha384aes256r']) {
  const priv = USERS[key].privProtocol;
  test(`v3 ${key}: GET y walk`, { skip: priv && !privAvailable(priv) ? `sin ${priv} en este motor criptográfico` : false }, async () => {
    await withClient(v3(key), async (c) => {
      const [descr] = await c.get([SYS_DESCR_OID]);
      assert.equal(fromHex(descr.value), SYS_DESCR);
      assert.equal((await c.walk(IF_ENTRY)).values.length, IF_ROWS * IF_COLUMNS);
    });
  });
}

test('v3: usuario desconocido y nivel no admitido se informan como credencial rechazada', async () => {
  const fast = { timeoutMs: 1000, retries: 0 };
  await withClient({ ...v3('sha256aes128'), user: 'no-existe' }, async (c) => {
    await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_PERMISSION', detail: 'auth: unknownUserName' });
  }, fast);
  const { privProtocol, privKey, ...authOnly } = v3('sha256aes128');
  await withClient({ ...authOnly, level: 'authNoPriv' }, async (c) => {
    await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_PERMISSION' });
  }, fast);
});

test('credenciales equivocadas: sin respuesta y sin el secreto en el error', async () => {
  const fast = { timeoutMs: 600, retries: 0 };
  const cases = [
    [{ version: '2c', community: 'comunidad-equivocada' }, 'comunidad-equivocada'],
    [{ ...v3('sha256aes128'), authKey: 'clave-auth-equivocada' }, 'clave-auth-equivocada'],
    [{ ...v3('sha256aes128'), privKey: 'clave-priv-equivocada' }, 'clave-priv-equivocada'],
  ];
  for (const [cred, secret] of cases) {
    await withClient(cred, async (c) => {
      const err = await c.get([SYS_DESCR_OID]).then(() => null, (e) => e);
      assert.ok(err, 'debía fallar');
      assert.ok(['E_TIMEOUT', 'E_PERMISSION'].includes(err.code), err.code);
      const text = JSON.stringify(serializeError(err)) + String(err.message) + String(err.stack);
      assert.equal(text.includes(secret), false);
    }, fast);
  }
});

test('equipo sin agente: tiempo agotado con los reintentos indicados', async () => {
  const port = await freeUdpPort();
  const c = createClient({ target: '127.0.0.1', port, credential: v2c, timeoutMs: 500, retries: 1 });
  try {
    const t0 = Date.now();
    await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_TIMEOUT', detail: 'timeout' });
    assert.ok(Date.now() - t0 >= 900, `${Date.now() - t0} ms`);
  } finally {
    c.close();
  }
});

test('cancelación: durante un walk, en espera de respuesta y antes de empezar', async () => {
  const ac = new AbortController();
  const c = open(v2c, { signal: ac.signal, pauseMs: 100 });
  const p = c.walk(IF_ENTRY);
  setTimeout(() => ac.abort(), 150);
  await assert.rejects(p, { code: 'E_CANCELLED' });
  await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_CANCELLED' });
  c.close();

  const port = await freeUdpPort();
  const ac2 = new AbortController();
  const silent = createClient({ target: '127.0.0.1', port, credential: v2c, signal: ac2.signal, timeoutMs: 5000 });
  const t0 = Date.now();
  const q = silent.get([SYS_DESCR_OID]);
  setTimeout(() => ac2.abort(), 100);
  await assert.rejects(q, { code: 'E_CANCELLED' });
  assert.ok(Date.now() - t0 < 2000);
  silent.close();

  const ac3 = new AbortController();
  ac3.abort();
  const pre = open(v2c, { signal: ac3.signal });
  await assert.rejects(pre.get([SYS_DESCR_OID]), { code: 'E_CANCELLED' });
  pre.close();
});

test('protocolo de privacidad sin soporte en el motor criptográfico: error de parámetros, no de red', { skip: privAvailable('des') ? 'este motor tiene DES' : false }, () => {
  assert.throws(() => open(v3('md5des')), { code: 'E_INVALID_ARG', detail: 'invalid: privProtocol-unavailable' });
});

test('cliente cerrado: no envía más consultas', async () => {
  const c = open(v2c);
  c.close();
  await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_CANCELLED', detail: 'closed' });
});
