/**
 * Fase 12, bloque 3 (relevamiento): intérpretes de la tabla de vecinos con muestras reales,
 * alcance, clasificación por evidencia, motor del relevamiento con dobles (etapas, límites,
 * cancelación), repositorio y esquemas IPC.
 *
 * Los escenarios del motor usan la muestra real de este equipo (192.168.0.0/24, ver
 * tests/fixtures/topology/README.md). Las respuestas de ping, TCP y DNS son dobles
 * declarados en cada prueba: verifican la lógica, no miden una red.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSnapshot } from '../../src/services/network-info/parse.js';
import { isLocallyAdministeredMac, parseLinuxNeighbors, parseWindowsNeighbors, createNeighborReader } from '../../src/services/topology/neighbors.js';
import { analyzeScope, inScope, scopeAddresses, suggestScopes } from '../../src/services/topology/scope.js';
import { classifyDevice } from '../../src/services/topology/classify.js';
import { mapLimit, runDiscovery } from '../../src/services/topology/discovery.js';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { SCHEMAS } from '../../src/main/ipc/handlers/topology.js';
import { publicAnalysis } from '../../src/main/topology.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const snapshotOf = (name) => buildSnapshot(fixture(`network/${name}.json`), { collectedAt: '2026-12-10T12:00:00.000Z' });
const WIN_NEIGHBORS = fixture('topology/win-neighbors.json');
const LINUX_NEIGHBORS = fixture('topology/linux-wsl-neighbors.json');

/* ---------- Tabla de vecinos ---------- */

test('vecinos Windows (muestra real): solo unicast resueltas, MAC normalizadas, aleatoria detectada', () => {
  const entries = parseWindowsNeighbors(WIN_NEIGHBORS);
  // 107 entradas en la muestra: las 68 IPv6 (multicast), multicast y broadcast IPv4 e inaccesibles quedan fuera.
  assert.equal(WIN_NEIGHBORS.neighbors.length, 107);
  assert.deepEqual(
    entries.map((e) => [e.ip, e.mac, e.state, e.macRandom]),
    [
      ['192.168.0.12', '00:00:5E:00:53:01', 'stale', false],
      ['192.168.0.4', '00:00:5E:00:53:02', 'stale', false],
      ['192.168.0.2', '02:00:5E:00:53:01', 'reachable', true],
      ['192.168.0.1', '00:00:5E:00:53:03', 'reachable', false],
    ],
  );
  assert.ok(entries.every((e) => e.interfaceName === 'Wi-Fi' && e.family === 4));
});

test('vecinos Windows: estados no resueltos, multicast y broadcast se descartan', () => {
  const raw = {
    schema: 1,
    errors: [],
    neighbors: [
      { index: 1, alias: 'E', address: '10.0.0.5', mac: '00-00-00-00-00-00', state: 0, family: 2 },
      { index: 1, alias: 'E', address: '10.0.0.6', mac: '', state: 1, family: 2 },
      { index: 1, alias: 'E', address: '224.0.0.22', mac: '01-00-5E-00-00-16', state: 6, family: 2 },
      { index: 1, alias: 'E', address: '255.255.255.255', mac: 'FF-FF-FF-FF-FF-FF', state: 6, family: 2 },
      { index: 1, alias: 'E', address: 'ff02::1', mac: '33-33-00-00-00-01', state: 6, family: 23 },
      { index: 1, alias: 'E', address: 'fe80::1', mac: '00-00-5E-00-53-10', state: 5, family: 23 },
      { index: 1, alias: 'E', address: '10.0.0.7', mac: '00-00-5E-00-53-11', state: 3, family: 2 },
    ],
  };
  assert.deepEqual(
    parseWindowsNeighbors(raw).map((e) => [e.ip, e.family, e.state]),
    [
      ['fe80::1', 6, 'reachable'],
      ['10.0.0.7', 4, 'delay'],
    ],
  );
  assert.throws(() => parseWindowsNeighbors({ schema: 2, neighbors: [] }), TypeError);
});

