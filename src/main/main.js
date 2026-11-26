/**
 * Proceso principal de V-RAPTOR: ciclo de vida y composición de módulos.
 * No contiene lógica de negocio; solo conecta servicios, IPC, seguridad y ventana.
 */
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { app, BrowserWindow, ipcMain, nativeTheme, protocol, session, shell, utilityProcess } from 'electron';
import { APP_ENTRY_URL, handleAppProtocol, isTrustedOrigin, registerAppSchemePrivileges } from './app-protocol.js';
import { applySessionPolicies, applyWebContentsPolicies } from './security.js';
import { createIpcRouter } from './ipc/router.js';
import { registerAppHandlers } from './ipc/handlers/app.js';
import { registerSettingsHandlers } from './ipc/handlers/settings.js';
import { registerNetworkHandlers } from './ipc/handlers/network.js';
import { createSettingsStore } from './settings.js';
import { createMainWindow } from './window.js';
import { createSelfTestTargets, runSelfTest } from './self-test.js';
import { createSafeExec, windowsSystemTools } from '../platform/safe-exec.js';
import { createNetworkInfoService } from '../services/network-info/index.js';
import { createConnectivityService } from '../services/connectivity.js';
import { locateServers } from '../services/internet/ndt7/locate.js';
import { openDatabase } from '../persistence/db.js';
import { createInternetTestsRepository } from '../persistence/internet-tests.js';
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { JobManager } from './jobs.js';
import { createInternetTestService } from './internet-test.js';
import { registerInternetHandlers } from './ipc/handlers/internet.js';

const SRC_DIR = path.resolve(import.meta.dirname, '..');
const RENDERER_DIR = path.join(SRC_DIR, 'renderer');
const PRELOAD_PATH = path.join(SRC_DIR, 'preload', 'preload.cjs');
const WORKER_PATH = path.join(SRC_DIR, 'services', 'internet', 'worker.js');

/** Repositorio que falla de forma controlada cuando la base de datos no está disponible. */
function unavailableRepository(cause) {
  const fail = () => {
    throw new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: cause?.detail ?? cause?.message });
  };
  return { save: fail, recent: fail, lastValid: fail, countSince: fail };
}

const selfTestArg = process.argv.find((a) => a === '--self-test' || a.startsWith('--self-test='));
const selfTest = selfTestArg !== undefined && !app.isPackaged;
const selfTestOut = selfTestArg?.includes('=') ? selfTestArg.slice(selfTestArg.indexOf('=') + 1) : undefined;

// La autoverificación usa un perfil temporal para no tocar la configuración del usuario.
// Si se indica archivo de salida, el perfil va junto a él (quien lanza la prueba limpia esa carpeta).
if (selfTest) {
  const profileDir = selfTestOut
    ? path.join(path.dirname(path.resolve(selfTestOut)), 'profile')
    : mkdtempSync(path.join(tmpdir(), 'vraptor-selftest-profile-'));
  app.setPath('userData', profileDir);
}

if (!selfTest && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  registerAppSchemePrivileges(protocol);
  applyWebContentsPolicies(app);

  let mainWindow = null;

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  const exec = createSafeExec({ tools: process.platform === 'win32' ? windowsSystemTools() : {} });
  app.on('before-quit', () => exec.killAll());

  app.whenReady().then(async () => {
    applySessionPolicies(session.defaultSession);
    handleAppProtocol(protocol, RENDERER_DIR);

    const settings = createSettingsStore({
      filePath: path.join(app.getPath('userData'), 'settings.json'),
      onChange: (next) => {
        nativeTheme.themeSource = next.theme;
      },
    });
    nativeTheme.themeSource = settings.get().theme;

    const router = createIpcRouter({
      ipcMain,
      isTrustedOrigin,
      onInternalError: (err, channel) => console.error(`[ipc:${channel}]`, err),
    });
    registerAppHandlers(router, { name: app.getName(), version: app.getVersion(), isPackaged: app.isPackaged }, { openExternal: (url) => shell.openExternal(url) });
    registerSettingsHandlers(router, settings);

    // En autoverificación la conectividad y la medición usan servidores locales (sin tráfico externo).
    const selfTestTargets = selfTest ? await createSelfTestTargets() : null;
    if (selfTestTargets) app.on('will-quit', () => selfTestTargets.close());
    const networkInfo = createNetworkInfoService({ exec });
    registerNetworkHandlers(router, {
      networkInfo,
      connectivity: createConnectivityService(selfTestTargets ? { targets: selfTestTargets.targets } : {}),
    });

    // Persistencia local. Si la base no abre, la app sigue funcionando y la prueba informa el error.
    let repo;
    try {
      const db = openDatabase(path.join(app.getPath('userData'), 'v-raptor.db'));
      app.on('will-quit', () => db.close());
      repo = createInternetTestsRepository(db);
    } catch (err) {
      console.error('[db]', err);
      repo = unavailableRepository(err);
    }

    const identity = { clientName: 'v-raptor', clientVersion: app.getVersion(), userAgent: `v-raptor/${app.getVersion()}` };
    const jobs = new JobManager({ maxConcurrent: 1 });
    app.on('before-quit', () => jobs.cancelAll());
    const internet = createInternetTestService({
      jobs,
      fork: (modulePath) => utilityProcess.fork(modulePath, [], { serviceName: 'V-RAPTOR medición' }),
      workerPath: WORKER_PATH,
      repo,
      settings,
      networkInfo,
      broadcast: (channel, payload) => {
        for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
      },
      identity,
      testServer: selfTestTargets?.ndt7 ?? undefined,
      clientOptions: selfTestTargets?.ndt7ClientOptions ?? undefined,
    });
    registerInternetHandlers(router, {
      service: internet,
      listServers: selfTestTargets ? async () => selfTestTargets.servers : () => locateServers(identity),
    });

    mainWindow = createMainWindow({ preloadPath: PRELOAD_PATH, devTools: !app.isPackaged });
    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    if (selfTest) {
      const consoleErrors = [];
      mainWindow.webContents.on('console-message', (event) => {
        if (event.level === 'error') consoleErrors.push(String(event.message));
      });
      mainWindow.webContents.once('did-finish-load', async () => {
        const loaded = new URL(mainWindow.webContents.getURL());
        loaded.hash = '';
        const ok = loaded.href === APP_ENTRY_URL && (await runSelfTest(mainWindow, selfTestOut, { consoleErrors }));
        app.exit(ok ? 0 : 1);
      });
      mainWindow.webContents.once('did-fail-load', () => app.exit(1));
    }
  });

  app.on('window-all-closed', () => app.quit());
}
