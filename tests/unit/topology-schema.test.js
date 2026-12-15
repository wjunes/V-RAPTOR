/**
 * Migración v4 (fase 12): esquema de topología y segmentación.
 * Verifica la actualización desde 1.1.0, que las restricciones CHECK coincidan con
 * src/core/topology-model.js, la inmutabilidad de lo observado y lo propuesto, y el
 * borrado en cascada.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MIGRATIONS, openDatabase, currentSchemaVersion } from '../../src/persistence/db.js';
import * as M from '../../src/core/topology-model.js';

const NOW = '2026-12-10T12:00:00.000Z';

function seed(db) {
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const net = run('INSERT INTO networks (name, created_at, updated_at) VALUES (?, ?, ?)', 'Oficina', NOW, NOW).lastInsertRowid;
  const runId = run(
    `INSERT INTO discovery_runs (network_id, kind, started_at, duration_ms, status, scope_json, address_count, methods_json, authorized_by, details_json)
     VALUES (?, 'discovery', ?, 1200, 'completed', '[]', 254, '[]', 'Responsable TI', '{}')`,
    net,
    NOW,
  ).lastInsertRowid;
  const obs = run(`INSERT INTO observations (run_id, observed_at, method, ip, mac, data_json) VALUES (?, ?, 'neighbor', '192.168.1.1', 'aa:bb:cc:00:11:22', '{}')`, runId, NOW).lastInsertRowid;
  const dev = (identity) =>
    run(`INSERT INTO devices (network_id, identity, first_seen_at, last_seen_at, last_run_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)`, net, identity, NOW, NOW, runId, NOW).lastInsertRowid;
  const d1 = dev('mac:aa:bb:cc:00:11:22');
  const d2 = dev('ip:192.168.1.20');
  run(`INSERT INTO device_evidence (device_id, run_id, kind, detail, supports, certainty) VALUES (?, ?, 'default-gateway', 'gateway', 'router', 'confirmed')`, d1, runId);
  run(`INSERT INTO links (network_id, a_device_id, b_device_id, kind, origin, created_at) VALUES (?, ?, ?, 'inferred', 'inferred', ?)`, net, d1, d2, NOW);
  run(`INSERT INTO segments (network_id, cidr, family, origin, created_at, updated_at) VALUES (?, '192.168.1.0/24', 4, 'observed', ?, ?)`, net, NOW, NOW);
  const prop = run(`INSERT INTO proposals (network_id, name, created_at, updated_at) VALUES (?, 'Segmentación 2027', ?, ?)`, net, NOW, NOW).lastInsertRowid;
  const ver = run(`INSERT INTO proposal_versions (proposal_id, version, created_at, based_on_run_id, document_json, validation_json) VALUES (?, 1, ?, ?, '{}', '{}')`, prop, NOW, runId).lastInsertRowid;
  run(
    `INSERT INTO findings (network_id, scope, proposal_version_id, rule, fingerprint, title, description, evidence_json, severity, certainty, impact, recommendation, limitations, created_at, updated_at)
     VALUES (?, 'proposal', ?, 'R1', 'fp', 't', 'd', '[]', 'high', 'possible', 'i', 'r', 'l', ?, ?)`,
    net,
    ver,
    NOW,
    NOW,
  );
  run(`INSERT INTO plans (proposal_version_id, created_at, app_version, title, document_json) VALUES (?, ?, '1.2.0', 'Plan', '{}')`, ver, NOW);
  run(`INSERT INTO activity_log (at, network_id, action, detail_json) VALUES (?, ?, 'run-authorized', '{}')`, NOW, net);
  return { net, runId, obs, d1, d2, prop, ver };
}

function insertCredential(db, networkId, c, name = 'c') {
  return db
    .prepare('INSERT INTO snmp_credentials (network_id, name, version, user_name, level, auth_protocol, priv_protocol, secret_blob, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(networkId, name, c.version, c.user_name ?? null, c.level ?? null, c.auth_protocol ?? null, c.priv_protocol ?? null, c.secret_blob ?? Buffer.from([1, 2, 3]), NOW, NOW).lastInsertRowid;
}

let apiSeq = 0;
function insertApiCredential(db, networkId, c = {}) {
  return db
    .prepare('INSERT INTO api_credentials (network_id, name, adapter, auth_kind, user_name, port, secret_blob, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(networkId, c.name ?? `api-${++apiSeq}`, c.adapter ?? 'juniper', c.auth_kind ?? 'token', c.user_name ?? null, c.port ?? null, c.secret_blob ?? Buffer.from([1, 2, 3]), NOW, NOW).lastInsertRowid;
}

let discrepancySeq = 0;
function insertDiscrepancy(db, networkId, d = {}) {
  return db
    .prepare('INSERT INTO intel_discrepancies (network_id, fingerprint, status, note, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(networkId, d.fingerprint ?? `d-${++discrepancySeq}`, d.status ?? 'open', null, NOW).lastInsertRowid;
}

let eventSeq = 0;
function insertEvent(db, networkId, e = {}) {
  return db
    .prepare('INSERT INTO monitor_events (network_id, kind, identity, fingerprint, certainty, detail_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(networkId, e.kind ?? 'new', e.identity ?? 'ip:192.168.1.20', e.fingerprint ?? `fp-${++eventSeq}`, e.certainty ?? 'confirmed', '{}', e.status ?? 'new', NOW, NOW).lastInsertRowid;
}

function insertSchedule(db, networkId, s = {}) {
  return db
    .prepare('INSERT INTO monitor_schedules (network_id, scope_json, methods_json, interval_minutes, valid_until, authorized_by, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(networkId, '[]', '[]', s.interval ?? 60, s.validUntil ?? NOW, s.by ?? 'Responsable TI', s.status ?? 'active', NOW, NOW).lastInsertRowid;
}

/** Ejecuta fn dentro de una transacción que siempre se revierte. */
function attempt(db, fn) {
  db.exec('SAVEPOINT intento;');
  try {
    fn();
    return true;
  } catch {
    return false;
  } finally {
    db.exec('ROLLBACK TO intento; RELEASE intento;');
  }
}

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('actualiza una base 1.1.0 (v3) a la versión actual sin perder datos', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-topo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 3) });
  db.prepare(`INSERT INTO diagnostics (started_at, duration_ms, tool, status, details_json) VALUES (?, 10, 'ping', 'completed', '{}')`).run(NOW);
  db.close();

  db = openDatabase(file);
  assert.equal(currentSchemaVersion(db), MIGRATIONS.at(-1).version);
  assert.equal(count(db, 'diagnostics'), 1);
  for (const table of ['networks', 'discovery_runs', 'observations', 'segments', 'devices', 'device_evidence', 'links', 'segment_profiles', 'proposals', 'proposal_versions', 'findings', 'plans', 'activity_log', 'snmp_credentials', 'baseline_devices', 'monitor_events', 'monitor_schedules', 'wifi_scans', 'wifi_bss', 'network_ssids', 'wifi_bssid_approvals', 'client_reports', 'api_credentials', 'tls_pins', 'intel_discrepancies']) {
    assert.equal(count(db, table), 0, table);
  }
  db.close();
});

