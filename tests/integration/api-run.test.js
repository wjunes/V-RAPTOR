/**
 * Consulta por API de punta a punta (fase 15, bloques 15.9.1 y 15.9.2): servicio de topología,
 * credencial guardada, huella aceptada y el servidor HTTPS local de prueba con las muestras sintéticas
 * de Junos y de FortiOS (tests/fixtures/api, no capturadas de un equipo real). Nada sale del equipo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { JobManager } from '../../src/main/jobs.js';
import { createTopologyService } from '../../src/main/topology.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createApiCredentialRepository, createTlsPinRepository } from '../../src/persistence/api-credentials.js';
import { createSecretVault } from '../../src/main/secret-vault.js';
import { createApiCredentialService } from '../../src/main/api-credentials.js';
import { createTlsPinService } from '../../src/main/tls-pins.js';
import { JUNOS_ROUTES } from '../../src/services/intel/adapters/junos-api.js';
import { FORTIOS_ROUTES } from '../../src/services/intel/adapters/fortios-api.js';
import { BASIC, TOKEN, startHttpsServer } from '../helpers/https-server.js';

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.concat([Buffer.from('v10'), Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)]),
  decryptString: (b) => Buffer.from(b.subarray(3)).map((x) => x ^ 0x5a).toString('utf8'),
};
const AUTH = { by: 'Responsable TI', confirmed: true, note: 'prueba' };
const DIR = path.resolve(import.meta.dirname, '../fixtures/api/junos');
const FILES = { software: 'software', chassis: 'chassis', interfaces: 'interfaces', lldp: 'lldp', routes: 'routes', arp: 'arp', fdb: 'fdb', vlans: 'vlans', zones: 'zones', policies: 'policies' };
const FORTI_DIR = path.resolve(import.meta.dirname, '../fixtures/api/fortios');
const FORTI_FILES = { status: 'status', interfaceConfig: 'interface-config', interfaceState: 'interface-state', zones: 'zones', policies: 'policies', routes: 'routes', lldp: 'lldp', arp: 'arp', ssids: 'ssids' };
const fortiRoutes = () => Object.fromEntries(Object.entries(FORTIOS_ROUTES).map(([k, p]) => [p, JSON.parse(readFileSync(path.join(FORTI_DIR, `${FORTI_FILES[k]}.json`), 'utf8'))]));
const junosRoutes = () => Object.fromEntries(Object.entries(JUNOS_ROUTES).map(([k, p]) => [p, JSON.parse(readFileSync(path.join(DIR, `${FILES[k]}.json`), 'utf8'))]));

async function setup({ password = BASIC.password, pin = true } = {}) {
  const srv = await startHttpsServer({ routes: junosRoutes() });
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const networkId = repo.createNetwork({ name: 'Laboratorio' }).id;
  const pins = createTlsPinService({ repo: createTlsPinRepository(db), allowLoopback: true });
  const creds = createApiCredentialService({ repo: createApiCredentialRepository(db), vault: createSecretVault({ safeStorage: fakeSafeStorage, platform: 'win32' }) });
  const cred = creds.create({ networkId, name: 'SRX lectura', port: srv.port, credential: { adapter: 'juniper', kind: 'basic', user: BASIC.user, secret: password } });
  if (pin) {
    const probe = await pins.probe({ networkId, ip: '127.0.0.1', port: srv.port });
    await pins.accept({ networkId, ip: '127.0.0.1', port: srv.port, sha256: probe.certificate.sha256 });
  }
  const events = [];
  const service = createTopologyService({
    exec: null,
    jobs: new JobManager({ maxConcurrent: 1 }),
    repo,
    networkInfo: { getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) },
    broadcast: (_ch, e) => events.push(e),
    apiCredentials: creds,
    tlsPins: pins,
    testOverrides: { allowLoopback: true, readNeighbors: async () => ({ entries: [], errors: [] }), apiClientOptions: { pauseMs: 0 } },
  });
  const finished = (jobId) =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const f = events.find((e) => e.type === 'finished' && e.jobId === jobId);
        if (f && !service.getState().running) {
          clearInterval(t);
          resolve(f);
        }
      }, 20);
    });
  return { srv, db, repo, networkId, creds, cred, service, events, finished };
}

test('consulta por API completa de un Junos: autorización, rutas, guardado de lo normalizado y registro', async () => {
  const s = await setup();
  try {
    const started = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: s.cred.id }], authorization: AUTH });
    assert.deepEqual(started.targets, [{ ip: '127.0.0.1', port: s.srv.port, credential: 'SRX lectura', adapter: 'juniper', pinned: true }]);
    const f = await s.finished(started.jobId);
    assert.equal(f.status, 'completed');
    assert.deepEqual(f.targets, [{ ip: '127.0.0.1', status: 'ok', reason: null }]);

    // Solo GET, a las rutas de Junos, en orden y con la credencial.
    assert.deepEqual(s.srv.requests.map((r) => [r.method, r.path, r.query, r.authorization]), Object.values(JUNOS_ROUTES).map((p) => ['GET', p, '', true]));

    // La corrida y la observación: lo normalizado, el estado de cada ruta, nunca el cuerpo crudo ni la credencial.
    const [run] = s.service.listApiRuns({ networkId: s.networkId });
    assert.equal(run.kind, 'api');
    assert.deepEqual(run.methods, ['api']);
    const { observations } = s.service.getApiRun({ runId: run.id });
    assert.equal(observations.length, 1);
    const o = observations[0];
    assert.deepEqual([o.method, o.ip, o.hostname], ['api', '127.0.0.1', 'srx-sintetico']);
    assert.deepEqual([o.data.status, o.data.port, o.data.version, o.data.adapter.id], ['ok', s.srv.port, '21.4R3-S5.4', 'juniper']);
    assert.ok(Object.values(o.data.routeStatus).every((r) => r.status === 'ok' && r.bytes > 0));
    assert.equal(o.data.zones.length, 4);
    assert.equal(o.data.policies.length, 5);
    assert.equal(run.details.targets[0].credential.name, 'SRX lectura');
    const stored = JSON.stringify(s.db.prepare('SELECT * FROM discovery_runs').all()) + JSON.stringify(s.db.prepare('SELECT * FROM observations').all()) + JSON.stringify(s.db.prepare('SELECT * FROM activity_log').all());
    assert.ok(!stored.includes('_muestra'), 'el cuerpo crudo no se guarda');
    assert.ok(!stored.includes(BASIC.password) && !stored.includes(Buffer.from(`${BASIC.user}:${BASIC.password}`).toString('base64')), 'ni la contraseña ni el encabezado');

    // Autorización registrada antes y fin de la corrida.
    const log = s.db.prepare(`SELECT action, detail_json FROM activity_log WHERE action IN ('run-authorized', 'run-finished') ORDER BY id`).all().map((r) => ({ action: r.action, detail: JSON.parse(r.detail_json) }));
    assert.deepEqual(log.map((l) => [l.action, l.detail.kind]), [['run-authorized', 'api'], ['run-finished', 'api']]);
    assert.deepEqual(log[0].detail.targets, [{ ip: '127.0.0.1', port: s.srv.port, credential: 'SRX lectura', adapter: 'juniper', pinned: true }]);
    assert.equal(log[0].detail.authorizedBy, 'Responsable TI');
    // Las lecturas SNMP no ven la consulta por API.
    assert.deepEqual(s.repo.listSnmpReadings(s.networkId), []);
  } finally {
    await s.srv.close();
  }
});

test('sin huella aceptada o con el certificado cambiado no se envía nada', async () => {
  const s = await setup({ pin: false });
  try {
    const started = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: s.cred.id }], authorization: AUTH });
    assert.equal(started.targets[0].pinned, false);
    const f = await s.finished(started.jobId);
    assert.equal(f.status, 'failed');
    assert.deepEqual(f.targets, [{ ip: '127.0.0.1', status: 'failed', reason: 'tls-not-pinned' }]);
    assert.equal(s.srv.requests.length, 0);
    // El intento fallido queda como último intento, sin lectura (15.9.3.1); sin lecturas no hay equipo leído.
    assert.deepEqual(s.repo.listApiReadings(s.networkId).map((a) => [a.ip, a.data, a.lastAttempt.status, a.lastAttempt.reason]), [['127.0.0.1', null, 'failed', 'tls-not-pinned']]);
    assert.deepEqual(s.service.getIntel({ networkId: s.networkId }).devices, []);
  } finally {
    await s.srv.close();
  }
  const c = await setup();
  try {
    c.srv.useCertificate('equipo-b');
    const f = await c.finished((await c.service.startApi({ networkId: c.networkId, targets: [{ ip: '127.0.0.1', credentialId: c.cred.id }], authorization: AUTH })).jobId);
    assert.deepEqual(f.targets, [{ ip: '127.0.0.1', status: 'failed', reason: 'tls-pin-mismatch' }]);
    assert.equal(c.srv.requests.length, 0, 'con el certificado cambiado no llegó nada');
    assert.equal(c.service.listApiRuns({ networkId: c.networkId })[0].status, 'failed');
    assert.equal(c.service.getApiRun({ runId: c.service.listApiRuns({ networkId: c.networkId })[0].id }).observations.length, 0, 'sin datos no hay observación');
  } finally {
    await c.srv.close();
  }
});

test('ruta no soportada (404), sin permiso (403) y con otra forma: el resto se lee; credencial rechazada corta', async () => {
  const s = await setup();
  try {
    s.srv.setRoute(JUNOS_ROUTES.fdb, { status: 404 });
    s.srv.setRoute(JUNOS_ROUTES.policies, { status: 403 });
    s.srv.setRoute(JUNOS_ROUTES.zones, { 'otra-cosa': [] });
    const f = await s.finished((await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: s.cred.id }], authorization: AUTH })).jobId);
    assert.equal(f.status, 'partial');
    assert.deepEqual(f.targets, [{ ip: '127.0.0.1', status: 'partial', reason: 'some-routes-failed' }]);
    const o = s.service.getApiRun({ runId: s.service.listApiRuns({ networkId: s.networkId })[0].id }).observations[0].data;
    assert.deepEqual(o.routeStatus[JUNOS_ROUTES.fdb], { status: 'error', reason: 'not-found' });
    assert.deepEqual(o.routeStatus[JUNOS_ROUTES.policies], { status: 'error', reason: 'forbidden' });
    assert.equal(o.routeStatus[JUNOS_ROUTES.zones].status, 'unrecognized');
    assert.deepEqual([o.fdb, o.policies, o.zones], [null, null, null]);
    assert.equal(o.interfaces.length, 10, 'lo demás se leyó');
    assert.equal(s.srv.requests.length, 10);
  } finally {
    await s.srv.close();
  }
  const bad = await setup({ password: 'otra-clave' });
  try {
    const f = await bad.finished((await bad.service.startApi({ networkId: bad.networkId, targets: [{ ip: '127.0.0.1', credentialId: bad.cred.id }], authorization: AUTH })).jobId);
    assert.deepEqual(f.targets, [{ ip: '127.0.0.1', status: 'failed', reason: 'unauthorized' }]);
    assert.equal(bad.srv.requests.length, 1, 'después del 401 no se pide nada más');
  } finally {
    await bad.srv.close();
  }
});

test('validaciones antes de enviar nada: autorización, destino y credencial de otra red', async () => {
  const s = await setup();
  try {
    const start = (over) => s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: s.cred.id }], authorization: AUTH, ...over });
    await assert.rejects(start({ authorization: { by: ' ', confirmed: true } }), /quién autorizó/);
    await assert.rejects(start({ authorization: { by: 'x', confirmed: false } }), /quién autorizó/);
    await assert.rejects(start({ targets: [{ ip: '8.8.8.8', credentialId: s.cred.id }] }), /no es una dirección privada/);
    const other = s.repo.createNetwork({ name: 'Otra' }).id;
    const foreign = s.creds.create({ networkId: other, name: 'Ajena', credential: { adapter: 'juniper', kind: 'token', secret: 'x' } });
    await assert.rejects(start({ targets: [{ ip: '127.0.0.1', credentialId: foreign.id }] }), /no es de esta red/);
    assert.equal(s.srv.requests.length, 0);
    assert.equal(s.db.prepare(`SELECT COUNT(*) AS n FROM activity_log WHERE action = 'run-authorized'`).get().n, 0, 'nada se autorizó');
    assert.throws(() => s.service.getApiRun({ runId: 999 }), /no existe/);
  } finally {
    await s.srv.close();
  }
});

test('el puerto por omisión es el del adaptador (3443 en Junos) y la cancelación detiene la consulta', async () => {
  const s = await setup();
  try {
    // Sin puerto en la credencial: 3443. Sin huella para ese puerto, no se envía nada (y no hay nada escuchando).
    const noPort = s.creds.create({ networkId: s.networkId, name: 'Sin puerto', credential: { adapter: 'juniper', kind: 'basic', user: BASIC.user, secret: BASIC.password } });
    const started = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: noPort.id }], authorization: AUTH });
    assert.deepEqual([started.targets[0].port, started.targets[0].pinned], [3443, false]);
    await s.finished(started.jobId);

    s.srv.setRoute(JUNOS_ROUTES.lldp, null);
    s.srv.setRoute(JUNOS_ROUTES.chassis, null);
    // /rpc/get-chassis-inventory ya no está: el servidor responde 404; lo que importa es cancelar a mitad.
    const before = s.events.length;
    const job = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: s.cred.id }], authorization: AUTH });
    await new Promise((resolve) => {
      const t = setInterval(() => {
        if (s.events.slice(before).some((e) => e.type === 'progress' && e.data.step === 'route' && e.data.path === JUNOS_ROUTES.interfaces)) {
          clearInterval(t);
          s.service.cancel(job.jobId);
          resolve();
        }
      }, 1);
    });
    const f = await s.finished(job.jobId);
    assert.equal(f.status, 'cancelled');
    assert.ok(s.srv.requests.length < 1 + 10, 'no se pidieron todas las rutas');
  } finally {
    await s.srv.close();
  }
});

test('consulta por API de un FortiGate (15.9.2): token, VDOM en cada petición, interfaces del VDOM y registro', async () => {
  const s = await setup();
  s.srv.setRoute(JUNOS_ROUTES.software, null);
  for (const [p, body] of Object.entries(fortiRoutes())) s.srv.setRoute(p, body);
  try {
    const fw = s.creds.create({ networkId: s.networkId, name: 'FortiGate lectura', port: s.srv.port, vdom: 'root', credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
    const started = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: fw.id }], authorization: AUTH });
    assert.deepEqual(started.targets, [{ ip: '127.0.0.1', port: s.srv.port, credential: 'FortiGate lectura', adapter: 'fortinet', vdom: 'root', pinned: true }]);
    const f = await s.finished(started.jobId);
    assert.equal(f.status, 'completed');

    // Solo GET, con el token y con ?vdom=root en todas las rutas de FortiOS.
    assert.deepEqual(s.srv.requests.map((r) => [r.method, r.path, r.query, r.authorization]), Object.values(FORTIOS_ROUTES).map((p) => ['GET', p, '?vdom=root', true]));
    const { observations } = s.service.getApiRun({ runId: s.service.listApiRuns({ networkId: s.networkId })[0].id });
    const o = observations[0];
    assert.deepEqual([o.hostname, o.data.version, o.data.adapter.id, o.data.system.vdom], ['fgt-sintetico', '7.4.3', 'fortinet', 'root']);
    assert.ok(!o.data.interfaces.some((i) => i.name === 'port5'), 'la interfaz de otro VDOM no entra');
    assert.ok(Object.values(o.data.routeStatus).every((r) => r.status === 'ok'));
    assert.deepEqual([o.data.fdb, o.data.vlans, o.data.policies.length], [null, null, 5]);
    const stored = JSON.stringify(s.db.prepare('SELECT * FROM observations').all()) + JSON.stringify(s.db.prepare('SELECT * FROM activity_log').all());
    assert.ok(!stored.includes(TOKEN), 'el token no se guarda');
    const auth = JSON.parse(s.db.prepare(`SELECT detail_json FROM activity_log WHERE action = 'run-authorized' ORDER BY id DESC`).get().detail_json);
    assert.equal(auth.targets[0].vdom, 'root');

    // En el modelo unificado (15.9.3.1): un equipo leído solo por API, con su zona y su firewall.
    const [dev] = s.service.getIntel({ networkId: s.networkId }).devices;
    assert.deepEqual([dev.ip, dev.model, dev.serial, Boolean(dev.readings.api), dev.readings.snmp], ['127.0.0.1', 'FortiGate-60F', 'FGTSINTETICO001', true, null]);
    assert.equal(dev.interfaces.find((i) => i.name === 'invitados').zone, 'zona-invitados');
    assert.deepEqual([dev.firewall.zones.length, dev.firewall.policies.length], [2, 5]);
    assert.equal(dev.capabilities.find((c) => c.id === 'firewall').state, 'verified');

    // Sin VDOM en la credencial se consulta root; con una versión anterior a 7.0, solo el estado.
    const noVdom = s.creds.create({ networkId: s.networkId, name: 'FortiGate viejo', port: s.srv.port, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
    s.srv.setRoute(FORTIOS_ROUTES.status, { ...fortiRoutes()[FORTIOS_ROUTES.status], version: 'v6.4.15' });
    const before = s.srv.requests.length;
    const old = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: noVdom.id }], authorization: AUTH });
    assert.equal(old.targets[0].vdom, 'root');
    assert.equal((await s.finished(old.jobId)).status, 'completed');
    assert.deepEqual(s.srv.requests.slice(before).map((r) => [r.path, r.query]), [[FORTIOS_ROUTES.status, '?vdom=root']]);
    const [last] = s.service.listApiRuns({ networkId: s.networkId });
    const lo = s.service.getApiRun({ runId: last.id }).observations[0];
    assert.equal(lo.data.version, '6.4.15');
    assert.deepEqual(Object.entries(lo.data.routeStatus).filter(([p]) => p !== FORTIOS_ROUTES.status).map(([, r]) => r.status), Array(8).fill('unsupported-version'));
    // La última lectura manda: el firewall queda «no soportado» en esa versión.
    const [again] = s.service.getIntel({ networkId: s.networkId }).devices;
    assert.equal(again.readings.api.version, '6.4.15');
    assert.deepEqual([again.firewall, again.capabilities.find((c) => c.id === 'firewall').state], [null, 'unsupported']);
  } finally {
    await s.srv.close();
  }
});

test('Seguridad con un FortiGate de muestra (15.10.1): una política que acepta de invitados a la LAN da hallazgos', async () => {
  const s = await setup();
  s.srv.setRoute(JUNOS_ROUTES.software, null);
  const routes = fortiRoutes();
  // Muestra sintética: una política agregada al principio, que acepta de invitados a la LAN sin registrar.
  const policies = routes[FORTIOS_ROUTES.policies];
  const extra = { policyid: 99, name: 'invitados-a-lan-permitido', status: 'enable', srcintf: [{ name: 'zona-invitados' }], dstintf: [{ name: 'lan' }], srcaddr: [{ name: 'all' }], dstaddr: [{ name: 'all' }], service: [{ name: 'ALL' }], action: 'accept', logtraffic: 'disable', nat: 'disable', schedule: 'always' };
  routes[FORTIOS_ROUTES.policies] = { ...policies, results: [extra, ...policies.results] };
  for (const [p, body] of Object.entries(routes)) s.srv.setRoute(p, body);
  try {
    const fw = s.creds.create({ networkId: s.networkId, name: 'FortiGate lectura', port: s.srv.port, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
    const started = await s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: fw.id }], authorization: AUTH });
    assert.equal((await s.finished(started.jobId)).status, 'completed');

    // Sin segmentos con su uso, la zona no se relaciona con nada: solo «permite sin registrar», que no depende de ellos.
    const rules = () => s.service.getSecurity({ networkId: s.networkId }).findings.filter((f) => f.rule.startsWith('fw-')).map((f) => [f.rule, f.certainty, f.fingerprint]);
    assert.deepEqual(rules(), [['fw-no-log', 'confirmed', 'fw-no-log:127.0.0.1:id:99']]);

    // Con la oficina (usuarios) y los invitados declarados: la política da los dos hallazgos.
    s.service.saveSegment({ networkId: s.networkId, cidr: '192.168.10.0/24', name: 'Oficina', gateway: '192.168.10.1', profileKey: 'users' });
    s.service.saveSegment({ networkId: s.networkId, cidr: '192.168.20.0/24', name: 'Invitados', gateway: '192.168.20.1', profileKey: 'guests' });
    assert.deepEqual(rules(), [
      ['fw-guest-to-internal', 'confirmed', 'fw-guest-to-internal:127.0.0.1:id:99'],
      ['fw-no-log', 'confirmed', 'fw-no-log:127.0.0.1:id:99'],
    ]);
    const g = s.service.getSecurity({ networkId: s.networkId }).findings.find((f) => f.rule === 'fw-guest-to-internal');
    assert.equal(g.severity, 'high');
    assert.match(g.description, /Invitados \(192\.168\.20\.0\/24\), no confiable/);
    assert.ok(g.evidence.some((e) => e.includes('VDOM root')));

    // Aislamiento de invitados (15.10.2): la política permite acceso interno; el SSID de invitados aísla a los clientes.
    const [gi] = s.service.getSecurity({ networkId: s.networkId }).guestIsolation.segments;
    assert.deepEqual([gi.segment.cidr, gi.result.state, gi.layers.test.done], ['192.168.20.0/24', 'config-allows', false]);
    assert.match(gi.layers.observed.find((x) => x.topic === 'policy-internal').text, /invitados-a-lan-permitido/);
    assert.match(gi.layers.observed.find((x) => x.topic === 'client-isolation').text, /aislamiento entre clientes activado/);
  } finally {
    await s.srv.close();
  }
});
