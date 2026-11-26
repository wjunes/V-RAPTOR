/**
 * Levanta la aplicación real con --self-test y verifica el resultado.
 * Requiere entorno gráfico (Windows de escritorio).
 *
 * Se lanza a través de tests/helpers/electron-entry.mjs: un error de carga del proceso
 * principal se informa como verificación fallida, en lugar de abrir un diálogo bloqueante.
 * Si la app no termina a tiempo, se la cierra y la prueba falla (sin procesos colgados).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electronPath from 'electron';

const ENTRY = path.resolve(import.meta.dirname, '../helpers/electron-entry.mjs');
const LIMIT_MS = 150000;

test('autoverificación de la app Electron', { timeout: LIMIT_MS + 10000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-selftest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'result.json');

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { code, timedOut } = await new Promise((resolve, reject) => {
    const child = spawn(electronPath, [ENTRY, `--self-test=${out}`], { env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, timedOut: true });
    }, LIMIT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (c) => {
      clearTimeout(timer);
      resolve({ code: c, timedOut: false });
    });
  });

  assert.equal(timedOut, false, `la app no terminó en ${LIMIT_MS / 1000} s`);
  assert.ok(existsSync(out), 'la autoverificación no produjo resultados');
  const result = JSON.parse(readFileSync(out, 'utf8'));
  const failed = result.checks.filter((c) => !c.pass);
  assert.deepEqual(failed, [], 'verificaciones fallidas');
  assert.equal(result.passed, true);
  assert.equal(code, 0);
  assert.ok(result.checks.length >= 50);
});
