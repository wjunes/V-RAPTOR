/**
 * Lectura de la API REST de FortiOS (fase 15, bloque 15.9.2; §17 de la especificación, «15.9: plan y
 * decisiones», A-D3). Funciones puras: no abren conexiones. Las consultas las hace el núcleo con el
 * cliente de solo lectura (services/api/client.js).
 *
 * SIN PROBAR CON EQUIPO REAL (N-D8): la referencia oficial de la API de FortiOS pide una cuenta de
 * desarrollador de Fortinet, así que las rutas y los campos salen de las guías de administración de
 * Fortinet y de bibliotecas de terceros que las usan. Se validan con muestras sintéticas.
 *
 * - Token en `Authorization: Bearer` (nunca en la URL), todas las rutas con `vdom`.
 * - Cada respuesta trae la envoltura `{ status: 'success', results, vdom, serial, version, build }`.
 *   Una respuesta sin `status: 'success'` o sin `results` deja su bloque en null con una nota
 *   `unrecognized`: nunca se supone un dato.
 * - Versiones contempladas (A-D3): FortiOS 7.0 a 7.6, con la misma tabla de rutas. Antes de 7.0 se
 *   lee solo el estado del sistema; después de 7.6 se lee todo y queda la nota `untested-version`.
 */
import { canonicalIp, maskToPrefix } from '../../../core/cidr.js';
import { normalizeMac } from '../../network-info/parse.js';

/** Rutas de la API de FortiOS, en el orden en que se leen. La primera da la versión. */
export const FORTIOS_ROUTES = Object.freeze({
  status: '/api/v2/monitor/system/status',
  interfaceConfig: '/api/v2/cmdb/system/interface',
  interfaceState: '/api/v2/monitor/system/interface',
  zones: '/api/v2/cmdb/system/zone',
  policies: '/api/v2/cmdb/firewall/policy',
  routes: '/api/v2/monitor/router/ipv4',
  lldp: '/api/v2/monitor/network/lldp/neighbors',
  arp: '/api/v2/monitor/network/arp',
  // 15.10.2 (F-D4): SSID de los AP administrados, con su VLAN y el aislamiento entre clientes. A verificar
  // con un FortiGate real; con 404 queda «No soportada».
  ssids: '/api/v2/cmdb/wireless-controller/vap',
});

/** Puerto HTTPS de la administración de FortiOS por omisión. */
export const FORTIOS_API_PORT = 443;
/** VDOM que se lee si la credencial no indica otro. */
export const FORTIOS_DEFAULT_VDOM = 'root';
/** Versiones contempladas (A-D3): de 7.0 a 7.6. */
export const FORTIOS_VERSIONS = Object.freeze({ min: [7, 0], max: [7, 6] });

export const FORTIOS_MAX_ROUTES = 2000;
export const FORTIOS_MAX_ROWS = 10000;

/* ---------- Envoltura y valores ---------- */

/** Resultados de una respuesta con la envoltura de FortiOS; null si no tiene esa forma. */
export function results(body) {
  if (!body || typeof body !== 'object' || body.status !== 'success' || !('results' in body)) return null;
  return body.results;
}
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 256) : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const int = (v) => (Number.isInteger(v) ? v : typeof v === 'string' && /^\d{1,15}$/.test(v.trim()) ? Number(v) : null);
const counter = (v) => (Number.isInteger(v) && v >= 0 ? String(v) : typeof v === 'string' && /^\d{1,20}$/.test(v) ? v : null);
/** `[{ name: 'x' }]` o `[{ 'interface-name': 'x' }]` → `['x']`. */
const names = (list, key = 'name') => (Array.isArray(list) ? list.map((x) => str(x?.[key])).filter(Boolean) : []);
const capped = (rows, block, notes) => {
  if (rows.length <= FORTIOS_MAX_ROWS) return rows;
  notes.push({ block, reason: 'truncated', count: rows.length });
  return rows.slice(0, FORTIOS_MAX_ROWS);
};

