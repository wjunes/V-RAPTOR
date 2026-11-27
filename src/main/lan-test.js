/**
 * Servicio de pruebas LAN con iperf3.
 *
 * - iperf3 lo provee el usuario (decisión D4). Se elige con el diálogo nativo del sistema;
 *   la interfaz nunca envía rutas. En Linux, si no se eligió ninguno, se usa el del paquete
 *   de la distribución (/usr/bin/iperf3). Antes de usarlo se verifica que `--version` diga iperf 3.x.
 * - Solo destinos de red local: IP privada, de enlace local o loopback, o un nombre que resuelva
 *   únicamente a esas direcciones. Se ejecuta contra la IP resuelta, no contra el nombre.
 * - Cliente (TCP/UDP, normal o inverso) y servidor de una sola prueba (-s -1).
 * - Comparte el JobManager con la prueba de Internet: una medición a la vez.
 * - Toda prueba se guarda con su estado.
 *
 * No importa 'electron': el diálogo y el envío de eventos se inyectan.
 */
import dns from 'node:dns';
import net from 'node:net';
import { ErrorCode, VRaptorError, serializeError } from '../core/errors.js';
import { classifyIp, isValidHostname } from '../core/net-address.js';
import { buildClientArgs, buildServerArgs, capabilities, createStreamCollector, interpretLan, mapIperfError, parseResult, parseVersion } from '../services/lan/iperf3.js';
import { toLanRow } from '../persistence/lan-tests.js';
import { osTexts } from '../renderer/js/lib/platform.js';

const SERVER_MAX_WAIT_MS = 10 * 60 * 1000;

