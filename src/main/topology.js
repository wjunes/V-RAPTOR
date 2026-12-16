/**
 * Servicio de topología del proceso principal (fase 12): relevamiento (bloque 3), mapa
 * (bloque 4), segmentación (bloque 5), planificador (bloque 6), seguridad (bloque 7: hallazgos
 * y verificación de aislamiento), simulación (bloque 8: comparación y aceptación de una propuesta)
 * y plan de implementación y exportación (bloque 9).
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
import { ptrName } from '../core/cidr.js';
import { tcpProbe as defaultTcpProbe } from '../services/connectivity.js';
import * as winPing from '../services/diagnostics/ping.js';
import * as linuxPing from '../services/diagnostics/ping-linux.js';
import { createNeighborReader } from '../services/topology/neighbors.js';
import { analyzeScope, suggestScopes } from '../services/topology/scope.js';
import { DEFAULT_LIMITS, runDiscovery } from '../services/topology/discovery.js';
import { DISCOVERY_PORTS } from '../services/topology/classify.js';
import { buildTopologyModel, layoutTopology, renderTopologySvg } from '../services/topology/map.js';
import { analyzeSegmentation, containerLabel, deriveSegments, validateSegmentInput } from '../services/topology/segmentation.js';
import { analyzeFirewalls } from '../services/intel/firewall.js';
import { analyzeGuestIsolation } from '../services/topology/guest-isolation.js';
import { ISOLATION_LIMITS, SECURITY_RULES, analyzeCurrentSecurity, analyzeProposalSecurity, runIsolation, summarize, validateIsolationTargets } from '../services/topology/security.js';
import { simulateProposal } from '../services/topology/simulation.js';
import { ANONYMOUS_NETWORK, anonymize, buildArchitecture, buildPlan, proposalTables } from '../services/topology/plan.js';
import { blocksToHtml, blocksToMarkdown, documentBlocks, exportComparison as renderComparison, exportTable, topologyFileName } from '../reports/topology.js';
import { BUILTIN_PROFILES, ENDPOINTS, PROFILE_DEFAULTS, SERVICES, TRUST_LEVELS, PROPOSAL_DOCUMENT, documentFromCurrent, emptyDocument, priorityTemplate, suggestAddressing, suggestAssignment, validateProposal } from '../services/topology/planner.js';
import { localDay } from '../core/dates.js';
import { createClient as defaultSnmpClient } from '../services/snmp/client.js';
import { SNMP_LIMITS, runSnmp, runStatus, validateSnmpTargets } from '../services/snmp/run.js';
import { applySnmp } from '../services/snmp/model.js';
import { createApiClient as defaultApiClient } from '../services/api/client.js';
import { API_RUN_LIMITS, runApi, validateApiTargets } from '../services/api/run.js';
import { createRegistry } from '../services/intel/registry.js';
import { FORTIOS_DEFAULT_VDOM } from '../services/intel/adapters/fortios-api.js';
import { correlate } from '../services/intel/correlate.js';
import { FDB_STALE_DAYS, staleDaysOf } from '../services/intel/forwarding.js';
import { compareRuns as compareSnapshots, eventsFromComparison, snapshotRun } from '../services/topology/compare.js';
import { checkNetwork, decideSchedule, nextRunAt, referenceGatewayMac, validateScheduleTiming } from '../services/topology/schedule.js';

const JOB_TIMEOUT_MS = 20 * 60 * 1000;
const OS_NAME = { win32: 'Windows', linux: 'Linux' };

const isVirtual = (a) => Boolean(a.virtual) || a.type === 'virtual';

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

/**
 * DNS inverso con tiempo máximo: consulta PTR a los servidores DNS del sistema. No usa `resolver.reverse`
 * porque esa función (gethostbyaddr de c-ares) lee antes el archivo hosts local: un nombre
 * escrito ahí por otro programa (por ejemplo, Docker Desktop) aparecería como si lo diera la red.
 */
