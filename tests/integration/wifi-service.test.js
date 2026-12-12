/**
 * Servicio Wi-Fi (fase 14, bloque 14.2) con la base real (migración v7), el JobManager real y
 * los canales IPC. La captura usa la muestra real anonimizada de Windows; el escaneo con la
 * radio de este equipo solo corre con VRAPTOR_WIFI_REAL=1 (emite sondeos y depende de la placa).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ErrorCode, VRaptorError } from '../../src/core/errors.js';
import { JobManager } from '../../src/main/jobs.js';
import { createWifiService } from '../../src/main/wifi.js';
import { createIpcRouter } from '../../src/main/ipc/router.js';
import { registerWifiHandlers } from '../../src/main/ipc/handlers/wifi.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createWifiRepository } from '../../src/persistence/wifi.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { parseWlanApiScan } from '../../src/services/wifi/capture.js';
import { createWifiCapture } from '../../src/services/wifi/index.js';
import { createSafeExec, systemTools } from '../../src/platform/safe-exec.js';
import { createTopologyService } from '../../src/main/topology.js';

const REAL = JSON.parse(readFileSync(new URL('../fixtures/wifi/win-wlanapi-es.json', import.meta.url), 'utf8'));

function setup({ capture, exports = null } = {}) {
  let t = Date.parse('2026-12-11T10:00:00.000Z');
  const now = () => new Date((t += 60000));
  const db = openDatabase(':memory:');
  const repo = createWifiRepository(db, { now });
  const topo = createTopologyRepository(db, { now });
  const net = topo.createNetwork({ name: 'Oficina', client: 'Cliente' });
  const jobs = new JobManager({ maxConcurrent: 1 });
  const events = [];
  const service = createWifiService({
    capture: capture ?? { capture: async () => parseWlanApiScan(structuredClone(REAL)) },
    jobs,
    repo,
    broadcast: (channel, payload) => events.push({ channel, ...payload }),
    now,
    ...(exports ?? {}),
  });
  const finished = async (jobId) => {
    for (let i = 0; i < 6000; i++) {
      const f = events.find((e) => e.type === 'finished' && e.jobId === jobId);
      if (f) return f;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('el escaneo no terminó');
  };
  const activity = () => db.prepare('SELECT action, network_id, detail_json FROM activity_log ORDER BY id').all().map((r) => ({ action: r.action, networkId: r.network_id, detail: JSON.parse(r.detail_json) }));
  return { db, repo, topo, net, jobs, service, events, finished, activity };
}

test('un escaneo completo se guarda con lo visto y se anota en la actividad', async () => {
  const { service, net, finished, events, activity, repo } = setup();
  const { jobId } = service.scan({ networkId: net.id, location: 'Recepción' });
  assert.deepEqual(service.getState().running, { jobId, networkId: net.id, location: 'Recepción' });
  const f = await finished(jobId);
  assert.equal(f.status, 'completed');
  assert.equal(f.error, null);
  assert.equal(events[0].type, 'started');
  assert.equal(service.getState().running, null);

  const scan = service.getScan({ scanId: f.scanId });
  assert.equal(scan.status, 'completed');
  assert.equal(scan.source, 'wlanapi');
  assert.equal(scan.fresh, true);
  assert.equal(scan.location, 'Recepción');
  assert.equal(scan.bssCount, 14);
  assert.equal(scan.bss.length, 14);
  // Lo guardado es igual a lo capturado (ordenado por banda, canal y señal).
  const captured = parseWlanApiScan(structuredClone(REAL)).bss;
  const key = (b) => b.bssid;
  assert.deepEqual([...scan.bss].sort((a, b) => key(a).localeCompare(key(b))), [...captured].sort((a, b) => key(a).localeCompare(key(b))));
  assert.equal(scan.bss[0].band, '2.4');

  assert.deepEqual(activity().at(-1), { action: 'wifi-scan-finished', networkId: net.id, detail: { scanId: scan.id, status: 'completed', source: 'wlanapi', fresh: true, bss: 14, location: true } });
  assert.deepEqual(repo.listLocations(net.id), ['Recepción']);
  assert.equal(service.getState().recent.length, 1);
});

test('sin placa o sin permiso: escaneo fallido con el mensaje, sin una lista vacía como si no hubiera redes', async () => {
  const denied = parseWlanApiScan({ ...structuredClone(REAL), interfaces: [{ ...REAL.interfaces[0], ListCode: 5, Entries: [] }] });
  const { service, finished } = setup({ capture: { capture: async () => denied } });
  const f = await finished(service.scan({ networkId: null, location: null }).jobId);
  assert.equal(f.status, 'failed');
  const scan = service.getScan({ scanId: f.scanId });
  assert.equal(scan.status, 'failed');
  assert.equal(scan.bss.length, 0);
  assert.match(scan.message, /permiso de ubicación/);
  assert.equal(scan.networkId, null);
});

test('error de la captura: se guarda el escaneo fallido y el trabajo termina con el error', async () => {
  const boom = { capture: async () => Promise.reject(new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'Windows no pudo hacer el escaneo Wi-Fi.' })) };
  const { service, finished, jobs } = setup({ capture: boom });
  const ends = [];
  jobs.on('end', (e) => ends.push(e));
  const f = await finished(service.scan({ networkId: null, location: null }).jobId);
  assert.equal(f.status, 'failed');
  assert.equal(f.error.code, 'E_PROCESS_FAILED');
  const scan = service.getScan({ scanId: f.scanId });
  assert.deepEqual([scan.status, scan.source, scan.message, scan.bss.length], ['failed', null, 'Windows no pudo hacer el escaneo Wi-Fi.', 0]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ends[0].status, 'failed');
});

test('cancelar: el escaneo queda cancelado; con otro trabajo en curso, E_BUSY', async () => {
  const slow = { capture: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) };
  const { service, finished, jobs } = setup({ capture: slow });
  const { jobId } = service.scan({ networkId: null, location: null });
  assert.throws(() => service.scan({ networkId: null, location: null }), { code: 'E_BUSY' });
  assert.throws(() => jobs.start('otra', async () => {}, { timeoutMs: 1000 }), { code: 'E_BUSY' });
  assert.deepEqual(service.cancel('00000000-0000-0000-0000-000000000000'), { cancelled: false });
  assert.deepEqual(service.cancel(jobId), { cancelled: true });
  const f = await finished(jobId);
  assert.equal(f.status, 'cancelled');
  assert.equal(service.getScan({ scanId: f.scanId }).status, 'cancelled');
});

test('una red inexistente no inicia el escaneo', () => {
  const { service, events } = setup();
  assert.throws(() => service.scan({ networkId: 999, location: null }), { code: 'E_INVALID_ARG' });
  assert.equal(events.length, 0);
});

test('lo visto es inmutable; borrar el escaneo lo borra; borrar la red deja el escaneo sin red', async () => {
  const { db, service, net, finished, topo, activity } = setup();
  const a = await finished(service.scan({ networkId: net.id, location: 'Oficina 2' }).jobId);
  assert.throws(() => db.prepare('UPDATE wifi_bss SET rssi_dbm = -1 WHERE scan_id = ?').run(a.scanId), /no se modifica/);

  const b = await finished(service.scan({ networkId: net.id, location: null }).jobId);
  assert.deepEqual(service.deleteScan({ scanId: b.scanId }), { deleted: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wifi_bss WHERE scan_id = ?').get(b.scanId).n, 0);
  assert.throws(() => service.getScan({ scanId: b.scanId }), { code: 'E_INVALID_ARG' });
  assert.deepEqual(activity().at(-1), { action: 'wifi-scan-deleted', networkId: net.id, detail: { scanId: b.scanId, bss: 14 } });

  topo.deleteNetwork(net.id);
  const kept = service.getScan({ scanId: a.scanId });
  assert.equal(kept.networkId, null);
  assert.equal(kept.bss.length, 14);
});

test('último escaneo por punto de medición e historial de BSSID de la red', async () => {
  const { service, net, finished, repo } = setup();
  const first = await finished(service.scan({ networkId: net.id, location: 'Recepción' }).jobId);
  const second = await finished(service.scan({ networkId: net.id, location: 'Recepción' }).jobId);
  const other = await finished(service.scan({ networkId: net.id, location: 'Depósito' }).jobId);
  const noLoc = await finished(service.scan({ networkId: net.id, location: null }).jobId);
  await finished(service.scan({ networkId: null, location: 'Recepción' }).jobId);
  const latest = repo.latestScansByLocation(net.id);
  assert.deepEqual(latest.map((s) => [s.location, s.id]), [['Depósito', other.scanId], ['Recepción', second.scanId], [null, noLoc.scanId]]);
  assert.ok(!latest.some((s) => s.id === first.scanId));
  assert.equal(latest[0].bss.length, 14);

  const hist = repo.bssidHistory(net.id);
  assert.equal(hist.length, 11, 'los 14 BSSID menos los 3 ocultos');
  assert.ok(hist.every((h) => h.scans === 4));
  assert.equal(service.listScans({ networkId: net.id }).length, 4);
  assert.equal(service.listScans({ networkId: null }).length, 1);
  assert.equal(service.listScans({}).length, 5);
});

test('SSID propios y BSSID aprobados, con su registro de actividad', () => {
  const { service, net, activity } = setup();
  const s = service.addSsid({ networkId: net.id, ssid: 'RedEjemplo', guest: false, note: null });
  service.addSsid({ networkId: net.id, ssid: 'RedEjemplo-Invitados', guest: true, note: 'Aislado' });
  assert.throws(() => service.addSsid({ networkId: net.id, ssid: 'RedEjemplo', guest: false, note: null }), { code: 'E_INVALID_ARG', message: /ya está marcado/ });
  assert.deepEqual(service.listSsids({ networkId: net.id }).map((x) => [x.ssid, x.guest, x.note]), [['RedEjemplo', false, null], ['RedEjemplo-Invitados', true, 'Aislado']]);
  assert.deepEqual([service.updateSsid({ ssidId: s.id, guest: true }).guest, service.updateSsid({ ssidId: s.id, note: 'x' }).note], [true, 'x']);
  assert.equal(service.listSsids({ networkId: net.id })[0].guest, true, 'cambiar la nota no cambia «invitados»');
  assert.deepEqual(service.removeSsid({ ssidId: s.id }), { removed: true });
  assert.throws(() => service.removeSsid({ ssidId: s.id }), { code: 'E_INVALID_ARG' });

  const ap = service.approveBssid({ networkId: net.id, bssid: '02:00:00:00:00:01', ssid: 'RedEjemplo', note: null });
  assert.equal(service.approveBssid({ networkId: net.id, bssid: '02:00:00:00:00:01', ssid: 'RedEjemplo', note: 'AP del piso 2' }).id, ap.id, 'aprobar otra vez actualiza');
  assert.deepEqual(service.listApprovals({ networkId: net.id }).map((x) => [x.bssid, x.note]), [['02:00:00:00:00:01', 'AP del piso 2']]);
  assert.deepEqual(service.removeApproval({ approvalId: ap.id }), { removed: true });

  const actions = activity().map((a) => a.action);
  assert.deepEqual(actions.slice(1), ['ssid-added', 'ssid-added', 'ssid-updated', 'ssid-updated', 'ssid-removed', 'bssid-approved', 'bssid-approved', 'bssid-removed']);
  assert.ok(!JSON.stringify(activity()).includes('RedEjemplo'), 'la actividad no guarda SSID ni BSSID');
});

test('canales IPC: esquema cerrado, normalización y errores de validación', async () => {
  const handlers = new Map();
  const router = createIpcRouter({ ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler() {} }, isTrustedOrigin: () => true });
  const { service, net, finished } = setup();
  registerWifiHandlers(router, service);
  assert.equal(router.channels().length, 17);
  const call = (ch, arg) => handlers.get(ch)({ senderFrame: { url: 'app://v-raptor/index.html' } }, ...(arg === undefined ? [] : [arg]));

  const started = await call('wifi:scan', { networkId: net.id, location: '  Sala de reuniones  ' });
  assert.equal(started.ok, true);
  const f = await finished(started.data.jobId);
  assert.equal(service.getScan({ scanId: f.scanId }).location, 'Sala de reuniones');

  for (const [ch, arg] of [
    ['wifi:scan', { networkId: net.id }],
    ['wifi:scan', { networkId: net.id, location: '   ' }],
    ['wifi:scan', { networkId: 0, location: null }],
    ['wifi:scan', { networkId: null, location: null, extra: 1 }],
    ['wifi:addSsid', { networkId: net.id, ssid: 'x'.repeat(33), guest: false, note: null }],
    ['wifi:addSsid', { networkId: net.id, ssid: 'ñ'.repeat(17), guest: false, note: null }],
    ['wifi:addSsid', { networkId: net.id, ssid: 'a\u0007b', guest: false, note: null }],
    ['wifi:approveBssid', { networkId: net.id, bssid: '02:00:00:00:00:0G', ssid: null, note: null }],
    ['wifi:cancel', { jobId: 'x' }],
    ['wifi:getState', { a: 1 }],
  ]) {
    const r = await call(ch, arg);
    assert.equal(r.ok, false, `${ch} ${JSON.stringify(arg)}`);
    assert.equal(r.error.code, 'E_INVALID_ARG');
  }
  const ok = await call('wifi:approveBssid', { networkId: net.id, bssid: '02-00-00-00-00-0a', ssid: null, note: null });
  assert.equal(ok.data.bssid, '02:00:00:00:00:0A');
  assert.equal((await call('wifi:listScans')).data.length, 1);
  assert.equal((await call('wifi:listScans', { networkId: null })).data.length, 0);
});

test('escaneo real con la radio de este equipo', { skip: process.env.VRAPTOR_WIFI_REAL !== '1' && 'solo con VRAPTOR_WIFI_REAL=1' }, async () => {
  const exec = createSafeExec({ tools: systemTools() });
  const { service, finished } = setup({ capture: createWifiCapture({ exec }) });
  const f = await finished(service.scan({ networkId: null, location: null }).jobId);
  const scan = service.getScan({ scanId: f.scanId });
  assert.equal(scan.status, 'completed', scan.message ?? '');
  assert.ok(scan.bss.length > 0);
  assert.ok(scan.bss.every((b) => Number.isInteger(b.channel) && ['2.4', '5', '6'].includes(b.band)));
});

test('análisis de una red y de un escaneo (14.3), y reglas Wi-Fi en la Seguridad de la red con la anonimización de los SSID', async () => {
  const { service, net, finished, repo, topo, db, jobs } = setup();
  service.addSsid({ networkId: net.id, ssid: 'RedEjemplo', guest: false, note: null });
  const f1 = await finished(service.scan({ networkId: net.id, location: 'Recepción' }).jobId);
  const f2 = await finished(service.scan({ networkId: net.id, location: 'Recepción' }).jobId);
  assert.deepEqual([f1.status, f2.status], ['completed', 'completed']);

  // De la red: el último escaneo de cada punto (el segundo); la muestra real con un SSID propio.
  const a = service.analysis({ networkId: net.id });
  assert.deepEqual(a.scans.map((s) => s.id), [f2.scanId]);
  assert.deepEqual(a.totals, { networks: 14, own: 1, neighbors: 13 });
  assert.deepEqual(a.coverage.map((c) => [c.ssid, c.points[0].location, c.points[0].level]), [['RedEjemplo', 'Recepción', 'good']]);
  assert.equal(a.suggestions['2.4'].channel, 1);
  // De un escaneo: solo ese, con los SSID de su red.
  assert.equal(service.analysis({ scanId: f1.scanId }).scans[0].id, f1.scanId);
  assert.throws(() => service.analysis({}), (e) => e.code === ErrorCode.INVALID_ARG);

  // Seguridad: RedEjemplo usa WPA2-Personal con AES, sin WPA3 (baja, informativa).
  const saved = new Map();
  const topoService = createTopologyService({
    exec: createSafeExec({ tools: {} }),
    jobs,
    repo: topo,
    wifiRepo: repo,
    networkInfo: { getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) },
    broadcast: () => {},
    chooseSavePath: async ({ defaultName }) => defaultName,
    writeFile: async (file, data) => void saved.set(file, String(data)),
    renderPdf: async (html) => html,
    testOverrides: { readNeighbors: async () => ({ entries: [], errors: [] }) },
  });
  const sec = topoService.getSecurity({ networkId: net.id });
  const wifi = sec.findings.filter((x) => x.rule.startsWith('wifi-'));
  assert.deepEqual(wifi.map((x) => [x.rule, x.fingerprint, x.severity, x.status]), [['wifi-no-wpa3', 'wifi-no-wpa3:RedEjemplo', 'low', 'open']]);
  assert.equal(sec.rules['wifi-open'], 'Red Wi-Fi propia sin cifrado');

  // Exportación anonimizada de los hallazgos: el SSID propio pasa a «Red propia 1» y el BSSID a [MAC].
  const out = await topoService.exportTable({ networkId: net.id, kind: 'findings', proposalId: null, version: null, format: 'json', anonymize: true });
  const text = saved.get(out.fileName);
  assert.ok(!text.includes('RedEjemplo') && !text.includes('02:00:00:00:00:0D') && !text.includes('Recepción'), 'sin el SSID, el BSSID ni el punto de medición');
  assert.match(text, /«Red propia 1» usa WPA2-Personal sin WPA3/);
  assert.match(text, /BSSID \[MAC\] en «Punto 1»/);
  db.close();
});

test('exportaciones (14.4): escaneo anonimizado y cobertura; la ruta la elige el proceso principal y se anota sin SSID', async () => {
  const saved = new Map();
  const exports = { chooseSavePath: async ({ defaultName }) => defaultName, writeFile: async (file, data) => void saved.set(file, String(data)), renderPdf: async (html) => `PDF:${html.length}`, appVersion: 'test' };
  const { service, net, finished, activity } = setup({ exports });
  service.addSsid({ networkId: net.id, ssid: 'RedEjemplo', guest: false, note: null });
  const f = await finished(service.scan({ networkId: net.id, location: 'Recepción' }).jobId);

  const r = await service.exportScan({ scanId: f.scanId, format: 'json', anonymize: true });
  assert.equal(r.saved, true);
  assert.match(r.fileName, /^v-raptor-wifi-escaneo-wifi-\d{4}-\d{2}-\d{2}\.json$/, 'sin el nombre de la red al anonimizar');
  const text = saved.get(r.fileName);
  const json = JSON.parse(text);
  assert.deepEqual([json.anonymized, json.network, json.scan.location, json.count], [true, 'Red (anonimizada)', 'Punto 1', 14]);
  assert.ok(!/RedEjemplo|Vecina|02:00:00|Recepción|Oficina/.test(text));
  assert.equal(json.rows.filter((x) => x.Propia === 'Sí').length, 1);

  const c = await service.exportCoverage({ networkId: net.id, format: 'csv', anonymize: false });
  assert.match(c.fileName, /^v-raptor-wifi-cobertura-Oficina-/);
  assert.match(saved.get(c.fileName), /RedEjemplo,No,Recepción,/);
  const pdf = await service.exportScan({ scanId: f.scanId, format: 'pdf', anonymize: false });
  assert.match(saved.get(pdf.fileName), /^PDF:\d+$/);

  const logged = activity().filter((a) => a.action === 'export');
  assert.deepEqual(logged.map((a) => [a.detail.what, a.detail.format, a.detail.anonymized]), [['wifi-escaneo', 'json', true], ['wifi-cobertura', 'csv', false], ['wifi-escaneo', 'pdf', false]]);
  assert.ok(!JSON.stringify(logged).includes('RedEjemplo'));

  // Sin dependencias de exportación (por ejemplo, en pruebas), se informa y no se escribe nada.
  const bare = setup();
  await assert.rejects(bare.service.exportCoverage({ networkId: bare.net.id, format: 'csv', anonymize: false }), (e) => e.code === ErrorCode.INVALID_ARG);
  // El diálogo cancelado no escribe ni anota.
  const cancel = setup({ exports: { ...exports, chooseSavePath: async () => null } });
  assert.deepEqual(await cancel.service.exportCoverage({ networkId: cancel.net.id, format: 'csv', anonymize: false }), { saved: false });
});
