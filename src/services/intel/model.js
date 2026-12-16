/**
 * Modelo unificado de un equipo leído (fase 15, bloque 15.2; especificación §4).
 *
 * Función pura: convierte la lectura guardada en una observación SNMP (la interpretación del
 * adaptador, con la forma de services/snmp/mibs.js, más `status`, `tables` y `adapter`) en el
 * modelo unificado, igual para todos los fabricantes. Se calcula al leer, no se guarda: así las
 * lecturas anteriores a 1.6.0 se normalizan igual, sin migrarlas, y lo guardado sigue siendo
 * solo lo leído (§3, principio 1).
 *
 * `null` en un dato significa "no se conoce". El motivo está en `provenance` de su bloque:
 * `not-read` (V-RAPTOR todavía no lo lee), `unavailable` (el equipo no lo tiene), `skipped`,
 * `error`, `partial` o `truncated`. Nunca se completa un dato que no se leyó.
 *
 * Desde 15.3: el equipo lleva la identificación (identify.js: fabricante, modelo, firmware, sistema
 * y número de serie, cada uno con su fuente) y el modelo suma el perfil de capacidades
 * (capabilities.js).
 *
 * Desde 15.4 suma los analizadores (§6): interfaces con MTU, dúplex, contadores, pila y modo
 * (interfaces.js, vlans.js); las cuatro clases de cada VLAN (vlans.js); el estado y la antigüedad
 * de la tabla de reenvío (forwarding.js); las rutas y su resumen (routes.js); y los hallazgos del
 * equipo (findings.js).
 *
 * Desde 15.9.3.1 (decisión A-D2) suma la última lectura por API del equipo (api-merge.js): la
 * identificación confirmada, las interfaces con su zona, lo que SNMP no leyó (direcciones, vecinos,
 * rutas, ARP, reenvío) y el bloque de firewall. Un equipo leído solo por API también tiene modelo.
 */
import { apiAddresses, apiArp, apiData, apiFdb, apiFirewall, apiNeighbors, apiRoutes, mergeInterfaces, nameIndex } from './api-merge.js';
import { capabilityProfile } from './capabilities.js';
import { deviceFindings } from './findings.js';
import { fdbStatus, forwardingAge, locates } from './forwarding.js';
import { identify } from './identify.js';
import { INTERFACE_CLASSES, classOfType, refineClass, stackRelations } from './interfaces.js';
import { createRegistry } from './registry.js';
import { routingSummary } from './routes.js';
import { PORT_MODES, portMembership, portMode, vlanClasses } from './vlans.js';

export { INTERFACE_CLASSES } from './interfaces.js';

let defaultRegistry = null;

export const UNIFIED_SCHEMA = 1;

/** Bloques del modelo y las tablas de las que sale cada uno. */
const BLOCK_TABLES = Object.freeze({
  interfaces: ['ifTable', 'ifXTable', 'ifHCCounters', 'ifCounters', 'ifStackTable', 'dot3StatsTable'],
  addresses: ['ipAddressTable', 'ipAddrTable'],
  arp: ['ipNetToPhysicalTable', 'ipNetToMediaTable'],
  vlans: ['dot1qVlanStaticTable', 'dot1qVlanCurrentTable', 'dot1qPortVlanTable'],
  fdb: ['dot1dBasePortTable', 'dot1qTpFdbTable', 'dot1dTpFdbTable'],
  neighbors: ['lldpLocPortTable', 'lldpPortConfigTable', 'lldpRemTable', 'lldpRemManAddrTable', 'cdpCacheTable'],
  routes: ['inetCidrRouteTable', 'ipCidrRouteTable'],
});
export const UNIFIED_BLOCKS = Object.freeze(['device', ...Object.keys(BLOCK_TABLES), 'firewall']);

