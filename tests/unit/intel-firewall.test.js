/**
 * Análisis de las políticas de firewall leídas por API (fase 15, bloque 15.10.1; decisiones F-D1 y
 * F-D2). Equipos armados a mano y lecturas normalizadas desde las muestras sintéticas de
 * tests/fixtures/api: no son datos de un equipo real.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { UNEVALUATED, analyzeFirewall, analyzeFirewalls, policyKey } from '../../src/services/intel/firewall.js';
import { SECURITY_RULES, analyzeCurrentSecurity, firewallFindings } from '../../src/services/topology/security.js';
import { BUILTIN_PROFILES } from '../../src/services/topology/planner.js';
import { correlate } from '../../src/services/intel/correlate.js';
import { FORTIOS_ROUTES, fortiosNormalize } from '../../src/services/intel/adapters/fortios-api.js';
import { JUNOS_ROUTES, junosNormalize } from '../../src/services/intel/adapters/junos-api.js';
import * as L from '../../src/renderer/js/lib/labels.js';

const FIX = path.resolve(import.meta.dirname, '../fixtures/api');
const load = (dir, files, routes) => Object.fromEntries(Object.entries(routes).map(([k, p]) => [p, JSON.parse(readFileSync(path.join(FIX, dir, `${files[k] ?? k}.json`), 'utf8'))]));
const AT = '2026-12-15T10:00:00.000Z';
const okStatus = (routes) => Object.fromEntries(Object.values(routes).map((p) => [p, { status: 'ok', bytes: 100 }]));
const apiReading = (ip, adapter, routes, version, normalized) => ({ ip, runId: 1, observedAt: AT, credential: 'lectura', data: { status: 'ok', port: 443, adapter: { id: adapter, name: adapter, version: 1 }, version, ...normalized, routeStatus: okStatus(routes) }, lastAttempt: { runId: 1, at: AT, status: 'ok', reason: null } });
const fortiNormalized = () => fortiosNormalize({ responses: load('fortios', { status: 'status', interfaceConfig: 'interface-config', interfaceState: 'interface-state' }, FORTIOS_ROUTES), query: { vdom: 'root' } });
const junosNormalized = () => junosNormalize({ responses: load('junos', {}, JUNOS_ROUTES) });

const SEGMENTS = [
  { id: 's:192.168.10.0/24', cidr: '192.168.10.0/24', name: 'Oficina', profileKey: 'users' },
  { id: 's:192.168.20.0/24', cidr: '192.168.20.0/24', name: 'Invitados', profileKey: 'guests' },
  { id: 's:192.168.30.0/24', cidr: '192.168.30.0/24', name: 'Servidores', profileKey: 'critical-servers' },
];
const PROFILES = BUILTIN_PROFILES;
const trustOf = (k) => PROFILES.find((p) => p.key === k)?.defaults.trust ?? null;

/** Firewall armado a mano: interfaces por nombre y sus direcciones. */
function fwDevice(policies, { zones = null } = {}) {
  return {
    ip: '192.168.10.1',
    deviceId: 7,
    name: 'fw-sintetico',
    readings: { api: { observedAt: AT, vdom: null } },
    interfaces: [
      { index: 1, name: 'lan' },
      { index: 2, name: 'inv' },
      { index: 3, name: 'srv' },
      { index: 4, name: 'wan' },
    ],
    addresses: [
      { ip: '192.168.10.1', prefix: 24, ifIndex: 1 },
      { ip: '192.168.20.1', prefix: 24, interface: 'inv' },
      { ip: '192.168.30.1', prefix: 24, ifIndex: 3 },
      { ip: '203.0.113.2', prefix: 30, ifIndex: 4 },
    ],
    firewall: {
      zones: zones ?? [
        { name: 'interna', interfaces: ['lan', 'srv'] },
        { name: 'invitados', interfaces: ['inv'] },
        { name: 'externa', interfaces: ['wan'] },
        { name: 'vacia', interfaces: [] },
      ],
      policies,
      sources: ['api:/zonas', 'api:/politicas'],
    },
  };
}
const pol = (order, o = {}) => ({ order, name: `p${order}`, id: order * 10, global: false, fromZones: ['invitados'], toZones: ['interna'], sources: ['all'], destinations: ['all'], services: ['ALL'], action: 'permit', vendorAction: 'accept', enabled: true, log: true, nat: false, ...o });
const one = (policies, o) => [{ ip: '192.168.10.1', deviceId: 7, name: 'fw-sintetico', observedAt: AT, vdom: null, analysis: analyzeFirewall(fwDevice(policies, o), { segments: SEGMENTS, trustOf }) }];
const rulesOf = (list) => list.map((f) => f.rule).sort();

