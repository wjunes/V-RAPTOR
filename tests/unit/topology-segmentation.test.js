/**
 * Fase 12, bloque 5: segmentación de la red actual (§3.4).
 * Segmentos observados y declarados, detecciones con certeza, información que falta,
 * persistencia de los datos del usuario, filtro por VLAN del mapa y esquemas IPC.
 *
 * Los escenarios son datos de prueba declarados aquí (no salen de una red real).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSegmentation, deriveSegments, validateSegmentInput } from '../../src/services/topology/segmentation.js';
import { buildTopologyModel, layoutTopology, renderTopologySvg, LAYOUT } from '../../src/services/topology/map.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createTopologyService } from '../../src/main/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const run = (id, o = {}) => ({
  id,
  startedAt: `2026-12-${String(id).padStart(2, '0')}T12:00:00.000Z`,
  status: 'completed',
  methods: ['passive', 'icmp', 'tcp'],
  scope: [{ text: '192.168.0.0/24', connected: true }],
  details: { subnets: [{ interfaceName: 'Wi-Fi', ipv4: ['192.168.0.6/24'], gateways: ['192.168.0.1'] }] },
  ...o,
});
let nextId = 1;
const dev = (ip, o = {}) => ({ id: nextId++, ip, mac: null, macRandom: false, hostname: null, userName: null, userType: null, userCriticality: null, inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', evidence: [], ...o });

test('validación de un segmento del usuario', () => {
  assert.deepEqual(validateSegmentInput({ cidr: '10.0.20.0/24' }), { ok: true, cidr: '10.0.20.0/24', family: 4 });
  assert.deepEqual(validateSegmentInput({ cidr: 'fd00:1::/64' }), { ok: true, cidr: 'fd00:1::/64', family: 6 });
  assert.match(validateSegmentInput({ cidr: '10.0.20.5/24' }).error, /bits de host: la red es 10\.0\.20\.0\/24/);
  assert.match(validateSegmentInput({ cidr: '10.0.20.0' }).error, /notación CIDR/);
  assert.match(validateSegmentInput({ cidr: '10.0.0.0/7' }).error, /entre \/8 y \/30/);
  assert.match(validateSegmentInput({ cidr: '10.0.0.0/31' }).error, /entre \/8 y \/30/);
  assert.match(validateSegmentInput({ cidr: 'fd00::/96' }).error, /entre \/16 y \/64/);
  assert.equal(validateSegmentInput({ cidr: '10.0.20.0/24', gateway: '10.0.20.1' }).ok, true);
  assert.match(validateSegmentInput({ cidr: '10.0.20.0/24', gateway: '10.0.21.1' }).error, /no está dentro/);
  assert.match(validateSegmentInput({ cidr: '10.0.20.0/24', gateway: '10.0.20.0' }).error, /dirección de red/);
  assert.match(validateSegmentInput({ cidr: '10.0.20.0/24', gateway: '10.0.20.255' }).error, /broadcast/);
  assert.match(validateSegmentInput({ cidr: '10.0.20.0/24', gateway: 'fd00::1' }).error, /misma familia/);
  assert.match(validateSegmentInput({ cidr: '192.168.0.0/24', gateway: '192.168.0.1', observed: true }).error, /tabla de rutas/);
});

test('segmentos: observados, anotados y declarados; cada equipo en el más específico', () => {
  const devices = [dev('192.168.0.12'), dev('10.50.0.5'), dev('10.60.0.5'), dev('fd00::5')];
  const runs = [run(2, { scope: [{ text: '192.168.0.0/24', connected: true }, { text: '10.50.0.0/24', connected: false }, { text: '10.60.0.0/28', connected: false }] })];
  const stored = [
    { id: 1, cidr: '192.168.0.0/24', origin: 'observed', name: 'Oficina', vlanId: 10, vlanOrigin: 'user', notes: null, gateway: null },
    { id: 2, cidr: '10.50.0.0/24', origin: 'user', name: 'Servidores', vlanId: 20, vlanOrigin: 'user', notes: null, gateway: '10.50.0.1' },
    { id: 3, cidr: '172.16.0.0/24', origin: 'observed', name: 'huérfana', vlanId: null, vlanOrigin: null, notes: null, gateway: null },
  ];
  const d = deriveSegments({ devices, runs, stored });
  assert.deepEqual([...d.segments.keys()], ['s:192.168.0.0/24', 's:10.50.0.0/24'], 'una anotación de un observado que ya no aparece no crea un segmento');
  const office = d.segments.get('s:192.168.0.0/24');
  assert.deepEqual([office.observed, office.declared, office.name, office.vlanId, office.userGateway], [true, false, 'Oficina', 10, null]);
  const servers = d.segments.get('s:10.50.0.0/24');
  assert.deepEqual([servers.observed, servers.declared, servers.userGateway], [false, true, '10.50.0.1']);
  assert.equal(d.assignment.get(devices[0].id), 's:192.168.0.0/24');
  assert.equal(d.assignment.get(devices[1].id), 's:10.50.0.0/24', 'el segmento declarado reemplaza al grupo del alcance');
  assert.equal(d.assignment.get(devices[2].id), 'g:10.60.0.0/28');
  assert.equal(d.assignment.get(devices[3].id), 'g:unknown');
  assert.ok(servers.scannedBy.length === 1, 'el alcance de la corrida cubrió el segmento declarado');
});

test('segmentos: los adaptadores virtuales internos de este equipo no son segmentos de la red (salvo con gateway o si el relevamiento salió por ellos)', () => {
  const subnets = [
    { interfaceName: 'Wi-Fi', type: 'wifi', ipv4: ['192.168.0.10/24'], gateways: ['192.168.0.1'] },
    { interfaceName: 'vEthernet (Default Switch)', type: 'virtual', ipv4: ['192.168.96.1/20'], gateways: [] },
    { interfaceName: 'vEthernet (WSL)', type: 'virtual', ipv4: ['172.29.128.1/20'], gateways: [] },
    { interfaceName: 'VPN', type: 'virtual', ipv4: ['10.8.0.2/24'], gateways: ['10.8.0.1'] },
  ];
  const cidrs = (r) => [...deriveSegments({ devices: [], runs: [r], stored: [] }).segments.values()].map((x) => x.cidr).sort();
  assert.deepEqual(cidrs(run(1, { interfaceName: 'Wi-Fi', details: { subnets } })), ['10.8.0.0/24', '192.168.0.0/24']);
  // Relevamiento del switch virtual: entonces sí es el segmento relevado.
  assert.deepEqual(cidrs(run(1, { interfaceName: 'vEthernet (WSL)', details: { subnets } })), ['10.8.0.0/24', '172.29.128.0/20', '192.168.0.0/24']);
});

test('detecciones: solapamiento, IP con varias MAC y varios gateways', () => {
  const runs = [
    run(3, { details: { subnets: [{ interfaceName: 'Ethernet', ipv4: ['192.168.0.7/24'], gateways: ['192.168.0.1', '192.168.0.254'] }] } }),
    run(2, { details: { subnets: [{ interfaceName: 'Wi-Fi', ipv4: ['192.168.0.6/24'], gateways: ['192.168.0.1'] }] } }),
  ];
  const stored = [{ id: 1, cidr: '192.168.0.128/25', origin: 'user', name: null, vlanId: null, vlanOrigin: null, notes: null, gateway: null }];
  const ipMacs = [
    { runId: 2, startedAt: runs[1].startedAt, ip: '192.168.0.20', mac: '00:00:5E:00:53:01' },
    { runId: 3, startedAt: runs[0].startedAt, ip: '192.168.0.20', mac: '00:00:5E:00:53:02' },
    { runId: 3, startedAt: runs[0].startedAt, ip: '192.168.0.30', mac: '00:00:5E:00:53:03' },
    { runId: 3, startedAt: runs[0].startedAt, ip: '192.168.0.30', mac: '00:00:5E:00:53:04' },
    { runId: 3, startedAt: runs[0].startedAt, ip: '192.168.0.40', mac: '00:00:5E:00:53:05' },
  ];
  const a = analyzeSegmentation({ devices: [dev('192.168.0.20'), dev('192.168.0.30')], runs, stored, ipMacs });
  const byId = Object.fromEntries(a.issues.map((i) => [i.id, i]));

  const overlap = byId['overlap:192.168.0.0/24|192.168.0.128/25'];
  assert.equal(overlap.certainty, 'confirmed');
  assert.match(overlap.detail, /192\.168\.0\.0\/24 contiene a 192\.168\.0\.128\/25/);

  assert.equal(byId['ip-multiple-mac:192.168.0.30'].certainty, 'probable', 'dos MAC en la misma corrida');
  assert.equal(byId['ip-multiple-mac:192.168.0.20'].certainty, 'possible', 'MAC distinta en otra corrida (DHCP o reemplazo)');
  assert.equal(byId['ip-multiple-mac:192.168.0.20'].level, 'info');
  assert.ok(!byId['ip-multiple-mac:192.168.0.40'], 'una sola MAC: nada que señalar');

  const gws = byId['multiple-gateways:192.168.0.0/24'];
  assert.equal(gws.certainty, 'confirmed');
  assert.match(gws.evidence[0], /Ethernet: 192\.168\.0\.1, 192\.168\.0\.254/);

  // Cambio de gateway entre corridas, sin dos a la vez.
  const changed = analyzeSegmentation({
    devices: [],
    runs: [run(3, { details: { subnets: [{ interfaceName: 'Wi-Fi', ipv4: ['192.168.0.6/24'], gateways: ['192.168.0.254'] }] } }), run(2)],
  });
  const ch = changed.issues.find((i) => i.rule === 'multiple-gateways');
  assert.deepEqual([ch.certainty, ch.level], ['possible', 'info']);
  for (const i of a.issues) {
    assert.ok(i.title && i.detail && i.evidence.length && i.limitations, `${i.id}: título, detalle, evidencias y limitaciones`);
  }
});

test('detecciones: críticos en un segmento de uso general y otros routers', () => {
  const self = dev('192.168.0.6', { inferredType: 'workstation', evidence: [{ kind: 'self' }] });
  const gw = dev('192.168.0.1', { inferredType: 'router', inferredTypeCertainty: 'confirmed', userCriticality: 'critical' });
  const nas = dev('192.168.0.10', { userCriticality: 'critical', hostname: 'nas.lan' });
  const pc = dev('192.168.0.12', { inferredType: 'workstation', inferredTypeCertainty: 'probable' });
  const phone = dev('192.168.0.13', { macRandom: true, mac: '02:00:5E:00:00:09' });
  const ap = dev('192.168.0.2', { inferredType: 'router', inferredTypeCertainty: 'possible' });

  const a = analyzeSegmentation({ devices: [self, gw, nas, pc, phone, ap], runs: [run(2)] });
  const crit = a.issues.find((i) => i.rule === 'critical-in-general');
  assert.equal(crit.certainty, 'probable', 'criticidad indicada por el usuario');
  assert.ok(crit.evidence.some((e) => /nas\.lan.*según el usuario/.test(e)));
  assert.ok(crit.evidence.some((e) => /192\.168\.0\.12.*estación de trabajo/.test(e)));
  assert.ok(crit.evidence.some((e) => /192\.168\.0\.13.*MAC aleatoria/.test(e)));
  assert.ok(!crit.evidence.some((e) => /192\.168\.0\.6\b/.test(e)), 'este equipo no cuenta como de uso general');
  assert.ok(!crit.evidence.some((e) => /192\.168\.0\.1\b/.test(e)), 'el gateway no se señala por estar en su propio segmento');
  assert.match(crit.limitations, /aislar a los clientes/);

  const routers = a.issues.find((i) => i.id === 'multiple-gateways:routers:192.168.0.0/24');
  assert.equal(routers.certainty, 'possible');
  assert.match(routers.evidence[0], /192\.168\.0\.2.*certeza: possible/);

  // Servidor inferido: criticidad posible.
  const inferred = analyzeSegmentation({ devices: [dev('192.168.0.53', { inferredType: 'server', inferredTypeCertainty: 'possible' }), pc], runs: [run(2)] });
  assert.equal(inferred.issues.find((i) => i.rule === 'critical-in-general').certainty, 'possible');
  // Sin equipos de uso general: nada que señalar.
  const alone = analyzeSegmentation({ devices: [nas, self], runs: [run(2)] });
  assert.ok(!alone.issues.some((i) => i.rule === 'critical-in-general'));
});

test('información que falta y VLAN repetida', () => {
  const runs = [
    run(3, { status: 'cancelled', methods: ['passive'], scope: [{ text: '192.168.0.1-192.168.0.100', connected: true }, { text: '10.70.0.0/28', connected: false }] }),
  ];
  const stored = [
    { id: 1, cidr: '192.168.0.0/24', origin: 'observed', name: null, vlanId: 30, vlanOrigin: 'user', notes: null, gateway: null },
    { id: 2, cidr: '10.80.0.0/24', origin: 'user', name: 'Cámaras', vlanId: 30, vlanOrigin: 'user', notes: null, gateway: null },
  ];
  const a = analyzeSegmentation({ devices: [dev('10.70.0.3'), dev('fd00::9')], runs, stored });
  const gap = (id) => a.gaps.find((g) => g.id === id)?.text ?? '';
  assert.match(gap('partial-coverage:192.168.0.0/24'), /100 de 256 direcciones/);
  assert.match(gap('incomplete-runs:192.168.0.0/24'), /cancelled/);
  assert.match(gap('no-icmp:192.168.0.0/24'), /sin ping/);
  assert.match(gap('not-scanned:10.80.0.0/24'), /Declarado por el usuario y no relevado/);
  assert.match(gap('no-gateway:10.80.0.0/24'), /Sin gateway declarado/);
  assert.match(gap('unknown-subnet:10.70.0.0/28'), /1 equipo relevado a través del router/);
  assert.match(gap('unknown-subnet:unknown'), /1 equipo sin subred/);
  const vlan = a.issues.find((i) => i.rule === 'vlan-shared');
  assert.deepEqual([vlan.id, vlan.certainty, vlan.level], ['vlan-shared:30', 'confirmed', 'info']);

  const seg = a.segments.find((s) => s.cidr === '192.168.0.0/24');
  assert.deepEqual(seg.range, { network: '192.168.0.0', first: '192.168.0.1', last: '192.168.0.254', broadcast: '192.168.0.255', usable: '254' });
  assert.deepEqual(seg.coverage, { addresses: '100', total: '256' });
  assert.deepEqual(seg.vlan, { id: 30, origin: 'user' });
  assert.ok(a.notes.some((n) => /no equivale a una VLAN/.test(n)));
});

test('mapa: segmento declarado, nombre y VLAN en el SVG, filtro por VLAN', () => {
  const devices = [dev('192.168.0.12'), dev('10.50.0.5')];
  const runs = [run(2, { scope: [{ text: '192.168.0.0/24', connected: true }, { text: '10.50.0.0/24', connected: false }] })];
  const segments = [
    { id: 1, cidr: '192.168.0.0/24', origin: 'observed', name: 'Oficina', vlanId: 10, vlanOrigin: 'user', notes: null, gateway: null },
    { id: 2, cidr: '10.50.0.0/24', origin: 'user', name: 'Servidores', vlanId: 20, vlanOrigin: 'user', notes: null, gateway: '10.50.0.1' },
    { id: 3, cidr: '10.90.0.0/24', origin: 'user', name: null, vlanId: null, vlanOrigin: null, notes: null, gateway: null },
  ];
  const m = buildTopologyModel({ devices, runs, segments });
  assert.deepEqual(m.containers.map((c) => [c.id, c.origin, c.vlanId, c.label]), [
    ['s:192.168.0.0/24', 'observed', 10, 'Oficina · 192.168.0.0/24'],
    ['s:10.50.0.0/24', 'user', 20, 'Servidores · 10.50.0.0/24'],
    ['s:10.90.0.0/24', 'user', null, '10.90.0.0/24'],
  ]);
  assert.deepEqual(m.allVlans, [0, 10, 20]);
  const gw = m.nodes.find((n) => n.kind === 'gateway');
  const link = (from, to) => m.links.find((l) => l.from === from && l.to === to);
  assert.equal(link(gw.id, 's:10.50.0.0/24').kind, 'inferred', 'declarado y relevado a través del router');
  assert.equal(link(gw.id, 's:10.90.0.0/24').kind, 'unknown', 'declarado y nunca relevado');
  assert.equal(link('s:10.50.0.0/24', `d:${devices[1].id}`).kind, 'inferred');
  assert.match(link('s:10.50.0.0/24', `d:${devices[1].id}`).basis, /declarada por el usuario/);
  assert.match(m.containers[0].note, /VLAN 10 \(configurada por el usuario, no verificada\)/);

  // Encabezado: nombre, luego subred y VLAN, luego origen y equipos; los equipos quedan debajo.
  const L = layoutTopology(m);
  const svg = renderTopologySvg(m, L, { title: 'x' });
  assert.match(svg, />Servidores<\/text>/);
  assert.match(svg, />10\.50\.0\.0\/24 · VLAN 20<\/text>/);
  assert.match(svg, />Declarada · 1 equipo\(s\)<\/text>/);
  const box = L.positions.get('s:10.50.0.0/24');
  assert.equal(L.positions.get(`d:${devices[1].id}`).y, box.y + LAYOUT.header + 14);

  const only20 = buildTopologyModel({ devices, runs, segments }, { types: null, segments: null, vlans: [20] });
  assert.deepEqual(only20.containers.map((c) => c.id), ['s:10.50.0.0/24']);
  const noVlan = buildTopologyModel({ devices, runs, segments }, { types: null, segments: null, vlans: [0] });
  assert.deepEqual(noVlan.containers.map((c) => c.id), ['s:10.90.0.0/24']);
});

function service() {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const svc = createTopologyService({ exec: {}, jobs: {}, repo, networkInfo: { getSnapshot: async () => ({ adapters: [] }) }, broadcast: () => {}, now: () => new Date('2026-12-10T12:00:00.000Z') });
  const net = repo.createNetwork({ name: 'Casa' });
  const r = run(2);
  const saveRun = (devices) =>
    repo.saveRun(
      { networkId: net.id, startedAt: r.startedAt, durationMs: 1, status: 'completed', scope: r.scope, addressCount: 254, methods: r.methods, authorizedBy: 'x', details: r.details },
      {
        observations: devices.filter((d) => d.mac).map((d) => ({ observedAt: r.startedAt, method: 'neighbor', ip: d.ip, mac: d.mac, hostname: null, data: {} })),
        devices: devices.map((d) => ({ macRandom: false, hostname: null, type: 'unknown', typeCertainty: 'unverifiable', os: null, osCertainty: null, evidence: [], ...d })),
      },
    );
  saveRun([{ ip: '192.168.0.12', mac: '00:00:5E:00:53:01' }, { ip: '192.168.0.13', mac: '00:00:5E:00:53:02', type: 'workstation', typeCertainty: 'probable' }]);
  return { svc, repo, net, saveRun };
}

test('servicio: anotar un observado, declarar, quitar, y datos del usuario de un equipo', () => {
  const { svc, repo, net, saveRun } = service();
  // Anotación de un observado: el gateway no se indica a mano.
  assert.throws(() => svc.saveSegment({ networkId: net.id, cidr: '192.168.0.0/24', name: 'Oficina', gateway: '192.168.0.1', vlanId: 10, notes: null }), /tabla de rutas/);
  assert.deepEqual(svc.saveSegment({ networkId: net.id, cidr: '192.168.0.0/24', name: ' Oficina ', gateway: null, vlanId: 10, notes: null }), { cidr: '192.168.0.0/24', origin: 'observed', saved: true });
  assert.deepEqual(repo.listSegments(net.id).map((s) => [s.cidr, s.origin, s.name, s.vlanId, s.vlanOrigin]), [['192.168.0.0/24', 'observed', 'Oficina', 10, 'user']]);
  // Declarado.
  assert.equal(svc.saveSegment({ networkId: net.id, cidr: '10.50.0.0/24', name: 'Servidores', gateway: '10.50.0.1', vlanId: null, notes: 'según el cliente' }).origin, 'user');
  assert.throws(() => svc.saveSegment({ networkId: net.id, cidr: '10.50.0.9/24', name: null, gateway: null, vlanId: null, notes: null }), /bits de host/);
  assert.throws(() => svc.saveSegment({ networkId: 999, cidr: '10.50.0.0/24', name: null, gateway: null, vlanId: null, notes: null }), /no existe/);

  const seg = svc.getSegmentation({ networkId: net.id });
  assert.deepEqual(seg.segments.map((s) => [s.cidr, s.origin, s.name, s.vlan?.id ?? null]), [
    ['192.168.0.0/24', 'observed', 'Oficina', 10],
    ['10.50.0.0/24', 'user', 'Servidores', null],
  ]);
  assert.deepEqual(seg.segments[0].devices.map((d) => d.ip), ['192.168.0.12', '192.168.0.13']);

  // Datos del usuario de un equipo: los relevamientos siguientes no los pisan.
  const dev12 = repo.listDevices(net.id).find((d) => d.ip === '192.168.0.12');
  const upd = svc.updateDevice({ id: dev12.id, userName: ' NAS ', userType: 'server', userCriticality: 'critical', userNotes: null });
  assert.deepEqual([upd.userName, upd.userType, upd.userCriticality], ['NAS', 'server', 'critical']);
  saveRun([{ ip: '192.168.0.12', mac: '00:00:5E:00:53:01', hostname: 'nas.lan' }]);
  const after = repo.listDevices(net.id).find((d) => d.id === dev12.id);
  assert.deepEqual([after.userName, after.userType, after.userCriticality, after.hostname], ['NAS', 'server', 'critical', 'nas.lan']);
  assert.throws(() => svc.updateDevice({ id: 9999, userName: 'x' }), /no existe/);

  const listed = svc.listDevices({ networkId: net.id }).find((d) => d.id === dev12.id);
  assert.deepEqual([listed.segmentId, listed.segmentLabel, listed.vlanId], ['s:192.168.0.0/24', 'Oficina · 192.168.0.0/24', 10]);
  const crit = svc.getSegmentation({ networkId: net.id }).issues.find((i) => i.rule === 'critical-in-general');
  assert.equal(crit.certainty, 'probable');

  // Quitar: un observado sin datos del usuario no deja fila; un declarado se elimina.
  assert.deepEqual(svc.saveSegment({ networkId: net.id, cidr: '192.168.0.0/24', name: null, gateway: null, vlanId: null, notes: null }), { cidr: '192.168.0.0/24', origin: 'observed', saved: false });
  assert.deepEqual(svc.deleteSegment({ networkId: net.id, cidr: '10.50.0.0/24' }), { deleted: true });
  assert.deepEqual(repo.listSegments(net.id), []);
  assert.deepEqual(svc.getSegmentation({ networkId: net.id }).segments.map((s) => s.cidr), ['192.168.0.0/24'], 'lo observado sigue');
});

test('IPC: esquemas cerrados de segmentación y edición de equipos', () => {
  const seg = { networkId: 1, cidr: '10.0.20.0/24', name: 'Servidores', gateway: '10.0.20.1', vlanId: 20, notes: null };
  assert.doesNotThrow(() => SCHEMAS.saveSegment(seg));
  assert.doesNotThrow(() => SCHEMAS.saveSegment({ ...seg, cidr: 'fd00:1::/64', gateway: null, vlanId: null, name: null }));
  assert.doesNotThrow(() => SCHEMAS.deleteSegment({ networkId: 1, cidr: '10.0.20.0/24' }));
  assert.doesNotThrow(() => SCHEMAS.updateDevice({ id: 3, userCriticality: 'critical' }));
  assert.doesNotThrow(() => SCHEMAS.updateDevice({ id: 3, userName: null, userType: null, userCriticality: null, userNotes: null }));
  assert.doesNotThrow(() => SCHEMAS.getMap({ networkId: 1, filter: { types: null, segments: null, vlans: [0, 20] } }));
  const bad = [
    () => SCHEMAS.saveSegment({ ...seg, cidr: '10.0.20.0' }),
    () => SCHEMAS.saveSegment({ ...seg, cidr: '10.0.20.0/24; rm' }),
    () => SCHEMAS.saveSegment({ ...seg, vlanId: 0 }),
    () => SCHEMAS.saveSegment({ ...seg, vlanId: 4095 }),
    () => SCHEMAS.saveSegment({ ...seg, gateway: 'router.lan' }),
    () => SCHEMAS.saveSegment({ ...seg, origin: 'observed' }),
    () => SCHEMAS.updateDevice({ id: 3, userType: 'tostadora' }),
    () => SCHEMAS.updateDevice({ id: 3, userCriticality: 'alta' }),
    () => SCHEMAS.updateDevice({ id: 3, ip: '10.0.0.1' }),
    () => SCHEMAS.updateDevice({ id: 3, inferredType: 'server' }),
    () => SCHEMAS.getMap({ networkId: 1, filter: { types: null, segments: null, vlans: [4095] } }),
  ];
  for (const b of bad) assert.throws(b, (e) => e.code === 'E_INVALID_ARG', b.toString());
});
