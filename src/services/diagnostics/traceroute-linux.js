/**
 * Traceroute con traceroute de Linux (paquete "traceroute"), con LC_ALL=C (fase 11, §3.3).
 *
 *   traceroute -n -q 3 -w <s> -m <saltos> -4|-6 <ip>
 *
 * Sondas UDP (modo por defecto, sin privilegios). -w va en segundos: se redondea hacia arriba.
 *
 * A diferencia de tracert, la IP va antes de las mediciones y cada sonda puede responder
 * desde una IP distinta; una sonda sin IP propia viene de la última IP escrita:
 *    1  192.168.0.1  3.567 ms  3.523 ms  3.494 ms
 *    3  198.51.100.2  6.667 ms 198.51.100.6  6.645 ms 198.51.100.10  6.624 ms
 *    5  * 203.0.113.5  9.774 ms  9.755 ms
 *    4  * * *
 * Tras una medición puede venir una anotación de traceroute(8): !H, !N, !P, !S, !F, !X,
 * !V, !C o !<código>: el salto informó que no puede llegar al destino.
 *
 * Mismo formato de salto que traceroute.js (Windows): { hop, rtts, ip, note }, más
 * `ips` (todas las IPs que respondieron en el salto) y `unreachable`.
 */
import net from 'node:net';
import { ErrorCode, VRaptorError } from '../../core/errors.js';

export function buildTracerouteArgs({ ip, maxHops, timeoutMs }) {
  return ['-n', '-q', '3', '-w', String(Math.ceil(timeoutMs / 1000)), '-m', String(maxHops), net.isIPv6(ip) ? '-6' : '-4', ip];
}

const ANNOTATIONS = Object.freeze({
  '!H': 'host inaccesible',
  '!N': 'red inaccesible',
  '!P': 'protocolo inaccesible',
  '!S': 'falló la ruta de origen',
  '!F': 'se requiere fragmentación',
  '!X': 'comunicación prohibida por el administrador',
  '!V': 'violación de precedencia de host',
  '!C': 'precedencia recortada',
});

function annotationText(token) {
  if (Object.hasOwn(ANNOTATIONS, token)) return ANNOTATIONS[token];
  const code = /^!(\d+)$/.exec(token);
  return code ? `destino inaccesible (código ICMP ${code[1]})` : null;
}

/** @returns {{ hop: number, rtts: Array<number|null>, ip: string|null, ips: string[], note: string|null, unreachable: boolean } | null} */
export function parseHopLine(line) {
  const m = /^\s*(\d{1,2})\s+(.*\S)\s*$/.exec(line);
  if (!m) return null;
  const tokens = m[2].split(/\s+/);
  const rtts = [];
  const ips = [];
  const notes = [];
  let current = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '*') rtts.push(null);
    else if (net.isIP(t)) {
      current = t;
      if (!ips.includes(t)) ips.push(t);
    } else if (/^\d+(?:\.\d+)?$/.test(t) && tokens[i + 1] === 'ms') {
      if (current === null) return null; // medición sin IP: no es una línea de salto
      rtts.push(Number(t));
      i++;
    } else if (t.startsWith('!')) {
      const text = annotationText(t);
      if (text && !notes.includes(text)) notes.push(text);
    } else return null; // texto desconocido: no se adivina
  }
  if (rtts.length === 0) return null;
  return { hop: Number(m[1]), rtts, ip: ips[0] ?? null, ips, note: notes.length ? notes.join('; ') : null, unreachable: notes.length > 0 };
}

export function createTracerouteReader(onHop = () => {}) {
  let buffer = '';
  const hops = [];
  const feed = (line) => {
    const h = parseHopLine(line);
    if (h && h.hop === hops.length + 1) {
      hops.push(h);
      onHop(h);
    }
  };
  return {
    push(chunk) {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        feed(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    },
    end() {
      if (buffer) feed(buffer);
      buffer = '';
      return hops;
    },
  };
}

/**
 * traceroute termina con código distinto de 0 si no puede empezar (p. ej. sin ruta IPv6),
 * con el motivo en stderr. Sin saltos interpretados, es un error de la herramienta.
 * @returns {VRaptorError | null}
 */
export function tracerouteFailure({ exitCode, stderr }, hopCount) {
  if (exitCode === 0 || hopCount > 0) return null;
  const text = stderr.trim();
  const message = /network is unreachable/i.test(text)
    ? 'El sistema no tiene una ruta hacia esa red (por ejemplo, el equipo no tiene conectividad IPv6).'
    : 'traceroute no pudo ejecutar la prueba.';
  return new VRaptorError(ErrorCode.PROCESS_FAILED, { message, detail: text.slice(0, 300) || `código ${exitCode}` });
}