test('zona → segmento por las direcciones leídas (F-D1), no por el nombre', () => {
  const a = analyzeFirewall(fwDevice([pol(1)]), { segments: SEGMENTS, trustOf });
  const z = Object.fromEntries(a.zones.map((x) => [x.name, x.segments.map((s) => [s.cidr, s.trust])]));
  assert.deepEqual(z, {
    interna: [['192.168.10.0/24', 'internal'], ['192.168.30.0/24', 'critical']],
    invitados: [['192.168.20.0/24', 'untrusted']],
    externa: [],
    vacia: [],
  });
  // Una dirección SNMP (por ifIndex) y una de API (por nombre) valen igual.
  assert.deepEqual(a.zones.find((x) => x.name === 'invitados').interfaces, [{ name: 'inv', addresses: [{ ip: '192.168.20.1', prefix: 24 }] }]);
  // El nombre «invitados» no decide: con la interfaz en la subred de la oficina, la zona es de la oficina.
  const renamed = analyzeFirewall({ ...fwDevice([]), addresses: [{ ip: '192.168.10.5', prefix: 24, interface: 'inv' }] }, { segments: SEGMENTS, trustOf });
  assert.deepEqual(renamed.zones.find((x) => x.name === 'invitados').segments.map((s) => s.trust), ['internal']);
  // Las direcciones que dio la API con el firewall cuentan aunque el bloque de direcciones salga de SNMP.
  const base = fwDevice([]);
  const viaApi = analyzeFirewall({ ...base, addresses: [{ ip: '10.9.9.9', prefix: 24, ifIndex: 2 }], firewall: { ...base.firewall, addresses: [{ ip: '192.168.20.1', prefix: 24, interface: 'inv' }] } }, { segments: SEGMENTS, trustOf });
  assert.deepEqual(viaApi.zones.find((x) => x.name === 'invitados').interfaces[0].addresses, [{ ip: '192.168.20.1', prefix: 24 }, { ip: '10.9.9.9', prefix: 24 }]);
  assert.deepEqual(viaApi.zones.find((x) => x.name === 'invitados').segments.map((s) => s.cidr), ['192.168.20.0/24']);
  // Sin firewall leído no hay análisis.
  assert.equal(analyzeFirewall({ firewall: null }), null);
  assert.equal(analyzeFirewall(null), null);
});

test('origen o destino como interfaz (FortiOS), «cualquier zona», nombre desconocido y global sin zonas', () => {
  const a = analyzeFirewall(
    fwDevice([
      pol(1, { fromZones: ['inv'], toZones: ['srv'] }),
      pol(2, { fromZones: ['any'], toZones: ['interna'] }),
      pol(3, { fromZones: ['otra'], toZones: ['interna'] }),
      pol(4, { global: true, fromZones: [], toZones: [], action: 'deny' }),
    ]),
    { segments: SEGMENTS, trustOf },
  );
  const [p1, p2, p3, p4] = a.policies;
  assert.deepEqual(p1.from.refs, [{ name: 'inv', kind: 'interface' }]);
  assert.deepEqual(p1.to.segments.map((s) => s.cidr), ['192.168.30.0/24']);
  assert.equal(p2.from.any, true);
  assert.deepEqual(p3.from.refs, [{ name: 'otra', kind: 'unknown' }]);
  assert.ok(p3.unevaluated.includes('zones'));
  assert.equal(p4.from.any && p4.to.any, true);
});

test('qué se evalúa (F-D2): literales, objetos, NAT, acción desconocida; el registro null no se afirma', () => {
  const a = analyzeFirewall(
    fwDevice([
      pol(1),
      pol(2, { sources: ['red-invitados'], services: ['HTTP', 'DNS'] }),
      pol(3, { nat: true, destinations: ['any'] }),
      pol(4, { action: null, vendorAction: 'ipsec' }),
      pol(5, { sources: ['ANY'], services: ['any'], log: null }),
    ]),
    { segments: SEGMENTS, trustOf },
  );
  const ev = a.policies.map((p) => [p.evaluation, p.unevaluated]);
  assert.deepEqual(ev, [
    ['evaluated', []],
    ['manual', ['sources', 'services']],
    ['manual', ['nat']],
    ['manual', ['action']],
    ['evaluated', []],
  ]);
  assert.equal(a.policies[4].log, null);
  assert.deepEqual(Object.keys(UNEVALUATED).sort(), ['action', 'destinations', 'nat', 'services', 'sources', 'zones']);
  assert.deepEqual([policyKey({ id: 0 }), policyKey({ id: null, name: 'x' }), policyKey({ order: 3 })], ['id:0', 'name:x', 'order:3']);
});

