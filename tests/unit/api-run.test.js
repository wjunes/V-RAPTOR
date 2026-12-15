/**
 * Consulta por API (fase 15, bloque 15.9.1): destinos, orden de las rutas, errores por ruta, plan por
 * versión, normalización y cancelación, con un cliente falso. Sin red.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiReason, apiError } from '../../src/services/api/client.js';
import { collectApiDevice, runApi, validateApiTargets } from '../../src/services/api/run.js';

const R = (path, query) => ({ method: 'GET', path, ...(query ? { query } : {}) });
/** Adaptador de prueba: /v da la versión; con versión «vieja» solo se lee /a. */
function adapter(over = {}) {
  return {
    id: 'prueba',
    name: 'Prueba',
    version: 1,
    api: {
      defaultPort: 443,
      routes: [R('/v'), R('/a', ['vdom']), R('/b'), R('/c')],
      plan: (first) => ({ version: first?.version ?? null, paths: first?.version === 'vieja' ? ['/a'] : ['/a', '/b', '/c'] }),
      normalize: ({ responses, version }) => ({ system: { version }, got: Object.keys(responses), notes: responses['/c']?.raro ? [{ block: 'c', path: '/c', reason: 'unrecognized' }] : [] }),
      ...over,
    },
  };
}

/** Cliente falso: `answers[path]` es un cuerpo o un motivo de error del cliente. */
function fakeClient(answers) {
  const calls = [];
  return {
    calls,
    async get(path, { query, signal } = {}) {
      calls.push({ path, query });
      if (signal?.aborted) throw apiError(ApiReason.CANCELLED);
      const a = answers[path];
      if (typeof a === 'string') throw apiError(a, a === ApiReason.HTTP_STATUS ? '500' : undefined);
      if (typeof a === 'function') return a();
      return { path, status: 200, data: a ?? { secreto: 'cuerpo crudo' }, bytes: 10 };
    },
    stats: () => ({ requests: calls.length, bytes: calls.length * 10 }),
    close() {},
  };
}

test('destinos: IP privada con credencial, sin repetir, hasta 32; el bucle local solo si se permite', () => {
  assert.deepEqual(validateApiTargets([{ ip: '192.168.1.1', credentialId: 3 }]), { ok: true, targets: [{ ip: '192.168.1.1', credentialId: 3 }] });
  assert.match(validateApiTargets([{ ip: '8.8.8.8', credentialId: 1 }]).errors[0], /no es una dirección privada/);
  assert.match(validateApiTargets([{ ip: 'equipo.local', credentialId: 1 }]).errors[0], /no es una dirección IP/);
  assert.match(validateApiTargets([{ ip: '10.0.0.1' }]).errors[0], /Elija una credencial/);
  assert.match(validateApiTargets([{ ip: '10.0.0.1', credentialId: 1 }, { ip: '10.0.0.1', credentialId: 2 }]).errors[0], /repetida/);
  assert.equal(validateApiTargets([{ ip: '127.0.0.1', credentialId: 1 }]).ok, false);
  assert.equal(validateApiTargets([{ ip: '127.0.0.1', credentialId: 1 }], { allowLoopback: true }).ok, true);
  assert.match(validateApiTargets(Array.from({ length: 33 }, (_, i) => ({ ip: `10.0.0.${i + 1}`, credentialId: 1 }))).errors[0], /Como máximo 32/);
  assert.equal(validateApiTargets([]).ok, false);
});

test('lectura completa: la versión primero, las demás en orden, con los parámetros declarados', async () => {
  const client = fakeClient({ '/v': { version: '7.2' } });
  const r = await collectApiDevice({ adapter: adapter(), client, query: { vdom: 'root', otro: 'x' } });
  assert.equal(r.status, 'ok');
  assert.equal(r.reason, null);
  assert.equal(r.version, '7.2');
  assert.deepEqual(client.calls, [{ path: '/v', query: undefined }, { path: '/a', query: { vdom: 'root' } }, { path: '/b', query: undefined }, { path: '/c', query: undefined }]);
  assert.deepEqual(Object.values(r.routeStatus).map((x) => x.status), ['ok', 'ok', 'ok', 'ok']);
  assert.deepEqual(r.data.got, ['/v', '/a', '/b', '/c']);
  assert.ok(!JSON.stringify({ ...r, data: null }).includes('cuerpo crudo'), 'el resultado no lleva los cuerpos');
});

test('si falla la primera ruta, el equipo queda sin leer y no se pide nada más', async () => {
  const client = fakeClient({ '/v': ApiReason.UNAUTHORIZED });
  const r = await collectApiDevice({ adapter: adapter(), client });
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'unauthorized');
  assert.equal(client.calls.length, 1);
  assert.deepEqual(r.routeStatus['/b'], { status: 'not-read', reason: 'unauthorized' });
  assert.equal(r.data, null);
});

