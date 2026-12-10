/**
 * Servicio de topología del proceso principal (fase 12, bloque 3: relevamiento).
 *
 * - Valida el alcance (scope.js) y exige la autorización antes de generar tráfico.
 *   La autorización queda en el registro de actividad aunque la corrida no termine.
 * - Comparte el JobManager con las mediciones: no corre en paralelo con otra prueba.
 * - Ping con las herramientas del sistema (PING.EXE en Windows, iputils en Linux), un eco
 *   por dirección; TCP y DNS con Node. Todo con límites de concurrencia, ritmo y tiempo.
 * - Cancelación o tiempo agotado: se guarda lo relevado hasta ese momento con su estado.
 * - Eventos a la interfaz por 'topo:event' (progress / finished).
 */
import dns from 'node:dns';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import { tcpProbe as defaultTcpProbe } from '../services/connectivity.js';
import * as winPing from '../services/diagnostics/ping.js';
import * as linuxPing from '../services/diagnostics/ping-linux.js';
import { createNeighborReader } from '../services/topology/neighbors.js';
import { analyzeScope, suggestScopes } from '../services/topology/scope.js';
import { DEFAULT_LIMITS, runDiscovery } from '../services/topology/discovery.js';
import { DISCOVERY_PORTS } from '../services/topology/classify.js';
import { buildTopologyModel, layoutTopology, renderTopologySvg } from '../services/topology/map.js';

const JOB_TIMEOUT_MS = 20 * 60 * 1000;
const OS_NAME = { win32: 'Windows', linux: 'Linux' };

/** Quita los BigInt internos del análisis para enviarlo por IPC. */
export function publicAnalysis(a) {
  return { ok: a.ok, addressCount: a.addressCount, errors: a.errors, warnings: a.warnings, routed: a.routed, entries: a.entries.map(({ span, ...e }) => e) };
}

/** Un eco ICMP con la herramienta del sistema. */
export function createPingOnce({ exec, platform = process.platform }) {
  const linux = platform === 'linux';
  return async function pingOnce(ip, { signal, timeoutMs }) {
    if (linux && !exec.hasTool('ping')) throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'ping no está instalado (paquete «iputils-ping»).', detail: 'falta ping' });
    const impl = linux ? linuxPing : winPing;
    const reader = linux ? linuxPing.createPingReader(ip, 1) : winPing.createPingReader(ip);
    const waitMs = linux ? Math.ceil(timeoutMs / 1000) * 1000 : timeoutMs;
    const result = await exec.run('ping', impl.buildPingArgs({ ip, count: 1, timeoutMs }), { timeoutMs: waitMs + 4000, signal, onStdout: (c) => reader.push(c) });
    if (linux) {
      const failure = linuxPing.pingFailure(result, reader.parsedCount());
      if (failure) throw failure;
    }
    const probe = reader.end()[0];
    return probe?.reply ? { reply: true, timeMs: probe.timeMs, ttl: probe.ttl ?? null } : { reply: false, timeMs: null, ttl: null };
  };
}

