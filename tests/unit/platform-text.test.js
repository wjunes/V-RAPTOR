import { test } from 'node:test';
import assert from 'node:assert/strict';
import { osTexts, os, setPlatform } from '../../src/renderer/js/lib/platform.js';

test('Windows conserva los textos de 1.0.0', () => {
  const t = osTexts('win32');
  assert.deepEqual({ ...t }, { isWindows: true, name: 'Windows', Name: 'Windows', toName: 'a Windows', ofName: 'de Windows' });
});

test('Linux y plataforma desconocida usan "el sistema" con contracciones correctas', () => {
  for (const p of ['linux', null, undefined]) {
    const t = osTexts(p);
    assert.equal(t.isWindows, false);
    assert.equal(`según ${t.name}`, 'según el sistema');
    assert.equal(`${t.Name} informa`, 'El sistema informa');
    assert.equal(`Consultando ${t.toName}`, 'Consultando al sistema');
    assert.equal(`la ruta por defecto ${t.ofName}`, 'la ruta por defecto del sistema');
  }
});

test('el renderer arranca con el texto neutro y cambia con setPlatform', () => {
  assert.equal(os().name, 'el sistema');
  setPlatform('win32');
  assert.equal(os().name, 'Windows');
  setPlatform('linux');
  assert.equal(os().name, 'el sistema');
});
