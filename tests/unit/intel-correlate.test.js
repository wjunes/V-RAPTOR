/**
 * Correlación entre equipos (fase 15, bloque 15.6; especificación §8). Las lecturas son muestras
 * sintéticas armadas a mano con la forma de services/snmp/mibs.js, no capturadas de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate, matchInterface, vlanOfInterface, EVIDENCE_CLASSES, LINK_TYPES, DISCREPANCY_KINDS } from '../../src/services/intel/correlate.js';

const SW1_MAC = 'AA:00:00:00:01:00';
const SW2_MAC = 'AA:00:00:00:02:00';
const AP_MAC = 'AA:00:00:00:0A:01';
const PC_MAC = '00:00:00:00:00:64';
const STRANGER = 'CC:00:00:00:00:99';

const iface = (index, name, o = {}) => ({ index, name, descr: name, alias: null, type: 6, adminStatus: 'up', operStatus: 'up', speedMbps: 1000, mac: null, ...o });
const T = (status) => ({ status, values: status === 'ok' ? 3 : 0 });
const ent = (o) => ({ index: 1, class: 'chassis', containedIn: 0, descr: null, name: null, hardwareRev: null, firmwareRev: null, softwareRev: null, serial: null, mfgName: null, model: null, ...o });
const lldpNeighbor = (localPort, chassisId, portId, sysName, o = {}) => ({ localPort, remIndex: localPort, chassisIdSubtype: 'macAddress', chassisId, portIdSubtype: 'interfaceName', portId, portDesc: null, sysName, sysDesc: null, capsSupported: [], capsEnabled: [], managementAddresses: [], ...o });

/** Switch 1: troncal hacia el switch 2 (ge-1), un PC (ge-2), un AP (ge-3) y una MAC desconocida (ge-4). */
const sw1 = () => ({
  status: 'ok',
  tables: { ifTable: T('ok'), dot1qTpFdbTable: T('ok'), lldpRemTable: T('ok') },
  system: { name: 'sw1', descr: 'Switch de muestra', objectId: '1.3.6.1.4.1.99999.1', enterprise: 99999 },
  interfaces: [iface(1, 'ge-1'), iface(2, 'ge-2'), iface(3, 'ge-3'), iface(4, 'ge-4')],
  addresses: [{ ip: '10.0.0.2', prefix: 24, ifIndex: 1 }],
  bridge: { address: SW1_MAC, numPorts: 4, ports: [1, 2, 3, 4].map((p) => ({ port: p, ifIndex: p })) },
  portVlans: [{ ifIndex: 1, mode: 'trunk', nativeVlan: 1, allowedVlans: [1, 20, 30] }],
  fdb: [
    { mac: SW2_MAC, port: 1, status: 'learned', vlan: 1 },
    { mac: PC_MAC, port: 2, status: 'learned', vlan: 1 },
    { mac: AP_MAC, port: 3, status: 'learned', vlan: 1 },
    { mac: STRANGER, port: 4, status: 'learned', vlan: 1 },
  ],
  lldp: {
    local: { chassisIdSubtype: 'macAddress', chassisId: SW1_MAC, sysName: 'sw1' },
    ports: [{ num: 1, id: 'ge-1', desc: null }, { num: 3, id: 'ge-3', desc: null }],
    neighbors: [
      lldpNeighbor(1, SW2_MAC, 'ge-0/0/1', 'sw2'),
      lldpNeighbor(3, AP_MAC, 'eth0', 'ap-sala', { capsEnabled: ['wlanAccessPoint'] }),
    ],
  },
});

