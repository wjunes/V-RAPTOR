/**
 * Comparación entre relevamientos (fase 13, bloque 13.1): cada fila de la §3.1 de la
 * especificación, la comparabilidad de la §3.2, MAC aleatoria, relevamiento parcial y SNMP.
 * Las observaciones son de muestra, con la forma que guarda runDiscovery.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessComparability, compareRuns, eventsFromComparison, snapshotRun } from '../../src/services/topology/compare.js';

const SUBNETS = [{ interfaceName: 'Wi-Fi', type: 'wifi', ipv4: ['192.168.0.10/24'], gateways: ['192.168.0.1'] }];
const ALL = ['passive', 'icmp', 'neighbors', 'tcp', 'dns'];

function run(id, { startedAt, stages = ALL, status = 'completed', scope = ['192.168.0.0/24'], subnets = SUBNETS } = {}) {
  return {
    id,
    networkId: 1,
    kind: 'discovery',
    startedAt,
    durationMs: 20000,
    status,
    scope: scope.map((text) => ({ text, kind: text.includes('/') ? 'network' : 'host', family: 4, connected: true })),
    methods: ['passive', ...['icmp', 'tcp', 'dns'].filter((m) => stages.includes(m))],
    interfaceName: 'Wi-Fi',
    details: { platform: 'win32', stagesDone: stages, subnets },
  };
}

/** Observaciones de un equipo: vecino (MAC), ping, puertos abiertos y nombre. */
function host(ip, { mac = null, icmp = true, ports = [], names = [], self = false, gateway = false } = {}) {
  const o = [];
  if (self) o.push({ method: 'interface', ip, mac, hostname: null, data: { interfaceName: 'Wi-Fi' } });
  if (gateway) o.push({ method: 'route', ip, mac: null, hostname: null, data: { interfaceName: 'Wi-Fi', route: 'default' } });
  if (mac && !self) o.push({ method: 'neighbor', ip, mac, hostname: null, data: { state: 'reachable' } });
  if (icmp) o.push({ method: 'icmp', ip, mac: null, hostname: null, data: { reply: true, timeMs: 2, ttl: 64 } });
  for (const port of ports) o.push({ method: 'tcp', ip, mac: null, hostname: null, data: { port, state: 'open', timeMs: 1 } });
  if (names.length) o.push({ method: 'dns', ip, mac: null, hostname: names[0], data: { names } });
  return o;
}

const snap = (r, obs) => snapshotRun({ run: r, observations: obs.flat() });
const kinds = (res) => res.changes.map((c) => `${c.kind}:${c.device.ip}`).sort();

const GW = () => host('192.168.0.1', { mac: '00:11:22:33:44:01', gateway: true, ports: [53, 80] });
const SELF = () => host('192.168.0.10', { mac: '00:11:22:33:44:10', self: true, icmp: false });

test('snapshotRun: reconstruye presencia, MAC, puertos, nombre y tipo como la corrida', () => {
  const s = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW(), SELF(), host('192.168.0.20', { mac: '00:11:22:33:44:20', ports: [9100, 631], names: ['impresora.local'] })]);
  assert.equal(s.hosts.length, 3);
  const gw = s.hosts.find((h) => h.ip === '192.168.0.1');
  assert.deepEqual([gw.type, gw.typeCertainty, gw.gateway], ['router', 'confirmed', true]);
  const self = s.hosts.find((h) => h.ip === '192.168.0.10');
  assert.equal(self.isSelf, true);
  const pr = s.hosts.find((h) => h.ip === '192.168.0.20');
  assert.deepEqual([pr.type, pr.openPorts, pr.hostnames, pr.identity], ['printer', [631, 9100], ['impresora.local'], 'mac:00:11:22:33:44:20']);
  assert.equal(s.run.endedAt, '2026-12-11T10:00:20.000Z');
});

