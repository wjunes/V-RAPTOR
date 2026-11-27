/**
 * Información de red en Linux (fase 11, §3.2).
 *
 * Produce el mismo snapshot normalizado que parse.js (Windows), para que la interfaz, el
 * panel, el diagnóstico guiado y la LAN no cambien.
 *
 * Fuentes (todas con LC_ALL=C, por safe-exec, salvo /sys y /etc/resolv.conf, que se leen con Node):
 *   ip -j link show · ip -j addr show · ip -j [-6] route show default        (obligatorias)
 *   /sys/class/net/<if>/{wireless,uevent,speed} y si el dispositivo es virtual
 *   resolvectl dns                         DNS por interfaz; sin él, /etc/resolv.conf
 *   nmcli -t -f GENERAL,CAPABILITIES,IP4,IP6 device show
 *                                          nombre del adaptador, red, velocidad Wi-Fi,
 *                                          conectividad según NetworkManager, DNS
 *   nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE device wifi list --rescan no
 *                                          datos del punto de acceso en uso (solo la fila "*")
 *
 * Velocidad Wi-Fi: CAPABILITIES.SPEED es la tasa que usa la placa en ese momento
 * (propiedad Bitrate de NetworkManager), equivalente a la de Windows. La columna RATE de la
 * lista de redes es el máximo que anuncia el punto de acceso y no se usa.
 * Sin nmcli no hay datos Wi-Fi, nombre de red ni conectividad según el sistema.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { ipv6Scope, isApipa, normalizeMac, prefixToMask } from './parse.js';

/* ---------- Intérpretes (funciones puras) ---------- */

/** Divide una línea de `nmcli -t` con varios campos: ':' separa y '\' escapa. */
export function splitTerse(line) {
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && i + 1 < line.length) cur += line[++i];
    else if (c === ':') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** "Link 2 (wlp2s0): 192.168.0.1 2001:db8::1%2#dns.ejemplo" → servidores sin %interfaz ni #nombre. */
const cleanServer = (s) => s.replace(/#.*$/, '').replace(/%.*$/, '');

/** Salida de `resolvectl dns`. @returns {{ global: string[], links: Map<number, string[]> }} */
export function parseResolvectlDns(text) {
  const out = { global: [], links: new Map() };
  for (const line of String(text ?? '').split('\n')) {
    let m = /^Global:\s*(.*)$/.exec(line.trim());
    if (m) {
      out.global = m[1].split(/\s+/).filter(Boolean).map(cleanServer);
      continue;
    }
    m = /^Link (\d+) \([^)]*\):\s*(.*)$/.exec(line.trim());
    if (m) out.links.set(Number(m[1]), m[2].split(/\s+/).filter(Boolean).map(cleanServer));
  }
  return out;
}

/** Servidores de /etc/resolv.conf. */
export function parseResolvConf(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => /^\s*nameserver\s+(\S+)/.exec(l)?.[1])
    .filter(Boolean)
    .map(cleanServer);
}

/** 127.0.0.53/54: resolvedor local de systemd-resolved (no son los servidores reales). */
export const isSystemdStub = (s) => s === '127.0.0.53' || s === '127.0.0.54';

/** "866 Mb/s" → 866000000. "unknown" → null. */
function parseNmSpeed(value) {
  const m = /^(\d+(?:\.\d+)?)\s*([kMG])b\/s$/.exec(String(value ?? '').trim());
  if (!m) return null;
  return Math.round(Number(m[1]) * { k: 1e3, M: 1e6, G: 1e9 }[m[2]]);
}

/** Conectividad de NetworkManager: "4 (full)" → nivel de la escala de V-RAPTOR. */
const NM_CONNECTIVITY = { 1: 'disconnected', 2: 'portal', 3: 'local-network', 4: 'internet' };
function parseNmConnectivity(value) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return NM_CONNECTIVITY[n] ?? null;
}

