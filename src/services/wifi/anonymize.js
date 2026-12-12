/**
 * Anonimización de los datos Wi-Fi para exportar (fase 14, §5). Función pura.
 *
 * - SSID propios → «Red propia N» (en el orden de la lista de la red); vecinos → «Red vecina N»
 *   (en el orden en que aparecen). Una red oculta sigue oculta (sin SSID).
 * - BSSID: la misma regla que las MAC del inventario (se quitan).
 * - Puntos de medición → «Punto N» (en el orden de la lista dada; los demás, en el orden en que aparecen).
 * - Interfaz de este equipo (nombre, descripción, GUID) y mensajes de error del sistema: se quitan,
 *   porque pueden traer el modelo de la placa o el nombre del equipo.
 */
export function createWifiAnonymizer({ ownSsids = [], locations = [] } = {}) {
  const own = new Map(ownSsids.map((s, i) => [s, `Red propia ${i + 1}`]));
  const neighbors = new Map();
  const points = new Map(locations.map((l, i) => [l, `Punto ${i + 1}`]));
  const ssidOf = (s) => {
    if (s === null || s === undefined) return s;
    if (own.has(s)) return own.get(s);
    if (!neighbors.has(s)) neighbors.set(s, `Red vecina ${neighbors.size + 1}`);
    return neighbors.get(s);
  };
  const pointOf = (l) => {
    if (l === null || l === undefined) return l;
    if (!points.has(l)) points.set(l, `Punto ${points.size + 1}`);
    return points.get(l);
  };
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === 'ssid') out[k] = ssidOf(x);
      else if (k === 'bssid' || k === 'interface') out[k] = null;
      else if (k === 'location') out[k] = pointOf(x);
      else if (k === 'locations') out[k] = Array.isArray(x) ? x.map(pointOf) : x;
      else if (k === 'interfaces' || k === 'errors') out[k] = [];
      else out[k] = walk(x);
    }
    return out;
  };
  return { anonymize: walk, ssidOf, pointOf };
}
