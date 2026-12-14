/**
 * Lectura de equipos y corrida SNMP (fase 12, bloque 11.3) contra el agente de prueba de
 * net-snmp en 127.0.0.1, con datos de muestra de un switch. 127.0.0.2 no tiene agente (equipo
 * que no responde). Nada sale de este equipo.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../../src/services/snmp/client.js';
import { collectDevice } from '../../src/services/snmp/collect.js';
import { JobManager } from '../../src/main/jobs.js';
import { createTopologyService } from '../../src/main/topology.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createSnmpCredentialRepository } from '../../src/persistence/snmp-credentials.js';
import { createSecretVault } from '../../src/main/secret-vault.js';
import { createSnmpCredentialService } from '../../src/main/snmp-credentials.js';
import { startAgent, COMMUNITY, USERS, SWITCH, IF_ROWS, ROUTES } from '../helpers/snmp-agent.js';

let agent;
before(async () => { agent = await startAgent(); });
after(async () => { await agent.close(); });

const V3 = { version: '3', ...USERS.sha256aes128 };
const V2C = { version: '2c', community: COMMUNITY };

async function collect(credential, extra = {}, target = '127.0.0.1') {
  const c = createClient({ target, port: agent.port, credential, pauseMs: 0, ...extra });
  try { return await collectDevice(c); } finally { c.close(); }
}

test('lectura completa de un switch de muestra (SNMPv3 authPriv)', async () => {
  const r = await collect(V3);
  assert.equal(r.status, 'ok');
  assert.equal(r.reason, null);
  assert.equal(r.truncated, false);
  assert.equal(r.tables.ifTable.status, 'ok');
  assert.equal(r.tables.ifXTable.status, 'unavailable', 'tabla que el equipo no tiene: no es un error');
  assert.equal(r.tables.ipAddrTable.status, 'skipped', 'la tabla antigua no se lee si está la nueva');
  assert.equal(r.tables.dot1dTpFdbTable.status, 'skipped');
  assert.equal(r.tables.cdpCacheTable.status, 'unavailable');
  const d = r.data;
  assert.equal(d.system.name, 'agente-prueba');
  assert.equal(d.ipForwarding, true);
  assert.equal(d.interfaces.length, IF_ROWS);
  assert.deepEqual(d.addresses, [{ ip: '10.0.0.2', prefix: 24, ifIndex: 1, type: 1 }]);
  assert.deepEqual(d.arp.map((a) => [a.ip, a.mac]).sort(), SWITCH.hosts.filter((h) => h.ip).map((h) => [h.ip, h.mac]).sort());
  assert.equal(d.bridge.address, SWITCH.bridgeMac);
  assert.deepEqual(d.vlans.map((v) => [v.id, v.name, v.egressPorts, v.untaggedPorts]), [[1, 'default', [1, 2, 3, 4], [1, 2]], [20, 'camaras', [3, 4], [3]]]);
  assert.deepEqual(d.pvids.find((p) => p.port === 3), { port: 3, vlan: 20 });
  assert.deepEqual(d.fdb.map((f) => [f.mac, f.port, f.vlan]).sort(), SWITCH.hosts.map((h) => [h.mac, h.port, h.vlan]).sort());
  assert.equal(d.lldp.local.chassisId, SWITCH.bridgeMac);
  assert.deepEqual(
    d.lldp.neighbors.map((n) => ({ localPort: n.localPort, chassisId: n.chassisId, portId: n.portId, sysName: n.sysName, mgmt: n.managementAddresses })),
    [{ localPort: 4, chassisId: SWITCH.routerMac, portId: 'ge-0/0/1', sysName: 'router-prueba', mgmt: ['10.0.0.1'] }],
  );
});

test('límite de valores: la tabla queda truncada, el resto no se lee y el equipo queda parcial', async () => {
  const r = await collect(V2C, { maxValues: 100 });
  assert.equal(r.status, 'partial');
  assert.equal(r.reason, 'limit');
  assert.equal(r.truncated, true);
  assert.equal(r.tables.ifTable.status, 'truncated');
  assert.equal(r.tables.lldpRemTable.status, 'skipped');
  assert.equal(r.values, 100);
  assert.ok(r.data, 'lo leído hasta el límite se conserva');
});

test('equipo que no responde: falla en el primer pedido, sin seguir con las tablas', async () => {
  const r = await collect(V2C, { timeoutMs: 500, retries: 0 }, '127.0.0.2');
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'timeout');
  assert.equal(r.data, null);
  assert.equal(r.requests, 1);
  assert.deepEqual(r.tables, {});
});

/* ---------------------------------------------------------------- servicio */

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.concat([Buffer.from('v10'), Buffer.from(s).map((b) => b ^ 0x5a)]),
    decryptString: (b) => Buffer.from(b.subarray(3)).map((x) => x ^ 0x5a).toString(),
  };
}

