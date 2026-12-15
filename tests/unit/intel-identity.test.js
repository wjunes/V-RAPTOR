/**
 * Identificación y perfil de capacidades (fase 15, bloque 15.3; especificación §5). Lecturas
 * armadas a mano con la forma de services/snmp/mibs.js: **muestras sintéticas, no capturadas de un
 * equipo real**. Los textos de fabricante y modelo imitan el formato de ENTITY-MIB, no son de un
 * equipo concreto.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENTERPRISES, ENTERPRISES_REGISTRY_DATE, vendorByEnterprise } from '../../src/services/intel/enterprises.js';
import { identify, mainChassis } from '../../src/services/intel/identify.js';
import { CAPABILITIES, CAPABILITY_LABELS, CAPABILITY_STATES, STATE_LABELS, capabilityProfile } from '../../src/services/intel/capabilities.js';
import { TABLES, interpret } from '../../src/services/snmp/mibs.js';
import { toUnified } from '../../src/services/intel/model.js';

const hex = (text) => Buffer.from(text, 'utf8').toString('hex');
const col = (key, name) => TABLES.find((t) => t.key === key).columns[name];
function walksOf(rows) {
  const w = {};
  for (const [key, name, index, type, value] of rows) {
    const oid = col(key, name);
    (w[oid] ??= { values: [], truncated: false }).values.push({ oid: `${oid}.${index}`, type, value });
  }
  return w;
}

const ent = (index, cls, containedIn, o = {}) => ({ index, class: cls, containedIn, descr: null, name: null, hardwareRev: null, firmwareRev: null, softwareRev: null, serial: null, mfgName: null, model: null, ...o });

/* ---------- Tabla de empresas ---------- */

test('empresas: solo fabricantes con adaptador o identificación, con la fecha del registro de IANA', () => {
  assert.equal(ENTERPRISES_REGISTRY_DATE, '2026-12-12');
  assert.deepEqual(Object.keys(ENTERPRISES).map(Number).sort((a, b) => a - b), [9, 11, 2636, 11863, 12356, 14823, 14988, 41112, 47196]);
  assert.equal(vendorByEnterprise(2636).vendor, 'Juniper Networks');
  assert.equal(vendorByEnterprise(12356).iana, 'Fortinet, Inc.');
  assert.equal(vendorByEnterprise(4413), null, 'Broadcom no: atribuiría el equipo al fabricante del chip');
  assert.equal(vendorByEnterprise(null), null);
  assert.equal(vendorByEnterprise('9'), null, 'solo números');
  for (const e of Object.values(ENTERPRISES)) assert.ok(Object.isFrozen(e) && e.pattern.test(e.vendor), `${e.vendor}: el patrón reconoce el nombre`);
});

/* ---------- ENTITY-MIB ---------- */

test('ENTITY-MIB: clases, textos y puertos o sensores sin guardar', () => {
  const r = interpret({
    walks: walksOf([
      ['entPhysicalTable', 'class', 1, 'integer', 3],
      ['entPhysicalTable', 'containedIn', 1, 'integer', 0],
      ['entPhysicalTable', 'model', 1, 'octets', hex('MODELO-X')],
      ['entPhysicalTable', 'serial', 1, 'octets', hex('SN-MUESTRA')],
      ['entPhysicalTable', 'softwareRev', 1, 'octets', hex('9.1R2')],
      ['entPhysicalTable', 'mfgName', 1, 'octets', ''],
      ['entPhysicalTable', 'class', 2, 'integer', 10],
      ['entPhysicalTable', 'class', 3, 'integer', 8],
      ['entPhysicalTable', 'class', 4, 'integer', 6],
      ['entPhysicalTable', 'containedIn', 4, 'integer', 1],
      ['entPhysicalTable', 'class', 5, 'integer', 77],
    ]),
  });
  assert.deepEqual(r.entities.map((e) => [e.index, e.class]), [[1, 'chassis'], [4, 'powerSupply'], [5, null]]);
  assert.deepEqual([r.entities[0].model, r.entities[0].serial, r.entities[0].softwareRev, r.entities[0].mfgName], ['MODELO-X', 'SN-MUESTRA', '9.1R2', null]);
  assert.equal(r.entitiesOmitted, 2);
  assert.deepEqual(interpret({}).entities, [], 'sin ENTITY-MIB: lista vacía');
});

