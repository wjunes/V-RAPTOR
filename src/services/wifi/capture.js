/**
 * Escaneo Wi-Fi: intérpretes de cada fuente (fase 14, §3.1). Funciones puras.
 *
 * Fuentes:
 * - 'wlanapi': JSON de wifi-scan.ps1 (WlanScan + WlanGetNetworkBssList), escaneo nuevo, dBm e IE.
 * - 'netsh':   `netsh wlan show networks mode=bssid` (respaldo si Add-Type no está disponible):
 *              lo último que escaneó Windows, señal en %, sin ancho de canal; etiquetas traducidas.
 * - 'nmcli':   `nmcli -t -f … device wifi list` en Linux; señal en %.
 *
 * Todas entregan el mismo resultado normalizado (ver `emptyResult` y `bssRecord`).
 */
import { parseNetshWlan } from '../network-info/parse.js';
import { splitTerse } from '../network-info/linux.js';
import { announcedChannel, bssLoadFrom, channelWidthFrom, securityFrom, splitElements, standardFrom } from './ie.js';

/* ---------- Canales y bandas ---------- */

/** Banda ('2.4', '5' o '6') a partir de la frecuencia en MHz; null si no es Wi-Fi conocida. */
export function bandOf(mhz) {
  if (!Number.isFinite(mhz)) return null;
  if (mhz >= 2400 && mhz < 2500) return '2.4';
  if (mhz >= 5150 && mhz < 5925) return '5';
  if (mhz >= 5925 && mhz <= 7125) return '6';
  return null;
}

/** Canal a partir de la frecuencia del canal principal en MHz (IEEE 802.11-2020, anexo E). */
export function channelOf(mhz) {
  if (!Number.isFinite(mhz)) return null;
  if (mhz === 2484) return 14;
  if (mhz >= 2412 && mhz <= 2472) return (mhz - 2407) / 5;
  if (mhz === 5935) return 2;
  if (mhz >= 5955 && mhz <= 7115) return (mhz - 5950) / 5;
  if (mhz >= 5150 && mhz < 5925) return (mhz - 5000) / 5;
  return null;
}

/** Frecuencia del canal principal en MHz, a partir de la banda y el canal. */
export function frequencyOf(band, channel) {
  if (!Number.isInteger(channel)) return null;
  if (band === '2.4') return channel === 14 ? 2484 : 2407 + 5 * channel;
  if (band === '5') return 5000 + 5 * channel;
  if (band === '6') return channel === 2 ? 5935 : 5950 + 5 * channel;
  return null;
}

/* ---------- Resultado normalizado ---------- */

/**
 * @param {'wlanapi'|'netsh'|'nmcli'} source
 * @returns {{ source: string, fresh: boolean, interfaces: object[], bss: object[], message: string|null, errors: string[] }}
 *   fresh = el sistema escaneó en este momento (si no, son los últimos resultados que guardó).
 */
export function emptyResult(source) {
  return { source, fresh: false, interfaces: [], bss: [], message: null, errors: [] };
}

/** Un BSSID visto. Los campos que la fuente no entrega quedan en null. */
export function bssRecord(fields) {
  return {
    interface: null,
    ssid: null,
    hidden: false,
    bssid: null,
    rssiDbm: null,
    signalPercent: null,
    frequencyMHz: null,
    band: null,
    channel: null,
    widthMHz: null,
    centerChannel: null,
    security: null, // { protocol, auth, ciphers: string[]|null }
    standard: null,
    stations: null,
    utilizationPercent: null,
    connected: false,
    ...fields,
  };
}

/** Bytes del SSID → texto; vacío o todo ceros = red oculta. Si no es UTF-8 válido, se muestra en hexadecimal. */
export function decodeSsid(bytes) {
  if (bytes.length === 0 || bytes.every((b) => b === 0)) return { ssid: null, hidden: true };
  try {
    return { ssid: new TextDecoder('utf-8', { fatal: true }).decode(bytes), hidden: false };
  } catch {
    return { ssid: `0x${Buffer.from(bytes).toString('hex')}`, hidden: false };
  }
}

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const normBssid = (s) => {
  const v = String(s ?? '').trim().toUpperCase().replace(/-/g, ':');
  return MAC_RE.test(v) ? v : null;
};