test('vecinos Linux (muestra real de WSL): FAILED se descarta, REACHABLE se conserva', () => {
  assert.deepEqual(parseLinuxNeighbors(LINUX_NEIGHBORS), [{ ip: '172.29.128.1', family: 4, mac: '00:00:5E:00:53:A1', macRandom: false, state: 'reachable', interfaceName: 'eth0', interfaceIndex: null }]);
  // Varios indicadores por entrada ("STALE", "ROUTER"); NOARP equivale a permanente.
  const parsed = parseLinuxNeighbors([
    { dst: '192.168.1.1', dev: 'wlp2s0', lladdr: '00:00:5e:00:53:01', router: null, state: ['STALE'] },
    { dst: '192.168.1.9', dev: 'wlp2s0', lladdr: '00:00:5e:00:53:02', state: ['NOARP'] },
    { dst: '192.168.1.10', dev: 'wlp2s0', state: ['INCOMPLETE'] },
  ]);
  assert.deepEqual(parsed.map((e) => [e.ip, e.state]), [['192.168.1.1', 'stale'], ['192.168.1.9', 'permanent']]);
  assert.throws(() => parseLinuxNeighbors({}), TypeError);
});

test('MAC administrada localmente (aleatoria)', () => {
  assert.equal(isLocallyAdministeredMac('02:00:5E:00:53:01'), true);
  assert.equal(isLocallyAdministeredMac('DA:A1:19:00:00:01'), true);
  assert.equal(isLocallyAdministeredMac('00:00:5E:00:53:01'), false);
  assert.equal(isLocallyAdministeredMac(null), false);
});

test('lector de vecinos: Windows usa powershell con script codificado; Linux, ip -j neigh show', async () => {
  const calls = [];
  const exec = (stdout, exitCode = 0) => ({
    hasTool: () => true,
    run: async (tool, args) => {
      calls.push([tool, args]);
      return { exitCode, stdout, stderr: '' };
    },
  });
  const win = await createNeighborReader({ exec: exec(JSON.stringify(WIN_NEIGHBORS)), platform: 'win32' })();
  assert.equal(win.entries.length, 4);
  assert.equal(calls[0][0], 'powershell');
  assert.ok(calls[0][1].includes('-EncodedCommand'));
  const lin = await createNeighborReader({ exec: exec(JSON.stringify(LINUX_NEIGHBORS)), platform: 'linux' })();
  assert.equal(lin.entries.length, 1);
  assert.deepEqual(calls[1], ['ip', ['-j', 'neigh', 'show']]);
  await assert.rejects(createNeighborReader({ exec: exec('no json'), platform: 'linux' })(), /formato esperado/);
  await assert.rejects(createNeighborReader({ exec: exec('', 1), platform: 'win32' })(), /tabla de vecinos/);
  await assert.rejects(createNeighborReader({ exec: { hasTool: () => false }, platform: 'linux' })(), /iproute2/);
  await assert.rejects(createNeighborReader({ exec: exec(''), platform: 'darwin' })(), /no está implementada/);
});

/* ---------- Alcance ---------- */

test('alcance: sugerencias con las subredes reales de las muestras', () => {
  assert.deepEqual(
    suggestScopes(snapshotOf('win-wifi-hyperv')).map((s) => [s.cidr, s.interfaceName, s.addressCount, s.tooLarge, s.private]),
    [
      ['192.168.0.0/24', 'Wi-Fi', 254, false, true],
      ['172.30.192.0/20', 'vEthernet (Default Switch)', 4094, true, true],
    ],
  );
  // APIPA: enlace local, se sugiere pero supera el máximo.
  assert.deepEqual(suggestScopes(snapshotOf('win-apipa-no-gateway')).map((s) => [s.cidr, s.tooLarge]), [['169.254.0.0/16', true]]);
});

