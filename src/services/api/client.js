/**
 * Cliente HTTPS de solo lectura para las APIs de los equipos (fase 15, bloque 15.8.1;
 * especificación §7.1, decisiones E-D1 y E-D2 de la §17).
 *
 * - Solo GET, y solo a las rutas que declara el adaptador (`api.routes`). Los parámetros de
 *   consulta, solo los que declara la ruta (`query`). No hay otro método: una prueba estática
 *   (tests/unit/api-client.test.js) lo verifica.
 * - Solo `https:` a una IP literal local (privada, enlace local, ULA o loopback), como SNMP.
 * - **Huella fijada (E-D1):** la verificación de la cadena de Node se reemplaza por la huella
 *   SHA-256 que aceptó el usuario. La conexión TLS se abre primero; la petición se arma y se envía
 *   solo si el certificado que presenta el equipo en esa misma conexión tiene exactamente la
 *   huella aceptada y está dentro de sus fechas de validez. Sin huella aceptada no se envía nada.
 * - `probeCertificate`: solo el saludo TLS, para mostrar la huella al usuario. No envía ninguna
 *   petición ni credencial.
 * - Límites: 10 s por petición, 5 MB por respuesta, una petición a la vez por cliente (un
 *   cliente = un equipo), pausa entre peticiones, cancelación. Sin redirecciones.
 * - Solo JSON. El cuerpo crudo no sale del cliente. Los errores llevan un motivo estable en
 *   `reason` y nunca el cuerpo, los encabezados ni la credencial.
 *
 * Corre solo en el proceso principal; el renderer no lo importa.
 */
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { classifyIp } from '../../core/net-address.js';

export const API_LIMITS = Object.freeze({
  timeoutMs: 10_000,
  maxBytes: 5 * 1024 * 1024,
  pauseMs: 20,
});

/** Motivos de error estables (`err.reason`). */
export const ApiReason = Object.freeze({
  INVALID: 'invalid',
  ROUTE: 'route-not-declared',
  NOT_PINNED: 'tls-not-pinned',
  PIN_MISMATCH: 'tls-pin-mismatch',
  EXPIRED: 'tls-expired',
  TLS: 'tls-error',
  CONNECTION: 'connection',
  TIMEOUT: 'timeout',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not-found',
  REDIRECT: 'redirect',
  HTTP_STATUS: 'http-status',
  TOO_LARGE: 'too-large',
  NOT_JSON: 'not-json',
  CANCELLED: 'cancelled',
  CLOSED: 'closed',
});

const MESSAGES = Object.freeze({
  [ApiReason.INVALID]: [ErrorCode.INVALID_ARG, 'Los parámetros de la consulta a la API no son válidos.'],
  [ApiReason.ROUTE]: [ErrorCode.FORBIDDEN, 'La consulta no está entre las que el adaptador declara como de solo lectura.'],
  [ApiReason.NOT_PINNED]: [ErrorCode.FORBIDDEN, 'No hay una huella aceptada para el certificado de este equipo: compárela con la del equipo y acéptela antes de consultarlo.'],
  [ApiReason.PIN_MISMATCH]: [ErrorCode.FORBIDDEN, 'El certificado del equipo no es el que se aceptó (cambió la huella). No se envió nada. Verifique en el equipo si el certificado se renovó y, si es así, acepte la huella nueva.'],
  [ApiReason.EXPIRED]: [ErrorCode.FORBIDDEN, 'El certificado del equipo está fuera de su período de validez. No se envió nada.'],
  [ApiReason.TLS]: [ErrorCode.TCP_UNREACHABLE, 'No se pudo establecer la conexión segura (TLS) con el equipo.'],
  [ApiReason.CONNECTION]: [ErrorCode.TCP_UNREACHABLE, 'No se pudo conectar con la API del equipo: no está accesible, no tiene la API habilitada en ese puerto o un firewall la bloquea.'],
  [ApiReason.TIMEOUT]: [ErrorCode.TIMEOUT, 'La API del equipo no respondió a tiempo.'],
  [ApiReason.UNAUTHORIZED]: [ErrorCode.PERMISSION, 'El equipo rechazó la credencial de la API.'],
  [ApiReason.FORBIDDEN]: [ErrorCode.PERMISSION, 'La credencial de la API no tiene permiso para esta consulta.'],
  [ApiReason.NOT_FOUND]: [ErrorCode.PROCESS_FAILED, 'Esta consulta no existe en el equipo (puede no estar soportada en su versión).'],
  [ApiReason.REDIRECT]: [ErrorCode.PROCESS_FAILED, 'La API del equipo respondió con una redirección, que no se sigue.'],
  [ApiReason.HTTP_STATUS]: [ErrorCode.PROCESS_FAILED, 'La API del equipo respondió con un error.'],
  [ApiReason.TOO_LARGE]: [ErrorCode.LIMIT, 'La respuesta de la API supera el tamaño máximo permitido.'],
  [ApiReason.NOT_JSON]: [ErrorCode.PROCESS_FAILED, 'La respuesta de la API no es JSON válido.'],
  [ApiReason.CANCELLED]: [ErrorCode.CANCELLED, 'La consulta a la API fue cancelada.'],
  [ApiReason.CLOSED]: [ErrorCode.CANCELLED, 'El cliente de la API ya está cerrado.'],
});