/** Switch 2: el otro extremo del troncal, a 100 Mb/s, con otra VLAN nativa y sin la 30. */
const sw2 = () => ({
  status: 'ok',
  tables: { ifTable: T('ok'), dot1qTpFdbTable: T('ok'), lldpRemTable: T('ok'), entPhysicalTable: T('ok') },
  system: { name: 'sw2', descr: 'Switch de muestra', objectId: '1.3.6.1.4.1.99999.2', enterprise: 99999 },
  entities: [ent({ mfgName: 'Fabricante', model: 'X-1' })],
  identityHints: [{ field: 'model', value: 'X-2', source: 'snmp:FABRICANTE-MIB', certainty: 'confirmed' }],
  interfaces: [iface(1, 'ge-0/0/1', { speedMbps: 100 }), iface(2, 'ge-0/0/2'), iface(50, 'irb.20', { type: 53, classHint: 'vlan', speedMbps: null })],
  addresses: [{ ip: '10.0.0.3', prefix: 24, ifIndex: 50 }, { ip: '10.0.20.1', prefix: 24, ifIndex: 50 }],
  bridge: { address: SW2_MAC, numPorts: 2, ports: [{ port: 1, ifIndex: 1 }, { port: 2, ifIndex: 2 }] },
  portVlans: [{ ifIndex: 1, mode: 'trunk', nativeVlan: 10, allowedVlans: [1, 20] }],
  // La MAC del switch 1 aprendida en ge-0/0/2, no en ge-0/0/1 donde está su vecino LLDP.
  fdb: [{ mac: SW1_MAC, port: 2, status: 'learned', vlan: 1 }],
  lldp: { local: { chassisIdSubtype: 'macAddress', chassisId: SW2_MAC, sysName: 'sw2' }, ports: [{ num: 1, id: 'ge-0/0/1', desc: null }], neighbors: [lldpNeighbor(1, SW1_MAC, 'ge-1', 'sw1')] },
});

const DEVICES = [
  { id: 1, ip: '10.0.0.2', mac: null, hostname: null },
  { id: 2, ip: '10.0.0.3', mac: null, hostname: null },
  { id: 3, ip: '10.0.0.50', mac: AP_MAC, hostname: 'ap-recepcion', inferredType: 'access-point' },
  { id: 4, ip: '10.0.0.100', mac: PC_MAC, hostname: 'pc-1', inferredType: 'workstation' },
];
const READINGS = () => [
  { ip: '10.0.0.2', runId: 7, observedAt: '2026-12-14T10:00:00.000Z', data: sw1() },
  { ip: '10.0.0.3', runId: 7, observedAt: '2026-12-14T10:00:05.000Z', data: sw2() },
];

test('constantes del motor', () => {
  assert.deepEqual(EVIDENCE_CLASSES, ['corroborated', 'confirmed', 'inferred', 'unknown']);
  assert.ok(LINK_TYPES.includes('switch-switch'));
  assert.equal(DISCREPANCY_KINDS.length, 6);
});

test('asociación con el inventario por IP, MAC de chasis o MAC de una interfaz', () => {
  const c = correlate({ devices: DEVICES, readings: READINGS() });
  assert.deepEqual(c.devices.map((d) => [d.ip, d.deviceId, d.matchedBy]), [['10.0.0.2', 1, ['ip']], ['10.0.0.3', 2, ['ip']]]);
  // Equipo del inventario conocido solo por la MAC de chasis (otra IP de administración).
  const byChassis = correlate({ devices: [{ id: 9, ip: '192.168.1.9', mac: SW1_MAC }], readings: READINGS().slice(0, 1) });
  assert.deepEqual([byChassis.devices[0].deviceId, byChassis.devices[0].matchedBy], [9, ['chassis-mac']]);
  const none = correlate({ devices: [], readings: READINGS().slice(0, 1) });
  assert.deepEqual([none.devices[0].deviceId, none.devices[0].matchedBy], [null, []]);
});

