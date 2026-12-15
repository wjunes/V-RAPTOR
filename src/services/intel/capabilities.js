/**
 * Perfil de capacidades de un equipo leído (fase 15, bloque 15.3; especificación §5.2).
 *
 * Función pura: a partir de la lectura de una observación SNMP (o del resumen de una consulta que
 * falló) da el estado de cada capacidad, siempre con su motivo y su fuente. Se calcula al leer.
 *
 * Regla de la especificación: **«Disponible y verificada» sale solo de una lectura real.** Lo que
 * un modelo «suele tener» lo aporta el adaptador del fabricante (`capabilities()`), nunca como
 * verificado y con la fuente de esa expectativa; solo completa capacidades que la lectura deja
 * como desconocidas.
 *
 * Una tabla vacía no prueba que el equipo no tenga la función (SNMP no distingue una tabla vacía
 * de una que no existe): queda «desconocida». «No soportada» sale solo de un `noSuchObject` en un
 * escalar de la MIB (`scalarExceptions`, desde 1.6.0).
 *
 * Rutas (15.4): una tabla que no se leyó por tener más de MAX_ROUTES filas queda verificada igual,
 * porque el equipo informó cuántas rutas tiene (una lectura real con datos).
 *
 * API (15.9.3.1, A-D2): `api` y `firewall` salen de la última consulta por API del equipo:
 * verificadas con la ruta que las dio, no soportadas con 404 o una versión no contemplada, no
 * accesibles con credencial rechazada, sin permiso, TLS o sin conexión. Una capacidad que SNMP no
 * verificó y la API leyó con datos queda verificada con la fuente `api:<ruta>`.
 */
import { apiBlockState, apiData } from './api-merge.js';

export const CAPABILITIES = Object.freeze(['snmp', 'lldp', 'cdp', 'api', 'interfaces', 'vlans', 'fdb', 'arp', 'routes', 'firewall']);
export const CAPABILITY_STATES = Object.freeze(['verified', 'unverified', 'unsupported', 'disabled', 'no-credentials', 'unreachable', 'unknown']);

export const CAPABILITY_LABELS = Object.freeze({
  snmp: 'SNMP',
  lldp: 'LLDP',
  cdp: 'CDP',
  api: 'API del fabricante',
  interfaces: 'Interfaces',
  vlans: 'VLAN',
  fdb: 'Tablas MAC',
  arp: 'ARP',
  routes: 'Rutas',
  firewall: 'Zonas y políticas de firewall',
});
export const STATE_LABELS = Object.freeze({
  verified: 'Disponible y verificada',
  unverified: 'Disponible, no verificada',
  unsupported: 'No soportada',
  disabled: 'No habilitada',
  'no-credentials': 'Sin credenciales',
  unreachable: 'No accesible',
  unknown: 'Desconocida',
});

/** Tablas de cada capacidad y su MIB (para la fuente). */
const CAP_TABLES = Object.freeze({
  interfaces: [['ifTable', 'IF-MIB'], ['ifXTable', 'IF-MIB']],
  vlans: [['dot1qVlanStaticTable', 'Q-BRIDGE-MIB'], ['dot1qVlanCurrentTable', 'Q-BRIDGE-MIB'], ['dot1qPortVlanTable', 'Q-BRIDGE-MIB']],
  fdb: [['dot1qTpFdbTable', 'Q-BRIDGE-MIB'], ['dot1dTpFdbTable', 'BRIDGE-MIB']],
  arp: [['ipNetToPhysicalTable', 'IP-MIB'], ['ipNetToMediaTable', 'IP-MIB']],
  lldp: [['lldpLocPortTable', 'LLDP-MIB'], ['lldpPortConfigTable', 'LLDP-MIB'], ['lldpRemTable', 'LLDP-MIB']],
  cdp: [['cdpCacheTable', 'CISCO-CDP-MIB']],
  routes: [['inetCidrRouteTable', 'IP-FORWARD-MIB'], ['ipCidrRouteTable', 'IP-FORWARD-MIB']],
});

const cap = (id, state, reason, source = null) => ({ id, state, reason, source });

/** Estado por un error de lectura (motivo de services/snmp/client.js). */
function errorState(id, reason) {
  if (reason === 'auth') return cap(id, 'unreachable', 'el equipo no dio permiso para leerla (credencial o vista SNMP)');
  if (reason === 'timeout') return cap(id, 'unreachable', 'el equipo no respondió al leerla');
  return cap(id, 'unknown', `error al leerla (${reason ?? 'sin motivo'})`);
}

/**
 * Estado según las tablas de una capacidad: las estándar y las del adaptador que aportan el mismo
 * dato (`extra`, desde 15.5; su MIB sale del campo `mib` de la tabla).
 */