function setup(snmpLimits = {}) {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const credentials = createSnmpCredentialService({ repo: createSnmpCredentialRepository(db), vault: createSecretVault({ safeStorage: fakeSafeStorage(), platform: 'win32' }) });
  const events = [];
  const service = createTopologyService({
    exec: null,
    jobs: new JobManager({ maxConcurrent: 1 }),
    repo,
    networkInfo: { getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) },
    broadcast: (_ch, e) => events.push(e),
    snmpCredentials: credentials,
    testOverrides: { allowLoopback: true, readNeighbors: async () => ({ entries: [], errors: [] }), snmpPort: agent.port, snmpLimits: { pauseMs: 0, timeoutMs: 600, retries: 0, ...snmpLimits } },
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
  const networkId = repo.createNetwork({ name: 'Laboratorio' }).id;
  return { db, repo, credentials, service, events, finished, networkId };
}

const AUTH = { by: 'Prueba de integración', note: null, confirmed: true };

test('corrida: validaciones antes de enviar nada', async () => {
  const { service, credentials, repo, networkId } = setup();
  const cred = credentials.create({ networkId, name: 'Lab v3', credential: V3 });
  const other = repo.createNetwork({ name: 'Otra' }).id;
  const otherCred = credentials.create({ networkId: other, name: 'Ajena', credential: V2C });
  const start = (over) => service.startSnmp({ networkId, targets: [{ ip: '127.0.0.1', credentialId: cred.id }], credential: null, authorization: AUTH, ...over });
  await assert.rejects(start({ authorization: { ...AUTH, confirmed: false } }), { code: 'E_INVALID_ARG', message: /autoriz/ });
  await assert.rejects(start({ targets: [{ ip: '8.8.8.8', credentialId: cred.id }] }), { code: 'E_INVALID_ARG', message: /privada/ });
  await assert.rejects(start({ targets: [{ ip: '127.0.0.1', credentialId: null }] }), { code: 'E_INVALID_ARG', message: /credencial/ });
  await assert.rejects(start({ targets: [{ ip: '127.0.0.1', credentialId: otherCred.id }] }), { code: 'E_INVALID_ARG', message: /no es de esta red/ });
  await assert.rejects(start({ networkId: 999 }), { code: 'E_INVALID_ARG' });
  assert.equal(repo.listActivity(networkId).filter((a) => a.action === 'run-authorized').length, 0, 'nada se autoriza si la validación falla');
});

test('corrida completa: credencial guardada y sin guardar, un equipo que no responde, sin secretos guardados', async () => {
  const { db, service, credentials, repo, finished, networkId, events } = setup();
  const cred = credentials.create({ networkId, name: 'Lab v3', credential: V3 });
  const { jobId, targets } = await service.startSnmp({
    networkId,
    targets: [{ ip: '127.0.0.1', credentialId: cred.id }, { ip: '127.0.0.2', credentialId: null }],
    credential: { version: '2c', community: 'public' },
    authorization: { by: 'Responsable TI', note: 'laboratorio', confirmed: true },
  });
  assert.deepEqual(targets, [{ ip: '127.0.0.1', credential: 'Lab v3', version: '3' }, { ip: '127.0.0.2', credential: '(sin guardar)', version: '2c' }]);
  await assert.rejects(service.start({ networkId, scope: ['127.0.0.1'], methods: { icmp: false, tcp: false, dns: false }, authorization: AUTH, confirmRouted: false }), { code: 'E_BUSY', message: /SNMP/ });
  const f = await finished(jobId);
  assert.equal(f.status, 'partial');
  assert.deepEqual(f.targets.map((t) => [t.ip, t.status, t.reason]), [['127.0.0.1', 'ok', null], ['127.0.0.2', 'failed', 'timeout']]);
  assert.ok(events.some((e) => e.kind === 'snmp' && e.type === 'progress' && e.data.step === 'lldpRemTable'));

  const [run] = service.listSnmpRuns({ networkId });
  assert.equal(run.kind, 'snmp');
  assert.equal(run.status, 'partial');
  assert.equal(run.authorizedBy, 'Responsable TI');
  assert.deepEqual(run.methods, ['snmp']);
  assert.deepEqual(run.scope, ['127.0.0.1', '127.0.0.2']);
  assert.equal(run.details.targets[1].credential.defaultCommunity, true, 'comunidad conocida por defecto, para el hallazgo de la §5');
  assert.equal(run.details.targets[0].system.name, 'agente-prueba');
  assert.equal(service.listRuns({ networkId }).length, 0, 'no cuenta como relevamiento');

  const detail = service.getSnmpRun({ runId: run.id });
  assert.equal(detail.devices.length, 1, 'una observación por equipo leído');
  assert.equal(detail.devices[0].ip, '127.0.0.1');
  assert.equal(detail.devices[0].vlans.length, 2);

  const activity = repo.listActivity(networkId);
  const authorized = activity.find((a) => a.action === 'run-authorized');
  assert.deepEqual(authorized.detail.targets, [{ ip: '127.0.0.1', credential: 'Lab v3', version: '3', stored: true }, { ip: '127.0.0.2', credential: '(sin guardar)', version: '2c', stored: false }]);
  assert.ok(activity.some((a) => a.action === 'run-finished' && a.detail.kind === 'snmp'));

  // Ni la comunidad sin guardar ni las claves aparecen en la base, salvo cifradas.
  const everything = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`).all().map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t.name}`).all(), (_k, v) => (v instanceof Uint8Array ? '[blob]' : v))).join('\n');
  for (const secret of ['"public"', USERS.sha256aes128.authKey, USERS.sha256aes128.privKey]) assert.equal(everything.includes(secret), false, secret);
  assert.throws(() => service.getSnmpRun({ runId: 999 }), { code: 'E_INVALID_ARG' });
});

