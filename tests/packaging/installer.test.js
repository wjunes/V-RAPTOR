/**
 * Prueba del instalador (npm run dist && npm run test:installer). Requiere Windows.
 *
 * Instala en modo silencioso, como usuario sin privilegios, en una carpeta temporal;
 * verifica archivos, accesos directos y registro de desinstalación; ejecuta la prueba de
 * humo sobre la app instalada; desinstala y verifica que no quede nada instalado.
 * Durante la prueba aparecen brevemente los accesos directos de V-RAPTOR (escritorio y
 * menú Inicio); la desinstalación los quita.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const SETUP = path.join(ROOT, 'out', `V-RAPTOR-Setup-${PKG.version}.exe`);
const isWindows = process.platform === 'win32';
const PS = isWindows ? path.win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '';

const ps = (cmd) => execFileSync(PS, ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' }).trim();

function uninstallEntry() {
  const out = ps(
    "Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'V-RAPTOR*' } | Select-Object DisplayName, DisplayVersion, Publisher, InstallLocation | ConvertTo-Json",
  );
  return out ? JSON.parse(out) : null;
}

const shortcuts = () => ({
  desktop: path.join(ps("[Environment]::GetFolderPath('Desktop')"), 'V-RAPTOR.lnk'),
  startMenu: path.join(ps("[Environment]::GetFolderPath('Programs')"), 'V-RAPTOR.lnk'),
});

function run(exe, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(exe, args, { env, stdio: 'ignore', windowsVerbatimArguments: true });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${path.basename(exe)} no terminó en ${timeoutMs / 1000} s`));
    }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function waitFor(fn, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(500);
  }
  return fn();
}

test('instalador de Windows', { skip: !isWindows || !existsSync(SETUP), timeout: 10 * 60 * 1000 }, async (t) => {
  assert.equal(uninstallEntry(), null, 'V-RAPTOR no debe estar instalado antes de la prueba');
  const base = mkdtempSync(path.join(tmpdir(), 'vraptor-install-'));
  const dir = path.join(base, 'V-RAPTOR');
  const exe = path.join(dir, 'V-RAPTOR.exe');
  const uninstaller = path.join(dir, 'Uninstall V-RAPTOR.exe');
  t.after(async () => {
    if (existsSync(uninstaller)) await run(uninstaller, ['/S']).catch(() => {});
    rmSync(base, { recursive: true, force: true });
  });

  await t.test('instala sin privilegios en modo silencioso', async () => {
    // /D debe ir al final y sin comillas (convención de NSIS).
    const code = await run(SETUP, ['/S', `/D=${dir}`]);
    assert.equal(code, 0);
    assert.ok(await waitFor(() => existsSync(exe) && existsSync(uninstaller)), 'ejecutable y desinstalador');
  });

  await t.test('archivos, licencias y metadatos', () => {
    for (const f of ['V-RAPTOR.exe', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html', path.join('resources', 'app.asar')]) {
      assert.ok(existsSync(path.join(dir, f)), `falta ${f}`);
    }
    const notices = readFileSync(path.join(dir, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    for (const name of ['Electron', 'ws', 'Chart.js', 'M-Lab', 'iperf3']) assert.ok(notices.includes(name), name);
    assert.match(readFileSync(path.join(dir, 'LICENSE.txt'), 'utf8'), /MIT License/);
  });

  await t.test('accesos directos y registro de desinstalación', () => {
    const s = shortcuts();
    assert.ok(existsSync(s.startMenu), 'acceso en el menú Inicio');
    assert.ok(existsSync(s.desktop), 'acceso en el escritorio');
    const entry = uninstallEntry();
    assert.ok(entry, 'registro de desinstalación en HKCU (sin privilegios)');
    assert.equal(entry.DisplayVersion, PKG.version);
    assert.equal(entry.Publisher, PKG.author);
  });

  await t.test('la app instalada pasa la prueba de humo', async (tt) => {
    const work = mkdtempSync(path.join(tmpdir(), 'vraptor-installed-smoke-'));
    tt.after(() => rmSync(work, { recursive: true, force: true }));
    const out = path.join(work, 'smoke.json');
    const code = await run(exe, [`--smoke-test=${out}`]);
    const r = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(r.checks.filter((c) => !c.pass), []);
    assert.equal(code, 0);
  });

  await t.test('desinstala sin dejar archivos, accesos ni registro', async () => {
    const code = await run(uninstaller, ['/S']);
    assert.equal(code, 0);
    // El desinstalador de NSIS se copia a una carpeta temporal y termina en segundo plano.
    assert.ok(await waitFor(() => !existsSync(exe)), 'ejecutable eliminado');
    const s = shortcuts();
    assert.ok(await waitFor(() => !existsSync(s.startMenu) && !existsSync(s.desktop)), 'accesos directos eliminados');
    assert.ok(await waitFor(() => uninstallEntry() === null), 'registro de desinstalación eliminado');
  });
});
