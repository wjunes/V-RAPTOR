/**
 * Fase 14, bloque 14.5: modelo del informe para el cliente (secciones, resumen calculado, índice,
 * secciones omitidas, rendimiento y bloques). Los datos de entrada son sintéticos, declarados aquí
 * y rotulados como tales: no son mediciones.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildClientReport, clientReportBlocks, defaultOptions, SECTION_KEYS, stats } from '../../src/services/report/client-report.js';
import { analyzeWifi } from '../../src/services/wifi/analysis.js';
import { parseWlanApiScan } from '../../src/services/wifi/capture.js';
import { blocksToMarkdown } from '../../src/reports/topology.js';

const REAL = JSON.parse(readFileSync(new URL('../fixtures/wifi/win-wlanapi-es.json', import.meta.url), 'utf8'));

/* Datos sintéticos (no son mediciones). */
const NETWORK = { name: 'Oficina de prueba', client: 'Cliente de prueba', location: null };
const finding = (o) => ({ rule: 'x', severity: 'high', certainty: 'confirmed', status: 'open', title: 'Hallazgo sintético', description: 'Descripción.', evidence: ['Evidencia.'], impact: 'Impacto.', recommendation: 'Recomendación.', limitations: null, ...o });
const internet = (id, down, up, status = 'completed') => ({ id, startedAt: `2026-12-0${id}T10:00:00.000Z`, status, serverCity: 'Ciudad', serverCountry: 'UY', downloadMbps: down, uploadMbps: up, latencyMs: 10 + id, jitterMs: 1 });
const base = (o = {}) => ({
  network: NETWORK,
  author: 'Técnico de prueba',
  generatedAt: '2026-12-12T12:00:00.000Z',
  appVersion: '1.5.0',
  timeZone: 'UTC',
  options: defaultOptions(),
  conclusions: null,
  data: { inventory: null, findings: [], events: [], wifi: null, performance: { internet: [], lan: [], diag: [] }, proposal: null },
  ...o,
});

test('estadísticas: mediana, mínimo y máximo de los valores numéricos', () => {
  assert.deepEqual(stats([3, 1, 2]), { n: 3, median: 2, min: 1, max: 3 });
  assert.deepEqual(stats([4, null, 1, Number.NaN, 2, 3]), { n: 4, median: 2.5, min: 1, max: 4 });
  assert.equal(stats([null]), null);
});

test('opciones por defecto: todas las secciones, sin período, sin pruebas, sin anonimizar', () => {
  const o = defaultOptions();
  assert.deepEqual(Object.keys(o.sections), SECTION_KEYS);
  assert.ok(Object.values(o.sections).every(Boolean));
  assert.deepEqual(o.period, { from: null, to: null });
  assert.equal(o.anonymize, false);
});

test('sin datos: las secciones elegidas se omiten con el motivo y el índice lo dice', () => {
  const doc = buildClientReport(base());
  const status = Object.fromEntries(doc.sections.map((s) => [s.key, s.status]));
  assert.deepEqual(status, { summary: 'included', inventory: 'no-data', security: 'no-data', changes: 'no-data', wifi: 'no-data', performance: 'no-data', proposal: 'no-data', conclusions: 'no-data', methodology: 'included' });
  assert.equal(doc.inventory, null);
  assert.equal(doc.performance, null);
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /Wi-Fi \(omitida: no hay escaneos Wi-Fi completos de esta red\)/);
  assert.match(md, /Rendimiento \(omitida: no se eligieron pruebas\)/);
  assert.match(md, /1\\. Resumen/);
  assert.match(md, /2\\. Metodología y limitaciones/);
  assert.match(md, /Elaborado por: Técnico de prueba/);
  assert.match(md, /Cliente: Cliente de prueba/);
});

test('sección no elegida: queda fuera y el índice dice que la sacó el técnico', () => {
  const options = defaultOptions();
  options.sections.summary = false;
  const doc = buildClientReport(base({ options }));
  assert.equal(doc.sections.find((s) => s.key === 'summary').status, 'not-selected');
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /Resumen \(no incluida por el técnico\)/);
  assert.match(md, /1\\. Metodología y limitaciones/);
});

