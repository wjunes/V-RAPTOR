/**
 * Tablas de reenvío (fase 15, bloque 15.4; especificación §6.3). Funciones puras.
 *
 * SNMP no informa la edad de una entrada: lo único seguro es la fecha de la lectura. Por eso la
 * ubicación de un equipo lleva la fecha de la lectura que la dio y, pasado el umbral (N-D7: 7 días,
 * configurable de 1 a 90), se considera **histórica**: se muestra, pero no como actual, y no se usa
 * para el plan. Si dos lecturas del mismo switch ubican una MAC en puertos distintos, vale la más
 * reciente y la anterior queda como cambio.
 *
 * Las entradas `self` (del propio switch), `static` (`mgmt`, configuradas a mano) e `invalid` no
 * ubican equipos. `learned`, `other` y las sin estado sí, como en 1.3.0.
 */

export const FDB_STALE_DAYS = Object.freeze({ min: 1, max: 90, default: 7 });
const DAY_MS = 86_400_000;

/** Umbral de antigüedad en días: entero de 1 a 90; cualquier otro valor da el de omisión. */
export function staleDaysOf(value) {
  return Number.isInteger(value) && value >= FDB_STALE_DAYS.min && value <= FDB_STALE_DAYS.max ? value : FDB_STALE_DAYS.default;
}

/** Estado de una entrada en el modelo unificado (§4): `mgmt` es una entrada estática. */
export function fdbStatus(status) {
  if (status === 'mgmt') return 'static';
  if (status === 'learned' || status === 'self' || status === 'other' || status === 'invalid') return status;
  return null;
}

/** Si una entrada ubica un equipo. */
export const locates = (status) => status === 'learned' || status === 'other' || status === null;

/**
 * Antigüedad de una lectura.
 * @param {string|null} observedAt  fecha ISO de la lectura
 * @param {{ now?: number|null, staleDays?: number }} [o] `now` en milisegundos; sin `now` no se calcula
 */
export function forwardingAge(observedAt, { now = null, staleDays } = {}) {
  const days = staleDaysOf(staleDays);
  const t = observedAt ? Date.parse(observedAt) : NaN;
  if (!Number.isFinite(t) || !Number.isFinite(now)) return { observedAt: observedAt ?? null, ageDays: null, historical: null, staleDays: days };
  const ageDays = Math.max(0, Math.floor((now - t) / DAY_MS));
  return { observedAt, ageDays, historical: now - t > days * DAY_MS, staleDays: days };
}

/**
 * Ubicación de cada MAC según varias lecturas del mismo switch.
 * @param {Array<{ observedAt: string, fdb: Array<{ mac, port, ifIndex, vlan, locates }> }>} readings
 * @param {{ now?: number|null, staleDays?: number }} [o]
 * @returns {Array<{ mac, port, ifIndex, vlan, observedAt, historical, previous: object|null }>}
 *   ordenada por MAC; `previous` es la ubicación anterior si era otro puerto
 */
export function latestLocations(readings = [], { now = null, staleDays } = {}) {
  const ordered = readings.filter((r) => r && Number.isFinite(Date.parse(r.observedAt))).sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const byMac = new Map();
  for (const r of ordered) {
    for (const f of r.fdb ?? []) {
      if (!f.locates || !f.mac || !Number.isInteger(f.port)) continue;
      const here = { port: f.port, ifIndex: f.ifIndex ?? null, vlan: f.vlan ?? null, observedAt: r.observedAt };
      const prev = byMac.get(f.mac);
      if (!prev) byMac.set(f.mac, { ...here, previous: null });
      else if (prev.port !== f.port) byMac.set(f.mac, { ...here, previous: { port: prev.port, ifIndex: prev.ifIndex, vlan: prev.vlan, observedAt: prev.observedAt } });
      else byMac.set(f.mac, { ...here, previous: prev.previous });
    }
  }
  return [...byMac]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([mac, l]) => ({ mac, port: l.port, ifIndex: l.ifIndex, vlan: l.vlan, observedAt: l.observedAt, historical: forwardingAge(l.observedAt, { now, staleDays }).historical, previous: l.previous }));
}