function fromTables(id, tables, extra = []) {
  const keys = [...CAP_TABLES[id], ...extra.map((k) => [k, tables?.[k]?.mib ?? k])];
  const st = keys.map(([key, mib]) => ({ key, mib, t: tables?.[key] })).filter((x) => x.t);
  if (st.length === 0) return cap(id, 'unknown', 'no se leyó en esta consulta');
  const read = st.filter((x) => x.t.status === 'ok' || x.t.status === 'truncated');
  if (read.length) {
    const source = [...new Set(read.map((x) => `snmp:${x.mib}`))].join(', ');
    return read.some((x) => x.t.status === 'truncated')
      ? cap(id, 'verified', 'leída en parte: se alcanzó el límite de valores', source)
      : cap(id, 'verified', 'leída con datos', source);
  }
  const err = st.find((x) => x.t.status === 'error');
  if (err) return { ...errorState(id, err.t.reason), source: `snmp:${err.mib}` };
  const skipped = st.find((x) => x.t.status === 'skipped' && x.t.reason !== 'not-needed');
  if (skipped) {
    if (skipped.t.reason === 'auth') return cap(id, 'unreachable', 'no se leyó: el equipo rechazó la credencial');
    if (skipped.t.reason === 'unresponsive') return cap(id, 'unreachable', 'no se leyó: el equipo dejó de responder');
    if (skipped.t.reason === 'limit') return cap(id, 'unknown', 'no se leyó: se alcanzó el límite de valores');
    return cap(id, 'unknown', `no se leyó (${skipped.t.reason})`);
  }
  return cap(id, 'unknown', 'sin datos: el equipo no tiene la tabla o está vacía', [...new Set(st.map((x) => `snmp:${x.mib}`))].join(', '));
}

/** `noSuchObject`: el equipo no implementa el objeto (`noSuchInstance` es otra cosa: existe sin valor). */
const missing = (r, name) => r.scalarExceptions?.[name] === 'noSuchObject';

function snmpState(r) {
  if (r.status === 'ok') return cap('snmp', 'verified', 'respondió por SNMP', 'snmp');
  if (r.status === 'partial') return cap('snmp', 'verified', 'respondió por SNMP; lectura parcial', 'snmp');
  if (r.status === 'failed') {
    if (r.reason === 'timeout') return cap('snmp', 'unreachable', 'no respondió: sin SNMP, inaccesible o credencial incorrecta (muchos equipos no responden en ese caso)', 'snmp');
    if (r.reason === 'auth') return cap('snmp', 'unreachable', 'rechazó la credencial', 'snmp');
    if (r.reason === 'socket') return cap('snmp', 'unreachable', 'no se pudo enviar la consulta', 'snmp');
    return cap('snmp', 'unknown', `la consulta falló (${r.reason ?? 'sin motivo'})`, 'snmp');
  }
  if (r.status === 'cancelled') return cap('snmp', 'unknown', 'la consulta se canceló');
  // Lecturas anteriores a 1.6.0 sin estado: si hay datos del sistema, respondió.
  return r.system ? cap('snmp', 'verified', 'respondió por SNMP', 'snmp') : cap('snmp', 'unknown', 'sin lectura');
}

function lldpState(r) {
  const neighbors = r.lldp?.neighbors?.length ?? 0;
  if (r.tables?.lldpRemTable?.status === 'ok' || r.tables?.lldpRemTable?.status === 'truncated') {
    return cap('lldp', 'verified', `${neighbors} vecino(s) LLDP`, 'snmp:LLDP-MIB');
  }
  const config = r.lldp?.portConfig ?? [];
  if (config.length > 0 && !config.some((p) => p.adminStatus === 'rxOnly' || p.adminStatus === 'txAndRx')) {
    return cap('lldp', 'disabled', 'ningún puerto recibe LLDP (lldpPortConfigAdminStatus)', 'snmp:LLDP-MIB');
  }
  if (r.lldp?.local) return cap('lldp', 'verified', 'LLDP activo, sin vecinos en esta lectura', 'snmp:LLDP-MIB');
  if (missing(r, 'lldpLocChassisId')) return cap('lldp', 'unsupported', 'el equipo respondió que no tiene LLDP-MIB (puede tener LLDP apagado del todo)', 'snmp:LLDP-MIB');
  return fromTables('lldp', r.tables);
}

const sourceKeys = (r, ...fields) => fields.flatMap((f) => (Array.isArray(r.sources?.[f]) ? r.sources[f].filter((k) => typeof k === 'string') : []));

