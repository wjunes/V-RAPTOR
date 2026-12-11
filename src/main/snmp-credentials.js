/**
 * Credenciales SNMP (fase 12, bloque 11; especificación §3).
 *
 * - Valida la credencial con el esquema cerrado del cliente SNMP (normalizeCredential).
 * - Cifra los secretos (comunidad, claves de autenticación y privacidad) con el almacén
 *   seguro (secret-vault.js); sin almacén seguro, no se guardan (S-D4).
 * - Hacia la interfaz solo salen nombre, versión, usuario, nivel y protocolos. El secreto
 *   solo se descifra en el proceso principal (resolve), para consultar un equipo.
 */
import { normalizeCredential } from '../services/snmp/client.js';

/** Comunidades conocidas por defecto: el hallazgo de la §5 (no se prueban solas, S-D3). */
const DEFAULT_COMMUNITIES = new Set(['public', 'private']);

/** Separa la credencial validada en su definición (sin secretos) y sus secretos. */
function split(credential) {
  normalizeCredential(credential);
  if (credential.version === '2c') return { definition: { version: '2c', user: null, level: null, authProtocol: null, privProtocol: null }, secret: { community: credential.community } };
  const { user, level, authProtocol = null, authKey, privProtocol = null, privKey } = credential;
  const secret = {};
  if (authKey !== undefined) secret.authKey = authKey;
  if (privKey !== undefined) secret.privKey = privKey;
  return { definition: { version: '3', user, level, authProtocol, privProtocol }, secret };
}

export function createSnmpCredentialService({ repo, vault }) {
  const encrypt = (secret) => vault.encrypt(JSON.stringify(secret));

  return Object.freeze({
    /** ¿Se pueden guardar credenciales en este sistema? */
    storage() {
      const s = vault.status();
      return { available: s.available, reason: s.reason };
    },

    list({ networkId }) {
      return repo.list(networkId);
    },

    create({ networkId, name, credential }) {
      const { definition, secret } = split(credential);
      return repo.create(networkId, { name: name.trim(), ...definition, secretBlob: encrypt(secret) });
    },

    update({ id, name, credential }) {
      const patch = {};
      if (name !== undefined) patch.name = name.trim();
      if (credential !== undefined) {
        const { definition, secret } = split(credential);
        patch.definition = { ...definition, secretBlob: encrypt(secret) };
      }
      return repo.update(id, patch);
    },

    delete({ id }) {
      return repo.delete(id);
    },

    /**
     * Credencial sin guardar, para una sola corrida (S-D4): se valida y vive solo en memoria.
     * Mismo formato que resolve, con nombre "(sin guardar)".
     */
    inline(credential) {
      normalizeCredential(credential);
      const meta = { id: null, networkId: null, name: '(sin guardar)', version: credential.version, user: credential.user ?? null, level: credential.level ?? null };
      return { meta, credential: { ...credential }, defaultCommunity: credential.version === '2c' && DEFAULT_COMMUNITIES.has(credential.community) };
    },

    /**
     * Solo proceso principal (bloque 11.3): la credencial completa para el cliente SNMP, y si
     * es una comunidad conocida por defecto. Nunca se envía a la interfaz.
     */
    resolve(id) {
      const meta = repo.get(id);
      const secret = JSON.parse(vault.decrypt(repo.getSecretBlob(id)));
      const credential = meta.version === '2c'
        ? { version: '2c', community: secret.community }
        : { version: '3', user: meta.user, level: meta.level, ...(meta.authProtocol ? { authProtocol: meta.authProtocol, authKey: secret.authKey } : {}), ...(meta.privProtocol ? { privProtocol: meta.privProtocol, privKey: secret.privKey } : {}) };
      normalizeCredential(credential);
      return { meta, credential, defaultCommunity: meta.version === '2c' && DEFAULT_COMMUNITIES.has(secret.community) };
    },
  });
}
