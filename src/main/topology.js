/**
 * Servicio de topología del proceso principal (fase 12): relevamiento (bloque 3), mapa
 * (bloque 4), segmentación (bloque 5), planificador (bloque 6), seguridad (bloque 7: hallazgos
 * y verificación de aislamiento) y simulación (bloque 8: comparación y aceptación de una propuesta).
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
import { analyzeSegmentation, containerLabel, deriveSegments, validateSegmentInput } from '../services/topology/segmentation.js';
import { ISOLATION_LIMITS, SECURITY_RULES, analyzeCurrentSecurity, analyzeProposalSecurity, runIsolation, summarize, validateIsolationTargets } from '../services/topology/security.js';
import { simulateProposal } from '../services/topology/simulation.js';
import { BUILTIN_PROFILES, ENDPOINTS, PROFILE_DEFAULTS, SERVICES, TRUST_LEVELS, PROPOSAL_DOCUMENT, documentFromCurrent, emptyDocument, priorityTemplate, suggestAddressing, suggestAssignment, validateProposal } from '../services/topology/planner.js';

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
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: running.kind === 'isolation' ? 'Hay una verificación de aislamiento en curso.' : 'Ya hay un relevamiento en curso.' });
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
    running = { jobId: id, kind: 'discovery', networkId, startedAt, progress: null };
    finished.then(() => {
      if (running?.jobId === id) running = null;
    });
    return { jobId: id, addressCount: analysis.addressCount };
  }

  function requireNetwork(networkId) {
    const network = repo.getNetwork(networkId);
    if (!network) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${networkId}` });
    return network;
  }

  function buildMap(networkId, filter) {
    const network = requireNetwork(networkId);
    const model = buildTopologyModel({ devices: repo.listDevices(networkId), runs: repo.listRuns(networkId), segments: repo.listSegments(networkId) }, filter);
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

  /* ---------- Seguridad (bloque 7) ---------- */

  /** Subredes y gateways IPv4 de las interfaces activas de este equipo (origen de una verificación). */
  const originOf = (snapshot) => {
    const up = (snapshot?.adapters ?? []).filter((a) => a.status === 'up' && a.ipv4.length);
    return {
      interfaces: up.map((a) => a.name),
      subnets: up.flatMap((a) => a.ipv4.map((x) => `${x.address}/${x.prefixLength}`)),
      gateways: up.flatMap((a) => a.gateways?.ipv4 ?? []),
    };
  };

  function getSecurity({ networkId }) {
    requireNetwork(networkId);
    const devices = repo.listDevices(networkId);
    const runs = repo.listRuns(networkId);
    const isolationRuns = repo.listRuns(networkId, { kind: 'isolation', limit: 100 });
    const segmentation = analyzeSegmentation({ devices, runs, stored: repo.listSegments(networkId), ipMacs: repo.listIpMacs(networkId) });
    const findings = repo.syncFindings({ networkId, scope: 'current', runId: runs[0]?.id ?? null }, analyzeCurrentSecurity({ devices, segmentation, isolationRuns, runs }));
    const active = findings.filter((f) => f.status === 'open' || f.status === 'accepted');
    // Destinos sugeridos para la verificación: gateways, equipos críticos y de infraestructura del inventario.
    const suggestions = devices
      .filter((d) => d.ip && !d.ip.includes(':') && !(d.evidence ?? []).some((e) => e.kind === 'self'))
      .map((d) => ({ d, type: d.userType ?? d.inferredType ?? 'unknown', crit: d.userCriticality === 'critical' }))
      .filter((x) => x.crit || ['router', 'switch', 'firewall', 'access-point', 'server'].includes(x.type))
      .map((x) => ({ ip: x.d.ip, label: x.d.userName ?? x.d.hostname ?? null, type: x.type, critical: x.crit }));
    return {
      findings,
      summary: { ...summarize(findings), active: summarize(active).bySeverity },
      analyzedRuns: runs.length,
      isolationRuns: isolationRuns.map((r) => ({ id: r.id, startedAt: r.startedAt, status: r.status, durationMs: r.durationMs, authorizedBy: r.authorizedBy, origin: r.details.origin, results: r.details.results ?? [], probes: r.details.probes ?? 0, total: r.details.total ?? 0 })),
      suggestions,
      rules: SECURITY_RULES,
      defaults: { ports: [22, 53, 80, 443, 445, 3389, 8080, 8443], limits: ISOLATION_LIMITS },
      limitations: [
        'Los hallazgos de la red actual se basan en lo que se ve desde este equipo: relevamientos, segmentación y verificaciones de aislamiento.',
        'Un puerto abierto o una subred compartida es una condición de riesgo, no una vulnerabilidad confirmada: no se identifica el software ni su versión.',
        'El filtrado entre segmentos solo se confirma con la verificación de aislamiento, desde el segmento que debería estar aislado.',
        runs.length ? null : 'No hay relevamientos de esta red: el análisis está vacío porque no hay datos, no porque no haya riesgos.',
      ].filter(Boolean),
    };
  }

  function getProposalSecurity({ proposalId, version = null }) {
    const proposal = requireProposal(proposalId);
    const n = version ?? proposal.lastVersion;
    const v = repo.getVersion(proposalId, n);
    if (!v) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión ${n} no existe.`, detail: `proposal ${proposalId} v${n}` });
    const ctx = planningContext(proposal.networkId);
    const validation = validateProposal(v.document, ctx);
    const findings = repo.syncFindings({ networkId: proposal.networkId, scope: 'proposal', proposalVersionId: v.id }, analyzeProposalSecurity(v.document, { devices: ctx.devices, profiles: ctx.profiles, validation }));
    return { proposal: { id: proposal.id, name: proposal.name, lastVersion: proposal.lastVersion }, version: n, rules: SECURITY_RULES, findings, summary: summarize(findings), validationOk: validation.ok };
  }

  function setFindingStatus({ findingId, status, note }) {
    if (!repo.getFinding(findingId)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El hallazgo indicado no existe.', detail: `finding ${findingId}` });
    const clean = note?.trim() || null;
    if (status === 'false-positive' && !clean) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique por qué es un falso positivo.', detail: 'sin nota' });
    return repo.setFindingStatus(findingId, status, clean);
  }

  /**
   * Verificación de aislamiento (§3.6): desde el segmento al que está conectado este equipo, un
   * ping y una conexión TCP (sin enviar datos) a cada destino interno que indica el usuario.
   */
  async function startIsolation({ networkId, origin, targets, icmp, authorization }) {
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: running.kind === 'isolation' ? 'Ya hay una verificación en curso.' : 'Hay un relevamiento en curso.' });
    requireNetwork(networkId);
    if (!authorization.confirmed || !authorization.by.trim()) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique quién autorizó la verificación y confirme que tiene autorización.', detail: 'sin autorización' });
    }
    if (!origin.label.trim()) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique a qué segmento está conectado este equipo.', detail: 'sin origen' });
    const v = validateIsolationTargets(targets, { allowLoopback });
    if (!v.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: v.errors[0], detail: v.errors.join(' | ') });
    const where = originOf(await networkInfo.getSnapshot());
    const originData = { label: origin.label.trim(), trust: origin.trust, ...where };
    const methodList = [...(icmp ? ['icmp'] : []), 'tcp'];
    repo.logRunAuthorized(networkId, { kind: 'isolation', origin: originData, targets: v.targets.map((t) => t.ip), methods: methodList, authorizedBy: authorization.by.trim(), note: authorization.note || null });

    const startedAt = now().toISOString();
    const t0 = performance.now();
    const limits = { ...ISOLATION_LIMITS, ...testOverrides?.isolationLimits };
    let release;
    const finished = new Promise((r) => (release = r));
    const { id } = jobs.start(
      'topology-isolation',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('topo:event', { jobId, kind: 'isolation', networkId, ...event });
        let result = null;
        let error = null;
        let status = 'completed';
        try {
          result = await runIsolation({ targets: v.targets, icmp }, { tcpProbe, pingOnce, signal, limits, progress: (data) => {
            if (running) running.progress = data;
            emit({ type: 'progress', data });
          } });
          if (signal.aborted) {
            error = serializeError(signal.reason);
            status = error.code === ErrorCode.TIMEOUT ? 'timeout' : 'cancelled';
          } else if (result.results.some((t) => t.ping?.error)) status = 'partial';
        } catch (err) {
          error = serializeError(err);
          status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT ? 'timeout' : 'failed';
        }
        let saved = null;
        try {
          saved = repo.saveRun({
            networkId,
            kind: 'isolation',
            startedAt,
            durationMs: performance.now() - t0,
            status,
            errorCode: error?.code ?? null,
            errorMessage: error?.message ?? null,
            scope: v.targets,
            addressCount: v.targets.length,
            methods: methodList,
            authorizedBy: authorization.by.trim(),
            authorizationNote: authorization.note || null,
            interfaceName: where.interfaces[0] ?? null,
            details: { platform, origin: originData, limits, results: result?.results ?? [], probes: result?.probes ?? 0, total: result?.total ?? 0 },
          });
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, runId: saved?.runId ?? null });
        release();
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return saved;
      },
      { timeoutMs: 10 * 60 * 1000 },
    );
    running = { jobId: id, kind: 'isolation', networkId, startedAt, progress: null };
    finished.then(() => {
      if (running?.jobId === id) running = null;
    });
    return { jobId: id, probes: v.targets.reduce((n, t) => n + t.ports.length + (icmp ? 1 : 0), 0), origin: originData };
  }

  /* ---------- Segmentación (bloque 5) ---------- */

  function getSegmentation({ networkId }) {
    requireNetwork(networkId);
    const devices = repo.listDevices(networkId);
    const result = analyzeSegmentation({ devices, runs: repo.listRuns(networkId), stored: repo.listSegments(networkId), ipMacs: repo.listIpMacs(networkId) });
    const byId = new Map(devices.map((d) => [d.id, d]));
    const brief = (id) => {
      const d = byId.get(id);
      return { id, ip: d.ip, name: d.userName ?? d.hostname ?? null, type: d.userType ?? d.inferredType ?? 'unknown', typeOrigin: d.userType ? 'user' : 'inferred', criticality: d.userCriticality ?? null };
    };
    return { ...result, segments: result.segments.map((s) => ({ ...s, devices: s.deviceIds.map(brief) })), groups: result.groups.map((g) => ({ ...g, devices: g.deviceIds.map(brief) })) };
  }

  /** Guarda los datos del usuario de un segmento: anotación de uno observado o segmento declarado. */
  function saveSegment({ networkId, cidr, name, gateway, vlanId, notes }) {
    requireNetwork(networkId);
    const derived = deriveSegments({ runs: repo.listRuns(networkId), stored: [] });
    const pre = validateSegmentInput({ cidr });
    const observed = pre.ok && derived.segments.get(`s:${pre.cidr}`)?.observed === true;
    const v = validateSegmentInput({ cidr, gateway, observed });
    if (!v.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: v.error, detail: 'segmento no válido' });
    const clean = (t) => (t && t.trim() ? t.trim() : null);
    const data = { name: clean(name), gateway: observed ? null : clean(gateway), vlanId: vlanId ?? null, notes: clean(notes) };
    // Un observado sin datos del usuario no necesita fila.
    if (observed && !data.name && !data.vlanId && !data.notes) {
      repo.deleteSegment(networkId, v.cidr);
      return { cidr: v.cidr, origin: 'observed', saved: false };
    }
    const row = repo.saveSegment(networkId, { cidr: v.cidr, family: v.family, origin: observed ? 'observed' : 'user', ...data });
    return { cidr: row.cidr, origin: row.origin, saved: true };
  }

  function listDevicesWithSegment({ networkId }) {
    const devices = repo.listDevices(networkId);
    const derived = deriveSegments({ devices, runs: repo.listRuns(networkId), stored: repo.listSegments(networkId) });
    const containers = new Map([...derived.segments.values()].map((s) => [s.id, { ...s, kind: 'segment' }]).concat([...derived.groups.values()].map((g) => [g.id, g])));
    return devices.map((d) => {
      const c = containers.get(derived.assignment.get(d.id));
      return { ...d, segmentId: c?.id ?? null, segmentLabel: c ? containerLabel(c) : null, vlanId: c?.vlanId ?? null };
    });
  }

  function updateDevice({ id, ...patch }) {
    const d = repo.getDevice(id);
    if (!d) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El equipo indicado no existe.', detail: `device ${id}` });
    const clean = (t) => (typeof t === 'string' ? t.trim() || null : t);
    return repo.updateDevice(id, Object.fromEntries(Object.entries(patch).map(([k, val]) => [k, clean(val)])));
  }

  /* ---------- Planificador (bloque 6) ---------- */

  let profilesLoaded = false;
  const listProfiles = () => {
    if (!profilesLoaded) {
      repo.ensureProfiles(BUILTIN_PROFILES);
      profilesLoaded = true;
    }
    return repo.listProfiles();
  };

  /** Lo que la validación y las sugerencias necesitan de la red actual. */
  function planningContext(networkId) {
    const devices = repo.listDevices(networkId);
    const runs = repo.listRuns(networkId);
    const stored = repo.listSegments(networkId);
    const derived = deriveSegments({ devices, runs, stored });
    return { devices, runs, stored, current: [...derived.segments.values()].map((x) => ({ cidr: x.cidr, name: x.name })), profiles: listProfiles() };
  }

  const briefDevice = (d) => ({ id: d.id, ip: d.ip, mac: d.mac, name: d.userName ?? d.hostname ?? null, type: d.userType ?? d.inferredType ?? 'unknown', typeOrigin: d.userType ? 'user' : 'inferred', certainty: d.userType ? null : d.inferredTypeCertainty ?? 'unverifiable', criticality: d.userCriticality ?? null });

  function requireProposal(id) {
    const p = repo.getProposal(id);
    if (!p) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta indicada no existe.', detail: `proposal ${id}` });
    return p;
  }

  function getProposal({ proposalId, version = null }) {
    const proposal = requireProposal(proposalId);
    const n = version ?? proposal.lastVersion;
    const v = repo.getVersion(proposalId, n);
    if (!v) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión ${n} no existe.`, detail: `proposal ${proposalId} v${n}` });
    const ctx = planningContext(proposal.networkId);
    return {
      proposal,
      versions: repo.listVersions(proposalId),
      version: v,
      // Validación con el inventario de hoy (la guardada es la del momento en que se creó la versión).
      validationNow: validateProposal(v.document, ctx),
      context: { devices: ctx.devices.map(briefDevice), current: ctx.current, profiles: ctx.profiles, services: SERVICES, endpoints: ENDPOINTS, trustLevels: TRUST_LEVELS },
    };
  }

  function createProposal({ networkId, name, description, start }) {
    requireNetwork(networkId);
    const ctx = planningContext(networkId);
    const document =
      start === 'template' ? priorityTemplate(ctx.profiles) : start === 'current' ? documentFromCurrent(analyzeSegmentation({ devices: ctx.devices, runs: ctx.runs, stored: ctx.stored })) : emptyDocument();
    const note = { template: 'Versión inicial: plantilla de invitados separados del tráfico crítico.', current: 'Versión inicial: copia de la segmentación actual.', empty: 'Versión inicial vacía.' }[start];
    const id = repo.createProposal(networkId, { name: name.trim(), description: description?.trim() || null }, { document, validation: validateProposal(document, ctx), note, basedOnRunId: ctx.runs[0]?.id ?? null });
    return getProposal({ proposalId: id });
  }

  function saveProposalVersion({ proposalId, document, note }) {
    const proposal = requireProposal(proposalId);
    if (proposal.archivedAt) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta está archivada: desarchívela para editarla.', detail: 'archivada' });
    const doc = PROPOSAL_DOCUMENT(document);
    const ctx = planningContext(proposal.networkId);
    const validation = validateProposal(doc, ctx);
    const version = repo.saveVersion(proposalId, { document: doc, validation, note: note?.trim() || null, basedOnRunId: ctx.runs[0]?.id ?? null });
    return { version, validation };
  }

  /* ---------- Simulación (bloque 8) ---------- */

  /**
   * Simula una versión guardada o, si se pasa `document`, la copia de trabajo sin guardar.
   * No escribe nada: ni en los datos observados ni en la propuesta.
   */
  function simulate({ proposalId, version = null, document = null }) {
    const proposal = requireProposal(proposalId);
    let doc;
    let n = null;
    if (document) doc = PROPOSAL_DOCUMENT(document);
    else {
      n = version ?? proposal.lastVersion;
      const v = repo.getVersion(proposalId, n);
      if (!v) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión ${n} no existe.`, detail: `proposal ${proposalId} v${n}` });
      doc = v.document;
    }
    const ctx = planningContext(proposal.networkId);
    const validation = validateProposal(doc, ctx);
    const segmentation = analyzeSegmentation({ devices: ctx.devices, runs: ctx.runs, stored: ctx.stored, ipMacs: repo.listIpMacs(proposal.networkId) });
    const result = simulateProposal(doc, { devices: ctx.devices, segmentation, profiles: ctx.profiles, validation, basedOnRun: ctx.runs[0] ?? null });
    return { proposalId, version: n, unsaved: Boolean(document), acceptedVersion: proposal.acceptedVersion, ...result };
  }

  /**
   * Acepta una versión guardada: exige que la simulación no tenga errores y que el usuario
   * reconozca los avisos. Solo marca la versión en la propuesta y lo anota en el registro de
   * actividad; no toca la red ni los datos observados.
   */
  function acceptProposal({ proposalId, version, acknowledgeWarnings }) {
    const proposal = requireProposal(proposalId);
    if (proposal.archivedAt) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta está archivada: desarchívela para aceptarla.', detail: 'archivada' });
    const sim = simulate({ proposalId, version });
    if (!sim.summary.canAccept) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión ${version} tiene ${sim.summary.blockers} error(es): corríjalos antes de aceptarla.`, detail: 'errores en la simulación' });
    if (sim.summary.warnings && !acknowledgeWarnings) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La simulación tiene ${sim.summary.warnings} aviso(s): revíselos y confirme que los conoce.`, detail: 'avisos sin reconocer' });
    const p = repo.acceptVersion(proposalId, version, {
      warnings: sim.summary.warnings,
      basedOnRunId: sim.basis.runId,
      devicesMoving: sim.devices.moves.length,
      readdress: sim.devices.moves.filter((m) => m.readdress).length,
      unassigned: sim.devices.unassigned.length,
    });
    return { proposal: p, simulation: sim };
  }

  function withdrawAcceptance({ proposalId }) {
    const proposal = requireProposal(proposalId);
    if (!proposal.acceptedVersion) return { proposal };
    return { proposal: repo.acceptVersion(proposalId, null, { withdrawn: proposal.acceptedVersion }) };
  }

  return {
    listProfiles,
    updateProfile: ({ key, name, description, defaults }) => {
      listProfiles();
      return repo.updateProfile(key, { name: name.trim(), description: description?.trim() || null, defaults: PROFILE_DEFAULTS(defaults) });
    },
    resetProfile: ({ key }) => {
      const b = BUILTIN_PROFILES.find((p) => p.key === key);
      if (!b) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Solo se restablecen los perfiles iniciales.', detail: `profile ${key}` });
      listProfiles();
      return repo.updateProfile(key, b);
    },
    listProposals: ({ networkId }) => {
      requireNetwork(networkId);
      return repo.listProposals(networkId);
    },
    createProposal,
    getProposal,
    updateProposal: ({ proposalId, name, description, archived }) => {
      requireProposal(proposalId);
      const patch = {};
      if (name !== undefined) patch.name = name.trim();
      if (description !== undefined) patch.description = description?.trim() || null;
      if (archived !== undefined) patch.archived_at = archived ? now().toISOString() : null;
      return repo.updateProposal(proposalId, patch);
    },
    validateProposal: ({ networkId, document }) => {
      requireNetwork(networkId);
      return validateProposal(document, planningContext(networkId));
    },
    saveProposalVersion,
    suggestAddressing: ({ networkId, document, base }) => {
      requireNetwork(networkId);
      const ctx = planningContext(networkId);
      const r = suggestAddressing(document, { base, current: ctx.current, profiles: ctx.profiles });
      if (!r.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: r.error, detail: 'sugerencia de direccionamiento' });
      return { document: r.document, changes: r.changes, validation: validateProposal(r.document, ctx) };
    },
    suggestAssignment: ({ networkId, document }) => {
      requireNetwork(networkId);
      const ctx = planningContext(networkId);
      const r = suggestAssignment(document, { devices: ctx.devices, profiles: ctx.profiles });
      return { ...r, validation: validateProposal(r.document, ctx) };
    },
    simulate,
    acceptProposal,
    withdrawAcceptance,
    getSecurity,
    getProposalSecurity,
    setFindingStatus,
    startIsolation,
    getSegmentation,
    saveSegment,
    deleteSegment: ({ networkId, cidr }) => {
      requireNetwork(networkId);
      const v = validateSegmentInput({ cidr });
      if (!v.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: v.error, detail: 'segmento no válido' });
      return repo.deleteSegment(networkId, v.cidr);
    },
    updateDevice,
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
    listDevices: listDevicesWithSegment,
    listRuns: ({ networkId }) => repo.listRuns(networkId),
  };
}
