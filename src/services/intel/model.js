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
 */
import { capabilityProfile } from './capabilities.js';
import { identify } from './identify.js';
import { createRegistry } from './registry.js';

let defaultRegistry = null;

export const UNIFIED_SCHEMA = 1;

/** Bloques del modelo y las tablas de las que sale cada uno. */
const BLOCK_TABLES = Object.freeze({
  interfaces: ['ifTable', 'ifXTable'],
  addresses: ['ipAddressTable', 'ipAddrTable'],
  arp: ['ipNetToPhysicalTable', 'ipNetToMediaTable'],
  vlans: ['dot1qVlanStaticTable', 'dot1qVlanCurrentTable', 'dot1qPortVlanTable'],
  fdb: ['dot1dBasePortTable', 'dot1qTpFdbTable', 'dot1dTpFdbTable'],
  neighbors: ['lldpLocPortTable', 'lldpPortConfigTable', 'lldpRemTable', 'lldpRemManAddrTable', 'cdpCacheTable'],
});
export const UNIFIED_BLOCKS = Object.freeze(['device', ...Object.keys(BLOCK_TABLES), 'routes', 'firewall']);

/** MIB de cada tabla estándar (para la procedencia). */
const TABLE_MIB = Object.freeze({
  ifTable: 'IF-MIB',
  ifXTable: 'IF-MIB',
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

/**
 * Clase de una interfaz según `ifType` (IANAifType-MIB). Es una inferencia por el tipo: un
 * adaptador puede precisarla (por ejemplo, las unidades lógicas de Junos) desde 15.5.
 */
const IF_CLASS = Object.freeze({
  6: 'physical', // ethernetCsmacd
  62: 'physical', // fastEther
  69: 'physical', // fastEtherFX
  117: 'physical', // gigabitEthernet
  71: 'physical', // ieee80211 (radio)
  24: 'loopback', // softwareLoopback
  53: 'virtual', // propVirtual
  135: 'vlan', // l2vlan
  136: 'vlan', // l3ipvlan
  161: 'aggregate', // ieee8023adLag
  131: 'tunnel', // tunnel
  150: 'tunnel', // mplsTunnel
  23: 'virtual', // ppp
  209: 'bridge', // bridge
});
export const INTERFACE_CLASSES = Object.freeze(['physical', 'loopback', 'virtual', 'vlan', 'aggregate', 'tunnel', 'bridge', 'other']);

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
  out.routes = { status: 'not-read', sources: [] };
  out.firewall = { status: 'not-read', sources: [] };
  return out;
}

const uniq = (list) => [...new Set(list)];

/**
 * @param {object} reading  `data` de una observación SNMP
 * @param {{ ip?: string|null, observedAt?: string|null, registry?: object, apiCredential?: boolean }} [o]
 */
export function toUnified(reading, { ip = null, observedAt = null, registry = null, apiCredential = false } = {}) {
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

  const interfaces = (r.interfaces ?? []).map((i) => ({
    index: i.index,
    name: i.name ?? null,
    descr: i.descr ?? null,
    alias: i.alias ?? null,
    ifType: i.type ?? null,
    class: i.type === null || i.type === undefined ? null : (IF_CLASS[i.type] ?? 'other'),
    parentIndex: null,
    adminStatus: i.adminStatus ?? null,
    operStatus: i.operStatus ?? null,
    speedMbps: i.speedMbps ?? null,
    duplex: null,
    mtu: null,
    mac: i.mac ?? null,
    counters: null,
    bridgePort: ifToPort.get(i.index) ?? null,
    mode: null,
    nativeVlan: null,
    allowedVlans: null,
    zone: null,
  }));
  const ifByIndex = new Map(interfaces.map((i) => [i.index, i]));

  const pvidPorts = new Map();
  for (const p of r.pvids ?? []) {
    if (!Number.isInteger(p.vlan)) continue;
    if (!pvidPorts.has(p.vlan)) pvidPorts.set(p.vlan, []);
    pvidPorts.get(p.vlan).push(p.port);
  }
  const vlans = (r.vlans ?? []).map((v) => {
    const untagged = new Set(v.untaggedPorts ?? []);
    return {
      id: v.id,
      name: v.name ?? null,
      untaggedPorts: [...untagged].sort((a, b) => a - b),
      taggedPorts: (v.egressPorts ?? []).filter((p) => !untagged.has(p)).sort((a, b) => a - b),
      pvidPorts: (pvidPorts.get(v.id) ?? []).sort((a, b) => a - b),
      // Las clases de la §6.2 (activa, con tráfico observado) las calcula el analizador (15.4).
      active: null,
    };
  });

  const fdb = (r.fdb ?? []).map((f) => ({
    mac: f.mac,
    vlan: f.vlan ?? null,
    fdbId: f.fdbId ?? null,
    port: f.port ?? null,
    ifIndex: portToIf.get(f.port) ?? null,
    status: f.status ?? null,
  }));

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

  return {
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
    addresses: (r.addresses ?? []).map((a) => ({ ip: a.ip, prefix: a.prefix ?? null, ifIndex: a.ifIndex ?? null })),
    arp: (r.arp ?? []).map((a) => ({ ip: a.ip, mac: a.mac, ifIndex: a.ifIndex ?? null, type: a.type ?? null })),
    vlans,
    fdb,
    neighbors,
    routes: null,
    firewall: null,
    capabilities: capabilityProfile(r, { adapter: reg.get(adapter.id), apiCredential }),
    provenance: provenance(r, adapter.id),
  };
}
