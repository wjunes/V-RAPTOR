/**
 * Analizador de VLAN (fase 15, bloque 15.4; especificación §6.2). Funciones puras.
 *
 * Cuatro clases que no se mezclan:
 * - **configurada:** figura en `dot1qVlanStaticTable` (o, desde 15.5, en la tabla del fabricante);
 * - **permitida en un troncal:** una interfaz troncal la lleva, con etiqueta o como su VLAN nativa;
 * - **activa:** figura en `dot1qVlanCurrentTable`;
 * - **con tráfico observado:** hay MAC aprendidas en esa VLAN en la tabla de reenvío de la lectura.
 *
 * Cada clase es `true`, `false` o `null`. `false` solo si la tabla de esa clase se leyó con datos;
 * si no se leyó o estaba vacía, `null` (no se sabe). Que una VLAN esté configurada no significa
 * que esté operativa.
 *
 * Modo del puerto: troncal si lleva alguna VLAN con etiqueta; acceso si lleva una sola VLAN y sin
 * etiqueta; desconocido si las fuentes no alcanzan. Las pertenencias salen de las VLAN activas si
 * esa tabla trae puertos; si no, de las configuradas.
 */

export const PORT_MODES = Object.freeze(['access', 'trunk', 'routed', 'unknown']);

const sorted = (set) => [...set].sort((a, b) => a - b);

/**
 * Pertenencia de cada puerto de bridge a las VLAN.
 * @param {{ vlans?: object[], vlanCurrent?: object[] }} reading
 * @returns {{ source: 'current'|'static'|null, ports: Map<number, { tagged: Set<number>, untagged: Set<number> }> }}
 */
export function portMembership({ vlans = [], vlanCurrent = [] } = {}) {
  const useCurrent = vlanCurrent.some((v) => (v.egressPorts ?? []).length > 0);
  const list = useCurrent ? vlanCurrent : vlans;
  const ports = new Map();
  const slot = (p) => {
    if (!ports.has(p)) ports.set(p, { tagged: new Set(), untagged: new Set() });
    return ports.get(p);
  };
  for (const v of list) {
    const untagged = new Set(v.untaggedPorts ?? []);
    for (const p of untagged) slot(p).untagged.add(v.id);
    for (const p of v.egressPorts ?? []) if (!untagged.has(p)) slot(p).tagged.add(v.id);
  }
  const source = list.some((v) => (v.egressPorts ?? []).length || (v.untaggedPorts ?? []).length) ? (useCurrent ? 'current' : 'static') : null;
  return { source, ports };
}

/**
 * Modo de un puerto de bridge.
 * @param {{ tagged: Set<number>, untagged: Set<number> }|undefined} m
 * @param {number|null} pvid
 */
export function portMode(m, pvid = null) {
  if (!m) return { mode: 'unknown', nativeVlan: null, allowedVlans: null };
  const allowed = sorted(new Set([...m.tagged, ...m.untagged]));
  if (m.tagged.size > 0) {
    // La VLAN nativa es el PVID; sin PVID, la única sin etiqueta.
    const native = Number.isInteger(pvid) ? pvid : m.untagged.size === 1 ? [...m.untagged][0] : null;
    return { mode: 'trunk', nativeVlan: native, allowedVlans: allowed };
  }
  if (m.untagged.size === 1) return { mode: 'access', nativeVlan: [...m.untagged][0], allowedVlans: allowed };
  return { mode: 'unknown', nativeVlan: null, allowedVlans: allowed.length ? allowed : null };
}

/**
 * Clases de cada VLAN.
 * @param {object} o
 * @param {object[]} o.vlans configuradas (`id`, `name`)
 * @param {object[]} o.vlanCurrent activas (`id`, `status`)
 * @param {object[]} o.fdb entradas del modelo unificado (`vlan`, `locates`)
 * @param {Map<number, { mode: string, allowedVlans: number[]|null }>} o.modes modo por interfaz (ifIndex)
 * @param {Set<string>} [o.inactive] estados de una VLAN activa que no reenvían (por ejemplo, `suspended` de VTP)
 * @param {{ static: boolean, current: boolean, fdb: boolean }} o.read si cada tabla se leyó con datos
 */
export function vlanClasses({ vlans = [], vlanCurrent = [], fdb = [], modes = new Map(), read = {}, inactive = new Set() }) {
  const configured = new Map(vlans.map((v) => [v.id, v]));
  const active = new Map(vlanCurrent.map((v) => [v.id, v]));
  const macs = new Map();
  for (const f of fdb) if (f.locates && Number.isInteger(f.vlan)) macs.set(f.vlan, (macs.get(f.vlan) ?? 0) + 1);
  // Sin la VLAN de ninguna entrada (por ejemplo, solo BRIDGE-MIB), el tráfico por VLAN no se sabe.
  const fdbByVlan = read.fdb && fdb.some((f) => Number.isInteger(f.vlan));
  const ids = sorted(new Set([...configured.keys(), ...active.keys(), ...macs.keys()]));
  return ids.map((id) => {
    const trunkInterfaces = [...modes].filter(([, m]) => m.mode === 'trunk' && (m.allowedVlans ?? []).includes(id)).map(([p]) => p).sort((a, b) => a - b);
    return {
      id,
      name: configured.get(id)?.name ?? null,
      configured: configured.has(id) ? true : read.static ? false : null,
      active: active.has(id) ? !inactive.has(active.get(id).status) : read.current ? false : null,
      status: active.get(id)?.status ?? null,
      trunkInterfaces,
      macCount: fdbByVlan ? (macs.get(id) ?? 0) : null,
      trafficObserved: macs.has(id) ? true : fdbByVlan ? false : null,
    };
  });
}
