/**
 * Contrato de adaptadores y registro (fase 15, bloque 15.1; especificación §3.1).
 * Los adaptadores de estas pruebas son ficticios, armados solo para probar el contrato.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAdapter, matchResult, apiPlan } from '../../src/services/intel/contract.js';
import { createRegistry, adapterLabel, VENDOR_ADAPTERS } from '../../src/services/intel/registry.js';
import { genericSnmp } from '../../src/services/intel/adapters/generic-snmp.js';
import { interpret, SCALARS, TABLES } from '../../src/services/snmp/mibs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Adaptador ficticio mínimo que cumple el contrato. */
const fake = (over = {}) => ({
  id: 'prueba',
  vendor: 'Fabricante de prueba',
  name: 'Adaptador de prueba',
  version: 1,
  match: ({ enterprise }) => (enterprise === 99999 ? { score: 50, reason: 'empresa 99999' } : null),
  snmp: { scalars: {}, tables: [] },
  normalize: (raw) => interpret(raw),
  ...over,
});

test('el adaptador genérico cumple el contrato y no suma lecturas', () => {
  assert.deepEqual(checkAdapter(genericSnmp, { generic: true }), []);
  assert.deepEqual(genericSnmp.snmp.scalars, {});
  assert.deepEqual(genericSnmp.snmp.tables, []);
  assert.equal(Object.isFrozen(genericSnmp), true);
});

test('el genérico interpreta igual que la lectura de 1.3.0', () => {
  const raw = {
    scalars: [
      { oid: SCALARS.sysName, type: 'octetString', value: Buffer.from('sw1').toString('hex') },
      { oid: SCALARS.sysObjectID, type: 'oid', value: '1.3.6.1.4.1.9.1.1' },
      { oid: SCALARS.ipForwarding, type: 'integer', value: 2 },
    ],
    walks: {},
  };
  assert.deepEqual(genericSnmp.normalize(raw), interpret(raw));
  assert.equal(genericSnmp.normalize(raw).system.enterprise, 9);
});

test('checkAdapter: un adaptador válido no tiene problemas', () => {
  assert.deepEqual(checkAdapter(fake()), []);
  const withTable = fake({ snmp: { scalars: { serial: '1.3.6.1.4.1.99999.2.1.0' }, tables: [{ key: 'vendorTable', columns: { a: '1.3.6.1.4.1.99999.3.1.1' } }] } });
  assert.deepEqual(checkAdapter(withTable, { reservedTableKeys: TABLES.map((t) => t.key), reservedScalarOids: Object.values(SCALARS) }), []);
});

test('checkAdapter: rechaza formas inválidas', () => {
  const problems = (a, o) => checkAdapter(a, o).join(' | ');
  assert.match(problems(null), /no es un objeto/);
  assert.match(problems(fake({ id: 'Con Espacios' })), /id inválido/);
  assert.match(problems(fake({ version: 0 })), /version/);
  assert.match(problems(fake({ match: 'x' })), /match/);
  assert.match(problems(fake({ normalize: undefined })), /normalize/);
  assert.match(problems(fake({ extra: 1 })), /campo desconocido «extra»/);
  assert.match(problems(fake({ snmp: { scalars: { x: 'no-es-oid' }, tables: [] } })), /OID inválido/);
  assert.match(problems(fake({ snmp: { scalars: {}, tables: [{ key: 'ifTable', columns: { a: '1.2.3' } }] } }), { reservedTableKeys: ['ifTable'] }), /ya la usa el núcleo/);
  assert.match(problems(fake({ snmp: { scalars: { n: SCALARS.sysName }, tables: [] } }), { reservedScalarOids: [SCALARS.sysName] }), /ya lo lee el núcleo/);
  assert.match(problems(fake({ snmp: { scalars: {}, tables: [{ key: 'tA', columns: {} }] } })), /sin columnas/);
  assert.match(problems(fake({ snmp: { scalars: {}, tables: [{ key: 'tA', columns: { a: '1.2' }, fallbackFor: 'noExiste' }] } })), /fallbackFor/);
  assert.match(problems(fake({ snmp: { scalars: {}, tables: [{ key: 'tA', columns: { a: '1.2' } }, { key: 'tA', columns: { a: '1.3' } }] } })), /repetida/);
  assert.match(problems(fake({ limits: { timeoutMs: 100 } })), /no se puede ajustar/);
  assert.match(problems(fake({ limits: { maxValues: 0 } })), /valor inválido/);
});

