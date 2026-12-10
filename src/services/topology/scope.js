/**
 * Alcance del relevamiento (fase 12, §3.2 y T-D4). Funciones puras.
 *
 * - Cada entrada es una red ("192.168.1.0/24", también con máscara), un rango
 *   ("10.0.0.10-10.0.0.50" o "10.0.0.10-50") o una dirección sola.
 * - Solo redes privadas o de enlace local. Nunca direcciones públicas.
 * - IPv6: solo direcciones individuales (un /64 no se puede recorrer); los vecinos IPv6
 *   se obtienen de la tabla del sistema, sin generar tráfico.
 * - "Conectada": la entrada está dentro de la subred de una interfaz activa de este equipo.
 *   Una entrada no conectada (accesible por rutas) exige confirmación explícita.
 * - Límite de direcciones: aviso a partir de SCOPE_LIMITS.warnAbove, máximo SCOPE_LIMITS.maxAddresses.
 */
import { cidrOf, formatIp, parseCidr, parseRange, relation, isPrivateScope, usableHosts } from '../../core/cidr.js';
import { SCOPE_LIMITS } from '../../core/topology-model.js';

export const MAX_ENTRIES = 32;

/** Subredes IPv4 de las interfaces activas, con las direcciones propias. */
export function connectedSubnets(snapshot) {
  const out = [];
  for (const a of snapshot?.adapters ?? []) {
    if (a.status !== 'up') continue;
    for (const addr of a.ipv4 ?? []) {
      const block = cidrOf(addr.address, addr.prefixLength);
      if (!block || block.prefix === 32) continue;
      out.push({ block, address: addr.address, interfaceName: a.name, interfaceType: a.type, virtual: Boolean(a.virtual), gateways: a.gateways?.ipv4 ?? [] });
    }
  }
  return out;
}

/** Sugerencias para la interfaz: las subredes conectadas, con su tamaño y si superan el máximo. */
export function suggestScopes(snapshot) {
  return connectedSubnets(snapshot).map((s) => {
    const count = Number(usableHosts(s.block).count);
    return {
      cidr: s.block.text,
      interfaceName: s.interfaceName,
      interfaceType: s.interfaceType,
      virtual: s.virtual,
      address: s.address,
      addressCount: count,
      tooLarge: count > SCOPE_LIMITS.maxAddresses,
      private: isPrivateScope(s.block),
    };
  });
}

function parseEntry(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (t.includes('-')) {
    const r = parseRange(t);
    return r ? { kind: 'range', range: r, text: r.text } : null;
  }
  const c = parseCidr(t);
  if (!c) return null;
  if (c.prefix === (c.family === 4 ? 32 : 128)) return { kind: 'host', range: c, text: formatIp(c.family, c.first) };
  return { kind: 'cidr', range: c, text: c.text, hostBitsSet: c.hostBitsSet };
}

/** Direcciones que se recorren en una entrada: en una red, sin red ni broadcast. */
function span(entry) {
  if (entry.kind === 'cidr') {
    const u = usableHosts(entry.range);
    return { family: entry.range.family, first: u.first, last: u.last };
  }
  return { family: entry.range.family, first: entry.range.first, last: entry.range.last };
}

/**
 * @param {string[]} texts  entradas tal como las escribió el usuario
 * @param {{ snapshot: object, allowLoopback?: boolean }} ctx  allowLoopback solo en la autoverificación
 * @returns {{ ok: boolean, entries: object[], addressCount: number, errors: string[], warnings: string[], routed: boolean }}
 */
