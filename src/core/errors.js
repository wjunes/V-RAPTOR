/**
 * Sistema centralizado de errores de V-RAPTOR.
 *
 * Todo error que cruza el límite IPC se convierte en { code, message, detail }.
 * - code:    identificador estable, apto para lógica y para pruebas.
 * - message: texto comprensible para el usuario (español).
 * - detail:  información técnica breve para depuración (sin stack ni datos sensibles).
 */

export const ErrorCode = Object.freeze({
  INVALID_ARG: 'E_INVALID_ARG',
  FORBIDDEN: 'E_FORBIDDEN',
  UNKNOWN_CHANNEL: 'E_UNKNOWN_CHANNEL',
  TIMEOUT: 'E_TIMEOUT',
  CANCELLED: 'E_CANCELLED',
  BUSY: 'E_BUSY',
  LIMIT: 'E_LIMIT',
  CONSENT_REQUIRED: 'E_CONSENT_REQUIRED',
  PROCESS_FAILED: 'E_PROCESS_FAILED',
  PERMISSION: 'E_PERMISSION',
  NO_CONNECTIVITY: 'E_NO_CONNECTIVITY',
  SERVER_UNREACHABLE: 'E_SERVER_UNREACHABLE',
  DNS: 'E_DNS',
  TCP_REFUSED: 'E_TCP_REFUSED',
  TCP_UNREACHABLE: 'E_TCP_UNREACHABLE',
  DB_UNAVAILABLE: 'E_DB_UNAVAILABLE',
  INTERNAL: 'E_INTERNAL',
});

const DEFAULT_MESSAGES = Object.freeze({
  [ErrorCode.INVALID_ARG]: 'Los parámetros de la operación no son válidos.',
  [ErrorCode.FORBIDDEN]: 'Operación no permitida.',
  [ErrorCode.UNKNOWN_CHANNEL]: 'Operación desconocida.',
  [ErrorCode.TIMEOUT]: 'La operación superó el tiempo máximo permitido.',
  [ErrorCode.CANCELLED]: 'La operación fue cancelada.',
  [ErrorCode.BUSY]: 'Ya hay una prueba en curso. Espere a que termine o cancélela.',
  [ErrorCode.LIMIT]: 'Se alcanzó el límite de pruebas permitido.',
  [ErrorCode.CONSENT_REQUIRED]: 'Debe aceptar las condiciones del servicio de medición antes de realizar la prueba.',
  [ErrorCode.PROCESS_FAILED]: 'Falló la ejecución de una herramienta del sistema.',
  [ErrorCode.PERMISSION]: 'No hay permisos suficientes para realizar la operación.',
  [ErrorCode.NO_CONNECTIVITY]: 'No hay conectividad de red.',
  [ErrorCode.SERVER_UNREACHABLE]: 'No se pudo contactar al servidor de medición.',
  [ErrorCode.DNS]: 'Error de resolución de nombres (DNS).',
  [ErrorCode.TCP_REFUSED]: 'La conexión TCP fue rechazada por el destino.',
  [ErrorCode.TCP_UNREACHABLE]: 'El destino no es alcanzable por TCP.',
  [ErrorCode.DB_UNAVAILABLE]: 'La base de datos local no está disponible.',
  [ErrorCode.INTERNAL]: 'Error interno de la aplicación.',
});

const KNOWN_CODES = new Set(Object.values(ErrorCode));
const MAX_DETAIL_LENGTH = 500;

export class VRaptorError extends Error {
  /**
   * @param {string} code    Uno de ErrorCode.
   * @param {object} [opts]
   * @param {string} [opts.message] Mensaje para el usuario; por defecto el asociado al código.
   * @param {string} [opts.detail]  Detalle técnico breve.
   * @param {unknown} [opts.cause]  Error original (no se serializa).
   */
  constructor(code, { message, detail, cause } = {}) {
    if (!KNOWN_CODES.has(code)) throw new TypeError(`Código de error desconocido: ${code}`);
    super(message ?? DEFAULT_MESSAGES[code], cause === undefined ? undefined : { cause });
    this.name = 'VRaptorError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Convierte cualquier valor lanzado en un objeto plano apto para IPC.
 * Los errores no controlados se reportan como E_INTERNAL sin exponer stack ni mensaje interno.
 * @returns {{ code: string, message: string, detail?: string }}
 */
export function serializeError(err) {
  if (err instanceof VRaptorError) {
    const out = { code: err.code, message: err.message };
    if (typeof err.detail === 'string' && err.detail.length > 0) {
      out.detail = err.detail.slice(0, MAX_DETAIL_LENGTH);
    }
    return out;
  }
  return { code: ErrorCode.INTERNAL, message: DEFAULT_MESSAGES[ErrorCode.INTERNAL] };
}