test('las restricciones CHECK admiten exactamente los valores de topology-model.js', () => {
  const db = openDatabase(':memory:');
  const ids = seed(db);
  const cases = [
    ['devices', 'inferred_type', M.DEVICE_TYPES, (v) => db.prepare(`UPDATE devices SET inferred_type = ?, inferred_type_certainty = 'possible' WHERE id = ?`).run(v, ids.d1)],
    ['devices', 'user_type', M.DEVICE_TYPES, (v) => db.prepare('UPDATE devices SET user_type = ? WHERE id = ?').run(v, ids.d1)],
    ['devices', 'inferred_type_certainty', M.CERTAINTY, (v) => db.prepare(`UPDATE devices SET inferred_type = 'router', inferred_type_certainty = ? WHERE id = ?`).run(v, ids.d1)],
    ['devices', 'user_criticality', M.CRITICALITY, (v) => db.prepare('UPDATE devices SET user_criticality = ? WHERE id = ?').run(v, ids.d1)],
    ['links', 'kind', M.LINK_KINDS, (v) => db.prepare('UPDATE links SET kind = ?').run(v)],
    ['links', 'origin', M.ORIGINS.filter((o) => o !== 'proposed'), (v) => db.prepare('UPDATE links SET origin = ?').run(v)],
    ['discovery_runs', 'kind', M.RUN_KINDS, (v) => db.prepare('UPDATE discovery_runs SET kind = ?').run(v)],
    ['discovery_runs', 'status', M.RUN_STATUS, (v) => db.prepare('UPDATE discovery_runs SET status = ?').run(v)],
    ['observations', 'method', M.OBSERVATION_METHODS, (v) => db.prepare(`INSERT INTO observations (run_id, observed_at, method, data_json) VALUES (?, ?, ?, '{}')`).run(ids.runId, NOW, v)],
    ['findings', 'severity', M.SEVERITIES, (v) => db.prepare('UPDATE findings SET severity = ?').run(v)],
    ['findings', 'certainty', M.CERTAINTY, (v) => db.prepare('UPDATE findings SET certainty = ?').run(v)],
    ['findings', 'status', M.FINDING_STATUS, (v) => db.prepare('UPDATE findings SET status = ?').run(v)],
    ['activity_log', 'action', M.ACTIVITY_ACTIONS, (v) => db.prepare(`INSERT INTO activity_log (at, action, detail_json) VALUES (?, ?, '{}')`).run(NOW, v)],
    ['snmp_credentials', 'version', M.SNMP_VERSIONS, (v) => insertCredential(db, ids.net, v === '2c' ? { version: v } : { version: v, user_name: 'u', level: 'noAuthNoPriv' })],
    ['snmp_credentials', 'level', M.SNMP_LEVELS, (v) => insertCredential(db, ids.net, { version: '3', user_name: 'u', level: v, auth_protocol: v === 'noAuthNoPriv' ? null : 'sha', priv_protocol: v === 'authPriv' ? 'aes128' : null })],
    ['snmp_credentials', 'auth_protocol', M.SNMP_AUTH_PROTOCOLS, (v) => insertCredential(db, ids.net, { version: '3', user_name: 'u', level: 'authNoPriv', auth_protocol: v })],
    ['monitor_events', 'kind', M.CHANGE_KINDS, (v) => insertEvent(db, ids.net, { kind: v })],
    ['monitor_events', 'status', M.EVENT_STATUS, (v) => insertEvent(db, ids.net, { status: v })],
    ['monitor_events', 'certainty', M.CERTAINTY, (v) => insertEvent(db, ids.net, { certainty: v })],
    ['monitor_schedules', 'status', M.SCHEDULE_STATUS, (v) => insertSchedule(db, ids.net, { status: v })],
    ['api_credentials', 'auth_kind', M.API_AUTH_KINDS, (v) => insertApiCredential(db, ids.net, { auth_kind: v, user_name: v === 'basic' ? 'lector' : null })],
    ['intel_discrepancies', 'status', M.DISCREPANCY_STATUS, (v) => insertDiscrepancy(db, ids.net, { status: v })],
    ['snmp_credentials', 'priv_protocol', M.SNMP_PRIV_PROTOCOLS, (v) => insertCredential(db, ids.net, { version: '3', user_name: 'u', level: 'authPriv', auth_protocol: 'sha', priv_protocol: v })],
  ];
  for (const [table, column, values, apply] of cases) {
    for (const v of values) assert.ok(attempt(db, () => apply(v)), `${table}.${column} debe admitir '${v}'`);
    assert.ok(!attempt(db, () => apply('otro-valor')), `${table}.${column} debe rechazar un valor desconocido`);
  }
  db.close();
});

