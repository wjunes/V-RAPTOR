/**
 * Servicio Wi-Fi (fase 14): escaneos a pedido, SSID propios y BSSID aprobados.
 *
 * - El escaneo corre como un trabajo del JobManager compartido: no se superpone con una
 *   medición, un diagnóstico ni un relevamiento (E_BUSY), y es cancelable.
 * - Todo escaneo se guarda, también el fallido o cancelado, con su motivo. Un escaneo sin
 *   redes porque el sistema no las entregó (sin placa, sin permiso) es 'failed', no una lista vacía.
 * - Eventos a la interfaz por 'wifi:event' (started / finished).
 * - Exportaciones (14.4): el proceso principal elige la ruta con el diálogo; la interfaz nunca la envía.
 */
import path from 'node:path';
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import { analyzeWifi, classifySignal } from '../services/wifi/analysis.js';
import { createWifiAnonymizer } from '../services/wifi/anonymize.js';
import { exportWifiCoverage, exportWifiScan, wifiFileName } from '../reports/wifi.js';
import { ANONYMOUS_NETWORK } from '../services/topology/plan.js';

const SCAN_TIMEOUT_MS = 90000;

/**
 * @param {object} deps
 * @param {{ capture: (opts: { signal: AbortSignal }) => Promise<object> }} deps.capture
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {ReturnType<typeof import('../persistence/wifi.js').createWifiRepository>} deps.repo
 * @param {(channel: string, payload: unknown) => void} deps.broadcast
 * Exportaciones: chooseSavePath({ defaultName, format }) → ruta | null, writeFile, renderPdf(html) → Buffer,
 * appVersion, logoDataUri, timeZone.
 */
