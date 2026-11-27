/**
 * Servicio de pruebas de Internet en el proceso principal.
 *
 * - Exige consentimiento previo (los resultados de M-Lab son públicos e incluyen la IP).
 * - Límite de 40 pruebas en 24 h (política de uso aceptable de M-Lab para usuarios interactivos).
 * - Una prueba a la vez (JobManager), cancelable, con timeout global.
 * - La medición corre en un utilityProcess; al cancelar o vencer el tiempo se termina ese proceso.
 * - Toda prueba se guarda con su estado: completa, parcial, fallida, cancelada o vencida.
 * - Eventos a la interfaz por el canal 'internet:event'.
 *
 * No importa 'electron': fork (utilityProcess.fork) y broadcast se inyectan.
 */
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import { toRow } from '../persistence/internet-tests.js';

export const DAILY_LIMIT = 40;
const JOB_TIMEOUT_MS = 90000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {object} deps
 * @param {import('./jobs.js').JobManager} deps.jobs
 * @param {(modulePath: string) => object} deps.fork   utilityProcess.fork
 * @param {string} deps.workerPath
 * @param {ReturnType<import('../persistence/internet-tests.js').createInternetTestsRepository>} deps.repo
 * @param {{ get: Function, update: Function }} deps.settings
 * @param {{ getSnapshot: Function }} deps.networkInfo
 * @param {(channel: string, payload: object) => void} deps.broadcast
 * @param {{ clientName: string, clientVersion: string, userAgent: string }} deps.identity
 * @param {object} [deps.testServer]   solo autoverificación
 * @param {object} [deps.clientOptions] solo autoverificación
 */
export function createInternetTestService({ jobs, fork, workerPath, repo, settings, networkInfo, broadcast, identity, testServer, clientOptions, now = () => new Date() }) {
  let currentJobId = null;

  const dailyCount = () => repo.countSince(new Date(now().getTime() - DAY_MS).toISOString());

  function runWorker(params, { signal, onEvent }) {
    return new Promise((resolve, reject) => {
      const child = fork(workerPath);
      let settled = false;
      const settle = (fn, v) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      const onAbort = () => {
        child.kill();
        settle(reject, signal.reason ?? new VRaptorError(ErrorCode.CANCELLED));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      child.on('message', (msg) => {
        if (msg?.type === 'event') onEvent(msg.event);
        else if (msg?.type === 'result') settle(resolve, msg.result);
        else if (msg?.type === 'error') settle(reject, new VRaptorError(msg.error.code, { message: msg.error.message, detail: msg.error.detail }));
      });
      child.on('exit', (code) => {
        settle(reject, new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'El proceso de medición terminó inesperadamente.', detail: `código ${code}` }));
      });
      child.postMessage({ type: 'run', params: { ...params, testServer, clientOptions } });
    });
  }

  function getState() {
    return {
      consentAt: settings.get().mlabConsentAt,
      dailyCount: dailyCount(),
      dailyLimit: DAILY_LIMIT,
      runningJobId: currentJobId,
      recent: repo.recent(10),
      lastValid: repo.lastValid(),
    };
  }

  function setConsent(accepted) {
    settings.update({ mlabConsentAt: accepted ? now().toISOString() : null });
    return getState();
  }

  function start({ selection }) {
    if (!settings.get().mlabConsentAt) throw new VRaptorError(ErrorCode.CONSENT_REQUIRED);
    if (dailyCount() >= DAILY_LIMIT) {
      throw new VRaptorError(ErrorCode.LIMIT, { message: `Se alcanzó el límite de ${DAILY_LIMIT} pruebas en 24 horas que establece M-Lab para usuarios interactivos.` });
    }

    const startedAt = now().toISOString();
    const t0 = performance.now();
    const { id } = jobs.start(
      'internet',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('internet:event', { jobId, ...event });
        // Interfaz por la que sale el tráfico (ruta por defecto según el sistema), en paralelo a la prueba.
        const ifacePromise = networkInfo
          .getSnapshot()
          .then((s) => s.adapters.find((a) => a.index === s.primaryIndex) ?? null)
          .catch(() => null);

        let result = null;
        let error = null;
        let status;
        let server = null; // conocido desde el evento 'server', aunque la prueba no termine
        const onEvent = (event) => {
          if (event.type === 'server') server = event.server;
          emit(event);
        };
        try {
          result = await runWorker({ selection, identity }, { signal, onEvent });
          status = result.status;
        } catch (err) {
          error = serializeError(err);
          status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT && signal.aborted ? 'timeout' : 'failed';
        }

        const iface = await ifacePromise;
        let record = null;
        try {
          record = repo.save(toRow({ result, error, status, startedAt, durationMs: performance.now() - t0, provider: 'mlab-ndt7', iface, server }));
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, record });
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return record;
      },
      { timeoutMs: JOB_TIMEOUT_MS },
    );
    currentJobId = id;
    const clear = (e) => {
      if (e.id !== id) return;
      jobs.off('end', clear);
      if (currentJobId === id) currentJobId = null;
    };
    jobs.on('end', clear);
    return { jobId: id };
  }

  return {
    getState,
    setConsent,
    start,
    cancel: (jobId) => ({ cancelled: jobs.cancel(jobId) }),
  };
}
