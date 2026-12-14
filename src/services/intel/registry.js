/**
 * Registro de adaptadores (fase 15, bloque 15.1; especificación §3.1).
 *
 * Verifica el contrato de cada adaptador al crearse y elige, para cada equipo, el adaptador
 * de mayor puntaje; el genérico siempre está y es el respaldo. Un adaptador que lanza un error
 * en match() se ignora para ese equipo: los demás siguen funcionando.
 */
import { SCALARS, TABLES } from '../snmp/mibs.js';
import { genericSnmp } from './adapters/generic-snmp.js';
import { juniper } from './adapters/juniper.js';
import { fortinet } from './adapters/fortinet.js';
import { cisco } from './adapters/cisco.js';
import { mikrotik } from './adapters/mikrotik.js';
import { checkAdapter, matchResult } from './contract.js';

/**
 * Adaptadores de fabricante incluidos en la app (15.5). Todos «sin probar con equipo real» (N-D8).
 * TP-Link, HPE/Aruba y Ubiquiti no tienen adaptador: se identifican por la tabla de empresas de
 * IANA y ENTITY-MIB, y se leen con el genérico.
 */
export const VENDOR_ADAPTERS = Object.freeze([juniper, fortinet, cisco, mikrotik]);

const STANDARD = Object.freeze({
  tableKeys: TABLES.map((t) => t.key),
  scalarOids: Object.values(SCALARS),
});

/**
 * @param {object[]} [adapters]  adaptadores de fabricante (sin el genérico)
 * @returns {{ generic: object, adapters: object[], get: (id: string) => object|null,
 *   select: (identity: object) => { adapter: object, score: number, reason: string, ignored: string[] } }}
 */
export function createRegistry(adapters = VENDOR_ADAPTERS) {
  const genericErrors = checkAdapter(genericSnmp, { generic: true });
  if (genericErrors.length) throw new Error(`Adaptador ${genericSnmp.id}: ${genericErrors.join('; ')}`);
  const list = [];
  const ids = new Set([genericSnmp.id]);
  for (const a of adapters) {
    const errors = checkAdapter(a, { reservedTableKeys: STANDARD.tableKeys, reservedScalarOids: STANDARD.scalarOids });
    if (ids.has(a?.id)) errors.push('id repetido');
    if (errors.length) throw new Error(`Adaptador ${a?.id ?? '?'}: ${errors.join('; ')}`);
    ids.add(a.id);
    list.push(a);
  }
  // Las claves de tabla tampoco pueden repetirse entre adaptadores (se guardan juntas).
  const keys = new Map();
  for (const a of list) for (const t of a.snmp.tables) {
    if (keys.has(t.key)) throw new Error(`Adaptador ${a.id}: la tabla ${t.key} ya la declara ${keys.get(t.key)}`);
    keys.set(t.key, a.id);
  }

  const all = [genericSnmp, ...list];
  return {
    generic: genericSnmp,
    adapters: all,
    get: (id) => all.find((a) => a.id === id) ?? null,
    select(identity) {
      let best = { adapter: genericSnmp, score: 0, reason: genericSnmp.match(identity).reason };
      const ignored = [];
      for (const a of list) {
        let m;
        try {
          m = matchResult(a.match(identity));
        } catch {
          ignored.push(a.id);
          continue;
        }
        // Empate: gana el primero registrado (orden estable).
        if (m && m.score > best.score) best = { adapter: a, score: m.score, reason: m.reason };
      }
      return { ...best, ignored };
    },
  };
}

/** Resumen serializable del adaptador usado, para la corrida y la observación. */
export const adapterLabel = (adapter, { score = 0, reason = '', fallback = null } = {}) => ({
  id: adapter.id,
  name: adapter.name,
  version: adapter.version,
  score,
  reason,
  ...(fallback ? { fallback } : {}),
});