function fdbState(r) {
  const s = fromTables('fdb', r.tables, sourceKeys(r, 'fdb').filter((k) => k !== 'vlanContexts'));
  if (s.state === 'verified') return s;
  // Lecturas por contexto de VLAN (15.5, Cisco): la tabla de reenvío de cada VLAN.
  const ctx = r.tables?.vlanContexts;
  if (ctx) {
    const source = 'snmp:BRIDGE-MIB (por VLAN)';
    const of = `${ctx.read ?? 0} de ${ctx.contexts ?? 0} VLAN`;
    if (ctx.status === 'ok' || ctx.status === 'truncated') return cap('fdb', 'verified', `leída por VLAN (${of})${ctx.status === 'truncated' ? '; se alcanzó el límite de valores' : ''}`, source);
    if (ctx.status === 'error' && (ctx.reason === 'auth' || ctx.reason === 'timeout')) {
      return cap('fdb', 'unreachable', ctx.reason === 'auth' ? 'la credencial no tiene permiso en los contextos de VLAN' : 'el equipo no respondió en los contextos de VLAN', source);
    }
    if (ctx.status === 'error') return cap('fdb', 'unknown', `error al leer por VLAN (${ctx.reason ?? 'sin motivo'})`, source);
  }
  if (s.state === 'unknown' && missing(r, 'dot1dBaseNumPorts') && !r.bridge) {
    return cap('fdb', 'unsupported', 'el equipo respondió que no tiene BRIDGE-MIB', 'snmp:BRIDGE-MIB');
  }
  return s;
}

/**
 * Rutas (15.4). Una tabla que no se leyó por grande igual prueba que el equipo tiene rutas: lo
 * informó al dar la cantidad (inetCidrRouteNumber o ipCidrRouteNumber).
 */
function routesState(r) {
  const big = ['inetCidrRouteTable', 'ipCidrRouteTable'].map((k) => r.tables?.[k]).find((t) => t?.status === 'skipped' && t.reason === 'too-large');
  if (big) return cap('routes', 'verified', `el equipo informa ${big.rows} rutas: supera el máximo que se lee y la tabla no se leyó`, 'snmp:IP-FORWARD-MIB');
  return fromTables('routes', r.tables);
}

const isCap = (c) => c && CAPABILITIES.includes(c.id) && CAPABILITY_STATES.includes(c.state);

/**
 * @param {object} reading `data` de una observación SNMP, o `{ status: 'failed', reason }`
 * @param {{ adapter?: object, apiCredential?: boolean, api?: object|null, apiAdapter?: object|null }} [o]
 *   adaptador usado (para sus expectativas y su API), si hay credencial de API cargada (desde 15.8) y
 *   la última consulta por API del equipo con su adaptador (15.9.3.1)
 * @returns {Array<{ id, state, reason, source }>} en el orden de CAPABILITIES
 */
export function capabilityProfile(reading, { adapter = null, apiCredential = false, api = null, apiAdapter = null } = {}) {
  const r = reading ?? {};
  const snmp = snmpState(r);
  const read = Boolean(r.system) && (r.status === 'ok' || r.status === 'partial' || r.status === undefined);
  const noReading = (id) => cap(id, 'unknown', 'sin lectura SNMP del equipo');
  const byId = {
    snmp,
    lldp: read ? lldpState(r) : noReading('lldp'),
    cdp: read ? fromTables('cdp', r.tables) : noReading('cdp'),
    interfaces: read ? fromTables('interfaces', r.tables) : noReading('interfaces'),
    vlans: read ? fromTables('vlans', r.tables, sourceKeys(r, 'vlans', 'vlanCurrent', 'portVlans')) : noReading('vlans'),
    fdb: read ? fdbState(r) : noReading('fdb'),
    arp: read ? fromTables('arp', r.tables) : noReading('arp'),
    routes: read ? routesState(r) : noReading('routes'),
    api: adapter?.api
      ? (apiCredential ? cap('api', 'unknown', 'credencial cargada, sin consulta por API todavía') : cap('api', 'no-credentials', 'el adaptador tiene API y no hay credencial cargada'))
      : cap('api', 'unknown', 'no hay adaptador con API para este equipo'),
    firewall: adapter?.api
      ? (apiCredential ? cap('firewall', 'unknown', 'sin consulta por API todavía') : cap('firewall', 'no-credentials', 'se lee solo por API y no hay credencial cargada'))
      : cap('firewall', 'unknown', 'se lee solo por API (desde 1.7.0)'),
  };

  if (api) applyApi(byId, api, apiAdapter ?? adapter);

  // Expectativas del adaptador: solo sobre lo desconocido y nunca como verificadas.
  if (read && typeof adapter?.capabilities === 'function') {
    let extra = [];
    try {
      extra = adapter.capabilities(r) ?? [];
    } catch {
      extra = [];
    }
    for (const c of Array.isArray(extra) ? extra : []) {
      if (!isCap(c) || c.state === 'verified' || byId[c.id].state !== 'unknown') continue;
      if (c.state === 'unverified' && !(typeof c.source === 'string' && c.source.trim())) continue;
      byId[c.id] = cap(c.id, c.state, typeof c.reason === 'string' ? c.reason.slice(0, 200) : '', typeof c.source === 'string' ? c.source.slice(0, 200) : `adaptador ${adapter.id}`);
    }
  }
  return CAPABILITIES.map((id) => byId[id]);
}