/** BSSID a los que está conectado este equipo, según `netsh wlan show interfaces`. */
function connectedBssids(interfacesText) {
  return new Set(parseNetshWlan(interfacesText).interfaces.filter((i) => i.connected && i.bssid).map((i) => i.bssid));
}

/* ---------- Windows: API nativa ---------- */

/** dot11_phy_type → estándar, para cuando el BSS no anuncia HT/VHT/HE/EHT. */
const PHY_STANDARD = { 4: '802.11a', 5: '802.11b', 6: '802.11g', 7: '802.11n', 8: '802.11ac', 10: '802.11ax', 11: '802.11be' };

/** WLAN_INTERFACE_STATE: 0 = no lista (placa apagada o sin controlador). */
const NOT_READY = 0;

/** Códigos de error de Win32 que devuelve wlanapi. */
export function wlanErrorText(code) {
  if (code === 5) {
    return 'Windows negó el acceso a los datos Wi-Fi (código 5). En Windows 11 puede requerir el permiso de ubicación: Configuración > Privacidad y seguridad > Ubicación > «Permitir que las aplicaciones de escritorio accedan a la ubicación».';
  }
  if (code === 1062) return 'El servicio «Configuración automática de WLAN» no está en ejecución (código 1062).';
  if (code === 21) return 'La placa Wi-Fi no está lista: puede estar apagada o en modo avión (código 21).';
  return `wlanapi devolvió el código ${code}.`;
}

/**
 * JSON de wifi-scan.ps1 (schema 1) con source 'wlanapi'.
 * @param {object} raw
 */
export function parseWlanApiScan(raw) {
  if (!raw || raw.schema !== 1) throw new TypeError('Formato de escaneo Wi-Fi desconocido.');
  if (raw.source === 'netsh') return parseNetshNetworks(raw.networksText, { interfacesText: raw.interfacesText, errors: raw.errors });

  const out = emptyResult('wlanapi');
  out.errors = [...(raw.errors ?? [])];
  const connected = connectedBssids(raw.interfacesText);
  const ifaces = raw.interfaces ?? [];

  for (const f of ifaces) {
    const iface = { id: f.Guid, description: f.Description ?? null, scanned: f.ScanCode === 0, error: null };
    if (f.State === NOT_READY) iface.error = 'La placa Wi-Fi no está lista: puede estar apagada o en modo avión.';
    else if (f.ListCode !== 0) iface.error = wlanErrorText(f.ListCode);
    else if (f.ScanCode !== 0) iface.error = `${wlanErrorText(f.ScanCode)} Se muestran los últimos resultados que guardó Windows.`;
    out.interfaces.push(iface);
    if (f.ListCode !== 0) continue;

    for (const e of f.Entries ?? []) {
      const ies = splitElements(new Uint8Array(Buffer.from(e.Ies ?? '', 'base64')));
      const frequencyMHz = Number.isFinite(e.FreqKHz) && e.FreqKHz > 0 ? Math.round(e.FreqKHz / 1000) : null;
      const channel = channelOf(frequencyMHz) ?? announcedChannel(ies);
      const { widthMHz, centerChannel } = channelWidthFrom(ies, channel);
      const load = bssLoadFrom(ies);
      const bssid = normBssid(e.Bssid);
      out.bss.push(
        bssRecord({
          interface: f.Guid,
          ...decodeSsid(new Uint8Array(Buffer.from(e.Ssid ?? '', 'base64'))),
          bssid,
          rssiDbm: Number.isInteger(e.Rssi) && e.Rssi < 0 ? e.Rssi : null,
          signalPercent: Number.isInteger(e.Quality) ? e.Quality : null,
          frequencyMHz,
          band: bandOf(frequencyMHz),
          channel,
          widthMHz,
          centerChannel,
          security: securityFrom(ies, e.Cap),
          standard: standardFrom(ies) ?? PHY_STANDARD[e.Phy] ?? null,
          stations: load?.stations ?? null,
          utilizationPercent: load?.utilizationPercent ?? null,
          connected: bssid !== null && connected.has(bssid),
        }),
      );
    }
  }

  out.fresh = out.interfaces.some((i) => i.scanned);
  if (ifaces.length === 0) {
    out.message = out.errors.length ? 'Windows no pudo leer los datos Wi-Fi.' : 'Windows no informa ninguna placa Wi-Fi en este equipo.';
  } else if (!ifaces.some((f) => f.ListCode === 0)) {
    out.message = out.interfaces.map((i) => i.error).join(' ');
  }
  return out;
}

