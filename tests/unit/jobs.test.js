import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { JobManager } from '../../src/main/jobs.js';

test('completa un job y emite progreso y fin', async () => {
  const jm = new JobManager();
  const events = [];
  jm.on('progress', (e) => events.push(['progress', e.data]));
  jm.on('end', (e) => events.push(['end', e.status]));
  const { done } = jm.start('demo', async ({ progress }) => {
    progress(50);
    return 'ok';
  }, { timeoutMs: 1000 });
  assert.equal(await done, 'ok');
  assert.deepEqual(events, [['progress', 50], ['end', 'completed']]);
  assert.equal(jm.activeCount, 0);
});

test('rechaza con E_BUSY al superar la concurrencia', async () => {
  const jm = new JobManager({ maxConcurrent: 1 });
  const { id, done } = jm.start('a', ({ signal }) => sleep(5000, null, { signal }), { timeoutMs: 10000 });
  assert.throws(() => jm.start('b', async () => {}, { timeoutMs: 1000 }), (e) => e.code === 'E_BUSY');
  jm.cancel(id);
  await assert.rejects(done, (e) => e.code === 'E_CANCELLED');
  assert.equal(jm.activeCount, 0);
});

test('cancel aborta la señal y resuelve aunque la tarea la ignore', async () => {
  const jm = new JobManager();
  let sawAbort = false;
  const ends = [];
  jm.on('end', (e) => ends.push(e.status));
  const { id, done } = jm.start('ignora', ({ signal }) => {
    signal.addEventListener('abort', () => (sawAbort = true));
    return new Promise(() => {}); // nunca termina por sí sola
  }, { timeoutMs: 10000 });
  assert.equal(jm.cancel(id), true);
  await assert.rejects(done, (e) => e.code === 'E_CANCELLED');
  assert.equal(sawAbort, true);
  assert.deepEqual(ends, ['cancelled']);
  assert.equal(jm.cancel(id), false);
});

test('timeout aborta con E_TIMEOUT', async () => {
  const jm = new JobManager();
  const ends = [];
  jm.on('end', (e) => ends.push(e));
  const { done } = jm.start('lento', () => new Promise(() => {}), { timeoutMs: 50 });
  await assert.rejects(done, (e) => e.code === 'E_TIMEOUT');
  assert.equal(ends[0].status, 'timeout');
  assert.equal(ends[0].error.code, 'E_TIMEOUT');
});

test('errores de la tarea terminan como failed sin exponer detalles internos', async () => {
  const jm = new JobManager();
  const ends = [];
  jm.on('end', (e) => ends.push(e));
  const { done } = jm.start('falla', async () => {
    throw new Error('detalle interno');
  }, { timeoutMs: 1000 });
  await assert.rejects(done, /detalle interno/);
  assert.equal(ends[0].status, 'failed');
  assert.equal(ends[0].error.code, 'E_INTERNAL');
});

test('no emite progreso después de cancelar', async () => {
  const jm = new JobManager();
  const progress = [];
  jm.on('progress', (e) => progress.push(e.data));
  let report;
  const { id, done } = jm.start('p', (ctx) => {
    report = ctx.progress;
    return new Promise(() => {});
  }, { timeoutMs: 10000 });
  await sleep(0);
  report(1);
  jm.cancel(id);
  report(2);
  await assert.rejects(done);
  assert.deepEqual(progress, [1]);
});

test('cancelAll cancela todos los jobs activos', async () => {
  const jm = new JobManager({ maxConcurrent: 3 });
  const jobs = [1, 2, 3].map(() => jm.start('x', () => new Promise(() => {}), { timeoutMs: 10000 }));
  jm.cancelAll();
  for (const j of jobs) await assert.rejects(j.done, (e) => e.code === 'E_CANCELLED');
  assert.equal(jm.activeCount, 0);
});

test('exige timeout', () => {
  assert.throws(() => new JobManager().start('x', async () => {}, {}), TypeError);
});