test('alcance: conectado, enrutado, límites, públicos, IPv6 y entradas inválidas', () => {
  const snapshot = snapshotOf('win-ethernet-wifi'); // 10.0.0.25/22 y 192.168.1.50/24
  const a = analyzeScope(['192.168.1.0/24', '10.0.1.10-20', '10.0.2.7'], { snapshot });
  assert.equal(a.ok, true);
  assert.equal(a.routed, false);
  assert.equal(a.addressCount, 254 + 11 + 1);
  assert.deepEqual(a.entries.map((e) => [e.text, e.kind, e.connected, e.interfaceName]), [
    ['192.168.1.0/24', 'cidr', true, 'Wi-Fi'],
    ['10.0.1.10-10.0.1.20', 'range', true, 'Ethernet'],
    ['10.0.2.7', 'host', true, 'Ethernet'],
  ]);
  assert.ok(inScope(a, '10.0.1.15') && !inScope(a, '10.0.1.21') && !inScope(a, '192.168.1.255'));

  const routed = analyzeScope(['172.16.5.0/28'], { snapshot });
  assert.equal(routed.ok, true);
  assert.equal(routed.routed, true);
  assert.match(routed.warnings.join(' '), /router/);

  const big = analyzeScope(['10.0.0.0/21'], { snapshot });
  assert.equal(big.ok, false);
  assert.match(big.errors[0], /2046 direcciones; el máximo es 1024/);
  assert.match(analyzeScope(['10.0.0.0/23'], { snapshot }).warnings.join(' '), /510 direcciones/);

  for (const bad of [['8.8.8.8'], ['192.168.1.0/24', '1.1.1.0/30'], ['fd00::/64'], ['192.168.1.300'], []]) {
    assert.equal(analyzeScope(bad, { snapshot }).ok, false, JSON.stringify(bad));
  }
  assert.equal(analyzeScope(['fd00::10'], { snapshot }).ok, true);
  // Loopback: solo con allowLoopback (autoverificación).
  assert.equal(analyzeScope(['127.0.0.1'], { snapshot }).ok, false);
  assert.equal(analyzeScope(['127.0.0.1'], { snapshot, allowLoopback: true }).ok, true);
});

test('alcance: superposiciones se recorren una vez; bits de host se avisan', () => {
  const snapshot = snapshotOf('win-wifi-hyperv');
  const a = analyzeScope(['192.168.0.10-20', '192.168.0.15-25', '192.168.0.7/30'], { snapshot });
  assert.equal(a.ok, true);
  assert.equal(a.addressCount, 16 + 2);
  const list = scopeAddresses(a);
  assert.equal(list.length, new Set(list).size);
  assert.equal(list.length, 18);
  assert.match(a.warnings.join(' '), /se superponen/);
  assert.match(a.warnings.join(' '), /se interpretó como la red 192\.168\.0\.4\/30/);
  // Sin BigInt para el IPC.
  assert.doesNotThrow(() => JSON.stringify(publicAnalysis(a)));
});

/* ---------- Clasificación ---------- */