test('una ruta con error no frena a las demás (404 = no soportada, 403 = sin permiso, 500 con su código)', async () => {
  const client = fakeClient({ '/v': { version: '7.2' }, '/a': ApiReason.NOT_FOUND, '/b': ApiReason.FORBIDDEN, '/c': ApiReason.HTTP_STATUS });
  const r = await collectApiDevice({ adapter: adapter(), client });
  assert.equal(r.status, 'partial');
  assert.equal(r.reason, 'some-routes-failed');
  assert.deepEqual(r.routeStatus['/a'], { status: 'error', reason: 'not-found' });
  assert.deepEqual(r.routeStatus['/b'], { status: 'error', reason: 'forbidden' });
  assert.deepEqual(r.routeStatus['/c'], { status: 'error', reason: 'http-status', httpStatus: 500 });
  assert.equal(client.calls.length, 4);
  assert.deepEqual(r.data.got, ['/v'], 'normalize recibe solo lo que respondió');
});

test('credencial rechazada, TLS o sin conexión a mitad de camino: corta el equipo', async () => {
  for (const reason of [ApiReason.UNAUTHORIZED, ApiReason.PIN_MISMATCH, ApiReason.CONNECTION]) {
    const client = fakeClient({ '/v': { version: '7.2' }, '/a': reason });
    const r = await collectApiDevice({ adapter: adapter(), client });
    assert.equal(r.status, 'partial', reason);
    assert.equal(r.reason, reason);
    assert.equal(client.calls.length, 2, `${reason}: no se piden las demás`);
    assert.deepEqual([r.routeStatus['/b'], r.routeStatus['/c']], [{ status: 'not-read', reason }, { status: 'not-read', reason }]);
  }
  // Un tiempo agotado en una ruta no corta: puede ser solo esa ruta (una tabla grande).
  const client = fakeClient({ '/v': { version: '7.2' }, '/a': ApiReason.TIMEOUT });
  assert.equal((await collectApiDevice({ adapter: adapter(), client })).routeStatus['/c'].status, 'ok');
});

test('plan por versión: lo que no entra queda «No soportada en esta versión», sin consultarlo', async () => {
  const client = fakeClient({ '/v': { version: 'vieja' } });
  const r = await collectApiDevice({ adapter: adapter(), client });
  assert.equal(r.status, 'ok');
  assert.deepEqual(client.calls.map((c) => c.path), ['/v', '/a']);
  assert.deepEqual([r.routeStatus['/b'], r.routeStatus['/c']], [{ status: 'unsupported-version' }, { status: 'unsupported-version' }]);
  // Un plan que lanza o pide rutas no declaradas: se leen todas las declaradas o solo las válidas.
  const c2 = fakeClient({});
  await collectApiDevice({ adapter: adapter({ plan: () => { throw new Error('x'); } }), client: c2 });
  assert.deepEqual(c2.calls.map((c) => c.path), ['/v', '/a', '/b', '/c']);
  const c3 = fakeClient({});
  await collectApiDevice({ adapter: adapter({ plan: () => ({ paths: ['/c', '/otra', '/v'] }) }), client: c3 });
  assert.deepEqual(c3.calls.map((c) => c.path), ['/v', '/c']);
});

test('normalize: si falla, el equipo queda parcial y sin datos; una forma no reconocida marca la ruta', async () => {
  const r = await collectApiDevice({ adapter: adapter({ normalize: () => { throw new Error('x'); } }), client: fakeClient({}) });
  assert.deepEqual([r.status, r.reason, r.data], ['partial', 'normalize-failed', null]);
  const r2 = await collectApiDevice({ adapter: adapter({ normalize: () => ({ sinSystem: true }) }), client: fakeClient({}) });
  assert.deepEqual([r2.status, r2.reason], ['partial', 'normalize-failed']);
  const r3 = await collectApiDevice({ adapter: adapter(), client: fakeClient({ '/c': { raro: true } }) });
  assert.deepEqual([r3.status, r3.routeStatus['/c'].status], ['partial', 'unrecognized']);
});

test('runApi: un equipo a la vez; cancelación; un cliente que no se puede crear', async () => {
  const targets = ['10.0.0.1', '10.0.0.2', '10.0.0.3'].map((ip) => ({ ip, port: 443, adapter: adapter(), auth: { kind: 'token', token: 't' }, pin: 'a'.repeat(64) }));
  const ctrl = new AbortController();
  const seen = [];
  const out = await runApi({
    targets,
    signal: ctrl.signal,
    createClient: ({ ip }) => {
      seen.push(ip);
      if (ip === '10.0.0.1') throw apiError(ApiReason.INVALID, 'target');
      return fakeClient({ '/b': () => {
        ctrl.abort();
        throw apiError(ApiReason.CANCELLED);
      } });
    },
  });
  assert.equal(out.cancelled, true);
  assert.deepEqual(seen, ['10.0.0.1', '10.0.0.2'], 'el tercero no se empieza');
  assert.deepEqual(out.results.map((r) => [r.ip, r.status, r.reason]), [['10.0.0.1', 'failed', 'invalid'], ['10.0.0.2', 'cancelled', 'aborted'], ['10.0.0.3', 'cancelled', 'aborted']]);
  assert.deepEqual(out.results[0].error, { code: 'E_INVALID_ARG', message: 'Los parámetros de la consulta a la API no son válidos.', detail: 'invalid' });
  assert.deepEqual(out.results[1].adapter, { id: 'prueba', name: 'Prueba', version: 1, score: 0, reason: '' });
  assert.equal(out.results[1].requests, 3, 'las estadísticas del cliente hasta la cancelación');
});