test('restricciones de coherencia', () => {
  const db = openDatabase(':memory:');
  const ids = seed(db);
  const rejects = (sql, ...p) => assert.ok(!attempt(db, () => db.prepare(sql).run(...p)), sql);
  const accepts = (sql, ...p) => assert.ok(attempt(db, () => db.prepare(sql).run(...p)), sql);

  rejects(`INSERT INTO networks (name, created_at, updated_at) VALUES ('  ', ?, ?)`, NOW, NOW);
  rejects(`INSERT INTO networks (name, created_at, updated_at) VALUES ('OFICINA', ?, ?)`, NOW, NOW); // nombre único sin distinguir mayúsculas
  rejects(`UPDATE discovery_runs SET authorized_by = '   '`);
  rejects(`UPDATE segments SET vlan_id = 10`); // VLAN sin origen
  accepts(`UPDATE segments SET vlan_id = 10, vlan_origin = 'user'`);
  rejects(`UPDATE segments SET vlan_id = 0, vlan_origin = 'user'`);
  rejects(`UPDATE segments SET vlan_id = 4095, vlan_origin = 'user'`);
  rejects(`INSERT INTO segments (network_id, cidr, family, origin, created_at, updated_at) VALUES (?, '192.168.1.0/24', 4, 'user', ?, ?)`, ids.net, NOW, NOW); // repetido
  rejects(`UPDATE devices SET inferred_type = 'router' WHERE id = ?`, ids.d1); // sin certeza
  rejects(`UPDATE devices SET identity = '192.168.1.5' WHERE id = ?`, ids.d2);
  rejects(`UPDATE devices SET mac_random = 2 WHERE id = ?`, ids.d2);
  rejects(`INSERT INTO devices (network_id, identity, first_seen_at, last_seen_at, updated_at) VALUES (?, 'mac:aa:bb:cc:00:11:22', ?, ?, ?)`, ids.net, NOW, NOW, NOW);
  rejects(`INSERT INTO links (network_id, a_device_id, b_device_id, kind, origin, created_at) VALUES (?, ?, ?, 'unknown', 'user', ?)`, ids.net, ids.d1, ids.d1, NOW);
  rejects(`UPDATE findings SET scope = 'current'`); // 'current' no lleva versión de propuesta
  rejects(`INSERT INTO proposal_versions (proposal_id, version, created_at, document_json, validation_json) VALUES (?, 1, ?, '{}', '{}')`, ids.prop, NOW);
  rejects(`INSERT INTO segment_profiles (key, name, defaults_json, created_at, updated_at) VALUES ('Invitados', 'x', '{}', ?, ?)`, NOW, NOW);
  accepts(`INSERT INTO segment_profiles (key, name, defaults_json, created_at, updated_at) VALUES ('critical-servers', 'x', '{}', ?, ?)`, NOW, NOW);

  // Un hallazgo de la red actual se identifica por su huella dentro de la red.
  const finding = `INSERT INTO findings (network_id, scope, rule, fingerprint, title, description, evidence_json, severity, certainty, impact, recommendation, limitations, created_at, updated_at)
    VALUES (?, 'current', 'R2', 'x', 't', 'd', '[]', 'low', 'possible', 'i', 'r', 'l', ?, ?)`;
  db.prepare(finding).run(ids.net, NOW, NOW);
  rejects(finding, ids.net, NOW, NOW);
  db.close();
});