/** «v7.4.3» → «7.4.3»; null si no tiene esa forma. */
export function fortiosVersion(text) {
  const m = /^v?(\d+\.\d+(?:\.\d+)?)$/.exec(str(text) ?? '');
  return m ? m[1] : null;
}

/** ¿La versión está en el rango contemplado? `'below'`, `'supported'` o `'above'`; null si no se entiende. */
export function versionRange(version) {
  const m = /^(\d+)\.(\d+)/.exec(version ?? '');
  if (!m) return null;
  const v = [Number(m[1]), Number(m[2])];
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1];
  if (cmp(v, FORTIOS_VERSIONS.min) < 0) return 'below';
  if (cmp(v, FORTIOS_VERSIONS.max) > 0) return 'above';
  return 'supported';
}

/* ---------- Cada ruta ---------- */

/** `monitor/system/status`: nombre, modelo, número de serie y versión (estos dos, de la envoltura). */
export function fortiosStatus(body) {
  const r = results(body);
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const modelName = str(r.model_name);
  const modelNumber = str(r.model_number);
  return {
    name: str(r.hostname),
    model: modelName && modelNumber ? `${modelName}-${modelNumber}` : str(r.model),
    version: fortiosVersion(body.version),
    build: int(body.build),
    serial: str(body.serial),
  };
}

const CLASS = Object.freeze({
  physical: 'physical',
  vlan: 'vlan',
  'emac-vlan': 'vlan',
  aggregate: 'aggregate',
  redundant: 'aggregate',
  tunnel: 'tunnel',
  ssl: 'tunnel',
  loopback: 'loopback',
  'hard-switch': 'bridge',
  switch: 'bridge',
  'vap-switch': 'bridge',
  'vdom-link': 'virtual',
});

/** «192.168.1.99 255.255.255.0» → `{ ip, prefix }`; «0.0.0.0 0.0.0.0» (sin dirección) → null. */
function address(text) {
  const [ipText, mask] = (str(text) ?? '').split(/\s+/);
  const ip = canonicalIp(ipText ?? '');
  if (!ip || ip === '0.0.0.0') return null;
  const prefix = mask ? maskToPrefix(mask) : null;
  return { ip, prefix: Number.isInteger(prefix) ? prefix : null };
}

/**
 * `cmdb/system/interface` (configuración) y `monitor/system/interface` (estado), unidas por nombre.
 * La configuración trae todas las interfaces del equipo; se dejan las del VDOM leído.
 */
export function fortiosInterfaces(configBody, stateBody, vdom) {
  const config = results(configBody);
  if (!Array.isArray(config)) return null;
  const stateRes = results(stateBody);
  // El estado viene como objeto por nombre (o, por si acaso, como lista).
  const state = new Map(
    (Array.isArray(stateRes) ? stateRes : stateRes && typeof stateRes === 'object' ? Object.values(stateRes) : [])
      .filter((s) => s && typeof s === 'object' && str(s.name))
      .map((s) => [str(s.name), s]),
  );
  const out = [];
  for (const c of config) {
    const name = str(c?.name);
    if (!name) continue;
    if (vdom && str(c.vdom) && str(c.vdom) !== vdom) continue;
    const s = state.get(name) ?? null;
    const addr = address(c.ip);
    const mtu = int(c.mtu);
    const speed = int(s?.speed);
    const type = str(c.type);
    out.push({
      name,
      snmpIndex: null,
      class: type ? (CLASS[type] ?? 'other') : null,
      parent: str(c.interface),
      vlan: int(c.vlanid) >= 1 && int(c.vlanid) <= 4094 ? int(c.vlanid) : null,
      members: names(c.member, 'interface-name'),
      descr: str(c.description) ?? str(c.alias),
      role: str(c.role),
      adminStatus: c.status === 'up' ? 'up' : c.status === 'down' ? 'down' : null,
      operStatus: typeof s?.link === 'boolean' ? (s.link ? 'up' : 'down') : null,
      speedMbps: speed && speed > 0 ? speed : null,
      // Sin verificar con un equipo real: se toma 1 como dúplex completo y 0 como medio.
      duplex: s?.duplex === 1 ? 'full' : s?.duplex === 0 ? 'half' : null,
      mtu: mtu && mtu > 0 ? mtu : null,
      mac: normalizeMac(str(s?.mac) ?? str(c.macaddr)),
      zone: null,
      addresses: addr ? [addr] : [],
      counters: s
        ? {
          bits: null,
          inOctets: counter(s.rx_bytes),
          outOctets: counter(s.tx_bytes),
          inPackets: counter(s.rx_packets),
          outPackets: counter(s.tx_packets),
          inErrors: counter(s.rx_errors),
          outErrors: counter(s.tx_errors),
          inDiscards: null,
          outDiscards: null,
        }
        : null,
    });
  }
  return out;
}

