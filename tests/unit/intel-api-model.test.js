/**
 * Lo leído por API en el modelo unificado (fase 15, bloque 15.9.3.1; decisión A-D2). Lecturas SNMP
 * armadas a mano y lecturas de API normalizadas desde las muestras sintéticas de tests/fixtures/api:
 * no son datos de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { toUnified } from '../../src/services/intel/model.js';
import { correlate } from '../../src/services/intel/correlate.js';
import { apiBlockState, mergeInterfaces } from '../../src/services/intel/api-merge.js';
import { createRegistry } from '../../src/services/intel/registry.js';
import { JUNOS_ROUTES, junosNormalize } from '../../src/services/intel/adapters/junos-api.js';
import { FORTIOS_ROUTES, fortiosNormalize } from '../../src/services/intel/adapters/fortios-api.js';

const FIX = path.resolve(import.meta.dirname, '../fixtures/api');
const load = (dir, files, routes) => Object.fromEntries(Object.entries(routes).map(([k, p]) => [p, JSON.parse(readFileSync(path.join(FIX, dir, `${files[k] ?? k}.json`), 'utf8'))]));
const okStatus = (routes) => Object.fromEntries(Object.values(routes).map((p) => [p, { status: 'ok', bytes: 100 }]));
const AT = '2026-12-15T10:00:00.000Z';

/** Lectura de API guardada (como la arma startApi), con la forma de repo.listApiReadings. */
function apiReading({ adapter, normalized, routes, version, routeStatus = okStatus(routes), lastAttempt = { runId: 1, at: AT, status: 'ok', reason: null } }) {
  return { ip: null, runId: 1, observedAt: AT, credential: 'lectura', data: { status: 'ok', port: 443, adapter: { id: adapter, name: adapter, version: 1 }, version, ...normalized, routeStatus }, lastAttempt };
}
const forti = (o = {}) => {
  const files = { status: 'status', interfaceConfig: 'interface-config', interfaceState: 'interface-state' };
  return apiReading({ adapter: 'fortinet', routes: FORTIOS_ROUTES, version: '7.4.3', normalized: fortiosNormalize({ responses: load('fortios', files, FORTIOS_ROUTES), query: { vdom: 'root' } }), ...o });
};
const junos = (o = {}) => apiReading({ adapter: 'juniper', routes: JUNOS_ROUTES, version: '21.4R3-S5.4', normalized: junosNormalize({ responses: load('junos', {}, JUNOS_ROUTES) }), ...o });

const T = (status) => ({ status, values: status === 'ok' ? 3 : 0 });
const iface = (index, name, o = {}) => ({ index, name, descr: name, alias: null, type: 6, adminStatus: 'up', operStatus: 'up', speedMbps: 1000, mac: null, ...o });
/** SRX leído por SNMP con el adaptador de Juniper: interfaces con los índices de la muestra de API. */
const srxSnmp = (o = {}) => ({
  status: 'ok',
  adapter: { id: 'juniper', name: 'Juniper Junos', version: 1, score: 80, reason: 'x' },
  tables: { ifTable: T('ok'), ipAddressTable: T('ok'), ipNetToPhysicalTable: T('ok'), inetCidrRouteTable: T('ok'), lldpRemTable: T('unavailable'), entPhysicalTable: T('ok') },
  system: { name: 'srx-sintetico', descr: 'Juniper Networks, Inc. srx345', enterprise: 2636, objectId: '1.3.6.1.4.1.2636.1.1.1.2.135' },
  entities: [{ index: 1, class: 'chassis', containedIn: 0, model: 'SRX345', serial: 'SINTETICO0001', mfgName: 'Juniper Networks', softwareRev: null, firmwareRev: null }],
  interfaces: [
    iface(513, 'ge-0/0/0', { duplex: null }),
    iface(514, 'ge-0/0/1', { speedMbps: null, duplex: null }),
    iface(530, 'ge-0/0/0.0', { type: 53, speedMbps: null }),
    iface(531, 'ge-0/0/1.0', { type: 53, speedMbps: null }),
  ],
  addresses: [{ ip: '192.168.10.1', prefix: 24, ifIndex: 531 }],
  arp: [{ ifIndex: 531, ip: '192.168.10.9', mac: '02:00:5E:00:10:09', type: 'dynamic' }],
  routes: [{ dest: '0.0.0.0', prefix: 0, nextHop: '192.168.0.1', ifIndex: 530, type: 'remote', proto: 'static', metric: 0 }],
  ...o,
});

