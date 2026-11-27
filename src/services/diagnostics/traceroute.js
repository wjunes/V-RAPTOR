/**
 * Traceroute con TRACERT.EXE de Windows (-d: sin resolución inversa, más rápido).
 *
 * Independiente del idioma: una línea de salto empieza con su número y tiene tres
 * mediciones ("N ms", "<1 ms" o "*") seguidas de la IP del salto o de un mensaje.
 * Variante sin mediciones: "N  <IP>  <mensaje>" (p. ej. "red de destino inaccesible").
 */
import net from 'node:net';

export const LIMITS = Object.freeze({ maxHops: [1, 30], timeoutMs: [200, 5000] });

export function buildTracerouteArgs({ ip, maxHops, timeoutMs }) {
  return ['-d', '-h', String(maxHops), '-w', String(timeoutMs), net.isIPv6(ip) ? '-6' : '-4', ip];
}

const PROBE = /(<?\s*\d+)\s*ms|\*/gi;

/** @returns {{ hop: number, rtts: Array<number|null>, ip: string|null, note: string|null } | null} */
export function parseHopLine(line) {
  const m = /^\s*(\d{1,2})\s+(.*\S)\s*$/.exec(line);
  if (!m) return null;
  const hop = Number(m[1]);
  const rest = m[2];
  const rtts = [];
  let lastIndex = 0;
  PROBE.lastIndex = 0;
  let p;
  while (rtts.length < 3 && (p = PROBE.exec(rest)) !== null) {
    // Las mediciones deben estar al principio, separadas solo por espacios.
    if (rest.slice(lastIndex, p.index).trim() !== '') break;
    rtts.push(p[0] === '*' ? null : Number(p[1].replace('<', '').trim()));
    lastIndex = PROBE.lastIndex;
  }
  if (rtts.length === 3) {
    const tail = rest.slice(lastIndex).trim();
    const ip = net.isIP(tail.split(/\s+/)[0]) ? tail.split(/\s+/)[0] : null;
    return { hop, rtts, ip, note: ip ? null : tail || null };
  }
  const first = rest.split(/\s+/)[0];
  if (net.isIP(first)) return { hop, rtts: [null, null, null], ip: first, note: rest.slice(first.length).trim() || null };
  return null;
}

export function createTracerouteReader(onHop = () => {}) {
  let buffer = '';
  const hops = [];
  const feed = (line) => {
    const h = parseHopLine(line.replace(/\r$/, ''));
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

/** IPs que respondieron en un salto (en Linux puede haber varias por salto). */
const ipsOf = (h) => h.ips ?? (h.ip ? [h.ip] : []);

/** Común a Windows y Linux. */
export function interpretTraceroute(hops, { ip, maxHops }) {
  const notes = [];
  const reachedAt = hops.findIndex((h) => ipsOf(h).includes(ip));
  const reached = reachedAt >= 0;
  const silent = hops.filter((h) => h.rtts.every((r) => r === null) && !h.ip).length;
  // Windows: salto con IP y mensaje, sin mediciones. Linux: anotación !H, !N...
  const reported = hops.find((h) => h.ip && h.note && (h.unreachable || h.rtts.every((r) => r === null)));
  let status;
  if (reached) {
    status = 'ok';
    notes.push(`Se llegó al destino en ${reachedAt + 1} saltos.`);
  } else if (reported) {
    status = 'fail';
    notes.push(`El salto ${reported.hop} (${reported.ip}) informó que no puede llegar al destino.`);
  } else {
    status = 'warn';
    notes.push(`No se llegó al destino en ${maxHops} saltos. El destino o los equipos intermedios pueden no responder a traceroute, sin que eso implique un corte.`);
  }
  if (silent > 0) notes.push(`${silent} salto(s) no respondieron (*). Es habitual: muchos routers no responden a estas sondas o las limitan.`);
  return { status, reached, notes };
}
