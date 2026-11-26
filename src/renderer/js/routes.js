/**
 * Mapa de secciones. Los módulos aún no implementados se declaran con `phase`
 * y se muestran como "no implementado" (nunca con datos de ejemplo).
 * Sin DOM: se puede importar en Node para pruebas.
 */
export const DEFAULT_ROUTE = 'panel';

export const ROUTES = Object.freeze([
  { path: 'panel', label: 'Panel', icon: 'dashboard', load: () => import('./views/dashboard.js') },
  {
    path: 'internet',
    label: 'Internet',
    icon: 'globe',
    phase: 5,
    summary: 'Medición de la velocidad efectiva de Internet.',
    scope: ['Download y upload en Mbps', 'Latencia y, si el motor lo permite, jitter', 'Selección e identificación del servidor de medición', 'Registro de cada prueba con fecha, duración y estado'],
  },
  {
    path: 'lan',
    label: 'Red local',
    icon: 'lan',
    phase: 6,
    summary: 'Throughput real entre dos equipos de la red local mediante iperf3.',
    scope: ['Modo cliente y modo servidor', 'Pruebas TCP, UDP e inversas', 'Requiere un segundo equipo con iperf3 o V-RAPTOR en modo servidor'],
  },
  {
    path: 'diagnostico',
    label: 'Diagnóstico',
    icon: 'activity',
    phase: 7,
    summary: 'Herramientas de diagnóstico de conectividad.',
    scope: ['Ping y traceroute', 'Resolución DNS', 'Conexión TCP y HTTP(S)', 'Diagnóstico guiado: gateway → DNS → Internet'],
  },
  {
    path: 'adaptadores',
    label: 'Adaptadores',
    icon: 'adapter',
    phase: 4,
    summary: 'Información de los adaptadores de red reportada por el sistema operativo.',
    scope: ['Interfaces Ethernet y Wi-Fi', 'IPv4, IPv6, máscara, MAC', 'Gateway y DNS', 'Velocidad de enlace reportada por el adaptador'],
  },
  {
    path: 'historial',
    label: 'Historial',
    icon: 'history',
    phase: 8,
    summary: 'Historial local de mediciones y diagnósticos.',
    scope: ['Consulta y filtros por fecha', 'Comparación de resultados', 'Eliminación de registros', 'Exportación CSV, JSON y PDF'],
  },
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
  return route.load ? route.load() : import('./views/pending.js');
}
