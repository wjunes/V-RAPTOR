import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMbps, formatDateTime, parseSpeedInput, speedToInput } from '../../src/renderer/js/lib/format.js';

test('formatMbps ajusta decimales a la magnitud y usa coma decimal', () => {
  assert.equal(formatMbps(7.456), '7,46');
  assert.equal(formatMbps(56.78), '56,8');
  assert.equal(formatMbps(300), '300');
  assert.equal(formatMbps(940.4), '940');
  assert.equal(formatMbps(0), '0,00');
});

test('formatMbps devuelve null para valores ausentes o no finitos', () => {
  for (const v of [null, undefined, Number.NaN, Infinity]) assert.equal(formatMbps(v), null);
});

test('formatDateTime rechaza fechas inválidas', () => {
  assert.equal(formatDateTime('no-fecha'), null);
  assert.equal(typeof formatDateTime('2026-11-26T14:00:00Z'), 'string');
});

test('parseSpeedInput acepta coma o punto y vacío', () => {
  assert.deepEqual(parseSpeedInput('300'), { ok: true, value: 300 });
  assert.deepEqual(parseSpeedInput(' 7,5 '), { ok: true, value: 7.5 });
  assert.deepEqual(parseSpeedInput('7.5'), { ok: true, value: 7.5 });
  assert.deepEqual(parseSpeedInput(''), { ok: true, value: null });
  assert.deepEqual(parseSpeedInput('   '), { ok: true, value: null });
});

test('parseSpeedInput rechaza texto, negativos, notación y fuera de rango', () => {
  for (const s of ['abc', '-5', '1e3', '1.000,5', '300 Mbps', '0', '0,001', '100001']) {
    assert.equal(parseSpeedInput(s).ok, false, s);
  }
});

test('speedToInput es inverso de parseSpeedInput', () => {
  for (const v of [300, 7.5, null]) assert.deepEqual(parseSpeedInput(speedToInput(v)), { ok: true, value: v });
});
