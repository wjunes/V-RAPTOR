/**
 * Generación de PDF con el motor de impresión de Chromium (printToPDF), sin bibliotecas.
 *
 * El informe se carga en una ventana oculta y aislada:
 *  - JavaScript desactivado y sandbox: el HTML es estático y todo el texto va escapado.
 *  - Sesión propia en memoria (sin persistencia) y sin permisos.
 *  - La CSP del propio documento impide cargar recursos externos.
 */
import { BrowserWindow, session } from 'electron';

let reportSession = null;

function getSession() {
  if (!reportSession) {
    reportSession = session.fromPartition('vraptor-report', { cache: false });
    reportSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    reportSession.setPermissionCheckHandler(() => false);
    reportSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith('data:') }));
  }
  return reportSession;
}

/** @returns {Promise<Buffer>} */
export async function renderPdf(html) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, session: getSession() },
  });
  try {
    await win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`);
    return await win.webContents.printToPDF({
      landscape: true,
      pageSize: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:7pt;width:100%;text-align:center;color:#555;font-family:Segoe UI,Arial">V-RAPTOR · página <span class="pageNumber"></span> de <span class="totalPages"></span></div>',
    });
  } finally {
    win.destroy();
  }
}
