/**
 * Adaptadores de fabricante por SNMP (fase 15, bloque 15.5): Juniper, Fortinet, Cisco y MikroTik.
 *
 * Todas las lecturas de este archivo son muestras sintéticas, no capturadas de un equipo real: los
 * sysObjectID, las descripciones y los valores se armaron a mano con la forma que documentan las
 * MIB de cada fabricante (N-D8: los adaptadores quedan «sin probar con equipo real»).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCALARS } from '../../src/services/snmp/mibs.js';
import { contextPlan, MAX_CONTEXTS, checkAdapter } from '../../src/services/intel/contract.js';
import { createRegistry, VENDOR_ADAPTERS } from '../../src/services/intel/registry.js';
import { identify } from '../../src/services/intel/identify.js';
import { toUnified } from '../../src/services/intel/model.js';
import { juniper, junosClass, parseJunosDescr } from '../../src/services/intel/adapters/juniper.js';
import { fortinet, fortiOsVersion } from '../../src/services/intel/adapters/fortinet.js';
import { cisco, vlanBitmap, parseCiscoDescr } from '../../src/services/intel/adapters/cisco.js';
import { mikrotik, routerOsModel } from '../../src/services/intel/adapters/mikrotik.js';

/* ------------------------------------------------------------ armado de muestras */

const hex = (s) => Buffer.from(s).toString('hex');
const octets = (s) => ({ type: 'octets', value: hex(s) });
const int = (n) => ({ type: 'integer', value: n });
const raw = (oid, v) => ({ oid, ...v });

/** Escalares de sistema de una muestra. */
const system = ({ descr, objectId, name = 'equipo-muestra' }) => [
  raw(SCALARS.sysDescr, octets(descr)),
  raw(SCALARS.sysObjectID, { type: 'oid', value: objectId }),
  raw(SCALARS.sysName, octets(name)),
];

/** Lecturas de una tabla declarada (`columns` por OID) a partir de filas `{ index, columna: valor }`. */
function walksOf(table, rows, into = {}) {
  for (const [name, oid] of Object.entries(table.columns)) {
    into[oid] = { values: rows.filter((r) => r[name]).map((r) => ({ oid: `${oid}.${r.index}`, ...r[name] })), truncated: false };
  }
  return into;
}
const IF_TABLE = { columns: { descr: '1.3.6.1.2.1.2.2.1.2', type: '1.3.6.1.2.1.2.2.1.3' } };
const IFX_TABLE = { columns: { name: '1.3.6.1.2.1.31.1.1.1.1' } };
const interfaces = (list, into = {}) => {
  walksOf(IF_TABLE, list.map(([index, name, type = 6]) => ({ index, descr: octets(name), type: int(type) })), into);
  walksOf(IFX_TABLE, list.map(([index, name]) => ({ index, name: octets(name) })), into);
  return into;
};
const tableOf = (adapter, key) => adapter.snmp.tables.find((t) => t.key === key);
const hintsOf = (data, field) => data.identityHints.filter((h) => h.field === field).map((h) => [h.value, h.source, h.certainty]);

/* ------------------------------------------------------------ contrato y registro */

test('los cuatro adaptadores cumplen el contrato y el registro elige por empresa o por sysDescr', () => {
  for (const a of VENDOR_ADAPTERS) assert.deepEqual(checkAdapter(a), [], a.id);
  const reg = createRegistry();
  const pick = (identity) => [reg.select(identity).adapter.id, reg.select(identity).score];
  assert.deepEqual(pick({ enterprise: 2636, descr: '' }), ['juniper', 80]);
  assert.deepEqual(pick({ enterprise: 12356, descr: '' }), ['fortinet', 80]);
  assert.deepEqual(pick({ enterprise: 9, descr: '' }), ['cisco', 80]);
  assert.deepEqual(pick({ enterprise: 14988, descr: '' }), ['mikrotik', 80]);
  // Con el OID de net-snmp (8072), solo sysDescr: menor puntaje.
  assert.deepEqual(pick({ enterprise: 8072, descr: 'Juniper Networks, Inc. ex2300-24t' }), ['juniper', 40]);
  assert.deepEqual(pick({ enterprise: 8072, descr: 'Cisco IOS Software, C2960X Software' }), ['cisco', 40]);
  assert.deepEqual(pick({ enterprise: 8072, descr: 'RouterOS RB4011iGS+' }), ['mikrotik', 40]);
  // TP-Link, HPE/Aruba, Ubiquiti y el OID de Broadcom (4413) no tienen adaptador: el genérico.
  for (const enterprise of [11863, 14823, 47196, 41112, 4413]) assert.deepEqual(pick({ enterprise, descr: 'Linux' }), ['generic-snmp', 0]);
});

