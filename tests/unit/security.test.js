import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedRendererRequest, applySessionPolicies, applyWebContentsPolicies } from '../../src/main/security.js';

test('solo se permiten solicitudes al protocolo de la app y devtools', () => {
  assert.equal(isAllowedRendererRequest('app://vraptor/index.html'), true);
  assert.equal(isAllowedRendererRequest('devtools://devtools/bundled/x.html'), true);
  for (const url of ['https://example.com/', 'http://192.168.1.1/', 'file:///C:/Windows/win.ini', 'ws://x/', 'nada']) {
    assert.equal(isAllowedRendererRequest(url), false, url);
  }
});

test('la sesión deniega todos los permisos y cancela red externa', () => {
  const s = { webRequest: {} };
  s.setPermissionRequestHandler = (fn) => (s.req = fn);
  s.setPermissionCheckHandler = (fn) => (s.check = fn);
  s.setDevicePermissionHandler = (fn) => (s.device = fn);
  s.webRequest.onBeforeRequest = (fn) => (s.before = fn);
  applySessionPolicies(s);

  let granted;
  s.req(null, 'media', (v) => (granted = v));
  assert.equal(granted, false);
  assert.equal(s.check(), false);
  assert.equal(s.device(), false);

  let decision;
  s.before({ url: 'https://example.com/' }, (d) => (decision = d));
  assert.deepEqual(decision, { cancel: true });
  s.before({ url: 'app://vraptor/index.html' }, (d) => (decision = d));
  assert.deepEqual(decision, { cancel: false });
});

test('webContents bloquea navegación externa, webview y ventanas nuevas', () => {
  let onCreated;
  applyWebContentsPolicies({
    on: (ev, fn) => {
      if (ev === 'web-contents-created') onCreated = fn;
    },
  });
  const listeners = {};
  const contents = {
    on: (ev, fn) => (listeners[ev] = fn),
    setWindowOpenHandler: (fn) => (contents.open = fn),
  };
  onCreated({}, contents);

  const prevented = (ev, url) => {
    let p = false;
    listeners[ev]({ preventDefault: () => (p = true) }, url);
    return p;
  };
  assert.equal(prevented('will-navigate', 'https://example.com/'), true);
  assert.equal(prevented('will-navigate', 'app://vraptor/index.html'), false);
  assert.equal(prevented('will-redirect', 'http://x/'), true);
  assert.equal(prevented('will-attach-webview'), true);
  assert.deepEqual(contents.open({ url: 'app://vraptor/x.html' }), { action: 'deny' });
});