/** Error de la API sin datos sensibles: el motivo y, si corresponde, un detalle fijo (p. ej. el código HTTP). */
export function apiError(reason, detail) {
  const [code, message] = MESSAGES[reason] ?? MESSAGES[ApiReason.HTTP_STATUS];
  const err = new VRaptorError(code, { message, detail: detail ? `${reason}: ${detail}` : reason });
  err.reason = reason;
  return err;
}

const invalid = (detail) => apiError(ApiReason.INVALID, detail);

const PRINTABLE = /^[\x20-\x7e]+$/;
const QUERY_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Huella SHA-256 en minúsculas y sin separadores, como la guarda `tls_pins`. */
export const normalizeFingerprint = (text) => (typeof text === 'string' ? text.replace(/:/g, '').toLowerCase() : '');

function checkTarget(ip, port) {
  if (typeof ip !== 'string' || net.isIP(ip) === 0) throw invalid('target');
  if (!classifyIp(ip).local) throw invalid('target-not-private');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid('port');
}

/** Valida la autenticación. Esquema cerrado: `{ kind: 'token', token }` o `{ kind: 'basic', user, password }`. */
export function authHeader(auth) {
  const text = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && PRINTABLE.test(v);
  if (!auth || typeof auth !== 'object') throw invalid('auth');
  if (auth.kind === 'token' && Object.keys(auth).length === 2 && text(auth.token, 1, 512)) return `Bearer ${auth.token}`;
  if (auth.kind === 'basic' && Object.keys(auth).length === 3 && text(auth.user, 1, 64) && !auth.user.includes(':') && text(auth.password, 1, 256)) {
    return `Basic ${Buffer.from(`${auth.user}:${auth.password}`, 'utf8').toString('base64')}`;
  }
  throw invalid('auth');
}

/** Datos públicos de un certificado: huella, sujeto, emisor y fechas. */
function describe(cert) {
  return {
    sha256: normalizeFingerprint(cert.fingerprint256),
    subject: cert.subject.replace(/\n/g, ', '),
    issuer: cert.issuer.replace(/\n/g, ', '),
    validFrom: new Date(cert.validFrom).toISOString(),
    validTo: new Date(cert.validTo).toISOString(),
    selfSigned: cert.subject === cert.issuer,
  };
}

/**
 * Abre una conexión TLS sin la verificación de la cadena de Node (E-D1) y entrega el certificado
 * del equipo. Quien llama decide si sigue o cierra; hasta entonces no se envió nada.
 */
