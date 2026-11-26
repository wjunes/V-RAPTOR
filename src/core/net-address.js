/**
 * Clasificación de direcciones IP (funciones puras).
 * Se usa para limitar las pruebas LAN a destinos de red local.
 */
import net from 'node:net';

const v4ToInt = (ip) => ip.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);
const inV4 = (ip, base, bits) => bits === 0 || (v4ToInt(ip) >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits));

/** Rangos IPv4 considerados de red local. */
const LOCAL_V4 = [
  ['10.0.0.0', 8, 'privada (RFC 1918)'],
  ['172.16.0.0', 12, 'privada (RFC 1918)'],
  ['192.168.0.0', 16, 'privada (RFC 1918)'],
  ['169.254.0.0', 16, 'enlace local (APIPA)'],
  ['127.0.0.0', 8, 'loopback'],
];

/**
 * @returns {{ local: boolean, kind: string }} kind describe el tipo de dirección
 */
export function classifyIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) {
    for (const [base, bits, kind] of LOCAL_V4) if (inV4(ip, base, bits)) return { local: true, kind };
    return { local: false, kind: 'pública' };
  }
  if (family === 6) {
    const a = ip.toLowerCase().replace(/%.*$/, '');
    if (a === '::1') return { local: true, kind: 'loopback' };
    if (/^fe[89ab][0-9a-f]?:/.test(a)) return { local: true, kind: 'enlace local' };
    if (/^f[cd][0-9a-f]{0,2}:/.test(a)) return { local: true, kind: 'local única (ULA)' };
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return classifyIp(mapped[1]);
    return { local: false, kind: 'pública' };
  }
  return { local: false, kind: 'inválida' };
}

/** Nombre de host según RFC 1123 (sin puerto, sin esquema). */
export function isValidHostname(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 253) return false;
  return name.split('.').every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}
