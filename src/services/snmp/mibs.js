/**
 * MIB estándar que lee V-RAPTOR (fase 12, bloque 11, especificación §4) e interpretación pura
 * de los valores leídos. Sin red ni Electron: se prueba con valores de muestra.
 *
 * Qué se lee: SNMPv2-MIB (sin sysContact), IF-MIB, IP-MIB, BRIDGE-MIB, Q-BRIDGE-MIB, LLDP-MIB y
 * la tabla de CDP. Desde la fase 15 (bloque 15.3, N-D3) también ENTITY-MIB (modelo, versiones y
 * número de serie) y la configuración de LLDP por puerto. Desde 15.4: MTU, contadores (64 bits con
 * respaldo de 32), errores y descartes, `ifStackTable`, dúplex (EtherLike-MIB), las VLAN activas
 * con sus puertos y las rutas (IP-FORWARD-MIB). Las MIB propias de cada fabricante las suma su
 * adaptador (services/intel/adapters).
 *
 * Cada objeto que el equipo no tiene se informa como "no disponible", no como error: los
 * agentes de equipos de gama baja suelen tener tablas vacías o incompletas (riesgo 1).
 */
import { canonicalIp, maskToPrefix } from '../../core/cidr.js';
import { normalizeMac } from '../network-info/parse.js';

/* ---------------------------------------------------------------- OID */

const SYSTEM = '1.3.6.1.2.1.1';
export const SCALARS = Object.freeze({
  sysDescr: `${SYSTEM}.1.0`,
  sysObjectID: `${SYSTEM}.2.0`,
  sysUpTime: `${SYSTEM}.3.0`,
  sysName: `${SYSTEM}.5.0`,
  sysLocation: `${SYSTEM}.6.0`,
  sysServices: `${SYSTEM}.7.0`,
  ipForwarding: '1.3.6.1.2.1.4.1.0',
  dot1dBaseBridgeAddress: '1.3.6.1.2.1.17.1.1.0',
  dot1dBaseNumPorts: '1.3.6.1.2.1.17.1.2.0',
  lldpLocChassisIdSubtype: '1.0.8802.1.1.2.1.3.1.0',
  lldpLocChassisId: '1.0.8802.1.1.2.1.3.2.0',
  lldpLocSysName: '1.0.8802.1.1.2.1.3.3.0',
  // Cantidad de rutas (IP-FORWARD-MIB): si supera MAX_ROUTES, la tabla no se lee (§6.4).
  inetCidrRouteNumber: '1.3.6.1.2.1.4.24.6.0',
  ipCidrRouteNumber: '1.3.6.1.2.1.4.24.3.0',
});

/**
 * Máximo de rutas que se leen de un equipo. Una tabla más grande (por ejemplo, la de Internet
 * completa por BGP) no se lee: queda salteada, con la cantidad que informó el equipo (§6.4).
 */
export const MAX_ROUTES = 2000;

const IF_ENTRY = '1.3.6.1.2.1.2.2.1';
const IFX_ENTRY = '1.3.6.1.2.1.31.1.1.1';
const IF_STACK_ENTRY = '1.3.6.1.2.1.31.1.2.1';
const DOT3_STATS_ENTRY = '1.3.6.1.2.1.10.7.2.1';
const IP_ADDRESS_ENTRY = '1.3.6.1.2.1.4.34.1';
const IP_ADDR_ENTRY = '1.3.6.1.2.1.4.20.1';
const IP_NET_TO_PHYSICAL_ENTRY = '1.3.6.1.2.1.4.35.1';
const IP_NET_TO_MEDIA_ENTRY = '1.3.6.1.2.1.4.22.1';
const BASE_PORT_ENTRY = '1.3.6.1.2.1.17.1.4.1';
const TP_FDB_ENTRY = '1.3.6.1.2.1.17.4.3.1';
const Q_TP_FDB_ENTRY = '1.3.6.1.2.1.17.7.1.2.2.1';
const Q_VLAN_CURRENT_ENTRY = '1.3.6.1.2.1.17.7.1.4.2.1';
const Q_VLAN_STATIC_ENTRY = '1.3.6.1.2.1.17.7.1.4.3.1';
const Q_PORT_VLAN_ENTRY = '1.3.6.1.2.1.17.7.1.4.5.1';
const LLDP_PORT_CONFIG_ENTRY = '1.0.8802.1.1.2.1.1.6.1';
const LLDP_LOC_PORT_ENTRY = '1.0.8802.1.1.2.1.3.7.1';
const LLDP_REM_ENTRY = '1.0.8802.1.1.2.1.4.1.1';
const LLDP_REM_MAN_ADDR_ENTRY = '1.0.8802.1.1.2.1.4.2.1';
const CDP_CACHE_ENTRY = '1.3.6.1.4.1.9.9.23.1.2.1.1';
const ENT_PHYSICAL_ENTRY = '1.3.6.1.2.1.47.1.1.1.1';
const INET_CIDR_ROUTE_ENTRY = '1.3.6.1.2.1.4.24.7.1';
const IP_CIDR_ROUTE_ENTRY = '1.3.6.1.2.1.4.24.4.1';