test('lo observado, lo propuesto y el registro de actividad no se modifican', () => {
  const db = openDatabase(':memory:');
  const ids = seed(db);
  assert.throws(() => db.prepare(`UPDATE observations SET ip = '10.0.0.1' WHERE id = ?`).run(ids.obs), /no se modifican/);
  assert.throws(() => db.prepare(`UPDATE proposal_versions SET document_json = '{"x":1}'`).run(), /no se modifican/);
  assert.throws(() => db.prepare(`UPDATE activity_log SET action = 'export'`).run(), /no se modifica/);
  db.close();
});

test('borrar una red elimina todo lo suyo y conserva el registro de actividad', () => {
  const db = openDatabase(':memory:');
  const ids = seed(db);
  // Borrar una corrida: sus observaciones y evidencias se van; los equipos y las versiones quedan sin referencia.
  db.prepare('DELETE FROM discovery_runs WHERE id = ?').run(ids.runId);
  assert.equal(count(db, 'observations'), 0);
  assert.equal(count(db, 'device_evidence'), 0);
  assert.equal(db.prepare('SELECT last_run_id FROM devices WHERE id = ?').get(ids.d1).last_run_id, null);
  assert.equal(db.prepare('SELECT based_on_run_id FROM proposal_versions').get().based_on_run_id, null);

  db.prepare('DELETE FROM networks WHERE id = ?').run(ids.net);
  for (const table of ['discovery_runs', 'segments', 'devices', 'links', 'proposals', 'proposal_versions', 'findings', 'plans']) assert.equal(count(db, table), 0, table);
  const log = db.prepare('SELECT network_id, action FROM activity_log').all();
  assert.deepEqual(log.map((r) => ({ ...r })), [{ network_id: null, action: 'run-authorized' }]);
  db.close();
});

