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
 */
import { capabilityProfile } from './capabilities.js';
import { deviceFindings } from './findings.js';
import { fdbStatus, forwardingAge, locates } from './forwarding.js';
import { identify } from './identify.js';
import { classOfType, refineClass, stackRelations } from './interfaces.js';
import { createRegistry } from './registry.js';
import { routingSummary } from './routes.js';
import { portMembership, portMode, vlanClasses } from './vlans.js';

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

function provenance(reading, adapterId) {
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
  for (const [block, keys] of Object.entries(BLOCK_TABLES)) {
    const sources = [...new Set(keys.filter((k) => tables[k]?.status === 'ok' || tables[k]?.status === 'truncated').map((k) => `snmp:${TABLE_MIB[k]}`))];
    out[block] = { status: blockStatus(tables, keys), sources };
  }
  // Tablas propias del adaptador (las que no son estándar): se informan aparte.
  const own = Object.entries(tables).filter(([k]) => !TABLE_MIB[k] && k !== 'adapterScalars');
  if (own.length) out.adapterTables = { adapter: adapterId, tables: Object.fromEntries(own.map(([k, t]) => [k, t.status])) };
  out.firewall = { status: 'not-read', sources: [] };
  return out;
}

const uniq = (list) => [...new Set(list)];

/**
 * @param {object} reading  `data` de una observación SNMP
 * @param {{ ip?: string|null, observedAt?: string|null, registry?: object, apiCredential?: boolean,
 *   now?: number|null, staleDays?: number }} [o]  `now` (milisegundos) y `staleDays` (N-D7) para la
 *   antigüedad de la tabla de reenvío; sin `now` no se calcula
 */
export function toUnified(reading, { ip = null, observedAt = null, registry = null, apiCredential = false, now = null, staleDays } = {}) {
  const r = reading ?? {};
  const reg = registry ?? (defaultRegistry ??= createRegistry());
  const adapter = r.adapter
    ? { id: r.adapter.id, name: r.adapter.name, version: r.adapter.version, ...(r.adapter.fallback ? { fallback: r.adapter.fallback } : {}) }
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
  const hasData = (keys, list) => (r.tables ? keys.some((k) => r.tables[k]?.status === 'ok') : (list?.length ?? 0) > 0);

  // Interfaces: clase por ifType y por la pila (§6.1).
  const base = new Map((r.interfaces ?? []).map((i) => [i.index, { class: classOfType(i.type) }]));
  const stack = stackRelations(r.ifStack ?? [], base);

  // VLAN por puerto de bridge y modo de cada puerto (§6.2).
  const pvidOf = new Map((r.pvids ?? []).filter((p) => Number.isInteger(p.vlan)).map((p) => [p.port, p.vlan]));
  const membership = portMembership(r);
  const modes = new Map();
  for (const p of bridgePorts) modes.set(p.port, membership.source ? portMode(membership.ports.get(p.port), pvidOf.get(p.port) ?? null) : { mode: 'unknown', nativeVlan: null, allowedVlans: null });
  const routedIfs = new Set((r.addresses ?? []).map((a) => a.ifIndex).filter(Number.isInteger));

  const interfaces = (r.interfaces ?? []).map((i) => {
    const s = stack.get(i.index) ?? { parentIndex: null, members: [], aggregateIndex: null };
    const cls = refineClass(base.get(i.index).class, s.parentIndex, base);
    const bridgePort = ifToPort.get(i.index) ?? null;
    let mode = null;
    if (bridgePort !== null) mode = modes.get(bridgePort) ?? { mode: 'unknown', nativeVlan: null, allowedVlans: null };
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
  const ifByIndex = new Map(interfaces.map((i) => [i.index, i]));

  const fdb = (r.fdb ?? [])
    .map((f) => {
      const status = fdbStatus(f.status ?? null);
      return { mac: f.mac, vlan: f.vlan ?? null, fdbId: f.fdbId ?? null, port: f.port ?? null, ifIndex: portToIf.get(f.port) ?? null, status, locates: locates(status) };
    })
    .filter((f) => f.status !== 'invalid');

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
      static: hasData(['dot1qVlanStaticTable'], r.vlans),
      current: hasData(['dot1qVlanCurrentTable'], r.vlanCurrent),
      fdb: hasData(['dot1qTpFdbTable', 'dot1dTpFdbTable'], r.fdb),
    },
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
      trunkPorts: c.trunkPorts,
      macCount: c.macCount,
      trafficObserved: c.trafficObserved,
    };
  });

  const routes = Array.isArray(r.routes) && hasData(['inetCidrRouteTable', 'ipCidrRouteTable'], r.routes)
    ? r.routes.map((x) => ({ dest: x.dest, prefix: x.prefix, nextHop: x.nextHop ?? null, ifIndex: x.ifIndex ?? null, type: x.type ?? null, proto: x.proto ?? null, metric: x.metric ?? null }))
    : null;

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

  const identity = identify(r);
  const value = (f) => identity[f]?.value ?? null;

  const addresses = (r.addresses ?? []).map((a) => ({ ip: a.ip, prefix: a.prefix ?? null, ifIndex: a.ifIndex ?? null }));
  const unified = {
    schema: UNIFIED_SCHEMA,
    ip,
    observedAt,
    readingStatus: r.status ?? null,
    adapter,
    device: {
      name: r.system?.name ?? null,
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
      chassisMac: r.bridge?.address ?? (r.lldp?.local?.chassisIdSubtype === 'macAddress' ? r.lldp.local.chassisId : null),
      lldpChassisId: r.lldp?.local?.chassisId ?? null,
    },
    interfaces,
    addresses,
    arp: (r.arp ?? []).map((a) => ({ ip: a.ip, mac: a.mac, ifIndex: a.ifIndex ?? null, type: a.type ?? null })),
    vlans,
    fdb,
    // Antigüedad de la tabla de reenvío (§6.3): la fecha de la lectura y si ya es histórica.
    fdbAge: forwardingAge(observedAt, { now, staleDays }),
    neighbors,
    routes,
    routing: routingSummary(routes, addresses),
    firewall: null,
    capabilities: capabilityProfile(r, { adapter: reg.get(adapter.id), apiCredential }),
    provenance: provenance(r, adapter.id),
  };
  unified.findings = deviceFindings(unified);
  return unified;
}
