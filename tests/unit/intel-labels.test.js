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