/**
 * Salida de `nmcli -t -f GENERAL,CAPABILITIES,IP4,IP6 device show` (todos los dispositivos).
 * En este modo los valores no se escapan: la clave termina en el primer ':'.
 * @returns {Map<string, object>} por nombre de interfaz
 */
export function parseNmcliDeviceShow(text) {
  const devices = new Map();
  for (const block of String(text ?? '').split(/\n\s*\n/)) {
    const f = {};
    const dns4 = [];
    const dns6 = [];
    for (const line of block.split('\n')) {
      const i = line.indexOf(':');
      if (i <= 0) continue;
      const key = line.slice(0, i);
      const value = line.slice(i + 1).trim();
      if (/^IP4\.DNS\[\d+\]$/.test(key)) dns4.push(value);
      else if (/^IP6\.DNS\[\d+\]$/.test(key)) dns6.push(cleanServer(value));
      else f[key] = value;
    }
    const name = f['GENERAL.DEVICE'];
    if (!name) continue;
    const connection = f['GENERAL.CONNECTION'];
    devices.set(name, {
      type: f['GENERAL.TYPE'] ?? null,
      description: [f['GENERAL.VENDOR'], f['GENERAL.PRODUCT']].filter((v) => v && v !== '--').join(' ') || null,
      connection: connection && connection !== '--' ? connection : null,
      speedBps: parseNmSpeed(f['CAPABILITIES.SPEED']),
      ipv4Connectivity: parseNmConnectivity(f['GENERAL.IP4-CONNECTIVITY']),
      ipv6Connectivity: parseNmConnectivity(f['GENERAL.IP6-CONNECTIVITY']),
      dns4,
      dns6,
    });
  }
  return devices;
}

/** Banda a partir de la frecuencia en MHz. */
export function bandFromMHz(mhz) {
  if (!Number.isFinite(mhz)) return null;
  if (mhz >= 2400 && mhz < 2500) return 2.4;
  if (mhz >= 4900 && mhz < 5925) return 5;
  if (mhz >= 5925 && mhz <= 7125) return 6;
  return null;
}

/**
 * Salida de `nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE device wifi list`.
 * Solo se conservan los puntos de acceso en uso: las redes vecinas no se guardan.
 * @returns {Map<string, object>} por nombre de interfaz
 */
export function parseNmcliWifiList(text) {
  const out = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.startsWith('*')) continue;
    const [, bssid, ssid, chan, freq, signal, device] = splitTerse(line);
    if (!device) continue;
    const freqMHz = Number.parseInt(freq, 10);
    out.set(device, {
      ssid: ssid || null,
      bssid: /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(bssid) ? bssid.toUpperCase() : null,
      channel: /^\d+$/.test(chan) ? Number(chan) : null,
      bandGHz: bandFromMHz(freqMHz),
      signalPercent: /^\d+$/.test(signal) ? Number(signal) : null,
    });
  }
  return out;
}

export function linuxConnectionType(link, sys) {
  if (sys?.wireless || sys?.devtype === 'wlan') return 'wifi';
  if (sys?.devtype === 'wwan') return 'mobile';
  if (sys?.devtype === 'bluetooth') return 'bluetooth';
  if (sys?.virtual) return 'virtual';
  if (link.link_type === 'ether') return 'ethernet';
  return 'other';
}

export function linuxAdapterStatus(link) {
  const flags = link.flags ?? [];
  if (!flags.includes('UP')) return 'disabled';
  if (link.operstate === 'NOTPRESENT') return 'not-present';
  if (link.operstate === 'UP' || (link.operstate === 'UNKNOWN' && flags.includes('LOWER_UP'))) return 'up';
  if (link.operstate === 'DOWN' || link.operstate === 'DORMANT' || link.operstate === 'LOWERLAYERDOWN' || !flags.includes('LOWER_UP')) return 'disconnected';
  return 'down';
}

function addressState(a) {
  if (a.dadfailed) return 'duplicate';
  if (a.tentative) return 'tentative';
  if (a.deprecated || a.preferred_life_time === 0) return 'deprecated';
  return 'preferred';
}