const cols = (entry, map) => Object.freeze(Object.fromEntries(Object.entries(map).map(([k, n]) => [k, `${entry}.${n}`])));

/**
 * Tablas, en el orden en que se leen. Solo las columnas que se usan (menos carga en el equipo).
 * `fallbackFor`: se lee solo si la tabla indicada quedó vacía (tablas antiguas de IP-MIB).
 * `skipIfData`: no se lee si la tabla indicada tiene datos (la de reenvío de Q-BRIDGE ya
 * incluye la de BRIDGE con la VLAN).
 * `last`: se lee al final, después de las tablas del adaptador (las rutas pueden ser muchas y
 * agotar el límite de valores). `rowCountScalar`: escalar con la cantidad de filas; si supera
 * `maxRows`, la tabla no se lee.
 */
export const TABLES = Object.freeze([
  { key: 'ifTable', columns: cols(IF_ENTRY, { descr: 2, type: 3, mtu: 4, speed: 5, physAddress: 6, adminStatus: 7, operStatus: 8, inDiscards: 13, inErrors: 14, outDiscards: 19, outErrors: 20 }) },
  { key: 'ifXTable', columns: cols(IFX_ENTRY, { name: 1, highSpeed: 15, alias: 18 }) },
  // Contadores de 64 bits (ifXTable) y, si el equipo no los tiene, los de 32 bits (ifTable).
  { key: 'ifHCCounters', columns: cols(IFX_ENTRY, { inOctets: 6, inUcast: 7, inMcast: 8, inBcast: 9, outOctets: 10, outUcast: 11, outMcast: 12, outBcast: 13 }) },
  { key: 'ifCounters', fallbackFor: 'ifHCCounters', columns: cols(IF_ENTRY, { inOctets: 10, inUcast: 11, inNUcast: 12, outOctets: 16, outUcast: 17, outNUcast: 18 }) },
  { key: 'ifStackTable', columns: cols(IF_STACK_ENTRY, { status: 3 }) },
  { key: 'dot3StatsTable', columns: cols(DOT3_STATS_ENTRY, { duplex: 19 }) },
  { key: 'ipAddressTable', columns: cols(IP_ADDRESS_ENTRY, { ifIndex: 3, type: 4, prefix: 5 }) },
  { key: 'ipAddrTable', fallbackFor: 'ipAddressTable', columns: cols(IP_ADDR_ENTRY, { ifIndex: 2, netMask: 3 }) },
  { key: 'ipNetToPhysicalTable', columns: cols(IP_NET_TO_PHYSICAL_ENTRY, { physAddress: 4, type: 6 }) },
  { key: 'ipNetToMediaTable', fallbackFor: 'ipNetToPhysicalTable', columns: cols(IP_NET_TO_MEDIA_ENTRY, { physAddress: 2, type: 4 }) },
  { key: 'dot1dBasePortTable', columns: cols(BASE_PORT_ENTRY, { ifIndex: 2 }) },
  { key: 'dot1qVlanStaticTable', columns: cols(Q_VLAN_STATIC_ENTRY, { name: 1, egressPorts: 2, untaggedPorts: 4 }) },
  // RFC 4363: dot1qVlanFdbId es la columna 3 (hasta 1.5.0 se leía por error la 4).
  { key: 'dot1qVlanCurrentTable', columns: cols(Q_VLAN_CURRENT_ENTRY, { fdbId: 3, egressPorts: 4, untaggedPorts: 5, status: 6 }) },
  { key: 'dot1qPortVlanTable', columns: cols(Q_PORT_VLAN_ENTRY, { pvid: 1 }) },
  { key: 'dot1qTpFdbTable', columns: cols(Q_TP_FDB_ENTRY, { port: 2, status: 3 }) },
  { key: 'dot1dTpFdbTable', skipIfData: 'dot1qTpFdbTable', columns: cols(TP_FDB_ENTRY, { port: 2, status: 3 }) },
  { key: 'lldpLocPortTable', columns: cols(LLDP_LOC_PORT_ENTRY, { idSubtype: 2, id: 3, desc: 4 }) },
  { key: 'lldpPortConfigTable', columns: cols(LLDP_PORT_CONFIG_ENTRY, { adminStatus: 2 }) },
  { key: 'lldpRemTable', columns: cols(LLDP_REM_ENTRY, { chassisIdSubtype: 4, chassisId: 5, portIdSubtype: 6, portId: 7, portDesc: 8, sysName: 9, sysDesc: 10, capsSupported: 11, capsEnabled: 12 }) },
  { key: 'lldpRemManAddrTable', columns: cols(LLDP_REM_MAN_ADDR_ENTRY, { ifSubtype: 3 }) },
  { key: 'cdpCacheTable', columns: cols(CDP_CACHE_ENTRY, { addressType: 3, address: 4, deviceId: 6, devicePort: 7, platform: 8, capabilities: 9 }) },
  // ENTITY-MIB (N-D3): sin entPhysicalAlias ni entPhysicalAssetID, que escribe el administrador.
  { key: 'entPhysicalTable', columns: cols(ENT_PHYSICAL_ENTRY, { descr: 2, containedIn: 4, class: 5, name: 7, hardwareRev: 8, firmwareRev: 9, softwareRev: 10, serial: 11, mfgName: 12, model: 13 }) },
  // Rutas (IP-FORWARD-MIB, RFC 4292): la tabla actual y, si no tiene datos, la anterior (solo IPv4).
  { key: 'inetCidrRouteTable', last: true, rowCountScalar: 'inetCidrRouteNumber', maxRows: MAX_ROUTES, columns: cols(INET_CIDR_ROUTE_ENTRY, { ifIndex: 7, type: 8, proto: 9, metric1: 12 }) },
  { key: 'ipCidrRouteTable', last: true, fallbackFor: 'inetCidrRouteTable', rowCountScalar: 'ipCidrRouteNumber', maxRows: MAX_ROUTES, columns: cols(IP_CIDR_ROUTE_ENTRY, { ifIndex: 5, type: 6, proto: 7, metric1: 11 }) },
]);

