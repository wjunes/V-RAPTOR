/**
 * Servidor HTTPS local de prueba para el cliente de la API (fase 15, bloque 15.8.1).
 *
 * Atiende en 127.0.0.1, en un puerto libre, con los certificados de prueba de
 * tests/fixtures/tls (autofirmados, solo para pruebas). Nada sale del equipo.
 *
 * Registra cada petición que recibe (`requests`: método, ruta y si traía `Authorization`), para
 * comprobar que con una huella equivocada no llega ninguna. Las respuestas son datos de prueba,
 * no de un equipo real.
 */
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '../fixtures/tls');
const pair = (name) => ({ cert: readFileSync(path.join(DIR, `${name}.crt`)), key: readFileSync(path.join(DIR, `${name}.key`)) });

/** Huella SHA-256 (64 hex en minúsculas) de un certificado de prueba. */
export function fixtureFingerprint(name) {
  return new X509Certificate(readFileSync(path.join(DIR, `${name}.crt`))).fingerprint256.replace(/:/g, '').toLowerCase();
}

export const TOKEN = 'token-de-prueba-solo-lectura';
export const BASIC = Object.freeze({ user: 'lector', password: 'clave-de-prueba' });

/**
 * @param {object} [o]
 * @param {string} [o.certificate]  'equipo-a' (por omisión) o 'equipo-b'
 * @param {number} [o.bigBytes]     tamaño de /grande
 * @param {Record<string, object>} [o.routes]  rutas adicionales (desde 15.9.1): `{ ruta: cuerpo }`
 *   responde 200 con ese JSON; `{ ruta: { status, body } }` con `status` responde ese código. Se
 *   pueden cambiar después con `setRoute`.
 */
export async function startHttpsServer({ certificate = 'equipo-a', bigBytes = 4096, routes = {} } = {}) {
  const extra = new Map(Object.entries(routes));
  const requests = [];
  const authorized = (h) => h === `Bearer ${TOKEN}` || h === `Basic ${Buffer.from(`${BASIC.user}:${BASIC.password}`).toString('base64')}`;
  const json = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  };

  const server = https.createServer({ ...pair(certificate), minVersion: 'TLSv1.2' }, (req, res) => {
    const url = new URL(req.url, 'https://127.0.0.1');
    requests.push({ method: req.method, path: url.pathname, query: url.search, authorization: Boolean(req.headers.authorization) });
    req.resume();
    if (req.method !== 'GET') return json(res, 405, { error: 'solo GET' });
    if (!authorized(req.headers.authorization)) return json(res, 401, { error: 'sin autorización' });
    if (extra.has(url.pathname)) {
      const r = extra.get(url.pathname);
      return Number.isInteger(r?.status) ? json(res, r.status, r.body ?? { error: 'error de prueba' }) : json(res, 200, r);
    }
    switch (url.pathname) {
      case '/api/estado':
        return json(res, 200, { muestra: 'sintética, no capturada de un equipo real', version: '7.4.3', vdom: url.searchParams.get('vdom'), interfaces: [{ name: 'port1', status: 'up' }] });
      case '/api/version-anterior':
        return json(res, 200, { muestra: 'sintética, no capturada de un equipo real', version: '6.0.0' });
      case '/api/prohibido':
        return json(res, 403, { error: 'perfil sin permiso' });
      case '/api/redireccion':
        res.writeHead(302, { Location: '/api/estado' });
        return res.end();
      case '/api/error':
        return json(res, 500, { error: 'falla interna' });
      case '/api/texto':
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('esto no es JSON');
      case '/api/grande': {
        const text = JSON.stringify({ relleno: 'x'.repeat(bigBytes) });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
        return res.end(text);
      }
      case '/api/grande-sin-largo': {
        // Sin Content-Length (por partes): el cliente tiene que cortar al pasar el límite.
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"relleno":"');
        res.write('x'.repeat(bigBytes));
        return res.end('"}');
      }
      case '/api/lenta':
        return; // nunca responde: el cliente corta por tiempo
      default:
        return json(res, 404, { error: 'no existe' });
    }
  });
  const sockets = new Set();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    requests,
    /** Cambia o agrega una ruta adicional (`null` la quita). */
    setRoute(pathname, response) {
      if (response === null) extra.delete(pathname);
      else extra.set(pathname, response);
    },
    /** Cambia el certificado que presenta el servidor (cambio de huella). */
    useCertificate(name) {
      server.setSecureContext({ ...pair(name), minVersion: 'TLSv1.2' });
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Huella calculada a mano del DER, para contrastar con la de X509Certificate. */
export function derFingerprint(name) {
  const pem = readFileSync(path.join(DIR, `${name}.crt`), 'utf8');
  const der = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  return createHash('sha256').update(der).digest('hex');
}
