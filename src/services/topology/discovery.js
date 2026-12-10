/**
 * Motor del relevamiento (fase 12, §3.2). Sin Electron ni base de datos: todo lo externo
 * llega inyectado (tabla de vecinos, ping, conexión TCP, resolución inversa), para probarlo
 * con dobles y escenarios controlados.
 *
 * Etapas, de menor a mayor impacto:
 *   1. pasiva   interfaces y rutas de este equipo, tabla de vecinos (sin tráfico)
 *   2. icmp     un eco por dirección, con concurrencia y ritmo limitados
 *   3. vecinos  segunda lectura de la tabla: aparecen los equipos que bloquean ICMP
 *   4. tcp      solo abrir la conexión a DISCOVERY_PORTS, en equipos con señales de presencia
 *   5. dns      resolución inversa de los equipos encontrados
 *
 * Cancelación o tiempo agotado: se detiene en la etapa en curso y devuelve lo relevado hasta
 * ese momento, con el estado correspondiente. Nada se presenta como completo si no lo es.
 */
import { DISCOVERY_PORTS, classifyDevice } from './classify.js';
import { connectedSubnets, inScope, scopeAddresses } from './scope.js';

export const DEFAULT_LIMITS = Object.freeze({
  icmpConcurrency: 16,
  tcpConcurrency: 16,
  dnsConcurrency: 8,
  spacingMs: 15, // como máximo ~65 sondas nuevas por segundo
  icmpTimeoutMs: 1000,
  tcpTimeoutMs: 800,
  dnsTimeoutMs: 1500,
});

/**
 * Ejecuta fn sobre items con concurrencia limitada y un intervalo mínimo entre arranques.
 * Deja de arrancar tareas cuando se aborta la señal.
 */