test('migración v5: actualiza una base 1.2.0 (v4) con datos, sin perder filas ni restricciones', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-v5-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 4) });
  const ids = seed(db);
  const tables = ['networks', 'discovery_runs', 'observations', 'segments', 'devices', 'device_evidence', 'links', 'proposals', 'proposal_versions', 'findings', 'plans', 'activity_log'];
  const before = Object.fromEntries(tables.map((x) => [x, count(db, x)]));
  const obsRow = db.prepare('SELECT * FROM observations WHERE id = ?').get(ids.obs);
  const runRow = db.prepare('SELECT * FROM discovery_runs WHERE id = ?').get(ids.runId);
  db.close();

  db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 5) });
  assert.equal(currentSchemaVersion(db), 5);
  assert.deepEqual(Object.fromEntries(tables.map((x) => [x, count(db, x)])), before);
  assert.deepEqual({ ...db.prepare('SELECT * FROM observations WHERE id = ?').get(ids.obs) }, { ...obsRow });
  assert.deepEqual({ ...db.prepare('SELECT * FROM discovery_runs WHERE id = ?').get(ids.runId) }, { ...runRow });
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'las claves foráneas vuelven a estar activas');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  // Índices y disparadores recreados.
  const names = db.prepare(`SELECT name FROM sqlite_schema WHERE type IN ('index', 'trigger')`).all().map((r) => r.name);
  for (const n of ['idx_discovery_runs_network', 'idx_observations_run', 'idx_observations_ip', 'observations_immutable', 'idx_activity_log_at', 'activity_log_immutable', 'idx_snmp_credentials_network']) assert.ok(names.includes(n), n);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE name GLOB '*_v5'`).get().n, 0, 'sin tablas temporales');
  assert.throws(() => db.prepare(`UPDATE observations SET ip = '10.0.0.1'`).run(), /no se modifican/);
  assert.throws(() => db.prepare(`UPDATE activity_log SET action = 'export'`).run(), /no se modifica/);
  // Las referencias de las tablas hijas siguen apuntando a discovery_runs: el borrado en cascada funciona.
  db.prepare('DELETE FROM discovery_runs WHERE id = ?').run(ids.runId);
  assert.equal(count(db, 'observations'), 0);
  assert.equal(count(db, 'device_evidence'), 0);
  assert.equal(db.prepare('SELECT last_run_id FROM devices WHERE id = ?').get(ids.d1).last_run_id, null);
  db.close();
});

test('snmp_credentials: coherencia entre versión, nivel y protocolos; nombre único por red; borrado con la red', () => {
  const db = openDatabase(':memory:');
  const ids = seed(db);
  const ok = (c, name) => attempt(db, () => insertCredential(db, ids.net, c, name));
  assert.ok(ok({ version: '2c' }));
  assert.ok(ok({ version: '3', user_name: 'u', level: 'authPriv', auth_protocol: 'sha256', priv_protocol: 'aes128' }));
  assert.ok(!ok({ version: '2c', user_name: 'u' }), 'v2c sin usuario');
  assert.ok(!ok({ version: '2c', auth_protocol: 'sha' }), 'v2c sin protocolos');
  assert.ok(!ok({ version: '3', level: 'noAuthNoPriv' }), 'v3 exige usuario');
  assert.ok(!ok({ version: '3', user_name: 'u' }), 'v3 exige nivel');
  assert.ok(!ok({ version: '3', user_name: 'u', level: 'authNoPriv' }), 'authNoPriv exige autenticación');
  assert.ok(!ok({ version: '3', user_name: 'u', level: 'noAuthNoPriv', auth_protocol: 'sha' }), 'noAuthNoPriv sin autenticación');
  assert.ok(!ok({ version: '3', user_name: 'u', level: 'authNoPriv', auth_protocol: 'sha', priv_protocol: 'des' }), 'authNoPriv sin privacidad');
  assert.ok(!ok({ version: '3', user_name: 'u', level: 'authPriv', auth_protocol: 'sha' }), 'authPriv exige privacidad');
  assert.ok(!ok({ version: '2c', secret_blob: Buffer.alloc(0) }), 'secreto vacío');
  assert.ok(!ok({ version: '2c', secret_blob: 'texto' }), 'el secreto es BLOB (STRICT)');
  insertCredential(db, ids.net, { version: '2c' }, 'Switches');
  assert.ok(!ok({ version: '2c' }, 'switches'), 'nombre único por red, sin distinguir mayúsculas');
  db.prepare('DELETE FROM networks WHERE id = ?').run(ids.net);
  assert.equal(count(db, 'snmp_credentials'), 0);
  db.close();
});

test('migración v6: actualiza una base 1.3.0 (v5) con datos; línea base, eventos y programaciones', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-v6-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 5) });
  const ids = seed(db);
  insertCredential(db, ids.net, { version: '2c' });
  const tables = ['networks', 'discovery_runs', 'observations', 'devices', 'device_evidence', 'findings', 'plans', 'activity_log', 'snmp_credentials'];
  const before = Object.fromEntries(tables.map((x) => [x, count(db, x)]));
  const logRows = db.prepare('SELECT * FROM activity_log ORDER BY id').all().map((r) => ({ ...r }));
  db.close();

  db = openDatabase(file);
  assert.equal(currentSchemaVersion(db), MIGRATIONS.at(-1).version);
  assert.deepEqual(Object.fromEntries(tables.map((x) => [x, count(db, x)])), before);
  assert.deepEqual(db.prepare('SELECT * FROM activity_log ORDER BY id').all().map((r) => ({ ...r })), logRows);
  assert.equal(db.prepare('SELECT schedule_id FROM discovery_runs WHERE id = ?').get(ids.runId).schedule_id, null, 'los relevamientos anteriores son manuales');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const names = db.prepare(`SELECT name FROM sqlite_schema WHERE type IN ('index', 'trigger')`).all().map((r) => r.name);
  for (const n of ['idx_activity_log_at', 'activity_log_immutable', 'idx_monitor_events_network', 'idx_monitor_schedules_network']) assert.ok(names.includes(n), n);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE name GLOB '*_v6'`).get().n, 0, 'sin tablas temporales');
  assert.throws(() => db.prepare(`UPDATE activity_log SET action = 'export'`).run(), /no se modifica/);

  // Restricciones.
  const ins = (sql, ...p) => attempt(db, () => db.prepare(sql).run(...p));
  assert.ok(ins(`INSERT INTO baseline_devices (network_id, identity, approved_at) VALUES (?, 'mac:aa:bb:cc:00:11:22', ?)`, ids.net, NOW));
  assert.ok(!ins(`INSERT INTO baseline_devices (network_id, identity, approved_at) VALUES (?, '192.168.1.20', ?)`, ids.net, NOW), 'identidad con prefijo');
  db.prepare(`INSERT INTO baseline_devices (network_id, identity, approved_at) VALUES (?, 'ip:192.168.1.20', ?)`).run(ids.net, NOW);
  assert.ok(!ins(`INSERT INTO baseline_devices (network_id, identity, approved_at) VALUES (?, 'ip:192.168.1.20', ?)`, ids.net, NOW), 'única por red');
  insertEvent(db, ids.net, { fingerprint: 'unico' });
  assert.ok(!attempt(db, () => insertEvent(db, ids.net, { fingerprint: 'unico' })), 'fingerprint único por red');
  assert.ok(!attempt(db, () => insertSchedule(db, ids.net, { interval: 59 })), 'intervalo mínimo 60 minutos (M-D3)');
  assert.ok(!attempt(db, () => insertSchedule(db, ids.net, { by: '  ' })), 'autorización obligatoria');
  const sched = insertSchedule(db, ids.net);
  db.prepare('UPDATE discovery_runs SET schedule_id = ? WHERE id = ?').run(sched, ids.runId);
  db.prepare('DELETE FROM monitor_schedules WHERE id = ?').run(sched);
  assert.equal(db.prepare('SELECT schedule_id FROM discovery_runs WHERE id = ?').get(ids.runId).schedule_id, null, 'borrar la programación no borra sus relevamientos');

  // Borrar la red borra la línea base, los eventos y las programaciones.
  insertSchedule(db, ids.net);
  db.prepare('DELETE FROM networks WHERE id = ?').run(ids.net);
  for (const table of ['baseline_devices', 'monitor_events', 'monitor_schedules']) assert.equal(count(db, table), 0, table);
  db.close();
});

