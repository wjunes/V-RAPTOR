/**
 * Fase 12, bloque 7: análisis de seguridad y verificación de aislamiento (§3.6).
 * Reglas de la red actual y de una propuesta, interpretación de la verificación, validación de
 * destinos, ejecución con dobles (sin tráfico real), estado de los hallazgos y esquemas IPC.
 * Los escenarios son datos de prueba declarados aquí.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCurrentSecurity, analyzeProposalSecurity, interpretIsolationTarget, runIsolation, validateIsolationTargets } from '../../src/services/topology/security.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { BUILTIN_PROFILES, priorityTemplate, validateProposal } from '../../src/services/topology/planner.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createTopologyService } from '../../src/main/topology.js';
import { JobManager } from '../../src/main/jobs.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const profiles = BUILTIN_PROFILES;
const dev = (o) => ({ id: 1, identity: `ip:${o.ip}`, ip: '192.168.0.10', mac: null, macRandom: false, hostname: null, lastRunId: 1, lastSeenAt: '2026-12-10T10:00:00.000Z', inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', userType: null, userCriticality: null, userName: null, evidence: [], openPorts: [], ...o });
const run = { id: 1, kind: 'discovery', startedAt: '2026-12-10T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };
const isoRun = (o) => ({ id: 10, kind: 'isolation', startedAt: '2026-12-10T11:00:00.000Z', status: 'completed', authorizedBy: 'Ana', details: { origin: { label: 'Invitados', trust: 'untrusted', subnets: ['192.168.50.20/24'], gateways: ['192.168.50.1'] }, results: [] }, ...o });
const byRule = (list, rule) => list.filter((f) => f.rule === rule);

function current(devices, isolationRuns = []) {
  const segmentation = analyzeSegmentation({ devices, runs: [run], stored: [] });
  return analyzeCurrentSecurity({ devices, segmentation, isolationRuns, runs: [run] });
}

test('red actual: servicios expuestos según el tipo de equipo, sin contar este equipo', () => {
  const f = current([
    dev({ id: 1, ip: '192.168.0.1', inferredType: 'router', inferredTypeCertainty: 'confirmed', openPorts: [53, 80, 443] }),
    dev({ id: 2, ip: '192.168.0.10', inferredType: 'workstation', openPorts: [445, 3389] }),
    dev({ id: 3, ip: '192.168.0.20', userType: 'server', userCriticality: 'normal', openPorts: [22, 445] }),
    dev({ id: 4, ip: '192.168.0.5', openPorts: [3389], evidence: [{ kind: 'self', detail: 'este equipo', supports: null, certainty: 'confirmed' }] }),
  ]);
  const exposed = byRule(f, 'exposed-service');
  const key = (x) => x.fingerprint.replace('exposed-service:', '');
  assert.deepEqual(exposed.map(key).sort(), ['ip:192.168.0.1:80', 'ip:192.168.0.10:3389', 'ip:192.168.0.10:445', 'ip:192.168.0.20:22', 'ip:192.168.0.20:445'].sort());
  assert.ok(exposed.every((x) => x.certainty === 'confirmed' && /no qué software/.test(x.limitations)));
  assert.equal(exposed.find((x) => key(x) === 'ip:192.168.0.10:3389').severity, 'medium');
  assert.equal(exposed.find((x) => key(x) === 'ip:192.168.0.20:445').severity, 'low', 'SMB en un servidor es esperable');
  assert.equal(exposed.find((x) => key(x) === 'ip:192.168.0.10:445').severity, 'medium');
  // Ordenados de mayor a menor severidad.
  const order = ['critical', 'high', 'medium', 'low', 'info'];
  assert.deepEqual(f.map((x) => order.indexOf(x.severity)), [...f.map((x) => order.indexOf(x.severity))].sort((a, b) => a - b));
});

test('red actual: críticos con equipos de uso general y críticos sin segmento', () => {
  const f = current([
    dev({ id: 1, ip: '192.168.0.1', inferredType: 'router', inferredTypeCertainty: 'confirmed' }),
    dev({ id: 2, ip: '192.168.0.30', inferredType: 'printer', userCriticality: 'critical' }),
    dev({ id: 3, ip: '192.168.0.40', inferredType: 'workstation' }),
    dev({ id: 4, ip: 'fd00::9', userCriticality: 'critical' }),
  ]);
  const mixed = byRule(f, 'critical-in-user-segment');
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].severity, 'high');
  assert.equal(mixed[0].certainty, 'probable');
  const orphan = byRule(f, 'critical-no-segment');
  assert.equal(orphan.length, 1);
  assert.match(orphan[0].evidence[0], /fd00::9/);
});

test('verificación de aislamiento: interpretación de cada destino', () => {
  const gw = ['192.168.50.1'];
  // Gateway propio: DNS y ping son esperables; HTTPS abierto sí cuenta.
  assert.equal(interpretIsolationTarget({ ip: '192.168.50.1', ping: { reply: true }, tcp: [{ port: 53, outcome: 'connected' }] }, { originGateways: gw }).reached, false);
  assert.deepEqual(interpretIsolationTarget({ ip: '192.168.50.1', ping: { reply: true }, tcp: [{ port: 443, outcome: 'connected' }] }, { originGateways: gw }).open, [443]);
  const refused = interpretIsolationTarget({ ip: '10.0.0.5', ping: { reply: false }, tcp: [{ port: 22, outcome: 'refused' }, { port: 80, outcome: 'timeout' }] }, { originGateways: gw });
  assert.equal(refused.reached, false);
  assert.equal(refused.answered, true);
  assert.equal(interpretIsolationTarget({ ip: '10.0.0.6', ping: { reply: true }, tcp: [] }, { originGateways: gw }).reached, true);
});

test('verificación de aislamiento: hallazgos confirmados, posibles y aislamiento verificado con control', () => {
  const breach = isoRun({
    details: {
      origin: { label: 'Invitados', trust: 'untrusted', subnets: ['192.168.50.20/24'], gateways: ['192.168.50.1'] },
      results: [
        { ip: '192.168.0.20', label: 'NAS', ping: { reply: false }, tcp: [{ port: 445, outcome: 'connected' }, { port: 22, outcome: 'timeout' }] },
        { ip: '192.168.0.30', label: null, ping: { reply: false }, tcp: [{ port: 80, outcome: 'refused' }] },
        { ip: '192.168.50.1', label: null, ping: { reply: true }, tcp: [{ port: 53, outcome: 'connected' }] },
      ],
    },
  });
  let f = current([], [breach]);
  const b = byRule(f, 'isolation-breach');
  const confirmed = b.find((x) => x.fingerprint === 'isolation-breach:untrusted:invitados:192.168.0.20');
  assert.equal(confirmed.certainty, 'confirmed');
  assert.equal(confirmed.severity, 'high');
  assert.match(confirmed.description, /445/);
  const possible = b.find((x) => x.fingerprint === 'isolation-refused:untrusted:invitados:192.168.0.30');
  assert.equal(possible.certainty, 'possible');
  assert.ok(!b.some((x) => x.fingerprint.endsWith(':192.168.50.1')), 'el gateway propio con DNS no es un hallazgo');
  assert.equal(byRule(f, 'isolation-verified').length, 0);

  // Ahora los invitados no llegan a nada; desde la red interna el NAS sí responde (control).
  const blocked = isoRun({ id: 11, startedAt: '2026-12-10T12:00:00.000Z', details: { ...breach.details, results: [{ ip: '192.168.0.20', label: 'NAS', ping: { reply: false }, tcp: [{ port: 445, outcome: 'timeout' }] }] } });
  const control = isoRun({ id: 12, details: { origin: { label: 'Usuarios', trust: 'internal', subnets: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }, results: [{ ip: '192.168.0.20', label: 'NAS', ping: { reply: true }, tcp: [{ port: 445, outcome: 'connected' }] }] } });
  f = current([], [breach, blocked]);
  assert.equal(byRule(f, 'isolation-verified')[0].certainty, 'possible', 'sin control, el destino pudo estar apagado');
  assert.ok(!byRule(f, 'isolation-breach').some((x) => x.fingerprint.includes(':invitados:')), 'cuenta la última verificación de cada origen');
  f = current([], [breach, blocked, control]);
  const ok = byRule(f, 'isolation-verified').find((x) => x.fingerprint === 'isolation-verified:untrusted:invitados');
  assert.equal(ok.certainty, 'confirmed');
  assert.equal(ok.severity, 'info');
  // Desde la red interna, llegar al NAS es una severidad baja (interno), no alta.
  assert.equal(byRule(f, 'isolation-breach').find((x) => x.fingerprint === 'isolation-breach:internal:usuarios:192.168.0.20').severity, 'low');
});

test('propuesta: la plantilla no tiene hallazgos de reglas; las reglas riesgosas sí', () => {
  const tpl = priorityTemplate(profiles);
  const clean = analyzeProposalSecurity(tpl, { profiles, validation: validateProposal(tpl, { profiles }) });
  assert.deepEqual(clean.map((f) => f.rule), []);

  const doc = structuredClone(tpl);
  const key = (name) => doc.segments.find((s) => s.name === name).key;
  const [guests, users, servers, admin] = ['Invitados', 'Usuarios', 'Servidores críticos', 'Administración'].map(key);
  doc.segments.find((s) => s.key === guests).clientIsolation = false;
  doc.segments.find((s) => s.key === admin).logAccess = false;
  doc.segments.find((s) => s.key === users).deviceIds = [7];
  const r = (k, from, to, services) => ({ key: k, from, to, services, justification: 'Regla de prueba para el análisis.' });
  doc.rules.push(
    r('rule-90', guests, users, ['ssh']),
    r('rule-91', guests, 'gateway', ['https']),
    r('rule-92', 'internet', servers, ['https']),
    r('rule-93', users, servers, ['any']),
    r('rule-94', users, admin, ['http']),
    r('rule-95', users, servers, ['https']),
  );
  const devices = [dev({ id: 7, ip: '192.168.0.30', userCriticality: 'critical' }), dev({ id: 8, ip: '192.168.0.31', userCriticality: 'critical' })];
  const f = analyzeProposalSecurity(doc, { profiles, devices, validation: validateProposal(doc, { profiles, devices }) });
  const has = (rule, fp) => f.find((x) => x.rule === rule && (!fp || x.fingerprint.includes(fp)));
  assert.equal(has('guest-internal-access', 'rule-90').severity, 'high');
  assert.equal(has('management-from-untrusted', 'rule-91').severity, 'high');
  assert.equal(has('permissive-rule', 'inbound:rule-92').severity, 'high');
  assert.equal(has('permissive-rule', 'any:rule-93').severity, 'high', 'todo el tráfico hacia servidores críticos');
  assert.ok(has('insecure-admin', 'rule-94'));
  assert.ok(has('rule-conflict', `${users}>${servers}`));
  assert.ok(has('no-client-isolation', guests));
  assert.ok(has('no-access-log', admin));
  assert.equal(has('critical-in-user-segment', users).certainty, 'confirmed');
  assert.match(has('critical-no-segment').evidence[0], /192\.168\.0\.31/);
  assert.match(has('guest-internal-access').limitations, /implementarla/, 'lo confirmado es el diseño, no la red');
});

test('propuesta: los conflictos de direccionamiento de la validación son hallazgos', () => {
  const seg = (o) => ({ key: 'seg-1', name: 'A', profileKey: 'users', vlanId: 40, ipv4: '10.20.0.0/24', ipv6: null, gateway: '10.20.0.1', description: null, clientIsolation: false, logAccess: false, deviceIds: [], ...o });
  const doc = { schemaVersion: 1, segments: [seg(), seg({ key: 'seg-2', name: 'B', ipv4: '10.20.0.0/25', gateway: '10.20.0.1' })], rules: [], notes: null };
  const f = analyzeProposalSecurity(doc, { profiles, validation: validateProposal(doc, { profiles }) });
  const codes = byRule(f, 'addressing-conflict').map((x) => x.fingerprint.split(':')[1]).sort();
  assert.ok(codes.includes('overlap') && codes.includes('vlan-duplicate'), codes.join());
});

test('destinos de la verificación: solo direcciones privadas, sin repetir, con límites', () => {
  assert.equal(validateIsolationTargets([{ ip: '192.168.1.1', ports: [22] }, { ip: 'fd00::1', ports: [443] }]).ok, true);
  const bad = validateIsolationTargets([{ ip: '8.8.8.8', ports: [53] }, { ip: '169.254.1.1', ports: [80] }, { ip: '10.0.0.1', ports: [22] }, { ip: '10.0.0.1', ports: [80] }, { ip: 'x', ports: [1] }]);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('\n'), /8\.8\.8\.8 no es una dirección privada/);
  assert.match(bad.errors.join('\n'), /enlace local/);
  assert.match(bad.errors.join('\n'), /repetido/);
  assert.equal(validateIsolationTargets([{ ip: '127.0.0.1', ports: [1] }]).ok, false);
  assert.equal(validateIsolationTargets([{ ip: '127.0.0.1', ports: [1] }], { allowLoopback: true }).ok, true);
  const many = Array.from({ length: 20 }, (_, i) => ({ ip: `10.0.1.${i + 1}`, ports: Array.from({ length: 16 }, (_, p) => p + 1) }));
  assert.match(validateIsolationTargets(many).errors.join(), /Demasiadas pruebas/);
});

test('ejecución de la verificación con dobles: resultados por destino y cancelación', async () => {
  const tcpProbe = async ({ host, port }) => ({ outcome: host === '10.0.0.1' && port === 22 ? 'connected' : 'timeout', timeMs: 1 });
  const pingOnce = async (ip) => ({ reply: ip === '10.0.0.2', timeMs: 2 });
  const limits = { concurrency: 2, spacingMs: 0, tcpTimeoutMs: 10, icmpTimeoutMs: 10 };
  const r = await runIsolation({ targets: [{ ip: '10.0.0.1', label: null, ports: [80, 22] }, { ip: '10.0.0.2', label: 'B', ports: [443] }], icmp: true }, { tcpProbe, pingOnce, limits });
  assert.equal(r.probes, 5);
  assert.deepEqual(r.results[0].tcp.map((p) => `${p.port}:${p.outcome}`), ['22:connected', '80:timeout']);
  assert.equal(r.results[1].ping.reply, true);

  const ac = new AbortController();
  let n = 0;
  const slow = async () => {
    if (++n === 2) ac.abort();
    return { outcome: 'timeout', timeMs: null };
  };
  const c = await runIsolation({ targets: [{ ip: '10.0.0.1', label: null, ports: [1, 2, 3, 4, 5, 6] }], icmp: false }, { tcpProbe: slow, pingOnce, limits: { ...limits, concurrency: 1 }, signal: ac.signal });
  assert.ok(c.probes < c.total, 'al cancelar no se prueban los puertos restantes');
});

test('servicio: verificación con autorización registrada, hallazgos con estado que se conserva', async () => {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const events = [];
  const svc = createTopologyService({
    exec: { hasTool: () => true, run: async () => ({}) },
    jobs: new JobManager({ maxConcurrent: 1 }),
    repo,
    networkInfo: { getSnapshot: async () => ({ adapters: [{ name: 'Wi-Fi', status: 'up', ipv4: [{ address: '192.168.50.20', prefixLength: 24 }], gateways: { ipv4: ['192.168.50.1'] }, dns: { ipv4: ['192.168.0.53'], ipv6: [] } }] }) },
    broadcast: (ch, e) => events.push(e),
    tcpProbe: async ({ host, port }) => ({ outcome: host === '192.168.0.20' && port === 445 ? 'connected' : 'timeout', timeMs: 1 }),
    testOverrides: { isolationLimits: { spacingMs: 0 } },
  });
  const net = repo.createNetwork({ name: 'Oficina' });
  const auth = { by: 'Ana', note: null, confirmed: true };
  const origin = { label: 'Invitados', trust: 'untrusted' };
  await assert.rejects(svc.startIsolation({ networkId: net.id, origin, targets: [{ ip: '192.168.0.20', label: null, ports: [445] }], icmp: false, authorization: { ...auth, confirmed: false } }), /autorización/);
  await assert.rejects(svc.startIsolation({ networkId: net.id, origin, targets: [{ ip: '1.1.1.1', label: null, ports: [443] }], icmp: false, authorization: auth }), /privada/);

  const started = await svc.startIsolation({ networkId: net.id, origin, targets: [{ ip: '192.168.0.20', label: 'NAS', ports: [445, 22] }], icmp: false, authorization: auth });
  assert.equal(started.probes, 2);
  assert.equal(svc.getState().running.kind, 'isolation');
  await assert.rejects(svc.start({ networkId: net.id, scope: ['192.168.50.0/24'], methods: { icmp: false, tcp: false, dns: false }, authorization: auth, confirmRouted: false }), /verificación de aislamiento en curso/);
  while (!events.some((e) => e.type === 'finished')) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(events.find((e) => e.type === 'finished').kind, 'isolation');
  assert.equal(svc.getState().running, null);

  // La verificación no cuenta como relevamiento.
  assert.equal(repo.listRuns(net.id).length, 0);
  assert.equal(repo.listRuns(net.id, { kind: 'isolation' }).length, 1);
  assert.equal(repo.getNetwork(net.id).lastRunAt, null);
  const actions = repo.listActivity(net.id).map((a) => a.action);
  assert.ok(actions.includes('run-authorized') && actions.includes('run-finished'));

  let sec = svc.getSecurity({ networkId: net.id });
  const breach = sec.findings.find((f) => f.rule === 'isolation-breach');
  assert.equal(breach.certainty, 'confirmed');
  assert.equal(breach.status, 'open');
  assert.equal(sec.isolationRuns[0].origin.subnets[0], '192.168.50.20/24');
  // 15.10.2 (F-D6): el DNS que usaba este equipo queda en el origen de la verificación.
  assert.deepEqual(sec.isolationRuns[0].origin.dnsServers, ['192.168.0.53']);
  assert.deepEqual(sec.guestIsolation.segments, [], 'sin segmentos con uso no confiable no hay análisis de invitados');
  assert.throws(() => svc.setFindingStatus({ findingId: breach.id, status: 'false-positive', note: null }), /falso positivo/);
  svc.setFindingStatus({ findingId: breach.id, status: 'accepted', note: 'Se corrige en la próxima ventana de cambios.' });
  sec = svc.getSecurity({ networkId: net.id });
  const again = sec.findings.find((f) => f.id === breach.id);
  assert.equal(again.status, 'accepted', 'el estado se conserva al repetir el análisis');
  assert.equal(again.statusNote, 'Se corrige en la próxima ventana de cambios.');
  assert.equal(sec.summary.active.high, 1);
  db.close();
});

test('esquemas IPC de seguridad', () => {
  const ok = { networkId: 1, origin: { label: 'Invitados', trust: 'untrusted' }, targets: [{ ip: '10.0.0.1', label: null, ports: [22] }], icmp: true, authorization: { by: 'Ana', note: null, confirmed: true } };
  assert.doesNotThrow(() => SCHEMAS.startIsolation(ok));
  for (const bad of [
    { ...ok, origin: { label: 'x', trust: 'management' } },
    { ...ok, targets: [{ ip: '10.0.0.1;rm', label: null, ports: [22] }] },
    { ...ok, targets: [{ ip: '10.0.0.1', label: null, ports: [22, 22] }] },
    { ...ok, targets: [{ ip: '10.0.0.1', label: null, ports: [70000] }] },
    { ...ok, targets: [] },
    { ...ok, extra: 1 },
  ]) assert.throws(() => SCHEMAS.startIsolation(bad), undefined, JSON.stringify(bad));
  assert.doesNotThrow(() => SCHEMAS.setFindingStatus({ findingId: 1, status: 'resolved', note: null }));
  assert.throws(() => SCHEMAS.setFindingStatus({ findingId: 1, status: 'borrado', note: null }));
});
