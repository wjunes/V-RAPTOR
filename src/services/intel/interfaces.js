/**
 * Analizador de interfaces (fase 15, bloque 15.4; especificación §6.1). Funciones puras.
 *
 * - **Clase:** por `ifType` y por `ifStackTable`. Una interfaz que va sobre otra física es lógica
 *   (por ejemplo, una unidad `ge-0/0/1.0` sobre `ge-0/0/1`); un adaptador puede precisarla (15.5).
 * - **Pila:** de qué interfaz depende cada una y qué interfaces forman cada agregado.
 * - **Contadores:** acumulados desde el arranque del equipo, en texto decimal (un contador de 64
 *   bits no entra exacto en un número de JavaScript). No se convierten en tasas (N-D7).
 * - **Errores y descartes:** proporción sobre los paquetes de la misma dirección. Solo se evalúa
 *   con al menos `MIN_PACKETS` paquetes: con menos, un error suelto daría un porcentaje alto sin
 *   significado.
 */

/** Clase de una interfaz según `ifType` (IANAifType-MIB). */
const IF_CLASS = Object.freeze({
  6: 'physical', // ethernetCsmacd
  62: 'physical', // fastEther
  69: 'physical', // fastEtherFX
  117: 'physical', // gigabitEthernet
  71: 'physical', // ieee80211 (radio)
  24: 'loopback', // softwareLoopback
  53: 'virtual', // propVirtual
  135: 'vlan', // l2vlan
  136: 'vlan', // l3ipvlan
  161: 'aggregate', // ieee8023adLag
  131: 'tunnel', // tunnel
  150: 'tunnel', // mplsTunnel
  23: 'virtual', // ppp
  209: 'bridge', // bridge
});
export const INTERFACE_CLASSES = Object.freeze(['physical', 'logical', 'loopback', 'virtual', 'vlan', 'aggregate', 'tunnel', 'bridge', 'other']);

/** Umbral de errores o descartes (§6.1): 1 % de los paquetes. */
export const ERROR_RATE_THRESHOLD = 0.01;
/** Mínimo de paquetes para evaluar la proporción de errores. */
export const MIN_PACKETS = 1000;

export const classOfType = (ifType) => (ifType === null || ifType === undefined ? null : (IF_CLASS[ifType] ?? 'other'));

/**
 * Relaciones de la pila de interfaces.
 * @param {Array<{ higher: number, lower: number }>} ifStack
 * @param {Map<number, { class: string|null }>} byIndex  interfaces con su clase por `ifType`
 * @returns {Map<number, { parentIndex: number|null, members: number[], aggregateIndex: number|null }>}
 */
export function stackRelations(ifStack = [], byIndex = new Map()) {
  const lowers = new Map();
  const uppers = new Map();
  for (const { higher, lower } of ifStack) {
    if (!byIndex.has(higher) || !byIndex.has(lower)) continue;
    if (!lowers.has(higher)) lowers.set(higher, new Set());
    if (!uppers.has(lower)) uppers.set(lower, new Set());
    lowers.get(higher).add(lower);
    uppers.get(lower).add(higher);
  }
  const out = new Map();
  for (const [index, i] of byIndex) {
    const low = [...(lowers.get(index) ?? [])].sort((a, b) => a - b);
    const aggregates = [...(uppers.get(index) ?? [])].filter((u) => byIndex.get(u)?.class === 'aggregate');
    out.set(index, {
      // Un agregado tiene miembros, no una interfaz de la que dependa.
      parentIndex: i.class !== 'aggregate' && low.length === 1 ? low[0] : null,
      members: i.class === 'aggregate' ? low : [],
      aggregateIndex: aggregates.length === 1 ? aggregates[0] : null,
    });
  }
  return out;
}

/**
 * Clase final: la de `ifType`, salvo que la interfaz vaya sobre otra física (entonces es lógica).
 */
export function refineClass(cls, parentIndex, byIndex) {
  if (parentIndex === null || parentIndex === undefined) return cls;
  const parent = byIndex.get(parentIndex)?.class;
  if ((cls === 'physical' || cls === 'virtual' || cls === 'other') && (parent === 'physical' || parent === 'aggregate')) return 'logical';
  return cls;
}

const ratio = (count, packets) => {
  if (count === null || packets === null || count === undefined || packets === undefined) return null;
  const p = BigInt(packets);
  if (p < BigInt(MIN_PACKETS)) return null;
  return Number(BigInt(count)) / Number(p);
};

/**
 * Proporción de errores y descartes sobre los paquetes de cada dirección; null si no se puede
 * calcular (faltan contadores o hay menos de MIN_PACKETS paquetes).
 */
export function errorRates(counters) {
  if (!counters) return null;
  return {
    inErrors: ratio(counters.inErrors, counters.inPackets),
    inDiscards: ratio(counters.inDiscards, counters.inPackets),
    outErrors: ratio(counters.outErrors, counters.outPackets),
    outDiscards: ratio(counters.outDiscards, counters.outPackets),
  };
}