const CONNECTIVITY_ORDER = ['disconnected', 'portal', 'local-network', 'internet'];

/**
 * @param {object} raw  { links, addrs, routes4, routes6, sys, resolvectl, resolvConf, nmDevices, nmWifi, errors }
 * @param {{ collectedAt: string }} meta
 */
export function buildLinuxSnapshot(raw, { collectedAt }) {
  if (!Array.isArray(raw?.links) || !Array.isArray(raw?.addrs)) throw new TypeError('Formato de datos de red no reconocido');
  const errors = [...(raw.errors ?? [])];
  const nm = raw.nmDevices === null || raw.nmDevices === undefined ? null : parseNmcliDeviceShow(raw.nmDevices);
  const wifiByDevice = raw.nmWifi === null || raw.nmWifi === undefined ? new Map() : parseNmcliWifiList(raw.nmWifi);
  const resolved = raw.resolvectl === null || raw.resolvectl === undefined ? null : parseResolvectlDns(raw.resolvectl);
  const resolvConf = parseResolvConf(raw.resolvConf);
  const routes4 = raw.routes4 ?? [];
  const routes6 = raw.routes6 ?? [];

  const links = raw.links.filter((l) => l.link_type !== 'loopback');
  const adapters = links.map((link) => {
    const name = link.ifname;
    const sys = raw.sys?.[name] ?? {};
    const dev = nm?.get(name) ?? null;
    const status = linuxAdapterStatus(link);
    const type = linuxConnectionType(link, sys);
    const info = raw.addrs.find((a) => a.ifindex === link.ifindex)?.addr_info ?? [];

    const ipv4 = info
      .filter((a) => a.family === 'inet')
      .map((a) => ({
        address: a.local,
        prefixLength: a.prefixlen,
        mask: prefixToMask(a.prefixlen),
        origin: a.dynamic ? 'dhcp' : 'manual',
        state: addressState(a),
        apipa: isApipa(a.local),
      }));
    const ipv6 = info
      .filter((a) => a.family === 'inet6')
      .map((a) => {
        const scope = ipv6Scope(a.local);
        // Vínculo local: automática. Dinámica /128: DHCPv6. Otra dinámica: SLAAC (anuncio del router).
        const origin = scope === 'link-local' ? 'well-known' : a.dynamic ? (a.prefixlen === 128 ? 'dhcp' : 'router-advertisement') : 'manual';
        return { address: a.local, prefixLength: a.prefixlen, scope, origin, state: addressState(a) };
      });

    // DNS: resolvectl (por interfaz + globales) → NetworkManager → /etc/resolv.conf (en la interfaz activa, más abajo).
    let dns = { ipv4: [], ipv6: [] };
    const split = (list) => ({ ipv4: list.filter((s) => !s.includes(':')), ipv6: list.filter((s) => s.includes(':')) });
    if (resolved) {
      const servers = [...(resolved.links.get(link.ifindex) ?? [])];
      if (status === 'up') for (const g of resolved.global) if (!servers.includes(g)) servers.push(g);
      dns = split(servers);
    } else if (dev) dns = { ipv4: dev.dns4, ipv6: dev.dns6 };

    const sysSpeed = Number.isInteger(sys.speedMbps) && sys.speedMbps > 0 ? sys.speedMbps * 1e6 : null;
    const speed = type === 'wifi' ? (dev?.speedBps ?? null) : (sysSpeed ?? dev?.speedBps ?? null);
    const w = type === 'wifi' && status === 'up' ? wifiByDevice.get(name) : null;
    const mac = normalizeMac(link.address);

    return {
      index: link.ifindex,
      name,
      description: dev?.description ?? null,
      type,
      status,
      virtual: Boolean(sys.virtual),
      mac,
      linkSpeed: status === 'up' && speed ? { receiveBps: speed, transmitBps: speed } : null,
      dhcpV4: ipv4.length === 0 ? null : ipv4.some((a) => a.origin === 'dhcp'),
      ipv4,
      ipv6,
      gateways: {
        ipv4: routes4.filter((r) => r.dev === name && r.gateway).map((r) => r.gateway),
        ipv6: routes6.filter((r) => r.dev === name && r.gateway).map((r) => r.gateway),
      },
      dns,
      interfaceMetricV4: null, // concepto de Windows; en Linux la métrica es de la ruta
      profile: dev?.connection
        ? { name: dev.connection, category: null, ipv4Connectivity: dev.ipv4Connectivity, ipv6Connectivity: dev.ipv6Connectivity }
        : null,
      wifi: w ? { mac, ssid: w.ssid, bssid: w.bssid, signalPercent: w.signalPercent, rssiDbm: null, radioType: null, bandGHz: w.bandGHz, channel: w.channel, connected: true } : null,
    };
  });

  // Interfaz activa: ruta por defecto de menor métrica entre las interfaces conectadas (IPv4, si no IPv6).
  const up = new Map(adapters.filter((a) => a.status === 'up').map((a) => [a.name, a.index]));
  let primaryIndex = null;
  for (const routes of [routes4, routes6]) {
    const best = routes.filter((r) => up.has(r.dev)).sort((a, b) => (a.metric ?? 0) - (b.metric ?? 0))[0];
    if (best) {
      primaryIndex = up.get(best.dev);
      break;
    }
  }

  // Sin resolvectl ni NetworkManager: /etc/resolv.conf es global; se muestra en la interfaz activa.
  if (!resolved && !nm && primaryIndex !== null) {
    const primary = adapters.find((a) => a.index === primaryIndex);
    primary.dns = { ipv4: resolvConf.filter((s) => !s.includes(':')), ipv6: resolvConf.filter((s) => s.includes(':')) };
    if (resolvConf.length > 0 && resolvConf.every(isSystemdStub)) {
      errors.push('DNS: /etc/resolv.conf solo indica el resolvedor local de systemd (127.0.0.53); sin resolvectl no se pueden ver los servidores reales.');
    }
  }

  const rank = (a) => (a.index === primaryIndex ? 0 : 1) * 4 + (a.status === 'up' ? 0 : 2) + (a.virtual ? 1 : 0);
  adapters.sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));

  // Conectividad según NetworkManager: el mejor nivel informado por cualquier interfaz.
  const levels = adapters.flatMap((a) => (a.profile ? [a.profile.ipv4Connectivity, a.profile.ipv6Connectivity] : [])).filter(Boolean);
  const osConnectivity = levels.length ? CONNECTIVITY_ORDER[Math.max(...levels.map((l) => CONNECTIVITY_ORDER.indexOf(l)))] : null;

  const wifiUp = adapters.filter((a) => a.type === 'wifi' && a.status === 'up');
  let wifiUnavailable = null;
  if (wifiUp.length > 0 && wifiUp.every((a) => a.wifi === null)) {
    wifiUnavailable = raw.nmWifi === null || raw.nmWifi === undefined ? (raw.nmWifiError ?? 'nmcli no está disponible.') : 'NetworkManager no informó el punto de acceso en uso.';
  }

  return { collectedAt, primaryIndex, adapters, osConnectivity, notes: { wifiUnavailable, collectionErrors: errors } };
}

