/**
 * Repositorio de topología (fase 12): redes registradas, corridas, observaciones,
 * inventario consolidado, segmentos del usuario y registro de actividad. Esquema: migración v4.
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
    scheduleId: r.schedule_id ?? null,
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

const toSegment = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    cidr: r.cidr,
    family: r.family,
    origin: r.origin,
    name: r.name,
    gateway: r.gateway,
    vlanId: r.vlan_id,
    vlanOrigin: r.vlan_origin,
    profileKey: r.profile_key,
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

const toProfile = (r) =>
  r && { id: r.id, key: r.key, name: r.name, description: r.description, builtin: r.builtin === 1, defaults: JSON.parse(r.defaults_json), createdAt: r.created_at, updatedAt: r.updated_at };

const toProposal = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    name: r.name,
    description: r.description,
    acceptedVersion: r.accepted_version,
    archivedAt: r.archived_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastVersion: r.last_version ?? null,
  };

const toVersion = (r, { withDocument = true } = {}) => {
  if (!r) return r;
  const validation = JSON.parse(r.validation_json);
  return {
    id: r.id,
    proposalId: r.proposal_id,
    version: r.version,
    createdAt: r.created_at,
    basedOnRunId: r.based_on_run_id,
    note: r.note,
    ...(withDocument ? { document: JSON.parse(r.document_json), validation } : { ok: validation.ok, errorCount: validation.errors.length, warningCount: validation.warnings.length }),
  };
};

const toEvent = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    beforeRunId: r.before_run_id,
    afterRunId: r.after_run_id,
    kind: r.kind,
    identity: r.identity,
    fingerprint: r.fingerprint,
    certainty: r.certainty,
    detail: JSON.parse(r.detail_json),
    status: r.status,
    statusNote: r.status_note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

const DEVICE_USER_FIELDS = { userName: 'user_name', userType: 'user_type', userCriticality: 'user_criticality', userNotes: 'user_notes' };

function uniqueViolation(err) {
  return /UNIQUE constraint failed/i.test(err?.message ?? '');
}

/** Si una corrida completó la etapa TCP (todas las direcciones presentes probadas en los 12 puertos). */
function tcpCompleted(details) {
  return Array.isArray(details?.stagesDone) && details.stagesDone.includes('tcp');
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
                  (SELECT MAX(started_at) FROM discovery_runs r WHERE r.network_id = n.id AND r.kind = 'discovery') AS last_run_at
           FROM networks n WHERE n.id = ?`,
        )
        .get(id),
    );

  const getSchedule = (id) => {
    const r = db.prepare('SELECT * FROM monitor_schedules WHERE id = ?').get(id);
    return r ? toSchedule(r) : null;
  };
  const requireNetwork = (id) => {
    const n = getNetwork(id);
    if (!n) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${id}` });
    return n;
  };

  const insertVersion = (proposalId, networkId, n, { document, validation, note = null, basedOnRunId = null }) => {
    db.prepare('INSERT INTO proposal_versions (proposal_id, version, created_at, based_on_run_id, note, document_json, validation_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(proposalId, n, ts(), basedOnRunId, note, JSON.stringify(document), JSON.stringify(validation));
    logActivity('proposal-version-created', networkId, { proposalId, version: n, ok: validation.ok, errors: validation.errors.length, warnings: validation.warnings.length });
  };

  return {
    listNetworks() {
      return db
        .prepare(
          `SELECT n.*, (SELECT COUNT(*) FROM devices d WHERE d.network_id = n.id) AS device_count,
                  (SELECT MAX(started_at) FROM discovery_runs r WHERE r.network_id = n.id AND r.kind = 'discovery') AS last_run_at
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
              `INSERT INTO discovery_runs (network_id, kind, started_at, duration_ms, status, error_code, error_message, scope_json, address_count, methods_json, authorized_by, authorization_note, interface_name, details_json, schedule_id)
               VALUES (:network_id, :kind, :started_at, :duration_ms, :status, :error_code, :error_message, :scope_json, :address_count, :methods_json, :authorized_by, :authorization_note, :interface_name, :details_json, :schedule_id)`,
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
              schedule_id: run.scheduleId ?? null,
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
        // Una corrida que no completó la etapa TCP (sin TCP o cancelada antes de terminarla) no sabe
        // qué puertos tiene cada equipo: si los datos actuales del equipo vienen de una corrida que sí
        // la completó, solo se actualiza su presencia y se conservan tipo, sistema, evidencias y puertos.
        const presence = db.prepare('UPDATE devices SET identity = ?, mac = ?, mac_random = ?, hostname = COALESCE(?, hostname), last_seen_at = ?, updated_at = ? WHERE id = ?');
        const tcpDone = tcpCompleted(run.details);
        const runDetails = db.prepare('SELECT details_json FROM discovery_runs WHERE id = ?');
        const sourceHasTcp = (id) => {
          const row = id ? runDetails.get(id) : null;
          return row ? tcpCompleted(JSON.parse(row.details_json)) : false;
        };

        let created = 0;
        let updated = 0;
        let kept = 0;
        for (const d of devices) {
          const identity = d.mac ? `mac:${d.mac}` : `ip:${d.ip}`;
          let existing = byIdentity.get(run.networkId, identity);
          if (!existing && d.mac) existing = byIdentity.get(run.networkId, `ip:${d.ip}`);
          const at = run.startedAt;
          let deviceId;
          if (existing && !tcpDone && existing.ip === d.ip && sourceHasTcp(existing.last_run_id)) {
            presence.run(identity, d.mac, d.macRandom ? 1 : 0, d.hostname, at, ts(), existing.id);
            deviceId = existing.id;
            updated++;
            kept++;
          } else if (existing) {
            updDev.run(identity, d.ip, d.mac, d.macRandom ? 1 : 0, d.hostname, at, runId, d.type, d.typeCertainty, d.os, d.osCertainty, ts(), existing.id);
            deviceId = existing.id;
            updated++;
          } else {
            deviceId = Number(insDev.run(run.networkId, identity, d.ip, d.mac, d.macRandom ? 1 : 0, d.hostname, at, at, runId, d.type, d.typeCertainty, d.os, d.osCertainty, ts()).lastInsertRowid);
            created++;
          }
          for (const e of d.evidence ?? []) insEv.run(deviceId, runId, e.kind, e.detail, e.supports, e.certainty);
        }

        logActivity('run-finished', run.networkId, { runId, kind: run.kind ?? 'discovery', status: run.status, devices: devices.length, created, updated, kept });
        return { runId, created, updated, kept };
      });
    },

    /** Corridas de una red. Por defecto, solo los relevamientos; las verificaciones de aislamiento con kind = 'isolation'. */
    listRuns(networkId, { limit = 50, kind = 'discovery' } = {}) {
      return db.prepare('SELECT * FROM discovery_runs WHERE network_id = ? AND kind = ? ORDER BY started_at DESC, id DESC LIMIT ?').all(networkId, kind, limit).map(toRun);
    },

    /** Observaciones de una corrida (en el orden en que se guardaron). */
    listObservations(runId) {
      return db
        .prepare('SELECT id, observed_at, method, ip, mac, hostname, data_json FROM observations WHERE run_id = ? ORDER BY id')
        .all(runId)
        .map((r) => ({ id: r.id, observedAt: r.observed_at, method: r.method, ip: r.ip, mac: r.mac, hostname: r.hostname, data: JSON.parse(r.data_json) }));
    },

    /**
     * Última lectura SNMP de cada IP de la red (bloque 11.4), con la credencial usada según los
     * detalles de su corrida (nombre, versión, nivel; nunca el secreto).
     *
     * Con `at` (fase 13, M-D6): la lectura de cada IP en ese momento, es decir, la última con
     * observed_at <= at; si no hay ninguna, la primera dentro de los `graceMs` siguientes.
     */
    listSnmpReadings(networkId, { at = null, graceMs = 0 } = {}) {
      const rows = db
        .prepare(
          `SELECT o.run_id AS runId, o.observed_at AS observedAt, o.ip, o.data_json, r.details_json
           FROM observations o JOIN discovery_runs r ON r.id = o.run_id
           WHERE r.network_id = ? AND r.kind = 'snmp' AND o.method = 'snmp' AND o.ip IS NOT NULL
           ORDER BY r.started_at DESC, r.id DESC, o.id`,
        )
        .all(networkId);
      let ordered = rows;
      if (at) {
        const limit = Date.parse(at);
        const t = (r) => Date.parse(r.observedAt);
        const prior = rows.filter((r) => t(r) <= limit).sort((x, y) => t(y) - t(x));
        const soon = rows.filter((r) => t(r) > limit && t(r) <= limit + graceMs).sort((x, y) => t(x) - t(y));
        ordered = [...prior, ...soon];
      }
      const seen = new Set();
      const out = [];
      for (const r of ordered) {
        if (seen.has(r.ip)) continue;
        seen.add(r.ip);
        const target = (JSON.parse(r.details_json).targets ?? []).find((t) => t.ip === r.ip);
        out.push({ runId: r.runId, observedAt: r.observedAt, ip: r.ip, credential: target?.credential ?? null, data: JSON.parse(r.data_json) });
      }
      return out;
    },

    /**
     * Lectura por API de cada IP vigente en un momento (fase 15, bloque 15.10.3), como
     * listSnmpReadings: la última observación `method = 'api'` hasta `at` o, si no hay, la primera
     * dentro de `graceMs` después. Sin `at`, la última de cada IP.
     */
    listApiObservations(networkId, { at = null, graceMs = 0 } = {}) {
      const rows = db
        .prepare(
          `SELECT o.run_id AS runId, o.observed_at AS observedAt, o.ip, o.data_json
           FROM observations o JOIN discovery_runs r ON r.id = o.run_id
           WHERE r.network_id = ? AND r.kind = 'api' AND o.method = 'api' AND o.ip IS NOT NULL
           ORDER BY r.started_at DESC, r.id DESC, o.id`,
        )
        .all(networkId);
      let ordered = rows;
      if (at) {
        const limit = Date.parse(at);
        const t = (r) => Date.parse(r.observedAt);
        const prior = rows.filter((r) => t(r) <= limit).sort((x, y) => t(y) - t(x));
        const soon = rows.filter((r) => t(r) > limit && t(r) <= limit + graceMs).sort((x, y) => t(x) - t(y));
        ordered = [...prior, ...soon];
      }
      const seen = new Set();
      const out = [];
      for (const r of ordered) {
        if (seen.has(r.ip)) continue;
        seen.add(r.ip);
        out.push({ runId: r.runId, observedAt: r.observedAt, ip: r.ip, data: JSON.parse(r.data_json) });
      }
      return out;
    },

    /**
     * Última lectura por API de cada IP de la red (fase 15, bloque 15.9.3.1): la observación
     * `method = 'api'` más reciente (lo normalizado) y el último intento, aunque haya fallado sin
     * datos (`lastAttempt`, del resumen de la corrida). Una IP con intentos y sin ninguna lectura
     * aparece con `data: null`.
     */
    listApiReadings(networkId) {
      const runs = db
        .prepare(`SELECT id, started_at AS startedAt, details_json FROM discovery_runs WHERE network_id = ? AND kind = 'api' ORDER BY started_at DESC, id DESC`)
        .all(networkId);
      const obs = db
        .prepare(
          `SELECT o.run_id AS runId, o.observed_at AS observedAt, o.ip, o.data_json
           FROM observations o JOIN discovery_runs r ON r.id = o.run_id
           WHERE r.network_id = ? AND r.kind = 'api' AND o.method = 'api' AND o.ip IS NOT NULL
           ORDER BY r.started_at DESC, r.id DESC, o.id`,
        )
        .all(networkId);
      const out = new Map();
      for (const run of runs) {
        for (const t of JSON.parse(run.details_json ?? '{}').targets ?? []) {
          if (typeof t?.ip !== 'string' || out.has(t.ip)) continue;
          out.set(t.ip, { ip: t.ip, runId: null, observedAt: null, credential: null, data: null, lastAttempt: { runId: run.id, at: run.startedAt, status: t.status ?? null, reason: t.reason ?? null, credential: t.credential?.name ?? null } });
        }
      }
      const runOf = new Map(runs.map((r) => [r.id, r]));
      for (const o of obs) {
        const cur = out.get(o.ip) ?? { ip: o.ip, lastAttempt: null };
        if (cur.data) continue;
        const target = (JSON.parse(runOf.get(o.runId)?.details_json ?? '{}').targets ?? []).find((t) => t.ip === o.ip);
        out.set(o.ip, { ...cur, runId: o.runId, observedAt: o.observedAt, credential: target?.credential?.name ?? null, data: JSON.parse(o.data_json) });
      }
      return [...out.values()];
    },

    /**
     * MAC e IP vistas en los relevamientos de la red que empezaron antes de `beforeIso` (fase 13):
     * para distinguir un equipo nuevo de uno que volvió.
     */
    listSeenIdentities(networkId, beforeIso) {
      const rows = db
        .prepare(
          `SELECT DISTINCT o.ip, o.mac FROM observations o JOIN discovery_runs r ON r.id = o.run_id
           WHERE r.network_id = ? AND r.kind = 'discovery' AND r.started_at < ?
             AND o.method IN ('interface', 'route', 'neighbor', 'icmp', 'tcp') AND o.ip IS NOT NULL`,
        )
        .all(networkId, beforeIso);
      return { macs: new Set(rows.filter((r) => r.mac).map((r) => r.mac)), ips: new Set(rows.map((r) => r.ip)) };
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
      const runDetails = db.prepare('SELECT details_json FROM discovery_runs WHERE id = ?');
      const tcpByRun = new Map();
      const tcpOf = (id) => {
        if (!tcpByRun.has(id)) tcpByRun.set(id, tcpCompleted(JSON.parse(runDetails.get(id)?.details_json ?? '{}')));
        return tcpByRun.get(id);
      };
      for (const d of devices) {
        // Si la corrida de origen no completó la etapa TCP, una lista vacía no significa "sin puertos abiertos".
        d.tcpProbed = d.lastRunId ? tcpOf(d.lastRunId) : false;
        d.evidence = d.lastRunId ? evidence.all(d.id, d.lastRunId).map((r) => ({ ...r })) : [];
        const tcp = d.lastRunId ? ports.all(d.lastRunId, d.ip).map((r) => JSON.parse(r.data_json)) : [];
        d.openPorts = tcp.filter((t) => t.state === 'open').map((t) => t.port).sort((a, b) => a - b);
        const ping = d.lastRunId ? icmp.get(d.lastRunId, d.ip) : null;
        d.icmp = ping ? JSON.parse(ping.data_json) : null;
      }
      return devices.sort((a, b) => ipKey(a.ip).localeCompare(ipKey(b.ip)));
    },

    getDevice(id) {
      return toDevice(db.prepare('SELECT * FROM devices WHERE id = ?').get(id));
    },

    /** Datos del usuario de un equipo (nombre, tipo, criticidad, notas). Lo observado no se toca. */
    updateDevice(id, patch) {
      const current = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
      if (!current) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El equipo indicado no existe.', detail: `device ${id}` });
      const fields = Object.keys(DEVICE_USER_FIELDS).filter((k) => k in patch);
      if (fields.length) {
        db.prepare(`UPDATE devices SET ${fields.map((k) => `${DEVICE_USER_FIELDS[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...fields.map((k) => patch[k]), ts(), id);
      }
      return toDevice(db.prepare('SELECT * FROM devices WHERE id = ?').get(id));
    },

    /** Segmentos guardados: anotaciones de los observados (origin 'observed') y declarados (origin 'user'). */
    listSegments(networkId) {
      return db.prepare('SELECT * FROM segments WHERE network_id = ? ORDER BY id').all(networkId).map(toSegment);
    },

    /**
     * Crea o reemplaza los datos del usuario de un segmento (clave: red y CIDR). La VLAN que
     * indica el usuario queda con origen 'user' (configurada).
     */
    saveSegment(networkId, { cidr, family, origin, name = null, gateway = null, vlanId = null, notes = null, profileKey = undefined }) {
      requireNetwork(networkId);
      db.prepare(
        `INSERT INTO segments (network_id, cidr, family, origin, name, gateway, vlan_id, vlan_origin, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (network_id, cidr) DO UPDATE SET origin = excluded.origin, name = excluded.name, gateway = excluded.gateway,
           vlan_id = excluded.vlan_id, vlan_origin = excluded.vlan_origin, notes = excluded.notes, updated_at = excluded.updated_at`,
      ).run(networkId, cidr, family, origin, name, gateway, vlanId, vlanId ? 'user' : null, notes, ts(), ts());
      // El perfil se cambia solo si se indica (undefined = se conserva).
      if (profileKey !== undefined) db.prepare('UPDATE segments SET profile_key = ? WHERE network_id = ? AND cidr = ?').run(profileKey, networkId, cidr);
      return toSegment(db.prepare('SELECT * FROM segments WHERE network_id = ? AND cidr = ?').get(networkId, cidr));
    },

    deleteSegment(networkId, cidr) {
      requireNetwork(networkId);
      return { deleted: db.prepare('DELETE FROM segments WHERE network_id = ? AND cidr = ?').run(networkId, cidr).changes > 0 };
    },

    /** Pares IP–MAC observados en la red (tabla de vecinos), por corrida. */
    listIpMacs(networkId) {
      return db
        .prepare(
          `SELECT DISTINCT o.run_id AS runId, r.started_at AS startedAt, o.ip, o.mac
           FROM observations o JOIN discovery_runs r ON r.id = o.run_id
           WHERE r.network_id = ? AND o.method = 'neighbor' AND o.ip IS NOT NULL AND o.mac IS NOT NULL
           ORDER BY r.started_at, o.ip`,
        )
        .all(networkId)
        .map((r) => ({ ...r }));
    },

    /* ---------- Perfiles de segmento ---------- */

    /** Carga los perfiles iniciales que falten (no pisa los que el usuario editó). */
    ensureProfiles(builtins) {
      const ins = db.prepare('INSERT OR IGNORE INTO segment_profiles (key, name, description, builtin, defaults_json, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)');
      tx(() => {
        for (const p of builtins) ins.run(p.key, p.name, p.description, JSON.stringify(p.defaults), ts(), ts());
      });
    },

    listProfiles() {
      return db.prepare('SELECT * FROM segment_profiles ORDER BY id').all().map(toProfile);
    },

    getProfile(key) {
      return toProfile(db.prepare('SELECT * FROM segment_profiles WHERE key = ?').get(key));
    },

    updateProfile(key, { name, description, defaults }) {
      const r = db.prepare('UPDATE segment_profiles SET name = ?, description = ?, defaults_json = ?, updated_at = ? WHERE key = ?').run(name, description, JSON.stringify(defaults), ts(), key);
      if (r.changes === 0) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El perfil indicado no existe.', detail: `profile ${key}` });
      return toProfile(db.prepare('SELECT * FROM segment_profiles WHERE key = ?').get(key));
    },

    /* ---------- Propuestas (versiones inmutables) ---------- */

    listProposals(networkId) {
      return db
        .prepare(`SELECT p.*, (SELECT MAX(version) FROM proposal_versions v WHERE v.proposal_id = p.id) AS last_version FROM proposals p WHERE p.network_id = ? ORDER BY p.archived_at IS NOT NULL, p.updated_at DESC, p.id DESC`)
        .all(networkId)
        .map(toProposal);
    },

    getProposal(id) {
      return toProposal(db.prepare(`SELECT p.*, (SELECT MAX(version) FROM proposal_versions v WHERE v.proposal_id = p.id) AS last_version FROM proposals p WHERE p.id = ?`).get(id));
    },

    /** Crea la propuesta con su versión 1. */
    createProposal(networkId, { name, description = null }, firstVersion) {
      requireNetwork(networkId);
      return tx(() => {
        const id = Number(db.prepare('INSERT INTO proposals (network_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(networkId, name, description, ts(), ts()).lastInsertRowid);
        insertVersion(id, networkId, 1, firstVersion);
        return id;
      });
    },

    updateProposal(id, patch) {
      const fields = ['name', 'description', 'archived_at'].filter((k) => k in patch);
      if (fields.length) db.prepare(`UPDATE proposals SET ${fields.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...fields.map((k) => patch[k]), ts(), id);
      return this.getProposal(id);
    },

    /** Guarda una versión nueva (la siguiente). Las anteriores no cambian. */
    saveVersion(proposalId, version) {
      const p = this.getProposal(proposalId);
      if (!p) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta indicada no existe.', detail: `proposal ${proposalId}` });
      return tx(() => {
        const n = (p.lastVersion ?? 0) + 1;
        insertVersion(proposalId, p.networkId, n, version);
        db.prepare('UPDATE proposals SET updated_at = ? WHERE id = ?').run(ts(), proposalId);
        return n;
      });
    },

    /**
     * Versión aceptada de una propuesta (null la retira). Se anota en el registro de actividad
     * ('proposal-accepted'; al retirarla, con `withdrawn` en el detalle).
     */
    acceptVersion(proposalId, version, detail = {}) {
      const p = this.getProposal(proposalId);
      if (!p) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta indicada no existe.', detail: `proposal ${proposalId}` });
      if (version !== null && !this.getVersion(proposalId, version)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión ${version} no existe.`, detail: `proposal ${proposalId} v${version}` });
      tx(() => {
        db.prepare('UPDATE proposals SET accepted_version = ?, updated_at = ? WHERE id = ?').run(version, ts(), proposalId);
        logActivity('proposal-accepted', p.networkId, { proposalId, version, ...detail });
      });
      return this.getProposal(proposalId);
    },

    /**
     * Guarda un plan de implementación generado de una versión de propuesta. Los planes no se
     * modifican: cada generación es una fila nueva. Anota 'plan-generated' en el registro.
     */
    savePlan({ proposalId, version, appVersion, title, document }) {
      const p = this.getProposal(proposalId);
      const versionId = p && this.versionId(proposalId, version);
      if (!versionId) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La versión indicada no existe.', detail: `proposal ${proposalId} v${version}` });
      return tx(() => {
        const id = Number(db.prepare('INSERT INTO plans (proposal_version_id, created_at, app_version, title, document_json) VALUES (?, ?, ?, ?, ?)').run(versionId, ts(), appVersion, title, JSON.stringify(document)).lastInsertRowid);
        logActivity('plan-generated', p.networkId, { planId: id, proposalId, version });
        return id;
      });
    },

    /** Planes de una red, del más nuevo al más viejo (sin el documento). */
    listPlans(networkId) {
      return db
        .prepare(
          `SELECT pl.id, pl.created_at, pl.app_version, pl.title, v.version, p.id AS proposal_id, p.name AS proposal_name
           FROM plans pl JOIN proposal_versions v ON v.id = pl.proposal_version_id JOIN proposals p ON p.id = v.proposal_id
           WHERE p.network_id = ? ORDER BY pl.created_at DESC, pl.id DESC`,
        )
        .all(networkId)
        .map((r) => ({ id: r.id, createdAt: r.created_at, appVersion: r.app_version, title: r.title, proposalId: r.proposal_id, proposalName: r.proposal_name, version: r.version }));
    },

    getPlan(id) {
      const r = db
        .prepare(
          `SELECT pl.*, v.version, p.id AS proposal_id, p.network_id FROM plans pl
           JOIN proposal_versions v ON v.id = pl.proposal_version_id JOIN proposals p ON p.id = v.proposal_id WHERE pl.id = ?`,
        )
        .get(id);
      return r && { id: r.id, networkId: r.network_id, proposalId: r.proposal_id, version: r.version, createdAt: r.created_at, appVersion: r.app_version, title: r.title, document: JSON.parse(r.document_json) };
    },

    listVersions(proposalId) {
      return db.prepare('SELECT * FROM proposal_versions WHERE proposal_id = ? ORDER BY version DESC').all(proposalId).map((r) => toVersion(r, { withDocument: false }));
    },

    getVersion(proposalId, version) {
      return toVersion(db.prepare('SELECT * FROM proposal_versions WHERE proposal_id = ? AND version = ?').get(proposalId, version));
    },

    /* ---------- Hallazgos de seguridad (bloque 7) ---------- */

    /**
     * Guarda los hallazgos de un análisis y devuelve cada uno con su id y el estado que le asignó
     * el usuario. La huella identifica al hallazgo entre análisis: si se vuelve a detectar, se
     * actualiza el contenido y se conserva el estado. Los que ya no se detectan no se borran (su
     * estado vuelve si reaparecen), pero tampoco se devuelven.
     * @param {{ networkId: number, scope: 'current'|'proposal', proposalVersionId?: number|null, runId?: number|null }} where
     */
    syncFindings({ networkId, scope, proposalVersionId = null, runId = null }, findings) {
      requireNetwork(networkId);
      return tx(() => {
        const find =
          scope === 'current'
            ? db.prepare("SELECT * FROM findings WHERE scope = 'current' AND network_id = ? AND fingerprint = ?")
            : db.prepare("SELECT * FROM findings WHERE scope = 'proposal' AND proposal_version_id = ? AND fingerprint = ?");
        const ins = db.prepare(
          `INSERT INTO findings (network_id, scope, proposal_version_id, run_id, rule, fingerprint, title, description, evidence_json, severity, certainty, impact, recommendation, limitations, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const upd = db.prepare('UPDATE findings SET run_id = ?, rule = ?, title = ?, description = ?, evidence_json = ?, severity = ?, certainty = ?, impact = ?, recommendation = ?, limitations = ?, updated_at = ? WHERE id = ?');
        return findings.map((f) => {
          const evidence = JSON.stringify({ items: f.evidence, refs: f.refs ?? {} });
          const prev = find.get(scope === 'current' ? networkId : proposalVersionId, f.fingerprint);
          let id;
          if (prev) {
            const same = prev.title === f.title && prev.description === f.description && prev.evidence_json === evidence && prev.severity === f.severity && prev.certainty === f.certainty && prev.run_id === runId;
            if (!same) upd.run(runId, f.rule, f.title, f.description, evidence, f.severity, f.certainty, f.impact, f.recommendation, f.limitations, ts(), prev.id);
            id = prev.id;
          } else {
            id = Number(ins.run(networkId, scope, proposalVersionId, runId, f.rule, f.fingerprint, f.title, f.description, evidence, f.severity, f.certainty, f.impact, f.recommendation, f.limitations, ts(), ts()).lastInsertRowid);
          }
          const row = db.prepare('SELECT id, status, status_note, created_at, updated_at FROM findings WHERE id = ?').get(id);
          return { ...f, id, status: row.status, statusNote: row.status_note, firstDetectedAt: row.created_at };
        });
      });
    },

    /* ---------- Monitoreo (fase 13, migración v6) ---------- */

    /** Equipos aprobados de la línea base de una red. */
    listBaseline(networkId) {
      return db.prepare('SELECT identity, approved_at, note FROM baseline_devices WHERE network_id = ? ORDER BY identity').all(networkId).map((r) => ({ identity: r.identity, approvedAt: r.approved_at, note: r.note }));
    },

    /** Aprueba identidades (las ya aprobadas se conservan con su fecha). Devuelve cuántas se agregaron. */
    approveBaseline(networkId, identities, note = null) {
      requireNetwork(networkId);
      return tx(() => {
        const ins = db.prepare('INSERT OR IGNORE INTO baseline_devices (network_id, identity, approved_at, note) VALUES (?, ?, ?, ?)');
        const at = ts();
        const added = [...new Set(identities)].filter((id) => ins.run(networkId, id, at, note).changes > 0);
        if (added.length) logActivity('baseline-approved', networkId, { count: added.length, identities: added, note });
        return { added: added.length };
      });
    },

    /** Quita identidades de la línea base. */
    removeBaseline(networkId, identities) {
      requireNetwork(networkId);
      return tx(() => {
        const del = db.prepare('DELETE FROM baseline_devices WHERE network_id = ? AND identity = ?');
        const removed = [...new Set(identities)].filter((id) => del.run(networkId, id).changes > 0);
        if (removed.length) logActivity('baseline-removed', networkId, { count: removed.length, identities: removed });
        return { removed: removed.length };
      });
    },

    /**
     * Guarda los eventos de una comparación. Un evento con un fingerprint ya conocido conserva su
     * estado y su nota (y la fecha en que apareció); solo se actualiza el par de relevamientos.
     */
    syncEvents(networkId, { beforeRunId, afterRunId }, events) {
      requireNetwork(networkId);
      return tx(() => {
        const find = db.prepare('SELECT id FROM monitor_events WHERE network_id = ? AND fingerprint = ?');
        const ins = db.prepare(
          `INSERT INTO monitor_events (network_id, before_run_id, after_run_id, kind, identity, fingerprint, certainty, detail_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const upd = db.prepare('UPDATE monitor_events SET before_run_id = ?, after_run_id = ?, certainty = ?, detail_json = ?, updated_at = ? WHERE id = ?');
        let created = 0;
        for (const e of events) {
          const prev = find.get(networkId, e.fingerprint);
          if (prev) upd.run(beforeRunId, afterRunId, e.certainty, JSON.stringify(e.detail), ts(), prev.id);
          else {
            ins.run(networkId, beforeRunId, afterRunId, e.kind, e.identity, e.fingerprint, e.certainty, JSON.stringify(e.detail), ts(), ts());
            created++;
          }
        }
        return { created, total: events.length };
      });
    },

    listEvents(networkId, { status = null, limit = 500 } = {}) {
      const rows = status
        ? db.prepare('SELECT * FROM monitor_events WHERE network_id = ? AND status = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(networkId, status, limit)
        : db.prepare('SELECT * FROM monitor_events WHERE network_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(networkId, limit);
      return rows.map(toEvent);
    },

    countEvents(networkId) {
      return Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM monitor_events WHERE network_id = ? GROUP BY status').all(networkId).map((r) => [r.status, r.n]));
    },

    /** Eventos nuevos (sin revisar) por red, para el indicador del Panel y de Topología. */
    countNewEventsByNetwork() {
      return db
        .prepare(`SELECT n.id AS networkId, n.name, COUNT(e.id) AS count FROM monitor_events e JOIN networks n ON n.id = e.network_id WHERE e.status = 'new' GROUP BY n.id ORDER BY n.name`)
        .all()
        .map((r) => ({ networkId: r.networkId, name: r.name, count: r.count }));
    },

    getEvent(id) {
      return toEvent(db.prepare('SELECT * FROM monitor_events WHERE id = ?').get(id));
    },

    /** Estado que asigna el usuario a un evento (nuevo, revisado, esperado). */
    setEventStatus(id, status, note) {
      const r = db.prepare('UPDATE monitor_events SET status = ?, status_note = ?, updated_at = ? WHERE id = ?').run(status, note, ts(), id);
      if (!r.changes) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El evento indicado no existe.', detail: `event ${id}` });
      return this.getEvent(id);
    },

    getFinding(id) {
      const r = db.prepare('SELECT * FROM findings WHERE id = ?').get(id);
      return r && { id: r.id, networkId: r.network_id, scope: r.scope, proposalVersionId: r.proposal_version_id, fingerprint: r.fingerprint, status: r.status, statusNote: r.status_note };
    },

    /** Estado que asigna el usuario a un hallazgo (abierto, aceptado, resuelto, falso positivo). */
    setFindingStatus(id, status, note) {
      const r = db.prepare('UPDATE findings SET status = ?, status_note = ?, updated_at = ? WHERE id = ?').run(status, note, ts(), id);
      if (!r.changes) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El hallazgo indicado no existe.', detail: `finding ${id}` });
      return this.getFinding(id);
    },

    /* ---------- Discrepancias (fase 15, bloque 15.6) ---------- */

    /**
     * Estado que el usuario dio a cada discrepancia de la red, por huella. La discrepancia misma se
     * recalcula al leer (services/intel/correlate.js); aquí solo se guarda la decisión.
     * @returns {Map<string, { status: string, note: string|null, updatedAt: string }>}
     */
    listDiscrepancyStatuses(networkId) {
      const rows = db.prepare('SELECT fingerprint, status, note, updated_at FROM intel_discrepancies WHERE network_id = ?').all(networkId);
      return new Map(rows.map((r) => [r.fingerprint, { status: r.status, note: r.note, updatedAt: r.updated_at }]));
    },

    /** Guarda (o reemplaza) el estado de una discrepancia. */
    setDiscrepancyStatus(networkId, fingerprint, status, note) {
      const at = ts();
      db.prepare(
        `INSERT INTO intel_discrepancies (network_id, fingerprint, status, note, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (network_id, fingerprint) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`,
      ).run(networkId, fingerprint, status, note, at);
      return { fingerprint, status, note, updatedAt: at };
    },

    /** Id de una versión de propuesta (para asociarle hallazgos). */
    versionId(proposalId, version) {
      return db.prepare('SELECT id FROM proposal_versions WHERE proposal_id = ? AND version = ?').get(proposalId, version)?.id ?? null;
    },

    /* ---------- Programaciones (fase 13, bloque 13.4) ---------- */

    listSchedules(networkId = null) {
      const rows = networkId === null ? db.prepare('SELECT * FROM monitor_schedules ORDER BY id').all() : db.prepare('SELECT * FROM monitor_schedules WHERE network_id = ? ORDER BY id').all(networkId);
      return rows.map(toSchedule);
    },

    getSchedule,

    createSchedule(s) {
      requireNetwork(s.networkId);
      return tx(() => {
        const at = ts();
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO monitor_schedules (network_id, reference_run_id, scope_json, methods_json, interval_minutes, valid_until, authorized_by, authorization_note, gateway_mac, status, next_run_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
          )
          .run(s.networkId, s.referenceRunId, JSON.stringify(s.scope), JSON.stringify(s.methods), s.intervalMinutes, s.validUntil, s.authorizedBy, s.authorizationNote ?? null, s.gatewayMac ?? null, s.nextRunAt, at, at);
        const id = Number(lastInsertRowid);
        logActivity('schedule-created', s.networkId, { scheduleId: id, referenceRunId: s.referenceRunId, scope: s.scope, methods: s.methods, intervalMinutes: s.intervalMinutes, validUntil: s.validUntil, authorizedBy: s.authorizedBy, note: s.authorizationNote ?? null, gatewayMac: s.gatewayMac ?? null });
        return getSchedule(id);
      });
    },

    /**
     * Cambia estado, intervalo o próxima corrida. Se registra en la actividad salvo que sea solo el
     * avance de la próxima corrida (`quiet`).
     */
    updateSchedule(id, patch, { quiet = false } = {}) {
      const cur = getSchedule(id);
      if (!cur) return null;
      const next = { status: patch.status ?? cur.status, intervalMinutes: patch.intervalMinutes ?? cur.intervalMinutes, nextRunAt: patch.nextRunAt === undefined ? cur.nextRunAt : patch.nextRunAt };
      return tx(() => {
        db.prepare('UPDATE monitor_schedules SET status = ?, interval_minutes = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(next.status, next.intervalMinutes, next.nextRunAt, ts(), id);
        if (!quiet) logActivity('schedule-updated', cur.networkId, { scheduleId: id, ...(patch.status ? { status: patch.status } : {}), ...(patch.intervalMinutes ? { intervalMinutes: patch.intervalMinutes } : {}), ...(patch.reason ? { reason: patch.reason } : {}) });
        return getSchedule(id);
      });
    },

    deleteSchedule(id) {
      const cur = getSchedule(id);
      if (!cur) return false;
      tx(() => {
        db.prepare('DELETE FROM monitor_schedules WHERE id = ?').run(id);
        logActivity('schedule-deleted', cur.networkId, { scheduleId: id });
      });
      return true;
    },

    /** Corrida programada omitida (otra red, batería, error al verificar): queda en la actividad. */
    logRunSkipped(networkId, detail) {
      logActivity('run-skipped', networkId, detail);
    },

    /** Últimas omisiones de una programación. */
    listSkips(scheduleId, { limit = 10 } = {}) {
      return db
        .prepare(`SELECT at, detail_json FROM activity_log WHERE action = 'run-skipped' AND json_extract(detail_json, '$.scheduleId') = ? ORDER BY id DESC LIMIT ?`)
        .all(scheduleId, limit)
        .map((r) => ({ at: r.at, ...JSON.parse(r.detail_json) }));
    },

    listActivity(networkId, { limit = 100 } = {}) {
      return db
        .prepare('SELECT id, at, network_id, action, detail_json FROM activity_log WHERE network_id = ? ORDER BY id DESC LIMIT ?')
        .all(networkId, limit)
        .map((r) => ({ id: r.id, at: r.at, networkId: r.network_id, action: r.action, detail: JSON.parse(r.detail_json) }));
    },
  };
}

function toSchedule(r) {
  return {
    id: r.id,
    networkId: r.network_id,
    referenceRunId: r.reference_run_id,
    scope: JSON.parse(r.scope_json),
    methods: JSON.parse(r.methods_json),
    intervalMinutes: r.interval_minutes,
    validUntil: r.valid_until,
    authorizedBy: r.authorized_by,
    authorizationNote: r.authorization_note,
    gatewayMac: r.gateway_mac,
    status: r.status,
    nextRunAt: r.next_run_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Clave de orden para IPv4 ("010.000.000.005"); las IPv6 van al final en orden de texto. */
function ipKey(ip) {
  if (!ip) return '~';
  return /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip.split('.').map((o) => o.padStart(3, '0')).join('.') : `z${ip}`;
}