test('clasificación: gateway confirmado, impresora probable, contradicciones sin conclusión', () => {
  const gw = classifyDevice({ gatewayOf: ['Wi-Fi'], openPorts: [53, 80], sameSubnet: true, icmp: { ttl: 64 } });
  assert.equal(gw.type, 'router');
  assert.equal(gw.typeCertainty, 'confirmed');
  assert.ok(!gw.evidence.some((e) => e.supports === 'server'), 'el DNS del gateway no lo vuelve servidor');

  const printer = classifyDevice({ openPorts: [80, 631, 9100] });
  assert.deepEqual([printer.type, printer.typeCertainty], ['printer', 'probable']);
  assert.deepEqual([classifyDevice({ openPorts: [9100] }).typeCertainty], ['possible']);

  const win = classifyDevice({ openPorts: [445, 3389], sameSubnet: true, icmp: { ttl: 128 } });
  assert.deepEqual([win.type, win.os, win.osCertainty], ['unknown', 'Windows', 'probable']);
  assert.equal(win.typeCertainty, 'unverifiable');

  const onlyTtl = classifyDevice({ sameSubnet: true, icmp: { ttl: 64 } });
  assert.deepEqual([onlyTtl.os, onlyTtl.osCertainty], ['Linux/Unix', 'possible']);
  // TTL de otra subred: decrementado por los routers, no se usa.
  assert.equal(classifyDevice({ sameSubnet: false, icmp: { ttl: 128 } }).os, null);
  // Contradicción: puertos de Windows con TTL 64.
  const mixed = classifyDevice({ openPorts: [445], sameSubnet: true, icmp: { ttl: 64 } });
  assert.deepEqual([mixed.os, mixed.osCertainty], [null, null]);

  const self = classifyDevice({ isSelf: true, selfOs: 'Windows' });
  assert.deepEqual([self.type, self.typeCertainty, self.os, self.osCertainty], ['workstation', 'probable', 'Windows', 'confirmed']);

  const random = classifyDevice({ macRandom: true });
  assert.deepEqual([random.type, random.typeCertainty, random.evidence.length], ['unknown', 'unverifiable', 1]);
});

/* ---------- Motor del relevamiento ---------- */

function doubles({ pings = {}, open = {}, names = {}, secondRead = [], neighborError = null } = {}) {
  const calls = { ping: [], tcp: [], dns: [], neighbors: 0 };
  const first = parseWindowsNeighbors(WIN_NEIGHBORS);
  return {
    calls,
    deps: {
      readNeighbors: async () => {
        calls.neighbors++;
        if (neighborError) throw new Error(neighborError);
        return { entries: calls.neighbors === 1 ? first : [...first, ...secondRead], errors: [] };
      },
      pingOnce: async (ip) => {
        calls.ping.push(ip);
        return pings[ip] ? { reply: true, timeMs: 2, ttl: pings[ip] } : { reply: false, timeMs: null, ttl: null };
      },
      tcpProbe: async ({ host, port }) => {
        calls.tcp.push(`${host}:${port}`);
        return (open[host] ?? []).includes(port) ? { outcome: 'connected', timeMs: 1 } : { outcome: 'timeout', timeMs: null };
      },
      reverseLookup: async (ip) => {
        calls.dns.push(ip);
        return names[ip] ?? [];
      },
      now: () => new Date('2026-12-10T12:00:00.000Z'),
      limits: { spacingMs: 0 },
    },
  };
}