export function analyzeScope(texts, { snapshot, allowLoopback = false }) {
  const errors = [];
  const warnings = [];
  const entries = [];
  const list = (Array.isArray(texts) ? texts : []).map((t) => String(t ?? '').trim()).filter(Boolean);
  if (list.length === 0) errors.push('Indique al menos una red, rango o dirección.');
  if (list.length > MAX_ENTRIES) errors.push(`Como máximo ${MAX_ENTRIES} entradas.`);

  const subnets = connectedSubnets(snapshot);
  for (const text of list.slice(0, MAX_ENTRIES)) {
    const e = parseEntry(text);
    if (!e) {
      errors.push(`«${text}» no es una red, un rango ni una dirección válida.`);
      continue;
    }
    if (e.range.family === 6 && e.kind !== 'host') {
      errors.push(`«${text}»: en IPv6 solo se admiten direcciones individuales. Los vecinos IPv6 se obtienen de la tabla del sistema.`);
      continue;
    }
    const loopback = allowLoopback && e.range.family === 4 && relation(parseCidr('127.0.0.0/8'), e.range) !== 'disjoint';
    if (!loopback && !isPrivateScope(e.range)) {
      errors.push(`«${text}» está fuera de las redes privadas. El relevamiento solo admite redes privadas (10/8, 172.16/12, 192.168/16, ULA) y de enlace local.`);
      continue;
    }
    const s = span(e);
    const count = s.last >= s.first ? Number(s.last - s.first + 1n) : 0;
    const subnet = subnets.find((n) => ['equal', 'contains'].includes(relation(n.block, e.range)));
    if (e.hostBitsSet) warnings.push(`«${text}» se interpretó como la red ${e.text}.`);
    entries.push({ text: e.text, input: text, kind: e.kind, family: e.range.family, addressCount: count, connected: Boolean(subnet) || loopback, interfaceName: subnet?.interfaceName ?? null, span: s });
  }

  // Solapamientos entre entradas: se recorren una sola vez, pero se avisa.
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (relation(entries[i].span, entries[j].span) !== 'disjoint') warnings.push(`«${entries[i].text}» y «${entries[j].text}» se superponen; las direcciones comunes se recorren una sola vez.`);
    }
  }

  const addressCount = countUnique(entries);
  if (addressCount > SCOPE_LIMITS.maxAddresses) {
    errors.push(`El alcance tiene ${addressCount} direcciones; el máximo es ${SCOPE_LIMITS.maxAddresses} (una red /22). Divídalo en relevamientos más chicos.`);
  } else if (addressCount > SCOPE_LIMITS.warnAbove) {
    warnings.push(`El alcance tiene ${addressCount} direcciones: el relevamiento puede tardar unos minutos y generar más tráfico.`);
  }
  const routed = entries.some((e) => !e.connected);
  if (routed) warnings.push('Hay entradas fuera de las subredes de este equipo: se llega a ellas a través de un router. Hace falta confirmarlo, y la tabla de vecinos no tendrá sus MAC.');

  return { ok: errors.length === 0, entries, addressCount, errors, warnings, routed };
}

function countUnique(entries) {
  // Une los intervalos por familia y cuenta (las entradas son pocas: O(n log n)).
  let total = 0n;
  for (const family of [4, 6]) {
    const spans = entries.filter((e) => e.family === family && e.span.last >= e.span.first).map((e) => e.span).sort((a, b) => (a.first < b.first ? -1 : a.first > b.first ? 1 : 0));
    let cur = null;
    for (const s of spans) {
      if (cur && s.first <= cur.last + 1n) cur.last = s.last > cur.last ? s.last : cur.last;
      else {
        if (cur) total += cur.last - cur.first + 1n;
        cur = { first: s.first, last: s.last };
      }
    }
    if (cur) total += cur.last - cur.first + 1n;
  }
  return Number(total);
}

/** Direcciones a recorrer, sin repetir, en orden. Llamar solo con un alcance válido. */
export function scopeAddresses(analysis) {
  const seen = new Set();
  const out = [];
  for (const e of analysis.entries) {
    for (let v = e.span.first; v <= e.span.last; v++) {
      const ip = formatIp(e.family, v);
      if (!seen.has(ip)) {
        seen.add(ip);
        out.push(ip);
      }
    }
  }
  return out;
}

/** ¿Pertenece la IP a alguna entrada del alcance? (para filtrar la tabla de vecinos) */
export function inScope(analysis, ip, parse = parseCidr) {
  const c = parse(ip);
  if (!c) return false;
  return analysis.entries.some((e) => e.family === c.family && c.first >= e.span.first && c.first <= e.span.last);
}

