/**
 * Interpretación de la información de red reportada por Windows.
 * Funciones puras: entrada = JSON crudo de network-info.ps1, salida = snapshot normalizado.
 *
 * Tablas de enums (documentación de Microsoft):
 * - MSFT_NetAdapter.State: 0 Unknown, 1 Present, 2 Started, 3 Disabled
 * - InterfaceOperationalStatus (IF_OPER_STATUS): 1 Up, 2 Down, 3 Testing, 4 Unknown, 5 Dormant, 6 NotPresent, 7 LowerLayerDown
 * - MediaConnectState: 0 Unknown, 1 Connected, 2 Disconnected
 * - NdisPhysicalMedium (NDIS_PHYSICAL_MEDIUM): 0 Unspecified, 1 WirelessLan, 8 WirelessWan, 9 Native802_11, 10 Bluetooth, 14 802.3, ...
 * - AddressFamily: 2 IPv4, 23 IPv6
 * - AddressState: 0 Invalid, 1 Tentative, 2 Duplicate, 3 Deprecated, 4 Preferred
 * - PrefixOrigin: 0 Other, 1 Manual, 2 WellKnown, 3 Dhcp, 4 RouterAdvertisement
 * - Dhcp: 0 Disabled, 1 Enabled
 * - MSFT_NetConnectionProfile.IPv4/IPv6Connectivity: 0 Disconnected, 1 NoTraffic, 2 Subnet, 3 LocalNetwork, 4 Internet
 * - NetworkCategory: 0 Public, 1 Private, 2 DomainAuthenticated
 */

const FAMILY = { 2: 'ipv4', 23: 'ipv6' };
const ADDRESS_STATE = ['invalid', 'tentative', 'duplicate', 'deprecated', 'preferred'];
const PREFIX_ORIGIN = ['other', 'manual', 'well-known', 'dhcp', 'router-advertisement'];
const CONNECTIVITY = ['disconnected', 'no-traffic', 'subnet', 'local-network', 'internet'];
const CATEGORY = ['public', 'private', 'domain'];

/** Servidores DNS IPv6 "de relleno" (fec0:0:0:ffff::1-3, RFC 3879 obsoleto) que Windows informa sin DNS IPv6 configurado. */
const PLACEHOLDER_DNS = new Set(['fec0:0:0:ffff::1', 'fec0:0:0:ffff::2', 'fec0:0:0:ffff::3']);

export function connectionType(adapter) {
  switch (adapter.ndisPhysicalMedium) {
    case 1:
    case 9:
      return 'wifi';
    case 14:
      return 'ethernet';
    case 10:
      return 'bluetooth';
    case 8:
      return 'mobile';
    default:
      return adapter.virtual || !adapter.hardwareInterface ? 'virtual' : 'other';
  }
}

export function adapterStatus(adapter) {
  if (adapter.state === 3) return 'disabled';
  if (adapter.operStatus === 6) return 'not-present';
  if (adapter.mediaConnectState === 2) return 'disconnected';
  if (adapter.operStatus === 1) return 'up';
  return 'down';
}

/** 'DCE9947B074F' o 'DC-E9-94-7B-07-4F' → 'DC:E9:94:7B:07:4F'. Inválido → null. */
export function normalizeMac(raw) {
  const hex = String(raw ?? '').replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) return null;
  return hex.toUpperCase().match(/../g).join(':');
}

export function prefixToMask(prefixLength) {
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > 32) return null;
  const bits = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return [24, 16, 8, 0].map((s) => (bits >>> s) & 255).join('.');
}

export function ipv6Scope(address) {
  const a = address.toLowerCase();
  if (a === '::1') return 'loopback';
  if (/^fe[89ab]/.test(a)) return 'link-local';
  if (/^f[cd]/.test(a)) return 'unique-local';
  if (/^[23]/.test(a)) return 'global';
  return 'other';
}

export function isApipa(ipv4) {
  return /^169\.254\./.test(ipv4);
}

