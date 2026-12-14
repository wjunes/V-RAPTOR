/**
 * Adaptador de Cisco por SNMP (fase 15, bloque 15.5). IOS e IOS XE (Catalyst); NX-OS con lo que
 * tenga en común.
 *
 * SIN PROBAR CON EQUIPO REAL (N-D8): validado solo con muestras sintéticas.
 *
 * Muchos Catalyst no implementan Q-BRIDGE-MIB: las VLAN y los modos de los puertos salen de
 * CISCO-VTP-MIB (`vtpVlanTable`, `vlanTrunkPortTable`) y de CISCO-VLAN-MEMBERSHIP-MIB (`vmVlan`).
 * La tabla de reenvío de BRIDGE-MIB es por VLAN: se lee en cada VLAN operativa con el contexto
 * SNMPv3 `vlan-<id>` o, con SNMPv2c, con la comunidad `comunidad@<id>` (indexación por comunidad).
 * El número de puerto de bridge puede cambiar entre VLAN: cada entrada guarda su `ifIndex`.
 */
import { interpret, snmpValues, TABLES } from '../../snmp/mibs.js';
import { hint, withHints } from './common.js';

const ENTERPRISE = 9;
const VTP = '1.3.6.1.4.1.9.9.46.1';
const VTP_VLAN_ENTRY = `${VTP}.3.1.1`;
const TRUNK_ENTRY = `${VTP}.6.1.1`;
const VM_VLAN = '1.3.6.1.4.1.9.9.68.1.2.2.1.2';

/** vtpVlanState. Solo `operational` reenvía (la VLAN «activa» del modelo). */
const VTP_STATE = { 1: 'operational', 2: 'suspended', 3: 'mtuTooBigForDevice', 4: 'mtuTooBigForTrunk' };
/** vtpVlanType: solo las Ethernet (1); las 1002 a 1005 de FDDI y Token Ring no se muestran. */
const VTP_ETHERNET = 1;
/** vlanTrunkPortDynamicStatus. */
const TRUNKING = 1;
const NOT_TRUNKING = 2;

const VTP_VLAN_TABLE = Object.freeze({ key: 'ciscoVtpVlanTable', mib: 'CISCO-VTP-MIB', columns: Object.freeze({ state: `${VTP_VLAN_ENTRY}.2`, type: `${VTP_VLAN_ENTRY}.3`, name: `${VTP_VLAN_ENTRY}.4` }) });
const TRUNK_TABLE = Object.freeze({
  key: 'ciscoVlanTrunkPortTable',
  mib: 'CISCO-VTP-MIB',
  columns: Object.freeze({
    vlansEnabled: `${TRUNK_ENTRY}.4`,
    nativeVlan: `${TRUNK_ENTRY}.5`,
    dynamicStatus: `${TRUNK_ENTRY}.14`,
    vlansEnabled2k: `${TRUNK_ENTRY}.17`,
    vlansEnabled3k: `${TRUNK_ENTRY}.18`,
    vlansEnabled4k: `${TRUNK_ENTRY}.19`,
  }),
});
const VM_TABLE = Object.freeze({ key: 'ciscoVmMembershipTable', mib: 'CISCO-VLAN-MEMBERSHIP-MIB', columns: Object.freeze({ vlan: VM_VLAN }) });

/** Tablas de BRIDGE-MIB que se leen en cada VLAN. */
const CONTEXT_TABLES = Object.freeze(['dot1dBasePortTable', 'dot1dTpFdbTable'].map((k) => TABLES.find((t) => t.key === k)));

/**
 * VLAN de un mapa de bits de CISCO-VTP-MIB (128 octetos; el bit más significativo del primer octeto
 * es la VLAN `offset`). `vlansEnabled` empieza en 0; `2k` en 1024, `3k` en 2048 y `4k` en 3072.
 */
export function vlanBitmap(hex, offset = 0) {
  if (typeof hex !== 'string') return [];
  const buf = Buffer.from(hex, 'hex');
  const out = [];
  for (let i = 0; i < buf.length && i < 128; i++) for (let b = 0; b < 8; b++) {
    const vlan = offset + i * 8 + b;
    if (buf[i] & (0x80 >> b) && vlan >= 1 && vlan <= 4094) out.push(vlan);
  }
  return out;
}

