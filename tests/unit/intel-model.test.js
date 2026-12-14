/**
 * Modelo unificado (fase 15, bloque 15.2; especificación §4). Lecturas armadas a mano con la
 * forma de services/snmp/mibs.js: son datos de muestra sintéticos, no de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toUnified, UNIFIED_SCHEMA, UNIFIED_BLOCKS, INTERFACE_CLASSES } from '../../src/services/intel/model.js';

const T = (status, extra = {}) => ({ status, values: status === 'ok' ? 3 : 0, ...extra });

/** Switch de capa 3 de muestra, leído con 1.6.0 (con adaptador y estado por tabla). */
const reading = () => ({
  status: 'ok',
  truncated: false,
  adapter: { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1, score: 0, reason: 'x' },
  tables: {
    ifTable: T('ok'),
    ifXTable: T('unavailable'),
    ipAddressTable: T('ok'),
    ipAddrTable: T('skipped', { reason: 'not-needed' }),
    ipNetToPhysicalTable: T('ok'),
    ipNetToMediaTable: T('skipped', { reason: 'not-needed' }),
    dot1dBasePortTable: T('ok'),
    dot1qVlanStaticTable: T('ok'),
    dot1qVlanCurrentTable: T('ok'),
    dot1qPortVlanTable: T('ok'),
    dot1qTpFdbTable: T('ok'),
    dot1dTpFdbTable: T('skipped', { reason: 'not-needed' }),
    lldpLocPortTable: T('ok'),
    lldpRemTable: T('ok'),
    lldpRemManAddrTable: T('ok'),
    cdpCacheTable: T('ok'),
  },
  system: { descr: 'Switch de muestra', objectId: '1.3.6.1.4.1.99999.1', enterprise: 99999, upTimeTicks: 1234, name: 'sw1', location: 'Rack 1', services: 6 },
  ipForwarding: true,
  interfaces: [
    { index: 1, name: 'ge-1', descr: 'Puerto 1', alias: null, type: 6, adminStatus: 'up', operStatus: 'up', speedMbps: 1000, mac: 'AA:00:00:00:00:01' },
    { index: 2, name: 'ge-2', descr: 'Puerto 2', alias: 'AP sala', type: 6, adminStatus: 'up', operStatus: 'down', speedMbps: 1000, mac: 'AA:00:00:00:00:02' },
    { index: 10, name: 'vlan20', descr: null, alias: null, type: 136, adminStatus: 'up', operStatus: 'up', speedMbps: null, mac: null },
    { index: 99, name: 'lo', descr: null, alias: null, type: 24, adminStatus: 'up', operStatus: 'up', speedMbps: null, mac: null },
    { index: 50, name: 'x', descr: null, alias: null, type: 9999, adminStatus: null, operStatus: null, speedMbps: null, mac: null },
  ],
  addresses: [{ ip: '10.0.0.2', prefix: 24, ifIndex: 10, type: 1 }],
  arp: [{ ifIndex: 10, ip: '10.0.0.50', mac: 'BB:00:00:00:00:50', type: 'dynamic' }],
  bridge: { address: 'AA:00:00:00:00:00', numPorts: 2, ports: [{ port: 1, ifIndex: 1 }, { port: 2, ifIndex: 2 }] },
  vlans: [{ id: 20, name: 'camaras', egressPorts: [1, 2], untaggedPorts: [2] }],
  vlanCurrent: [{ id: 20, fdbId: 20, egressPorts: [1, 2], untaggedPorts: [2], status: 'permanent' }],
  pvids: [{ port: 1, vlan: 1 }, { port: 2, vlan: 20 }],
  fdb: [{ mac: 'BB:00:00:00:00:50', port: 2, status: 'learned', fdbId: 20, vlan: 20 }, { mac: 'CC:00:00:00:00:01', port: 7, status: 'learned', fdbId: 1, vlan: null }],
  lldp: {
    local: { chassisIdSubtype: 'macAddress', chassisId: 'AA:00:00:00:00:00', sysName: 'sw1' },
    ports: [{ num: 1, idSubtype: 'interfaceName', id: 'ge-1', desc: 'Puerto 1' }, { num: 3, idSubtype: 'local', id: '3', desc: 'otro' }],
    neighbors: [
      { localPort: 1, remIndex: 1, chassisIdSubtype: 'macAddress', chassisId: 'DD:00:00:00:00:01', portIdSubtype: 'interfaceName', portId: 'ge-0/0/1', portDesc: null, sysName: 'router', sysDesc: 'Router de muestra', capsSupported: ['bridge', 'router'], capsEnabled: ['router'], managementAddresses: ['10.0.0.1'] },
      { localPort: 3, remIndex: 2, chassisIdSubtype: 'local', chassisId: 'x', portIdSubtype: 'local', portId: 'y', portDesc: null, sysName: null, sysDesc: null, capsSupported: ['bridge'], capsEnabled: [], managementAddresses: [] },
    ],
  },
  cdp: [{ ifIndex: 2, deviceIndex: 1, deviceId: 'ap-sala', devicePort: 'Gi0', platform: 'AP de muestra', address: '10.0.0.60', capabilities: ['transparentBridge'] }],
});