/** Resolución inversa con tiempo máximo (los servidores DNS del sistema). */
export async function reverseLookup(ip, { timeoutMs }) {
  const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 1 });
  let timer;
  try {
    return await Promise.race([
      resolver.reverse(ip),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          resolver.cancel();
          reject(new Error('timeout'));
        }, timeoutMs + 200);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {object} deps
 * @param {object} deps.exec, deps.jobs, deps.repo, deps.networkInfo
 * @param {(channel: string, payload: unknown) => void} deps.broadcast
 * @param {object} [deps.testOverrides]  solo la autoverificación: { allowLoopback, readNeighbors, limits }
 * @param {(o: { defaultName: string, format: string }) => Promise<string|null>} [deps.chooseSavePath]  diálogo de guardado
 * @param {(svg: string, size: { width: number, height: number }) => Promise<Buffer>} [deps.renderPng]
 * @param {(file: string, data: string|Buffer) => Promise<void>} [deps.writeFile]
 */
export function createTopologyService({ exec, jobs, repo, networkInfo, broadcast, platform = process.platform, now = () => new Date(), tcpProbe = defaultTcpProbe, testOverrides = null, chooseSavePath = null, renderPng = null, writeFile = null }) {
  const readNeighbors = testOverrides?.readNeighbors ?? createNeighborReader({ exec, platform });
  const pingOnce = createPingOnce({ exec, platform });
  const allowLoopback = Boolean(testOverrides?.allowLoopback);
  let running = null;

  async function analyze(scope) {
    const snapshot = await networkInfo.getSnapshot();
    return { snapshot, analysis: analyzeScope(scope, { snapshot, allowLoopback }) };
  }

  async function start({ networkId, scope, methods, authorization, confirmRouted }) {
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: 'Ya hay un relevamiento en curso.' });
    const network = repo.getNetwork(networkId);
    if (!network) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${networkId}` });
    if (!authorization.confirmed || !authorization.by.trim()) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique quién autorizó el relevamiento y confirme que tiene autorización.', detail: 'sin autorización' });
    }
    const { snapshot, analysis } = await analyze(scope);
    if (!analysis.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: analysis.errors[0], detail: analysis.errors.join(' | ') });
    if (analysis.routed && !confirmRouted) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El alcance incluye redes fuera de las subredes de este equipo: confirme que quiere relevarlas a través del router.', detail: 'alcance enrutado sin confirmar' });
    }

    const scopeTexts = analysis.entries.map((e) => e.text);
    const methodList = ['passive', ...['icmp', 'tcp', 'dns'].filter((m) => methods[m])];
    repo.logRunAuthorized(networkId, { scope: scopeTexts, addressCount: analysis.addressCount, methods: methodList, authorizedBy: authorization.by.trim(), note: authorization.note || null });

    const startedAt = now().toISOString();
    const t0 = performance.now();
    const limits = { ...DEFAULT_LIMITS, ...testOverrides?.limits };
    let release;
    const finished = new Promise((r) => (release = r));

    const { id } = jobs.start(
      'topology-discovery',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('topo:event', { jobId, networkId, ...event });
        let result = null;
        let error = null;
        let status = 'completed';
        try {
          result = await runDiscovery(
            { analysis, snapshot, methods, selfOs: OS_NAME[platform] ?? null },
            {
              readNeighbors,
              pingOnce,
              tcpProbe,
              reverseLookup: testOverrides?.reverseLookup ?? reverseLookup,
              signal,
              now,
              limits,
              progress: (data) => {
                if (running) running.progress = data;
                emit({ type: 'progress', data });
              },
            },
          );
          if (signal.aborted) {
            const reason = serializeError(signal.reason);
            status = reason.code === ErrorCode.TIMEOUT ? 'timeout' : 'cancelled';
            error = reason;
          } else if (result.warnings.some((w) => w.startsWith('No se pudo leer la tabla de vecinos'))) {
            status = 'partial';
          }
        } catch (err) {
          error = serializeError(err);
          status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT ? 'timeout' : 'failed';
        }

        let saved = null;
        try {
          saved = repo.saveRun(
            {
              networkId,
              kind: 'discovery',
              startedAt,
              durationMs: performance.now() - t0,
              status,
              errorCode: error?.code ?? null,
              errorMessage: error?.message ?? null,
              scope: analysis.entries.map(({ span, ...e }) => e),
              addressCount: analysis.addressCount,
              methods: methodList,
              authorizedBy: authorization.by.trim(),
              authorizationNote: authorization.note || null,
              interfaceName: analysis.entries.find((e) => e.interfaceName)?.interfaceName ?? null,
              details: {
                platform,
                limits,
                ports: DISCOVERY_PORTS.map((p) => p.port),
                stats: result?.stats ?? null,
                stagesDone: result?.stagesDone ?? [],
                warnings: result?.warnings ?? [],
                scopeWarnings: analysis.warnings,
                subnets: (snapshot?.adapters ?? [])
                  .filter((a) => a.status === 'up')
                  .map((a) => ({ interfaceName: a.name, type: a.type, ipv4: a.ipv4.map((x) => `${x.address}/${x.prefixLength}`), gateways: a.gateways?.ipv4 ?? [] })),
              },
            },
            { observations: result?.observations ?? [], devices: result?.devices ?? [] },
          );
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, runId: saved?.runId ?? null, deviceCount: result?.devices.length ?? 0, stats: result?.stats ?? null, warnings: result?.warnings ?? [] });
        release();
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return saved;
      },
      { timeoutMs: JOB_TIMEOUT_MS },
    );
    // El servicio queda ocupado hasta que la corrida se guarda, aunque el job ya haya terminado por cancelación.
    running = { jobId: id, networkId, startedAt, progress: null };
    finished.then(() => {
      if (running?.jobId === id) running = null;
    });
    return { jobId: id, addressCount: analysis.addressCount };
  }

  function buildMap(networkId, filter) {
    const network = repo.getNetwork(networkId);
    if (!network) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${networkId}` });
    const model = buildTopologyModel({ devices: repo.listDevices(networkId), runs: repo.listRuns(networkId) }, filter);
    const layout = layoutTopology(model);
    const title = `Topología lógica: ${network.name}${network.client ? ` (${network.client})` : ''}`;
    return { network, model, layout, svg: renderTopologySvg(model, layout, { title, generatedAt: now().toISOString() }) };
  }

  async function exportMap({ networkId, filter, format }) {
    const { network, model, layout, svg } = buildMap(networkId, filter);
    if (!chooseSavePath || !writeFile || (format === 'png' && !renderPng)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La exportación no está disponible.', detail: 'sin dependencias de exportación' });
    const safe = network.name.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'red';
    const defaultName = `v-raptor-topologia-${safe}-${now().toISOString().slice(0, 10)}.${format}`;
    const file = await chooseSavePath({ defaultName, format });
    if (!file) return { saved: false };
    const data = format === 'svg' ? `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n` : await renderPng(svg, { width: layout.width, height: layout.height });
    await writeFile(file, data);
    repo.logExport(networkId, { what: 'map', format, devices: model.counts.shown });
    return { saved: true, fileName: path.basename(file) };
  }

  return {
    getMap({ networkId, filter }) {
      const { model, layout, svg } = buildMap(networkId, filter);
      return { model, svg, width: layout.width, height: layout.height };
    },
    exportMap,
    getState: () => ({ running, ports: DISCOVERY_PORTS, limits: { ...DEFAULT_LIMITS, ...testOverrides?.limits } }),
    async suggestScopes() {
      return suggestScopes(await networkInfo.getSnapshot());
    },
    async previewScope({ scope }) {
      return publicAnalysis((await analyze(scope)).analysis);
    },
    start,
    cancel: (jobId) => ({ cancelled: running?.jobId === jobId ? jobs.cancel(jobId) : false }),
    listNetworks: () => repo.listNetworks(),
    createNetwork: (input) => repo.createNetwork(input),
    updateNetwork: ({ id, ...patch }) => repo.updateNetwork(id, patch),
    deleteNetwork: ({ id }) => {
      if (running?.networkId === id) throw new VRaptorError(ErrorCode.BUSY, { message: 'Hay un relevamiento en curso en esta red.' });
      return repo.deleteNetwork(id);
    },
    listDevices: ({ networkId }) => repo.listDevices(networkId),
    listRuns: ({ networkId }) => repo.listRuns(networkId),
  };
}
