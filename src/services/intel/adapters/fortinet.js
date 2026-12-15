/**
 * Adaptador de Fortinet FortiGate por SNMP (fase 15, bloque 15.5).
 *
 * SIN PROBAR CON EQUIPO REAL (N-D8): validado solo con muestras sintéticas.
 *
 * Además de lo estándar, lee:
 * - de FORTINET-CORE-MIB, `fnSysSerial` (número de serie);
 * - de FORTINET-FORTIGATE-MIB (revisión 2025-04-04), `fgSysVersion` (versión de FortiOS),
 *   `fgVdNumber` (cantidad de dominios virtuales) y `fgHaSystemMode` (modo de alta disponibilidad).
 *
 * El modelo no se toma de `fgModel` (un OID por modelo, más de 200): sale de ENTITY-MIB, que el
 * núcleo lee para todos los equipos. Las políticas de firewall llegan por la API (desde 15.9).
 *
 * Desde 15.9.2 también tiene `api`: la API REST de FortiOS, de solo lectura (adapters/fortios-api.js).
 */
import { interpret } from '../../snmp/mibs.js';
import { hint, scalarNumber, scalarText, withHints } from './common.js';
import { fortiosApi } from './fortios-api.js';

const ENTERPRISE = 12356;
const HA_MODE = { 1: 'standalone', 2: 'activeActive', 3: 'activePassive' };

/** «v7.2.8,build1639,240313 (GA.M)» → «FortiOS v7.2.8». */
export function fortiOsVersion(text) {
  const v = typeof text === 'string' ? text.split(',')[0].trim() : '';
  return /^v?\d+(\.\d+)+$/.test(v) ? `FortiOS ${v.startsWith('v') ? v : `v${v}`}` : null;
}

export const fortinet = Object.freeze({
  id: 'fortinet',
  vendor: 'Fortinet',
  name: 'Fortinet FortiGate (SNMP)',
  version: 1,
  match(identity) {
    if (identity?.enterprise === ENTERPRISE) return { score: 80, reason: 'sysObjectID de Fortinet (empresa 12356 de IANA).' };
    return null;
  },
  snmp: Object.freeze({
    scalars: Object.freeze({
      fnSysSerial: '1.3.6.1.4.1.12356.100.1.1.1.0',
      fgSysVersion: '1.3.6.1.4.1.12356.101.4.1.1.0',
      fgVdNumber: '1.3.6.1.4.1.12356.101.3.1.1.0',
      fgHaSystemMode: '1.3.6.1.4.1.12356.101.13.1.1.0',
    }),
    tables: Object.freeze([]),
  }),
  normalize(raw) {
    const s = fortinet.snmp.scalars;
    const data = withHints(interpret(raw), [
      hint('serial', scalarText(raw, s.fnSysSerial), 'snmp:FORTINET-CORE-MIB', 'confirmed'),
      hint('os', fortiOsVersion(scalarText(raw, s.fgSysVersion)), 'snmp:FORTINET-FORTIGATE-MIB', 'confirmed'),
    ]);
    const ha = scalarNumber(raw, s.fgHaSystemMode);
    const vdoms = scalarNumber(raw, s.fgVdNumber);
    const details = { haMode: HA_MODE[ha] ?? null, vdoms: Number.isInteger(vdoms) && vdoms >= 0 ? vdoms : null };
    return { ...data, vendorDetails: details.haMode || details.vdoms !== null ? details : null };
  },
  api: fortiosApi,
});
