/**
 * Verificación de sintaxis de todo el código (node --check).
 * Un error de sintaxis en el proceso principal hace que Electron muestre un diálogo
 * bloqueante en lugar de fallar; esta prueba lo detecta antes, en segundos.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');

function collect(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'vendor' && entry.name !== 'node_modules') collect(full, out);
    } else if (/\.(c|m)?js$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('todos los archivos JavaScript tienen sintaxis válida', () => {
  const files = [...collect(path.join(ROOT, 'src')), ...collect(path.join(ROOT, 'scripts')), ...collect(path.join(ROOT, 'tests'))];
  assert.ok(files.length > 30);
  const errors = [];
  for (const file of files) {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (r.status !== 0) errors.push(`${path.relative(ROOT, file)}: ${r.stderr.split('\n').slice(0, 4).join(' | ')}`);
  }
  assert.deepEqual(errors, []);
});