/** Resuelve y valida el destino. Devuelve la IP a usar. */
export async function resolveLocalTarget(hostInput, lookup = dns.promises.lookup) {
  const host = String(hostInput).trim();
  if (net.isIP(host)) {
    const c = classifyIp(host);
    if (!c.local) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La dirección ${host} es ${c.kind}. Las pruebas LAN solo admiten destinos de red local.` });
    return host;
  }
  if (!isValidHostname(host)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El destino debe ser una dirección IP o un nombre de equipo válido.' });
  let addrs;
  try {
    addrs = await lookup(host, { all: true });
  } catch (err) {
    throw new VRaptorError(ErrorCode.DNS, { message: `No se pudo resolver el nombre «${host}».`, detail: err?.code });
  }
  const nonLocal = addrs.find((a) => !classifyIp(a.address).local);
  if (nonLocal) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `«${host}» resuelve a ${nonLocal.address}, que no es una dirección de red local.` });
  const v4 = addrs.find((a) => a.family === 4);
  return (v4 ?? addrs[0]).address;
}

const v4Int = (ip) => ip.split('.').reduce((a, o) => ((a << 8) | Number(o)) >>> 0, 0);

/** Adaptador cuya subred IPv4 contiene al destino; si no hay, la interfaz activa. */
export function interfaceFor(snapshot, targetIp) {
  if (!snapshot) return null;
  const pick = (a) => (a ? { name: a.name, type: a.type, linkMbps: a.linkSpeed?.receiveBps ? a.linkSpeed.receiveBps / 1e6 : null, bySubnet: true } : null);
  if (net.isIPv4(targetIp)) {
    for (const a of snapshot.adapters) {
      if (a.status !== 'up') continue;
      for (const addr of a.ipv4) {
        const bits = addr.prefixLength;
        if (bits > 0 && bits <= 32 && v4Int(addr.address) >>> (32 - bits) === v4Int(targetIp) >>> (32 - bits)) return pick(a);
      }
    }
  }
  const primary = snapshot.adapters.find((a) => a.index === snapshot.primaryIndex);
  return primary ? { ...pick(primary), bySubnet: false } : null;
}

export function createLanService({ exec, jobs, settings, repo, networkInfo, broadcast, chooseExecutable, iperfSpecOverride = null, systemIperfPath = null, lookup, now = () => new Date(), platform = process.platform }) {
  const OS = osTexts(platform);
  let iperf = null; // { path, version, jsonStream, source: 'user' | 'system' }
  let iperfError = null;
  let verifiedFor = undefined;
  let running = null; // { jobId, role }

  async function verify(spec) {
    exec.setTool('iperf3', spec);
    let out;
    try {
      out = await exec.run('iperf3', ['--version'], { timeoutMs: 8000 });
    } catch (err) {
      exec.setTool('iperf3', null);
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, {
        message: OS.isWindows
          ? 'No se pudo ejecutar el archivo elegido. Si es un build de iperf3 para Windows, verifique que sus DLL (p. ej. cygwin1.dll) estén en la misma carpeta.'
          : 'No se pudo ejecutar el archivo elegido. Verifique que sea un ejecutable y tenga permiso de ejecución.',
        detail: err?.detail ?? err?.message,
      });
    }
    const v = parseVersion(`${out.stdout}\n${out.stderr}`);
    if (!v || !capabilities(v).supported) {
      exec.setTool('iperf3', null);
      throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El archivo elegido no se identifica como iperf3 versión 3.x.', detail: (out.stdout || out.stderr).slice(0, 120) });
    }
    return { path: spec.path ?? spec, version: v.text, jsonStream: capabilities(v).jsonStream };
  }

  async function ensureVerified() {
    const chosen = settings.get().iperf3Path ?? null;
    const target = iperfSpecOverride ?? chosen ?? systemIperfPath;
    const source = iperfSpecOverride || chosen ? 'user' : 'system';
    const key = JSON.stringify(target);
    if (verifiedFor === key) return;
    verifiedFor = key;
    iperf = null;
    iperfError = null;
    if (!target) {
      exec.setTool('iperf3', null);
      return;
    }
    try {
      iperf = { ...(await verify(target)), source };
    } catch (err) {
      iperfError = serializeError(err);
    }
  }

  async function getState() {
    await ensureVerified();
    return { iperf, iperfError, running, recent: repo.recent(10) };
  }

  async function chooseIperf() {
    const file = await chooseExecutable();
    if (!file) return getState();
    const info = await verify(file); // lanza si no es iperf3; la configuración anterior no cambia
    settings.update({ iperf3Path: file });
    verifiedFor = JSON.stringify(file);
    iperf = { ...info, source: 'user' };
    iperfError = null;
    return getState();
  }

  async function clearIperf() {
    settings.update({ iperf3Path: null });
    return getState();
  }

  async function requireIperf() {
    await ensureVerified();
    if (!iperf) throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: OS.isWindows ? 'Primero indique dónde está iperf3.exe en este equipo.' : 'iperf3 no está instalado. Instale el paquete «iperf3» (por ejemplo: sudo apt install iperf3) o indique dónde está.' });
    return iperf;
  }

  function launch(role, params, args, timeoutMs, targetIp) {
    const startedAt = now().toISOString();
    const t0 = performance.now();
    const { id } = jobs.start(
      `lan-${role}`,
      async ({ id: jobId, signal }) => {
        const emit = (event) => broadcast('lan:event', { jobId, role, ...event });
        const snapshotPromise = networkInfo.getSnapshot().catch(() => null);
        emit({ type: role === 'server' ? 'listening' : 'started', params });

        const collector = iperf.jsonStream ? createStreamCollector((p) => !p.omitted && emit({ type: 'progress', ...p })) : null;
        let result = null;
        let error = null;
        let status = 'completed';
        try {
          const out = await exec.run('iperf3', args, { timeoutMs, signal, maxOutputBytes: 16 * 1024 * 1024, onStdout: collector ? (c) => collector.push(c) : undefined });
          let doc;
          if (collector) {
            doc = collector.result();
            if (doc.error) doc = { error: doc.error };
          } else {
            try {
              doc = JSON.parse(out.stdout);
            } catch {
              doc = { error: out.stderr.trim() || `iperf3 terminó con código ${out.exitCode}` };
            }
          }
          if (doc.error) {
            const mapped = mapIperfError(doc.error, params);
            throw new VRaptorError(mapped.code, { message: mapped.message, detail: String(doc.error).slice(0, 300) });
          }
          if (!doc.end) throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'iperf3 terminó sin entregar resultados.', detail: `código ${out.exitCode}` });
          result = parseResult(doc);
        } catch (err) {
          error = serializeError(err);
          status = error.code === ErrorCode.CANCELLED ? 'cancelled' : error.code === ErrorCode.TIMEOUT ? 'timeout' : 'failed';
        }

        // En modo servidor el otro extremo se conoce recién con el resultado.
        const peerIp = targetIp ?? (result?.remote ? result.remote.replace(/:\d+$/, '').replace(/^\[|\]$/g, '') : null);
        const candidate = interfaceFor(await snapshotPromise, peerIp);
        const loopback = peerIp !== null && classifyIp(peerIp).kind === 'loopback';
        // Solo se asocia la prueba a un adaptador si el destino está en su subred: comparar con
        // la velocidad de enlace de otra interfaz (p. ej. la Wi-Fi para un destino 127.0.0.1) sería engañoso.
        const iface = candidate?.bySubnet && !loopback ? candidate : null;
        const effectiveParams = role === 'server' && result ? { ...params, direction: result.reverse ? 'upload' : 'download' } : params;
        const notes = [];
        if (loopback) notes.push('El otro extremo es este mismo equipo (loopback): el tráfico no pasa por la red y el resultado no mide la LAN.');
        else if (peerIp && !iface) notes.push('No se encontró un adaptador en la misma subred que el otro equipo (¿hay un router en el medio?); no se compara con la velocidad de enlace.');
        if (result) notes.push(...interpretLan(result, iface));
        let record = null;
        try {
          record = repo.save(toLanRow({ role, params: effectiveParams, result, error, status, startedAt, durationMs: performance.now() - t0, iface, iperfVersion: iperf.version, notes }));
        } catch (err) {
          error ??= serializeError(new VRaptorError(ErrorCode.DB_UNAVAILABLE, { detail: err?.message }));
        }
        emit({ type: 'finished', status, error, record });
        if (error && !result) throw new VRaptorError(error.code, { message: error.message, detail: error.detail });
        return record;
      },
      { timeoutMs },
    );
    running = { jobId: id, role };
    const clear = (e) => {
      if (e.id !== id) return;
      jobs.off('end', clear);
      if (running?.jobId === id) running = null;
    };
    jobs.on('end', clear);
    return { jobId: id };
  }

  async function startClient(input) {
    const ip = await requireIperf().then(() => resolveLocalTarget(input.host, lookup));
    const params = { hostInput: input.host, host: ip, port: input.port, protocol: input.protocol, direction: input.direction, durationS: input.durationS, streams: input.streams, udpMbps: input.protocol === 'udp' ? input.udpMbps : null };
    if (params.protocol === 'udp' && !params.udpMbps) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'En UDP debe indicar la tasa objetivo (Mbps).' });
    return launch('client', params, buildClientArgs(params, iperf.jsonStream), (params.durationS + 20) * 1000, ip);
  }

  async function startServer({ port }) {
    await requireIperf();
    return launch('server', { port }, buildServerArgs({ port }, iperf.jsonStream), SERVER_MAX_WAIT_MS, null);
  }

  return { getState, chooseIperf, clearIperf, startClient, startServer, cancel: (jobId) => ({ cancelled: jobs.cancel(jobId) }) };
}