/** Sistema y versión en sysDescr («Cisco IOS Software, C2960X Software (…), Version 15.2(7)E8, …»). */
export function parseCiscoDescr(descr) {
  if (typeof descr !== 'string' || !/cisco/i.test(descr)) return { os: null };
  const version = /\bVersion\s+([0-9][\w.()-]*)/.exec(descr)?.[1] ?? null;
  let name = null;
  if (/NX-OS/i.test(descr)) name = 'NX-OS';
  else if (/IOS[- ]?XR/i.test(descr)) name = 'IOS XR';
  else if (/IOS[- ]?XE|IOSXE/i.test(descr)) name = 'IOS XE';
  else if (/\bIOS\b/.test(descr)) name = 'IOS';
  return { os: name && version ? `${name} ${version}` : null };
}

/** VLAN de VTP (Ethernet), configuradas y con su estado; si hay más de un dominio, vale la primera fila. */
function vtpVlans(walks) {
  const { rowsOf, num, textOrHex } = snmpValues;
  const out = new Map();
  for (const r of rowsOf(VTP_VLAN_TABLE, walks)) {
    const id = r.index[1];
    if (!Number.isInteger(id) || id < 1 || id > 4094 || out.has(id)) continue;
    if (num(r.type) !== null && num(r.type) !== VTP_ETHERNET) continue;
    out.set(id, { id, name: textOrHex(r.name?.value) || null, status: VTP_STATE[num(r.state)] ?? null });
  }
  return [...out.values()].sort((a, b) => a.id - b.id);
}

/** Modo de cada interfaz: troncal (VLAN nativa y permitidas) o acceso (vmVlan). */
function portVlansOf(walks, known) {
  const { rowsOf, num } = snmpValues;
  const out = new Map();
  const trunkRows = rowsOf(TRUNK_TABLE, walks);
  const withTrunkRow = new Set(trunkRows.map((r) => r.index[0]));
  for (const r of trunkRows) {
    const ifIndex = r.index[0];
    const status = num(r.dynamicStatus);
    if (status !== TRUNKING) continue;
    const enabled = [
      ...vlanBitmap(r.vlansEnabled?.value, 0), ...vlanBitmap(r.vlansEnabled2k?.value, 1024),
      ...vlanBitmap(r.vlansEnabled3k?.value, 2048), ...vlanBitmap(r.vlansEnabled4k?.value, 3072),
    ];
    // Un troncal suele permitir 1 a 4094: se guardan solo las VLAN que existen en el equipo. Sin
    // la tabla de VTP no se sabe cuáles existen, y las permitidas quedan sin determinar.
    const allowed = known.size ? enabled.filter((v) => known.has(v)) : null;
    const native = num(r.nativeVlan);
    out.set(ifIndex, { ifIndex, mode: 'trunk', nativeVlan: Number.isInteger(native) && native > 0 ? native : null, allowedVlans: allowed });
  }
  const notTrunking = new Set(trunkRows.filter((r) => num(r.dynamicStatus) === NOT_TRUNKING).map((r) => r.index[0]));
  for (const r of rowsOf(VM_TABLE, walks)) {
    const ifIndex = r.index[0];
    const vlan = num(r.vlan);
    if (out.has(ifIndex) || !Number.isInteger(vlan) || vlan < 1 || vlan > 4094) continue;
    // Con vmVlan y sin troncal operativo (o sin fila de troncal), es un puerto de acceso.
    if (notTrunking.has(ifIndex) || !withTrunkRow.has(ifIndex)) {
      out.set(ifIndex, { ifIndex, mode: 'access', nativeVlan: vlan, allowedVlans: [vlan] });
    }
  }
  return [...out.values()].sort((a, b) => a.ifIndex - b.ifIndex);
}

