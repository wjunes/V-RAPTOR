/**
 * Lectura de la API REST de Junos (fase 15, bloque 15.9.1). Muestras sintéticas, no capturadas de un
 * equipo real (tests/fixtures/api/README.md).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  JUNOS_MAX_ROUTES,
  JUNOS_ROUTES,
  junosArp,
  junosFdb,
  junosNormalize,
  junosPlan,
  junosSoftware,
  junosSpeed,
  junosVlans,
  text,
} from '../../src/services/intel/adapters/junos-api.js';
import { juniper, junosClass } from '../../src/services/intel/adapters/juniper.js';
import { createRegistry } from '../../src/services/intel/registry.js';

const DIR = path.resolve(import.meta.dirname, '../fixtures/api/junos');
const sample = (name) => JSON.parse(readFileSync(path.join(DIR, `${name}.json`), 'utf8'));
const FILES = { software: 'software', chassis: 'chassis', interfaces: 'interfaces', lldp: 'lldp', routes: 'routes', arp: 'arp', fdb: 'fdb', vlans: 'vlans', zones: 'zones', policies: 'policies' };
const allResponses = () => Object.fromEntries(Object.entries(JUNOS_ROUTES).map(([k, p]) => [p, sample(FILES[k])]));
const d = (v) => [{ data: String(v) }];

test('el adaptador de Juniper declara la API: solo GET, puerto 3443, la versión primero', () => {
  const reg = createRegistry();
  const a = reg.get('juniper');
  assert.equal(a, juniper);
  assert.equal(a.api.defaultPort, 3443);
  assert.equal(a.api.routes[0].path, '/rpc/get-software-information');
  assert.ok(a.api.routes.every((r) => r.method === 'GET' && r.path.startsWith('/rpc/get-') && r.query === undefined));
  assert.equal(a.api.routes.length, 10);
  // La clasificación por nombre sigue disponible para la lectura SNMP.
  assert.equal(junosClass('ge-0/0/1.0'), 'logical');
});

test('JSON de Junos: valores envueltos en listas con data', () => {
  assert.equal(text({ a: d('x ') }, 'a'), 'x');
  assert.equal(text({ a: [{ data: 5 }] }, 'a'), '5');
  assert.equal(text({ a: [] }, 'a'), null);
  assert.equal(text({ a: [{ data: '  ' }] }, 'a'), null);
  assert.equal(text(null, 'a'), null);
  assert.deepEqual([junosSpeed('1000mbps'), junosSpeed('1Gbps'), junosSpeed('10Gbps'), junosSpeed('Auto'), junosSpeed('Unlimited'), junosSpeed(null)], [1000, 1000, 10000, null, null, null]);
});

test('plan: la versión de Junos y todas las demás rutas (sin tabla por versión)', () => {
  const p = junosPlan(sample('software'));
  assert.equal(p.version, '21.4R3-S5.4');
  assert.deepEqual(p.paths, Object.values(JUNOS_ROUTES).slice(1));
  assert.equal(junosPlan({}).version, null, 'sin la forma esperada, sin versión');
});

test('versión: junos-version, el comentario del paquete (versiones anteriores) o el primer motor de ruteo', () => {
  assert.deepEqual(junosSoftware({ 'software-information': [{ 'host-name': d('srx'), 'product-model': d('srx345'), 'package-information': [{ name: d('junos'), comment: d('JUNOS Software Release [12.1X46-D10]') }] }] }), { name: 'srx', model: 'SRX345', version: '12.1X46-D10' });
  const multi = { 'multi-routing-engine-results': [{ 'multi-routing-engine-item': [{ 're-name': d('node0'), 'software-information': [{ 'host-name': d('srx-a'), 'junos-version': d('21.4R3') }] }] }] };
  assert.equal(junosSoftware(multi).version, '21.4R3');
  assert.equal(junosSoftware({ 'software-information': [{ 'junos-version': d('<script>') }] }).version, null, 'una versión con otra forma no se acepta');
});

test('lectura completa de las muestras sintéticas', () => {
  const r = junosNormalize({ responses: allResponses(), version: '21.4R3-S5.4' });
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.system, { name: 'srx-sintetico', model: 'SRX345', version: '21.4R3-S5.4', serial: 'SINTETICO0001', chassis: 'SRX345' });
  assert.deepEqual(r.identityHints, [
    { field: 'model', value: 'SRX345', source: 'api:/rpc/get-software-information', certainty: 'confirmed' },
    { field: 'os', value: 'Junos 21.4R3-S5.4', source: 'api:/rpc/get-software-information', certainty: 'confirmed' },
    { field: 'serial', value: 'SINTETICO0001', source: 'api:/rpc/get-chassis-inventory', certainty: 'confirmed' },
  ]);
  assert.equal(r.sources.interfaces, 'api:/rpc/get-interface-information');
  assert.equal(Object.keys(r.sources).length, 10);

  // Interfaces: física y lógicas, índice SNMP, zona (la de «show security zones» manda) y direcciones.
  const ifs = new Map(r.interfaces.map((i) => [i.name, i]));
  assert.equal(r.interfaces.length, 10);
  assert.deepEqual([ifs.get('ge-0/0/0').snmpIndex, ifs.get('ge-0/0/0').class, ifs.get('ge-0/0/0').speedMbps, ifs.get('ge-0/0/0').duplex, ifs.get('ge-0/0/0').mac, ifs.get('ge-0/0/0').mtu], [513, 'physical', 1000, 'full', '02:00:5E:00:00:01', 1514]);
  assert.deepEqual(ifs.get('ge-0/0/0').counters, { bits: null, inOctets: null, outOctets: null, inPackets: '150000', outPackets: '120000', inErrors: null, outErrors: null, inDiscards: null, outDiscards: null });
  assert.deepEqual([ifs.get('ge-0/0/1.0').parent, ifs.get('ge-0/0/1.0').class, ifs.get('ge-0/0/1.0').zone], ['ge-0/0/1', 'logical', 'trust']);
  assert.deepEqual(ifs.get('ge-0/0/1.0').addresses, [{ ip: '192.168.10.1', prefix: 24 }, { ip: 'fd00:10::1', prefix: 64 }]);
  assert.equal(ifs.get('ge-0/0/0.0').zone, 'untrust');
  assert.deepEqual([ifs.get('irb.20').class, ifs.get('irb.20').zone], ['vlan', 'invitados']);
  assert.deepEqual([ifs.get('ge-0/0/2').operStatus, ifs.get('ge-0/0/2').speedMbps], ['down', null], '«Auto» no es una velocidad');
  assert.equal(ifs.get('ge-0/0/2.0').zone, null, 'sin zona: no se supone');

  // LLDP: las dos formas de la interfaz local y los subtipos con los nombres de LLDP-MIB.
  assert.deepEqual(r.neighbors.map((n) => [n.localPortName, n.remoteChassisIdSubtype, n.remoteChassisId, n.remotePortIdSubtype, n.remotePortId, n.remoteName]), [
    ['ge-0/0/1', 'macAddress', '02:00:5E:00:10:00', 'local', '49', 'sw-acceso-sintetico'],
    ['ge-0/0/2', 'networkAddress', '192.168.10.5', 'interfaceName', 'eth0', 'ap-sintetico'],
  ]);
  assert.deepEqual(r.neighbors[1].managementAddresses, ['192.168.10.5']);

  // Rutas: la activa de cada destino, protocolo con los nombres de SNMP, descarte como blackhole.
  const route = (dest, prefix) => r.routes.find((x) => x.dest === dest && x.prefix === prefix);
  assert.equal(r.routes.length, 6);
  assert.deepEqual(route('0.0.0.0', 0), { table: 'inet.0', dest: '0.0.0.0', prefix: 0, nextHop: '192.168.0.1', interface: 'ge-0/0/0.0', proto: 'static', type: null, preference: 5, metric: null });
  assert.deepEqual([route('192.168.10.0', 24).proto, route('192.168.10.1', 32).proto, route('10.99.0.0', 16).type], ['connected', 'local', 'blackhole']);
  assert.equal(route('fd00:10::', 64).table, 'inet6.0');

  // ARP sin el puerto entre corchetes; reenvío con la VLAN por nombre y su número de «show vlans».
  assert.deepEqual(r.arp.map((a) => a.interface), ['ge-0/0/1.0', 'irb.20', 'ge-0/0/0.0']);
  assert.deepEqual(r.fdb.map((f) => [f.mac, f.vlanName, f.vlan, f.interface, f.status]), [
    ['02:00:5E:00:20:01', 'invitados', 20, 'ge-0/0/2.0', 'learned'],
    ['02:00:5E:00:20:02', 'invitados', 20, 'ge-0/0/2.0', 'static'],
  ]);
  assert.deepEqual(r.vlans, [{ id: 20, name: 'invitados', interfaces: [{ name: 'ge-0/0/2.0', tagged: false }] }, { id: 1, name: 'default', interfaces: [] }]);

  // Zonas y políticas tal cual, en su orden; el registro solo si la salida lo dice.
  assert.deepEqual(r.zones.map((z) => [z.name, z.interfaces]), [['trust', ['ge-0/0/1.0']], ['untrust', ['ge-0/0/0.0']], ['invitados', ['irb.20']], ['junos-host', []]]);
  assert.deepEqual(r.policies.map((p) => [p.order, p.name, p.global, p.fromZones, p.toZones, p.action, p.enabled, p.log]), [
    [1, 'salida-lan', false, ['trust'], ['untrust'], 'permit', true, true],
    [2, 'salida-invitados', false, ['invitados'], ['untrust'], 'permit', true, null],
    [3, 'invitados-a-lan', false, ['invitados'], ['trust'], 'deny', true, null],
    [4, 'prueba-vieja', false, ['invitados'], ['trust'], 'permit', false, null],
    [5, 'denegar-resto', true, [], [], 'deny', true, true],
  ]);
  assert.deepEqual(r.policies[1].services, ['junos-http', 'junos-https', 'junos-dns-udp']);
  assert.deepEqual(r.policies[1].sources, ['red-invitados']);
  assert.equal(r.policies[0].nat, null, 'NAT no se lee de esta RPC');

  // Lo crudo no pasa: ni la marca de las muestras ni las etiquetas de Junos.
  const json = JSON.stringify(r);
  assert.ok(!json.includes('_muestra') && !json.includes('"data"') && !json.includes('junos:style'));
});

test('formas anteriores (sin ELS) de la tabla de reenvío y de las VLAN', () => {
  const fdb = junosFdb({ 'ethernet-switching-table-information': [{ 'ethernet-switching-table': [{ 'mac-table-entry': [
    { 'mac-vlan': d('lan'), 'mac-address': d('02:00:5e:00:30:01'), 'mac-type': d('Learn'), 'mac-interfaces-list': [{ 'mac-interfaces': d('ge-0/0/3.0') }] },
    { 'mac-vlan': d('lan'), 'mac-address': d('no-es-mac'), 'mac-type': d('Learn') },
  ] }] }] });
  assert.deepEqual(fdb, [{ mac: '02:00:5E:00:30:01', vlanName: 'lan', vlan: null, interface: 'ge-0/0/3.0', status: 'learned' }]);
  const vlans = junosVlans({ 'vlan-information': [{ vlan: [{ 'vlan-name': d('lan'), 'vlan-tag': d(10), 'vlan-member-list': [{ 'vlan-member': [{ 'vlan-member-interface': d('ge-0/0/3.0*'), 'vlan-member-tagness': d('tagged') }] }] }, { 'vlan-name': d('rara'), 'vlan-tag': d(5000) }] }] });
  assert.deepEqual(vlans, [{ id: 10, name: 'lan', interfaces: [{ name: 'ge-0/0/3.0', tagged: true }] }, { id: null, name: 'rara', interfaces: [] }]);
  assert.deepEqual(junosArp({ 'arp-table-information': [{ 'arp-table-entry': [{ 'mac-address': d('x'), 'ip-address': d('192.168.1.1') }] }] }), [], 'sin MAC válida no hay entrada');
});

test('una respuesta con otra forma deja su bloque en null con una nota, sin suponer datos', () => {
  const responses = allResponses();
  responses[JUNOS_ROUTES.zones] = { 'rpc-error': [{ 'error-message': d('syntax error') }] };
  delete responses[JUNOS_ROUTES.policies];
  const r = junosNormalize({ responses });
  assert.equal(r.zones, null);
  assert.equal(r.policies, null, 'una ruta que no respondió deja su bloque en null');
  assert.deepEqual(r.notes, [{ block: 'zones', path: JUNOS_ROUTES.zones, reason: 'unrecognized' }]);
  assert.equal(r.sources.zones, undefined);
  // Sin zonas leídas, la zona de la interfaz sale de «show interfaces».
  assert.equal(r.interfaces.find((i) => i.name === 'ge-0/0/0.0').zone, 'untrust');
  assert.equal(r.interfaces.find((i) => i.name === 'ge-0/0/1.0').zone, null);
});

test('más de 2000 rutas: no se guarda ninguna, con la cantidad (como en SNMP)', () => {
  const rt = Array.from({ length: JUNOS_MAX_ROUTES + 1 }, (_, i) => ({ 'rt-destination': d(`10.${i >> 8}.${i & 255}.0/24`), 'rt-entry': [{ 'active-tag': d('*'), 'protocol-name': d('OSPF') }] }));
  const r = junosNormalize({ responses: { [JUNOS_ROUTES.routes]: { 'route-information': [{ 'route-table': [{ 'table-name': d('inet.0'), rt }] }] } } });
  assert.equal(r.routes, null);
  assert.deepEqual(r.notes, [{ block: 'routes', path: JUNOS_ROUTES.routes, reason: 'too-large', count: JUNOS_MAX_ROUTES + 1 }]);
  assert.equal(r.sources.routes, undefined);
  assert.deepEqual(r.system, { name: null, model: null, version: null, serial: null, chassis: null }, 'sin la versión, nada de identificación');
  assert.deepEqual(r.identityHints, []);
});
