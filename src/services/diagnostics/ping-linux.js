/**
 * Ping con ping de iputils (Linux), ejecutado con LC_ALL=C (fase 11, §3.3).
 *
 *   ping -n -O -c <n> -W <s> -4|-6 <ip>
 *
 * -O hace que ping escriba "no answer yet for icmp_seq=N" cuando un eco queda sin
 * respuesta: sin esa opción, los ecos perdidos no producen ninguna línea y la interfaz no
 * podría mostrarlos en vivo. -W va en segundos enteros: el timeout en ms se redondea hacia
 * arriba.
 *
 * Líneas que se interpretan (el resto se ignora):
 *   64 bytes from <ip>: icmp_seq=N ttl=N time=N ms [(DUP!)]
 *   no answer yet for icmp_seq=N
 *   From <ip> icmp_seq=N <mensaje>            (p. ej. Destination Host Unreachable)
 *
 * Cada eco se informa una sola vez en vivo, cuando se conoce su estado. Si después llega más
 * información del mismo eco (el aviso de inaccesible o una respuesta tardía), se corrige en
 * el resultado final. Los ecos sin ninguna línea (el último, si se pierde) se completan al
 * terminar. Las estadísticas se calculan aparte; no se lee el resumen de ping.
 *
 * Mismo formato de resultado que ping.js (Windows), para que el resumen, la interfaz y los
 * informes no cambien. En Linux "lessThan" siempre es false: los tiempos tienen decimales.
 */
import net from 'node:net';
import { ErrorCode, VRaptorError } from '../../core/errors.js';

export function buildPingArgs({ ip, count, timeoutMs }) {
  return ['-n', '-O', '-c', String(count), '-W', String(Math.ceil(timeoutMs / 1000)), net.isIPv6(ip) ? '-6' : '-4', ip];
}

const REPLY = /^\d+ bytes from (.+?): icmp_seq=(\d+)(?: ttl=(\d+))? time=(\d+(?:\.\d+)?) ms/;
const NO_ANSWER = /^no answer yet for icmp_seq=(\d+)/;
const FROM = /^From (\S+?):? icmp_seq=(\d+) (.+)$/;

/**
 * Interpreta una línea de ping.
 * @returns {{ seq: number, reply: true, timeMs: number, ttl: number|null } |
 *           { seq: number, reply: false, from: string|null, message: string|null } | null}
 */
export function parsePingLine(line, ip) {
  const text = line.trim();
  let m = REPLY.exec(text);
  if (m) {
    if (m[1].toLowerCase() !== ip.toLowerCase()) return null;
    return { seq: Number(m[2]), reply: true, timeMs: Number(m[4]), lessThan: false, ttl: m[3] ? Number(m[3]) : null };
  }
  m = NO_ANSWER.exec(text);
  if (m) return { seq: Number(m[1]), reply: false, from: null, message: null };
  m = FROM.exec(text);
  if (m && net.isIP(m[1])) return { seq: Number(m[2]), reply: false, from: m[1] === ip ? null : m[1], message: m[3].trim() };
  return null;
}

/**
 * Lector incremental: recibe trozos de stdout y emite un resultado por eco.
 * @param {string} ip
 * @param {number} count  ecos pedidos (para completar los que no dejaron ninguna línea)
 * @param {(r: object) => void} onProbe
 */
export function createPingReader(ip, count, onProbe = () => {}) {
  let buffer = '';
  const bySeq = new Map();
  const emitted = new Set();
  const emit = (seq) => {
    if (emitted.has(seq)) return;
    emitted.add(seq);
    onProbe(toProbe(bySeq.get(seq)));
  };
  const toProbe = (p) => (p.reply ? { seq: p.seq, reply: true, timeMs: p.timeMs, lessThan: false, ttl: p.ttl } : { seq: p.seq, reply: false, from: p.from });
  const feedLine = (raw) => {
    const p = parsePingLine(raw, ip);
    if (!p || p.seq < 1 || p.seq > count) return;
    const prev = bySeq.get(p.seq);
    if (prev?.reply) return; // duplicados (DUP!): cuenta la primera respuesta
    // Un aviso "From" agrega el origen a un eco ya marcado como perdido.
    bySeq.set(p.seq, !p.reply && prev && !p.from ? prev : p);
    emit(p.seq);
  };
  return {
    /** Ecos con alguna línea interpretada (antes de completar los faltantes). */
    parsedCount: () => bySeq.size,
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
      for (let seq = 1; seq <= count; seq++) {
        if (!bySeq.has(seq)) bySeq.set(seq, { seq, reply: false, from: null });
        emit(seq);
      }
      return [...bySeq.values()].sort((a, b) => a.seq - b.seq).map(toProbe);
    },
  };
}

const PING_ERRORS = [
  [/network is unreachable/i, 'El sistema no tiene una ruta hacia esa red (por ejemplo, el equipo no tiene conectividad IPv6).'],
  [/operation not permitted|permission denied/i, 'El sistema no permitió a ping enviar ecos ICMP (permisos). V-RAPTOR no solicita privilegios de administrador.'],
  [/cannot assign requested address/i, 'El sistema no tiene una dirección de origen para llegar a ese destino.'],
];

/**
 * ping termina con código 2 ante errores (sin ruta, sin permisos...), con el motivo en stderr.
 * Si no se interpretó ningún eco, es un error de la herramienta y no "sin respuesta".
 * @returns {VRaptorError | null}
 */
export function pingFailure({ exitCode, stderr }, probesWithData) {
  if (exitCode !== 2 || probesWithData > 0) return null;
  const text = stderr.trim();
  const known = PING_ERRORS.find(([re]) => re.test(text));
  return new VRaptorError(ErrorCode.PROCESS_FAILED, { message: known ? known[1] : 'ping no pudo ejecutar la prueba.', detail: text.slice(0, 300) || `código ${exitCode}` });
}