test('nuevo, que volvió, IP cambiada, puertos, nombre y tipo', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [
    GW(),
    SELF(),
    host('192.168.0.30', { mac: '00:11:22:33:44:30', names: ['pc-uno'] }),
    host('192.168.0.40', { mac: '00:11:22:33:44:40', ports: [445] }),
  ]);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z' }), [
    GW(),
    SELF(),
    host('192.168.0.31', { mac: '00:11:22:33:44:30', names: ['pc-dos'] }), // cambió de IP y de nombre
    host('192.168.0.40', { mac: '00:11:22:33:44:40', ports: [445, 3389, 9100, 631] }), // servicios nuevos
    host('192.168.0.50', { mac: '00:11:22:33:44:50' }), // nuevo
    host('192.168.0.60', { mac: '00:11:22:33:44:60' }), // ya visto antes del anterior
  ]);
  const earlier = { macs: new Set(['00:11:22:33:44:01', '00:11:22:33:44:30', '00:11:22:33:44:40', '00:11:22:33:44:60']), ips: new Set() };
  const res = compareRuns({ before, after, earlier });
  assert.deepEqual(kinds(res), ['ip-changed:192.168.0.31', 'name-changed:192.168.0.31', 'new:192.168.0.50', 'ports-opened:192.168.0.40', 'returned:192.168.0.60', 'type-changed:192.168.0.40'].sort());
  const opened = res.changes.find((c) => c.kind === 'ports-opened');
  assert.deepEqual([opened.ports, opened.review], [[631, 3389, 9100], true], 'RDP nuevo: revisar');
  assert.equal(res.changes.find((c) => c.kind === 'new').review, true);
  assert.equal(res.changes.find((c) => c.kind === 'returned').review, false);
  assert.ok(res.changes.every((c) => c.certainty), 'todos con certeza');
  assert.equal(res.changes[0].review, true, 'lo que hay que revisar va primero');
  assert.equal(res.comparability.comparable, true);
  assert.equal(res.unchanged, 2, 'gateway y este equipo sin cambios');
});

test('no respondió: probable con ping, posible solo por la tabla de vecinos, no verificable sin el método, fuera del alcance aparte', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z', scope: ['192.168.0.0/24', '192.168.5.5'] }), [
    GW(),
    host('192.168.0.70', { mac: '00:11:22:33:44:70' }), // respondió al ping
    host('192.168.0.71', { mac: '00:11:22:33:44:71', icmp: false }), // solo tabla de vecinos
    host('192.168.5.5', { icmp: true }), // enrutado, fuera del alcance posterior
  ]);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z' }), [GW()]);
  const res = compareRuns({ before, after, inventory: [{ id: 9, ip: '192.168.0.70', mac: '00:11:22:33:44:70', userCriticality: 'critical', userName: 'Servidor' }] });
  const m = Object.fromEntries(res.changes.filter((c) => c.kind === 'missing').map((c) => [c.device.ip, c]));
  assert.deepEqual([m['192.168.0.70'].certainty, m['192.168.0.71'].certainty], ['probable', 'possible']);
  assert.equal(m['192.168.0.70'].review, true, 'crítico que no respondió');
  assert.equal(m['192.168.0.70'].device.name, 'Servidor');
  assert.equal(m['192.168.0.70'].device.deviceId, 9);
  assert.ok(!res.changes.some((c) => c.device.ip === '192.168.5.5'));
  assert.deepEqual(res.outOfScope.map((o) => o.device.ip), ['192.168.5.5']);
  assert.ok(res.changes.every((c) => c.certainty !== 'confirmed' || c.kind !== 'missing'), 'nunca confirmado');

  // Sin ping en el posterior: el que solo respondió al ping queda no verificable.
  const noIcmp = snap(run(3, { startedAt: '2026-12-11T12:00:00.000Z', stages: ['passive', 'tcp'] }), [GW()]);
  const b2 = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW(), host('192.168.0.80', { icmp: true })]);
  const r2 = compareRuns({ before: b2, after: noIcmp });
  assert.equal(r2.changes.find((c) => c.kind === 'missing').certainty, 'unverifiable');
});

test('MAC distinta en la misma IP: un solo cambio, a revisar en el gateway', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW(), host('192.168.0.90', { mac: '00:11:22:33:44:90' })]);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z' }), [
    host('192.168.0.1', { mac: '66:77:88:99:AA:01', gateway: true, ports: [53, 80] }),
    host('192.168.0.90', { mac: '00:11:22:33:44:91' }),
  ]);
  const res = compareRuns({ before, after });
  assert.deepEqual(kinds(res), ['mac-changed:192.168.0.1', 'mac-changed:192.168.0.90']);
  const gw = res.changes.find((c) => c.device.ip === '192.168.0.1');
  assert.deepEqual([gw.review, gw.before.mac, gw.after.mac, gw.certainty], [true, '00:11:22:33:44:01', '66:77:88:99:AA:01', 'confirmed']);
  assert.equal(res.changes.find((c) => c.device.ip === '192.168.0.90').review, false);
});