/** Parte `api` completa (15.9.1) con las rutas indicadas. */
const api = (routes, extra = {}) => ({ routes, defaultPort: 443, plan: () => ({ version: null, paths: [] }), normalize: () => ({ system: {} }), ...extra });

test('checkAdapter: una API solo puede declarar GET a rutas fijas', () => {
  assert.deepEqual(checkAdapter(fake({ api: api([{ method: 'GET', path: '/api/v2/monitor/system/status' }]) })), []);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'get', undefined]) {
    assert.match(checkAdapter(fake({ api: api([{ method, path: '/x' }]) })).join(), /solo GET/, String(method));
  }
  assert.match(checkAdapter(fake({ api: api([{ method: 'GET', path: 'relativa' }]) })).join(), /ruta inválida/);
  assert.match(checkAdapter(fake({ api: api([{ method: 'GET', path: '/a/../b' }]) })).join(), /ruta inválida/);
  // 15.8.1: los parámetros de consulta se declaran por nombre; la ruta no lleva consulta incrustada.
  assert.deepEqual(checkAdapter(fake({ api: api([{ method: 'GET', path: '/api/v2/monitor/system/status', query: ['vdom'] }]) })), []);
  assert.match(checkAdapter(fake({ api: api([{ method: 'GET', path: '/a?vdom=root' }]) })).join(), /ruta inválida/);
  assert.match(checkAdapter(fake({ api: api([{ method: 'GET', path: '/a', body: '{}' }]) })).join(), /ruta inválida/);
  assert.match(checkAdapter(fake({ api: api([{ method: 'GET', path: '/a', query: ['1x'] }]) })).join(), /parámetros de consulta inválidos/);
  assert.match(checkAdapter(fake({ api: api([{ method: 'GET', path: '/a', query: 'vdom' }]) })).join(), /parámetros de consulta inválidos/);
});

test('checkAdapter: la API lleva puerto, plan y normalize (15.9.1)', () => {
  const r = [{ method: 'GET', path: '/a' }];
  assert.match(checkAdapter(fake({ api: { routes: r } })).join(), /defaultPort.*plan.*normalize/s);
  assert.match(checkAdapter(fake({ api: api(r, { defaultPort: 0 }) })).join(), /defaultPort/);
  assert.match(checkAdapter(fake({ api: api(r, { plan: 'x' }) })).join(), /api\.plan/);
  assert.match(checkAdapter(fake({ api: api(r, { extra: 1 }) })).join(), /api: campo desconocido «extra»/);
  assert.match(checkAdapter(fake({ api: api([]) })).join(), /al menos una ruta/);
  assert.match(checkAdapter(fake({ api: api([...r, ...r]) })).join(), /ruta repetida/);
});

test('apiPlan: solo rutas declaradas, sin la primera ni repetidas; versión acotada', () => {
  const a = fake({ api: api([{ method: 'GET', path: '/v' }, { method: 'GET', path: '/a' }, { method: 'GET', path: '/b' }]) });
  assert.deepEqual(apiPlan(a, { version: ' 7.2.8 ', paths: ['/a', '/v', '/a', '/x', 3, '/b'] }), { version: '7.2.8', paths: ['/a', '/b'] });
  assert.deepEqual(apiPlan(a, null), { version: null, paths: [] });
  assert.equal(apiPlan(a, { version: 'x'.repeat(200) }).version.length, 80);
});

