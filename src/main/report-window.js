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

/**
 * Imagen PNG de un SVG (mapa de topología), con la misma ventana aislada que el PDF.
 * El SVG se envuelve en un HTML del tamaño exacto y se captura la página.
 * @param {string} svg  SVG generado por V-RAPTOR (texto escapado, sin scripts)
 * @param {{ width: number, height: number }} size
 * @returns {Promise<Buffer>}
 */
export async function renderPng(svg, { width, height }) {
  // Límite de Chromium para una captura: se reduce la escala si el mapa es muy grande.
  const MAX = 8000;
  const scale = Math.min(2, MAX / Math.max(width, height));
  const w = Math.ceil(width * scale);
  const h = Math.ceil(height * scale);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>html,body{margin:0;padding:0;background:#fff;overflow:hidden}img{display:block;width:${w}px;height:${h}px}</style></head><body><img alt="" src="data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}"></body></html>`;
  const win = new BrowserWindow({
    show: false,
    width: w,
    height: h,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, session: getSession(), zoomFactor: 1, offscreen: true },
  });
  // Sin un primer cuadro del compositor fuera de pantalla, capturePage puede fallar con
  // "UnknownVizError" (visto en Windows 11 con aceleración por GPU, 2026-12-10).
  const firstPaint = new Promise((resolve) => win.webContents.once('paint', resolve));
  let timer;
  try {
    win.setContentSize(w, h);
    await win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`);
    await Promise.race([firstPaint, new Promise((resolve) => (timer = setTimeout(resolve, 5000)))]);
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
    return image.toPNG();
  } finally {
    clearTimeout(timer);
    win.destroy();
  }
}
