/**
 * Credenciales SNMP (fase 12, bloque 11.2): almacén seguro, repositorio, servicio y canales IPC.
 * safeStorage es un doble: cifra de forma reversible y verificable, sin el texto en claro.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createSnmpCredentialRepository } from '../../src/persistence/snmp-credentials.js';
import { createSecretVault } from '../../src/main/secret-vault.js';
import { createSnmpCredentialService } from '../../src/main/snmp-credentials.js';
import { createIpcRouter } from '../../src/main/ipc/router.js';
import { registerSnmpHandlers } from '../../src/main/ipc/handlers/snmp.js';

/** Doble de safeStorage: XOR con una clave fija y un prefijo, para comprobar que no queda el texto. */
function fakeSafeStorage({ available = true, backend = 'gnome_libsecret', failDecrypt = false } = {}) {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (s) => Buffer.concat([Buffer.from('v10'), Buffer.from(s, 'utf8').map((b) => b ^ key)]),
    decryptString: (b) => {
      if (failDecrypt) throw new Error('no se pudo descifrar');
      return Buffer.from(b.subarray(3)).map((x) => x ^ key).toString('utf8');
    },
  };
}

function setup(storage = {}, platform = 'win32') {
  const db = openDatabase(':memory:');
  const topo = createTopologyRepository(db);
  const networkId = topo.createNetwork({ name: 'Oficina' }).id;
  const repo = createSnmpCredentialRepository(db);
  const safeStorage = fakeSafeStorage(storage);
  const service = createSnmpCredentialService({ repo, vault: createSecretVault({ safeStorage, platform }) });
  return { db, topo, networkId, repo, service, safeStorage };
}

const V2C = { version: '2c', community: 'comunidad-secreta-1' };
const V3 = { version: '3', user: 'monitor', level: 'authPriv', authProtocol: 'sha256', authKey: 'clave-auth-secreta', privProtocol: 'aes128', privKey: 'clave-priv-secreta' };
const SECRETS = ['comunidad-secreta-1', 'clave-auth-secreta', 'clave-priv-secreta'];

