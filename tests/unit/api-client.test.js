/**
 * Cliente HTTPS de solo lectura (fase 15, bloque 15.8.1): validación y verificación estática de
 * que la app no escribe por HTTP en los equipos. Las pruebas contra un servidor están en
 * tests/integration/api-client.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { authHeader, createApiClient, normalizeFingerprint, verifyPinned } from '../../src/services/api/client.js';
import { fixtureFingerprint } from '../helpers/https-server.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');
const ROUTES = [{ method: 'GET', path: '/api/estado', query: ['vdom'] }];
const PIN = 'a'.repeat(64);
const ok = { ip: '192.168.1.1', routes: ROUTES, auth: { kind: 'token', token: 't' }, pin: PIN };

function collect(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'vendor') collect(full, out); } else if (/\.(c|m)?js$/.test(entry.name)) out.push(full);
  }
  return out;
}
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

test('solo lectura por construcción: la app no usa métodos HTTP de escritura', () => {
  const files = collect(path.join(ROOT, 'src'));
  // Los únicos módulos con red HTTP, TLS o WebSocket. Uno nuevo tiene que revisarse y sumarse aquí.
  const network = files.filter((f) => /from\s+['"](node:)?(https?|tls)['"]|from\s+['"]ws['"]/.test(readFileSync(f, 'utf8'))).map(rel).sort();
  assert.deepEqual(network, ['src/services/api/client.js', 'src/services/diagnostics/tcp-http.js', 'src/services/internet/ndt7/client.js']);

  for (const f of files) {
    const s = strip(readFileSync(f, 'utf8'));
    assert.equal(/method\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i.test(s), false, `${rel(f)}: método de escritura`);
  }
  // Cliente de la API y diagnóstico HTTP: solo GET, sin cuerpo.
  for (const f of ['src/services/api/client.js', 'src/services/diagnostics/tcp-http.js']) {
    const s = strip(readFileSync(path.join(ROOT, f), 'utf8'));
    const methods = [...s.matchAll(/method\s*:\s*([^,}\n]+)/g)].map((m) => m[1].trim());
    assert.ok(methods.length > 0 && methods.every((m) => m === "'GET'"), `${f}: ${methods.join(', ')}`);
    assert.equal(/\breq\.write\s*\(|\.end\s*\(\s*[^)\s]/.test(s.replace(/res\.end\([^)]*\)/g, '')), false, `${f}: no envía cuerpo`);
  }
  // E-D1: la verificación de la cadena de Node solo se reemplaza en el cliente de la API (con la
  // huella) y en el diagnóstico HTTP (sin credenciales; informa el certificado).
  const noValidation = files.filter((f) => /rejectUnauthorized\s*:\s*false/.test(strip(readFileSync(f, 'utf8')))).map(rel).sort();
  assert.deepEqual(noValidation, ['src/services/api/client.js', 'src/services/diagnostics/tcp-http.js']);
  const api = strip(readFileSync(path.join(ROOT, 'src/services/api/client.js'), 'utf8'));
  assert.match(api, /verifyPinned\(cert, pin, now\(\)\)[\s\S]*Recién aquí se arma la petición|verifyPinned\(cert, pin, now\(\)\);[\s\S]*request\(/, 'la petición se arma después de verificar la huella');

  // El renderer y el preload no importan el cliente.
  for (const f of files.filter((x) => x.includes(`${path.sep}renderer${path.sep}`) || x.includes(`${path.sep}preload${path.sep}`))) {
    assert.equal(/services\/api/.test(readFileSync(f, 'utf8')), false, rel(f));
  }
});

test('el objeto cliente solo expone lectura y no guarda el secreto a la vista', () => {
  const c = createApiClient(ok);
  assert.deepEqual(Object.keys(c).sort(), ['close', 'get', 'stats']);
  assert.equal(Object.isFrozen(c), true);
  assert.equal(JSON.stringify(c).includes('"t"'), false);
});

test('destinos: solo IP literal local; puerto válido', () => {
  for (const ip of ['8.8.8.8', 'equipo.local', '', '1.2.3', '2001:db8::1']) {
    assert.throws(() => createApiClient({ ...ok, ip }), (e) => e.reason === 'invalid', ip);
  }
  for (const port of [0, 70000, 1.5, '443']) assert.throws(() => createApiClient({ ...ok, port }), (e) => e.reason === 'invalid', String(port));
  for (const ip of ['10.0.0.1', '172.16.5.5', '192.168.0.254', '169.254.1.1', 'fd00::1', '127.0.0.1']) assert.doesNotThrow(() => createApiClient({ ...ok, ip }), ip);
});

test('rutas del adaptador: solo GET, fijas, sin consulta incrustada', () => {
  for (const routes of [[], null, [{ method: 'POST', path: '/x' }], [{ method: 'GET', path: 'x' }], [{ method: 'GET', path: '/a/../b' }], [{ method: 'GET', path: '/a?b=1' }], [{ method: 'GET', path: '/a', query: ['1x'] }]]) {
    assert.throws(() => createApiClient({ ...ok, routes }), (e) => e.reason === 'invalid', JSON.stringify(routes));
  }
});

test('ruta no declarada, parámetro no declarado o inválido: se rechaza sin conectar', async () => {
  let connected = 0;
  const c = createApiClient({ ...ok, connect: () => { connected += 1; throw new Error('no debería conectar'); } });
  await assert.rejects(c.get('/api/otra'), (e) => e.reason === 'route-not-declared');
  await assert.rejects(c.get('/api/estado', { query: { otro: 'x' } }), (e) => e.reason === 'invalid');
  await assert.rejects(c.get('/api/estado', { query: { vdom: 'á' } }), (e) => e.reason === 'invalid');
  await assert.rejects(c.get('/api/estado', { query: { vdom: 'x'.repeat(65) } }), (e) => e.reason === 'invalid');
  assert.equal(connected, 0);
});

test('sin huella aceptada no se conecta', async () => {
  let connected = 0;
  const c = createApiClient({ ...ok, pin: null, connect: () => { connected += 1; throw new Error('no debería conectar'); } });
  await assert.rejects(c.get('/api/estado'), (e) => e.reason === 'tls-not-pinned' && e.code === 'E_FORBIDDEN');
  assert.equal(connected, 0);
});

test('autenticación: esquema cerrado; el error no repite el secreto', () => {
  assert.equal(authHeader({ kind: 'token', token: 'abc' }), 'Bearer abc');
  assert.equal(authHeader({ kind: 'basic', user: 'u', password: 'p' }), `Basic ${Buffer.from('u:p').toString('base64')}`);
  for (const auth of [null, {}, { kind: 'token' }, { kind: 'token', token: '' }, { kind: 'token', token: 'a\nb' }, { kind: 'token', token: 'x', extra: 1 }, { kind: 'basic', user: 'a:b', password: 'p' }, { kind: 'basic', user: 'u' }, { kind: 'otro', token: 'x' }]) {
    assert.throws(() => authHeader(auth), (e) => e.reason === 'invalid' && !JSON.stringify({ m: e.message, d: e.detail }).includes('secreto-visible'), JSON.stringify(auth));
  }
  assert.throws(() => authHeader({ kind: 'token', token: 'secreto-visible\n' }), (e) => !`${e.message}${e.detail}`.includes('secreto-visible'));
});

test('huella: igual a la del certificado; fuera de fechas se rechaza (reloj inyectado)', () => {
  const cert = new X509Certificate(readFileSync(path.join(ROOT, 'tests/fixtures/tls/equipo-a.crt')));
  const pin = fixtureFingerprint('equipo-a');
  assert.equal(normalizeFingerprint(cert.fingerprint256), pin);
  const d = verifyPinned(cert, pin, new Date('2030-01-01T00:00:00Z'));
  assert.equal(d.sha256, pin);
  assert.equal(d.selfSigned, true);
  assert.match(d.subject, /CN=equipo-prueba-a/);
  assert.throws(() => verifyPinned(cert, fixtureFingerprint('equipo-b'), new Date('2030-01-01T00:00:00Z')), (e) => e.reason === 'tls-pin-mismatch');
  assert.throws(() => verifyPinned(cert, pin, new Date('2200-01-01T00:00:00Z')), (e) => e.reason === 'tls-expired', 'vencido');
  assert.throws(() => verifyPinned(cert, pin, new Date('2000-01-01T00:00:00Z')), (e) => e.reason === 'tls-expired', 'todavía no válido');
  assert.throws(() => verifyPinned(cert, 'AA:BB', new Date()), (e) => e.reason === 'tls-not-pinned');
});
