/**
 * Credenciales de API y huellas TLS aceptadas (fase 15, bloque 15.8.2; migración v8).
 *
 * - `api_credentials`: solo guarda el secreto ya cifrado (`secret_blob`). Las lecturas públicas
 *   (list, get) nunca devuelven el blob; solo getSecretBlob lo hace, para el servicio del proceso
 *   principal. Crear, cambiar y borrar quedan en el registro de actividad, sin el secreto.
 * - `tls_pins`: la huella SHA-256 que el usuario aceptó para un equipo (IP y puerto) de una red
 *   (N-D5, E-D1). Aceptarla o cambiarla queda en el registro de actividad, con la huella anterior.
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';

const uniqueViolation = (err) => /UNIQUE constraint failed/.test(String(err?.message));

const toCredential = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    name: r.name,
    adapter: r.adapter,
    kind: r.auth_kind,
    user: r.user_name,
    port: r.port,
    vdom: r.vdom,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

const toPin = (r) => r && { id: r.id, networkId: r.network_id, ip: r.ip, port: r.port, sha256: r.sha256, note: r.note, acceptedAt: r.accepted_at };

const PUBLIC_COLUMNS = 'id, network_id, name, adapter, auth_kind, user_name, port, vdom, created_at, updated_at';

function helpers(db, now) {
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
  const mustNetwork = (networkId) => {
    if (!db.prepare('SELECT 1 FROM networks WHERE id = ?').get(networkId)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${networkId}` });
  };
  return { ts, tx, logActivity, mustNetwork };
}

export function createApiCredentialRepository(db, { now = () => new Date() } = {}) {
  const { ts, tx, logActivity, mustNetwork } = helpers(db, now);
  const get = (id) => toCredential(db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_credentials WHERE id = ?`).get(id));
  const mustGet = (id) => {
    const c = get(id);
    if (!c) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La credencial de API indicada no existe.', detail: `api credential ${id}` });
    return c;
  };
  const duplicate = (name) => new VRaptorError(ErrorCode.INVALID_ARG, { message: `Ya existe una credencial de API llamada «${name}» en esta red.`, detail: 'nombre repetido' });
  /** Detalle del registro de actividad: nunca el secreto. */
  const describe = (c) => ({ credentialId: c.id, name: c.name, adapter: c.adapter, kind: c.kind, port: c.port, vdom: c.vdom });

  return Object.freeze({
    list(networkId) {
      return db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_credentials WHERE network_id = ? ORDER BY name COLLATE NOCASE`).all(networkId).map(toCredential);
    },

    get,

    /** Solo para el proceso principal: el texto cifrado. */
    getSecretBlob(id) {
      mustGet(id);
      return Buffer.from(db.prepare('SELECT secret_blob FROM api_credentials WHERE id = ?').get(id).secret_blob);
    },

    /**
     * @param {number} networkId
     * @param {{ name: string, adapter: string, kind: 'token'|'basic', user: string|null, port: number|null, vdom?: string|null, secretBlob: Buffer }} c
     */
    create(networkId, c) {
      mustNetwork(networkId);
      try {
        return tx(() => {
          const id = Number(
            db
              .prepare('INSERT INTO api_credentials (network_id, name, adapter, auth_kind, user_name, port, vdom, secret_blob, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
              .run(networkId, c.name, c.adapter, c.kind, c.user ?? null, c.port ?? null, c.vdom ?? null, c.secretBlob, ts(), ts()).lastInsertRowid,
          );
          const saved = get(id);
          logActivity('api-credential-created', networkId, describe(saved));
          return saved;
        });
      } catch (err) {
        if (uniqueViolation(err)) throw duplicate(c.name);
        throw err;
      }
    },

    /**
     * Cambia el nombre, el puerto, el VDOM, la definición con su secreto, o varios. El secreto se reemplaza
     * completo: nunca se lee para modificarlo.
     * @param {number} id
     * @param {{ name?: string, port?: number|null, vdom?: string|null, definition?: { adapter, kind, user, secretBlob } }} patch
     */
    update(id, { name, port, vdom, definition }) {
      const current = mustGet(id);
      const fields = [];
      const values = [];
      const changed = [];
      if (name !== undefined) {
        fields.push('name = ?');
        values.push(name);
        changed.push('name');
      }
      if (port !== undefined) {
        fields.push('port = ?');
        values.push(port);
        changed.push('port');
      }
      if (vdom !== undefined && vdom !== current.vdom) {
        fields.push('vdom = ?');
        values.push(vdom);
        changed.push('vdom');
      }
      if (definition) {
        fields.push('adapter = ?', 'auth_kind = ?', 'user_name = ?', 'secret_blob = ?');
        values.push(definition.adapter, definition.kind, definition.user ?? null, definition.secretBlob);
        changed.push('definition', 'secret');
      }
      if (fields.length === 0) return current;
      try {
        return tx(() => {
          db.prepare(`UPDATE api_credentials SET ${fields.join(', ')}, updated_at = ? WHERE id = ?`).run(...values, ts(), id);
          const saved = get(id);
          logActivity('api-credential-updated', current.networkId, { ...describe(saved), changed });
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
        db.prepare('DELETE FROM api_credentials WHERE id = ?').run(id);
        logActivity('api-credential-deleted', current.networkId, describe(current));
      });
      return { deleted: true };
    },
  });
}

export function createTlsPinRepository(db, { now = () => new Date() } = {}) {
  const { ts, tx, logActivity, mustNetwork } = helpers(db, now);
  const get = (networkId, ip, port) => toPin(db.prepare('SELECT * FROM tls_pins WHERE network_id = ? AND ip = ? AND port = ?').get(networkId, ip, port)) ?? null;

  return Object.freeze({
    list(networkId) {
      return db.prepare('SELECT * FROM tls_pins WHERE network_id = ? ORDER BY ip, port').all(networkId).map(toPin);
    },

    get,

    /**
     * Acepta la huella de un equipo. Si ya había otra, la reemplaza y lo registra como cambio, con
     * la anterior. La misma huella otra vez solo actualiza la nota.
     * @returns {{ pin: object, change: 'accepted'|'changed'|'unchanged' }}
     */
    accept(networkId, { ip, port, sha256, note = null }) {
      mustNetwork(networkId);
      return tx(() => {
        const current = get(networkId, ip, port);
        if (current && current.sha256 === sha256) {
          if (note !== current.note) db.prepare('UPDATE tls_pins SET note = ? WHERE id = ?').run(note, current.id);
          return { pin: get(networkId, ip, port), change: 'unchanged' };
        }
        if (current) {
          db.prepare('UPDATE tls_pins SET sha256 = ?, note = ?, accepted_at = ? WHERE id = ?').run(sha256, note, ts(), current.id);
          logActivity('tls-pin-changed', networkId, { ip, port, previous: current.sha256, sha256 });
          return { pin: get(networkId, ip, port), change: 'changed' };
        }
        db.prepare('INSERT INTO tls_pins (network_id, ip, port, sha256, note, accepted_at) VALUES (?, ?, ?, ?, ?, ?)').run(networkId, ip, port, sha256, note, ts());
        logActivity('tls-pin-accepted', networkId, { ip, port, sha256 });
        return { pin: get(networkId, ip, port), change: 'accepted' };
      });
    },
  });
}
