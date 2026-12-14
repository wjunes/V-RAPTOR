/**
 * Analizadores de la fase 15, bloque 15.4 (especificación §6): interfaces, VLAN, tablas de reenvío,
 * rutas y hallazgos. Todas las lecturas son muestras sintéticas, no capturadas de un equipo real,
 * armadas según las MIB (IF-MIB, EtherLike-MIB, Q-BRIDGE-MIB, IP-FORWARD-MIB).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ROUTES, SCALARS, TABLES, inetRouteIndex, interpret } from '../../src/services/snmp/mibs.js';
import { collectDevice } from '../../src/services/snmp/collect.js';
import { ERROR_RATE_THRESHOLD, MIN_PACKETS, errorRates, refineClass, stackRelations } from '../../src/services/intel/interfaces.js';
import { portMembership, portMode, vlanClasses } from '../../src/services/intel/vlans.js';
import { FDB_STALE_DAYS, fdbStatus, forwardingAge, latestLocations, staleDaysOf } from '../../src/services/intel/forwarding.js';
import { routingSummary } from '../../src/services/intel/routes.js';
import { deviceFindings } from '../../src/services/intel/findings.js';
import { toUnified } from '../../src/services/intel/model.js';
import { capabilityProfile } from '../../src/services/intel/capabilities.js';

const table = (key) => TABLES.find((t) => t.key === key);
const col = (key, name) => table(key).columns[name];
function walksOf(rows) {
  const w = {};
  for (const [key, name, index, type, value] of rows) {
    const oid = col(key, name);
    (w[oid] ??= { values: [], truncated: false }).values.push({ oid: `${oid}.${index}`, type, value });
  }
  return w;
}

/* ---------- Lecturas nuevas (mibs.js) ---------- */

test('Q-BRIDGE: dot1qVlanFdbId es la columna 3 (RFC 4363); VLAN activas con puertos y estado', () => {
  assert.equal(col('dot1qVlanCurrentTable', 'fdbId'), '1.3.6.1.2.1.17.7.1.4.2.1.3');
  assert.equal(col('dot1qVlanCurrentTable', 'egressPorts'), '1.3.6.1.2.1.17.7.1.4.2.1.4');
  const r = interpret({ walks: walksOf([
    ['dot1qVlanCurrentTable', 'fdbId', '0.10', 'gauge', 10],
    ['dot1qVlanCurrentTable', 'egressPorts', '0.10', 'octets', 'c0'],
    ['dot1qVlanCurrentTable', 'untaggedPorts', '0.10', 'octets', '80'],
    ['dot1qVlanCurrentTable', 'status', '0.10', 'integer', 3],
    ['dot1qTpFdbTable', 'port', '10.0.17.34.51.68.85', 'integer', 2],
  ]) });
  assert.deepEqual(r.vlanCurrent, [{ id: 10, fdbId: 10, egressPorts: [1, 2], untaggedPorts: [1], status: 'dynamicGvrp' }]);
  assert.equal(r.fdb[0].vlan, 10);
});

test('interfaces: contadores de 64 bits exactos, respaldo de 32, MTU y dúplex', () => {
  const big = '18446744073709551615'; // 2^64 - 1: no entra exacto en un número de JavaScript
  const r = interpret({ walks: walksOf([
    ['ifTable', 'descr', 1, 'octets', '6765302f302f30'],
    ['ifTable', 'mtu', 1, 'integer', 9000],
    ['ifTable', 'inErrors', 1, 'counter', 5],
    ['ifTable', 'outErrors', 1, 'counter', 0],
    ['ifTable', 'inDiscards', 1, 'counter', 1],
    ['ifTable', 'outDiscards', 1, 'counter', 0],
    ['ifTable', 'descr', 2, 'octets', '6c6f'],
    ['ifTable', 'mtu', 2, 'integer', 0],
    ['ifHCCounters', 'inOctets', 1, 'counter64', big],
    ['ifHCCounters', 'outOctets', 1, 'counter64', '10'],
    ['ifHCCounters', 'inUcast', 1, 'counter64', '1000'],
    ['ifHCCounters', 'inMcast', 1, 'counter64', '20'],
    ['ifHCCounters', 'inBcast', 1, 'counter64', '5'],
    ['ifHCCounters', 'outUcast', 1, 'counter64', '900'],
    ['ifHCCounters', 'outMcast', 1, 'counter64', '1'],
    // Sin outBcast: los paquetes de salida no se pueden sumar.
    ['dot3StatsTable', 'duplex', 1, 'integer', 3],
    ['dot3StatsTable', 'duplex', 2, 'integer', 1],
  ]) });
  const [a, b] = r.interfaces;
  assert.equal(a.mtu, 9000);
  assert.equal(a.duplex, 'full');
  assert.deepEqual(a.counters, { bits: 64, inOctets: big, outOctets: '10', inPackets: '1025', outPackets: null, inErrors: '5', outErrors: '0', inDiscards: '1', outDiscards: '0' });
  assert.equal(b.mtu, null, 'MTU 0: no informada');
  assert.equal(b.duplex, 'unknown', 'el equipo dice que no lo sabe');
  assert.equal(b.counters, null);

  const old = interpret({ walks: walksOf([
    ['ifTable', 'descr', 1, 'octets', '6765'],
    ['ifCounters', 'inOctets', 1, 'counter', 100],
    ['ifCounters', 'inUcast', 1, 'counter', 90],
    ['ifCounters', 'inNUcast', 1, 'counter', 10],
  ]) });
  assert.deepEqual(old.interfaces[0].counters, { bits: 32, inOctets: '100', outOctets: null, inPackets: '100', outPackets: null, inErrors: null, outErrors: null, inDiscards: null, outDiscards: null });
  assert.equal(old.interfaces[0].duplex, null, 'sin EtherLike-MIB: no se supone');
});

