import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorCode, VRaptorError, serializeError } from '../../src/core/errors.js';

test('VRaptorError usa el mensaje por defecto del código', () => {
  const err = new VRaptorError(ErrorCode.TIMEOUT);
  assert.equal(err.code, 'E_TIMEOUT');
  assert.match(err.message, /tiempo máximo/);
});

test('VRaptorError rechaza códigos desconocidos', () => {
  assert.throws(() => new VRaptorError('E_NOPE'), TypeError);
});

test('serializeError conserva code, message y detail recortado', () => {
  const out = serializeError(new VRaptorError(ErrorCode.DNS, { detail: 'x'.repeat(2000) }));
  assert.equal(out.code, 'E_DNS');
  assert.equal(out.detail.length, 500);
  assert.deepEqual(Object.keys(out).sort(), ['code', 'detail', 'message']);
});

test('serializeError oculta errores no controlados', () => {
  const out = serializeError(new Error('C:\\secreto\\ruta interna'));
  assert.deepEqual(out, { code: 'E_INTERNAL', message: 'Error interno de la aplicación.' });
  assert.equal(serializeError('cadena').code, 'E_INTERNAL');
  assert.equal(serializeError(undefined).code, 'E_INTERNAL');
});
