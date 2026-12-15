/**
 * Relevamiento (fase 12, bloque 3) con las herramientas REALES del sistema:
 *  - Tabla de vecinos: comparada con una fuente independiente del mismo sistema
 *    (Windows: ARP.EXE, que usa GetIpNetTable; Linux: /proc/net/arp). Solo lectura, sin tráfico.
 *  - Ping de un eco a 127.0.0.1 (PING.EXE / iputils).
 *  - Servicio completo contra 127.0.0.1 con base en memoria: autorización, corrida guardada,
 *    cancelación y rechazos antes de generar tráfico.
 * Nada sale de este equipo. Los resultados de la tabla de vecinos dependen de la red en la
 * que se ejecute la prueba: se comparan fuentes, no se esperan valores fijos.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createSafeExec, systemTools } from '../../src/platform/safe-exec.js';
import { createNeighborReader } from '../../src/services/topology/neighbors.js';
import { JobManager } from '../../src/main/jobs.js';
import { createPingOnce, createTopologyService } from '../../src/main/topology.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';

const isWindows = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const realTools = isWindows || isLinux;
const normMac = (m) => m.toUpperCase().replace(/-/g, ':');

/** IPv4 → MAC según la fuente independiente del sistema. */
function independentArpTable() {
  const table = new Map();
  if (isWindows) {
    const exe = path.win32.join(process.env.SystemRoot, 'System32', 'ARP.EXE');
    const out = execFileSync(exe, ['-a'], { encoding: 'latin1', windowsHide: true });
    for (const m of out.matchAll(/^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s/gim)) table.set(m[1], normMac(m[2]));
  } else {
    for (const line of readFileSync('/proc/net/arp', 'utf8').split('\n').slice(1)) {
      const [ip, , flags, mac] = line.trim().split(/\s+/);
      if (ip && (parseInt(flags, 16) & 0x2) !== 0) table.set(ip, normMac(mac));
    }
  }
  return table;
}

test('tabla de vecinos real coincide con la fuente independiente del sistema', { skip: !realTools && 'requiere Windows o Linux', timeout: 60000 }, async () => {
  const exec = createSafeExec({ tools: systemTools() });
  const started = Date.now();
  const { entries, errors } = await createNeighborReader({ exec })();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 20000, `la lectura tardó ${elapsed} ms`);
  assert.deepEqual(errors, []);
  for (const e of entries) {
    assert.match(e.mac, /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/);
    assert.ok([4, 6].includes(e.family));
  }

  const arp = independentArpTable();
  const v4 = entries.filter((e) => e.family === 4);
  if (v4.length === 0) {
    // Sin vecinos IPv4 resueltos (equipo sin red): la otra fuente tampoco debe tener entradas unicast.
    const unicast = [...arp].filter(([ip, mac]) => !ip.endsWith('.255') && !ip.startsWith('224.') && !ip.startsWith('239.') && mac !== 'FF:FF:FF:FF:FF:FF' && (parseInt(mac.slice(0, 2), 16) & 1) === 0);
    assert.deepEqual(unicast.filter(([, mac]) => mac !== '00:00:00:00:00:00'), [], 'ARP tiene entradas que el lector no devolvió');
    return;
  }
  // La tabla cambia entre lecturas: se exige coincidencia en las IP presentes en ambas
  // y que casi todas las del lector estén en la otra fuente.
  const both = v4.filter((e) => arp.has(e.ip));
  for (const e of both) assert.equal(e.mac, arp.get(e.ip), `MAC de ${e.ip}`);
  assert.ok(both.length >= Math.ceil(v4.length * 0.8), `${both.length} de ${v4.length} vecinos IPv4 están en la fuente independiente`);
});

test('ping de un eco a 127.0.0.1 con la herramienta del sistema', { skip: !realTools && 'requiere Windows o Linux', timeout: 30000 }, async () => {
  const pingOnce = createPingOnce({ exec: createSafeExec({ tools: systemTools() }) });
  const r = await pingOnce('127.0.0.1', { timeoutMs: 1000 });
  assert.equal(r.reply, true);
  assert.ok(Number.isFinite(r.timeMs) && r.timeMs >= 0, `tiempo ${r.timeMs}`);
  assert.ok(Number.isInteger(r.ttl) && r.ttl > 0, `TTL ${r.ttl}`);
});

