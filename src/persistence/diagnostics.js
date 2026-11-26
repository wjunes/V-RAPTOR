/**
 * Repositorio de diagnósticos (ping, traceroute, DNS, TCP, HTTP, guiado).
 */
import { fromRow, insertStatement } from './rows.js';
const COLUMNS = ['started_at', 'duration_ms', 'tool', 'target', 'status', 'outcome', 'summary', 'error_code', 'error_message', 'details_json'];

export function toDiagnosticRow({ tool, target, status, startedAt, durationMs, outcome = null, summary = null, error = null, details = {} }) {
  return {
    started_at: startedAt,
    duration_ms: Math.round(durationMs ?? 0),
    tool,
    target: target ?? null,
    status,
    outcome,
    summary,
    error_code: error?.code ?? null,
    error_message: error?.message ?? null,
    details_json: JSON.stringify(details),
  };
}

export function createDiagnosticsRepository(db) {
  const insert = insertStatement(db, 'diagnostics', COLUMNS);
  const recent = db.prepare('SELECT * FROM diagnostics ORDER BY started_at DESC, id DESC LIMIT ?');
  const byId = db.prepare('SELECT * FROM diagnostics WHERE id = ?');
  return {
    save(row) {
      const { lastInsertRowid } = insert.run(row);
      return fromRow(byId.get(lastInsertRowid));
    },
    recent: (limit = 15) => recent.all(limit).map(fromRow),
  };
}
