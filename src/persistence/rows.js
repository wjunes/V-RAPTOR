/**
 * Utilidades comunes de los repositorios.
 */

/** Fila de SQLite → objeto con claves camelCase y `details` interpretado desde details_json. */
export function fromRow(r) {
  if (!r) return null;
  const { details_json: details, ...rest } = r;
  const out = {};
  for (const [k, v] of Object.entries(rest)) out[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = v;
  out.details = JSON.parse(details);
  return out;
}

/** INSERT con parámetros con nombre para las columnas dadas. */
export function insertStatement(db, table, columns) {
  return db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`);
}
