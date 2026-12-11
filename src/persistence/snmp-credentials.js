/**
 * Repositorio de credenciales SNMP (fase 12, bloque 11; migración v5).
 *
 * Solo guarda el secreto ya cifrado (secret_blob). Las lecturas públicas (list, get) nunca
 * devuelven el blob; solo getSecretBlob lo hace, para el servicio del proceso principal.
 * Crear, cambiar y borrar quedan en el registro de actividad, sin el secreto.
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';

const uniqueViolation = (err) => /UNIQUE constraint failed/.test(String(err?.message));

const toCredential = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    name: r.name,
    version: r.version,
    user: r.user_name,
    level: r.level,
    authProtocol: r.auth_protocol,
    privProtocol: r.priv_protocol,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

const PUBLIC_COLUMNS = 'id, network_id, name, version, user_name, level, auth_protocol, priv_protocol, created_at, updated_at';

export function createSnmpCredentialRepository(db, { now = () => new Date() } = {}) {
  const ts = () => now().toISOString();
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const r = fn();
      db.exec('COMMIT;');
      return r;
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  };
  const logActivity = (action, networkId, detail) => db.prepare('INSERT INTO activity_log (at, network_id, action, detail_json) VALUES (?, ?, ?, ?)').run(ts(), networkId, action, JSON.stringify(detail));
  const get = (id) => toCredential(db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM snmp_credentials WHERE id = ?`).get(id));
  const mustGet = (id) => {
    const c = get(id);
    if (!c) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La credencial indicada no existe.', detail: `credential ${id}` });
    return c;
  };
  const duplicate = (name) => new VRaptorError(ErrorCode.INVALID_ARG, { message: `Ya existe una credencial llamada «${name}» en esta red.`, detail: 'nombre repetido' });
  /** Detalle del registro de actividad: nunca el secreto. */
  const describe = (c) => ({ credentialId: c.id, name: c.name, version: c.version, level: c.level });

  return Object.freeze({
    list(networkId) {
      return db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM snmp_credentials WHERE network_id = ? ORDER BY name COLLATE NOCASE`).all(networkId).map(toCredential);
    },

    get,

    /** Solo para el proceso principal: el texto cifrado. */
    getSecretBlob(id) {
      mustGet(id);
      return Buffer.from(db.prepare('SELECT secret_blob FROM snmp_credentials WHERE id = ?').get(id).secret_blob);
    },

    /**
     * @param {number} networkId
     * @param {{ name: string, version: '2c'|'3', user?: string|null, level?: string|null, authProtocol?: string|null, privProtocol?: string|null, secretBlob: Buffer }} c
     */
    create(networkId, c) {
      if (!db.prepare('SELECT 1 FROM networks WHERE id = ?').get(networkId)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${networkId}` });
      try {
        return tx(() => {
          const id = Number(
            db
              .prepare('INSERT INTO snmp_credentials (network_id, name, version, user_name, level, auth_protocol, priv_protocol, secret_blob, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
              .run(networkId, c.name, c.version, c.user ?? null, c.level ?? null, c.authProtocol ?? null, c.privProtocol ?? null, c.secretBlob, ts(), ts()).lastInsertRowid,
          );
          const saved = get(id);
          logActivity('credential-created', networkId, describe(saved));
          return saved;
        });
      } catch (err) {
        if (uniqueViolation(err)) throw duplicate(c.name);
        throw err;
      }
    },

    /**
     * Cambia el nombre, la definición con su secreto, o ambos. El secreto se reemplaza
     * completo: nunca se lee para modificarlo.
     */
    update(id, { name, definition }) {
      const current = mustGet(id);
      const fields = [];
      const values = [];
      if (name !== undefined) {
        fields.push('name = ?');
        values.push(name);
      }
      if (definition) {
        fields.push('version = ?', 'user_name = ?', 'level = ?', 'auth_protocol = ?', 'priv_protocol = ?', 'secret_blob = ?');
        values.push(definition.version, definition.user ?? null, definition.level ?? null, definition.authProtocol ?? null, definition.privProtocol ?? null, definition.secretBlob);
      }
      if (fields.length === 0) return current;
      try {
        return tx(() => {
          db.prepare(`UPDATE snmp_credentials SET ${fields.join(', ')}, updated_at = ? WHERE id = ?`).run(...values, ts(), id);
          const saved = get(id);
          logActivity('credential-updated', current.networkId, { ...describe(saved), changed: [...(name !== undefined ? ['name'] : []), ...(definition ? ['definition', 'secret'] : [])] });
          return saved;
        });
      } catch (err) {
        if (uniqueViolation(err)) throw duplicate(name);
        throw err;
      }
    },

    delete(id) {
      const current = mustGet(id);
      tx(() => {
        db.prepare('DELETE FROM snmp_credentials WHERE id = ?').run(id);
        logActivity('credential-deleted', current.networkId, describe(current));
      });
      return { deleted: true };
    },
  });
}
