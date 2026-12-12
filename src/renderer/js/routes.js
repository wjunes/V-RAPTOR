/**
 * Mapa de secciones.
 * Sin DOM: se puede importar en Node para pruebas.
 */
export const DEFAULT_ROUTE = 'panel';

export const ROUTES = Object.freeze([
  { path: 'panel', label: 'Panel', icon: 'dashboard', load: () => import('./views/dashboard.js') },
  { path: 'internet', label: 'Internet', icon: 'globe', load: () => import('./views/internet.js') },
  { path: 'lan', label: 'Red local', icon: 'lan', load: () => import('./views/lan.js') },
  { path: 'diagnostico', label: 'Diagnóstico', icon: 'activity', load: () => import('./views/diagnostics.js') },
  { path: 'adaptadores', label: 'Adaptadores', icon: 'adapter', load: () => import('./views/adapters.js') },
  { path: 'wifi', label: 'Wi-Fi', icon: 'wifi', load: () => import('./views/wifi.js') },
  { path: 'topologia', label: 'Topología', icon: 'topology', load: () => import('./views/topology.js') },
  { path: 'historial', label: 'Historial', icon: 'history', load: () => import('./views/history.js') },
  { path: 'configuracion', label: 'Configuración', icon: 'settings', load: () => import('./views/settings.js') },
  { path: 'acerca', label: 'Acerca de', icon: 'info', load: () => import('./views/about.js') },
]);

/** '#/internet' → 'internet'. Cualquier otra forma → null. */
export function parseHash(hash) {
  const m = /^#\/([a-z0-9-]+)\/?$/.exec(String(hash ?? ''));
  return m ? m[1] : null;
}

export function findRoute(path) {
  return ROUTES.find((r) => r.path === path) ?? null;
}

export function loadView(route) {
  return route.load();
}
