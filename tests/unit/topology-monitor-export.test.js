/**
 * Fase 13, bloque 13.5: reglas de Seguridad del monitoreo (equipo desconocido en un segmento
 * crítico o de gestión; cambio de MAC en un gateway) y exportación de la comparación y de la línea
 * base, con la anonimización. Los escenarios son datos de prueba declarados aquí.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCurrentSecurity, SECURITY_RULES } from '../../src/services/topology/security.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { exportComparison, exportTable, TABLE_KINDS } from '../../src/reports/topology.js';
import { anonymize } from '../../src/services/topology/plan.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';

const run = { id: 1, kind: 'discovery', startedAt: '2026-12-10T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };
const dev = (o) => ({ id: 1, identity: `ip:${o.ip}`, mac: null, macRandom: false, hostname: null, lastRunId: 1, lastSeenAt: run.startedAt, inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', userType: null, userCriticality: null, userName: null, evidence: [], openPorts: [], monitor: { approved: true, isNew: false, changes: [] }, ...o });
const mgmt = { id: 7, cidr: '192.168.10.0/24', origin: 'user', gateway: null, profileKey: 'management', name: 'Gestión', vlanId: 10, vlanOrigin: 'user', notes: null };
const analyze = (devices, stored = [mgmt]) => analyzeCurrentSecurity({ devices, segmentation: analyzeSegmentation({ devices, runs: [run], stored }), runs: [run] });
const byRule = (list, rule) => list.filter((f) => f.rule === rule);

test('seguridad: equipo desconocido en un segmento de gestión (alta, confirmado); sin línea base, nada', () => {
  const devices = [
    dev({ id: 1, ip: '192.168.10.5', monitor: { approved: false, isNew: true, changes: [] } }),
    dev({ id: 2, ip: '192.168.10.6' }),
    dev({ id: 3, ip: '192.168.0.20', monitor: { approved: false, isNew: false, changes: [] } }),
  ];
  const [f] = byRule(analyze(devices), 'unknown-in-critical-segment');
  assert.ok(f, 'hallazgo en el segmento de gestión');
  assert.deepEqual([f.severity, f.certainty, f.refs.devices], ['high', 'confirmed', [1]]);
  assert.match(f.evidence[0], /192\.168\.10\.5.*apareció en el último relevamiento/);
  assert.match(f.limitations, /no que sea malicioso/);
  assert.equal(byRule(analyze(devices, [{ ...mgmt, profileKey: 'users' }]), 'unknown-in-critical-segment').length, 0, 'segmento de usuarios: no aplica');
  const noBaseline = devices.map((d) => ({ ...d, monitor: { ...d.monitor, approved: null } }));
  assert.equal(byRule(analyze(noBaseline), 'unknown-in-critical-segment').length, 0, 'sin línea base no hay desconocidos');
  assert.equal(SECURITY_RULES['unknown-in-critical-segment'], 'Equipos desconocidos en un segmento crítico o de gestión');
});

test('seguridad: cambio de MAC en un gateway (alta, probable); en otro equipo, no', () => {
  const change = { kind: 'mac-changed', certainty: 'confirmed', review: true, detail: 'La IP 192.168.0.1 tenía la MAC 00:00:5E:00:53:03 y ahora tiene 00:00:5E:00:53:AA.', before: { mac: '00:00:5E:00:53:03' }, after: { mac: '00:00:5E:00:53:AA' } };
  const devices = [dev({ id: 1, ip: '192.168.0.1', mac: '00:00:5E:00:53:AA', monitor: { approved: true, isNew: false, changes: [{ ...change, gateway: true }] } }), dev({ id: 2, ip: '192.168.0.30', monitor: { approved: true, isNew: false, changes: [{ ...change, gateway: false }] } })];
  const list = byRule(analyze(devices, []), 'gateway-mac-changed');
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].severity, list[0].certainty, list[0].fingerprint], ['high', 'probable', 'gateway-mac-changed:192.168.0.1:00:00:5E:00:53:03>00:00:5E:00:53:AA']);
  assert.match(list[0].limitations, /reemplazo del router/);
});

const RESULT = {
  available: true,
  before: { id: 1, startedAt: '2026-12-11T13:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: ['192.168.0.0/24'], hostCount: 6 },
  after: { id: 2, startedAt: '2026-12-11T14:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: ['192.168.0.0/24'], hostCount: 7 },
  comparability: { comparable: true, notes: [{ code: 'dns', level: 'warning', text: 'Uno de los dos no consultó el DNS: no se comparan los nombres.' }] },
  changes: [
    { kind: 'new', identity: 'mac:00:00:5E:00:53:77', device: { ip: '192.168.0.77', mac: '00:00:5E:00:53:77', name: 'notebook-ana', approved: false }, certainty: 'confirmed', review: true, detail: '192.168.0.77 (00:00:5E:00:53:77) no se había visto antes en esta red.' },
    { kind: 'missing', identity: 'ip:10.50.0.5', device: { ip: '10.50.0.5', mac: null, name: null, approved: true }, certainty: 'probable', review: false, detail: '10.50.0.5: No respondió en el relevamiento posterior.' },
  ],
  outOfScope: [],
  review: 1,
  unchanged: 5,
  snmp: { available: false, reason: 'Hace falta una lectura SNMP para cada momento' },
};
const meta = { appVersion: '1.4.0', exportedAt: '2026-12-11T15:00:00.000Z', timeZone: 'UTC', network: { name: 'Oficina' }, anonymized: false };

test('exportación de la comparación: CSV, JSON, Markdown y PDF, con la certeza y la comparabilidad', () => {
  const csv = exportComparison(RESULT, { format: 'csv', meta });
  assert.match(csv.split(/\r?\n/)[0], /^﻿?Revisar,Cambio,IP,MAC,Nombre,Línea base,Certeza,Detalle/);
  assert.match(csv, /Sí,Equipo nuevo,192\.168\.0\.77,00:00:5E:00:53:77,notebook-ana,Desconocido,Confirmado/);
  const json = JSON.parse(exportComparison(RESULT, { format: 'json', meta }));
  assert.deepEqual([json.kind, json.count, json.review, json.before.devices, json.after.devices, json.comparable], ['comparison', 2, 1, 6, 7, true]);
  assert.equal(json.rows[1].Certeza, 'Probable');
  assert.match(json.notes[0], /DNS/);
  const md = exportComparison(RESULT, { format: 'markdown', meta });
  for (const s of ['# Cambios entre relevamientos', '## Comparabilidad', 'Aviso: Uno de los dos no consultó el DNS', '2 cambio(s), 1 para revisar. 5 equipo(s) sin cambios.', 'Sin comparación SNMP', '## Limitaciones']) assert.ok(md.includes(s), s);
  const html = exportComparison(RESULT, { format: 'pdf', meta });
  assert.match(html, /<table/);
  assert.ok(!/<script/i.test(html));
});

test('exportación anonimizada: sin MAC ni nombres de equipos ni de la red', () => {
  const anon = anonymize(RESULT, { names: ['notebook-ana'], networkName: 'Oficina' });
  for (const format of ['csv', 'json', 'markdown', 'pdf']) {
    const out = exportComparison(anon, { format, meta: { ...meta, network: { name: 'Red' }, anonymized: true } });
    assert.ok(!/00:00:5E/i.test(out), `${format}: sin MAC`);
    assert.ok(!out.includes('notebook-ana'), `${format}: sin nombre`);
    assert.ok(out.includes('192.168.0.77'), `${format}: las IP se conservan`);
  }
});

test('exportación de la línea base (CSV y JSON) y esquemas IPC', () => {
  const rows = [{ identity: 'mac:00:00:5E:00:53:01', ip: '192.168.0.12', deviceName: 'pc-oficina', approvedAt: '2026-12-11T12:00:00.000Z', userNotes: 'revisado con TI' }];
  const csv = exportTable('baseline', rows, { format: 'csv', meta });
  assert.match(csv, /^﻿?Identidad,IP en el inventario,Nombre,Aprobado el,Nota/);
  assert.match(csv, /mac:00:00:5E:00:53:01,192\.168\.0\.12,pc-oficina/);
  const anon = exportTable('baseline', anonymize(rows, { names: ['pc-oficina'] }), { format: 'json', meta: { ...meta, anonymized: true } });
  assert.ok(!/00:00:5E|pc-oficina|revisado con TI/.test(anon), anon);
  assert.ok(TABLE_KINDS.includes('baseline') && !TABLE_KINDS.includes('comparison'));
  assert.doesNotThrow(() => SCHEMAS.exportTable({ networkId: 1, kind: 'baseline', proposalId: null, version: null, format: 'csv', anonymize: true }));
  const ok = { networkId: 1, beforeRunId: 1, afterRunId: 2, format: 'markdown', anonymize: false };
  assert.deepEqual(SCHEMAS.exportComparison(ok), ok);
  assert.throws(() => SCHEMAS.exportComparison({ ...ok, format: 'html' }));
  assert.throws(() => SCHEMAS.exportTable({ networkId: 1, kind: 'comparison', proposalId: null, version: null, format: 'csv', anonymize: false }), 'la comparación tiene su propio canal');
});