test('ifStackTable: solo filas activas entre dos interfaces', () => {
  const r = interpret({ walks: walksOf([
    ['ifStackTable', 'status', '0.5', 'integer', 1],
    ['ifStackTable', 'status', '5.1', 'integer', 1],
    ['ifStackTable', 'status', '6.2', 'integer', 2],
    ['ifStackTable', 'status', '1.0', 'integer', 1],
  ]) });
  assert.deepEqual(r.ifStack, [{ higher: 5, lower: 1 }]);
});

test('rutas: índice de inetCidrRouteTable con IPv4, IPv6, política y sin siguiente salto', () => {
  // 10.1.0.0/16, política {0 0}, siguiente salto 10.0.0.1
  assert.deepEqual(inetRouteIndex([1, 4, 10, 1, 0, 0, 16, 2, 0, 0, 1, 4, 10, 0, 0, 1]), { dest: '10.1.0.0', prefix: 16, nextHop: '10.0.0.1' });
  // Red conectada: tipo de siguiente salto unknown(0) y largo 0.
  assert.deepEqual(inetRouteIndex([1, 4, 192, 168, 1, 0, 24, 2, 0, 0, 0, 0]), { dest: '192.168.1.0', prefix: 24, nextHop: null });
  // IPv6 2001:db8::/32 por fe80::1 con zona (tipo 4: 16 bytes más 4 de zona).
  const v6 = [32, 1, 13, 184, ...Array(12).fill(0)];
  const fe80 = [254, 128, ...Array(13).fill(0), 1];
  assert.deepEqual(inetRouteIndex([2, 16, ...v6, 32, 2, 0, 0, 4, 20, ...fe80, 0, 0, 0, 3]), { dest: '2001:db8::', prefix: 32, nextHop: 'fe80::1' });
  assert.equal(inetRouteIndex([1, 4, 10, 0, 0, 0, 33, 2, 0, 0, 0, 0]), null, 'prefijo imposible');
  assert.equal(inetRouteIndex([1, 4, 10, 0, 0]), null, 'índice cortado');
  assert.equal(inetRouteIndex([1, 4, 10, 0, 0, 0, 8, 2, 0, 0, 0, 0, 99]), null, 'índice con sobrante');
});

