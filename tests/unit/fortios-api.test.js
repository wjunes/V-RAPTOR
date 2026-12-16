/**
 * Lectura de la API REST de FortiOS (fase 15, bloque 15.9.2). Muestras sintéticas, no capturadas de
 * un equipo real (tests/fixtures/api/README.md).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  FORTIOS_MAX_ROUTES,
  FORTIOS_ROUTES,
  fortiosLldp,
  fortiosNormalize,
  fortiosPlan,
  fortiosVersion,
  results,
  versionRange,
} from '../../src/services/intel/adapters/fortios-api.js';
import { fortinet } from '../../src/services/intel/adapters/fortinet.js';
import { createRegistry } from '../../src/services/intel/registry.js';

const DIR = path.resolve(import.meta.dirname, '../fixtures/api/fortios');
const sample = (name) => JSON.parse(readFileSync(path.join(DIR, `${name}.json`), 'utf8'));
const FILES = { status: 'status', interfaceConfig: 'interface-config', interfaceState: 'interface-state', zones: 'zones', policies: 'policies', routes: 'routes', lldp: 'lldp', arp: 'arp', ssids: 'ssids' };
const allResponses = () => Object.fromEntries(Object.entries(FORTIOS_ROUTES).map(([k, p]) => [p, sample(FILES[k])]));
const withVersion = (v) => ({ ...sample('status'), version: v });

test('el adaptador de Fortinet declara la API: solo GET, puerto 443, todas con vdom, la versión primero', () => {
  const a = createRegistry().get('fortinet');
  assert.equal(a, fortinet);
  assert.equal(a.api.defaultPort, 443);
  assert.equal(a.api.routes[0].path, '/api/v2/monitor/system/status');
  assert.equal(a.api.routes.length, 9);
  assert.ok(a.api.routes.every((r) => r.method === 'GET' && /^\/api\/v2\/(monitor|cmdb)\//.test(r.path) && r.query.length === 1 && r.query[0] === 'vdom'));
});

test('envoltura y versión: solo respuestas «success»; versiones contempladas de 7.0 a 7.6 (A-D3)', () => {
  assert.deepEqual(results({ status: 'success', results: [] }), []);
  assert.equal(results({ status: 'error', results: [] }), null);
  assert.equal(results({ status: 'success' }), null);
  assert.equal(results(null), null);
  assert.deepEqual([fortiosVersion('v7.4.3'), fortiosVersion('7.0'), fortiosVersion('v7'), fortiosVersion('beta')], ['7.4.3', '7.0', null, null]);
  assert.deepEqual(['6.4.15', '7.0.0', '7.6.2', '7.8.0', '8.0.1', null].map(versionRange), ['below', 'supported', 'supported', 'above', 'above', null]);
});

test('plan por versión: anterior a 7.0 o sin versión, solo el estado; 7.x y posteriores, todo', () => {
  const all = Object.values(FORTIOS_ROUTES).slice(1);
  assert.deepEqual(fortiosPlan(withVersion('v7.4.3')), { version: '7.4.3', paths: all });
  assert.deepEqual(fortiosPlan(withVersion('v7.8.1')), { version: '7.8.1', paths: all });
  assert.deepEqual(fortiosPlan(withVersion('v6.4.15')), { version: '6.4.15', paths: [] });
  assert.deepEqual(fortiosPlan({ results: {} }), { version: null, paths: [] });
});

test('lectura completa de las muestras sintéticas', () => {
  const r = fortiosNormalize({ responses: allResponses(), version: '7.4.3', query: { vdom: 'root' } });
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.system, { name: 'fgt-sintetico', model: 'FortiGate-60F', version: '7.4.3', serial: 'FGTSINTETICO001', build: 2573, vdom: 'root' });
  assert.deepEqual(r.identityHints.map((h) => [h.field, h.value, h.source, h.certainty]), [
    ['model', 'FortiGate-60F', 'api:/api/v2/monitor/system/status', 'confirmed'],
    ['os', 'FortiOS v7.4.3', 'api:/api/v2/monitor/system/status', 'confirmed'],
    ['serial', 'FGTSINTETICO001', 'api:/api/v2/monitor/system/status', 'confirmed'],
  ]);

  // Interfaces: configuración y estado unidos por nombre; solo las del VDOM leído; la zona de cmdb/system/zone.
  const ifs = new Map(r.interfaces.map((i) => [i.name, i]));
  assert.deepEqual([...ifs.keys()], ['wan1', 'internal', 'invitados', 'agregado1', 'ssl.root'], 'port5 es de otro VDOM');
  const wan = ifs.get('wan1');
  assert.deepEqual([wan.class, wan.role, wan.adminStatus, wan.operStatus, wan.speedMbps, wan.duplex, wan.mac, wan.mtu, wan.zone, wan.descr], ['physical', 'wan', 'up', 'up', 1000, 'full', '02:00:5E:00:01:01', 1500, null, 'Internet']);
  assert.deepEqual(wan.addresses, [{ ip: '192.168.0.2', prefix: 30 }]);
  assert.deepEqual(wan.counters, { bits: null, inOctets: '180000000', outOctets: '90000000', inPackets: '150000', outPackets: '120000', inErrors: '3', outErrors: '0', inDiscards: null, outDiscards: null });
  assert.deepEqual([ifs.get('internal').class, ifs.get('internal').zone, ifs.get('internal').descr], ['bridge', 'lan', 'LAN de oficina']);
  assert.deepEqual([ifs.get('invitados').class, ifs.get('invitados').parent, ifs.get('invitados').vlan, ifs.get('invitados').zone], ['vlan', 'internal', 20, 'zona-invitados']);
  assert.deepEqual([ifs.get('agregado1').class, ifs.get('agregado1').members, ifs.get('agregado1').addresses, ifs.get('agregado1').operStatus], ['aggregate', ['a', 'b'], [], 'down']);
  assert.deepEqual([ifs.get('ssl.root').class, ifs.get('ssl.root').operStatus, ifs.get('ssl.root').counters], ['tunnel', null, null], 'sin estado: no se supone');

  // Políticas en el orden de la lista (no el del número), con acción, registro y NAT tal cual.
  assert.deepEqual(r.policies.map((p) => [p.order, p.id, p.name, p.fromZones, p.toZones, p.action, p.enabled, p.log, p.logMode, p.nat]), [
    [1, 3, 'lan-a-internet', ['lan'], ['wan1'], 'permit', true, true, 'all', true],
    [2, 7, 'invitados-a-internet', ['zona-invitados'], ['wan1'], 'permit', true, true, 'utm', true],
    [3, 2, 'invitados-a-lan', ['zona-invitados'], ['lan'], 'deny', true, false, 'disable', false],
    [4, 9, 'prueba-vieja', ['lan'], ['zona-invitados'], 'permit', false, true, 'all', false],
    [5, 10, 'tunel', ['lan'], ['wan1'], null, true, null, null, null],
  ]);
  assert.equal(r.policies[4].vendorAction, 'ipsec', 'una acción que no es aceptar ni denegar queda sin traducir');
  assert.deepEqual(r.policies[1].services, ['HTTP', 'HTTPS', 'DNS']);
  assert.deepEqual(r.zones, [{ name: 'lan', interfaces: ['internal'] }, { name: 'zona-invitados', interfaces: ['invitados'] }]);

  // Rutas: protocolo con los nombres de SNMP; el gateway 0.0.0.0 no es un siguiente salto.
  assert.deepEqual(r.routes.map((x) => [x.dest, x.prefix, x.proto, x.nextHop, x.interface, x.preference, x.metric]), [
    ['0.0.0.0', 0, 'static', '192.168.0.1', 'wan1', 10, 0],
    ['192.168.0.0', 30, 'connected', null, 'wan1', 0, 0],
    ['192.168.10.0', 24, 'connected', null, 'internal', 0, 0],
    ['192.168.20.0', 24, 'connected', null, 'invitados', 0, 0],
    ['10.30.0.0', 16, 'ospf', '192.168.10.254', 'internal', 110, 20],
  ]);
  assert.deepEqual(r.neighbors, [{ protocol: 'lldp', localPortName: 'internal', remoteChassisIdSubtype: 'macAddress', remoteChassisId: '02:00:5E:00:10:00', remotePortIdSubtype: null, remotePortId: 'Gi1/0/48', remotePortDesc: 'GigabitEthernet1/0/48', remoteName: 'sw-acceso-sintetico', managementAddresses: ['192.168.10.2'] }]);
  assert.deepEqual(r.arp.map((a) => [a.ip, a.interface]), [['192.168.10.2', 'internal'], ['192.168.20.15', 'invitados'], ['192.168.0.1', 'wan1']]);
  assert.deepEqual([r.fdb, r.vlans], [null, null], 'FortiOS no da tabla de reenvío ni VLAN en estas rutas');
  assert.equal(Object.keys(r.sources).length, 8);
  // SSID de los AP administrados (15.10.2, F-D4): el aislamiento entre clientes solo si la respuesta lo dice.
  assert.deepEqual(r.ssids, [
    { name: 'oficina-wifi', ssid: 'Oficina', security: 'wpa2-only-personal', vlan: null, clientIsolation: false, broadcast: true },
    { name: 'invitados-wifi', ssid: 'Invitados', security: 'wpa2-only-personal', vlan: 20, clientIsolation: true, broadcast: true },
    { name: 'laboratorio-wifi', ssid: 'Laboratorio', security: 'open', vlan: 30, clientIsolation: null, broadcast: false },
  ]);
  const json = JSON.stringify(r);
  assert.ok(!json.includes('_muestra') && !json.includes('http_method'), 'lo crudo no pasa');
});

test('otro VDOM: solo sus interfaces; sin VDOM indicado, root', () => {
  const r = fortiosNormalize({ responses: allResponses(), query: { vdom: 'otro' } });
  assert.deepEqual(r.interfaces.map((i) => i.name), ['port5']);
  assert.equal(r.system.vdom, 'otro');
  assert.equal(fortiosNormalize({ responses: allResponses() }).system.vdom, 'root');
});

test('respuestas con otra forma, sin estado de interfaces y versión posterior a 7.6', () => {
  const responses = allResponses();
  responses[FORTIOS_ROUTES.zones] = { status: 'error', http_status: 500 };
  responses[FORTIOS_ROUTES.interfaceState] = { status: 'success' };
  responses[FORTIOS_ROUTES.status] = withVersion('v7.8.0');
  const r = fortiosNormalize({ responses, query: { vdom: 'root' } });
  assert.equal(r.zones, null);
  assert.deepEqual(r.notes, [
    { block: 'interfaces', path: FORTIOS_ROUTES.interfaceState, reason: 'unrecognized' },
    { block: 'zones', path: FORTIOS_ROUTES.zones, reason: 'unrecognized' },
    { block: 'system', reason: 'untested-version', version: '7.8.0' },
  ]);
  const wan = r.interfaces.find((i) => i.name === 'wan1');
  assert.deepEqual([wan.operStatus, wan.speedMbps, wan.counters, wan.zone], [null, null, null, null], 'sin estado ni zonas no se supone nada');
  assert.equal(wan.adminStatus, 'up', 'la configuración sigue valiendo');
});

test('solo el estado (versión anterior a 7.0) y más de 2000 rutas', () => {
  const only = fortiosNormalize({ responses: { [FORTIOS_ROUTES.status]: withVersion('v6.4.15') } });
  assert.equal(only.system.version, '6.4.15');
  assert.deepEqual([only.interfaces, only.zones, only.policies, only.routes], [null, null, null, null]);
  assert.deepEqual(only.notes, []);
  const many = Array.from({ length: FORTIOS_MAX_ROUTES + 1 }, (_, i) => ({ type: 'bgp', ip_mask: `10.${i >> 8}.${i & 255}.0/24`, gateway: '192.168.0.1', interface: 'wan1' }));
  const r = fortiosNormalize({ responses: { [FORTIOS_ROUTES.routes]: { status: 'success', results: many } } });
  assert.equal(r.routes, null);
  assert.deepEqual(r.notes, [{ block: 'routes', path: FORTIOS_ROUTES.routes, reason: 'too-large', count: FORTIOS_MAX_ROUTES + 1 }]);
});

test('LLDP: el chasis que no es una MAC queda sin subtipo; direcciones en las dos formas', () => {
  const n = fortiosLldp({ status: 'success', results: [{ chassis_id: 'sw-core', port: 'port1', port_id: '02:00:5e:00:99:01', management_address: [{ address: '192.168.10.3' }], addresses: [{ address: '192.168.10.3' }, { address: 'x' }] }] });
  assert.deepEqual([n[0].remoteChassisIdSubtype, n[0].remoteChassisId, n[0].remotePortIdSubtype, n[0].remotePortId, n[0].managementAddresses], [null, 'sw-core', 'macAddress', '02:00:5E:00:99:01', ['192.168.10.3']]);
});