/* ---------- Recolección ---------- */

const RUN_TIMEOUT_MS = 10000;
const MAX_OUTPUT = 4 * 1024 * 1024;

/** Lectura de /sys con Node, sin procesos. Los archivos que no existen o no se pueden leer dan null. */
export function readSysNet(name, root = '/sys/class/net') {
  const dir = path.join(root, name);
  const read = (f) => {
    try {
      return readFileSync(path.join(dir, f), 'utf8').trim();
    } catch {
      return null; // p. ej. speed da EINVAL en Wi-Fi o sin enlace
    }
  };
  let virtual = false;
  try {
    virtual = realpathSync(dir).includes(`${path.sep}devices${path.sep}virtual${path.sep}`);
  } catch {
    /* sin datos */
  }
  const speed = Number.parseInt(read('speed') ?? '', 10);
  return {
    wireless: existsSync(path.join(dir, 'wireless')),
    devtype: /^DEVTYPE=(.+)$/m.exec(read('uevent') ?? '')?.[1] ?? null,
    virtual,
    speedMbps: Number.isInteger(speed) ? speed : null,
  };
}

/**
 * Ejecuta las herramientas y arma el objeto crudo para buildLinuxSnapshot.
 * @param {{ exec: { run: Function, hasTool: Function }, readSys?: Function, readResolvConf?: () => string|null }} deps
 */
