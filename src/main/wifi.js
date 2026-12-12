/**
 * Servicio Wi-Fi (fase 14): escaneos a pedido, SSID propios y BSSID aprobados.
 *
 * - El escaneo corre como un trabajo del JobManager compartido: no se superpone con una
 *   medición, un diagnóstico ni un relevamiento (E_BUSY), y es cancelable.
 * - Todo escaneo se guarda, también el fallido o cancelado, con su motivo. Un escaneo sin
 *   redes porque el sistema no las entregó (sin placa, sin permiso) es 'failed', no una lista vacía.
 * - Eventos a la interfaz por 'wifi:event' (started / finished).
 */
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import { analyzeWifi } from '../services/wifi/analysis.js';

const SCAN_TIMEOUT_MS = 90000;

/**
 * @param {object} deps
 * @param {{ capture: (opts: { signal: AbortSignal }) => Promise<object> }} deps.capture
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {ReturnType<typeof import('../persistence/wifi.js').createWifiRepository>} deps.repo
 * @param {(channel: string, payload: unknown) => void} deps.broadcast
 */
export function createWifiService({ capture, jobs, repo, broadcast, now = () => new Date() }) {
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

  return {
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
