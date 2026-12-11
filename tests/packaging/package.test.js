/**
 * Prueba de empaquetado (npm run test:package). Windows o Linux. Tarda ~1–2 minutos.
 *
 * 1. Genera la app sin instalador (electron-builder --dir).
 * 2. Verifica los fuses del ejecutable y el contenido del paquete ASAR.
 * 3. Ejecuta la prueba de humo sobre la app empaquetada.
 * 4. Comprueba que ELECTRON_RUN_AS_NODE no convierte el ejecutable en un intérprete de Node.
 * 5. Windows: metadatos del ejecutable (nombre del producto y versión).
 * 6. Linux: si existe el .deb (npm run dist:linux), sus metadatos y contenido (fase 11).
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
const isWindows = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const OUT = path.join(ROOT, 'out', isWindows ? 'win-unpacked' : 'linux-unpacked');
const EXE = path.join(OUT, isWindows ? 'V-RAPTOR.exe' : 'v-raptor');
const PKG = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const DEB = path.join(ROOT, 'out', `${PKG.name}_${PKG.version}_amd64.deb`);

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

test(isWindows ? 'empaquetado de Windows' : 'empaquetado de Linux', { skip: !isWindows && !isLinux, timeout: 15 * 60 * 1000 }, async (t) => {
  await t.test('genera la app con electron-builder', () => {
    const notices = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'notices.js')], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(notices.status, 0, notices.stderr);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), isWindows ? '--win' : '--linux', '--x64', '--dir'], { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60 * 1000 });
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
    for (const p of ['/package.json', '/LICENSE', '/src/main/main.js', '/src/preload/preload.cjs', '/src/renderer/index.html', '/src/renderer/vendor/chart/chart.umd.min.js', '/src/renderer/vendor/chart/LICENSE.md', '/src/platform/win32/network-info.ps1', '/src/platform/win32/wifi-scan.ps1', '/src/services/network-info/linux.js', '/src/img/V-RAPTOR.png', '/src/img/logo.png', '/src/icons/V-RAPTOR.ico', '/node_modules/ws/package.json', '/node_modules/ws/LICENSE', '/src/services/snmp/client.js', '/node_modules/net-snmp/package.json', '/node_modules/net-snmp/index.js', '/node_modules/net-snmp/lib/mib.js', '/node_modules/asn1-ber/index.js', '/node_modules/smart-buffer/package.json']) {
      assert.ok(has(p), `falta ${p}`);
    }
    assert.ok(!files.some((f) => f.startsWith('/tests/')), 'no incluye las pruebas');
    assert.ok(!files.some((f) => f.startsWith('/node_modules/chart.js/')), 'chart.js solo como copia en vendor/');
    assert.ok(!files.some((f) => f.startsWith('/node_modules/electron')), 'no incluye electron ni electron-builder');
    assert.ok(!files.some((f) => f.endsWith('.map')), 'sin source maps');
    assert.ok(!files.some((f) => /^\/node_modules\/net-snmp\/(example|ref)\//.test(f)), 'net-snmp sin ejemplos ni RFC de referencia');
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

  await t.test('metadatos del ejecutable', { skip: !isWindows }, () => {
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

test('paquete .deb', { skip: !isLinux || !existsSync(DEB), timeout: 5 * 60 * 1000 }, async (t) => {
  const field = (name) => execFileSync('dpkg-deb', ['-f', DEB, name], { encoding: 'utf8' }).trim();
  const list = execFileSync('dpkg-deb', ['-c', DEB], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .trim()
    .split('\n')
    .map((l) => ({ mode: l.split(/\s+/)[0], owner: l.split(/\s+/)[1], file: l.slice(l.indexOf('./') + 1) }));
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-deb-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('dpkg-deb', ['-x', DEB, dir]);
  execFileSync('dpkg-deb', ['-e', DEB, path.join(dir, 'DEBIAN')]);

  await t.test('metadatos', () => {
    assert.equal(field('Package'), 'v-raptor');
    assert.equal(field('Version'), PKG.version);
    assert.equal(field('Architecture'), 'amd64');
    assert.equal(field('Section'), 'net');
    assert.match(field('Maintainer'), /Algoritmos-uy/);
    const depends = field('Depends').split(/,\s*/);
    for (const d of ['iproute2', 'iputils-ping', 'traceroute', 'libnss3', 'libgtk-3-0']) assert.ok(depends.includes(d), `Depends incluye ${d}`);
    assert.ok(!depends.some((d) => /iperf3|network-manager/.test(d)), 'iperf3 y network-manager no son obligatorios');
    assert.equal(field('Recommends'), '', 'sin Recommends: no instala network-manager por su cuenta');
    assert.deepEqual(field('Suggests').split(/,\s*/).sort(), ['iperf3', 'network-manager']);
  });

  await t.test('contenido: app, licencias, ícono y entrada de menú', () => {
    const files = new Set(list.map((e) => e.file));
    for (const f of ['/opt/V-RAPTOR/v-raptor', '/opt/V-RAPTOR/chrome-sandbox', '/opt/V-RAPTOR/resources/app.asar', '/opt/V-RAPTOR/resources/apparmor-profile', '/opt/V-RAPTOR/LICENSE.txt', '/opt/V-RAPTOR/THIRD-PARTY-NOTICES.txt', '/opt/V-RAPTOR/LICENSES.chromium.html', '/usr/share/applications/v-raptor.desktop', '/usr/share/icons/hicolor/512x512/apps/v-raptor.png']) {
      assert.ok(files.has(f), `falta ${f}`);
    }
    assert.ok(list.every((e) => e.owner === 'root/root' || e.owner === '0/0'), 'todo pertenece a root');
    // El grupo es root (uid/gid 0): lo que importa es que nadie más pueda escribir.
    assert.deepEqual(list.filter((e) => e.mode[8] === 'w').map((e) => e.file), [], 'ningún archivo escribible por cualquier usuario');
    assert.ok(list.every((e) => !/^-..s|^-.....s/.test(e.mode)), 'ningún archivo llega con setuid/setgid desde el paquete');
    const desktop = readFileSync(path.join(dir, 'usr/share/applications/v-raptor.desktop'), 'utf8');
    assert.match(desktop, /^Exec=\/opt\/V-RAPTOR\/v-raptor /m);
    assert.match(desktop, /^Categories=Network;$/m);
    assert.match(desktop, /^Icon=v-raptor$/m);
    assert.match(desktop, /^StartupWMClass=v-raptor$/m, 'la ventana se asocia con la entrada de menú');
  });

  await t.test('sandbox: chrome-sandbox y perfil de AppArmor sin desactivar el aislamiento', () => {
    const postinst = readFileSync(path.join(dir, 'DEBIAN', 'postinst'), 'utf8');
    // Con espacios de nombres de usuario: 0755 (sandbox por namespaces). Sin ellos: SUID 4755 (sandbox setuid).
    assert.match(postinst, /chmod 4755 '\/opt\/V-RAPTOR\/chrome-sandbox'/);
    assert.match(postinst, /chmod 0755 '\/opt\/V-RAPTOR\/chrome-sandbox'/);
    assert.ok(!/no-sandbox/.test(postinst), 'el instalador no desactiva el sandbox');
    const profile = readFileSync(path.join(dir, 'opt/V-RAPTOR/resources/apparmor-profile'), 'utf8');
    assert.match(profile, /profile "v-raptor" "\/opt\/V-RAPTOR\/v-raptor"/);
    const rules = profile.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    // Única regla: permitir espacios de nombres de usuario (los que usa el sandbox de Chromium en Ubuntu 24.04).
    assert.deepEqual(rules.filter((l) => !/^(abi|include|profile|\}|include if exists)/.test(l)), ['userns,']);
  });

  await t.test('el ejecutable del paquete tiene los fuses de seguridad', async () => {
    const { getCurrentFuseWire, FuseV1Options } = await import('@electron/fuses');
    const wire = await getCurrentFuseWire(path.join(dir, 'opt/V-RAPTOR/v-raptor'));
    assert.equal(wire[FuseV1Options.RunAsNode], 48, 'RunAsNode deshabilitado');
    assert.equal(wire[FuseV1Options.OnlyLoadAppFromAsar], 49, 'solo carga la app desde el ASAR');
    assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], 49, 'validación de integridad del ASAR');
  });
});