test('MAC aleatoria: nuevo y ausente marcados como posiblemente el mismo equipo', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW(), host('192.168.0.100', { mac: '02:AA:BB:CC:DD:01', names: ['telefono'] })]);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z' }), [GW(), host('192.168.0.101', { mac: '06:AA:BB:CC:DD:02', names: ['telefono'] })]);
  const res = compareRuns({ before, after });
  const n = res.changes.find((c) => c.kind === 'new');
  const g = res.changes.find((c) => c.kind === 'missing');
  assert.deepEqual(n.possiblySame, ['mac:02:AA:BB:CC:DD:01']);
  assert.deepEqual(g.possiblySame, ['mac:06:AA:BB:CC:DD:02']);
  assert.equal(n.device.macRandom, true);
});

test('sin TCP en uno de los dos: no se comparan servicios ni tipo; parcial avisado', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW(), host('192.168.0.40', { mac: '00:11:22:33:44:40', ports: [445, 3389] })]);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z', stages: ['passive', 'icmp', 'neighbors'], status: 'cancelled' }), [host('192.168.0.1', { mac: '00:11:22:33:44:01', gateway: true }), host('192.168.0.40', { mac: '00:11:22:33:44:40' })]);
  const res = compareRuns({ before, after });
  assert.deepEqual(res.changes, []);
  const codes = res.comparability.notes.map((n) => n.code);
  assert.ok(codes.includes('tcp') && codes.includes('status-posterior'), codes.join(','));
});

test('comparabilidad: alcances distintos, sin superposición y otra conexión de este equipo', () => {
  const a = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW()]);
  const b = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z', scope: ['192.168.0.0/25', '10.0.0.0/24'], subnets: [{ interfaceName: 'Ethernet', ipv4: ['192.168.0.11/24'] }] }), [GW()]);
  const c = assessComparability(a, b);
  assert.equal(c.comparable, true);
  const scope = c.notes.find((n) => n.code === 'scope');
  assert.match(scope.text, /solo en el anterior: 192\.168\.0\.0\/24/);
  assert.match(scope.text, /solo en el posterior: 10\.0\.0\.0\/24, 192\.168\.0\.0\/25/);
  assert.ok(c.notes.some((n) => n.code === 'subnets'));
  const far = snap(run(3, { startedAt: '2026-12-11T12:00:00.000Z', scope: ['10.9.9.0/24'] }), []);
  const d = assessComparability(a, far);
  assert.deepEqual([d.comparable, d.notes.find((n) => n.code === 'scope').level], [false, 'error']);
});

test('SNMP: puerto, VLAN, nombre del sistema y enlaces LLDP entre dos lecturas', () => {
  const sw = (port, vlan, sysName, lldp) => ({
    runId: 1,
    observedAt: '2026-12-11T10:00:00.000Z',
    ip: '192.168.0.2',
    credential: null,
    data: {
      status: 'ok',
      truncated: false,
      tables: { dot1qTpFdbTable: { status: 'ok' }, dot1dTpFdbTable: { status: 'skipped' } },
      system: { name: sysName, descr: 'Switch de prueba' },
      ipForwarding: false,
      interfaces: [1, 2, 3].map((i) => ({ index: i, name: `ge${i}`, mac: i === 1 ? '00:11:22:33:44:02' : null })),
      addresses: [{ ip: '192.168.0.2', prefix: 24, ifIndex: 1 }],
      arp: [],
      bridge: { address: '00:11:22:33:44:02', numPorts: 3, ports: [1, 2, 3].map((p) => ({ port: p, ifIndex: p })) },
      vlans: [],
      pvids: [],
      fdb: [{ mac: '00:11:22:33:44:40', port, status: 'learned', fdbId: vlan, vlan }],
      lldp: {
        local: { chassisIdSubtype: 'macAddress', chassisId: '00:11:22:33:44:02', sysName },
        ports: [],
        neighbors: lldp ? [{ localPort: 3, remIndex: 1, chassisIdSubtype: 'macAddress', chassisId: '00:11:22:33:44:01', portIdSubtype: 'interfaceName', portId: 'eth0', portDesc: null, sysName: 'router', sysDesc: null, capsSupported: ['router'], capsEnabled: ['router'], managementAddresses: ['192.168.0.1'] }] : [],
      },
      cdp: [],
    },
  });
  const obs = [GW(), host('192.168.0.2', { mac: '00:11:22:33:44:02' }), host('192.168.0.40', { mac: '00:11:22:33:44:40' })];
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), obs);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z' }), obs);
  const res = compareRuns({ before, after, snmp: { before: [sw(1, 10, 'sw-a', true)], after: [sw(2, 20, 'sw-b', false)] } });
  assert.equal(res.snmp.available, true);
  const k = kinds(res);
  for (const x of ['snmp-location-changed:192.168.0.40', 'snmp-vlan-changed:192.168.0.40', 'snmp-name-changed:192.168.0.2', 'snmp-link-removed:192.168.0.2']) assert.ok(k.includes(x), `${x} en ${k.join(', ')}`);
  const loc = res.changes.find((c) => c.kind === 'snmp-location-changed');
  assert.ok(['probable', 'inferred', 'possible'].includes(loc.certainty), loc.certainty);
  // Sin lectura en uno de los dos momentos: no se muestra.
  const none = compareRuns({ before, after, snmp: { before: [], after: [sw(2, 20, 'sw-b', false)] } });
  assert.deepEqual([none.snmp.available, none.changes.length], [false, 0]);
});