test('una denegación anterior con todo «cualquiera» deja sin efecto a la política que cubre', () => {
  const a = analyzeFirewall(
    fwDevice([
      pol(1, { action: 'deny', vendorAction: 'deny' }),
      pol(2),
      pol(3, { fromZones: ['interna'], toZones: ['invitados'] }),
      pol(4, { action: 'deny', sources: ['un-objeto'], fromZones: ['interna'], toZones: ['invitados'] }),
      pol(5, { fromZones: ['interna'], toZones: ['invitados'] }),
    ]),
    { segments: SEGMENTS, trustOf },
  );
  assert.deepEqual(a.policies.map((p) => p.shadowedBy?.order ?? null), [null, 1, null, null, null], 'una denegación con objetos no cubre nada');
  // Una global sin zonas, anterior, cubre todo; deshabilitada, nada.
  const g = analyzeFirewall(fwDevice([pol(1, { global: true, fromZones: [], toZones: [], action: 'deny' }), pol(2)]), { segments: SEGMENTS, trustOf });
  assert.equal(g.policies[1].shadowedBy.order, 1);
  const off = analyzeFirewall(fwDevice([pol(1, { action: 'deny', enabled: false }), pol(2)]), { segments: SEGMENTS, trustOf });
  assert.equal(off.policies[1].shadowedBy, null);
});

test('reglas: de invitados a interno (confirmada o probable), permite todo, sin registro', () => {
  assert.equal(SECURITY_RULES['fw-guest-to-internal'], 'Política de firewall que permite de invitados a redes internas');
  assert.ok(SECURITY_RULES['fw-any-any'] && SECURITY_RULES['fw-no-log']);

  // Invitados → interna con todo literal: confirmada, y no se repite como «permite todo».
  let f = firewallFindings(one([pol(1, { log: false })]));
  assert.deepEqual(rulesOf(f), ['fw-guest-to-internal', 'fw-no-log']);
  const g = f.find((x) => x.rule === 'fw-guest-to-internal');
  assert.deepEqual([g.severity, g.certainty, g.fingerprint, g.refs], ['high', 'confirmed', 'fw-guest-to-internal:192.168.10.1:id:10', { devices: [7] }]);
  assert.match(g.description, /Invitados \(192\.168\.20\.0\/24\), no confiable/);
  assert.match(g.description, /Servidores \(192\.168\.30\.0\/24\), crítico/);
  assert.ok(g.evidence.some((e) => /leída por API/.test(e)));

  // Con objetos: probable, y lo no evaluado va a las limitaciones.
  f = firewallFindings(one([pol(1, { destinations: ['servidores'], services: ['HTTPS'] })]));
  assert.deepEqual([f[0].rule, f[0].certainty], ['fw-guest-to-internal', 'probable']);
  assert.match(f[0].limitations, /objetos de dirección de destino, objetos de servicio/);

  // «Cualquier zona»: probable.
  f = firewallFindings(one([pol(1, { fromZones: ['any'], toZones: ['any'] })]));
  assert.deepEqual([f[0].rule, f[0].certainty], ['fw-guest-to-internal', 'probable']);

  // Permite todo de interna a interna; hacia la externa (sin segmento, salida) no se marca.
  f = firewallFindings(one([pol(1, { fromZones: ['interna'], toZones: ['interna'] }), pol(2, { fromZones: ['interna'], toZones: ['externa'] })]));
  assert.deepEqual(f.map((x) => [x.rule, x.severity, x.certainty]), [['fw-any-any', 'medium', 'confirmed']]);

  // Deshabilitada, que deniega o sin efecto: nada. Registro null: no se afirma.
  f = firewallFindings(one([pol(1, { enabled: false, log: false }), pol(2, { action: 'deny', log: false }), pol(3, { action: 'deny' }), pol(4, { log: false }), pol(5, { fromZones: ['interna'], toZones: ['externa'], log: null })]));
  assert.deepEqual(f, []);
});

