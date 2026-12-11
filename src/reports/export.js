/**
 * Generación de informes (funciones puras): CSV, JSON y HTML para PDF.
 */
import { COLUMNS, KIND_TITLE, LIMITATIONS, observationsOf } from './definitions.js';
import { localDay } from '../core/dates.js';

/* ---------- CSV ---------- */

/**
 * Variantes:
 *  - 'csv'    → RFC 4180: separador ",", punto decimal, fechas ISO 8601 UTC.
 *  - 'csv-es' → para Excel en español: separador ";", coma decimal, fecha local "dd/mm/aaaa hh:mm:ss".
 * Ambas en UTF-8 con BOM (Excel lo necesita para leer los acentos).
 */
export function toCsv(kind, records, { variant = 'csv', timeZone } = {}) {
  return csvFromColumns(COLUMNS[kind], records, { variant, timeZone });
}

/**
 * CSV a partir de columnas [encabezado, (registro) => valor, tipo ('num'|'date'|'text')].
 * Mismas variantes y protecciones que toCsv (también lo usan las exportaciones de topología).
 */
export function csvFromColumns(cols, records, { variant = 'csv', timeZone } = {}) {
  const sep = variant === 'csv-es' ? ';' : ',';
  const dateFmt =
    variant === 'csv-es'
      ? new Intl.DateTimeFormat('es', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      : null;

  const cell = (value, type) => {
    if (value === null || value === undefined || value === '') return '';
    let text;
    if (type === 'num') {
      if (!Number.isFinite(value)) return '';
      const fixed = String(Math.round(value * 1000) / 1000);
      text = variant === 'csv-es' ? fixed.replace('.', ',') : fixed;
    } else if (type === 'date') {
      text = dateFmt ? dateFmt.format(new Date(value)).replace(',', '') : String(value);
    } else {
      text = String(value);
      // Evita la inyección de fórmulas al abrir el CSV en una planilla.
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    }
    return /["\r\n]/.test(text) || text.includes(sep) ? `"${text.replace(/"/g, '""')}"` : text;
  };

  const lines = [cols.map(([h]) => cell(h, 'text')).join(sep)];
  for (const r of records) lines.push(cols.map(([, get, type]) => cell(get(r), type)).join(sep));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/* ---------- JSON ---------- */

/**
 * @param {object} meta  { appVersion, exportedAt, filter, timeZone }
 */
export function toJson(kind, records, meta) {
  return `${JSON.stringify(
    {
      generator: { name: 'V-RAPTOR', version: meta.appVersion },
      exportedAt: meta.exportedAt,
      timeZone: meta.timeZone ?? null,
      kind,
      title: KIND_TITLE[kind],
      filter: meta.filter ?? null,
      count: records.length,
      units: { throughput: 'Mbps (10^6 bit/s)', time: 'ms', dates: 'ISO 8601 UTC' },
      limitations: LIMITATIONS[kind],
      records: records.map((r) => ({ ...r, observations: observationsOf(kind, r) })),
    },
    null,
    2,
  )}\n`;
}

/* ---------- HTML (PDF) ---------- */

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Página HTML autocontenida para imprimir a PDF. Sin JavaScript ni recursos externos:
 * todo el texto va escapado y el logo, si se incluye, como data URI.
 * @param {object} meta  { appVersion, exportedAt, filter, timeZone, logoDataUri? }
 */
export function renderReportHtml(kind, records, meta) {
  const cols = COLUMNS[kind];
  const nf = new Intl.NumberFormat('es', { maximumFractionDigits: 2 });
  const df = new Intl.DateTimeFormat('es', { timeZone: meta.timeZone, dateStyle: 'short', timeStyle: 'medium' });
  const fmt = (v, type) => {
    if (v === null || v === undefined || v === '') return '—';
    if (type === 'num') return Number.isFinite(v) ? nf.format(v) : '—';
    if (type === 'date') return df.format(new Date(v));
    return String(v);
  };
  const range = meta.filter?.from || meta.filter?.to ? `${meta.filter.from ? df.format(new Date(meta.filter.from)) : 'el inicio'} – ${meta.filter.to ? df.format(new Date(meta.filter.to)) : 'hoy'}` : 'Todo el historial';
  const withObs = records.map((r) => [r, observationsOf(kind, r)]).filter(([, o]) => o.length);

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${escapeHtml(KIND_TITLE[kind])} · V-RAPTOR</title>
<style>
  @page { size: A4 landscape; margin: 14mm 12mm 16mm; }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 9pt; color: #18202a; margin: 0; }
  header { display: flex; align-items: center; gap: 14px; border-bottom: 2px solid #1f5fbf; padding-bottom: 8px; margin-bottom: 10px; }
  header img { width: 56px; height: 56px; object-fit: contain; }
  h1 { font-size: 15pt; margin: 0; }
  h2 { font-size: 11pt; margin: 16px 0 6px; }
  .meta { color: #4f5b69; font-size: 8.5pt; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border-bottom: 1px solid #d5dbe3; padding: 3px 5px; text-align: left; vertical-align: top; }
  th { background: #eef1f5; font-weight: 600; font-size: 8pt; }
  td.num { text-align: right; white-space: nowrap; }
  tr { page-break-inside: avoid; }
  ul { margin: 4px 0; padding-left: 18px; }
  li { margin: 2px 0; }
  .empty { color: #4f5b69; font-style: italic; }
</style></head><body>
<header>
  ${meta.logoDataUri ? `<img src="${escapeHtml(meta.logoDataUri)}" alt="">` : ''}
  <div>
    <h1>${escapeHtml(KIND_TITLE[kind])}</h1>
    <div class="meta">V-RAPTOR ${escapeHtml(meta.appVersion)} · Generado: ${escapeHtml(df.format(new Date(meta.exportedAt)))} · Período: ${escapeHtml(range)}${meta.filter?.status ? ` · Estado: ${escapeHtml(meta.filter.status)}` : ''} · ${records.length} registro(s)</div>
  </div>
</header>
${
  records.length === 0
    ? '<p class="empty">No hay registros para el filtro elegido.</p>'
    : `<table><thead><tr>${cols.map(([h]) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>
${records.map((r) => `<tr>${cols.map(([, get, type]) => `<td${type === 'num' ? ' class="num"' : ''}>${escapeHtml(fmt(get(r), type))}</td>`).join('')}</tr>`).join('\n')}
</tbody></table>`
}
${
  withObs.length
    ? `<h2>Observaciones</h2>${withObs.map(([r, o]) => `<p><strong>${escapeHtml(fmt(r.startedAt, 'date'))}</strong></p><ul>${o.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`).join('\n')}`
    : ''
}
<h2>Método y limitaciones</h2>
<ul>${LIMITATIONS[kind].map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
<p class="meta">Unidades: throughput en Mbps (10^6 bit/s), tiempos en ms. Fechas en hora local${meta.timeZone ? ` (${escapeHtml(meta.timeZone)})` : ''}.</p>
</body></html>`;
}

/** Nombre de archivo sugerido: v-raptor-internet-2026-11-26.csv */
export function suggestedFileName(kind, format, now = new Date()) {
  const ext = format === 'pdf' ? 'pdf' : format === 'json' ? 'json' : 'csv';
  const day = localDay(now);
  return `v-raptor-${kind}-${day}.${ext}`;
}
