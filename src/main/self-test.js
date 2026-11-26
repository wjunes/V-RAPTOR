/**
 * Autoverificación de la app real (solo en desarrollo: `npm run test:electron`).
 *
 * Inspecciona la ventana ya cargada: webPreferences efectivas, lo que el renderer puede
 * ver y hacer, navegación por todas las secciones, tema y configuración.
 * Usa un perfil temporal (ver main.js). No genera tráfico externo: las URL de prueba
 * se bloquean antes de salir (CSP + webRequest).
 */
import { writeFileSync } from 'node:fs';
import { openDatabase, currentSchemaVersion } from '../persistence/db.js';
import { isTrustedOrigin } from './app-protocol.js';

/* Se ejecuta en el renderer: debe ser autocontenida. */
async function rendererProbe() {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const waitFor = async (fn, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(25);
    }
    return fn();
  };
  const main = document.getElementById('main');
  const r = {};

  r.typeofRequire = typeof require;
  r.typeofProcess = typeof process;
  r.typeofModule = typeof module;
  r.typeofBuffer = typeof Buffer;
  r.typeofIpcRenderer = typeof ipcRenderer;
  r.vraptorKeys = Object.keys(window.vraptor || {});
  r.vraptorSettingsKeys = Object.keys(window.vraptor?.settings || {});
  r.vraptorFrozen = Object.isFrozen(window.vraptor) && Object.isFrozen(window.vraptor.settings);
  r.origin = location.origin;
  r.info = await window.vraptor.app.getInfo();
  r.invalidArg = await window.vraptor.app.getInfo({ x: 1 });
  r.fetchBlocked = await fetch('https://example.invalid/').then(() => false, () => true);
  r.windowOpenBlocked = window.open('https://example.invalid/') === null;

  // Navegación por todas las secciones.
  const links = [...document.querySelectorAll('#nav-list a[data-route]')];
  r.routes = [];
  for (const a of links) {
    const path = a.dataset.route;
    location.hash = `#/${path}`;
    const ok = await waitFor(() => main.dataset.route === path && !main.querySelector('.state-loading') && main.querySelector('h1'));
    r.routes.push({
      path,
      rendered: Boolean(ok),
      h1: main.querySelector('h1')?.textContent,
      current: a.getAttribute('aria-current') === 'page',
      error: Boolean(main.querySelector('.alert-error')),
    });
  }

  // Acerca de: datos reales del entorno.
  location.hash = '#/acerca';
  await waitFor(() => main.dataset.route === 'acerca' && main.querySelector('#env-info'));
  const dd = [...main.querySelectorAll('#env-info dd')];
  r.envRows = dd.length;
  r.envElectron = dd[1]?.textContent;

  // Tema: el proceso principal cambia nativeTheme y el CSS lo refleja.
  const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
  await window.vraptor.settings.update({ theme: 'dark' });
  r.themeDark = await waitFor(() => dark() && getComputedStyle(document.body).backgroundColor === 'rgb(14, 19, 24)');
  await window.vraptor.settings.update({ theme: 'light' });
  r.themeLight = await waitFor(() => !dark() && getComputedStyle(document.body).backgroundColor === 'rgb(244, 246, 249)');
  await window.vraptor.settings.update({ theme: 'system' });

  // Configuración: validación en el main y persistencia.
  r.badTheme = await window.vraptor.settings.update({ theme: 'rosa' });
  r.badSpeed = await window.vraptor.settings.update({ contractedDownloadMbps: -5 });
  r.extraKey = await window.vraptor.settings.update({ admin: true });
  r.saved = await window.vraptor.settings.update({ contractedDownloadMbps: 300, contractedUploadMbps: null });
  r.reloaded = await window.vraptor.settings.get();

  // El panel muestra el dato declarado por el usuario.
  location.hash = '#/panel';
  r.dashboardContracted = await waitFor(() => {
    if (main.dataset.route !== 'panel' || main.querySelector('.state-loading')) return null;
    const card = main.querySelector('[aria-label="Contratada · bajada"]');
    return card?.dataset.state === 'ready' ? card.querySelector('.card-value')?.textContent : null;
  });

  // Formulario de configuración: un valor inválido se marca y no se guarda.
  location.hash = '#/configuracion';
  await waitFor(() => main.dataset.route === 'configuracion' && main.querySelector('#contracted-down'));
  const input = main.querySelector('#contracted-down');
  input.value = 'abc';
  main.querySelector('form').requestSubmit();
  await sleep(50);
  r.formInvalidMarked = input.getAttribute('aria-invalid') === 'true';
  r.formNotSaved = (await window.vraptor.settings.get()).data.contractedDownloadMbps === 300;

  r.globalAlertHidden = document.getElementById('global-alert').hidden;
  return r;
}