export async function collectLinuxRaw({ exec, readSys = readSysNet, readResolvConf = () => readFileSync('/etc/resolv.conf', 'utf8') }) {
  if (!exec.hasTool('ip')) {
    throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'ip no está instalado. Instale el paquete «iproute2» (por ejemplo: sudo apt install iproute2).', detail: 'falta ip' });
  }
  const run = (tool, args) => exec.run(tool, args, { timeoutMs: RUN_TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT });
  const json = async (args) => {
    const r = await run('ip', args);
    if (r.exitCode !== 0) throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'El sistema no pudo entregar la información de red.', detail: `ip ${args.join(' ')}: ${r.stderr.trim().slice(0, 300) || `código ${r.exitCode}`}` });
    try {
      return JSON.parse(r.stdout || '[]');
    } catch {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La respuesta del sistema no tiene el formato esperado.', detail: `ip ${args.join(' ')}: JSON inválido` });
    }
  };
  /** Herramienta opcional: devuelve la salida o null, y anota el motivo. */
  const optional = async (tool, args, errors, missingText) => {
    if (!exec.hasTool(tool)) {
      if (missingText) errors.push(missingText);
      return { text: null, error: missingText };
    }
    try {
      const r = await run(tool, args);
      if (r.exitCode === 0) return { text: r.stdout, error: null };
      return { text: null, error: `${tool}: ${r.stderr.trim().slice(0, 200) || `código ${r.exitCode}`}` };
    } catch (err) {
      return { text: null, error: `${tool}: ${err.detail ?? err.message}` };
    }
  };

  const errors = [];
  const NM_MISSING = 'nmcli no está instalado (paquete «network-manager»): no hay datos Wi-Fi, nombre de la red ni conectividad según el sistema.';
  const [links, addrs, routes4, routes6, resolvectl, nmDevices, nmWifi] = await Promise.all([
    json(['-j', 'link', 'show']),
    json(['-j', 'addr', 'show']),
    json(['-j', 'route', 'show', 'default']),
    json(['-j', '-6', 'route', 'show', 'default']),
    optional('resolvectl', ['dns'], errors, null),
    optional('nmcli', ['-t', '-f', 'GENERAL,CAPABILITIES,IP4,IP6', 'device', 'show'], errors, NM_MISSING),
    optional('nmcli', ['-t', '-f', 'IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE', 'device', 'wifi', 'list', '--rescan', 'no'], [], NM_MISSING),
  ]);
  if (exec.hasTool('nmcli') && nmDevices.error) errors.push(`No se pudo consultar NetworkManager (${nmDevices.error}).`);

  let resolvConf = null;
  if (resolvectl.text === null) {
    try {
      resolvConf = readResolvConf();
    } catch {
      errors.push('DNS: no se pudo leer /etc/resolv.conf.');
    }
  }

  const sys = {};
  for (const l of links) if (l.link_type !== 'loopback') sys[l.ifname] = readSys(l.ifname);

  return { links, addrs, routes4, routes6, sys, resolvectl: resolvectl.text, resolvConf, nmDevices: nmDevices.text, nmWifi: nmWifi.text, nmWifiError: nmWifi.error, errors };
}
