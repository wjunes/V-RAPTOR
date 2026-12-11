/**
 * Prueba de humo: verifica que la aplicación (también la empaquetada) arranca y que sus
 * piezas internas funcionan desde el paquete ASAR. Se activa con --smoke-test=<archivo>.
 *
 * A diferencia de la autoverificación (solo en desarrollo), no realiza mediciones ni genera
 * tráfico externo: lee la información de red local, abre la base de datos en un perfil
 * temporal, carga el proceso de medición sin ejecutarlo y genera un PDF de prueba en memoria.
 */
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {object} o
 * @param {import('electron').BrowserWindow} o.win
 * @param {string} o.outPath
 * @param {string} o.rendererDir
 * @param {string} o.workerPath
 * @param {(modulePath: string) => object} o.fork
 * @param {(html: string) => Promise<Buffer>} o.renderPdf
 * @param {string} o.expectedVersion
 * @param {boolean} o.isPackaged
 */
export async function runSmokeTest({ win, outPath, rendererDir, workerPath, fork, renderPdf, expectedVersion, isPackaged }) {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), ...(pass ? {} : { detail }) });

  try {
    const prefs = win.webContents.getLastWebPreferences();
    check('ventana con sandbox y aislamiento de contexto', prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false);
    if (isPackaged) {
      // Comprobación de comportamiento: se piden las DevTools y no deben abrirse.
      win.webContents.openDevTools({ mode: 'detach' });
      await new Promise((res) => setTimeout(res, 800));
      const opened = win.webContents.isDevToolsOpened();
      if (opened) win.webContents.closeDevTools();
      check('herramientas de desarrollo deshabilitadas', !opened, { opened });
    }

    const r = await win.webContents.executeJavaScript(
      `(async () => {
        const wait = (ms) => new Promise((res) => setTimeout(res, ms));
        for (let i = 0; i < 100 && !document.querySelector('#main h1'); i++) await wait(50);
        const logo = document.querySelector('.brand-logo');
        const devLogo = document.querySelector('.dev-credit-logo');
        return {
          url: location.href,
          require: typeof require,
          keys: Object.keys(window.vraptor ?? {}),
          h1: document.querySelector('#main h1')?.textContent ?? null,
          logo: logo ? logo.complete && logo.naturalWidth > 0 : false,
          devLogo: devLogo ? devLogo.complete && devLogo.naturalWidth > 0 : false,
          info: await window.vraptor.app.getInfo(),
          snapshot: await window.vraptor.network.getSnapshot(),
          internet: await window.vraptor.internet.getState(),
          history: await window.vraptor.history.list({ kind: 'internet', filter: {}, limit: 1, offset: 0 }),
        };
      })()`,
      true,
    );
    check('interfaz cargada desde app://vraptor', r.url.startsWith('app://vraptor/') && r.h1, { url: r.url, h1: r.h1 });
    check('la interfaz no accede a Node', r.require === 'undefined');
    check('API expuesta completa', ['app', 'diag', 'history', 'internet', 'lan', 'network', 'settings'].every((k) => r.keys.includes(k)), r.keys);
    check('logo cargado', r.logo);
    check('logo del desarrollador cargado', r.devLogo);
    check('versión de la aplicación', r.info?.ok && r.info.data.version === expectedVersion && r.info.data.isPackaged === isPackaged, r.info);
    check(process.platform === 'win32' ? 'información de red (script de PowerShell desde el paquete)' : 'información de red (ip y /sys desde el paquete)', r.snapshot?.ok && r.snapshot.data.adapters.length > 0, r.snapshot?.error);
    check('base de datos operativa', r.internet?.ok && r.history?.ok, { internet: r.internet?.error, history: r.history?.error });
    check('biblioteca de gráficos incluida', existsSync(path.join(rendererDir, 'vendor', 'chart', 'chart.umd.min.js')));

    // El proceso de medición se carga desde el paquete: se le pide algo no permitido y debe responder con un error controlado.
    const workerReply = await new Promise((resolve) => {
      const child = fork(workerPath);
      const timer = setTimeout(() => {
        child.kill();
        resolve(null);
      }, 10000);
      child.on('message', (m) => {
        clearTimeout(timer);
        child.kill();
        resolve(m);
      });
      child.postMessage({ type: 'run', params: { selection: { mode: 'auto' }, identity: {}, testServer: { baseUrl: 'ws://192.0.2.1' } } });
    });
    check('proceso de medición se carga desde el paquete', workerReply?.type === 'error' && workerReply.error.code === 'E_FORBIDDEN', workerReply);

    // Cliente SNMP (bloque 11): net-snmp se carga desde el paquete y el motor criptográfico tiene
    // los cifrados de SNMPv3 que ofrece la app. No envía nada: solo valida una credencial.
    const snmpClient = await import('../services/snmp/client.js');
    const privOk = snmpClient.PRIV_PROTOCOLS.every((p) => snmpClient.privAvailable(p));
    const cred = snmpClient.normalizeCredential({ version: '3', user: 'prueba', level: 'authPriv', authProtocol: 'sha256', authKey: 'clave-prueba', privProtocol: 'des', privKey: 'clave-prueba' });
    check('cliente SNMP de solo lectura se carga desde el paquete', privOk && cred.user.privProtocol > 0, { privOk });

    const pdf = await renderPdf('<!doctype html><html><body><p>Prueba</p></body></html>');
    check('generación de PDF', pdf.subarray(0, 5).toString('latin1') === '%PDF-', pdf.length);
  } catch (err) {
    check('prueba de humo sin excepciones', false, String(err?.stack ?? err));
  }

  const result = { passed: checks.every((c) => c.pass), versions: process.versions.electron, checks };
  writeFileSync(outPath, JSON.stringify(result, null, 2));
  return result.passed;
}