/** MIB de cada tabla estándar (para la procedencia). */
const TABLE_MIB = Object.freeze({
  ifTable: 'IF-MIB',
  ifXTable: 'IF-MIB',
  ifHCCounters: 'IF-MIB',
  ifCounters: 'IF-MIB',
  ifStackTable: 'IF-MIB',
  dot3StatsTable: 'EtherLike-MIB',
  inetCidrRouteTable: 'IP-FORWARD-MIB',
  ipCidrRouteTable: 'IP-FORWARD-MIB',
  ipAddressTable: 'IP-MIB',
  ipAddrTable: 'IP-MIB',
  ipNetToPhysicalTable: 'IP-MIB',
  ipNetToMediaTable: 'IP-MIB',
  dot1dBasePortTable: 'BRIDGE-MIB',
  dot1dTpFdbTable: 'BRIDGE-MIB',
  dot1qVlanStaticTable: 'Q-BRIDGE-MIB',
  dot1qVlanCurrentTable: 'Q-BRIDGE-MIB',
  dot1qPortVlanTable: 'Q-BRIDGE-MIB',
  dot1qTpFdbTable: 'Q-BRIDGE-MIB',
  lldpLocPortTable: 'LLDP-MIB',
  lldpPortConfigTable: 'LLDP-MIB',
  lldpRemTable: 'LLDP-MIB',
  lldpRemManAddrTable: 'LLDP-MIB',
  cdpCacheTable: 'CISCO-CDP-MIB',
  entPhysicalTable: 'ENTITY-MIB',
});

/** Estado combinado de las tablas de un bloque. */
function blockStatus(tables, keys) {
  const st = keys.map((k) => tables?.[k]).filter(Boolean);
  if (st.length === 0) return 'not-read';
  const has = (s) => st.some((t) => t.status === s);
  if (has('truncated')) return 'truncated';
  if (has('ok') && has('error')) return 'partial';
  if (has('ok')) return 'ok';
  if (has('error')) return 'error';
  // Todas vacías o salteadas: salteadas por un problema (credencial, límite, sin respuesta) no es
  // lo mismo que "el equipo no la tiene".
  if (st.some((t) => t.status === 'skipped' && t.reason && t.reason !== 'not-needed')) return 'skipped';
  return 'unavailable';
}

/**
 * Tablas del adaptador que dieron un campo de la lectura (15.5): `reading.sources` =
 * `{ vlans, vlanCurrent, portVlans, fdb, neighbors: [claves de tabla] }`. Por ejemplo, en Cisco las
 * VLAN salen de CISCO-VTP-MIB y no de Q-BRIDGE.
 */
const sourceKeys = (reading, field) => (Array.isArray(reading?.sources?.[field]) ? reading.sources[field].filter((k) => typeof k === 'string') : []);
const BLOCK_SOURCES = Object.freeze({ vlans: ['vlans', 'vlanCurrent', 'portVlans'], fdb: ['fdb'], neighbors: ['neighbors'] });
/** Estados de VLAN activas que en realidad no reenvían (CISCO-VTP-MIB `vtpVlanState`). */
const INACTIVE_VLAN = new Set(['suspended', 'mtuTooBigForDevice', 'mtuTooBigForTrunk']);

function provenance(reading, adapterId, api = null) {
  const tables = reading.tables ?? {};
  const entity = tables.entPhysicalTable?.status;
  const out = {
    device: {
      status: reading.system ? 'ok' : 'unavailable',
      sources: reading.system ? ['snmp:SNMPv2-MIB', ...(entity === 'ok' || entity === 'truncated' ? ['snmp:ENTITY-MIB'] : [])] : [],
      // ENTITY-MIB por separado: las lecturas anteriores a 1.6.0 no la tienen (not-read).
      entity: entity ? blockStatus(tables, ['entPhysicalTable']) : 'not-read',
    },
  };
  for (const [block, standard] of Object.entries(BLOCK_TABLES)) {
    // Más las tablas del adaptador que aportan a ese bloque (`sources` de la lectura, 15.5).
    const keys = [...standard, ...(BLOCK_SOURCES[block] ?? []).flatMap((f) => sourceKeys(reading, f))];
    const sources = [...new Set(keys.filter((k) => tables[k]?.status === 'ok' || tables[k]?.status === 'truncated').map((k) => `snmp:${TABLE_MIB[k] ?? tables[k].mib ?? k}`))];
    out[block] = { status: blockStatus(tables, keys), sources };
  }
  // Tablas propias del adaptador (las que no son estándar): se informan aparte.
  const own = Object.entries(tables).filter(([k]) => !TABLE_MIB[k] && k !== 'adapterScalars');
  if (own.length) out.adapterTables = { adapter: adapterId, tables: Object.fromEntries(own.map(([k, t]) => [k, t.status])) };
  out.firewall = { status: 'not-read', sources: [] };
  // La API como fuente (15.9.3.1): si SNMP no dio el bloque, manda la API; si lo dio, se suma la ruta.
  if (api) {
    for (const [block, { from, used }] of Object.entries(api)) {
      const add = (Array.isArray(from) ? from : [from]).filter(Boolean);
      if (add.length === 0) continue;
      const p = (out[block] ??= { status: 'not-read', sources: [] });
      p.sources = [...new Set([...p.sources, ...add])];
      if (used) p.status = 'ok';
    }
  }
  return out;
}

