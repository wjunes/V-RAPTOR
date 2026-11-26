/**
 * Ping con PING.EXE de Windows.
 *
 * La salida está traducida al idioma de Windows; el intérprete no depende de palabras:
 *   - Encabezado: primera línea no vacía.
 *   - Resultados: una línea por eco enviado, hasta la primera línea en blanco.
 *   - Respuesta: la línea contiene "<IP destino>:" y un tiempo "=Nms" o "<Nms".
 *     Windows en español recorta la unidad cuando el tiempo es menor a 1 ms: "tiempo<1m".
 *     El TTL ("TTL=N") es opcional (las respuestas IPv6 no lo traen).
 *   - Cualquier otra línea del bloque es un eco sin respuesta (timeout, "host inaccesible"
 *     informado por un router, error general). Si menciona otra IP, se registra como origen.
 * Se le pasa siempre una IP ya resuelta: la resolución de nombres la hace V-RAPTOR.
 */
import net from 'node:net';
import { latencyStats } from '../../core/stats.js';

export const LIMITS = Object.freeze({ count: [1, 100], timeoutMs: [200, 5000] });

export function buildPingArgs({ ip, count, timeoutMs }) {
  return ['-n', String(count), '-w', String(timeoutMs), net.isIPv6(ip) ? '-6' : '-4', ip];
}

const IP_IN_TEXT = /(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]+)/i;

/** Interpreta una línea del bloque de resultados. */
export function parsePingLine(line, ip) {
  const text = line.trim();
  const time = /[=<]\s*(\d+(?:[.,]\d+)?)\s*ms?\b/i.exec(text);
  if (time && text.toLowerCase().includes(`${ip.toLowerCase()}:`)) {
    const ttl = /TTL[=:]\s*(\d+)/i.exec(text);
    const lessThan = /<\s*\d/.test(time[0]);
    return { reply: true, timeMs: Number(time[1].replace(',', '.')), lessThan, ttl: ttl ? Number(ttl[1]) : null };
  }
  const from = IP_IN_TEXT.exec(text)?.[1] ?? null;
  return { reply: false, from: from && net.isIP(from) && from !== ip ? from : null };
}

/**
 * Lector incremental: recibe trozos de stdout y emite un resultado por eco.
 * @param {string} ip
 * @param {(r: object) => void} onProbe
 */
export function createPingReader(ip, onProbe = () => {}) {
  let buffer = '';
  let state = 'before-header'; // → 'results' → 'done'
  const probes = [];
  const feedLine = (raw) => {
    const line = raw.replace(/\r$/, '');
    if (state === 'before-header') {
      if (line.trim() !== '') state = 'results';
      return;
    }
    if (state === 'results') {
      if (line.trim() === '') {
        state = 'done';
        return;
      }
      const probe = { seq: probes.length + 1, ...parsePingLine(line, ip) };
      probes.push(probe);
      onProbe(probe);
    }
  };
  return {
    push(chunk) {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        feedLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    },
    end() {
      if (buffer) feedLine(buffer);
      buffer = '';
      return probes;
    },
  };
}

/** Resumen y estadísticas propias (no se leen las estadísticas traducidas de Windows). */
export function summarizePing(probes, sent) {
  const replies = probes.filter((p) => p.reply);
  const times = replies.map((p) => p.timeMs);
  const stats = latencyStats(times);
  return {
    sent,
    received: replies.length,
    lost: sent - replies.length,
    lossPercent: sent > 0 ? ((sent - replies.length) / sent) * 100 : null,
    minMs: stats?.minMs ?? null,
    avgMs: stats?.meanMs ?? null,
    maxMs: stats?.maxMs ?? null,
    medianMs: stats?.medianMs ?? null,
    jitterMs: stats?.jitterMs ?? null,
    subMillisecond: replies.some((p) => p.lessThan),
    unreachableFrom: [...new Set(probes.filter((p) => !p.reply && p.from).map((p) => p.from))],
  };
}

/** Interpretación sin afirmar más de lo observado. */
export function interpretPing(summary, { target }) {
  const notes = [];
  let status;
  if (summary.received === summary.sent) {
    status = 'ok';
    notes.push(`${target} respondió a todos los ecos ICMP.`);
  } else if (summary.received > 0) {
    status = 'warn';
    notes.push(`Se perdió el ${Math.round(summary.lossPercent)} % de los ecos: la conexión hacia ${target} es intermitente o está congestionada.`);
  } else {
    status = 'fail';
    notes.push(`${target} no respondió a ICMP. Esto no significa que esté fuera de servicio: muchos equipos y firewalls bloquean el ping.`);
    notes.push('Para comprobar si un servicio está disponible, use la prueba de conexión TCP a su puerto.');
  }
  if (summary.unreachableFrom.length) {
    notes.push(`El equipo ${summary.unreachableFrom.join(', ')} informó que el destino es inaccesible: no conoce una ruta hacia él.`);
  }
  if (summary.subMillisecond) notes.push('Windows informa los tiempos con resolución de 1 ms; "<1 ms" se cuenta como 1 ms.');
  return { status, notes };
}