test('LLDP: configuración por puerto', () => {
  const r = interpret({ walks: walksOf([['lldpPortConfigTable', 'adminStatus', 1, 'integer', 3], ['lldpPortConfigTable', 'adminStatus', 2, 'integer', 4], ['lldpPortConfigTable', 'adminStatus', 3, 'integer', 9]]) });
  assert.deepEqual(r.lldp.portConfig, [{ num: 1, adminStatus: 'txAndRx' }, { num: 2, adminStatus: 'disabled' }, { num: 3, adminStatus: null }]);
});

/* ---------- Identificación ---------- */

test('identificación: empresa conocida y ENTITY-MIB que coinciden', () => {
  const id = identify({
    system: { enterprise: 2636 },
    entities: [ent(1, 'chassis', 0, { mfgName: 'Juniper Networks, Inc. (texto de muestra)', model: 'MODELO-M', softwareRev: '1.0R1', firmwareRev: 'fw-1', serial: 'SN-1' })],
  });
  assert.equal(id.enterpriseKnown, true);
  assert.deepEqual(id.vendor, { value: 'Juniper Networks', source: 'snmp:sysObjectID', certainty: 'confirmed', sources: ['snmp:sysObjectID', 'snmp:ENTITY-MIB'], others: [] }, 'el texto del equipo es el mismo fabricante');
  assert.deepEqual([id.model.value, id.os.value, id.firmware.value, id.serial.value], ['MODELO-M', '1.0R1', 'fw-1', 'SN-1']);
  assert.equal(id.model.certainty, 'confirmed');
  assert.equal(id.chassisCount, 1);
});

test('identificación: fuentes que no coinciden quedan en «others», nada se completa sin fuente', () => {
  const id = identify({ system: { enterprise: 9 }, entities: [ent(1, 'chassis', 0, { mfgName: 'Otro Fabricante', model: 'M-1' })], identityHints: [{ field: 'model', value: 'M-2', source: 'snmp:sysDescr' }, { field: 'os', value: '15.2' }, { field: 'inventado', value: 'x' }] });
  assert.equal(id.vendor.value, 'Cisco');
  assert.deepEqual(id.vendor.others, [{ value: 'Otro Fabricante', source: 'snmp:ENTITY-MIB', certainty: 'confirmed' }]);
  assert.equal(id.model.value, 'M-1', 'ENTITY-MIB (confirmado) antes que sysDescr (probable)');
  assert.deepEqual(id.model.others, [{ value: 'M-2', source: 'snmp:sysDescr', certainty: 'probable' }]);
  assert.deepEqual([id.os.value, id.os.certainty, id.os.source], ['15.2', 'probable', 'snmp:sysDescr'], 'lo interpretado de sysDescr es probable');
  assert.equal(id.firmware, null);
  assert.equal(id.serial, null);

  const empty = identify({ system: { enterprise: 99999 } });
  assert.deepEqual([empty.vendor, empty.model, empty.enterpriseKnown, empty.enterprise], [null, null, false, 99999], 'empresa desconocida: sin fabricante, el número queda');
  assert.equal(identify(null).vendor, null);
});

test('identificación: chasis principal en una pila', () => {
  const list = [ent(5, 'stack', 0), ent(20, 'chassis', 5, { model: 'B' }), ent(10, 'chassis', 5, { model: 'A' }), ent(30, 'module', 10)];
  assert.deepEqual([mainChassis(list).chassis.index, mainChassis(list).count], [10, 2], 'sin chasis de primer nivel: el de menor índice');
  assert.equal(mainChassis([ent(3, 'chassis', 7), ent(8, 'chassis', 0)]).chassis.index, 8, 'el de primer nivel primero');
  assert.deepEqual(mainChassis(undefined), { chassis: null, count: 0 });
  assert.equal(identify({ entities: list }).model.value, 'A');
});

/* ---------- Capacidades ---------- */