/* ---------- Windows: netsh (respaldo) ---------- */

/** Seguridad a partir de los textos de netsh o nmcli (autenticación y cifrado). */
export function securityFromText(auth, cipher) {
  const a = String(auth ?? '');
  const c = String(cipher ?? '');
  const all = `${a} ${c}`;
  const enterprise = /enterprise|empresa|802\.1x/i.test(a);
  const personal = /personal|psk|sae/i.test(a);
  let protocol;
  if (/wep/i.test(all)) protocol = 'wep';
  else if (/owe/i.test(a)) protocol = 'owe';
  else if (/wpa3/i.test(a) && /wpa2/i.test(a)) protocol = 'wpa2/wpa3';
  else if (/wpa3/i.test(a)) protocol = 'wpa3';
  else if (/wpa2/i.test(a)) protocol = 'wpa2';
  else if (/wpa/i.test(a)) protocol = 'wpa';
  else if (/ccmp|gcmp|tkip/i.test(c)) protocol = null; // cifrado sin protocolo reconocible: no se afirma
  else protocol = 'open';
  const ciphers = c ? [...new Set(c.match(/CCMP-256|GCMP-256|CCMP|GCMP|TKIP|WEP/gi) ?? [])].map((x) => x.toUpperCase()).sort() : null;
  return { protocol, auth: protocol === 'open' || protocol === 'wep' ? null : enterprise ? 'enterprise' : personal ? 'personal' : null, ciphers };
}

/**
 * `netsh wlan show networks mode=bssid`, sin depender del idioma: los bloques se reconocen
 * por «SSID n :» y «BSSID n :» (no se traducen); dentro de cada bloque, por la posición
 * (tipo de red, autenticación, cifrado) y por la forma del valor (%, 802.11x, GHz, número).
 */
export function parseNetshNetworks(text, { interfacesText = null, errors = [] } = {}) {
  const out = emptyResult('netsh');
  out.errors = [...errors];
  const connected = connectedBssids(interfacesText);
  if (typeof text !== 'string' || text.trim() === '') {
    out.message = 'Windows no entregó la lista de redes.';
    return out;
  }

  let ssidBlock = null;
  let current = null;
  let sawBss = false;
  const flush = () => {
    if (current) out.bss.push(current);
    current = null;
  };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const i = raw.indexOf(':');
    if (i <= 0) continue;
    const label = raw.slice(0, i).trim();
    const value = raw.slice(i + 1).trim();
    if (/^SSID \d+$/.test(label)) {
      flush();
      ssidBlock = { ssid: value === '' ? null : value, fields: [] };
      continue;
    }
    if (!ssidBlock) continue;
    if (/^BSSID \d+$/.test(label)) {
      flush();
      sawBss = true;
      const [, auth, cipher] = ssidBlock.fields;
      const bssid = normBssid(value);
      current = bssRecord({ ssid: ssidBlock.ssid, hidden: ssidBlock.ssid === null, bssid, security: securityFromText(auth, cipher), connected: bssid !== null && connected.has(bssid) });
      current._afterLoad = false;
      continue;
    }
    if (!current) {
      ssidBlock.fields.push(value);
      continue;
    }
    if (value === '') {
      current._afterLoad = true; // encabezado «Carga Bss» / «Bss Load»
      continue;
    }
    if (current._afterLoad) {
      const util = /^\d+\s*\((\d+(?:[.,]\d+)?)\s*%\)$/.exec(value);
      if (util) current.utilizationPercent = Number(util[1].replace(',', '.'));
      else if (/^\d+$/.test(value) && current.stations === null) current.stations = Number(value);
      continue;
    }
    if (/^\d{1,3}\s*%$/.test(value)) current.signalPercent = Number.parseInt(value, 10);
    else if (/^802\.11[a-z0-9]+$/i.test(value)) current.standard = value.toLowerCase().replace(/^802\.11/, '802.11');
    else if (/^\d+([.,]\d+)?\s*GHz$/i.test(value)) {
      const g = Number(value.replace(',', '.').replace(/\s*GHz$/i, ''));
      current.band = g === 2.4 ? '2.4' : g === 5 ? '5' : g === 6 ? '6' : null;
    } else if (/^\d+$/.test(value) && current.channel === null) current.channel = Number(value);
  }
  flush();
  for (const b of out.bss) {
    delete b._afterLoad;
    if (b.band === null && b.channel !== null) b.band = b.channel <= 14 ? '2.4' : null;
    b.frequencyMHz = frequencyOf(b.band, b.channel);
  }
  if (!sawBss) out.message = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0 && !l.includes(':')) ?? null;
  return out;
}