test('rutas: interpretación, protocolo y respaldo en ipCidrRouteTable', () => {
  const idx = '1.4.10.1.0.0.16.2.0.0.1.4.10.0.0.1';
  const r = interpret({ walks: walksOf([
    ['inetCidrRouteTable', 'ifIndex', idx, 'integer', 3],
    ['inetCidrRouteTable', 'type', idx, 'integer', 4],
    ['inetCidrRouteTable', 'proto', idx, 'integer', 14],
    ['inetCidrRouteTable', 'metric1', idx, 'integer', -1],
  ]) });
  assert.deepEqual(r.routes, [{ dest: '10.1.0.0', prefix: 16, nextHop: '10.0.0.1', ifIndex: 3, type: 'remote', proto: 'bgp', metric: null }]);

  // Tabla anterior: destino, máscara, TOS y siguiente salto en el índice.
  const old = interpret({ walks: walksOf([
    ['ipCidrRouteTable', 'ifIndex', '0.0.0.0.0.0.0.0.0.10.0.0.1', 'integer', 1],
    ['ipCidrRouteTable', 'type', '0.0.0.0.0.0.0.0.0.10.0.0.1', 'integer', 4],
    ['ipCidrRouteTable', 'proto', '0.0.0.0.0.0.0.0.0.10.0.0.1', 'integer', 3],
    ['ipCidrRouteTable', 'ifIndex', '10.0.0.0.255.255.255.0.0.0.0.0.0', 'integer', 1],
    ['ipCidrRouteTable', 'proto', '10.0.0.0.255.255.255.0.0.0.0.0.0', 'integer', 2],
    ['ipCidrRouteTable', 'ifIndex', '10.9.0.0.255.0.255.0.0.0.0.0.0', 'integer', 1], // máscara inválida
    ['ipCidrRouteTable', 'proto', '10.8.0.0.255.255.0.0.0.0.0.0.0', 'integer', 99], // protocolo fuera del registro
  ]) });
  assert.deepEqual(old.routes.map((x) => [x.dest, x.prefix, x.nextHop, x.proto]), [
    ['0.0.0.0', 0, '10.0.0.1', 'static'],
    ['10.0.0.0', 24, null, 'connected'],
    ['10.8.0.0', 16, null, 'other'],
  ]);
});

/* ---------- Recolección: tabla de rutas demasiado grande ---------- */

/** Cliente falso: escalares fijos y tablas vacías; registra lo que se recorre. */
function fakeClient(scalars) {
  const walked = [];
  return {
    walked,
    get: async (oids) => oids.map((oid) => scalars[oid] ?? { oid, type: 'noSuchObject', value: null }),
    walk: async (oid) => {
      walked.push(oid);
      return { values: [], truncated: false };
    },
    stats: () => ({ requests: 0, values: 0, maxValues: 50000 }),
  };
}

test('recolección: si el equipo informa más rutas que el máximo, la tabla no se lee', async () => {
  const c = fakeClient({
    [SCALARS.sysName]: { oid: SCALARS.sysName, type: 'octets', value: '7277' },
    [SCALARS.inetCidrRouteNumber]: { oid: SCALARS.inetCidrRouteNumber, type: 'gauge', value: MAX_ROUTES + 1 },
  });
  const r = await collectDevice(c);
  assert.deepEqual(r.tables.inetCidrRouteTable, { status: 'skipped', values: 0, reason: 'too-large', rows: MAX_ROUTES + 1 });
  assert.deepEqual(r.tables.ipCidrRouteTable, { status: 'skipped', values: 0, reason: 'not-needed' }, 'el respaldo tampoco se lee');
  assert.ok(!c.walked.some((oid) => oid.startsWith('1.3.6.1.2.1.4.24.')), 'no se pidió ninguna columna de rutas');
  assert.equal(r.status, 'ok', 'no es un error de la lectura');
  const routes = capabilityProfile({ ...r.data, status: r.status, tables: r.tables }).find((x) => x.id === 'routes');
  assert.equal(routes.state, 'verified');
  assert.match(routes.reason, new RegExp(`${MAX_ROUTES + 1} rutas`));

  // Con la cantidad dentro del máximo, o sin informarla, se lee.
  const small = fakeClient({ [SCALARS.inetCidrRouteNumber]: { oid: SCALARS.inetCidrRouteNumber, type: 'gauge', value: 3 } });
  await collectDevice(small);
  assert.ok(small.walked.includes(col('inetCidrRouteTable', 'ifIndex')));
  assert.ok(small.walked.includes(col('ipCidrRouteTable', 'ifIndex')), 'la tabla actual quedó vacía: se lee la anterior');
});

/* ---------- Interfaces ---------- */

test('interfaces: unidad lógica sobre una física, agregado con miembros', () => {
  const byIndex = new Map([[1, { class: 'physical' }], [2, { class: 'physical' }], [3, { class: 'aggregate' }], [10, { class: 'virtual' }], [11, { class: 'vlan' }]]);
  const s = stackRelations([{ higher: 10, lower: 1 }, { higher: 3, lower: 1 }, { higher: 3, lower: 2 }, { higher: 11, lower: 3 }, { higher: 99, lower: 1 }], byIndex);
  assert.deepEqual(s.get(10), { parentIndex: 1, members: [], aggregateIndex: null });
  assert.deepEqual(s.get(3), { parentIndex: null, members: [1, 2], aggregateIndex: null });
  assert.deepEqual(s.get(2), { parentIndex: null, members: [], aggregateIndex: 3 });
  assert.equal(s.get(1).aggregateIndex, 3, 'una fila hacia una interfaz inexistente (99) se ignora');
  assert.equal(refineClass('virtual', 1, byIndex), 'logical');
  assert.equal(refineClass('vlan', 3, byIndex), 'vlan', 'una VLAN sobre un agregado sigue siendo VLAN');
  assert.equal(refineClass('physical', null, byIndex), 'physical');
});

