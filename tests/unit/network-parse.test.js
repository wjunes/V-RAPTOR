import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  adapterStatus,
  buildSnapshot,
  connectionType,
  ipv6Scope,
  normalizeMac,
  parseNetshWlan,
  prefixToMask,
} from '../../src/services/network-info/parse.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/network/${name}`, import.meta.url), 'utf8');
const json = (name) => JSON.parse(fixture(name));
const META = { collectedAt: '2026-11-26T15:00:00.000Z' };

test('normalizeMac acepta formatos de Windows y rechaza inválidos', () => {
  assert.equal(normalizeMac('DCE9947B074F'), 'DC:E9:94:7B:07:4F');
  assert.equal(normalizeMac('dc-e9-94-7b-07-4f'), 'DC:E9:94:7B:07:4F');
  assert.equal(normalizeMac('dc:e9:94:7b:07:4f'), 'DC:E9:94:7B:07:4F');
  assert.equal(normalizeMac(''), null);
  assert.equal(normalizeMac('123'), null);
  assert.equal(normalizeMac(null), null);
});

test('prefixToMask', () => {
  assert.equal(prefixToMask(24), '255.255.255.0');
  assert.equal(prefixToMask(22), '255.255.252.0');
  assert.equal(prefixToMask(32), '255.255.255.255');
  assert.equal(prefixToMask(0), '0.0.0.0');
  assert.equal(prefixToMask(33), null);
});

test('ipv6Scope', () => {
  assert.equal(ipv6Scope('fe80::1'), 'link-local');
  assert.equal(ipv6Scope('2001:db8::1'), 'global');
  assert.equal(ipv6Scope('fd12::1'), 'unique-local');
  assert.equal(ipv6Scope('::1'), 'loopback');
});

test('connectionType y adapterStatus según enums de Windows', () => {
  assert.equal(connectionType({ ndisPhysicalMedium: 9 }), 'wifi');
  assert.equal(connectionType({ ndisPhysicalMedium: 14 }), 'ethernet');
  assert.equal(connectionType({ ndisPhysicalMedium: 10 }), 'bluetooth');
  assert.equal(connectionType({ ndisPhysicalMedium: 0, virtual: true }), 'virtual');
  assert.equal(connectionType({ ndisPhysicalMedium: 0, virtual: false, hardwareInterface: true }), 'other');
  assert.equal(adapterStatus({ state: 3, operStatus: 2 }), 'disabled');
  assert.equal(adapterStatus({ state: 2, operStatus: 1, mediaConnectState: 1 }), 'up');
  assert.equal(adapterStatus({ state: 2, operStatus: 2, mediaConnectState: 2 }), 'disconnected');
  assert.equal(adapterStatus({ state: 1, operStatus: 6 }), 'not-present');
});

test('netsh en español (salida real anonimizada)', () => {
  const { interfaces, message } = parseNetshWlan(fixture('netsh-es-connected.txt'));
  assert.equal(message, null);
  assert.equal(interfaces.length, 1);
  assert.deepEqual(interfaces[0], {
    mac: '02:00:5E:00:00:01',
    ssid: 'RedEjemplo-5G',
    bssid: 'AA:BB:CC:DD:EE:FF',
    signalPercent: 100,
    rssiDbm: -34,
    radioType: '802.11ac',
    bandGHz: 5,
    channel: 153,
    connected: true,
  });
});

test('netsh en inglés con interfaz desconectada', () => {
  const { interfaces } = parseNetshWlan(json('win-apipa-no-gateway.json').wlanText);
  assert.equal(interfaces.length, 1);
  assert.equal(interfaces[0].connected, false);
  assert.equal(interfaces[0].ssid, null);
  assert.equal(interfaces[0].mac, '02:00:5E:00:00:E5');
});

test('netsh sin permiso de ubicación: sin interfaces y con el mensaje del sistema', () => {
  const { interfaces, message } = parseNetshWlan(fixture('netsh-en-location-denied.txt'));
  assert.equal(interfaces.length, 0);
  assert.match(message, /location permission/);
});

test('netsh vacío o nulo', () => {
  assert.deepEqual(parseNetshWlan(null), { interfaces: [], message: null });
  assert.deepEqual(parseNetshWlan('   '), { interfaces: [], message: null });
});