/** `cmdb/system/zone`: zonas con sus interfaces. */
export function fortiosZones(body) {
  const r = results(body);
  if (!Array.isArray(r)) return null;
  return r.map((z) => ({ name: str(z?.name), interfaces: names(z?.interface, 'interface-name') })).filter((z) => z.name);
}

const ACTION = Object.freeze({ accept: 'permit', deny: 'deny' });
/** `logtraffic`: `all` registra todo, `utm` solo los eventos de seguridad, `disable` nada. */
const LOG = Object.freeze({ all: true, utm: true, disable: false });

/**
 * `cmdb/firewall/policy`: las políticas en el orden de la lista, que es el orden en que FortiOS las
 * evalúa (no el del número). Origen y destino son interfaces o zonas, como en la configuración.
 */
export function fortiosPolicies(body) {
  const r = results(body);
  if (!Array.isArray(r)) return null;
  return r.map((p, i) => {
    const action = str(p?.action);
    const log = str(p?.logtraffic);
    const nat = str(p?.nat);
    const status = str(p?.status);
    return {
      order: i + 1,
      name: str(p?.name),
      id: int(p?.policyid),
      global: false,
      fromZones: names(p?.srcintf),
      toZones: names(p?.dstintf),
      sources: names(p?.srcaddr),
      destinations: names(p?.dstaddr),
      services: names(p?.service),
      action: action ? (ACTION[action] ?? null) : null,
      vendorAction: action,
      enabled: status === 'enable' ? true : status === 'disable' ? false : null,
      log: log && log in LOG ? LOG[log] : null,
      logMode: log,
      nat: nat === 'enable' ? true : nat === 'disable' ? false : null,
    };
  });
}

const ROUTE_PROTO = Object.freeze({ connect: 'connected', static: 'static', ospf: 'ospf', bgp: 'bgp', rip: 'rip', isis: 'isis' });

/** `monitor/router/ipv4`: la tabla de rutas activa. Con más de FORTIOS_MAX_ROUTES no se guarda ninguna. */
export function fortiosRoutes(body) {
  const r = results(body);
  if (!Array.isArray(r)) return null;
  if (r.length > FORTIOS_MAX_ROUTES) return { routes: null, count: r.length };
  const routes = [];
  for (const x of r) {
    const m = /^([^/]+)\/(\d{1,2})$/.exec(str(x?.ip_mask) ?? '');
    const dest = m ? canonicalIp(m[1]) : null;
    if (!dest) continue;
    const type = str(x.type)?.toLowerCase() ?? null;
    const gw = canonicalIp(str(x.gateway) ?? '');
    routes.push({
      table: null,
      dest,
      prefix: Number(m[2]),
      nextHop: gw && gw !== '0.0.0.0' ? gw : null,
      interface: str(x.interface),
      proto: type ? (ROUTE_PROTO[type] ?? 'other') : null,
      type: null,
      preference: int(x.distance),
      metric: int(x.metric),
    });
  }
  return { routes, count: r.length };
}

