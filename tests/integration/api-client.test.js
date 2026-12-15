/**
 * Cliente HTTPS de solo lectura contra el servidor local de prueba (fase 15, bloque 15.8.1;
 * especificación §11). Nada sale del equipo: el servidor atiende en 127.0.0.1 con certificados de
 * prueba. Las respuestas son muestras sintéticas, no capturadas de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient, probeCertificate } from '../../src/services/api/client.js';
import { BASIC, derFingerprint, fixtureFingerprint, startHttpsServer, TOKEN } from '../helpers/https-server.js';

const ROUTES = ['/api/estado', '/api/version-anterior', '/api/prohibido', '/api/redireccion', '/api/error', '/api/texto', '/api/grande', '/api/grande-sin-largo', '/api/lenta', '/api/no-existe'].map((p) => ({ method: 'GET', path: p, ...(p === '/api/estado' ? { query: ['vdom'] } : {}) }));
const PIN_A = fixtureFingerprint('equipo-a');

async function withServer(fn, opts) {
  const srv = await startHttpsServer(opts);
  try {
    await fn(srv);
  } finally {
    await srv.close();
  }
}
const client = (srv, o = {}) => createApiClient({ ip: '127.0.0.1', port: srv.port, routes: ROUTES, auth: { kind: 'token', token: TOKEN }, pin: PIN_A, pauseMs: 0, ...o });

test('huella: el saludo TLS da la huella del certificado, sin enviar ninguna petición', () => withServer(async (srv) => {
  const cert = await probeCertificate({ ip: '127.0.0.1', port: srv.port });
  assert.equal(cert.sha256, PIN_A);
  assert.equal(cert.sha256, derFingerprint('equipo-a'), 'coincide con el SHA-256 del DER');
  assert.equal(cert.selfSigned, true);
  assert.match(cert.subject, /equipo-prueba-a/);
  assert.ok(Date.parse(cert.validTo) > Date.parse(cert.validFrom));
  assert.equal(srv.requests.length, 0, 'no llegó ninguna petición');
}));

test('con la huella aceptada: GET con token, parámetro declarado y JSON', () => withServer(async (srv) => {
  const r = await client(srv).get('/api/estado', { query: { vdom: 'root' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.version, '7.4.3');
  assert.equal(r.data.vdom, 'root');
  assert.equal(r.certificate, PIN_A);
  assert.ok(r.bytes > 0);
  assert.deepEqual(srv.requests, [{ method: 'GET', path: '/api/estado', query: '?vdom=root', authorization: true }]);
}));

test('con usuario y contraseña (Basic)', () => withServer(async (srv) => {
  const r = await client(srv, { auth: { kind: 'basic', ...BASIC } }).get('/api/version-anterior');
  assert.equal(r.data.version, '6.0.0', 'la respuesta llega tal cual; la versión la interpreta el adaptador (15.9)');
}));

test('huella cambiada: se corta antes de enviar la petición', () => withServer(async (srv) => {
  srv.useCertificate('equipo-b');
  await assert.rejects(client(srv).get('/api/estado'), (e) => e.reason === 'tls-pin-mismatch' && e.code === 'E_FORBIDDEN');
  assert.equal(srv.requests.length, 0, 'el servidor no recibió nada');
  const cert = await probeCertificate({ ip: '127.0.0.1', port: srv.port });
  assert.equal(cert.sha256, fixtureFingerprint('equipo-b'), 'la huella nueva se puede leer para aceptarla');
  const r = await client(srv, { pin: cert.sha256 }).get('/api/estado');
  assert.equal(r.status, 200);
}));

test('certificado fuera de fechas (reloj inyectado): no se envía nada', () => withServer(async (srv) => {
  await assert.rejects(client(srv, { now: () => new Date('2200-01-01T00:00:00Z') }).get('/api/estado'), (e) => e.reason === 'tls-expired');
  assert.equal(srv.requests.length, 0);
}));

test('401, 403, 404, 500, redirección y respuesta que no es JSON', () => withServer(async (srv) => {
  await assert.rejects(client(srv, { auth: { kind: 'token', token: 'otro' } }).get('/api/estado'), (e) => e.reason === 'unauthorized' && e.code === 'E_PERMISSION');
  const c = client(srv);
  await assert.rejects(c.get('/api/prohibido'), (e) => e.reason === 'forbidden' && e.code === 'E_PERMISSION');
  await assert.rejects(c.get('/api/no-existe'), (e) => e.reason === 'not-found');
  await assert.rejects(c.get('/api/error'), (e) => e.reason === 'http-status' && e.detail === 'http-status: 500');
  await assert.rejects(c.get('/api/redireccion'), (e) => e.reason === 'redirect');
  await assert.rejects(c.get('/api/texto'), (e) => e.reason === 'not-json');
  assert.equal(srv.requests.filter((r) => r.path === '/api/estado').length, 1, 'la redirección no se siguió');
  assert.ok(srv.requests.every((r) => r.method === 'GET'));
}));

test('los errores no repiten el token ni el cuerpo', () => withServer(async (srv) => {
  const c = client(srv, { auth: { kind: 'token', token: 'token-que-no-debe-aparecer' } });
  const err = await c.get('/api/estado').catch((e) => e);
  const text = JSON.stringify({ message: err.message, detail: err.detail, reason: err.reason });
  assert.equal(text.includes('token-que-no-debe-aparecer'), false);
  assert.equal(text.includes('sin autorización'), false, 'el cuerpo de la respuesta no se repite');
}));

test('respuesta demasiado grande, con y sin Content-Length', () => withServer(async (srv) => {
  const c = client(srv, { maxBytes: 1024 });
  await assert.rejects(c.get('/api/grande'), (e) => e.reason === 'too-large' && e.code === 'E_LIMIT');
  await assert.rejects(c.get('/api/grande-sin-largo'), (e) => e.reason === 'too-large');
}, { bigBytes: 4096 }));

test('tiempo agotado y cancelación', () => withServer(async (srv) => {
  const t0 = Date.now();
  await assert.rejects(client(srv, { timeoutMs: 400 }).get('/api/lenta'), (e) => e.reason === 'timeout' && e.code === 'E_TIMEOUT');
  assert.ok(Date.now() - t0 < 3000);
  const ac = new AbortController();
  const p = client(srv).get('/api/lenta', { signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(p, (e) => e.reason === 'cancelled' && e.code === 'E_CANCELLED');
}));

test('equipo sin API en ese puerto: error de conexión', async () => {
  const srv = await startHttpsServer();
  const port = srv.port;
  await srv.close();
  await assert.rejects(createApiClient({ ip: '127.0.0.1', port, routes: ROUTES, auth: { kind: 'token', token: TOKEN }, pin: PIN_A }).get('/api/estado'), (e) => e.reason === 'connection');
  await assert.rejects(probeCertificate({ ip: '127.0.0.1', port }), (e) => e.reason === 'connection');
});

test('de a una petición por equipo, con la pausa entre ellas; cerrado no consulta', () => withServer(async (srv) => {
  const c = client(srv, { pauseMs: 150 });
  const t0 = Date.now();
  const [a, b] = await Promise.all([c.get('/api/estado'), c.get('/api/version-anterior')]);
  assert.equal(a.data.version, '7.4.3');
  assert.equal(b.data.version, '6.0.0');
  assert.ok(Date.now() - t0 >= 150, 'la segunda esperó la pausa');
  assert.deepEqual(c.stats().requests, 2);
  c.close();
  await assert.rejects(c.get('/api/estado'), (e) => e.reason === 'closed');
}));
