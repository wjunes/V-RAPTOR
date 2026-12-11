/**
 * Campos de formulario de la sección Topología y segmentación (etiqueta, ayuda y error asociados).
 */
import { el } from '../dom.js';

export function field(id, label, { value = '', placeholder, hint, required, multiline, rows = 3, maxLength, inputMode, type = 'text' } = {}) {
  const control = multiline
    ? el('textarea', { id, class: 'input', rows: String(rows), placeholder, maxlength: maxLength, 'aria-describedby': `${id}-hint ${id}-error` })
    : el('input', { id, class: 'input', type, autocomplete: type === 'password' ? 'new-password' : 'off', spellcheck: type === 'password' ? 'false' : null, value, placeholder, maxlength: maxLength, inputmode: inputMode, 'aria-describedby': `${id}-hint ${id}-error`, 'aria-required': required ? 'true' : null });
  if (multiline) control.value = value;
  const error = el('span', { id: `${id}-error`, class: 'field-error' });
  const hintNode = el('span', { id: `${id}-hint`, class: 'field-hint', text: hint ?? '' });
  return { node: el('div', { class: 'field' }, el('label', { for: id, text: label }), control, hintNode, error), control, error, hint: hintNode };
}

/** Lista desplegable: options = [[valor, texto], ...]. */
export function selectField(id, label, options, { hint } = {}) {
  const control = el('select', { id, class: 'input', 'aria-describedby': `${id}-hint` }, options.map(([value, text]) => el('option', { value, text })));
  const hintNode = el('span', { id: `${id}-hint`, class: 'field-hint', text: hint ?? '' });
  return { node: el('div', { class: 'field' }, el('label', { for: id, text: label }), control, hintNode), control, hint: hintNode };
}

export function check(id, label, checked, { disabled } = {}) {
  const control = el('input', { id, type: 'checkbox', checked, disabled });
  return { node: el('label', { class: 'choice', for: id }, control, label), control };
}

/** Marca o limpia el error de un campo. */
export function setError(f, message) {
  f.error.textContent = message ?? '';
  f.control.setAttribute('aria-invalid', String(Boolean(message)));
}
