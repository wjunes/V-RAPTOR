/**
 * Análisis de las políticas de firewall leídas por API (fase 15, bloque 15.10.1, §6.5). Funciones
 * puras: no abren conexiones ni escriben en la base.
 *
 * - **Zona → segmento (F-D1):** una zona corresponde a un segmento si alguna de sus interfaces tiene
 *   una dirección leída dentro de la subred del segmento. El nombre de la zona no se usa. En FortiOS,
 *   el origen o el destino de una política puede ser una interfaz en lugar de una zona: se resuelve
 *   igual, con esa interfaz. Una política global de Junos sin zonas, o la interfaz `any` de FortiOS,
 *   vale para cualquier zona.
 * - **Qué se evalúa (F-D2):** solo lo que se afirma sin interpretar objetos. «Cualquiera» es el valor
 *   literal (`all` o `ALL` en FortiOS, `any` en Junos). Los demás nombres son objetos que no se
 *   leyeron: la política se muestra y ese aspecto queda «revisar a mano», sin suponer su contenido.
 *   NAT y una acción que no es aceptar ni denegar tampoco se evalúan.
 * - **Cubierta:** una política habilitada que deniega, anterior, con zonas que incluyen las de otra
 *   y origen, destino y servicios literalmente «cualquiera», la deja sin efecto. Es lo único del
 *   orden que se afirma; el resto del orden no se evalúa.
 */
import { parseCidr, parseIp } from '../../core/cidr.js';

/** Valores literales de «cualquiera» por aspecto (F-D2). Se comparan sin distinguir mayúsculas. */
const ANY_ADDRESS = new Set(['all', 'any', 'any-ipv4', 'any-ipv6']);
const ANY_SERVICE = new Set(['all', 'any']);
const ANY_ZONE = new Set(['any']);

/** Confianza de los segmentos que una política de invitados no debería alcanzar (§6.5). */
export const INTERNAL_TRUST = Object.freeze(['internal', 'critical', 'management']);

/** Aspectos de una política que pueden quedar sin evaluar, con su texto. */
export const UNEVALUATED = Object.freeze({
  sources: 'objetos de dirección de origen',
  destinations: 'objetos de dirección de destino',
  services: 'objetos de servicio',
  nat: 'NAT',
  action: 'acción que no es aceptar ni denegar',
  zones: 'zonas sin segmento conocido',
});

const lc = (x) => String(x ?? '').trim().toLowerCase();
const isAnyList = (list, set) => Array.isArray(list) && list.length > 0 && list.every((x) => set.has(lc(x)));

/** Identificador estable de una política para huellas: su id, si no su nombre, si no su orden. */
export function policyKey(p) {
  if (p.id !== null && p.id !== undefined) return `id:${p.id}`;
  if (p.name) return `name:${p.name}`;
  return `order:${p.order}`;
}

/** Bloque { family, first, last } de un segmento, o null. */
function blockOf(seg) {
  const c = parseCidr(seg.cidr ?? '');
  return c ? { family: c.family, first: c.first, last: c.last } : null;
}

function inBlock(block, ip) {
  const p = parseIp(String(ip ?? '').replace(/%.*$/, ''));
  return Boolean(p && block && p.family === block.family && p.value >= block.first && p.value <= block.last);
}

/**
 * Direcciones de cada interfaz por nombre: las que dio la API con el firewall y las del modelo
 * (SNMP por ifIndex, API por nombre), sin repetir.
 * @returns {Map<string, Array<{ ip: string, prefix: number|null }>>}
 */
function addressesByInterface(device) {
  const nameOf = new Map((device.interfaces ?? []).filter((i) => Number.isInteger(i.index)).map((i) => [i.index, i.name ?? i.descr ?? null]));
  const out = new Map();
  // Las de la API (firewall.addresses) primero: las zonas y sus interfaces salen de la misma lectura.
  const seen = new Set();
  for (const a of [...(device.firewall?.addresses ?? []), ...(device.addresses ?? [])]) {
    const name = a.interface ?? nameOf.get(a.ifIndex) ?? null;
    if (!name || !a.ip || seen.has(`${name}|${a.ip}`)) continue;
    seen.add(`${name}|${a.ip}`);
    out.set(name, [...(out.get(name) ?? []), { ip: a.ip, prefix: a.prefix ?? null }]);
  }
  return out;
}

/**
 * Análisis del firewall de un equipo de la correlación.
 * @param {object} device  equipo de intel/correlate.js (con `firewall`, `interfaces` y `addresses`)
 * @param {{ segments?: Array<{ id: string, cidr: string, name?: string|null, profileKey?: string|null }>, trustOf?: (profileKey: string|null) => string|null }} ctx
 * @returns {null | { zones: object[], policies: object[], sources: string[] }}
 */