export async function reverseLookup(ip, { timeoutMs }) {
  const name = ptrName(ip);
  if (!name) return [];
  const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 1 });
  let timer;
  try {
    return await Promise.race([
      resolver.resolvePtr(name),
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
 * @param {() => number} [deps.fdbStaleDays]  umbral de antigüedad de la tabla de reenvío en días (Configuración, N-D7)
 */
export function createTopologyService({
  exec,
  jobs,
  repo,
  networkInfo,
  broadcast,
  platform = process.platform,
  now = () => new Date(),
  tcpProbe = defaultTcpProbe,
  testOverrides = null,
  chooseSavePath = null,
  renderPng = null,
  renderPdf = null,
  writeFile = null,
  appVersion = 'dev',
  logoDataUri = null,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  snmpCredentials = null,
  createSnmpClient = defaultSnmpClient,
  apiCredentials = null,
  tlsPins = null,
  createApiClient = defaultApiClient,
  registry = null,
  wifiRepo = null,
  fdbStaleDays = () => FDB_STALE_DAYS.default,
}) {
  const readNeighbors = testOverrides?.readNeighbors ?? createNeighborReader({ exec, platform });
  const pingOnce = createPingOnce({ exec, platform });
  const allowLoopback = Boolean(testOverrides?.allowLoopback);
  let running = null;
  /** Umbral de antigüedad de la tabla de reenvío (N-D7), de la Configuración; 1 a 90 días. */
  const staleDays = () => staleDaysOf(fdbStaleDays());

  async function analyze(scope) {
    const snapshot = await networkInfo.getSnapshot();
    return { snapshot, analysis: analyzeScope(scope, { snapshot, allowLoopback }) };
  }

  async function start({ networkId, scope, methods, authorization, confirmRouted }) {
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: busyMessage() });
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
    const { jobId, addressCount } = launchDiscovery({ networkId, analysis, snapshot, methods, authorization });
    return { jobId, addressCount };
  }

  /**
   * Corre un relevamiento ya validado y autorizado: el mismo camino para el manual y el programado.
   * `done` se resuelve cuando la corrida quedó guardada, con su estado y los cambios (fase 13).
   */
  function launchDiscovery({ networkId, analysis, snapshot, methods, authorization, scheduleId = null }) {
    const methodList = ['passive', ...['icmp', 'tcp', 'dns'].filter((m) => methods[m])];
    const startedAt = now().toISOString();
    const t0 = performance.now();
    const limits = { ...DEFAULT_LIMITS, ...testOverrides?.limits };
    let release;
    const finished = new Promise((r) => (release = r));

    const { id } = jobs.start(
      'topology-discovery',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('topo:event', { jobId, networkId, ...(scheduleId ? { scheduleId } : {}), ...event });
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
              scheduleId,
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
        // Fase 13: cambios desde el relevamiento completo anterior. Un error acá no invalida la corrida.
        let monitor = null;
        if (saved && status === 'completed') {
          try {
            monitor = monitorAfterRun(networkId, saved.runId);
          } catch (err) {
            monitor = { error: serializeError(err) };
          }
        }
        emit({ type: 'finished', status, error, runId: saved?.runId ?? null, deviceCount: result?.devices.length ?? 0, stats: result?.stats ?? null, warnings: result?.warnings ?? [], monitor });
        release({ status, error, runId: saved?.runId ?? null, monitor });
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return saved;
      },
      { timeoutMs: JOB_TIMEOUT_MS },
    );
    // El servicio queda ocupado hasta que la corrida se guarda, aunque el job ya haya terminado por cancelación.
    running = { jobId: id, kind: 'discovery', networkId, startedAt, progress: null, scheduleId };
    finished.then(() => {
      if (running?.jobId === id) running = null;
    });
    return { jobId: id, addressCount: analysis.addressCount, done: finished };
  }

  function requireNetwork(networkId) {
    const network = repo.getNetwork(networkId);
    if (!network) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La red indicada no existe.', detail: `network ${networkId}` });
    return network;
  }

  /**
   * Inventario con lo derivado de las lecturas SNMP (bloque 11.4): tipo de los equipos consultados,
   * MAC por la tabla ARP, ubicación (switch y puerto) y VLAN observadas. Se calcula al leer; no se guarda.
   */
  function currentDevices(networkId) {
    return applySnmp({ devices: repo.listDevices(networkId), readings: repo.listSnmpReadings(networkId), now: now().getTime(), staleDays: staleDays() });
  }

  /**
   * Correlación entre equipos (fase 15, bloque 15.6): enlaces con su clase de evidencia, capa
   * lógica y discrepancias, con el estado que el usuario les dio. Se calcula al leer.
   */
  function intelOf(networkId, devices) {
    // Adaptadores con credencial de API en la red (15.9.1): el perfil de capacidades no dice «sin credenciales» si hay una.
    const apiAdapters = new Set((apiCredentials?.list({ networkId }) ?? []).map((c) => c.adapter));
    // Con la última lectura por API de cada equipo (15.9.3.1, A-D2).
    return correlate({ devices, readings: repo.listSnmpReadings(networkId), apiReadings: repo.listApiReadings(networkId), now: now().getTime(), staleDays: staleDays(), statuses: repo.listDiscrepancyStatuses(networkId), apiAdapters });
  }

  /** Si hay lecturas de equipos para la correlación: SNMP o, desde 15.9.3.1, por API. */
  const hasReadings = (networkId, snmpModel) => Boolean(snmpModel?.available) || repo.listApiReadings(networkId).some((a) => a.data);

  function getIntel({ networkId }) {
    requireNetwork(networkId);
    return intelOf(networkId, currentDevices(networkId).devices);
  }

  /** Estado que el usuario da a una discrepancia: solo a una que existe en la correlación actual. */
  function setDiscrepancyStatus({ networkId, fingerprint, status, note = null }) {
    requireNetwork(networkId);
    const current = getIntel({ networkId }).discrepancies.find((d) => d.fingerprint === fingerprint);
    if (!current) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La discrepancia indicada no existe en los datos actuales.', detail: 'discrepancy' });
    const text = typeof note === 'string' && note.trim() ? note.trim() : null;
    return repo.setDiscrepancyStatus(networkId, fingerprint, status, text);
  }

  function buildMap(networkId, filter) {
    const network = requireNetwork(networkId);
    const { devices: base, model: snmp } = currentDevices(networkId);
    const devices = withMonitor(networkId, base);
    const intel = hasReadings(networkId, snmp) ? intelOf(networkId, base) : null;
    const model = buildTopologyModel({ devices, runs: repo.listRuns(networkId), segments: repo.listSegments(networkId), snmp, intel }, filter);
    const layout = layoutTopology(model);
    const title = `Topología lógica: ${network.name}${network.client ? ` (${network.client})` : ''}`;
    return { network, model, layout, svg: renderTopologySvg(model, layout, { title, generatedAt: now().toISOString() }) };
  }

  async function exportMap({ networkId, filter, format }) {
    const { network, model, layout, svg } = buildMap(networkId, filter);
    if (!chooseSavePath || !writeFile || (format === 'png' && !renderPng)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La exportación no está disponible.', detail: 'sin dependencias de exportación' });
    const safe = network.name.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'red';
    const defaultName = `v-raptor-topologia-${safe}-${localDay(now())}.${format}`;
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
    // Sin los adaptadores virtuales internos de este equipo (Hyper-V, WSL, Docker): no son la red
    // a la que está conectado. Un adaptador virtual con gateway (por ejemplo, una VPN) sí cuenta.
    const up = (snapshot?.adapters ?? []).filter((a) => a.status === 'up' && a.ipv4.length && !(isVirtual(a) && !a.gateways?.ipv4?.length));
    return {
      interfaces: up.map((a) => a.name),
      subnets: up.flatMap((a) => a.ipv4.map((x) => `${x.address}/${x.prefixLength}`)),
      gateways: up.flatMap((a) => a.gateways?.ipv4 ?? []),
      // Servidores DNS que usaba este equipo (15.10.2, F-D6): muestran si los invitados dependen de un DNS interno.
      dnsServers: [...new Set(up.flatMap((a) => [...(a.dns?.ipv4 ?? []), ...(a.dns?.ipv6 ?? [])]))],
    };
  };

  /** Datos Wi-Fi de la red para las reglas de Seguridad (fase 14): SSID propios y último escaneo de cada punto. */
  const wifiInput = (networkId) =>
    wifiRepo ? { ssids: wifiRepo.listSsids(networkId), scans: wifiRepo.latestScansByLocation(networkId), approvals: wifiRepo.listApprovals(networkId), history: wifiRepo.bssidHistory(networkId) } : null;

  function getSecurity({ networkId }) {
    requireNetwork(networkId);
    const { devices: base, model: snmp } = currentDevices(networkId);
    const devices = withMonitor(networkId, base);
    const runs = repo.listRuns(networkId);
    const isolationRuns = repo.listRuns(networkId, { kind: 'isolation', limit: 100 });
    const segmentation = analyzeSegmentation({ devices, runs, stored: repo.listSegments(networkId), ipMacs: repo.listIpMacs(networkId), snmp });
    // Correlación entre equipos (fase 15, 15.6.3): hallazgos de cada equipo leído, velocidades distintas y discrepancias.
    const intel = hasReadings(networkId, snmp) ? intelOf(networkId, base) : null;
    const profiles = listProfiles();
    const findings = repo.syncFindings({ networkId, scope: 'current', runId: runs[0]?.id ?? null }, analyzeCurrentSecurity({ devices, segmentation, isolationRuns, runs, snmp, wifi: wifiInput(networkId), intel, profiles }));
    // Aislamiento de invitados con sus cuatro capas (15.10.2): firewalls leídos, SSID, propuesta aceptada y verificaciones.
    const accepted = repo.listProposals(networkId).find((x) => x.acceptedVersion);
    const acceptedDoc = accepted ? repo.getVersion(accepted.id, accepted.acceptedVersion)?.document : null;
    const guestIsolation = analyzeGuestIsolation({
      segments: segmentation.segments ?? [],
      profiles,
      firewalls: intel ? analyzeFirewalls(intel, { segments: segmentation.segments ?? [], profiles }) : [],
      intelDevices: intel?.devices ?? [],
      isolationRuns,
      proposal: acceptedDoc ? { name: accepted.name, version: accepted.acceptedVersion, document: acceptedDoc } : null,
    });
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
      discrepancies: intel?.discrepancies ?? [],
      guestIsolation,
      defaults: { ports: [22, 53, 80, 443, 445, 3389, 8080, 8443], limits: ISOLATION_LIMITS },
      limitations: [
        'Los hallazgos de la red actual se basan en lo que se ve desde este equipo: relevamientos, segmentación y verificaciones de aislamiento.',
        'Un puerto abierto o una subred compartida es una condición de riesgo, no una vulnerabilidad confirmada: no se identifica el software ni su versión.',
        'El filtrado entre segmentos solo se confirma con la verificación de aislamiento, desde el segmento que debería estar aislado.',
        snmp.available
          ? 'Los hallazgos SNMP salen de la última lectura de cada equipo consultado: la credencial con que respondió y las VLAN de su tabla de reenvío. La VLAN de gestión es la del segmento al que usted le indicó el uso «Administración» o «Gestión de infraestructura».'
          : 'Sin lecturas SNMP no se evalúan las VLAN observadas ni las credenciales SNMP de los equipos.',
        snmp.available
          ? `Los errores, el dúplex y los troncales salen de la última lectura de cada equipo; los contadores son acumulados desde su arranque. Las velocidades distintas y las discrepancias salen de comparar lecturas de equipos distintos, que pueden ser de fechas distintas. Una tabla de reenvío de más de ${staleDays()} día(s) es histórica.`
          : null,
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
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: busyMessage() });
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

  /* ---------- SNMP (bloque 11.3) ---------- */

  const busyMessage = () => ({ discovery: 'Hay un relevamiento en curso.', isolation: 'Hay una verificación de aislamiento en curso.', snmp: 'Ya hay una consulta SNMP en curso.', api: 'Ya hay una consulta por API en curso.' })[running?.kind] ?? 'Hay una tarea de topología en curso.';

  /**
   * Consulta SNMP de solo lectura (especificación §4 y §8). Cada destino usa una credencial
   * guardada de la red o la credencial sin guardar (`credential`), que solo vive en memoria
   * durante la corrida (S-D4). La autorización queda registrada antes de enviar nada.
   */
  async function startSnmp({ networkId, targets, credential, authorization }) {
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: busyMessage() });
    if (!snmpCredentials) throw new VRaptorError(ErrorCode.INTERNAL, { detail: 'credenciales SNMP no disponibles' });
    requireNetwork(networkId);
    if (!authorization.confirmed || !authorization.by.trim()) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique quién autorizó la consulta SNMP y confirme que tiene autorización.', detail: 'sin autorización' });
    }
    const limits = { ...SNMP_LIMITS, ...testOverrides?.snmpLimits };
    const v = validateSnmpTargets(targets, { allowLoopback, maxTargets: limits.maxTargets });
    if (!v.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: v.errors[0], detail: v.errors.join(' | ') });
    if (v.targets.some((t) => t.credentialId === null) && !credential) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Elija una credencial para cada equipo o escriba una credencial sin guardar.', detail: 'sin credencial' });
    }
    // Credenciales resueltas antes de empezar: un error de descifrado o de otra red se informa ya.
    const resolved = new Map();
    const resolve = (id) => {
      if (!resolved.has(id)) {
        const r = snmpCredentials.resolve(id);
        if (r.meta.networkId !== networkId) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La credencial indicada no es de esta red.', detail: `credential ${id}` });
        resolved.set(id, r);
      }
      return resolved.get(id);
    };
    const inline = credential ? snmpCredentials.inline(credential) : null;
    const plan = v.targets.map((t) => {
      const r = t.credentialId === null ? inline : resolve(t.credentialId);
      return { ip: t.ip, credential: r.credential, label: { credentialId: t.credentialId, name: r.meta.name, version: r.meta.version, level: r.meta.level ?? null, stored: t.credentialId !== null, defaultCommunity: r.defaultCommunity } };
    });

    repo.logRunAuthorized(networkId, { kind: 'snmp', targets: plan.map((p) => ({ ip: p.ip, credential: p.label.name, version: p.label.version, stored: p.label.stored })), authorizedBy: authorization.by.trim(), note: authorization.note || null });

    const startedAt = now().toISOString();
    const t0 = performance.now();
    const port = testOverrides?.snmpPort ?? 161;
    let release;
    const finished = new Promise((r) => (release = r));
    const { id } = jobs.start(
      'topology-snmp',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('topo:event', { jobId, kind: 'snmp', networkId, ...event });
        let outcome = { results: [], cancelled: false };
        let error = null;
        try {
          outcome = await runSnmp({ targets: plan, createClient: createSnmpClient, signal, limits, port, progress: (data) => {
            if (running) running.progress = data;
            emit({ type: 'progress', data });
          } });
        } catch (err) {
          error = serializeError(err);
        }
        const reasonCode = signal.aborted ? serializeError(signal.reason).code : null;
        if (signal.aborted) error ??= serializeError(signal.reason);
        const status = error && outcome.results.length === 0 && !signal.aborted ? 'failed' : runStatus(outcome.results, { aborted: signal.aborted, timedOut: reasonCode === ErrorCode.TIMEOUT });
        const byIp = new Map(plan.map((p) => [p.ip, p.label]));
        const summaries = outcome.results.map((r) => ({
          ip: r.ip,
          credential: byIp.get(r.ip),
          status: r.status,
          reason: r.reason,
          error: r.error,
          tables: r.tables,
          requests: r.requests,
          values: r.values,
          truncated: r.truncated,
          durationMs: r.durationMs,
          adapter: r.adapter ?? null,
          system: r.data ? { name: r.data.system.name, descr: r.data.system.descr?.slice(0, 200) ?? null, enterprise: r.data.system.enterprise } : null,
        }));
        let saved = null;
        try {
          saved = repo.saveRun(
            {
              networkId,
              kind: 'snmp',
              startedAt,
              durationMs: performance.now() - t0,
              status,
              errorCode: error?.code ?? null,
              errorMessage: error?.message ?? null,
              scope: plan.map((p) => p.ip),
              addressCount: plan.length,
              methods: ['snmp'],
              authorizedBy: authorization.by.trim(),
              authorizationNote: authorization.note || null,
              interfaceName: null,
              details: { platform, limits: { ...limits, ...(port !== 161 ? { port } : {}) }, targets: summaries },
            },
            {
              observations: outcome.results
                .filter((r) => r.data)
                .map((r) => ({ observedAt: startedAt, method: 'snmp', ip: r.ip, mac: null, hostname: r.data.system.name, data: { status: r.status, tables: r.tables, truncated: r.truncated, adapter: r.adapter ?? null, ...r.data } })),
            },
          );
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, runId: saved?.runId ?? null, targets: summaries.map((s) => ({ ip: s.ip, status: s.status, reason: s.reason })) });
        release();
        return saved;
      },
      { timeoutMs: limits.runTimeoutMs },
    );
    running = { jobId: id, kind: 'snmp', networkId, startedAt, progress: null };
    finished.then(() => {
      if (running?.jobId === id) running = null;
    });
    return { jobId: id, targets: plan.map((p) => ({ ip: p.ip, credential: p.label.name, version: p.label.version })) };
  }

  /* ---------- API de los equipos (fase 15, bloque 15.9.1) ---------- */

  let adapters = registry;
  const adapterRegistry = () => (adapters ??= createRegistry());

  /**
   * Consulta por API de solo lectura (§17 de la especificación de la fase 15, «15.9: plan y
   * decisiones»). Cada equipo usa una credencial de API guardada de la red; el puerto es el de la
   * credencial o el del adaptador. Sin huella TLS aceptada para esa IP y ese puerto, ese equipo no
   * se consulta (el cliente no envía nada) y los demás siguen. La autorización queda registrada
   * antes de enviar nada. Lo guardado es lo normalizado: nunca el cuerpo crudo.
   */
  async function startApi({ networkId, targets, authorization }) {
    if (running) throw new VRaptorError(ErrorCode.BUSY, { message: busyMessage() });
    if (!apiCredentials || !tlsPins) throw new VRaptorError(ErrorCode.INTERNAL, { detail: 'credenciales de API no disponibles' });
    requireNetwork(networkId);
    if (!authorization?.confirmed || !authorization.by?.trim()) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique quién autorizó la consulta por API y confirme que tiene autorización.', detail: 'sin autorización' });
    }
    const limits = { ...API_RUN_LIMITS, ...testOverrides?.apiLimits };
    const v = validateApiTargets(targets, { allowLoopback, maxTargets: limits.maxTargets });
    if (!v.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: v.errors[0], detail: v.errors.join(' | ') });
    // Credenciales resueltas antes de empezar: un error de descifrado, de otra red o de un adaptador
    // sin API se informa ya, sin consultar ningún equipo.
    const plan = v.targets.map((t) => {
      const { meta, auth } = apiCredentials.resolve(t.credentialId);
      if (meta.networkId !== networkId) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La credencial indicada no es de esta red.', detail: `api credential ${t.credentialId}` });
      const adapter = adapterRegistry().get(meta.adapter);
      if (!adapter?.api) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `El adaptador «${adapter?.name ?? meta.adapter}» todavía no consulta por API.`, detail: `adapter ${meta.adapter}` });
      const port = meta.port ?? adapter.api.defaultPort;
      const pin = tlsPins.pinFor({ networkId, ip: t.ip, port });
      // Los parámetros solo llegan a las rutas que los declaran (FortiOS: vdom; Junos: ninguno).
      const query = { vdom: meta.vdom ?? FORTIOS_DEFAULT_VDOM };
      return { ip: t.ip, port, adapter, auth, pin, query, label: { credentialId: meta.id, name: meta.name, adapter: meta.adapter, kind: meta.kind, pinned: pin !== null, ...(meta.adapter === 'fortinet' ? { vdom: query.vdom } : {}) } };
    });

    // Lo que se registra y lo que ve la pantalla: sin la credencial ni la huella.
    const publicTarget = (p) => ({ ip: p.ip, port: p.port, credential: p.label.name, adapter: p.label.adapter, ...(p.label.vdom ? { vdom: p.label.vdom } : {}), pinned: p.label.pinned });
    repo.logRunAuthorized(networkId, { kind: 'api', targets: plan.map(publicTarget), authorizedBy: authorization.by.trim(), note: authorization.note || null });

    const startedAt = now().toISOString();
    const t0 = performance.now();
    let release;
    const finished = new Promise((r) => (release = r));
    const { id } = jobs.start(
      'topology-api',
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('topo:event', { jobId, kind: 'api', networkId, ...event });
        let outcome = { results: [], cancelled: false };
        let error = null;
        try {
          outcome = await runApi({ targets: plan, createClient: createApiClient, signal, clientOptions: testOverrides?.apiClientOptions ?? {}, progress: (data) => {
            if (running) running.progress = data;
            emit({ type: 'progress', data });
          } });
        } catch (err) {
          error = serializeError(err);
        }
        const reasonCode = signal.aborted ? serializeError(signal.reason).code : null;
        if (signal.aborted) error ??= serializeError(signal.reason);
        const status = error && outcome.results.length === 0 && !signal.aborted ? 'failed' : runStatus(outcome.results, { aborted: signal.aborted, timedOut: reasonCode === ErrorCode.TIMEOUT });
        const byIp = new Map(plan.map((p) => [p.ip, p.label]));
        const summaries = outcome.results.map((r) => ({
          ip: r.ip,
          port: r.port,
          credential: byIp.get(r.ip),
          adapter: r.adapter,
          status: r.status,
          reason: r.reason,
          error: r.error,
          version: r.version,
          routeStatus: r.routeStatus,
          requests: r.requests,
          bytes: r.bytes,
          durationMs: r.durationMs,
          system: r.data ? { name: r.data.system?.name ?? null, model: r.data.system?.model ?? null } : null,
        }));
        let saved = null;
        try {
          saved = repo.saveRun(
            {
              networkId,
              kind: 'api',
              startedAt,
              durationMs: performance.now() - t0,
              status,
              errorCode: error?.code ?? null,
              errorMessage: error?.message ?? null,
              scope: plan.map((p) => p.ip),
              addressCount: plan.length,
              methods: ['api'],
              authorizedBy: authorization.by.trim(),
              authorizationNote: authorization.note || null,
              interfaceName: null,
              details: { platform, limits, targets: summaries },
            },
            {
              observations: outcome.results
                .filter((r) => r.data)
                .map((r) => ({ observedAt: startedAt, method: 'api', ip: r.ip, mac: null, hostname: r.data.system?.name ?? null, data: { status: r.status, port: r.port, adapter: r.adapter, version: r.version, ...r.data, routeStatus: r.routeStatus } })),
            },
          );
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, runId: saved?.runId ?? null, targets: summaries.map((x) => ({ ip: x.ip, status: x.status, reason: x.reason })) });
        release();
        return saved;
      },
      { timeoutMs: limits.runTimeoutMs },
    );
    running = { jobId: id, kind: 'api', networkId, startedAt, progress: null };
    finished.then(() => {
      if (running?.jobId === id) running = null;
    });
    return { jobId: id, targets: plan.map(publicTarget) };
  }

  /** Consultas por API de una red (sin observaciones). */
  const listApiRuns = ({ networkId }) => repo.listRuns(networkId, { kind: 'api' });

  /** Una consulta por API con lo leído de cada equipo (lo normalizado, nunca el cuerpo crudo). */
  function getApiRun({ runId }) {
    const run = repo.getRun(runId);
    if (!run || run.kind !== 'api') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La consulta por API indicada no existe.', detail: `run ${runId}` });
    return { run, observations: repo.listObservations(runId).filter((o) => o.method === 'api') };
  }

  /** Ventana para asociar una lectura SNMP a un relevamiento (fase 13, M-D6). */
  const SNMP_GRACE_MS = 60 * 60 * 1000;

  /**
   * Comparación entre dos relevamientos de la red (fase 13, bloque 13.1). Se deriva al leer desde
   * las observaciones; no se guarda. Sin ids, los dos últimos completos.
   */
  function compareRuns({ networkId, beforeRunId = null, afterRunId = null }) {
    requireNetwork(networkId);
    const pick = (id) => {
      const run = repo.getRun(id);
      if (!run || run.networkId !== networkId || run.kind !== 'discovery') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El relevamiento indicado no existe en esta red.', detail: `run ${id}` });
      return run;
    };
    let runs;
    if (beforeRunId === null && afterRunId === null) {
      runs = repo.listRuns(networkId, { limit: 500 }).filter((r) => r.status === 'completed').slice(0, 2).reverse();
      if (runs.length < 2) return { available: false, reason: 'Hacen falta dos relevamientos completos de esta red para compararlos.' };
    } else {
      if (beforeRunId === null || afterRunId === null || beforeRunId === afterRunId) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Elija dos relevamientos distintos.', detail: 'comparación incompleta' });
      runs = [pick(beforeRunId), pick(afterRunId)].sort((x, y) => x.startedAt.localeCompare(y.startedAt) || x.id - y.id);
    }
    return { available: true, ...compareRunPair(networkId, runs[0], runs[1]) };
  }

  function compareRunPair(networkId, beforeRun, afterRun) {
    const [before, after] = [beforeRun, afterRun].map((run) => snapshotRun({ run, observations: repo.listObservations(run.id) }));
    const at = (s) => s.run.endedAt;
    const snmp = { before: repo.listSnmpReadings(networkId, { at: at(before), graceMs: SNMP_GRACE_MS }), after: repo.listSnmpReadings(networkId, { at: at(after), graceMs: SNMP_GRACE_MS }) };
    // Las consultas por API de cada momento (15.10.3), con el mismo margen que SNMP.
    const apiReadings = { before: repo.listApiObservations(networkId, { at: at(before), graceMs: SNMP_GRACE_MS }), after: repo.listApiObservations(networkId, { at: at(after), graceMs: SNMP_GRACE_MS }) };
    const baseline = new Set(repo.listBaseline(networkId).map((b) => b.identity));
    return compareSnapshots({ before, after, earlier: repo.listSeenIdentities(networkId, after.run.startedAt), inventory: repo.listDevices(networkId), snmp, api: apiReadings, baseline });
  }

  /**
   * Después de un relevamiento completo: lo compara con el completo anterior y guarda los
   * cambios a revisar como eventos (fase 13, §6). Sin un anterior, no hay eventos.
   */
  function monitorAfterRun(networkId, runId) {
    const run = repo.getRun(runId);
    if (!run || run.status !== 'completed' || run.kind !== 'discovery') return null;
    const previous = repo
      .listRuns(networkId, { limit: 500 })
      .find((r) => r.id !== runId && r.status === 'completed' && (r.startedAt < run.startedAt || (r.startedAt === run.startedAt && r.id < run.id)));
    if (!previous) return null;
    const result = compareRunPair(networkId, previous, run);
    return { ...repo.syncEvents(networkId, { beforeRunId: previous.id, afterRunId: run.id }, eventsFromComparison(result)), review: result.review };
  }

  /* ---------- Línea base y eventos (fase 13, bloque 13.2) ---------- */

  /**
   * Datos de monitoreo de cada equipo (fase 13.3), para el inventario y el mapa:
   * - approved: si está en la línea base (null si la red todavía no tiene línea base);
   * - isNew y changes: lo que cambió en la última comparación (los dos últimos relevamientos completos).
   * La comparación se calcula al leer; si falla, los equipos quedan sin cambios (no se inventa nada).
   */
  function withMonitor(networkId, devices) {
    const baseline = new Map(repo.listBaseline(networkId).map((b) => [b.identity, b]));
    let latest = null;
    try {
      latest = compareRuns({ networkId });
    } catch {
      latest = null;
    }
    const byDevice = new Map();
    const byIdentity = new Map();
    if (latest?.available) {
      for (const c of latest.changes) {
        const item = { kind: c.kind, certainty: c.certainty, review: c.review, detail: c.detail, ...(c.kind === 'mac-changed' ? { before: c.before, after: c.after, gateway: c.gateway } : {}) };
        const key = c.device.deviceId ?? null;
        if (key !== null) byDevice.set(key, [...(byDevice.get(key) ?? []), item]);
        else byIdentity.set(c.identity, [...(byIdentity.get(c.identity) ?? []), item]);
      }
    }
    return devices.map((d) => {
      const entry = baseline.get(d.identity) ?? (d.ip ? baseline.get(`ip:${d.ip}`) : null) ?? null;
      const changes = byDevice.get(d.id) ?? byIdentity.get(d.identity) ?? [];
      return {
        ...d,
        monitor: {
          approved: baseline.size ? Boolean(entry) : null,
          approvedAt: entry?.approvedAt ?? null,
          isNew: changes.some((c) => c.kind === 'new'),
          changes,
          comparedRuns: latest?.available ? { before: latest.before.id, after: latest.after.id } : null,
        },
      };
    });
  }

  /** Eventos sin revisar de todas las redes (indicador del Panel y de Topología). */
  function getMonitorSummary() {
    const byNetwork = repo.countNewEventsByNetwork();
    return { total: byNetwork.reduce((n, x) => n + x.count, 0), byNetwork };
  }

  /* ---------- Programación (fase 13, bloque 13.4) ---------- */

  const methodsOf = (list) => ({ icmp: list.includes('icmp'), tcp: list.includes('tcp'), dns: list.includes('dns') });
  const withSkips = (sch) => ({ ...sch, skips: repo.listSkips(sch.id, { limit: 5 }) });

  function listSchedules({ networkId }) {
    requireNetwork(networkId);
    return repo.listSchedules(networkId).map(withSkips);
  }

  function requireSchedule(scheduleId) {
    const sch = repo.getSchedule(scheduleId);
    if (!sch) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La programación indicada no existe.', detail: `schedule ${scheduleId}` });
    return sch;
  }

  /**
   * Programación nueva a partir de un relevamiento completo de referencia: mismo alcance y mismos
   * métodos, con una autorización propia (quién, referencia, intervalo y vigencia). La MAC del
   * gateway del relevamiento de referencia es la que se verifica antes de cada corrida.
   */
  async function createSchedule({ networkId, referenceRunId, intervalMinutes, validUntil, authorization }) {
    requireNetwork(networkId);
    if (!authorization.confirmed || !authorization.by.trim()) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique quién autorizó los relevamientos programados y confirme que tiene autorización.', detail: 'sin autorización' });
    }
    const ref = repo.getRun(referenceRunId);
    if (!ref || ref.networkId !== networkId || ref.kind !== 'discovery') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El relevamiento de referencia no existe en esta red.', detail: `run ${referenceRunId}` });
    if (ref.status !== 'completed') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El relevamiento de referencia tiene que estar completo.', detail: `run ${referenceRunId} ${ref.status}` });
    if (repo.listSchedules(networkId).some((x) => x.status !== 'expired')) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Esta red ya tiene una programación. Elimínela antes de crear otra.', detail: 'programación existente' });
    }
    const t = now();
    const timing = validateScheduleTiming({ intervalMinutes, validUntil }, t);
    if (!timing.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: timing.errors[0], detail: timing.errors.join(' | ') });
    const scope = ref.scope.map((e) => e.text);
    const { analysis } = await analyze(scope);
    if (!analysis.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: analysis.errors[0], detail: analysis.errors.join(' | ') });
    if (!analysis.entries.some((e) => e.connected)) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Para programar, este equipo tiene que estar conectado a una subred del alcance: cada corrida verifica que sigue en la misma red.', detail: 'sin subred conectada' });
    }
    const gatewayMac = referenceGatewayMac(snapshotRun({ run: ref, observations: repo.listObservations(ref.id) }));
    if (!gatewayMac && analysis.entries.some((e) => e.connected && e.interfaceName)) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El relevamiento de referencia no tiene la MAC del gateway, y sin ella no se puede verificar antes de cada corrida que es la misma red. Elija otro relevamiento.', detail: 'sin MAC del gateway' });
    }
    return withSkips(
      repo.createSchedule({
        networkId,
        referenceRunId,
        scope,
        methods: ref.methods,
        intervalMinutes,
        validUntil: new Date(Date.parse(validUntil)).toISOString(),
        authorizedBy: authorization.by.trim(),
        authorizationNote: authorization.note?.trim() || null,
        gatewayMac,
        nextRunAt: nextRunAt(t, intervalMinutes, validUntil),
      }),
    );
  }

  /** Pausar, reanudar o cambiar el intervalo. El alcance no se cambia: hace falta otra autorización. */
  function updateSchedule({ scheduleId, status = null, intervalMinutes = null }) {
    const sch = requireSchedule(scheduleId);
    if (sch.status === 'expired') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La programación venció: cree otra con una autorización nueva.', detail: 'vencida' });
    const interval = intervalMinutes ?? sch.intervalMinutes;
    if (intervalMinutes !== null) {
      const timing = validateScheduleTiming({ intervalMinutes, validUntil: sch.validUntil }, now());
      if (!timing.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: timing.errors[0], detail: timing.errors.join(' | ') });
    }
    const target = status ?? sch.status;
    const patch = { ...(status ? { status } : {}), ...(intervalMinutes !== null ? { intervalMinutes } : {}) };
    if (target === 'paused') patch.nextRunAt = null;
    else if (status === 'active' || intervalMinutes !== null) {
      patch.nextRunAt = nextRunAt(now(), interval, sch.validUntil);
      if (!patch.nextRunAt) Object.assign(patch, { status: 'expired', reason: 'No entra otra corrida en la vigencia.' });
    }
    return withSkips(repo.updateSchedule(scheduleId, patch));
  }

  function deleteSchedule({ scheduleId }) {
    requireSchedule(scheduleId);
    if (running?.scheduleId === scheduleId) throw new VRaptorError(ErrorCode.BUSY, { message: 'Hay un relevamiento de esta programación en curso: cancélelo antes de eliminarla.' });
    return { deleted: repo.deleteSchedule(scheduleId) };
  }

  const scheduleEvent = (sch, data) => broadcast('topo:event', { kind: 'schedule', networkId: sch.networkId, scheduleId: sch.id, ...data });

  /** Avanza la próxima corrida; si ya no entra en la vigencia, la programación vence. */
  function advance(sch, reason = null) {
    const next = nextRunAt(now(), sch.intervalMinutes, sch.validUntil);
    return next ? repo.updateSchedule(sch.id, { nextRunAt: next }, { quiet: true }) : repo.updateSchedule(sch.id, { status: 'expired', nextRunAt: null, reason: reason ?? 'No entra otra corrida en la vigencia.' });
  }

  /**
   * Un paso del programador: revisa las programaciones activas y hace como mucho una corrida.
   * `busy`: hay otra prueba en curso (se posterga); `onBattery`: se omite esa vez.
   * Devuelve lo que pasó con cada programación que tocó.
   */
  async function runSchedules({ busy = false, onBattery = false } = {}) {
    const outcomes = [];
    let ran = false;
    for (const sch of repo.listSchedules().filter((x) => x.status === 'active')) {
      const network = repo.getNetwork(sch.networkId);
      const d = decideSchedule(sch, { now: now(), busy: busy || ran || Boolean(running), onBattery });
      if (d.action === 'wait') continue;
      if (d.action === 'postpone') {
        outcomes.push({ scheduleId: sch.id, networkId: sch.networkId, network: network?.name ?? null, action: 'postponed', reason: d.reason });
        continue;
      }
      if (d.action === 'expire') {
        repo.updateSchedule(sch.id, { status: 'expired', nextRunAt: null, reason: d.reason });
        scheduleEvent(sch, { type: 'expired' });
        outcomes.push({ scheduleId: sch.id, networkId: sch.networkId, network: network?.name ?? null, action: 'expired', reason: d.reason });
        continue;
      }
      if (d.action === 'skip') {
        repo.logRunSkipped(sch.networkId, { scheduleId: sch.id, reason: d.reason });
        advance(sch);
        scheduleEvent(sch, { type: 'skipped', reason: d.reason });
        outcomes.push({ scheduleId: sch.id, networkId: sch.networkId, network: network?.name ?? null, action: 'skipped', reason: d.reason });
        continue;
      }
      // Verificación de red con la información de hoy: subred del alcance y MAC del gateway.
      let check;
      let analysis;
      let snapshot;
      try {
        ({ snapshot, analysis } = await analyze(sch.scope));
        const { entries } = await readNeighbors({});
        check = checkNetwork({ analysis, snapshot, neighbors: entries, expectedGatewayMac: sch.gatewayMac });
      } catch (err) {
        check = { ok: false, reason: `No se pudo verificar la red: ${serializeError(err).message}` };
      }
      if (!check.ok) {
        repo.logRunSkipped(sch.networkId, { scheduleId: sch.id, reason: check.reason });
        advance(sch);
        scheduleEvent(sch, { type: 'skipped', reason: check.reason });
        outcomes.push({ scheduleId: sch.id, networkId: sch.networkId, network: network?.name ?? null, action: 'skipped', reason: check.reason });
        continue;
      }
      ran = true;
      let result;
      try {
        const { done } = launchDiscovery({ networkId: sch.networkId, analysis, snapshot, methods: methodsOf(sch.methods), authorization: { by: sch.authorizedBy, note: sch.authorizationNote }, scheduleId: sch.id });
        result = await done;
      } catch (err) {
        result = { status: 'failed', error: serializeError(err), runId: null, monitor: null };
      }
      advance(sch);
      outcomes.push({ scheduleId: sch.id, networkId: sch.networkId, network: network?.name ?? null, action: 'ran', status: result.status, runId: result.runId, monitor: result.monitor });
    }
    return outcomes;
  }

  function listBaseline({ networkId }) {
    requireNetwork(networkId);
    return repo.listBaseline(networkId);
  }

  /** Aprueba equipos: los indicados del inventario, todos los del inventario o todos los de un relevamiento. */
  function approveBaseline({ networkId, deviceIds = null, runId = null, all = false, note = null }) {
    requireNetwork(networkId);
    const sources = [deviceIds?.length ? 1 : 0, runId !== null ? 1 : 0, all ? 1 : 0].reduce((a, b) => a + b, 0);
    if (sources !== 1) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique qué aprobar: equipos del inventario, un relevamiento o todo el inventario.', detail: 'origen de la aprobación' });
    let identities;
    if (runId !== null) {
      const run = repo.getRun(runId);
      if (!run || run.networkId !== networkId || run.kind !== 'discovery') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El relevamiento indicado no existe en esta red.', detail: `run ${runId}` });
      identities = snapshotRun({ run, observations: repo.listObservations(run.id) }).hosts.map((h) => h.identity);
    } else {
      const devices = repo.listDevices(networkId);
      const chosen = all ? devices : devices.filter((d) => deviceIds.includes(d.id));
      if (!all && chosen.length !== new Set(deviceIds).size) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Algún equipo indicado no existe en esta red.', detail: 'device ids' });
      identities = chosen.map((d) => d.identity);
    }
    return { ...repo.approveBaseline(networkId, identities, note?.trim() || null), baseline: repo.listBaseline(networkId) };
  }

  function removeBaseline({ networkId, identities }) {
    requireNetwork(networkId);
    return { ...repo.removeBaseline(networkId, identities), baseline: repo.listBaseline(networkId) };
  }

  function listEvents({ networkId, status = null }) {
    requireNetwork(networkId);
    return { events: repo.listEvents(networkId, { status }), counts: repo.countEvents(networkId) };
  }

  function setEventStatus({ id, status, note = null }) {
    if (!repo.getEvent(id)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El evento indicado no existe.', detail: `event ${id}` });
    return repo.setEventStatus(id, status, note?.trim() || null);
  }

  /** Corridas SNMP de una red (sin observaciones). */
  const listSnmpRuns = ({ networkId }) => repo.listRuns(networkId, { kind: 'snmp' });

  /** Una corrida SNMP con lo leído de cada equipo. */
  function getSnmpRun({ runId }) {
    const run = repo.getRun(runId);
    if (!run || run.kind !== 'snmp') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La consulta SNMP indicada no existe.', detail: `run ${runId}` });
    return { run, devices: repo.listObservations(runId).map((o) => ({ ip: o.ip, observedAt: o.observedAt, ...o.data })) };
  }

  /* ---------- Segmentación (bloque 5) ---------- */

  function getSegmentation({ networkId }) {
    requireNetwork(networkId);
    const { devices, model: snmp } = currentDevices(networkId);
    const result = analyzeSegmentation({ devices, runs: repo.listRuns(networkId), stored: repo.listSegments(networkId), ipMacs: repo.listIpMacs(networkId), snmp });
    const byId = new Map(devices.map((d) => [d.id, d]));
    const brief = (id) => {
      const d = byId.get(id);
      return { id, ip: d.ip, name: d.userName ?? d.hostname ?? null, type: d.userType ?? d.inferredType ?? 'unknown', typeOrigin: d.userType ? 'user' : 'inferred', criticality: d.userCriticality ?? null, vlans: (d.snmp?.vlans ?? []).map((v) => v.vlan) };
    };
    return { ...result, segments: result.segments.map((s) => ({ ...s, devices: s.deviceIds.map(brief) })), groups: result.groups.map((g) => ({ ...g, devices: g.deviceIds.map(brief) })) };
  }

  /** Guarda los datos del usuario de un segmento: anotación de uno observado o segmento declarado. */
  function saveSegment({ networkId, cidr, name, gateway, vlanId, notes, profileKey }) {
    requireNetwork(networkId);
    // Perfil del segmento actual (bloque 11.5): dice, por ejemplo, cuál es el de gestión. undefined = no cambia.
    if (profileKey && !listProfiles().some((p) => p.key === profileKey)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El perfil indicado no existe.', detail: `perfil ${profileKey}` });
    const derived = deriveSegments({ runs: repo.listRuns(networkId), stored: [] });
    const pre = validateSegmentInput({ cidr });
    const observed = pre.ok && derived.segments.get(`s:${pre.cidr}`)?.observed === true;
    const v = validateSegmentInput({ cidr, gateway, observed });
    if (!v.ok) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: v.error, detail: 'segmento no válido' });
    const clean = (t) => (t && t.trim() ? t.trim() : null);
    const data = { name: clean(name), gateway: observed ? null : clean(gateway), vlanId: vlanId ?? null, notes: clean(notes), profileKey };
    const keepsProfile = profileKey === undefined && repo.listSegments(networkId).some((x) => x.cidr === v.cidr && x.profileKey);
    // Un observado sin datos del usuario no necesita fila.
    if (observed && !data.name && !data.vlanId && !data.notes && !profileKey && !keepsProfile) {
      repo.deleteSegment(networkId, v.cidr);
      return { cidr: v.cidr, origin: 'observed', saved: false };
    }
    const row = repo.saveSegment(networkId, { cidr: v.cidr, family: v.family, origin: observed ? 'observed' : 'user', ...data });
    return { cidr: row.cidr, origin: row.origin, saved: true };
  }

  function listDevicesWithSegment({ networkId }) {
    const { devices: base, model: snmp } = currentDevices(networkId);
    const devices = withMonitor(networkId, base);
    // Lo leído de cada equipo consultado (15.6.2): identificación, capacidades e interfaces.
    const intel = hasReadings(networkId, snmp) ? new Map(intelOf(networkId, base).devices.filter((x) => x.deviceId !== null).map((x) => [x.deviceId, x])) : new Map();
    const derived = deriveSegments({ devices, runs: repo.listRuns(networkId), stored: repo.listSegments(networkId) });
    const containers = new Map([...derived.segments.values()].map((s) => [s.id, { ...s, kind: 'segment' }]).concat([...derived.groups.values()].map((g) => [g.id, g])));
    // Zonas y políticas de cada firewall leído por API, con los segmentos (15.10.1).
    const firewalls = intel.size ? new Map(analyzeFirewalls({ devices: [...intel.values()] }, { segments: [...derived.segments.values()], profiles: listProfiles() }).map((x) => [x.deviceId, x.analysis])) : new Map();
    return devices.map((d) => {
      const c = containers.get(derived.assignment.get(d.id));
      return { ...d, segmentId: c?.id ?? null, segmentLabel: c ? containerLabel(c) : null, vlanId: c?.vlanId ?? null, intel: inventoryIntel(intel.get(d.id), firewalls.get(d.id) ?? null) };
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
    const { devices, model: snmp } = currentDevices(networkId);
    const runs = repo.listRuns(networkId);
    const stored = repo.listSegments(networkId);
    const derived = deriveSegments({ devices, runs, stored });
    return { devices, snmp, runs, stored, current: [...derived.segments.values()].map((x) => ({ cidr: x.cidr, name: x.name })), profiles: listProfiles() };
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
      start === 'template' ? priorityTemplate(ctx.profiles) : start === 'current' ? documentFromCurrent(analyzeSegmentation({ snmp: ctx.snmp, devices: ctx.devices, runs: ctx.runs, stored: ctx.stored })) : emptyDocument();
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
    const segmentation = analyzeSegmentation({ snmp: ctx.snmp, devices: ctx.devices, runs: ctx.runs, stored: ctx.stored, ipMacs: repo.listIpMacs(proposal.networkId) });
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

  /* ---------- Plan de implementación y exportación (bloque 9) ---------- */

  /** Inventario, segmentación y hallazgos actuales de una red (lo que necesitan el plan y la arquitectura). */
  function currentContext(networkId) {
    const ctx = planningContext(networkId);
    const segmentation = analyzeSegmentation({ snmp: ctx.snmp, devices: ctx.devices, runs: ctx.runs, stored: ctx.stored, ipMacs: repo.listIpMacs(networkId) });
    return { ...ctx, segmentation };
  }

  /**
   * Genera el plan de la versión aceptada de una propuesta. Vuelve a simularla con el inventario
   * de hoy: si ya no pasa (por ejemplo, el inventario cambió), no se genera.
   */
  function generatePlan({ proposalId }) {
    const proposal = requireProposal(proposalId);
    if (!proposal.acceptedVersion) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta no tiene una versión aceptada: simúlela y acéptela en el Planificador.', detail: 'sin versión aceptada' });
    const n = proposal.acceptedVersion;
    const v = repo.getVersion(proposalId, n);
    const sim = simulate({ proposalId, version: n });
    if (!sim.summary.canAccept) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión aceptada (${n}) ya no pasa la simulación con el inventario de hoy (${sim.summary.blockers} error(es)). Revísela en el Planificador.`, detail: 'simulación con errores' });
    const ctx = currentContext(proposal.networkId);
    const network = requireNetwork(proposal.networkId);
    const proposalFindings = getProposalSecurity({ proposalId, version: n }).findings;
    const currentFindings = getSecurity({ networkId: proposal.networkId }).findings;
    // Firewalls leídos por API (15.10.3): zonas que sirven cada segmento propuesto y verificaciones previas.
    const { devices: base, model: snmpModel } = currentDevices(proposal.networkId);
    const intel = hasReadings(proposal.networkId, snmpModel) ? intelOf(proposal.networkId, base) : null;
    const document = buildPlan({
      network,
      proposal: { id: proposalId, name: proposal.name, version: n, document: v.document, note: v.note },
      simulation: sim,
      segmentation: ctx.segmentation,
      devices: ctx.devices,
      profiles: ctx.profiles,
      proposalFindings,
      currentFindings,
      generatedAt: now().toISOString(),
      appVersion,
      snmp: ctx.snmp,
      intel,
    });
    const id = repo.savePlan({ proposalId, version: n, appVersion, title: document.title, document });
    return repo.getPlan(id);
  }

  function requirePlan(planId) {
    const plan = repo.getPlan(planId);
    if (!plan) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El plan indicado no existe.', detail: `plan ${planId}` });
    return plan;
  }

  /** Nombres que la anonimización quita de los textos (equipos y datos de la red). */
  function anonymizeOptions(networkId) {
    const network = repo.getNetwork(networkId);
    // Con SNMP, también los nombres de sistema de los equipos leídos y de sus vecinos LLDP/CDP.
    const { model: snmp } = currentDevices(networkId);
    const names = [...repo.listDevices(networkId).flatMap((d) => [d.userName, d.hostname]), ...snmp.queried.map((q) => q.system.name), ...snmp.unsurveyed.map((n) => n.name), ...snmp.links.flatMap((l) => [l.from.name, l.to.name]), ...repo.listApiReadings(networkId).map((a) => a.data?.system?.name)].filter(Boolean);
    // Fase 14 (§5): los SSID propios y los puntos de medición aparecen en los hallazgos Wi-Fi;
    // pasan a «Red propia N» y «Punto N».
    const aliases = wifiRepo ? [...wifiRepo.listSsids(networkId).map((x, i) => [x.ssid, `Red propia ${i + 1}`]), ...wifiRepo.listLocations(networkId).map((x, i) => [x, `Punto ${i + 1}`])] : [];
    // Fase 15 (15.6.4): números de serie y descripciones de interfaz, también dentro de los textos.
    // 15.10.3: nombres de zonas y de políticas de firewall, solo como valor completo o entre «».
    const intelDevices = hasReadings(networkId, snmp) ? intelOf(networkId, repo.listDevices(networkId)).devices : [];
    aliases.push(...intelAliases(intelDevices));
    return { names, networkName: network?.name ?? null, extra: [network?.client, network?.location].filter(Boolean), aliases, exact: firewallAliases(intelDevices) };
  }

  /** Diálogo, escritura y registro de una exportación. */
  async function saveExport({ networkId, what, format, anonymized, data, detail = {} }) {
    if (!chooseSavePath || !writeFile || (format === 'pdf' && !renderPdf)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La exportación no está disponible.', detail: 'sin dependencias de exportación' });
    const network = requireNetwork(networkId);
    const file = await chooseSavePath({ defaultName: topologyFileName(what, anonymized ? 'red' : network.name, format, now()), format });
    if (!file) return { saved: false };
    const content = format === 'pdf' ? await renderPdf(await data()) : await data();
    try {
      await writeFile(file, content);
    } catch (err) {
      throw new VRaptorError(ErrorCode.PERMISSION, { message: 'No se pudo guardar el archivo en la ubicación elegida.', detail: err?.code, cause: err });
    }
    repo.logExport(networkId, { what, format, anonymized, ...detail });
    return { saved: true, fileName: path.basename(file) };
  }

  /** Documento (plan o arquitectura) en el formato pedido; 'pdf' devuelve el HTML a imprimir. */
  const renderDocument = (doc, format) => {
    if (format === 'json') return `${JSON.stringify({ generator: { name: 'V-RAPTOR', version: appVersion }, ...doc }, null, 2)}\n`;
    const blocks = documentBlocks(doc, { timeZone });
    return format === 'markdown' ? blocksToMarkdown(blocks) : blocksToHtml(blocks, { logoDataUri });
  };

  async function exportPlan({ planId, format, anonymize: anon }) {
    const plan = requirePlan(planId);
    const doc = anon ? anonymize(plan.document, anonymizeOptions(plan.networkId)) : plan.document;
    return saveExport({ networkId: plan.networkId, what: 'plan', format, anonymized: anon, data: () => renderDocument(doc, format), detail: { planId, proposalId: plan.proposalId, version: plan.version } });
  }

  /** Versión de una propuesta para exportar: la indicada, la aceptada o la última. */
  function proposalVersionFor(networkId, proposalId, version) {
    const proposal = requireProposal(proposalId);
    if (proposal.networkId !== networkId) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La propuesta no es de esta red.', detail: `proposal ${proposalId}` });
    const n = version ?? proposal.acceptedVersion ?? proposal.lastVersion;
    const v = repo.getVersion(proposalId, n);
    if (!v) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La versión ${n} no existe.`, detail: `proposal ${proposalId} v${n}` });
    return { proposal, n, v };
  }

  async function exportArchitecture({ networkId, proposalId, version, format, anonymize: anon }) {
    const network = requireNetwork(networkId);
    const pv = proposalId ? proposalVersionFor(networkId, proposalId, version) : null;
    const build = () => {
      const ctx = currentContext(networkId);
      let doc = buildArchitecture({
        network,
        snmp: ctx.snmp,
        segmentation: ctx.segmentation,
        devices: ctx.devices,
        currentFindings: getSecurity({ networkId }).findings,
        proposal: pv ? { name: pv.proposal.name, version: pv.n, accepted: pv.proposal.acceptedVersion === pv.n, document: pv.v.document } : null,
        profiles: ctx.profiles,
        generatedAt: now().toISOString(),
        appVersion,
      });
      if (anon) doc = { ...anonymize(doc, anonymizeOptions(networkId)), title: 'Arquitectura de la red' };
      return renderDocument(doc, format);
    };
    return saveExport({ networkId, what: 'arquitectura', format, anonymized: anon, data: build, detail: { proposalId: proposalId ?? null, version: pv?.n ?? null } });
  }

  /** Filas de una tabla exportable. */
  function tableRows(networkId, kind, pv) {
    if (kind === 'inventory') return listDevicesWithSegment({ networkId });
    if (kind === 'snmp-vlans') return getSegmentation({ networkId }).observedVlans;
    if (kind === 'snmp-links') {
      const { model } = currentDevices(networkId);
      return [...model.links, ...model.unsurveyed.map((n) => ({ kind: 'physical', certainty: 'confirmed', source: n.protocol.toLowerCase(), from: n.from, to: { name: n.name ? `${n.name} (no relevado)` : null, ip: n.addresses[0] ?? null, chassis: n.chassis, port: n.port }, basis: n.basis }))];
    }
    // Fase 15 (15.6.4): lo leído de cada equipo consultado y las discrepancias de la correlación.
    if (kind === 'snmp-capabilities' || kind === 'snmp-interfaces' || kind === 'discrepancies') {
      const { devices: base, model } = currentDevices(networkId);
      if (!hasReadings(networkId, model)) return [];
      const intel = intelOf(networkId, base);
      if (kind === 'discrepancies') return intel.discrepancies.map(({ note, ...x }) => ({ ...x, userNotes: note }));
      const rows = [];
      for (const d of intel.devices) {
        const who = { ip: d.ip, deviceName: d.name, observedAt: d.observedAt };
        if (kind === 'snmp-capabilities') rows.push(...d.capabilities.map((c) => ({ ...who, ...c })));
        else rows.push(...inventoryIntel(d).interfaces.map((i) => ({ ...who, ...i })));
      }
      return rows;
    }
    // Fase 15 (15.10.3): zonas, políticas y aislamiento de invitados.
    if (kind === 'fw-zones' || kind === 'fw-policies') {
      const { devices: base, model } = currentDevices(networkId);
      if (!hasReadings(networkId, model)) return [];
      const seg = getSegmentation({ networkId });
      return firewallRows(analyzeFirewalls(intelOf(networkId, base), { segments: seg.segments ?? [], profiles: listProfiles() }))[kind === 'fw-zones' ? 'zones' : 'policies'];
    }
    if (kind === 'guest-isolation') return guestRows(getSecurity({ networkId }).guestIsolation);
    if (kind === 'baseline') {
      // Nota del usuario como userNotes: la anonimización la quita, como las notas de los equipos.
      const inv = repo.listDevices(networkId);
      return repo.listBaseline(networkId).map((b) => {
        const d = inv.find((x) => x.identity === b.identity || (b.identity.startsWith('ip:') && x.ip === b.identity.slice(3)));
        return { identity: b.identity, ip: d?.ip ?? null, deviceName: d?.userName ?? d?.hostname ?? null, approvedAt: b.approvedAt, userNotes: b.note };
      });
    }
    if (kind === 'findings') {
      const rows = getSecurity({ networkId }).findings.map((f) => ({ ...f, scopeLabel: 'Red actual', ruleLabel: SECURITY_RULES[f.rule] ?? f.rule }));
      if (pv) rows.push(...getProposalSecurity({ proposalId: pv.proposal.id, version: pv.n }).findings.map((f) => ({ ...f, scopeLabel: `Propuesta «${pv.proposal.name}», versión ${pv.n}`, ruleLabel: SECURITY_RULES[f.rule] ?? f.rule })));
      return rows;
    }
    const ctx = planningContext(networkId);
    const t = proposalTables(pv.v.document, { profiles: ctx.profiles, devices: ctx.devices });
    return { vlans: t.vlans, addressing: t.addressing, matrix: t.rules }[kind];
  }

  async function exportTopologyTable({ networkId, kind, proposalId, version, format, anonymize: anon }) {
    const network = requireNetwork(networkId);
    const needsProposal = ['vlans', 'addressing', 'matrix'].includes(kind);
    if (needsProposal && !proposalId) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Elija una propuesta para exportar esta tabla.', detail: 'sin propuesta' });
    const pv = proposalId ? proposalVersionFor(networkId, proposalId, version) : null;
    const what = { baseline: 'linea-base', inventory: 'inventario', vlans: 'vlan', addressing: 'direccionamiento', matrix: 'matriz', findings: 'hallazgos', 'snmp-vlans': 'vlan-observadas', 'snmp-links': 'enlaces-fisicos', 'snmp-capabilities': 'capacidades', 'snmp-interfaces': 'interfaces', discrepancies: 'discrepancias', 'fw-zones': 'zonas-firewall', 'fw-policies': 'politicas-firewall', 'guest-isolation': 'aislamiento-invitados' }[kind];
    const build = () => {
      let rows = tableRows(networkId, kind, pv);
      if (anon) rows = anonymize(rows, anonymizeOptions(networkId));
      const meta = { appVersion, exportedAt: now().toISOString(), timeZone, network: { name: anon ? ANONYMOUS_NETWORK : network.name }, subtitle: pv ? `Propuesta «${pv.proposal.name}», versión ${pv.n}` : null, anonymized: Boolean(anon), logoDataUri };
      return exportTable(kind, rows, { format, meta });
    };
    return saveExport({ networkId, what, format, anonymized: anon, data: build, detail: { kind, proposalId: proposalId ?? null, version: pv?.n ?? null } });
  }

  /** Comparación entre dos relevamientos (fase 13, 13.5): la misma que se ve en la pestaña Cambios. */
  async function exportComparison({ networkId, beforeRunId, afterRunId, format, anonymize: anon }) {
    const network = requireNetwork(networkId);
    const result = compareRuns({ networkId, beforeRunId, afterRunId });
    if (!result.available) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: result.reason, detail: 'sin comparación' });
    const build = () => {
      const data = anon ? anonymize(result, anonymizeOptions(networkId)) : result;
      const meta = { appVersion, exportedAt: now().toISOString(), timeZone, network: { name: anon ? ANONYMOUS_NETWORK : network.name }, anonymized: Boolean(anon), logoDataUri };
      return renderComparison(data, { format, meta });
    };
    return saveExport({ networkId, what: 'cambios', format, anonymized: anon, data: build, detail: { beforeRunId: result.before.id, afterRunId: result.after.id, changes: result.changes.length } });
  }

  /**
   * Datos de la red para el informe para el cliente (fase 14, §4.1): inventario (estado actual del
   * documento de arquitectura), hallazgos con su estado, eventos del monitoreo y la propuesta
   * aceptada con su último plan. También los nombres que quita la anonimización.
   */
  function reportData({ networkId }) {
    const network = requireNetwork(networkId);
    const ctx = currentContext(networkId);
    const lastRun = ctx.runs.find((r) => r.status === 'completed') ?? null;
    const typeCounts = {};
    for (const d of ctx.devices) {
      const t = d.userType ?? d.inferredType ?? 'unknown';
      typeCounts[t] = (typeCounts[t] ?? 0) + 1;
    }
    const architecture = buildArchitecture({ network, snmp: ctx.snmp, segmentation: ctx.segmentation, devices: ctx.devices, currentFindings: null, proposal: null, profiles: ctx.profiles, generatedAt: now().toISOString(), appVersion });
    let proposal = null;
    const acceptedProposal = repo.listProposals(networkId).find((x) => x.acceptedVersion);
    if (acceptedProposal) {
      const doc = repo.getVersion(acceptedProposal.id, acceptedProposal.acceptedVersion)?.document;
      const planRef = repo.listPlans(networkId).find((pl) => pl.proposalId === acceptedProposal.id && pl.version === acceptedProposal.acceptedVersion);
      const plan = planRef ? repo.getPlan(planRef.id) : null;
      proposal = {
        name: acceptedProposal.name,
        version: acceptedProposal.acceptedVersion,
        segments: doc?.segments?.length ?? 0,
        vlans: (doc?.segments ?? []).filter((x) => x.vlanId).length,
        plan: plan ? { createdAt: plan.createdAt, steps: plan.document.steps?.length ?? 0, affected: plan.document.affected?.length ?? 0 } : null,
      };
    }
    // Fase 15 (15.6.4): capacidades e interfaces de los equipos leídos y discrepancias entre fuentes.
    // 15.10.3: zonas y políticas leídas por API, y el aislamiento de invitados con sus cuatro capas.
    const correlation = hasReadings(networkId, ctx.snmp) ? intelOf(networkId, repo.listDevices(networkId)) : null;
    const intel = correlation ? { ...reportIntel(correlation), ...firewallRows(analyzeFirewalls(correlation, { segments: ctx.segmentation.segments ?? [], profiles: ctx.profiles })) } : null;
    const security = getSecurity({ networkId });
    return {
      network,
      inventory: { architecture, lastRun: lastRun && { startedAt: lastRun.startedAt }, deviceCount: ctx.devices.length, segmentCount: ctx.segmentation.segments.length, typeCounts, intel },
      findings: security.findings,
      guestIsolation: guestRows(security.guestIsolation),
      events: repo.listEvents(networkId, { limit: 5000 }),
      proposal,
      anonymizeOptions: anonymizeOptions(networkId),
    };
  }

  return {
    reportData,
    exportComparison,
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
    generatePlan,
    listPlans: ({ networkId }) => {
      requireNetwork(networkId);
      return repo.listPlans(networkId);
    },
    getPlan: ({ planId }) => {
      const plan = requirePlan(planId);
      // Los mismos bloques del PDF y del Markdown: lo que se ve en la app es lo que se exporta.
      return { ...plan, blocks: documentBlocks(plan.document, { timeZone }) };
    },
    exportPlan,
    exportArchitecture,
    exportTable: exportTopologyTable,
    getSecurity,
    getIntel,
    setDiscrepancyStatus,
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
    startSnmp,
    listSnmpRuns,
    startApi,
    listApiRuns,
    getApiRun,
    compareRuns,
    listBaseline,
    approveBaseline,
    removeBaseline,
    listEvents,
    setEventStatus,
    getMonitorSummary,
    listSchedules,
    createSchedule,
    updateSchedule,
    deleteSchedule,
    runSchedules,
    getSnmpRun,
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

/**
 * Lo que el inventario muestra de un equipo leído por SNMP (15.6.2): identificación con su fuente
 * y certeza, perfil de capacidades, interfaces del modelo unificado, VLAN y antigüedad de la tabla
 * de reenvío. Sin contadores de tráfico por interfaz más que los de errores.
 */
/**
 * Reemplazos de la anonimización para lo leído por SNMP (fase 15, 15.6.4): los números de serie
 * (también los de otras fuentes) y las descripciones de interfaz (ifAlias), que escribe quien
 * administra el equipo y suelen nombrar lugares o personas. Una descripción igual al nombre de una
 * interfaz no se reemplaza, para no borrar los nombres de los puertos.
 */
/**
 * Lo leído por SNMP para el informe para el cliente (fase 15, 15.6.4): por equipo, las capacidades
 * y un resumen de las interfaces físicas y agregadas; y las discrepancias con su estado. El nombre
 * va como `deviceName` y la nota como `userNotes`, para que la anonimización los quite.
 */
export function reportIntel(intel) {
  const counted = (list) => list.filter((i) => i.class === 'physical' || i.class === 'aggregate');
  return {
    devices: intel.devices.map((d) => {
      const ifs = counted(d.interfaces ?? []);
      return {
        ip: d.ip,
        deviceName: d.name,
        observedAt: d.observedAt,
        capabilities: d.capabilities.map((c) => ({ id: c.id, state: c.state, reason: c.reason })),
        interfaces: { total: ifs.length, up: ifs.filter((i) => i.operStatus === 'up').length, trunks: ifs.filter((i) => i.mode === 'trunk').length, access: ifs.filter((i) => i.mode === 'access').length, halfDuplex: ifs.filter((i) => i.duplex === 'half').length },
      };
    }),
    discrepancies: intel.discrepancies.map((x) => ({ kind: x.kind, title: x.title, status: x.status, userNotes: x.note, a: x.a, b: x.b, observedAt: x.observedAt })),
  };
}

export function intelAliases(devices) {
  const serials = new Set();
  const descriptions = new Set();
  const names = new Set();
  for (const d of devices ?? []) {
    const s = d.identity?.serial;
    for (const x of [s?.value, ...(s?.others ?? []).map((o) => o.value)]) if (typeof x === 'string' && x.trim().length >= 3) serials.add(x.trim());
    for (const i of d.interfaces ?? []) {
      for (const n of [i.name, i.descr]) if (n) names.add(n.trim().toLowerCase());
      if (typeof i.alias === 'string' && i.alias.trim().length >= 3) descriptions.add(i.alias.trim());
    }
  }
  return [...[...serials].map((x) => [x, '[número de serie]']), ...[...descriptions].filter((x) => !names.has(x.toLowerCase())).map((x) => [x, '[descripción]'])];
}

/**
 * Nombres de zonas y de políticas de firewall leídos por API, numerados (15.10.3, §9): «[zona 1]»,
 * «[política 1]». El mismo nombre en dos equipos lleva el mismo número.
 */
export function firewallAliases(devices) {
  const zones = new Map();
  const policies = new Map();
  for (const d of devices ?? []) {
    for (const z of d.firewall?.zones ?? []) if (z.name && !zones.has(z.name)) zones.set(z.name, `[zona ${zones.size + 1}]`);
    for (const p of d.firewall?.policies ?? []) if (p.name && !policies.has(p.name)) policies.set(p.name, `[política ${policies.size + 1}]`);
  }
  // Una zona que se llama igual que una política queda como zona.
  return [...zones, ...[...policies].filter(([k]) => !zones.has(k))];
}

/**
 * Filas de zonas y políticas de los firewalls analizados (15.10.3), para las exportaciones y el
 * informe. Los nombres de zonas y políticas quedan como valores sueltos (o en listas): así la
 * anonimización los reemplaza sin tocar otros textos.
 */
export function firewallRows(firewalls) {
  const segText = (s) => (s.name ? `${s.name} (${s.cidr})` : s.cidr);
  const zones = [];
  const policies = [];
  for (const f of firewalls ?? []) {
    const who = { ip: f.ip, deviceName: f.name, vdom: f.vdom, observedAt: f.observedAt };
    for (const z of f.analysis.zones) zones.push({ ...who, zone: z.name, interfaces: z.interfaces.map((i) => ({ name: i.name, addresses: i.addresses.map((a) => (a.prefix !== null && a.prefix !== undefined ? `${a.ip}/${a.prefix}` : a.ip)) })), segments: z.segments.map(segText) });
    for (const p of f.analysis.policies) {
      policies.push({
        ...who,
        order: p.order,
        id: p.id === null || p.id === undefined ? null : String(p.id),
        name: p.name,
        fromZones: p.fromZones,
        toZones: p.toZones,
        from: { any: p.from.any },
        to: { any: p.to.any },
        sources: p.sources,
        destinations: p.destinations,
        services: p.services,
        action: p.action,
        vendorAction: p.vendorAction,
        enabled: p.enabled,
        log: p.log,
        nat: p.nat,
        fromSegments: p.from.any ? [] : p.from.segments.map(segText),
        toSegments: p.to.any ? [] : p.to.segments.map(segText),
        evaluation: p.evaluation,
        unevaluated: p.unevaluated,
        shadowedBy: p.shadowedBy,
      });
    }
  }
  return { zones, policies };
}

/** Filas del aislamiento de invitados (15.10.3): un segmento por fila con sus cuatro capas. */
export function guestRows(guestIsolation) {
  return (guestIsolation?.segments ?? []).map((g) => ({
    segment: g.segment.name,
    cidr: g.segment.cidr,
    state: g.result.state,
    observed: g.layers.observed,
    inferred: g.layers.inferred,
    recommended: g.layers.recommended,
    test: g.layers.test.text,
    dependencies: g.layers.test.dependencies,
    notes: g.result.notes,
  }));
}

/** Zonas y políticas analizadas para la interfaz (15.10.1): tal cual, con su evaluación. */
function firewallView(a) {
  if (!a) return null;
  const seg = (s) => ({ cidr: s.cidr, name: s.name, trust: s.trust });
  const side = (x) => ({ any: x.any, refs: x.refs, segments: x.segments.map(seg) });
  return {
    zones: a.zones.map((z) => ({ name: z.name, interfaces: z.interfaces, segments: z.segments.map(seg) })),
    policies: a.policies.map((p) => ({ ...p, from: side(p.from), to: side(p.to) })),
  };
}

function inventoryIntel(x, fwAnalysis = null) {
  if (!x) return null;
  return {
    observedAt: x.observedAt,
    adapter: x.adapter ? { id: x.adapter.id, name: x.adapter.name, fallback: x.adapter.fallback ?? null } : null,
    // Qué lecturas dieron el modelo (15.9.3.1): SNMP, API o las dos.
    readings: x.readings ?? null,
    firewall: x.firewall ? { zones: x.firewall.zones?.length ?? null, policies: x.firewall.policies?.length ?? null, sources: x.firewall.sources, analysis: firewallView(fwAnalysis) } : null,
    vendor: x.vendor,
    model: x.model,
    firmware: x.firmware,
    os: x.os,
    serial: x.serial,
    identity: x.identity,
    functions: x.functions,
    vendorDetails: x.vendorDetails,
    capabilities: x.capabilities,
    fdbAge: x.fdbAge,
    interfaces: x.interfaces.map((i) => ({
      index: i.index,
      name: i.name ?? i.descr,
      alias: i.alias,
      class: i.class,
      adminStatus: i.adminStatus,
      operStatus: i.operStatus,
      speedMbps: i.speedMbps,
      duplex: i.duplex,
      mtu: i.mtu,
      mode: i.mode,
      nativeVlan: i.nativeVlan,
      allowedVlans: i.allowedVlans,
      aggregateIndex: i.aggregateIndex,
      zone: i.zone ?? null,
      role: i.role ?? null,
      source: i.source ?? 'snmp',
      apiFields: i.apiFields ?? [],
      errors: i.counters ? { inErrors: i.counters.inErrors, outErrors: i.counters.outErrors, inDiscards: i.counters.inDiscards, outDiscards: i.counters.outDiscards } : null,
    })),
    vlans: x.vlans,
  };
}
