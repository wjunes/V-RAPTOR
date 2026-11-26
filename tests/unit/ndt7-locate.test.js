import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCATE_URL, locateServers, parseLocateResponse, siteOf } from '../../src/services/internet/ndt7/locate.js';

const tok = 'access_token=abc&client_name=v-raptor';
const result = (machine, host = `ndt-${machine}`, extra = {}) => ({
  machine,
  location: { city: 'Buenos Aires', country: 'AR' },
  urls: {
    'ws:///ndt/v7/download': `ws://${host}/ndt/v7/download?${tok}`,
    'wss:///ndt/v7/download': `wss://${host}/ndt/v7/download?${tok}`,
    'wss:///ndt/v7/upload': `wss://${host}/ndt/v7/upload?${tok}`,
    ...extra,
  },
});

test('siteOf reconoce máquinas M-Lab y devuelve null para autojoin', () => {
  assert.equal(siteOf('mlab3-eze01.mlab-oti.measurement-lab.org'), 'eze01');
  assert.equal(siteOf('ndt-mlab1-gru03.mlab-oti.measurement-lab.org'), 'gru03');
  assert.equal(siteOf('ndt-poa2716-c8840116.rnp.autojoin.measurement-lab.org'), null);
  assert.equal(siteOf(undefined), null);
});

test('parseLocateResponse usa solo URLs wss:// de measurement-lab.org', () => {
  const servers = parseLocateResponse({
    results: [
      result('mlab3-eze01.mlab-oti.measurement-lab.org'),
      result('mlab1-evil01.example.com', 'evil.example.com'),
      { machine: 'sin-urls' },
      result('mlab2-fln01.mlab-oti.measurement-lab.org', 'ndt-mlab2-fln01.mlab-oti.measurement-lab.org', { 'wss:///ndt/v7/upload': 'ws://ndt-mlab2-fln01.mlab-oti.measurement-lab.org/x' }),
    ],
  });
  assert.equal(servers.length, 1);
  assert.deepEqual(Object.keys(servers[0]).sort(), ['city', 'country', 'downloadUrl', 'machine', 'site', 'uploadUrl']);
  assert.equal(servers[0].site, 'eze01');
  assert.match(servers[0].downloadUrl, /^wss:\/\/ndt-mlab3-eze01\.mlab-oti\.measurement-lab\.org\/ndt\/v7\/download\?access_token=abc/);
  assert.deepEqual(parseLocateResponse(null), []);
  assert.deepEqual(parseLocateResponse({ results: 'x' }), []);
});

function fakeFetch(status, body, captured = {}) {
  return async (url, init) => {
    captured.url = String(url);
    captured.init = init;
    return { status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) };
  };
}

const identity = { clientName: 'v-raptor', clientVersion: '0.1.0', userAgent: 'v-raptor/0.1.0' };

test('locateServers identifica al cliente y permite pedir un sitio', async () => {
  const cap = {};
  const servers = await locateServers({ ...identity, site: 'eze01', fetchImpl: fakeFetch(200, { results: [result('mlab3-eze01.mlab-oti.measurement-lab.org')] }, cap) });
  assert.equal(servers.length, 1);
  const u = new URL(cap.url);
  assert.equal(`${u.origin}${u.pathname}`, LOCATE_URL);
  assert.equal(u.searchParams.get('client_name'), 'v-raptor');
  assert.equal(u.searchParams.get('client_version'), '0.1.0');
  assert.equal(u.searchParams.get('site'), 'eze01');
  assert.equal(cap.init.headers['User-Agent'], 'v-raptor/0.1.0');
});

test('locateServers: errores HTTP, JSON inválido, sin resultados, red y cancelación', async () => {
  const is = (code, re) => (e) => e.code === code && (!re || re.test(e.message));
  await assert.rejects(locateServers({ ...identity, fetchImpl: fakeFetch(429, {}) }), is('E_SERVER_UNREACHABLE', /limitó/));
  await assert.rejects(locateServers({ ...identity, fetchImpl: fakeFetch(500, {}) }), is('E_SERVER_UNREACHABLE'));
  await assert.rejects(locateServers({ ...identity, fetchImpl: fakeFetch(200, 'no json') }), is('E_SERVER_UNREACHABLE', /inválida/));
  await assert.rejects(locateServers({ ...identity, fetchImpl: fakeFetch(200, { results: [] }) }), is('E_SERVER_UNREACHABLE', /no ofreció/));
  await assert.rejects(
    locateServers({ ...identity, fetchImpl: async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })) }),
    (e) => e.code === 'E_SERVER_UNREACHABLE' && e.detail === 'ENOTFOUND',
  );
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(locateServers({ ...identity, signal: ac.signal, fetchImpl: async (_u, init) => Promise.reject(init.signal.reason) }), is('E_CANCELLED'));
});
