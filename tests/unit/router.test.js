import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIpcRouter } from '../../src/main/ipc/router.js';
import { isTrustedOrigin } from '../../src/main/app-protocol.js';
import { object, integer } from '../../src/core/validation.js';
import { ErrorCode, VRaptorError } from '../../src/core/errors.js';

function fakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle: (ch, fn) => handlers.set(ch, fn),
    removeHandler: (ch) => handlers.delete(ch),
    call: (ch, url, ...args) => handlers.get(ch)({ senderFrame: { url } }, ...args),
  };
}

const TRUSTED = 'app://vraptor/index.html';

function setup(onInternalError) {
  const ipcMain = fakeIpcMain();
  const router = createIpcRouter({ ipcMain, isTrustedOrigin, onInternalError });
  router.register('test:double', {
    validate: object({ n: integer({ min: 0, max: 10 }) }),
    handler: ({ n }) => n * 2,
  });
  router.register('test:boom', {
    validate: () => undefined,
    handler: () => {
      throw new Error('interno');
    },
  });
  router.register('test:known', {
    validate: () => undefined,
    handler: () => {
      throw new VRaptorError(ErrorCode.BUSY);
    },
  });
  return { ipcMain, router };
}

test('responde con sobre ok para entradas válidas', async () => {
  const { ipcMain } = setup();
  assert.deepEqual(await ipcMain.call('test:double', TRUSTED, { n: 4 }), { ok: true, data: 8 });
});

test('rechaza argumentos inválidos sin llamar al handler', async () => {
  const { ipcMain } = setup();
  const res = await ipcMain.call('test:double', TRUSTED, { n: 99 });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'E_INVALID_ARG');
});

test('rechaza más de un argumento', async () => {
  const { ipcMain } = setup();
  const res = await ipcMain.call('test:double', TRUSTED, { n: 1 }, 'extra');
  assert.equal(res.error.code, 'E_INVALID_ARG');
});

test('rechaza orígenes no confiables', async () => {
  const { ipcMain } = setup();
  for (const url of ['https://evil.example/', 'file:///C:/x.html', 'app://otro/index.html', '', undefined]) {
    const res = await ipcMain.call('test:double', url, { n: 1 });
    assert.equal(res.error.code, 'E_FORBIDDEN', String(url));
  }
});

test('oculta errores internos y los reporta al log', async () => {
  const seen = [];
  const { ipcMain } = setup((err, ch) => seen.push([err.message, ch]));
  const res = await ipcMain.call('test:boom', TRUSTED);
  assert.deepEqual(res, { ok: false, error: { code: 'E_INTERNAL', message: 'Error interno de la aplicación.' } });
  assert.deepEqual(seen, [['interno', 'test:boom']]);
});

test('propaga errores controlados con su código', async () => {
  const seen = [];
  const { ipcMain } = setup((e) => seen.push(e));
  const res = await ipcMain.call('test:known', TRUSTED);
  assert.equal(res.error.code, 'E_BUSY');
  assert.equal(seen.length, 0);
});

test('impide canales duplicados o con nombre inválido', () => {
  const { router } = setup();
  const def = { validate: () => {}, handler: () => {} };
  assert.throws(() => router.register('test:double', def), /duplicado/);
  assert.throws(() => router.register('sin-dos-puntos', def), TypeError);
  assert.throws(() => router.register('a:b', { handler: () => {} }), TypeError);
});

test('dispose elimina todos los handlers', () => {
  const { ipcMain, router } = setup();
  router.dispose();
  assert.equal(ipcMain.handlers.size, 0);
  assert.deepEqual(router.channels(), []);
});
