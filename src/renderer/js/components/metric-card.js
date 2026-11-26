/**
 * Tarjeta de métrica con etiqueta de origen obligatoria.
 *
 * Origen (regla de la especificación §1.3):
 *   os       → dato reportado por el sistema operativo
 *   measured → medido por V-RAPTOR
 *   user     → declarado por el usuario
 *
 * Estado 'unavailable': la tarjeta no muestra ningún valor, solo el motivo.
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

/**
 * @param {object} o
 * @param {string} o.label
 * @param {'os'|'measured'|'user'} o.source
 * @param {'ready'|'unavailable'} [o.state]
 * @param {string|null} [o.value]   valor ya formateado
 * @param {string} [o.unit]
 * @param {boolean} [o.textValue]   valor textual (IP, nombre de interfaz) en lugar de número
 * @param {Node|string} [o.note]
 * @param {string} [o.reason]       motivo si no está disponible
 */
export function metricCard({ label, source, state = 'ready', value = null, unit, textValue = false, note, reason }) {
  const unavailable = state === 'unavailable' || value === null;
  const body = unavailable
    ? el('div', { class: 'card-value' }, reason ?? 'No disponible')
    : el('div', { class: `card-value${textValue ? ' is-text' : ''}` }, el('span', { text: value }), unit ? el('span', { class: 'card-unit', text: unit }) : null);

  return el(
    'article',
    { class: 'card', dataset: { state: unavailable ? 'unavailable' : 'ready' }, 'aria-label': label },
    el('div', { class: 'card-head' }, el('h3', { class: 'card-label', text: label }), sourceBadge(source)),
    body,
    note ? el('p', { class: 'card-note' }, note) : null,
  );
}