test('relevamiento: etapas completas sobre la subred real de la muestra', async () => {
  const snapshot = snapshotOf('win-wifi-hyperv'); // este equipo: 192.168.0.6, gateway 192.168.0.1
  const analysis = analyzeScope(['192.168.0.0/24'], { snapshot });
  const { calls, deps } = doubles({
    pings: { '192.168.0.1': 64, '192.168.0.12': 128 },
    open: { '192.168.0.12': [445, 3389], '192.168.0.30': [631, 9100] },
    names: { '192.168.0.12': ['pc-oficina.lan'] },
    secondRead: [{ ip: '192.168.0.30', family: 4, mac: '00:00:5E:00:53:20', macRandom: false, state: 'reachable', interfaceName: 'Wi-Fi', interfaceIndex: 19 }],
  });
  const stages = [];
  const r = await runDiscovery({ analysis, snapshot, methods: { icmp: true, tcp: true, dns: true }, selfOs: 'Windows' }, { ...deps, progress: (p) => stages.push(p.stage) });

  assert.deepEqual(r.stagesDone, ['passive', 'icmp', 'neighbors', 'tcp', 'dns']);
  assert.deepEqual([...new Set(stages)], ['passive', 'icmp', 'neighbors', 'tcp', 'dns']);
  assert.equal(calls.ping.length, 253, 'se recorren las 254 direcciones menos este equipo');
  assert.ok(!calls.ping.includes('192.168.0.6'));
  assert.equal(calls.neighbors, 2);
  assert.deepEqual(r.stats, { addressesProbed: 253, icmpReplies: 2, icmpNoReply: 251, neighborsInScope: 4, neighborsAfterIcmp: 1, tcpOpen: 4, names: 1 });

  const byIp = new Map(r.devices.map((d) => [d.ip, d]));
  assert.deepEqual([...byIp.keys()], ['192.168.0.1', '192.168.0.2', '192.168.0.4', '192.168.0.6', '192.168.0.12', '192.168.0.30']);
  assert.deepEqual([byIp.get('192.168.0.1').type, byIp.get('192.168.0.1').typeCertainty], ['router', 'confirmed']);
  assert.deepEqual([byIp.get('192.168.0.6').type, byIp.get('192.168.0.6').os, byIp.get('192.168.0.6').osCertainty], ['workstation', 'Windows', 'confirmed']);
  assert.equal(byIp.get('192.168.0.6').mac, '02:00:5E:00:00:01', 'la MAC propia sale del adaptador');
  const pc = byIp.get('192.168.0.12');
  assert.deepEqual([pc.hostname, pc.os, pc.osCertainty, pc.openPorts], ['pc-oficina.lan', 'Windows', 'probable', [445, 3389]]);
  assert.deepEqual([byIp.get('192.168.0.30').type, byIp.get('192.168.0.30').typeCertainty], ['printer', 'probable']);
  // Presente solo por ARP (bloquea el ping), sin conclusiones.
  assert.deepEqual([byIp.get('192.168.0.4').icmp, byIp.get('192.168.0.4').type], [null, 'unknown']);
  assert.equal(byIp.get('192.168.0.2').macRandom, true);

  // TCP solo a equipos presentes (no a toda la subred), sin este equipo.
  const tcpHosts = new Set(calls.tcp.map((x) => x.split(':')[0]));
  assert.deepEqual([...tcpHosts].sort(), ['192.168.0.1', '192.168.0.12', '192.168.0.2', '192.168.0.30', '192.168.0.4']);
  // Cada dato con su método de origen.
  const methods = new Set(r.observations.map((o) => o.method));
  assert.deepEqual([...methods].sort(), ['dns', 'icmp', 'interface', 'neighbor', 'route', 'tcp']);
  assert.equal(r.observations.filter((o) => o.method === 'neighbor' && o.data.reading === 'after-icmp').length, 1);
});

test('relevamiento: solo pasivo no genera tráfico', async () => {
  const snapshot = snapshotOf('win-wifi-hyperv');
  const { calls, deps } = doubles();
  const r = await runDiscovery({ analysis: analyzeScope(['192.168.0.0/24'], { snapshot }), snapshot, methods: { icmp: false, tcp: false, dns: false } }, deps);
  assert.deepEqual(r.stagesDone, ['passive']);
  assert.deepEqual([calls.ping.length, calls.tcp.length, calls.dns.length, calls.neighbors], [0, 0, 0, 1]);
  assert.equal(r.devices.length, 6 - 1, 'vecinos + este equipo (sin el .30 de la segunda lectura)');
});

test('relevamiento: alcance enrutado sin segunda lectura; TCP a hosts indicados aunque no respondan', async () => {
  const snapshot = snapshotOf('win-wifi-hyperv');
  const analysis = analyzeScope(['10.20.0.5', '10.20.0.8-9'], { snapshot });
  assert.equal(analysis.routed, true);
  const { calls, deps } = doubles({ open: { '10.20.0.5': [22] } });
  const r = await runDiscovery({ analysis, snapshot, methods: { icmp: true, tcp: true, dns: false } }, deps);
  assert.equal(calls.neighbors, 1, 'sin segunda lectura: ARP no cruza el router');
  assert.deepEqual(new Set(calls.tcp.map((x) => x.split(':')[0])), new Set(['10.20.0.5']));
  assert.deepEqual(r.devices.map((d) => [d.ip, d.openPorts]), [['10.20.0.5', [22]]]);
  assert.equal(r.devices[0].os, null, 'sin TTL de la misma subred no hay pista de sistema');
});

