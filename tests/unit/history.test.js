import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../src/persistence/db.js';
import { createHistoryRepository } from '../../src/persistence/history.js';
import { createInternetTestsRepository, toRow } from '../../src/persistence/internet-tests.js';
import { createDiagnosticsRepository, toDiagnosticRow } from '../../src/persistence/diagnostics.js';
import { createHistoryService } from '../../src/main/history.js';
import { VALIDATORS } from '../../src/main/ipc/handlers/history.js';
import { arrayOf, integer } from '../../src/core/validation.js';

function seed() {
  const db = openDatabase(':memory:');
  const internet = createInternetTestsRepository(db);
  const diag = createDiagnosticsRepository(db);
  const mk = (day, mbps, status = 'completed') =>
    internet.save(
      toRow({
        result: status === 'completed' ? { provider: 'mlab-ndt7', status, startedAt: `2026-11-${day}T15:00:00.000Z`, durationMs: 25000, server: { machine: 'mlab1-eze01.mlab-oti.measurement-lab.org', site: 'eze01', city: 'Buenos Aires', country: 'AR' }, latency: { medianMs: 15, jitterMs: 2, count: 10 }, download: { mbps, minRttMs: 11, retransPct: 1 }, upload: { mbps: mbps / 10 }, errors: {}, warnings: [] } : null,
        error: status === 'completed' ? null : { code: 'E_CANCELLED', message: 'La operación fue cancelada.' },
        status,
        startedAt: `2026-11-${day}T15:00:00.000Z`,
        provider: 'mlab-ndt7',
      }),
    );
  const a = mk('20', 100);
  const b = mk('24', 200);
  const c = mk('26', 300);
  const d = mk('26', 0, 'cancelled');
  diag.save(toDiagnosticRow({ tool: 'ping', target: '=cmd|calc', status: 'completed', startedAt: '2026-11-26T10:00:00.000Z', durationMs: 3000, outcome: 'ok', summary: 'ok', details: { result: { notes: ['nota'] } } }));
  return { db, repo: createHistoryRepository(db), ids: { a: a.id, b: b.id, c: c.id, d: d.id } };
}

test('list: orden, paginación, filtros por fecha (to exclusivo) y estado', () => {
  const { repo, ids } = seed();
  const all = repo.list('internet', { limit: 2, offset: 0 });
  assert.equal(all.total, 4);
  assert.equal(all.items.length, 2);
  assert.ok(all.items[0].startedAt >= all.items[1].startedAt, 'más reciente primero');
  const range = repo.list('internet', { from: '2026-11-21T00:00:00.000Z', to: '2026-11-26T00:00:00.000Z' });
  assert.deepEqual(range.items.map((r) => r.id), [ids.b]);
  const cancelled = repo.list('internet', { status: 'cancelled' });
  assert.deepEqual(cancelled.items.map((r) => r.id), [ids.d]);
  assert.equal(repo.list('diag', {}).total, 1);
});

test('getMany respeta el orden pedido; all ordena del más antiguo al más reciente', () => {
  const { repo, ids } = seed();
  assert.deepEqual(repo.getMany('internet', [ids.c, ids.a, 999]).map((r) => r.id), [ids.c, ids.a]);
  assert.deepEqual(repo.all('internet', { status: 'completed' }).map((r) => r.downloadMbps), [100, 200, 300]);
});

test('deleteMany elimina solo los ids indicados del tipo indicado', () => {
  const { repo, ids } = seed();
  assert.equal(repo.deleteMany('internet', [ids.a, ids.b, 12345]), 2);
  assert.equal(repo.list('internet', {}).total, 2);
  assert.equal(repo.list('diag', {}).total, 1);
});

test('tipo desconocido: error, nunca SQL arbitrario', () => {
  const { repo } = seed();
  assert.throws(() => repo.list('internet_tests; DROP TABLE x', {}), TypeError);
});