function setup({ snapshot = { primaryIndex: null, adapters: [] }, now, fdbStaleDays } = {}) {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const events = [];
  const saved = new Map();
  const service = createTopologyService({
    exec: createSafeExec({ tools: realTools ? systemTools() : {} }),
    jobs: new JobManager({ maxConcurrent: 1 }),
    repo,
    networkInfo: { getSnapshot: async () => snapshot },
    broadcast: (channel, payload) => events.push({ channel, ...payload }),
    ...(now ? { now } : {}),
    ...(fdbStaleDays ? { fdbStaleDays } : {}),
    // Exportaciones sin diálogo: se guardan en memoria.
    chooseSavePath: async ({ defaultName }) => defaultName,
    writeFile: async (file, data) => void saved.set(file, String(data)),
    renderPdf: async (html) => html,
    // Loopback solo en pruebas; la tabla de vecinos y el DNS son dobles (127.0.0.1 no está en ARP).
    testOverrides: { allowLoopback: true, readNeighbors: async () => ({ entries: [], errors: [] }), reverseLookup: async () => [], limits: { spacingMs: 0 } },
  });
  const finished = (jobId) =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const f = events.find((e) => e.type === 'finished' && e.jobId === jobId);
        if (f && !service.getState().running) {
          clearInterval(t);
          resolve(f);
        }
      }, 20);
    });
  return { db, repo, service, events, finished, saved };
}

const AUTH = { by: 'Prueba de integración', note: 'sin tráfico externo', confirmed: true };

test('servicio: relevamiento de 127.0.0.1 de punta a punta, con la autorización registrada', { skip: !realTools && 'requiere Windows o Linux', timeout: 60000 }, async () => {
  const { repo, service, events, finished } = setup();
  const net = service.createNetwork({ name: 'Integración', client: null, location: null, notes: null });
  const { jobId, addressCount } = await service.start({ networkId: net.id, scope: ['127.0.0.1'], methods: { icmp: true, tcp: true, dns: true }, authorization: AUTH, confirmRouted: false });
  assert.equal(addressCount, 1);
  await assert.rejects(service.start({ networkId: net.id, scope: ['127.0.0.1'], methods: { icmp: true, tcp: false, dns: false }, authorization: AUTH, confirmRouted: false }), /en curso/);
  assert.throws(() => service.deleteNetwork({ id: net.id }), /en curso/);

  const f = await finished(jobId);
  assert.equal(f.status, 'completed', JSON.stringify(f.error));
  assert.equal(f.deviceCount, 1);
  assert.ok(events.some((e) => e.type === 'progress' && e.data.stage === 'tcp'));

  const [device] = service.listDevices({ networkId: net.id });
  assert.equal(device.ip, '127.0.0.1');
  assert.equal(device.icmp.reply, true);
  const [run] = service.listRuns({ networkId: net.id });
  assert.deepEqual([run.status, run.authorizedBy, run.authorizationNote, run.methods], ['completed', AUTH.by, AUTH.note, ['passive', 'icmp', 'tcp', 'dns']]);
  assert.deepEqual(run.details.stagesDone, ['passive', 'icmp', 'neighbors', 'tcp', 'dns']);
  assert.equal(run.details.ports.length, 12);
  const actions = repo.listActivity(net.id).map((a) => a.action);
  assert.deepEqual(actions.slice(0, 2), ['run-finished', 'run-authorized']);
});

test('servicio: la cancelación guarda la corrida como cancelada y libera el servicio', { skip: !realTools && 'requiere Windows o Linux', timeout: 60000 }, async () => {
  const { service, finished } = setup();
  const net = service.createNetwork({ name: 'Cancelación', client: null, location: null, notes: null });
  const { jobId } = await service.start({ networkId: net.id, scope: ['127.0.0.1-127.0.0.200'], methods: { icmp: true, tcp: false, dns: false }, authorization: AUTH, confirmRouted: false });
  assert.equal(service.cancel(jobId).cancelled, true);
  const f = await finished(jobId);
  assert.equal(f.status, 'cancelled');
  const [run] = service.listRuns({ networkId: net.id });
  assert.equal(run.status, 'cancelled');
  assert.ok(run.details.stats.addressesProbed < 200, `se detuvo (${run.details.stats.addressesProbed} direcciones)`);
  assert.equal(service.getState().running, null);
});