test('interfaces: proporción de errores solo con suficientes paquetes', () => {
  assert.equal(ERROR_RATE_THRESHOLD, 0.01);
  assert.deepEqual(errorRates({ inPackets: '10000', outPackets: '500', inErrors: '200', inDiscards: '0', outErrors: '100', outDiscards: null }), { inErrors: 0.02, inDiscards: 0, outErrors: null, outDiscards: null });
  assert.equal(errorRates(null), null);
  assert.equal(errorRates({ inPackets: String(MIN_PACKETS), inErrors: '10' }).inErrors, 0.01);
});

/* ---------- VLAN ---------- */

test('VLAN: modo del puerto', () => {
  const m = (tagged, untagged) => ({ tagged: new Set(tagged), untagged: new Set(untagged) });
  assert.deepEqual(portMode(m([], [10])), { mode: 'access', nativeVlan: 10, allowedVlans: [10] });
  assert.deepEqual(portMode(m([20, 30], [10]), 1), { mode: 'trunk', nativeVlan: 1, allowedVlans: [10, 20, 30] }, 'nativa: el PVID');
  assert.deepEqual(portMode(m([20], [10])), { mode: 'trunk', nativeVlan: 10, allowedVlans: [10, 20] }, 'sin PVID: la única sin etiqueta');
  assert.deepEqual(portMode(m([20], [])), { mode: 'trunk', nativeVlan: null, allowedVlans: [20] });
  assert.deepEqual(portMode(m([], [10, 20])), { mode: 'unknown', nativeVlan: null, allowedVlans: [10, 20] }, 'varias sin etiqueta: no se decide');
  assert.deepEqual(portMode(undefined), { mode: 'unknown', nativeVlan: null, allowedVlans: null });
});

test('VLAN: pertenencia por las activas si traen puertos; si no, por las configuradas', () => {
  const vlans = [{ id: 10, egressPorts: [1, 2], untaggedPorts: [1] }];
  const fromStatic = portMembership({ vlans, vlanCurrent: [{ id: 10, egressPorts: [], untaggedPorts: [] }] });
  assert.equal(fromStatic.source, 'static');
  assert.deepEqual([...fromStatic.ports.get(2).tagged], [10]);
  const fromCurrent = portMembership({ vlans, vlanCurrent: [{ id: 10, egressPorts: [3], untaggedPorts: [3] }] });
  assert.equal(fromCurrent.source, 'current');
  assert.deepEqual([...fromCurrent.ports.keys()], [3]);
  assert.equal(portMembership({}).source, null);
});

test('VLAN: clases con «no» solo si la tabla se leyó; sin VLAN en el reenvío, el tráfico no se sabe', () => {
  const modes = new Map([[1, { mode: 'trunk', allowedVlans: [10, 30] }], [2, { mode: 'access', allowedVlans: [30] }]]);
  const fdb = [{ vlan: 30, locates: true }, { vlan: 30, locates: false }];
  const c = vlanClasses({ vlans: [{ id: 10, name: 'datos' }], vlanCurrent: [{ id: 30, status: 'other' }], fdb, modes, read: { static: true, current: true, fdb: true } });
  assert.deepEqual(c, [
    { id: 10, name: 'datos', configured: true, active: false, status: null, trunkInterfaces: [1], macCount: 0, trafficObserved: false },
    { id: 30, name: null, configured: false, active: true, status: 'other', trunkInterfaces: [1], macCount: 1, trafficObserved: true },
  ]);
  const unread = vlanClasses({ vlans: [{ id: 10, name: null }], fdb: [{ vlan: null, locates: true }], read: { static: true, current: false, fdb: true } });
  assert.deepEqual([unread[0].active, unread[0].macCount, unread[0].trafficObserved], [null, null, null]);
});

/* ---------- Reenvío ---------- */

