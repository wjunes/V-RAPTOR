/**
 * Credenciales de API y huellas TLS aceptadas (fase 15, bloque 15.8.2): repositorio, servicio y
 * canales IPC. safeStorage es un doble que cifra de forma reversible, sin dejar el texto en claro.
 * La lectura real de certificados está en tests/integration/tls-pins.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createApiCredentialRepository, createTlsPinRepository } from '../../src/persistence/api-credentials.js';
import { createSecretVault } from '../../src/main/secret-vault.js';
import { createApiCredentialService, splitApiCredential } from '../../src/main/api-credentials.js';
import { apiTarget, createTlsPinService } from '../../src/main/tls-pins.js';
import { createIpcRouter } from '../../src/main/ipc/router.js';
import { registerIntelHandlers } from '../../src/main/ipc/handlers/intel.js';

function fakeSafeStorage({ available = true } = {}) {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s) => Buffer.concat([Buffer.from('v10'), Buffer.from(s, 'utf8').map((b) => b ^ key)]),
    decryptString: (b) => Buffer.from(b.subarray(3)).map((x) => x ^ key).toString('utf8'),
  };
}

const TOKEN = 'token-api-secreto-123';
const PASSWORD = 'clave-api-secreta-456';
const PIN_A = 'a'.repeat(64);
const PIN_B = 'b'.repeat(64);

function setup({ available = true } = {}) {
  const db = openDatabase(':memory:');
  const topo = createTopologyRepository(db);
  const networkId = topo.createNetwork({ name: 'Oficina' }).id;
  const repo = createApiCredentialRepository(db);
  const service = createApiCredentialService({ repo, vault: createSecretVault({ safeStorage: fakeSafeStorage({ available }), platform: 'win32' }) });
  return { db, topo, networkId, repo, service };
}

/** Todo lo que guarda la base, como texto, para buscar secretos en claro. */
function dump(db) {
  const tables = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`).all().map((r) => r.name);
  return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all(), (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v))).join('\n');
}
const activity = (db) => db.prepare("SELECT action, detail_json FROM activity_log WHERE action <> 'network-created' ORDER BY id").all().map((r) => ({ action: r.action, detail: JSON.parse(r.detail_json) }));

test('crear: el secreto se guarda cifrado, no vuelve a la interfaz y no va al registro', () => {
  const { db, networkId, service } = setup();
  const t = service.create({ networkId, name: 'Firewall', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
  const b = service.create({ networkId, name: 'SRX', port: 8443, credential: { adapter: 'juniper', kind: 'basic', user: 'lector', secret: PASSWORD } });
  assert.deepEqual(Object.keys(t).sort(), ['adapter', 'createdAt', 'id', 'kind', 'name', 'networkId', 'port', 'updatedAt', 'user', 'vdom']);
  assert.deepEqual([t.kind, t.user, t.port], ['token', null, null]);
  assert.deepEqual([b.kind, b.user, b.port, b.adapter], ['basic', 'lector', 8443, 'juniper']);
  const listed = JSON.stringify(service.list({ networkId }));
  const all = dump(db);
  for (const secret of [TOKEN, PASSWORD]) {
    assert.equal(listed.includes(secret), false, 'la lista no trae el secreto');
    assert.equal(all.includes(secret), false, 'la base no tiene el secreto en claro');
  }
  assert.deepEqual(activity(db).map((a) => a.action), ['api-credential-created', 'api-credential-created']);
  assert.equal(JSON.stringify(activity(db)).includes(TOKEN), false);
  // Solo el proceso principal lo descifra.
  assert.deepEqual(service.resolve(t.id).auth, { kind: 'token', token: TOKEN });
  assert.deepEqual(service.resolve(b.id).auth, { kind: 'basic', user: 'lector', password: PASSWORD });
});

test('cambiar: nombre y puerto sin tocar el secreto; el secreto se reemplaza completo', () => {
  const { db, networkId, service } = setup();
  const c = service.create({ networkId, name: 'FW', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
  const renamed = service.update({ id: c.id, name: 'FW sede', port: 10443 });
  assert.deepEqual([renamed.name, renamed.port], ['FW sede', 10443]);
  assert.deepEqual(service.resolve(c.id).auth, { kind: 'token', token: TOKEN }, 'el secreto sigue igual');
  service.update({ id: c.id, credential: { adapter: 'juniper', kind: 'basic', user: 'ro', secret: PASSWORD } });
  assert.deepEqual(service.resolve(c.id).auth, { kind: 'basic', user: 'ro', password: PASSWORD });
  const log = activity(db).filter((a) => a.action === 'api-credential-updated');
  assert.deepEqual(log.map((a) => a.detail.changed), [['name', 'port'], ['definition', 'secret']]);
  assert.equal(dump(db).includes(PASSWORD), false);
});

test('VDOM (15.9.2): solo en FortiOS, se cambia sin tocar el secreto y no aplica si deja de ser FortiOS', () => {
  const { db, networkId, service } = setup();
  const fw = service.create({ networkId, name: 'FW', port: null, vdom: 'sede_1', credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
  assert.equal(fw.vdom, 'sede_1');
  assert.equal(service.create({ networkId, name: 'FW2', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } }).vdom, null, 'sin VDOM: root al consultar');
  assert.throws(() => service.create({ networkId, name: 'SRX', port: null, vdom: 'root', credential: { adapter: 'juniper', kind: 'token', secret: TOKEN } }), /no es válida/);
  for (const bad of ['', 'dos palabras', 'a'.repeat(32), 'v;x']) assert.throws(() => service.update({ id: fw.id, vdom: bad }), /no es válida/, bad);
  assert.equal(service.update({ id: fw.id, vdom: 'root' }).vdom, 'root');
  assert.deepEqual(service.resolve(fw.id).auth, { kind: 'token', token: TOKEN }, 'el secreto sigue igual');
  assert.equal(service.update({ id: fw.id, vdom: 'root' }).vdom, 'root');
  // Pasa a ser de Junos: el VDOM se borra.
  assert.equal(service.update({ id: fw.id, credential: { adapter: 'juniper', kind: 'token', secret: TOKEN } }).vdom, null);
  assert.throws(() => service.update({ id: fw.id, vdom: 'root' }), /no es válida/, 'Junos no tiene VDOM');
  const log = activity(db).filter((a) => a.action.startsWith('api-credential-') && a.detail.credentialId === fw.id);
  assert.deepEqual(log.map((a) => [a.action, a.detail.vdom, a.detail.changed]), [
    ['api-credential-created', 'sede_1', undefined],
    ['api-credential-updated', 'root', ['vdom']],
    ['api-credential-updated', null, ['vdom', 'definition', 'secret']],
  ], 'el mismo VDOM otra vez no registra un cambio');
});

test('nombre repetido, red inexistente, borrar y borrar la red', () => {
  const { db, topo, networkId, service } = setup();
  const c = service.create({ networkId, name: 'FW', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
  assert.throws(() => service.create({ networkId, name: 'fw', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } }), /Ya existe/);
  assert.throws(() => service.create({ networkId: 999, name: 'X', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } }), /red indicada no existe/);
  assert.deepEqual(service.delete({ id: c.id }), { deleted: true });
  assert.equal(service.list({ networkId }).length, 0);
  assert.ok(activity(db).some((a) => a.action === 'api-credential-deleted'));
  service.create({ networkId, name: 'Otra', port: null, credential: { adapter: 'juniper', kind: 'token', secret: TOKEN } });
  topo.deleteNetwork(networkId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM api_credentials').get().n, 0, 'se borra con la red');
});

test('sin almacén seguro no se guarda', () => {
  const { networkId, service } = setup({ available: false });
  assert.deepEqual(service.storage(), { available: false, reason: 'unavailable' });
  assert.throws(() => service.create({ networkId, name: 'FW', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } }), (e) => e.code === 'E_FORBIDDEN');
});

test('definición: esquema cerrado y mismas reglas que el cliente', () => {
  assert.deepEqual(splitApiCredential({ adapter: 'juniper', kind: 'token', secret: 'x' }).definition, { adapter: 'juniper', kind: 'token', user: null });
  for (const c of [
    null,
    { adapter: 'cisco', kind: 'token', secret: 'x' },
    { adapter: 'juniper', kind: 'otro', secret: 'x' },
    { adapter: 'juniper', kind: 'token', secret: '' },
    { adapter: 'juniper', kind: 'token', user: 'u', secret: 'x' },
    { adapter: 'juniper', kind: 'basic', secret: 'x' },
    { adapter: 'juniper', kind: 'basic', user: 'a:b', secret: 'x' },
    { adapter: 'juniper', kind: 'token', secret: 'con\nsalto' },
  ]) {
    assert.throws(() => splitApiCredential(c), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(c));
  }
});

test('huellas: aceptar, la misma otra vez, cambiarla (con la anterior en el registro)', () => {
  const { db, networkId } = setup();
  const pins = createTlsPinRepository(db);
  assert.equal(pins.accept(networkId, { ip: '192.168.1.1', port: 443, sha256: PIN_A }).change, 'accepted');
  assert.equal(pins.accept(networkId, { ip: '192.168.1.1', port: 443, sha256: PIN_A, note: 'consola' }).change, 'unchanged');
  assert.equal(pins.get(networkId, '192.168.1.1', 443).note, 'consola');
  const r = pins.accept(networkId, { ip: '192.168.1.1', port: 443, sha256: PIN_B, note: null });
  assert.equal(r.change, 'changed');
  assert.equal(r.pin.sha256, PIN_B);
  assert.equal(pins.accept(networkId, { ip: '192.168.1.1', port: 8443, sha256: PIN_A }).change, 'accepted', 'otro puerto, otra huella');
  assert.equal(pins.list(networkId).length, 2);
  const log = activity(db);
  assert.deepEqual(log.map((a) => a.action), ['tls-pin-accepted', 'tls-pin-changed', 'tls-pin-accepted']);
  assert.deepEqual(log[1].detail, { ip: '192.168.1.1', port: 443, previous: PIN_A, sha256: PIN_B });
});

test('servicio de huellas: destino privado; aceptar exige que el equipo presente esa huella', async () => {
  const { db, networkId } = setup();
  let presented = PIN_A;
  const probe = async ({ ip, port }) => ({ sha256: presented, subject: 'CN=x', issuer: 'CN=x', validFrom: '2026-01-01T00:00:00.000Z', validTo: '2126-01-01T00:00:00.000Z', selfSigned: true, ip, port });
  const svc = createTlsPinService({ repo: createTlsPinRepository(db), probe });
  for (const ip of ['8.8.8.8', 'equipo.local', '127.0.0.1']) await assert.rejects(svc.probe({ networkId, ip, port: 443 }), (e) => e.code === 'E_INVALID_ARG', ip);
  assert.equal(apiTarget('127.0.0.1', { allowLoopback: true }), '127.0.0.1');
  const first = await svc.probe({ networkId, ip: '192.168.1.1', port: 443 });
  assert.deepEqual([first.status, first.pinned], ['new', null]);
  await svc.accept({ networkId, ip: '192.168.1.1', port: 443, sha256: PIN_A });
  assert.equal((await svc.probe({ networkId, ip: '192.168.1.1', port: 443 })).status, 'same');
  assert.equal(svc.pinFor({ networkId, ip: '192.168.1.1', port: 443 }), PIN_A);
  presented = PIN_B;
  assert.equal((await svc.probe({ networkId, ip: '192.168.1.1', port: 443 })).status, 'changed');
  await assert.rejects(svc.accept({ networkId, ip: '192.168.1.1', port: 443, sha256: PIN_A }), (e) => e.code === 'E_FORBIDDEN', 'no se fija una huella que el equipo ya no presenta');
});

test('canales intel:*: esquemas cerrados; el error no repite el secreto', async () => {
  const handlers = new Map();
  const router = createIpcRouter({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler() {} }, isTrustedOrigin: () => true });
  const calls = [];
  const rec = (name) => (input) => (calls.push([name, input]), { ok: true });
  registerIntelHandlers(router, {
    apiCredentials: { storage: rec('storage'), list: rec('list'), create: rec('create'), update: rec('update'), delete: rec('delete') },
    tlsPins: { list: rec('pins'), probe: rec('probe'), accept: rec('accept') },
  });
  assert.deepEqual(router.channels().filter((c) => c.startsWith('intel:')).sort(), ['intel:acceptTlsPin', 'intel:createApiCredential', 'intel:deleteApiCredential', 'intel:getApiStorage', 'intel:listApiCredentials', 'intel:listTlsPins', 'intel:probeCertificate', 'intel:updateApiCredential']);
  const call = (ch, arg) => handlers.get(ch)({ senderFrame: { url: 'app://vraptor/index.html' } }, arg);
  const good = { networkId: 1, name: 'FW', port: null, credential: { adapter: 'fortinet', kind: 'token', secret: 'secreto-que-no-sale' } };
  assert.equal((await call('intel:createApiCredential', good)).ok, true);
  assert.equal((await call('intel:createApiCredential', { ...good, vdom: 'sede_1' })).ok, true);
  assert.equal((await call('intel:updateApiCredential', { id: 1, vdom: null })).ok, true);
  assert.equal((await call('intel:updateApiCredential', { id: 1, vdom: 'root' })).ok, true);
  for (const bad of [
    { ...good, extra: 1 },
    { ...good, credential: { ...good.credential, adapter: 'cisco' } },
    { ...good, credential: { ...good.credential, secret: 'secreto-que-no-sale\n' } },
    { ...good, port: 0 },
    { ...good, vdom: 'dos palabras' },
    { ...good, vdom: 'a'.repeat(32) },
  ]) {
    const r = await call('intel:createApiCredential', bad);
    assert.equal(r.ok, false);
    assert.equal(JSON.stringify(r).includes('secreto-que-no-sale'), false);
  }
  assert.equal((await call('intel:probeCertificate', { networkId: 1, ip: '192.168.1.1', port: 443 })).ok, true);
  assert.equal((await call('intel:acceptTlsPin', { networkId: 1, ip: '192.168.1.1', port: 443, sha256: 'A'.repeat(64), note: null })).ok, false, 'huella en minúsculas');
  assert.equal((await call('intel:acceptTlsPin', { networkId: 1, ip: '192.168.1.1', port: 443, sha256: PIN_A, note: '  ' })).ok, true);
  assert.deepEqual(calls.at(-1), ['accept', { networkId: 1, ip: '192.168.1.1', port: 443, sha256: PIN_A, note: null }]);
});
