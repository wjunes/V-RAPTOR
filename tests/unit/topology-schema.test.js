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

test('actualiza una base 1.1.0 (v3) a v4 sin perder datos', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vraptor-topo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'v.db');
  let db = openDatabase(file, { migrations: MIGRATIONS.filter((m) => m.version <= 3) });
  db.prepare(`INSERT INTO diagnostics (started_at, duration_ms, tool, status, details_json) VALUES (?, 10, 'ping', 'completed', '{}')`).run(NOW);
  db.close();

  db = openDatabase(file);
  assert.equal(currentSchemaVersion(db), 4);
  assert.equal(count(db, 'diagnostics'), 1);
  for (const table of ['networks', 'discovery_runs', 'observations', 'segments', 'devices', 'device_evidence', 'links', 'segment_profiles', 'proposals', 'proposal_versions', 'findings', 'plans', 'activity_log']) {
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
