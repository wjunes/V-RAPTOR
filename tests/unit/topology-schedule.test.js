/**
 * Relevamientos programados (fase 13, bloque 13.4): vigencia e intervalo, próxima corrida, qué
 * hacer en cada momento (postergar, omitir, vencer), verificación de red, programador con dobles
 * (notificación genérica, desactivable) y esquemas IPC.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkNetwork, decideSchedule, nextRunAt, referenceGatewayMac, validateScheduleTiming } from '../../src/services/topology/schedule.js';
import { analyzeScope } from '../../src/services/topology/scope.js';
import { createMonitorScheduler } from '../../src/main/monitor-scheduler.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';
import { SCHEDULE_LIMITS } from '../../src/core/topology-model.js';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(NOW.getTime() + ms).toISOString();

test('vigencia e intervalo: 1 hora a 7 días, vigencia futura de hasta 90 días', () => {
  assert.equal(validateScheduleTiming({ intervalMinutes: 60, validUntil: iso(DAY) }, NOW).ok, true);
  assert.equal(validateScheduleTiming({ intervalMinutes: SCHEDULE_LIMITS.maxIntervalMinutes, validUntil: iso(90 * DAY) }, NOW).ok, true);
  const bad = (o) => validateScheduleTiming(o, NOW).errors[0];
  assert.match(bad({ intervalMinutes: 59, validUntil: iso(DAY) }), /1 hora/);
  assert.match(bad({ intervalMinutes: 60.5, validUntil: iso(DAY) }), /1 hora/);
  assert.match(bad({ intervalMinutes: 10081, validUntil: iso(DAY) }), /7 días/);
  assert.match(bad({ intervalMinutes: 60, validUntil: iso(-1) }), /futura/);
  assert.match(bad({ intervalMinutes: 60, validUntil: iso(90 * DAY + 1) }), /90 días/);
  assert.match(bad({ intervalMinutes: 60, validUntil: 'mañana' }), /hasta cuándo/);
  assert.match(bad({ intervalMinutes: 1440, validUntil: iso(2 * HOUR) }), /ninguna corrida/);
});

test('próxima corrida: desde ahora más el intervalo, o ninguna si no entra en la vigencia', () => {
  assert.equal(nextRunAt(NOW, 60, iso(DAY)), iso(HOUR));
  assert.equal(nextRunAt(NOW, 60, iso(HOUR)), iso(HOUR), 'justo en el límite todavía entra');
  assert.equal(nextRunAt(NOW, 120, iso(HOUR)), null);
});

test('qué hacer: esperar, vencer, postergar con otra prueba, omitir con batería, correr', () => {
  const s = { status: 'active', validUntil: iso(DAY), nextRunAt: iso(-1) };
  assert.equal(decideSchedule({ ...s, status: 'paused' }, { now: NOW }).action, 'wait');
  assert.equal(decideSchedule({ ...s, nextRunAt: iso(1000) }, { now: NOW }).action, 'wait');
  assert.equal(decideSchedule({ ...s, nextRunAt: null }, { now: NOW }).action, 'wait');
  assert.equal(decideSchedule({ ...s, validUntil: iso(0) }, { now: NOW, busy: true }).action, 'expire', 'vencida aunque haya otra prueba');
  assert.equal(decideSchedule(s, { now: NOW, busy: true, onBattery: true }).action, 'postpone', 'con otra prueba se posterga, no se omite');
  const skip = decideSchedule(s, { now: NOW, onBattery: true });
  assert.deepEqual([skip.action, /batería/.test(skip.reason)], ['skip', true]);
  assert.equal(decideSchedule(s, { now: NOW }).action, 'run');
});

const SNAPSHOT = {
  adapters: [
    { name: 'Wi-Fi', type: 'wifi', status: 'up', ipv4: [{ address: '192.168.0.6', prefixLength: 24 }], gateways: { ipv4: ['192.168.0.1'] } },
    { name: 'Ethernet', type: 'ethernet', status: 'down', ipv4: [], gateways: { ipv4: [] } },
  ],
};
const GW = '00:00:5E:00:53:03';

test('verificación de red: subred del alcance y MAC del gateway del relevamiento de referencia', () => {
  const analysis = analyzeScope(['192.168.0.0/24'], { snapshot: SNAPSHOT });
  const neighbors = [{ ip: '192.168.0.1', mac: '00-00-5e-00-53-03' }, { ip: '192.168.0.20', mac: '00:00:5E:00:53:99' }];
  assert.deepEqual(checkNetwork({ analysis, snapshot: SNAPSHOT, neighbors, expectedGatewayMac: GW }), { ok: true, reason: null, gateways: [GW] });

  const other = checkNetwork({ analysis, snapshot: SNAPSHOT, neighbors: [{ ip: '192.168.0.1', mac: '00:00:5E:00:53:AA' }], expectedGatewayMac: GW });
  assert.equal(other.ok, false);
  assert.match(other.reason, /otra red/);
  assert.match(checkNetwork({ analysis, snapshot: SNAPSHOT, neighbors: [], expectedGatewayMac: GW }).reason, /no tiene la MAC del gateway/);
  assert.match(checkNetwork({ analysis, snapshot: SNAPSHOT, neighbors, expectedGatewayMac: null }).reason, /no tiene la MAC/);

  // Este equipo en otra subred (por ejemplo, la notebook en la red de otro cliente): el alcance queda fuera.
  const elsewhere = analyzeScope(['10.20.0.0/24'], { snapshot: SNAPSHOT });
  assert.match(checkNetwork({ analysis: elsewhere, snapshot: SNAPSHOT, neighbors, expectedGatewayMac: GW }).reason, /no está conectado/);

  // Interfaz sin gateway.
  const noGw = { adapters: [{ ...SNAPSHOT.adapters[0], gateways: { ipv4: [] } }] };
  assert.match(checkNetwork({ analysis: analyzeScope(['192.168.0.0/24'], { snapshot: noGw }), snapshot: noGw, neighbors, expectedGatewayMac: GW }).reason, /no tiene gateway/);

  // 127.0.0.1 (solo en las pruebas): sin interfaz ni gateway que comparar.
  const loop = analyzeScope(['127.0.0.1'], { snapshot: SNAPSHOT, allowLoopback: true });
  assert.equal(checkNetwork({ analysis: loop, snapshot: SNAPSHOT, neighbors: [], expectedGatewayMac: null }).ok, true);
  assert.equal(checkNetwork({ analysis: loop, snapshot: SNAPSHOT, neighbors: [], expectedGatewayMac: GW }).ok, false);
});

test('MAC del gateway de referencia: la del gateway observado en el relevamiento', () => {
  assert.equal(referenceGatewayMac({ hosts: [{ ip: '192.168.0.6', mac: 'AA', gateway: false }, { ip: '192.168.0.1', mac: GW, gateway: true }] }), GW);
  assert.equal(referenceGatewayMac({ hosts: [{ ip: '192.168.0.1', mac: null, gateway: true }] }), null);
});

test('programador: notificación genérica sin datos de la red, desactivable; batería y otra prueba', async () => {
  const calls = [];
  const notes = [];
  let enabled = true;
  const outcomes = [
    { scheduleId: 1, network: 'Oficina', action: 'ran', status: 'completed', monitor: { created: 3 } },
    { scheduleId: 2, network: 'Depósito', action: 'ran', status: 'completed', monitor: { created: 0 } },
    { scheduleId: 3, network: 'Sucursal', action: 'expired' },
    { scheduleId: 4, network: 'Otra', action: 'skipped', reason: 'El gateway tiene otra MAC' },
  ];
  const scheduler = createMonitorScheduler({
    topology: { runSchedules: async (o) => (calls.push(o), outcomes) },
    jobs: { activeCount: 1 },
    isOnBattery: () => true,
    notify: (n) => notes.push(n),
    notificationsEnabled: () => enabled,
  });
  await scheduler.tick();
  assert.deepEqual(calls, [{ busy: true, onBattery: true }]);
  assert.deepEqual(
    notes.map((n) => n.body),
    ['V-RAPTOR detectó 3 cambio(s) en la red Oficina', 'Venció la programación de relevamientos de la red Sucursal'],
  );
  assert.ok(!notes.some((n) => /\d+\.\d+\.\d+\.\d+|[0-9A-F]{2}:[0-9A-F]{2}/i.test(n.body)), 'sin IP ni MAC');
  enabled = false;
  await scheduler.tick();
  assert.equal(notes.length, 2, 'desactivadas: no se notifica');

  // Un error en la notificación o en la batería no detiene el programador; dos tick a la vez no se superponen.
  let n = 0;
  const slow = createMonitorScheduler({
    topology: { runSchedules: async () => (n++, await new Promise((r) => setTimeout(r, 20)), outcomes) },
    jobs: { activeCount: 0 },
    isOnBattery: () => {
      throw new Error('sin batería que leer');
    },
    notify: () => {
      throw new Error('sin notificaciones');
    },
  });
  await Promise.all([slow.tick(), slow.tick()]);
  assert.equal(n, 1);
});

test('esquemas IPC de la programación (13.4)', () => {
  const auth = { by: 'Responsable de TI', note: null, confirmed: true };
  const ok = { networkId: 1, referenceRunId: 2, intervalMinutes: 60, validUntil: '2026-12-20T23:59:59.000Z', authorization: auth };
  assert.deepEqual(SCHEMAS.createSchedule(ok), ok);
  for (const bad of [{ ...ok, intervalMinutes: 30 }, { ...ok, intervalMinutes: 20000 }, { ...ok, validUntil: '2026-12-20' }, { ...ok, scope: ['10.0.0.0/8'] }, { ...ok, authorization: { by: 'x', confirmed: true } }]) {
    assert.throws(() => SCHEMAS.createSchedule(bad), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(SCHEMAS.updateSchedule({ scheduleId: 1, status: 'paused', intervalMinutes: null }), { scheduleId: 1, status: 'paused', intervalMinutes: null });
  assert.throws(() => SCHEMAS.updateSchedule({ scheduleId: 1, status: 'expired', intervalMinutes: null }), 'el vencimiento no se pide desde la interfaz');
  assert.throws(() => SCHEMAS.bySchedule({ scheduleId: 0 }));
});