test('equipo leído solo por API (FortiGate): identificación, interfaces con zona, bloques y firewall', () => {
  const u = toUnified(null, { ip: '192.168.10.1', api: forti() });
  assert.deepEqual(u.adapter, { id: 'fortinet', name: 'fortinet', version: 1 });
  assert.equal(u.observedAt, AT);
  assert.deepEqual([u.device.name, u.device.vendor, u.device.model, u.device.os, u.device.serial], ['fgt-sintetico', 'Fortinet', 'FortiGate-60F', 'FortiOS v7.4.3', 'FGTSINTETICO001']);
  assert.ok(Object.values(u.device.identity).filter((x) => x && typeof x === 'object' && 'certainty' in x).every((x) => x.certainty === 'confirmed' && x.source === `api:${FORTIOS_ROUTES.status}`));
  assert.ok(u.device.functions.includes('firewall'));
  // Interfaces: solo las del VDOM, sin índice SNMP, con la zona y el origen.
  assert.deepEqual(u.interfaces.map((i) => [i.index, i.name, i.class, i.zone, i.source]), [
    [null, 'wan1', 'physical', null, 'api'],
    [null, 'internal', 'bridge', 'lan', 'api'],
    [null, 'invitados', 'vlan', 'zona-invitados', 'api'],
    [null, 'agregado1', 'aggregate', null, 'api'],
    [null, 'ssl.root', 'tunnel', null, 'api'],
  ]);
  assert.equal(u.interfaces.find((i) => i.name === 'invitados').vlan, 20);
  assert.deepEqual(u.addresses.map((a) => [a.ip, a.prefix, a.interface]), [['192.168.0.2', 30, 'wan1'], ['192.168.10.1', 24, 'internal'], ['192.168.20.1', 24, 'invitados']]);
  assert.deepEqual([u.routes.length, u.neighbors.length, u.arp.length, u.fdb.length], [5, 1, 3, 0]);
  assert.equal(u.neighbors[0].localPortName, 'internal');
  // Firewall: zonas y políticas tal cual, en su orden.
  assert.deepEqual(u.firewall.zones.map((z) => z.name), ['lan', 'zona-invitados']);
  assert.deepEqual(u.firewall.policies.map((p) => p.order), [1, 2, 3, 4, 5]);
  assert.deepEqual(u.firewall.sources, [`api:${FORTIOS_ROUTES.zones}`, `api:${FORTIOS_ROUTES.policies}`]);
  // Capacidades: SNMP sin lectura; lo leído por API, verificado con su ruta.
  const caps = Object.fromEntries(u.capabilities.map((c) => [c.id, c]));
  assert.deepEqual(['snmp', 'api', 'firewall', 'interfaces', 'lldp', 'arp', 'routes', 'fdb', 'vlans'].map((k) => caps[k].state), ['unknown', 'verified', 'verified', 'verified', 'verified', 'verified', 'verified', 'unknown', 'unknown']);
  assert.equal(caps.firewall.source, `api:${FORTIOS_ROUTES.zones}, api:${FORTIOS_ROUTES.policies}`);
  assert.equal(caps.routes.source, `api:${FORTIOS_ROUTES.routes}`);
  // Procedencia y lecturas.
  assert.deepEqual([u.provenance.device.status, u.provenance.interfaces.status, u.provenance.firewall.status, u.provenance.fdb.status], ['ok', 'ok', 'ok', 'not-read']);
  assert.deepEqual(u.readings, { snmp: null, api: { runId: 1, observedAt: AT, status: 'ok', version: '7.4.3', port: 443, adapter: 'fortinet', vdom: 'root', notes: [] } });
  assert.deepEqual(u.findings, [], 'los hallazgos siguen saliendo solo de SNMP');
});