/** Motivos de la consulta por API en palabras (los del cliente, services/api/client.js). */
const API_REASON = Object.freeze({
  unauthorized: 'el equipo rechazó la credencial de API',
  forbidden: 'el perfil de la credencial no da permiso para esa ruta',
  'tls-not-pinned': 'no hay huella TLS aceptada para el equipo',
  'tls-pin-mismatch': 'el certificado del equipo no es el aceptado',
  'tls-expired': 'el certificado del equipo está vencido',
  'tls-error': 'error de TLS',
  connection: 'no se pudo conectar',
  closed: 'el equipo cerró la conexión',
  timeout: 'el equipo no respondió a tiempo',
  'not-found': 'el equipo no tiene esa ruta',
  'unsupported-version': 'no se lee en esa versión',
});
const reasonText = (r) => API_REASON[r] ?? `error (${r ?? 'sin motivo'})`;

/** Capacidades que puede verificar la API, con los bloques de la lectura que las prueban. */
const API_CAPS = Object.freeze({ interfaces: ['interfaces'], lldp: ['neighbors'], arp: ['arp'], routes: ['routes'], fdb: ['fdb'], vlans: ['vlans'] });

/** Suma lo de la última consulta por API (15.9.3.1). `api` = `{ data, lastAttempt, observedAt }`. */
function applyApi(byId, api, adapter) {
  const d = apiData(api);
  const last = api.lastAttempt ?? null;
  // Una consulta posterior que no pudo leer nada manda sobre la lectura anterior.
  if (last && last.status === 'failed' && (!api.observedAt || !last.at || last.at >= api.observedAt)) {
    const st = ['unauthorized', 'forbidden', 'tls-not-pinned', 'tls-pin-mismatch', 'tls-expired', 'tls-error', 'connection', 'closed', 'timeout'].includes(last.reason) ? 'unreachable' : 'unknown';
    byId.api = cap('api', st, `la última consulta por API falló: ${reasonText(last.reason)}`, 'api');
    if (!d) {
      byId.firewall = cap('firewall', st, `no se pudo leer: ${reasonText(last.reason)}`, 'api');
      return;
    }
  } else if (d) {
    byId.api = cap('api', 'verified', d.status === 'partial' || api.status === 'partial' ? 'consultada por API; lectura parcial' : 'consultada por API', d.sources?.system ?? 'api');
  }
  if (!d) return;

  // Firewall: zonas o políticas leídas.
  const zones = apiBlockState(adapter, d, 'zones');
  const policies = apiBlockState(adapter, d, 'policies');
  const fw = [zones, policies].filter(Boolean);
  const ok = fw.filter((x) => x.state === 'ok');
  if (ok.length) {
    const what = [Array.isArray(d.zones) ? `${d.zones.length} zona(s)` : null, Array.isArray(d.policies) ? `${d.policies.length} política(s)` : null].filter(Boolean).join(' y ');
    byId.firewall = cap('firewall', 'verified', `leído por API: ${what || 'sin datos'}`, ok.flatMap((x) => x.paths).map((p) => `api:${p}`).join(', '));
  } else if (fw.length) {
    const first = fw.find((x) => x.state === 'unreachable') ?? fw.find((x) => x.state === 'unsupported') ?? fw[0];
    const state = first.state === 'error' ? 'unknown' : first.state;
    byId.firewall = cap('firewall', state, reasonText(first.reason), `api:${first.paths[0]}`);
  } else {
    byId.firewall = cap('firewall', 'unknown', 'el adaptador no lee zonas ni políticas', 'api');
  }

  // Lo que SNMP no verificó y la API leyó con datos.
  for (const [id, blocks] of Object.entries(API_CAPS)) {
    if (byId[id].state === 'verified') continue;
    const block = blocks.find((b) => Array.isArray(d[b]) && d[b].length > 0);
    if (block) byId[id] = cap(id, 'verified', `leída por API (${d[block].length})`, d.sources?.[block] ?? 'api');
  }
}