const T = (status, extra = {}) => ({ status, values: status === 'ok' ? 3 : 0, ...extra });
const ALL_TABLES = TABLES.map((t) => t.key);
const base = (tables = {}, extra = {}) => ({
  status: 'ok',
  system: { name: 'sw', enterprise: 99999 },
  tables: { ...Object.fromEntries(ALL_TABLES.map((k) => [k, T('unavailable')])), ...tables },
  lldp: { local: null, ports: [], portConfig: [], neighbors: [] },
  bridge: null,
  scalarExceptions: {},
  ...extra,
});
const states = (caps) => Object.fromEntries(caps.map((c) => [c.id, c.state]));

test('capacidades: lista, estados y textos completos', () => {
  assert.equal(CAPABILITIES.length, 10);
  assert.equal(CAPABILITY_STATES.length, 7);
  for (const c of CAPABILITIES) assert.ok(CAPABILITY_LABELS[c]);
  for (const s of CAPABILITY_STATES) assert.ok(STATE_LABELS[s]);
  const caps = capabilityProfile(base());
  assert.deepEqual(caps.map((c) => c.id), CAPABILITIES);
  for (const c of caps) assert.ok(typeof c.reason === 'string' && c.reason.length > 0, `${c.id} con motivo`);
});

test('capacidades: verificada solo con datos leídos; tabla vacía es desconocida', () => {
  const s = states(capabilityProfile(base({ ifTable: T('ok'), dot1qVlanStaticTable: T('truncated'), ipNetToPhysicalTable: T('unavailable') })));
  assert.equal(s.snmp, 'verified');
  assert.equal(s.interfaces, 'verified');
  assert.equal(s.vlans, 'verified');
  assert.equal(s.arp, 'unknown', 'una tabla vacía no prueba que no la tenga');
  assert.equal(s.routes, 'unknown');
  const vlan = capabilityProfile(base({ dot1qVlanStaticTable: T('truncated') })).find((c) => c.id === 'vlans');
  assert.match(vlan.reason, /límite/);
  assert.equal(vlan.source, 'snmp:Q-BRIDGE-MIB');
});

test('capacidades: no accesible por credencial, sin respuesta o consulta fallida', () => {
  const s = states(capabilityProfile(base({ ifTable: T('error', { reason: 'auth' }), dot1qVlanStaticTable: T('error', { reason: 'timeout' }), dot1qVlanCurrentTable: T('skipped', { reason: 'unresponsive' }), dot1qPortVlanTable: T('skipped', { reason: 'unresponsive' }), ipNetToPhysicalTable: T('skipped', { reason: 'limit' }), ipNetToMediaTable: T('skipped', { reason: 'limit' }) })));
  assert.equal(s.interfaces, 'unreachable');
  assert.equal(s.vlans, 'unreachable');
  assert.equal(s.arp, 'unknown', 'salteada por el límite: no se sabe');

  const failed = capabilityProfile({ status: 'failed', reason: 'timeout' });
  assert.equal(failed[0].state, 'unreachable');
  assert.ok(failed.slice(1).every((c) => c.state === 'unknown'), 'sin lectura, lo demás es desconocido');
  assert.equal(capabilityProfile({ status: 'failed', reason: 'auth' })[0].state, 'unreachable');
  assert.equal(capabilityProfile({ status: 'failed', reason: 'protocol' })[0].state, 'unknown');
});

test('capacidades: LLDP verificada, no habilitada o no soportada', () => {
  const lldp = (r) => capabilityProfile(r).find((c) => c.id === 'lldp');
  assert.equal(lldp(base({ lldpRemTable: T('ok') }, { lldp: { local: {}, ports: [], portConfig: [], neighbors: [{}, {}] } })).reason, '2 vecino(s) LLDP');
  const off = lldp(base({ lldpPortConfigTable: T('ok') }, { lldp: { local: {}, ports: [], portConfig: [{ num: 1, adminStatus: 'disabled' }, { num: 2, adminStatus: 'txOnly' }], neighbors: [] } }));
  assert.equal(off.state, 'disabled', 'ningún puerto recibe LLDP');
  const on = lldp(base({ lldpPortConfigTable: T('ok') }, { lldp: { local: { chassisId: 'x' }, ports: [], portConfig: [{ num: 1, adminStatus: 'rxOnly' }], neighbors: [] } }));
  assert.deepEqual([on.state, on.reason], ['verified', 'LLDP activo, sin vecinos en esta lectura']);
  assert.equal(lldp(base({}, { scalarExceptions: { lldpLocChassisId: 'noSuchObject' } })).state, 'unsupported');
  assert.equal(lldp(base({}, { scalarExceptions: { lldpLocChassisId: 'noSuchInstance' } })).state, 'unknown', 'noSuchInstance no prueba que no la tenga');
});

