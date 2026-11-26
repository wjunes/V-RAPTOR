/**
 * Prueba de conexión TCP a un puerto y prueba HTTP(S) con tiempos por fase.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { latencyStats } from '../../core/stats.js';
import { tcpProbe } from '../connectivity.js';
import { describeDnsError } from './dns.js';

/** Resuelve un nombre (si hace falta) con el sistema. Devuelve la primera IP, preferentemente IPv4. */
export async function resolveTarget(host, lookup = dns.promises.lookup) {
  if (net.isIP(host)) return host;
  try {
    const all = await lookup(host, { all: true });
    return (all.find((a) => a.family === 4) ?? all[0]).address;
  } catch (err) {
    throw new VRaptorError(ErrorCode.DNS, { message: `No se pudo resolver «${host}»: ${describeDnsError(err.code)}`, detail: err.code });
  }
}

/* ---------- TCP ---------- */

export async function runTcpTest({ ip, port, attempts, timeoutMs }, { signal, onAttempt = () => {}, probe = tcpProbe } = {}) {
  const results = [];
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) throw new VRaptorError(ErrorCode.CANCELLED);
    const r = { attempt: i + 1, ...(await probe({ host: ip, port }, { timeoutMs })) };
    results.push(r);
    onAttempt(r);
    if (i < attempts - 1) await sleep(200, null, { signal }).catch(() => {});
  }
  const ok = results.filter((r) => r.outcome === 'connected');
  const stats = latencyStats(ok.map((r) => r.timeMs));
  return { attempts: results, connected: ok.length, minMs: stats?.minMs ?? null, medianMs: stats?.medianMs ?? null, maxMs: stats?.maxMs ?? null };
}

export function interpretTcp(r, { host, port }) {
  const counts = r.attempts.reduce((acc, a) => ({ ...acc, [a.outcome]: (acc[a.outcome] ?? 0) + 1 }), {});
  const target = `${host}:${port}`;
  if (r.connected === r.attempts.length) return { status: 'ok', notes: [`El puerto ${port} acepta conexiones en ${host}.`] };
  if (r.connected > 0) return { status: 'warn', notes: [`Solo ${r.connected} de ${r.attempts.length} conexiones a ${target} se establecieron: conexión intermitente.`] };
  if (counts.refused) return { status: 'fail', notes: [`${host} respondió, pero rechazó la conexión al puerto ${port}: el equipo está accesible y no hay un servicio escuchando en ese puerto (o un firewall lo rechaza activamente).`] };
  if (counts.unreachable) return { status: 'fail', notes: [`No hay ruta hacia ${host} (red o host inaccesible).`] };
  return { status: 'fail', notes: [`${target} no respondió: un firewall puede estar descartando la conexión, o el equipo no está accesible.`] };
}

/* ---------- HTTP(S) ---------- */

export const HTTP_TIMEOUT_MS = 10000;
const MAX_BODY = 64 * 1024;

/** Valida una URL para la prueba: solo http/https, sin credenciales. */
export function parseTestUrl(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La URL no es válida. Ejemplo: https://www.ejemplo.com/' });
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Solo se admiten URL http:// o https://.' });
  if (u.username || u.password) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La URL no puede incluir usuario ni contraseña.' });
  return u;
}

/**
 * GET con tiempos por fase. No sigue redirecciones (las informa). Lee como máximo 64 KiB del cuerpo.
 * Los certificados inválidos no interrumpen la prueba: se informan, porque es un diagnóstico.
 */
