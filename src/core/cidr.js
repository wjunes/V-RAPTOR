/**
 * Cálculo de direcciones y redes IPv4 e IPv6 (funciones puras, sin dependencias).
 *
 * Las direcciones se representan como BigInt para tratar IPv4 e IPv6 igual.
 * Un bloque CIDR y un rango comparten la forma { family, first, last, size }:
 * las funciones de relación (contener, solapar) sirven para ambos.
 *
 * Uso: alcance del relevamiento (fase 12, §3.2), análisis de segmentación (§3.4)
 * y validación del planificador (§3.5).
 */
import net from 'node:net';

export const BITS = Object.freeze({ 4: 32, 6: 128 });

// ---------------------------------------------------------------- direcciones

function v6GroupsToBig(text) {
  let s = text;
  const embedded = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (embedded) {
    const v4 = v4ToBig(embedded[2]);
    s = `${embedded[1]}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const halves = s.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length > 1 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

function v4ToBig(text) {
  return text.split('.').reduce((acc, o) => (acc << 8n) | BigInt(Number(o)), 0n);
}

/**
 * Interpreta una dirección IP. Acepta zona IPv6 ("fe80::1%12"), que se descarta.
 * @returns {{ family: 4|6, value: bigint } | null}
 */
export function parseIp(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  const s = t.includes(':') ? t.replace(/%[0-9a-z._-]+$/i, '') : t;
  const family = net.isIP(s);
  if (family === 4) return { family: 4, value: v4ToBig(s) };
  if (family === 6) return { family: 6, value: v6GroupsToBig(s.toLowerCase()) };
  return null;
}

/**
 * Nombre de la consulta PTR de una dirección ("4.0.168.192.in-addr.arpa", "…ip6.arpa").
 * @returns {string|null}
 */
export function ptrName(text) {
  const ip = parseIp(text);
  if (!ip) return null;
  if (ip.family === 4) return `${formatIp(4, ip.value).split('.').reverse().join('.')}.in-addr.arpa`;
  return `${ip.value.toString(16).padStart(32, '0').split('').reverse().join('.')}.ip6.arpa`;
}

/** Forma canónica: IPv4 decimal con puntos; IPv6 según RFC 5952 (minúsculas, "::" en la racha de ceros más larga). */
export function formatIp(family, value) {
  if (family === 4) return [24n, 16n, 8n, 0n].map((sh) => String((value >> sh) & 0xffn)).join('.');
  const groups = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((value >> BigInt(i * 16)) & 0xffffn));
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestStart < 0) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

/** Normaliza una dirección a su forma canónica, o null si no es válida. */
export function canonicalIp(text) {
  const ip = parseIp(text);
  return ip ? formatIp(ip.family, ip.value) : null;
}

// ---------------------------------------------------------------- máscaras

/** 24 → "255.255.255.0". Solo IPv4. */
export function prefixToMask(prefix) {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - prefix)) - 1n);
  return formatIp(4, mask);
}

/** "255.255.255.0" → 24. null si no es una máscara contigua. */
export function maskToPrefix(mask) {
  const ip = parseIp(mask);
  if (!ip || ip.family !== 4) return null;
  const bin = ip.value.toString(2).padStart(32, '0');
  if (!/^1*0*$/.test(bin)) return null;
  const zero = bin.indexOf('0');
  return zero === -1 ? 32 : zero;
}

// ---------------------------------------------------------------- bloques CIDR

function block(family, value, prefix) {
  const bits = BITS[family];
  const size = 1n << BigInt(bits - prefix);
  const first = (value >> BigInt(bits - prefix)) << BigInt(bits - prefix);
  return Object.freeze({
    family,
    prefix,
    first,
    last: first + size - 1n,
    size,
    address: value,
    hostBitsSet: value !== first,
    text: `${formatIp(family, first)}/${prefix}`,
  });
}

/**
 * Interpreta "red/prefijo", "red/máscara" (IPv4) o una dirección sola (= /32 o /128).
 * La dirección puede tener bits de host: se informa en hostBitsSet y `first` es la red.
 * @returns {Readonly<{ family: 4|6, prefix: number, first: bigint, last: bigint, size: bigint,
 *   address: bigint, hostBitsSet: boolean, text: string }> | null}
 */
export function parseCidr(text) {
  if (typeof text !== 'string') return null;
  const [addr, suffix, extra] = text.trim().split('/');
  if (extra !== undefined) return null;
  const ip = parseIp(addr);
  if (!ip) return null;
  const bits = BITS[ip.family];
  let prefix;
  if (suffix === undefined) prefix = bits;
  else if (/^\d{1,3}$/.test(suffix)) prefix = Number(suffix);
  else if (ip.family === 4 && suffix.includes('.')) prefix = maskToPrefix(suffix);
  else return null;
  if (prefix === null || prefix > bits) return null;
  return block(ip.family, ip.value, prefix);
}

/** Bloque CIDR a partir de una dirección y un prefijo (por ejemplo, los de una interfaz). */
export function cidrOf(ipText, prefix) {
  const ip = parseIp(ipText);
  if (!ip || !Number.isInteger(prefix) || prefix < 0 || prefix > BITS[ip.family]) return null;
  return block(ip.family, ip.value, prefix);
}

// ---------------------------------------------------------------- rangos

/**
 * "10.0.0.10-10.0.0.50", o abreviado "10.0.0.10-50" (último octeto, solo IPv4).
 * @returns {Readonly<{ family: 4|6, first: bigint, last: bigint, size: bigint, text: string }> | null}
 */
export function parseRange(text) {
  if (typeof text !== 'string') return null;
  const parts = text.trim().split('-').map((p) => p.trim());
  if (parts.length !== 2) return null;
  const a = parseIp(parts[0]);
  if (!a) return null;
  let b = parseIp(parts[1]);
  if (!b && a.family === 4 && /^\d{1,3}$/.test(parts[1]) && Number(parts[1]) <= 255) {
    b = { family: 4, value: (a.value & ~0xffn) | BigInt(Number(parts[1])) };
  }
  if (!b || a.family !== b.family || b.value < a.value) return null;
  return makeRange(a.family, a.value, b.value);
}

function makeRange(family, first, last) {
  return Object.freeze({ family, first, last, size: last - first + 1n, text: `${formatIp(family, first)}-${formatIp(family, last)}` });
}

/** Menor cantidad de bloques CIDR que cubren exactamente un rango. */
export function rangeToCidrs(range) {
  const bits = BITS[range.family];
  const out = [];
  let cur = range.first;
  while (cur <= range.last) {
    let prefix = bits;
    // Agrandar el bloque mientras siga alineado y no se pase del final.
    while (prefix > 0) {
      const size = 1n << BigInt(bits - prefix + 1);
      if (cur % size !== 0n || cur + size - 1n > range.last) break;
      prefix--;
    }
    const b = block(range.family, cur, prefix);
    out.push(b);
    cur = b.last + 1n;
  }
  return out;
}

// ---------------------------------------------------------------- relaciones

/**
 * Relación entre dos bloques o rangos.
 * @returns {'equal'|'contains'|'contained'|'overlap'|'disjoint'}  (desde el punto de vista de a)
 */
export function relation(a, b) {
  if (a.family !== b.family || a.last < b.first || b.last < a.first) return 'disjoint';
  if (a.first === b.first && a.last === b.last) return 'equal';
  if (a.first <= b.first && b.last <= a.last) return 'contains';
  if (b.first <= a.first && a.last <= b.last) return 'contained';
  return 'overlap';
}

export const overlaps = (a, b) => relation(a, b) !== 'disjoint';

/** ¿La dirección (texto) pertenece al bloque o rango? */
export function contains(blockOrRange, ipText) {
  const ip = parseIp(ipText);
  return !!ip && ip.family === blockOrRange.family && ip.value >= blockOrRange.first && ip.value <= blockOrRange.last;
}

// ---------------------------------------------------------------- hosts

/**
 * Direcciones asignables a equipos.
 * IPv4: sin red ni broadcast, salvo /31 (RFC 3021, enlaces punto a punto) y /32.
 * IPv6: todo el bloque (no hay broadcast); /127 según RFC 6164.
 * @returns {{ first: bigint, last: bigint, count: bigint }}
 */
export function usableHosts(c) {
  const bits = BITS[c.family];
  if (c.family === 4 && c.prefix <= bits - 2) return { first: c.first + 1n, last: c.last - 1n, count: c.size - 2n };
  return { first: c.first, last: c.last, count: c.size };
}

/** Dirección de broadcast (IPv4 con prefijo ≤ /30), o null. */
export function broadcastOf(c) {
  return c.family === 4 && c.prefix <= 30 ? c.last : null;
}

/**
 * ¿Sirve la dirección como gateway del bloque?
 * @returns {'ok'|'invalid'|'family'|'outside'|'network'|'broadcast'}
 */
export function checkGateway(c, ipText) {
  const ip = parseIp(ipText);
  if (!ip) return 'invalid';
  if (ip.family !== c.family) return 'family';
  if (ip.value < c.first || ip.value > c.last) return 'outside';
  if (c.family === 4 && c.prefix <= 30) {
    if (ip.value === c.first) return 'network';
    if (ip.value === c.last) return 'broadcast';
  }
  return 'ok';
}

/**
 * Recorre las direcciones de un bloque (solo las asignables) o de un rango.
 * Exige un máximo explícito para no recorrer por error un bloque enorme.
 */
export function* addresses(blockOrRange, { max }) {
  if (!Number.isInteger(max) || max <= 0) throw new TypeError('max es obligatorio');
  const span = 'prefix' in blockOrRange ? usableHosts(blockOrRange) : blockOrRange;
  const count = span.last - span.first + 1n;
  if (count > BigInt(max)) throw new RangeError(`el alcance tiene ${count} direcciones (máximo ${max})`);
  for (let v = span.first; v <= span.last; v++) yield formatIp(blockOrRange.family, v);
}

// ---------------------------------------------------------------- rangos especiales

const special = (cidr, kind, label, level) => ({ block: parseCidr(cidr), kind, label, level });

/**
 * Rangos con uso especial (RFC 6890 y relacionados).
 * kind 'private' y 'link-local' son los que admite el relevamiento.
 * level: 'error' = no asignable a un segmento; 'warning' = asignable con cuidado; null = uso normal.
 */
export const SPECIAL_RANGES = Object.freeze([
  special('10.0.0.0/8', 'private', 'privada (RFC 1918)', null),
  special('172.16.0.0/12', 'private', 'privada (RFC 1918)', null),
  special('192.168.0.0/16', 'private', 'privada (RFC 1918)', null),
  special('169.254.0.0/16', 'link-local', 'enlace local (APIPA)', 'error'),
  special('0.0.0.0/8', 'reserved', '"esta red" (RFC 1122)', 'error'),
  special('127.0.0.0/8', 'loopback', 'loopback', 'error'),
  special('224.0.0.0/4', 'multicast', 'multicast', 'error'),
  special('240.0.0.0/4', 'reserved', 'reservada (clase E)', 'error'),
  special('100.64.0.0/10', 'shared', 'espacio compartido CGNAT (RFC 6598)', 'warning'),
  special('192.0.0.0/24', 'reserved', 'asignaciones de protocolo IETF (RFC 6890)', 'warning'),
  special('192.0.2.0/24', 'documentation', 'documentación TEST-NET-1 (RFC 5737)', 'warning'),
  special('198.51.100.0/24', 'documentation', 'documentación TEST-NET-2 (RFC 5737)', 'warning'),
  special('203.0.113.0/24', 'documentation', 'documentación TEST-NET-3 (RFC 5737)', 'warning'),
  special('198.18.0.0/15', 'benchmark', 'pruebas de rendimiento (RFC 2544)', 'warning'),
  special('fc00::/7', 'private', 'local única ULA (RFC 4193)', null),
  special('fe80::/10', 'link-local', 'enlace local', 'error'),
  special('::1/128', 'loopback', 'loopback', 'error'),
  special('::/128', 'reserved', 'dirección no especificada', 'error'),
  special('ff00::/8', 'multicast', 'multicast', 'error'),
  special('2001:db8::/32', 'documentation', 'documentación (RFC 3849)', 'warning'),
]);

/** Rangos especiales que se solapan con el bloque o rango dado. */
export function specialRangesOf(blockOrRange) {
  return SPECIAL_RANGES.filter((s) => overlaps(s.block, blockOrRange));
}

/**
 * ¿Está el bloque o rango completamente dentro de un rango privado o de enlace local?
 * Es la condición de alcance del relevamiento (fase 12, T-D4).
 */
export function isPrivateScope(blockOrRange) {
  return SPECIAL_RANGES.some(
    (s) => (s.kind === 'private' || s.kind === 'link-local') && ['equal', 'contains'].includes(relation(s.block, blockOrRange)),
  );
}