test('matchResult: solo puntajes enteros de 1 a 100', () => {
  assert.equal(matchResult(null), null);
  assert.equal(matchResult({ score: 0 }), null);
  assert.equal(matchResult({ score: 101 }), null);
  assert.equal(matchResult({ score: 1.5 }), null);
  assert.deepEqual(matchResult({ score: 10, reason: 'x' }), { score: 10, reason: 'x' });
});

test('registro: sin adaptadores de fabricante, siempre el genérico', () => {
  // Desde 15.5 la app trae los de Juniper, Fortinet, Cisco y MikroTik; aquí, un registro sin ellos.
  assert.deepEqual(VENDOR_ADAPTERS.map((a) => a.id), ['juniper', 'fortinet', 'cisco', 'mikrotik']);
  const reg = createRegistry([]);
  assert.equal(reg.adapters.length, 1);
  const s = reg.select({ objectId: '1.3.6.1.4.1.2636.1.1.1.2.1', enterprise: 2636, descr: 'x' });
  assert.equal(s.adapter, genericSnmp);
  assert.equal(s.score, 0);
  assert.deepEqual(s.ignored, []);
});

test('registro: elige el de mayor puntaje; un match() que falla se ignora sin afectar a los demás', () => {
  const a = fake();
  const b = fake({ id: 'otro', match: () => ({ score: 80, reason: 'más específico' }) });
  const broken = fake({ id: 'roto', match: () => { throw new Error('falla'); } });
  const reg = createRegistry([broken, a, b]);
  const s = reg.select({ objectId: '1.3.6.1.4.1.99999.1', enterprise: 99999, descr: '' });
  assert.equal(s.adapter.id, 'otro');
  assert.deepEqual(s.ignored, ['roto']);
  assert.equal(createRegistry([a]).select({ enterprise: 1 }).adapter, genericSnmp, 'sin coincidencia, el genérico');
  assert.equal(reg.get('prueba'), a);
  assert.equal(reg.get('nada'), null);
});

test('registro: rechaza adaptadores inválidos, ids repetidos y tablas repetidas entre adaptadores', () => {
  assert.throws(() => createRegistry([fake({ id: 'generic-snmp' })]), /id repetido/);
  assert.throws(() => createRegistry([fake(), fake()]), /id repetido/);
  assert.throws(() => createRegistry([fake({ normalize: null })]), /normalize/);
  const t = { key: 'vendorTable', columns: { a: '1.3.6.1.4.1.99999.3.1.1' } };
  assert.throws(() => createRegistry([fake({ snmp: { scalars: {}, tables: [t] } }), fake({ id: 'otro', snmp: { scalars: {}, tables: [t] } })]), /ya la declara prueba/);
});

test('adapterLabel: resumen serializable', () => {
  assert.deepEqual(adapterLabel(genericSnmp), { id: 'generic-snmp', name: 'SNMP genérico (MIB estándar)', version: 1, score: 0, reason: '' });
  assert.deepEqual(adapterLabel(genericSnmp, { fallback: { from: 'x', reason: 'normalize-failed' } }).fallback, { from: 'x', reason: 'normalize-failed' });
});

test('los adaptadores no abren conexiones ni tocan la base (§3.1)', () => {
  const dir = path.join(ROOT, 'src/services/intel');
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) files.push(p);
    }
  };
  walk(dir);
  assert.ok(files.length >= 3);
  const forbidden = /from\s+['"](net-snmp|electron|node:(net|dgram|http|https|tls|child_process|fs)|(\.\.\/)+(persistence|main|platform)\/[^'"]*|[^'"]*snmp\/client\.js)['"]/;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.equal(forbidden.test(src), false, `${path.relative(ROOT, f)} importa un módulo de red, de la base o de Electron`);
  }
});