test('migración v8: actualiza una base 1.5.0 (v7) con datos; credenciales de API, huellas TLS y discrepancias', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-topo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 7) });
  const ids = seed(db);
  insertCredential(db, ids.net, { version: '2c' });
  db.prepare(`INSERT INTO observations (run_id, observed_at, method, ip, data_json) VALUES (?, ?, 'snmp', '10.0.0.2', '{"system":{"name":"sw"}}')`).run(ids.runId, NOW);
  db.prepare(`INSERT INTO activity_log (at, network_id, action, detail_json) VALUES (?, ?, 'report-generated', '{}')`).run(NOW, ids.net);
  const tables = ['networks', 'discovery_runs', 'observations', 'devices', 'device_evidence', 'findings', 'plans', 'activity_log', 'snmp_credentials'];
  const before = Object.fromEntries(tables.map((x) => [x, count(db, x)]));
  const obsRows = db.prepare('SELECT * FROM observations ORDER BY id').all().map((r) => ({ ...r }));
  const logRows = db.prepare('SELECT * FROM activity_log ORDER BY id').all().map((r) => ({ ...r }));
  db.close();

  db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 8) });
  assert.equal(currentSchemaVersion(db), 8);
  assert.deepEqual(Object.fromEntries(tables.map((x) => [x, count(db, x)])), before);
  assert.deepEqual(db.prepare('SELECT * FROM observations ORDER BY id').all().map((r) => ({ ...r })), obsRows, 'las observaciones quedan iguales');
  assert.deepEqual(db.prepare('SELECT * FROM activity_log ORDER BY id').all().map((r) => ({ ...r })), logRows);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const names = db.prepare(`SELECT name FROM sqlite_schema WHERE type IN ('index', 'trigger')`).all().map((r) => r.name);
  for (const n of ['idx_observations_run', 'idx_observations_ip', 'observations_immutable', 'idx_activity_log_at', 'activity_log_immutable', 'idx_api_credentials_network']) assert.ok(names.includes(n), n);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE name GLOB '*_v8'`).get().n, 0, 'sin tablas temporales');
  assert.throws(() => db.prepare(`UPDATE observations SET ip = '1.1.1.1'`).run(), /no se modifican/);
  assert.ok(attempt(db, () => db.prepare(`INSERT INTO observations (run_id, observed_at, method, data_json) VALUES (?, ?, 'api', '{}')`).run(ids.runId, NOW)), 'método api');

  // api_credentials: usuario solo con «basic», nombre único por red, secreto obligatorio, adaptador con id válido.
  const apiOk = (c) => attempt(db, () => insertApiCredential(db, ids.net, c));
  assert.ok(apiOk({ auth_kind: 'token' }));
  assert.ok(apiOk({ auth_kind: 'basic', user_name: 'lector', port: 3443 }));
  assert.ok(!apiOk({ auth_kind: 'basic' }), 'basic sin usuario');
  assert.ok(!apiOk({ auth_kind: 'basic', user_name: '  ' }), 'basic con usuario vacío');
  assert.ok(!apiOk({ auth_kind: 'token', user_name: 'lector' }), 'token con usuario');
  assert.ok(!apiOk({ port: 0 }));
  assert.ok(!apiOk({ port: 70000 }));
  assert.ok(!apiOk({ adapter: 'Juniper SRX' }), 'id de adaptador inválido');
  assert.ok(!apiOk({ secret_blob: Buffer.alloc(0) }), 'sin secreto');
  insertApiCredential(db, ids.net, { name: 'SRX lectura' });
  assert.ok(!apiOk({ name: 'srx LECTURA' }), 'nombre único por red, sin distinguir mayúsculas');

  // tls_pins: huella SHA-256 en hexadecimal (minúsculas), única por red, IP y puerto.
  const pin = (sha256, port = 443) => attempt(db, () => db.prepare('INSERT INTO tls_pins (network_id, ip, port, sha256, accepted_at) VALUES (?, ?, ?, ?, ?)').run(ids.net, '10.0.0.1', port, sha256, NOW));
  const good = 'a'.repeat(64);
  assert.ok(pin(good));
  assert.ok(!pin('A'.repeat(64)), 'mayúsculas');
  assert.ok(!pin('g'.repeat(64)), 'no hexadecimal');
  assert.ok(!pin('a'.repeat(63)), 'largo');
  assert.ok(!pin(good, 0), 'puerto');
  db.prepare('INSERT INTO tls_pins (network_id, ip, port, sha256, accepted_at) VALUES (?, ?, ?, ?, ?)').run(ids.net, '10.0.0.1', 443, good, NOW);
  assert.ok(!pin('b'.repeat(64)), 'una huella por red, IP y puerto');

  // intel_discrepancies: huella única por red.
  insertDiscrepancy(db, ids.net, { fingerprint: 'unica' });
  assert.ok(!attempt(db, () => insertDiscrepancy(db, ids.net, { fingerprint: 'unica' })), 'huella única por red');

  // Borrar la red borra sus credenciales de API, huellas y discrepancias.
  db.prepare('DELETE FROM networks WHERE id = ?').run(ids.net);
  for (const table of ['api_credentials', 'tls_pins', 'intel_discrepancies']) assert.equal(count(db, table), 0, table);
  db.close();
});

test('migración v9: actualiza una base 1.6.0 (v8) con datos; consultas por API (A-D1)', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-v9-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 8) });
  const ids = seed(db);
  const sched = insertSchedule(db, ids.net);
  db.prepare('UPDATE discovery_runs SET schedule_id = ? WHERE id = ?').run(sched, ids.runId);
  db.prepare(`INSERT INTO observations (run_id, observed_at, method, ip, data_json) VALUES (?, ?, 'snmp', '10.0.0.2', '{"system":{"name":"sw"}}')`).run(ids.runId, NOW);
  const tables = ['networks', 'discovery_runs', 'observations', 'devices', 'device_evidence', 'findings', 'plans', 'proposal_versions', 'monitor_schedules', 'activity_log'];
  const before = Object.fromEntries(tables.map((x) => [x, count(db, x)]));
  const runRows = db.prepare('SELECT * FROM discovery_runs ORDER BY id').all().map((r) => ({ ...r }));
  db.close();

  db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 9) });
  assert.equal(currentSchemaVersion(db), 9);
  assert.deepEqual(Object.fromEntries(tables.map((x) => [x, count(db, x)])), before);
  assert.deepEqual(db.prepare('SELECT * FROM discovery_runs ORDER BY id').all().map((r) => ({ ...r })), runRows, 'las corridas quedan iguales, con su programación');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const names = db.prepare(`SELECT name FROM sqlite_schema WHERE type IN ('index', 'trigger')`).all().map((r) => r.name);
  assert.ok(names.includes('idx_discovery_runs_network'));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE name GLOB '*_v9'`).get().n, 0, 'sin tablas temporales');

  // El tipo nuevo y nada más.
  const insRun = (kind) => attempt(db, () => db.prepare(`INSERT INTO discovery_runs (network_id, kind, started_at, duration_ms, status, scope_json, address_count, methods_json, authorized_by, details_json) VALUES (?, ?, ?, 1, 'completed', '[]', 1, '["api"]', 'Responsable TI', '{}')`).run(ids.net, kind, NOW));
  assert.ok(insRun('api'));
  assert.ok(!insRun('rest'));
  // Las claves foráneas hacia discovery_runs siguen funcionando: borrar la corrida borra sus observaciones y suelta las referencias.
  db.prepare('DELETE FROM discovery_runs WHERE id = ?').run(ids.runId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM observations WHERE run_id = ?').get(ids.runId).n, 0);
  assert.equal(db.prepare('SELECT based_on_run_id FROM proposal_versions').get().based_on_run_id, null);
  // Y la de la programación: borrarla deja la corrida sin programación.
  const other = Number(db.prepare(`INSERT INTO discovery_runs (network_id, kind, started_at, duration_ms, status, scope_json, address_count, methods_json, authorized_by, details_json) VALUES (?, 'api', ?, 1, 'completed', '[]', 1, '["api"]', 'Responsable TI', '{}')`).run(ids.net, NOW).lastInsertRowid);
  const sched2 = insertSchedule(db, ids.net);
  db.prepare('UPDATE discovery_runs SET schedule_id = ? WHERE id = ?').run(sched2, other);
  db.prepare('DELETE FROM monitor_schedules WHERE id = ?').run(sched2);
  assert.equal(db.prepare('SELECT schedule_id FROM discovery_runs WHERE id = ?').get(other).schedule_id, null);
  db.close();
});