test('enlace informado por los dos extremos y por la tabla de reenvío: corroborado, entre switches y troncal', () => {
  const c = correlate({ devices: DEVICES, readings: READINGS() });
  const link = c.links.find((l) => [l.a.ip, l.b.ip].sort().join() === '10.0.0.2,10.0.0.3');
  assert.ok(link);
  assert.equal(c.links.filter((l) => l.a.deviceId && l.b.deviceId && [l.a.deviceId, l.b.deviceId].sort().join() === '1,2').length, 1, 'deduplicado');
  assert.equal(link.evidenceClass, 'corroborated');
  assert.equal(link.type, 'switch-switch');
  assert.deepEqual(link.evidence.map((e) => [e.source, e.origin]).sort(), [['fdb', '10.0.0.2'], ['lldp', '10.0.0.2'], ['lldp', '10.0.0.3']]);
  const ends = Object.fromEntries([link.a, link.b].map((e) => [e.ip, e.port]));
  assert.deepEqual(ends, { '10.0.0.2': 'ge-1', '10.0.0.3': 'ge-0/0/1' });
  assert.deepEqual(link.trunk, { allowedVlans: [1, 20], nativeVlans: [1, 10], bothEnds: true });
  // Un solo extremo leído: confirmado, no corroborado.
  const one = correlate({ devices: DEVICES, readings: [{ ...READINGS()[0], data: { ...sw1(), fdb: [] } }] });
  assert.equal(one.links.find((l) => l.b.name === 'sw2' || l.a.name === 'sw2').evidenceClass, 'confirmed');
});

test('enlace hacia un AP del inventario: confirmado, de AP; un vecino sin datos es desconocido', () => {
  const c = correlate({ devices: DEVICES, readings: READINGS().slice(0, 1) });
  const ap = c.links.find((l) => l.b.deviceId === 3 || l.a.deviceId === 3);
  assert.equal(ap.type, 'access-point');
  assert.equal(ap.evidenceClass, 'corroborated', 'LLDP más la MAC del AP en ese puerto');
  const data = sw1();
  data.lldp.neighbors.push(lldpNeighbor(4, null, null, null, { chassisIdSubtype: 'local', chassisId: null, portIdSubtype: 'local' }));
  data.fdb = [];
  const c2 = correlate({ devices: [], readings: [{ ip: '10.0.0.2', runId: 1, observedAt: 'x', data }] });
  assert.deepEqual(c2.links.map((l) => l.evidenceClass).sort(), ['confirmed', 'confirmed', 'unknown']);
});

test('discrepancias del troncal: velocidad, VLAN nativa y VLAN permitidas', () => {
  const c = correlate({ devices: DEVICES, readings: READINGS() });
  const kinds = (k) => c.discrepancies.filter((d) => d.kind === k);
  const [speed] = kinds('link-speed-mismatch');
  assert.deepEqual([speed.a.value, speed.b.value].sort(), ['100 Mb/s', '1000 Mb/s']);
  assert.equal(speed.fingerprint, 'link-speed-mismatch:10.0.0.2:1|10.0.0.3:1');
  assert.equal(speed.status, 'open');
  assert.deepEqual([kinds('native-vlan-mismatch')[0].a.value, kinds('native-vlan-mismatch')[0].b.value].sort(), ['VLAN 1', 'VLAN 10']);
  const allowed = kinds('allowed-vlans-mismatch')[0];
  assert.deepEqual([allowed.a.value, allowed.b.value].sort(), ['30', '—']);
  const link = c.links.find((l) => l.evidenceClass === 'corroborated' && l.type === 'switch-switch');
  assert.equal(link.discrepancies.length, 3);
  // Con la misma velocidad y configuración, ninguna.
  const fixed = sw2();
  fixed.interfaces[0].speedMbps = 1000;
  fixed.portVlans = [{ ifIndex: 1, mode: 'trunk', nativeVlan: 1, allowedVlans: [1, 20, 30] }];
  const ok = correlate({ devices: DEVICES, readings: [READINGS()[0], { ...READINGS()[1], data: fixed }] });
  assert.deepEqual(ok.discrepancies.filter((d) => d.kind.startsWith('link') || d.kind.includes('vlan')), []);
});