test('snapshot real: Wi-Fi activa, Hyper-V y Bluetooth (anonimizado)', () => {
  const s = buildSnapshot(json('win-wifi-hyperv.json'), META);
  assert.equal(s.collectedAt, META.collectedAt);
  assert.equal(s.primaryIndex, 21);
  assert.equal(s.osConnectivity, 'internet');
  assert.deepEqual(s.adapters.map((a) => a.name), ['Wi-Fi', 'vEthernet (Default Switch)', 'Bluetooth Network Connection']);

  const wifi = s.adapters[0];
  assert.equal(wifi.type, 'wifi');
  assert.equal(wifi.status, 'up');
  assert.equal(wifi.mac, '02:00:5E:00:00:01');
  assert.deepEqual(wifi.linkSpeed, { receiveBps: 866700000, transmitBps: 866700000 });
  assert.deepEqual(wifi.ipv4.map((x) => [x.address, x.mask, x.origin, x.apipa]), [['192.168.0.6', '255.255.255.0', 'dhcp', false]]);
  assert.deepEqual(wifi.ipv6.map((x) => [x.address, x.scope]), [['fe80::23bb:652e:678d:43c4', 'link-local']]);
  assert.deepEqual(wifi.gateways, { ipv4: ['192.168.0.1'], ipv6: [] });
  assert.deepEqual(wifi.dns, { ipv4: ['192.168.0.1'], ipv6: [] });
  assert.equal(wifi.dhcpV4, true);
  assert.equal(wifi.profile.ipv4Connectivity, 'internet');
  assert.equal(wifi.profile.ipv6Connectivity, 'no-traffic');
  assert.equal(wifi.wifi.ssid, 'RedEjemplo-5G');

  const bt = s.adapters[2];
  assert.equal(bt.type, 'bluetooth');
  assert.equal(bt.status, 'disconnected');
  assert.equal(bt.linkSpeed, null, 'sin velocidad de enlace si no está conectado');
  assert.deepEqual(bt.dns.ipv6, [], 'se omiten los DNS fec0::ffff de relleno');

  const hv = s.adapters[1];
  assert.equal(hv.type, 'virtual');
  assert.equal(hv.status, 'up');
  assert.deepEqual(hv.gateways.ipv4, []);
  assert.equal(s.notes.wifiUnavailable, null);
});

test('elige la interfaz activa por métrica efectiva (ruta + interfaz)', () => {
  const s = buildSnapshot(json('win-ethernet-wifi.json'), META);
  assert.equal(s.primaryIndex, 12, 'Ethernet (25) gana a Wi-Fi (35)');
  assert.equal(s.adapters[0].name, 'Ethernet');
  const eth = s.adapters[0];
  assert.equal(eth.type, 'ethernet');
  assert.equal(eth.dhcpV4, false);
  assert.deepEqual(eth.ipv4.map((x) => [x.address, x.mask, x.origin]), [['10.0.0.25', '255.255.252.0', 'manual']]);
  assert.deepEqual(eth.gateways.ipv6, ['fe80::1']);
  assert.deepEqual(eth.dns.ipv4, ['10.0.0.2', '10.0.0.3', '1.1.1.1']);
  assert.deepEqual(eth.ipv6.find((x) => x.scope === 'global').address, '2001:db8:10::25');
  assert.equal(eth.profile.category, 'domain');

  const wifi = s.adapters.find((a) => a.type === 'wifi');
  assert.deepEqual(wifi.linkSpeed, { receiveBps: 1200900000, transmitBps: 864800000 });
  assert.equal(wifi.wifi.bandGHz, 2.4);
  assert.equal(wifi.wifi.channel, 6, 'canal por la etiqueta en inglés');
  assert.equal(wifi.wifi.signalPercent, 78);
  assert.equal(wifi.wifi.radioType, '802.11ax');

  const disabled = s.adapters.find((a) => a.name === 'Ethernet 2');
  assert.equal(disabled.status, 'disabled');
  assert.equal(s.adapters.at(-1), disabled, 'los inactivos van al final');
});

test('APIPA sin gateway: sin interfaz activa y conectividad del SO limitada', () => {
  const s = buildSnapshot(json('win-apipa-no-gateway.json'), META);
  assert.equal(s.primaryIndex, null);
  assert.equal(s.osConnectivity, 'no-traffic');
  const eth = s.adapters.find((a) => a.name === 'Ethernet');
  assert.equal(eth.mac, '02:00:5E:00:00:D4');
  assert.equal(eth.ipv4[0].apipa, true);
  assert.deepEqual(eth.dns, { ipv4: [], ipv6: [] });
  assert.deepEqual(s.notes.collectionErrors, ['MSFT_NetConnectionProfile: ejemplo de error parcial']);
  assert.equal(s.notes.wifiUnavailable, null, 'la Wi-Fi está desconectada: no corresponde aviso');
});

test('aviso cuando Windows no entrega datos Wi-Fi de una interfaz conectada', () => {
  const raw = json('win-wifi-hyperv.json');
  raw.wlanText = fixture('netsh-en-location-denied.txt');
  const s = buildSnapshot(raw, META);
  assert.match(s.notes.wifiUnavailable, /location permission/);
  assert.equal(s.adapters[0].wifi, null);
});

test('rechaza formatos desconocidos', () => {
  assert.throws(() => buildSnapshot({ schema: 1, adapters: [] }, META), TypeError);
  assert.throws(() => buildSnapshot(null, META), TypeError);
});
