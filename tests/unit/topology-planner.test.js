/**
 * Fase 12, bloque 6: planificador (§3.5). Validación de propuestas, matriz con denegación por
 * defecto, plantilla del caso prioritario, sugerencias, perfiles, versiones inmutables y esquemas IPC.
 * Los escenarios son datos de prueba declarados aquí.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_PROFILES,
  PROPOSAL_DOCUMENT,
  communicationMatrix,
  documentFromCurrent,
  emptyDocument,
  newSegment,
  prefixForHosts,
  priorityTemplate,
  suggestAddressing,
  suggestAssignment,
  validateProposal,
} from '../../src/services/topology/planner.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createTopologyService } from '../../src/main/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const profiles = BUILTIN_PROFILES;
const seg = (o) => ({ key: 'seg-1', name: 'Usuarios', profileKey: 'users', vlanId: 40, ipv4: '10.20.0.0/24', ipv6: null, gateway: '10.20.0.1', description: null, clientIsolation: false, logAccess: false, deviceIds: [], ...o });
const rule = (o) => ({ key: 'rule-1', from: 'seg-1', to: 'internet', services: ['any'], justification: 'Salida a Internet de los usuarios.', ...o });
const doc = (segments, rules = []) => ({ schemaVersion: 1, segments, rules, notes: null });
const codes = (list) => list.map((x) => x.code).sort();

test('validación: un plan correcto no tiene errores', () => {
  const v = validateProposal(doc([seg(), seg({ key: 'seg-2', name: 'Invitados', profileKey: 'guests', vlanId: 80, ipv4: '10.20.2.0/23', gateway: '10.20.2.1', clientIsolation: true })], [rule()]), { profiles });
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.equal(v.summary.addresses, 254 + 510);
});

test('validación: VLAN, direccionamiento, gateway, rangos reservados y tamaño', () => {
  const v = validateProposal(
    doc([
      seg({ vlanId: 1 }),
      seg({ key: 'seg-2', name: 'B', vlanId: 1003, ipv4: '10.20.0.128/25', gateway: '10.20.0.129' }),
      seg({ key: 'seg-3', name: 'C', vlanId: 1003, ipv4: '127.0.0.0/24', gateway: '127.0.0.1' }),
      seg({ key: 'seg-4', name: 'D', vlanId: null, ipv4: '10.30.0.5/24', gateway: '10.30.0.1' }),
      seg({ key: 'seg-5', name: 'E', vlanId: 200, ipv4: '10.40.0.0/30', gateway: '10.40.0.3', deviceIds: [1, 2, 3] }),
      seg({ key: 'seg-6', name: 'F', vlanId: 201, ipv4: '100.64.1.0/24', gateway: '100.64.1.1', ipv6: 'fd00:1::/48' }),
      seg({ key: 'seg-7', name: 'G', vlanId: 202, ipv4: null, gateway: null }),
      seg({ key: 'seg-8', name: 'H', vlanId: 203, ipv4: '8.8.8.0/24', gateway: null }),
    ]),
    { profiles },
  );
  const e = codes(v.errors);
  for (const c of ['vlan-duplicate', 'overlap', 'reserved-range', 'ipv4-host-bits', 'gateway-invalid', 'size-too-small', 'ipv6-prefix', 'ipv4-missing', 'gateway-missing']) assert.ok(e.includes(c), `falta el error ${c}: ${e}`);
  const w = codes(v.warnings);
  for (const c of ['vlan-1', 'vlan-reserved', 'vlan-missing', 'special-range', 'public-range']) assert.ok(w.includes(c), `falta el aviso ${c}: ${w}`);
  assert.match(v.errors.find((x) => x.code === 'gateway-invalid').message, /broadcast/);
  assert.match(v.errors.find((x) => x.code === 'ipv4-host-bits').message, /la red es 10\.30\.0\.0\/24/);
  assert.match(v.warnings.find((x) => x.code === 'special-range').message, /CGNAT/);
  assert.equal(v.ok, false);
});

test('validación: red actual, equipos y reglas (denegación por defecto, justificación obligatoria)', () => {
  const devices = [
    { id: 1, ip: '192.168.0.10', userCriticality: 'critical', hostname: 'nas' },
    { id: 2, ip: '192.168.0.11' },
    { id: 3, ip: '192.168.0.12' },
  ];
  const current = [{ cidr: '192.168.0.0/24', name: 'Oficina' }, { cidr: '10.20.0.0/16', name: null }];
  const v = validateProposal(
    doc(
      [seg({ ipv4: '192.168.0.0/24', gateway: '192.168.0.1', deviceIds: [2, 9] }), seg({ key: 'seg-2', name: 'Servidores', profileKey: 'critical-servers', vlanId: 20, ipv4: '10.20.5.0/24', gateway: '10.20.5.1', deviceIds: [2] })],
      [
        rule({ justification: 'corta' }),
        rule({ key: 'rule-2', from: 'seg-1', to: 'seg-1', justification: 'Tráfico interno del segmento.' }),
        rule({ key: 'rule-3', from: 'gateway', to: 'seg-1', justification: 'El router hacia los usuarios.' }),
        rule({ key: 'rule-4', from: 'seg-1', to: 'seg-9', justification: 'Hacia un segmento borrado.' }),
        rule({ key: 'rule-5', from: 'internet', to: 'seg-2', services: ['https'], justification: 'Publicar el servidor web.' }),
        rule({ key: 'rule-6', services: ['any', 'dns'], justification: 'Repetida con la primera regla.' }),
      ],
    ),
    { profiles, devices, current },
  );
  const e = codes(v.errors);
  for (const c of ['device-twice', 'rule-justification', 'rule-same', 'rule-from-gateway', 'rule-endpoint']) assert.ok(e.includes(c), `falta el error ${c}: ${e}`);
  const w = codes(v.warnings);
  for (const c of ['device-unknown', 'critical-unassigned', 'overlaps-current', 'rule-inbound', 'rule-repeated']) assert.ok(w.includes(c), `falta el aviso ${c}: ${w}`);
  assert.ok(v.infos.some((x) => x.code === 'reuses-current' && /Oficina/.test(x.message)));
  assert.ok(v.infos.some((x) => x.code === 'unassigned' && /1 equipo/.test(x.message)));
  assert.match(v.warnings.find((x) => x.code === 'critical-unassigned').message, /192\.168\.0\.10 \(nas\)/);
});

test('matriz: solo lo permitido por reglas; «todo» resume la celda', () => {
  const m = communicationMatrix(doc([seg()], [rule({ services: ['dns'] }), rule({ key: 'rule-2', services: ['https', 'dns'] }), rule({ key: 'rule-3', to: 'gateway', services: ['dhcp', 'any'] })]));
  assert.deepEqual(m, [
    { from: 'seg-1', to: 'internet', services: ['dns', 'https'], rules: ['rule-1', 'rule-2'] },
    { from: 'seg-1', to: 'gateway', services: ['any'], rules: ['rule-3'] },
  ]);
  assert.deepEqual(communicationMatrix(emptyDocument()), [], 'sin reglas, todo denegado');
});

test('plantilla del caso prioritario: invitados solo a Internet y a DHCP/DNS del router, con aislamiento', () => {
  const t = priorityTemplate(profiles);
  assert.doesNotThrow(() => PROPOSAL_DOCUMENT(t));
  assert.deepEqual(t.segments.map((s) => s.profileKey), ['management', 'critical-servers', 'users', 'guests']);
  const guests = t.segments.find((s) => s.profileKey === 'guests');
  assert.equal(guests.clientIsolation, true);
  assert.ok(t.segments.find((s) => s.profileKey === 'critical-servers').logAccess);
  const fromGuests = communicationMatrix(t).filter((c) => c.from === guests.key);
  assert.deepEqual(fromGuests.map((c) => [c.to, c.services]), [['internet', ['any']], ['gateway', ['dns', 'dhcp']]]);
  const admin = t.segments.find((s) => s.profileKey === 'management').key;
  for (const r of t.rules.filter((x) => x.from === admin)) assert.ok(r.services.every((svc) => ['ssh', 'https', 'rdp', 'dns'].includes(svc)), 'administración con protocolos seguros');
  assert.ok(t.rules.every((r) => /revise/.test(r.justification)), 'cada regla pide revisión');
  // Sin direccionamiento: lo asigna (o confirma) el usuario.
  const v = validateProposal(t, { profiles });
  assert.ok(v.errors.every((x) => ['ipv4-missing'].includes(x.code)));
});

test('sugerencias: direccionamiento sin solapes y asignación por tipo; nada se aplica solo', () => {
  const t = priorityTemplate(profiles);
  const before = structuredClone(t);
  const r = suggestAddressing(t, { base: '10.20.0.0/16', current: [{ cidr: '10.20.0.0/24' }], profiles });
  assert.equal(r.ok, true);
  assert.deepEqual(t, before, 'el documento original no cambia');
  const byProfile = Object.fromEntries(r.document.segments.map((s) => [s.profileKey, s]));
  assert.equal(byProfile.guests.ipv4.endsWith('/23'), true);
  assert.equal(byProfile.management.ipv4.endsWith('/26'), true);
  assert.deepEqual(byProfile.management.vlanId, 10);
  const v = validateProposal(r.document, { profiles, current: [{ cidr: '10.20.0.0/24' }] });
  assert.deepEqual(v.errors, []);
  assert.ok(!v.warnings.some((w) => w.code === 'overlaps-current'), 'esquiva la red actual');
  assert.equal(r.changes.length, 4);
  assert.match(suggestAddressing(t, { base: '8.8.0.0/16', profiles }).error, /privado/);
  assert.match(suggestAddressing(t, { base: '10.20.0.0/26', profiles }).error, /demasiado chico/);
  assert.match(suggestAddressing(t, { base: '10.20.0.0/24', profiles }).error, /No queda lugar/);
  assert.equal(prefixForHosts(254), 24);
  assert.equal(prefixForHosts(255), 23);

  const devices = [
    { id: 1, ip: '10.0.0.5', inferredType: 'server', inferredTypeCertainty: 'possible' },
    { id: 2, ip: '10.0.0.6', userType: 'workstation' },
    { id: 3, ip: '10.0.0.7', inferredType: 'unknown' },
  ];
  const a = suggestAssignment(r.document, { devices, profiles });
  assert.deepEqual(a.changes.map((c) => [c.deviceId, c.name]), [[1, 'Servidores críticos'], [2, 'Usuarios']]);
  assert.equal(a.changes[0].certainty, 'possible', 'la sugerencia muestra la certeza del tipo');
  assert.deepEqual(r.document.segments.flatMap((s) => s.deviceIds), [], 'el documento de entrada no cambia');
});

test('desde la segmentación actual: mismas subredes, VLAN y equipos, sin reglas', () => {
  const d = documentFromCurrent({ segments: [{ cidr: '192.168.0.0/24', family: 4, name: 'Oficina', vlan: { id: 10 }, gateways: ['192.168.0.1'], userGateway: null, deviceIds: [1, 2], observed: true }, { cidr: 'fd00::/64', family: 6, name: null, vlan: null, gateways: [], deviceIds: [], observed: false }] });
  assert.doesNotThrow(() => PROPOSAL_DOCUMENT(d));
  assert.deepEqual(d.segments.map((s) => [s.name, s.vlanId, s.ipv4, s.gateway, s.deviceIds]), [['Oficina', 10, '192.168.0.0/24', '192.168.0.1', [1, 2]]]);
  assert.deepEqual(d.rules, []);
  assert.equal(newSegment(d, profiles[0]).key, 'seg-2');
});

function service() {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const svc = createTopologyService({ exec: {}, jobs: {}, repo, networkInfo: { getSnapshot: async () => ({ adapters: [] }) }, broadcast: () => {}, now: () => new Date('2026-12-10T12:00:00.000Z') });
  const net = repo.createNetwork({ name: 'Casa' });
  return { db, repo, svc, net };
}

test('servicio: propuestas con versiones inmutables, validación guardada y registro de actividad', () => {
  const { db, repo, svc, net } = service();
  const p = svc.createProposal({ networkId: net.id, name: ' Invitados separados ', description: null, start: 'template' });
  assert.equal(p.proposal.name, 'Invitados separados');
  assert.equal(p.version.version, 1);
  assert.equal(p.version.validation.ok, false, 'la plantilla no tiene direccionamiento');
  assert.equal(p.context.profiles.length, BUILTIN_PROFILES.length);

  const suggested = svc.suggestAddressing({ networkId: net.id, document: p.version.document, base: '10.20.0.0/16' });
  assert.equal(suggested.validation.ok, true);
  const saved = svc.saveProposalVersion({ proposalId: p.proposal.id, document: suggested.document, note: 'Direccionamiento sugerido' });
  assert.deepEqual([saved.version, saved.validation.ok], [2, true]);
  const again = svc.getProposal({ proposalId: p.proposal.id, version: null });
  assert.deepEqual(again.versions.map((v) => [v.version, v.ok]), [[2, true], [1, false]]);
  assert.equal(svc.getProposal({ proposalId: p.proposal.id, version: 1 }).version.document.segments[0].ipv4, null, 'la versión 1 no cambió');
  assert.throws(() => db.prepare('UPDATE proposal_versions SET document_json = ? WHERE version = 1').run('{}'), /no se modifican/);
  assert.equal(repo.listActivity(net.id).filter((a) => a.action === 'proposal-version-created').length, 2);
  assert.throws(() => svc.saveProposalVersion({ proposalId: p.proposal.id, document: { ...suggested.document, extra: 1 }, note: null }), (e) => e.code === 'E_INVALID_ARG');

  svc.updateProposal({ proposalId: p.proposal.id, archived: true });
  assert.throws(() => svc.saveProposalVersion({ proposalId: p.proposal.id, document: suggested.document, note: null }), /archivada/);
  assert.ok(svc.listProposals({ networkId: net.id })[0].archivedAt);
  const empty = svc.createProposal({ networkId: net.id, name: 'Vacía', description: null, start: 'empty' });
  assert.deepEqual(empty.version.document, emptyDocument());
});

test('servicio: perfiles editables y restablecibles', () => {
  const { svc } = service();
  const guests = svc.listProfiles().find((p) => p.key === 'guests');
  assert.equal(guests.builtin, true);
  const upd = svc.updateProfile({ key: 'guests', name: 'Visitas', description: 'Red de visitas', defaults: { ...guests.defaults, prefix: 22 } });
  assert.deepEqual([upd.name, upd.defaults.prefix], ['Visitas', 22]);
  svc.listProfiles();
  assert.equal(svc.listProfiles().find((p) => p.key === 'guests').name, 'Visitas', 'cargar los iniciales no pisa lo editado');
  assert.equal(svc.resetProfile({ key: 'guests' }).name, 'Invitados');
  assert.throws(() => svc.updateProfile({ key: 'guests', name: 'x', description: null, defaults: { ...guests.defaults, trust: 'total' } }), (e) => e.code === 'E_INVALID_ARG');
});

test('IPC: documento de propuesta con esquema cerrado', () => {
  const d = doc([seg()], [rule()]);
  assert.doesNotThrow(() => SCHEMAS.validateProposal({ networkId: 1, document: d }));
  assert.doesNotThrow(() => SCHEMAS.createProposal({ networkId: 1, name: 'A', description: null, start: 'current' }));
  const bad = [
    () => SCHEMAS.validateProposal({ networkId: 1, document: { ...d, schemaVersion: 2 } }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg({ key: 'x' })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg({ vlanId: 4095 })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg({ ipv4: '10.0.0.0/24; x' })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg({ deviceIds: [1, 1] })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg({ command: 'vlan 10' })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg()], [rule({ services: ['telnet'] })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg()], [rule({ services: [] })]) }),
    () => SCHEMAS.validateProposal({ networkId: 1, document: doc([seg()], [rule({ to: '10.0.0.1' })]) }),
    () => SCHEMAS.createProposal({ networkId: 1, name: 'A', description: null, start: 'copiar' }),
    () => SCHEMAS.suggestAddressing({ networkId: 1, document: d, base: 'diez' }),
  ];
  for (const b of bad) assert.throws(b, (e) => e.code === 'E_INVALID_ARG', b.toString());
});