test('línea base: un equipo nuevo aprobado no se marca para revisar; cada cambio dice si está aprobado', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW()]);
  const after = snap(run(2, { startedAt: '2026-12-11T11:00:00.000Z' }), [GW(), host('192.168.0.50', { mac: '00:11:22:33:44:50' }), host('192.168.0.51', { mac: '00:11:22:33:44:51' }), host('192.168.0.52', { icmp: true })]);
  const res = compareRuns({ before, after, baseline: new Set(['mac:00:11:22:33:44:50', 'ip:192.168.0.52']) });
  const byIp = Object.fromEntries(res.changes.map((c) => [c.device.ip, c]));
  assert.deepEqual([byIp['192.168.0.50'].review, byIp['192.168.0.50'].device.approved], [false, true]);
  assert.deepEqual([byIp['192.168.0.51'].review, byIp['192.168.0.51'].device.approved], [true, false]);
  assert.deepEqual([byIp['192.168.0.52'].review, byIp['192.168.0.52'].device.approved], [false, true], 'sin MAC, por IP');
  assert.equal(compareRuns({ before, after }).changes[0].device.approved, null, 'sin línea base: no se sabe');
});

test('eventos: solo lo que hay que revisar, con fingerprint estable entre comparaciones', () => {
  const before = snap(run(1, { startedAt: '2026-12-11T10:00:00.000Z' }), [GW(), host('192.168.0.40', { mac: '00:11:22:33:44:40', ports: [9100] })]);
  const mk = (id, startedAt) =>
    snap(run(id, { startedAt }), [host('192.168.0.1', { mac: '66:77:88:99:AA:01', gateway: true, ports: [53, 80] }), host('192.168.0.40', { mac: '00:11:22:33:44:40', ports: [9100, 3389, 631] }), host('192.168.0.50', { mac: '00:11:22:33:44:50' })]);
  const e1 = eventsFromComparison(compareRuns({ before, after: mk(2, '2026-12-11T11:00:00.000Z') }));
  const e2 = eventsFromComparison(compareRuns({ before, after: mk(3, '2026-12-11T12:00:00.000Z') }));
  assert.deepEqual(e1.map((e) => e.kind).sort(), ['mac-changed', 'new', 'ports-opened']);
  assert.deepEqual(e1.map((e) => e.fingerprint).sort(), e2.map((e) => e.fingerprint).sort(), 'el mismo cambio, el mismo evento');
  assert.ok(e1.some((e) => e.fingerprint === 'mac-changed:192.168.0.1:00:11:22:33:44:01>66:77:88:99:AA:01'));
  assert.ok(e1.some((e) => e.fingerprint === 'ports-opened:mac:00:11:22:33:44:40:631,3389'));
  const ev = e1.find((e) => e.kind === 'ports-opened');
  assert.deepEqual([ev.detail.ports, typeof ev.detail.text, 'review' in ev.detail], [[631, 3389], 'string', false]);
});
