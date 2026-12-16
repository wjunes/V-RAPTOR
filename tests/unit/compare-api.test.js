/**
 * Comparación de las políticas de firewall leídas por API (fase 15, bloque 15.10.3): agregadas,
 * quitadas y cambiadas entre dos consultas del mismo equipo, informativas y sin avisos. Las políticas
 * son muestras sintéticas (no capturadas de un equipo real), con la forma de la lectura normalizada.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparePolicies, compareRuns, eventsFromComparison, snapshotRun } from '../../src/services/topology/compare.js';
import { CHANGE_KINDS, API_DETAIL_CHANGE_KINDS } from '../../src/core/topology-model.js';

const policy = (order, id, name, o = {}) => ({ order, id, name, global: false, fromZones: ['lan'], toZones: ['wan'], sources: ['all'], destinations: ['all'], services: ['ALL'], action: 'permit', vendorAction: 'accept', enabled: true, log: true, nat: true, ...o });
const SUBNETS = [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['10.0.0.10/24'], gateways: ['10.0.0.1'] }];
const run = (id, startedAt) => ({ id, networkId: 1, kind: 'discovery', startedAt, durationMs: 1000, status: 'completed', scope: [{ kind: 'cidr', text: '10.0.0.0/24', connected: true }], methods: ['passive', 'icmp'], details: { subnets: SUBNETS, stages: ['passive', 'icmp'] } });
const host = (ip, mac) => ({ observedAt: '2026-12-15T10:00:00.000Z', method: 'icmp', ip, mac, hostname: null, data: { reply: true } });
const reading = (runId, observedAt, policies) => ({ runId, observedAt, ip: '10.0.0.1', data: { system: { name: 'fw1' }, policies } });

test('el tipo de cambio de las políticas es de detalle: no genera avisos', () => {
  assert.deepEqual(API_DETAIL_CHANGE_KINDS, ['api-policies-changed']);
  assert.ok(!CHANGE_KINDS.includes('api-policies-changed'));
});

test('comparePolicies: agregadas, quitadas y cambiadas por id; la posición aparte de los campos', () => {
  const before = [policy(1, 1, 'lan-wan'), policy(2, 2, 'inv-lan', { fromZones: ['guest'], toZones: ['lan'], action: 'deny', vendorAction: 'deny' }), policy(3, 3, 'vieja')];
  const after = [policy(1, 2, 'inv-lan', { fromZones: ['guest'], toZones: ['lan'] }), policy(2, 1, 'lan-wan', { log: false }), policy(3, 4, 'nueva')];
  const d = comparePolicies(before, after);
  assert.deepEqual(d.added.map((p) => p.key), ['id:4']);
  assert.deepEqual(d.removed.map((p) => p.key), ['id:3']);
  const byKey = new Map(d.changed.map((c) => [c.key, c]));
  assert.deepEqual(byKey.get('id:2').fields, ['action']);
  assert.deepEqual(byKey.get('id:2').before, { action: 'deny' });
  assert.deepEqual(byKey.get('id:2').after, { action: 'accept' });
  assert.deepEqual(byKey.get('id:2').order, { before: 2, after: 1 });
  assert.deepEqual(byKey.get('id:1').fields, ['log']);
  assert.deepEqual(byKey.get('id:1').order, { before: 1, after: 2 });
});

test('comparePolicies: sin id se sigue por el nombre; sin id ni nombre no se compara', () => {
  const before = [policy(1, null, 'a'), policy(2, null, null)];
  const after = [policy(1, null, 'a', { services: ['HTTPS'] }), policy(2, null, null, { action: 'deny' })];
  const d = comparePolicies(before, after);
  assert.equal(d.changed.length, 1);
  assert.equal(d.changed[0].key, 'name:a');
  assert.deepEqual(d.changed[0].fields, ['services']);
  assert.deepEqual([d.added.length, d.removed.length], [0, 0]);
});

test('comparePolicies: la acción del equipo tal cual («deny» → «reject» es un cambio)', () => {
  const d = comparePolicies([policy(1, 1, 'x', { action: 'deny', vendorAction: 'deny' })], [policy(1, 1, 'x', { action: 'deny', vendorAction: 'reject' })]);
  assert.deepEqual(d.changed[0].fields, ['action']);
});

test('comparePolicies: iguales, sin cambios', () => {
  const list = [policy(1, 1, 'a'), policy(2, 2, 'b')];
  assert.deepEqual(comparePolicies(list, structuredClone(list)), { added: [], removed: [], changed: [] });
});

test('compareRuns: con una consulta por API en cada momento, informa las políticas distintas sin avisos', () => {
  const snap = (r) => snapshotRun({ run: r, observations: [host('10.0.0.1', '02:00:00:00:00:01')] });
  const res = compareRuns({
    before: snap(run(1, '2026-12-15T10:00:00.000Z')),
    after: snap(run(2, '2026-12-15T11:00:00.000Z')),
    api: { before: [reading(5, '2026-12-15T09:59:00.000Z', [policy(1, 1, 'lan-wan')])], after: [reading(6, '2026-12-15T10:59:00.000Z', [policy(1, 1, 'lan-wan', { enabled: false }), policy(2, 7, 'inv-lan')])] },
  });
  assert.equal(res.api.available, true);
  assert.equal(res.api.devicesCompared, 1);
  const [c] = res.changes.filter((x) => x.kind === 'api-policies-changed');
  assert.ok(c);
  assert.equal(c.certainty, 'confirmed');
  assert.equal(c.review, false);
  assert.match(c.detail, /^fw1: políticas de firewall \(API\) agregadas «inv-lan» \(id 7\); cambiadas «lan-wan» \(id 1\): estado\.$/);
  assert.deepEqual(c.readings.before, { runId: 5, observedAt: '2026-12-15T09:59:00.000Z' });
  assert.equal(res.counts['api-policies-changed'], 1);
  assert.deepEqual(eventsFromComparison({ ...res, after: { id: 2 } }), [], 'no generan avisos');
});

test('compareRuns: la misma consulta en los dos momentos no es un cambio; sin consultas, no disponible', () => {
  const snap = (r) => snapshotRun({ run: r, observations: [host('10.0.0.1', '02:00:00:00:00:01')] });
  const same = reading(5, '2026-12-15T09:59:00.000Z', [policy(1, 1, 'a')]);
  const res = compareRuns({ before: snap(run(1, '2026-12-15T10:00:00.000Z')), after: snap(run(2, '2026-12-15T11:00:00.000Z')), api: { before: [same], after: [same] } });
  assert.equal(res.api.devicesCompared, 1);
  assert.equal(res.changes.filter((x) => x.kind === 'api-policies-changed').length, 0);
  const none = compareRuns({ before: snap(run(1, '2026-12-15T10:00:00.000Z')), after: snap(run(2, '2026-12-15T11:00:00.000Z')) });
  assert.equal(none.api.available, false);
  assert.match(none.api.reason, /consulta por API/);
});
