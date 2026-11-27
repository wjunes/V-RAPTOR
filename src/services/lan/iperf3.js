/**
 * Integración con iperf3: construcción de argumentos e interpretación de resultados.
 * Funciones puras (sin procesos), probadas con salidas JSON reales de iperf3.
 *
 * Convención de dirección, desde el punto de vista de ESTE equipo:
 *   'upload'   → este equipo envía (cliente normal de iperf3)
 *   'download' → este equipo recibe (cliente con -R, sentido inverso)
 */
import { osTexts } from '../../renderer/js/lib/platform.js';

const OS = osTexts(process.platform);


/** "iperf 3.17.1 (cJSON 1.7.15)" → { major: 3, minor: 17, patch: 1, text } | null */
export function parseVersion(output) {
  const m = /iperf\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(String(output ?? ''));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0), text: m[0] };
}

/** -J existe desde 3.0; --json-stream (progreso en vivo) desde 3.17. */
export function capabilities(version) {
  const v = version.major * 1000 + version.minor;
  return { supported: version.major === 3, jsonStream: v >= 3017 };
}

/**
 * @param {object} o
 * @param {string} o.host        dirección IP ya resuelta y validada
 * @param {number} o.port
 * @param {'tcp'|'udp'} o.protocol
 * @param {'upload'|'download'} o.direction
 * @param {number} o.durationS
 * @param {number} o.streams
 * @param {number|null} [o.udpMbps]   tasa objetivo UDP (obligatoria en UDP)
 * @param {boolean} jsonStream
 */
export function buildClientArgs(o, jsonStream) {
  // --forceflush solo con --json-stream (ambas existen en 3.17+; versiones viejas no conocen --forceflush).
  const args = ['-c', o.host, '-p', String(o.port), '-t', String(o.durationS), '-P', String(o.streams), ...(jsonStream ? ['--json-stream', '--forceflush'] : ['-J'])];
  if (o.direction === 'download') args.push('-R');
  if (o.protocol === 'udp') args.push('-u', '-b', `${o.udpMbps}M`);
  return args;
}

/** Servidor de una sola prueba (-1): atiende un cliente y termina. */
export function buildServerArgs({ port }, jsonStream) {
  return ['-s', '-1', '-p', String(port), ...(jsonStream ? ['--json-stream', '--forceflush'] : ['-J'])];
}

const mbps = (bps) => (Number.isFinite(bps) ? bps / 1e6 : null);

/**
 * Interpreta el objeto JSON final de iperf3 (-J o la unión de eventos de --json-stream).
 * Lanza Error con el mensaje de iperf3 si el resultado contiene "error".
 */
export function parseResult(json) {
  if (!json || typeof json !== 'object') throw new Error('Resultado de iperf3 vacío o inválido');
  if (json.error) throw Object.assign(new Error(String(json.error)), { iperfError: true });

  const start = json.start ?? {};
  const end = json.end ?? {};
  const test = start.test_start ?? {};
  const protocol = String(test.protocol ?? '').toUpperCase() === 'UDP' ? 'udp' : 'tcp';
  const conn = start.connected?.[0] ?? {};

  // En modo servidor, el lado que no envía informa sum_sent con 0 bytes: no es un dato medido.
  const sentRaw = end.sum_sent ?? (protocol === 'udp' ? end.sum : null);
  const sent = sentRaw && sentRaw.bytes === 0 ? null : sentRaw;
  const receivedRaw = end.sum_received ?? (protocol === 'udp' ? end.sum : null);
  const received = receivedRaw && receivedRaw.bytes === 0 ? null : receivedRaw;
  const udpStats = protocol === 'udp' ? (end.sum_received ?? end.sum ?? {}) : {};

  const intervals = (json.intervals ?? [])
    .map((i) => i?.sum)
    .filter((s) => s && Number.isFinite(s.end) && Number.isFinite(s.bits_per_second) && !s.omitted)
    .map((s) => [Math.round(s.end * 1000), Math.round(mbps(s.bits_per_second) * 1000) / 1000]);

  return {
    protocol,
    version: typeof start.version === 'string' ? start.version : null,
    reverse: Boolean(test.reverse),
    streams: Number.isInteger(test.num_streams) ? test.num_streams : null,
    durationS: Number.isFinite(test.duration) ? test.duration : null,
    local: conn.local_host ? `${conn.local_host}:${conn.local_port}` : null,
    remote: conn.remote_host ? `${conn.remote_host}:${conn.remote_port}` : null,
    sentMbps: mbps(sent?.bits_per_second),
    receivedMbps: mbps(received?.bits_per_second),
    sentBytes: Number.isFinite(sent?.bytes) ? sent.bytes : null,
    receivedBytes: Number.isFinite(received?.bytes) ? received.bytes : null,
    seconds: Number.isFinite(received?.seconds) ? received.seconds : (sent?.seconds ?? null),
    retransmits: protocol === 'tcp' && Number.isFinite(sent?.retransmits) ? sent.retransmits : null,
    jitterMs: Number.isFinite(udpStats.jitter_ms) ? udpStats.jitter_ms : null,
    lostPackets: Number.isFinite(udpStats.lost_packets) ? udpStats.lost_packets : null,
    packets: Number.isFinite(udpStats.packets) ? udpStats.packets : null,
    lostPercent: Number.isFinite(udpStats.lost_percent) ? udpStats.lost_percent : null,
    cpu: end.cpu_utilization_percent
      ? { local: end.cpu_utilization_percent.host_total ?? null, remote: end.cpu_utilization_percent.remote_total ?? null }
      : null,
    intervals,
  };
}

