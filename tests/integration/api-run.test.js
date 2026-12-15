/**
 * Consulta por API de punta a punta (fase 15, bloque 15.9.1): servicio de topología, credencial
 * guardada, huella aceptada y el servidor HTTPS local de prueba con las muestras sintéticas de Junos
 * (tests/fixtures/api, no capturadas de un equipo real). Nada sale del equipo.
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
import { BASIC, startHttpsServer } from '../helpers/https-server.js';

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.concat([Buffer.from('v10'), Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)]),
  decryptString: (b) => Buffer.from(b.subarray(3)).map((x) => x ^ 0x5a).toString('utf8'),
};
const AUTH = { by: 'Responsable TI', confirmed: true, note: 'prueba' };
const DIR = path.resolve(import.meta.dirname, '../fixtures/api/junos');
const FILES = { software: 'software', chassis: 'chassis', interfaces: 'interfaces', lldp: 'lldp', routes: 'routes', arp: 'arp', fdb: 'fdb', vlans: 'vlans', zones: 'zones', policies: 'policies' };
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

test('validaciones antes de enviar nada: autorización, destino, credencial de otra red y adaptador sin API', async () => {
  const s = await setup();
  try {
    const start = (over) => s.service.startApi({ networkId: s.networkId, targets: [{ ip: '127.0.0.1', credentialId: s.cred.id }], authorization: AUTH, ...over });
    await assert.rejects(start({ authorization: { by: ' ', confirmed: true } }), /quién autorizó/);
    await assert.rejects(start({ authorization: { by: 'x', confirmed: false } }), /quién autorizó/);
    await assert.rejects(start({ targets: [{ ip: '8.8.8.8', credentialId: s.cred.id }] }), /no es una dirección privada/);
    const other = s.repo.createNetwork({ name: 'Otra' }).id;
    const foreign = s.creds.create({ networkId: other, name: 'Ajena', credential: { adapter: 'juniper', kind: 'token', secret: 'x' } });
    await assert.rejects(start({ targets: [{ ip: '127.0.0.1', credentialId: foreign.id }] }), /no es de esta red/);
    const forti = s.creds.create({ networkId: s.networkId, name: 'FortiGate', credential: { adapter: 'fortinet', kind: 'token', secret: 'x' } });
    await assert.rejects(start({ targets: [{ ip: '127.0.0.1', credentialId: forti.id }] }), /todavía no consulta por API/);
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
