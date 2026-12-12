import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { DEFAULT_ROUTE, ROUTES, findRoute, parseHash } from '../../src/renderer/js/routes.js';

test('parseHash solo acepta #/seccion', () => {
  assert.equal(parseHash('#/panel'), 'panel');
  assert.equal(parseHash('#/red-local/'), 'red-local');
  for (const h of ['', '#', '#/', '#panel', '#/Panel', '#/a/b', '#/../x', 'panel', null, undefined]) {
    assert.equal(parseHash(h), null, String(h));
  }
});

test('rutas únicas y ruta por defecto existente', () => {
  const paths = ROUTES.map((r) => r.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.ok(findRoute(DEFAULT_ROUTE));
  assert.equal(findRoute('no-existe'), null);
});

test('cada ruta tiene etiqueta, ícono y vista', () => {
  for (const r of ROUTES) {
    assert.ok(r.label && r.icon, r.path);
    assert.equal(typeof r.load, 'function', r.path);
  }
});

test('los archivos de las vistas existen', () => {
  for (const name of ['dashboard', 'internet', 'lan', 'diagnostics', 'adapters', 'wifi', 'topology', 'history', 'settings', 'about']) {
    assert.ok(existsSync(new URL(`../../src/renderer/js/views/${name}.js`, import.meta.url)), name);
  }
});