/**
 * Acumula la salida de --json-stream (un objeto JSON por línea: {"event": ..., "data": ...})
 * y reconstruye el objeto equivalente a -J.
 */
export function createStreamCollector(onInterval = () => {}) {
  let buffer = '';
  const doc = { start: null, intervals: [], end: null, error: null };
  return {
    push(chunk) {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.event === 'start') doc.start = ev.data;
        else if (ev.event === 'interval') {
          doc.intervals.push(ev.data);
          const sum = ev.data?.sum;
          if (sum && Number.isFinite(sum.end) && Number.isFinite(sum.bits_per_second)) onInterval({ t: Math.round(sum.end * 1000), mbps: sum.bits_per_second / 1e6, omitted: Boolean(sum.omitted) });
        } else if (ev.event === 'end') doc.end = ev.data;
        else if (ev.event === 'error') doc.error = typeof ev.data === 'string' ? ev.data : JSON.stringify(ev.data);
      }
    },
    result: () => doc,
  };
}

/**
 * Traduce los mensajes de error de iperf3 (en inglés) a códigos y mensajes comprensibles.
 * @returns {{ code: string, message: string }}
 */
export function mapIperfError(raw, { host, port } = {}) {
  const text = String(raw ?? '');
  const target = host ? `${host}:${port}` : 'el destino';
  if (/connection refused/i.test(text)) return { code: 'E_TCP_REFUSED', message: `No hay un servidor iperf3 escuchando en ${target}. Inicie el modo servidor en el otro equipo.` };
  if (/timed out|no route to host|network is unreachable|host is unreachable/i.test(text)) {
    return { code: 'E_TCP_UNREACHABLE', message: `No se pudo llegar a ${target}. Verifique la dirección y que el firewall del otro equipo permita iperf3.` };
  }
  if (/server is busy/i.test(text)) return { code: 'E_BUSY', message: 'El servidor iperf3 del otro equipo está atendiendo otra prueba. Intente de nuevo en unos segundos.' };
  if (/address already in use|unable to start listener|bind/i.test(text)) {
    // En Linux, el paquete iperf3 puede dejar activo su propio servicio en el puerto 5201.
    const hint = OS.isWindows ? '' : ' Si es el 5201, puede estar ocupado por el servicio iperf3 del sistema (systemctl status iperf3).';
    return { code: 'E_BUSY', message: `El puerto ${port ?? ''} ya está en uso en este equipo. Elija otro puerto.${hint}`.replace('  ', ' ') };
  }
  if (/permission denied|access is denied/i.test(text)) return { code: 'E_PERMISSION', message: `${OS.Name} no permitió la operación (permisos o firewall).` };
  return { code: 'E_PROCESS_FAILED', message: `iperf3 informó un error: ${text.slice(0, 200)}` };
}

/**
 * Interpretación orientativa del throughput frente a la velocidad de enlace del adaptador.
 * @param {ReturnType<typeof parseResult>} r
 * @param {{ type: string, linkMbps: number|null } | null} link  interfaz local
 * @returns {string[]} observaciones
 */
export function interpretLan(r, link) {
  const notes = [];
  const throughput = r.receivedMbps ?? r.sentMbps;
  if (link?.linkMbps && throughput !== null) {
    const ratio = throughput / link.linkMbps;
    const pct = Math.round(ratio * 100);
    if (link.type === 'wifi') {
      notes.push(`El throughput equivale al ${pct} % de la velocidad de enlace Wi-Fi negociada. En Wi-Fi es habitual obtener entre el 50 % y el 70 % por la sobrecarga del medio compartido.`);
    } else if (ratio >= 0.85) {
      notes.push(`El throughput está cerca del máximo del enlace (${pct} %): el adaptador o el enlace local es el límite.`);
    } else if (ratio < 0.5) {
      notes.push(`El throughput es solo el ${pct} % de la velocidad de enlace. Revisar cableado, switch, carga del equipo remoto o la cantidad de flujos (-P).`);
    } else {
      notes.push(`El throughput equivale al ${pct} % de la velocidad de enlace local.`);
    }
    notes.push('La velocidad de enlace es la de este equipo; el otro extremo o los equipos intermedios pueden tener un enlace menor.');
  }
  if (r.protocol === 'tcp' && r.retransmits !== null && r.retransmits > 0) {
    notes.push(`Se produjeron ${r.retransmits} retransmisiones TCP: puede haber congestión o errores en el enlace.`);
  }
  if (r.protocol === 'udp' && r.lostPercent !== null) {
    if (r.lostPercent > 1) notes.push(`Se perdió el ${r.lostPercent.toFixed(2)} % de los datagramas UDP: la tasa objetivo supera la capacidad del camino o hay errores en el enlace.`);
    else notes.push('Pérdida de datagramas UDP despreciable a la tasa solicitada.');
  }
  return notes;
}
