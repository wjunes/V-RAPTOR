/**
 * Lo leído por API en el modelo unificado (fase 15, bloque 15.9.3.1; decisión A-D2).
 *
 * Funciones puras que usa model.js para sumar la última lectura por API de un equipo
 * (`services/api/run.js`, guardada como observación `method = 'api'`) a su última lectura SNMP:
 * - **interfaces:** se unen por índice SNMP (Junos) o por nombre (FortiOS: `ifName` es el nombre).
 *   Lo de SNMP manda en los campos que ya tiene; la API completa los que faltan (sobre todo la zona)
 *   y suma las interfaces que SNMP no vio. Cada interfaz dice qué campos vinieron de la API;
 * - **direcciones, vecinos, rutas, ARP y reenvío:** si SNMP no los leyó con datos, se toman de la
 *   API; si los dos los tienen, vale SNMP y la API queda como fuente adicional en la procedencia;
 * - **firewall:** solo de la API: zonas con sus interfaces y políticas tal cual, en su orden.
 *
 * Nada de esto se guarda: se calcula al leer, como el resto del modelo. Nunca se completa un dato
 * que la API no dio.
 */
import { INTERFACE_CLASSES } from './interfaces.js';
import { locates } from './forwarding.js';

/** Campos de una interfaz que la API puede completar (si SNMP los dejó en null). */
export const API_FILLABLE = Object.freeze(['alias', 'adminStatus', 'operStatus', 'speedMbps', 'duplex', 'mtu', 'mac', 'counters']);

/** Estados de la tabla de reenvío que se aceptan de un adaptador de API (ya traducidos por él). */
const FDB_STATES = new Set(['learned', 'self', 'other', 'static']);

const list = (v) => (Array.isArray(v) ? v : null);
const str = (v) => (typeof v === 'string' && v ? v : null);

/** Lectura por API utilizable: la observación guardada con lo normalizado por el adaptador. */
export function apiData(api) {
  const d = api?.data;
  return d && typeof d === 'object' && d.system && typeof d.system === 'object' ? d : null;
}

/**
 * Une las interfaces de SNMP (ya en el modelo unificado) con las de la API.
 * @param {object[]} snmpIfs  interfaces del modelo unificado
 * @param {object[]|null} apiIfs  `interfaces` de la lectura de API
 * @returns {object[]} las de SNMP completadas, más las que solo vio la API
 */
export function mergeInterfaces(snmpIfs, apiIfs) {
  const out = snmpIfs.map((i) => ({ ...i, role: null, vlan: null, source: 'snmp', apiFields: [] }));
  const api = list(apiIfs) ?? [];
  if (api.length === 0) return out;
  const byIndex = new Map(out.filter((i) => Number.isInteger(i.index)).map((i) => [i.index, i]));
  const byName = new Map();
  for (const i of out) if (i.name && !byName.has(i.name)) byName.set(i.name, i);

  const added = [];
  const used = new Set();
  for (const a of api) {
    const name = str(a?.name);
    if (!name) continue;
    let target = Number.isInteger(a.snmpIndex) ? byIndex.get(a.snmpIndex) : undefined;
    target ??= byName.get(name);
    if (target && !used.has(target)) {
      used.add(target);
      const filled = [];
      const value = { alias: str(a.descr), adminStatus: a.adminStatus, operStatus: a.operStatus, speedMbps: a.speedMbps, duplex: a.duplex, mtu: a.mtu, mac: a.mac, counters: a.counters };
      for (const f of API_FILLABLE) {
        if ((target[f] === null || target[f] === undefined) && value[f] !== null && value[f] !== undefined) {
          target[f] = value[f];
          filled.push(f);
        }
      }
      if (str(a.zone)) {
        target.zone = a.zone;
        filled.push('zone');
      }
      if (str(a.role)) {
        target.role = a.role;
        filled.push('role');
      }
      if (Number.isInteger(a.vlan)) {
        target.vlan = a.vlan;
        filled.push('vlan');
      }
      target.apiFields = filled;
      target.source = 'snmp+api';
      continue;
    }
    added.push(a);
  }

  // Las que solo vio la API: índice SNMP si lo informa (Junos), si no null.
  const extra = added.map((a) => ({
    index: Number.isInteger(a.snmpIndex) ? a.snmpIndex : null,
    name: a.name,
    descr: null,
    alias: str(a.descr),
    ifType: null,
    class: INTERFACE_CLASSES.includes(a.class) ? a.class : 'other',
    parentIndex: null,
    members: [],
    aggregateIndex: null,
    adminStatus: a.adminStatus ?? null,
    operStatus: a.operStatus ?? null,
    speedMbps: a.speedMbps ?? null,
    duplex: a.duplex ?? null,
    mtu: a.mtu ?? null,
    mac: a.mac ?? null,
    counters: a.counters ?? null,
    bridgePort: null,
    mode: (list(a.addresses) ?? []).length > 0 && ['physical', 'aggregate', 'logical', 'vlan'].includes(a.class) ? 'routed' : null,
    nativeVlan: null,
    allowedVlans: null,
    zone: str(a.zone),
    role: str(a.role),
    vlan: Number.isInteger(a.vlan) ? a.vlan : null,
    source: 'api',
    apiFields: ['all'],
    parentName: str(a.parent),
    memberNames: (list(a.members) ?? []).filter((m) => typeof m === 'string'),
  }));
  const all = [...out, ...extra];
  // Padre y miembros de las que agregó la API, por nombre (solo si la interfaz tiene índice).
  const indexOfName = new Map(all.filter((i) => i.name && Number.isInteger(i.index)).map((i) => [i.name, i.index]));
  for (const i of extra) {
    if (i.parentName) i.parentIndex = indexOfName.get(i.parentName) ?? null;
    i.members = i.memberNames.map((m) => indexOfName.get(m)).filter(Number.isInteger);
    if (Number.isInteger(i.index)) for (const m of i.memberNames) {
      const mi = all.find((x) => x.name === m);
      if (mi && mi.aggregateIndex === null) mi.aggregateIndex = i.index;
    }
  }
  return all;
}