test('seguridad y rendimiento: resumen calculado y medianas solo con pruebas completas o parciales', () => {
  const findings = [finding({ severity: 'critical' }), finding({ severity: 'high' }), finding({ severity: 'high' }), finding({ status: 'accepted', severity: 'low', statusNote: 'Aceptado por el cliente' })];
  const performance = { internet: [internet(1, 100, 10), internet(2, 300, 30), internet(3, 200, 20, 'partial'), internet(4, 900, 90, 'failed')], lan: [], diag: [] };
  const doc = buildClientReport(base({ data: { ...base().data, findings, performance } }));
  assert.equal(doc.security.active.length, 3);
  assert.equal(doc.security.active[0].severity, 'critical', 'los activos van de mayor a menor severidad');
  assert.ok(doc.summary.includes('3 hallazgos activos: 1 crítico, 2 altos.'));
  assert.ok(doc.summary.includes('Además: 1 con riesgo aceptado.'));
  assert.deepEqual(doc.performance.internet.download, { n: 3, median: 200, min: 100, max: 300 }, 'la fallida no entra en la mediana');
  assert.ok(doc.summary.includes('4 pruebas de Internet: mediana de descarga 200 Mbps y de subida 20 Mbps.'));
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /Crítica · Confirmado: Hallazgo sintético/);
  assert.match(md, /Aceptado por el cliente/);
  assert.match(md, /No están asociadas a una red/);
});

test('conclusiones: se rotulan como texto del técnico y respetan los párrafos', () => {
  const doc = buildClientReport(base({ conclusions: '  Primer párrafo\ncon salto.\n\nSegundo párrafo.  ' }));
  assert.equal(doc.sections.find((s) => s.key === 'conclusions').status, 'included');
  const blocks = clientReportBlocks(doc, { timeZone: 'UTC' });
  const i = blocks.findIndex((b) => b.h === 2 && /Conclusiones/.test(b.text));
  assert.deepEqual(blocks.slice(i + 1, i + 4), [{ notice: 'Texto escrito por el técnico: no sale de los datos medidos.' }, { p: 'Primer párrafo con salto.' }, { p: 'Segundo párrafo.' }]);
});

test('Wi-Fi con la muestra real: cobertura, ocupación y limitaciones en el informe', () => {
  const scans = [{ id: 1, location: 'Recepción', startedAt: '2026-12-11T10:00:00.000Z', status: 'completed', ...parseWlanApiScan(structuredClone(REAL)) }];
  const analysis = analyzeWifi({ scans, ssids: [{ ssid: 'RedEjemplo' }] });
  const doc = buildClientReport(base({ data: { ...base().data, wifi: { analysis, findings: [] } } }));
  assert.equal(doc.sections.find((s) => s.key === 'wifi').status, 'included');
  assert.ok(doc.summary.some((s) => s.startsWith('Señal propia') || s.startsWith('Cobertura medida')));
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /Cobertura por punto/);
  assert.match(md, /Ocupación de canales y sugerencia/);
  assert.ok(doc.methodology.some((m) => m.section === 'Wi-Fi'));
});

test('propuesta aceptada: resumen y referencia al plan, sin copiarlo', () => {
  const proposal = { name: 'Segmentación por áreas', version: 2, segments: 4, vlans: 3, plan: { createdAt: '2026-12-10T10:00:00.000Z', steps: 12, affected: 7 } };
  const doc = buildClientReport(base({ data: { ...base().data, proposal } }));
  assert.ok(doc.summary.includes('Hay una propuesta aceptada: «Segmentación por áreas», versión 2 (4 segmentos, 3 VLAN).'));
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /12 paso\(s\) y 7 equipo\(s\) afectado\(s\)/);
});

test('anonimizado: aviso en la portada y período legible', () => {
  const options = { ...defaultOptions(), anonymize: true, period: { from: '2026-12-01', to: null } };
  const doc = buildClientReport(base({ options, author: null, network: { name: 'Red anonimizada', client: null, location: null } }));
  const md = blocksToMarkdown(clientReportBlocks(doc, { timeZone: 'UTC' }));
  assert.match(md, /Informe anonimizado/);
  assert.doesNotMatch(md, /Elaborado por/);
  assert.match(md, /Período: 1\/12\/26 a hoy/);
});

