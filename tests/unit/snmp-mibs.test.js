/**
 * Interpretación de las MIB de la §4 (fase 12, bloque 11.3) con valores de muestra armados
 * según cada MIB (no leídos de un equipo real): tablas antiguas de IP-MIB, BRIDGE-MIB sin
 * Q-BRIDGE, FDB id sin VLAN única, LLDP con direcciones de red, CDP y valores ausentes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCALARS, TABLES, bytesToIp, interpret, octetsToMac, octetsToText, portListToPorts } from '../../src/services/snmp/mibs.js';
import { SNMP_LIMITS, runStatus, validateSnmpTargets } from '../../src/services/snmp/run.js';

const hex = (text) => Buffer.from(text, 'utf8').toString('hex');
const col = (key, name) => TABLES.find((t) => t.key === key).columns[name];
/** walks: { [oid de columna]: { values } } a partir de [tabla, columna, índice, tipo, valor]. */
function walksOf(rows) {
  const w = {};
  for (const [key, name, index, type, value] of rows) {
    const oid = col(key, name);
    (w[oid] ??= { values: [], truncated: false }).values.push({ oid: `${oid}.${index}`, type, value });
  }
  return w;
}

test('valores: texto, MAC, IP y PortList', () => {
  assert.equal(octetsToText(hex('Switch 24p')), 'Switch 24p');
  assert.equal(octetsToText(`${hex('nombre')}0000`), 'nombre', 'NUL al final');
  assert.equal(octetsToText('00ff10'), null, 'binario');
  assert.equal(octetsToText(''), '');
  assert.equal(octetsToMac('a0b1c2d3e4f5'), 'A0:B1:C2:D3:E4:F5');
  assert.equal(octetsToMac('a0b1'), null);
  assert.equal(bytesToIp([192, 168, 1, 1]), '192.168.1.1');
  assert.equal(bytesToIp([0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]), 'fe80::1');
  assert.equal(bytesToIp([1, 2, 3]), null);
  assert.deepEqual(portListToPorts('8001'), [1, 16]);
  assert.deepEqual(portListToPorts('00000080'), [25]);
  assert.deepEqual(portListToPorts(''), []);
  assert.deepEqual(portListToPorts(undefined), []);
});

test('equipo sin nada: todo vacío o null, sin errores', () => {
  const r = interpret({ scalars: Object.values(SCALARS).map((oid) => ({ oid, type: 'noSuchObject', value: null })), walks: {} });
  assert.deepEqual(r.system, { descr: null, objectId: null, enterprise: null, upTimeTicks: null, name: null, location: null, services: null });
  assert.equal(r.ipForwarding, null);
  assert.equal(r.bridge, null);
  assert.equal(r.lldp.local, null);
  for (const k of ['interfaces', 'addresses', 'arp', 'vlans', 'pvids', 'fdb', 'cdp']) assert.deepEqual(r[k], [], k);
  assert.deepEqual(r.lldp.neighbors, []);
});

test('sistema: número de empresa de sysObjectID como número; sysContact no se lee', () => {
  assert.equal(Object.values(SCALARS).includes('1.3.6.1.2.1.1.4.0'), false, 'sin sysContact (S-D5)');
  const r = interpret({ scalars: [
    { oid: SCALARS.sysObjectID, type: 'oid', value: '1.3.6.1.4.1.9.1.1208' },
    { oid: SCALARS.sysName, type: 'octets', value: hex('sw-core') },
    { oid: SCALARS.sysServices, type: 'integer', value: 6 },
    { oid: SCALARS.ipForwarding, type: 'integer', value: 2 },
  ] });
  assert.equal(r.system.enterprise, 9);
  assert.equal(r.system.name, 'sw-core');
  assert.equal(r.system.services, 6);
  assert.equal(r.ipForwarding, false);
});

