/**
 * Servicio de diagnóstico: ping, traceroute, DNS, TCP, HTTP y diagnóstico guiado.
 *
 * - Un solo destino por prueba; sin rangos ni barridos de puertos.
 * - Los nombres los resuelve V-RAPTOR: ping y tracert/traceroute reciben siempre una IP.
 * - Windows usa PING.EXE y TRACERT.EXE; Linux, ping (iputils) y traceroute (fase 11).
 * - Comparte el JobManager con las mediciones: no corre en paralelo con una prueba de
 *   Internet o LAN (alteraría sus resultados). Toda prueba es cancelable y se guarda.
 * - Eventos a la interfaz por 'diag:event' (progress / finished).
 */
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import * as winPing from '../services/diagnostics/ping.js';
import * as linuxPing from '../services/diagnostics/ping-linux.js';
import * as winTraceroute from '../services/diagnostics/traceroute.js';
import * as linuxTraceroute from '../services/diagnostics/traceroute-linux.js';
import { interpretDns, runDnsQuery } from '../services/diagnostics/dns.js';
import { interpretHttp, interpretTcp, resolveTarget, runHttpTest, runTcpTest } from '../services/diagnostics/tcp-http.js';
import { runGuided } from '../services/diagnostics/guided.js';
import { toDiagnosticRow } from '../persistence/diagnostics.js';

const { summarizePing, interpretPing } = winPing;
const { interpretTraceroute } = winTraceroute;