test('discrepancias de equipo: vecino y tabla de reenvío en puertos distintos, identidad y nombre', () => {
  const statuses = new Map([['identity-mismatch:10.0.0.3:model:x-2', { status: 'expected', note: 'cambio de chasis', updatedAt: '2026-12-14T11:00:00.000Z' }]]);
  const c = correlate({ devices: DEVICES, readings: READINGS(), statuses });
  const port = c.discrepancies.find((d) => d.kind === 'neighbor-port-mismatch');
  assert.equal(port.fingerprint, `neighbor-port-mismatch:10.0.0.3:1:${SW1_MAC}`);
  assert.deepEqual([port.a.source, port.a.value, port.b.source, port.b.value], ['lldp', 'ge-0/0/1', 'fdb', 'ge-0/0/2']);
  const id = c.discrepancies.find((d) => d.kind === 'identity-mismatch');
  assert.deepEqual([id.field, id.a.value, id.a.source, id.b.value, id.b.source], ['model', 'X-1', 'snmp:ENTITY-MIB', 'X-2', 'snmp:FABRICANTE-MIB']);
  assert.deepEqual([id.status, id.note], ['expected', 'cambio de chasis'], 'el estado guardado se aplica por huella');
  const name = c.discrepancies.find((d) => d.kind === 'neighbor-name-mismatch');
  assert.deepEqual([name.a.value, name.b.value], ['ap-sala', 'ap-recepcion']);
  // Una pista probable distinta no es discrepancia.
  const probable = sw2();
  probable.identityHints = [{ field: 'model', value: 'X-2', source: 'snmp:sysDescr' }];
  assert.equal(correlate({ devices: DEVICES, readings: [{ ...READINGS()[1], data: probable }] }).discrepancies.some((d) => d.kind === 'identity-mismatch'), false);
});

test('capa lógica, puertos con MAC desconocidas y antigüedad', () => {
  const c = correlate({ devices: DEVICES, readings: READINGS(), now: Date.parse('2026-12-30T00:00:00.000Z') });
  assert.deepEqual(c.logical.gateways.map((g) => [g.ip, g.deviceIp, g.interface, g.vlan, g.vlanCertainty]), [['10.0.0.3', '10.0.0.3', 'irb.20', 20, 'probable'], ['10.0.20.1', '10.0.0.3', 'irb.20', 20, 'probable']]);
  assert.deepEqual(c.unknownPorts.map((p) => [p.deviceIp, p.port, p.macs, p.evidenceClass, p.historical]), [['10.0.0.2', 'ge-4', 1, 'unknown', true]]);
  assert.equal(c.devices[0].fdbAge.historical, true);
});

test('auxiliares: interfaz por el puerto del vecino y VLAN de una interfaz lógica', () => {
  const ifs = [iface(1, 'Gi1/0/1', { mac: 'AA:00:00:00:00:01' }), iface(2, 'Gi1/0/2', { alias: 'uplink' })];
  assert.equal(matchInterface(ifs, { remotePortId: 'gi1/0/1' }), 1);
  assert.equal(matchInterface(ifs, { remotePortId: 'AA:00:00:00:00:01', remotePortIdSubtype: 'macAddress' }), 1);
  assert.equal(matchInterface(ifs, { remotePortId: 'x', remotePortDesc: 'uplink' }), 2);
  assert.equal(matchInterface(ifs, { remotePortId: 'nada' }), null);
  assert.deepEqual(vlanOfInterface({ name: 'Vlan20' }), { vlan: 20, certainty: 'confirmed' });
  assert.deepEqual(vlanOfInterface({ name: 'irb.30' }), { vlan: 30, certainty: 'probable' });
  assert.deepEqual(vlanOfInterface({ name: 'ge-0/0/1.100' }), { vlan: 100, certainty: 'probable' });
  assert.deepEqual(vlanOfInterface({ name: 'ge-0/0/1.0' }), { vlan: null, certainty: null });
  assert.deepEqual(vlanOfInterface({ name: 'lo0' }), { vlan: null, certainty: null });
});