/**
 * Interpreta `netsh wlan show interfaces` sin depender del idioma de Windows:
 * cada dato se reconoce por la forma de su valor (MAC, %, 802.11x, GHz) o por
 * etiquetas que no se traducen (SSID, BSSID, Rssi, GUID).
 * @returns {{ interfaces: Array<object>, message: string|null }}
 */
export function parseNetshWlan(text) {
  const out = { interfaces: [], message: null };
  if (typeof text !== 'string' || text.trim() === '') return out;

  const blocks = text.replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const fields = [];
    for (const line of block.split('\n')) {
      const i = line.indexOf(':');
      if (i <= 0) continue;
      fields.push({ label: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
    }
    if (!fields.some((f) => /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(f.value))) continue;

    const iface = { mac: null, ssid: null, bssid: null, signalPercent: null, rssiDbm: null, radioType: null, bandGHz: null, channel: null };
    for (const [i, { label, value }] of fields.entries()) {
      // Canal (fase 14): por la etiqueta en español o inglés; si no, el número que sigue a la banda
      // (el orden de netsh no depende del idioma).
      const isChannel = /^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 233 && (/^(canal|channel)$/i.test(label) || (i > 0 && /GHz$/i.test(fields[i - 1].value)));
      if (isChannel) {
        iface.channel = Number(value);
        continue;
      }
      const isMac = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value);
      if (isMac && /bssid/i.test(label)) iface.bssid = value.toUpperCase();
      else if (isMac && !iface.mac) iface.mac = normalizeMac(value);
      else if (label === 'SSID') iface.ssid = value;
      else if (/^rssi$/i.test(label) && /^-?\d+$/.test(value)) iface.rssiDbm = Number(value);
      else if (/^\d{1,3}\s*%$/.test(value)) iface.signalPercent = Number.parseInt(value, 10);
      else if (/^802\.11[a-z0-9]+$/i.test(value)) iface.radioType = value;
      else if (/^\d+([.,]\d+)?\s*GHz$/i.test(value)) iface.bandGHz = Number(value.replace(',', '.').replace(/\s*GHz$/i, ''));
    }
    iface.connected = iface.ssid !== null && iface.ssid !== '';
    out.interfaces.push(iface);
  }

  if (out.interfaces.length === 0) {
    out.message = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? null;
  }
  return out;
}

const byIndex = (rows, index) => (rows ?? []).filter((r) => r.index === index);

/**
 * Elige la interfaz por la que sale el tráfico hacia Internet: la que tiene ruta por defecto
 * con menor métrica efectiva (métrica de ruta + métrica de interfaz), como hace Windows.
 * Se prefiere IPv4; si no hay ruta IPv4, IPv6. Sin ruta por defecto → null.
 */
export function selectPrimaryIndex(raw, upIndexes) {
  for (const family of [2, 23]) {
    const candidates = (raw.routes ?? [])
      .filter((r) => r.family === family && upIndexes.has(r.index))
      .map((r) => {
        const ifMetric = (raw.ipInterfaces ?? []).find((i) => i.index === r.index && i.family === family)?.interfaceMetric ?? 0;
        return { index: r.index, metric: r.routeMetric + ifMetric };
      })
      .sort((a, b) => a.metric - b.metric);
    if (candidates.length > 0) return candidates[0].index;
  }
  return null;
}

/**
 * @param {object} raw  JSON de network-info.ps1 (schema 2)
 * @param {{ collectedAt: string }} meta
 */
