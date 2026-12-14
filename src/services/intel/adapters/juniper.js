/**
 * Adaptador de Juniper Networks por SNMP (fase 15, bloque 15.5). Junos: SRX, EX, QFX y MX.
 *
 * SIN PROBAR CON EQUIPO REAL (N-D8): validado solo con muestras sintéticas.
 *
 * Además de lo estándar, lee de JUNIPER-MIB (revisión 2024-02-06) la descripción, el número de
 * serie y la revisión del chasis (`jnxBox*`). La versión de Junos y el modelo salen de sysDescr, con
 * certeza probable. Las interfaces se clasifican por el nombre de Junos (`ge-0/0/0.0` es una unidad
 * lógica, `irb.10` la interfaz de una VLAN, `ae0` y `reth0` agregados, `st0` un túnel).
 */
import { interpret } from '../../snmp/mibs.js';
import { hint, scalarText, withHints } from './common.js';

const ENTERPRISE = 2636;
const BOX = '1.3.6.1.4.1.2636.3.1';
const SOURCE = 'snmp:JUNIPER-MIB';

/** Clase de una interfaz por su nombre de Junos; undefined si el nombre no lo dice. */
export function junosClass(name) {
  if (typeof name !== 'string') return undefined;
  const [base, unit] = name.split('.');
  if (/^(st\d+|gre|ipip|(gr|ip|lt)-\d+\/\d+\/\d+)$/.test(base)) return 'tunnel';
  if (base === 'irb' || base === 'vlan') return unit !== undefined ? 'vlan' : undefined;
  if (/^lo\d+$/.test(base)) return 'loopback';
  if (/^(ae|reth)\d+$/.test(base)) return unit !== undefined ? 'logical' : 'aggregate';
  if (/^(ge|xe|et|fe|mge|xle|fte)-\d+\/\d+\/\d+(:\d+)?$/.test(base)) return unit !== undefined ? 'logical' : 'physical';
  return undefined;
}

/** Modelo y versión de Junos en sysDescr («Juniper Networks, Inc. srx345 internet router, kernel JUNOS 21.4R3-S5.4, …»). */
export function parseJunosDescr(descr) {
  if (typeof descr !== 'string') return { model: null, os: null };
  const model = /Juniper Networks, Inc\.\s+([A-Za-z]+[0-9][\w-]*)/.exec(descr)?.[1] ?? null;
  const version = /\bJUNOS\s+(\d[\w.-]*)/i.exec(descr)?.[1] ?? null;
  return { model: model ? model.toUpperCase() : null, os: version ? `Junos ${version}` : null };
}

export const juniper = Object.freeze({
  id: 'juniper',
  vendor: 'Juniper Networks',
  name: 'Juniper Junos (SNMP)',
  version: 1,
  match(identity) {
    if (identity?.enterprise === ENTERPRISE) return { score: 80, reason: 'sysObjectID de Juniper Networks (empresa 2636 de IANA).' };
    if (/Juniper Networks/i.test(identity?.descr ?? '')) return { score: 40, reason: 'sysDescr menciona Juniper Networks.' };
    return null;
  },
  snmp: Object.freeze({
    scalars: Object.freeze({
      jnxBoxDescr: `${BOX}.2.0`,
      jnxBoxSerialNo: `${BOX}.3.0`,
      jnxBoxRevision: `${BOX}.4.0`,
    }),
    tables: Object.freeze([]),
  }),
  normalize(raw) {
    const base = interpret(raw);
    const fromDescr = parseJunosDescr(base.system?.descr);
    const boxDescr = scalarText(raw, juniper.snmp.scalars.jnxBoxDescr);
    const data = withHints(base, [
      hint('serial', scalarText(raw, juniper.snmp.scalars.jnxBoxSerialNo), SOURCE, 'confirmed'),
      // jnxBoxDescr es «nombre, modelo o descripción»: no siempre es el modelo exacto.
      hint('model', boxDescr, SOURCE, 'probable'),
      hint('model', fromDescr.model, 'snmp:sysDescr'),
      hint('os', fromDescr.os, 'snmp:sysDescr'),
    ]);
    const interfaces = (data.interfaces ?? []).map((i) => {
      const cls = junosClass(i.name ?? i.descr);
      return cls ? { ...i, classHint: cls } : i;
    });
    const revision = scalarText(raw, juniper.snmp.scalars.jnxBoxRevision);
    return { ...data, interfaces, vendorDetails: boxDescr || revision ? { boxDescr, boxRevision: revision } : null };
  },
});
