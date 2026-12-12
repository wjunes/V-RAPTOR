/**
 * Generación de PDF con el motor de impresión de Chromium (printToPDF), sin bibliotecas.
 *
 * El informe se carga en una ventana oculta y aislada:
 *  - JavaScript desactivado y sandbox: el HTML es estático y todo el texto va escapado.
 *  - Sesión propia en memoria (sin persistencia) y sin permisos.
 *  - La CSP del propio documento impide cargar recursos externos.
 *  - El HTML se carga desde un archivo temporal propio (no como URL data:, que Chromium limita a
 *    unos 2 MB: un informe grande o con el logo no entraba). La sesión solo permite ese archivo
 *    exacto mientras se genera; después se borra.
 */
import { escapeHtml } from '../reports/export.js';
import { BrowserWindow, session } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let reportSession = null;
/** URL file: que la sesión deja cargar (solo los documentos en generación). */
const allowed = new Set();

function getSession() {
  if (!reportSession) {
    reportSession = session.fromPartition('vraptor-report', { cache: false });
    reportSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    reportSession.setPermissionCheckHandler(() => false);
    reportSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !(details.url.startsWith('data:') || allowed.has(details.url)) }));
  }
  return reportSession;
}

/**
 * Carga el HTML en la ventana desde un archivo temporal y lo borra al terminar `use`.
 * @template T
 * @param {BrowserWindow} win
 * @param {string} html
 * @param {() => Promise<T>} use
 * @returns {Promise<T>}
 */
async function withDocument(win, html, use) {
  const dir = await mkdtemp(path.join(tmpdir(), 'vraptor-report-'));
  const file = path.join(dir, 'informe.html');
  const url = pathToFileURL(file).href;
  try {
    await writeFile(file, html, 'utf8');
    allowed.add(url);
    await win.loadURL(url);
    return await use();
  } finally {
    allowed.delete(url);
    await rm(dir, { recursive: true, force: true });
  }
}

/** @returns {Promise<Buffer>} */
export async function renderPdf(html, { landscape = true, headerText = null } = {}) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, session: getSession() },
  });
  try {
    return await withDocument(win, html, () => win.webContents.printToPDF({
      landscape,
      pageSize: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      // Encabezado opcional (informe para el cliente: el nombre de la red), con el texto escapado.
      headerTemplate: headerText ? `<div style="font-size:7pt;width:100%;text-align:right;color:#555;font-family:Segoe UI,Arial;padding-right:12mm">${escapeHtml(headerText)}</div>` : '<span></span>',
      footerTemplate: '<div style="font-size:7pt;width:100%;text-align:center;color:#555;font-family:Segoe UI,Arial">V-RAPTOR · página <span class="pageNumber"></span> de <span class="totalPages"></span></div>',
    }));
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
    return await withDocument(win, html, async () => {
      await Promise.race([firstPaint, new Promise((resolve) => (timer = setTimeout(resolve, 5000)))]);
      const image = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
      return image.toPNG();
    });
  } finally {
    clearTimeout(timer);
    win.destroy();
  }
}
