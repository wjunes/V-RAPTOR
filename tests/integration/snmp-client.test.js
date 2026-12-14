/**
 * Cliente SNMP contra el agente de prueba de net-snmp en 127.0.0.1 (fase 12, bloque 11.1).
 * Nada sale de este equipo.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, privAvailable } from '../../src/services/snmp/client.js';
import { serializeError } from '../../src/core/errors.js';
import { startAgent, freeUdpPort, COMMUNITY, INDEXED, USERS, SYS_DESCR, IF_ROWS, IF_COLUMNS, COUNTER64_OID } from '../helpers/snmp-agent.js';

const SYS_DESCR_OID = '1.3.6.1.2.1.1.1.0';
const IF_ENTRY = '1.3.6.1.2.1.2.2.1';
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
    const [descr, objectId, upTime, missing, hc] = await c.get([SYS_DESCR_OID, '1.3.6.1.2.1.1.2.0', '1.3.6.1.2.1.1.3.0', '1.3.6.1.2.1.1.9.0', COUNTER64_OID]);
    assert.equal(fromHex(descr.value), SYS_DESCR);
    assert.deepEqual(objectId, { oid: '1.3.6.1.2.1.1.2.0', type: 'oid', value: '1.3.6.1.4.1.99999.1' });
    assert.deepEqual(upTime, { oid: '1.3.6.1.2.1.1.3.0', type: 'timeticks', value: 123456 });
    assert.equal(missing.type, 'noSuchObject');
    assert.deepEqual(hc, { oid: COUNTER64_OID, type: 'counter64', value: '72057594037927936' });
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

/* ---------- Contexto SNMPv3 (fase 15, bloque 15.3) ---------- */

import { CONTEXT } from '../helpers/snmp-agent.js';

test('15.3: contexto SNMPv3 por consulta, en la misma sesión, y se restablece al terminar', async () => {
  const ctxAgent = await startAgent({ withContext: true });
  const c = createClient({ target: '127.0.0.1', port: ctxAgent.port, credential: v3('noauth'), pauseMs: 0 });
  try {
    const SYS_NAME = '1.3.6.1.2.1.1.5.0';
    const text = async (o) => fromHex((await c.get([SYS_NAME], o))[0].value);
    assert.equal(await text(), 'agente-prueba', 'sin contexto: el agente principal');
    assert.equal(await text({ context: CONTEXT.name }), CONTEXT.sysName, 'con contexto: lo que atiende ese contexto');
    assert.equal(await text(), 'agente-prueba', 'la consulta siguiente vuelve al contexto por defecto');
    const next = await c.getNext(['1.3.6.1.2.1.1'], { context: CONTEXT.name });
    assert.equal(fromHex(next[0].value), CONTEXT.sysName, 'GETNEXT con contexto');
    assert.equal(await text({ context: '' }), 'agente-prueba', "'' es el contexto por defecto");
  } finally {
    c.close();
    await ctxAgent.close();
  }
});

test('15.3: contexto inválido o con SNMPv2c: error de parámetros, sin enviar nada', async () => {
  const c2 = open(v2c);
  const c3 = open(v3('noauth'));
  try {
    await assert.rejects(c2.get([SYS_DESCR_OID], { context: 'vlan-20' }), { code: 'E_INVALID_ARG' });
    for (const bad of ['con espacio', 'x'.repeat(33), 5, 'ñandú']) {
      await assert.rejects(c3.walk('1.3.6.1.2.1.1', { context: bad }), { code: 'E_INVALID_ARG' });
    }
    assert.equal(c2.stats().requests + c3.stats().requests, 0);
  } finally {
    c2.close();
    c3.close();
  }
});

test('15.5: comunidad indexada de v2c por consulta, y se restablece al terminar', async () => {
  const fast = { timeoutMs: 500, retries: 0 };
  await withClient({ version: '2c', community: INDEXED.community }, async (c) => {
    const [descr] = await c.get([SYS_DESCR_OID], { communityIndex: INDEXED.vlan });
    assert.equal(fromHex(descr.value), SYS_DESCR, 'con índice: el agente acepta comunidad@20');
    const w = await c.walk('1.3.6.1.2.1.1', { communityIndex: INDEXED.vlan });
    assert.ok(w.values.length > 0, 'walk con índice');
    await assert.rejects(c.get([SYS_DESCR_OID]), { code: 'E_TIMEOUT' }, 'sin índice, la comunidad sola no es válida: se restableció');
    await assert.rejects(c.get([SYS_DESCR_OID], { communityIndex: 30 }), { code: 'E_TIMEOUT' }, 'otro índice no lo acepta');
  }, fast);
});

test('15.5: índice de comunidad inválido o con SNMPv3: error de parámetros, sin enviar nada', async () => {
  const c2 = open(v2c);
  const c3 = open(v3('noauth'));
  try {
    await assert.rejects(c3.get([SYS_DESCR_OID], { communityIndex: 20 }), { code: 'E_INVALID_ARG' });
    for (const bad of [0, 4095, -1, 'abc', 1.5, '20x']) {
      await assert.rejects(c2.walk('1.3.6.1.2.1.1', { communityIndex: bad }), { code: 'E_INVALID_ARG' });
    }
    assert.equal(c2.stats().requests + c3.stats().requests, 0);
  } finally {
    c2.close();
    c3.close();
  }
});

/**
 * El agente de net-snmp reenvía por contexto GET y GETNEXT, pero no GETBULK (lo vuelve a codificar
 * sin nonRepeaters ni maxRepetitions). Para walk y getBulk se verifica el paquete que sale: un
 * socket UDP local recibe el primer pedido de la sesión y se busca el nombre del contexto.
 */
test('15.3: walk y getBulk envían el contexto pedido, y sin contexto no lo envían', async () => {
  const dgram = await import('node:dgram');
  const sock = dgram.createSocket('udp4');
  await new Promise((resolve) => sock.bind(0, '127.0.0.1', resolve));
  const packets = [];
  sock.on('message', (msg) => packets.push(msg));
  const first = async (fn) => {
    packets.length = 0;
    const c = createClient({ target: '127.0.0.1', port: sock.address().port, credential: v3('noauth'), timeoutMs: 500, retries: 0, pauseMs: 0 });
    try { await fn(c).catch(() => {}); } finally { c.close(); }
    return Buffer.concat(packets);
  };
  try {
    const name = Buffer.from(CONTEXT.name);
    assert.ok((await first((c) => c.walk('1.3.6.1.2.1.1', { context: CONTEXT.name }))).includes(name), 'walk con contexto');
    assert.ok((await first((c) => c.getBulk(['1.3.6.1.2.1.1'], 0, 5, { context: CONTEXT.name }))).includes(name), 'getBulk con contexto');
    const plain = await first((c) => c.walk('1.3.6.1.2.1.1'));
    assert.ok(plain.length > 0, 'salió un pedido');
    assert.equal(plain.includes(name), false, 'sin contexto no se envía');
  } finally {
    sock.close();
  }
});