test('plan de contextos: VLAN válidas sin repetir, tablas con OID válidos y un máximo', () => {
  const t = { key: 'dot1dTpFdbTable', columns: { port: '1.3.6.1.2.1.17.4.3.1.2' } };
  const { plan, dropped } = contextPlan([
    { vlan: 10, tables: [t] }, { vlan: 10, tables: [t] }, { vlan: 0, tables: [t] }, { vlan: 4095, tables: [t] },
    { vlan: 20, tables: [{ key: 'mala', columns: { x: 'no-es-oid' } }] }, { vlan: 30, tables: [] }, { vlan: '40', tables: [t] }, null,
    { vlan: 50, tables: [t, { key: '1mala', columns: { x: '1.3' } }] },
  ]);
  assert.deepEqual(plan, [{ vlan: 10, tables: [t] }, { vlan: 50, tables: [t] }]);
  assert.equal(dropped, 0);
  const many = contextPlan(Array.from({ length: MAX_CONTEXTS + 5 }, (_x, i) => ({ vlan: i + 1, tables: [t] })));
  assert.equal(many.plan.length, MAX_CONTEXTS);
  assert.equal(many.dropped, 5);
  assert.deepEqual(contextPlan('x'), { plan: [], dropped: 0 });
});

/* ------------------------------------------------------------ Juniper */

const JUNIPER_DESCR = 'Juniper Networks, Inc. srx345 internet router, kernel JUNOS 21.4R3-S5.4, Build date: 2024-01-01 00:00:00 UTC';

test('Juniper: modelo y Junos por sysDescr, clase de las interfaces por el nombre', () => {
  assert.deepEqual(parseJunosDescr(JUNIPER_DESCR), { model: 'SRX345', os: 'Junos 21.4R3-S5.4' });
  assert.deepEqual(parseJunosDescr('Linux'), { model: null, os: null });
  const cases = {
    'ge-0/0/0': 'physical', 'xe-1/2/3': 'physical', 'et-0/0/0:1': 'physical', 'ge-0/0/0.0': 'logical', 'ae0': 'aggregate', 'ae0.100': 'logical',
    'reth1': 'aggregate', 'irb.20': 'vlan', 'vlan.30': 'vlan', 'lo0': 'loopback', 'lo0.0': 'loopback', 'st0.1': 'tunnel', 'gr-0/0/0': 'tunnel',
    'fxp0': undefined, 'irb': undefined, 'stp': undefined,
  };
  for (const [name, cls] of Object.entries(cases)) assert.equal(junosClass(name), cls, name);
});

test('Juniper: número de serie confirmado (JUNIPER-MIB), modelo y SO probables, detalles del chasis', () => {
  const s = juniper.snmp.scalars;
  const data = juniper.normalize({
    scalars: [...system({ descr: JUNIPER_DESCR, objectId: '1.3.6.1.4.1.2636.1.1.1.2.9999' }), raw(s.jnxBoxDescr, octets('Juniper SRX345 Internet Gateway')), raw(s.jnxBoxSerialNo, octets('MUESTRA0001')), raw(s.jnxBoxRevision, octets('REV 07'))],
    walks: interfaces([[1, 'ge-0/0/0'], [2, 'ge-0/0/0.0', 53], [3, 'irb.20', 53], [4, 'ae0', 161]]),
  });
  assert.deepEqual(hintsOf(data, 'serial'), [['MUESTRA0001', 'snmp:JUNIPER-MIB', 'confirmed']]);
  assert.deepEqual(hintsOf(data, 'model'), [['Juniper SRX345 Internet Gateway', 'snmp:JUNIPER-MIB', 'probable'], ['SRX345', 'snmp:sysDescr', 'probable']]);
  assert.deepEqual(hintsOf(data, 'os'), [['Junos 21.4R3-S5.4', 'snmp:sysDescr', 'probable']]);
  assert.deepEqual(data.interfaces.map((i) => [i.index, i.classHint]), [[1, 'physical'], [2, 'logical'], [3, 'vlan'], [4, 'aggregate']]);
  assert.deepEqual(data.vendorDetails, { boxDescr: 'Juniper SRX345 Internet Gateway', boxRevision: 'REV 07' });
  // Sin los escalares de JUNIPER-MIB, sin pistas de ellos ni detalles.
  const bare = juniper.normalize({ scalars: system({ descr: 'x', objectId: '1.3.6.1.4.1.2636.1' }), walks: {} });
  assert.deepEqual(bare.identityHints, []);
  assert.equal(bare.vendorDetails, null);
});

