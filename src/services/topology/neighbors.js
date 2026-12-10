/**
 * Tabla de vecinos del sistema (ARP en IPv4, NDP en IPv6): método pasivo del relevamiento.
 *
 * Leerla no genera tráfico. Después del barrido ICMP se vuelve a leer: los equipos del mismo
 * segmento que bloquean el ping igual responden ARP y quedan registrados (fase 12, §3.2).
 *
 * Windows: neighbors.ps1 (CIM MSFT_NetNeighbor). Linux: `ip -j neigh show`.
 * Los intérpretes son funciones puras, probadas con muestras reales.
 */
import { readFileSync } from 'node:fs';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { parseIp, formatIp, SPECIAL_RANGES, relation } from '../../core/cidr.js';
import { encodeScript, readPowerShellError } from '../network-info/index.js';
import { normalizeMac } from '../network-info/parse.js';

const SCRIPT_URL = new URL('../../platform/win32/neighbors.ps1', import.meta.url);
const TIMEOUT_MS = 20000;

/**
 * MSFT_NetNeighbor.State (documentación de Microsoft; verificado con Get-NetNeighbor):
 * 0 Unreachable, 1 Incomplete, 2 Probe, 3 Delay, 4 Stale, 5 Reachable, 6 Permanent, 7 TBD.
 */
const WIN_STATE = ['unreachable', 'incomplete', 'probe', 'delay', 'stale', 'reachable', 'permanent', 'unknown'];

/** Estados en los que la entrada tiene una MAC válida y el equipo respondió en algún momento. */
export const RESOLVED_STATES = Object.freeze(new Set(['reachable', 'stale', 'delay', 'probe', 'permanent']));

/** ¿MAC administrada localmente (bit 1 del primer octeto)? Así son las MAC aleatorias de teléfonos y portátiles. */
export function isLocallyAdministeredMac(mac) {
  const m = /^([0-9a-f]{2})/i.exec(String(mac ?? ''));
  return m ? (parseInt(m[1], 16) & 0x02) !== 0 : false;
}

function isUnicastMac(mac) {
  if (!mac || mac === '00:00:00:00:00:00' || mac === 'FF:FF:FF:FF:FF:FF') return false;
  return (parseInt(mac.slice(0, 2), 16) & 0x01) === 0;
}

function isMulticastOrBroadcastIp(ip) {
  if (ip.family === 4 && ip.value === 0xffffffffn) return true;
  const multicast = SPECIAL_RANGES.filter((s) => s.kind === 'multicast');
  return multicast.some((s) => relation(s.block, { family: ip.family, first: ip.value, last: ip.value }) === 'contains');
}

/**
 * Normaliza y filtra: solo direcciones unicast con MAC unicast y un estado resuelto.
 * @returns {Array<{ ip: string, family: 4|6, mac: string, macRandom: boolean, state: string, interfaceName: string|null, interfaceIndex: number|null }>}
 */
function normalize(entries) {
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    const ip = parseIp(e.address);
    if (!ip || isMulticastOrBroadcastIp(ip)) continue;
    const mac = normalizeMac(e.mac);
    if (!isUnicastMac(mac) || !RESOLVED_STATES.has(e.state)) continue;
    const text = formatIp(ip.family, ip.value);
    const key = `${e.interfaceIndex ?? e.interfaceName}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ip: text, family: ip.family, mac, macRandom: isLocallyAdministeredMac(mac), state: e.state, interfaceName: e.interfaceName ?? null, interfaceIndex: e.interfaceIndex ?? null });
  }
  return out;
}

/** JSON de neighbors.ps1 (schema 1) → entradas normalizadas. */
export function parseWindowsNeighbors(raw) {
  if (raw?.schema !== 1 || !Array.isArray(raw.neighbors)) throw new TypeError('Formato de la tabla de vecinos no reconocido');
  return normalize(
    raw.neighbors.map((n) => ({
      address: n.address,
      mac: n.mac,
      state: WIN_STATE[n.state] ?? 'unknown',
      interfaceName: n.alias || null,
      interfaceIndex: Number.isInteger(n.index) ? n.index : null,
    })),
  );
}

/**
 * Salida de `ip -j neigh show` → entradas normalizadas.
 * Estados de iproute2: REACHABLE, STALE, DELAY, PROBE, PERMANENT, NOARP, INCOMPLETE, FAILED, NONE.
 * Una entrada puede tener varios ("STALE", "ROUTER"…); se toma el primero que sea de estado.
 */
export function parseLinuxNeighbors(json) {
  if (!Array.isArray(json)) throw new TypeError('Formato de la tabla de vecinos no reconocido');
  const KNOWN = ['reachable', 'stale', 'delay', 'probe', 'permanent', 'noarp', 'incomplete', 'failed', 'none'];
  return normalize(
    json.map((n) => {
      const states = (Array.isArray(n.state) ? n.state : []).map((s) => String(s).toLowerCase());
      const state = states.find((s) => KNOWN.includes(s)) ?? 'unknown';
      return { address: n.dst, mac: n.lladdr, state: state === 'noarp' ? 'permanent' : state, interfaceName: n.dev ?? null, interfaceIndex: null };
    }),
  );
}

/**
 * Lector de la tabla de vecinos según la plataforma.
 * @param {{ exec: { run: Function, hasTool: Function }, platform?: string }} deps
 */
export function createNeighborReader({ exec, platform = process.platform }) {
  const encoded = platform === 'win32' ? encodeScript(readFileSync(SCRIPT_URL, 'utf8')) : null;

  return async function readNeighbors({ signal } = {}) {
    if (platform === 'win32') {
      const r = await exec.run('powershell', ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', encoded], { timeoutMs: TIMEOUT_MS, signal, maxOutputBytes: 4 * 1024 * 1024 });
      if (r.exitCode !== 0) {
        throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'Windows no pudo entregar la tabla de vecinos.', detail: readPowerShellError(r.stderr) || `código de salida ${r.exitCode}` });
      }
      let raw;
      try {
        raw = JSON.parse(r.stdout.replace(/^﻿/, ''));
      } catch {
        throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La tabla de vecinos no tiene el formato esperado.', detail: 'JSON inválido' });
      }
      return { entries: parseWindowsNeighbors(raw), errors: Array.isArray(raw.errors) ? raw.errors.map(String) : [] };
    }
    if (platform === 'linux') {
      if (!exec.hasTool('ip')) {
        throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'ip no está instalado. Instale el paquete «iproute2».', detail: 'falta ip' });
      }
      const r = await exec.run('ip', ['-j', 'neigh', 'show'], { timeoutMs: TIMEOUT_MS, signal, maxOutputBytes: 4 * 1024 * 1024 });
      if (r.exitCode !== 0) {
        throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'El sistema no pudo entregar la tabla de vecinos.', detail: r.stderr.trim().slice(0, 300) || `código de salida ${r.exitCode}` });
      }
      let json;
      try {
        json = JSON.parse(r.stdout.trim() || '[]');
      } catch {
        throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La tabla de vecinos no tiene el formato esperado.', detail: 'JSON inválido' });
      }
      return { entries: parseLinuxNeighbors(json), errors: [] };
    }
    throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La tabla de vecinos no está implementada en esta plataforma.', detail: `plataforma: ${platform}` });
  };
}
