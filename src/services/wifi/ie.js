/**
 * Elementos de información (IE) de 802.11 de un beacon o probe response (fase 14, §3.1).
 * Funciones puras: entrada = bytes de los IE (WlanGetNetworkBssList), salida = datos normalizados.
 *
 * Referencias: IEEE 802.11-2020 §9.4.2 (formatos de los elementos) y Wi-Fi Alliance (WPA, WMM).
 * Solo se interpretan los elementos que usa el análisis. Los IE en crudo nunca se guardan:
 * pueden traer el nombre o el modelo del equipo (WPS).
 */

export const IE = Object.freeze({
  SSID: 0,
  DS_PARAMETER: 3,
  BSS_LOAD: 11,
  HT_CAPABILITIES: 45,
  RSN: 48,
  HT_OPERATION: 61,
  VHT_CAPABILITIES: 191,
  VHT_OPERATION: 192,
  VENDOR: 221,
  EXTENSION: 255,
});

/** Identificadores de los elementos extendidos (IE 255). */
export const IE_EXT = Object.freeze({ HE_CAPABILITIES: 35, HE_OPERATION: 36, EHT_OPERATION: 106, EHT_CAPABILITIES: 108 });

/** Bit «Privacy» de Capability Information: el BSS exige cifrado (WEP si no hay RSN ni WPA). */
export const CAP_PRIVACY = 0x0010;

/**
 * Divide el bloque en elementos. Un elemento truncado termina la lectura.
 * @param {Uint8Array} bytes
 * @returns {Array<{ id: number, ext: number|null, data: Uint8Array }>}
 */
export function splitElements(bytes) {
  const out = [];
  let i = 0;
  while (i + 2 <= bytes.length) {
    const id = bytes[i];
    const len = bytes[i + 1];
    if (i + 2 + len > bytes.length) break;
    const body = bytes.subarray(i + 2, i + 2 + len);
    if (id === IE.EXTENSION && len >= 1) out.push({ id, ext: body[0], data: body.subarray(1) });
    else out.push({ id, ext: null, data: body });
    i += 2 + len;
  }
  return out;
}

const CIPHER = { 1: 'WEP-40', 2: 'TKIP', 4: 'CCMP', 5: 'WEP-104', 8: 'GCMP', 9: 'GCMP-256', 10: 'CCMP-256' };

/** AKM de RSN (OUI 00-0F-AC): tipo → [autenticación, familia]. */
const AKM = {
  1: ['enterprise', 'wpa2'],
  2: ['personal', 'wpa2'],
  3: ['enterprise', 'wpa2'],
  4: ['personal', 'wpa2'],
  5: ['enterprise', 'wpa2'],
  6: ['personal', 'wpa2'],
  8: ['personal', 'wpa3'],
  9: ['personal', 'wpa3'],
  11: ['enterprise', 'wpa3'],
  12: ['enterprise', 'wpa3'],
  13: ['enterprise', 'wpa3'],
  18: ['open', 'owe'],
  24: ['personal', 'wpa3'],
  25: ['personal', 'wpa3'],
};

const isOui = (d, at, a, b, c) => d.length >= at + 3 && d[at] === a && d[at + 1] === b && d[at + 2] === c;
const u16 = (d, at) => d[at] | (d[at + 1] << 8);

/**
 * Lista de suites (OUI + tipo) a partir de `at`, precedida por su cantidad (2 bytes).
 * @returns {{ types: number[], next: number }|null}
 */
function readSuites(d, at, oui) {
  if (at + 2 > d.length) return null;
  const n = u16(d, at);
  const types = [];
  let p = at + 2;
  for (let k = 0; k < n; k++, p += 4) {
    if (p + 4 > d.length) return null;
    if (isOui(d, p, ...oui)) types.push(d[p + 3]);
  }
  return { types, next: p };
}

/** RSN (IE 48) o WPA (vendor 00-50-F2 tipo 1, mismo formato sin el OUI de cada suite). */
function parseSecurityElement(d, oui) {
  if (d.length < 6) return null;
  const group = isOui(d, 2, ...oui) ? d[5] : null;
  const pairwise = readSuites(d, 6, oui);
  if (!pairwise) return { group, pairwise: [], akm: [] };
  const akm = readSuites(d, pairwise.next, oui);
  return { group, pairwise: pairwise.types, akm: akm ? akm.types : [] };
}

/**
 * Seguridad del BSS.
 * @returns {{ protocol: 'open'|'owe'|'wep'|'wpa'|'wpa2'|'wpa3'|'wpa2/wpa3', auth: 'personal'|'enterprise'|null, ciphers: string[] }}
 */
export function securityFrom(elements, capability) {
  const rsnIe = elements.find((e) => e.id === IE.RSN);
  const wpaIe = elements.find((e) => e.id === IE.VENDOR && isOui(e.data, 0, 0x00, 0x50, 0xf2) && e.data[3] === 1);
  const rsn = rsnIe ? parseSecurityElement(rsnIe.data, [0x00, 0x0f, 0xac]) : null;
  const wpa = wpaIe ? parseSecurityElement(wpaIe.data.subarray(4), [0x00, 0x50, 0xf2]) : null;

  const ciphers = new Set();
  for (const s of [rsn, wpa]) {
    if (!s) continue;
    for (const t of [s.group, ...s.pairwise]) if (t !== null && CIPHER[t]) ciphers.add(CIPHER[t]);
  }
  const list = [...ciphers].sort();

  if (rsn) {
    const kinds = rsn.akm.map((t) => AKM[t]).filter(Boolean);
    const families = new Set(kinds.map((k) => k[1]));
    const auths = new Set(kinds.map((k) => k[0]));
    let protocol;
    if (families.has('owe') && families.size === 1) protocol = 'owe';
    else if (families.has('wpa3') && families.has('wpa2')) protocol = 'wpa2/wpa3';
    else if (families.has('wpa3')) protocol = 'wpa3';
    else protocol = 'wpa2';
    const auth = auths.has('enterprise') ? 'enterprise' : auths.has('personal') ? 'personal' : null;
    return { protocol, auth, ciphers: list };
  }
  if (wpa) {
    const auth = wpa.akm.includes(1) ? 'enterprise' : wpa.akm.includes(2) ? 'personal' : null;
    return { protocol: 'wpa', auth, ciphers: list };
  }
  if ((capability ?? 0) & CAP_PRIVACY) return { protocol: 'wep', auth: null, ciphers: ['WEP'] };
  return { protocol: 'open', auth: null, ciphers: [] };
}