test('reenvío: umbral de antigüedad (N-D7), estado y ubicación más reciente', () => {
  assert.deepEqual(FDB_STALE_DAYS, { min: 1, max: 90, default: 7 });
  assert.deepEqual([staleDaysOf(1), staleDaysOf(90), staleDaysOf(0), staleDaysOf(91), staleDaysOf(2.5), staleDaysOf('7')], [1, 90, 7, 7, 7, 7]);
  assert.deepEqual(['mgmt', 'learned', 'self', 'invalid', 'other', null, 'x'].map(fdbStatus), ['static', 'learned', 'self', 'invalid', 'other', null, null]);

  const at = '2026-12-01T00:00:00.000Z';
  const day = 86_400_000;
  const t0 = Date.parse(at);
  assert.deepEqual(forwardingAge(at, { now: t0 + 7 * day }), { observedAt: at, ageDays: 7, historical: false, staleDays: 7 }, 'justo 7 días: todavía actual');
  assert.equal(forwardingAge(at, { now: t0 + 7 * day + 1 }).historical, true);
  assert.equal(forwardingAge(at, { now: t0 + 2 * day, staleDays: 1 }).historical, true);
  assert.deepEqual(forwardingAge(at), { observedAt: at, ageDays: null, historical: null, staleDays: 7 }, 'sin fecha actual no se calcula');

  const loc = latestLocations([
    { observedAt: '2026-12-10T00:00:00.000Z', fdb: [{ mac: 'AA:00:00:00:00:01', port: 7, ifIndex: 7, vlan: 10, locates: true }, { mac: 'AA:00:00:00:00:02', port: 1, locates: true }] },
    { observedAt: '2026-12-01T00:00:00.000Z', fdb: [{ mac: 'AA:00:00:00:00:01', port: 5, ifIndex: 5, vlan: 10, locates: true }, { mac: 'AA:00:00:00:00:03', port: 2, locates: false }] },
  ], { now: Date.parse('2026-12-12T00:00:00.000Z') });
  assert.deepEqual(loc, [
    { mac: 'AA:00:00:00:00:01', port: 7, ifIndex: 7, vlan: 10, observedAt: '2026-12-10T00:00:00.000Z', historical: false, previous: { port: 5, ifIndex: 5, vlan: 10, observedAt: '2026-12-01T00:00:00.000Z' } },
    { mac: 'AA:00:00:00:00:02', port: 1, ifIndex: null, vlan: null, observedAt: '2026-12-10T00:00:00.000Z', historical: false, previous: null },
  ], 'vale la lectura más reciente; la entrada que no ubica (self) no cuenta');
});

/* ---------- Rutas ---------- */

test('rutas: redes conectadas, gateways por omisión y subredes enrutadas', () => {
  const s = routingSummary([
    { dest: '10.0.0.0', prefix: 24, nextHop: null, ifIndex: 1, type: 'local', proto: 'connected' },
    { dest: '10.0.0.2', prefix: 32, nextHop: null, ifIndex: 1, type: 'local', proto: 'connected' },
    { dest: '0.0.0.0', prefix: 0, nextHop: '10.0.0.1', ifIndex: 1, type: 'remote', proto: 'static', metric: 1 },
    { dest: '172.16.0.0', prefix: 12, nextHop: '10.0.0.254', ifIndex: 1, type: 'remote', proto: 'ospf', metric: 20 },
    { dest: '192.0.2.0', prefix: 24, nextHop: null, ifIndex: null, type: 'blackhole', proto: 'static' },
  ], [{ ip: '10.0.0.2', prefix: 24, ifIndex: 1 }, { ip: '10.20.0.1', prefix: 24, ifIndex: 2 }, { ip: '10.30.0.1', prefix: null, ifIndex: 3 }]);
  assert.deepEqual(s.connected, [{ network: '10.0.0.0/24', ifIndex: 1, source: 'route' }, { network: '10.20.0.0/24', ifIndex: 2, source: 'address' }]);
  assert.deepEqual(s.defaultGateways, [{ nextHop: '10.0.0.1', ifIndex: 1, proto: 'static' }]);
  assert.deepEqual(s.routed, [{ network: '172.16.0.0/12', nextHop: '10.0.0.254', ifIndex: 1, proto: 'ospf', metric: 20 }]);
  assert.equal(routingSummary(null), null, 'sin rutas leídas no hay resumen');
});

/* ---------- Hallazgos ---------- */