/* ---------------------------------------------------------------- valores */

const MAX_TEXT = 512;

/** OCTET STRING (hex) → texto si es UTF-8 imprimible; si no, null. */
export function octetsToText(hex) {
  if (typeof hex !== 'string' || hex.length === 0) return hex === '' ? '' : null;
  const buf = Buffer.from(hex, 'hex');
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf).replace(/\0+$/, '');
  if (text.includes('�') || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text)) return null;
  return text.trim().slice(0, MAX_TEXT);
}

/** Texto legible o, si no lo es, la representación hexadecimal con dos puntos. */
const textOrHex = (hex) => (typeof hex === 'string' ? (octetsToText(hex) ?? hexColons(hex)) : null);
const hexColons = (hex) => hex.toUpperCase().match(/../g)?.join(':') ?? '';

/** OCTET STRING de 6 bytes → MAC normalizada (AA:BB:CC:DD:EE:FF); si no, null. */
export const octetsToMac = (hex) => (typeof hex === 'string' && hex.length === 12 ? normalizeMac(hex) : null);

/** Bytes de una dirección (4 u 16) → IP en formato canónico. */
export function bytesToIp(bytes) {
  if (bytes.length === 4) return bytes.join('.');
  if (bytes.length === 16) {
    const groups = [];
    for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
    return canonicalIp(groups.join(':'));
  }
  return null;
}

/** PortList (Q-BRIDGE-MIB): bit más significativo del primer octeto = puerto 1. */
export function portListToPorts(hex) {
  if (typeof hex !== 'string') return [];
  const out = [];
  const buf = Buffer.from(hex, 'hex');
  for (let i = 0; i < buf.length; i++) for (let b = 0; b < 8; b++) if (buf[i] & (0x80 >> b)) out.push(i * 8 + b + 1);
  return out;
}

const num = (v) => (v && (v.type === 'integer' || v.type === 'gauge' || v.type === 'counter' || v.type === 'timeticks') ? v.value : null);
/** Contador (32 o 64 bits) como texto decimal: un Counter64 no entra exacto en un número de JS. */
const counter = (v) => (v && (v.type === 'counter' || v.type === 'counter64') && /^\d+$/.test(String(v.value)) ? String(v.value) : null);
/** Suma de contadores en texto decimal; null si falta alguno. */
const sumCounters = (...list) => (list.every((x) => x !== null) ? list.reduce((a, x) => a + BigInt(x), 0n).toString() : null);
const present = (v) => v && v.type !== 'noSuchObject' && v.type !== 'noSuchInstance' && v.type !== 'endOfMibView';

/** Índice de una fila: los componentes del OID que siguen a la columna. */
const indexOf = (columnOid, oid) => oid.slice(columnOid.length + 1).split('.').map(Number);

/** Agrupa las columnas leídas por índice de fila: Map<índice, { columna: valor }>. */
function rowsOf(table, walks) {
  const rows = new Map();
  for (const [name, oid] of Object.entries(table.columns)) {
    for (const v of walks[oid]?.values ?? []) {
      const key = v.oid.slice(oid.length + 1);
      if (!rows.has(key)) rows.set(key, { index: indexOf(oid, v.oid) });
      rows.get(key)[name] = v;
    }
  }
  return [...rows.values()];
}

