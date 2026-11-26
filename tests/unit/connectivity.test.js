import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { classifyTcpError, createConnectivityService, dnsProbe, interpretConnectivity, tcpProbe } from '../../src/services/connectivity.js';

const tcp = (...outcomes) => outcomes.map((outcome) => ({ outcome }));
const dnsR = (outcome) => ({ outcome });

test('interpretación: todas las combinaciones relevantes', () => {
  const cases = [
    [dnsR('resolved'), tcp('connected', 'timeout'), 'online'],
    [dnsR('not-found'), tcp('connected'), 'dns-failure'],
    [dnsR('timeout'), tcp('timeout', 'connected'), 'dns-failure'],
    [dnsR('resolved'), tcp('refused', 'timeout'), 'restricted'],
    [dnsR('resolved'), tcp('timeout', 'timeout'), 'restricted'],
    [dnsR('not-found'), tcp('refused', 'refused'), 'restricted'],
    [dnsR('error'), tcp('unreachable', 'unreachable'), 'offline'],
    [dnsR('resolved'), tcp('unreachable', 'unreachable'), 'offline'],
    [dnsR('timeout'), tcp('timeout', 'timeout'), 'offline'],
  ];
  for (const [d, t, expected] of cases) {
    const r = interpretConnectivity({ dns: d, tcp: t });
    assert.equal(r.status, expected, JSON.stringify({ d, t }));
    assert.ok(r.summary.length > 0);
  }
});

test('la interpretación nunca afirma que un destino está caído', () => {
  const r = interpretConnectivity({ dns: dnsR('resolved'), tcp: tcp('timeout', 'timeout') });
  assert.doesNotMatch(r.summary, /caíd|fuera de servicio/i);
});

test('classifyTcpError', () => {
  assert.equal(classifyTcpError('ECONNREFUSED'), 'refused');
  assert.equal(classifyTcpError('ETIMEDOUT'), 'timeout');
  assert.equal(classifyTcpError('ENETUNREACH'), 'unreachable');
  assert.equal(classifyTcpError('EHOSTUNREACH'), 'unreachable');
  assert.equal(classifyTcpError('EWHATEVER'), 'error');
});

test('tcpProbe: conexión establecida y rechazada contra puertos locales reales', async (t) => {
  const server = net.createServer((s) => s.destroy());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const ok = await tcpProbe({ host: '127.0.0.1', port });
  assert.equal(ok.outcome, 'connected');
  assert.ok(ok.timeMs >= 0 && ok.timeMs < 1000);

  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const closedPort = closed.address().port;
  await new Promise((r) => closed.close(r));
  const refused = await tcpProbe({ host: '127.0.0.1', port: closedPort });
  assert.equal(refused.outcome, 'refused');
  assert.equal(refused.timeMs, null);
});

test('tcpProbe: timeout cuando no hay respuesta', async () => {
  const fakeConnect = () => {
    const s = new net.Socket();
    s.destroy = () => {};
    return s;
  };
  const r = await tcpProbe({ host: '192.0.2.1', port: 443 }, { timeoutMs: 50, connect: fakeConnect });
  assert.equal(r.outcome, 'timeout');
});

test('dnsProbe: resuelto, no encontrado y timeout', async () => {
  const ok = await dnsProbe('x', { lookup: async () => [{ address: '1.2.3.4' }] });
  assert.equal(ok.outcome, 'resolved');
  assert.deepEqual(ok.addresses, ['1.2.3.4']);

  const nf = await dnsProbe('x', { lookup: async () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOTFOUND' })) });
  assert.equal(nf.outcome, 'not-found');

  const to = await dnsProbe('x', { timeoutMs: 30, lookup: () => new Promise(() => {}) });
  assert.equal(to.outcome, 'timeout');
});

test('dnsProbe real con localhost', async () => {
  const r = await dnsProbe('localhost');
  assert.equal(r.outcome, 'resolved');
});

test('servicio: combina sondas, informa destinos y comparte la ejecución en curso', async () => {
  let calls = 0;
  const svc = createConnectivityService({
    targets: { tcp: [{ host: '10.0.0.1', port: 443, label: 'A' }], dnsName: 'ejemplo.test' },
    now: () => new Date('2026-11-26T15:00:00Z'),
    probes: {
      dnsProbe: async () => ({ outcome: 'resolved', timeMs: 3, addresses: ['1.1.1.1'], code: null }),
      tcpProbe: async () => {
        calls++;
        return { outcome: 'connected', timeMs: 12.3, code: null };
      },
    },
  });
  const [a, b] = await Promise.all([svc.check(), svc.check()]);
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.equal(a.status, 'online');
  assert.equal(a.checkedAt, '2026-11-26T15:00:00.000Z');
  assert.deepEqual(a.tcp, [{ host: '10.0.0.1', port: 443, label: 'A', outcome: 'connected', timeMs: 12.3, code: null }]);
  assert.equal(a.dns.name, 'ejemplo.test');
  await svc.check();
  assert.equal(calls, 2, 'una nueva comprobación tras terminar la anterior');
});
