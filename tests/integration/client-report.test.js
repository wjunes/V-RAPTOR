/**
 * Informe para el cliente (fase 14, bloque 14.5) con la base real (migración v7), los servicios de
 * topología y Wi-Fi reales, y los canales IPC. El escaneo usa la muestra real anonimizada de
 * Windows; las pruebas de Internet son registros sintéticos declarados aquí (no son mediciones).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ErrorCode } from '../../src/core/errors.js';
import { JobManager } from '../../src/main/jobs.js';
import { createWifiService } from '../../src/main/wifi.js';
import { createTopologyService } from '../../src/main/topology.js';
import { createClientReportService } from '../../src/main/client-report.js';
import { createIpcRouter } from '../../src/main/ipc/router.js';
import { registerReportHandlers } from '../../src/main/ipc/handlers/report.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createWifiRepository } from '../../src/persistence/wifi.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createHistoryRepository } from '../../src/persistence/history.js';
import { createInternetTestsRepository, toRow } from '../../src/persistence/internet-tests.js';
import { createClientReportRepository } from '../../src/persistence/client-reports.js';
import { parseWlanApiScan } from '../../src/services/wifi/capture.js';
import { createSafeExec } from '../../src/platform/safe-exec.js';
import { defaultOptions } from '../../src/services/report/client-report.js';

const REAL = JSON.parse(readFileSync(new URL('../fixtures/wifi/win-wlanapi-es.json', import.meta.url), 'utf8'));

async function setup({ exports = true, choose = async ({ defaultName }) => defaultName } = {}) {
  let t = Date.parse('2026-12-11T10:00:00.000Z');
  const now = () => new Date((t += 60000));
  const db = openDatabase(':memory:');
  const wifiRepo = createWifiRepository(db, { now });
  const topo = createTopologyRepository(db, { now });
  const net = topo.createNetwork({ name: 'Oficina Norte', client: 'Cliente Ejemplo', location: 'Montevideo' });
  const jobs = new JobManager({ maxConcurrent: 1 });
  const events = [];
  const wifi = createWifiService({ capture: { capture: async () => parseWlanApiScan(structuredClone(REAL)) }, jobs, repo: wifiRepo, broadcast: (channel, p) => events.push(p), now });
  wifi.addSsid({ networkId: net.id, ssid: 'RedEjemplo', guest: false, note: null });
  const { jobId } = wifi.scan({ networkId: net.id, location: 'Recepción' });
  for (let i = 0; i < 6000 && !events.some((e) => e.type === 'finished' && e.jobId === jobId); i++) await new Promise((r) => setTimeout(r, 10));

  // Pruebas de Internet sintéticas (no son mediciones).
  const internet = createInternetTestsRepository(db);
  const mk = (day, mbps) =>
    internet.save(toRow({ result: { provider: 'mlab-ndt7', status: 'completed', startedAt: `2026-11-${day}T15:00:00.000Z`, durationMs: 25000, server: { machine: 'mlab1-eze01.mlab-oti.measurement-lab.org', site: 'eze01', city: 'Buenos Aires', country: 'AR' }, latency: { medianMs: 15, jitterMs: 2, count: 10 }, download: { mbps, minRttMs: 11, retransPct: 1 }, upload: { mbps: mbps / 10 }, errors: {}, warnings: [] }, error: null, status: 'completed', startedAt: `2026-11-${day}T15:00:00.000Z`, provider: 'mlab-ndt7' })).id;
  const ids = { a: mk('20', 100), b: mk('24', 200), c: mk('26', 300) };

  const topology = createTopologyService({
    exec: createSafeExec({ tools: {} }),
    jobs,
    repo: topo,
    wifiRepo,
    networkInfo: { getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) },
    broadcast: () => {},
    testOverrides: { readNeighbors: async () => ({ entries: [], errors: [] }) },
  });
  const saved = new Map();
  const reportsRepo = createClientReportRepository(db, { now });
  const service = createClientReportService({
    topology,
    wifiRepo,
    historyRepo: createHistoryRepository(db),
    reportsRepo,
    settings: { get: () => ({ reportAuthor: 'Técnico Ejemplo' }) },
    ...(exports ? { chooseSavePath: choose, writeFile: async (file, data) => void saved.set(file, data), renderPdf: async (html, opts) => Buffer.from(`PDF ${JSON.stringify(opts)} ${html.length}`) } : {}),
    appVersion: 'test',
    timeZone: 'UTC',
    now,
  });
  const activity = () => db.prepare("SELECT network_id, detail_json FROM activity_log WHERE action = 'report-generated' ORDER BY id").all().map((r) => ({ networkId: r.network_id, detail: JSON.parse(r.detail_json) }));
  return { db, net, service, saved, ids, reportsRepo, activity };
}

test('contexto: opciones por defecto, «Elaborado por» y pruebas candidatas; el borrador se guarda por red', async () => {
  const { db, net, service, ids } = await setup();
  const ctx = service.getContext({ networkId: net.id });
  assert.equal(ctx.draft, null);
  assert.deepEqual(ctx.options, defaultOptions());
  assert.equal(ctx.author, 'Técnico Ejemplo');
  assert.deepEqual(ctx.candidates.internet.items.map((x) => x.id), [ids.c, ids.b, ids.a], 'más recientes primero');
  assert.match(ctx.candidates.internet.items[0].text, /Buenos Aires · ↓ 300 Mbps · ↑ 30 Mbps/);
  assert.deepEqual(ctx.generated, []);

  const period = service.listCandidates({ period: { from: '2026-11-21', to: '2026-11-25' } });
  assert.deepEqual(period.internet.items.map((x) => x.id), [ids.b]);

  const options = { ...defaultOptions(), tests: { internet: [ids.b], lan: [], diag: [] } };
  service.saveDraft({ networkId: net.id, options, conclusions: 'Borrador 1' });
  service.saveDraft({ networkId: net.id, options, conclusions: 'Borrador 2' });
  const again = service.getContext({ networkId: net.id });
  assert.equal(again.conclusions, 'Borrador 2', 'un solo borrador por red');
  assert.deepEqual(again.options.tests.internet, [ids.b]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM client_reports WHERE kind = 'draft'").get().n, 1);
  db.close();
});

test('vista previa: secciones con datos, pruebas solo dentro del período y Wi-Fi de la muestra real', async () => {
  const { db, net, service, ids } = await setup();
  const options = { ...defaultOptions(), period: { from: '2026-11-21', to: null }, tests: { internet: [ids.a, ids.b, ids.c], lan: [], diag: [] } };
  const r = service.preview({ networkId: net.id, options, conclusions: null });
  const status = Object.fromEntries(r.sections.map((s) => [s.key, s.status]));
  assert.equal(status.wifi, 'included');
  assert.equal(status.performance, 'included');
  assert.equal(status.security, 'included', 'el hallazgo Wi-Fi sin WPA3');
  assert.equal(status.conclusions, 'no-data');
  const text = JSON.stringify(r.blocks);
  assert.match(text, /Oficina Norte/);
  assert.match(text, /Elaborado por: Técnico Ejemplo/);
  assert.match(text, /RedEjemplo/);
  assert.match(text, /Recepción/);
  assert.match(text, /mediana 250 Mbps \(mínimo 200, máximo 300, 2 prueba\(s\)\)/, 'la prueba del 20/11 queda fuera del período aunque esté marcada');
  db.close();
});

test('anonimizado: sin red, cliente, autor, SSID, BSSID ni punto de medición, también en las conclusiones', async () => {
  const { db, net, service, ids } = await setup();
  const options = { ...defaultOptions(), anonymize: true, tests: { internet: [ids.c], lan: [], diag: [] } };
  const r = service.preview({ networkId: net.id, options, conclusions: 'En Oficina Norte la red RedEjemplo llega bien a Recepción.' });
  const text = JSON.stringify(r.blocks);
  assert.ok(!/Oficina Norte|Cliente Ejemplo|Montevideo|Técnico Ejemplo|RedEjemplo|Recepción|02:00:00/.test(text), text.slice(0, 400));
  assert.match(text, /Informe anonimizado/);
  assert.match(text, /Red propia 1/);
  assert.match(text, /Punto 1/);
  assert.match(text, /Texto escrito por el técnico/);
  db.close();
});

test('generar: guarda el borrador, escribe el archivo, registra el SHA-256 y la actividad; el registro no se modifica', async () => {
  const { db, net, service, saved, reportsRepo, activity } = await setup();
  const options = defaultOptions();
  const r = await service.generate({ networkId: net.id, options, conclusions: 'Conclusión.', format: 'pdf' });
  assert.equal(r.saved, true);
  assert.match(r.fileName, /^v-raptor-informe-Oficina-Norte-\d{4}-\d{2}-\d{2}\.pdf$/);
  const content = saved.get(r.fileName);
  assert.match(String(content), /^PDF \{"landscape":false,"headerText":"Oficina Norte"\}/, 'A4 vertical con el nombre de la red en el encabezado');
  assert.equal(r.sha256, createHash('sha256').update(content).digest('hex'));

  const md = await service.generate({ networkId: net.id, options: { ...options, anonymize: true }, conclusions: null, format: 'markdown' });
  assert.match(md.fileName, /^v-raptor-informe-red-/);
  assert.match(saved.get(md.fileName), /^# Informe de la red\n/);
  const json = await service.generate({ networkId: net.id, options, conclusions: null, format: 'json' });
  assert.equal(JSON.parse(saved.get(json.fileName)).kind, 'client-report');

  const list = service.listGenerated({ networkId: net.id });
  assert.deepEqual(list.map((x) => x.format), ['json', 'markdown', 'pdf']);
  assert.equal(list[2].sha256, r.sha256);
  assert.equal(list[0].conclusions, undefined, 'la lista no trae las conclusiones');
  assert.equal(service.getContext({ networkId: net.id }).conclusions, null, 'el borrador es el último usado');
  assert.deepEqual(activity().map((a) => [a.detail.format, a.detail.anonymized]), [['pdf', false], ['markdown', true], ['json', false]]);
  assert.ok(!JSON.stringify(activity()).includes('Conclusión'), 'la actividad no copia el texto');
  assert.throws(() => db.prepare("UPDATE client_reports SET sha256 = ? WHERE kind = 'generated'").run('0'.repeat(64)), /no se modifica/);
  assert.ok(reportsRepo.getDraft(net.id));
  db.close();
});

test('generar: el diálogo cancelado no escribe ni registra (el borrador sí queda); sin dependencias de exportación, error claro', async () => {
  const cancel = await setup({ choose: async () => null });
  assert.deepEqual(await cancel.service.generate({ networkId: cancel.net.id, options: defaultOptions(), conclusions: 'Texto', format: 'pdf' }), { saved: false });
  assert.equal(cancel.saved.size, 0);
  assert.deepEqual(cancel.service.listGenerated({ networkId: cancel.net.id }), []);
  assert.deepEqual(cancel.activity(), []);
  assert.equal(cancel.service.getContext({ networkId: cancel.net.id }).conclusions, 'Texto');
  const none = await setup({ exports: false });
  await assert.rejects(none.service.generate({ networkId: none.net.id, options: defaultOptions(), conclusions: null, format: 'pdf' }), (e) => e.code === ErrorCode.INVALID_ARG);
  cancel.db.close();
  none.db.close();
});

test('canales IPC: esquema cerrado, período válido y conclusiones vacías como null', async () => {
  const { db, net, service } = await setup();
  const handlers = new Map();
  const router = createIpcRouter({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler() {} }, isTrustedOrigin: () => true });
  registerReportHandlers(router, service);
  assert.equal(router.channels().length, 6);
  const call = (ch, arg) => handlers.get(ch)({ senderFrame: { url: 'app://v-raptor/index.html' } }, arg);
  const ok = await call('report:saveDraft', { networkId: net.id, options: defaultOptions(), conclusions: '   ' });
  assert.equal(ok.ok, true);
  assert.equal(service.getContext({ networkId: net.id }).conclusions, null);
  const bad = async (input) => assert.equal((await call('report:preview', input)).error.code, ErrorCode.INVALID_ARG);
  await bad({ networkId: net.id, options: { ...defaultOptions(), period: { from: '2026-12-10', to: '2026-12-01' } }, conclusions: null });
  await bad({ networkId: net.id, options: { ...defaultOptions(), period: { from: '2026-02-30', to: null } }, conclusions: null });
  await bad({ networkId: net.id, options: { ...defaultOptions(), extra: true }, conclusions: null });
  await bad({ networkId: net.id, options: defaultOptions(), conclusions: 'x'.repeat(10001) });
  assert.equal((await call('report:generate', { networkId: net.id, options: defaultOptions(), conclusions: null, format: 'docx' })).error.code, ErrorCode.INVALID_ARG);
  db.close();
});