const uniq = (list) => [...new Set(list)];

/**
 * @param {object|null} reading  `data` de una observación SNMP; null si el equipo solo se leyó por API
 * @param {{ ip?: string|null, observedAt?: string|null, registry?: object, apiCredential?: boolean|Set<string>,
 *   now?: number|null, staleDays?: number, api?: object|null }} [o]  `api` (15.9.3.1): la última
 *   lectura por API del equipo (`{ runId, observedAt, data, lastAttempt }`, repo.listApiReadings).  `now` (milisegundos) y `staleDays` (N-D7) para la
 *   antigüedad de la tabla de reenvío; sin `now` no se calcula. `apiCredential`: si hay una
 *   credencial de API para el equipo, o (desde 15.9.1) los adaptadores con credencial en la red
 */
export function toUnified(reading, { ip = null, observedAt = null, registry = null, apiCredential = false, now = null, staleDays, api = null } = {}) {
  const r = reading ?? {};
  const reg = registry ?? (defaultRegistry ??= createRegistry());
  const ad = apiData(api);
  const apiAdapterId = typeof ad?.adapter?.id === 'string' ? ad.adapter.id : null;
  const apiAdapter = apiAdapterId ? reg.get(apiAdapterId) : null;
  const apiOnly = !reading && Boolean(ad);
  observedAt ??= apiOnly ? (api.observedAt ?? null) : null;
  const adapter = r.adapter
    ? { id: r.adapter.id, name: r.adapter.name, version: r.adapter.version, ...(r.adapter.fallback ? { fallback: r.adapter.fallback } : {}) }
    : apiOnly && apiAdapterId
      ? // Solo por API (15.9.3.1): el adaptador que respondió.
        { id: apiAdapterId, name: ad.adapter.name ?? apiAdapterId, version: ad.adapter.version ?? null }
      : // Lecturas anteriores a 1.6.0: las interpretó la lectura de 1.3.0, que es el genérico.
        { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1, legacy: true };

  // Puerto de bridge de cada interfaz (BRIDGE-MIB), para relacionar VLAN y reenvío con interfaces.
  const bridgePorts = r.bridge?.ports ?? [];
  const portToIf = new Map(bridgePorts.filter((p) => Number.isInteger(p.ifIndex)).map((p) => [p.port, p.ifIndex]));
  const ifToPort = new Map([...portToIf].map(([port, ifIndex]) => [ifIndex, port]));

  const functions = [];
  if ((r.bridge?.numPorts ?? 0) > 0 || bridgePorts.length > 0) functions.push('switch');
  if (r.ipForwarding === true) functions.push('router');

  // Si una tabla se leyó con datos (para decir «no» en vez de «no se sabe»). Las lecturas anteriores
  // a 1.6.0 no tienen estado por tabla: cuenta que haya datos.
  // Con las tablas del adaptador que aportan el mismo dato (15.5).
  const hasData = (keys, list, field) => {
    const all = [...keys, ...(field ? sourceKeys(r, field) : [])];
    return r.tables ? all.some((k) => r.tables[k]?.status === 'ok') : (list?.length ?? 0) > 0;
  };

  // Interfaces: clase por ifType y por la pila (§6.1); el adaptador puede precisarla (`classHint`).
  const base = new Map((r.interfaces ?? []).map((i) => [i.index, { class: INTERFACE_CLASSES.includes(i.classHint) ? i.classHint : classOfType(i.type) }]));
  const stack = stackRelations(r.ifStack ?? [], base);

  // Modo de cada interfaz (§6.2): por las VLAN de cada puerto de bridge (Q-BRIDGE) o por lo que da el
  // adaptador por interfaz (`portVlans`, por ejemplo CISCO-VTP-MIB), que tiene prioridad.
  const pvidOf = new Map((r.pvids ?? []).filter((p) => Number.isInteger(p.vlan)).map((p) => [p.port, p.vlan]));
  const membership = portMembership(r);
  const UNKNOWN_MODE = { mode: 'unknown', nativeVlan: null, allowedVlans: null };
  const modes = new Map();
  for (const p of bridgePorts) {
    if (!Number.isInteger(p.ifIndex)) continue;
    modes.set(p.ifIndex, membership.source ? portMode(membership.ports.get(p.port), pvidOf.get(p.port) ?? null) : UNKNOWN_MODE);
  }
  for (const pv of Array.isArray(r.portVlans) ? r.portVlans : []) {
    if (!Number.isInteger(pv?.ifIndex) || !PORT_MODES.includes(pv.mode)) continue;
    const allowed = Array.isArray(pv.allowedVlans) ? pv.allowedVlans.filter((v) => Number.isInteger(v) && v >= 1 && v <= 4094) : null;
    modes.set(pv.ifIndex, { mode: pv.mode, nativeVlan: Number.isInteger(pv.nativeVlan) && pv.nativeVlan > 0 ? pv.nativeVlan : null, allowedVlans: allowed });
  }
  const routedIfs = new Set((r.addresses ?? []).map((a) => a.ifIndex).filter(Number.isInteger));

  const interfaces = (r.interfaces ?? []).map((i) => {
    const s = stack.get(i.index) ?? { parentIndex: null, members: [], aggregateIndex: null };
    const hinted = INTERFACE_CLASSES.includes(i.classHint);
    const cls = hinted ? i.classHint : refineClass(base.get(i.index).class, s.parentIndex, base);
    const bridgePort = ifToPort.get(i.index) ?? null;
    let mode = null;
    if (modes.has(i.index)) mode = modes.get(i.index);
    else if (bridgePort !== null) mode = UNKNOWN_MODE;
    else if ((cls === 'physical' || cls === 'aggregate' || cls === 'logical') && routedIfs.has(i.index)) mode = { mode: 'routed', nativeVlan: null, allowedVlans: null };
    return {
      index: i.index,
      name: i.name ?? null,
      descr: i.descr ?? null,
      alias: i.alias ?? null,
      ifType: i.type ?? null,
      class: cls,
      parentIndex: s.parentIndex,
      members: s.members,
      aggregateIndex: s.aggregateIndex,
      adminStatus: i.adminStatus ?? null,
      operStatus: i.operStatus ?? null,
      speedMbps: i.speedMbps ?? null,
      duplex: i.duplex ?? null,
      mtu: i.mtu ?? null,
      mac: i.mac ?? null,
      counters: i.counters ?? null,
      bridgePort,
      // null: no aplica (interfaz que no es puerto de bridge ni tiene dirección propia).
      mode: mode?.mode ?? null,
      nativeVlan: mode?.nativeVlan ?? null,
      allowedVlans: mode?.allowedVlans ?? null,
      zone: null,
    };
  });
  // La API completa y suma interfaces (15.9.3.1).
  const merged = mergeInterfaces(interfaces, ad?.interfaces ?? null);
  interfaces.length = 0;
  interfaces.push(...merged);
  const ifByIndex = new Map(interfaces.filter((i) => Number.isInteger(i.index)).map((i) => [i.index, i]));
  const apiByName = nameIndex(interfaces);
  /** Qué tomó cada bloque de la API: `from` es la ruta; `used`, si el bloque sale de ella. */
  const apiUse = {};
  const apiSource = (block) => (typeof ad?.sources?.[block] === 'string' ? ad.sources[block] : null);
  apiUse.device = ad ? { from: apiSource('system'), used: !r.system } : null;
  if (ad && Array.isArray(ad.interfaces)) apiUse.interfaces = { from: apiSource('interfaces'), used: !hasData(BLOCK_TABLES.interfaces, r.interfaces) };

  let fdbFromApi = false;
  const fdb = (r.fdb ?? [])
    .map((f) => {
      const status = fdbStatus(f.status ?? null);
      // El adaptador puede dar la interfaz directamente (por ejemplo, la de cada contexto de VLAN).
      const ifIndex = Number.isInteger(f.ifIndex) ? f.ifIndex : (portToIf.get(f.port) ?? null);
      return { mac: f.mac, vlan: f.vlan ?? null, fdbId: f.fdbId ?? null, port: f.port ?? null, ifIndex, status, locates: locates(status) };
    })
    .filter((f) => f.status !== 'invalid');
  if (ad && Array.isArray(ad.fdb)) {
    const snmpHas = hasData(['dot1qTpFdbTable', 'dot1dTpFdbTable'], r.fdb, 'fdb');
    apiUse.fdb = { from: apiSource('fdb'), used: !snmpHas };
    if (!snmpHas) {
      fdb.push(...apiFdb(ad.fdb, apiByName));
      fdbFromApi = true;
    }
  }

  const pvidPorts = new Map();
  for (const [port, vlan] of pvidOf) {
    if (!pvidPorts.has(vlan)) pvidPorts.set(vlan, []);
    pvidPorts.get(vlan).push(port);
  }
  const staticById = new Map((r.vlans ?? []).map((v) => [v.id, v]));
  const currentById = new Map((r.vlanCurrent ?? []).map((v) => [v.id, v]));
  const classes = vlanClasses({
    vlans: r.vlans ?? [],
    vlanCurrent: r.vlanCurrent ?? [],
    fdb,
    modes,
    read: {
      static: hasData(['dot1qVlanStaticTable'], r.vlans, 'vlans'),
      current: hasData(['dot1qVlanCurrentTable'], r.vlanCurrent, 'vlanCurrent'),
      fdb: hasData(['dot1qTpFdbTable', 'dot1dTpFdbTable'], r.fdb, 'fdb') || (fdbFromApi && fdb.length > 0),
    },
    inactive: INACTIVE_VLAN,
  });
  const vlans = classes.map((c) => {
    // Puertos: los configurados; si la VLAN no está configurada, los activos.
    const v = staticById.get(c.id) ?? currentById.get(c.id);
    const untagged = new Set(v?.untaggedPorts ?? []);
    return {
      id: c.id,
      name: c.name,
      untaggedPorts: [...untagged].sort((a, b) => a - b),
      taggedPorts: (v?.egressPorts ?? []).filter((p) => !untagged.has(p)).sort((a, b) => a - b),
      pvidPorts: (pvidPorts.get(c.id) ?? []).sort((a, b) => a - b),
      configured: c.configured,
      active: c.active,
      status: c.status,
      trunkInterfaces: c.trunkInterfaces,
      macCount: c.macCount,
      trafficObserved: c.trafficObserved,
    };
  });

  let routes = Array.isArray(r.routes) && hasData(['inetCidrRouteTable', 'ipCidrRouteTable'], r.routes)
    ? r.routes.map((x) => ({ dest: x.dest, prefix: x.prefix, nextHop: x.nextHop ?? null, ifIndex: x.ifIndex ?? null, type: x.type ?? null, proto: x.proto ?? null, metric: x.metric ?? null }))
    : null;
  if (ad && Array.isArray(ad.routes)) {
    apiUse.routes = { from: apiSource('routes'), used: routes === null };
    if (routes === null) routes = apiRoutes(ad.routes, apiByName);
  }

  // Vecinos LLDP y CDP en una sola lista. El puerto local de LLDP es un número propio de LLDP: se
  // asocia a una interfaz solo si su identificador o descripción coincide con el nombre de una.
  const lldpPorts = new Map((r.lldp?.ports ?? []).map((p) => [p.num, p]));
  const ifByName = new Map();
  for (const i of interfaces) for (const n of [i.name, i.descr]) if (n && !ifByName.has(n)) ifByName.set(n, i.index);
  const neighbors = [
    ...(r.lldp?.neighbors ?? []).map((n) => {
      const lp = lldpPorts.get(n.localPort);
      const localName = lp?.id ?? lp?.desc ?? null;
      const localIf = (lp && (ifByName.get(lp.id) ?? ifByName.get(lp.desc))) ?? null;
      return {
        protocol: 'lldp',
        localPort: n.localPort ?? null,
        localPortName: localName,
        localIfIndex: localIf,
        remoteChassisId: n.chassisId ?? null,
        remoteChassisIdSubtype: n.chassisIdSubtype ?? null,
        remoteName: n.sysName ?? null,
        remotePortId: n.portId ?? null,
        remotePortIdSubtype: n.portIdSubtype ?? null,
        remotePortDesc: n.portDesc ?? null,
        remoteDescr: n.sysDesc ?? null,
        capabilities: n.capsEnabled?.length ? n.capsEnabled : (n.capsSupported ?? []),
        platform: null,
        managementAddresses: n.managementAddresses ?? [],
      };
    }),
    ...(r.cdp ?? []).map((c) => ({
      protocol: 'cdp',
      localPort: null,
      localPortName: ifByIndex.get(c.ifIndex)?.name ?? ifByIndex.get(c.ifIndex)?.descr ?? null,
      localIfIndex: c.ifIndex ?? null,
      remoteChassisId: null,
      remoteChassisIdSubtype: null,
      remoteName: c.deviceId ?? null,
      remotePortId: c.devicePort ?? null,
      remotePortIdSubtype: null,
      remotePortDesc: null,
      remoteDescr: null,
      capabilities: c.capabilities ?? [],
      platform: c.platform ?? null,
      managementAddresses: c.address ? [c.address] : [],
    })),
  ];
  // Vecinos de una tabla propia del fabricante (15.5, por ejemplo la de RouterOS). Si el mismo
  // vecino ya está por LLDP (misma MAC de chasis), no se repite.
  const lldpChassis = new Set(neighbors.filter((n) => n.protocol === 'lldp' && n.remoteChassisIdSubtype === 'macAddress').map((n) => n.remoteChassisId));
  for (const n of Array.isArray(r.vendorNeighbors) ? r.vendorNeighbors : []) {
    if (!n || typeof n.protocol !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(n.protocol)) continue;
    if (n.remoteChassisId && lldpChassis.has(n.remoteChassisId)) continue;
    neighbors.push({
      protocol: n.protocol,
      localPort: null,
      localPortName: n.localIfIndex !== undefined && ifByIndex.has(n.localIfIndex) ? (ifByIndex.get(n.localIfIndex).name ?? ifByIndex.get(n.localIfIndex).descr) : null,
      localIfIndex: Number.isInteger(n.localIfIndex) && ifByIndex.has(n.localIfIndex) ? n.localIfIndex : null,
      remoteChassisId: n.remoteChassisId ?? null,
      remoteChassisIdSubtype: n.remoteChassisId ? 'macAddress' : null,
      remoteName: n.remoteName ?? null,
      remotePortId: null,
      remotePortIdSubtype: null,
      remotePortDesc: null,
      remoteDescr: n.remoteDescr ?? null,
      capabilities: [],
      platform: n.platform ?? null,
      managementAddresses: Array.isArray(n.managementAddresses) ? n.managementAddresses : [],
    });
  }

  if (ad && Array.isArray(ad.neighbors)) {
    const snmpHas = hasData(BLOCK_TABLES.neighbors, [...(r.lldp?.neighbors ?? []), ...(r.cdp ?? [])], 'neighbors') || (Array.isArray(r.vendorNeighbors) && r.vendorNeighbors.length > 0);
    apiUse.neighbors = { from: apiSource('neighbors'), used: !snmpHas };
    if (!snmpHas) neighbors.push(...apiNeighbors(ad.neighbors, apiByName));
  }

  const apiVendor = apiAdapter?.vendor && ad ? { value: apiAdapter.vendor, source: apiSource('system') ?? `api:${apiAdapter.api?.routes?.[0]?.path ?? '/'}` } : null;
  const identity = identify(reading ? r : null, { apiHints: ad?.identityHints ?? [], apiVendor });
  const value = (f) => identity[f]?.value ?? null;

  let addresses = (r.addresses ?? []).map((a) => ({ ip: a.ip, prefix: a.prefix ?? null, ifIndex: a.ifIndex ?? null }));
  if (ad && Array.isArray(ad.interfaces)) {
    const fromApi = apiAddresses(ad.interfaces, apiByName);
    const snmpHas = hasData(BLOCK_TABLES.addresses, r.addresses);
    if (fromApi.length) apiUse.addresses = { from: apiSource('interfaces'), used: !snmpHas };
    if (!snmpHas) addresses = fromApi;
  }
  let arp = (r.arp ?? []).map((a) => ({ ip: a.ip, mac: a.mac, ifIndex: a.ifIndex ?? null, type: a.type ?? null }));
  if (ad && Array.isArray(ad.arp)) {
    const snmpHas = hasData(BLOCK_TABLES.arp, r.arp);
    apiUse.arp = { from: apiSource('arp'), used: !snmpHas };
    if (!snmpHas) arp = apiArp(ad.arp, apiByName);
  }
  const firewall = apiFirewall(ad);
  if (firewall) {
    // Direcciones de las interfaces según la propia API (15.10.1): relacionan las zonas con los segmentos
    // aunque el bloque de direcciones salga de SNMP (A-D2).
    firewall.addresses = Array.isArray(ad.interfaces) ? apiAddresses(ad.interfaces, apiByName).map((x) => ({ ip: x.ip, prefix: x.prefix, interface: x.interface })) : [];
    functions.push('firewall');
    apiUse.firewall = { from: firewall.sources, used: true };
  }
  // Un equipo leído solo por API que enruta (tiene rutas no conectadas) también es router.
  if (apiOnly && (routes ?? []).some((x) => x.proto && x.proto !== 'connected' && x.proto !== 'local')) functions.push('router');
  const unified = {
    schema: UNIFIED_SCHEMA,
    ip,
    observedAt,
    readingStatus: reading ? (r.status ?? null) : null,
    adapter,
    // Qué lecturas dieron el modelo (15.9.3.1): la SNMP, la de API o las dos.
    readings: {
      snmp: reading ? { observedAt: observedAt ?? null, status: r.status ?? null } : null,
      api: ad ? { runId: api.runId ?? null, observedAt: api.observedAt ?? null, status: ad.status ?? null, version: ad.version ?? null, port: ad.port ?? null, adapter: apiAdapterId, vdom: ad.system?.vdom ?? null, notes: Array.isArray(ad.notes) ? ad.notes : [] } : null,
    },
    device: {
      name: r.system?.name ?? ad?.system?.name ?? null,
      descr: r.system?.descr ?? null,
      location: r.system?.location ?? null,
      objectId: r.system?.objectId ?? null,
      enterprise: r.system?.enterprise ?? null,
      upTimeTicks: r.system?.upTimeTicks ?? null,
      // Identificación (15.3): el valor de cada campo y, en `identity`, su fuente y certeza.
      vendor: value('vendor'),
      model: value('model'),
      firmware: value('firmware'),
      os: value('os'),
      serial: value('serial'),
      identity,
      functions: uniq(functions),
      // Datos propios del fabricante que no tienen lugar en el modelo común (15.5): por ejemplo, el
      // modo de alta disponibilidad y la cantidad de VDOM de un FortiGate.
      vendorDetails: r.vendorDetails && typeof r.vendorDetails === 'object' ? r.vendorDetails : null,
      chassisMac: r.bridge?.address ?? (r.lldp?.local?.chassisIdSubtype === 'macAddress' ? r.lldp.local.chassisId : null),
      lldpChassisId: r.lldp?.local?.chassisId ?? null,
    },
    interfaces,
    addresses,
    arp,
    vlans,
    fdb,
    // Antigüedad de la tabla de reenvío (§6.3): la fecha de la lectura y si ya es histórica.
    fdbAge: forwardingAge(fdbFromApi ? (api.observedAt ?? null) : observedAt, { now, staleDays }),
    neighbors,
    routes,
    routing: routingSummary(routes, addresses),
    firewall,
    // SSID de los AP administrados según la API (15.10.2): nombre, VLAN y aislamiento entre clientes.
    ssids: Array.isArray(ad?.ssids) ? ad.ssids : null,
    capabilities: capabilityProfile(apiOnly ? { status: 'none' } : r, { adapter: reg.get(adapter.id), apiCredential: apiCredential instanceof Set ? apiCredential.has(adapter.id) : Boolean(apiCredential), api, apiAdapter }),
    provenance: provenance(r, adapter.id, Object.fromEntries(Object.entries(apiUse).filter(([, v]) => v))),
  };
  unified.findings = deviceFindings(unified);
  return unified;
}