test('exportación: guarda en la ruta elegida, informa cantidad y respeta la cancelación del diálogo', async (t) => {
  const { repo, ids } = seed();
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-export-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let choose = async ({ defaultName }) => path.join(dir, defaultName);
  const svc = createHistoryService({
    repo,
    appVersion: '0.1.0',
    chooseSavePath: (o) => choose(o),
    renderPdf: async (html) => Buffer.from(`%PDF-falso ${html.length}`),
    now: () => new Date('2026-11-26T20:00:00Z'),
    timeZone: 'America/Montevideo',
  });

  const csv = await svc.export({ kind: 'internet', format: 'csv-es', filter: { status: 'completed' } });
  assert.deepEqual(csv, { saved: true, fileName: 'v-raptor-internet-2026-11-26.csv', count: 3 });
  const text = readFileSync(path.join(dir, csv.fileName), 'utf8');
  assert.ok(text.startsWith('﻿Fecha;Estado;'));
  assert.match(text, /20\/11\/2026 12:00:00;Completa;mlab1-eze01/, 'hora local de Montevideo y separador ;');
  assert.match(text, /;100;10;15;2;11;1;No medida;/);

  const json = await svc.export({ kind: 'internet', format: 'json', ids: [ids.c, ids.d] });
  const parsed = JSON.parse(readFileSync(path.join(dir, json.fileName), 'utf8'));
  assert.equal(parsed.count, 2);
  assert.equal(parsed.generator.name, 'V-RAPTOR');
  assert.ok(parsed.limitations.length >= 4);
  assert.equal(parsed.records[0].id, ids.c);
  assert.deepEqual(parsed.filter, { ids: [ids.c, ids.d] });

  const pdf = await svc.export({ kind: 'diag', format: 'pdf', filter: {} });
  assert.match(readFileSync(path.join(dir, pdf.fileName), 'latin1'), /^%PDF-falso/);

  choose = async () => null;
  assert.deepEqual(await svc.export({ kind: 'internet', format: 'csv', filter: {} }), { saved: false });
});

test('validadores IPC del historial', () => {
  const ok = VALIDATORS.list({ kind: 'internet', filter: { from: '2026-11-01T03:00:00.000Z', to: null, status: 'completed' }, limit: 50, offset: 0 });
  assert.equal(ok.filter.status, 'completed');
  const bad = (fn) => assert.throws(fn, (e) => e.code === 'E_INVALID_ARG');
  bad(() => VALIDATORS.list({ kind: 'usuarios', filter: {}, limit: 50, offset: 0 }));
  bad(() => VALIDATORS.list({ kind: 'internet', filter: { from: "2026-11-01' OR 1=1" }, limit: 50, offset: 0 }));
  bad(() => VALIDATORS.list({ kind: 'internet', filter: {}, limit: 5000, offset: 0 }));
  bad(() => VALIDATORS.delete({ kind: 'lan', ids: [] }));
  bad(() => VALIDATORS.delete({ kind: 'lan', ids: [1, 1] }));
  bad(() => VALIDATORS.delete({ kind: 'lan', ids: ['1'] }));
  bad(() => VALIDATORS.get({ kind: 'lan', ids: [1, 2, 3, 4, 5, 6] }));
  bad(() => VALIDATORS.export({ kind: 'lan', format: 'xlsx', ids: null, filter: null }));
  assert.deepEqual(VALIDATORS.export({ kind: 'diag', format: 'pdf', ids: [3], filter: null }), { kind: 'diag', format: 'pdf', ids: [3], filter: null });
});

test('arrayOf', () => {
  const v = arrayOf(integer({ min: 1, max: 10 }), { minLength: 1, maxLength: 3 });
  assert.deepEqual(v([1, 2]), [1, 2]);
  for (const bad of [[], [1, 2, 3, 4], [0], [1, 1], 'x', null]) assert.throws(() => v(bad), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(bad));
});