/** Índice con dirección: tipo (1 IPv4, 2 IPv6, 3/4 con zona), longitud y bytes. */
function addressFromIndex(parts) {
  const [type, len, ...rest] = parts;
  if (!Number.isInteger(len) || rest.length < len) return null;
  const bytes = rest.slice(0, len);
  const ip = bytesToIp(type === 3 || type === 4 ? bytes.slice(0, type === 3 ? 4 : 16) : bytes);
  return ip ? { ip, rest: rest.slice(len) } : null;
}

const IF_STATUS = { 1: 'up', 2: 'down', 3: 'testing', 4: 'unknown', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown' };
const ARP_TYPE = { 1: 'other', 2: 'invalid', 3: 'dynamic', 4: 'static', 5: 'local' };
const FDB_STATUS = { 1: 'other', 2: 'invalid', 3: 'learned', 4: 'self', 5: 'mgmt' };
const CHASSIS_SUBTYPE = { 1: 'chassisComponent', 2: 'interfaceAlias', 3: 'portComponent', 4: 'macAddress', 5: 'networkAddress', 6: 'interfaceName', 7: 'local' };
const PORT_SUBTYPE = { 1: 'interfaceAlias', 2: 'portComponent', 3: 'macAddress', 4: 'networkAddress', 5: 'interfaceName', 6: 'agentCircuitId', 7: 'local' };
/** Capacidades LLDP (LldpSystemCapabilitiesMap, BITS): bit 0 = other … bit 7 = station. */
const LLDP_CAPS = ['other', 'repeater', 'bridge', 'wlanAccessPoint', 'router', 'telephone', 'docsisCableDevice', 'stationOnly'];

/** dot3StatsDuplexStatus (EtherLike-MIB, RFC 3635). */
const DUPLEX = { 1: 'unknown', 2: 'half', 3: 'full' };
/** dot1qVlanStatus (Q-BRIDGE-MIB, RFC 4363). */
const VLAN_STATUS = { 1: 'other', 2: 'permanent', 3: 'dynamicGvrp' };
/** inetCidrRouteType / ipCidrRouteType (RFC 4292). */
const ROUTE_TYPE = { 1: 'other', 2: 'reject', 3: 'local', 4: 'remote', 5: 'blackhole' };
/**
 * IANAipRouteProtocol (registro de IANA, revisión del 2016-04-25). `local` es la red de una
 * interfaz y `netmgmt` una ruta estática: se guardan como `connected` y `static` (§4).
 */
const ROUTE_PROTO = {
  1: 'other', 2: 'connected', 3: 'static', 4: 'icmp', 5: 'egp', 6: 'ggp', 7: 'hello', 8: 'rip', 9: 'isis', 10: 'esis',
  11: 'igrp', 12: 'bbnSpfIgp', 13: 'ospf', 14: 'bgp', 15: 'idpr', 16: 'eigrp', 17: 'dvmrp', 18: 'rpl', 19: 'dhcp',
};

/** lldpPortConfigAdminStatus: si el puerto envía o recibe LLDP. */
const LLDP_ADMIN = { 1: 'txOnly', 2: 'rxOnly', 3: 'txAndRx', 4: 'disabled' };
/** entPhysicalClass (ENTITY-MIB). */
const ENT_CLASS = { 1: 'other', 2: 'unknown', 3: 'chassis', 4: 'backplane', 5: 'container', 6: 'powerSupply', 7: 'fan', 8: 'sensor', 9: 'module', 10: 'port', 11: 'stack', 12: 'cpu' };
/** Clases de ENTITY-MIB que no se guardan: hay una por puerto o sensor y no identifican el equipo. */
const ENT_OMITTED = new Set(['port', 'sensor']);

/** Identificador LLDP según su subtipo: MAC, dirección de red o texto. */
function lldpId(subtype, hex) {
  if (subtype === 'macAddress') return octetsToMac(hex) ?? textOrHex(hex);
  if (subtype === 'networkAddress' && typeof hex === 'string') {
    const b = [...Buffer.from(hex, 'hex')];
    return bytesToIp(b.slice(1)) ?? textOrHex(hex); // primer octeto: familia IANA
  }
  return textOrHex(hex);
}

function capsList(hex) {
  if (typeof hex !== 'string') return [];
  const b = Buffer.from(hex, 'hex');
  return LLDP_CAPS.filter((_n, i) => b[0] & (0x80 >> i));
}

/** Capacidades de CDP (bits del entero de 32 bits, desde el menos significativo). */
const CDP_CAPS = ['router', 'transparentBridge', 'sourceRouteBridge', 'switch', 'host', 'igmp', 'repeater'];
function cdpCaps(hex) {
  if (typeof hex !== 'string' || hex.length !== 8) return [];
  const n = parseInt(hex, 16);
  return CDP_CAPS.filter((_c, i) => n & (1 << i));
}

/**
 * Auxiliares de lectura para los adaptadores de fabricante (15.5): agrupar filas de una tabla
 * declarada con columnas por OID, y convertir valores sin repetir las reglas de este archivo.
 */
export const snmpValues = Object.freeze({
  present,
  num,
  textOrHex,
  rowsOf,
  fdbStatus: (v) => FDB_STATUS[num(v)] ?? null,
  /** MAC de un índice de 6 componentes (por ejemplo, el de dot1dTpFdbTable). */
  macOfIndex: (index) => (Array.isArray(index) && index.length === 6 && index.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? normalizeMac(Buffer.from(index).toString('hex')) : null),
});

/* ---------------------------------------------------------------- interpretación */

/**
 * Interpreta lo leído de un equipo.
 * @param {{ scalars: Array<{oid,type,value}>, walks: Record<string, { values: Array<{oid,type,value}> }> }} raw
 *   `walks` por OID de columna.
 */
export function interpret({ scalars = [], walks = {} }) {
  const s = new Map(scalars.filter(present).map((v) => [v.oid, v]));
  const enterpriseOf = (oid) => {
    const m = /^1\.3\.6\.1\.4\.1\.(\d+)(\.|$)/.exec(oid ?? '');
    return m ? Number(m[1]) : null;
  };
  const objectId = s.get(SCALARS.sysObjectID)?.type === 'oid' ? s.get(SCALARS.sysObjectID).value : null;
  const system = {
    descr: textOrHex(s.get(SCALARS.sysDescr)?.value),
    objectId,
    // Número de empresa de IANA: se muestra como número, sin archivo de fabricantes (T-D2).
    enterprise: enterpriseOf(objectId),
    upTimeTicks: num(s.get(SCALARS.sysUpTime)),
    name: textOrHex(s.get(SCALARS.sysName)?.value),
    location: textOrHex(s.get(SCALARS.sysLocation)?.value),
    services: num(s.get(SCALARS.sysServices)),
  };
  const fwd = num(s.get(SCALARS.ipForwarding));
  const ipForwarding = fwd === 1 ? true : fwd === 2 ? false : null;

  const T = Object.fromEntries(TABLES.map((t) => [t.key, t]));
  const rows = (key) => rowsOf(T[key], walks);

  // Interfaces (IF-MIB). Velocidad: ifHighSpeed (Mbps) si existe; si no, ifSpeed (bit/s).
  const ifx = new Map(rows('ifXTable').map((r) => [r.index[0], r]));
  const hc = new Map(rows('ifHCCounters').map((r) => [r.index[0], r]));
  const c32 = new Map(rows('ifCounters').map((r) => [r.index[0], r]));
  const duplex = new Map(rows('dot3StatsTable').map((r) => [r.index[0], DUPLEX[num(r.duplex)] ?? null]));
  // Contadores acumulados desde el arranque del equipo (N-D7): 64 bits si los hay; si no, 32.
  const countersOf = (r) => {
    const h = hc.get(r.index[0]);
    const l = c32.get(r.index[0]);
    const base = { inErrors: counter(r.inErrors), outErrors: counter(r.outErrors), inDiscards: counter(r.inDiscards), outDiscards: counter(r.outDiscards) };
    let traffic = null;
    if (h && Object.keys(h).some((k) => k !== 'index' && counter(h[k]) !== null)) {
      traffic = {
        bits: 64,
        inOctets: counter(h.inOctets),
        outOctets: counter(h.outOctets),
        inPackets: sumCounters(counter(h.inUcast), counter(h.inMcast), counter(h.inBcast)),
        outPackets: sumCounters(counter(h.outUcast), counter(h.outMcast), counter(h.outBcast)),
      };
    } else if (l) {
      traffic = {
        bits: 32,
        inOctets: counter(l.inOctets),
        outOctets: counter(l.outOctets),
        inPackets: sumCounters(counter(l.inUcast), counter(l.inNUcast)),
        outPackets: sumCounters(counter(l.outUcast), counter(l.outNUcast)),
      };
    }
    if (!traffic && Object.values(base).every((x) => x === null)) return null;
    return { bits: null, inOctets: null, outOctets: null, inPackets: null, outPackets: null, ...traffic, ...base };
  };
  const interfaces = rows('ifTable').map((r) => {
    const x = ifx.get(r.index[0]) ?? {};
    const high = num(x.highSpeed);
    const speed = num(r.speed);
    const mtu = num(r.mtu);
    return {
      index: r.index[0],
      name: textOrHex(x.name?.value) ?? null,
      descr: textOrHex(r.descr?.value) ?? null,
      alias: textOrHex(x.alias?.value) || null,
      type: num(r.type),
      adminStatus: IF_STATUS[num(r.adminStatus)] ?? null,
      operStatus: IF_STATUS[num(r.operStatus)] ?? null,
      speedMbps: high ? high : speed !== null ? Math.round(speed / 1e6) : null,
      mac: octetsToMac(r.physAddress?.value),
      mtu: mtu !== null && mtu > 0 ? mtu : null,
      // null: el equipo no tiene EtherLike-MIB para esa interfaz (no se supone, §6.1).
      duplex: duplex.get(r.index[0]) ?? null,
      counters: countersOf(r),
    };
  });

  // ifStackTable: qué interfaz va sobre cuál. Solo las filas activas entre dos interfaces (el 0
  // marca el tope o la base de la pila).
  const ifStack = rows('ifStackTable')
    .filter((r) => num(r.status) === 1 && r.index.length === 2 && r.index[0] > 0 && r.index[1] > 0)
    .map((r) => ({ higher: r.index[0], lower: r.index[1] }));

  // Direcciones del equipo (IP-MIB): ipAddressTable o la antigua ipAddrTable.
  const addresses = [];
  for (const r of rows('ipAddressTable')) {
    const a = addressFromIndex(r.index);
    if (!a) continue;
    const prefixOid = r.prefix?.type === 'oid' ? r.prefix.value : null;
    const prefix = prefixOid && prefixOid !== '0.0' ? Number(prefixOid.split('.').at(-1)) : null;
    addresses.push({ ip: a.ip, prefix: Number.isInteger(prefix) ? prefix : null, ifIndex: num(r.ifIndex), type: num(r.type) });
  }
  if (addresses.length === 0) {
    for (const r of rows('ipAddrTable')) {
      const ip = r.index.length === 4 ? r.index.join('.') : null;
      const mask = r.netMask?.type === 'ip' ? r.netMask.value : null;
      const prefix = mask ? maskToPrefix(mask) : null;
      if (ip) addresses.push({ ip, prefix, ifIndex: num(r.ifIndex), type: 1 });
    }
  }

  // Tabla ARP/NDP del equipo (IP-MIB): ipNetToPhysicalTable o la antigua ipNetToMediaTable.
  const arp = [];
  for (const r of rows('ipNetToPhysicalTable')) {
    const [ifIndex, ...rest] = r.index;
    const a = addressFromIndex(rest);
    const mac = octetsToMac(r.physAddress?.value);
    if (a && mac) arp.push({ ifIndex, ip: a.ip, mac, type: ARP_TYPE[num(r.type)] ?? null });
  }
  if (arp.length === 0) {
    for (const r of rows('ipNetToMediaTable')) {
      const [ifIndex, ...ip4] = r.index;
      const mac = octetsToMac(r.physAddress?.value);
      if (ip4.length === 4 && mac) arp.push({ ifIndex, ip: ip4.join('.'), mac, type: ARP_TYPE[num(r.type)] ?? null });
    }
  }
  const usableArp = arp.filter((a) => a.type !== 'invalid');

  // Bridge (BRIDGE-MIB): puertos de bridge → ifIndex.
  const numPorts = num(s.get(SCALARS.dot1dBaseNumPorts));
  const bridgePorts = rows('dot1dBasePortTable').map((r) => ({ port: r.index[0], ifIndex: num(r.ifIndex) }));
  const bridge = numPorts !== null || bridgePorts.length > 0
    ? { address: octetsToMac(s.get(SCALARS.dot1dBaseBridgeAddress)?.value), numPorts, ports: bridgePorts }
    : null;

  // VLAN (Q-BRIDGE-MIB). La tabla de reenvío usa un FDB id; dot1qVlanCurrentTable da qué VLAN
  // usa cada FDB id. Sin esa tabla, la VLAN del FDB id no se conoce (vlan = null).
  const vlans = rows('dot1qVlanStaticTable').map((r) => ({
    id: r.index[0],
    name: textOrHex(r.name?.value) || null,
    egressPorts: portListToPorts(r.egressPorts?.value),
    untaggedPorts: portListToPorts(r.untaggedPorts?.value),
  }));
  // VLAN activas (dot1qVlanCurrentTable, índice TimeMark.VlanIndex): si hay más de una fila por
  // VLAN, vale la última.
  const current = new Map();
  for (const r of rows('dot1qVlanCurrentTable')) {
    const vlan = r.index[1];
    if (!Number.isInteger(vlan)) continue;
    current.set(vlan, {
      id: vlan,
      fdbId: num(r.fdbId),
      egressPorts: portListToPorts(r.egressPorts?.value),
      untaggedPorts: portListToPorts(r.untaggedPorts?.value),
      status: VLAN_STATUS[num(r.status)] ?? null,
    });
  }
  const vlanCurrent = [...current.values()].sort((a, b) => a.id - b.id);
  const fdbToVlans = new Map();
  for (const v of vlanCurrent) {
    if (v.fdbId === null) continue;
    if (!fdbToVlans.has(v.fdbId)) fdbToVlans.set(v.fdbId, new Set());
    fdbToVlans.get(v.fdbId).add(v.id);
  }
  const pvids = rows('dot1qPortVlanTable').map((r) => ({ port: r.index[0], vlan: num(r.pvid) }));

  // Tabla de reenvío: MAC aprendidas por puerto (con FDB id en Q-BRIDGE).
  const fdb = [];
  for (const r of rows('dot1qTpFdbTable')) {
    const [fdbId, ...macBytes] = r.index;
    if (macBytes.length !== 6) continue;
    const set = fdbToVlans.get(fdbId);
    fdb.push({
      mac: normalizeMac(Buffer.from(macBytes).toString('hex')),
      port: num(r.port),
      status: FDB_STATUS[num(r.status)] ?? null,
      fdbId,
      // Solo si dot1qVlanCurrentTable asocia ese FDB id a una única VLAN.
      vlan: set && set.size === 1 ? [...set][0] : null,
    });
  }
  if (fdb.length === 0) {
    for (const r of rows('dot1dTpFdbTable')) {
      if (r.index.length !== 6) continue;
      fdb.push({ mac: normalizeMac(Buffer.from(r.index).toString('hex')), port: num(r.port), status: FDB_STATUS[num(r.status)] ?? null, fdbId: null, vlan: null });
    }
  }

  // LLDP: puertos locales, vecinos y sus direcciones de administración.
  const locChassisSubtype = CHASSIS_SUBTYPE[num(s.get(SCALARS.lldpLocChassisIdSubtype))] ?? null;
  const lldpPorts = rows('lldpLocPortTable').map((r) => {
    const subtype = PORT_SUBTYPE[num(r.idSubtype)] ?? null;
    return { num: r.index[0], idSubtype: subtype, id: lldpId(subtype, r.id?.value), desc: textOrHex(r.desc?.value) || null };
  });
  const manAddrs = new Map();
  for (const r of rows('lldpRemManAddrTable')) {
    const [, localPort, remIndex, subtype, len, ...bytes] = r.index;
    if (!Number.isInteger(len) || bytes.length < len) continue;
    const ip = subtype === 1 || subtype === 2 ? bytesToIp(bytes.slice(0, len)) : null;
    if (!ip) continue;
    const key = `${localPort}.${remIndex}`;
    if (!manAddrs.has(key)) manAddrs.set(key, []);
    if (!manAddrs.get(key).includes(ip)) manAddrs.get(key).push(ip);
  }
  const neighbors = rows('lldpRemTable').map((r) => {
    const [, localPort, remIndex] = r.index;
    const chassisSubtype = CHASSIS_SUBTYPE[num(r.chassisIdSubtype)] ?? null;
    const portSubtype = PORT_SUBTYPE[num(r.portIdSubtype)] ?? null;
    return {
      localPort,
      remIndex,
      chassisIdSubtype: chassisSubtype,
      chassisId: lldpId(chassisSubtype, r.chassisId?.value),
      portIdSubtype: portSubtype,
      portId: lldpId(portSubtype, r.portId?.value),
      portDesc: textOrHex(r.portDesc?.value) || null,
      sysName: textOrHex(r.sysName?.value) || null,
      sysDesc: textOrHex(r.sysDesc?.value) || null,
      capsSupported: capsList(r.capsSupported?.value),
      capsEnabled: capsList(r.capsEnabled?.value),
      managementAddresses: manAddrs.get(`${localPort}.${remIndex}`) ?? [],
    };
  });
  const lldpPortConfig = rows('lldpPortConfigTable').map((r) => ({ num: r.index[0], adminStatus: LLDP_ADMIN[num(r.adminStatus)] ?? null }));
  const lldpLocal = s.has(SCALARS.lldpLocChassisId) || lldpPorts.length > 0
    ? { chassisIdSubtype: locChassisSubtype, chassisId: lldpId(locChassisSubtype, s.get(SCALARS.lldpLocChassisId)?.value), sysName: textOrHex(s.get(SCALARS.lldpLocSysName)?.value) || null }
    : null;

  // CDP (si el equipo lo publica).
  const cdp = rows('cdpCacheTable').map((r) => {
    const addr = r.addressType && num(r.addressType) === 1 && typeof r.address?.value === 'string' && r.address.value.length === 8 ? bytesToIp([...Buffer.from(r.address.value, 'hex')]) : null;
    return {
      ifIndex: r.index[0],
      deviceIndex: r.index[1],
      deviceId: textOrHex(r.deviceId?.value) || null,
      devicePort: textOrHex(r.devicePort?.value) || null,
      platform: textOrHex(r.platform?.value) || null,
      address: addr,
      capabilities: cdpCaps(r.capabilities?.value),
    };
  });

  // ENTITY-MIB: chasis, módulos, fuentes, etc. Los puertos y sensores se cuentan, no se guardan.
  const entityRows = rows('entPhysicalTable');
  const txt = (v) => textOrHex(v?.value) || null;
  const entities = [];
  let entitiesOmitted = 0;
  for (const r of entityRows) {
    const cls = ENT_CLASS[num(r.class)] ?? null;
    if (ENT_OMITTED.has(cls)) {
      entitiesOmitted++;
      continue;
    }
    entities.push({
      index: r.index[0],
      class: cls,
      containedIn: num(r.containedIn),
      descr: txt(r.descr),
      name: txt(r.name),
      hardwareRev: txt(r.hardwareRev),
      firmwareRev: txt(r.firmwareRev),
      softwareRev: txt(r.softwareRev),
      serial: txt(r.serial),
      mfgName: txt(r.mfgName),
      model: txt(r.model),
    });
  }

  // Rutas (IP-FORWARD-MIB): inetCidrRouteTable o, si no tiene datos, ipCidrRouteTable (IPv4).
  const routes = [];
  for (const r of rows('inetCidrRouteTable')) {
    const k = inetRouteIndex(r.index);
    if (k) routes.push(routeOf(k, r));
  }
  if (routes.length === 0) {
    for (const r of rows('ipCidrRouteTable')) {
      const [d0, d1, d2, d3, m0, m1, m2, m3, , ...nh] = r.index;
      if (r.index.length !== 13) continue;
      const prefix = maskToPrefix([m0, m1, m2, m3].join('.'));
      if (prefix === null || prefix === undefined) continue;
      routes.push(routeOf({ dest: [d0, d1, d2, d3].join('.'), prefix, nextHop: nh.join('.') }, r));
    }
  }

  return {
    system,
    ipForwarding,
    interfaces,
    ifStack,
    addresses,
    arp: usableArp,
    bridge,
    vlans,
    vlanCurrent,
    pvids,
    fdb,
    lldp: { local: lldpLocal, ports: lldpPorts, portConfig: lldpPortConfig, neighbors },
    cdp,
    entities,
    entitiesOmitted,
    routes,
  };
}

/** Dirección de un índice InetAddress: los bytes de la IP sin la zona (tipos 3 y 4). */
function inetBytes(type, bytes) {
  if (type === 1 && bytes.length === 4) return bytes;
  if (type === 2 && bytes.length === 16) return bytes;
  if (type === 3 && bytes.length === 8) return bytes.slice(0, 4);
  if (type === 4 && bytes.length === 20) return bytes.slice(0, 16);
  return null;
}

/**
 * Índice de inetCidrRouteEntry (RFC 4292): DestType, Dest (con su largo), PfxLen, Policy (OID con
 * su largo), NextHopType y NextHop (con su largo; vacío en las rutas no remotas).
 */
export function inetRouteIndex(idx) {
  let i = 0;
  const take = (n) => {
    const out = idx.slice(i, i + n);
    i += n;
    return out.length === n ? out : null;
  };
  const [destType, destLen] = take(2) ?? [];
  const dest = Number.isInteger(destLen) ? take(destLen) : null;
  const [prefix, policyLen] = take(2) ?? [];
  if (!dest || !Number.isInteger(policyLen) || !take(policyLen)) return null;
  const [nhType, nhLen] = take(2) ?? [];
  const nh = Number.isInteger(nhLen) ? take(nhLen) : null;
  if (!nh || i !== idx.length) return null;
  const destBytes = inetBytes(destType, dest);
  const ip = destBytes ? bytesToIp(destBytes) : null;
  const max = destBytes?.length === 4 ? 32 : 128;
  if (!ip || !Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;
  const nhBytes = nh.length ? inetBytes(nhType, nh) : null;
  return { dest: ip, prefix, nextHop: nhBytes ? bytesToIp(nhBytes) : null };
}

/** Fila de ruta. Un siguiente salto 0.0.0.0 o :: es «sin siguiente salto» (ruta conectada). */
function routeOf({ dest, prefix, nextHop }, r) {
  const ifIndex = num(r.ifIndex);
  const metric = num(r.metric1);
  return {
    dest,
    prefix,
    nextHop: nextHop && nextHop !== '0.0.0.0' && nextHop !== '::' ? nextHop : null,
    ifIndex: ifIndex && ifIndex > 0 ? ifIndex : null,
    type: ROUTE_TYPE[num(r.type)] ?? null,
    proto: ROUTE_PROTO[num(r.proto)] ?? (num(r.proto) === null ? null : 'other'),
    metric: metric !== null && metric >= 0 ? metric : null,
  };
}
