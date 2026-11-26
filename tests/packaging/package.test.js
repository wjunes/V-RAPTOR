/**
 * Prueba de empaquetado (npm run test:package). Requiere Windows. Tarda ~1–2 minutos.
 *
 * 1. Genera la app sin instalador (electron-builder --dir).
 * 2. Verifica los fuses del ejecutable y el contenido del paquete ASAR.
 * 3. Ejecuta la prueba de humo sobre la app empaquetada.
 * 4. Comprueba que ELECTRON_RUN_AS_NODE no convierte el ejecutable en un intérprete de Node.
 * 5. Verifica los metadatos del ejecutable (nombre del producto y versión).
 *
 * Las herramientas @electron/fuses y @electron/asar llegan como dependencias de electron-builder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'out', 'win-unpacked');
const EXE = path.join(OUT, 'V-RAPTOR.exe');
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const isWindows = process.platform === 'win32';

function run(exe, args, { env = {}, timeoutMs = 90000 } = {}) {
  return new Promise((resolve) => {
    const childEnv = { ...process.env, ...env };
    if (!('ELECTRON_RUN_AS_NODE' in env)) delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(exe, args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (c) => (stdout += c));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
  });
}

test('empaquetado de Windows', { skip: !isWindows, timeout: 15 * 60 * 1000 }, async (t) => {
  await t.test('genera la app con electron-builder', () => {
    const notices = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'notices.js')], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(notices.status, 0, notices.stderr);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', '--x64', '--dir'], { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60 * 1000 });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.ok(existsSync(EXE));
  });

  await t.test('fuses de seguridad aplicados', async () => {
    const { getCurrentFuseWire, FuseV1Options } = await import('@electron/fuses');
    const wire = await getCurrentFuseWire(EXE);
    const on = (o) => wire[o] === 49; // '1'
    const off = (o) => wire[o] === 48; // '0'
    assert.ok(off(FuseV1Options.RunAsNode), 'RunAsNode deshabilitado');
    assert.ok(off(FuseV1Options.EnableNodeOptionsEnvironmentVariable), 'NODE_OPTIONS ignorado');
    assert.ok(off(FuseV1Options.EnableNodeCliInspectArguments), '--inspect deshabilitado');
    assert.ok(on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation), 'validación de integridad del ASAR');
    assert.ok(on(FuseV1Options.OnlyLoadAppFromAsar), 'solo carga la app desde el ASAR');
    assert.ok(on(FuseV1Options.EnableCookieEncryption), 'cookies cifradas');
    assert.ok(off(FuseV1Options.GrantFileProtocolExtraPrivileges), 'file:// sin privilegios extra');
  });

  await t.test('contenido del paquete ASAR', () => {
    const { listPackage } = require('@electron/asar');
    const files = listPackage(path.join(OUT, 'resources', 'app.asar'), { isPack: false }).map((f) => f.replace(/\\/g, '/'));
    const has = (p) => files.includes(p);
    for (const p of ['/package.json', '/LICENSE', '/src/main/main.js', '/src/preload/preload.cjs', '/src/renderer/index.html', '/src/renderer/vendor/chart/chart.umd.min.js', '/src/renderer/vendor/chart/LICENSE.md', '/src/platform/win32/network-info.ps1', '/src/img/V-RAPTOR.png', '/src/icons/V-RAPTOR.ico', '/node_modules/ws/package.json', '/node_modules/ws/LICENSE']) {
      assert.ok(has(p), `falta ${p}`);
    }
    assert.ok(!files.some((f) => f.startsWith('/tests/')), 'no incluye las pruebas');
    assert.ok(!files.some((f) => f.startsWith('/node_modules/chart.js/')), 'chart.js solo como copia en vendor/');
    assert.ok(!files.some((f) => f.startsWith('/node_modules/electron')), 'no incluye electron ni electron-builder');
    assert.ok(!files.some((f) => f.endsWith('.map')), 'sin source maps');
  });

  await t.test('prueba de humo sobre la app empaquetada', async (tt) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-smoke-'));
    tt.after(() => rmSync(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'smoke.json');
    const { code } = await run(EXE, [`--smoke-test=${out}`]);
    assert.ok(existsSync(out), 'la prueba de humo no produjo resultados');
    const r = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(r.checks.filter((c) => !c.pass), []);
    assert.ok(r.checks.some((c) => c.name === 'herramientas de desarrollo deshabilitadas'), 'se verificó como app empaquetada');
    assert.equal(code, 0);
  });

  await t.test('ELECTRON_RUN_AS_NODE no convierte el ejecutable en Node', async (tt) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-runasnode-'));
    tt.after(() => rmSync(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'smoke.json');
    // Si el fuse estuviera activo, imprimiría NODE y saldría; deshabilitado, arranca la app (y su prueba de humo).
    const r = await run(EXE, ['-e', 'process.stdout.write("NODE-EJECUTADO")', `--smoke-test=${out}`], { env: { ELECTRON_RUN_AS_NODE: '1' } });
    assert.ok(!r.stdout.includes('NODE-EJECUTADO'), 'el ejecutable no debe ejecutar código como Node');
    assert.ok(existsSync(out), 'arrancó la aplicación');
  });

  await t.test('metadatos del ejecutable', () => {
    const ps = path.win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const info = JSON.parse(
      execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${EXE.replace(/'/g, "''")}').VersionInfo | Select-Object ProductName, ProductVersion, FileVersion, FileDescription, LegalCopyright | ConvertTo-Json`], { encoding: 'utf8' }),
    );
    assert.equal(info.ProductName, 'V-RAPTOR');
    // Windows exige 4 números en la versión numérica: en versiones preliminares (1.0.0-rc.1)
    // ProductVersion queda en 1.0.0.0 y la versión completa va en FileVersion.
    const base = PKG.version.split('-')[0];
    assert.ok(info.ProductVersion.startsWith(base), `ProductVersion ${info.ProductVersion}`);
    assert.ok([info.FileVersion, info.ProductVersion].some((v) => v.startsWith(PKG.version)), `versión completa ${PKG.version} en ${info.FileVersion} / ${info.ProductVersion}`);
    assert.match(info.LegalCopyright ?? '', /Algoritmos-uy/);
  });
});
