import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveAppUrl, isTrustedOrigin, CONTENT_SECURITY_POLICY } from '../../src/main/app-protocol.js';

const ROOT = path.resolve(import.meta.dirname, '../../src/renderer');

test('resuelve archivos dentro de la raíz del renderer', () => {
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/').filePath, path.join(ROOT, 'index.html'));
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/js/app.js').filePath, path.join(ROOT, 'js', 'app.js'));
  assert.match(resolveAppUrl(ROOT, 'app://vraptor/styles/base.css').mime, /^text\/css/);
});

test('ninguna URL puede resolver fuera de la raíz (path traversal)', () => {
  for (const url of [
    'app://vraptor/../main/main.js',
    'app://vraptor/../../package.json',
    'app://vraptor/%2e%2e/main/main.js',
    'app://vraptor/%2e%2e%2fmain%2fmain.js',
    'app://vraptor/..%5cmain%5cmain.js',
    'app://vraptor/%2e%2e%5c%2e%2e%5cpackage.json',
    'app://vraptor/js/..%2f..%2f..%2fpackage.json',
    'app://vraptor/C:%5cWindows%5cwin.ini',
    'app://vraptor/%5c%5cservidor%5crecurso%5cx.js',
  ]) {
    const r = resolveAppUrl(ROOT, url);
    assert.ok(r === null || r.filePath.startsWith(ROOT + path.sep), `${url} → ${r?.filePath}`);
  }
});

test('rechaza NUL y codificación inválida', () => {
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/js/%00.js'), null);
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/%E0%A4%A'), null);
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/%2e%2e%5c%2e%2e%5cpackage.json'), null);
});

test('carpetas montadas (/img/): sirve solo dentro de la carpeta montada', () => {
  const IMG = path.resolve(import.meta.dirname, '../../src/img');
  const mounts = { img: IMG };
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/img/V-RAPTOR.png', mounts).filePath, path.join(IMG, 'V-RAPTOR.png'));
  assert.match(resolveAppUrl(ROOT, 'app://vraptor/img/V-RAPTOR.png', mounts).mime, /^image\/png/);
  for (const url of [
    'app://vraptor/img/%2e%2e/main/main.js',
    'app://vraptor/img/..%5c..%5cpackage.json',
    'app://vraptor/img/%2e%2e%2f%2e%2e%2fpackage.json',
    'app://vraptor/img/x.exe',
  ]) {
    const r = resolveAppUrl(ROOT, url, mounts);
    assert.ok(r === null || r.filePath.startsWith(IMG + path.sep) || r.filePath.startsWith(ROOT + path.sep), `${url} → ${r?.filePath}`);
    assert.ok(!r || !/package\.json$|main\.js$/.test(r.filePath) || r.filePath.startsWith(ROOT + path.sep), url);
  }
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/img/V-RAPTOR.png').filePath, path.join(ROOT, 'img', 'V-RAPTOR.png'), 'sin montaje no se sale del renderer');
});

test('rechaza otros hosts, esquemas y extensiones no permitidas', () => {
  assert.equal(resolveAppUrl(ROOT, 'app://otro/index.html'), null);
  assert.equal(resolveAppUrl(ROOT, 'file:///C:/index.html'), null);
  assert.equal(resolveAppUrl(ROOT, 'app://vraptor/archivo.exe'), null);
  assert.equal(resolveAppUrl(ROOT, 'no es url'), null);
});

test('isTrustedOrigin solo acepta app://vraptor', () => {
  assert.equal(isTrustedOrigin('app://vraptor/index.html'), true);
  assert.equal(isTrustedOrigin('app://vraptor.evil/index.html'), false);
  assert.equal(isTrustedOrigin('https://vraptor/'), false);
  assert.equal(isTrustedOrigin('basura'), false);
});

test('la CSP bloquea scripts inline, red y objetos', () => {
  assert.match(CONTENT_SECURITY_POLICY, /default-src 'none'/);
  assert.match(CONTENT_SECURITY_POLICY, /script-src 'self'(;|$)/);
  assert.match(CONTENT_SECURITY_POLICY, /connect-src 'none'/);
  assert.match(CONTENT_SECURITY_POLICY, /object-src 'none'/);
  assert.doesNotMatch(CONTENT_SECURITY_POLICY, /unsafe-(inline|eval)/);
});
