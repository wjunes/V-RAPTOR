/**
 * iperf3 simulado para pruebas (se ejecuta con Node: `node fake-iperf3.js <args de iperf3>`).
 *
 * Reproduce la interfaz de línea de comandos y el formato JSON de iperf3 3.x:
 *   --version · -c HOST (-p, -t, -P, -R, -u, -b) · -s -1 · -J · --json-stream
 * Tiempos acelerados: cada "segundo" de prueba dura FAKE_IPERF_SECOND_MS (por defecto 40 ms).
 * Comportamientos especiales según el destino:
 *   127.0.0.2 → conexión rechazada · 127.0.0.3 → timeout · puerto 5299 → servidor ocupado
 * FAKE_IPERF_VERSION (por defecto 3.18) permite simular versiones sin --json-stream.
 */
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const VERSION = process.env.FAKE_IPERF_VERSION ?? '3.18';
const SECOND_MS = Number(process.env.FAKE_IPERF_SECOND_MS ?? 40);
const jsonStream = has('--json-stream');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (has('--version') || has('-v')) {
  process.stdout.write(`iperf ${VERSION} (cJSON 1.7.15)\nCYGWIN_NT-10.0-26100 fake 3.5.4 x86_64\nOptional features available: CPU affinity setting\n`);
  process.exit(0);
}

const [maj, min] = VERSION.split('.').map(Number);
if (jsonStream && maj * 1000 + min < 3017) {
  process.stderr.write("iperf3: unrecognized option '--json-stream'\n");
  process.exit(1);
}

const server = has('-s');
const host = val('-c', null);
const port = Number(val('-p', 5201));
const duration = Number(val('-t', 10));
const streams = Number(val('-P', 1));
const reverse = has('-R');
const udp = has('-u');
const udpTarget = udp ? Number(String(val('-b', '1M')).replace(/M$/i, '')) * 1e6 : null;

function emit(event, data) {
  if (jsonStream) process.stdout.write(`${JSON.stringify({ event, data })}\n`);
}

function fail(message) {
  if (jsonStream) {
    emit('error', message);
    emit('end', {}); // iperf 3.20 emite un "end" vacío después del error
  }
  else process.stdout.write(`${JSON.stringify({ start: { connected: [], version: `iperf ${VERSION}`, system_info: 'fake' }, intervals: [], end: {}, error: message }, null, 2)}\n`);
  process.exit(1);
}

async function run() {
  if (!server && host === '127.0.0.2') fail('unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: Connection refused');
  if (!server && host === '127.0.0.3') {
    await sleep(200);
    fail('unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: Connection timed out');
  }
  if (!server && port === 5299) fail('the server is busy running a test. try again later');

  if (server) await sleep(5 * SECOND_MS); // espera "un cliente"

  const remote = server ? { host: '127.0.0.1', port: 50123 } : { host, port };
  const start = {
    connected: Array.from({ length: streams }, (_, i) => ({ socket: 5 + i, local_host: '127.0.0.1', local_port: 50123 + i, remote_host: remote.host, remote_port: server ? 50123 + i : port })),
    version: `iperf ${VERSION}`,
    system_info: 'CYGWIN_NT-10.0-26100 fake 3.5.4 x86_64',
    timestamp: { time: 'Thu, 26 Nov 2026 20:00:00 GMT', timesecs: 1795723200 },
    connecting_to: server ? undefined : { host, port },
    cookie: 'fakecookie0000000000000000000000000000',
    tcp_mss_default: udp ? undefined : 1460,
    test_start: { protocol: udp ? 'UDP' : 'TCP', num_streams: streams, blksize: udp ? 1460 : 131072, omit: 0, duration, bytes: 0, blocks: 0, reverse: reverse ? 1 : 0, tos: 0 },
  };
  emit('start', start);

  const bps = udp ? udpTarget : 900e6;
  const intervals = [];
  for (let s = 0; s < duration; s++) {
    await sleep(SECOND_MS);
    const bytes = Math.round(bps / 8);
    const sum = udp
      ? { start: s, end: s + 1, seconds: 1, bytes, bits_per_second: bps, packets: Math.round(bytes / 1460), omitted: false, sender: !reverse }
      : { start: s, end: s + 1, seconds: 1, bytes, bits_per_second: bps, retransmits: s === 0 ? 2 : 0, omitted: false, sender: !reverse };
    const interval = { streams: [{ socket: 5, ...sum }], sum };
    intervals.push(interval);
    emit('interval', interval);
  }

  const total = Math.round((bps / 8) * duration);
  const end = udp
    ? {
        streams: [],
        sum: { start: 0, end: duration, seconds: duration, bytes: total, bits_per_second: bps, jitter_ms: 0.042, lost_packets: 3, packets: Math.round(total / 1460), lost_percent: 0.0384, sender: true },
        sum_sent: { start: 0, end: duration, seconds: duration, bytes: total, bits_per_second: bps, jitter_ms: 0, lost_packets: 0, packets: Math.round(total / 1460), lost_percent: 0, sender: true },
        sum_received: { start: 0, end: duration, seconds: duration, bytes: total - 3 * 1460, bits_per_second: bps * 0.9996, jitter_ms: 0.042, lost_packets: 3, packets: Math.round(total / 1460), lost_percent: 0.0384, sender: false },
        cpu_utilization_percent: { host_total: 3.1, host_user: 1, host_system: 2.1, remote_total: 2.4, remote_user: 1, remote_system: 1.4 },
      }
    : {
        streams: [],
        // En modo servidor sin -R, ese lado no envía: iperf3 informa sum_sent con 0 bytes.
        sum_sent: server && !reverse ? { start: 0, end: duration, seconds: duration, bytes: 0, bits_per_second: 0, sender: false } : { start: 0, end: duration, seconds: duration, bytes: total, bits_per_second: bps, retransmits: 2, sender: true },
        sum_received: { start: 0, end: duration + 0.002, seconds: duration + 0.002, bytes: total - 65536, bits_per_second: bps * 0.998, sender: true },
        cpu_utilization_percent: { host_total: 12.5, host_user: 2.5, host_system: 10, remote_total: 8.2, remote_user: 1.2, remote_system: 7 },
        sender_tcp_congestion: 'cubic',
        receiver_tcp_congestion: 'cubic',
      };
  emit('end', end);
  if (!jsonStream) process.stdout.write(`${JSON.stringify({ start, intervals, end }, null, 2)}\n`);
  process.exit(0);
}

run();
