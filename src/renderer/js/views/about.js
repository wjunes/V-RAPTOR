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
      { class: 'panel', 'aria-labelledby': 'dev-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'dev-title', text: 'Desarrollado por' })),
      el('img', { class: 'about-dev-logo', src: 'img/logo.png', alt: 'WJ Software', width: '120', height: '120' }),
    ),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'license-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'license-title', text: 'Licencia' })),
      el('p', { text: 'V-RAPTOR se distribuye bajo la licencia MIT. Incluye Electron (MIT), Chromium (BSD), Chart.js (MIT) y ws (MIT), cada uno bajo su propia licencia: ver LICENSE.txt y THIRD-PARTY-NOTICES.txt en la carpeta de instalación. Las pruebas de Internet usan la plataforma M-Lab, sujeta a sus propias condiciones de uso.' }),
    ),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'privacy-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'privacy-title', text: 'Privacidad' })),
      el(
        'ul',
        { class: 'scope-list' },
        el('li', { text: 'Los resultados, la configuración y el registro técnico se guardan solo en este equipo. V-RAPTOR no tiene servidores propios ni envía datos de uso.' }),
        el('li', { text: 'La prueba de Internet usa M-Lab, que publica cada resultado como dato abierto junto con su dirección IP pública y la fecha y hora. Se pide su consentimiento antes de la primera prueba y puede retirarlo en la sección Internet.' }),
        el('li', { text: 'La comprobación de conectividad y el diagnóstico guiado contactan a 1.1.1.1 (Cloudflare), 8.8.8.8 (Google) y www.msftconnecttest.com (Microsoft), solo para comprobar la conexión.' }),
        el('li', { text: 'Las pruebas LAN y los diagnósticos se dirigen únicamente a los destinos que usted indica.' }),
      ),
      el('div', { class: 'form-actions' }, el('button', { type: 'button', class: 'btn btn-link', text: 'Política de privacidad de M-Lab', onClick: () => api.app.openExternal('https://www.measurementlab.net/privacy/') })),
    ),
  );
}
