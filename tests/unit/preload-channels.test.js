import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createIpcRouter } from '../../src/main/ipc/router.js';
import { registerAppHandlers } from '../../src/main/ipc/handlers/app.js';
import { registerSettingsHandlers } from '../../src/main/ipc/handlers/settings.js';
import { registerNetworkHandlers } from '../../src/main/ipc/handlers/network.js';
import { registerInternetHandlers } from '../../src/main/ipc/handlers/internet.js';
import { registerLanHandlers } from '../../src/main/ipc/handlers/lan.js';
import { registerDiagnosticsHandlers } from '../../src/main/ipc/handlers/diagnostics.js';
import { registerHistoryHandlers } from '../../src/main/ipc/handlers/history.js';
import { registerTopologyHandlers } from '../../src/main/ipc/handlers/topology.js';
import { registerSnmpHandlers } from '../../src/main/ipc/handlers/snmp.js';
import { registerIntelHandlers } from '../../src/main/ipc/handlers/intel.js';
import { registerWifiHandlers } from '../../src/main/ipc/handlers/wifi.js';
import { registerReportHandlers } from '../../src/main/ipc/handlers/report.js';

const preload = readFileSync(new URL('../../src/preload/preload.cjs', import.meta.url), 'utf8');

test('el preload expone exactamente los canales registrados en el main', () => {
  const router = createIpcRouter({ ipcMain: { handle() {}, removeHandler() {} }, isTrustedOrigin: () => true });
  registerAppHandlers(router, { name: 'V-RAPTOR', version: '0.0.0', isPackaged: false });
  registerSettingsHandlers(router, { get() {}, update() {} });
  registerNetworkHandlers(router, { networkInfo: {}, connectivity: {} });
  registerInternetHandlers(router, { service: {}, listServers: async () => [] });
  registerLanHandlers(router, {});
  registerDiagnosticsHandlers(router, {});
  registerHistoryHandlers(router, {});
  registerTopologyHandlers(router, {});
  registerSnmpHandlers(router, {});
  registerIntelHandlers(router, {});
  registerWifiHandlers(router, {});
  registerReportHandlers(router, {});
  const registered = new Set(router.channels());
  const used = [...preload.matchAll(/invoke\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(used.length > 0);
  for (const ch of used) assert.ok(registered.has(ch), `canal sin handler: ${ch}`);
  assert.deepEqual(new Set(used), registered, 'hay handlers que el preload no expone (o viceversa)');
});

test('el objeto expuesto no incluye objetos de Electron/Node', () => {
  const exposed = preload.slice(preload.indexOf('const api'));
  for (const forbidden of ['ipcRenderer,', 'ipcRenderer:', 'require', 'process', '.send(', '.on(']) {
    assert.ok(!exposed.includes(forbidden), `expone ${forbidden}`);
  }
  assert.match(preload, /exposeInMainWorld\('vraptor', api\)/);
});
