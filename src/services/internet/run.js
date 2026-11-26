/**
 * Prueba de Internet completa con el proveedor M-Lab ndt7.
 * Fases: localizar servidor → latencia en reposo → descarga → subida.
 *
 * Se ejecuta dentro del utilityProcess (worker.js); no importa Electron.
 * Las dependencias (locate, sondas, WebSocket) se inyectan para poder probarla
 * en Node contra un servidor ndt7 local.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorCode, VRaptorError, serializeError } from '../../core/errors.js';
import { tcpProbe } from '../connectivity.js';
import { locateServers } from './ndt7/locate.js';
import { runDownload, runUpload } from './ndt7/client.js';
import { latencyStats, summarizeDownload, summarizeUpload } from './ndt7/metrics.js';

export const PROVIDER = Object.freeze({
  id: 'mlab-ndt7',
  name: 'M-Lab NDT7',
  capabilities: Object.freeze({ download: true, upload: true, latency: true, jitter: true, packetLoss: false }),
});

export const LATENCY_SAMPLES = 10;
const LATENCY_INTERVAL_MS = 100;

/**
 * Latencia en reposo: tiempo de establecimiento de N conexiones TCP al servidor de medición
 * (SYN → SYN/ACK ≈ 1 RTT), antes de cargar el enlace. Se cierran sin enviar datos.
 */
export async function measureIdleLatency({ host, port, signal, probe = tcpProbe, samples = LATENCY_SAMPLES, intervalMs = LATENCY_INTERVAL_MS }) {
  const times = [];
  let failures = 0;
  for (let i = 0; i < samples; i++) {
    if (signal?.aborted) throw new VRaptorError(ErrorCode.CANCELLED);
    const r = await probe({ host, port }, { timeoutMs: 3000 });
    if (r.outcome === 'connected') times.push(r.timeMs);
    else failures++;
    if (i < samples - 1) await sleep(intervalMs, null, { signal }).catch(() => {});
  }
  const stats = latencyStats(times);
  return { method: 'tcp-connect', host, port, samples: times, failures, ...(stats ?? { count: 0 }) };
}

async function pickServer({ selection, locate, identity, signal }) {
  const servers = await locate({ ...identity, signal });
  if (selection?.mode !== 'manual') return servers[0];
  const same = servers.find((s) => s.machine === selection.machine);
  if (same) return same;
  // El servidor elegido ya no está entre los más cercanos: se pide su sitio explícitamente.
  if (selection.site) {
    const bySite = await locate({ ...identity, site: selection.site, signal });
    const match = bySite.find((s) => s.machine === selection.machine) ?? bySite[0];
    if (match) return match;
  }
  throw new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'El servidor elegido ya no está disponible. Actualice la lista de servidores.', detail: selection.machine });
}

/**
 * @param {object} params
 * @param {{ mode: 'auto' } | { mode: 'manual', machine: string, site: string|null }} params.selection
 * @param {{ clientName: string, clientVersion: string, userAgent: string }} params.identity
 * @param {object} ctx
 * @param {AbortSignal} ctx.signal
 * @param {(event: object) => void} ctx.emit
 * @param {object} [deps]  locate, probe, connect, clientOptions
 */
export async function runInternetTest({ selection, identity }, { signal, emit }, deps = {}) {
  const locate = deps.locate ?? locateServers;
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  const warnings = [];

  emit({ type: 'phase', phase: 'locate' });
  const server = await pickServer({ selection, locate, identity, signal });
  emit({ type: 'server', server: { machine: server.machine, site: server.site, city: server.city, country: server.country } });

  const target = new URL(server.downloadUrl);
  emit({ type: 'phase', phase: 'latency' });
  let latency = null;
  try {
    latency = await measureIdleLatency({ host: target.hostname, port: Number(target.port) || 443, signal, probe: deps.probe });
    if (latency.count < Math.ceil(LATENCY_SAMPLES / 2)) {
      warnings.push(`Solo ${latency.count} de ${LATENCY_SAMPLES} muestras de latencia fueron válidas.`);
      if (latency.count === 0) latency = null;
    }
  } catch (err) {
    if (err.code === ErrorCode.CANCELLED) throw err;
    warnings.push('No se pudo medir la latencia en reposo.');
  }

  const common = { userAgent: identity.userAgent, signal, connect: deps.connect, ...(deps.clientOptions ?? {}) };

  emit({ type: 'phase', phase: 'download' });
  let download = null;
  let downloadError = null;
  try {
    const raw = await runDownload({ url: server.downloadUrl, ...common, onProgress: (s) => emit({ type: 'progress', direction: 'download', ...s }) });
    download = { ...summarizeDownload(raw), serverMessages: raw.serverMessages, samples: raw.samples, uuid: raw.lastServer?.uuid ?? null };
    warnings.push(...raw.warnings);
  } catch (err) {
    if (err.code === ErrorCode.CANCELLED) throw err;
    downloadError = serializeError(err);
  }

  emit({ type: 'phase', phase: 'upload' });
  let upload = null;
  let uploadError = null;
  try {
    const raw = await runUpload({ url: server.uploadUrl, ...common, onProgress: (s) => emit({ type: 'progress', direction: 'upload', ...s }) });
    upload = { ...summarizeUpload(raw), serverMessages: raw.serverMessages, samples: raw.samples, maxMessageSize: raw.maxMessageSizeUsed, uuid: raw.lastServer?.uuid ?? null };
    warnings.push(...raw.warnings);
  } catch (err) {
    if (err.code === ErrorCode.CANCELLED) throw err;
    uploadError = serializeError(err);
  }

  if (!download && !upload) {
    const e = downloadError ?? uploadError;
    throw new VRaptorError(e.code, { message: e.message, detail: e.detail });
  }

  return {
    provider: PROVIDER.id,
    status: download && upload && download.mbps !== null && upload.mbps !== null ? 'completed' : 'partial',
    startedAt,
    durationMs: Math.round(performance.now() - t0),
    server: { machine: server.machine, site: server.site, city: server.city, country: server.country },
    latency,
    download,
    upload,
    errors: { download: downloadError, upload: uploadError },
    warnings,
  };
}