export async function runSelfTest(win, outPath, { consoleErrors = [] } = {}) {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), ...(pass ? {} : { detail }) });

  try {
    const prefs = win.webContents.getLastWebPreferences();
    check('contextIsolation habilitado', prefs.contextIsolation === true);
    check('nodeIntegration deshabilitado', prefs.nodeIntegration === false);
    check('sandbox habilitado', prefs.sandbox === true);
    check('webSecurity habilitado', prefs.webSecurity === true);
    check('webviewTag deshabilitado', prefs.webviewTag === false);

    const r = await win.webContents.executeJavaScript(`(${rendererProbe.toString()})()`, true);
    check('renderer sin require', r.typeofRequire === 'undefined');
    check('renderer sin process', r.typeofProcess === 'undefined');
    check('renderer sin module', r.typeofModule === 'undefined');
    check('renderer sin Buffer', r.typeofBuffer === 'undefined');
    check('renderer sin ipcRenderer', r.typeofIpcRenderer === 'undefined');
    check('API expuesta mínima', JSON.stringify(r.vraptorKeys) === '["app","settings"]' && JSON.stringify(r.vraptorSettingsKeys) === '["get","update"]', r);
    check('API congelada', r.vraptorFrozen);
    check('origen app://vraptor', isTrustedOrigin(r.origin + '/'), r.origin);
    check('IPC app:getInfo responde datos reales', r.info?.ok === true && r.info.data.electron === process.versions.electron, r.info);
    check('IPC rechaza argumentos no válidos', r.invalidArg?.ok === false && r.invalidArg.error.code === 'E_INVALID_ARG', r.invalidArg);
    check('fetch externo bloqueado', r.fetchBlocked);
    check('window.open bloqueado', r.windowOpenBlocked);

    check('navegación: 8 secciones', r.routes.length === 8, r.routes);
    for (const route of r.routes) {
      check(`sección ${route.path} se muestra sin errores`, route.rendered && route.h1 && route.current && !route.error, route);
    }
    check('Acerca de muestra el entorno real', r.envRows === 7 && r.envElectron === process.versions.electron, r);
    check('tema oscuro aplicado', r.themeDark);
    check('tema claro aplicado', r.themeLight);
    check('configuración rechaza tema inválido', r.badTheme?.error?.code === 'E_INVALID_ARG', r.badTheme);
    check('configuración rechaza velocidad negativa', r.badSpeed?.error?.code === 'E_INVALID_ARG', r.badSpeed);
    check('configuración rechaza claves desconocidas', r.extraKey?.error?.code === 'E_INVALID_ARG', r.extraKey);
    check('configuración se guarda y relee', r.saved?.ok && r.reloaded?.data?.contractedDownloadMbps === 300 && r.reloaded.data.contractedUploadMbps === null, r);
    check('panel muestra la velocidad contratada', /^300\s*Mbps$/.test(r.dashboardContracted ?? ''), r.dashboardContracted);
    check('formulario marca valores inválidos', r.formInvalidMarked);
    check('formulario no guarda valores inválidos', r.formNotSaved);
    check('sin errores globales en la interfaz', r.globalAlertHidden);

    const before = win.webContents.getURL();
    await win.webContents.executeJavaScript(`location.href = 'https://example.invalid/'; true`, true);
    await new Promise((res) => setTimeout(res, 500));
    check('navegación externa bloqueada', win.webContents.getURL() === before, win.webContents.getURL());

    // Errores esperados: los provocados a propósito por esta prueba (fetch/window.open/navegación bloqueados).
    const unexpected = consoleErrors.filter((m) => !m.includes('example.invalid'));
    check('consola sin errores (incluye violaciones de CSP)', unexpected.length === 0, unexpected);

    const db = openDatabase(':memory:');
    const sqliteVersion = db.prepare('SELECT sqlite_version() AS v').get().v;
    check('node:sqlite operativo en el main', currentSchemaVersion(db) === 0, sqliteVersion);
    db.close();
  } catch (err) {
    check('autoverificación sin excepciones', false, String(err?.stack ?? err));
  }

  const result = {
    passed: checks.every((c) => c.pass),
    versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome },
    checks,
  };
  const json = JSON.stringify(result, null, 2);
  if (outPath) writeFileSync(outPath, json);
  else console.log(json);
  return result.passed;
}