/** Todo lo que la base guarda, como texto, para buscar secretos en claro. */
function dump(db) {
  const tables = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`).all().map((r) => r.name);
  return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all(), (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v))).join('\n');
}

test('almacén seguro: disponible en Windows; en Linux solo con un llavero real', () => {
  const s = (o, platform) => createSecretVault({ safeStorage: fakeSafeStorage(o), platform }).status();
  assert.deepEqual(s({}, 'win32'), { available: true, reason: null, backend: 'dpapi' });
  assert.deepEqual(s({ backend: 'gnome_libsecret' }, 'linux'), { available: true, reason: null, backend: 'gnome_libsecret' });
  assert.deepEqual(s({ backend: 'kwallet5' }, 'linux'), { available: true, reason: null, backend: 'kwallet5' });
  assert.deepEqual(s({ backend: 'basic_text' }, 'linux'), { available: false, reason: 'basic_text', backend: 'basic_text' });
  assert.deepEqual(s({ available: false }, 'win32'), { available: false, reason: 'unavailable', backend: null });
  const throwing = { isEncryptionAvailable: () => { throw new Error('x'); } };
  assert.equal(createSecretVault({ safeStorage: throwing, platform: 'win32' }).status().available, false);
});

test('crear: el secreto se guarda cifrado y nunca vuelve a la interfaz', () => {
  const { db, networkId, service } = setup();
  const a = service.create({ networkId, name: ' Switches ', credential: V2C });
  const b = service.create({ networkId, name: 'Core v3', credential: V3 });
  assert.deepEqual(Object.keys(a).sort(), ['authProtocol', 'createdAt', 'id', 'level', 'name', 'networkId', 'privProtocol', 'updatedAt', 'user', 'version']);
  assert.equal(a.name, 'Switches');
  assert.deepEqual({ version: b.version, user: b.user, level: b.level, authProtocol: b.authProtocol, privProtocol: b.privProtocol }, { version: '3', user: 'monitor', level: 'authPriv', authProtocol: 'sha256', privProtocol: 'aes128' });
  const listed = JSON.stringify(service.list({ networkId }));
  for (const secret of SECRETS) {
    assert.equal(listed.includes(secret), false, `la lista no incluye ${secret}`);
    assert.equal(dump(db).includes(secret), false, `la base no guarda ${secret} en claro`);
  }
  assert.equal(service.list({ networkId }).length, 2);
});

test('resolve (solo proceso principal) devuelve la credencial completa para el cliente', () => {
  const { networkId, service } = setup();
  const a = service.create({ networkId, name: 'A', credential: V2C });
  const b = service.create({ networkId, name: 'B', credential: V3 });
  const c = service.create({ networkId, name: 'C', credential: { version: '3', user: 'ro', level: 'noAuthNoPriv' } });
  const d = service.create({ networkId, name: 'D', credential: { version: '2c', community: 'public' } });
  assert.deepEqual(service.resolve(a.id).credential, V2C);
  assert.deepEqual(service.resolve(b.id).credential, V3);
  assert.deepEqual(service.resolve(c.id).credential, { version: '3', user: 'ro', level: 'noAuthNoPriv' });
  assert.equal(service.resolve(a.id).defaultCommunity, false);
  assert.equal(service.resolve(d.id).defaultCommunity, true);
});

test('sin almacén seguro no se guarda nada (S-D4)', () => {
  for (const [storage, platform] of [[{ available: false }, 'win32'], [{ backend: 'basic_text' }, 'linux']]) {
    const { db, networkId, service } = setup(storage, platform);
    assert.equal(service.storage().available, false);
    const before = db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n;
    assert.throws(() => service.create({ networkId, name: 'A', credential: V2C }), { code: 'E_FORBIDDEN' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM snmp_credentials').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n, before);
  }
});

test('credenciales incoherentes se rechazan antes de cifrar', () => {
  const { networkId, service } = setup();
  for (const bad of [
    { version: '3', user: 'x', level: 'authPriv', authProtocol: 'sha', authKey: 'clave-auth-1' },
    { version: '3', user: 'x', level: 'noAuthNoPriv', authProtocol: 'sha', authKey: 'clave-auth-1' },
    { version: '2c', community: 'x', user: 'y' },
    { version: '3', level: 'noAuthNoPriv' },
  ]) assert.throws(() => service.create({ networkId, name: 'X', credential: bad }), { code: 'E_INVALID_ARG' }, JSON.stringify(bad));
  assert.equal(service.list({ networkId }).length, 0);
});

test('cambiar el nombre, reemplazar el secreto, nombre repetido y borrar', () => {
  const { networkId, service } = setup();
  const a = service.create({ networkId, name: 'A', credential: V2C });
  service.create({ networkId, name: 'B', credential: V2C });
  assert.equal(service.update({ id: a.id, name: 'Acceso' }).name, 'Acceso');
  assert.deepEqual(service.resolve(a.id).credential, V2C, 'cambiar el nombre no toca el secreto');
  const changed = service.update({ id: a.id, credential: V3 });
  assert.equal(changed.version, '3');
  assert.deepEqual(service.resolve(a.id).credential, V3);
  assert.throws(() => service.update({ id: a.id, name: 'b' }), { code: 'E_INVALID_ARG', message: /Ya existe/ });
  assert.throws(() => service.create({ networkId, name: 'ACCESO', credential: V2C }), { code: 'E_INVALID_ARG', message: /Ya existe/ });
  assert.deepEqual(service.delete({ id: a.id }), { deleted: true });
  assert.throws(() => service.resolve(a.id), { code: 'E_INVALID_ARG' });
  assert.throws(() => service.delete({ id: a.id }), { code: 'E_INVALID_ARG' });
  assert.throws(() => service.create({ networkId: 999, name: 'Z', credential: V2C }), { code: 'E_INVALID_ARG', message: /red indicada/ });
});

test('registro de actividad: crear, cambiar y borrar, sin el secreto', () => {
  const { db, topo, networkId, service } = setup();
  const a = service.create({ networkId, name: 'A', credential: V3 });
  service.update({ id: a.id, credential: { ...V3, authKey: 'otra-clave-secreta' } });
  service.delete({ id: a.id });
  const log = topo.listActivity(networkId).filter((x) => x.action.startsWith('credential-'));
  assert.deepEqual(log.map((x) => x.action).sort(), ['credential-created', 'credential-deleted', 'credential-updated']);
  const updated = log.find((x) => x.action === 'credential-updated');
  assert.deepEqual(updated.detail.changed, ['definition', 'secret']);
  const text = JSON.stringify(log) + dump(db);
  for (const secret of [...SECRETS, 'otra-clave-secreta']) assert.equal(text.includes(secret), false, secret);
});

test('borrar la red borra sus credenciales', () => {
  const { db, topo, networkId, service } = setup();
  service.create({ networkId, name: 'A', credential: V2C });
  topo.deleteNetwork(networkId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM snmp_credentials').get().n, 0);
});

test('si no se puede descifrar (base copiada de otro usuario), se pide escribir el secreto de nuevo', () => {
  const { db, networkId, repo } = setup();
  const ok = createSnmpCredentialService({ repo, vault: createSecretVault({ safeStorage: fakeSafeStorage(), platform: 'win32' }) });
  const a = ok.create({ networkId, name: 'A', credential: V2C });
  const broken = createSnmpCredentialService({ repo, vault: createSecretVault({ safeStorage: fakeSafeStorage({ failDecrypt: true }), platform: 'win32' }) });
  assert.throws(() => broken.resolve(a.id), { code: 'E_PERMISSION', message: /Vuelva a escribir/ });
  db.close();
});

test('canales IPC: esquema cerrado y errores sin el valor recibido', async () => {
  const { networkId, service } = setup();
  const handlers = new Map();
  const router = createIpcRouter({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler() {} }, isTrustedOrigin: () => true });
  registerSnmpHandlers(router, service);
  const call = (ch, arg) => handlers.get(ch)({ senderFrame: { url: 'app://vraptor/index.html' } }, arg);

  assert.deepEqual(await call('snmp:getStorage'), { ok: true, data: { available: true, reason: null } });
  const created = await call('snmp:createCredential', { networkId, name: 'A', credential: V3 });
  assert.equal(created.ok, true);
  assert.equal(JSON.stringify(created).includes('clave-auth-secreta'), false);
  const listed = await call('snmp:listCredentials', { networkId });
  assert.equal(listed.data.length, 1);

  const short = await call('snmp:createCredential', { networkId, name: 'B', credential: { ...V3, authKey: 'corta77' } });
  assert.equal(short.error.code, 'E_INVALID_ARG');
  assert.equal(JSON.stringify(short).includes('corta77'), false, 'el error no repite el secreto');
  const extra = await call('snmp:createCredential', { networkId, name: 'B', credential: { ...V2C, secreto: 'x' } });
  assert.equal(extra.error.code, 'E_INVALID_ARG');
  const v1 = await call('snmp:createCredential', { networkId, name: 'B', credential: { version: '1', community: 'x' } });
  assert.equal(v1.error.code, 'E_INVALID_ARG');
  const aes192 = await call('snmp:createCredential', { networkId, name: 'B', credential: { ...V3, privProtocol: 'aes192' } });
  assert.equal(aes192.error.code, 'E_INVALID_ARG');
  const control = await call('snmp:createCredential', { networkId, name: 'B', credential: { version: '2c', community: 'con\ttab' } });
  assert.equal(control.error.code, 'E_INVALID_ARG');
  assert.equal((await call('snmp:updateCredential', { id: created.data.id, name: 'Nuevo' })).data.name, 'Nuevo');
  assert.equal((await call('snmp:deleteCredential', { id: created.data.id })).ok, true);
});
