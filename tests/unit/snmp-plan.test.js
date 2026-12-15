/**
 * Planificador, simulación, plan y exportaciones con datos SNMP (fase 12, bloque 11.6).
 * Puertos de switch de los equipos que se mueven, puertos con equipos que van a segmentos
 * distintos, troncales observados, VLAN observadas en el estado actual, copia de la red actual
 * con la VLAN observada y tablas exportables. Sin SNMP, todo queda como en 1.2.0.
 * Los escenarios son datos de prueba declarados aquí (con la forma de interpret()).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySnmp } from '../../src/services/snmp/model.js';
import { buildPlan, buildArchitecture } from '../../src/services/topology/plan.js';
import { simulateProposal } from '../../src/services/topology/simulation.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { BUILTIN_PROFILES, documentFromCurrent, priorityTemplate, suggestAddressing, suggestAssignment, validateProposal } from '../../src/services/topology/planner.js';
import { blocksToMarkdown, documentBlocks, exportTable, TABLE_KINDS } from '../../src/reports/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const profiles = BUILTIN_PROFILES;
const M = (n) => `02:00:00:00:${n}`;
const dev = (id, ip, o = {}) => ({ id, identity: `ip:${ip}`, ip, mac: null, macRandom: false, hostname: null, userName: null, userType: null, userCriticality: null, inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', lastRunId: 1, lastSeenAt: '2026-12-11T10:00:00.000Z', evidence: [], openPorts: [], ...o });
const run = { id: 1, kind: 'discovery', startedAt: '2026-12-11T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };
const network = { id: 1, name: 'Oficina', client: null, location: null };

const inventory = () => [
  dev(1, '192.168.0.1', { mac: M('04:01'), inferredType: 'router', inferredTypeCertainty: 'confirmed' }),
  dev(2, '192.168.0.2', { mac: M('00:FE') }),
  dev(3, '192.168.0.10', { mac: M('01:01'), inferredType: 'workstation', inferredTypeCertainty: 'probable' }),
  dev(4, '192.168.0.11', { mac: M('02:01'), inferredType: 'workstation', inferredTypeCertainty: 'probable' }),
  dev(5, '192.168.0.20', { mac: M('02:02'), userType: 'server', userName: 'NAS' }),
  dev(6, '192.168.0.5', { mac: M('00:05'), evidence: [{ kind: 'self', detail: 'este equipo', supports: null, certainty: 'confirmed' }] }),
];
const fdb = (mac, port) => ({ mac, port, status: 'learned', fdbId: 1, vlan: 1 });
const reading = {
  ip: '192.168.0.2',
  runId: 7,
  observedAt: '2026-12-11T11:00:00.000Z',
  credential: { name: 'sw', version: '3', level: 'authPriv', defaultCommunity: null },
  data: {
    status: 'ok',
    tables: { dot1qTpFdbTable: { status: 'ok' } },
    system: { name: 'sw-core' },
    ipForwarding: false,
    interfaces: [1, 2, 3, 4].map((i) => ({ index: i, name: `ge${i}`, mac: null })),
    addresses: [],
    arp: [],
    bridge: { address: M('00:FE'), numPorts: 4, ports: [1, 2, 3, 4].map((p) => ({ port: p, ifIndex: p })) },
    vlans: [{ id: 1, name: 'default', egressPorts: [1, 2, 3, 4], untaggedPorts: [1, 2, 3, 4] }],
    fdb: [fdb(M('01:01'), 1), fdb(M('02:01'), 2), fdb(M('02:02'), 2), fdb(M('04:01'), 4)],
    lldp: { local: null, ports: [], neighbors: [{ localPort: 4, remIndex: 1, chassisIdSubtype: 'macAddress', chassisId: M('04:01'), portIdSubtype: 'interfaceName', portId: 'lan1', portDesc: null, sysName: 'router', managementAddresses: ['192.168.0.1'] }] },
    cdp: [],
  },
};

function scenario({ withSnmp = true, now = null, staleDays } = {}) {
  const { devices, model: snmp } = withSnmp ? applySnmp({ devices: inventory(), readings: [reading], now, staleDays }) : { devices: inventory(), model: null };
  const segmentation = analyzeSegmentation({ devices, runs: [run], stored: [], snmp });
  const current = segmentation.segments.map((s) => ({ cidr: s.cidr, name: s.name }));
  let doc = priorityTemplate(profiles);
  doc = suggestAssignment(doc, { devices, profiles }).document;
  doc = suggestAddressing(doc, { base: '10.20.0.0/16', current, profiles }).document;
  const validation = validateProposal(doc, { current, devices, profiles });
  const simulation = simulateProposal(doc, { devices, segmentation, profiles, validation, basedOnRun: run });
  const plan = buildPlan({ network, proposal: { id: 1, name: 'Separar', version: 1, document: doc, note: null }, simulation, segmentation, devices, profiles, generatedAt: '2026-12-11T12:00:00.000Z', appVersion: '1.3.0', snmp });
  return { devices, snmp, segmentation, doc, simulation, plan };
}

test('simulación: puerto con equipos que van a segmentos distintos y puertos conocidos', () => {
  const { simulation, doc } = scenario();
  const users = doc.segments.find((s) => s.profileKey === 'users');
  assert.ok(users.deviceIds.includes(4) && doc.segments.find((s) => s.profileKey === 'critical-servers').deviceIds.includes(5), 'el puerto 2 se reparte entre dos segmentos');
  const shared = simulation.impacts.find((i) => i.id === 'switch-ports:shared:192.168.0.2|puerto 2 (ge2)');
  assert.ok(shared && shared.level === 'warning' && shared.area === 'switch-ports' && /una sola VLAN sin etiquetar/.test(shared.detail));
  const known = simulation.impacts.find((i) => i.id === 'switch-ports:known');
  assert.match(known.title, /3 de \d+ equipo/);
  const move = simulation.devices.moves.find((m) => m.deviceId === 3);
  assert.deepEqual([move.location.port, move.location.vlan, move.location.certainty], ['puerto 1 (ge1)', 1, 'probable']);
});

test('antigüedad (fase 15, 15.6.3): una ubicación histórica se muestra, pero la simulación y el plan no la usan', () => {
  const now = Date.parse('2026-12-21T11:00:01.000Z'); // 10 días después de la lectura
  const old = scenario({ now, staleDays: 7 });
  const pc = old.devices.find((d) => d.id === 3);
  assert.deepEqual([pc.snmp.locations[0].historical, pc.snmp.locations[0].observedAt], [true, reading.observedAt]);
  assert.ok(pc.snmp.vlans.every((v) => v.historical));
  const fdbLinks = old.snmp.links.filter((l) => l.source === 'fdb');
  assert.ok(fdbLinks.length && fdbLinks.every((l) => l.historical && /10 día\(s\), más que el umbral de 7: la ubicación es histórica/.test(l.basis)));
  assert.deepEqual([old.snmp.staleDays, old.snmp.queried[0].fdbAge.ageDays, old.snmp.queried[0].fdbAge.historical], [7, 10, true]);
  assert.ok(old.snmp.notes.some((n) => /históricas y el plan no las usa/.test(n)));
  assert.equal(old.simulation.impacts.find((i) => i.id === 'switch-ports:known'), undefined);
  assert.equal(old.simulation.impacts.filter((i) => i.id.startsWith('switch-ports:shared')).length, 0);
  assert.match(old.simulation.impacts.find((i) => i.id === 'switch-ports:historical').title, /tienen solo una ubicación histórica/);
  assert.equal(old.simulation.devices.moves.find((m) => m.deviceId === 3).location, null);
  assert.ok(old.plan.limitations.some((t) => /más de 7 día\(s\) es histórica y no se usa/.test(t)));

  // Con un umbral mayor, o sin fecha actual, la misma lectura es vigente.
  const kept = scenario({ now, staleDays: 30 });
  assert.equal(kept.devices.find((d) => d.id === 3).snmp.locations[0].historical, false);
  assert.ok(kept.simulation.impacts.find((i) => i.id === 'switch-ports:known'));
  assert.equal(kept.simulation.impacts.find((i) => i.id === 'switch-ports:historical'), undefined);
  assert.equal(scenario().devices.find((d) => d.id === 3).snmp.locations[0].historical, false);
});

test('plan: puertos a cambiar con la VLAN de hoy y la nueva, conflicto, troncal y VLAN observadas', () => {
  const { plan } = scenario();
  const a = plan.affected.find((x) => x.id === 3);
  assert.deepEqual([a.switchPort.switchName, a.switchPort.port, a.switchPort.currentVlan], ['sw-core', 'puerto 1 (ge1)', 1]);
  const ports = plan.changes.switches.ports;
  const p1 = ports.find((x) => x.port === 'puerto 1 (ge1)');
  assert.deepEqual([p1.currentVlan, p1.newVlan, p1.segment, p1.conflict, p1.certainty], [1, 40, 'Usuarios', false, 'probable']);
  const p2 = ports.find((x) => x.port === 'puerto 2 (ge2)');
  assert.ok(p2.conflict && p2.newVlan === null && p2.shared && p2.devices.length === 2);
  assert.ok(plan.changes.switches.items.some((t) => /Troncal observado \(LLDP\): sw-core, puerto 4 \(ge4\) ↔ router, lan1/.test(t)));
  assert.ok(plan.changes.switches.items.some((t) => /puerto 2 \(ge2\): tiene equipos que van a/.test(t)));
  assert.deepEqual(plan.current.observed.vlans.map((v) => [v.id, v.devices]), [[1, 4]]);
  assert.equal(plan.current.observed.switches[0].type, 'switch');
  assert.ok(plan.steps.some((s) => s.items.some((t) => /sw-core, puerto 1 \(ge1\)/.test(t))), 'la migración nombra el puerto');
  assert.ok(plan.rollback.some((r) => /Puertos a cambiar/.test(r.detail)));
  assert.ok(plan.limitations.some((t) => /última lectura SNMP/.test(t)));

  const md = blocksToMarkdown(documentBlocks(plan));
  assert.match(md, /Puertos a cambiar/);
  assert.match(md, /Leído por SNMP/);
  assert.match(md, /Switch y puerto \(SNMP\)/);
  for (const re of [/switchport/i, /\bconf(igure)? t(erminal)?\b/i, /\bset interfaces\b/i, /\bvlan database\b/i]) assert.doesNotMatch(md, re);
});

test('sin SNMP el plan queda como en 1.2.0', () => {
  const { plan, simulation } = scenario({ withSnmp: false });
  assert.deepEqual(plan.changes.switches.ports, []);
  assert.deepEqual(plan.changes.switches.trunks, []);
  assert.equal(plan.current.observed, null);
  assert.equal(simulation.impacts.some((i) => i.area === 'switch-ports'), false);
  assert.ok(plan.affected.every((a) => a.switchPort === null));
  const md = blocksToMarkdown(documentBlocks(plan));
  assert.doesNotMatch(md, /Puertos a cambiar|Leído por SNMP|Switch y puerto/);
});

test('arquitectura: incluye lo leído por SNMP', () => {
  const { segmentation, devices, snmp } = scenario();
  const doc = buildArchitecture({ network, segmentation, devices, generatedAt: '2026-12-11T12:00:00.000Z', appVersion: '1.3.0', snmp });
  assert.equal(doc.current.observed.switches[0].deviceName, 'sw-core');
  assert.ok(doc.limitations.some((t) => /SNMP/.test(t)));
});

test('copia de la red actual: VLAN observada (única) y uso del segmento', () => {
  const { devices, snmp } = scenario();
  const stored = [{ id: 1, cidr: '192.168.0.0/24', origin: 'observed', name: null, vlanId: null, vlanOrigin: null, profileKey: 'users', notes: null, gateway: null }];
  const doc = documentFromCurrent(analyzeSegmentation({ devices, runs: [run], stored, snmp }));
  assert.deepEqual([doc.segments[0].vlanId, doc.segments[0].profileKey], [1, 'users']);
  assert.match(doc.segments[0].description, /observada por SNMP \(relación inferida\)/);
  // Con la VLAN indicada por el usuario, se usa esa.
  const withVlan = documentFromCurrent(analyzeSegmentation({ devices, runs: [run], stored: [{ ...stored[0], vlanId: 40, vlanOrigin: 'user' }], snmp }));
  assert.equal(withVlan.segments[0].vlanId, 40);
});

test('tablas exportables: VLAN observadas y enlaces físicos, con su esquema IPC', () => {
  const { segmentation, snmp } = scenario();
  assert.ok(TABLE_KINDS.includes('snmp-vlans') && TABLE_KINDS.includes('snmp-links'));
  const meta = { appVersion: '1.3.0', exportedAt: '2026-12-11T12:00:00.000Z', network: { name: 'Oficina' }, anonymized: false };
  const vlans = JSON.parse(exportTable('snmp-vlans', segmentation.observedVlans, { format: 'json', meta }));
  assert.equal(vlans.rows[0].VLAN, 1);
  assert.match(vlans.rows[0]['Switches y puertos'], /sw-core: sin etiqueta puerto 1/);
  assert.match(vlans.rows[0]['Subred (inferida)'], /192\.168\.0\.0\/24 \(4\)/);
  const csv = exportTable('snmp-links', snmp.links, { format: 'csv', meta });
  assert.match(csv.split('\n')[0], /Desde.*Puerto.*Hasta.*Certeza.*Origen.*Fundamento/);
  assert.match(csv, /LLDP/);
  assert.match(csv, /Tabla de reenvío/);
  for (const kind of ['snmp-vlans', 'snmp-links']) assert.doesNotThrow(() => SCHEMAS.exportTable({ networkId: 1, kind, proposalId: null, version: null, format: 'csv', anonymize: false }));
});
