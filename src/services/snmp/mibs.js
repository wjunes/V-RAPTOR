/**
 * MIB estándar que lee V-RAPTOR (fase 12, bloque 11, especificación §4) e interpretación pura
 * de los valores leídos. Sin red ni Electron: se prueba con valores de muestra.
 *
 * Qué se lee: SNMPv2-MIB (sin sysContact), IF-MIB, IP-MIB, BRIDGE-MIB, Q-BRIDGE-MIB, LLDP-MIB y
 * la tabla de CDP. Desde la fase 15 (bloque 15.3, N-D3) también ENTITY-MIB (modelo, versiones y
 * número de serie) y la configuración de LLDP por puerto. Las MIB propias de cada fabricante las
 * suma su adaptador (services/intel/adapters).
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
});

const IF_ENTRY = '1.3.6.1.2.1.2.2.1';
const IFX_ENTRY = '1.3.6.1.2.1.31.1.1.1';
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

const cols = (entry, map) => Object.freeze(Object.fromEntries(Object.entries(map).map(([k, n]) => [k, `${entry}.${n}`])));

/**
 * Tablas, en el orden en que se leen. Solo las columnas que se usan (menos carga en el equipo).
 * `fallbackFor`: se lee solo si la tabla indicada quedó vacía (tablas antiguas de IP-MIB).
 * `skipIfData`: no se lee si la tabla indicada tiene datos (la de reenvío de Q-BRIDGE ya
 * incluye la de BRIDGE con la VLAN).
 */
export const TABLES = Object.freeze([
  { key: 'ifTable', columns: cols(IF_ENTRY, { descr: 2, type: 3, speed: 5, physAddress: 6, adminStatus: 7, operStatus: 8 }) },
  { key: 'ifXTable', columns: cols(IFX_ENTRY, { name: 1, highSpeed: 15, alias: 18 }) },
  { key: 'ipAddressTable', columns: cols(IP_ADDRESS_ENTRY, { ifIndex: 3, type: 4, prefix: 5 }) },
  { key: 'ipAddrTable', fallbackFor: 'ipAddressTable', columns: cols(IP_ADDR_ENTRY, { ifIndex: 2, netMask: 3 }) },
  { key: 'ipNetToPhysicalTable', columns: cols(IP_NET_TO_PHYSICAL_ENTRY, { physAddress: 4, type: 6 }) },
  { key: 'ipNetToMediaTable', fallbackFor: 'ipNetToPhysicalTable', columns: cols(IP_NET_TO_MEDIA_ENTRY, { physAddress: 2, type: 4 }) },
  { key: 'dot1dBasePortTable', columns: cols(BASE_PORT_ENTRY, { ifIndex: 2 }) },
  { key: 'dot1qVlanStaticTable', columns: cols(Q_VLAN_STATIC_ENTRY, { name: 1, egressPorts: 2, untaggedPorts: 4 }) },
  { key: 'dot1qVlanCurrentTable', columns: cols(Q_VLAN_CURRENT_ENTRY, { fdbId: 4 }) },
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
  const interfaces = rows('ifTable').map((r) => {
    const x = ifx.get(r.index[0]) ?? {};
    const high = num(x.highSpeed);
    const speed = num(r.speed);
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
    };
  });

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
  const fdbToVlans = new Map();
  for (const r of rows('dot1qVlanCurrentTable')) {
    const vlan = r.index[1];
    const fdbId = num(r.fdbId);
    if (fdbId === null || !Number.isInteger(vlan)) continue;
    if (!fdbToVlans.has(fdbId)) fdbToVlans.set(fdbId, new Set());
    fdbToVlans.get(fdbId).add(vlan);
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

  return {
    system,
    ipForwarding,
    interfaces,
    addresses,
    arp: usableArp,
    bridge,
    vlans,
    pvids,
    fdb,
    lldp: { local: lldpLocal, ports: lldpPorts, portConfig: lldpPortConfig, neighbors },
    cdp,
    entities,
    entitiesOmitted,
  };
}
