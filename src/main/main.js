/**
 * Proceso principal de V-RAPTOR: ciclo de vida y composición de módulos.
 * No contiene lógica de negocio; solo conecta servicios, IPC, seguridad y ventana.
 */
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { app, ipcMain, nativeTheme, protocol, session } from 'electron';
import { APP_ENTRY_URL, handleAppProtocol, isTrustedOrigin, registerAppSchemePrivileges } from './app-protocol.js';
import { applySessionPolicies, applyWebContentsPolicies } from './security.js';
import { createIpcRouter } from './ipc/router.js';
import { registerAppHandlers } from './ipc/handlers/app.js';
import { registerSettingsHandlers } from './ipc/handlers/settings.js';
import { createSettingsStore } from './settings.js';
import { createMainWindow } from './window.js';
import { runSelfTest } from './self-test.js';

const SRC_DIR = path.resolve(import.meta.dirname, '..');
const RENDERER_DIR = path.join(SRC_DIR, 'renderer');
const PRELOAD_PATH = path.join(SRC_DIR, 'preload', 'preload.cjs');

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

  app.whenReady().then(() => {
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
    registerAppHandlers(router, { name: app.getName(), version: app.getVersion(), isPackaged: app.isPackaged });
    registerSettingsHandlers(router, settings);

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
