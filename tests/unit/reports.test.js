import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, renderReportHtml, suggestedFileName, toCsv, toJson } from '../../src/reports/export.js';
import { COLUMNS, LIMITATIONS } from '../../src/reports/definitions.js';

const LAN = {
  id: 7,
  startedAt: '2026-11-26T21:05:09.000Z',
  status: 'completed',
  role: 'client',
  remoteHost: '192.168.1.20',
  port: 5201,
  protocol: 'udp',
  direction: 'download',
  durationS: 10,
  streams: 1,
  udpTargetMbps: 50,
  receivedMbps: 49.9925,
  sentMbps: 49.996,
  retransmits: null,
  jitterMs: 0.0276,
  lostPercent: 0,
  interfaceName: 'Ethernet "oficina", piso 2',
  linkSpeedMbps: 1000,
  iperfVersion: 'iperf 3.20',
  errorMessage: null,
  details: { notes: ['Pérdida de datagramas UDP despreciable a la tasa solicitada.'] },
};
const DIAG = { id: 1, startedAt: '2026-11-26T10:00:00.000Z', tool: 'http', target: '=HYPERLINK("http://x","clic")', status: 'completed', outcome: 'warn', summary: '<script>alert(1)</script>', durationMs: 1500, errorMessage: null, details: { result: { notes: ['<b>nota</b>'] } } };

test('CSV estándar: RFC 4180, punto decimal, fecha ISO, BOM y comillas', () => {
  const csv = toCsv('lan', [LAN], { variant: 'csv' });
  assert.ok(csv.startsWith('﻿'));
  const [header, row] = csv.slice(1).trim().split('\r\n');
  assert.equal(header.split(',').length, COLUMNS.lan.length);
  assert.match(row, /^2026-11-26T21:05:09\.000Z,Completa,Cliente,192\.168\.1\.20,5201,UDP,Este equipo recibe,10,1,50,49\.993,49\.996,,0\.028,0,/);
  assert.match(row, /,"Ethernet ""oficina"", piso 2",1000,iperf 3\.20,$/);
});

test('CSV para Excel en español: ";", coma decimal y hora local', () => {
  const row = toCsv('lan', [LAN], { variant: 'csv-es', timeZone: 'America/Montevideo' }).trim().split('\r\n')[1];
  assert.match(row, /^26\/11\/2026 18:05:09;Completa;/);
  assert.match(row, /;49,993;49,996;;0,028;0;/);
  assert.match(row, /;"Ethernet ""oficina"", piso 2";/, 'las comillas siempre obligan a entrecomillar');
  const plain = toCsv('lan', [{ ...LAN, interfaceName: 'Wi-Fi, 5 GHz' }], { variant: 'csv-es', timeZone: 'America/Montevideo' }).trim().split('\r\n')[1];
  assert.match(plain, /;Wi-Fi, 5 GHz;/, 'con ";" como separador, una coma no obliga a entrecomillar');
});

test('CSV: neutraliza fórmulas en celdas de texto', () => {
  const row = toCsv('diag', [DIAG]).trim().split('\r\n')[1];
  assert.match(row, /,"'=HYPERLINK\(""http:\/\/x"",""clic""\)",/);
  assert.ok(!/,=HYPERLINK/.test(row));
});

test('JSON: metadatos, unidades, limitaciones y observaciones por registro', () => {
  const j = JSON.parse(toJson('lan', [LAN], { appVersion: '0.1.0', exportedAt: '2026-11-26T22:00:00.000Z', filter: { from: null }, timeZone: 'America/Montevideo' }));
  assert.equal(j.generator.version, '0.1.0');
  assert.equal(j.kind, 'lan');
  assert.equal(j.count, 1);
  assert.deepEqual(j.limitations, LIMITATIONS.lan);
  assert.deepEqual(j.records[0].observations, LAN.details.notes);
  assert.equal(j.units.throughput, 'Mbps (10^6 bit/s)');
});

test('HTML del PDF: todo el texto escapado, sin scripts, con limitaciones y observaciones', () => {
  const html = renderReportHtml('diag', [DIAG], { appVersion: '0.1.0', exportedAt: '2026-11-26T22:00:00.000Z', filter: { from: '2026-11-01T03:00:00.000Z', to: null }, timeZone: 'America/Montevideo' });
  assert.ok(!html.includes('<script>'), 'el resumen se escapa');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;b&gt;nota&lt;/b&gt;'));
  assert.ok(html.includes("default-src 'none'"));
  for (const l of LIMITATIONS.diag) assert.ok(html.includes(escapeHtml(l)), l);
  assert.match(html, /1 registro\(s\)/);
  assert.ok(!/<img/.test(html), 'sin logo si no se provee');
  const withLogo = renderReportHtml('diag', [], { appVersion: '0.1.0', exportedAt: '2026-11-26T22:00:00.000Z', logoDataUri: 'data:image/png;base64,AAAA' });
  assert.match(withLogo, /<img src="data:image\/png;base64,AAAA"/);
  assert.match(withLogo, /No hay registros/);
});

test('nombre de archivo sugerido', () => {
  const d = new Date('2026-11-26T12:00:00Z');
  assert.equal(suggestedFileName('internet', 'csv-es', d), 'v-raptor-internet-2026-11-26.csv');
  assert.equal(suggestedFileName('lan', 'json', d), 'v-raptor-lan-2026-11-26.json');
  assert.equal(suggestedFileName('diag', 'pdf', d), 'v-raptor-diag-2026-11-26.pdf');
});