test('un perfil propio no confiable cuenta como invitados; sin perfil, ya no es de invitados (queda «permite todo»)', () => {
  const profiles = [...PROFILES, { key: 'visitas', defaults: { trust: 'untrusted' } }];
  const segments = SEGMENTS.map((s) => (s.cidr === '192.168.20.0/24' ? { ...s, profileKey: 'visitas' } : s));
  const intel = { devices: [fwDevice([pol(1)])] };
  assert.deepEqual(rulesOf(firewallFindings(analyzeFirewalls(intel, { segments, profiles }))), ['fw-guest-to-internal']);
  const noProfile = SEGMENTS.map((s) => ({ ...s, profileKey: s.cidr === '192.168.20.0/24' ? null : s.profileKey }));
  assert.deepEqual(rulesOf(firewallFindings(analyzeFirewalls(intel, { segments: noProfile, profiles }))), ['fw-any-any']);
});

test('muestras de FortiOS y Junos por la correlación: sin hallazgos tal cual; con una política agregada, sí', () => {
  const forti = fortiNormalized();
  const sec = (normalized, adapter, routes, version) => {
    const intel = correlate({ readings: [], apiReadings: [apiReading('192.168.10.1', adapter, routes, version, normalized)] });
    const segmentation = { issues: [], groups: [], segments: SEGMENTS };
    return { intel, findings: analyzeCurrentSecurity({ devices: [], segmentation, intel, profiles: PROFILES }).filter((f) => f.rule.startsWith('fw-')) };
  };
  // FortiGate: la de invitados a la LAN deniega; la vieja está deshabilitada; la del túnel no tiene acción conocida.
  let r = sec(forti, 'fortinet', FORTIOS_ROUTES, '7.4.3');
  const a = analyzeFirewalls(r.intel, { segments: SEGMENTS, profiles: PROFILES })[0];
  assert.deepEqual(a.analysis.zones.map((z) => [z.name, z.segments.map((s) => s.cidr)]), [['lan', ['192.168.10.0/24']], ['zona-invitados', ['192.168.20.0/24']]]);
  assert.deepEqual(a.analysis.policies.map((p) => [p.name, p.evaluation]), [['lan-a-internet', 'manual'], ['invitados-a-internet', 'manual'], ['invitados-a-lan', 'evaluated'], ['prueba-vieja', 'evaluated'], ['tunel', 'manual']]);
  assert.deepEqual(a.analysis.policies[0].to.refs, [{ name: 'wan1', kind: 'interface' }]);
  assert.deepEqual(r.findings, []);

  // Una política que acepta de invitados a la LAN después de la que deniega: sin efecto. Antes: hallazgo.
  const extra = { order: 0, name: 'invitados-a-lan-permitido', id: 99, global: false, fromZones: ['zona-invitados'], toZones: ['lan'], sources: ['all'], destinations: ['all'], services: ['ALL'], action: 'permit', vendorAction: 'accept', enabled: true, log: false, logMode: 'disable', nat: false };
  r = sec({ ...forti, policies: [...forti.policies, { ...extra, order: 6 }] }, 'fortinet', FORTIOS_ROUTES, '7.4.3');
  assert.deepEqual(r.findings, []);
  r = sec({ ...forti, policies: [extra, ...forti.policies] }, 'fortinet', FORTIOS_ROUTES, '7.4.3');
  assert.deepEqual(rulesOf(r.findings), ['fw-guest-to-internal', 'fw-no-log']);
  assert.ok(r.findings.every((f) => f.fingerprint.endsWith('192.168.10.1:id:99')));
  assert.ok(r.findings[0].evidence.some((e) => e.includes('VDOM root')));

  // SRX: la global que deniega va al final y no cubre a las anteriores; tal cual, sin hallazgos.
  r = sec(junosNormalized(), 'juniper', JUNOS_ROUTES, '21.4R3-S5.4');
  const j = analyzeFirewalls(r.intel, { segments: SEGMENTS, profiles: PROFILES })[0].analysis;
  assert.deepEqual(j.zones.find((z) => z.name === 'invitados').segments.map((s) => s.cidr), ['192.168.20.0/24']);
  assert.deepEqual(j.policies.map((p) => p.shadowedBy), [null, null, null, null, null]);
  assert.deepEqual(r.findings, []);
});

test('etiquetas del renderer: las de lo no evaluado coinciden con las del servicio', () => {
  assert.deepEqual(L.FW_UNEVALUATED, UNEVALUATED);
  assert.ok(L.FW_ACTION.permit && L.FW_ACTION.deny && L.FW_EVALUATION.evaluated && L.FW_EVALUATION.manual);
});