test('inventario con lo leído por SNMP (fase 15, 15.6.4): capacidades, interfaces y discrepancias; anonimizado sin serie ni descripciones', async () => {
  const { anonymize } = await import('../../src/services/topology/plan.js');
  // Datos sintéticos con la forma de reportIntel (no son lecturas de un equipo real).
  const intel = {
    devices: [{ ip: '10.0.0.2', deviceName: 'sw-sintetico', observedAt: '2026-12-15T10:00:00.000Z', capabilities: [{ id: 'interfaces', state: 'verified', reason: null }, { id: 'fdb', state: 'unreachable', reason: 'sin permiso' }, { id: 'cdp', state: 'unsupported', reason: null }], interfaces: { total: 24, up: 10, trunks: 2, access: 22, halfDuplex: 1 } }],
    discrepancies: [{ kind: 'link-speed-mismatch', title: 'Las dos puntas del enlace tienen velocidades distintas', status: 'reviewed', userNotes: 'se cambia el cable de la oficina de Ana', a: { source: 'snmp:10.0.0.2', value: '1000 Mb/s' }, b: { source: 'snmp:10.0.0.3', value: '100 Mb/s' }, observedAt: '2026-12-15T10:00:00.000Z' }],
  };
  const inventory = { lastRun: { startedAt: '2026-12-15T09:00:00.000Z' }, deviceCount: 3, segmentCount: 1, typeCounts: { switch: 2 }, architecture: null, intel };
  const md = blocksToMarkdown(clientReportBlocks(buildClientReport(base({ data: { ...base().data, inventory } })), { timeZone: 'UTC' }));
  assert.match(md, /Capacidades de los equipos leídos \(SNMP\)/);
  assert.match(md, /10\.0\.0\.2 · sw-sintetico \| Interfaces \| Tablas MAC \| CDP/);
  assert.match(md, /\| 10\.0\.0\.2 · sw-sintetico \| 24 \| 10 \| 2 \| 22 \| 1 \|/);
  assert.match(md, /Revisada \| Velocidad distinta en las dos puntas .* SNMP de 10\.0\.0\.2: 1000 Mb\/s/);
  const anon = anonymize({ inventory }, { names: ['sw-sintetico'] });
  const mdAnon = blocksToMarkdown(clientReportBlocks(buildClientReport(base({ data: { ...base().data, inventory: anon.inventory } })), { timeZone: 'UTC' }));
  assert.doesNotMatch(mdAnon, /sw-sintetico|oficina de Ana/);
});

test('anonimización (fase 15, 15.6.4): quita el número de serie y la descripción de interfaz, también en los textos', async () => {
  const { anonymize } = await import('../../src/services/topology/plan.js');
  const { intelAliases } = await import('../../src/main/topology.js');
  // Muestra sintética con la forma de los equipos de la correlación.
  const devices = [{ identity: { serial: { value: 'SN-123456', others: [{ value: 'SN-OTRA-FUENTE' }] } }, interfaces: [{ name: 'ge-0/0/1', descr: null, alias: 'Uplink oficina de Ana' }, { name: 'ge-0/0/2', descr: null, alias: 'ge-0/0/2' }, { name: 'ge-0/0/3', alias: 'ab' }] }];
  const aliases = intelAliases(devices);
  assert.deepEqual(aliases, [['SN-123456', '[número de serie]'], ['SN-OTRA-FUENTE', '[número de serie]'], ['Uplink oficina de Ana', '[descripción]']], 'una descripción igual al nombre de la interfaz, o muy corta, no se reemplaza');
  const out = anonymize({ serial: 'SN-123456', interfaces: [{ name: 'ge-0/0/1', alias: 'Uplink oficina de Ana' }], text: 'Dos fuentes dan SN-123456 y SN-OTRA-FUENTE; ge-0/0/1 (Uplink oficina de Ana).' }, { aliases });
  assert.equal(out.serial, null);
  assert.deepEqual(out.interfaces, [{ name: 'ge-0/0/1', alias: null }]);
  assert.equal(out.text, 'Dos fuentes dan [número de serie] y [número de serie]; ge-0/0/1 ([descripción]).');
});
