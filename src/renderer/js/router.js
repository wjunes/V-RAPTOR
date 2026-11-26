/**
 * Router por hash (#/seccion). Cada vista exporta `render({ route, signal })`
 * que devuelve (o resuelve) un Node. Al cambiar de sección se aborta la anterior.
 */
import { el } from './dom.js';
import { icon } from './components/icons.js';
import { errorState, loadingState } from './components/states.js';
import { DEFAULT_ROUTE, ROUTES, findRoute, loadView, parseHash } from './routes.js';

export function buildNav(list) {
  list.replaceChildren(
    ...ROUTES.map((r) =>
      el(
        'li',
        {},
        el(
          'a',
          { class: 'nav-link', href: `#/${r.path}`, title: r.label, dataset: { route: r.path } },
          icon(r.icon),
          el('span', { class: 'nav-label', text: r.label }),
          r.phase ? el('span', { class: 'nav-tag', text: 'Pendiente', 'aria-label': `(no implementado, fase ${r.phase})` }) : null,
        ),
      ),
    ),
  );
}

export function startRouter({ outlet, nav }) {
  let controller = null;
  let first = true;

  async function navigate() {
    const route = findRoute(parseHash(location.hash));
    if (!route) {
      history.replaceState(null, '', `#/${DEFAULT_ROUTE}`);
      return navigate();
    }

    controller?.abort();
    const current = new AbortController();
    controller = current;

    for (const a of nav.querySelectorAll('a[data-route]')) {
      if (a.dataset.route === route.path) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    document.title = `${route.label} · V-RAPTOR`;
    outlet.replaceChildren(loadingState());
    outlet.dataset.route = route.path;

    try {
      const view = await loadView(route);
      const node = await view.render({ route, signal: current.signal });
      if (current.signal.aborted) return;
      outlet.replaceChildren(node);
    } catch (err) {
      if (current.signal.aborted) return;
      outlet.replaceChildren(el('div', { class: 'page' }, el('h1', { tabindex: '-1', text: route.label }), errorState(err, { onRetry: navigate })));
    }

    // Accesibilidad: tras navegar, el foco va al título de la sección (no en la carga inicial).
    if (!first) outlet.querySelector('h1')?.focus();
    first = false;
    outlet.scrollTop = 0;
  }

  window.addEventListener('hashchange', navigate);
  return navigate();
}