test('capacidades: tablas MAC no soportadas sin BRIDGE-MIB', () => {
  const fdb = (r) => capabilityProfile(r).find((c) => c.id === 'fdb').state;
  assert.equal(fdb(base({}, { scalarExceptions: { dot1dBaseNumPorts: 'noSuchObject' } })), 'unsupported');
  assert.equal(fdb(base({}, { scalarExceptions: { dot1dBaseNumPorts: 'noSuchObject' }, bridge: { numPorts: null, ports: [{ port: 1 }] } })), 'unknown', 'con puertos de bridge, no');
  assert.equal(fdb(base({ dot1qTpFdbTable: T('ok') })), 'verified');
});

test('capacidades: lectura anterior a 1.6.0 (sin estado ni tablas)', () => {
  const s = states(capabilityProfile({ system: { name: 'viejo' }, interfaces: [] }));
  assert.equal(s.snmp, 'verified');
  assert.equal(s.interfaces, 'unknown');
  assert.match(capabilityProfile({ system: {} }).find((c) => c.id === 'interfaces').reason, /no se leyó/);
});

test('capacidades: API y firewall según el adaptador y la credencial', () => {
  const withApi = { id: 'con-api', api: { routes: [] } };
  const s = states(capabilityProfile(base(), { adapter: withApi }));
  assert.deepEqual([s.api, s.firewall], ['no-credentials', 'no-credentials']);
  const c = states(capabilityProfile(base(), { adapter: withApi, apiCredential: true }));
  assert.deepEqual([c.api, c.firewall], ['unknown', 'unknown']);
  const n = states(capabilityProfile(base()));
  assert.deepEqual([n.api, n.firewall], ['unknown', 'unknown']);
});

test('capacidades en el modelo: la credencial de API se busca por el adaptador del equipo (15.9.1)', () => {
  const reading = { ...base(), adapter: { id: 'juniper', name: 'Juniper Junos (SNMP)', version: 1 } };
  const api = (o) => states(toUnified(reading, o).capabilities).api;
  assert.equal(api({}), 'no-credentials');
  assert.equal(api({ apiCredential: new Set(['fortinet']) }), 'no-credentials', 'una credencial de otro fabricante no cuenta');
  assert.equal(api({ apiCredential: new Set(['juniper']) }), 'unknown');
  assert.equal(api({ apiCredential: true }), 'unknown');
});

test('capacidades: expectativas del adaptador, nunca verificadas y solo sobre lo desconocido', () => {
  const adapter = {
    id: 'muestra',
    capabilities: () => [
      { id: 'cdp', state: 'unverified', reason: 'el fabricante la documenta', source: 'documentación del fabricante (muestra)' },
      { id: 'routes', state: 'verified', reason: 'trampa', source: 'x' },
      { id: 'interfaces', state: 'unsupported', reason: 'trampa', source: 'x' },
      { id: 'arp', state: 'unverified', reason: 'sin fuente' },
      { id: 'inventada', state: 'unknown', reason: 'x' },
      { id: 'vlans', state: 'disabled', reason: 'apagadas en la muestra' },
    ],
  };
  const caps = capabilityProfile(base({ ifTable: T('ok') }), { adapter });
  const by = Object.fromEntries(caps.map((c) => [c.id, c]));
  assert.deepEqual([by.cdp.state, by.cdp.source], ['unverified', 'documentación del fabricante (muestra)']);
  assert.equal(by.routes.state, 'unknown', '«verificada» solo sale de una lectura');
  assert.equal(by.interfaces.state, 'verified', 'no pisa lo leído');
  assert.equal(by.arp.state, 'unknown', 'una expectativa sin fuente se ignora');
  assert.deepEqual([by.vlans.state, by.vlans.source], ['disabled', 'adaptador muestra']);
  assert.equal(caps.length, CAPABILITIES.length);

  const broken = capabilityProfile(base(), { adapter: { id: 'roto', capabilities: () => { throw new Error('falla'); } } });
  assert.equal(broken.length, CAPABILITIES.length, 'un adaptador que falla no rompe el perfil');
});