test('SNMP y API del mismo SRX (A-D2): SNMP manda, la API completa la zona y lo que falta', () => {
  const u = toUnified(srxSnmp(), { ip: '192.168.10.1', observedAt: '2026-12-14T09:00:00.000Z', api: junos() });
  assert.equal(u.adapter.id, 'juniper');
  // Interfaces unidas por índice SNMP: velocidad de SNMP, dúplex y zona de la API.
  const by = new Map(u.interfaces.map((i) => [i.name, i]));
  // La muestra SNMP no trae MTU, MAC ni contadores: también los completa la API.
  assert.deepEqual([by.get('ge-0/0/0').speedMbps, by.get('ge-0/0/0').duplex, by.get('ge-0/0/0').source, by.get('ge-0/0/0').apiFields], [1000, 'full', 'snmp+api', ['alias', 'duplex', 'mtu', 'mac', 'counters']]);
  assert.deepEqual([by.get('ge-0/0/1').speedMbps, by.get('ge-0/0/1').apiFields.slice(0, 2)], [1000, ['speedMbps', 'duplex']]);
  assert.ok(!by.get('ge-0/0/0').apiFields.includes('speedMbps'), 'la velocidad de SNMP manda');
  assert.deepEqual([by.get('ge-0/0/1.0').zone, by.get('ge-0/0/0.0').zone], ['trust', 'untrust']);
  // Las que SNMP no vio se suman con su índice SNMP.
  assert.deepEqual([by.get('irb.20').index, by.get('irb.20').source, by.get('irb.20').zone, by.get('irb.20').class], [533, 'api', 'invitados', 'vlan']);
  assert.equal(by.get('irb').class, 'other', 'una clase que la API no da queda «otra»');
  // Direcciones, ARP y rutas: SNMP las leyó, valen las de SNMP; la API queda como fuente adicional.
  assert.deepEqual(u.addresses, [{ ip: '192.168.10.1', prefix: 24, ifIndex: 531 }]);
  assert.deepEqual(u.arp.map((a) => a.ip), ['192.168.10.9']);
  assert.equal(u.routes.length, 1);
  assert.equal(u.provenance.routes.status, 'ok');
  assert.ok(u.provenance.routes.sources.includes('snmp:IP-FORWARD-MIB') && u.provenance.routes.sources.includes(`api:${JUNOS_ROUTES.routes}`));
  // Vecinos y reenvío: SNMP no los leyó con datos, salen de la API.
  assert.deepEqual(u.neighbors.map((n) => [n.localPortName, n.localIfIndex]), [['ge-0/0/1', 514], ['ge-0/0/2', 515]]);
  assert.deepEqual(u.fdb.map((f) => [f.mac, f.vlan, f.status, f.ifIndex]), [['02:00:5E:00:20:01', 20, 'learned', 532], ['02:00:5E:00:20:02', 20, 'static', 532]]);
  assert.equal(u.fdbAge.observedAt, AT, 'la antigüedad del reenvío es la de la lectura que lo dio');
  // Identificación: SNMP y API coinciden, la API suma su fuente.
  assert.deepEqual(u.device.identity.serial.sources, ['snmp:ENTITY-MIB', `api:${JUNOS_ROUTES.chassis}`]);
  assert.deepEqual(u.device.identity.serial.others, []);
  assert.equal(u.device.os, 'Junos 21.4R3-S5.4', 'el sistema confirmado por API pasa delante del probable de sysDescr');
  assert.deepEqual([u.readings.snmp.observedAt, u.readings.api.observedAt], ['2026-12-14T09:00:00.000Z', AT]);
  const caps = Object.fromEntries(u.capabilities.map((c) => [c.id, c.state]));
  assert.deepEqual([caps.snmp, caps.api, caps.firewall, caps.lldp, caps.fdb], ['verified', 'verified', 'verified', 'verified', 'verified']);
});