export function createDiagnosticsService({ exec, jobs, repo, networkInfo, connectivity, broadcast, lookup, now = () => new Date(), platform = process.platform }) {
  let running = null;
  const linux = platform === 'linux';
  // En Linux la espera por sonda va en segundos enteros: los límites usan el valor redondeado.
  const probeWaitMs = (ms) => (linux ? Math.ceil(ms / 1000) * 1000 : ms);
  // En Linux las herramientas pueden no estar instaladas: se indica el paquete (fase 11, §3.1).
  const LINUX_PACKAGES = { ping: 'iputils-ping', traceroute: 'traceroute' };
  const requireTool = (name) => {
    if (linux && !exec.hasTool(name)) {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: `${name} no está instalado. Instale el paquete «${LINUX_PACKAGES[name]}» (por ejemplo: sudo apt install ${LINUX_PACKAGES[name]}).`, detail: `falta ${name}` });
    }
  };

  async function ping({ host, count, timeoutMs }, { signal, progress }) {
    const ip = await resolveTarget(host, lookup);
    const onProbe = (p) => progress({ kind: 'ping', probe: p });
    const reader = linux ? linuxPing.createPingReader(ip, count, onProbe) : winPing.createPingReader(ip, onProbe);
    const args = (linux ? linuxPing : winPing).buildPingArgs({ ip, count, timeoutMs });
    requireTool('ping');
    const result = await exec.run('ping', args, { timeoutMs: count * (probeWaitMs(timeoutMs) + 1200) + 5000, signal, onStdout: (c) => reader.push(c) });
    if (linux) {
      const failure = linuxPing.pingFailure(result, reader.parsedCount());
      if (failure) throw failure;
    }
    const probes = reader.end();
    const summary = summarizePing(probes, count);
    return { target: host === ip ? ip : `${host} (${ip})`, ip, probes, summary, ...interpretPing(summary, { target: host === ip ? ip : `${host} (${ip})` }) };
  }

  const TOOLS = {
    ping: { timeoutMs: (p) => p.count * (probeWaitMs(p.timeoutMs) + 1200) + 15000, target: (p) => p.host, run: ping },
    traceroute: {
      timeoutMs: (p) => Math.min(p.maxHops * 3 * (probeWaitMs(p.timeoutMs) + 300) + 15000, 9 * 60 * 1000),
      target: (p) => p.host,
      async run({ host, maxHops, timeoutMs }, { signal, progress }) {
        const ip = await resolveTarget(host, lookup);
        const impl = linux ? linuxTraceroute : winTraceroute;
        const reader = impl.createTracerouteReader((h) => progress({ kind: 'hop', hop: h }));
        requireTool(linux ? 'traceroute' : 'tracert');
        const result = await exec.run(linux ? 'traceroute' : 'tracert', impl.buildTracerouteArgs({ ip, maxHops, timeoutMs }), { timeoutMs: Math.min(maxHops * 3 * (probeWaitMs(timeoutMs) + 300) + 10000, 9 * 60 * 1000), signal, onStdout: (c) => reader.push(c) });
        const hops = reader.end();
        if (linux) {
          const failure = linuxTraceroute.tracerouteFailure(result, hops.length);
          if (failure) throw failure;
        }
        return { ip, hops, ...interpretTraceroute(hops, { ip, maxHops }) };
      },
    },
    dns: {
      timeoutMs: () => 20000,
      target: (p) => `${p.name} (${p.type}${p.server ? ` @ ${p.server}` : ''})`,
      async run(p) {
        const r = await runDnsQuery(p);
        return { ...r, ...interpretDns(r) };
      },
    },
    tcp: {
      timeoutMs: (p) => p.attempts * (p.timeoutMs + 400) + 10000,
      target: (p) => `${p.host}:${p.port}`,
      async run({ host, port, attempts, timeoutMs }, { signal, progress }) {
        const ip = await resolveTarget(host, lookup);
        const r = await runTcpTest({ ip, port, attempts, timeoutMs }, { signal, onAttempt: (a) => progress({ kind: 'attempt', attempt: a }) });
        return { ip, port, ...r, ...interpretTcp(r, { host, port }) };
      },
    },
    http: {
      timeoutMs: () => 30000,
      target: (p) => p.url,
      async run({ url }, { signal }) {
        const r = await runHttpTest(url, { signal });
        return { ...r, ...interpretHttp(r) };
      },
    },
    guided: {
      timeoutMs: () => 120000,
      target: () => null,
      async run(_p, { signal, progress }) {
        const r = await runGuided({
          getSnapshot: () => networkInfo.getSnapshot(),
          ping: (ip) => ping({ host: ip, count: 4, timeoutMs: 1000 }, { signal, progress: () => {} }),
          checkConnectivity: () => connectivity.check(),
          httpGet: (url) => runHttpTest(url, { signal }),
          onStep: (step) => progress({ kind: 'step', step }),
          signal,
        });
        return { ...r, notes: [r.conclusion] };
      },
    },
  };

  function run({ tool, params }) {
    const def = TOOLS[tool];
    if (!def) throw new VRaptorError(ErrorCode.INVALID_ARG, { detail: `herramienta desconocida: ${tool}` });
    const startedAt = now().toISOString();
    const t0 = performance.now();
    const target = def.target(params);
    const { id } = jobs.start(
      `diag-${tool}`,
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('diag:event', { jobId, tool, ...event });
        let result = null;
        let error = null;
        let status = 'completed';
        try {
          result = await def.run(params, { signal, progress: (data) => emit({ type: 'progress', data }) });
        } catch (err) {
          error = serializeError(err);
          status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT ? 'timeout' : 'failed';
        }
        let record = null;
        try {
          record = repo.save(
            toDiagnosticRow({
              tool,
              target,
              status,
              startedAt,
              durationMs: performance.now() - t0,
              outcome: result?.status ?? null,
              summary: result?.notes?.[0] ?? error?.message ?? null,
              error,
              details: { params, result },
            }),
          );
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, record });
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return record;
      },
      { timeoutMs: def.timeoutMs(params) },
    );
    running = { jobId: id, tool };
    const clear = (e) => {
      if (e.id !== id) return;
      jobs.off('end', clear);
      if (running?.jobId === id) running = null;
    };
    jobs.on('end', clear);
    return { jobId: id };
  }

  return {
    getState: () => ({ running, recent: repo.recent(15) }),
    run,
    cancel: (jobId) => ({ cancelled: jobs.cancel(jobId) }),
  };
}
