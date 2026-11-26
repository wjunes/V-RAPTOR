/**
 * Consulta y mantenimiento del historial (las tres tablas de resultados).
 *
 * Los nombres de tabla y columna salen de una lista fija (HISTORY_TABLES); los valores
 * del usuario (fechas, estado, ids) van siempre como parámetros, nunca concatenados.
 */
import { fromRow } from './rows.js';

export const HISTORY_TABLES = Object.freeze({
  internet: 'internet_tests',
  lan: 'lan_tests',
  diag: 'diagnostics',
});

export const MAX_PAGE = 500;

function where({ from, to, status }) {
  const clauses = [];
  const params = [];
  if (from) {
    clauses.push('started_at >= ?');
    params.push(from);
  }
  if (to) {
    clauses.push('started_at < ?');
    params.push(to);
  }
  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export function createHistoryRepository(db) {
  const table = (kind) => {
    const t = HISTORY_TABLES[kind];
    if (!t) throw new TypeError(`Tipo de historial desconocido: ${kind}`);
    return t;
  };

  return {
    /**
     * @param {'internet'|'lan'|'diag'} kind
     * @param {{ from?: string, to?: string, status?: string, limit?: number, offset?: number }} filter
     *        from/to: instantes ISO 8601 (UTC); to es exclusivo.
     */
    list(kind, { from, to, status, limit = 50, offset = 0 } = {}) {
      const w = where({ from, to, status });
      const total = db.prepare(`SELECT COUNT(*) AS n FROM ${table(kind)} ${w.sql}`).get(...w.params).n;
      const items = db
        .prepare(`SELECT * FROM ${table(kind)} ${w.sql} ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...w.params, Math.min(limit, MAX_PAGE), offset)
        .map(fromRow);
      return { items, total };
    },

    /** Registros por id, en el orden pedido (los inexistentes se omiten). */
    getMany(kind, ids) {
      if (ids.length === 0) return [];
      const rows = db.prepare(`SELECT * FROM ${table(kind)} WHERE id IN (${ids.map(() => '?').join(', ')})`).all(...ids);
      const byId = new Map(rows.map((r) => [r.id, fromRow(r)]));
      return ids.map((id) => byId.get(id)).filter(Boolean);
    },

    /** Todos los registros que cumplen el filtro (para exportar), del más antiguo al más reciente. */
    all(kind, { from, to, status } = {}) {
      const w = where({ from, to, status });
      return db.prepare(`SELECT * FROM ${table(kind)} ${w.sql} ORDER BY started_at ASC, id ASC`).all(...w.params).map(fromRow);
    },

    /** @returns {number} cantidad eliminada */
    deleteMany(kind, ids) {
      if (ids.length === 0) return 0;
      const r = db.prepare(`DELETE FROM ${table(kind)} WHERE id IN (${ids.map(() => '?').join(', ')})`).run(...ids);
      return Number(r.changes);
    },
  };
}
