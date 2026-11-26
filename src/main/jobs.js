/**
 * JobManager: ciclo de vida de las pruebas (mediciones y diagnósticos).
 *
 * - Cada prueba recibe un id y un AbortSignal.
 * - Límite de concurrencia: si se excede, se rechaza con E_BUSY (no se encola en silencio).
 * - Timeout obligatorio: al vencer se aborta con E_TIMEOUT.
 * - cancel(id) aborta con E_CANCELLED; cancelAll() se usa al cerrar la app.
 * - Aunque la función de la prueba ignore la señal, la promesa del job se resuelve
 *   en cuanto se aborta, para que la interfaz nunca quede esperando.
 *
 * Eventos: 'progress' { id, kind, data } · 'end' { id, kind, status, error? }
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';

export class JobManager extends EventEmitter {
  #jobs = new Map();
  #maxConcurrent;

  constructor({ maxConcurrent = 1 } = {}) {
    super();
    this.#maxConcurrent = maxConcurrent;
  }

  get activeCount() {
    return this.#jobs.size;
  }

  /**
   * @param {string} kind
   * @param {(ctx: { id: string, signal: AbortSignal, progress: (data: unknown) => void }) => Promise<unknown>} fn
   * @param {{ timeoutMs: number }} opts
   * @returns {{ id: string, done: Promise<unknown> }}
   */
  start(kind, fn, { timeoutMs }) {
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs es obligatorio');
    if (this.#jobs.size >= this.#maxConcurrent) throw new VRaptorError(ErrorCode.BUSY);

    const id = randomUUID();
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new VRaptorError(ErrorCode.TIMEOUT, { detail: `${kind} superó ${timeoutMs} ms` })),
      timeoutMs,
    );
    this.#jobs.set(id, { kind, controller });

    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    const progress = (data) => {
      if (!controller.signal.aborted) this.emit('progress', { id, kind, data });
    };

    // La tarea se inicia de forma síncrona: así nunca arranca después de un cancel() inmediato,
    // y cualquier excepción síncrona se convierte en rechazo.
    const task = new Promise((resolve) => resolve(fn({ id, signal: controller.signal, progress })));
    const done = Promise.race([task, aborted])
      .then(
        (result) => {
          this.emit('end', { id, kind, status: 'completed' });
          return result;
        },
        (err) => {
          const error = serializeError(err);
          const status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT ? 'timeout' : 'failed';
          this.emit('end', { id, kind, status, error });
          throw err;
        },
      )
      .finally(() => {
        clearTimeout(timer);
        this.#jobs.delete(id);
      });
    // Evita "unhandled rejection" si nadie espera el resultado; quien lo espere recibe el error igual.
    done.catch(() => {});

    return { id, done };
  }

  cancel(id) {
    const job = this.#jobs.get(id);
    if (!job) return false;
    job.controller.abort(new VRaptorError(ErrorCode.CANCELLED));
    return true;
  }

  cancelAll() {
    for (const id of [...this.#jobs.keys()]) this.cancel(id);
  }
}