/* ------------------------------------------------------------ Fortinet */

test('Fortinet: FortiOS y número de serie confirmados, modo HA y VDOM en los detalles', () => {
  assert.equal(fortiOsVersion('v7.2.8,build1639,240313 (GA.M)'), 'FortiOS v7.2.8');
  assert.equal(fortiOsVersion('7.4.1'), 'FortiOS v7.4.1');
  assert.equal(fortiOsVersion('sin versión'), null);
  const s = fortinet.snmp.scalars;
  const data = fortinet.normalize({
    scalars: [...system({ descr: 'FGT60F', objectId: '1.3.6.1.4.1.12356.101.1.99999' }), raw(s.fnSysSerial, octets('FGTMUESTRA0001')), raw(s.fgSysVersion, octets('v7.2.8,build1639,240313 (GA.M)')), raw(s.fgVdNumber, int(3)), raw(s.fgHaSystemMode, int(3))],
    walks: {},
  });
  assert.deepEqual(hintsOf(data, 'serial'), [['FGTMUESTRA0001', 'snmp:FORTINET-CORE-MIB', 'confirmed']]);
  assert.deepEqual(hintsOf(data, 'os'), [['FortiOS v7.2.8', 'snmp:FORTINET-FORTIGATE-MIB', 'confirmed']]);
  assert.deepEqual(data.vendorDetails, { haMode: 'activePassive', vdoms: 3 });
  const unknownHa = fortinet.normalize({ scalars: [...system({ descr: 'x', objectId: '1.3.6.1.4.1.12356.1' }), raw(s.fgHaSystemMode, int(9))], walks: {} });
  assert.equal(unknownHa.vendorDetails, null, 'un valor fuera de la MIB no se interpreta');
});

/* ------------------------------------------------------------ MikroTik */