export function analyzeFirewall(device, { segments = [], trustOf = () => null } = {}) {
  const fw = device?.firewall;
  if (!fw || (!fw.zones && !fw.policies)) return null;
  const segs = segments
    .map((s) => ({ id: s.id, cidr: s.cidr, name: s.name ?? null, profileKey: s.profileKey ?? null, trust: trustOf(s.profileKey ?? null), block: blockOf(s) }))
    .filter((s) => s.block);
  const addrs = addressesByInterface(device);
  const ifNames = new Set((device.interfaces ?? []).map((i) => i.name).filter(Boolean));

  // Segmentos de una interfaz, por sus direcciones leídas.
  const segmentsOfInterface = (name) => {
    const list = addrs.get(name) ?? [];
    return segs.filter((s) => list.some((a) => inBlock(s.block, a.ip)));
  };
  const brief = (s) => ({ id: s.id, cidr: s.cidr, name: s.name, profileKey: s.profileKey, trust: s.trust });
  const uniq = (list) => [...new Map(list.map((s) => [s.id, s])).values()];

  const zones = (fw.zones ?? []).map((z) => {
    const interfaces = (z.interfaces ?? []).map((name) => ({ name, addresses: addrs.get(name) ?? [] }));
    return { name: z.name, interfaces, segments: uniq(interfaces.flatMap((i) => segmentsOfInterface(i.name))).map(brief) };
  });
  const zoneByName = new Map(zones.map((z) => [z.name, z]));

  /** Lo que nombra una política (zona, interfaz o «cualquiera») resuelto a segmentos. */
  const resolve = (names, global) => {
    const list = Array.isArray(names) ? names : [];
    if ((global && list.length === 0) || list.some((n) => ANY_ZONE.has(lc(n)))) return { any: true, refs: [], segments: segs.map(brief), unknown: [] };
    const refs = [];
    const unknown = [];
    let found = [];
    for (const n of list) {
      const z = zoneByName.get(n);
      if (z) {
        refs.push({ name: n, kind: 'zone' });
        found = found.concat(z.segments);
      } else if (ifNames.has(n) || addrs.has(n)) {
        refs.push({ name: n, kind: 'interface' });
        found = found.concat(segmentsOfInterface(n).map(brief));
      } else {
        refs.push({ name: n, kind: 'unknown' });
        unknown.push(n);
      }
    }
    return { any: false, refs, segments: uniq(found), unknown };
  };

  const ordered = [...(fw.policies ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const resolved = ordered.map((p) => ({ p, from: resolve(p.fromZones, p.global), to: resolve(p.toZones, p.global) }));

  const policies = resolved.map(({ p, from, to }, n) => {
    const anySources = isAnyList(p.sources, ANY_ADDRESS);
    const anyDestinations = isAnyList(p.destinations, ANY_ADDRESS);
    const anyServices = isAnyList(p.services, ANY_SERVICE);
    const unevaluated = [];
    if (!anySources) unevaluated.push('sources');
    if (!anyDestinations) unevaluated.push('destinations');
    if (!anyServices) unevaluated.push('services');
    if (p.nat === true) unevaluated.push('nat');
    if (p.action !== 'permit' && p.action !== 'deny') unevaluated.push('action');
    if ((!from.any && from.segments.length === 0) || (!to.any && to.segments.length === 0)) unevaluated.push('zones');

    // Sin efecto: una denegación anterior, habilitada, que cubre las mismas zonas con todo literal.
    let shadowedBy = null;
    if (p.enabled !== false) {
      for (let k = 0; k < n; k++) {
        const q = resolved[k];
        if (q.p.enabled === false || q.p.action !== 'deny') continue;
        if (!isAnyList(q.p.sources, ANY_ADDRESS) || !isAnyList(q.p.destinations, ANY_ADDRESS) || !isAnyList(q.p.services, ANY_SERVICE)) continue;
        const covers = (outer, inner) => outer.any || (!inner.any && inner.refs.length > 0 && inner.refs.every((r) => outer.refs.some((o) => o.name === r.name)));
        if (covers(q.from, from) && covers(q.to, to)) {
          shadowedBy = { key: policyKey(q.p), name: q.p.name ?? null, order: q.p.order ?? null };
          break;
        }
      }
    }
    return {
      key: policyKey(p),
      order: p.order ?? null,
      id: p.id ?? null,
      name: p.name ?? null,
      global: p.global === true,
      fromZones: p.fromZones ?? [],
      toZones: p.toZones ?? [],
      sources: p.sources ?? [],
      destinations: p.destinations ?? [],
      services: p.services ?? [],
      action: p.action ?? null,
      vendorAction: p.vendorAction ?? null,
      enabled: p.enabled ?? null,
      log: p.log ?? null,
      nat: p.nat ?? null,
      from: { any: from.any, refs: from.refs, segments: from.segments },
      to: { any: to.any, refs: to.refs, segments: to.segments },
      any: { sources: anySources, destinations: anyDestinations, services: anyServices },
      unevaluated,
      evaluation: unevaluated.length ? 'manual' : 'evaluated',
      shadowedBy,
    };
  });

  return { zones, policies, sources: fw.sources ?? [] };
}

/** Si una política acepta tráfico y tiene efecto (habilitada y no cubierta por una denegación anterior). */
export const isActivePermit = (p) => p.enabled !== false && p.action === 'permit' && !p.shadowedBy;

/** Segmentos de invitados (confianza «no confiable») de un lado de la política. */
export const guestSegments = (side) => side.segments.filter((s) => s.trust === 'untrusted');
/** Segmentos internos, críticos o de gestión de un lado de la política. */
export const internalSegments = (side) => side.segments.filter((s) => INTERNAL_TRUST.includes(s.trust));

/**
 * Análisis de los firewalls de la correlación: un elemento por equipo con zonas o políticas leídas.
 * @param {{ devices?: object[] } | null} intel  resultado de intel/correlate.js
 * @param {{ segments?: object[], profiles?: Array<{ key: string, defaults?: { trust?: string } }> }} ctx
 */
export function analyzeFirewalls(intel, { segments = [], profiles = [] } = {}) {
  const byKey = new Map(profiles.map((p) => [p.key, p]));
  const trustOf = (k) => (k ? (byKey.get(k)?.defaults?.trust ?? null) : null);
  return (intel?.devices ?? [])
    .map((d) => ({ ip: d.ip, deviceId: d.deviceId ?? null, name: d.name ?? null, observedAt: d.readings?.api?.observedAt ?? null, vdom: d.readings?.api?.vdom ?? null, analysis: analyzeFirewall(d, { segments, trustOf }) }))
    .filter((x) => x.analysis);
}
