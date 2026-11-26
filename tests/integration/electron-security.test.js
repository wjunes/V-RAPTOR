/**
 * Levanta la aplicación real con --self-test y verifica el resultado.
 * Requiere entorno gráfico (Windows de escritorio).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electronPath from 'electron';

const ROOT = path.resolve(import.meta.dirname, '../..');

test('autoverificación de seguridad de la app Electron', { timeout: 60000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-selftest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'result.json');

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(electronPath, [ROOT, `--self-test=${out}`], { env, stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', resolve);
  });

  const result = JSON.parse(readFileSync(out, 'utf8'));
  const failed = result.checks.filter((c) => !c.pass);
  assert.deepEqual(failed, [], 'verificaciones fallidas');
  assert.equal(result.passed, true);
  assert.equal(code, 0);
  assert.ok(result.checks.length >= 18);
});
