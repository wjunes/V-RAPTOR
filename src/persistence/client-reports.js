/**
 * Informes para el cliente (fase 14, migración v7, tabla client_reports):
 * - un borrador por red (secciones, período, pruebas elegidas y conclusiones), que se sobrescribe;
 * - el registro de los informes generados (opciones, formato y SHA-256 del archivo), inmutable.
 * No se guarda una copia del archivo. Generar un informe se anota en activity_log sin su contenido.
 */
import { ErrorCode, VRaptorError } from '../core/errors.js';

const toReport = (r) =>
  r && {
    id: r.id,
    networkId: r.network_id,
    kind: r.kind,
    options: JSON.parse(r.options_json),
    conclusions: r.conclusions,
    format: r.format,
    sha256: r.sha256,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

export function createClientReportRepository(db, { now = () => new Date() } = {}) {
  const ts = () => now().toISOString();
  const requireNetwork = (id) => {
    if (!db.prepare('SELECT 1 FROM networks WHERE id = ?').get(id)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${id}` });
  };

  return {
    /** Borrador de la red, o null si nunca se guardó. */
    getDraft(networkId) {
      requireNetwork(networkId);
      return toReport(db.prepare("SELECT * FROM client_reports WHERE network_id = ? AND kind = 'draft'").get(networkId)) ?? null;
    },

    saveDraft(networkId, { options, conclusions = null }) {
      requireNetwork(networkId);
      const t = ts();
      db.prepare(
        `INSERT INTO client_reports (network_id, kind, options_json, conclusions, format, sha256, created_at, updated_at)
         VALUES (?, 'draft', ?, ?, NULL, NULL, ?, ?)
         ON CONFLICT (network_id) WHERE kind = 'draft' DO UPDATE SET options_json = excluded.options_json, conclusions = excluded.conclusions, updated_at = excluded.updated_at`,
      ).run(networkId, JSON.stringify(options), conclusions, t, t);
      return this.getDraft(networkId);
    },

    /** Registra un informe generado (sin el archivo) y lo anota en la actividad. */
    recordGenerated(networkId, { options, conclusions = null, format, sha256 }) {
      requireNetwork(networkId);
      db.exec('BEGIN IMMEDIATE;');
      try {
        const t = ts();
        const { lastInsertRowid } = db
          .prepare("INSERT INTO client_reports (network_id, kind, options_json, conclusions, format, sha256, created_at, updated_at) VALUES (?, 'generated', ?, ?, ?, ?, ?, ?)")
          .run(networkId, JSON.stringify(options), conclusions, format, sha256, t, t);
        db.prepare('INSERT INTO activity_log (at, network_id, action, detail_json) VALUES (?, ?, ?, ?)').run(t, networkId, 'report-generated', JSON.stringify({ reportId: Number(lastInsertRowid), format, anonymized: Boolean(options.anonymize), sections: Object.keys(options.sections ?? {}).filter((k) => options.sections[k]) }));
        db.exec('COMMIT;');
        return toReport(db.prepare('SELECT * FROM client_reports WHERE id = ?').get(lastInsertRowid));
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    },

    /** Informes generados de la red, del más reciente al más antiguo (sin las conclusiones). */
    listGenerated(networkId, { limit = 50 } = {}) {
      requireNetwork(networkId);
      return db
        .prepare("SELECT * FROM client_reports WHERE network_id = ? AND kind = 'generated' ORDER BY created_at DESC, id DESC LIMIT ?")
        .all(networkId, limit)
        .map((r) => {
          const x = toReport(r);
          delete x.conclusions;
          return x;
        });
    },
  };
}
