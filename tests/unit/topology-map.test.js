/**
 * Fase 12, bloque 4: modelo, disposición y SVG del mapa de topología; exportación desde el
 * servicio (con dobles para el diálogo, el PNG y la escritura); esquemas IPC.
 *
 * Los datos de entrada salen del mismo escenario que tests/unit/topology-discovery.test.js
 * (muestra real de vecinos de 192.168.0.0/24 y dobles declarados para ping y TCP).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTopologyModel, layoutTopology, renderTopologySvg, LAYOUT } from '../../src/services/topology/map.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createTopologyService } from '../../src/main/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const RUN = {
  startedAt: '2026-12-10T12:00:00.000Z',
  scope: [
    { text: '192.168.0.0/24', kind: 'cidr', connected: true },
    { text: '10.50.0.0/28', kind: 'cidr', connected: false },
  ],
  details: {
    subnets: [
      { interfaceName: 'Wi-Fi', ipv4: ['192.168.0.6/24'], gateways: ['192.168.0.1'] },
      { interfaceName: 'vEthernet (Default Switch)', ipv4: ['172.30.192.1/20'], gateways: [] },
    ],
  },
};
let nextId = 1;
const dev = (ip, o = {}) => ({ id: nextId++, ip, mac: null, macRandom: false, hostname: null, userName: null, userType: null, inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', inferredOs: null, inferredOsCertainty: null, openPorts: [], evidence: [], lastSeenAt: RUN.startedAt, ...o });
const DEVICES = [
  dev('192.168.0.1', { mac: '00:00:5E:00:53:03', inferredType: 'router', inferredTypeCertainty: 'confirmed', evidence: [{ kind: 'default-gateway' }] }),
  dev('192.168.0.6', { mac: '02:00:5E:00:00:01', inferredType: 'workstation', inferredTypeCertainty: 'probable', evidence: [{ kind: 'self' }] }),
  dev('192.168.0.12', { hostname: 'pc-oficina.lan', inferredOs: 'Windows', inferredOsCertainty: 'probable', openPorts: [445, 3389] }),
  dev('192.168.0.30', { inferredType: 'printer', inferredTypeCertainty: 'probable', openPorts: [631, 9100] }),
  dev('10.50.0.5', { openPorts: [22] }),
  dev('fd00::5'),
];

test('modelo: segmentos observados, grupo enrutado, sin subred conocida y enlaces con fundamento', () => {
  const m = buildTopologyModel({ devices: DEVICES, runs: [RUN] });
  assert.deepEqual(
    m.containers.map((c) => [c.id, c.kind, c.deviceIds.length]),
    [
      ['s:192.168.0.0/24', 'segment', 3],
      ['g:10.50.0.0/28', 'scope-group', 1],
      ['g:unknown', 'unknown-group', 1],
    ],
    'la subred de Hyper-V no se relevó ni tiene equipos: no aparece',
  );
  assert.equal(m.hasInternet, true);
  const gw = m.nodes.find((n) => n.ip === '192.168.0.1');
  assert.equal(gw.kind, 'gateway');
  assert.ok(m.nodes.find((n) => n.ip === '192.168.0.6').isSelf);
  const kinds = (from, to) => m.links.filter((l) => l.from === from && l.to === to).map((l) => l.kind);
  assert.deepEqual(kinds('internet', gw.id), ['inferred']);
  assert.deepEqual(kinds(gw.id, 's:192.168.0.0/24'), ['logical']);
  assert.deepEqual(kinds(gw.id, 'g:10.50.0.0/28'), ['inferred']);
  assert.deepEqual(kinds('g:10.50.0.0/28', m.nodes.find((n) => n.ip === '10.50.0.5').id), ['unknown']);
  assert.ok(m.links.every((l) => l.basis.length > 10), 'cada enlace explica en qué se basa');
  assert.ok(!m.links.some((l) => l.kind === 'physical'), 'sin enlaces físicos en 1.2.0');
  assert.match(m.containers[0].note, /No se sabe si es una VLAN/);
  assert.deepEqual(m.counts, { devices: 6, shown: 6 });
  assert.deepEqual(m.allTypes, ['printer', 'unknown', 'workstation']);
});

test('modelo: gateway de la tabla de rutas que no está en el inventario', () => {
  const m = buildTopologyModel({ devices: [dev('192.168.0.12')], runs: [RUN] });
  const gw = m.nodes.find((n) => n.kind === 'gateway');
  assert.deepEqual([gw.id, gw.typeOrigin, gw.deviceId], ['r:192.168.0.1', 'route', null]);
  assert.equal(m.counts.devices, 1, 'no se cuenta como equipo del inventario');
});

test('modelo: filtros (null = todos, [] = ninguno; los gateways se muestran siempre)', () => {
  const printers = buildTopologyModel({ devices: DEVICES, runs: [RUN] }, { types: ['printer'], segments: null });
  assert.deepEqual(printers.nodes.map((n) => n.ip).sort(), ['192.168.0.1', '192.168.0.30']);
  assert.deepEqual(printers.containers.map((c) => c.id), ['s:192.168.0.0/24'], 'los grupos sin equipos visibles se ocultan');
  assert.deepEqual(printers.allTypes, ['printer', 'unknown', 'workstation'], 'la lista de tipos no depende del filtro');
  const none = buildTopologyModel({ devices: DEVICES, runs: [RUN] }, { types: [], segments: null });
  assert.deepEqual(none.nodes.map((n) => n.kind), ['gateway']);
  const routed = buildTopologyModel({ devices: DEVICES, runs: [RUN] }, { types: null, segments: ['g:10.50.0.0/28'] });
  assert.deepEqual(routed.nodes.map((n) => n.ip), ['10.50.0.5']);
  assert.equal(routed.hasInternet, false);
  assert.equal(routed.counts.shown, 1);
});

test('modelo: el tipo cargado por el usuario prevalece sobre el inferido', () => {
  const m = buildTopologyModel({ devices: [dev('192.168.0.40', { userType: 'server', inferredType: 'printer', inferredTypeCertainty: 'possible' })], runs: [RUN] });
  const n = m.nodes.find((x) => x.ip === '192.168.0.40');
  assert.deepEqual([n.type, n.typeOrigin, n.typeCertainty], ['server', 'user', null]);
});

test('disposición: determinista, por capas y sin superposiciones', () => {
  const m = buildTopologyModel({ devices: DEVICES, runs: [RUN] });
  const a = layoutTopology(m);
  const b = layoutTopology(buildTopologyModel({ devices: DEVICES, runs: [RUN] }));
  assert.deepEqual([...a.positions], [...b.positions]);
  const P = a.positions;
  assert.ok(P.get('internet').y < P.get('d:1').y && P.get('d:1').y < P.get('s:192.168.0.0/24').y, 'Internet → gateway → segmento');
  const boxes = m.nodes.filter((n) => n.kind === 'device').map((n) => P.get(n.id));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [p, q] = [boxes[i], boxes[j]];
      assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, `equipos ${i} y ${j} se superponen`);
    }
  }
  for (const c of m.containers) {
    const box = P.get(c.id);
    for (const id of c.deviceIds) {
      const p = P.get(id);
      assert.ok(p.x >= box.x && p.x + p.w <= box.x + box.w && p.y + p.h <= box.y + box.h, `${id} dentro de ${c.id}`);
    }
  }
  assert.ok(a.width > 0 && a.height > LAYOUT.segmentY);
  // Muchos equipos: filas de hasta LAYOUT.maxCols.
  const many = buildTopologyModel({ devices: Array.from({ length: 10 }, (_, i) => dev(`192.168.0.${100 + i}`)), runs: [RUN] });
  const lm = layoutTopology(many);
  const rows = new Set(many.containers[0].deviceIds.map((id) => lm.positions.get(id).y));
  assert.equal(rows.size, Math.ceil(10 / LAYOUT.maxCols));
});

test('SVG: texto escapado, sin scripts ni estilos en línea, accesible y con la leyenda', () => {
  const hostile = dev('192.168.0.66', { hostname: '<script>alert(1)</script>"&\'.lan' });
  const m = buildTopologyModel({ devices: [...DEVICES, hostile], runs: [RUN] });
  const svg = renderTopologySvg(m, layoutTopology(m), { title: 'Red <de> prueba', generatedAt: RUN.startedAt });
  assert.ok(!/<script/i.test(svg));
  assert.match(svg, /&lt;script&gt;alert\(1\)/);
  assert.ok(!/\sstyle=/.test(svg), 'la CSP de la interfaz bloquea los estilos en línea');
  assert.ok(!/\son[a-z]+=/i.test(svg), 'sin manejadores de eventos');
  assert.match(svg, /<title id="topo-svg-title">Red &lt;de&gt; prueba<\/title>/);
  assert.equal((svg.match(/data-node-id=/g) ?? []).length, m.nodes.length + m.containers.length + 1);
  assert.match(svg, /Lógico confirmado/);
  assert.match(svg, /Inferido/);
  assert.match(svg, /stroke-dasharray="6 4"/, 'los enlaces inferidos son discontinuos');
  assert.match(svg, /No hay enlaces físicos/);
});

function service({ saveTo = 'C:\\Usuarios\\x\\mapa.svg' } = {}) {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const written = [];
  const svc = createTopologyService({
    exec: {},
    jobs: {},
    repo,
    networkInfo: { getSnapshot: async () => ({ adapters: [] }) },
    broadcast: () => {},
    now: () => new Date('2026-12-10T12:00:00.000Z'),
    chooseSavePath: async ({ defaultName }) => (saveTo ? saveTo.replace(/mapa\.svg$/, defaultName) : null),
    renderPng: async (svg, size) => Buffer.from(`PNG ${size.width}x${size.height}`),
    writeFile: async (file, data) => written.push({ file, data }),
  });
  const net = repo.createNetwork({ name: 'Oficina / Central', client: 'Cliente A' });
  repo.saveRun(
    { networkId: net.id, startedAt: RUN.startedAt, durationMs: 1, status: 'completed', scope: RUN.scope, addressCount: 268, methods: ['passive'], authorizedBy: 'x', details: RUN.details },
    { devices: [{ ip: '192.168.0.12', mac: '00:00:5E:00:53:01', macRandom: false, hostname: null, type: 'unknown', typeCertainty: 'unverifiable', os: null, osCertainty: null, evidence: [] }] },
  );
  return { svc, repo, net, written };
}

test('servicio: mapa y exportación SVG/PNG, con registro de actividad', async () => {
  const { svc, repo, net, written } = service();
  const map = svc.getMap({ networkId: net.id, filter: { types: null, segments: null } });
  assert.match(map.svg, /Topología lógica: Oficina \/ Central \(Cliente A\)/);
  assert.ok(map.width > 0 && map.height > 0);
  assert.equal(map.model.counts.devices, 1);

  const s = await svc.exportMap({ networkId: net.id, filter: { types: null, segments: null }, format: 'svg' });
  assert.deepEqual(s, { saved: true, fileName: 'v-raptor-topologia-Oficina-Central-2026-12-10.svg' });
  assert.ok(written[0].data.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg'));
  const p = await svc.exportMap({ networkId: net.id, filter: { types: null, segments: null }, format: 'png' });
  assert.equal(p.saved, true);
  assert.equal(written[1].data.toString(), `PNG ${map.width}x${map.height}`);
  const exports = repo.listActivity(net.id).filter((a) => a.action === 'export');
  assert.deepEqual(exports.map((a) => a.detail.format), ['png', 'svg']);
  assert.throws(() => svc.getMap({ networkId: 999, filter: { types: null, segments: null } }), /no existe/);
});

test('servicio: cancelar el diálogo no escribe ni registra nada', async () => {
  const { svc, repo, net, written } = service({ saveTo: null });
  assert.deepEqual(await svc.exportMap({ networkId: net.id, filter: { types: null, segments: null }, format: 'svg' }), { saved: false });
  assert.equal(written.length, 0);
  assert.equal(repo.listActivity(net.id).filter((a) => a.action === 'export').length, 0);
});

test('IPC: filtros y formato del mapa con esquema cerrado', () => {
  const ok = { networkId: 1, filter: { types: ['printer', 'unknown'], segments: ['s:192.168.0.0/24', 'g:10.50.0.0/28', 'g:unknown', 'g:10.0.0.1-10.0.0.9'] } };
  assert.doesNotThrow(() => SCHEMAS.getMap(ok));
  assert.doesNotThrow(() => SCHEMAS.getMap({ networkId: 1, filter: { types: [], segments: null } }));
  assert.doesNotThrow(() => SCHEMAS.exportMap({ ...ok, format: 'png' }));
  const bad = [
    { ...ok, filter: { types: ['tostadora'], segments: null } },
    { ...ok, filter: { types: null, segments: ['x:1'] } },
    { ...ok, filter: { types: null, segments: ['s:<img>'] } },
    { ...ok, filter: { types: null } },
    { networkId: 1, filter: ok.filter, format: 'pdf' },
    { networkId: 1, filter: ok.filter, format: 'svg', path: 'C:\\x.svg' },
  ];
  for (const b of bad) assert.throws(() => (b.format ? SCHEMAS.exportMap(b) : SCHEMAS.getMap(b)), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(b));
});

test('monitoreo (fase 13.3): filtro de desconocidos y marca de equipos nuevos', () => {
  const mon = (approved, isNew = false) => ({ monitor: { approved, isNew, changes: [] } });
  const devices = [
    dev('192.168.0.1', { mac: '00:00:5E:00:53:03', inferredType: 'router', inferredTypeCertainty: 'confirmed', evidence: [{ kind: 'default-gateway' }], ...mon(false) }),
    dev('192.168.0.50', mon(true)),
    dev('192.168.0.51', mon(false, true)),
    dev('192.168.0.52', mon(null)),
  ];
  const all = buildTopologyModel({ devices, runs: [RUN] });
  assert.equal(all.nodes.find((n) => n.ip === '192.168.0.51').isNew, true);
  const unknown = buildTopologyModel({ devices, runs: [RUN] }, { types: null, segments: null, unknownOnly: true });
  assert.deepEqual(unknown.nodes.map((n) => n.ip).sort(), ['192.168.0.1', '192.168.0.51', '192.168.0.52'], 'sin los aprobados; el gateway siempre');
  const svg = renderTopologySvg(all, layoutTopology(all), { title: 't', generatedAt: RUN.startedAt });
  assert.match(svg, /tm-new-device/);
  assert.match(svg, />NUEVO</);
  assert.match(svg, /nuevo en el último relevamiento/);
  assert.match(svg, /no está en la línea base/);
  assert.doesNotThrow(() => SCHEMAS.getMap({ networkId: 1, filter: { types: null, segments: null, unknownOnly: true } }));
  assert.throws(() => SCHEMAS.getMap({ networkId: 1, filter: { types: null, segments: null, unknownOnly: 'si' } }));
});

test('IPC (fase 13.3): comparación, línea base y avisos con esquema cerrado', () => {
  assert.doesNotThrow(() => SCHEMAS.compareRuns({ networkId: 1, beforeRunId: null, afterRunId: null }));
  assert.doesNotThrow(() => SCHEMAS.compareRuns({ networkId: 1, beforeRunId: 2, afterRunId: 3 }));
  assert.throws(() => SCHEMAS.compareRuns({ networkId: 1, beforeRunId: 0, afterRunId: 3 }));
  assert.doesNotThrow(() => SCHEMAS.approveBaseline({ networkId: 1, deviceIds: [1, 2], runId: null, all: false, note: null }));
  assert.doesNotThrow(() => SCHEMAS.approveBaseline({ networkId: 1, deviceIds: null, runId: 4, all: false, note: 'ok' }));
  for (const bad of [
    { networkId: 1, deviceIds: [], runId: null, all: false, note: null },
    { networkId: 1, deviceIds: null, runId: null, all: 'si', note: null },
    { networkId: 1, deviceIds: null, runId: null, all: true, note: null, extra: 1 },
  ]) assert.throws(() => SCHEMAS.approveBaseline(bad), undefined, JSON.stringify(bad));
  assert.doesNotThrow(() => SCHEMAS.removeBaseline({ networkId: 1, identities: ['mac:AA:BB:CC:DD:EE:FF', 'ip:192.168.0.5', 'ip:fd00::5'] }));
  for (const identities of [[], ['192.168.0.5'], ['mac:<script>'], ['ip:1.2.3.4; rm']]) assert.throws(() => SCHEMAS.removeBaseline({ networkId: 1, identities }), undefined, JSON.stringify(identities));
  assert.doesNotThrow(() => SCHEMAS.listEvents({ networkId: 1, status: null }));
  assert.throws(() => SCHEMAS.listEvents({ networkId: 1, status: 'borrado' }));
  assert.doesNotThrow(() => SCHEMAS.setEventStatus({ eventId: 1, status: 'expected', note: 'ok' }));
  assert.throws(() => SCHEMAS.setEventStatus({ eventId: 1, status: 'open', note: null }));
  // Discrepancias (fase 15, 15.6): huella con tipo y texto imprimible, y los cuatro estados.
  const fp = 'link-speed-mismatch:10.0.0.2:1|10.0.0.3:1';
  assert.doesNotThrow(() => SCHEMAS.setDiscrepancyStatus({ networkId: 1, fingerprint: fp, status: 'false-positive', note: null }));
  for (const bad of [
    { networkId: 1, fingerprint: fp, status: 'resolved', note: null },
    { networkId: 1, fingerprint: 'sin-tipo', status: 'reviewed', note: null },
    { networkId: 1, fingerprint: 'tipo:con espacio', status: 'reviewed', note: null },
    { networkId: 1, fingerprint: `tipo:${'x'.repeat(300)}`, status: 'reviewed', note: null },
  ]) assert.throws(() => SCHEMAS.setDiscrepancyStatus(bad), undefined, JSON.stringify(bad));
});

// Fase 15, bloque 15.6.2: el mapa con la correlación (muestra sintética, no capturada de un equipo real).
const SW1 = dev('192.168.0.2', { inferredType: 'network', snmp: { vlans: [{ vlan: 1 }, { vlan: 20 }] } });
const SW2 = dev('192.168.0.3', { inferredType: 'network', snmp: { vlans: [{ vlan: 1 }] } });
const AP = dev('192.168.0.4', { inferredType: 'network', snmp: { vlans: [{ vlan: 30 }] } });
const INTEL_DEVICES = [SW1, SW2, AP];
const end = (d, port) => ({ deviceId: d.id, ip: d.ip, port, ifIndex: 1 });
const SNMP = {
  available: true,
  unsurveyed: [],
  notInInventory: [],
  links: [
    { from: end(SW1, 'ge-0/0/1'), to: end(SW2, 'Gi0/1'), kind: 'physical', certainty: 'confirmed', source: 'lldp', basis: 'LLDP' },
    { from: end(SW2, 'Gi0/2'), to: end(AP, null), kind: 'physical', certainty: 'probable', source: 'fdb', basis: 'FDB' },
  ],
};
const disc = (status) => ({ fingerprint: `link-speed-mismatch:${SW1.ip}:1|${SW2.ip}:1`, kind: 'link-speed-mismatch', devices: [SW1.ip, SW2.ip], title: 'Velocidad distinta', a: { source: 'snmp', value: 1000 }, b: { source: 'snmp', value: 100 }, observedAt: RUN.startedAt, status, note: null, statusUpdatedAt: null });
const intelWith = (status) => ({
  devices: [{ ip: SW1.ip, deviceId: SW1.id, vendor: 'Juniper', model: 'EX2300', firmware: '21.4', os: 'Junos', functions: ['switch'], adapter: { id: 'juniper', name: 'Juniper' }, identity: { model: { certainty: 'confirmed' } } }],
  links: [{ key: 'k1', a: end(SW1, 'ge-0/0/1'), b: end(SW2, 'Gi0/1'), type: 'trunk', evidenceClass: 'corroborated', certainty: 'confirmed', trunk: { allowedVlans: [1, 20], nativeVlans: [1], bothEnds: true }, evidence: [{ source: 'lldp', method: 'snmp', origin: SW1.ip, runId: 1, observedAt: RUN.startedAt, detail: 'x' }], discrepancies: [disc(status).fingerprint] }],
  unknownPorts: [{ ip: SW2.ip }],
  logical: { gateways: [{ deviceId: SW1.id, ip: '192.168.20.1', prefix: 24, interface: 'irb.20', vlan: 20, vlanCertainty: 'confirmed' }], routed: [] },
  discrepancies: [disc(status)],
});
const intelModel = (status, filter = {}) => buildTopologyModel({ devices: INTEL_DEVICES, runs: [RUN], snmp: SNMP, intel: intelWith(status) }, filter);

test('mapa (15.6.2): clase de evidencia, troncal y discrepancias en los enlaces', () => {
  const m = intelModel('open');
  const lldp = m.links.find((l) => l.source === 'lldp');
  const fdb = m.links.find((l) => l.source === 'fdb');
  assert.equal(lldp.id, 'l:1');
  assert.equal(lldp.evidenceClass, 'corroborated');
  assert.equal(lldp.linkType, 'trunk');
  assert.deepEqual(lldp.trunk.allowedVlans, [1, 20]);
  assert.equal(lldp.discrepancies.length, 1);
  assert.equal(lldp.discrepancies[0].status, 'open');
  // La tabla de reenvío sola es indirecta: inferido, sin datos de la correlación.
  assert.equal(fdb.evidenceClass, 'inferred');
  assert.equal(fdb.trunk, null);
  assert.deepEqual(m.intel, { discrepancies: 1, unknownPorts: 1 });
  assert.deepEqual(m.allObservedVlans, [1, 20, 30]);
  const sw1 = m.nodes.find((n) => n.deviceId === SW1.id);
  assert.equal(sw1.intel.vendor, 'Juniper');
  assert.equal(sw1.intel.gateways[0].vlan, 20);
  assert.deepEqual(sw1.observedVlans, [1, 20]);
  assert.equal(m.nodes.find((n) => n.deviceId === AP.id).intel, null);

  const svg = renderTopologySvg(m, layoutTopology(m), { title: 'x' });
  assert.match(svg, /data-link-id="l:1"/);
  assert.match(svg, /tm-corroborated/);
  assert.match(svg, /tm-mark-discrepancy/);
  assert.doesNotMatch(svg, /style=|<script/i);

  // Una discrepancia dada por esperada o falsa no se marca ni se cuenta.
  for (const s of ['expected', 'false-positive']) {
    const q = intelModel(s);
    assert.equal(q.intel.discrepancies, 0);
    assert.doesNotMatch(renderTopologySvg(q, layoutTopology(q), { title: 'x' }), /<g[^>]*tm-discrepancy/);
  }
  // Sin correlación (sin SNMP): enlaces LLDP confirmados y nada más.
  const plain = buildTopologyModel({ devices: INTEL_DEVICES, runs: [RUN], snmp: SNMP });
  assert.equal(plain.links.find((l) => l.source === 'lldp').evidenceClass, 'confirmed');
  assert.equal(plain.intel, null);
});

test('mapa (15.6.2): capas física y lógica, y VLAN observada con atenuación', () => {
  const phys = intelModel('open', { layer: 'physical' });
  assert.ok(phys.links.length > 0 && phys.links.every((l) => l.source));
  const logical = intelModel('open', { layer: 'logical' });
  assert.ok(logical.links.length > 0 && logical.links.every((l) => !l.source));
  assert.equal(logical.snmp.links, 0);
  assert.equal(intelModel('open', { layer: 'otra' }).layer, null);

  const v20 = intelModel('open', { observedVlan: 20 });
  assert.equal(v20.observedVlan, 20);
  assert.deepEqual(v20.links.filter((l) => l.source).map((l) => l.source), ['lldp']);
  assert.equal(v20.nodes.find((n) => n.deviceId === AP.id).dimmed, true);
  assert.equal(v20.nodes.find((n) => n.deviceId === SW2.id).dimmed, false);
  const svg = renderTopologySvg(v20, layoutTopology(v20), { title: 'x' });
  assert.match(svg, /tm-dim/);

  // VLAN 30: solo la vio el AP; el enlace FDB SW2-AP la lleva por su extremo.
  const v30 = intelModel('open', { observedVlan: 30 });
  assert.deepEqual(v30.links.filter((l) => l.source).map((l) => l.source), ['fdb']);
  assert.equal(v30.nodes.find((n) => n.deviceId === SW1.id).dimmed, true);
});

test('IPC (15.6.2): capa y VLAN observada en el filtro del mapa', () => {
  const base = { types: null, segments: null };
  assert.doesNotThrow(() => SCHEMAS.getMap({ networkId: 1, filter: { ...base, layer: 'physical', observedVlan: 20 } }));
  assert.doesNotThrow(() => SCHEMAS.getMap({ networkId: 1, filter: { ...base, layer: null, observedVlan: null } }));
  for (const f of [{ layer: 'fisica' }, { observedVlan: 0 }, { observedVlan: 4095 }, { observedVlan: '20' }, { observedVlan: 1.5 }]) {
    assert.throws(() => SCHEMAS.getMap({ networkId: 1, filter: { ...base, ...f } }), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(f));
  }
});

test('mapa (15.9.3.2): un enlace que solo informa un vecino leído por API se dibuja; uno que ya dibuja SNMP no se repite', () => {
  const FW = dev('192.168.0.1', { inferredType: 'firewall' });
  const devices = [...INTEL_DEVICES, FW];
  const viaApi = { source: 'lldp', method: 'API (vecinos LLDP)', origin: FW.ip, runId: 9, observedAt: RUN.startedAt, detail: 'fgt informa en internal al vecino sw1.' };
  const base = intelWith('open');
  const intel = {
    ...base,
    links: [
      ...base.links,
      { key: 'k2', a: { deviceId: FW.id, ip: FW.ip, port: 'internal', ifIndex: null }, b: end(SW1, 'ge-0/0/9'), type: 'firewall', evidenceClass: 'confirmed', trunk: null, evidence: [viaApi], discrepancies: [] },
      // El mismo par que ya dibuja SNMP, informado también por la API: no se repite.
      { key: 'k3', a: end(SW1, 'ge-0/0/1'), b: end(SW2, 'Gi0/1'), type: 'trunk', evidenceClass: 'confirmed', trunk: null, evidence: [viaApi], discrepancies: [] },
    ],
  };
  const m = buildTopologyModel({ devices, runs: [RUN], snmp: SNMP, intel });
  const api = m.links.filter((l) => l.source && l.evidence.some((e) => e.method === 'API (vecinos LLDP)'));
  const fwLink = m.links.find((l) => l.source && [l.from, l.to].includes(`d:${FW.id}`));
  assert.ok(fwLink, 'el enlace del firewall leído por API está en el mapa');
  assert.deepEqual([fwLink.kind, fwLink.certainty, fwLink.evidenceClass, fwLink.linkType], ['physical', 'confirmed', 'confirmed', 'firewall']);
  assert.deepEqual([fwLink.from === `d:${FW.id}` ? fwLink.fromPort : fwLink.toPort, fwLink.from === `d:${FW.id}` ? fwLink.toPort : fwLink.fromPort], ['internal', 'ge-0/0/9']);
  assert.match(fwLink.basis, /^Vecino LLDP leído por la API del equipo\. /);
  assert.equal(m.links.filter((l) => l.source === 'lldp').length, 2, 'el par SW1–SW2 sigue siendo un solo enlace');
  assert.ok(api.length >= 1);
  // En la capa lógica no hay enlaces físicos.
  assert.equal(buildTopologyModel({ devices, runs: [RUN], snmp: SNMP, intel }, { layer: 'logical' }).links.filter((l) => l.source).length, 0);
});
