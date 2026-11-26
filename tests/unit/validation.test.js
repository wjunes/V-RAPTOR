import { test } from 'node:test';
import assert from 'node:assert/strict';
import { none, string, integer, boolean, oneOf, optional, object } from '../../src/core/validation.js';

const isInvalid = (fn) => assert.throws(fn, (e) => e.code === 'E_INVALID_ARG');

test('none acepta solo undefined/null', () => {
  assert.equal(none()(undefined), undefined);
  assert.equal(none()(null), undefined);
  isInvalid(() => none()({}));
  isInvalid(() => none()(0));
});

test('string valida tipo, longitud, NUL y patrón', () => {
  const v = string({ minLength: 1, maxLength: 5, pattern: /^[a-z]+$/ });
  assert.equal(v('abc'), 'abc');
  isInvalid(() => v(''));
  isInvalid(() => v('abcdef'));
  isInvalid(() => v('ab1'));
  isInvalid(() => v(5));
  isInvalid(() => string()('a\0b'));
});

test('integer valida enteros seguros y rango', () => {
  const v = integer({ min: 1, max: 10 });
  assert.equal(v(10), 10);
  isInvalid(() => v(0));
  isInvalid(() => v(1.5));
  isInvalid(() => v('3'));
  isInvalid(() => v(Number.NaN));
});

test('boolean y oneOf', () => {
  assert.equal(boolean()(false), false);
  isInvalid(() => boolean()('true'));
  assert.equal(oneOf(['tcp', 'udp'])('udp'), 'udp');
  isInvalid(() => oneOf(['tcp', 'udp'])('icmp'));
});

test('object exige propiedades exactas y objetos planos', () => {
  const v = object({ host: string({ minLength: 1 }), count: optional(integer({ min: 1, max: 100 })) });
  assert.deepEqual(v({ host: 'a' }), { host: 'a' });
  assert.deepEqual(v({ host: 'a', count: 4 }), { host: 'a', count: 4 });
  isInvalid(() => v({}));
  isInvalid(() => v({ host: 'a', extra: 1 }));
  isInvalid(() => v([]));
  isInvalid(() => v(null));
  class Custom {
    constructor() {
      this.host = 'a';
    }
  }
  isInvalid(() => v(new Custom()));
  isInvalid(() => v(JSON.parse('{"host":"a","__proto__":{"polluted":true}}')));
});

test('el detalle del error indica la ruta de la propiedad', () => {
  const v = object({ opts: object({ port: integer({ min: 1, max: 65535 }) }) });
  assert.throws(() => v({ opts: { port: 0 } }), (e) => e.detail.startsWith('opts.port'));
});
