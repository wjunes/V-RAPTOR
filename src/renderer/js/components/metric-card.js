/**
 * Tarjeta de métrica con etiqueta de origen obligatoria.
 *
 * Origen (regla de la especificación §1.3):
 *   os       → dato reportado por el sistema operativo
 *   measured → medido por V-RAPTOR
 *   user     → declarado por el usuario
 *
 * Estados: 'ready' (con valor), 'loading' (consultando), 'unavailable' (sin valor, con motivo).
 * Nunca se muestra un valor de relleno.
 */
import { el } from '../dom.js';

export const SOURCES = Object.freeze({
  os: { label: 'SO', title: 'Dato reportado por el sistema operativo' },
  measured: { label: 'Medido', title: 'Medido por V-RAPTOR' },
  user: { label: 'Usuario', title: 'Declarado por el usuario' },
});

export function sourceBadge(source) {
  const s = SOURCES[source];
  if (!s) throw new TypeError(`Origen desconocido: ${source}`);
  return el('span', { class: `badge badge-${source}`, title: s.title, 'aria-label': `Origen: ${s.title}` }, s.label);
}

const TONE_CLASS = { ok: 'badge-ok', warn: 'badge-warn', danger: 'badge-danger', neutral: 'badge-os' };

/** Insignia de estado con tono (ok | warn | danger | neutral). */
export function toneBadge(text, tone = 'neutral') {
  return el('span', { class: `badge ${TONE_CLASS[tone] ?? TONE_CLASS.neutral}` }, text);
}

/**
 * @param {object} o
 * @param {string} o.label
 * @param {'os'|'measured'|'user'} o.source
 * @param {'ready'|'loading'|'unavailable'} [o.state]
 * @param {string|null} [o.value]   valor ya formateado
 * @param {string} [o.unit]
 * @param {boolean} [o.textValue]   valor textual (IP, nombre) en lugar de número
 * @param {'ok'|'warn'|'danger'} [o.tone]  color semántico del valor
 * @param {Node|string} [o.note]
 * @param {string} [o.reason]       motivo si no está disponible
 */
export function metricCard({ label, source, state = 'ready', value = null, unit, textValue = false, tone, note, reason }) {
  let effective = state;
  if (state === 'ready' && (value === null || value === undefined || value === '')) effective = 'unavailable';

  let body;
  if (effective === 'loading') {
    body = el('div', { class: 'card-value card-loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Consultando…');
  } else if (effective === 'unavailable') {
    body = el('div', { class: 'card-value' }, reason ?? 'No disponible');
  } else {
    body = el(
      'div',
      { class: `card-value${textValue ? ' is-text' : ''}`, dataset: tone ? { tone } : undefined },
      el('span', { text: value }),
      unit ? el('span', { class: 'card-unit', text: unit }) : null,
    );
  }

  return el(
    'article',
    { class: 'card', dataset: { state: effective }, 'aria-label': label, 'aria-busy': effective === 'loading' ? 'true' : null },
    el('div', { class: 'card-head' }, el('h3', { class: 'card-label', text: label }), sourceBadge(source)),
    body,
    note && effective !== 'loading' ? el('p', { class: 'card-note' }, note) : null,
  );
}