test('servicio: rechaza antes de generar tráfico (sin autorización, público, enrutado sin confirmar, red inexistente)', async () => {
  const snapshot = { primaryIndex: 1, adapters: [{ index: 1, name: 'Wi-Fi', type: 'wifi', status: 'up', mac: null, ipv4: [{ address: '192.168.0.6', prefixLength: 24 }], gateways: { ipv4: ['192.168.0.1'] } }] };
  const { repo, service, events } = setup({ snapshot });
  const net = service.createNetwork({ name: 'Rechazos', client: null, location: null, notes: null });
  const base = { networkId: net.id, scope: ['192.168.0.0/24'], methods: { icmp: true, tcp: true, dns: true }, authorization: AUTH, confirmRouted: false };
  await assert.rejects(service.start({ ...base, authorization: { ...AUTH, confirmed: false } }), /autoriz/);
  await assert.rejects(service.start({ ...base, authorization: { ...AUTH, by: '  ' } }), /autoriz/);
  await assert.rejects(service.start({ ...base, scope: ['8.8.8.0/29'] }), /fuera de las redes privadas/);
  await assert.rejects(service.start({ ...base, scope: ['10.0.0.0/21'] }), /máximo es 1024/);
  await assert.rejects(service.start({ ...base, scope: ['10.1.1.1'] }), /confirme/);
  await assert.rejects(service.start({ ...base, networkId: 999 }), /no existe/);
  assert.equal(events.length, 0, 'no se emitió ningún evento');
  assert.equal(service.getState().running, null);
  assert.deepEqual(repo.listActivity(net.id).map((a) => a.action), ['network-created'], 'ninguna autorización registrada');

  const preview = await service.previewScope({ scope: ['10.1.1.1', '192.168.0.10-20'] });
  assert.deepEqual([preview.ok, preview.routed, preview.addressCount], [true, true, 12]);
  assert.ok(preview.entries.every((e) => !('span' in e)));
});

/** Abre un servidor TCP en el primer puerto libre de la lista (en 127.0.0.1). */
async function listenOnFree(ports) {
  const net = await import('node:net');
  for (const port of ports) {
    const server = net.createServer((s) => s.destroy());
    const ok = await new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) return { port, close: () => new Promise((r) => server.close(r)) };
  }
  return null;
}

test('comparación (fase 13): dos relevamientos reales de 127.0.0.1 con un servicio abierto entre ambos', { skip: !realTools && 'requiere Windows o Linux', timeout: 90000 }, async (t) => {
  const { service, finished } = setup();
  const net = service.createNetwork({ name: 'Comparación', client: null, location: null, notes: null });
  const base = { networkId: net.id, scope: ['127.0.0.1'], methods: { icmp: true, tcp: true, dns: false }, authorization: AUTH, confirmRouted: false };
  assert.deepEqual(service.compareRuns({ networkId: net.id }).available, false, 'con menos de dos relevamientos no hay comparación');

  const first = await service.start(base);
  assert.equal((await finished(first.jobId)).status, 'completed');
  // Un puerto del relevamiento que estaba libre (cerrado) en el primero.
  const server = await listenOnFree([9100, 8443, 631, 8080, 5060]);
  if (!server) return t.skip('ningún puerto de prueba libre en 127.0.0.1');
  try {
    const second = await service.start(base);
    assert.equal((await finished(second.jobId)).status, 'completed');
  } finally {
    await server.close();
  }

  const res = service.compareRuns({ networkId: net.id });
  assert.equal(res.available, true);
  assert.equal(res.comparability.comparable, true);
  const opened = res.changes.find((c) => c.kind === 'ports-opened');
  assert.ok(opened, JSON.stringify(res.changes));
  assert.ok(opened.ports.includes(server.port), `puerto ${server.port} en ${opened.ports}`);
  assert.equal(opened.device.ip, '127.0.0.1');
  assert.ok(!res.changes.some((c) => c.kind === 'new' || c.kind === 'missing'), 'el mismo equipo en los dos');

  const [after, before] = service.listRuns({ networkId: net.id });
  const explicit = service.compareRuns({ networkId: net.id, beforeRunId: after.id, afterRunId: before.id });
  assert.deepEqual([explicit.before.id, explicit.after.id], [before.id, after.id], 'se ordenan por fecha');
  assert.throws(() => service.compareRuns({ networkId: net.id, beforeRunId: before.id, afterRunId: before.id }), /distintos/);
  assert.throws(() => service.compareRuns({ networkId: net.id, beforeRunId: before.id, afterRunId: 9999 }), /no existe/);
});