test('relevamiento: un error al leer la tabla de vecinos queda como aviso', async () => {
  const snapshot = snapshotOf('win-wifi-hyperv');
  const { deps } = doubles({ neighborError: 'acceso denegado' });
  const r = await runDiscovery({ analysis: analyzeScope(['192.168.0.1-3'], { snapshot }), snapshot, methods: { icmp: false, tcp: false, dns: false } }, deps);
  assert.match(r.warnings[0], /^No se pudo leer la tabla de vecinos: acceso denegado/);
  assert.deepEqual(r.devices.map((d) => d.ip), ['192.168.0.1'], 'el gateway se conoce por la tabla de rutas');
});

test('relevamiento: la cancelación detiene la etapa y devuelve lo parcial', async () => {
  const snapshot = snapshotOf('win-wifi-hyperv');
  const controller = new AbortController();
  const { calls, deps } = doubles({ pings: { '192.168.0.1': 64 } });
  const pingOnce = async (ip, o) => {
    if (calls.ping.length === 20) controller.abort();
    return deps.pingOnce(ip, o);
  };
  const r = await runDiscovery({ analysis: analyzeScope(['192.168.0.0/24'], { snapshot }), snapshot, methods: { icmp: true, tcp: true, dns: true } }, { ...deps, pingOnce, signal: controller.signal, limits: { spacingMs: 0, icmpConcurrency: 4 } });
  assert.deepEqual(r.stagesDone, ['passive']);
  assert.ok(calls.ping.length <= 20 + 4, `se detuvo enseguida (${calls.ping.length} pings)`);
  assert.equal(calls.tcp.length + calls.dns.length, 0);
  assert.ok(r.devices.some((d) => d.ip === '192.168.0.1' && d.icmp), 'conserva lo relevado');
});

test('mapLimit: respeta la concurrencia y el intervalo entre arranques', async () => {
  let active = 0;
  let peak = 0;
  const starts = [];
  await mapLimit(
    Array.from({ length: 12 }, (_, i) => i),
    3,
    async () => {
      starts.push(Date.now());
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
    },
    { spacingMs: 10 },
  );
  assert.equal(starts.length, 12);
  assert.ok(peak <= 3, `pico de concurrencia ${peak}`);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 8, `intervalo ${starts[i] - starts[i - 1]} ms`);
});

/* ---------- Repositorio ---------- */

