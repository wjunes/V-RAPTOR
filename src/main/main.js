/**
 * Proceso principal de V-RAPTOR: ciclo de vida y composición de módulos.
 * No contiene lógica de negocio; solo conecta servicios, IPC, seguridad y ventana.
 */
import path from 'node:path';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, powerMonitor, protocol, safeStorage, session, shell, utilityProcess } from 'electron';
import { APP_ENTRY_URL, handleAppProtocol, isTrustedOrigin, registerAppSchemePrivileges } from './app-protocol.js';
import { applySessionPolicies, applyWebContentsPolicies } from './security.js';
import { createIpcRouter } from './ipc/router.js';
import { registerAppHandlers } from './ipc/handlers/app.js';
import { registerSettingsHandlers } from './ipc/handlers/settings.js';
import { registerNetworkHandlers } from './ipc/handlers/network.js';
import { createSettingsStore } from './settings.js';
import { createMainWindow } from './window.js';
import { createSelfTestTargets, runSelfTest } from './self-test.js';
import { createSafeExec, linuxIperfPath, systemTools } from '../platform/safe-exec.js';
import { createNetworkInfoService } from '../services/network-info/index.js';
import { createConnectivityService } from '../services/connectivity.js';
import { locateServers } from '../services/internet/ndt7/locate.js';
import { openDatabase } from '../persistence/db.js';
import { createInternetTestsRepository } from '../persistence/internet-tests.js';
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { JobManager } from './jobs.js';
import { createInternetTestService } from './internet-test.js';
import { registerInternetHandlers } from './ipc/handlers/internet.js';
import { registerLanHandlers } from './ipc/handlers/lan.js';
import { createLanService } from './lan-test.js';
import { createLanTestsRepository } from '../persistence/lan-tests.js';
import { createDiagnosticsRepository } from '../persistence/diagnostics.js';
import { createDiagnosticsService } from './diagnostics.js';
import { registerDiagnosticsHandlers } from './ipc/handlers/diagnostics.js';
import { createTopologyRepository } from '../persistence/topology.js';
import { createSnmpCredentialRepository } from '../persistence/snmp-credentials.js';
import { createSecretVault } from './secret-vault.js';
import { createSnmpCredentialService } from './snmp-credentials.js';
import { registerSnmpHandlers } from './ipc/handlers/snmp.js';
import { createApiCredentialRepository, createTlsPinRepository } from '../persistence/api-credentials.js';
import { createApiCredentialService } from './api-credentials.js';
import { createTlsPinService } from './tls-pins.js';
import { registerIntelHandlers } from './ipc/handlers/intel.js';
import { createTopologyService } from './topology.js';
import { registerTopologyHandlers } from './ipc/handlers/topology.js';
import { createMonitorScheduler } from './monitor-scheduler.js';
import { createHistoryRepository } from '../persistence/history.js';
import { createHistoryService } from './history.js';
import { registerHistoryHandlers } from './ipc/handlers/history.js';
import { createWifiRepository } from '../persistence/wifi.js';
import { createWifiCapture } from '../services/wifi/index.js';
import { createWifiService } from './wifi.js';
import { registerWifiHandlers } from './ipc/handlers/wifi.js';
import { registerReportHandlers } from './ipc/handlers/report.js';
import { createClientReportService } from './client-report.js';
import { createClientReportRepository } from '../persistence/client-reports.js';
import { renderPdf, renderPng } from './report-window.js';
import { writeFile } from 'node:fs/promises';
import { createLogger } from './logger.js';
import { runSmokeTest } from './smoke-test.js';

const SRC_DIR = path.resolve(import.meta.dirname, '..');
const RENDERER_DIR = path.join(SRC_DIR, 'renderer');
const PRELOAD_PATH = path.join(SRC_DIR, 'preload', 'preload.cjs');
const WORKER_PATH = path.join(SRC_DIR, 'services', 'internet', 'worker.js');
// Nombre y versión desde el package.json del proyecto: app.getVersion() devuelve la versión
// de Electron cuando la app se lanza desde otro punto de entrada (p. ej. la autoverificación).
const PKG = JSON.parse(readFileSync(path.join(SRC_DIR, '..', 'package.json'), 'utf8'));
const APP_VERSION = PKG.version;

