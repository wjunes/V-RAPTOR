/**
 * Seguridad con la correlación entre equipos (fase 15, bloque 15.6.3): los hallazgos de cada equipo
 * leído y las velocidades distintas en las dos puntas de un enlace, que dependen del estado de la
 * discrepancia. La correlación es una muestra sintética (no capturada de un equipo real), con la
 * forma que devuelve intel/correlate.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECURITY_RULES, analyzeCurrentSecurity, intelFindings } from '../../src/services/topology/security.js';
import { INTEL_RULES } from '../../src/services/intel/findings.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';

const FP = 'link-speed-mismatch:10.0.0.2:1|10.0.0.3:2';

function deviceFinding(ip, index) {
  return {
    rule: 'interface-half-duplex',
    fingerprint: `interface-half-duplex:${ip}:${index}`,
    title: `${ip}: ge${index} en dúplex medio a 100 Mb/s`,
    description: 'Muestra sintética.',
    evidence: ['Muestra sintética.'],
    severity: 'medium',
    certainty: 'confirmed',
    impact: '—',
    recommendation: '—',
    limitations: '—',
    refs: {},
  };
}

function intel({ status = 'open', note = null, evidenceClass = 'corroborated' } = {}) {
  return {
    devices: [
      { ip: '10.0.0.2', deviceId: 7, findings: [deviceFinding('10.0.0.2', 1)] },
      { ip: '10.0.0.9', deviceId: null, findings: [deviceFinding('10.0.0.9', 3)] },
    ],
    links: [
      {
        key: 'x',
        a: { deviceId: 7, ip: '10.0.0.2', name: 'sw1', port: 'ge1', read: true },
        b: { deviceId: null, ip: '10.0.0.3', name: 'sw2', port: 'ge2', read: true },
        evidenceClass,
        discrepancies: [FP, 'native-vlan-mismatch:10.0.0.2:1|10.0.0.3:2'],
      },
    ],
    discrepancies: [
      { fingerprint: FP, kind: 'link-speed-mismatch', devices: ['10.0.0.2', '10.0.0.3'], title: 'Las dos puntas del enlace tienen velocidades distintas', a: { source: 'snmp:10.0.0.2', value: '1000 Mb/s', detail: 'sw1, ge1: velocidad informada.' }, b: { source: 'snmp:10.0.0.3', value: '100 Mb/s', detail: 'sw2, ge2: velocidad informada.' }, observedAt: '2026-12-14T10:00:01.000Z', status, note, statusUpdatedAt: null },
      { fingerprint: 'native-vlan-mismatch:10.0.0.2:1|10.0.0.3:2', kind: 'native-vlan-mismatch', devices: ['10.0.0.2', '10.0.0.3'], title: 'VLAN nativa distinta', a: { source: 'snmp:10.0.0.2', value: 'VLAN 1', detail: '—' }, b: { source: 'snmp:10.0.0.3', value: 'VLAN 10', detail: '—' }, observedAt: '2026-12-14T10:00:01.000Z', status: 'open', note: null, statusUpdatedAt: null },
    ],
  };
}

test('reglas: las de 15.4 y la de velocidades distintas tienen nombre en Seguridad', () => {
  for (const [k, v] of Object.entries(INTEL_RULES)) assert.equal(SECURITY_RULES[k], v);
  assert.ok(SECURITY_RULES['link-speed-mismatch']);
});

test('hallazgos de cada equipo leído: tal cual, con la referencia al inventario si la hay', () => {
  const out = intelFindings(intel());
  const own = out.filter((f) => f.rule === 'interface-half-duplex');
  assert.deepEqual(own.map((f) => f.fingerprint), ['interface-half-duplex:10.0.0.2:1', 'interface-half-duplex:10.0.0.9:3']);
  assert.deepEqual(own[0].refs, { devices: [7] });
  assert.deepEqual(own[1].refs, {}, 'un equipo leído que no está en el inventario no lleva referencia');
});

test('velocidades distintas: sale de la discrepancia abierta o revisada, con las dos puntas', () => {
  const [f] = intelFindings(intel()).filter((x) => x.rule === 'link-speed-mismatch');
  assert.equal(f.fingerprint, FP);
  assert.match(f.title, /sw1, ge1 \(1000 Mb\/s\) y sw2, ge2 \(100 Mb\/s\)/);
  assert.equal(f.severity, 'medium');
  assert.equal(f.certainty, 'confirmed', 'enlace corroborado');
  assert.deepEqual(f.refs, { devices: [7] });
  assert.ok(f.evidence.some((e) => /SNMP de 10\.0\.0\.3/.test(e)));
  assert.equal(intelFindings(intel({ evidenceClass: 'confirmed' })).find((x) => x.rule === 'link-speed-mismatch').certainty, 'probable', 'una sola fuente: el enlace podría estar mal asociado');

  const reviewed = intelFindings(intel({ status: 'reviewed', note: 'se cambia el cable' })).find((x) => x.rule === 'link-speed-mismatch');
  assert.ok(reviewed.evidence.some((e) => /revisada: se cambia el cable/.test(e)));
  for (const status of ['expected', 'false-positive']) {
    assert.equal(intelFindings(intel({ status })).filter((x) => x.rule === 'link-speed-mismatch').length, 0, `${status}: no da hallazgo`);
  }
  assert.equal(intelFindings(intel()).filter((x) => x.rule.startsWith('native-vlan')).length, 0, 'las otras discrepancias se listan aparte, no son hallazgos');
});

test('análisis de la red actual: suma la correlación solo si la recibe', () => {
  const segmentation = analyzeSegmentation({ devices: [], runs: [] });
  const without = analyzeCurrentSecurity({ devices: [], segmentation });
  assert.equal(without.filter((f) => f.rule === 'link-speed-mismatch' || f.rule in INTEL_RULES).length, 0);
  const withIntel = analyzeCurrentSecurity({ devices: [], segmentation, intel: intel() });
  assert.deepEqual(withIntel.filter((f) => f.rule === 'link-speed-mismatch' || f.rule in INTEL_RULES).length, 3);
});