test('repositorio (fase 13): lectura SNMP de un momento (M-D6) e identidades vistas antes', () => {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const net = repo.createNetwork({ name: 'Momentos' });
  const snmpRun = (startedAt, observedAt, name) =>
    repo.saveRun(
      { networkId: net.id, kind: 'snmp', startedAt, durationMs: 1000, status: 'completed', scope: [], addressCount: 1, methods: ['snmp'], authorizedBy: 'Prueba', details: { targets: [] } },
      { observations: [{ observedAt, method: 'snmp', ip: '10.0.0.2', mac: null, hostname: null, data: { system: { name } } }] },
    );
  snmpRun('2026-12-11T09:00:00.000Z', '2026-12-11T09:00:01.000Z', 'antes');
  snmpRun('2026-12-11T10:30:00.000Z', '2026-12-11T10:30:01.000Z', 'media-hora-despues');
  snmpRun('2026-12-11T14:00:00.000Z', '2026-12-11T14:00:01.000Z', 'mucho-despues');
  const at = (iso) => repo.listSnmpReadings(net.id, { at: iso, graceMs: 3600000 }).map((r) => r.data.system.name);
  assert.deepEqual(at('2026-12-11T10:00:00.000Z'), ['antes'], 'la última anterior tiene prioridad');
  assert.deepEqual(at('2026-12-11T08:00:00.000Z'), [], 'nada antes ni dentro de la hora');
  assert.deepEqual(at('2026-12-11T08:45:00.000Z'), ['antes'], 'la primera dentro de la hora siguiente');
  assert.deepEqual(repo.listSnmpReadings(net.id).map((r) => r.data.system.name), ['mucho-despues'], 'sin momento: la última');

  const disc = (startedAt, obs) => repo.saveRun({ networkId: net.id, kind: 'discovery', startedAt, durationMs: 1000, status: 'completed', scope: [], addressCount: 1, methods: ['passive'], authorizedBy: 'Prueba', details: {} }, { observations: obs });
  disc('2026-12-11T09:00:00.000Z', [{ observedAt: '2026-12-11T09:00:00.000Z', method: 'neighbor', ip: '10.0.0.5', mac: 'AA:AA:AA:AA:AA:05', hostname: null, data: {} }]);
  disc('2026-12-11T12:00:00.000Z', [{ observedAt: '2026-12-11T12:00:00.000Z', method: 'icmp', ip: '10.0.0.6', mac: null, hostname: null, data: { reply: true } }]);
  const seen = repo.listSeenIdentities(net.id, '2026-12-11T12:00:00.000Z');
  assert.deepEqual([[...seen.macs], [...seen.ips]], [['AA:AA:AA:AA:AA:05'], ['10.0.0.5']]);
});

test('eventos y línea base (fase 13, 13.2): al terminar un relevamiento completo se guardan los cambios a revisar', { skip: !realTools && 'requiere Windows o Linux', timeout: 120000 }, async (t) => {
  const { repo, service, finished, saved } = setup();
  const net = service.createNetwork({ name: 'Eventos', client: null, location: null, notes: null });
  const base = { networkId: net.id, scope: ['127.0.0.1'], methods: { icmp: true, tcp: true, dns: false }, authorization: AUTH, confirmRouted: false };
  const go = async () => {
    const { jobId } = await service.start(base);
    const f = await finished(jobId);
    assert.equal(f.status, 'completed');
    return f;
  };

  const f1 = await go();
  assert.equal(f1.monitor, null, 'sin relevamiento anterior no hay eventos');
  const [first] = service.listRuns({ networkId: net.id });

  // Línea base desde el primer relevamiento.
  const approved = service.approveBaseline({ networkId: net.id, runId: first.id, note: 'equipo de prueba' });
  assert.equal(approved.added, 1);
  assert.deepEqual(approved.baseline.map((b) => [b.identity, b.note]), [['ip:127.0.0.1', 'equipo de prueba']]);
  assert.equal(service.approveBaseline({ networkId: net.id, all: true }).added, 0, 'lo ya aprobado no se duplica');
  assert.throws(() => service.approveBaseline({ networkId: net.id }), /Indique qué aprobar/);
  assert.throws(() => service.approveBaseline({ networkId: net.id, deviceIds: [9999] }), /no existe/);

  // Un servicio de administración nuevo entre relevamientos (puertos que la regla manda revisar).
  const server = await listenOnFree([8443, 8080, 5060]);
  if (!server) return t.skip('ningún puerto de administración libre en 127.0.0.1');
  let f2;
  try {
    f2 = await go();
  } finally {
    await server.close();
  }
  assert.ok(f2.monitor && f2.monitor.created >= 1, JSON.stringify(f2.monitor));
  const { events, counts } = service.listEvents({ networkId: net.id });
  const ev = events.find((e) => e.kind === 'ports-opened');
  assert.ok(ev, JSON.stringify(events));
  assert.ok(ev.detail.ports.includes(server.port));
  assert.equal(ev.detail.device.approved, true, 'el equipo está en la línea base');
  assert.equal(ev.status, 'new');
  assert.equal(counts.new, events.length);
  // Inventario (13.3): línea base y cambios de la última comparación; resumen para el Panel.
  const [dev] = service.listDevices({ networkId: net.id });
  assert.equal(dev.monitor.approved, true);
  assert.ok(dev.monitor.changes.some((c) => c.kind === 'ports-opened' && c.review), JSON.stringify(dev.monitor));
  const summary = service.getMonitorSummary();
  assert.deepEqual(summary.byNetwork.find((x) => x.networkId === net.id)?.count, counts.new);
  assert.ok(summary.total >= counts.new);
  const map = service.getMap({ networkId: net.id, filter: { types: null, segments: null, unknownOnly: true } });
  assert.ok(!map.model.nodes.some((n) => n.ip === '127.0.0.1'), 'aprobado: no aparece con «solo desconocidos»');

  // El estado se conserva si el mismo cambio vuelve a aparecer.
  const marked = service.setEventStatus({ id: ev.id, status: 'expected', note: '  servicio de prueba  ' });
  assert.deepEqual([marked.status, marked.statusNote], ['expected', 'servicio de prueba']);
  const [after, before] = service.listRuns({ networkId: net.id });
  repo.syncEvents(net.id, { beforeRunId: before.id, afterRunId: after.id }, [{ kind: ev.kind, identity: ev.identity, certainty: ev.certainty, fingerprint: ev.fingerprint, detail: ev.detail }]);
  assert.equal(service.listEvents({ networkId: net.id, status: 'expected' }).events[0].id, ev.id);
  assert.throws(() => service.setEventStatus({ id: 9999, status: 'reviewed' }), /no existe/);

  // Exportaciones (13.5): la comparación de los dos relevamientos y la línea base.
  const md = await service.exportComparison({ networkId: net.id, beforeRunId: before.id, afterRunId: after.id, format: 'markdown', anonymize: false });
  assert.equal(md.saved, true);
  const mdText = saved.get(md.fileName);
  assert.match(md.fileName, /^v-raptor-cambios-Eventos-\d{4}-\d{2}-\d{2}\.md$/);
  assert.ok(mdText.includes('Puertos abiertos nuevos') && mdText.includes(String(server.port)), mdText);
  const json = JSON.parse(saved.get((await service.exportComparison({ networkId: net.id, beforeRunId: before.id, afterRunId: after.id, format: 'json', anonymize: true })).fileName));
  assert.deepEqual([json.network, json.anonymized, json.rows.some((r) => r.Cambio === 'Puertos abiertos nuevos')], ['Red (anonimizada)', true, true]);
  await assert.rejects(service.exportComparison({ networkId: net.id, beforeRunId: before.id, afterRunId: before.id, format: 'csv', anonymize: false }), /distintos/);
  const bl = await service.exportTable({ networkId: net.id, kind: 'baseline', proposalId: null, version: null, format: 'csv', anonymize: false });
  assert.match(saved.get(bl.fileName), /ip:127\.0\.0\.1,127\.0\.0\.1,.*equipo de prueba/);
  // Seguridad con lo del monitoreo: el análisis corre con la línea base y la comparación.
  assert.ok(Array.isArray(service.getSecurity({ networkId: net.id }).findings));
  const exportsLogged = repo.listActivity(net.id).filter((a) => a.action === 'export').map((a) => a.detail.what);
  assert.ok(exportsLogged.includes('cambios') && exportsLogged.includes('linea-base'), exportsLogged.join(','));

  const removed = service.removeBaseline({ networkId: net.id, identities: ['ip:127.0.0.1'] });
  assert.deepEqual([removed.removed, removed.baseline.length], [1, 0]);
  const actions = repo.listActivity(net.id).map((a) => a.action);
  assert.ok(actions.includes('baseline-approved') && actions.includes('baseline-removed'), actions.join(','));
});