const isMac = (v) => normalizeMac(v) !== null && /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(v);

/** `monitor/network/lldp/neighbors`. Las direcciones pueden venir en `addresses` o `management_address`. */
export function fortiosLldp(body) {
  const r = results(body);
  if (!Array.isArray(r)) return null;
  return r.map((n) => {
    const chassis = str(n?.chassis_id);
    const port = str(n?.port_id);
    const addrs = [...(Array.isArray(n?.addresses) ? n.addresses : []), ...(Array.isArray(n?.management_address) ? n.management_address : [])]
      .map((a) => canonicalIp(str(a?.address) ?? ''))
      .filter(Boolean);
    return {
      protocol: 'lldp',
      localPortName: str(n?.port),
      // FortiOS no informa el subtipo: una MAC se reconoce por su forma; el resto queda sin subtipo.
      remoteChassisIdSubtype: chassis && isMac(chassis) ? 'macAddress' : null,
      remoteChassisId: chassis && isMac(chassis) ? normalizeMac(chassis) : chassis,
      remotePortIdSubtype: port && isMac(port) ? 'macAddress' : null,
      remotePortId: port && isMac(port) ? normalizeMac(port) : port,
      remotePortDesc: str(n?.port_description),
      remoteName: str(n?.system_name),
      managementAddresses: [...new Set(addrs)],
    };
  });
}

/** `monitor/network/arp`. */
export function fortiosArp(body) {
  const r = results(body);
  if (!Array.isArray(r)) return null;
  const out = [];
  for (const e of r) {
    const ip = canonicalIp(str(e?.ip) ?? '');
    const mac = normalizeMac(str(e?.mac));
    if (ip && mac) out.push({ ip, mac, interface: str(e.interface) });
  }
  return out;
}

/**
 * `cmdb/wireless-controller/vap` (15.10.2, F-D4): los SSID de los AP administrados. `intra-vap-privacy`
 * es el aislamiento entre clientes del mismo SSID: `enable` → true, `disable` → false; si no viene,
 * null (no se supone). `vlanid` 0 es «sin VLAN».
 */
export function fortiosSsids(body) {
  const r = results(body);
  if (!Array.isArray(r)) return null;
  const onOff = (v) => (v === 'enable' ? true : v === 'disable' ? false : null);
  return r
    .filter((v) => str(v?.name))
    .map((v) => {
      const vlan = int(v.vlanid);
      return { name: str(v.name), ssid: str(v.ssid), security: str(v.security), vlan: vlan && vlan >= 1 && vlan <= 4094 ? vlan : null, clientIsolation: onOff(v['intra-vap-privacy']), broadcast: onOff(v['broadcast-ssid']) };
    });
}

/* ---------- Plan y lectura completa ---------- */

/**
 * `api.plan` del adaptador (A-D3): con FortiOS 7.0 o posterior, todas las rutas; antes de 7.0 o sin
 * versión reconocible, solo el estado del sistema (el resto queda «No soportada en esta versión»).
 */
export function fortiosPlan(firstBody) {
  const version = fortiosVersion(firstBody?.version);
  const range = versionRange(version);
  const all = Object.values(FORTIOS_ROUTES).slice(1);
  return { version, paths: range === 'supported' || range === 'above' ? all : [] };
}

const SOURCE = (path) => `api:${path}`;

/**
 * `api.normalize` del adaptador: la lectura de API (docs/adaptadores.md §12).
 * @param {{ responses: Record<string, object>, version: string|null, query?: { vdom?: string } }} raw
 */