test('interfaces: ifHighSpeed tiene prioridad; ifSpeed en bit/s como respaldo', () => {
  const r = interpret({ walks: walksOf([
    ['ifTable', 'descr', 1, 'octets', hex('GigabitEthernet1/0/1')],
    ['ifTable', 'speed', 1, 'gauge', 4294967295],
    ['ifTable', 'operStatus', 1, 'integer', 1],
    ['ifTable', 'adminStatus', 1, 'integer', 1],
    ['ifTable', 'physAddress', 1, 'octets', 'a0b1c2d3e4f5'],
    ['ifTable', 'descr', 2, 'octets', hex('Fa0/2')],
    ['ifTable', 'speed', 2, 'gauge', 100000000],
    ['ifTable', 'operStatus', 2, 'integer', 2],
    ['ifTable', 'physAddress', 2, 'octets', ''],
    ['ifXTable', 'name', 1, 'octets', hex('Gi1/0/1')],
    ['ifXTable', 'highSpeed', 1, 'gauge', 10000],
    ['ifXTable', 'alias', 1, 'octets', hex('Uplink core')],
    ['ifXTable', 'alias', 2, 'octets', ''],
  ]) });
  assert.deepEqual(r.interfaces[0], { index: 1, name: 'Gi1/0/1', descr: 'GigabitEthernet1/0/1', alias: 'Uplink core', type: null, adminStatus: 'up', operStatus: 'up', speedMbps: 10000, mac: 'A0:B1:C2:D3:E4:F5', mtu: null, duplex: null, counters: null });
  assert.deepEqual(r.interfaces[1], { index: 2, name: null, descr: 'Fa0/2', alias: null, type: null, adminStatus: null, operStatus: 'down', speedMbps: 100, mac: null, mtu: null, duplex: null, counters: null });
});

test('IP-MIB: tablas antiguas (ipAddrTable e ipNetToMediaTable) y entradas inválidas', () => {
  const r = interpret({ walks: walksOf([
    ['ipAddrTable', 'ifIndex', '192.168.10.1', 'integer', 5],
    ['ipAddrTable', 'netMask', '192.168.10.1', 'ip', '255.255.255.0'],
    ['ipNetToMediaTable', 'physAddress', '5.192.168.10.20', 'octets', '001122334455'],
    ['ipNetToMediaTable', 'type', '5.192.168.10.20', 'integer', 3],
    ['ipNetToMediaTable', 'physAddress', '5.192.168.10.21', 'octets', '001122334466'],
    ['ipNetToMediaTable', 'type', '5.192.168.10.21', 'integer', 2],
  ]) });
  assert.deepEqual(r.addresses, [{ ip: '192.168.10.1', prefix: 24, ifIndex: 5, type: 1 }]);
  assert.deepEqual(r.arp, [{ ifIndex: 5, ip: '192.168.10.20', mac: '00:11:22:33:44:55', type: 'dynamic' }], 'la entrada inválida no se usa');
});

test('IP-MIB moderna: IPv6 en el índice y prefijo desde el puntero', () => {
  const v6 = '2.16.253.0.0.0.0.0.0.0.0.0.0.0.0.0.0.1';
  const r = interpret({ walks: walksOf([
    ['ipAddressTable', 'ifIndex', v6, 'integer', 3],
    ['ipAddressTable', 'type', v6, 'integer', 1],
    ['ipAddressTable', 'prefix', v6, 'oid', '1.3.6.1.2.1.4.32.1.5.3.2.16.253.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.64'],
    ['ipNetToPhysicalTable', 'physAddress', `3.${v6}`, 'octets', '0011223344aa'],
    ['ipNetToPhysicalTable', 'type', `3.${v6}`, 'integer', 4],
  ]) });
  assert.deepEqual(r.addresses, [{ ip: 'fd00::1', prefix: 64, ifIndex: 3, type: 1 }]);
  assert.deepEqual(r.arp, [{ ifIndex: 3, ip: 'fd00::1', mac: '00:11:22:33:44:AA', type: 'static' }]);
});

test('BRIDGE-MIB sin Q-BRIDGE: la VLAN de cada MAC no se conoce', () => {
  const r = interpret({
    scalars: [{ oid: SCALARS.dot1dBaseNumPorts, type: 'integer', value: 8 }],
    walks: walksOf([
      ['dot1dBasePortTable', 'ifIndex', 1, 'integer', 10101],
      ['dot1dTpFdbTable', 'port', '0.17.34.51.68.85', 'integer', 1],
      ['dot1dTpFdbTable', 'status', '0.17.34.51.68.85', 'integer', 3],
    ]),
  });
  assert.deepEqual(r.bridge, { address: null, numPorts: 8, ports: [{ port: 1, ifIndex: 10101 }] });
  assert.deepEqual(r.fdb, [{ mac: '00:11:22:33:44:55', port: 1, status: 'learned', fdbId: null, vlan: null }]);
});

test('Q-BRIDGE: un FDB id compartido por varias VLAN no se atribuye a ninguna', () => {
  const r = interpret({ walks: walksOf([
    ['dot1qVlanCurrentTable', 'fdbId', '0.10', 'gauge', 1],
    ['dot1qVlanCurrentTable', 'fdbId', '0.20', 'gauge', 1],
    ['dot1qVlanCurrentTable', 'fdbId', '0.30', 'gauge', 30],
    ['dot1qTpFdbTable', 'port', '1.0.17.34.51.68.85', 'integer', 2],
    ['dot1qTpFdbTable', 'port', '30.0.17.34.51.68.86', 'integer', 3],
    ['dot1qTpFdbTable', 'port', '99.0.17.34.51.68.87', 'integer', 4],
  ]) });
  assert.deepEqual(r.fdb.map((f) => [f.mac, f.fdbId, f.vlan]), [['00:11:22:33:44:55', 1, null], ['00:11:22:33:44:56', 30, 30], ['00:11:22:33:44:57', 99, null]]);
});

