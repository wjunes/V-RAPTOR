/**
 * Ventana principal con webPreferences endurecidas.
 */
import path from 'node:path';
import { BrowserWindow, nativeTheme } from 'electron';
import { APP_ENTRY_URL } from './app-protocol.js';

export const SECURE_WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  experimentalFeatures: false,
  navigateOnDragDrop: false,
  spellcheck: false,
});

/**
 * @param {{ preloadPath: string, iconPath?: string, devTools: boolean }} opts
 */
export function createMainWindow({ preloadPath, iconPath, devTools }) {
  const win = new BrowserWindow({
    title: 'V-RAPTOR',
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1318' : '#f4f6f9',
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: path.resolve(preloadPath),
      devTools,
    },
  });

  const syncBackground = () => win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0e1318' : '#f4f6f9');
  nativeTheme.on('updated', syncBackground);
  win.on('closed', () => nativeTheme.off('updated', syncBackground));

  win.once('ready-to-show', () => win.show());
  win.loadURL(APP_ENTRY_URL);
  return win;
}
