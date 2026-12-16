/**
 * Comparación con el modelo unificado (fase 15, bloque 15.6.4): identificación, estado y modo de las
 * interfaces, VLAN permitidas en troncales y rutas entre dos lecturas del mismo equipo. Son muestras
 * sintéticas (no capturadas de un equipo real), con la forma del modelo unificado y de interpret().
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareReadings, compareRuns, eventsFromComparison, snapshotRun } from '../../src/services/topology/compare.js';
import { COMPARISON_KINDS, CHANGE_KINDS, SNMP_DETAIL_CHANGE_KINDS, API_DETAIL_CHANGE_KINDS } from '../../src/core/topology-model.js';

const idf = (value, source = 'snmp:ENTITY-MIB', certainty = 'confirmed') => ({ value, source, certainty, sources: [source], others: [] });
const iface = (index, name, o = {}) => ({ index, name, descr: null, alias: null, class: 'physical', operStatus: 'up', mode: 'access', nativeVlan: null, allowedVlans: null, ...o });
function unified({ model = 'EX2300-24P', firmware = '21.4R3', modelSource, interfaces, routing } = {}) {
  return {
    ip: '10.0.0.2',
    device: { name: 'sw1', identity: { vendor: idf('Juniper Networks'), model: idf(model, modelSource), firmware: idf(firmware), os: null, serial: idf('XX0000000001') } },
    interfaces: interfaces ?? [iface(1, 'ge-0/0/1'), iface(2, 'ge-0/0/2'), iface(3, 'ge-0/0/3', { mode: 'trunk', nativeVlan: 1, allowedVlans: [1, 10, 20] }), iface(10, 'ge-0/0/1.0', { class: 'logical', operStatus: 'up' })],
    routing: routing === undefined ? { connected: [], defaultGateways: [{ nextHop: '10.0.0.1', ifIndex: 1, proto: 'static' }], routed: [{ network: '10.20.0.0/16', nextHop: '10.0.0.3', ifIndex: 1, proto: 'ospf', metric: 1 }] } : routing,
  };
}

test('tipos de cambio: los de la comparación incluyen los de los avisos y los de detalle, sin repetir', () => {
  assert.deepEqual(COMPARISON_KINDS, [...CHANGE_KINDS, ...SNMP_DETAIL_CHANGE_KINDS, ...API_DETAIL_CHANGE_KINDS]);
  assert.equal(new Set(COMPARISON_KINDS).size, COMPARISON_KINDS.length);
  for (const k of SNMP_DETAIL_CHANGE_KINDS) assert.ok(!CHANGE_KINDS.includes(k), `${k} no genera avisos`);
});

test('sin diferencias, sin cambios', () => {
  assert.deepEqual(compareReadings(unified(), unified()), []);
});

test('identificación: firmware y modelo distintos de la misma fuente; de fuentes distintas, no se compara', () => {
  const out = compareReadings(unified(), unified({ model: 'EX2300-48P', firmware: '22.2R1' }));
  const fields = out.filter((c) => c.kind === 'snmp-identity-changed').map((c) => [c.extra.field, c.extra.before.value, c.extra.after.value, c.certainty]);
  assert.deepEqual(fields, [['model', 'EX2300-24P', 'EX2300-48P', 'confirmed'], ['firmware', '21.4R3', '22.2R1', 'confirmed']]);
  assert.match(out[0].detail, /^sw1: Modelo distinto: EX2300-24P → EX2300-48P\.$/);
  assert.equal(compareReadings(unified(), unified({ model: 'EX2300-48P', modelSource: 'sysDescr' })).filter((c) => c.kind === 'snmp-identity-changed').length, 0);
  assert.equal(compareReadings(unified(), unified({ model: 'ex2300-24p ' })).length, 0, 'mayúsculas y espacios no son un cambio');
});

test('interfaces: estado y modo de las físicas, por nombre aunque cambie el índice; las lógicas no', () => {
  const after = unified({
    interfaces: [iface(101, 'ge-0/0/1', { operStatus: 'down' }), iface(2, 'ge-0/0/2', { mode: 'trunk', allowedVlans: [1, 10] }), iface(3, 'ge-0/0/3', { mode: 'trunk', nativeVlan: 1, allowedVlans: [1, 10, 30] }), iface(10, 'ge-0/0/1.0', { class: 'logical', operStatus: 'down' })],
  });
  const out = compareReadings(unified(), after);
  const st = out.find((c) => c.kind === 'snmp-interface-changed');
  assert.deepEqual(st.extra.interfaces, [{ name: 'ge-0/0/1', index: 101, operStatus: ['up', 'down'] }, { name: 'ge-0/0/2', index: 2, mode: ['access', 'trunk'] }]);
  assert.match(st.detail, /2 interfaz\(es\).*ge-0\/0\/1: activa → caída; ge-0\/0\/2: acceso → troncal/);
  const tr = out.filter((c) => c.kind === 'snmp-trunk-vlans-changed');
  assert.deepEqual(tr.map((c) => [c.extra.interface, c.extra.added, c.extra.removed]), [['ge-0/0/3', [30], [20]]], 'un puerto que recién pasó a troncal no tiene VLAN anteriores que comparar');
  assert.match(tr[0].detail, /troncal ge-0\/0\/3: VLAN agregadas 30; VLAN quitadas 20/);
});

test('interfaces: con más de 10 cambios, el texto resume y el detalle los conserva todos', () => {
  const many = (status) => Array.from({ length: 12 }, (_, n) => iface(n + 1, `ge-0/0/${n}`, { operStatus: status }));
  const [c] = compareReadings(unified({ interfaces: many('up') }), unified({ interfaces: many('down') }));
  assert.equal(c.extra.interfaces.length, 12);
  assert.match(c.detail, /y 2 más\.$/);
});

test('rutas: agregadas, quitadas y con otro siguiente salto; sin tabla en una lectura, no se comparan', () => {
  const after = unified({ routing: { connected: [], defaultGateways: [{ nextHop: '10.0.0.254', ifIndex: 1, proto: 'static' }], routed: [{ network: '10.30.0.0/16', nextHop: '10.0.0.3', ifIndex: 1, proto: 'ospf', metric: 1 }] } });
  const [r] = compareReadings(unified(), after).filter((c) => c.kind === 'snmp-routes-changed');
  assert.deepEqual(r.extra.added, [{ network: '10.30.0.0/16', nextHops: ['10.0.0.3'] }]);
  assert.deepEqual(r.extra.removed, [{ network: '10.20.0.0/16', nextHops: ['10.0.0.3'] }]);
  assert.deepEqual(r.extra.changed, [{ network: '0.0.0.0/0', before: ['10.0.0.1'], after: ['10.0.0.254'] }]);
  assert.equal(compareReadings(unified(), unified({ routing: null })).length, 0);
  // Tabla cortada por el límite de valores: no se compara.
  const raw = (status) => ({ tables: { inetCidrRouteTable: { status } } });
  assert.equal(compareReadings(unified(), after, { before: raw('ok'), after: raw('truncated') }).length, 0);
  assert.equal(compareReadings(unified(), after, { before: raw('ok'), after: raw('ok') }).length, 1);
});

/* ---------- De punta a punta, con lecturas con la forma de interpret() ---------- */