test('LLDP: chasis por dirección de red, capacidades y direcciones de administración IPv6', () => {
  const idx = '0.7.2';
  const r = interpret({ walks: walksOf([
    ['lldpRemTable', 'chassisIdSubtype', idx, 'integer', 5],
    ['lldpRemTable', 'chassisId', idx, 'octets', '01c0a80001'],
    ['lldpRemTable', 'portIdSubtype', idx, 'integer', 3],
    ['lldpRemTable', 'portId', idx, 'octets', 'a0b1c2d3e4f5'],
    ['lldpRemTable', 'capsEnabled', idx, 'bits', '2400'],
    ['lldpRemManAddrTable', 'ifSubtype', `${idx}.2.16.253.0.0.0.0.0.0.0.0.0.0.0.0.0.0.9`, 'integer', 2],
    ['lldpRemManAddrTable', 'ifSubtype', `${idx}.1.4.192.168.0.1`, 'integer', 2],
  ]) });
  const n = r.lldp.neighbors[0];
  assert.equal(n.localPort, 7);
  assert.equal(n.remIndex, 2);
  assert.equal(n.chassisId, '192.168.0.1');
  assert.equal(n.portId, 'A0:B1:C2:D3:E4:F5');
  assert.deepEqual(n.capsEnabled, ['bridge', 'telephone']);
  assert.deepEqual(n.managementAddresses.sort(), ['192.168.0.1', 'fd00::9']);
});

test('CDP: dirección, plataforma y capacidades', () => {
  const r = interpret({ walks: walksOf([
    ['cdpCacheTable', 'addressType', '10101.1', 'integer', 1],
    ['cdpCacheTable', 'address', '10101.1', 'octets', 'c0a80002'],
    ['cdpCacheTable', 'deviceId', '10101.1', 'octets', hex('ap-sala.example')],
    ['cdpCacheTable', 'devicePort', '10101.1', 'octets', hex('GigabitEthernet0')],
    ['cdpCacheTable', 'platform', '10101.1', 'octets', hex('AIR-AP')],
    ['cdpCacheTable', 'capabilities', '10101.1', 'octets', '00000009'],
  ]) });
  assert.deepEqual(r.cdp, [{ ifIndex: 10101, deviceIndex: 1, deviceId: 'ap-sala.example', devicePort: 'GigabitEthernet0', platform: 'AIR-AP', address: '192.168.0.2', capabilities: ['router', 'switch'] }]);
});

test('destinos: privados, sin repetir y como máximo 32', () => {
  assert.deepEqual(validateSnmpTargets([{ ip: '192.168.0.1', credentialId: 1 }, { ip: 'FD00::1', credentialId: null }]), { ok: true, targets: [{ ip: '192.168.0.1', credentialId: 1 }, { ip: 'fd00::1', credentialId: null }] });
  assert.equal(validateSnmpTargets([{ ip: '8.8.8.8' }]).ok, false);
  assert.equal(validateSnmpTargets([{ ip: '127.0.0.1' }]).ok, false, 'loopback solo en pruebas');
  assert.equal(validateSnmpTargets([{ ip: '127.0.0.1' }], { allowLoopback: true }).ok, true);
  assert.equal(validateSnmpTargets([{ ip: 'router' }]).ok, false);
  assert.match(validateSnmpTargets([{ ip: '10.0.0.1' }, { ip: '10.0.0.1' }]).errors[0], /repetida/);
  assert.equal(validateSnmpTargets([]).ok, false);
  const many = Array.from({ length: SNMP_LIMITS.maxTargets + 1 }, (_v, i) => ({ ip: `10.0.0.${i + 1}` }));
  assert.match(validateSnmpTargets(many).errors[0], /32/);
});

test('estado de la corrida', () => {
  const ok = { status: 'ok' };
  const partial = { status: 'partial' };
  const failed = { status: 'failed' };
  assert.equal(runStatus([ok, ok]), 'completed');
  assert.equal(runStatus([ok, failed]), 'partial');
  assert.equal(runStatus([partial]), 'partial');
  assert.equal(runStatus([failed, failed]), 'failed');
  assert.equal(runStatus([ok], { aborted: true }), 'cancelled');
  assert.equal(runStatus([ok], { aborted: true, timedOut: true }), 'timeout');
});
