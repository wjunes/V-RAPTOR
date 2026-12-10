/**
 * Repositorio de topología (fase 12): redes registradas, corridas, observaciones,
 * inventario consolidado y registro de actividad. Esquema: migración v4.
 *
 * Consolidación del inventario (devices):
 * - Identidad: la MAC si se conoce ("mac:<MAC>"), si no la IP ("ip:<IP>"). Un equipo que se
 *   conocía por IP y ahora tiene MAC conserva su fila (se actualiza la identidad).
 * - En cada corrida se actualizan solo los campos observados e inferidos. Los campos del
 *   usuario (user_*) nunca se tocan aquí.
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';

const toNetwork = (r) =>
  r && {
    id: r.id,
    name: r.name,
    client: r.client,
    location: r.location,
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deviceCount: r.device_count ?? 0,
    lastRunAt: r.last_run_at ?? null,
  };

const toRun = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    kind: r.kind,
    startedAt: r.started_at,
    durationMs: r.duration_ms,
    status: r.status,
    errorCode: r.error_code,
    errorMessage: r.error_message,
    scope: JSON.parse(r.scope_json),
    addressCount: r.address_count,
    methods: JSON.parse(r.methods_json),
    authorizedBy: r.authorized_by,
    authorizationNote: r.authorization_note,
    interfaceName: r.interface_name,
    details: JSON.parse(r.details_json),
  };

const toDevice = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    identity: r.identity,
    ip: r.ip,
    mac: r.mac,
    macRandom: r.mac_random === 1,
    hostname: r.hostname,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
    lastRunId: r.last_run_id,
    inferredType: r.inferred_type,
    inferredTypeCertainty: r.inferred_type_certainty,
    inferredOs: r.inferred_os,
    inferredOsCertainty: r.inferred_os_certainty,
    userName: r.user_name,
    userType: r.user_type,
    userCriticality: r.user_criticality,
    userNotes: r.user_notes,
    updatedAt: r.updated_at,
  };

function uniqueViolation(err) {
  return /UNIQUE constraint failed/i.test(err?.message ?? '');
}

export function createTopologyRepository(db, { now = () => new Date() } = {}) {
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
  const logActivity = (action, networkId, detail) => db.prepare('INSERT INTO activity_log (at, network_id, action, detail_json) VALUES (?, ?, ?, ?)').run(ts(), networkId ?? null, action, JSON.stringify(detail ?? {}));

  const getNetwork = (id) =>
    toNetwork(
      db
        .prepare(
          `SELECT n.*, (SELECT COUNT(*) FROM devices d WHERE d.network_id = n.id) AS device_count,
                  (SELECT MAX(started_at) FROM discovery_runs r WHERE r.network_id = n.id) AS last_run_at
           FROM networks n WHERE n.id = ?`,
        )
        .get(id),
    );

  const requireNetwork = (id) => {
    const n = getNetwork(id);
    if (!n) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${id}` });
    return n;
  };

  return {
    listNetworks() {
      return db
        .prepare(
          `SELECT n.*, (SELECT COUNT(*) FROM devices d WHERE d.network_id = n.id) AS device_count,
                  (SELECT MAX(started_at) FROM discovery_runs r WHERE r.network_id = n.id) AS last_run_at
           FROM networks n ORDER BY n.name COLLATE NOCASE`,
        )
        .all()
        .map(toNetwork);
    },

    getNetwork,

    createNetwork({ name, client = null, location = null, notes = null }) {
      try {
        return tx(() => {
          const id = Number(db.prepare('INSERT INTO networks (name, client, location, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(name.trim(), client, location, notes, ts(), ts()).lastInsertRowid);
          logActivity('network-created', id, { name: name.trim() });
          return getNetwork(id);
        });
      } catch (err) {
        if (uniqueViolation(err)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `Ya existe una red con el nombre «${name.trim()}».`, detail: 'nombre repetido' });
        throw err;
      }
    },

    updateNetwork(id, patch) {
      requireNetwork(id);
      const fields = ['name', 'client', 'location', 'notes'].filter((k) => k in patch);
      if (fields.length === 0) return getNetwork(id);
      try {
        return tx(() => {
          const values = fields.map((k) => (k === 'name' ? patch.name.trim() : patch[k]));
          db.prepare(`UPDATE networks SET ${fields.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...values, ts(), id);
          logActivity('network-updated', id, { fields });
          return getNetwork(id);
        });
      } catch (err) {
        if (uniqueViolation(err)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `Ya existe una red con el nombre «${patch.name.trim()}».`, detail: 'nombre repetido' });
        throw err;
      }
    },

    deleteNetwork(id) {
      const n = requireNetwork(id);
      tx(() => {
        logActivity('network-deleted', id, { name: n.name, deviceCount: n.deviceCount });
        db.prepare('DELETE FROM networks WHERE id = ?').run(id);
      });
      return { deleted: true };
    },

    /** Registra la autorización antes de empezar: queda aunque la corrida no termine. */
    logRunAuthorized(networkId, detail) {
      requireNetwork(networkId);
      logActivity('run-authorized', networkId, detail);
    },

    /** Registra una exportación (mapa, inventario, plan) en el registro de actividad. */
    logExport(networkId, detail) {
      requireNetwork(networkId);
      logActivity('export', networkId, detail);
    },

    /**
     * Guarda una corrida completa en una sola transacción: la fila de la corrida, sus
     * observaciones, el inventario consolidado y las evidencias.
     */
    saveRun(run, { observations = [], devices = [] } = {}) {
      return tx(() => {
        const runId = Number(
          db
            .prepare(
              `INSERT INTO discovery_runs (network_id, kind, started_at, duration_ms, status, error_code, error_message, scope_json, address_count, methods_json, authorized_by, authorization_note, interface_name, details_json)
               VALUES (:network_id, :kind, :started_at, :duration_ms, :status, :error_code, :error_message, :scope_json, :address_count, :methods_json, :authorized_by, :authorization_note, :interface_name, :details_json)`,
            )
            .run({
              network_id: run.networkId,
              kind: run.kind ?? 'discovery',
              started_at: run.startedAt,
              duration_ms: Math.max(0, Math.round(run.durationMs)),
              status: run.status,
              error_code: run.errorCode ?? null,
              error_message: run.errorMessage ?? null,
              scope_json: JSON.stringify(run.scope),
              address_count: run.addressCount,
              methods_json: JSON.stringify(run.methods),
              authorized_by: run.authorizedBy,
              authorization_note: run.authorizationNote ?? null,
              interface_name: run.interfaceName ?? null,
              details_json: JSON.stringify(run.details ?? {}),
            }).lastInsertRowid,
        );

        const insObs = db.prepare('INSERT INTO observations (run_id, observed_at, method, ip, mac, hostname, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const o of observations) insObs.run(runId, o.observedAt, o.method, o.ip, o.mac, o.hostname, JSON.stringify(o.data ?? {}));

        const byIdentity = db.prepare('SELECT * FROM devices WHERE network_id = ? AND identity = ?');
        const insDev = db.prepare(
          `INSERT INTO devices (network_id, identity, ip, mac, mac_random, hostname, first_seen_at, last_seen_at, last_run_id, inferred_type, inferred_type_certainty, inferred_os, inferred_os_certainty, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const updDev = db.prepare(
          `UPDATE devices SET identity = ?, ip = ?, mac = ?, mac_random = ?, hostname = COALESCE(?, hostname), last_seen_at = ?, last_run_id = ?,
                  inferred_type = ?, inferred_type_certainty = ?, inferred_os = ?, inferred_os_certainty = ?, updated_at = ?
           WHERE id = ?`,
        );
        const insEv = db.prepare('INSERT INTO device_evidence (device_id, run_id, kind, detail, supports, certainty) VALUES (?, ?, ?, ?, ?, ?)');

        let created = 0;
        let updated = 0;
        for (const d of devices) {
          const identity = d.mac ? `mac:${d.mac}` : `ip:${d.ip}`;
          let existing = byIdentity.get(run.networkId, identity);
          if (!existing && d.mac) existing = byIdentity.get(run.networkId, `ip:${d.ip}`);
          const at = run.startedAt;
          let deviceId;
          if (existing) {
            updDev.run(identity, d.ip, d.mac, d.macRandom ? 1 : 0, d.hostname, at, runId, d.type, d.typeCertainty, d.os, d.osCertainty, ts(), existing.id);
            deviceId = existing.id;
            updated++;
          } else {
            deviceId = Number(insDev.run(run.networkId, identity, d.ip, d.mac, d.macRandom ? 1 : 0, d.hostname, at, at, runId, d.type, d.typeCertainty, d.os, d.osCertainty, ts()).lastInsertRowid);
            created++;
          }
          for (const e of d.evidence ?? []) insEv.run(deviceId, runId, e.kind, e.detail, e.supports, e.certainty);
        }

        logActivity('run-finished', run.networkId, { runId, kind: run.kind ?? 'discovery', status: run.status, devices: devices.length, created, updated });
        return { runId, created, updated };
      });
    },

    listRuns(networkId, { limit = 50 } = {}) {
      return db.prepare('SELECT * FROM discovery_runs WHERE network_id = ? ORDER BY started_at DESC, id DESC LIMIT ?').all(networkId, limit).map(toRun);
    },

    getRun(id) {
      return toRun(db.prepare('SELECT * FROM discovery_runs WHERE id = ?').get(id));
    },

    listDevices(networkId) {
      const devices = db.prepare('SELECT * FROM devices WHERE network_id = ?').all(networkId).map(toDevice);
      // Servicios y evidencias de la última corrida en que se vio cada equipo.
      const evidence = db.prepare('SELECT kind, detail, supports, certainty FROM device_evidence WHERE device_id = ? AND run_id = ? ORDER BY id');
      const ports = db.prepare(`SELECT data_json FROM observations WHERE run_id = ? AND ip = ? AND method = 'tcp'`);
      const icmp = db.prepare(`SELECT data_json FROM observations WHERE run_id = ? AND ip = ? AND method = 'icmp'`);
      for (const d of devices) {
        d.evidence = d.lastRunId ? evidence.all(d.id, d.lastRunId).map((r) => ({ ...r })) : [];
        const tcp = d.lastRunId ? ports.all(d.lastRunId, d.ip).map((r) => JSON.parse(r.data_json)) : [];
        d.openPorts = tcp.filter((t) => t.state === 'open').map((t) => t.port).sort((a, b) => a - b);
        const ping = d.lastRunId ? icmp.get(d.lastRunId, d.ip) : null;
        d.icmp = ping ? JSON.parse(ping.data_json) : null;
      }
      return devices.sort((a, b) => ipKey(a.ip).localeCompare(ipKey(b.ip)));
    },

    listActivity(networkId, { limit = 100 } = {}) {
      return db
        .prepare('SELECT id, at, network_id, action, detail_json FROM activity_log WHERE network_id = ? ORDER BY id DESC LIMIT ?')
        .all(networkId, limit)
        .map((r) => ({ id: r.id, at: r.at, networkId: r.network_id, action: r.action, detail: JSON.parse(r.detail_json) }));
    },
  };
}

/** Clave de orden para IPv4 ("010.000.000.005"); las IPv6 van al final en orden de texto. */
function ipKey(ip) {
  if (!ip) return '~';
  return /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip.split('.').map((o) => o.padStart(3, '0')).join('.') : `z${ip}`;
}