/* ---------- Linux: nmcli ---------- */

export const NMCLI_FIELDS = Object.freeze(['IN-USE', 'BSSID', 'SSID', 'CHAN', 'FREQ', 'BANDWIDTH', 'SIGNAL', 'SECURITY', 'DEVICE']);
export const NMCLI_FIELDS_NO_BANDWIDTH = Object.freeze(NMCLI_FIELDS.filter((f) => f !== 'BANDWIDTH'));

/**
 * Salida de `nmcli -t -f <campos> device wifi list`.
 * @param {string} text
 * @param {{ fields?: readonly string[], fresh?: boolean, errors?: string[] }} [opts]
 */
/** SECURITY de nmcli («WPA1 WPA2», «WPA2 802.1X», «WPA3», «OWE», «WEP», vacío = abierta). No informa el cifrado. */
export function nmcliSecurity(text) {
  const sec = String(text ?? '').trim();
  if (sec === '' || sec === '--') return { protocol: 'open', auth: null, ciphers: null };
  const { protocol } = securityFromText(sec.replace(/WPA1/g, 'WPA'), '');
  const wpaFamily = ['wpa', 'wpa2', 'wpa3', 'wpa2/wpa3'].includes(protocol);
  return { protocol, auth: wpaFamily ? (/802\.1X/i.test(sec) ? 'enterprise' : 'personal') : null, ciphers: null };
}

export function parseNmcliScan(text, { fields = NMCLI_FIELDS, fresh = false, errors = [] } = {}) {
  const out = emptyResult('nmcli');
  out.fresh = fresh;
  out.errors = [...errors];
  const devices = new Set();
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue;
    const parts = splitTerse(line);
    if (parts.length !== fields.length) continue;
    const f = Object.fromEntries(fields.map((k, i) => [k, parts[i]]));
    const freq = Number.parseInt(f.FREQ, 10);
    const frequencyMHz = Number.isFinite(freq) ? freq : null;
    const width = Number.parseInt(f.BANDWIDTH ?? '', 10);
    const sec = (f.SECURITY ?? '').trim();
    const hidden = f.SSID === '' || f.SSID === '--';
    devices.add(f.DEVICE);
    out.bss.push(
      bssRecord({
        interface: f.DEVICE || null,
        ssid: hidden ? null : f.SSID,
        hidden,
        bssid: normBssid(f.BSSID),
        signalPercent: /^\d+$/.test(f.SIGNAL) ? Number(f.SIGNAL) : null,
        frequencyMHz,
        band: bandOf(frequencyMHz),
        channel: /^\d+$/.test(f.CHAN) ? Number(f.CHAN) : channelOf(frequencyMHz),
        widthMHz: Number.isFinite(width) && width > 0 ? width : null,
        security: nmcliSecurity(sec),
        connected: f['IN-USE'] === '*',
      }),
    );
  }
  out.interfaces = [...devices].filter(Boolean).map((d) => ({ id: d, description: d, scanned: fresh, error: null }));
  return out;
}