/** Reenvío leído en cada VLAN: entradas con VLAN e ifIndex, y los puertos de bridge vistos. */
function contextForwarding(contexts) {
  const { rowsOf, num, fdbStatus, macOfIndex } = snmpValues;
  const [portTable, fdbTable] = CONTEXT_TABLES;
  const fdb = [];
  const ports = new Map();
  for (const c of Array.isArray(contexts) ? contexts : []) {
    if (!Number.isInteger(c?.vlan) || !c.walks) continue;
    const portToIf = new Map();
    for (const r of rowsOf(portTable, c.walks)) {
      const ifIndex = num(r.ifIndex);
      if (!Number.isInteger(ifIndex)) continue;
      portToIf.set(r.index[0], ifIndex);
      if (!ports.has(r.index[0])) ports.set(r.index[0], ifIndex);
    }
    for (const r of rowsOf(fdbTable, c.walks)) {
      const mac = macOfIndex(r.index);
      if (!mac) continue;
      const port = num(r.port);
      fdb.push({ mac, port, status: fdbStatus(r.status), fdbId: null, vlan: c.vlan, ifIndex: portToIf.get(port) ?? null });
    }
  }
  return { fdb, ports };
}

export const cisco = Object.freeze({
  id: 'cisco',
  vendor: 'Cisco',
  name: 'Cisco IOS / IOS XE (SNMP)',
  version: 1,
  match(identity) {
    if (identity?.enterprise === ENTERPRISE) return { score: 80, reason: 'sysObjectID de Cisco (empresa 9 de IANA).' };
    if (/Cisco (IOS|NX-OS)/i.test(identity?.descr ?? '')) return { score: 40, reason: 'sysDescr menciona Cisco IOS o NX-OS.' };
    return null;
  },
  snmp: Object.freeze({
    scalars: Object.freeze({}),
    tables: Object.freeze([VTP_VLAN_TABLE, TRUNK_TABLE, VM_TABLE]),
    /** Una lectura por VLAN operativa de VTP, con las tablas de BRIDGE-MIB. */
    contexts: (reading) => (reading?.vlanCurrent ?? [])
      .filter((v) => v.status === 'operational')
      .map((v) => ({ vlan: v.id, tables: CONTEXT_TABLES.map((t) => ({ key: t.key, columns: t.columns })) })),
  }),
  normalize(raw) {
    const base = interpret(raw);
    const walks = raw.walks ?? {};
    const vtp = vtpVlans(walks);
    const data = withHints(base, [hint('os', parseCiscoDescr(base.system?.descr).os, 'snmp:sysDescr')]);
    const out = { ...data, sources: { vlans: [VTP_VLAN_TABLE.key], vlanCurrent: [VTP_VLAN_TABLE.key], portVlans: [TRUNK_TABLE.key, VM_TABLE.key], fdb: ['vlanContexts'] } };
    // VTP: si el equipo no tiene Q-BRIDGE-MIB, las VLAN son las de VTP; si tiene ambas, valen las estándar.
    if (vtp.length && !(base.vlans ?? []).length) out.vlans = vtp.map((v) => ({ id: v.id, name: v.name, egressPorts: [], untaggedPorts: [] }));
    if (vtp.length && !(base.vlanCurrent ?? []).length) out.vlanCurrent = vtp.map((v) => ({ id: v.id, fdbId: null, egressPorts: [], untaggedPorts: [], status: v.status }));
    out.portVlans = portVlansOf(walks, new Set(vtp.map((v) => v.id)));

    // Reenvío por VLAN: reemplaza las entradas sin VLAN de la tabla global de la misma MAC.
    const ctx = contextForwarding(raw.contexts);
    if (ctx.fdb.length) {
      const seen = new Set(ctx.fdb.map((f) => f.mac));
      out.fdb = [...ctx.fdb, ...(base.fdb ?? []).filter((f) => Number.isInteger(f.vlan) || !seen.has(f.mac))];
    }
    if (ctx.ports.size) {
      const bridge = base.bridge ?? { address: null, numPorts: null, ports: [] };
      const known = new Set(bridge.ports.map((p) => p.port));
      out.bridge = { ...bridge, ports: [...bridge.ports, ...[...ctx.ports].filter(([port]) => !known.has(port)).map(([port, ifIndex]) => ({ port, ifIndex }))].sort((a, b) => a.port - b.port) };
    }
    return out;
  },
});
