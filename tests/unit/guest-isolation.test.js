/**
 * Aislamiento de invitados con sus cuatro capas (fase 15, bloque 15.10.2; decisiones F-D4 a F-D6).
 * Lecturas normalizadas desde las muestras sintéticas de tests/fixtures/api y verificaciones armadas a
 * mano: no son datos de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { GUEST_RESULTS, analyzeGuestIsolation } from '../../src/services/topology/guest-isolation.js';
import { analyzeFirewalls } from '../../src/services/intel/firewall.js';
import { correlate } from '../../src/services/intel/correlate.js';
import { BUILTIN_PROFILES } from '../../src/services/topology/planner.js';
import { FORTIOS_ROUTES, fortiosNormalize } from '../../src/services/intel/adapters/fortios-api.js';
import * as L from '../../src/renderer/js/lib/labels.js';

const FIX = path.resolve(import.meta.dirname, '../fixtures/api/fortios');
const FILES = { status: 'status', interfaceConfig: 'interface-config', interfaceState: 'interface-state' };
const AT = '2026-12-16T10:00:00.000Z';
const responses = () => Object.fromEntries(Object.entries(FORTIOS_ROUTES).map(([k, p]) => [p, JSON.parse(readFileSync(path.join(FIX, `${FILES[k] ?? k}.json`), 'utf8'))]));
const okStatus = Object.fromEntries(Object.values(FORTIOS_ROUTES).map((p) => [p, { status: 'ok', bytes: 100 }]));
const reading = (normalized) => ({ ip: '192.168.10.1', runId: 1, observedAt: AT, credential: 'lectura', data: { status: 'ok', port: 443, adapter: { id: 'fortinet', name: 'fortinet', version: 1 }, version: '7.4.3', ...normalized, routeStatus: okStatus }, lastAttempt: { runId: 1, at: AT, status: 'ok', reason: null } });
const extraPermit = { order: 0, name: 'invitados-a-lan-permitido', id: 99, global: false, fromZones: ['zona-invitados'], toZones: ['lan'], sources: ['all'], destinations: ['all'], services: ['ALL'], action: 'permit', vendorAction: 'accept', enabled: true, log: false, nat: false };

const SEGMENTS = [
  { id: 's:192.168.10.0/24', cidr: '192.168.10.0/24', name: 'Oficina', profileKey: 'users', vlan: null },
  { id: 's:192.168.20.0/24', cidr: '192.168.20.0/24', name: 'Invitados', profileKey: 'guests', vlan: null },
];
const PROFILES = BUILTIN_PROFILES;

function analyze({ normalized = fortiosNormalize({ responses: responses(), query: { vdom: 'root' } }), segments = SEGMENTS, runs = [], proposal = null, withFirewall = true } = {}) {
  const intel = withFirewall ? correlate({ readings: [], apiReadings: [reading(normalized)] }) : { devices: [] };
  return analyzeGuestIsolation({ segments, profiles: PROFILES, firewalls: analyzeFirewalls(intel, { segments, profiles: PROFILES }), intelDevices: intel.devices, isolationRuns: runs, proposal });
}
const run = ({ id = 1, at = '2026-12-16T11:00:00.000Z', results, dnsServers, trust = 'untrusted', subnets = ['192.168.20.50/24'] }) => ({
  id,
  startedAt: at,
  status: 'completed',
  authorizedBy: 'Responsable TI',
  details: { origin: { label: 'Wi-Fi de invitados', trust, subnets, gateways: ['192.168.20.1'], ...(dnsServers !== undefined ? { dnsServers } : {}) }, results },
});
const silentTo = (ip) => ({ ip, label: null, ping: { reply: false }, tcp: [{ port: 445, outcome: 'timeout' }] });
const openTo = (ip) => ({ ip, label: 'NAS', ping: { reply: true }, tcp: [{ port: 445, outcome: 'connected' }] });
const topics = (items) => items.map((x) => x.topic);

test('sin segmentos no confiables no hay análisis; los resultados y sus etiquetas coinciden', () => {
  const r = analyze({ segments: SEGMENTS.map((s) => ({ ...s, profileKey: 'users' })) });
  assert.deepEqual(r.segments, []);
  assert.ok(r.limitations.length >= 3);
  assert.deepEqual(Object.keys(L.GUEST_RESULT).sort(), [...GUEST_RESULTS].sort());
});

test('FortiGate de muestra, sin prueba: las cuatro capas y «configuración compatible, sin prueba»', () => {
  const [g] = analyze().segments;
  assert.equal(g.segment.cidr, '192.168.20.0/24');
  assert.equal(g.result.state, 'config-compatible');
  assert.ok(g.result.notes.some((n) => /nunca|no se afirma/i.test(n)));
  const o = g.layers.observed;
  assert.deepEqual(topics(o), ['vlan', 'zone', 'policy-deny', 'policy-other', 'dns', 'dhcp', 'client-isolation']);
  assert.match(o.find((x) => x.topic === 'zone').text, /zona-invitados/);
  assert.match(o.find((x) => x.topic === 'policy-deny').text, /invitados-a-lan.*deniega hacia Oficina/);
  assert.match(o.find((x) => x.topic === 'dns').text, /posible por el nombre de los servicios DNS/);
  // El SSID «Invitados» va en la VLAN 20, la de la interfaz «invitados» del firewall (en la subred).
  const ssid = o.find((x) => x.topic === 'client-isolation');
  assert.match(ssid.text, /«Invitados» \(invitados-wifi\).*VLAN 20: aislamiento entre clientes activado/);
  assert.equal(ssid.tone, 'ok');
  // Inferida: el firewall tiene interfaces en las dos subredes.
  assert.match(g.layers.inferred.find((x) => x.topic === 'route').text, /fgt-sintetico tiene interfaces en Invitados.*Oficina.*pasa por él/);
  assert.equal(g.layers.inferred.find((x) => x.topic === 'config').certainty, 'probable');
  // Recomendada: el perfil de invitados.
  assert.match(g.layers.recommended[0].text, /Perfil «Invitados»/);
  assert.deepEqual([g.layers.test.done, g.layers.test.dependencies], [false, []]);
});

test('una política que acepta de invitados a la oficina: «la configuración permite acceso interno, sin prueba»', () => {
  const n = fortiosNormalize({ responses: responses(), query: { vdom: 'root' } });
  const [g] = analyze({ normalized: { ...n, policies: [extraPermit, ...n.policies] } }).segments;
  assert.equal(g.result.state, 'config-allows');
  const p = g.layers.observed.find((x) => x.topic === 'policy-internal');
  assert.match(p.text, /invitados-a-lan-permitido.*acepta hacia Oficina/);
  assert.equal(g.layers.inferred.find((x) => x.topic === 'config').certainty, 'confirmed');
});

test('prueba activa: alcanzable → no aislado; sin respuesta → aislado para lo probado o no coinciden', () => {
  // Alcanza un equipo de la oficina; el DNS del invitado es interno (F-D6).
  let [g] = analyze({ runs: [run({ results: [openTo('192.168.10.5'), silentTo('192.168.10.9')], dnsServers: ['192.168.10.2'] })] }).segments;
  assert.equal(g.result.state, 'not-isolated');
  assert.ok(g.result.notes.some((n) => /no explica/.test(n)), 'la configuración leída no permite ese acceso');
  assert.deepEqual([g.layers.test.internalReached, g.layers.test.silent], [['192.168.10.5'], ['192.168.10.9']]);
  assert.deepEqual(g.layers.test.dns, { servers: ['192.168.10.2'], internal: ['192.168.10.2'], own: [] });
  assert.match(g.layers.test.dependencies[0].text, /usan un DNS interno: 192\.168\.10\.2/);

  // Nada alcanzable: aislado para lo probado; con una política que lo permite, no coinciden.
  [g] = analyze({ runs: [run({ results: [silentTo('192.168.10.5')], dnsServers: ['192.168.20.1'] })] }).segments;
  assert.equal(g.result.state, 'isolated');
  assert.match(g.layers.test.dependencies[0].text, /en su propio segmento/);
  const n = fortiosNormalize({ responses: responses(), query: { vdom: 'root' } });
  [g] = analyze({ normalized: { ...n, policies: [extraPermit, ...n.policies] }, runs: [run({ results: [silentTo('192.168.10.5')], dnsServers: [] })] }).segments;
  assert.equal(g.result.state, 'mismatch');
  assert.match(g.layers.test.dependencies[0].text, /no tenía servidores DNS/);
});

test('qué verificación cuenta: la última desde la subred con confianza «no confiable»; sin DNS registrado', () => {
  const runs = [
    run({ id: 1, at: '2026-12-16T09:00:00.000Z', results: [openTo('192.168.10.5')] }),
    run({ id: 2, at: '2026-12-16T12:00:00.000Z', results: [silentTo('192.168.10.5')] }),
    run({ id: 3, at: '2026-12-16T13:00:00.000Z', results: [openTo('192.168.10.5')], trust: 'internal' }),
    run({ id: 4, at: '2026-12-16T14:00:00.000Z', results: [openTo('192.168.10.5')], subnets: ['192.168.10.50/24'] }),
  ];
  const [g] = analyze({ runs }).segments;
  assert.equal(g.layers.test.runId, 2);
  assert.equal(g.result.state, 'isolated');
  assert.equal(g.layers.test.dns, null);
  assert.match(g.layers.test.dependencies[0].text, /no registrado/);
});

test('propuesta aceptada: sus reglas desde el segmento; sin firewall leído: sin datos', () => {
  const document = {
    schemaVersion: 1,
    segments: [
      { key: 'seg-inv', name: 'Invitados nuevo', profileKey: 'guests', vlanId: 80, ipv4: '192.168.20.0/24', ipv6: null, gateway: '192.168.20.1', description: null, clientIsolation: true, logAccess: false, deviceIds: [] },
      { key: 'seg-of', name: 'Oficina', profileKey: 'users', vlanId: 40, ipv4: '192.168.10.0/24', ipv6: null, gateway: '192.168.10.1', description: null, clientIsolation: false, logAccess: false, deviceIds: [] },
    ],
    rules: [{ key: 'rule-1', from: 'seg-inv', to: 'internet', services: ['http', 'https'], justification: 'navegar' }],
    notes: null,
  };
  const [g] = analyze({ proposal: { name: 'Plan 2027', version: 3, document } }).segments;
  assert.deepEqual(g.layers.recommended.map((x) => x.text), ['Propuesta «Plan 2027», versión 3 (aceptada): segmento «Invitados nuevo» con aislamiento entre clientes.', 'Permitir hacia Internet: HTTP, HTTPS.']);

  const [none] = analyze({ withFirewall: false }).segments;
  assert.equal(none.result.state, 'no-data');
  assert.match(none.layers.observed.find((x) => x.topic === 'zone').text, /No hay firewalls leídos/);
  assert.match(none.layers.inferred[0].text, /No se conoce un equipo leído/);
  assert.match(none.layers.observed.find((x) => x.topic === 'client-isolation').text, /no se leyó ningún SSID/);
});
