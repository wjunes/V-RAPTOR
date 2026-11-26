import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MIGRATIONS, openDatabase, currentSchemaVersion } from '../../src/persistence/db.js';

const M1 = { version: 1, name: 'crear t', sql: 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL) STRICT;' };
const M2 = { version: 2, name: 'columna x', sql: 'ALTER TABLE t ADD COLUMN x INTEGER;' };

test('sin migraciones queda en versión 0', () => {
  const db = openDatabase(':memory:', { migrations: [] });
  assert.equal(currentSchemaVersion(db), 0);
  db.close();
});

test('aplica migraciones en orden y no las repite al reabrir', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.db');

  let db = openDatabase(file, { migrations: [M1] });
  db.prepare('INSERT INTO t (v) VALUES (?)').run('a');
  assert.equal(currentSchemaVersion(db), 1);
  db.close();

  db = openDatabase(file, { migrations: [M1, M2] });
  assert.equal(currentSchemaVersion(db), 2);
  assert.deepEqual({ ...db.prepare('SELECT v, x FROM t').get() }, { v: 'a', x: null });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_version').get().n, 2);
  db.close();
});

test('una migración fallida se revierte completa', () => {
  const bad = { version: 2, name: 'mala', sql: 'CREATE TABLE u (a INTEGER); INSERT INTO noexiste VALUES (1);' };
  const db0 = openDatabase(':memory:', { migrations: [M1] });
  db0.close();
  assert.throws(() => openDatabase(':memory:', { migrations: [M1, bad] }), (e) => e.code === 'E_DB_UNAVAILABLE' && /migración 2/.test(e.detail));
});

test('rechaza migraciones fuera de orden', () => {
  assert.throws(() => openDatabase(':memory:', { migrations: [M2, M1] }), (e) => e.code === 'E_DB_UNAVAILABLE');
});

test('rechaza una base más nueva que la aplicación', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.db');
  openDatabase(file, { migrations: [M1, M2] }).close();
  assert.throws(() => openDatabase(file, { migrations: [M1] }), (e) => e.code === 'E_DB_UNAVAILABLE' && /más nueva/.test(e.detail));
});

test('el esquema de la aplicación se aplica completo', () => {
  const db = openDatabase(':memory:');
  assert.equal(currentSchemaVersion(db), MIGRATIONS.at(-1).version);
  const cols = db.prepare("SELECT name FROM pragma_table_info('internet_tests')").all().map((r) => r.name);
  assert.ok(cols.includes('download_mbps') && cols.includes('packet_loss_pct'));
  db.close();
});

test('ruta inaccesible produce E_DB_UNAVAILABLE', () => {
  const file = path.join(tmpdir(), 'no-existe-vraptor', 'sub', 'x.db');
  assert.throws(() => openDatabase(file), (e) => e.code === 'E_DB_UNAVAILABLE');
});