export function createWifiService({
  capture,
  jobs,
  repo,
  broadcast,
  now = () => new Date(),
  chooseSavePath = null,
  writeFile = null,
  renderPdf = null,
  appVersion = 'dev',
  logoDataUri = null,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
}) {
  let running = null;

  function scan({ networkId = null, location = null }) {
    // Se valida antes de empezar: un escaneo de una red que no existe no se inicia.
    if (networkId !== null) repo.listSsids(networkId);
    const startedAt = now().toISOString();
    const t0 = performance.now();
    const { id } = jobs.start(
      'wifi-scan',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('wifi:event', { jobId, ...event });
        emit({ type: 'started', networkId, location });
        let result = null;
        let status = 'completed';
        let error = null;
        try {
          result = await capture.capture({ signal });
          if (result.bss.length === 0 && result.message) status = 'failed';
        } catch (err) {
          error = serializeError(err);
          status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT ? 'timeout' : 'failed';
        }
        let record = null;
        try {
          record = repo.saveScan({ networkId, location, status, startedAt, durationMs: performance.now() - t0, result, message: error?.message ?? null });
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, scanId: record?.id ?? null });
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return record;
      },
      { timeoutMs: SCAN_TIMEOUT_MS },
    );
    running = { jobId: id, networkId, location };
    const clear = (e) => {
      if (e.id !== id) return;
      jobs.off('end', clear);
      if (running?.jobId === id) running = null;
    };
    jobs.on('end', clear);
    return { jobId: id };
  }

  /**
   * Análisis derivado (§3.3): de una red, con el último escaneo completo de cada punto de medición;
   * de un escaneo, solo ese (con los SSID propios de su red, si tiene).
   */
  function analysis({ networkId = null, scanId = null }) {
    if (scanId !== null) {
      const scan = repo.getScan(scanId);
      const ssids = scan.networkId === null ? [] : repo.listSsids(scan.networkId);
      return { networkId: scan.networkId, scanId, ...analyzeWifi({ scans: [scan], ssids }) };
    }
    if (networkId === null) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique una red o un escaneo.', detail: 'sin red ni escaneo' });
    return { networkId, scanId: null, ...analyzeWifi({ scans: repo.latestScansByLocation(networkId), ssids: repo.listSsids(networkId) }) };
  }

  /* ---------- Exportaciones (14.4) ---------- */

  /** Diálogo, escritura y registro de una exportación. */
  async function saveExport({ networkId, what, format, anonymized, data, detail }) {
    if (!chooseSavePath || !writeFile || (format === 'pdf' && !renderPdf)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La exportación no está disponible.', detail: 'sin dependencias de exportación' });
    const name = networkId !== null && !anonymized ? repo.networkName(networkId) : null;
    const file = await chooseSavePath({ defaultName: wifiFileName(what, name ?? 'wifi', format, now()), format });
    if (!file) return { saved: false };
    const text = data();
    const content = format === 'pdf' ? await renderPdf(text) : text;
    try {
      await writeFile(file, content);
    } catch (err) {
      throw new VRaptorError(ErrorCode.PERMISSION, { message: 'No se pudo guardar el archivo en la ubicación elegida.', detail: err?.code, cause: err });
    }
    repo.logExport(networkId, { what, format, anonymized, ...detail });
    return { saved: true, fileName: path.basename(file) };
  }

  const metaFor = (networkId, anonymized) => ({
    appVersion,
    exportedAt: now().toISOString(),
    timeZone,
    network: networkId === null ? null : { name: anonymized ? ANONYMOUS_NETWORK : (repo.networkName(networkId) ?? '—') },
    anonymized,
    logoDataUri,
  });
  const anonymizerFor = (networkId) => createWifiAnonymizer({ ownSsids: networkId === null ? [] : repo.listSsids(networkId).map((x) => x.ssid), locations: networkId === null ? [] : repo.listLocations(networkId) });

  /** Un escaneo: lo visto (con propia y nivel) y su análisis. */
  async function exportScan({ scanId, format, anonymize }) {
    const scan = repo.getScan(scanId);
    const ssids = scan.networkId === null ? [] : repo.listSsids(scan.networkId);
    const own = new Set(ssids.map((x) => x.ssid));
    let doc = { ...scan, bss: scan.bss.map((b) => ({ ...b, own: !b.hidden && own.has(b.ssid), level: classifySignal(b.rssiDbm) })) };
    let result = analyzeWifi({ scans: [scan], ssids });
    if (anonymize) {
      const anon = anonymizerFor(scan.networkId);
      doc = anon.anonymize(doc);
      result = anon.anonymize(result);
    }
    return saveExport({ networkId: scan.networkId, what: 'wifi-escaneo', format, anonymized: anonymize, data: () => exportWifiScan(doc, result, { format, meta: metaFor(scan.networkId, anonymize) }), detail: { scanId, bss: scan.bss.length } });
  }

  /** La cobertura de una red: último escaneo de cada punto. */
  async function exportCoverage({ networkId, format, anonymize }) {
    let result = analyzeWifi({ scans: repo.latestScansByLocation(networkId), ssids: repo.listSsids(networkId) });
    if (anonymize) result = anonymizerFor(networkId).anonymize(result);
    return saveExport({ networkId, what: 'wifi-cobertura', format, anonymized: anonymize, data: () => exportWifiCoverage(result, { format, meta: metaFor(networkId, anonymize) }), detail: { scans: result.scans.length } });
  }

  return {
    exportScan,
    exportCoverage,
    getState: () => ({ running, recent: repo.listScans({ limit: 20 }) }),
    scan,
    cancel: (jobId) => ({ cancelled: running?.jobId === jobId ? jobs.cancel(jobId) : false }),
    listScans: ({ networkId, limit }) => repo.listScans({ networkId, limit }),
    analysis,
    getScan: ({ scanId }) => repo.getScan(scanId),
    deleteScan: ({ scanId }) => repo.deleteScan(scanId),
    listLocations: ({ networkId }) => repo.listLocations(networkId),
    listSsids: ({ networkId }) => repo.listSsids(networkId),
    addSsid: (input) => repo.addSsid(input),
    updateSsid: ({ ssidId, guest, note }) => repo.updateSsid(ssidId, { guest, note }),
    removeSsid: ({ ssidId }) => repo.removeSsid(ssidId),
    listApprovals: ({ networkId }) => repo.listApprovals(networkId),
    approveBssid: (input) => repo.approveBssid(input),
    removeApproval: ({ approvalId }) => repo.removeApproval(approvalId),
  };
}
