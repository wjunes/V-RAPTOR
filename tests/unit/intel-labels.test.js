/**
 * El renderer no importa de los servicios: sus etiquetas de la información de red (fase 15, bloque 15.6.2)
 * están duplicadas en lib/labels.js. Esta prueba exige que cubran todos los valores del servicio.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../src/renderer/js/lib/labels.js';
import { CAPABILITIES, CAPABILITY_STATES } from '../../src/services/intel/capabilities.js';
import { INTERFACE_CLASSES } from '../../src/services/intel/interfaces.js';
import { PORT_MODES } from '../../src/services/intel/vlans.js';
import { IDENTITY_FIELDS } from '../../src/services/intel/identify.js';
import { EVIDENCE_CLASSES, LINK_TYPES, DISCREPANCY_KINDS, DISCREPANCY_STATUSES } from '../../src/services/intel/correlate.js';
import { createRegistry } from '../../src/services/intel/registry.js';
import { API_ADAPTERS } from '../../src/core/topology-model.js';

test('etiquetas del renderer: cubren los valores de la información de red', () => {
  const pairs = [
    ['CAPABILITY', CAPABILITIES],
    ['CAPABILITY_STATE', CAPABILITY_STATES],
    ['INTERFACE_CLASS', INTERFACE_CLASSES],
    ['PORT_MODE', PORT_MODES],
    ['IDENTITY_FIELD', IDENTITY_FIELDS],
    ['EVIDENCE_CLASS', EVIDENCE_CLASSES],
    ['LINK_TYPE', LINK_TYPES],
    ['DISCREPANCY_KIND', DISCREPANCY_KINDS],
    ['DISCREPANCY_STATUS', DISCREPANCY_STATUSES],
  ];
  for (const [name, values] of pairs) {
    const labels = L[name];
    assert.ok(labels, name);
    for (const v of values) {
      const text = Array.isArray(labels[v]) ? labels[v][0] : labels[v];
      assert.ok(text, `${name}.${v}`);
    }
  }
});

test('etiquetas de los reportes y tipos de cambio (fase 15, 15.6.4): cubren los valores del servicio', async () => {
  const { INTEL_LABEL, CHANGE_KIND_LABEL } = await import('../../src/reports/topology.js');
  const { COMPARISON_KINDS } = await import('../../src/core/topology-model.js');
  const pairs = [
    ['capability', CAPABILITIES],
    ['capabilityState', CAPABILITY_STATES],
    ['interfaceClass', INTERFACE_CLASSES],
    ['portMode', PORT_MODES],
    ['discrepancyKind', DISCREPANCY_KINDS],
    ['discrepancyStatus', DISCREPANCY_STATUSES],
  ];
  for (const [name, values] of pairs) for (const v of values) assert.ok(INTEL_LABEL[name][v], `INTEL_LABEL.${name}.${v}`);
  for (const k of COMPARISON_KINDS) {
    assert.ok(CHANGE_KIND_LABEL[k], `reportes: ${k}`);
    assert.equal(L.CHANGE_KIND[k], CHANGE_KIND_LABEL[k], `interfaz y reportes con el mismo texto: ${k}`);
  }
  // Los textos de la interfaz y de los reportes son los mismos.
  for (const [k, t] of Object.entries(INTEL_LABEL.capability)) assert.equal(L.CAPABILITY[k], t);
  for (const [k, t] of Object.entries(INTEL_LABEL.discrepancyKind)) assert.equal(L.DISCREPANCY_KIND[k], t);
});

test('puerto de la API por omisión: la copia del renderer coincide con cada adaptador (15.9.2)', () => {
  const reg = createRegistry();
  assert.deepEqual(Object.keys(L.API_DEFAULT_PORT).sort(), [...API_ADAPTERS].sort());
  for (const id of API_ADAPTERS) assert.equal(L.API_DEFAULT_PORT[id], reg.get(id).api.defaultPort, id);
});
