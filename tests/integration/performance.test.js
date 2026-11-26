/**
 * Rendimiento del historial y de los reportes con volumen (base SQLite real en disco).
 * Los umbrales son holgados (varias veces lo medido) para detectar regresiones graves,
 * no para comparar máquinas. Los tiempos medidos se imprimen como diagnóstico.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../src/persistence/db.js';
import { createHistoryRepository } from '../../src/persistence/history.js';
import { createInternetTestsRepository, toRow } from '../../src/persistence/internet-tests.js';
import { renderReportHtml, toCsv, toJson } from '../../src/reports/export.js';

const N = 20000;

function time(fn) {
  const t0 = performance.now();
  const value = fn();
  return { value, ms: Math.round((performance.now() - t0) * 10) / 10 };
}

test(`historial con ${N} pruebas: consultas y exportaciones`, { timeout: 120000 }, (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-perf-'));
  const file = path.join(dir, 'perf.db');
  const db = openDatabase(file);
  // Primero se cierra la base y después se borra la carpeta (Windows no borra archivos abiertos).
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const internet = createInternetTestsRepository(db);
  const history = createHistoryRepository(db);

  // Siembra realista: una prueba cada 30 minutos durante ~14 meses, con muestras de throughput.
  const samples = Array.from({ length: 40 }, (_, i) => ({ t: (i + 1) * 250, mbps: 180 + (i % 7) }));
  const start = Date.parse('2025-10-01T00:00:00Z');
  const seed = time(() => {
    db.exec('BEGIN');
    for (let i = 0; i < N; i++) {
      const startedAt = new Date(start + i * 30 * 60 * 1000).toISOString();
      internet.save(
        toRow({
          result: { provider: 'mlab-ndt7', status: i % 50 === 0 ? 'partial' : 'completed', startedAt, durationMs: 25000, server: { machine: 'mlab1-eze01.mlab-oti.measurement-lab.org', site: 'eze01', city: 'Buenos Aires', country: 'AR' }, latency: { medianMs: 15 + (i % 5), jitterMs: 2, count: 10, samples: [15, 16, 14, 15, 17, 15, 16, 15, 14, 15] }, download: { mbps: 190 + (i % 20), minRttMs: 11, retransPct: 3, samples }, upload: { mbps: 30 + (i % 10), samples }, errors: {}, warnings: [] },
          iface: { name: 'Wi-Fi', type: 'wifi' },
        }),
      );
    }
    db.exec('COMMIT');
  });

  const month = { from: '2026-06-01T03:00:00.000Z', to: '2026-07-01T03:00:00.000Z' };
  const page = time(() => history.list('internet', { ...month, limit: 50, offset: 0 }));
  const lastPage = time(() => history.list('internet', { limit: 50, offset: N - 50 }));
  const byStatus = time(() => history.list('internet', { status: 'partial', limit: 50, offset: 0 }));
  const chart = time(() => history.list('internet', { limit: 500, offset: 0 }));
  const all = time(() => history.all('internet', {}));
  const tenK = all.value.slice(0, 10000);
  const csv = time(() => toCsv('internet', tenK, { variant: 'csv-es', timeZone: 'America/Montevideo' }));
  const json = time(() => toJson('internet', tenK, { appVersion: '0.1.0', exportedAt: new Date().toISOString(), timeZone: 'America/Montevideo' }));
  const html = time(() => renderReportHtml('internet', tenK.slice(0, 2000), { appVersion: '0.1.0', exportedAt: new Date().toISOString(), timeZone: 'America/Montevideo' }));
  const sizeMb = Math.round((statSync(file).size / 1024 / 1024) * 10) / 10;

  t.diagnostic(`siembra ${N}: ${seed.ms} ms · base ${sizeMb} MB`);
  t.diagnostic(`listado de un mes: ${page.ms} ms (${page.value.total} pruebas) · última página: ${lastPage.ms} ms · por estado: ${byStatus.ms} ms · 500 para el gráfico: ${chart.ms} ms`);
  t.diagnostic(`lectura de ${N}: ${all.ms} ms · CSV 10 000: ${csv.ms} ms (${Math.round(csv.value.length / 1024)} KiB) · JSON 10 000: ${json.ms} ms (${Math.round(json.value.length / 1024 / 1024)} MiB) · HTML 2000: ${html.ms} ms`);

  assert.equal(page.value.total, 1440, 'un mes = 30 días × 48 pruebas');
  assert.equal(page.value.items.length, 50);
  assert.equal(byStatus.value.total, N / 50);
  assert.ok(page.ms < 200, `listado de un mes: ${page.ms} ms`);
  assert.ok(lastPage.ms < 300, `última página: ${lastPage.ms} ms`);
  assert.ok(chart.ms < 500, `500 para el gráfico: ${chart.ms} ms`);
  assert.ok(csv.ms < 3000, `CSV 10 000: ${csv.ms} ms`);
  assert.ok(json.ms < 5000, `JSON 10 000: ${json.ms} ms`);
  assert.ok(html.ms < 3000, `HTML 2000: ${html.ms} ms`);
});