test('programación (fase 13, 13.4): corridas con un reloj falso, postergación, batería, pausa y vencimiento', { skip: !realTools && 'requiere Windows o Linux', timeout: 120000 }, async () => {
  let clock = new Date('2026-12-11T12:00:00.000Z');
  const later = (min) => (clock = new Date(clock.getTime() + min * 60_000));
  const { repo, service, finished, events } = setup({ now: () => clock });
  const net = service.createNetwork({ name: 'Programada', client: null, location: null, notes: null });
  const { jobId } = await service.start({ networkId: net.id, scope: ['127.0.0.1'], methods: { icmp: true, tcp: false, dns: false }, authorization: AUTH, confirmRouted: false });
  assert.equal((await finished(jobId)).status, 'completed');
  const [ref] = service.listRuns({ networkId: net.id });
  const until = new Date(clock.getTime() + 6 * 3_600_000).toISOString();
  const input = { networkId: net.id, referenceRunId: ref.id, intervalMinutes: 60, validUntil: until, authorization: { by: 'Responsable (programación)', note: 'OT-1', confirmed: true } };

  await assert.rejects(service.createSchedule({ ...input, authorization: { ...input.authorization, confirmed: false } }), /autorización/);
  await assert.rejects(service.createSchedule({ ...input, referenceRunId: 9999 }), /no existe/);
  await assert.rejects(service.createSchedule({ ...input, validUntil: new Date(clock.getTime() + 91 * 86_400_000).toISOString() }), /90 días/);
  const sch = await service.createSchedule(input);
  assert.deepEqual([sch.status, sch.scope, sch.methods, sch.gatewayMac, sch.nextRunAt], ['active', ['127.0.0.1'], ['passive', 'icmp'], null, '2026-12-11T13:00:00.000Z']);
  await assert.rejects(service.createSchedule(input), /ya tiene una programación/);

  assert.deepEqual(await service.runSchedules(), [], 'todavía no le toca');
  later(61);
  assert.equal((await service.runSchedules({ busy: true }))[0].action, 'postponed');
  assert.equal(service.listSchedules({ networkId: net.id })[0].nextRunAt, '2026-12-11T13:00:00.000Z', 'postergada: no cambia la próxima corrida');
  const skipped = await service.runSchedules({ onBattery: true });
  assert.deepEqual([skipped[0].action, /batería/.test(skipped[0].reason)], ['skipped', true]);
  const afterSkip = service.listSchedules({ networkId: net.id })[0];
  assert.equal(afterSkip.nextRunAt, '2026-12-11T14:01:00.000Z');
  assert.equal(afterSkip.skips.length, 1);
  assert.ok(events.some((e) => e.kind === 'schedule' && e.type === 'skipped'));

  later(61);
  const [ran] = await service.runSchedules();
  assert.deepEqual([ran.action, ran.status], ['ran', 'completed'], JSON.stringify(ran));
  const run = repo.getRun(ran.runId);
  assert.deepEqual([run.scheduleId, run.authorizedBy, run.authorizationNote, run.methods], [sch.id, 'Responsable (programación)', 'OT-1', ['passive', 'icmp']]);
  assert.ok(events.some((e) => e.type === 'finished' && e.scheduleId === sch.id), 'los eventos de la corrida indican la programación');
  assert.ok(ran.monitor && !ran.monitor.error, 'se comparó con el anterior');
  assert.equal(service.getState().running, null);

  // Pausa y reanudación; el intervalo se puede cambiar, el alcance no (no hay forma de pedirlo).
  const paused = service.updateSchedule({ scheduleId: sch.id, status: 'paused' });
  assert.deepEqual([paused.status, paused.nextRunAt], ['paused', null]);
  later(120);
  assert.deepEqual(await service.runSchedules(), []);
  const resumed = service.updateSchedule({ scheduleId: sch.id, status: 'active' });
  assert.deepEqual([resumed.status, resumed.nextRunAt], ['active', '2026-12-11T17:02:00.000Z']);
  assert.throws(() => service.updateSchedule({ scheduleId: sch.id, intervalMinutes: 30 }), /1 hora/);
  later(120);
  const [gone] = await service.runSchedules();
  assert.equal(gone.action, 'expired', 'pasada la vigencia, vence sola');
  assert.throws(() => service.updateSchedule({ scheduleId: sch.id, status: 'active' }), /venció/);

  // Vencida, se puede crear otra; al pasar la vigencia vence sola.
  const second = await service.createSchedule({ ...input, validUntil: new Date(clock.getTime() + 2 * 3_600_000).toISOString() });
  later(24 * 60);
  const [exp] = await service.runSchedules();
  assert.equal(exp.action, 'expired');
  assert.equal(service.listSchedules({ networkId: net.id }).find((x) => x.id === second.id).status, 'expired');

  assert.deepEqual(service.deleteSchedule({ scheduleId: sch.id }), { deleted: true });
  assert.equal(repo.getRun(ran.runId).scheduleId, null, 'la corrida se conserva sin la programación');
  const actions = repo.listActivity(net.id, { limit: 200 }).map((a) => a.action);
  for (const a of ['schedule-created', 'schedule-updated', 'schedule-deleted', 'run-skipped']) assert.ok(actions.includes(a), `${a}: ${actions.join(',')}`);
});