test('un dato que completó la API no da hallazgos: el dúplex medio de la API no es dot3StatsDuplexStatus', () => {
  const api = junos();
  api.data.interfaces = api.data.interfaces.map((i) => (i.name === 'ge-0/0/0' ? { ...i, duplex: 'half' } : i));
  const u = toUnified(srxSnmp(), { ip: '192.168.10.1', api });
  assert.equal(u.interfaces.find((i) => i.name === 'ge-0/0/0').duplex, 'half');
  assert.deepEqual(u.findings.filter((f) => f.rule === 'interface-half-duplex'), []);
  // El mismo dúplex leído por SNMP sí lo da.
  const snmp = srxSnmp();
  snmp.interfaces[0].duplex = 'half';
  assert.equal(toUnified(snmp, { ip: '192.168.10.1' }).findings.filter((f) => f.rule === 'interface-half-duplex').length, 1);
});

test('capacidades por el estado de las rutas y la última consulta', () => {
  const reg = createRegistry();
  const rs = { ...okStatus(FORTIOS_ROUTES), [FORTIOS_ROUTES.zones]: { status: 'error', reason: 'not-found', httpStatus: 404 }, [FORTIOS_ROUTES.policies]: { status: 'unsupported-version' } };
  assert.deepEqual(apiBlockState(reg.get('fortinet'), { routeStatus: rs }, 'zones'), { state: 'unsupported', paths: [FORTIOS_ROUTES.zones], reason: 'not-found' });
  assert.equal(apiBlockState(reg.get('fortinet'), { routeStatus: rs }, 'fdb'), null, 'FortiOS no tiene ruta de reenvío');
  const cap = (api, reading = null) => Object.fromEntries(toUnified(reading, { ip: '192.168.10.1', api }).capabilities.map((c) => [c.id, c]));

  const noFw = forti({ routeStatus: rs });
  noFw.data.zones = null;
  noFw.data.policies = null;
  assert.equal(cap(noFw).firewall.state, 'unsupported');

  const forbidden = forti({ routeStatus: { ...okStatus(FORTIOS_ROUTES), [FORTIOS_ROUTES.policies]: { status: 'error', reason: 'forbidden', httpStatus: 403 }, [FORTIOS_ROUTES.zones]: { status: 'error', reason: 'forbidden', httpStatus: 403 } } });
  forbidden.data.zones = null;
  forbidden.data.policies = null;
  assert.deepEqual([cap(forbidden).firewall.state, cap(forbidden).firewall.reason], ['unreachable', 'el perfil de la credencial no da permiso para esa ruta']);

  // Una consulta posterior rechazada: la API queda no accesible; lo leído antes se sigue usando.
  const later = forti({ lastAttempt: { runId: 2, at: '2026-12-15T11:00:00.000Z', status: 'failed', reason: 'unauthorized' } });
  const c = cap(later);
  assert.deepEqual([c.api.state, c.api.reason, c.firewall.state], ['unreachable', 'la última consulta por API falló: el equipo rechazó la credencial de API', 'verified']);

  // Un equipo SNMP cuya única consulta por API falló sin datos.
  const failed = { ip: '192.168.10.1', runId: null, observedAt: null, data: null, lastAttempt: { runId: 3, at: AT, status: 'failed', reason: 'tls-not-pinned' } };
  const f = cap(failed, srxSnmp());
  assert.deepEqual([f.api.state, f.firewall.state, f.firewall.reason], ['unreachable', 'unreachable', 'no se pudo leer: no hay huella TLS aceptada para el equipo']);
  assert.equal(f.interfaces.source, 'snmp:IF-MIB');
});

test('identificación: la API contradice a SNMP → discrepancia de identificación en la correlación', () => {
  const api = junos();
  api.data.identityHints = api.data.identityHints.map((h) => (h.field === 'serial' ? { ...h, value: 'OTRASERIE01' } : h));
  const readings = [{ ip: '192.168.10.1', runId: 7, observedAt: '2026-12-14T09:00:00.000Z', data: srxSnmp() }];
  const r = correlate({ readings, apiReadings: [{ ...api, ip: '192.168.10.1' }] });
  const d = r.discrepancies.find((x) => x.kind === 'identity-mismatch');
  assert.deepEqual([d.field, d.a.source, d.a.value, d.b.source, d.b.value], ['serial', 'snmp:ENTITY-MIB', 'SINTETICO0001', `api:${JUNOS_ROUTES.chassis}`, 'OTRASERIE01']);
  assert.equal(r.devices.length, 1, 'SNMP y API de la misma IP son un solo equipo');
  assert.ok(r.devices[0].readings.snmp && r.devices[0].readings.api);
});

