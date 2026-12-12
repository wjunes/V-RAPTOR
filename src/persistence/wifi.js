/**
 * Repositorio Wi-Fi (fase 14, migración v7): escaneos y lo visto en cada uno, SSID propios de
 * cada red y BSSID aprobados. Lo visto en un escaneo (wifi_bss) es inmutable; un escaneo se
 * puede borrar entero. Las acciones relevantes se anotan en activity_log.
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';

const toScan = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    location: r.location,
    source: r.source,
    fresh: r.fresh === 1,
    status: r.status,
    message: r.message,
    interfaces: JSON.parse(r.interfaces_json),
    errors: JSON.parse(r.errors_json),
    bssCount: r.bss_count,
    startedAt: r.started_at,
    durationMs: r.duration_ms,
  };

const toBss = (r) => ({
  interface: r.interface,
  ssid: r.ssid,
  hidden: r.hidden === 1,
  bssid: r.bssid,
  rssiDbm: r.rssi_dbm,
  signalPercent: r.signal_percent,
  frequencyMHz: r.frequency_mhz,
  band: r.band,
  channel: r.channel,
  widthMHz: r.width_mhz,
  centerChannel: r.center_channel,
  security: r.security_protocol === null && r.security_auth === null && r.ciphers_json === null ? null : { protocol: r.security_protocol, auth: r.security_auth, ciphers: r.ciphers_json === null ? null : JSON.parse(r.ciphers_json) },
  standard: r.standard,
  stations: r.stations,
  utilizationPercent: r.utilization_percent,
  connected: r.connected === 1,
});

const toSsid = (r) => ({ id: r.id, networkId: r.network_id, ssid: r.ssid, guest: r.guest === 1, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at });
const toApproval = (r) => ({ id: r.id, networkId: r.network_id, bssid: r.bssid, ssid: r.ssid, approvedAt: r.approved_at, note: r.note });

const intOrNull = (v) => (Number.isInteger(v) ? v : null);
const numOrNull = (v) => (Number.isFinite(v) ? v : null);

export function createWifiRepository(db, { now = () => new Date() } = {}) {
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
  const requireNetwork = (id) => {
    if (!db.prepare('SELECT 1 FROM networks WHERE id = ?').get(id)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${id}` });
  };
  const getScanRow = (id) => db.prepare('SELECT * FROM wifi_scans WHERE id = ?').get(id);
  const requireScan = (id) => {
    const r = getScanRow(id);
    if (!r) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El escaneo indicado no existe.', detail: `scan ${id}` });
    return r;
  };
  const listBss = (scanId) => db.prepare('SELECT * FROM wifi_bss WHERE scan_id = ? ORDER BY band, channel, rssi_dbm DESC, signal_percent DESC, id').all(scanId).map(toBss);
  const insertBss = db.prepare(
    `INSERT INTO wifi_bss (scan_id, interface, ssid, hidden, bssid, rssi_dbm, signal_percent, frequency_mhz, band, channel, width_mhz, center_channel,
       security_protocol, security_auth, ciphers_json, standard, stations, utilization_percent, connected)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  return {
    /**
     * Guarda un escaneo y lo visto en él, en una transacción.
     * @param {{ networkId?: number|null, location?: string|null, status: string, startedAt: string, durationMs?: number|null,
     *           result?: { source, fresh, interfaces, bss, message, errors }|null, message?: string|null }} scan
     */
    saveScan({ networkId = null, location = null, status, startedAt, durationMs = null, result = null, message = null }) {
      if (networkId !== null) requireNetwork(networkId);
      const bss = status === 'completed' ? (result?.bss ?? []) : [];
      return tx(() => {
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO wifi_scans (network_id, location, source, fresh, status, message, interfaces_json, errors_json, bss_count, started_at, duration_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(networkId, location, result?.source ?? null, result?.fresh ? 1 : 0, status, message ?? result?.message ?? null, JSON.stringify(result?.interfaces ?? []), JSON.stringify(result?.errors ?? []), bss.length, startedAt, durationMs === null ? null : Math.round(durationMs));
        const id = Number(lastInsertRowid);
        for (const b of bss) {
          insertBss.run(
            id,
            b.interface ?? null,
            b.ssid ?? null,
            b.hidden ? 1 : 0,
            b.bssid ?? null,
            intOrNull(b.rssiDbm),
            intOrNull(b.signalPercent),
            intOrNull(b.frequencyMHz),
            b.band ?? null,
            intOrNull(b.channel),
            intOrNull(b.widthMHz),
            intOrNull(b.centerChannel),
            b.security?.protocol ?? null,
            b.security?.auth ?? null,
            Array.isArray(b.security?.ciphers) ? JSON.stringify(b.security.ciphers) : null,
            b.standard ?? null,
            intOrNull(b.stations),
            numOrNull(b.utilizationPercent),
            b.connected ? 1 : 0,
          );
        }
        logActivity('wifi-scan-finished', networkId, { scanId: id, status, source: result?.source ?? null, fresh: Boolean(result?.fresh), bss: bss.length, location: location !== null });
        return { ...toScan(getScanRow(id)), bss: listBss(id) };
      });
    },

    getScan(id) {
      return { ...toScan(requireScan(id)), bss: listBss(id) };
    },

    /** Escaneos más recientes primero, sin lo visto. networkId: undefined = todos; null = sin red. */
    listScans({ networkId, limit = 50 } = {}) {
      if (networkId === undefined) return db.prepare('SELECT * FROM wifi_scans ORDER BY started_at DESC, id DESC LIMIT ?').all(limit).map(toScan);
      if (networkId === null) return db.prepare('SELECT * FROM wifi_scans WHERE network_id IS NULL ORDER BY started_at DESC, id DESC LIMIT ?').all(limit).map(toScan);
      return db.prepare('SELECT * FROM wifi_scans WHERE network_id = ? ORDER BY started_at DESC, id DESC LIMIT ?').all(networkId, limit).map(toScan);
    },

    /** Último escaneo completo de cada punto de medición de una red, con lo visto (para el análisis y el informe). */
    latestScansByLocation(networkId) {
      requireNetwork(networkId);
      const rows = db
        .prepare(
          `SELECT s.* FROM wifi_scans s
           WHERE s.network_id = ? AND s.status = 'completed'
             AND s.id = (SELECT s2.id FROM wifi_scans s2 WHERE s2.network_id = s.network_id AND s2.status = 'completed'
                         AND s2.location IS s.location ORDER BY s2.started_at DESC, s2.id DESC LIMIT 1)
           ORDER BY s.location IS NULL, s.location COLLATE NOCASE`,
        )
        .all(networkId);
      return rows.map((r) => ({ ...toScan(r), bss: listBss(r.id) }));
    },

    /** BSSID vistos con un SSID en escaneos completos de la red, con la fecha del primero. */
    bssidHistory(networkId) {
      requireNetwork(networkId);
      return db
        .prepare(
          `SELECT b.bssid, b.ssid, MIN(s.started_at) AS first_seen_at, MAX(s.started_at) AS last_seen_at, COUNT(DISTINCT s.id) AS scans
           FROM wifi_bss b JOIN wifi_scans s ON s.id = b.scan_id
           WHERE s.network_id = ? AND s.status = 'completed' AND b.bssid IS NOT NULL AND b.ssid IS NOT NULL
           GROUP BY b.bssid, b.ssid ORDER BY first_seen_at`,
        )
        .all(networkId)
        .map((r) => ({ bssid: r.bssid, ssid: r.ssid, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at, scans: r.scans }));
    },

    /** Puntos de medición usados en una red (para sugerirlos al escanear). */
    listLocations(networkId) {
      requireNetwork(networkId);
      return db.prepare('SELECT DISTINCT location FROM wifi_scans WHERE network_id = ? AND location IS NOT NULL ORDER BY location COLLATE NOCASE').all(networkId).map((r) => r.location);
    },

    /** Nombre de la red (para las exportaciones); null si no existe. */
    networkName(id) {
      return db.prepare('SELECT name FROM networks WHERE id = ?').get(id)?.name ?? null;
    },

    /** Exportación de un escaneo o de la cobertura, sin SSID ni BSSID en el detalle. */
    logExport(networkId, detail) {
      logActivity('export', networkId, detail);
    },

    deleteScan(id) {
      const r = requireScan(id);
      return tx(() => {
        db.prepare('DELETE FROM wifi_scans WHERE id = ?').run(id);
        logActivity('wifi-scan-deleted', r.network_id, { scanId: id, bss: r.bss_count });
        return { deleted: true };
      });
    },

    /* ---------- SSID propios ---------- */

    listSsids(networkId) {
      requireNetwork(networkId);
      return db.prepare('SELECT * FROM network_ssids WHERE network_id = ? ORDER BY ssid').all(networkId).map(toSsid);
    },

    addSsid({ networkId, ssid, guest = false, note = null }) {
      requireNetwork(networkId);
      return tx(() => {
        try {
          const t = ts();
          const { lastInsertRowid } = db.prepare('INSERT INTO network_ssids (network_id, ssid, guest, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(networkId, ssid, guest ? 1 : 0, note, t, t);
          logActivity('ssid-added', networkId, { ssidId: Number(lastInsertRowid), guest });
          return toSsid(db.prepare('SELECT * FROM network_ssids WHERE id = ?').get(lastInsertRowid));
        } catch (err) {
          if (/UNIQUE/.test(String(err?.message))) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Ese SSID ya está marcado como propio en esta red.', detail: 'ssid duplicado' });
          throw err;
        }
      });
    },

    updateSsid(id, { guest, note }) {
      const r = db.prepare('SELECT * FROM network_ssids WHERE id = ?').get(id);
      if (!r) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El SSID indicado no existe.', detail: `ssid ${id}` });
      return tx(() => {
        db.prepare('UPDATE network_ssids SET guest = ?, note = ?, updated_at = ? WHERE id = ?').run(guest === undefined ? r.guest : guest ? 1 : 0, note === undefined ? r.note : note, ts(), id);
        logActivity('ssid-updated', r.network_id, { ssidId: id, fields: [guest !== undefined && 'guest', note !== undefined && 'note'].filter(Boolean) });
        return toSsid(db.prepare('SELECT * FROM network_ssids WHERE id = ?').get(id));
      });
    },

    removeSsid(id) {
      const r = db.prepare('SELECT * FROM network_ssids WHERE id = ?').get(id);
      if (!r) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El SSID indicado no existe.', detail: `ssid ${id}` });
      return tx(() => {
        db.prepare('DELETE FROM network_ssids WHERE id = ?').run(id);
        logActivity('ssid-removed', r.network_id, { ssidId: id });
        return { removed: true };
      });
    },

    /* ---------- BSSID aprobados ---------- */

    listApprovals(networkId) {
      requireNetwork(networkId);
      return db.prepare('SELECT * FROM wifi_bssid_approvals WHERE network_id = ? ORDER BY bssid').all(networkId).map(toApproval);
    },

    approveBssid({ networkId, bssid, ssid = null, note = null }) {
      requireNetwork(networkId);
      return tx(() => {
        db.prepare('INSERT INTO wifi_bssid_approvals (network_id, bssid, ssid, approved_at, note) VALUES (?, ?, ?, ?, ?) ON CONFLICT (network_id, bssid) DO UPDATE SET ssid = excluded.ssid, note = excluded.note').run(networkId, bssid, ssid, ts(), note);
        logActivity('bssid-approved', networkId, { hasNote: note !== null });
        return toApproval(db.prepare('SELECT * FROM wifi_bssid_approvals WHERE network_id = ? AND bssid = ?').get(networkId, bssid));
      });
    },

    removeApproval(id) {
      const r = db.prepare('SELECT * FROM wifi_bssid_approvals WHERE id = ?').get(id);
      if (!r) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La aprobación indicada no existe.', detail: `approval ${id}` });
      return tx(() => {
        db.prepare('DELETE FROM wifi_bssid_approvals WHERE id = ?').run(id);
        logActivity('bssid-removed', r.network_id, { approvalId: id });
        return { removed: true };
      });
    },
  };
}