test('MikroTik: RouterOS, serie y firmware confirmados; modelo probable; vecinos de RouterOS', () => {
  assert.equal(routerOsModel('RouterOS RB4011iGS+'), 'RB4011iGS+');
  assert.equal(routerOsModel('Linux RouterOS'), null);
  const s = mikrotik.snmp.scalars;
  const table = tableOf(mikrotik, 'mikrotikNeighborTable');
  const walks = walksOf(table, [
    { index: 1, ipAddress: { type: 'ip', value: '192.168.88.2' }, macAddress: { type: 'octets', value: '02aabbcc0001' }, version: octets('7.14.3 (stable)'), platform: octets('MikroTik'), identity: octets('ap-oficina') },
    { index: 2, ipAddress: { type: 'ip', value: '0.0.0.0' }, macAddress: { type: 'octets', value: '02aabbcc0002' }, platform: octets('Cisco'), identity: octets('sw-cisco') },
    { index: 3, ipAddress: { type: 'ip', value: '0.0.0.0' } },
  ]);
  const data = mikrotik.normalize({
    scalars: [...system({ descr: 'RouterOS RB4011iGS+', objectId: '1.3.6.1.4.1.14988.1' }), raw(s.mtxrLicVersion, octets('7.14.3')), raw(s.mtxrSerialNumber, octets('MUESTRA4011')), raw(s.mtxrFirmwareVersion, octets('7.14.3'))],
    walks,
  });
  assert.deepEqual(hintsOf(data, 'os'), [['RouterOS 7.14.3', 'snmp:MIKROTIK-MIB', 'confirmed']]);
  assert.deepEqual(hintsOf(data, 'serial'), [['MUESTRA4011', 'snmp:MIKROTIK-MIB', 'confirmed']]);
  assert.deepEqual(hintsOf(data, 'firmware'), [['7.14.3', 'snmp:MIKROTIK-MIB', 'confirmed']]);
  assert.deepEqual(hintsOf(data, 'model'), [['RB4011iGS+', 'snmp:sysDescr', 'probable']]);
  assert.deepEqual(data.vendorNeighbors, [
    { protocol: 'mikrotik', remoteChassisId: '02:AA:BB:CC:00:01', remoteName: 'ap-oficina', platform: 'MikroTik', remoteDescr: 'MikroTik 7.14.3 (stable)', managementAddresses: ['192.168.88.2'] },
    { protocol: 'mikrotik', remoteChassisId: '02:AA:BB:CC:00:02', remoteName: 'sw-cisco', platform: 'Cisco', remoteDescr: 'Cisco', managementAddresses: [] },
  ], 'una fila sin MAC, nombre ni dirección se descarta');
  assert.deepEqual(data.sources, { neighbors: ['mikrotikNeighborTable'] });

  // En el modelo: vecinos sin interfaz local; el que ya está por LLDP no se repite.
  const reading = {
    ...data,
    status: 'ok',
    adapter: { id: 'mikrotik', name: mikrotik.name, version: 1 },
    tables: { mikrotikNeighborTable: { status: 'ok', values: 9, mib: 'MIKROTIK-MIB' }, lldpRemTable: { status: 'ok', values: 3 } },
    lldp: { local: null, ports: [], neighbors: [{ localPort: 1, chassisIdSubtype: 'macAddress', chassisId: '02:AA:BB:CC:00:02', portIdSubtype: 'interfaceName', portId: 'Gi1/0/1', sysName: 'sw-cisco', capsEnabled: [], managementAddresses: [] }] },
  };
  const u = toUnified(reading);
  assert.deepEqual(u.neighbors.map((n) => [n.protocol, n.remoteChassisId, n.localIfIndex]), [['lldp', '02:AA:BB:CC:00:02', null], ['mikrotik', '02:AA:BB:CC:00:01', null]]);
  assert.ok(u.provenance.neighbors.sources.includes('snmp:MIKROTIK-MIB'));
  assert.equal(u.device.os, 'RouterOS 7.14.3');
  assert.equal(u.device.identity.os.certainty, 'confirmed');
  assert.equal(u.device.identity.model.certainty, 'probable');
});

/* ------------------------------------------------------------ Cisco */

const CISCO_DESCR = 'Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8, RELEASE SOFTWARE (fc1)';
const ALL = 'ff'.repeat(128);
const MAC = { router: '0011aa000001', pc: '0011aa000002', camara: '0011aa000003' };
const macIndex = (h) => Buffer.from(h, 'hex').join('.');

/** Catalyst de muestra: sin Q-BRIDGE-MIB; VLAN por VTP; reenvío por VLAN. */
function ciscoSample() {
  const walks = interfaces([[10101, 'Gi1/0/1'], [10102, 'Gi1/0/2'], [10148, 'Gi1/0/48']]);
  walksOf(tableOf(cisco, 'ciscoVtpVlanTable'), [
    { index: '1.1', state: int(1), type: int(1), name: octets('default') },
    { index: '1.10', state: int(1), type: int(1), name: octets('datos') },
    { index: '1.20', state: int(1), type: int(1), name: octets('camaras') },
    { index: '1.30', state: int(2), type: int(1), name: octets('vieja') },
    { index: '1.1002', state: int(1), type: int(2), name: octets('fddi-default') },
  ], walks);
  walksOf(tableOf(cisco, 'ciscoVlanTrunkPortTable'), [
    { index: 10148, dynamicStatus: int(1), nativeVlan: int(1), vlansEnabled: { type: 'octets', value: ALL }, vlansEnabled2k: { type: 'octets', value: ALL } },
    { index: 10101, dynamicStatus: int(2), nativeVlan: int(1), vlansEnabled: { type: 'octets', value: ALL } },
  ], walks);
  walksOf(tableOf(cisco, 'ciscoVmMembershipTable'), [{ index: 10101, vlan: int(10) }, { index: 10102, vlan: int(20) }], walks);
  const basePort = { columns: { ifIndex: '1.3.6.1.2.1.17.1.4.1.2' } };
  const tpFdb = { columns: { port: '1.3.6.1.2.1.17.4.3.1.2', status: '1.3.6.1.2.1.17.4.3.1.3' } };
  const ctx = (vlan, ports, macs) => ({
    vlan,
    walks: walksOf(tpFdb, macs.map(([mac, port]) => ({ index: macIndex(mac), port: int(port), status: int(3) })), walksOf(basePort, ports.map(([port, ifIndex]) => ({ index: port, ifIndex: int(ifIndex) })))),
  });
  const contexts = [
    ctx(1, [[48, 10148]], [[MAC.router, 48]]),
    ctx(10, [[1, 10101], [48, 10148]], [[MAC.pc, 1]]),
    ctx(20, [[2, 10102], [48, 10148]], [[MAC.camara, 2]]),
  ];
  return { scalars: system({ descr: CISCO_DESCR, objectId: '1.3.6.1.4.1.9.1.99999' }), walks, contexts };
}

