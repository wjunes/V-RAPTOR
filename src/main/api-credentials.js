/**
 * Credenciales de API de los equipos (fase 15, bloque 15.8.2; especificación §7.1).
 *
 * - Token, o usuario y contraseña, de un usuario o perfil **de solo lectura** del equipo.
 * - El secreto (token o contraseña) se cifra con el almacén seguro (secret-vault.js), como las
 *   credenciales SNMP; sin almacén seguro no se guarda.
 * - Hacia la interfaz solo salen nombre, adaptador, tipo, usuario y puerto. El secreto solo se
 *   descifra en el proceso principal (resolve), para consultar un equipo (desde 15.9).
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { API_ADAPTERS, API_AUTH_KINDS } from '../core/topology-model.js';
import { authHeader } from '../services/api/client.js';

const invalid = (detail) => new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La credencial de API no es válida.', detail });

/**
 * Valida la definición y la separa en sus datos públicos y su secreto. Esquema cerrado:
 * `{ adapter, kind: 'token', secret }` o `{ adapter, kind: 'basic', user, secret }`.
 */
export function splitApiCredential(c) {
  if (!c || typeof c !== 'object') throw invalid('credential');
  if (!API_ADAPTERS.includes(c.adapter)) throw invalid('adapter');
  if (!API_AUTH_KINDS.includes(c.kind)) throw invalid('kind');
  const auth = c.kind === 'token' ? { kind: 'token', token: c.secret } : { kind: 'basic', user: c.user, password: c.secret };
  if (c.kind === 'token' && c.user !== undefined && c.user !== null) throw invalid('user');
  authHeader(auth); // mismas reglas que el cliente: imprimibles, largos, usuario sin «:»
  return { definition: { adapter: c.adapter, kind: c.kind, user: c.kind === 'basic' ? c.user : null }, secret: c.secret };
}

export function createApiCredentialService({ repo, vault }) {
  const encrypt = (secret) => vault.encrypt(JSON.stringify({ secret }));

  return Object.freeze({
    /** ¿Se pueden guardar credenciales en este sistema? */
    storage() {
      const s = vault.status();
      return { available: s.available, reason: s.reason };
    },

    list({ networkId }) {
      return repo.list(networkId);
    },

    create({ networkId, name, port = null, credential }) {
      const { definition, secret } = splitApiCredential(credential);
      return repo.create(networkId, { name: name.trim(), port, ...definition, secretBlob: encrypt(secret) });
    },

    update({ id, name, port, credential }) {
      const patch = {};
      if (name !== undefined) patch.name = name.trim();
      if (port !== undefined) patch.port = port;
      if (credential !== undefined) {
        const { definition, secret } = splitApiCredential(credential);
        patch.definition = { ...definition, secretBlob: encrypt(secret) };
      }
      return repo.update(id, patch);
    },

    delete({ id }) {
      return repo.delete(id);
    },

    /**
     * Solo proceso principal: la autenticación para el cliente de la API (`{ kind: 'token', token }`
     * o `{ kind: 'basic', user, password }`). Nunca se envía a la interfaz.
     */
    resolve(id) {
      const meta = repo.get(id);
      if (!meta) throw invalid(`api credential ${id}`);
      const { secret } = JSON.parse(vault.decrypt(repo.getSecretBlob(id)));
      const auth = meta.kind === 'token' ? { kind: 'token', token: secret } : { kind: 'basic', user: meta.user, password: secret };
      authHeader(auth);
      return { meta, auth };
    },
  });
}
