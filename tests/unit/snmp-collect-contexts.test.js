/**
 * Lecturas por contexto de VLAN en collectDevice (fase 15, bloque 15.5), con un cliente falso que
 * responde una muestra sintética de un Catalyst (no capturada de un equipo real).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectDevice } from '../../src/services/snmp/collect.js';
import { snmpError, Reason } from '../../src/services/snmp/client.js';
import { SCALARS } from '../../src/services/snmp/mibs.js';
import { createRegistry } from '../../src/services/intel/registry.js';
import { cisco } from '../../src/services/intel/adapters/cisco.js';

const hex = (s) => Buffer.from(s).toString('hex');
const VTP_STATE = '1.3.6.1.4.1.9.9.46.1.3.1.1.2';
const VTP_TYPE = '1.3.6.1.4.1.9.9.46.1.3.1.1.3';
const BASE_PORT_IFINDEX = '1.3.6.1.2.1.17.1.4.1.2';
const TP_FDB_PORT = '1.3.6.1.2.1.17.4.3.1.2';
const TP_FDB_STATUS = '1.3.6.1.2.1.17.4.3.1.3';
const VLANS = [1, 10, 20, 30];

/**
 * Cliente falso: GET de los escalares de sistema; walk de la tabla de VTP sin contexto; en cada
 * VLAN, un puerto y una MAC. `failContext(vlan)` devuelve un error para esa VLAN.
 */
function fakeClient({ version = '2c', failContext = () => null } = {}) {
  const calls = [];
  let values = 0;
  const scalars = {
    [SCALARS.sysDescr]: { type: 'octets', value: hex('Cisco IOS Software, muestra') },
    [SCALARS.sysObjectID]: { type: 'oid', value: '1.3.6.1.4.1.9.1.99999' },
    [SCALARS.sysName]: { type: 'octets', value: hex('sw-muestra') },
  };
  const ok = (list) => {
    values += list.length;
    return { values: list, truncated: false };
  };
  return {
    version,
    calls,
    stats: () => ({ requests: calls.length, values }),
    async get(oids) {
      calls.push({ op: 'get' });
      return oids.map((oid) => ({ oid, ...(scalars[oid] ?? { type: 'noSuchObject', value: null }) }));
    },
    async walk(base, opts) {
      const vlan = opts?.communityIndex ? Number(opts.communityIndex) : opts?.context ? Number(opts.context.slice(5)) : null;
      calls.push({ op: 'walk', base, opts: opts ?? null });
      if (vlan === null) {
        if (base === VTP_STATE) return ok(VLANS.map((v) => ({ oid: `${base}.1.${v}`, type: 'integer', value: v === 30 ? 2 : 1 })));
        if (base === VTP_TYPE) return ok(VLANS.map((v) => ({ oid: `${base}.1.${v}`, type: 'integer', value: 1 })));
        return ok([]);
      }
      const err = failContext(vlan);
      if (err) throw err;
      const port = vlan; // puerto de bridge = número de VLAN, en la interfaz 100 + VLAN
      const mac = [0, 0x11, 0xaa, 0, 0, vlan].join('.');
      if (base === BASE_PORT_IFINDEX) return ok([{ oid: `${base}.${port}`, type: 'integer', value: 100 + vlan }]);
      if (base === TP_FDB_PORT) return ok([{ oid: `${base}.${mac}`, type: 'integer', value: port }]);
      if (base === TP_FDB_STATUS) return ok([{ oid: `${base}.${mac}`, type: 'integer', value: 3 }]);
      return ok([]);
    },
  };
}

const registry = createRegistry([cisco]);
const contextCalls = (c) => c.calls.filter((x) => x.opts);

test('v2c: cada VLAN operativa con la comunidad indexada; el reenvío trae VLAN e ifIndex', async () => {
  const c = fakeClient();
  const r = await collectDevice(c, { registry });
  assert.equal(r.adapter.id, 'cisco');
  assert.equal(r.status, 'ok');
  assert.deepEqual([...new Set(contextCalls(c).map((x) => x.opts.communityIndex))], [1, 10, 20], 'la VLAN 30 está suspendida: no se lee');
  assert.ok(contextCalls(c).every((x) => x.opts.context === undefined));
  assert.deepEqual(r.tables.vlanContexts, { status: 'ok', values: 9, contexts: 3, read: 3, failed: 0, mib: 'BRIDGE-MIB' });
  assert.deepEqual(r.data.fdb.map((f) => [f.vlan, f.port, f.ifIndex]), [[1, 1, 101], [10, 10, 110], [20, 20, 120]]);
  // Las rutas se leen después de los contextos.
  const order = c.calls.filter((x) => x.op === 'walk').map((x) => (x.opts ? 'ctx' : x.base.startsWith('1.3.6.1.2.1.4.24.') ? 'route' : 'other'));
  assert.ok(order.lastIndexOf('ctx') < order.indexOf('route'));
});

test('v3: contexto vlan-<id>; una credencial sin permiso detiene los contextos pero no el resto', async () => {
  const c = fakeClient({ version: '3', failContext: () => snmpError(Reason.AUTH) });
  const r = await collectDevice(c, { registry });
  assert.deepEqual(contextCalls(c).map((x) => x.opts.context), ['vlan-1'], 'después del rechazo no se prueban las demás VLAN');
  assert.deepEqual(r.tables.vlanContexts, { status: 'error', values: 0, reason: 'auth', contexts: 3, read: 0, failed: 1, mib: 'BRIDGE-MIB' });
  assert.equal(r.status, 'partial');
  assert.notEqual(r.tables.inetCidrRouteTable.status, 'skipped', 'el rechazo en un contexto no detiene la lectura del equipo');
});

test('errores del agente en tres VLAN seguidas: no se prueban más; una VLAN con error no frena a las demás', async () => {
  const many = fakeClient({ failContext: () => snmpError(Reason.AGENT) });
  const r = await collectDevice(many, { registry });
  assert.equal(r.tables.vlanContexts.failed, 3);
  assert.equal(r.tables.vlanContexts.status, 'error');

  const one = fakeClient({ failContext: (vlan) => (vlan === 10 ? snmpError(Reason.AGENT) : null) });
  const r2 = await collectDevice(one, { registry });
  assert.deepEqual([r2.tables.vlanContexts.read, r2.tables.vlanContexts.failed, r2.tables.vlanContexts.status], [2, 1, 'ok']);
  assert.deepEqual(r2.data.fdb.map((f) => f.vlan), [1, 20]);
});

test('un adaptador cuyo plan de contextos falla: la lectura sigue y se informa', async () => {
  const broken = { ...cisco, id: 'cisco-roto', snmp: { ...cisco.snmp, contexts: () => { throw new Error('falla'); } } };
  const r = await collectDevice(fakeClient(), { registry: createRegistry([broken]) });
  assert.deepEqual(r.tables.vlanContexts, { status: 'error', values: 0, reason: 'contexts-failed' });
  assert.equal(r.adapter.id, 'cisco-roto');
});
