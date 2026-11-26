/**
 * Preload de V-RAPTOR (CommonJS: los preloads con sandbox no admiten ESM).
 *
 * Única superficie expuesta al renderer: window.vraptor.
 * - Cada función invoca un canal con nombre fijo; el renderer no puede elegir canales.
 * - No se exponen ipcRenderer, require, process ni ningún objeto de Node/Electron.
 * - Las respuestas llegan como sobre { ok, data | error } y se desempaquetan en renderer/js/api.js.
 *
 * Mantener sincronizada la lista de canales con los handlers del main
 * (tests/unit/preload-channels.test.js lo verifica).
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (arg) =>
  arg === undefined ? ipcRenderer.invoke(channel) : ipcRenderer.invoke(channel, arg);

const api = Object.freeze({
  app: Object.freeze({
    getInfo: invoke('app:getInfo'),
  }),
  settings: Object.freeze({
    get: invoke('settings:get'),
    update: invoke('settings:update'),
  }),
});

contextBridge.exposeInMainWorld('vraptor', api);
