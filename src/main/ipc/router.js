/**
 * Router IPC: único punto donde se registran canales invoke/handle.
 *
 * Garantías:
 * - Solo se atienden canales registrados explícitamente.
 * - Solo se aceptan llamadas desde frames cargados con el origen de la app.
 * - Cada argumento pasa por el validador del canal antes de llegar al handler.
 * - El renderer siempre recibe un sobre { ok: true, data } | { ok: false, error },
 *   nunca un stack ni un mensaje interno.
 *
 * No importa 'electron': recibe ipcMain por inyección para poder probarse en Node.
 */
import { ErrorCode, VRaptorError, serializeError } from '../../core/errors.js';

const CHANNEL_PATTERN = /^[a-z]+:[a-zA-Z]+$/;

/**
 * @param {object} deps
 * @param {{ handle: Function, removeHandler: Function }} deps.ipcMain
 * @param {(url: string) => boolean} deps.isTrustedOrigin
 * @param {(err: unknown, channel: string) => void} [deps.onInternalError]
 */
export function createIpcRouter({ ipcMain, isTrustedOrigin, onInternalError = () => {} }) {
  const channels = new Map();

  function register(channel, { validate, handler }) {
    if (!CHANNEL_PATTERN.test(channel)) throw new TypeError(`Nombre de canal inválido: ${channel}`);
    if (channels.has(channel)) throw new Error(`Canal duplicado: ${channel}`);
    if (typeof validate !== 'function' || typeof handler !== 'function') {
      throw new TypeError(`El canal ${channel} requiere validate y handler`);
    }
    channels.set(channel, { validate, handler });

    ipcMain.handle(channel, async (event, ...args) => {
      try {
        const url = event?.senderFrame?.url;
        if (typeof url !== 'string' || !isTrustedOrigin(url)) {
          throw new VRaptorError(ErrorCode.FORBIDDEN, { detail: 'origen no autorizado' });
        }
        if (args.length > 1) {
          throw new VRaptorError(ErrorCode.INVALID_ARG, { detail: 'se admite un único argumento' });
        }
        const input = validate(args[0]);
        const data = await handler(input);
        return { ok: true, data };
      } catch (err) {
        if (!(err instanceof VRaptorError)) onInternalError(err, channel);
        return { ok: false, error: serializeError(err) };
      }
    });
  }

  function dispose() {
    for (const channel of channels.keys()) ipcMain.removeHandler(channel);
    channels.clear();
  }

  return { register, dispose, channels: () => [...channels.keys()] };
}
