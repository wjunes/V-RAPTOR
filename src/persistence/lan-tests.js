/**
 * Repositorio de pruebas LAN (iperf3).
 */
import { fromRow, insertStatement } from './rows.js';
const COLUMNS = [
  'started_at',
  'duration_ms',
  'status',
  'error_code',
  'error_message',
  'role',
  'remote_host',
  'port',
  'protocol',
  'direction',
  'duration_s',
  'streams',
  'udp_target_mbps',
  'sent_mbps',
  'received_mbps',
  'retransmits',
  'jitter_ms',
  'lost_percent',
  'interface_name',
  'interface_type',
  'link_speed_mbps',
  'iperf_version',
  'details_json',
];

const round = (v, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/**
 * Convierte una prueba LAN en fila (función pura).
 * @param {object} o
 * @param {'client'|'server'} o.role
 * @param {object} o.params   parámetros de la prueba
 * @param {object|null} o.result  salida de parseResult
 * @param {object|null} o.error   { code, message }
 */
export function toLanRow({ role, params, result, error, status, startedAt, durationMs, iface, iperfVersion, notes = [] }) {
  return {
    started_at: startedAt,
    duration_ms: Math.round(durationMs ?? 0),
    status,
    error_code: error?.code ?? null,
    error_message: error?.message ?? null,
    role,
    remote_host: params.host ?? (result?.remote ? result.remote.replace(/:\d+$/, '') : null),
    port: params.port ?? null,
    protocol: result?.protocol ?? params.protocol ?? null,
    direction: params.direction ?? null,
    duration_s: params.durationS ?? result?.durationS ?? null,
    streams: params.streams ?? result?.streams ?? null,
    udp_target_mbps: params.protocol === 'udp' ? (params.udpMbps ?? null) : null,
    sent_mbps: round(result?.sentMbps),
    received_mbps: round(result?.receivedMbps),
    retransmits: result?.retransmits ?? null,
    jitter_ms: round(result?.jitterMs),
    lost_percent: round(result?.lostPercent),
    interface_name: iface?.name ?? null,
    interface_type: iface?.type ?? null,
    link_speed_mbps: round(iface?.linkMbps ?? null),
    iperf_version: iperfVersion ?? result?.version ?? null,
    details_json: JSON.stringify({
      local: result?.local ?? null,
      remote: result?.remote ?? null,
      seconds: result?.seconds ?? null,
      sentBytes: result?.sentBytes ?? null,
      receivedBytes: result?.receivedBytes ?? null,
      lostPackets: result?.lostPackets ?? null,
      packets: result?.packets ?? null,
      cpu: result?.cpu ?? null,
      intervals: result?.intervals ?? [],
      notes,
      resolvedFrom: params.hostInput && params.hostInput !== params.host ? params.hostInput : null,
    }),
  };
}

export function createLanTestsRepository(db) {
  const insert = insertStatement(db, 'lan_tests', COLUMNS);
  const recent = db.prepare('SELECT * FROM lan_tests ORDER BY started_at DESC, id DESC LIMIT ?');
  const byId = db.prepare('SELECT * FROM lan_tests WHERE id = ?');
  return {
    save(row) {
      const { lastInsertRowid } = insert.run(row);
      return fromRow(byId.get(lastInsertRowid));
    },
    recent: (limit = 10) => recent.all(limit).map(fromRow),
  };
}
