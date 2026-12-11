/**
 * Acceso a SQLite mediante el módulo integrado node:sqlite (sin dependencias nativas).
 * Verificado en Electron 45.5.0 / Node 24.22.3 / SQLite 3.54.1 (ver docs/arquitectura.md).
 *
 * Migraciones: lista ordenada de { version, name, sql }. Cada una se aplica dentro de
 * una transacción y se registra en schema_version. Nunca se modifica una migración ya
 * publicada: los cambios de esquema se agregan como una migración nueva.
 *
 * El esquema está en migrations.js y se documenta en docs/base-de-datos.md.
 */
import { DatabaseSync } from 'node:sqlite';
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { MIGRATIONS } from './migrations.js';

export { MIGRATIONS };

/**
 * @param {string} filePath  ruta del archivo o ':memory:'
 * @param {{ migrations?: ReadonlyArray<{ version: number, name: string, sql: string }> }} [opts]
 */
export function openDatabase(filePath, { migrations = MIGRATIONS } = {}) {
  let db;
  try {
    db = new DatabaseSync(filePath);
    db.exec('PRAGMA foreign_keys = ON;');
    if (filePath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
    applyMigrations(db, migrations);
    return db;
  } catch (err) {
    try {
      db?.close();
    } catch {
      /* ya cerrada */
    }
    if (err instanceof VRaptorError) throw err;
    throw new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.code ?? err?.message, cause: err });
  }
}

export function currentSchemaVersion(db) {
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_version').get();
  return row.v;
}

function applyMigrations(db, migrations) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version    INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL,
    applied_at TEXT    NOT NULL
  ) STRICT;`);

  let previous = 0;
  for (const m of migrations) {
    if (!Number.isInteger(m.version) || m.version <= previous) {
      throw new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: `migración fuera de orden: ${m.version}` });
    }
    previous = m.version;
  }

  const current = currentSchemaVersion(db);
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) {
    throw new VRaptorError(ErrorCode.DB_UNAVAILABLE, {
      detail: `la base tiene versión ${current}, más nueva que la aplicación (${latest})`,
    });
  }

  const record = db.prepare('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)');
  for (const m of migrations) {
    if (m.version <= current) continue;
    // Reconstruir una tabla (para cambiar un CHECK) exige las claves foráneas desactivadas: si no,
    // DROP TABLE borraría en cascada las filas hijas. Es el procedimiento de
    // https://www.sqlite.org/lang_altertable.html#otheralter; antes de confirmar se verifica la
    // integridad referencial con foreign_key_check.
    if (m.rebuildsTables) db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.exec(m.sql);
        if (m.rebuildsTables) {
          const broken = db.prepare('PRAGMA foreign_key_check;').all();
          if (broken.length > 0) throw new Error(`integridad referencial: ${broken.length} fila(s) huérfana(s)`);
        }
        record.run(m.version, m.name, new Date().toISOString());
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: `migración ${m.version} falló: ${err.message}`, cause: err });
      }
    } finally {
      if (m.rebuildsTables) db.exec('PRAGMA foreign_keys = ON;');
    }
  }
}
