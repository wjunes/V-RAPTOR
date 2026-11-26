import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeDnsError, formatRecords, interpretDns, runDnsQuery } from '../../src/services/diagnostics/dns.js';
import { interpretHttp, interpretTcp, parseTestUrl } from '../../src/services/diagnostics/tcp-http.js';
import { conclude, NCSI_EXPECTED, runGuided } from '../../src/services/diagnostics/guided.js';
import { validateRun } from '../../src/main/ipc/handlers/diagnostics.js';

const isInvalid = (fn) => assert.throws(fn, (e) => e.code === 'E_INVALID_ARG');

test('validación de parámetros por herramienta', () => {
  assert.deepEqual(validateRun({ tool: 'ping', params: { host: '192.168.0.1', count: 4, timeoutMs: 1000 } }), { tool: 'ping', params: { host: '192.168.0.1', count: 4, timeoutMs: 1000 } });
  assert.deepEqual(validateRun({ tool: 'guided', params: {} }).params, {});
  assert.equal(validateRun({ tool: 'dns', params: { name: 'ejemplo.com.', type: 'MX', server: '1.1.1.1' } }).params.type, 'MX');
  isInvalid(() => validateRun({ tool: 'ping', params: { host: '192.168.0.1', count: 101, timeoutMs: 1000 } }));
  isInvalid(() => validateRun({ tool: 'ping', params: { host: '1.1.1.1; calc', count: 1, timeoutMs: 1000 } }));
  isInvalid(() => validateRun({ tool: 'ping', params: { host: '-n', count: 1, timeoutMs: 1000 } }));
  isInvalid(() => validateRun({ tool: 'traceroute', params: { host: '8.8.8.8', maxHops: 31, timeoutMs: 1000 } }));
  isInvalid(() => validateRun({ tool: 'tcp', params: { host: 'x', port: '1-1000', attempts: 1, timeoutMs: 1000 } }));
  isInvalid(() => validateRun({ tool: 'dns', params: { name: 'ejemplo.com', type: 'ANY', server: null } }));
  isInvalid(() => validateRun({ tool: 'dns', params: { name: 'ejemplo.com', type: 'A', server: 'dns.google' } }));
  isInvalid(() => validateRun({ tool: 'http', params: { url: 'file:///C:/Windows/win.ini' } }));
  isInvalid(() => validateRun({ tool: 'nmap', params: {} }));
});

test('DNS: formato de registros y errores', () => {
  assert.deepEqual(formatRecords('MX', [{ priority: 20, exchange: 'b' }, { priority: 10, exchange: 'a' }]), ['10 a', '20 b']);
  assert.deepEqual(formatRecords('TXT', [['v=spf1 ', 'include:x'], ['otro']]), ['v=spf1 include:x', 'otro']);
  assert.match(describeDnsError('ENOTFOUND'), /NXDOMAIN/);
  assert.match(describeDnsError('EXYZ'), /EXYZ/);
});

test('DNS: resolución del sistema y consulta a un servidor concreto (inyectados)', async () => {
  const sys = await runDnsQuery({ name: 'nas.local', type: 'system', server: null }, { lookup: async () => [{ address: '192.168.0.5' }] });
  assert.equal(sys.outcome, 'resolved');
  assert.deepEqual(sys.records, ['192.168.0.5']);
  assert.equal(sys.method, 'getaddrinfo');

  let usedServers;
  class FakeResolver {
    setServers(s) {
      usedServers = s;
    }
    getServers() {
      return usedServers ?? ['192.168.0.1'];
    }
    async resolve(name, type) {
      if (name === 'nada.example') throw Object.assign(new Error(), { code: 'ENOTFOUND' });
      return type === 'MX' ? [{ priority: 10, exchange: 'mx.example' }] : ['1.2.3.4'];
    }
  }
  const mx = await runDnsQuery({ name: 'example.com', type: 'MX', server: '1.1.1.1' }, { Resolver: FakeResolver });
  assert.deepEqual(usedServers, ['1.1.1.1']);
  assert.deepEqual(mx.records, ['10 mx.example']);
  assert.equal(interpretDns(mx).status, 'ok');
  const nx = await runDnsQuery({ name: 'nada.example', type: 'A', server: null }, { Resolver: FakeResolver });
  assert.equal(nx.outcome, 'error');
  assert.equal(interpretDns(nx).status, 'fail');
  await assert.rejects(runDnsQuery({ name: 'x', type: 'system', server: '1.1.1.1' }), (e) => e.code === 'E_INVALID_ARG');
});

test('TCP: interpretación distingue cerrado, filtrado e inaccesible', () => {
  const t = (...o) => ({ attempts: o.map((outcome, i) => ({ attempt: i + 1, outcome })), connected: o.filter((x) => x === 'connected').length });
  const ctx = { host: '192.168.0.10', port: 22 };
  assert.equal(interpretTcp(t('connected', 'connected'), ctx).status, 'ok');
  assert.equal(interpretTcp(t('connected', 'timeout'), ctx).status, 'warn');
  assert.match(interpretTcp(t('refused'), ctx).notes[0], /rechazó/);
  assert.match(interpretTcp(t('timeout', 'timeout'), ctx).notes[0], /firewall/);
  assert.match(interpretTcp(t('unreachable'), ctx).notes[0], /ruta/);
});

