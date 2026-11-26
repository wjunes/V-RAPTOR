/**
 * Comprobación ligera de conectividad a Internet, medida por V-RAPTOR.
 *
 * Método (tráfico mínimo, ~3 paquetes por destino):
 *  - DNS: resolución de un nombre con el resolvedor del sistema (los DNS configurados).
 *  - TCP: apertura de conexión al puerto 443 de destinos por IP literal (no depende del DNS).
 *    Se cierra en cuanto se establece; no se envían datos.
 *
 * Interpretación: no se afirma que un destino esté caído. Se distingue entre
 * conexión establecida, rechazada (hay ruta, algo responde con RST), sin respuesta
 * (filtrado o sin ruta) y red inalcanzable.
 */
import net from 'node:net';
import dns from 'node:dns';

/** Destinos por defecto (decisión D10 de la especificación). */
export const DEFAULT_TARGETS = Object.freeze({
  tcp: Object.freeze([
    Object.freeze({ host: '1.1.1.1', port: 443, label: 'Cloudflare' }),
    Object.freeze({ host: '8.8.8.8', port: 443, label: 'Google' }),
  ]),
  // Dominio que el propio Windows usa para su detección de conectividad (NCSI).
  dnsName: 'www.msftconnecttest.com',
});

const TIMEOUT_MS = 4000;

const elapsedMs = (start) => Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 10) / 10;

export function classifyTcpError(code) {
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT') return 'timeout';
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'EADDRNOTAVAIL') return 'unreachable';
  return 'error';
}

export function tcpProbe({ host, port }, { timeoutMs = TIMEOUT_MS, connect = net.connect } = {}) {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const socket = connect({ host, port });
    let done = false;
    const finish = (outcome, code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ outcome, timeMs: outcome === 'connected' ? elapsedMs(start) : null, code: code ?? null });
    };
    const timer = setTimeout(() => finish('timeout', 'TIMEOUT'), timeoutMs);
    socket.once('connect', () => finish('connected'));
    socket.once('error', (err) => finish(classifyTcpError(err.code), err.code));
  });
}

export async function dnsProbe(name, { timeoutMs = TIMEOUT_MS, lookup = dns.promises.lookup } = {}) {
  const start = process.hrtime.bigint();
  let timer;
  try {
    const result = await Promise.race([
      lookup(name, { all: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), timeoutMs);
      }),
    ]);
    return { outcome: 'resolved', timeMs: elapsedMs(start), addresses: result.map((r) => r.address), code: null };
  } catch (err) {
    const outcome = err.code === 'TIMEOUT' ? 'timeout' : err.code === 'ENOTFOUND' ? 'not-found' : 'error';
    return { outcome, timeMs: null, addresses: [], code: err.code ?? null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Interpretación de los resultados (función pura).
 * @returns {{ status: 'online'|'dns-failure'|'restricted'|'offline', summary: string }}
 */
export function interpretConnectivity({ dns: d, tcp }) {
  const anyConnected = tcp.some((p) => p.outcome === 'connected');
  const anyRefused = tcp.some((p) => p.outcome === 'refused');
  const allUnreachable = tcp.length > 0 && tcp.every((p) => p.outcome === 'unreachable');
  const dnsOk = d.outcome === 'resolved';

  if (anyConnected && dnsOk) return { status: 'online', summary: 'Conectado a Internet.' };
  if (anyConnected) {
    return { status: 'dns-failure', summary: 'Hay conexión a Internet, pero falla la resolución de nombres (DNS).' };
  }
  if (anyRefused) {
    return { status: 'restricted', summary: 'Las conexiones fueron rechazadas: un firewall o proxy podría estar bloqueando el acceso.' };
  }
  if (allUnreachable) {
    return { status: 'offline', summary: 'La red no tiene ruta hacia Internet (red inalcanzable).' };
  }
  if (dnsOk) {
    return {
      status: 'restricted',
      summary: 'La resolución DNS funciona, pero no se pudo abrir conexiones TCP: posible firewall, proxy o portal cautivo.',
    };
  }
  return { status: 'offline', summary: 'Sin conectividad a Internet: no hubo respuesta DNS ni TCP.' };
}

export function createConnectivityService({ targets = DEFAULT_TARGETS, now = () => new Date(), probes = { tcpProbe, dnsProbe } } = {}) {
  let inFlight = null;

  async function run() {
    const [dnsResult, ...tcpResults] = await Promise.all([
      probes.dnsProbe(targets.dnsName),
      ...targets.tcp.map((t) => probes.tcpProbe(t)),
    ]);
    const tcp = targets.tcp.map((t, i) => ({ host: t.host, port: t.port, label: t.label, ...tcpResults[i] }));
    const dnsOut = { name: targets.dnsName, ...dnsResult };
    return { checkedAt: now().toISOString(), ...interpretConnectivity({ dns: dnsOut, tcp }), dns: dnsOut, tcp };
  }

  return {
    check() {
      inFlight ??= run().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
