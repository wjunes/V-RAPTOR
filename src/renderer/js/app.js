import { api } from './api.js';
import { el } from './dom.js';
import { errorState } from './components/states.js';
import { buildNav, startRouter } from './router.js';
import { setPlatform } from './lib/platform.js';

const nav = document.getElementById('nav-list');
const outlet = document.getElementById('main');
const globalAlert = document.getElementById('global-alert');

function showGlobalError(err) {
  const box = errorState(err, { title: 'Error inesperado' });
  box.querySelector('.alert-body').append(
    el('div', { class: 'alert-actions' }, el('button', { type: 'button', class: 'btn', text: 'Cerrar', onClick: () => (globalAlert.hidden = true) })),
  );
  globalAlert.replaceChildren(box);
  globalAlert.hidden = false;
}

window.addEventListener('unhandledrejection', (e) => showGlobalError(e.reason));
window.addEventListener('error', (e) => showGlobalError(e.error ?? { message: e.message }));

document.getElementById('skip-link').addEventListener('click', () => (outlet.querySelector('h1') ?? outlet).focus());

buildNav(nav);

// La plataforma define algunos textos ("según Windows" / "según el sistema"): se conoce antes
// de mostrar la primera sección. Si falla, se usan los textos neutros.
api.app
  .getInfo()
  .then((info) => {
    setPlatform(info.platform);
    document.getElementById('sidebar-footer').replaceChildren(`Versión ${info.version}`);
  })
  .catch(() => {
    /* el pie es informativo; el error ya se ve en "Acerca de" */
  })
  .finally(() => startRouter({ outlet, nav }));