export function buildSnapshot(raw, { collectedAt }) {
  if (raw?.schema !== 2 || !Array.isArray(raw.adapters)) throw new TypeError('Formato de datos de red no reconocido');

  const wlan = parseNetshWlan(raw.wlanText);

  const adapters = raw.adapters.map((a) => {
    const status = adapterStatus(a);
    const type = connectionType(a);
    const mac = normalizeMac(a.currentMac) ?? normalizeMac(a.permanentMac);
    const addrs = byIndex(raw.addresses, a.index).filter((x) => x.state !== 0);

    const ipv4 = addrs
      .filter((x) => x.family === 2)
      .map((x) => ({
        address: x.address,
        prefixLength: x.prefixLength,
        mask: prefixToMask(x.prefixLength),
        origin: PREFIX_ORIGIN[x.prefixOrigin] ?? 'other',
        state: ADDRESS_STATE[x.state] ?? 'invalid',
        apipa: isApipa(x.address),
      }));
    const ipv6 = addrs
      .filter((x) => x.family === 23)
      .map((x) => {
        const address = x.address.replace(/%\d+$/, '');
        return { address, prefixLength: x.prefixLength, scope: ipv6Scope(address), origin: PREFIX_ORIGIN[x.prefixOrigin] ?? 'other', state: ADDRESS_STATE[x.state] ?? 'invalid' };
      });

    const routes = byIndex(raw.routes, a.index);
    const dns = byIndex(raw.dns, a.index);
    const ipIf = byIndex(raw.ipInterfaces, a.index);
    const profile = byIndex(raw.profiles, a.index)[0];
    const wifi = type === 'wifi' ? (wlan.interfaces.find((w) => w.mac === mac) ?? null) : null;
    const dhcpV4 = ipIf.find((i) => i.family === 2)?.dhcp;

    return {
      index: a.index,
      name: a.name,
      description: a.description,
      type,
      status,
      virtual: Boolean(a.virtual),
      mac,
      linkSpeed: status === 'up' ? { receiveBps: a.receiveLinkSpeed || null, transmitBps: a.transmitLinkSpeed || null } : null,
      dhcpV4: dhcpV4 === undefined ? null : dhcpV4 === 1,
      ipv4,
      ipv6,
      gateways: {
        ipv4: routes.filter((r) => r.family === 2).map((r) => r.nextHop),
        ipv6: routes.filter((r) => r.family === 23).map((r) => r.nextHop.replace(/%\d+$/, '')),
      },
      dns: {
        ipv4: dns.filter((d) => d.family === 2).flatMap((d) => d.servers),
        ipv6: dns.filter((d) => d.family === 23).flatMap((d) => d.servers).filter((s) => !PLACEHOLDER_DNS.has(s.toLowerCase())),
      },
      interfaceMetricV4: ipIf.find((i) => i.family === 2)?.interfaceMetric ?? null,
      profile: profile
        ? {
            name: profile.name,
            category: CATEGORY[profile.category] ?? 'public',
            ipv4Connectivity: CONNECTIVITY[profile.ipv4Connectivity] ?? 'disconnected',
            ipv6Connectivity: CONNECTIVITY[profile.ipv6Connectivity] ?? 'disconnected',
          }
        : null,
      wifi,
    };
  });

  // Orden: activa primero, luego conectadas, físicas antes que virtuales, por nombre.
  const upIndexes = new Set(adapters.filter((a) => a.status === 'up').map((a) => a.index));
  const primaryIndex = selectPrimaryIndex(raw, upIndexes);
  const rank = (a) => (a.index === primaryIndex ? 0 : 1) * 4 + (a.status === 'up' ? 0 : 2) + (a.virtual ? 1 : 0);
  adapters.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));

  const wifiAdapters = adapters.filter((a) => a.type === 'wifi' && a.status === 'up');

  // Conectividad según Windows (NCSI): el mejor nivel informado por cualquier perfil, IPv4 o IPv6.
  const levels = (raw.profiles ?? []).flatMap((p) => [p.ipv4Connectivity, p.ipv6Connectivity]).filter((n) => Number.isInteger(n));
  const osConnectivity = CONNECTIVITY[Math.max(0, ...levels)] ?? 'disconnected';

  return {
    collectedAt,
    primaryIndex,
    adapters,
    osConnectivity,
    notes: {
      wifiUnavailable: wifiAdapters.length > 0 && wifiAdapters.every((a) => a.wifi === null) ? (wlan.message ?? 'Windows no entregó datos Wi-Fi.') : null,
      collectionErrors: Array.isArray(raw.errors) ? raw.errors.map(String) : [],
    },
  };
}