export async function mapLimit(items, limit, fn, { signal, spacingMs = 0, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let next = 0;
  let lastStart = 0;
  let gate = Promise.resolve();
  const reserveSlot = () => {
    // Serializa los arranques para respetar el intervalo mínimo entre ellos.
    gate = gate.then(async () => {
      const wait = lastStart + spacingMs - Date.now();
      if (spacingMs > 0 && wait > 0) await sleep(wait);
      lastStart = Date.now();
    });
    return gate;
  };
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const i = next++;
      await reserveSlot();
      if (signal?.aborted) return;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * @param {object} input
 * @param {object} input.analysis      resultado válido de analyzeScope
 * @param {object} input.snapshot      snapshot de red (network-info)
 * @param {{ icmp: boolean, tcp: boolean, dns: boolean }} input.methods
 * @param {string|null} [input.selfOs]
 * @param {object} deps
 * @param {(o: { signal?: AbortSignal }) => Promise<{ entries: object[], errors: string[] }>} deps.readNeighbors
 * @param {(ip: string, o: { signal?: AbortSignal, timeoutMs: number }) => Promise<{ reply: boolean, timeMs: number|null, ttl: number|null }>} deps.pingOnce
 * @param {(t: { host: string, port: number }, o: { timeoutMs: number }) => Promise<{ outcome: string, timeMs: number|null }>} deps.tcpProbe
 * @param {(ip: string, o: { timeoutMs: number }) => Promise<string[]>} deps.reverseLookup
 * @param {AbortSignal} [deps.signal]
 * @param {(p: object) => void} [deps.progress]
 * @param {() => Date} [deps.now]
 * @param {object} [deps.limits]
 */
export async function runDiscovery(input, deps) {
  const { analysis, snapshot, methods } = input;
  const { readNeighbors, pingOnce, tcpProbe, reverseLookup, signal, progress = () => {}, now = () => new Date() } = deps;
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const observations = [];
  const warnings = [];
  const hosts = new Map();
  const stats = { addressesProbed: 0, icmpReplies: 0, icmpNoReply: 0, neighborsInScope: 0, neighborsAfterIcmp: 0, tcpOpen: 0, names: 0 };
  const stagesDone = [];

  const ts = () => now().toISOString();
  const observe = (method, o) => observations.push({ observedAt: ts(), method, ip: o.ip ?? null, mac: o.mac ?? null, hostname: o.hostname ?? null, data: o.data ?? {} });
  const subnets = connectedSubnets(snapshot);
  const sameSubnet = (ip) => subnets.some((s) => inScope({ entries: [{ family: s.block.family, span: { first: s.block.first, last: s.block.last } }] }, ip));
  const host = (ip) => {
    if (!hosts.has(ip)) hosts.set(ip, { ip, mac: null, macRandom: false, hostnames: [], neighborState: null, icmp: null, openPorts: [], refusedPorts: [], isSelf: false, gatewayOf: [], sameSubnet: sameSubnet(ip) });
    return hosts.get(ip);
  };
  const aborted = () => signal?.aborted === true;

  // 1. Pasiva: este equipo, sus gateways y la tabla de vecinos.
  progress({ stage: 'passive' });
  for (const a of snapshot?.adapters ?? []) {
    if (a.status !== 'up') continue;
    for (const addr of a.ipv4 ?? []) {
      if (!inScope(analysis, addr.address)) continue;
      const h = host(addr.address);
      h.isSelf = true;
      if (a.mac) h.mac = a.mac;
      observe('interface', { ip: addr.address, mac: a.mac ?? null, data: { interfaceName: a.name, interfaceType: a.type, prefixLength: addr.prefixLength } });
    }
    for (const gw of a.gateways?.ipv4 ?? []) {
      if (!inScope(analysis, gw)) continue;
      host(gw).gatewayOf.push(a.name);
      observe('route', { ip: gw, data: { interfaceName: a.name, route: 'default' } });
    }
  }
  const applyNeighbors = (entries, { second }) => {
    let added = 0;
    for (const n of entries) {
      if (n.family !== 4 && n.family !== 6) continue;
      if (!inScope(analysis, n.ip)) continue;
      const known = hosts.get(n.ip);
      if (known?.mac === n.mac && known.neighborState) continue; // ya registrado
      const h = host(n.ip);
      if (!h.isSelf) {
        h.mac = n.mac;
        h.macRandom = n.macRandom;
      }
      h.neighborState = n.state;
      added++;
      observe('neighbor', { ip: n.ip, mac: n.mac, data: { state: n.state, interfaceName: n.interfaceName, reading: second ? 'after-icmp' : 'initial' } });
    }
    return added;
  };
  const readTable = async (second) => {
    try {
      const { entries, errors } = await readNeighbors({ signal });
      for (const e of errors) warnings.push(`Tabla de vecinos: ${e}`);
      return applyNeighbors(entries, { second });
    } catch (err) {
      if (aborted()) return 0;
      warnings.push(`No se pudo leer la tabla de vecinos${second ? ' después del barrido' : ''}: ${err?.message ?? err}`);
      return 0;
    }
  };
  stats.neighborsInScope = await readTable(false);
  stagesDone.push('passive');

  // 2. ICMP: un eco por dirección.
  if (methods.icmp && !aborted()) {
    const targets = scopeAddresses(analysis).filter((ip) => !hosts.get(ip)?.isSelf);
    let done = 0;
    progress({ stage: 'icmp', done, total: targets.length });
    await mapLimit(
      targets,
      limits.icmpConcurrency,
      async (ip) => {
        let r = null;
        try {
          r = await pingOnce(ip, { signal, timeoutMs: limits.icmpTimeoutMs });
        } catch (err) {
          if (!aborted()) warnings.push(`Ping a ${ip}: ${err?.message ?? err}`);
        }
        stats.addressesProbed++;
        if (r?.reply) {
          stats.icmpReplies++;
          const h = host(ip);
          h.icmp = { timeMs: r.timeMs, ttl: r.ttl };
          observe('icmp', { ip, data: { reply: true, timeMs: r.timeMs, ttl: r.ttl } });
        } else if (r) stats.icmpNoReply++;
        done++;
        if (done % 8 === 0 || done === targets.length) progress({ stage: 'icmp', done, total: targets.length, found: countPresent(hosts) });
      },
      { signal, spacingMs: limits.spacingMs },
    );
    if (!aborted()) stagesDone.push('icmp');

    // 3. Segunda lectura de la tabla de vecinos (solo tiene sentido en subredes conectadas).
    if (!aborted() && analysis.entries.some((e) => e.connected)) {
      progress({ stage: 'neighbors' });
      stats.neighborsAfterIcmp = await readTable(true);
      if (!aborted()) stagesDone.push('neighbors');
    }
  }

  // 4. TCP: equipos con señales de presencia y direcciones indicadas una por una.
  if (methods.tcp && !aborted()) {
    const explicit = analysis.entries.filter((e) => e.kind === 'host').map((e) => e.text);
    const candidates = [...new Set([...presentIps(hosts), ...explicit])].filter((ip) => !hosts.get(ip)?.isSelf);
    const pairs = candidates.flatMap((ip) => DISCOVERY_PORTS.map(({ port }) => ({ ip, port })));
    let done = 0;
    progress({ stage: 'tcp', done, total: pairs.length });
    await mapLimit(
      pairs,
      limits.tcpConcurrency,
      async ({ ip, port }) => {
        const r = await tcpProbe({ host: ip, port }, { timeoutMs: limits.tcpTimeoutMs }).catch(() => null);
        if (r?.outcome === 'connected') {
          stats.tcpOpen++;
          host(ip).openPorts.push(port);
          observe('tcp', { ip, data: { port, state: 'open', timeMs: r.timeMs } });
        } else if (r?.outcome === 'refused') {
          host(ip).refusedPorts.push(port);
        }
        done++;
        if (done % 12 === 0 || done === pairs.length) progress({ stage: 'tcp', done, total: pairs.length, found: countPresent(hosts) });
      },
      { signal, spacingMs: limits.spacingMs },
    );
    // Un puerto cerrado (RST) también prueba que el equipo existe: se registra una sola vez por equipo.
    for (const h of hosts.values()) {
      if (h.refusedPorts.length) observe('tcp', { ip: h.ip, data: { state: 'closed', ports: [...h.refusedPorts].sort((a, b) => a - b) } });
    }
    if (!aborted()) stagesDone.push('tcp');
  }

  // 5. Nombres por resolución inversa.
  if (methods.dns && !aborted()) {
    const ips = presentIps(hosts);
    let done = 0;
    progress({ stage: 'dns', done, total: ips.length });
    await mapLimit(
      ips,
      limits.dnsConcurrency,
      async (ip) => {
        const names = await reverseLookup(ip, { timeoutMs: limits.dnsTimeoutMs }).catch(() => []);
        if (names.length) {
          stats.names++;
          host(ip).hostnames = names;
          observe('dns', { ip, hostname: names[0], data: { names } });
        }
        done++;
        if (done % 8 === 0 || done === ips.length) progress({ stage: 'dns', done, total: ips.length });
      },
      { signal },
    );
    if (!aborted()) stagesDone.push('dns');
  }

  const devices = [...hosts.values()]
    .filter(isPresent)
    .map((h) => {
      const c = classifyDevice({ isSelf: h.isSelf, selfOs: input.selfOs ?? null, gatewayOf: h.gatewayOf, sameSubnet: h.sameSubnet, icmp: h.icmp, openPorts: h.openPorts, macRandom: h.macRandom });
      return {
        ip: h.ip,
        mac: h.mac,
        macRandom: h.macRandom,
        hostname: h.hostnames[0] ?? null,
        isSelf: h.isSelf,
        gatewayOf: h.gatewayOf,
        neighborState: h.neighborState,
        icmp: h.icmp,
        openPorts: [...h.openPorts].sort((a, b) => a - b),
        respondedTcp: h.openPorts.length > 0 || h.refusedPorts.length > 0,
        ...c,
      };
    })
    .sort((a, b) => compareIp(a.ip, b.ip));

  return { devices, observations, warnings, stats, stagesDone };
}

function isPresent(h) {
  return h.isSelf || h.gatewayOf.length > 0 || Boolean(h.mac) || Boolean(h.icmp) || h.openPorts.length > 0 || h.refusedPorts.length > 0;
}
function presentIps(hosts) {
  return [...hosts.values()].filter(isPresent).map((h) => h.ip);
}
function countPresent(hosts) {
  return presentIps(hosts).length;
}
function compareIp(a, b) {
  const pa = a.split(/[.:]/).map((x) => parseInt(x, a.includes(':') ? 16 : 10) || 0);
  const pb = b.split(/[.:]/).map((x) => parseInt(x, b.includes(':') ? 16 : 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}