test('cancelación: los equipos que faltaban quedan como cancelados', async () => {
  const { service, finished, networkId } = setup({ timeoutMs: 2000, retries: 1 });
  const { jobId } = await service.startSnmp({ networkId, targets: [{ ip: '127.0.0.2', credentialId: null }, { ip: '127.0.0.3', credentialId: null }], credential: V2C, authorization: AUTH });
  setTimeout(() => service.cancel(jobId), 100);
  const f = await finished(jobId);
  assert.equal(f.status, 'cancelled');
  const [run] = service.listSnmpRuns({ networkId });
  assert.equal(run.status, 'cancelled');
  assert.deepEqual(run.details.targets.map((t) => t.status), ['cancelled', 'cancelled']);
});

test('modelo (11.4): lo leído entra en inventario, segmentación, seguridad y mapa, sin guardarse en el inventario', async () => {
  const { service, repo, finished, networkId } = setup();
  // Relevamiento previo (datos de prueba): el agente, un equipo conocido solo por IP y el router.
  const at = '2026-12-11T09:00:00.000Z';
  const dev = (ip, mac, type = null, certainty = null) => ({ ip, mac, macRandom: false, hostname: null, type, typeCertainty: certainty, os: null, osCertainty: null, evidence: [] });
  repo.saveRun(
    { networkId, startedAt: at, durationMs: 1000, status: 'completed', scope: [{ kind: 'subnet', text: '10.0.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], addressCount: 254, methods: ['passive', 'icmp'], authorizedBy: 'Prueba', details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['10.0.0.5/24'], gateways: ['10.0.0.1'] }] } },
    { devices: [dev('127.0.0.1', null), dev('10.0.0.10', null, 'workstation', 'probable'), dev('10.0.0.1', SWITCH.routerMac, 'router', 'confirmed')] },
  );
  const before = repo.listDevices(networkId);

  const { jobId } = await service.startSnmp({ networkId, targets: [{ ip: '127.0.0.1', credentialId: null }], credential: { version: '2c', community: COMMUNITY }, authorization: AUTH });
  assert.equal((await finished(jobId)).status, 'completed');

  const list = service.listDevices({ networkId });
  const byIp = (ip) => list.find((d) => d.ip === ip);
  const sw = byIp('127.0.0.1');
  assert.deepEqual([sw.inferredType, sw.inferredTypeCertainty], ['switch', 'probable']);
  assert.equal(sw.snmp.reading.system.name, 'agente-prueba');
  assert.ok(sw.snmp.reading.type.layer3);
  const host = byIp('10.0.0.10');
  assert.equal(host.mac, SWITCH.hosts[0].mac, 'MAC agregada por la tabla ARP del equipo leído');
  assert.equal(host.snmp.macOrigin, 'snmp-arp');
  assert.deepEqual(host.snmp.locations.map((l) => [l.port, l.vlan, l.certainty]), [['puerto 1 (puerto-1)', 1, 'probable']]);
  assert.deepEqual(byIp('10.0.0.1').snmp.locations, [], 'el puerto con vecino LLDP es troncal');
  // Nada de esto se guarda: el inventario de la base sigue igual.
  assert.deepEqual(repo.listDevices(networkId).map((d) => [d.ip, d.mac, d.inferredType]), before.map((d) => [d.ip, d.mac, d.inferredType]));

  const seg = service.getSegmentation({ networkId });
  assert.deepEqual(seg.observedVlans.map((v) => [v.id, v.name]), [[1, 'default'], [20, 'camaras']]);
  assert.deepEqual(seg.observedVlans[0].subnets.map((s) => s.cidr), ['10.0.0.0/24']);

  const sec = service.getSecurity({ networkId });
  const rules = sec.findings.map((f) => f.rule);
  assert.ok(rules.includes('snmp-v2c'));
  assert.equal(rules.includes('snmp-default-community'), false, 'la comunidad de prueba no es una conocida por defecto');
  assert.ok(sec.findings.find((f) => f.rule === 'vlan1-endpoints').refs.devices.includes(host.id));

  const map = service.getMap({ networkId });
  const link = (to) => map.model.links.find((l) => l.from === `d:${sw.id}` && l.to === `d:${to}`);
  assert.equal(link(byIp('10.0.0.1').id).kind, 'physical');
  assert.equal(link(host.id).kind, 'physical-probable');
  assert.match(map.svg, /Físico confirmado/);

  // 11.5: uso (perfil) del segmento actual; se conserva si no se indica y se rechaza uno inexistente.
  const base = { networkId, cidr: '10.0.0.0/24', name: 'Oficina', gateway: null, vlanId: 1, notes: null };
  service.saveSegment({ ...base, profileKey: 'management' });
  const segOf = () => service.getSegmentation({ networkId }).segments.find((x) => x.cidr === '10.0.0.0/24');
  assert.equal(segOf().profileKey, 'management');
  service.saveSegment({ ...base, name: 'Oficina central' });
  assert.deepEqual([segOf().name, segOf().profileKey], ['Oficina central', 'management']);
  assert.throws(() => service.saveSegment({ ...base, profileKey: 'inventado' }), { code: 'E_INVALID_ARG', message: /perfil/ });
  service.saveSegment({ ...base, name: null, vlanId: null, profileKey: null });
  assert.equal(segOf().profileKey, null);
  // Con el uso «Administración» en la VLAN 1, el equipo de uso general visto en ella es un hallazgo.
  service.saveSegment({ ...base, profileKey: 'management' });
  const mgmt = service.getSecurity({ networkId }).findings.find((f) => f.rule === 'untrusted-in-management-vlan');
  assert.ok(mgmt?.refs.devices.includes(host.id));
});

/* ---------- Adaptadores (fase 15, bloque 15.1) ---------- */

import { createRegistry } from '../../src/services/intel/registry.js';
import { TABLES, interpret } from '../../src/services/snmp/mibs.js';

/** Adaptador ficticio para la empresa del agente de prueba (99999): suma un escalar y una tabla. */
const testAdapter = (over = {}) => ({
  id: 'agente-prueba',
  vendor: 'Agente de prueba',
  name: 'Adaptador del agente de prueba',
  version: 1,
  match: ({ enterprise }) => (enterprise === 99999 ? { score: 50, reason: 'empresa 99999 (agente de prueba)' } : null),
  snmp: {
    scalars: { propio: '1.3.6.1.4.1.99999.9.0' }, // el agente no lo tiene
    tables: [{ key: 'pruebaIfDescr', columns: { descr: '1.3.6.1.2.1.2.2.1.2' } }],
  },
  normalize: (raw) => ({ ...interpret(raw), extra: { filas: raw.walks['1.3.6.1.2.1.2.2.1.2']?.values.length ?? 0 } }),
  ...over,
});

async function collectWith(registry) {
  const c = createClient({ target: '127.0.0.1', port: agent.port, credential: V2C, pauseMs: 0 });
  try { return await collectDevice(c, { registry }); } finally { c.close(); }
}

test('15.1: sin adaptadores de fabricante, el genérico lee las tablas estándar', async () => {
  const r = await collectWith(undefined);
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.adapter, { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1, score: 0, reason: 'MIB estándar: aplica a cualquier equipo con SNMP.' });
  assert.equal(r.tables.adapterScalars, undefined, 'el genérico no hace pedidos extra');
  // Las 16 tablas de 1.3.0, lldpPortConfigTable y entPhysicalTable (15.3), y las 6 de 15.4:
  // contadores de 64 y 32 bits, ifStackTable, dot3StatsTable y las dos de rutas.
  assert.deepEqual(Object.keys(r.tables), TABLES.map((t) => t.key));
  assert.equal(TABLES.length, 24);
  assert.deepEqual(r.data.scalarExceptions, { sysLocation: 'noSuchObject', sysServices: 'noSuchObject', ipCidrRouteNumber: 'noSuchObject' }, 'los escalares que el agente no tiene quedan registrados');
});

test('15.1: un adaptador elegido por sysObjectID suma su escalar y su tabla', async () => {
  const r = await collectWith(createRegistry([testAdapter()]));
  assert.equal(r.status, 'ok');
  assert.equal(r.adapter.id, 'agente-prueba');
  assert.equal(r.adapter.score, 50);
  assert.equal(r.tables.pruebaIfDescr.status, 'ok');
  assert.equal(r.data.extra.filas, IF_ROWS);
  assert.equal(r.tables.adapterScalars.status, 'unavailable', 'un escalar propio que el equipo no tiene: no es error');
  assert.equal(r.data.system.name, 'agente-prueba', 'los datos estándar siguen igual');
});

test('15.1: si el adaptador falla al interpretar, se usa el genérico y se informa', async () => {
  const generic = await collectWith(undefined);
  const r = await collectWith(createRegistry([testAdapter({ normalize: () => { throw new Error('falla'); } })]));
  assert.equal(r.status, 'ok');
  assert.equal(r.adapter.id, 'generic-snmp');
  assert.deepEqual(r.adapter.fallback, { from: 'agente-prueba', reason: 'normalize-failed' });
  const { scalarExceptions, ...rest } = r.data;
  assert.deepEqual(rest, (({ scalarExceptions: _, ...g }) => g)(generic.data), 'misma interpretación que el genérico');
  assert.deepEqual(scalarExceptions, { sysLocation: 'noSuchObject', sysServices: 'noSuchObject', ipCidrRouteNumber: 'noSuchObject', propio: 'noSuchObject' },'el escalar propio que el equipo no tiene queda registrado');
  const bad = await collectWith(createRegistry([testAdapter({ normalize: () => ({ sinSystem: true }) })]));
  assert.equal(bad.adapter.fallback.from, 'agente-prueba', 'un resultado sin la forma esperada también cae al genérico');
});

/* ---------- Modelo unificado (fase 15, bloque 15.2) ---------- */

import { toUnified } from '../../src/services/intel/model.js';

test('15.2: la lectura del agente de prueba pasa al modelo unificado sin perder datos', async () => {
  const r = await collectWith(undefined);
  const u = toUnified({ status: r.status, tables: r.tables, truncated: r.truncated, adapter: r.adapter, ...r.data }, { ip: '127.0.0.1' });
  assert.equal(u.adapter.id, 'generic-snmp');
  assert.equal(u.device.name, 'agente-prueba');
  assert.deepEqual(u.device.functions, ['switch', 'router']);
  assert.equal(u.interfaces.length, IF_ROWS);
  assert.ok(u.interfaces.every((i) => i.bridgePort === null || Number.isInteger(i.bridgePort)));
  assert.deepEqual(u.vlans.map((v) => [v.id, v.untaggedPorts, v.taggedPorts]), [[1, [1, 2], [3, 4]], [20, [3], [4]]]);
  assert.equal(u.fdb.length, SWITCH.hosts.length);
  assert.equal(u.neighbors.filter((n) => n.protocol === 'lldp').length, 1);
  assert.equal(u.neighbors[0].remoteName, 'router-prueba');
  assert.equal(u.provenance.interfaces.status, 'ok');
  assert.equal(u.provenance.neighbors.status, 'ok', 'LLDP con datos; CDP vacía no es error');
  assert.equal(u.provenance.routes.status, 'ok', 'rutas desde 15.4');
});

/* ---------- Identificación y capacidades (fase 15, bloque 15.3) ---------- */

test('15.3: identificación por ENTITY-MIB y perfil de capacidades del agente de prueba', async () => {
  const r = await collectWith(undefined);
  assert.equal(r.tables.entPhysicalTable.status, 'ok');
  assert.deepEqual(r.data.entities.map((e) => [e.index, e.class]), [[1, 'chassis'], [2, 'module'], [4, 'powerSupply']], 'el puerto no se guarda');
  assert.equal(r.data.entitiesOmitted, 1);
  assert.deepEqual(r.data.lldp.portConfig.map((p) => p.adminStatus), ['txAndRx', 'txAndRx', 'txAndRx', 'txAndRx']);

  const u = toUnified({ status: r.status, tables: r.tables, truncated: r.truncated, adapter: r.adapter, ...r.data }, { ip: '127.0.0.1' });
  const chassis = SWITCH.entities[0];
  assert.deepEqual([u.device.vendor, u.device.model, u.device.firmware, u.device.os, u.device.serial], [chassis.mfg, chassis.model, chassis.fw, chassis.sw, chassis.serial]);
  assert.equal(u.device.identity.model.source, 'snmp:ENTITY-MIB');
  assert.equal(u.device.identity.enterpriseKnown, false, 'la empresa 99999 del agente no está en la tabla');
  assert.deepEqual(u.provenance.device.sources, ['snmp:SNMPv2-MIB', 'snmp:ENTITY-MIB']);
  const caps = Object.fromEntries(u.capabilities.map((c) => [c.id, c.state]));
  assert.deepEqual(caps, {
    snmp: 'verified', lldp: 'verified', cdp: 'unknown', api: 'unknown', interfaces: 'verified',
    vlans: 'verified', fdb: 'verified', arp: 'verified', routes: 'verified', firewall: 'unknown',
  });
});

/* ---------- Analizadores (fase 15, bloque 15.4) ---------- */

test('15.4: interfaces, VLAN, reenvío, rutas y hallazgos del agente de prueba', async () => {
  const r = await collectWith(undefined);
  assert.equal(r.tables.ifHCCounters.status, 'unavailable', 'el agente no tiene contadores de 64 bits');
  assert.equal(r.tables.ifCounters.status, 'ok', 'se leen los de 32 bits como respaldo');
  assert.equal(r.tables.dot3StatsTable.status, 'ok');
  assert.equal(r.tables.inetCidrRouteTable.status, 'ok');
  assert.deepEqual(r.tables.ipCidrRouteTable, { status: 'skipped', values: 0, reason: 'not-needed' });
  // Orden: las rutas se leen al final.
  assert.deepEqual(Object.keys(r.tables).slice(-2), ['inetCidrRouteTable', 'ipCidrRouteTable']);

  const observedAt = '2026-12-01T12:00:00.000Z';
  const u = toUnified({ status: r.status, tables: r.tables, truncated: r.truncated, adapter: r.adapter, ...r.data }, { ip: '127.0.0.1', observedAt, now: Date.parse('2026-12-14T12:00:00.000Z') });
  const ifs = new Map(u.interfaces.map((i) => [i.index, i]));
  // Interfaces: MTU, dúplex, contadores de 32 bits y modo del puerto.
  assert.deepEqual([ifs.get(1).mtu, ifs.get(1).duplex, ifs.get(1).speedMbps, ifs.get(1).class], [1500, 'full', 1000, 'physical']);
  assert.equal(ifs.get(2).duplex, 'half');
  assert.equal(ifs.get(5).duplex, null, 'sin fila en EtherLike-MIB: no se supone');
  assert.deepEqual(ifs.get(3).counters, { bits: 32, inOctets: '30', outOctets: '60', inPackets: '100000', outPackets: '80000', inErrors: '3000', outErrors: '0', inDiscards: '0', outDiscards: '0' });
  assert.deepEqual([1, 2, 3, 4].map((i) => [ifs.get(i).mode, ifs.get(i).nativeVlan, ifs.get(i).allowedVlans]), [
    ['access', 1, [1]], ['access', 1, [1]], ['trunk', 20, [1, 20]], ['trunk', 1, [1, 20]],
  ]);
  assert.equal(ifs.get(5).mode, null, 'no es puerto de bridge ni tiene dirección propia');
  // VLAN: las cuatro clases.
  assert.deepEqual(u.vlans.map((v) => [v.id, v.configured, v.active, v.status, v.trunkInterfaces, v.macCount, v.trafficObserved]), [
    [1, true, true, 'permanent', [3, 4], 4, true],
    [20, true, true, 'permanent', [3, 4], 1, true], // en el 3 va como nativa del troncal
  ]);
  // Reenvío: la VLAN de cada MAC sale de dot1qVlanFdbId (columna 3, corregida en 15.4).
  assert.deepEqual(u.fdb.map((f) => [f.mac, f.vlan, f.status, f.locates]).sort(), SWITCH.hosts.map((h) => [h.mac, h.vlan, 'learned', true]).sort());
  assert.deepEqual(u.fdbAge, { observedAt, ageDays: 13, historical: true, staleDays: 7 });
  // Rutas y resumen.
  assert.deepEqual(u.routes.map((x) => [x.dest, x.prefix, x.nextHop, x.ifIndex, x.type, x.proto, x.metric]).sort(), ROUTES.map((x) => [x.dest, x.prefix, x.nextHop, x.ifIndex, ['', '', '', 'local', 'remote'][x.type], { 2: 'connected', 3: 'static', 13: 'ospf' }[x.proto], x.metric]).sort());
  assert.deepEqual(u.routing.connected, [{ network: '10.0.0.0/24', ifIndex: 1, source: 'route' }]);
  assert.deepEqual(u.routing.defaultGateways, [{ nextHop: '10.0.0.1', ifIndex: 4, proto: 'static' }]);
  assert.deepEqual(u.routing.routed, [{ network: '192.168.50.0/24', nextHop: '10.0.0.1', ifIndex: 4, proto: 'ospf', metric: 20 }]);
  // Hallazgos: errores en el puerto 3, dúplex medio en el 2 y troncal sin vecino en el 3.
  assert.deepEqual(u.findings.map((f) => f.fingerprint).sort(), [
    'interface-errors:127.0.0.1:3', 'interface-half-duplex:127.0.0.1:2', 'trunk-without-neighbor:127.0.0.1:3',
  ]);
  assert.ok(u.findings.every((f) => f.certainty === 'confirmed'));
});

test('15.5: con el sysObjectID de un fabricante se usa su adaptador; sin sus MIB, lo estándar igual', async () => {
  // sysObjectID sintéticos bajo la empresa de cada fabricante: el agente de prueba no tiene sus MIB.
  for (const [objectId, id] of [['1.3.6.1.4.1.2636.1.1.1.2.99999', 'juniper'], ['1.3.6.1.4.1.9.1.99999', 'cisco'], ['1.3.6.1.4.1.14988.1', 'mikrotik']]) {
    const vendor = await startAgent({ objectId });
    try {
      const c = createClient({ target: '127.0.0.1', port: vendor.port, credential: V2C, pauseMs: 0 });
      let r;
      try { r = await collectDevice(c); } finally { c.close(); }
      assert.equal(r.status, 'ok', id);
      assert.equal(r.adapter.id, id);
      assert.equal(r.adapter.score, 80);
      assert.equal(r.data.interfaces.length, IF_ROWS, `${id}: las tablas estándar se leen igual`);
      if (id !== 'cisco') assert.equal(r.tables.adapterScalars.status, 'unavailable', `${id}: el agente no tiene sus escalares`);
      if (id === 'cisco') {
        assert.equal(r.tables.ciscoVtpVlanTable.status, 'unavailable');
        assert.equal(r.tables.vlanContexts, undefined, 'sin VLAN de VTP no hay lecturas por contexto');
      }
      if (id === 'mikrotik') assert.deepEqual(r.data.vendorNeighbors, []);
    } finally {
      await vendor.close();
    }
  }
});
