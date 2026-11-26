/**
 * Repositorio de pruebas de Internet.
 * Guarda cada prueba (completa, parcial, fallida, cancelada o vencida) con su estado y errores.
 */
const COLUMNS = [
  'started_at',
  'duration_ms',
  'status',
  'error_code',
  'error_message',
  'provider',
  'server_machine',
  'server_site',
  'server_city',
  'server_country',
  'download_mbps',
  'upload_mbps',
  'latency_ms',
  'jitter_ms',
  'latency_samples',
  'min_rtt_ms',
  'download_retrans_pct',
  'packet_loss_pct',
  'interface_name',
  'interface_type',
  'details_json',
];

const round = (v, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/** Convierte el resultado de la prueba (o su error) en una fila. Función pura. */
export function toRow({ result, error, status, startedAt, durationMs, provider, iface, server: knownServer = null }) {
  const srv = result?.server ?? knownServer;
  const details = result
    ? {
        server: result.server,
        latency: result.latency && { method: result.latency.method, samples: result.latency.samples, failures: result.latency.failures, port: result.latency.port },
        download: result.download && { ...result.download, samples: result.download.samples?.map((s) => [s.t, round(s.mbps)]) },
        upload: result.upload && { ...result.upload, samples: result.upload.samples?.map((s) => [s.t, round(s.mbps)]) },
        errors: result.errors,
        warnings: result.warnings,
      }
    : { server: srv, warnings: [] };
  return {
    started_at: result?.startedAt ?? startedAt,
    duration_ms: Math.round(result?.durationMs ?? durationMs ?? 0),
    status: result?.status ?? status,
    error_code: error?.code ?? null,
    error_message: error?.message ?? null,
    provider: result?.provider ?? provider,
    server_machine: srv?.machine ?? null,
    server_site: srv?.site ?? null,
    server_city: srv?.city ?? null,
    server_country: srv?.country ?? null,
    download_mbps: round(result?.download?.mbps),
    upload_mbps: round(result?.upload?.mbps),
    latency_ms: round(result?.latency?.medianMs),
    jitter_ms: round(result?.latency?.jitterMs),
    latency_samples: result?.latency?.count ?? null,
    min_rtt_ms: round(result?.download?.minRttMs),
    download_retrans_pct: round(result?.download?.retransPct),
    packet_loss_pct: null, // ndt7 no mide pérdida de paquetes
    interface_name: iface?.name ?? null,
    interface_type: iface?.type ?? null,
    details_json: JSON.stringify(details),
  };
}

function fromRow(r) {
  if (!r) return null;
  const { details_json: details, ...rest } = r;
  const out = {};
  for (const [k, v] of Object.entries(rest)) out[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = v;
  out.details = JSON.parse(details);
  return out;
}

export function createInternetTestsRepository(db) {
  const insert = db.prepare(`INSERT INTO internet_tests (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((c) => `:${c}`).join(', ')})`);
  const recent = db.prepare('SELECT * FROM internet_tests ORDER BY started_at DESC, id DESC LIMIT ?');
  const lastValid = db.prepare("SELECT * FROM internet_tests WHERE status IN ('completed', 'partial') ORDER BY started_at DESC, id DESC LIMIT 1");
  const countSince = db.prepare('SELECT COUNT(*) AS n FROM internet_tests WHERE started_at >= ? AND server_machine IS NOT NULL');
  const byId = db.prepare('SELECT * FROM internet_tests WHERE id = ?');

  return {
    /** @returns {object} el registro guardado */
    save(row) {
      const { lastInsertRowid } = insert.run(row);
      return fromRow(byId.get(lastInsertRowid));
    },
    recent: (limit = 10) => recent.all(limit).map(fromRow),
    lastValid: () => fromRow(lastValid.get()),
    /** Pruebas que llegaron a contactar un servidor desde `sinceIso` (para el límite diario). */
    countSince: (sinceIso) => countSince.get(sinceIso).n,
  };
}
