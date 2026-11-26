/**
 * Servicio de diagnóstico: ping, traceroute, DNS, TCP, HTTP y diagnóstico guiado.
 *
 * - Un solo destino por prueba; sin rangos ni barridos de puertos.
 * - Los nombres los resuelve V-RAPTOR: ping y tracert reciben siempre una IP.
 * - Comparte el JobManager con las mediciones: no corre en paralelo con una prueba de
 *   Internet o LAN (alteraría sus resultados). Toda prueba es cancelable y se guarda.
 * - Eventos a la interfaz por 'diag:event' (progress / finished).
 */
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import { buildPingArgs, createPingReader, interpretPing, summarizePing } from '../services/diagnostics/ping.js';
import { buildTracerouteArgs, createTracerouteReader, interpretTraceroute } from '../services/diagnostics/traceroute.js';
import { interpretDns, runDnsQuery } from '../services/diagnostics/dns.js';
import { interpretHttp, interpretTcp, resolveTarget, runHttpTest, runTcpTest } from '../services/diagnostics/tcp-http.js';
import { runGuided } from '../services/diagnostics/guided.js';
import { toDiagnosticRow } from '../persistence/diagnostics.js';

export function createDiagnosticsService({ exec, jobs, repo, networkInfo, connectivity, broadcast, lookup, now = () => new Date() }) {
  let running = null;

  async function ping({ host, count, timeoutMs }, { signal, progress }) {
    const ip = await resolveTarget(host, lookup);
    const reader = createPingReader(ip, (p) => progress({ kind: 'ping', probe: p }));
    await exec.run('ping', buildPingArgs({ ip, count, timeoutMs }), { timeoutMs: count * (timeoutMs + 1200) + 5000, signal, onStdout: (c) => reader.push(c) });
    const probes = reader.end();
    const summary = summarizePing(probes, count);
    return { target: host === ip ? ip : `${host} (${ip})`, ip, probes, summary, ...interpretPing(summary, { target: host === ip ? ip : `${host} (${ip})` }) };
  }

  const TOOLS = {
    ping: { timeoutMs: (p) => p.count * (p.timeoutMs + 1200) + 15000, target: (p) => p.host, run: ping },
    traceroute: {
      timeoutMs: (p) => Math.min(p.maxHops * 3 * (p.timeoutMs + 300) + 15000, 9 * 60 * 1000),
      target: (p) => p.host,
      async run({ host, maxHops, timeoutMs }, { signal, progress }) {
        const ip = await resolveTarget(host, lookup);
        const reader = createTracerouteReader((h) => progress({ kind: 'hop', hop: h }));
        await exec.run('tracert', buildTracerouteArgs({ ip, maxHops, timeoutMs }), { timeoutMs: Math.min(maxHops * 3 * (timeoutMs + 300) + 10000, 9 * 60 * 1000), signal, onStdout: (c) => reader.push(c) });
        const hops = reader.end();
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