export function fortiosNormalize({ responses = {}, version = null, query = {} } = {}) {
  const R = FORTIOS_ROUTES;
  const notes = [];
  const sources = {};
  const vdom = query.vdom ?? FORTIOS_DEFAULT_VDOM;
  const parse = (block, path, fn) => {
    if (!(path in responses)) return null;
    const v = fn(responses[path]);
    if (v === null || v === undefined) {
      notes.push({ block, path, reason: 'unrecognized' });
      return null;
    }
    sources[block] = SOURCE(path);
    return v;
  };

  const status = parse('system', R.status, fortiosStatus);
  const interfaces = parse('interfaces', R.interfaceConfig, (b) => fortiosInterfaces(b, responses[R.interfaceState], vdom));
  // El estado de las interfaces solo completa la configuración: si su forma no se reconoce, se anota.
  if (interfaces && R.interfaceState in responses && results(responses[R.interfaceState]) === null) notes.push({ block: 'interfaces', path: R.interfaceState, reason: 'unrecognized' });
  const zones = parse('zones', R.zones, fortiosZones);
  const policies = parse('policies', R.policies, fortiosPolicies);
  const routeResult = parse('routes', R.routes, fortiosRoutes);
  let routes = null;
  if (routeResult) {
    if (routeResult.routes === null) {
      notes.push({ block: 'routes', path: R.routes, reason: 'too-large', count: routeResult.count });
      delete sources.routes;
    } else routes = routeResult.routes;
  }
  const neighbors = parse('neighbors', R.lldp, fortiosLldp);
  const arp = parse('arp', R.arp, fortiosArp);
  const ssids = parse('ssids', R.ssids, fortiosSsids);

  const osVersion = status?.version ?? version;
  if (versionRange(osVersion) === 'above') notes.push({ block: 'system', reason: 'untested-version', version: osVersion });

  const zoneOf = new Map();
  for (const z of zones ?? []) for (const i of z.interfaces) if (!zoneOf.has(i)) zoneOf.set(i, z.name);
  const ifs = interfaces?.map((i) => ({ ...i, zone: zoneOf.get(i.name) ?? null }));

  const identityHints = [
    status?.model ? { field: 'model', value: status.model, source: SOURCE(R.status), certainty: 'confirmed' } : null,
    // Mismo texto que la lectura SNMP («FortiOS v7.2.8»), para que la comparación entre fuentes sea directa.
    status && osVersion ? { field: 'os', value: `FortiOS v${osVersion}`, source: SOURCE(R.status), certainty: 'confirmed' } : null,
    status?.serial ? { field: 'serial', value: status.serial, source: SOURCE(R.status), certainty: 'confirmed' } : null,
  ].filter(Boolean);

  return {
    schema: 1,
    system: { name: status?.name ?? null, model: status?.model ?? null, version: osVersion ?? null, serial: status?.serial ?? null, build: status?.build ?? null, vdom },
    identityHints,
    interfaces: ifs ? capped(ifs, 'interfaces', notes) : null,
    neighbors: neighbors ? capped(neighbors, 'neighbors', notes) : null,
    routes,
    arp: arp ? capped(arp, 'arp', notes) : null,
    fdb: null,
    vlans: null,
    zones: zones ? capped(zones, 'zones', notes) : null,
    policies: policies ? capped(policies, 'policies', notes) : null,
    ssids: ssids ? capped(ssids, 'ssids', notes) : null,
    sources,
    notes,
  };
}

/** Bloque de la lectura que da cada ruta (15.9.3.1). */
const FORTIOS_BLOCKS = Object.freeze({ status: 'system', interfaceConfig: 'interfaces', interfaceState: 'interfaces', zones: 'zones', policies: 'policies', routes: 'routes', lldp: 'neighbors', arp: 'arp', ssids: 'ssids' });

/** Parte `api` del adaptador de Fortinet (contrato, §3.1). Todas las rutas aceptan `vdom`. */
export const fortiosApi = Object.freeze({
  defaultPort: FORTIOS_API_PORT,
  routes: Object.freeze(Object.entries(FORTIOS_ROUTES).map(([key, path]) => Object.freeze({ method: 'GET', path, query: Object.freeze(['vdom']), blocks: Object.freeze([FORTIOS_BLOCKS[key]]) }))),
  plan: fortiosPlan,
  normalize: fortiosNormalize,
});