test('migración v10: el VDOM de las credenciales de API, sin tocar las que ya había (15.9.2)', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-v10-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 9) });
  const ids = seed(db);
  const before = insertApiCredential(db, ids.net, { name: 'SRX', auth_kind: 'basic', user_name: 'lector', port: 3443 });
  const rows = db.prepare('SELECT * FROM api_credentials ORDER BY id').all().map((r) => ({ ...r }));
  db.close();

  db = openDatabase(file);
  assert.equal(currentSchemaVersion(db), 10);
  assert.deepEqual(db.prepare('SELECT * FROM api_credentials ORDER BY id').all().map((r) => ({ ...r })), rows.map((r) => ({ ...r, vdom: null })), 'las credenciales quedan iguales, sin VDOM');
  assert.equal(db.prepare('SELECT vdom FROM api_credentials WHERE id = ?').get(before).vdom, null);
  const setVdom = (v) => attempt(db, () => db.prepare('UPDATE api_credentials SET vdom = ? WHERE id = ?').run(v, before));
  assert.ok(setVdom('root'));
  assert.ok(setVdom('sede_2-norte'));
  assert.ok(setVdom(null));
  assert.ok(!setVdom(''), 'vacío');
  assert.ok(!setVdom('dos palabras'), 'espacios');
  assert.ok(!setVdom('a'.repeat(32)), 'más de 31');
  assert.ok(!setVdom('vdom;x'), 'otros caracteres');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