const SUBNETS = [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['10.0.0.10/24'], gateways: ['10.0.0.1'] }];
const run = (id, startedAt) => ({ id, networkId: 1, kind: 'discovery', startedAt, durationMs: 1000, status: 'completed', scope: [{ kind: 'cidr', text: '10.0.0.0/24', connected: true }], methods: ['passive', 'icmp'], details: { subnets: SUBNETS, stages: ['passive', 'icmp'] } });
const host = (ip, mac) => ({ observedAt: '2026-12-15T10:00:00.000Z', method: 'icmp', ip, mac, hostname: null, data: { reply: true } });
function reading(observedAt, { oper2 = 'up', hop = '10.0.0.1', firmware = '21.4R3' } = {}) {
  return {
    ip: '10.0.0.2',
    runId: 1,
    observedAt,
    credential: null,
    data: {
      status: 'ok',
      tables: { ifTable: { status: 'ok' }, inetCidrRouteTable: { status: 'ok' }, entPhysicalTable: { status: 'ok' } },
      system: { name: 'sw1', descr: 'Switch de muestra', objectId: '1.3.6.1.4.1.99999.1', enterprise: 99999 },
      interfaces: [
        { index: 1, name: 'ge1', type: 6, adminStatus: 'up', operStatus: 'up', speedMbps: 1000, mac: null },
        { index: 2, name: 'ge2', type: 6, adminStatus: 'up', operStatus: oper2, speedMbps: 1000, mac: null },
      ],
      entities: [{ index: 1, containedIn: 0, class: 'chassis', descr: 'Chasis', name: 'Chasis', model: 'MS-1', serial: 'SN-MUESTRA-1', mfgName: 'Fabricante de muestra', softwareRev: firmware }],
      routes: [{ dest: '0.0.0.0', prefix: 0, nextHop: hop, ifIndex: 1, type: 'remote', proto: 'static', metric: 1 }],
    },
  };
}

test('compareRuns: suma los cambios de detalle, sin marcarlos para revisar ni generar avisos', () => {
  const snap = (r) => snapshotRun({ run: r, observations: [host('10.0.0.1', '02:00:00:00:00:01'), host('10.0.0.2', '02:00:00:00:00:02')] });
  const res = compareRuns({
    before: snap(run(1, '2026-12-15T10:00:00.000Z')),
    after: snap(run(2, '2026-12-15T11:00:00.000Z')),
    snmp: { before: [reading('2026-12-15T10:00:01.000Z')], after: [reading('2026-12-15T11:00:01.000Z', { oper2: 'down', hop: '10.0.0.254', firmware: '22.2R1' })] },
  });
  assert.equal(res.snmp.devicesCompared, 1);
  const kinds = res.changes.map((c) => c.kind).sort();
  assert.deepEqual(kinds, ['snmp-identity-changed', 'snmp-interface-changed', 'snmp-routes-changed']);
  assert.ok(res.changes.every((c) => c.review === false && c.device.ip === '10.0.0.2'));
  assert.equal(res.counts['snmp-routes-changed'], 1);
  assert.deepEqual(eventsFromComparison({ ...res, after: { id: 2 } }), [], 'no generan avisos');
});
