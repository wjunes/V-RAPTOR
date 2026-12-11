/**
 * Cliente SNMP con el motor criptográfico de Electron (BoringSSL), no el de Node
 * (fase 12, bloque 11.1). Node 24 (OpenSSL 3) no trae DES; Electron sí, y es lo que usa la app.
 * Corre el Node de Electron (ELECTRON_RUN_AS_NODE, permitido solo en desarrollo: el fuse
 * runAsNode lo desactiva en la app empaquetada) contra el agente de prueba en 127.0.0.1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import electronPath from 'electron';

const SCRIPT = path.resolve(import.meta.dirname, '../helpers/snmp-electron-check.mjs');

test('SNMPv2c y todas las combinaciones de SNMPv3 con el motor criptográfico de Electron', { timeout: 120000 }, () => {
  const r = spawnSync(electronPath, [SCRIPT], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 100000 });
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout);
  assert.ok(result.electron, 'corrió con Electron');
  assert.deepEqual(result.privAvailable, { des: true, aes128: true, aes256b: true, aes256r: true });
  assert.deepEqual(result.runs.filter((x) => !x.ok), []);
  assert.equal(result.runs.length, 8);
});