/** Índice de una interfaz por su nombre (solo si tiene índice). */
export function nameIndex(interfaces) {
  const m = new Map();
  for (const i of interfaces) for (const n of [i.name, i.descr]) if (n && Number.isInteger(i.index) && !m.has(n)) m.set(n, i.index);
  return m;
}

/** Direcciones de la API, con el índice de su interfaz. */
export function apiAddresses(apiIfs, byName) {
  return (list(apiIfs) ?? []).flatMap((i) => (list(i?.addresses) ?? []).filter((a) => str(a?.ip)).map((a) => ({ ip: a.ip, prefix: Number.isInteger(a.prefix) ? a.prefix : null, ifIndex: byName.get(i.name) ?? null, interface: i.name })));
}

export function apiArp(arp, byName) {
  return (list(arp) ?? []).filter((a) => str(a?.ip) && str(a?.mac)).map((a) => ({ ip: a.ip, mac: a.mac, ifIndex: byName.get(a.interface) ?? null, type: null, interface: str(a.interface) }));
}

export function apiFdb(fdb, byName) {
  return (list(fdb) ?? [])
    .filter((f) => str(f?.mac))
    .map((f) => {
      const status = FDB_STATES.has(f.status) ? f.status : null;
      return { mac: f.mac, vlan: Number.isInteger(f.vlan) ? f.vlan : null, fdbId: null, port: null, ifIndex: byName.get(f.interface) ?? null, status, locates: locates(status), interface: str(f.interface) };
    });
}

export function apiRoutes(routes, byName) {
  const l = list(routes);
  if (!l) return null;
  return l.filter((x) => str(x?.dest) && Number.isInteger(x.prefix)).map((x) => ({ dest: x.dest, prefix: x.prefix, nextHop: x.nextHop ?? null, ifIndex: byName.get(x.interface) ?? null, type: x.type ?? null, proto: x.proto ?? null, metric: Number.isInteger(x.metric) ? x.metric : null, interface: str(x.interface) }));
}

export function apiNeighbors(neighbors, byName) {
  return (list(neighbors) ?? []).map((n) => ({
    protocol: 'lldp',
    localPort: null,
    localPortName: str(n?.localPortName),
    localIfIndex: byName.get(n?.localPortName) ?? null,
    remoteChassisId: n?.remoteChassisId ?? null,
    remoteChassisIdSubtype: n?.remoteChassisIdSubtype ?? null,
    remoteName: n?.remoteName ?? null,
    remotePortId: n?.remotePortId ?? null,
    remotePortIdSubtype: n?.remotePortIdSubtype ?? null,
    remotePortDesc: n?.remotePortDesc ?? null,
    remoteDescr: null,
    capabilities: [],
    platform: null,
    managementAddresses: list(n?.managementAddresses) ?? [],
    // Leído por API: el mismo extremo que informaría LLDP-MIB, no una evidencia independiente.
    via: 'api',
  }));
}

/** Bloque de firewall: zonas y políticas tal cual, en su orden, con la ruta que dio cada una. */
export function apiFirewall(d) {
  const zones = list(d?.zones);
  const policies = list(d?.policies);
  if (!zones && !policies) return null;
  return {
    zones: zones ?? null,
    policies: policies ? [...policies].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) : null,
    sources: [d.sources?.zones, d.sources?.policies].filter((s) => typeof s === 'string'),
  };
}

/**
 * Estado de un bloque según el estado de las rutas que lo dan (`routeStatus` y `blocks` de las rutas
 * del adaptador): `ok`, `unsupported` (404 o no soportada en esa versión), `unreachable` (credencial,
 * permiso, TLS o conexión), `error`, o null si ninguna ruta lo da.
 */
export function apiBlockState(adapter, d, block) {
  const routes = (adapter?.api?.routes ?? []).filter((r) => Array.isArray(r.blocks) && r.blocks.includes(block));
  if (routes.length === 0) return null;
  const st = routes.map((r) => ({ path: r.path, s: d?.routeStatus?.[r.path] })).filter((x) => x.s);
  if (st.length === 0) return null;
  const ok = st.filter((x) => x.s.status === 'ok');
  if (ok.length) return { state: 'ok', paths: ok.map((x) => x.path) };
  const reasons = st.map((x) => (x.s.status === 'unsupported-version' ? 'unsupported-version' : x.s.reason ?? x.s.status));
  const path = st[0].path;
  if (reasons.every((r) => r === 'not-found' || r === 'unsupported-version')) return { state: 'unsupported', paths: [path], reason: reasons[0] };
  const cut = reasons.find((r) => UNREACHABLE.has(r));
  if (cut) return { state: 'unreachable', paths: [path], reason: cut };
  return { state: 'error', paths: [path], reason: reasons[0] };
}

const UNREACHABLE = new Set(['unauthorized', 'forbidden', 'tls-not-pinned', 'tls-pin-mismatch', 'tls-expired', 'tls-error', 'connection', 'closed', 'timeout']);
