/**
 * Almacén de secretos (fase 12, bloque 11; especificación §3, S-D4).
 *
 * Cifra con `safeStorage` de Electron: DPAPI del usuario en Windows; llavero del sistema
 * (libsecret o KWallet) en Linux. Si no hay almacén seguro (safeStorage no disponible o, en
 * Linux, el modo `basic_text`, que usa una clave fija), no se cifra nada: los secretos no se
 * guardan.
 *
 * Recibe `safeStorage` por parámetro para probarse en Node con un doble.
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';

const UNAVAILABLE_MESSAGE = 'Este sistema no tiene un almacén seguro para credenciales: no se pueden guardar.';

/**
 * @param {object} o
 * @param {{ isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string, getSelectedStorageBackend?(): string }} o.safeStorage
 * @param {string} [o.platform]
 */
export function createSecretVault({ safeStorage, platform = process.platform }) {
  function status() {
    let available = false;
    try {
      available = safeStorage.isEncryptionAvailable() === true;
    } catch {
      available = false;
    }
    if (!available) return { available: false, reason: 'unavailable', backend: null };
    if (platform === 'linux') {
      const backend = safeStorage.getSelectedStorageBackend?.() ?? 'unknown';
      if (backend === 'basic_text' || backend === 'unknown') return { available: false, reason: 'basic_text', backend };
      return { available: true, reason: null, backend };
    }
    return { available: true, reason: null, backend: platform === 'win32' ? 'dpapi' : 'keychain' };
  }

  return Object.freeze({
    status,
    /** @returns {Buffer} texto cifrado */
    encrypt(text) {
      if (!status().available) throw new VRaptorError(ErrorCode.FORBIDDEN, { message: UNAVAILABLE_MESSAGE, detail: 'safeStorage no disponible' });
      const blob = safeStorage.encryptString(text);
      if (!Buffer.isBuffer(blob) || blob.length === 0) throw new VRaptorError(ErrorCode.INTERNAL, { detail: 'safeStorage devolvió un resultado vacío' });
      return blob;
    },
    decrypt(blob) {
      if (!status().available) throw new VRaptorError(ErrorCode.FORBIDDEN, { message: UNAVAILABLE_MESSAGE, detail: 'safeStorage no disponible' });
      try {
        return safeStorage.decryptString(Buffer.from(blob));
      } catch {
        // Por ejemplo, la base se copió a otro usuario o equipo: DPAPI no puede descifrarla.
        throw new VRaptorError(ErrorCode.PERMISSION, { message: 'No se pudo descifrar la credencial guardada (¿se copió la base de otro usuario o equipo?). Vuelva a escribir el secreto.', detail: 'decryptString falló' });
      }
    },
  });
}