test('forma general: esquema, bloques y adaptador', () => {
  const u = toUnified(reading(), { ip: '10.0.0.2', observedAt: '2026-12-13T10:00:00.000Z' });
  assert.equal(u.schema, UNIFIED_SCHEMA);
  assert.equal(u.ip, '10.0.0.2');
  assert.equal(u.observedAt, '2026-12-13T10:00:00.000Z');
  assert.equal(u.readingStatus, 'ok');
  assert.deepEqual(u.adapter, { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1 });
  for (const b of UNIFIED_BLOCKS) assert.ok(u.provenance[b], `procedencia de ${b}`);
});

test('equipo: funciones por BRIDGE-MIB e ipForwarding; lo que no se lee todavía queda en null', () => {
  const u = toUnified(reading());
  assert.deepEqual(u.device.functions, ['switch', 'router']);
  assert.equal(u.device.chassisMac, 'AA:00:00:00:00:00');
  assert.equal(u.device.enterprise, 99999);
  for (const k of ['vendor', 'model', 'firmware', 'os', 'serial']) assert.equal(u.device[k], null, `${k} no se inventa`);
});

test('interfaces: clase por ifType, puerto de bridge, modo del puerto y campos no leídos en null', () => {
  const u = toUnified(reading());
  const by = new Map(u.interfaces.map((i) => [i.index, i]));
  assert.equal(by.get(1).class, 'physical');
  assert.equal(by.get(10).class, 'vlan');
  assert.equal(by.get(99).class, 'loopback');
  assert.equal(by.get(50).class, 'other', 'tipo desconocido');
  assert.equal(by.get(1).bridgePort, 1);
  assert.equal(by.get(10).bridgePort, null);
  assert.equal(by.get(2).alias, 'AP sala');
  for (const k of ['duplex', 'mtu', 'counters', 'zone', 'parentIndex', 'aggregateIndex']) assert.equal(by.get(1)[k], null, `${k} no está en la lectura`);
  // Puerto 1: VLAN 20 con etiqueta y PVID 1 → troncal; puerto 2: solo la 20 sin etiqueta → acceso.
  assert.deepEqual([by.get(1).mode, by.get(1).nativeVlan, by.get(1).allowedVlans], ['trunk', 1, [20]]);
  assert.deepEqual([by.get(2).mode, by.get(2).nativeVlan, by.get(2).allowedVlans], ['access', 20, [20]]);
  assert.equal(by.get(10).mode, null, 'interfaz VLAN: el modo no aplica');
  assert.ok(u.interfaces.every((i) => i.class === null || INTERFACE_CLASSES.includes(i.class)));
});

test('VLAN: puertos sin etiqueta, con etiqueta y por PVID, y las cuatro clases', () => {
  const [v] = toUnified(reading()).vlans;
  assert.deepEqual(v, {
    id: 20, name: 'camaras', untaggedPorts: [2], taggedPorts: [1], pvidPorts: [2],
    configured: true, active: true, status: 'permanent', trunkInterfaces: [1], macCount: 1, trafficObserved: true,
  });
});

test('reenvío: interfaz por el puerto de bridge; un puerto sin interfaz conocida queda en null', () => {
  const { fdb } = toUnified(reading());
  assert.deepEqual(fdb[0], { mac: 'BB:00:00:00:00:50', vlan: 20, fdbId: 20, port: 2, ifIndex: 2, status: 'learned', locates: true });
  assert.equal(fdb[1].ifIndex, null);
  assert.equal(fdb[1].vlan, null, 'VLAN desconocida: no se supone');
});

test('vecinos: LLDP y CDP en una lista; el puerto LLDP se asocia a una interfaz solo si coincide el nombre', () => {
  const { neighbors } = toUnified(reading());
  assert.equal(neighbors.length, 3);
  const [l1, l2, c] = neighbors;
  assert.equal(l1.protocol, 'lldp');
  assert.equal(l1.localIfIndex, 1);
  assert.equal(l1.localPortName, 'ge-1');
  assert.equal(l1.remoteName, 'router');
  assert.deepEqual(l1.capabilities, ['router'], 'las habilitadas antes que las admitidas');
  assert.deepEqual(l1.managementAddresses, ['10.0.0.1']);
  assert.equal(l2.localIfIndex, null, 'sin coincidencia de nombre, no se asocia');
  assert.deepEqual(l2.capabilities, ['bridge']);
  assert.equal(c.protocol, 'cdp');
  assert.equal(c.localIfIndex, 2);
  assert.equal(c.localPortName, 'ge-2');
  assert.equal(c.platform, 'AP de muestra');
  assert.deepEqual(c.managementAddresses, ['10.0.0.60']);
});