/** Modelo unificado mínimo para los hallazgos. */
const unified = (interfaces, { neighbors = [], lldp = 'verified' } = {}) => ({
  ip: '10.0.0.2',
  observedAt: '2026-12-13T10:00:00.000Z',
  device: { name: 'sw1', upTimeTicks: 8_640_000 * 3 },
  interfaces: interfaces.map((i) => ({ name: null, descr: null, operStatus: 'up', speedMbps: 1000, duplex: 'full', counters: null, mode: 'access', allowedVlans: [1], nativeVlan: 1, ...i })),
  neighbors,
  capabilities: [{ id: 'lldp', state: lldp }, { id: 'cdp', state: 'unknown' }],
});

test('hallazgos: errores, descartes, dúplex medio y troncal sin vecino', () => {
  const f = deviceFindings(unified([
    { index: 1, name: 'ge-1', counters: { inPackets: '100000', outPackets: '100000', inErrors: '2000', inDiscards: '0', outErrors: '0', outDiscards: '0' } },
    { index: 2, name: 'ge-2', counters: { inPackets: '100000', outPackets: '100000', inErrors: '0', inDiscards: '0', outErrors: '0', outDiscards: '5000' } },
    { index: 3, name: 'ge-3', counters: { inPackets: '500', inErrors: '100' } }, // pocos paquetes
    { index: 4, name: 'ge-4', duplex: 'half', speedMbps: 100 },
    { index: 5, name: 'ge-5', duplex: 'half', speedMbps: 10 }, // 10 Mb/s: no aplica
    { index: 6, name: 'ge-6', mode: 'trunk', allowedVlans: [10, 20], nativeVlan: 10 },
    { index: 7, name: 'ge-7', mode: 'trunk', allowedVlans: [10] },
    { index: 8, name: 'ge-8', mode: 'trunk', operStatus: 'down', duplex: 'half', speedMbps: 1000 },
  ], { neighbors: [{ localIfIndex: 7 }] }));
  assert.deepEqual(f.map((x) => [x.fingerprint, x.severity, x.certainty]), [
    ['interface-errors:10.0.0.2:1', 'medium', 'confirmed'],
    ['interface-errors:10.0.0.2:2', 'low', 'confirmed'],
    ['interface-half-duplex:10.0.0.2:4', 'medium', 'confirmed'],
    ['trunk-without-neighbor:10.0.0.2:6', 'low', 'confirmed'],
  ]);
  assert.match(f[0].title, /ge-1 con 2 % de errores de entrada/);
  assert.match(f[0].limitations, /hace 3 d 0 h/);
  for (const x of f) for (const k of ['rule', 'title', 'description', 'evidence', 'impact', 'recommendation', 'limitations', 'refs']) assert.ok(x[k], `${x.fingerprint}: ${k}`);
});

test('hallazgos: troncal sin vecino solo si LLDP o CDP se leyeron; probable si algún vecino no se asoció', () => {
  const trunk = [{ index: 6, mode: 'trunk', allowedVlans: [10, 20] }];
  assert.equal(deviceFindings(unified(trunk, { lldp: 'unknown' })).length, 0);
  const [p] = deviceFindings(unified(trunk, { neighbors: [{ localIfIndex: null }] }));
  assert.equal(p.certainty, 'probable');
  assert.match(p.limitations, /no se pudo asociar/);
  assert.deepEqual(deviceFindings(null), []);
});

/* ---------- Modelo unificado ---------- */

test('modelo: lectura anterior a 1.6.0 sin rutas, y entradas inválidas fuera del reenvío', () => {
  const legacy = {
    system: { name: 'viejo' },
    interfaces: [{ index: 1, name: 'p1', type: 6, operStatus: 'up' }],
    bridge: { numPorts: 1, ports: [{ port: 1, ifIndex: 1 }] },
    fdb: [{ mac: 'AA:00:00:00:00:01', port: 1, status: 'mgmt' }, { mac: 'AA:00:00:00:00:02', port: 1, status: 'invalid' }],
  };
  const u = toUnified(legacy);
  assert.equal(u.routes, null);
  assert.equal(u.routing, null);
  assert.equal(u.provenance.routes.status, 'not-read');
  assert.equal(u.capabilities.find((c) => c.id === 'routes').state, 'unknown');
  assert.deepEqual(u.fdb.map((f) => [f.status, f.locates]), [['static', false]]);
  assert.equal(u.interfaces[0].mode, 'unknown', 'puerto de bridge sin Q-BRIDGE: no se sabe');
  assert.deepEqual(u.fdbAge, { observedAt: null, ageDays: null, historical: null, staleDays: 7 });
  assert.deepEqual(u.findings, []);
});
