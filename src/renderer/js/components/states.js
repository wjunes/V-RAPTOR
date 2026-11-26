/**
 * Estados visuales comunes: carga, error, no disponible.
 */
import { el } from '../dom.js';
import { icon } from './icons.js';

export function loadingState(text = 'Cargando…') {
  return el('div', { class: 'state-loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('span', { text }));
}

/**
 * @param {{ message?: string, code?: string }} err
 * @param {{ title?: string, onRetry?: () => void }} [opts]
 */
export function errorState(err, { title = 'No se pudo completar la operación', onRetry } = {}) {
  return el(
    'div',
    { class: 'alert alert-error', role: 'alert' },
    icon('alert'),
    el(
      'div',
      { class: 'alert-body' },
      el('strong', { text: title }),
      el('p', { text: err?.message ?? 'Error desconocido.' }),
      err?.code ? el('span', { class: 'alert-code mono', text: `Código: ${err.code}` }) : null,
      onRetry ? el('div', { class: 'alert-actions' }, el('button', { type: 'button', class: 'btn', text: 'Reintentar', onClick: onRetry })) : null,
    ),
  );
}

export function infoAlert(title, ...content) {
  return el('div', { class: 'alert alert-info' }, icon('info'), el('div', { class: 'alert-body' }, el('strong', { text: title }), ...content));
}