/**
 * Ancho de canal y canal central, a partir de HT, VHT, HE (6 GHz) y EHT Operation.
 * Sin elementos de operación: 20 MHz (802.11a/b/g no admiten otro ancho).
 * @param {number|null} primary  canal principal
 * @returns {{ widthMHz: number|null, centerChannel: number|null }}
 */
export function channelWidthFrom(elements, primary) {
  let width = null;
  let center = primary;

  const ht = elements.find((e) => e.id === IE.HT_OPERATION);
  if (ht && ht.data.length >= 2) {
    const offset = ht.data[1] & 0x03; // 1 = secundario arriba, 3 = abajo
    const any = (ht.data[1] & 0x04) !== 0;
    if (any && (offset === 1 || offset === 3)) {
      width = 40;
      center = primary === null ? null : primary + (offset === 1 ? 2 : -2);
    } else width = 20;
  }

  const vht = elements.find((e) => e.id === IE.VHT_OPERATION);
  if (vht && vht.data.length >= 3) {
    const w = vht.data[0];
    const c0 = vht.data[1];
    const c1 = vht.data[2];
    if (w === 1) {
      if (c1 !== 0 && Math.abs(c1 - c0) === 8) [width, center] = [160, c1];
      else if (c1 !== 0 && Math.abs(c1 - c0) > 16) [width, center] = [160, null]; // 80+80: dos segmentos
      else [width, center] = [80, c0];
    } else if (w === 2) [width, center] = [160, c0];
    else if (w === 3) [width, center] = [160, null];
  }

  const he = elements.find((e) => e.id === IE.EXTENSION && e.ext === IE_EXT.HE_OPERATION);
  if (he && he.data.length >= 6) {
    const params = he.data[0] | (he.data[1] << 8) | (he.data[2] << 16);
    let p = 6; // parámetros (3) + color (1) + MCS básico (2)
    if (params & (1 << 14)) p += 3; // VHT Operation Information
    if (params & (1 << 15)) p += 1; // Max Co-Hosted BSSID Indicator
    if (params & (1 << 17) && he.data.length >= p + 5) {
      // 6 GHz Operation Information: canal principal, control, CCFS0, CCFS1, tasa mínima.
      const w = he.data[p + 1] & 0x03;
      const c0 = he.data[p + 2];
      const c1 = he.data[p + 3];
      width = [20, 40, 80, 160][w];
      center = w === 3 && c1 !== 0 ? c1 : c0;
    }
  }

  const eht = elements.find((e) => e.id === IE.EXTENSION && e.ext === IE_EXT.EHT_OPERATION);
  if (eht && eht.data.length >= 8 && eht.data[0] & 0x01) {
    // Parámetros (1) + MCS básico (4) + control (1), CCFS0, CCFS1.
    const w = eht.data[5] & 0x07;
    const c0 = eht.data[6];
    const c1 = eht.data[7];
    const mhz = [20, 40, 80, 160, 320][w] ?? null;
    if (mhz !== null && (width === null || mhz > width)) {
      width = mhz;
      center = mhz >= 160 && c1 !== 0 ? c1 : c0;
    }
  }

  return { widthMHz: width ?? 20, centerChannel: center };
}

/** Estándar más alto anunciado: 802.11be, ax, ac o n. Sin ninguno → null (se decide por el tipo de PHY). */
export function standardFrom(elements) {
  const has = (id, ext = null) => elements.some((e) => e.id === id && e.ext === ext);
  if (has(IE.EXTENSION, IE_EXT.EHT_CAPABILITIES)) return '802.11be';
  if (has(IE.EXTENSION, IE_EXT.HE_CAPABILITIES)) return '802.11ax';
  if (has(IE.VHT_CAPABILITIES)) return '802.11ac';
  if (has(IE.HT_CAPABILITIES)) return '802.11n';
  return null;
}

/**
 * Carga del BSS (IE 11), si el punto de acceso la anuncia.
 * @returns {{ stations: number, utilizationPercent: number }|null}  uso del canal: 0–255 → %
 */
export function bssLoadFrom(elements) {
  const e = elements.find((x) => x.id === IE.BSS_LOAD);
  if (!e || e.data.length < 3) return null;
  return { stations: u16(e.data, 0), utilizationPercent: Math.round((e.data[2] / 255) * 1000) / 10 };
}

/** Canal anunciado en DS Parameter Set (IE 3) o en HT Operation; null si no hay. */
export function announcedChannel(elements) {
  const ds = elements.find((e) => e.id === IE.DS_PARAMETER);
  if (ds && ds.data.length >= 1) return ds.data[0];
  const ht = elements.find((e) => e.id === IE.HT_OPERATION);
  if (ht && ht.data.length >= 1) return ht.data[0];
  return null;
}