test('correlación: un equipo leído solo por API entra con sus vecinos y es firewall', () => {
  const sw = {
    status: 'ok',
    adapter: { id: 'generic-snmp', name: 'g', version: 1, score: 0, reason: 'x' },
    tables: { ifTable: T('ok'), dot1dBasePortTable: T('ok') },
    system: { name: 'sw-acceso-sintetico', enterprise: 9 },
    interfaces: [iface(48, 'Gi1/0/48', { mac: '02:00:5E:00:10:30' })],
    bridge: { address: '02:00:5E:00:10:00', numPorts: 48, ports: [{ port: 48, ifIndex: 48 }] },
    lldp: { local: { chassisIdSubtype: 'macAddress', chassisId: '02:00:5E:00:10:00', sysName: 'sw-acceso-sintetico' }, ports: [], neighbors: [] },
  };
  const r = correlate({
    devices: [{ id: 1, ip: '192.168.10.1', mac: null }, { id: 2, ip: '192.168.10.2', mac: null }],
    readings: [{ ip: '192.168.10.2', runId: 5, observedAt: AT, data: sw }],
    apiReadings: [{ ...forti(), ip: '192.168.10.1' }, { ip: '192.168.10.9', runId: 9, observedAt: null, data: null, lastAttempt: { status: 'failed', reason: 'connection' } }],
  });
  assert.deepEqual(r.devices.map((d) => [d.ip, d.deviceId, Boolean(d.readings.snmp), Boolean(d.readings.api)]), [['192.168.10.2', 2, true, false], ['192.168.10.1', 1, false, true]], 'una IP sin ninguna lectura no es un equipo leído');
  const link = r.links.find((l) => [l.a.ip, l.b.ip].includes('192.168.10.1'));
  assert.ok(link, 'el vecino LLDP de la API arma el enlace con el switch');
  const fw = link.a.ip === '192.168.10.1' ? link.a : link.b;
  const other = fw === link.a ? link.b : link.a;
  assert.deepEqual([fw.port, fw.ifIndex, other.ip, other.port], ['internal', null, '192.168.10.2', 'Gi1/0/48']);
  assert.equal(link.type, 'firewall');
  assert.equal(link.evidence[0].method, 'API (vecinos LLDP)');
  assert.equal(r.devices[1].firewall.policies.length, 5);
});

test('unión de interfaces: por índice o por nombre, una sola vez cada una', () => {
  const snmp = [{ index: 1, name: 'port1', alias: null, adminStatus: 'up', operStatus: null, speedMbps: null, duplex: null, mtu: 1500, mac: null, counters: null, zone: null }];
  const out = mergeInterfaces(snmp, [
    { name: 'port1', snmpIndex: null, operStatus: 'up', speedMbps: 1000, mtu: 9000, zone: 'lan', descr: 'LAN' },
    { name: 'port1', snmpIndex: null, operStatus: 'down' },
    { name: 'port2', snmpIndex: null, class: 'physical', members: [], addresses: [] },
  ]);
  assert.deepEqual(out.map((i) => [i.name, i.operStatus, i.speedMbps, i.mtu, i.zone, i.alias, i.source]), [
    ['port1', 'up', 1000, 1500, 'lan', 'LAN', 'snmp+api'],
    ['port1', 'down', null, null, null, null, 'api'],
    ['port2', null, null, null, null, null, 'api'],
  ]);
  assert.deepEqual(out[0].apiFields, ['alias', 'operStatus', 'speedMbps', 'zone'], 'el MTU de SNMP manda');
  assert.equal(snmp[0].zone, null, 'no modifica la entrada');
});
