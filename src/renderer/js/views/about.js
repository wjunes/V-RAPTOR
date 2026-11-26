/**
 * Acerca de: entorno de ejecución real y licencia.
 */
import { api } from '../api.js';
import { el } from '../dom.js';

const LABELS = [
  ['version', 'Versión de V-RAPTOR'],
  ['electron', 'Electron'],
  ['chrome', 'Chromium'],
  ['node', 'Node.js'],
  ['platform', 'Plataforma'],
  ['arch', 'Arquitectura'],
  ['osRelease', 'Versión del SO'],
];

export async function render() {
  const info = await api.app.getInfo();
  return el(
    'div',
    { class: 'page' },
    el(
      'header',
      { class: 'page-header about-header' },
      el('img', { class: 'about-logo', src: 'img/V-RAPTOR.png', alt: 'Logotipo de V-RAPTOR', width: '160', height: '160' }),
      el('div', {}, el('h1', { tabindex: '-1', text: 'Acerca de' }), el('p', { text: 'V-RAPTOR · Medición y diagnóstico de redes e Internet.' })),
    ),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'env-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'env-title', text: 'Entorno de ejecución' }), el('p', { text: 'Datos del runtime y del sistema operativo (no son mediciones).' })),
      el('dl', { class: 'kv', id: 'env-info' }, LABELS.map(([key, label]) => [el('dt', { text: label }), el('dd', { text: info[key] ?? 'No disponible' })])),
    ),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'license-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'license-title', text: 'Licencia' })),
      el('p', { text: 'V-RAPTOR se distribuye bajo la licencia MIT. Incluye Electron (MIT), Chromium (BSD), Chart.js (MIT) y ws (MIT), cada uno bajo su propia licencia. Las pruebas de Internet usan la plataforma M-Lab, sujeta a sus propias condiciones de uso.' }),
    ),
  );
}
