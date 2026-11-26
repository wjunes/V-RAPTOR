import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogger, describeError } from '../../src/main/logger.js';

test('escribe una línea por evento con fecha, nivel y ámbito', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = createLogger({ dir: path.join(dir, 'logs'), now: () => new Date('2026-11-26T20:00:00Z') });
  log.info('app', 'inicio');
  log.error('ipc:history:list', 'error interno', Object.assign(new Error('falló'), { code: 'E_X' }));
  const lines = readFileSync(log.file, 'utf8').trim().split('\n');
  assert.equal(lines[0], '2026-11-26T20:00:00.000Z INFO [app] inicio');
  assert.match(lines[1], /^2026-11-26T20:00:00\.000Z ERROR \[ipc:history:list\] error interno — Error E_X: Error: falló \| /);
});

test('rota al superar el tamaño máximo y conserva un archivo anterior', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = createLogger({ dir, maxBytes: 200 });
  for (let i = 0; i < 20; i++) log.info('x', `evento ${i} ${'·'.repeat(20)}`);
  assert.ok(existsSync(path.join(dir, 'v-raptor.1.log')));
  assert.ok(readFileSync(log.file, 'utf8').length < 400);
});

test('si no puede escribir, no lanza', () => {
  const log = createLogger({ dir: 'Z:\\no\\existe\\\0' });
  assert.doesNotThrow(() => log.error('x', 'y', new Error('z')));
});

test('describeError recorta y tolera valores no Error', () => {
  assert.equal(describeError(null), '');
  assert.equal(describeError('texto'), 'texto');
  assert.ok(describeError(new Error('x'.repeat(5000))).length <= 2000);
});
