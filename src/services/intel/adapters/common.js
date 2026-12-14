/**
 * Auxiliares compartidos por los adaptadores de fabricante (fase 15, bloque 15.5). Funciones puras.
 */
import { snmpValues, octetsToText } from '../../snmp/mibs.js';

const { present, num } = snmpValues;

/** Valor de un escalar leído (por OID), o undefined si el equipo no lo tiene. */
export const scalarOf = (raw, oid) => (raw?.scalars ?? []).find((v) => v.oid === oid && present(v));

/** Texto legible de un escalar OCTET STRING; null si falta, está vacío o no es texto. */
export function scalarText(raw, oid) {
  const v = scalarOf(raw, oid);
  if (!v || v.type !== 'octets') return null;
  const t = octetsToText(v.value);
  return t && t.trim() ? t.trim() : null;
}

/** Entero de un escalar; null si falta. */
export const scalarNumber = (raw, oid) => num(scalarOf(raw, oid));

/** Pista de identificación para identify.js (§5.1). */
export const hint = (field, value, source, certainty = 'probable') => (value ? { field, value, source, certainty } : null);

/** Agrega las pistas a las que ya traiga la lectura, sin nulos. */
export const withHints = (data, hints) => ({ ...data, identityHints: [...(data.identityHints ?? []), ...hints.filter(Boolean)] });