test('Cisco: mapas de bits de VTP y sistema por sysDescr', () => {
  assert.deepEqual(vlanBitmap('60', 0), [1, 2]);
  assert.deepEqual(vlanBitmap('80', 0), [], 'la VLAN 0 no existe');
  assert.deepEqual(vlanBitmap('80', 1024), [1024]);
  assert.deepEqual(vlanBitmap(`${'00'.repeat(127)}01`, 3072), [], '4095 (el último bit) no es una VLAN');
  assert.deepEqual(vlanBitmap(`${'00'.repeat(127)}06`, 3072), [4093, 4094]);
  assert.equal(vlanBitmap(ALL, 0).length, 1023);
  assert.equal(parseCiscoDescr(CISCO_DESCR).os, 'IOS 15.2(7)E8');
  assert.equal(parseCiscoDescr('Cisco IOS Software [Fuji], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 16.9.5, RELEASE SOFTWARE (fc2)').os, 'IOS XE 16.9.5');
  assert.equal(parseCiscoDescr('Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(8), RELEASE SOFTWARE').os, 'NX-OS 9.3(8)');
  assert.equal(parseCiscoDescr('Linux').os, null);
});

test('Cisco: VLAN de VTP, modos por interfaz, contextos por VLAN operativa y reenvío con ifIndex', () => {
  const sample = ciscoSample();
  const first = cisco.normalize({ scalars: sample.scalars, walks: sample.walks });
  assert.deepEqual(first.vlans.map((v) => [v.id, v.name]), [[1, 'default'], [10, 'datos'], [20, 'camaras'], [30, 'vieja']], 'sin las de FDDI y Token Ring');
  assert.deepEqual(first.vlanCurrent.map((v) => [v.id, v.status]), [[1, 'operational'], [10, 'operational'], [20, 'operational'], [30, 'suspended']]);
  assert.deepEqual(first.portVlans, [
    { ifIndex: 10101, mode: 'access', nativeVlan: 10, allowedVlans: [10] },
    { ifIndex: 10102, mode: 'access', nativeVlan: 20, allowedVlans: [20] },
    { ifIndex: 10148, mode: 'trunk', nativeVlan: 1, allowedVlans: [1, 10, 20, 30] },
  ]);
  assert.deepEqual(hintsOf(first, 'os'), [['IOS 15.2(7)E8', 'snmp:sysDescr', 'probable']]);
  // Contextos: solo las VLAN operativas, con las tablas de BRIDGE-MIB.
  const plan = contextPlan(cisco.snmp.contexts(first)).plan;
  assert.deepEqual(plan.map((c) => [c.vlan, c.tables.map((t) => t.key)]), [1, 10, 20].map((v) => [v, ['dot1dBasePortTable', 'dot1dTpFdbTable']]));

  const data = cisco.normalize(sample);
  assert.deepEqual(data.fdb.map((f) => [f.mac, f.vlan, f.port, f.ifIndex, f.status]), [
    ['00:11:AA:00:00:01', 1, 48, 10148, 'learned'], ['00:11:AA:00:00:02', 10, 1, 10101, 'learned'], ['00:11:AA:00:00:03', 20, 2, 10102, 'learned'],
  ]);
  assert.deepEqual(data.bridge.ports, [{ port: 1, ifIndex: 10101 }, { port: 2, ifIndex: 10102 }, { port: 48, ifIndex: 10148 }]);

  // En el modelo unificado.
  const T = (status, extra = {}) => ({ status, values: status === 'ok' ? 3 : 0, ...extra });
  const u = toUnified({
    ...data,
    status: 'ok',
    adapter: { id: 'cisco', name: cisco.name, version: 1 },
    tables: {
      ifTable: T('ok'), dot1dBasePortTable: T('unavailable'), dot1qVlanStaticTable: T('unavailable'), dot1qVlanCurrentTable: T('unavailable'),
      dot1qTpFdbTable: T('unavailable'), dot1dTpFdbTable: T('unavailable'),
      ciscoVtpVlanTable: T('ok', { mib: 'CISCO-VTP-MIB' }), ciscoVlanTrunkPortTable: T('ok', { mib: 'CISCO-VTP-MIB' }), ciscoVmMembershipTable: T('ok', { mib: 'CISCO-VLAN-MEMBERSHIP-MIB' }),
      vlanContexts: T('ok', { contexts: 3, read: 3, failed: 0, mib: 'BRIDGE-MIB' }),
    },
  });
  const ifs = new Map(u.interfaces.map((i) => [i.index, i]));
  assert.deepEqual([10101, 10102, 10148].map((i) => [ifs.get(i).mode, ifs.get(i).nativeVlan]), [['access', 10], ['access', 20], ['trunk', 1]]);
  assert.deepEqual(u.vlans.map((v) => [v.id, v.configured, v.active, v.trunkInterfaces, v.macCount, v.trafficObserved]), [
    [1, true, true, [10148], 1, true],
    [10, true, true, [10148], 1, true],
    [20, true, true, [10148], 1, true],
    [30, true, false, [10148], 0, false], // suspendida en VTP: configurada, no activa
  ]);
  assert.deepEqual(u.fdb.map((f) => f.ifIndex), [10148, 10101, 10102]);
  const caps = Object.fromEntries(u.capabilities.map((c) => [c.id, c]));
  assert.equal(caps.vlans.state, 'verified');
  assert.equal(caps.fdb.state, 'verified');
  assert.match(caps.fdb.reason, /3 de 3 VLAN/);
  assert.deepEqual(u.provenance.vlans.sources, ['snmp:CISCO-VTP-MIB', 'snmp:CISCO-VLAN-MEMBERSHIP-MIB']);
  assert.deepEqual(u.provenance.fdb.sources, ['snmp:BRIDGE-MIB']);
  assert.equal(u.device.os, 'IOS 15.2(7)E8');

  // Credencial sin permiso en los contextos: la tabla de reenvío queda inaccesible, no «sin soporte».
  const denied = toUnified({ ...first, status: 'partial', adapter: { id: 'cisco', name: cisco.name, version: 1 }, tables: { ifTable: T('ok'), vlanContexts: { status: 'error', values: 0, reason: 'auth', contexts: 3, read: 0, failed: 1, mib: 'BRIDGE-MIB' } } });
  assert.equal(denied.capabilities.find((c) => c.id === 'fdb').state, 'unreachable');
});