test('correlación (fase 15, 15.6): discrepancias derivadas al leer y su estado guardado por huella', async () => {
  const { repo, service, saved: files } = setup({ fdbStaleDays: () => 30 });
  const net = service.createNetwork({ name: 'Correlación', client: null, location: null, notes: null });
  // Dos switches de muestra (sintéticos) que se ven por LLDP, con velocidades distintas en el enlace.
  const sw = (name, mac, otherMac, otherPort, speedMbps) => ({
    status: 'ok',
    tables: { ifTable: { status: 'ok', values: 3 }, lldpRemTable: { status: 'ok', values: 3 } },
    system: { name, descr: 'Switch de muestra', objectId: '1.3.6.1.4.1.99999.1', enterprise: 99999 },
    interfaces: [{ index: 1, name: `${name}-p1`, descr: null, alias: `Enlace ${name} sala Norte`, type: 6, adminStatus: 'up', operStatus: 'up', speedMbps, mac: null }],
    entities: [{ index: 1, containedIn: 0, class: 'chassis', descr: 'Chasis', name: 'Chasis', model: 'MS-1', serial: `SN-MUESTRA-${name}`, mfgName: 'Fabricante de muestra', softwareRev: '1.0' }],
    bridge: { address: mac, numPorts: 1, ports: [{ port: 1, ifIndex: 1 }] },
    lldp: {
      local: { chassisIdSubtype: 'macAddress', chassisId: mac, sysName: name },
      ports: [{ num: 1, id: `${name}-p1`, desc: null }],
      neighbors: [{ localPort: 1, remIndex: 1, chassisIdSubtype: 'macAddress', chassisId: otherMac, portIdSubtype: 'interfaceName', portId: otherPort, portDesc: null, sysName: null, sysDesc: null, capsSupported: [], capsEnabled: [], managementAddresses: [] }],
    },
  });
  repo.saveRun(
    { networkId: net.id, kind: 'snmp', startedAt: '2026-12-14T10:00:00.000Z', durationMs: 1000, status: 'completed', scope: [], addressCount: 2, methods: ['snmp'], authorizedBy: 'Prueba', details: { targets: [] } },
    { observations: [
      { observedAt: '2026-12-14T10:00:01.000Z', method: 'snmp', ip: '10.0.0.2', mac: null, hostname: null, data: sw('sw1', 'AA:00:00:00:01:00', 'AA:00:00:00:02:00', 'sw2-p1', 1000) },
      { observedAt: '2026-12-14T10:00:02.000Z', method: 'snmp', ip: '10.0.0.3', mac: null, hostname: null, data: sw('sw2', 'AA:00:00:00:02:00', 'AA:00:00:00:01:00', 'sw1-p1', 100) },
    ] },
  );
  const intel = service.getIntel({ networkId: net.id });
  assert.equal(intel.links.length, 1);
  assert.equal(intel.links[0].evidenceClass, 'corroborated', 'informado por los dos extremos');
  const [d] = intel.discrepancies;
  assert.equal(d.kind, 'link-speed-mismatch');
  assert.equal(d.status, 'open');

  const saved = service.setDiscrepancyStatus({ networkId: net.id, fingerprint: d.fingerprint, status: 'expected', note: '  enlace de respaldo  ' });
  assert.deepEqual([saved.status, saved.note], ['expected', 'enlace de respaldo']);
  assert.deepEqual([service.getIntel({ networkId: net.id }).discrepancies[0].status, service.getIntel({ networkId: net.id }).discrepancies[0].note], ['expected', 'enlace de respaldo']);
  service.setDiscrepancyStatus({ networkId: net.id, fingerprint: d.fingerprint, status: 'reviewed', note: null });
  assert.equal(service.getIntel({ networkId: net.id }).discrepancies[0].status, 'reviewed', 'se reemplaza, no se duplica');
  assert.throws(() => service.setDiscrepancyStatus({ networkId: net.id, fingerprint: 'link-speed-mismatch:inventada', status: 'reviewed', note: null }), /no existe/);
  assert.throws(() => service.getIntel({ networkId: 999 }), /no existe/);

  // 15.6.2: el inventario y el mapa reciben la correlación.
  const swDev = (ip) => ({ ip, mac: null, macRandom: false, hostname: null, type: 'switch', typeCertainty: 'probable', os: null, osCertainty: null, evidence: [] });
  repo.saveRun(
    { networkId: net.id, kind: 'discovery', startedAt: '2026-12-14T09:00:00.000Z', durationMs: 1000, status: 'completed', scope: [{ text: '10.0.0.0/29', kind: 'cidr', connected: false }], addressCount: 8, methods: ['icmp'], authorizedBy: 'Prueba', details: {} },
    { devices: [swDev('10.0.0.2'), swDev('10.0.0.3')] },
  );
  const devs = service.listDevices({ networkId: net.id });
  assert.equal(devs.length, 2);
  const sw1 = devs.find((x) => x.ip === '10.0.0.2');
  assert.ok(sw1.intel, 'el inventario trae lo leído por SNMP');
  assert.equal(sw1.intel.interfaces.length, 1);
  assert.equal(sw1.intel.interfaces[0].speedMbps, 1000);
  const map = service.getMap({ networkId: net.id, filter: { types: null, segments: null, layer: 'physical', observedVlan: null } });
  assert.deepEqual(map.model.intel, { discrepancies: 1, unknownPorts: 0 });
  const link = map.model.links.find((l) => l.source === 'lldp');
  assert.equal(link.evidenceClass, 'corroborated');
  assert.equal(link.discrepancies[0].status, 'reviewed');
  assert.match(map.svg, /tm-mark-discrepancy/);
  assert.ok(map.model.links.every((l) => l.source), 'capa física: solo enlaces entre equipos');

  // 15.6.3: Seguridad lista las discrepancias y da el hallazgo de velocidades mientras esté abierta o revisada.
  let sec = service.getSecurity({ networkId: net.id });
  assert.deepEqual(sec.discrepancies.map((x) => [x.kind, x.status]), [['link-speed-mismatch', 'reviewed']]);
  const speed = sec.findings.find((f) => f.rule === 'link-speed-mismatch');
  assert.equal(speed.fingerprint, d.fingerprint);
  assert.equal(speed.certainty, 'confirmed', 'enlace corroborado');
  assert.deepEqual([...speed.refs.devices].sort(), devs.map((x) => x.id).sort());
  assert.equal(sec.rules['link-speed-mismatch'], 'Enlaces con velocidades distintas en las dos puntas');
  assert.ok(sec.limitations.some((t) => /más de 30 día\(s\) es histórica/.test(t)), 'el umbral sale de la Configuración');
  assert.equal(sw1.intel.fdbAge.staleDays, 30);
  service.setDiscrepancyStatus({ networkId: net.id, fingerprint: d.fingerprint, status: 'false-positive', note: 'convertidor de medios' });
  sec = service.getSecurity({ networkId: net.id });
  assert.equal(sec.findings.find((f) => f.rule === 'link-speed-mismatch'), undefined, 'falsa: sin hallazgo');
  assert.equal(sec.discrepancies[0].status, 'false-positive', 'la discrepancia se sigue listando');

  // 15.6.4: exportaciones con fabricante, modelo, firmware, capacidades, interfaces y discrepancias;
  // la anonimización quita los números de serie y las descripciones de interfaz.
  const exportOf = async (kind, format, anonymize) => files.get((await service.exportTable({ networkId: net.id, kind, proposalId: null, version: null, format, anonymize })).fileName);
  const inv = await exportOf('inventory', 'csv', false);
  assert.match(inv, /Fabricante \(SNMP\),Modelo \(SNMP\),Firmware o sistema \(SNMP\),Número de serie \(SNMP\)/);
  assert.match(inv, /MS-1,1\.0,SN-MUESTRA-sw1/);
  assert.doesNotMatch(await exportOf('inventory', 'csv', true), /SN-MUESTRA/);
  const ifs = JSON.parse(await exportOf('snmp-interfaces', 'json', false));
  assert.deepEqual(ifs.rows.map((r) => [r.IP, r.Interfaz, r['Descripción'], r['Velocidad (Mb/s)']]), [['10.0.0.2', 'sw1-p1', 'Enlace sw1 sala Norte', 1000], ['10.0.0.3', 'sw2-p1', 'Enlace sw2 sala Norte', 100]]);
  const ifsAnon = await exportOf('snmp-interfaces', 'json', true);
  assert.doesNotMatch(ifsAnon, /sala Norte/);
  assert.equal(JSON.parse(ifsAnon).rows[0]['Descripción'], null);
  const caps = JSON.parse(await exportOf('snmp-capabilities', 'json', false));
  assert.ok(caps.rows.some((r) => r.Capacidad === 'Interfaces' && r.Estado === 'Disponible y verificada'));
  const disc = JSON.parse(await exportOf('discrepancies', 'json', false));
  assert.deepEqual(disc.rows.map((r) => [r.Tipo, r.Estado, r['Nota del estado'], r['Fuente A']]), [['Velocidad distinta en las dos puntas', 'Falsa', 'convertidor de medios', 'SNMP de 10.0.0.2']]);
  assert.equal(JSON.parse(await exportOf('discrepancies', 'json', true)).rows[0]['Nota del estado'], null, 'la nota del usuario se quita al anonimizar');

  // Informe para el cliente: los datos del inventario suman lo leído por SNMP.
  const rd = service.reportData({ networkId: net.id });
  assert.deepEqual(rd.inventory.intel.devices.map((x) => [x.ip, x.interfaces.total, x.interfaces.up]), [['10.0.0.2', 1, 1], ['10.0.0.3', 1, 1]]);
  assert.equal(rd.inventory.intel.discrepancies[0].userNotes, 'convertidor de medios');
  assert.ok(rd.anonymizeOptions.aliases.some(([from, to]) => from === 'SN-MUESTRA-sw1' && to === '[número de serie]'));
  assert.ok(rd.anonymizeOptions.aliases.some(([from, to]) => from === 'Enlace sw2 sala Norte' && to === '[descripción]'));
  const sw1Arch = rd.inventory.architecture.current.observed.switches.find((x) => x.ip === '10.0.0.2');
  assert.deepEqual([sw1Arch.vendor, sw1Arch.model, sw1Arch.firmware, sw1Arch.serial], ['Fabricante de muestra', 'MS-1', '1.0', 'SN-MUESTRA-sw1']);


  service.deleteNetwork({ id: net.id });
  assert.equal(repo.listDiscrepancyStatuses(net.id).size, 0, 'eliminar la red borra el estado de sus discrepancias');
});
