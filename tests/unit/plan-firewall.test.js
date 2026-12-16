/**
 * Plan con los firewalls leídos por API (fase 15, bloque 15.10.3): zonas e interfaces que sirven
 * hoy cada segmento propuesto (por sus direcciones, F-D1) y verificaciones previas de las políticas
 * que contradicen la matriz de la propuesta, sin comandos (N-D6). El firewall es una muestra
 * sintética, no capturada de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymize, buildPlan } from '../../src/services/topology/plan.js';
import { simulateProposal } from '../../src/services/topology/simulation.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { BUILTIN_PROFILES, priorityTemplate, suggestAddressing, suggestAssignment, validateProposal } from '../../src/services/topology/planner.js';
import { blocksToMarkdown, documentBlocks } from '../../src/reports/topology.js';

const profiles = BUILTIN_PROFILES;
const dev = (o) => ({ id: 1, identity: `ip:${o.ip}`, ip: '192.168.0.10', mac: null, macRandom: false, hostname: null, lastRunId: 1, lastSeenAt: '2026-12-10T10:00:00.000Z', inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', userType: null, userCriticality: null, userName: null, evidence: [], openPorts: [], ...o });
const run = { id: 1, kind: 'discovery', startedAt: '2026-12-10T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };
const devices = [
  dev({ id: 1, ip: '192.168.0.1', mac: '00:00:5E:00:53:01', hostname: 'router.lan', inferredType: 'router', inferredTypeCertainty: 'confirmed', openPorts: [53, 80, 443] }),
  dev({ id: 2, ip: '192.168.0.10', mac: '00:00:5E:00:53:02', inferredType: 'workstation' }),
  dev({ id: 3, ip: '192.168.0.20', mac: '00:00:5E:00:53:03', userName: 'NAS Contable', userType: 'server', openPorts: [445] }),
];
const network = { id: 1, name: 'Oficina Central', client: null, location: null };

const policy = (order, id, name, from, to, o = {}) => ({ order, id, name, global: false, fromZones: [from], toZones: [to], sources: ['all'], destinations: ['all'], services: ['ALL'], action: 'permit', vendorAction: 'accept', enabled: true, log: true, nat: false, ...o });
// Segmentos propuestos (plantilla por prioridad): Administración 10.20.3.0/26, Servidores críticos
// 10.20.3.64/26, Usuarios 10.20.2.0/24, Invitados 10.20.0.0/23.
const firewall = {
  ip: '10.20.2.1',
  name: 'fw-central',
  interfaces: [],
  addresses: [],
  readings: { api: { observedAt: '2026-12-16T10:00:00.000Z', vdom: 'root' } },
  firewall: {
    zones: [
      { name: 'zona-lan', interfaces: ['port1'] },
      { name: 'zona-inv', interfaces: ['port2'] },
      { name: 'zona-srv', interfaces: ['port3'] },
    ],
    addresses: [
      { interface: 'port1', ip: '10.20.2.1', prefix: 24 },
      { interface: 'port2', ip: '10.20.0.1', prefix: 23 },
      { interface: 'port3', ip: '10.20.3.65', prefix: 26 },
    ],
    policies: [
      policy(1, 1, 'inv-a-srv', 'zona-inv', 'zona-srv'),
      policy(2, 2, 'lan-a-srv', 'zona-lan', 'zona-srv'),
      policy(3, 3, 'corte-lan-srv', 'zona-lan', 'zona-srv', { action: 'deny', vendorAction: 'deny' }),
      policy(4, 4, 'vieja', 'zona-inv', 'zona-lan', { enabled: false }),
      policy(5, 5, 'inv-a-lan-obj', 'zona-inv', 'zona-lan', { sources: ['grupo-invitados'] }),
      policy(6, 6, 'lan-a-wan', 'zona-lan', 'wan1'),
    ],
    sources: ['/api/v2/cmdb/firewall/policy'],
  },
};

function plan(intel) {
  const segmentation = analyzeSegmentation({ devices, runs: [run], stored: [] });
  const current = segmentation.segments.map((s) => ({ cidr: s.cidr, name: s.name }));
  let doc = priorityTemplate(profiles);
  doc = suggestAssignment(doc, { devices, profiles }).document;
  doc = suggestAddressing(doc, { base: '10.20.0.0/16', current, profiles }).document;
  const validation = validateProposal(doc, { current, devices, profiles });
  const simulation = simulateProposal(doc, { devices, segmentation, profiles, validation, basedOnRun: run });
  return buildPlan({ network, proposal: { id: 1, name: 'Separar invitados', version: 1, document: doc, note: null }, simulation, segmentation, devices, profiles, generatedAt: '2026-12-16T12:00:00.000Z', appVersion: '1.7.0', intel });
}

test('sin firewalls leídos por API, el plan no cambia', () => {
  const p = plan(null);
  assert.deepEqual(p.changes.firewall, { available: false, devices: [] });
  assert.ok(!p.steps.some((s) => s.title === 'Revisar las políticas actuales del firewall'));
  assert.ok(!p.limitations.some((t) => /zonas del firewall/.test(t)));
});

test('zonas e interfaces que sirven hoy cada segmento propuesto, por sus direcciones', () => {
  const p = plan({ devices: [firewall] });
  const [f] = p.changes.firewall.devices;
  assert.equal(f.label, 'fw-central (VDOM root)');
  const byName = new Map(f.segments.map((x) => [x.name, x.zones]));
  assert.deepEqual(byName.get('Usuarios'), [{ name: 'zona-lan', interfaces: ['port1'] }]);
  assert.deepEqual(byName.get('Invitados'), [{ name: 'zona-inv', interfaces: ['port2'] }]);
  assert.deepEqual(byName.get('Servidores críticos'), [{ name: 'zona-srv', interfaces: ['port3'] }]);
  assert.deepEqual(byName.get('Administración'), [], 'ninguna interfaz tiene hoy una dirección en su subred');
  assert.ok(p.changes.routers.items.some((t) => t === 'fw-central (VDOM root): «Administración» no tiene hoy ninguna interfaz con una dirección en su subred: hay que crearla.'));
  assert.ok(p.changes.routers.items.some((t) => t === 'fw-central (VDOM root): «Usuarios» lo sirve hoy la zona «zona-lan» (port1).'));
  assert.ok(p.limitations.some((t) => /no por su nombre/.test(t)));
});

test('verificaciones previas: políticas que contradicen la matriz, sin comandos', () => {
  const p = plan({ devices: [firewall] });
  const checks = p.changes.firewall.devices[0].prechecks;
  const of = (id) => checks.filter((c) => c.policy.id === id).map((c) => c.kind);
  assert.deepEqual(of(1), ['permit-outside-matrix'], 'invitados → servidores no está en la matriz');
  assert.deepEqual(of(2), ['permit-wider-services'], 'la matriz permite solo HTTPS y SMB');
  assert.deepEqual(of(3), ['deny-blocks-matrix']);
  assert.deepEqual(of(4), [], 'deshabilitada');
  assert.deepEqual(of(5), ['permit-outside-matrix']);
  assert.deepEqual(of(6), [], 'hacia una interfaz sin segmento propuesto');
  assert.match(checks.find((c) => c.policy.id === 1).text, /^la política «inv-a-srv» \(id 1\) acepta «Invitados» → «Servidores críticos», que la matriz de la propuesta no permite: revisarla antes de aplicar\.$/);
  assert.match(checks.find((c) => c.policy.id === 2).text, /cualquier servicio en «Usuarios» → «Servidores críticos»; la matriz permite solo HTTPS, Archivos \(SMB\)/);
  assert.match(checks.find((c) => c.policy.id === 5).text, /objetos que no se leyeron: la comparación es por zonas/);
  const step = p.steps.find((s) => s.title === 'Revisar las políticas actuales del firewall');
  assert.equal(step.phase, 'preparation');
  assert.equal(step.items.length, 4);
  assert.ok(step.items.every((t) => t.startsWith('fw-central (VDOM root): ')));
  // Neutral respecto del fabricante (N-D6): ningún comando en lo que agrega.
  assert.ok(!JSON.stringify(p.changes.firewall).match(/\b(set|config|edit|commit)\b /));
});

test('el informe del plan muestra las zonas por segmento y las verificaciones; la anonimización quita zonas y políticas', () => {
  const p = plan({ devices: [firewall] });
  const md = blocksToMarkdown(documentBlocks(p));
  assert.match(md, /Firewall fw-central \(VDOM root\) \(leído por API\)/);
  assert.match(md, /Ninguna: hay que crearla/);
  assert.match(md, /revisarla antes de aplicar/);
  const anon = anonymize(p, { names: ['fw-central'], aliases: [['zona-lan', '[zona 1]'], ['inv-a-srv', '[política 1]']] });
  const text = JSON.stringify(anon);
  assert.ok(!text.includes('zona-lan') && !text.includes('inv-a-srv') && !text.includes('fw-central'));
  assert.match(text, /\[zona 1\]/);
});