test('HTTP: validación de URL e interpretación', () => {
  assert.equal(parseTestUrl('https://ejemplo.com/a').hostname, 'ejemplo.com');
  for (const bad of ['ftp://x', 'javascript:alert(1)', 'https://usuario:clave@x.com', 'no es url']) assert.throws(() => parseTestUrl(bad), (e) => e.code === 'E_INVALID_ARG', bad);
  const base = { outcome: 'response', statusText: 'OK', timings: { ttfbMs: 40 }, headers: { location: null }, tls: null };
  assert.equal(interpretHttp({ ...base, httpStatus: 200 }).status, 'ok');
  assert.equal(interpretHttp({ ...base, httpStatus: 404 }).status, 'warn');
  assert.equal(interpretHttp({ ...base, httpStatus: 503 }).status, 'fail');
  assert.match(interpretHttp({ ...base, httpStatus: 302, headers: { location: 'https://portal' } }).notes[1], /portal/);
  const badTls = interpretHttp({ ...base, httpStatus: 200, tls: { authorized: false, authorizationError: 'CERT_HAS_EXPIRED' } });
  assert.equal(badTls.status, 'warn');
  assert.match(badTls.notes.join(' '), /CERT_HAS_EXPIRED/);
  assert.match(interpretHttp({ outcome: 'error', error: { code: 'ECONNREFUSED' } }).notes[0], /rechazó/);
});

/* ---------- Diagnóstico guiado ---------- */

const SNAP = { primaryIndex: 1, adapters: [{ index: 1, name: 'Ethernet', ipv4: [{ address: '192.168.0.6', prefixLength: 24, state: 'preferred', apipa: false }], gateways: { ipv4: ['192.168.0.1'] } }] };
const PING_OK = async () => ({ summary: { sent: 4, received: 4, avgMs: 1.2 } });
const CONN_OK = async () => ({ dns: { name: 'www.msftconnecttest.com', outcome: 'resolved', timeMs: 12 }, tcp: [{ host: '1.1.1.1', port: 443, label: 'Cloudflare', outcome: 'connected', timeMs: 14 }] });
const WEB_OK = async () => ({ outcome: 'response', httpStatus: 200, bodyPreview: NCSI_EXPECTED, timings: { ttfbMs: 30 }, headers: {} });
const deps = (over = {}) => ({ getSnapshot: async () => SNAP, ping: PING_OK, checkConnectivity: CONN_OK, httpGet: WEB_OK, ...over });

test('guiado: todo correcto', async () => {
  const steps = [];
  const r = await runGuided(deps({ onStep: (s) => steps.push(s.id) }));
  assert.deepEqual(steps, ['adapter', 'gateway', 'dns', 'internet', 'web']);
  assert.equal(r.status, 'ok');
});

test('guiado: sin interfaz activa o con APIPA, se detiene en el adaptador', async () => {
  const none = await runGuided(deps({ getSnapshot: async () => ({ primaryIndex: null, adapters: [] }) }));
  assert.deepEqual(none.steps.map((s) => s.id), ['adapter']);
  assert.match(none.conclusion, /conexión local/);
  const apipa = await runGuided(deps({ getSnapshot: async () => ({ ...SNAP, adapters: [{ ...SNAP.adapters[0], ipv4: [{ address: '169.254.1.2', prefixLength: 16, apipa: true }] }] }) }));
  assert.match(apipa.steps[0].detail, /APIPA/);
  assert.equal(apipa.status, 'fail');
});

test('guiado: gateway que no responde al ping es advertencia, no falla', async () => {
  const r = await runGuided(deps({ ping: async () => ({ summary: { sent: 4, received: 0, avgMs: null } }) }));
  assert.equal(r.steps[1].status, 'warn');
  assert.equal(r.status, 'warn');
  assert.equal(r.steps.length, 5, 'continúa con las siguientes pruebas');
});

test('guiado: DNS caído con TCP funcionando → concluye DNS', async () => {
  const r = await runGuided(deps({ checkConnectivity: async () => ({ ...(await CONN_OK()), dns: { name: 'x', outcome: 'not-found', code: 'ENOTFOUND' } }) }));
  assert.equal(r.status, 'fail');
  assert.match(r.conclusion, /resolución de nombres/);
});

test('guiado: sin salida TCP → concluye sin salida a Internet', async () => {
  const r = await runGuided(deps({ checkConnectivity: async () => ({ dns: { name: 'x', outcome: 'resolved', timeMs: 1 }, tcp: [{ host: '1.1.1.1', port: 443, outcome: 'timeout' }] }) }));
  assert.match(r.conclusion, /no hay salida a Internet/);
});

test('guiado: portal cautivo (redirección o contenido distinto)', async () => {
  const redirect = await runGuided(deps({ httpGet: async () => ({ outcome: 'response', httpStatus: 302, bodyPreview: '', headers: { location: 'http://portal.hotel/login' }, timings: {} }) }));
  assert.equal(redirect.status, 'warn');
  assert.match(redirect.steps.at(-1).detail, /portal cautivo/);
  const altered = await runGuided(deps({ httpGet: async () => ({ outcome: 'response', httpStatus: 200, bodyPreview: '<html>Login</html>', headers: {}, timings: {} }) }));
  assert.match(altered.conclusion, /interceptado/);
});

test('conclude: el primer nivel que falla define la conclusión', () => {
  const r = conclude([{ id: 'adapter', status: 'ok' }, { id: 'gateway', status: 'warn' }, { id: 'dns', status: 'fail' }, { id: 'internet', status: 'fail' }]);
  assert.equal(r.status, 'fail');
  assert.match(r.conclusion, /DNS/);
});
