/**
 * Fase 14, bloque 14.4: anonimización de los datos Wi-Fi y exportaciones del escaneo y de la
 * cobertura (CSV, CSV en español, JSON, PDF y Markdown). Usa la muestra real anonimizada de Windows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeWifi, classifySignal } from '../../src/services/wifi/analysis.js';
import { parseWlanApiScan } from '../../src/services/wifi/capture.js';
import { createWifiAnonymizer } from '../../src/services/wifi/anonymize.js';
import { COVERAGE_COLUMNS, SCAN_COLUMNS, exportWifiCoverage, exportWifiScan } from '../../src/reports/wifi.js';
import { VALIDATORS } from '../../src/main/ipc/handlers/wifi.js';

const REAL = JSON.parse(readFileSync(new URL('../fixtures/wifi/win-wlanapi-es.json', import.meta.url), 'utf8'));
const SSIDS = [{ ssid: 'RedEjemplo', guest: false }, { ssid: 'RedEjemplo-5G', guest: false }];
const scan = () => ({ id: 1, networkId: 1, location: 'Recepción', startedAt: '2026-12-11T10:00:00.000Z', status: 'completed', message: null, durationMs: 7000, ...parseWlanApiScan(structuredClone(REAL)) });
const withOwn = (s) => ({ ...s, bss: s.bss.map((b) => ({ ...b, own: !b.hidden && SSIDS.some((x) => x.ssid === b.ssid), level: classifySignal(b.rssiDbm) })) });
const meta = (o = {}) => ({ appVersion: '1.5.0-test', exportedAt: '2026-12-12T12:00:00.000Z', timeZone: 'America/Montevideo', network: { name: 'Oficina' }, anonymized: false, logoDataUri: null, ...o });

test('anonimización: propias, vecinas en orden de aparición, ocultas, BSSID, puntos e interfaz', () => {
  const anon = createWifiAnonymizer({ ownSsids: SSIDS.map((x) => x.ssid), locations: ['Depósito', 'Recepción'] });
  const out = anon.anonymize(withOwn(scan()));
  assert.deepEqual([...new Set(out.bss.map((b) => b.ssid))], ['Red propia 2', null, 'Red vecina 1', 'Red vecina 2', 'Red vecina 3', 'Red vecina 4', 'Red vecina 5', 'Red propia 1', 'Red vecina 6']);
  assert.ok(out.bss.every((b) => b.bssid === null && b.interface === null));
  assert.deepEqual([out.location, out.interfaces, out.errors], ['Punto 2', [], []]);
  assert.equal(anon.ssidOf('Vecina-1'), 'Red vecina 1', 'el mismo SSID, el mismo reemplazo');
  const text = JSON.stringify(out);
  assert.ok(!/RedEjemplo|Vecina|02:00:00|Recepción|Realtek/.test(text), text.slice(0, 200));
  // El análisis anonimizado con el mismo anonimizador usa los mismos nombres.
  const a = anon.anonymize(analyzeWifi({ scans: [scan()], ssids: SSIDS }));
  assert.deepEqual(a.coverage.map((c) => [c.ssid, c.points[0].location]), [['Red propia 1', 'Punto 2'], ['Red propia 2', 'Punto 2']]);
});

test('exportación de un escaneo: CSV, CSV en español, JSON, PDF y Markdown', () => {
  const s = withOwn(scan());
  const a = analyzeWifi({ scans: [scan()], ssids: SSIDS });
  const csv = exportWifiScan(s, a, { format: 'csv', meta: meta() });
  const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
  assert.equal(lines.length, 15);
  assert.equal(lines[0], SCAN_COLUMNS.map(([h]) => h).join(','));
  assert.match(csv, /RedEjemplo,02:00:00:00:00:0D,Sí,-19,100,Buena \(voz y video\),"2,4 GHz",3,20,3,WPA2 Personal,CCMP,/);
  assert.match(exportWifiScan(s, a, { format: 'csv-es', meta: meta() }), /RedEjemplo;02:00:00:00:00:0D;Sí;-19;100;Buena \(voz y video\);2,4 GHz;3;20;3;WPA2 Personal;CCMP;/);
  const json = JSON.parse(exportWifiScan(s, a, { format: 'json', meta: meta() }));
  assert.deepEqual([json.kind, json.count, json.scan.location, json.scan.source, json.network, json.suggestions['2.4'].channel], ['wifi-scan', 14, 'Recepción', 'wlanapi', 'Oficina', 1]);
  assert.equal(json.rows.find((r) => r.SSID === '(oculta)').Propia, 'No');
  const md = exportWifiScan(s, a, { format: 'markdown', meta: meta() });
  assert.match(md, /^# Escaneo Wi-Fi/);
  assert.match(md, /### Canal sugerido en 2,4 GHz: 1/);
  assert.match(md, /## Limitaciones/);
  const html = exportWifiScan(s, a, { format: 'pdf', meta: meta() });
  assert.match(html, /<h1>Escaneo Wi-Fi<\/h1>/);
  assert.match(html, /Content-Security-Policy/);
});

test('exportación de la cobertura: una fila por SSID propio y punto; sin dBm, sin clasificar', () => {
  const pct = { ...scan(), id: 2, location: 'Depósito', source: 'netsh', fresh: false, bss: scan().bss.map((b) => ({ ...b, rssiDbm: null })) };
  const a = analyzeWifi({ scans: [scan(), pct], ssids: SSIDS });
  const csv = exportWifiCoverage(a, { format: 'csv', meta: meta() });
  const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
  assert.equal(lines[0], COVERAGE_COLUMNS.map(([h]) => h).join(','));
  assert.equal(lines.length, 5, '2 SSID × 2 puntos');
  assert.match(csv, /RedEjemplo,No,Depósito,.*,Sí,02:00:00:00:00:0D,"2,4 GHz",3,,100,Sin clasificar \(solo %\)/);
  const md = exportWifiCoverage(a, { format: 'markdown', meta: meta({ anonymized: true, network: { name: 'Red (anonimizada)' } }) });
  assert.match(md, /^# Cobertura Wi-Fi/);
  assert.match(md, /Anonimizado/);
  assert.match(md, /resultados guardados por el sistema/);
  assert.equal(JSON.parse(exportWifiCoverage(a, { format: 'json', meta: meta() })).count, 4);
});

test('validación IPC del análisis y de las exportaciones', () => {
  assert.deepEqual(VALIDATORS.analysis({ networkId: 1, scanId: null }, 'x'), { networkId: 1, scanId: null });
  assert.throws(() => VALIDATORS.analysis({ networkId: 1, scanId: 2 }, 'x'), /una red o un escaneo/);
  assert.throws(() => VALIDATORS.analysis({ networkId: null, scanId: null }, 'x'), /una red o un escaneo/);
  assert.deepEqual(VALIDATORS.exportScan({ scanId: 3, format: 'markdown', anonymize: true }, 'x'), { scanId: 3, format: 'markdown', anonymize: true });
  assert.throws(() => VALIDATORS.exportScan({ scanId: 3, format: 'html', anonymize: true }, 'x'));
  assert.throws(() => VALIDATORS.exportCoverage({ networkId: 1, format: 'pdf', anonymize: true, path: 'C:/x.pdf' }, 'x'));
});
