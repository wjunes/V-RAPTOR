/**
 * Vista para módulos aún no implementados. No muestra datos: solo el alcance previsto.
 */
import { el } from '../dom.js';
import { infoAlert } from '../components/states.js';

export function render({ route }) {
  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: route.label }), el('p', { text: route.summary })),
    infoAlert(
      'Módulo no implementado todavía',
      el('p', { text: `Este módulo se incorpora en la Fase ${route.phase} del plan de desarrollo. Hasta entonces no se muestra ningún dato.` }),
    ),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'scope-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'scope-title', text: 'Alcance previsto' })),
      el('ul', { class: 'scope-list' }, route.scope.map((s) => el('li', { text: s }))),
    ),
  );
}