test('repositorio: redes, corridas, consolidación por identidad y datos del usuario intactos', () => {
  const db = openDatabase(':memory:');
  let t = 0;
  const repo = createTopologyRepository(db, { now: () => new Date(Date.UTC(2026, 11, 10, 12, 0, t++)) });
  const net = repo.createNetwork({ name: ' Oficina ', client: 'Cliente A', location: null, notes: null });
  assert.equal(net.name, 'Oficina');
  assert.throws(() => repo.createNetwork({ name: 'Oficina' }), /Ya existe una red con el nombre «Oficina»/);
  assert.equal(repo.updateNetwork(net.id, { location: 'Piso 2' }).location, 'Piso 2');
  assert.throws(() => repo.logRunAuthorized(999, {}), /no existe/);
  repo.logRunAuthorized(net.id, { authorizedBy: 'Responsable TI' });

  const run = (startedAt, devices, observations = []) =>
    repo.saveRun({ networkId: net.id, startedAt, durationMs: 1000, status: 'completed', scope: [], addressCount: 254, methods: ['passive', 'icmp', 'tcp'], authorizedBy: 'Responsable TI', details: {} }, { devices, observations });
  const dev = (o) => ({ ip: '192.168.0.12', mac: null, macRandom: false, hostname: null, type: 'unknown', typeCertainty: 'unverifiable', os: null, osCertainty: null, evidence: [], ...o });

  // 1.ª corrida: conocido solo por IP (otra subred o sin MAC).
  const r1 = run('2026-12-10T12:00:00.000Z', [dev({ evidence: [{ kind: 'ports', detail: 'x', supports: 'os:Windows', certainty: 'possible' }] })], [{ observedAt: '2026-12-10T12:00:01.000Z', method: 'tcp', ip: '192.168.0.12', mac: null, hostname: null, data: { port: 445, state: 'open' } }]);
  assert.deepEqual([r1.created, r1.updated], [1, 0]);
  const [d1] = repo.listDevices(net.id);
  assert.equal(d1.identity, 'ip:192.168.0.12');
  assert.deepEqual(d1.openPorts, [445]);
  assert.equal(d1.evidence.length, 1);
  db.prepare('UPDATE devices SET user_name = ?, user_type = ? WHERE id = ?').run('PC de recepción', 'workstation', d1.id);

  // 2.ª corrida: ahora con MAC → misma fila, identidad por MAC, datos del usuario intactos, puertos de la corrida nueva.
  const r2 = run('2026-12-11T12:00:00.000Z', [dev({ mac: '00:00:5E:00:53:01', hostname: 'pc-recepcion', type: 'workstation', typeCertainty: 'possible' })]);
  assert.deepEqual([r2.created, r2.updated], [0, 1]);
  const [d2] = repo.listDevices(net.id);
  assert.deepEqual([d2.id, d2.identity, d2.userName, d2.userType, d2.hostname, d2.firstSeenAt, d2.lastSeenAt], [d1.id, 'mac:00:00:5E:00:53:01', 'PC de recepción', 'workstation', 'pc-recepcion', '2026-12-10T12:00:00.000Z', '2026-12-11T12:00:00.000Z']);
  assert.deepEqual([d2.openPorts, d2.evidence], [[], []]);

  assert.deepEqual(repo.listRuns(net.id).map((r) => r.id), [r2.runId, r1.runId]);
  assert.equal(repo.getNetwork(net.id).deviceCount, 1);
  assert.equal(repo.getNetwork(net.id).lastRunAt, '2026-12-11T12:00:00.000Z');
  assert.deepEqual(repo.listActivity(net.id).map((a) => a.action), ['run-finished', 'run-finished', 'run-authorized', 'network-updated', 'network-created']);

  // Una corrida que falla al guardar no deja nada a medias.
  assert.throws(() => repo.saveRun({ networkId: net.id, startedAt: 'x', durationMs: 1, status: 'inventado', scope: [], addressCount: 0, methods: [], authorizedBy: 'x' }));
  assert.equal(repo.listRuns(net.id).length, 2);

  repo.deleteNetwork(net.id);
  assert.equal(repo.listNetworks().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE action = 'network-deleted'").get().n, 1, 'el registro de actividad se conserva');
  db.close();
});

test('repositorio: una corrida sin la etapa TCP completa no borra lo que vio la última corrida que la completó', () => {
  const db = openDatabase(':memory:');
  const repo = createTopologyRepository(db);
  const net = repo.createNetwork({ name: 'Casa', client: null, location: null, notes: null });
  const run = (startedAt, stagesDone, devices, observations = [], status = 'completed') =>
    repo.saveRun({ networkId: net.id, startedAt, durationMs: 1000, status, scope: [], addressCount: 254, methods: ['passive', 'icmp', 'tcp'], authorizedBy: 'Titular', details: { stagesDone } }, { devices, observations });
  const cam = (o) => ({ ip: '192.168.0.8', mac: '00:00:5E:00:53:08', macRandom: false, hostname: null, type: 'unknown', typeCertainty: 'unverifiable', os: null, osCertainty: null, evidence: [], ...o });
  const rtsp = { kind: 'ports', detail: 'Puerto 554 (RTSP) abierto', supports: 'ip-camera', certainty: 'probable' };

  // Equipo visto solo en una corrida cancelada antes de TCP: los puertos son "no probados", no "ninguno".
  run('2026-12-10T10:00:00.000Z', ['passive', 'icmp'], [cam({ ip: '192.168.0.9', mac: '00:00:5E:00:53:09' })], [], 'cancelled');
  assert.deepEqual(repo.listDevices(net.id).map((d) => [d.ip, d.tcpProbed, d.openPorts]), [['192.168.0.9', false, []]]);

  // Relevamiento completo: cámara con RTSP.
  const full = run('2026-12-10T11:00:00.000Z', ['passive', 'icmp', 'neighbors', 'tcp', 'dns'], [cam({ type: 'ip-camera', typeCertainty: 'probable', evidence: [rtsp] })], [{ observedAt: '2026-12-10T11:00:01.000Z', method: 'tcp', ip: '192.168.0.8', mac: null, hostname: null, data: { port: 554, state: 'open' } }]);
  // Corrida posterior solo con ping (o cancelada antes de TCP): solo actualiza la presencia.
  const ping = run('2026-12-10T12:00:00.000Z', ['passive', 'icmp', 'neighbors'], [cam({ hostname: 'camara-1' })], [], 'completed');
  assert.deepEqual([ping.updated, ping.kept], [1, 1]);
  let d = repo.listDevices(net.id).find((x) => x.ip === '192.168.0.8');
  assert.deepEqual([d.inferredType, d.inferredTypeCertainty, d.openPorts, d.tcpProbed, d.lastRunId, d.evidence.length], ['ip-camera', 'probable', [554], true, full.runId, 1]);
  assert.deepEqual([d.lastSeenAt, d.hostname], ['2026-12-10T12:00:00.000Z', 'camara-1']);

  // Si la IP cambió, los puertos de la corrida anterior ya no se pueden atribuir: se reemplaza todo.
  const moved = run('2026-12-10T13:00:00.000Z', ['passive', 'icmp'], [cam({ ip: '192.168.0.18' })]);
  assert.equal(moved.kept, 0);
  d = repo.listDevices(net.id).find((x) => x.mac === '00:00:5E:00:53:08');
  assert.deepEqual([d.ip, d.inferredType, d.tcpProbed, d.openPorts], ['192.168.0.18', 'unknown', false, []]);

  // Un relevamiento nuevo con TCP completo reemplaza los datos, aunque no encuentre puertos.
  run('2026-12-10T14:00:00.000Z', ['passive', 'icmp', 'neighbors', 'tcp'], [cam({ ip: '192.168.0.18' })]);
  d = repo.listDevices(net.id).find((x) => x.mac === '00:00:5E:00:53:08');
  assert.deepEqual([d.tcpProbed, d.openPorts], [true, []]);
  db.close();
});

/* ---------- Esquemas IPC ---------- */

test('IPC: el alcance solo admite caracteres de direcciones; autorización obligatoria', () => {
  const ok = { networkId: 1, scope: ['192.168.0.0/24', '10.0.0.10-50', 'fd00::1'], methods: { icmp: true, tcp: false, dns: true }, authorization: { by: 'Responsable', note: null, confirmed: true }, confirmRouted: false };
  assert.doesNotThrow(() => SCHEMAS.start(ok));
  const bad = [
    { ...ok, scope: ['192.168.0.1; calc'] },
    { ...ok, scope: ['$(whoami)'] },
    { ...ok, scope: [] },
    { ...ok, scope: Array(33).fill('10.0.0.1') },
    { ...ok, authorization: { by: '   ', note: null, confirmed: true } },
    { ...ok, authorization: { by: 'x', confirmed: true } },
    { ...ok, methods: { icmp: true, tcp: true, dns: true, udp: true } },
    { ...ok, extra: 1 },
    { ...ok, networkId: 0 },
  ];
  for (const b of bad) assert.throws(() => SCHEMAS.start(b), (e) => e.code === 'E_INVALID_ARG', JSON.stringify(b).slice(0, 80));
  assert.throws(() => SCHEMAS.createNetwork({ name: ' ', client: null, location: null, notes: null }), (e) => e.code === 'E_INVALID_ARG');
  assert.doesNotThrow(() => SCHEMAS.updateNetwork({ id: 1, notes: 'x' }));
});
