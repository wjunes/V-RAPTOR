import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSettingsStore, DEFAULT_SETTINGS, validateSettingsPatch, iperfPathPattern } from '../../src/main/settings.js';

function tempFile(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'sub', 'settings.json');
}

test('sin archivo usa valores por defecto', (t) => {
  const store = createSettingsStore({ filePath: tempFile(t) });
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
});

test('update persiste, notifica y sobrevive a reabrir', (t) => {
  const file = tempFile(t);
  const changes = [];
  const store = createSettingsStore({ filePath: file, onChange: (n, p) => changes.push([p.theme, n.theme]) });
  store.update({ theme: 'dark', contractedDownloadMbps: 300 });
  assert.deepEqual(changes, [['system', 'dark']]);
  assert.equal(existsSync(`${file}.tmp`), false);
  const reopened = createSettingsStore({ filePath: file });
  assert.deepEqual(reopened.get(), { ...DEFAULT_SETTINGS, theme: 'dark', contractedDownloadMbps: 300 });
});

test('get devuelve copias (no se puede mutar el estado interno)', (t) => {
  const store = createSettingsStore({ filePath: tempFile(t) });
  store.get().theme = 'dark';
  assert.equal(store.get().theme, 'system');
});

test('archivo dañado: se respalda y se usan valores por defecto', (t) => {
  const file = tempFile(t);
  createSettingsStore({ filePath: file }).update({ theme: 'light' });
  writeFileSync(file, '{ esto no es json');
  const store = createSettingsStore({ filePath: file });
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
  assert.equal(readFileSync(`${file}.corrupt`, 'utf8'), '{ esto no es json');
});

test('claves inválidas o desconocidas en disco se descartan individualmente', (t) => {
  const file = tempFile(t);
  createSettingsStore({ filePath: file }).update({ theme: 'light' });
  writeFileSync(file, JSON.stringify({ theme: 'dark', contractedDownloadMbps: -3, contractedUploadMbps: 50, admin: true, mlabConsentAt: 'ayer' }));
  const s = createSettingsStore({ filePath: file }).get();
  assert.deepEqual(s, { theme: 'dark', contractedDownloadMbps: null, contractedUploadMbps: 50, mlabConsentAt: null, iperf3Path: null, monitorNotifications: true, reportAuthor: null, fdbStaleDays: 7 });
});

test('el consentimiento se conserva en disco pero no se puede cambiar con settings:update', (t) => {
  const file = tempFile(t);
  createSettingsStore({ filePath: file }).update({ mlabConsentAt: '2026-11-26T16:00:00.000Z' });
  assert.equal(createSettingsStore({ filePath: file }).get().mlabConsentAt, '2026-11-26T16:00:00.000Z');
  assert.throws(() => validateSettingsPatch({ mlabConsentAt: '2026-11-26T16:00:00.000Z' }), (e) => e.code === 'E_INVALID_ARG');
});

test('ruta de iperf3 en disco: Windows exige C:\\...\\.exe; Linux, ruta absoluta POSIX', () => {
  const win = iperfPathPattern('win32');
  assert.ok(win.test('C:\\iperf\\iperf3.exe'));
  assert.ok(!win.test('/usr/bin/iperf3'));
  const linux = iperfPathPattern('linux');
  for (const ok of ['/usr/bin/iperf3', '/home/u/bin/iperf-3.18/iperf3', '/opt/x y/iperf3']) assert.ok(linux.test(ok), ok);
  for (const bad of ['usr/bin/iperf3', '/usr/bin/../bin/iperf3', '/usr/./bin/iperf3', '/usr/bin/', '/', 'C:\\iperf3.exe', '//usr/bin/iperf3']) assert.ok(!linux.test(bad), bad);
});

test('validateSettingsPatch acepta parciales y null, rechaza lo demás', () => {
  assert.deepEqual(validateSettingsPatch({}), {});
  assert.deepEqual(validateSettingsPatch({ contractedUploadMbps: null }), { contractedUploadMbps: null });
  assert.deepEqual(validateSettingsPatch({ contractedDownloadMbps: 7.5 }), { contractedDownloadMbps: 7.5 });
  for (const bad of [{ theme: 'rosa' }, { contractedDownloadMbps: 0 }, { contractedDownloadMbps: '300' }, { contractedDownloadMbps: Infinity }, { otra: 1 }, null, []]) {
    assert.throws(() => validateSettingsPatch(bad), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(bad));
  }
});

test('antigüedad de la tabla de reenvío (fase 15, N-D7): entero de 1 a 90, 7 por omisión', () => {
  assert.equal(DEFAULT_SETTINGS.fdbStaleDays, 7);
  for (const ok of [1, 30, 90]) assert.deepEqual(validateSettingsPatch({ fdbStaleDays: ok }), { fdbStaleDays: ok });
  for (const bad of [0, 91, 7.5, '7', null]) assert.throws(() => validateSettingsPatch({ fdbStaleDays: bad }), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(bad));
});

test('«Elaborado por» del informe (fase 14): una línea de hasta 120 caracteres; vacío = sin texto', () => {
  assert.deepEqual(validateSettingsPatch({ reportAuthor: '  Algoritmos-uy  ' }), { reportAuthor: 'Algoritmos-uy' });
  assert.deepEqual(validateSettingsPatch({ reportAuthor: '   ' }), { reportAuthor: null });
  assert.deepEqual(validateSettingsPatch({ reportAuthor: null }), { reportAuthor: null });
  assert.throws(() => validateSettingsPatch({ reportAuthor: 'a\nb' }));
  assert.throws(() => validateSettingsPatch({ reportAuthor: 'x'.repeat(121) }));
});
