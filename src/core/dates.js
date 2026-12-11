/**
 * Fechas para textos y nombres de archivo: el día según la zona horaria del equipo.
 * `toISOString().slice(0, 10)` da el día en UTC: en Uruguay (UTC−3), lo hecho después de las
 * 21:00 aparecía con la fecha del día siguiente (fase 12, bloque 10).
 */
const pad = (n) => String(n).padStart(2, '0');

/** "AAAA-MM-DD" local de una fecha o de un texto ISO; null si no es una fecha válida. */
export function localDay(value) {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