/** Repositorio que falla de forma controlada cuando la base de datos no está disponible. */
function unavailableRepository(cause) {
  const fail = () => {
    throw new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: cause?.detail ?? cause?.message });
  };
  // Cualquier método del repositorio informa que la base no está disponible.
  return new Proxy({}, { get: (_target, prop) => (prop === 'then' ? undefined : fail) });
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

// Prueba de humo (también en la app empaquetada): perfil temporal junto al archivo de resultado.
const smokeArg = process.argv.find((a) => a.startsWith('--smoke-test='));
const smokeOut = smokeArg ? path.resolve(smokeArg.slice('--smoke-test='.length)) : null;
if (smokeOut && !selfTest) app.setPath('userData', path.join(path.dirname(smokeOut), 'smoke-profile'));

if (!selfTest && !smokeOut && !app.requestSingleInstanceLock()) {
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

  // Registro técnico (§8). En desarrollo también se muestra en la consola.
  const log = createLogger({ dir: path.join(app.getPath('userData'), 'logs'), echo: !app.isPackaged });
  process.on('uncaughtException', (err) => log.error('main', 'excepción no controlada', err));
  process.on('unhandledRejection', (err) => log.error('main', 'promesa rechazada sin manejar', err));
  // Caídas de procesos auxiliares (GPU, red, medición): se registran; la app sigue funcionando.
  app.on('child-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') log.warn('proceso', `${d.type}${d.name ? ` (${d.name})` : ''} terminó: ${d.reason}, código ${d.exitCode}`);
  });

  const exec = createSafeExec({ tools: systemTools() });
  app.on('before-quit', () => exec.killAll());

  app.whenReady().then(async () => {
    applySessionPolicies(session.defaultSession);
    handleAppProtocol(protocol, RENDERER_DIR, { img: path.join(SRC_DIR, 'img') });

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
      onInternalError: (err, channel) => log.error(`ipc:${channel}`, 'error interno', err),
    });
    registerAppHandlers(router, { name: PKG.productName ?? PKG.name, version: APP_VERSION, isPackaged: app.isPackaged }, { openExternal: (url) => shell.openExternal(url) });
    registerSettingsHandlers(router, settings);

    // En autoverificación la conectividad y la medición usan servidores locales (sin tráfico externo).
    const selfTestTargets = selfTest ? await createSelfTestTargets() : null;
    if (selfTestTargets) app.on('will-quit', () => selfTestTargets.close());
    const networkInfo = createNetworkInfoService({ exec });
    const connectivity = createConnectivityService(selfTestTargets ? { targets: selfTestTargets.targets } : {});
    registerNetworkHandlers(router, { networkInfo, connectivity });

    // Persistencia local. Si la base no abre, la app sigue funcionando y la prueba informa el error.
    let repo;
    let lanRepo;
    let diagRepo;
    let historyRepo;
    let topoRepo;
    let snmpRepo;
    let apiCredRepo;
    let tlsPinRepo;
    let wifiRepo;
    let reportsRepo;
    try {
      const db = openDatabase(path.join(app.getPath('userData'), 'v-raptor.db'));
      app.on('will-quit', () => db.close());
      repo = createInternetTestsRepository(db);
      lanRepo = createLanTestsRepository(db);
      diagRepo = createDiagnosticsRepository(db);
      historyRepo = createHistoryRepository(db);
      topoRepo = createTopologyRepository(db);
      snmpRepo = createSnmpCredentialRepository(db);
      apiCredRepo = createApiCredentialRepository(db);
      tlsPinRepo = createTlsPinRepository(db);
      wifiRepo = createWifiRepository(db);
      reportsRepo = createClientReportRepository(db);
    } catch (err) {
      log.error('db', 'no se pudo abrir la base de datos', err);
      repo = unavailableRepository(err);
      lanRepo = unavailableRepository(err);
      diagRepo = unavailableRepository(err);
      historyRepo = unavailableRepository(err);
      topoRepo = unavailableRepository(err);
      snmpRepo = unavailableRepository(err);
      apiCredRepo = unavailableRepository(err);
      tlsPinRepo = unavailableRepository(err);
      wifiRepo = unavailableRepository(err);
      reportsRepo = unavailableRepository(err);
    }
    const broadcast = (channel, payload) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
    };

    const identity = { clientName: 'v-raptor', clientVersion: APP_VERSION, userAgent: `v-raptor/${APP_VERSION}` };
    const jobs = new JobManager({ maxConcurrent: 1 });
    app.on('before-quit', () => jobs.cancelAll());
    const internet = createInternetTestService({
      jobs,
      fork: (modulePath) => utilityProcess.fork(modulePath, [], { serviceName: 'V-RAPTOR medición' }),
      workerPath: WORKER_PATH,
      repo,
      settings,
      networkInfo,
      broadcast,
      identity,
      testServer: selfTestTargets?.ndt7 ?? undefined,
      clientOptions: selfTestTargets?.ndt7ClientOptions ?? undefined,
    });
    registerInternetHandlers(router, {
      service: internet,
      listServers: selfTestTargets ? async () => selfTestTargets.servers : () => locateServers(identity),
    });

    registerLanHandlers(
      router,
      createLanService({
        exec,
        jobs,
        settings,
        repo: lanRepo,
        networkInfo,
        broadcast,
        chooseExecutable: async () => {
          const isWindows = process.platform === 'win32';
          const r = await dialog.showOpenDialog(mainWindow, {
            title: isWindows ? 'Seleccionar iperf3.exe' : 'Seleccionar iperf3',
            properties: ['openFile', 'dontAddToRecent'],
            // En Linux los ejecutables no tienen extensión: no se filtra (fase 11, §3.4).
            ...(isWindows ? { filters: [{ name: 'iperf3', extensions: ['exe'] }] } : {}),
          });
          return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
        },
        iperfSpecOverride: selfTestTargets?.iperf3 ?? null,
        systemIperfPath: process.platform === 'linux' ? linuxIperfPath() : null,
      }),
    );

    registerDiagnosticsHandlers(router, createDiagnosticsService({ exec, jobs, repo: diagRepo, networkInfo, connectivity, broadcast }));
    let logoDataUri = null;
    try {
      logoDataUri = `data:image/png;base64,${readFileSync(path.join(SRC_DIR, 'img', 'V-RAPTOR.png')).toString('base64')}`;
    } catch {
      /* el informe se genera sin logo */
    }
    const EXPORT_FILTERS = {
      csv: [{ name: 'CSV', extensions: ['csv'] }],
      'csv-es': [{ name: 'CSV', extensions: ['csv'] }],
      json: [{ name: 'JSON', extensions: ['json'] }],
      pdf: [{ name: 'PDF', extensions: ['pdf'] }],
      markdown: [{ name: 'Markdown', extensions: ['md'] }],
      svg: [{ name: 'Imagen SVG', extensions: ['svg'] }],
      png: [{ name: 'Imagen PNG', extensions: ['png'] }],
    };
    // Credenciales SNMP (bloque 11): secretos cifrados con safeStorage, que ya está listo (app ready).
    const secretVault = createSecretVault({ safeStorage });
    const snmpCredentials = createSnmpCredentialService({ repo: snmpRepo, vault: secretVault });
    // APIs de los equipos (fase 15, bloque 15.8.2): credenciales con el mismo almacén y huellas TLS
    // aceptadas. En la autoverificación, el equipo es el servidor HTTPS de prueba en 127.0.0.1.
    const apiCredentials = createApiCredentialService({ repo: apiCredRepo, vault: secretVault });
    const tlsPins = createTlsPinService({ repo: tlsPinRepo, allowLoopback: Boolean(selfTestTargets) });
    // Wi-Fi (fase 14): en la autoverificación el escaneo usa una captura de prueba (sin la radio) y
    // las exportaciones van a la carpeta temporal de la prueba, sin diálogo.
    registerWifiHandlers(
      router,
      createWifiService({
        capture: selfTestTargets?.wifiCapture ?? createWifiCapture({ exec }),
        jobs,
        repo: wifiRepo,
        broadcast,
        renderPdf,
        writeFile,
        appVersion: APP_VERSION,
        logoDataUri,
        chooseSavePath: selfTestTargets
          ? async ({ defaultName }) => path.join(selfTestTargets.exportDir, defaultName)
          : async ({ defaultName, format }) => {
              const r = await dialog.showSaveDialog(mainWindow, { title: 'Exportar Wi-Fi', defaultPath: path.join(app.getPath('documents'), defaultName), filters: EXPORT_FILTERS[format] });
              return r.canceled || !r.filePath ? null : r.filePath;
            },
      }),
    );
    const topology = createTopologyService({
      snmpCredentials,
      apiCredentials,
      tlsPins,
      wifiRepo,
      fdbStaleDays: () => settings.get().fdbStaleDays,
      exec,
      jobs,
      repo: topoRepo,
      networkInfo,
      broadcast,
      testOverrides: selfTestTargets?.topology ?? null,
      renderPng,
      renderPdf,
      writeFile,
      appVersion: APP_VERSION,
      logoDataUri,
      // En autoverificación se guarda en la carpeta temporal de la prueba, sin diálogo.
      chooseSavePath: selfTestTargets
        ? async ({ defaultName }) => path.join(selfTestTargets.exportDir, defaultName)
        : async ({ defaultName, format }) => {
            const r = await dialog.showSaveDialog(mainWindow, { title: 'Exportar topología', defaultPath: path.join(app.getPath('documents'), defaultName), filters: EXPORT_FILTERS[format] });
            return r.canceled || !r.filePath ? null : r.filePath;
          },
    });
    registerTopologyHandlers(router, topology);

    // Informe para el cliente (fase 14, 14.5): en la autoverificación se guarda en la carpeta temporal, sin diálogo.
    registerReportHandlers(
      router,
      createClientReportService({
        topology,
        wifiRepo,
        historyRepo,
        reportsRepo,
        settings,
        renderPdf,
        writeFile,
        appVersion: APP_VERSION,
        logoDataUri,
        chooseSavePath: selfTestTargets
          ? async ({ defaultName }) => path.join(selfTestTargets.exportDir, defaultName)
          : async ({ defaultName, format }) => {
              const r = await dialog.showSaveDialog(mainWindow, { title: 'Generar el informe', defaultPath: path.join(app.getPath('documents'), defaultName), filters: EXPORT_FILTERS[format] });
              return r.canceled || !r.filePath ? null : r.filePath;
            },
      }),
    );

    // Relevamientos programados (fase 13.4): solo con la app abierta. En la autoverificación las
    // notificaciones no se muestran (se registran) y el temporizador no arranca: la prueba llama a tick().
    const selfTestNotifications = [];
    const monitorScheduler = createMonitorScheduler({
      topology,
      jobs,
      isOnBattery: () => powerMonitor.isOnBatteryPower(),
      notificationsEnabled: () => settings.get().monitorNotifications,
      notify: selfTest
        ? (n) => selfTestNotifications.push(n)
        : ({ title, body }) => {
            if (!Notification.isSupported()) return;
            const n = new Notification({ title, body, silent: false });
            n.on('click', () => {
              if (!mainWindow) return;
              if (mainWindow.isMinimized()) mainWindow.restore();
              mainWindow.focus();
            });
            n.show();
          },
      onError: (err) => log.error('programador', 'error al revisar las programaciones', err),
    });
    if (!selfTest && !smokeOut) monitorScheduler.start();
    // Solo autoverificación: adelanta la próxima corrida de las programaciones activas.
    const forceSchedulesDue = () => {
      for (const sch of topoRepo.listSchedules().filter((x) => x.status === 'active')) topoRepo.updateSchedule(sch.id, { nextRunAt: new Date(Date.now() - 1000).toISOString() }, { quiet: true });
    };
    app.on('before-quit', () => monitorScheduler.stop());

    registerSnmpHandlers(router, snmpCredentials);
    registerIntelHandlers(router, { apiCredentials, tlsPins });

    registerHistoryHandlers(
      router,
      createHistoryService({
        repo: historyRepo,
        appVersion: APP_VERSION,
        logoDataUri,
        renderPdf,
        // En autoverificación se guarda en la carpeta temporal de la prueba, sin diálogo.
        chooseSavePath: selfTestTargets
          ? async ({ defaultName }) => path.join(selfTestTargets.exportDir, defaultName)
          : async ({ defaultName, format }) => {
              const r = await dialog.showSaveDialog(mainWindow, { title: 'Exportar historial', defaultPath: path.join(app.getPath('documents'), defaultName), filters: EXPORT_FILTERS[format] });
              return r.canceled || !r.filePath ? null : r.filePath;
            },
      }),
    );

    mainWindow = createMainWindow({ preloadPath: PRELOAD_PATH, iconPath: path.join(SRC_DIR, 'icons', 'V-RAPTOR.ico'), devTools: !app.isPackaged });
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    // Si el proceso de la interfaz se cae, se registra y se recarga (como máximo 3 veces por minuto).
    const reloads = [];
    mainWindow.webContents.on('render-process-gone', (_e, d) => {
      log.error('renderer', `la interfaz terminó: ${d.reason}, código ${d.exitCode}`);
      if (d.reason === 'clean-exit' || !mainWindow || selfTest) return;
      const t = Date.now();
      while (reloads.length && t - reloads[0] > 60000) reloads.shift();
      if (reloads.length >= 3) return log.error('renderer', 'demasiadas caídas seguidas; no se recarga');
      reloads.push(t);
      mainWindow.reload();
    });
    log.info('app', `V-RAPTOR ${APP_VERSION} iniciado (Electron ${process.versions.electron})`);

    if (smokeOut && !selfTest) {
      mainWindow.webContents.once('did-finish-load', async () => {
        const ok = await runSmokeTest({
          win: mainWindow,
          outPath: smokeOut,
          rendererDir: RENDERER_DIR,
          workerPath: WORKER_PATH,
          fork: (modulePath) => utilityProcess.fork(modulePath, [], { serviceName: 'V-RAPTOR prueba de humo' }),
          renderPdf,
          expectedVersion: APP_VERSION,
          isPackaged: app.isPackaged,
        });
        app.exit(ok ? 0 : 1);
      });
      mainWindow.webContents.once('did-fail-load', () => app.exit(1));
    }

    if (selfTest) {
      const consoleErrors = [];
      mainWindow.webContents.on('console-message', (event) => {
        if (event.level === 'error') consoleErrors.push(String(event.message));
      });
      mainWindow.webContents.once('did-finish-load', async () => {
        const loaded = new URL(mainWindow.webContents.getURL());
        loaded.hash = '';
        const ok = loaded.href === APP_ENTRY_URL && (await runSelfTest(mainWindow, selfTestOut, { consoleErrors, exportDir: selfTestTargets?.exportDir, startupMs: process.uptime() * 1000, getMetrics: () => app.getAppMetrics(), logFile: log.file, snmpCredentials, apiCredentials, monitorScheduler, selfTestNotifications, forceSchedulesDue, probeArgs: { snmpCredential: selfTestTargets?.snmp?.credential ?? null, api: selfTestTargets?.api ?? null } }));
        app.exit(ok ? 0 : 1);
      });
      mainWindow.webContents.once('did-fail-load', () => app.exit(1));
    }
  });

  app.on('window-all-closed', () => app.quit());
}