test('procedencia: estado por bloque y fuentes', () => {
  const p = toUnified(reading()).provenance;
  assert.deepEqual(p.device, { status: 'ok', sources: ['snmp:SNMPv2-MIB'], entity: 'not-read' }, 'sin ENTITY-MIB en la lectura: no leída');
  assert.deepEqual(p.interfaces, { status: 'ok', sources: ['snmp:IF-MIB'] }, 'ifXTable vacía no quita el ok de ifTable');
  assert.deepEqual(p.fdb.sources, ['snmp:BRIDGE-MIB', 'snmp:Q-BRIDGE-MIB']);
  assert.deepEqual(p.neighbors.sources, ['snmp:LLDP-MIB', 'snmp:CISCO-CDP-MIB']);
  assert.deepEqual(p.routes, { status: 'not-read', sources: [] });
  assert.deepEqual(p.firewall, { status: 'not-read', sources: [] });
  assert.equal(p.adapterTables, undefined);
});

test('procedencia: tabla con error, truncada, salteada por la credencial y sin datos', () => {
  const r = reading();
  r.tables.ifXTable = T('error', { reason: 'timeout' });
  r.tables.dot1qTpFdbTable = T('truncated');
  for (const k of ['lldpLocPortTable', 'lldpRemTable', 'lldpRemManAddrTable', 'cdpCacheTable']) r.tables[k] = T('skipped', { reason: 'auth' });
  for (const k of ['ipNetToPhysicalTable', 'ipNetToMediaTable']) r.tables[k] = T('unavailable');
  const p = toUnified(r).provenance;
  assert.equal(p.interfaces.status, 'partial');
  assert.equal(p.fdb.status, 'truncated');
  assert.equal(p.neighbors.status, 'skipped');
  assert.equal(p.arp.status, 'unavailable');
  r.tables.ifTable = T('error');
  assert.equal(toUnified(r).provenance.interfaces.status, 'error');
});

test('tablas propias del adaptador y uso del genérico de respaldo quedan registrados', () => {
  const r = reading();
  r.tables.jnxBoxTable = T('ok');
  r.tables.adapterScalars = T('ok');
  r.adapter = { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1, score: 0, reason: '', fallback: { from: 'juniper', reason: 'normalize-failed' } };
  const u = toUnified(r);
  assert.deepEqual(u.adapter.fallback, { from: 'juniper', reason: 'normalize-failed' });
  assert.deepEqual(u.provenance.adapterTables, { adapter: 'generic-snmp', tables: { jnxBoxTable: 'ok' } });
});

test('lectura anterior a 1.6.0 (sin adaptador ni tablas) y lectura vacía', () => {
  const r = reading();
  delete r.adapter;
  delete r.tables;
  const u = toUnified(r);
  assert.deepEqual(u.adapter, { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1, legacy: true });
  assert.equal(u.interfaces.length, 5, 'los datos se normalizan igual');
  assert.equal(u.provenance.interfaces.status, 'not-read', 'sin estado por tabla guardado');
  const empty = toUnified(null);
  assert.deepEqual([empty.interfaces, empty.vlans, empty.fdb, empty.neighbors, empty.arp, empty.addresses], [[], [], [], [], [], []]);
  assert.equal(empty.provenance.device.status, 'unavailable');
  assert.deepEqual(empty.device.functions, []);
});

test('es pura: no modifica la lectura', () => {
  const r = reading();
  const copy = structuredClone(r);
  toUnified(r);
  assert.deepEqual(r, copy);
});

test('15.3: el equipo lleva la identificación y el modelo el perfil de capacidades', () => {
  const r = { ...reading(), entities: [{ index: 1, class: 'chassis', containedIn: 0, model: 'MODELO-MUESTRA', softwareRev: '2.0', firmwareRev: null, serial: 'SN-MUESTRA', mfgName: 'Fabricante de muestra' }], tables: { ...reading().tables, entPhysicalTable: T('ok') } };
  const u = toUnified(r);
  assert.deepEqual([u.device.vendor, u.device.model, u.device.os, u.device.firmware, u.device.serial], ['Fabricante de muestra', 'MODELO-MUESTRA', '2.0', null, 'SN-MUESTRA']);
  assert.equal(u.device.identity.serial.source, 'snmp:ENTITY-MIB');
  assert.deepEqual(u.provenance.device, { status: 'ok', sources: ['snmp:SNMPv2-MIB', 'snmp:ENTITY-MIB'], entity: 'ok' });
  assert.equal(u.provenance.adapterTables, undefined, 'ENTITY-MIB es estándar, no del adaptador');
  assert.equal(u.capabilities.length, 10);
  assert.equal(u.capabilities.find((c) => c.id === 'interfaces').state, 'verified');

  const legacy = toUnified({ system: { name: 'viejo', enterprise: 12356 } });
  assert.deepEqual([legacy.device.vendor, legacy.device.model], ['Fortinet', null], 'sin ENTITY-MIB: el fabricante sale de la empresa');
  assert.equal(legacy.capabilities[0].state, 'verified');
});
