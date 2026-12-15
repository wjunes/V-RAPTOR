/**
 * Identificación de un equipo leído (fase 15, bloque 15.3; especificación §5.1).
 *
 * Función pura: a partir de la lectura de una observación SNMP devuelve fabricante, modelo,
 * firmware, sistema operativo y número de serie, cada uno con su fuente y su certeza. Fuentes, en
 * orden:
 * 1. `sysObjectID`: el número de empresa da el fabricante (tabla de enterprises.js). Confirmado.
 * 2. ENTITY-MIB: modelo, versiones de software y de firmware, número de serie y fabricante del
 *    chasis. Confirmado (lo informa el equipo en un objeto estructurado).
 * 3. El adaptador del fabricante (desde 15.5), en `identityHints`: lo que interpreta de `sysDescr`
 *    es siempre probable; lo que lee de un objeto de su MIB (`certainty: 'confirmed'` con una
 *    fuente `snmp:<MIB>`) es confirmado.
 * 4. API (desde 15.9.3.1, decisión A-D2): lo que da la lectura por API (`identityHints` con la fuente
 *    `api:<ruta>`) y el fabricante del adaptador que respondió. Confirmado, pero después de SNMP: si
 *    no coinciden, SNMP queda como el valor y la API en `others` (discrepancia de identificación).
 *
 * Si dos fuentes no coinciden, el valor de la primera queda como el del campo y la otra en
 * `others`: la discrepancia la registra la correlación (15.6). Nada se completa sin una fuente.
 */
import { vendorByEnterprise } from './enterprises.js';

export const IDENTITY_FIELDS = Object.freeze(['vendor', 'model', 'firmware', 'os', 'serial']);
const RANK = { confirmed: 0, probable: 1, possible: 2 };

/**
 * Chasis principal según ENTITY-MIB: las entradas de clase `chassis`, primero las que no están
 * dentro de otra (containedIn 0) y, entre ellas, la de menor índice. En una pila hay un chasis
 * por miembro: se informa cuántos hay.
 */
export function mainChassis(entities) {
  const list = (entities ?? []).filter((e) => e.class === 'chassis');
  if (list.length === 0) return { chassis: null, count: 0 };
  const top = list.filter((e) => e.containedIn === 0);
  const pick = (top.length ? top : list).reduce((a, b) => (b.index < a.index ? b : a));
  return { chassis: pick, count: list.length };
}

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);

/**
 * @param {object} reading `data` de una observación SNMP (o null si el equipo solo se leyó por API)
 * @param {{ apiHints?: object[], apiVendor?: { value: string, source: string }|null }} [o]  pistas de la
 *   lectura por API y el fabricante del adaptador de API que respondió (15.9.3.1)
 * @returns {{ vendor, model, firmware, os, serial, enterprise: number|null, enterpriseKnown: boolean,
 *   chassisCount: number }} cada campo `{ value, source, certainty, sources, others }` o null
 */
export function identify(reading, { apiHints = [], apiVendor = null } = {}) {
  const r = reading ?? {};
  const candidates = Object.fromEntries(IDENTITY_FIELDS.map((f) => [f, []]));
  const add = (field, value, source, certainty) => {
    const v = clean(value);
    if (v) candidates[field].push({ value: v, source, certainty });
  };

  const enterprise = Number.isInteger(r.system?.enterprise) ? r.system.enterprise : null;
  const known = vendorByEnterprise(enterprise);
  if (known) add('vendor', known.vendor, 'snmp:sysObjectID', 'confirmed');

  const { chassis, count } = mainChassis(r.entities);
  if (chassis) {
    add('vendor', chassis.mfgName, 'snmp:ENTITY-MIB', 'confirmed');
    add('model', chassis.model, 'snmp:ENTITY-MIB', 'confirmed');
    add('firmware', chassis.firmwareRev, 'snmp:ENTITY-MIB', 'confirmed');
    add('os', chassis.softwareRev, 'snmp:ENTITY-MIB', 'confirmed');
    add('serial', chassis.serial, 'snmp:ENTITY-MIB', 'confirmed');
  }

  // Lo que aporta el adaptador del fabricante (§5.1): lo interpretado de sysDescr es siempre
  // probable; un valor leído tal cual de un objeto de la MIB del fabricante (15.5, por ejemplo
  // `snmp:JUNIPER-MIB`) es confirmado, como ENTITY-MIB.
  for (const h of Array.isArray(r.identityHints) ? r.identityHints : []) {
    if (!h || !IDENTITY_FIELDS.includes(h.field)) continue;
    const source = typeof h.source === 'string' && h.source.trim() ? h.source.slice(0, 80) : 'snmp:sysDescr';
    const fromObject = h.certainty === 'confirmed' && /^snmp:[A-Za-z][A-Za-z0-9-]+$/.test(source) && source !== 'snmp:sysDescr';
    add(h.field, h.value, source, fromObject ? 'confirmed' : 'probable');
  }

  // La API (15.9.3.1): solo pistas con la fuente `api:<ruta>`; siempre después de SNMP.
  if (apiVendor) add('vendor', apiVendor.value, apiVendor.source, 'confirmed');
  for (const h of Array.isArray(apiHints) ? apiHints : []) {
    if (!h || !IDENTITY_FIELDS.includes(h.field) || typeof h.source !== 'string' || !/^api:\/[\x21-\x7e]{1,120}$/.test(h.source)) continue;
    add(h.field, h.value, h.source, 'confirmed');
  }

  const same = (field, a, b) => {
    if (field === 'vendor' && known && [a, b].includes(known.vendor)) return known.pattern.test(a === known.vendor ? b : a);
    return a.toLowerCase() === b.toLowerCase();
  };
  const out = {};
  for (const field of IDENTITY_FIELDS) {
    const list = [...candidates[field]].sort((a, b) => RANK[a.certainty] - RANK[b.certainty]);
    if (list.length === 0) {
      out[field] = null;
      continue;
    }
    const [first, ...rest] = list;
    const agree = rest.filter((c) => same(field, first.value, c.value));
    out[field] = {
      value: first.value,
      source: first.source,
      certainty: first.certainty,
      sources: [first.source, ...agree.map((c) => c.source)],
      others: rest.filter((c) => !agree.includes(c)),
    };
  }
  return { ...out, enterprise, enterpriseKnown: Boolean(known), chassisCount: count };
}
