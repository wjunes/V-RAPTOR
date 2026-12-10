/**
 * Fase 12, bloque 8: simulación de una propuesta (§3.7).
 * Diferencias con la red actual, verificaciones previas a la aceptación, impacto, aceptación
 * (sin tocar los datos observados) y esquemas IPC. Los escenarios son datos de prueba declarados aquí.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateProposal } from '../../src/services/topology/simulation.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { BUILTIN_PROFILES, priorityTemplate, suggestAddressing, suggestAssignment, validateProposal } from '../../src/services/topology/planner.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createTopologyService } from '../../src/main/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const profiles = BUILTIN_PROFILES;
const dev = (o) => ({ id: 1, identity: `ip:${o.ip}`, ip: '192.168.0.10', mac: null, macRandom: false, hostname: null, lastRunId: 1, lastSeenAt: '2026-12-10T10:00:00.000Z', inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', userType: null, userCriticality: null, userName: null, evidence: [], openPorts: [], ...o });
const run = { id: 1, kind: 'discovery', startedAt: '2026-12-10T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };
const seg = (o) => ({ key: 'seg-1', name: 'Oficina', profileKey: 'users', vlanId: 40, ipv4: '192.168.0.0/24', ipv6: null, gateway: '192.168.0.1', description: null, clientIsolation: false, logAccess: false, deviceIds: [], ...o });
const rule = (o) => ({ key: 'rule-1', from: 'seg-1', to: 'internet', services: ['any'], justification: 'Salida a Internet de la oficina.', ...o });
const doc = (segments, rules = []) => ({ schemaVersion: 1, segments, rules, notes: null });

const office = [
  dev({ id: 1, ip: '192.168.0.1', inferredType: 'router', inferredTypeCertainty: 'confirmed', openPorts: [53, 80, 443] }),
  dev({ id: 2, ip: '192.168.0.10', inferredType: 'workstation' }),
  dev({ id: 3, ip: '192.168.0.20', userType: 'server', openPorts: [22, 53, 445] }),
  dev({ id: 4, ip: '192.168.0.30', inferredType: 'printer', openPorts: [631, 9100] }),
  dev({ id: 5, ip: '192.168.0.40', inferredType: 'ip-camera', openPorts: [554] }),
  dev({ id: 6, ip: '192.168.0.5', inferredType: 'workstation', evidence: [{ kind: 'self', detail: 'este equipo', supports: null, certainty: 'confirmed' }] }),
];

function simulate(d, devices = office, stored = []) {
  const segmentation = analyzeSegmentation({ devices, runs: [run], stored });
  const current = segmentation.segments.map((s) => ({ cidr: s.cidr, name: s.name }));
  const validation = validateProposal(d, { current, devices, profiles });
  return simulateProposal(d, { devices, segmentation, profiles, validation, basedOnRun: run });
}
const byArea = (list, area) => list.filter((x) => x.area === area);

test('misma subred: se conserva; cambio de gateway y VLAN; equipos que quedan', () => {
  const r = simulate(doc([seg({ gateway: '192.168.0.254', deviceIds: [1, 2, 3, 4, 5, 6] })], [rule(), rule({ key: 'rule-2', to: 'gateway', services: ['dhcp', 'dns', 'https'] })]), office, [{ id: 1, cidr: '192.168.0.0/24', family: 4, origin: 'observed', name: 'LAN', vlanId: 1, vlanOrigin: 'user', notes: null, gateway: null }]);
  assert.equal(r.segments[0].status, 'kept');
  assert.deepEqual(r.segments[0].changes, ['Gateway: hoy 192.168.0.1 (observado), propuesto 192.168.0.254.', 'VLAN: hoy 1 (configurada por el usuario), propuesta 40.']);
  assert.deepEqual([r.devices.stays, r.devices.moves.length, r.devices.unassigned.length], [6, 0, 0]);
  assert.deepEqual(r.retired, []);
  assert.equal(r.summary.blockers, 0);
  assert.equal(r.rules.current, 'unknown');
  assert.ok(r.limitations.some((t) => /no se ven desde un solo equipo/.test(t)));
});

test('plantilla con direccionamiento nuevo: segmentos nuevos, equipos que cambian de dirección, dependencias e impacto', () => {
  let d = priorityTemplate(profiles);
  d = suggestAssignment(d, { devices: office, profiles }).document;
  d = suggestAddressing(d, { base: '10.20.0.0/16', current: [{ cidr: '192.168.0.0/24' }], profiles }).document;
  const r = simulate(d);
  assert.ok(r.segments.every((s) => s.status === 'new'));
  assert.deepEqual(r.retired.map((x) => [x.cidr, x.status, x.devices]), [['192.168.0.0/24', 'removed', 6]]);
  assert.equal(r.devices.stays, 0);
  assert.ok(r.devices.moves.every((m) => m.readdress === true));
  assert.deepEqual(r.devices.unassigned.map((m) => m.deviceId).sort(), [1, 5], 'el router y la cámara no tienen segmento en la plantilla');
  assert.equal(r.summary.canAccept, true);

  // Dependencias: el servidor ofrece DNS a los usuarios, sin regla; la impresora queda en Usuarios y el servidor no llega.
  const deps = byArea(r.checks, 'dependencies');
  assert.deepEqual(deps.map((x) => x.id).sort(), ['dependency:3:seg-3', 'dependency:4:seg-2']);
  assert.ok(deps.every((x) => x.certainty === 'possible' && x.level === 'warning'));
  assert.match(deps.find((x) => x.id === 'dependency:3:seg-3').title, /ofrece DNS;/, 'SMB está permitido de Usuarios a Servidores');

  // Impacto.
  const ids = r.impacts.map((x) => x.id);
  for (const id of ['dhcp:new-segments', 'dhcp:no-rule:seg-2', 'dns:server:3', 'cctv', 'remote-admin:self', 'remote-admin:moving', 'addressing']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('dhcp:no-rule:seg-3'), 'Usuarios tiene DHCP hacia el gateway');
  assert.match(r.impacts.find((x) => x.id === 'dns:server:3').title, /controlador de dominio/);
  assert.equal(r.impacts.find((x) => x.id === 'dns:server:3').certainty, 'possible');
  assert.match(r.impacts.find((x) => x.id === 'addressing').evidence.join(' '), /servidor/);
  assert.ok(r.summary.warnings >= 4);
});

test('verificaciones: errores del plan bloquean; VLAN en uso, gateway ocupado, sin salida, críticos inferidos sin asignar', () => {
  const stored = [{ id: 1, cidr: '192.168.0.0/24', family: 4, origin: 'observed', name: 'LAN', vlanId: 70, vlanOrigin: 'user', notes: null, gateway: null }];
  const d = doc([
    seg({ key: 'seg-1', name: 'IoT', profileKey: 'iot', vlanId: 70, ipv4: '10.70.0.0/24', gateway: '10.70.0.1', deviceIds: [2] }),
    seg({ key: 'seg-2', name: 'Otro', profileKey: 'lab', vlanId: 90, ipv4: '192.168.0.0/25', gateway: '192.168.0.10', deviceIds: [] }),
    seg({ key: 'seg-3', name: 'Mal', profileKey: 'users', vlanId: 90, ipv4: '10.80.0.0/24', gateway: '10.80.0.0', deviceIds: [] }),
  ]);
  const r = simulate(d, office, stored);
  assert.equal(r.summary.canAccept, false);
  const blockers = r.checks.filter((c) => c.level === 'blocker');
  assert.deepEqual([...new Set(blockers.map((c) => c.area))].sort(), ['gateway', 'vlan']);
  assert.equal(r.checks[0].level, 'blocker', 'los errores van primero');
  const codes = r.checks.map((c) => c.code);
  assert.ok(codes.includes('vlan-in-use'), 'la VLAN 70 hoy está en 192.168.0.0/24');
  assert.ok(codes.includes('gateway-in-use'), '192.168.0.10 lo usa una estación de trabajo');
  assert.ok(codes.includes('overlaps-current'));
  assert.equal(byArea(r.checks, 'no-exit').length, 3, 'ningún segmento tiene reglas');
  const crit = r.checks.find((c) => c.code === 'critical-unassigned-inferred');
  assert.equal(crit.certainty, 'possible');
  assert.match(crit.title, /192\.168\.0\.20/);
  assert.equal(r.segments.find((s) => s.key === 'seg-2').status, 'changed');
  assert.deepEqual(r.retired.map((x) => [x.cidr, x.status, x.replacedBy]), [['192.168.0.0/24', 'replaced', ['Otro']]]);
});

test('aislamiento entre clientes corta una dependencia dentro del mismo segmento; un segmento sin subred no se adivina', () => {
  const r = simulate(doc([seg({ clientIsolation: true, deviceIds: [2, 4] }), seg({ key: 'seg-2', name: 'Pendiente', vlanId: 50, ipv4: null, gateway: null, deviceIds: [3] })], [rule(), rule({ key: 'rule-2', to: 'gateway', services: ['dhcp', 'dns'] })]));
  const dep = r.checks.find((c) => c.id === 'dependency:4:seg-1');
  assert.match(dep.detail, /aislamiento entre clientes/);
  assert.equal(r.devices.moves.find((m) => m.deviceId === 3).readdress, null);
  assert.equal(r.summary.canAccept, false, 'falta la subred');
});

test('la simulación no modifica sus entradas', () => {
  const devices = structuredClone(office);
  const d = priorityTemplate(profiles);
  const before = JSON.stringify([devices, d]);
  simulate(d, devices);
  assert.equal(JSON.stringify([devices, d]), before);
});

function service() {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const svc = createTopologyService({ exec: {}, jobs: {}, repo, networkInfo: { getSnapshot: async () => ({ adapters: [] }) }, broadcast: () => {}, now: () => new Date('2026-12-10T12:00:00.000Z') });
  const net = repo.createNetwork({ name: 'Oficina' });
  const at = run.startedAt;
  repo.saveRun(
    { networkId: net.id, startedAt: at, durationMs: 1, status: 'completed', scope: run.scope, addressCount: 254, methods: run.methods, authorizedBy: 'x', details: run.details },
    {
      observations: [
        { observedAt: at, method: 'neighbor', ip: '192.168.0.1', mac: '00:00:5E:00:53:01', hostname: null, data: {} },
        { observedAt: at, method: 'neighbor', ip: '192.168.0.20', mac: '00:00:5E:00:53:02', hostname: null, data: {} },
        { observedAt: at, method: 'tcp', ip: '192.168.0.20', mac: null, hostname: null, data: { port: 445, state: 'open' } },
      ],
      devices: [
        { ip: '192.168.0.1', mac: '00:00:5E:00:53:01', macRandom: false, hostname: null, type: 'router', typeCertainty: 'confirmed', os: null, osCertainty: null, evidence: [] },
        { ip: '192.168.0.20', mac: '00:00:5E:00:53:02', macRandom: false, hostname: null, type: 'server', typeCertainty: 'probable', os: null, osCertainty: null, evidence: [] },
      ],
    },
  );
  return { db, repo, svc, net };
}

test('servicio: simular versión o copia sin guardar, aceptar con avisos reconocidos y retirar, sin tocar lo observado', () => {
  const { db, repo, svc, net } = service();
  const observed = () => JSON.stringify([repo.listDevices(net.id), repo.listRuns(net.id), repo.listSegments(net.id), db.prepare('SELECT * FROM observations ORDER BY id').all()]);
  const before = observed();
  const p = svc.createProposal({ networkId: net.id, name: 'Separar', description: null, start: 'template' });
  const id = p.proposal.id;

  // v1 sin direccionamiento: no se puede aceptar.
  const s1 = svc.simulate({ proposalId: id, version: 1, document: null });
  assert.equal(s1.summary.canAccept, false);
  assert.throws(() => svc.acceptProposal({ proposalId: id, version: 1, acknowledgeWarnings: true }), /error/);

  // Copia sin guardar.
  const sugg = svc.suggestAddressing({ networkId: net.id, document: p.version.document, base: '10.20.0.0/16' });
  const unsaved = svc.simulate({ proposalId: id, version: null, document: sugg.document });
  assert.deepEqual([unsaved.unsaved, unsaved.version, unsaved.summary.canAccept], [true, null, true]);
  assert.equal(svc.getProposal({ proposalId: id }).proposal.lastVersion, 1, 'simular no guarda');

  svc.saveProposalVersion({ proposalId: id, document: sugg.document, note: null });
  const s2 = svc.simulate({ proposalId: id, version: 2, document: null });
  assert.ok(s2.summary.warnings > 0);
  assert.throws(() => svc.acceptProposal({ proposalId: id, version: 2, acknowledgeWarnings: false }), /aviso/);
  const ok = svc.acceptProposal({ proposalId: id, version: 2, acknowledgeWarnings: true });
  assert.equal(ok.proposal.acceptedVersion, 2);
  assert.equal(svc.listProposals({ networkId: net.id })[0].acceptedVersion, 2);
  const log = repo.listActivity(net.id).filter((a) => a.action === 'proposal-accepted');
  assert.equal(log.length, 1);
  assert.equal(log[0].detail.version, 2);

  assert.equal(svc.withdrawAcceptance({ proposalId: id }).proposal.acceptedVersion, null);
  assert.equal(repo.listActivity(net.id).filter((a) => a.action === 'proposal-accepted')[0].detail.withdrawn, 2, 'el registro va del más nuevo al más viejo');
  assert.equal(observed(), before, 'nada de lo observado cambió');

  svc.updateProposal({ proposalId: id, archived: true });
  assert.throws(() => svc.acceptProposal({ proposalId: id, version: 2, acknowledgeWarnings: true }), /archivada/);
  db.close();
});

test('esquemas IPC de simulación y aceptación', () => {
  const d = doc([seg()], [rule()]);
  assert.doesNotThrow(() => SCHEMAS.simulate({ proposalId: 1, version: 2, document: null }));
  assert.doesNotThrow(() => SCHEMAS.simulate({ proposalId: 1, version: null, document: d }));
  assert.doesNotThrow(() => SCHEMAS.acceptProposal({ proposalId: 1, version: 1, acknowledgeWarnings: false }));
  assert.doesNotThrow(() => SCHEMAS.withdrawAcceptance({ proposalId: 1 }));
  for (const bad of [
    () => SCHEMAS.simulate({ proposalId: 1, version: 0, document: null }),
    () => SCHEMAS.simulate({ proposalId: 1, version: null, document: { ...d, extra: 1 } }),
    () => SCHEMAS.acceptProposal({ proposalId: 1, version: null, acknowledgeWarnings: true }),
    () => SCHEMAS.acceptProposal({ proposalId: 1, version: 1, acknowledgeWarnings: 'sí' }),
    () => SCHEMAS.acceptProposal({ proposalId: 1, version: 1 }),
    () => SCHEMAS.withdrawAcceptance({ proposalId: 1, version: 1 }),
  ]) assert.throws(bad, (e) => e.code === 'E_INVALID_ARG', bad.toString());
});

test('sistemas de control: IoT o críticos de tipo desconocido que cambian de subred; no una impresora crítica', () => {
  const devices = [
    dev({ id: 1, ip: '192.168.0.1', inferredType: 'router' }),
    dev({ id: 2, ip: '192.168.0.30', inferredType: 'printer', userCriticality: 'critical' }),
    dev({ id: 3, ip: '192.168.0.50', userCriticality: 'critical' }),
    dev({ id: 4, ip: '192.168.0.60', inferredType: 'iot' }),
  ];
  const r = simulate(doc([seg({ ipv4: '10.9.0.0/24', gateway: '10.9.0.1', deviceIds: [2, 3, 4] })], [rule(), rule({ key: 'rule-2', to: 'gateway', services: ['dhcp', 'dns'] })]), devices);
  const control = r.impacts.find((x) => x.area === 'control');
  assert.deepEqual(control.evidence.sort(), ['192.168.0.50', '192.168.0.60']);
  assert.match(r.impacts.find((x) => x.id === 'addressing').detail, /De ellos, 1 es de un tipo/);
});
