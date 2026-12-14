import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMbps, formatDateTime, formatLinkSpeed, parseSpeedInput, speedToInput, vlanRanges } from '../../src/renderer/js/lib/format.js';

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

test('formatLinkSpeed usa Mbps o Gbps decimales', () => {
  assert.deepEqual(formatLinkSpeed(866700000), { value: '866,7', unit: 'Mbps' });
  assert.deepEqual(formatLinkSpeed(1e9), { value: '1', unit: 'Gbps' });
  assert.deepEqual(formatLinkSpeed(2.5e9), { value: '2,5', unit: 'Gbps' });
  assert.deepEqual(formatLinkSpeed(10e9), { value: '10', unit: 'Gbps' });
  assert.deepEqual(formatLinkSpeed(100e6), { value: '100', unit: 'Mbps' });
  assert.deepEqual(formatLinkSpeed(54e6), { value: '54', unit: 'Mbps' });
  assert.deepEqual(formatLinkSpeed(3e6), { value: '3', unit: 'Mbps' });
  for (const v of [0, -1, null, undefined, Number.NaN]) assert.equal(formatLinkSpeed(v), null);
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

test('VLAN en rangos (15.6.2)', () => {
  assert.equal(vlanRanges([1, 2, 3, 10, 20, 21]), '1-3, 10, 20-21');
  assert.equal(vlanRanges([5]), '5');
  assert.equal(vlanRanges([]), '');
  assert.equal(vlanRanges(null), '');
});
