/**
 * Zonas, políticas y aislamiento de invitados en las exportaciones y en el informe para el cliente,
 * con la anonimización de los nombres de zonas y políticas (fase 15, bloque 15.10.3). El firewall es
 * una muestra sintética, no capturada de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../src/renderer/js/lib/labels.js';
import { analyzeFirewalls, UNEVALUATED } from '../../src/services/intel/firewall.js';
import { GUEST_RESULTS } from '../../src/services/topology/guest-isolation.js';
import { firewallAliases, firewallRows, guestRows } from '../../src/main/topology.js';
import { anonymize } from '../../src/services/topology/plan.js';
import { INTEL_LABEL, TABLE_KINDS, blocksToMarkdown, exportTable } from '../../src/reports/topology.js';
import { buildClientReport, clientReportBlocks, defaultOptions } from '../../src/services/report/client-report.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const policy = (order, id, name, from, to, o = {}) => ({ order, id, name, global: false, fromZones: [from], toZones: [to], sources: ['all'], destinations: ['all'], services: ['ALL'], action: 'permit', vendorAction: 'accept', enabled: true, log: true, nat: false, ...o });
const device = {
  ip: '10.0.0.1',
  name: 'fw-sede',
  interfaces: [],
  addresses: [],
  readings: { api: { observedAt: '2026-12-16T10:00:00.000Z', vdom: 'root' } },
  firewall: {
    zones: [
      { name: 'lan', interfaces: ['port1'] },
      { name: 'invitados', interfaces: ['port2'] },
    ],
    addresses: [
      { interface: 'port1', ip: '10.0.0.1', prefix: 24 },
      { interface: 'port2', ip: '10.0.50.1', prefix: 24 },
    ],
    policies: [
      policy(1, 1, 'invitados-a-lan', 'invitados', 'lan', { services: ['HTTPS'] }),
      policy(2, 2, 'corte', 'invitados', 'lan', { action: 'deny', vendorAction: 'deny', log: false }),
      policy(3, 3, 'apagada', 'lan', 'invitados', { enabled: false }),
    ],
  },
};
const segments = [
  { id: 's1', cidr: '10.0.0.0/24', name: 'Oficina', profileKey: 'users' },
  { id: 's2', cidr: '10.0.50.0/24', name: 'Invitados', profileKey: 'guests' },
];
const profiles = [
  { key: 'users', defaults: { trust: 'internal' } },
  { key: 'guests', defaults: { trust: 'untrusted' } },
];
const meta = { appVersion: '1.7.0', exportedAt: '2026-12-16T12:00:00.000Z', timeZone: 'UTC', network: { name: 'Red de prueba' }, anonymized: false };
const rows = () => firewallRows(analyzeFirewalls({ devices: [device] }, { segments, profiles }));
const guest = {
  segments: [
    {
      segment: { id: 's2', cidr: '10.0.50.0/24', name: 'Invitados', profileKey: 'guests', vlan: null },
      result: { state: 'config-allows', notes: ['Sin prueba activa no se afirma que el segmento esté aislado: tener VLAN o zonas distintas no lo prueba.'] },
      layers: {
        observed: [{ kind: 'policy-internal', text: 'Política 1 «invitados-a-lan» de fw-sede: acepta hacia Oficina (10.0.0.0/24).' }],
        inferred: [{ kind: 'x', text: 'La configuración permite acceso desde invitados a la red interna.' }],
        recommended: [{ kind: 'profile', text: 'Perfil «Invitados»: sin acceso a la red interna.' }],
        test: { done: false, text: 'Sin prueba: no hay una verificación de aislamiento desde esta subred con confianza «no confiable».', dependencies: [] },
      },
    },
  ],
  limitations: [],
};

test('etiquetas del firewall y del aislamiento: cubren los valores del servicio y coinciden con la interfaz', () => {
  for (const r of GUEST_RESULTS) assert.equal(INTEL_LABEL.guestResult[r], L.GUEST_RESULT[r][0], r);
  assert.deepEqual(INTEL_LABEL.fwUnevaluated, { ...UNEVALUATED });
  for (const [k, [t]] of Object.entries(L.FW_EVALUATION)) assert.equal(INTEL_LABEL.fwEvaluation[k], t);
  for (const [k, [t]] of Object.entries(L.FW_ACTION)) assert.equal(INTEL_LABEL.fwAction[k], t);
});

test('filas de zonas y políticas: con sus segmentos, su estado y su evaluación', () => {
  const { zones, policies } = rows();
  assert.deepEqual(zones.map((z) => [z.zone, z.interfaces[0].addresses[0], z.segments[0]]), [
    ['lan', '10.0.0.1/24', 'Oficina (10.0.0.0/24)'],
    ['invitados', '10.0.50.1/24', 'Invitados (10.0.50.0/24)'],
  ]);
  assert.equal(zones[0].vdom, 'root');
  assert.deepEqual(policies.map((p) => [p.order, p.name, p.evaluation]), [
    [1, 'invitados-a-lan', 'manual'],
    [2, 'corte', 'evaluated'],
    [3, 'apagada', 'evaluated'],
  ]);
  const csv = exportTable('fw-policies', policies, { format: 'csv', meta });
  assert.match(csv, /Revisar a mano: objetos de servicio/);
  assert.match(csv, /Deshabilitada/);
  const zcsv = exportTable('fw-zones', zones, { format: 'csv', meta });
  assert.match(zcsv, /port1 \(10\.0\.0\.1\/24\)/);
});

test('tabla del aislamiento de invitados: el resultado y las cuatro capas', () => {
  const g = guestRows(guest);
  const json = JSON.parse(exportTable('guest-isolation', g, { format: 'json', meta }));
  const [row] = json.rows;
  assert.equal(row.Resultado, 'La configuración permite acceso interno, sin prueba');
  assert.match(row['Configuración observada'], /invitados-a-lan/);
  assert.match(row['Prueba activa'], /^Sin prueba/);
  assert.match(row.Notas, /no lo prueba/);
});

test('tipos exportables y esquema IPC: zonas, políticas y aislamiento de invitados', () => {
  for (const kind of ['fw-zones', 'fw-policies', 'guest-isolation']) {
    assert.ok(TABLE_KINDS.includes(kind), kind);
    assert.doesNotThrow(() => SCHEMAS.exportTable({ networkId: 1, kind, proposalId: null, version: null, format: 'pdf', anonymize: true }));
  }
});

test('anonimización: los nombres de zonas y políticas pasan a «[zona N]» y «[política N]», sin tocar otros textos', () => {
  const aliases = firewallAliases([device]);
  assert.deepEqual(aliases, [
    ['lan', '[zona 1]'],
    ['invitados', '[zona 2]'],
    ['invitados-a-lan', '[política 1]'],
    ['corte', '[política 2]'],
    ['apagada', '[política 3]'],
  ]);
  const r = rows();
  const anon = anonymize({ ...r, guest: guestRows(guest), text: 'El plan de la lan: «lan» y «invitados-a-lan».' }, { names: ['fw-sede'], exact: aliases });
  const text = JSON.stringify(anon);
  for (const name of ['"lan"', '«lan»', '"invitados"', 'invitados-a-lan', '"corte"', 'fw-sede']) assert.ok(!text.includes(name), name);
  assert.equal(anon.text, 'El plan de la lan: «[zona 1]» y «[política 1]».', 'solo el valor completo o entre comillas angulares');
  assert.deepEqual(anon.zones.map((z) => z.zone), ['[zona 1]', '[zona 2]']);
  assert.deepEqual(anon.policies[0].fromZones, ['[zona 2]']);
  assert.equal(anon.policies[0].deviceName, null);
  assert.match(anon.guest[0].observed[0].text, /«\[política 1\]»/);
});

test('informe para el cliente: zonas y políticas en Inventario, aislamiento de invitados en Seguridad', () => {
  const r = rows();
  const doc = buildClientReport({
    network: { name: 'Red de prueba', client: null, location: null },
    author: null,
    generatedAt: '2026-12-16T12:00:00.000Z',
    appVersion: '1.7.0',
    timeZone: 'UTC',
    options: defaultOptions(),
    conclusions: null,
    data: {
      inventory: { lastRun: { startedAt: '2026-12-16T09:00:00.000Z' }, deviceCount: 3, segmentCount: 2, typeCounts: {}, architecture: null, intel: { devices: [], discrepancies: [], ...r } },
      findings: [],
      guestIsolation: guestRows(guest),
      events: [],
      wifi: null,
      performance: { internet: [], lan: [], diag: [] },
      proposal: null,
    },
  });
  assert.equal(doc.sections.find((s) => s.key === 'security').status, 'included', 'el aislamiento de invitados alcanza para incluir Seguridad');
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /Zonas de firewall \(API\)/);
  assert.match(md, /Políticas de firewall \(API\)/);
  assert.match(md, /Revisar a mano: objetos de servicio/);
  assert.match(md, /Aislamiento de invitados/);
  assert.match(md, /Invitados \(10\.0\.50\.0\/24\): La configuración permite acceso interno, sin prueba/);
  assert.match(md, /Prueba activa: Sin prueba/);
});
