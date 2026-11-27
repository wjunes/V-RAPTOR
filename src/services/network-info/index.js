/**
 * Servicio de información de red.
 *
 * Windows: ejecuta el script fijo network-info.ps1 con Windows PowerShell vía safe-exec
 * (-EncodedCommand: sin archivo temporal y sin depender de la política de ejecución)
 * y normaliza el resultado con parse.js.
 * Linux: ip, /sys, resolvectl y nmcli (linux.js), con el mismo snapshot normalizado.
 * Si se piden varios snapshots a la vez, comparten la misma ejecución.
 */
import { readFileSync } from 'node:fs';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { buildSnapshot } from './parse.js';
import { buildLinuxSnapshot, collectLinuxRaw } from './linux.js';

const SCRIPT_URL = new URL('../../platform/win32/network-info.ps1', import.meta.url);
const TIMEOUT_MS = 20000;

/** Quita comentarios y líneas vacías para acortar la línea de comandos. */
export function encodeScript(source) {
  const compact = source
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
    .join('\n');
  return Buffer.from(compact, 'utf16le').toString('base64');
}

/** PowerShell no interactivo escribe los errores en formato CLIXML; extrae el primer mensaje legible. */
export function readPowerShellError(stderr) {
  const text = String(stderr ?? '');
  const m = /<S S="Error">(.*?)<\/S>/.exec(text);
  const raw = m ? m[1] : text;
  return raw
    .replace(/_x000D__x000A_/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
    .slice(0, 300);
}

/**
 * @param {object} deps
 * @param {{ run: Function, hasTool?: Function }} deps.exec  safe-exec con 'powershell' (Windows) o 'ip', 'nmcli', 'resolvectl' (Linux)
 * @param {string} [deps.platform]
 * @param {() => Date} [deps.now]
 * @param {object} [deps.linuxDeps]  lectura de /sys y /etc/resolv.conf inyectables (pruebas)
 */
export function createNetworkInfoService({ exec, platform = process.platform, now = () => new Date(), linuxDeps = {} }) {
  const encoded = platform === 'win32' ? encodeScript(readFileSync(SCRIPT_URL, 'utf8')) : null;
  let inFlight = null;

  async function collectLinux() {
    const raw = await collectLinuxRaw({ exec, ...linuxDeps });
    try {
      return buildLinuxSnapshot(raw, { collectedAt: now().toISOString() });
    } catch (err) {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La respuesta del sistema no tiene el formato esperado.', detail: err.message, cause: err });
    }
  }

  async function collect() {
    if (platform === 'linux') return collectLinux();
    if (platform !== 'win32') {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, {
        message: 'La información de red solo está implementada para Windows y Linux en esta versión.',
        detail: `plataforma: ${platform}`,
      });
    }
    const result = await exec.run('powershell', ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', encoded], {
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: 4 * 1024 * 1024,
    });
    if (result.exitCode !== 0) {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, {
        message: 'Windows no pudo entregar la información de red.',
        detail: readPowerShellError(result.stderr) || `código de salida ${result.exitCode}`,
      });
    }
    let raw;
    try {
      raw = JSON.parse(result.stdout.replace(/^﻿/, ''));
    } catch {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La respuesta de Windows no tiene el formato esperado.', detail: 'JSON inválido' });
    }
    try {
      return buildSnapshot(raw, { collectedAt: now().toISOString() });
    } catch (err) {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La respuesta de Windows no tiene el formato esperado.', detail: err.message, cause: err });
    }
  }

  return {
    getSnapshot() {
      inFlight ??= collect().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