function openTls({ ip, port, timeoutMs, signal, connect }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(apiError(ApiReason.CANCELLED));
    let settled = false;
    const socket = connect({ host: ip, port, rejectUnauthorized: false, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'] });
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(err);
    };
    const onAbort = () => fail(apiError(ApiReason.CANCELLED));
    const timer = setTimeout(() => fail(apiError(ApiReason.TIMEOUT, 'tls')), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('secureConnect', () => {
      if (settled) return;
      let cert = null;
      try {
        cert = socket.getPeerX509Certificate() ?? null;
      } catch {
        cert = null;
      }
      if (!cert) return fail(apiError(ApiReason.TLS, 'sin certificado'));
      settled = true;
      cleanup();
      resolve({ socket, cert });
    });
    socket.once('error', (err) => {
      const code = typeof err?.code === 'string' ? err.code : '';
      const tlsFailure = /^ERR_SSL|^ERR_TLS|EPROTO/.test(code) || /SSL|TLS/i.test(String(err?.library ?? ''));
      fail(apiError(tlsFailure ? ApiReason.TLS : ApiReason.CONNECTION, code || undefined));
    });
  });
}

/**
 * Lee el certificado de un equipo para mostrar su huella al usuario. Solo el saludo TLS:
 * no envía ninguna petición ni credencial, y cierra la conexión.
 */
export async function probeCertificate({ ip, port = 443, timeoutMs = API_LIMITS.timeoutMs, signal, connect = tls.connect } = {}) {
  checkTarget(ip, port);
  const { socket, cert } = await openTls({ ip, port, timeoutMs, signal, connect });
  socket.destroy();
  return describe(cert);
}

/** Verifica la huella y las fechas del certificado presentado. Lanza si no corresponde. */
export function verifyPinned(cert, pin, now = new Date()) {
  if (!SHA256.test(pin ?? '')) throw apiError(ApiReason.NOT_PINNED);
  const d = describe(cert);
  if (d.sha256 !== pin) throw apiError(ApiReason.PIN_MISMATCH);
  const t = now.getTime();
  if (!(t >= Date.parse(d.validFrom) && t <= Date.parse(d.validTo))) throw apiError(ApiReason.EXPIRED);
  return d;
}