test('Cisco con Q-BRIDGE-MIB: valen las VLAN estándar y no hay contextos', () => {
  const sample = ciscoSample();
  const q = { columns: { name: '1.3.6.1.2.1.17.7.1.4.3.1.1' } };
  walksOf(q, [{ index: 5, name: octets('qbridge') }], sample.walks);
  const data = cisco.normalize({ scalars: sample.scalars, walks: sample.walks });
  assert.deepEqual(data.vlans.map((v) => v.id), [5]);
  assert.deepEqual(data.vlanCurrent.map((v) => [v.id, v.status]), [[1, 'operational'], [10, 'operational'], [20, 'operational'], [30, 'suspended']]);
});

/* ------------------------------------------------------------ identificación */

test('identificación: lo leído de la MIB del fabricante es confirmado; lo de sysDescr, probable', () => {
  const id = identify({
    system: { enterprise: 2636, descr: JUNIPER_DESCR },
    identityHints: [
      { field: 'serial', value: 'S1', source: 'snmp:JUNIPER-MIB', certainty: 'confirmed' },
      { field: 'os', value: 'Junos 1', source: 'snmp:sysDescr', certainty: 'confirmed' },
      { field: 'model', value: 'M', source: 'snmp:con espacios', certainty: 'confirmed' },
      { field: 'firmware', value: 'F', source: 'snmp:JUNIPER-MIB' },
    ],
  });
  assert.deepEqual([id.serial.certainty, id.os.certainty, id.model.certainty, id.firmware.certainty], ['confirmed', 'probable', 'probable', 'probable']);
});