export function runHttpTest(urlText, { signal, timeoutMs = HTTP_TIMEOUT_MS, userAgent = 'v-raptor-diagnostico' } = {}) {
  const url = parseTestUrl(urlText);
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const at = () => Math.round((Number(process.hrtime.bigint() - t0) / 1e6) * 10) / 10;
    const timings = { dnsMs: null, connectMs: null, tlsMs: null, ttfbMs: null, totalMs: null };
    let tls = null;
    let remote = null;
    let done = false;
    const finish = (out) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      timings.totalMs = at();
      resolve({ url: url.href, timings, remote, tls, ...out });
    };
    const req = mod.request(url, {
      method: 'GET',
      headers: { 'User-Agent': userAgent, Accept: '*/*', Connection: 'close' },
      rejectUnauthorized: false,
      agent: false,
    });
    const onAbort = () => {
      req.destroy();
      finish({ outcome: 'cancelled', error: { code: 'E_CANCELLED', message: 'Prueba cancelada.' } });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      req.destroy();
      finish({ outcome: 'error', error: { code: 'TIMEOUT', message: `Sin respuesta completa en ${timeoutMs / 1000} s.` } });
    }, timeoutMs);

    req.on('socket', (socket) => {
      socket.once('lookup', () => (timings.dnsMs = at()));
      socket.once('connect', () => {
        timings.connectMs = at();
        remote = socket.remoteAddress ? `${socket.remoteAddress}:${socket.remotePort}` : null;
      });
      socket.once('secureConnect', () => {
        timings.tlsMs = at();
        const cert = socket.getPeerCertificate();
        tls = {
          protocol: socket.getProtocol?.() ?? null,
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
          subject: cert?.subject?.CN ?? null,
          issuer: cert?.issuer?.O ?? cert?.issuer?.CN ?? null,
          validTo: cert?.valid_to ?? null,
        };
      });
    });
    req.on('response', (res) => {
      timings.ttfbMs = at();
      let read = 0;
      let body = '';
      res.on('data', (c) => {
        if (read < MAX_BODY) body += c.toString('utf8', 0, Math.min(c.length, MAX_BODY - read));
        read += c.length;
        if (read >= MAX_BODY) res.destroy();
      });
      const end = () =>
        finish({
          outcome: 'response',
          httpStatus: res.statusCode,
          statusText: res.statusMessage ?? '',
          headers: { server: res.headers.server ?? null, contentType: res.headers['content-type'] ?? null, location: res.headers.location ?? null },
          bodyPreview: body.slice(0, 200),
          bytesRead: read,
          error: null,
        });
      res.on('end', end);
      res.on('close', end);
    });
    req.on('error', (err) => finish({ outcome: 'error', error: { code: err.code ?? null, message: err.code === 'ENOTFOUND' ? describeDnsError('ENOTFOUND') : err.message } }));
    req.end();
  });
}

export function interpretHttp(r) {
  const notes = [];
  if (r.outcome !== 'response') {
    const code = r.error?.code;
    if (code === 'ECONNREFUSED') notes.push('El servidor rechazó la conexión: no hay servicio web en ese puerto.');
    else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') notes.push('No se pudo resolver el nombre del servidor.');
    else if (code === 'TIMEOUT' || code === 'ETIMEDOUT') notes.push('El servidor no respondió a tiempo: puede haber un firewall o proxy descartando la conexión.');
    else if (code === 'ECONNRESET') notes.push('La conexión se cortó: un proxy, firewall o inspección TLS puede estar interfiriendo.');
    else notes.push(r.error?.message ?? 'Error desconocido.');
    return { status: 'fail', notes };
  }
  let status = r.httpStatus < 400 ? 'ok' : r.httpStatus < 500 ? 'warn' : 'fail';
  notes.push(`El servidor respondió ${r.httpStatus}${r.statusText ? ` ${r.statusText}` : ''} en ${r.timings.ttfbMs} ms (primer byte).`);
  if (r.httpStatus >= 300 && r.httpStatus < 400 && r.headers.location) notes.push(`Redirige a ${r.headers.location} (no se sigue la redirección).`);
  if (r.tls && !r.tls.authorized) {
    status = 'warn';
    notes.push(`El certificado TLS no es válido para este equipo (${r.tls.authorizationError}). Puede indicar un portal cautivo, inspección TLS o un certificado vencido.`);
  }
  return { status, notes };
}
