/**
 * Fase 12, bloque 9: plan de implementación y exportación (§3.8 y §5).
 * Contenido y orden del plan, anonimización, formatos (HTML, Markdown, CSV, JSON) con su
 * escape, servicio (generación desde la versión aceptada, registro, exportaciones) y esquemas IPC.
 * Los escenarios son datos de prueba declarados aquí.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANONYMOUS_NETWORK, PLAN_NOTICE, anonymize, buildArchitecture, buildPlan } from '../../src/services/topology/plan.js';
import { simulateProposal } from '../../src/services/topology/simulation.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { BUILTIN_PROFILES, priorityTemplate, suggestAddressing, suggestAssignment, validateProposal } from '../../src/services/topology/planner.js';
import { blocksToHtml, blocksToMarkdown, documentBlocks, exportTable, mdEscape, topologyFileName } from '../../src/reports/topology.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createTopologyService } from '../../src/main/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const profiles = BUILTIN_PROFILES;
const dev = (o) => ({ id: 1, identity: `ip:${o.ip}`, ip: '192.168.0.10', mac: null, macRandom: false, hostname: null, lastRunId: 1, lastSeenAt: '2026-12-10T10:00:00.000Z', inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', userType: null, userCriticality: null, userName: null, evidence: [], openPorts: [], ...o });
const run = { id: 1, kind: 'discovery', startedAt: '2026-12-10T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };
const devices = [
  dev({ id: 1, ip: '192.168.0.1', mac: '00:00:5E:00:53:01', hostname: 'router.lan', inferredType: 'router', inferredTypeCertainty: 'confirmed', openPorts: [53, 80, 443] }),
  dev({ id: 2, ip: '192.168.0.10', mac: '00:00:5E:00:53:02', inferredType: 'workstation' }),
  dev({ id: 3, ip: '192.168.0.20', mac: '00:00:5E:00:53:03', userName: 'NAS Contable', userType: 'server', openPorts: [445] }),
  dev({ id: 4, ip: '192.168.0.5', inferredType: 'workstation', evidence: [{ kind: 'self', detail: 'este equipo', supports: null, certainty: 'confirmed' }] }),
];
const network = { id: 1, name: 'Oficina Central', client: 'ACME SA', location: 'Montevideo' };

function scenario() {
  const segmentation = analyzeSegmentation({ devices, runs: [run], stored: [] });
  const current = segmentation.segments.map((s) => ({ cidr: s.cidr, name: s.name }));
  let doc = priorityTemplate(profiles);
  doc = suggestAssignment(doc, { devices, profiles }).document;
  doc = suggestAddressing(doc, { base: '10.20.0.0/16', current, profiles }).document;
  const validation = validateProposal(doc, { current, devices, profiles });
  const simulation = simulateProposal(doc, { devices, segmentation, profiles, validation, basedOnRun: run });
  const plan = buildPlan({ network, proposal: { id: 1, name: 'Separar invitados', version: 2, document: doc, note: null }, simulation, segmentation, devices, profiles, generatedAt: '2026-12-10T12:00:00.000Z', appVersion: '1.2.0' });
  return { doc, segmentation, simulation, plan };
}

test('plan: secciones de §3.8, aviso de revisión técnica y datos de la propuesta', () => {
  const { plan } = scenario();
  assert.equal(plan.notice, PLAN_NOTICE);
  assert.match(plan.notice, /requiere revisión técnica/);
  for (const k of ['current', 'proposed', 'vlans', 'addressing', 'affected', 'changes', 'steps', 'tests', 'rollback', 'limitations']) assert.ok(plan[k], k);
  assert.deepEqual(plan.vlans.map((v) => v.id), [10, 20, 40, 80]);
  assert.deepEqual(plan.addressing.find((a) => a.segment === 'Usuarios'), { segment: 'Usuarios', vlanId: 40, subnet: '10.20.2.0/24', mask: '255.255.255.0', gateway: '10.20.2.1', firstHost: '10.20.2.1', lastHost: '10.20.2.254', usable: 254, assigned: 2, ipv6: null });
  const nas = plan.affected.find((a) => a.id === 3);
  assert.deepEqual([nas.ip, nas.from, nas.to, nas.readdress, nas.staticLikely], ['192.168.0.20', '192.168.0.0/24', 'Servidores críticos', true, true], 'la dirección de hoy queda para el rollback');
  assert.equal(plan.changes.guestSsid.length, 1);
  assert.ok(plan.changes.routers.items.some((t) => /reglas de transición/.test(t)));
  assert.ok(plan.tests.some((t) => t.id === 'isolation:seg-4' && /verificación de aislamiento/.test(t.how)), 'aislamiento de invitados');
  assert.ok(plan.tests.some((t) => t.id === 'client-isolation:seg-4'));
});

test('plan: orden que minimiza cortes (lo que no corta primero, críticos al final, transición y retiro al cierre)', () => {
  const { plan } = scenario();
  const phases = plan.steps.map((s) => s.phase);
  const order = ['preparation', 'build', 'migrate', 'enforce', 'cleanup'];
  assert.deepEqual(phases, [...phases].sort((a, b) => order.indexOf(a) - order.indexOf(b)), 'las fases van en orden');
  assert.ok(plan.steps.filter((s) => s.phase !== 'migrate' && s.phase !== 'enforce').every((s) => s.impact === 'none'));
  const migrate = plan.steps.filter((s) => s.phase === 'migrate').map((s) => s.title);
  assert.ok(migrate.indexOf('Migrar «Usuarios» (interno)') < migrate.indexOf('Migrar «Servidores críticos» (crítico)'));
  assert.ok(plan.steps.some((s) => s.title === 'Asegurar el acceso de administración'), 'este equipo cambia de segmento');
  assert.deepEqual(plan.steps.slice(-4).map((s) => s.title), ['Quitar las reglas de transición', 'Verificar el aislamiento', 'Retirar lo anterior', 'Relevar de nuevo']);
  assert.ok(plan.rollback.some((r) => /dirección anterior/.test(r.detail)));
});

test('plan: neutral respecto del fabricante, sin comandos', () => {
  const md = blocksToMarkdown(documentBlocks(scenario().plan));
  for (const re of [/switchport/i, /\bconf(igure)? t(erminal)?\b/i, /\bset interfaces\b/i, /ip helper-address/i, /\bvlan database\b/i, /\/interface /i, /\bnmcli\b|\bnetsh\b/i]) assert.doesNotMatch(md, re);
});

test('anonimizar: sin MAC, nombres, cliente ni nombre de la red; las IP y los segmentos quedan', () => {
  const { plan } = scenario();
  const anon = anonymize(plan, { names: devices.flatMap((d) => [d.userName, d.hostname]), networkName: network.name, extra: [network.client, network.location] });
  const text = JSON.stringify(anon) + blocksToMarkdown(documentBlocks(anon));
  for (const s of ['00:00:5E', 'NAS Contable', 'router.lan', 'ACME', 'Montevideo', 'Oficina Central']) assert.ok(!text.includes(s), s);
  assert.equal(anon.network.name, ANONYMOUS_NETWORK);
  assert.ok(text.includes('192.168.0.20') && text.includes('Servidores críticos'));
  assert.equal(anon.affected.find((a) => a.id === 3).deviceName, null);
  assert.ok(plan.affected.find((a) => a.id === 3).deviceName, 'el original no cambia');
});

test('arquitectura: estado actual y, opcionalmente, la propuesta', () => {
  const { doc, segmentation } = scenario();
  const a = buildArchitecture({ network, segmentation, devices, generatedAt: '2026-12-10T12:00:00.000Z', appVersion: '1.2.0' });
  assert.equal(a.proposal, null);
  assert.equal(a.current.segments[0].cidr, '192.168.0.0/24');
  assert.deepEqual(a.current.infrastructure.map((d) => d.ip), ['192.168.0.1']);
  const b = buildArchitecture({ network, segmentation, devices, profiles, proposal: { name: 'P', version: 2, accepted: true, document: doc }, generatedAt: '2026-12-10T12:00:00.000Z', appVersion: '1.2.0' });
  assert.equal(b.proposal.segments.length, 4);
  assert.match(blocksToMarkdown(documentBlocks(b)), /## Arquitectura propuesta: «P», versión 2 \(aceptada\)/);
});

test('formatos: el texto del usuario no se interpreta como HTML ni como formato Markdown', () => {
  const { plan } = scenario();
  plan.proposed.rules[0].justification = 'Ver <script>alert(1)</script> | **todo** # [x](http://e)';
  const blocks = documentBlocks(plan);
  const html = blocksToHtml(blocks, {});
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  const md = blocksToMarkdown(blocks);
  const row = md.split('\n').find((l) => l.includes('alert(1)'));
  assert.equal(row.split(/(?<!\\)\|/).length - 2, 4, 'la tabla conserva sus 4 columnas');
  assert.ok(row.includes('\\<script\\>') && row.includes('\\*\\*todo\\*\\*') && row.includes('\\[x\\]'));
  assert.equal(mdEscape('1. uno'), '1\\. uno');
  assert.equal(mdEscape('192.168.0.1'), '192.168.0.1');
});

test('tablas: CSV con protección contra fórmulas, JSON con limitaciones, PDF escapado', () => {
  const rows = [{ ip: '10.0.0.1', mac: null, hostname: '=HYPERLINK("x")', inferredType: 'server', inferredTypeCertainty: 'probable', openPorts: [22, 445], firstSeenAt: '2026-12-10T10:00:00.000Z', lastSeenAt: '2026-12-10T10:00:00.000Z' }];
  const meta = { appVersion: '1.2.0', exportedAt: '2026-12-10T12:00:00.000Z', timeZone: 'UTC', network: { name: 'Casa' }, anonymized: false };
  const csv = exportTable('inventory', rows, { format: 'csv-es', meta });
  assert.ok(csv.startsWith('﻿IP;MAC;'));
  assert.ok(csv.includes(`;"'=HYPERLINK(""x"")";`));
  assert.ok(csv.includes(';22 445;'));
  const json = JSON.parse(exportTable('inventory', rows, { format: 'json', meta }));
  assert.equal(json.rows[0].Tipo, 'Servidor');
  assert.ok(json.limitations.length);
  const html = exportTable('matrix', [{ from: 'A', to: 'B', services: ['SSH'], justification: '<b>x</b>' }], { format: 'pdf', meta });
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.equal(topologyFileName('plan', 'Oficina / Central', 'markdown', new Date('2026-12-10T00:00:00Z')), 'v-raptor-plan-Oficina-Central-2026-12-10.md');
});

function service() {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const files = {};
  let cancel = false;
  const svc = createTopologyService({
    exec: {},
    jobs: {},
    repo,
    networkInfo: { getSnapshot: async () => ({ adapters: [] }) },
    broadcast: () => {},
    now: () => new Date('2026-12-10T12:00:00.000Z'),
    appVersion: '1.2.0',
    timeZone: 'UTC',
    chooseSavePath: async ({ defaultName }) => (cancel ? null : defaultName),
    writeFile: async (f, d) => {
      files[f] = String(d);
    },
    renderPdf: async (html) => Buffer.from(`PDF:${html}`),
  });
  const net = repo.createNetwork({ name: 'Oficina Central', client: 'ACME SA' });
  const at = run.startedAt;
  repo.saveRun(
    { networkId: net.id, startedAt: at, durationMs: 1, status: 'completed', scope: run.scope, addressCount: 254, methods: run.methods, authorizedBy: 'x', details: run.details },
    {
      observations: [{ observedAt: at, method: 'tcp', ip: '192.168.0.20', mac: null, hostname: null, data: { port: 445, state: 'open' } }],
      devices: [
        { ip: '192.168.0.1', mac: '00:00:5E:00:53:01', macRandom: false, hostname: 'router.lan', type: 'router', typeCertainty: 'confirmed', os: null, osCertainty: null, evidence: [] },
        { ip: '192.168.0.20', mac: '00:00:5E:00:53:02', macRandom: false, hostname: 'nas-contable', type: 'server', typeCertainty: 'probable', os: null, osCertainty: null, evidence: [] },
      ],
    },
  );
  return { db, repo, svc, net, files, setCancel: (v) => (cancel = v) };
}

test('servicio: el plan sale de la versión aceptada, se guarda, se registra y se exporta sin tocar lo observado', async () => {
  const { db, repo, svc, net, files, setCancel } = service();
  const observed = () => JSON.stringify([repo.listDevices(net.id), repo.listRuns(net.id), db.prepare('SELECT * FROM observations ORDER BY id').all()]);
  const before = observed();
  const p = svc.createProposal({ networkId: net.id, name: 'Separar', description: null, start: 'template' });
  const id = p.proposal.id;
  assert.throws(() => svc.generatePlan({ proposalId: id }), /versión aceptada/);
  let d = svc.suggestAssignment({ networkId: net.id, document: p.version.document }).document;
  d = svc.suggestAddressing({ networkId: net.id, document: d, base: '10.20.0.0/16' }).document;
  svc.saveProposalVersion({ proposalId: id, document: d, note: null });
  svc.acceptProposal({ proposalId: id, version: 2, acknowledgeWarnings: true });

  const plan = svc.generatePlan({ proposalId: id });
  assert.equal(plan.version, 2);
  assert.equal(plan.document.kind, 'plan');
  assert.equal(svc.listPlans({ networkId: net.id }).length, 1);
  const opened = svc.getPlan({ planId: plan.id });
  assert.equal(opened.blocks[0].text, plan.title);
  assert.ok(opened.blocks.some((b) => b.notice));
  assert.equal(repo.listActivity(net.id)[0].action, 'plan-generated');
  assert.throws(() => db.prepare('UPDATE activity_log SET action = ? WHERE id = 1').run('export'), /no se modifica/);

  assert.deepEqual(await svc.exportPlan({ planId: plan.id, format: 'markdown', anonymize: true }), { saved: true, fileName: 'v-raptor-plan-red-2026-12-10.md' });
  const md = files['v-raptor-plan-red-2026-12-10.md'];
  assert.ok(md.startsWith('# Plan de implementación') && !/nas-contable|ACME|00:00:5E/.test(md));
  await svc.exportPlan({ planId: plan.id, format: 'pdf', anonymize: false });
  assert.ok(files['v-raptor-plan-Oficina-Central-2026-12-10.pdf'].startsWith('PDF:<!doctype html>'));
  await svc.exportPlan({ planId: plan.id, format: 'json', anonymize: false });
  assert.equal(JSON.parse(files['v-raptor-plan-Oficina-Central-2026-12-10.json']).generator.version, '1.2.0');
  await svc.exportArchitecture({ networkId: net.id, proposalId: null, version: null, format: 'markdown', anonymize: false });
  assert.match(files['v-raptor-arquitectura-Oficina-Central-2026-12-10.md'], /^# Arquitectura de la red Oficina Central/);
  for (const kind of ['inventory', 'findings', 'vlans', 'addressing', 'matrix']) await svc.exportTable({ networkId: net.id, kind, proposalId: id, version: null, format: 'csv', anonymize: false });
  assert.match(files['v-raptor-vlan-Oficina-Central-2026-12-10.csv'], /^﻿VLAN,Nombre,Subred/);
  assert.match(files['v-raptor-hallazgos-Oficina-Central-2026-12-10.csv'], /Propuesta «Separar», versión 2|Red actual/);
  await assert.rejects(svc.exportTable({ networkId: net.id, kind: 'vlans', proposalId: null, version: null, format: 'csv', anonymize: false }), /Elija una propuesta/);
  setCancel(true);
  assert.deepEqual(await svc.exportPlan({ planId: plan.id, format: 'pdf', anonymize: false }), { saved: false });

  const exports = repo.listActivity(net.id).filter((a) => a.action === 'export');
  assert.equal(exports.length, 9, 'cada archivo guardado queda registrado; la cancelada no');
  assert.equal(exports.at(-1).detail.anonymized, true);
  assert.equal(observed(), before, 'nada de lo observado cambió');
  db.close();
});

test('esquemas IPC del plan y de las exportaciones', () => {
  assert.doesNotThrow(() => SCHEMAS.generatePlan({ proposalId: 1 }));
  assert.doesNotThrow(() => SCHEMAS.exportPlan({ planId: 1, format: 'markdown', anonymize: true }));
  assert.doesNotThrow(() => SCHEMAS.exportArchitecture({ networkId: 1, proposalId: null, version: null, format: 'pdf', anonymize: false }));
  assert.doesNotThrow(() => SCHEMAS.exportTable({ networkId: 1, kind: 'inventory', proposalId: null, version: null, format: 'csv-es', anonymize: false }));
  for (const bad of [
    () => SCHEMAS.exportPlan({ planId: 1, format: 'docx', anonymize: false }),
    () => SCHEMAS.exportPlan({ planId: 1, format: 'pdf', anonymize: false, path: 'C:/x.pdf' }),
    () => SCHEMAS.exportTable({ networkId: 1, kind: 'passwords', proposalId: null, version: null, format: 'csv', anonymize: false }),
    () => SCHEMAS.exportTable({ networkId: 1, kind: 'inventory', proposalId: null, version: null, format: 'markdown', anonymize: false }),
    () => SCHEMAS.exportArchitecture({ networkId: 1, proposalId: null, version: null, format: 'csv', anonymize: false }),
    () => SCHEMAS.getPlan({ planId: 0 }),
  ]) assert.throws(bad, (e) => e.code === 'E_INVALID_ARG', bad.toString());
});