/** Valida las rutas del adaptador: solo GET, rutas fijas y nombres de parámetros. */
function routeTable(routes) {
  if (!Array.isArray(routes) || routes.length === 0) throw invalid('routes');
  const table = new Map();
  for (const r of routes) {
    if (!r || r.method !== 'GET' || typeof r.path !== 'string' || !r.path.startsWith('/') || /[\s?#]|\.\./.test(r.path)) throw invalid('routes');
    const query = r.query ?? [];
    if (!Array.isArray(query) || !query.every((q) => QUERY_NAME.test(q))) throw invalid('routes');
    table.set(r.path, new Set(query));
  }
  return table;
}

/**
 * Cliente de la API de un equipo.
 * @param {object} o
 * @param {string} o.ip                  IP literal local
 * @param {number} [o.port]              443 por omisión
 * @param {Array<{ method: 'GET', path: string, query?: string[] }>} o.routes  las del adaptador
 * @param {object} o.auth                `{ kind: 'token', token }` o `{ kind: 'basic', user, password }`
 * @param {string} o.pin                 huella SHA-256 aceptada (64 hex en minúsculas) o null
 * @param {() => Date} [o.now]           reloj (pruebas)
 */
export function createApiClient({ ip, port = 443, routes, auth, pin, now = () => new Date(), timeoutMs = API_LIMITS.timeoutMs, maxBytes = API_LIMITS.maxBytes, pauseMs = API_LIMITS.pauseMs, connect = tls.connect, request = https.request } = {}) {
  checkTarget(ip, port);
  const table = routeTable(routes);
  const authorization = authHeader(auth);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > API_LIMITS.timeoutMs) throw invalid('timeoutMs');
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > API_LIMITS.maxBytes) throw invalid('maxBytes');
  if (!Number.isInteger(pauseMs) || pauseMs < 0 || pauseMs > 1000) throw invalid('pauseMs');

  let closed = false;
  let queue = Promise.resolve();
  let lastEnd = 0;
  const stats = { requests: 0, bytes: 0 };

  function target(path, query) {
    if (typeof path !== 'string' || !table.has(path)) throw apiError(ApiReason.ROUTE);
    const allowed = table.get(path);
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) {
      if (!allowed.has(k) || typeof v !== 'string' || v.length === 0 || v.length > 64 || !PRINTABLE.test(v)) throw invalid('query');
      params.append(k, v);
    }
    const qs = params.toString();
    return qs ? `${path}?${qs}` : path;
  }

  async function once(path, query, signal) {
    const fullPath = target(path, query);
    if (!SHA256.test(pin ?? '')) throw apiError(ApiReason.NOT_PINNED);
    const wait = lastEnd + pauseMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (signal?.aborted) throw apiError(ApiReason.CANCELLED);
    const started = Date.now();
    const { socket, cert } = await openTls({ ip, port, timeoutMs, signal, connect });
    let certificate;
    try {
      certificate = verifyPinned(cert, pin, now());
    } catch (err) {
      socket.destroy();
      throw err;
    }
    // Recién aquí se arma la petición, sobre la conexión ya verificada.
    const remaining = Math.max(1, timeoutMs - (Date.now() - started));
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        req.destroy();
        socket.destroy();
        if (err) reject(err);
        else resolve(value);
      };
      const req = request({
        method: 'GET',
        host: ip,
        port,
        path: fullPath,
        headers: { Accept: 'application/json', Authorization: authorization, 'User-Agent': 'V-RAPTOR', Connection: 'close' },
        agent: false,
        // El socket ya pasó por verifyPinned: sin esto, https vuelve a exigir la cadena (E-D1).
        rejectUnauthorized: false,
        createConnection: () => socket,
      });
      const onAbort = () => finish(apiError(ApiReason.CANCELLED));
      const timer = setTimeout(() => finish(apiError(ApiReason.TIMEOUT, 'respuesta')), remaining);
      signal?.addEventListener('abort', onAbort, { once: true });
      req.on('error', (err) => finish(apiError(ApiReason.CONNECTION, typeof err?.code === 'string' ? err.code : undefined)));
      req.on('response', (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) return finish(apiError(ApiReason.REDIRECT, String(status)));
        if (status === 401) return finish(apiError(ApiReason.UNAUTHORIZED));
        if (status === 403) return finish(apiError(ApiReason.FORBIDDEN));
        if (status === 404) return finish(apiError(ApiReason.NOT_FOUND));
        if (status < 200 || status >= 300) return finish(apiError(ApiReason.HTTP_STATUS, String(status)));
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) return finish(apiError(ApiReason.TOO_LARGE));
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) return finish(apiError(ApiReason.TOO_LARGE));
          chunks.push(c);
        });
        res.on('error', () => finish(apiError(ApiReason.CONNECTION, 'respuesta')));
        res.on('end', () => {
          if (settled) return;
          stats.requests += 1;
          stats.bytes += size;
          let data;
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            return finish(apiError(ApiReason.NOT_JSON));
          }
          finish(null, { path, status, data, bytes: size, receivedAt: new Date().toISOString(), certificate: certificate.sha256 });
        });
      });
      req.end();
    });
  }

  return Object.freeze({
    /**
     * GET a una ruta declarada. Las peticiones de un cliente van de a una, con la pausa entre ellas.
     * @returns {Promise<{ path, status, data, bytes, receivedAt, certificate }>}
     */
    get(path, { query, signal } = {}) {
      if (closed) return Promise.reject(apiError(ApiReason.CLOSED));
      const run = queue.then(() => {
        if (closed) throw apiError(ApiReason.CLOSED);
        return once(path, query, signal);
      });
      queue = run.then(() => {}, () => {}).then(() => {
        lastEnd = Date.now();
      });
      return run;
    },
    stats: () => ({ ...stats }),
    close() {
      closed = true;
    },
  });
}
