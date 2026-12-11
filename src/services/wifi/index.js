/**
 * Captura de un escaneo Wi-Fi (fase 14, §3.1). Solo lectura: no se conecta ni cambia nada.
 *
 * Windows: wifi-scan.ps1 con Windows PowerShell vía safe-exec (-EncodedCommand, como
 * network-info.ps1). Linux: nmcli, que ya está en la lista permitida; primero con escaneo
 * nuevo y la columna BANDWIDTH, y si el sistema no lo permite, sin ellos (y se informa).
 * Devuelve el resultado normalizado de capture.js; quien lo llama decide qué guardar.
 */
import { readFileSync } from 'node:fs';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { encodeScript, readPowerShellError } from '../network-info/index.js';
import { emptyResult, NMCLI_FIELDS, NMCLI_FIELDS_NO_BANDWIDTH, parseNmcliScan, parseWlanApiScan } from './capture.js';

const SCRIPT_URL = new URL('../../platform/win32/wifi-scan.ps1', import.meta.url);
const WIN_TIMEOUT_MS = 45000; // compilar Add-Type (~2 s), escanear (4 s) y leer
const NMCLI_TIMEOUT_MS = 30000;
const MAX_OUTPUT = 4 * 1024 * 1024;

/**
 * @param {object} deps
 * @param {{ run: Function, hasTool: Function }} deps.exec
 * @param {string} [deps.platform]
 */
export function createWifiCapture({ exec, platform = process.platform }) {
  const encoded = platform === 'win32' ? encodeScript(readFileSync(SCRIPT_URL, 'utf8')) : null;

  async function captureWindows(signal) {
    const result = await exec.run('powershell', ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', encoded], { timeoutMs: WIN_TIMEOUT_MS, signal, maxOutputBytes: MAX_OUTPUT });
    if (result.exitCode !== 0) {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'Windows no pudo hacer el escaneo Wi-Fi.', detail: readPowerShellError(result.stderr) || `código de salida ${result.exitCode}` });
    }
    let raw;
    try {
      raw = JSON.parse(result.stdout.replace(/^﻿/, ''));
    } catch {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La respuesta de Windows no tiene el formato esperado.', detail: 'JSON inválido' });
    }
    try {
      return parseWlanApiScan(raw);
    } catch (err) {
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'La respuesta de Windows no tiene el formato esperado.', detail: err.message, cause: err });
    }
  }

  async function captureLinux(signal) {
    if (!exec.hasTool('nmcli')) {
      const out = emptyResult('nmcli');
      out.message = 'nmcli no está instalado (paquete «network-manager»): no se puede escanear.';
      return out;
    }
    const errors = [];
    const attempt = async (fields, rescan) => {
      const r = await exec.run('nmcli', ['-t', '-f', fields.join(','), 'device', 'wifi', 'list', '--rescan', rescan], { timeoutMs: NMCLI_TIMEOUT_MS, signal, maxOutputBytes: MAX_OUTPUT });
      if (r.exitCode !== 0) errors.push(`nmcli (--rescan ${rescan}, ${fields.includes('BANDWIDTH') ? 'con' : 'sin'} BANDWIDTH): ${r.stderr.trim().slice(0, 200) || `código ${r.exitCode}`}`);
      return r.exitCode === 0 ? r.stdout : null;
    };
    for (const fields of [NMCLI_FIELDS, NMCLI_FIELDS_NO_BANDWIDTH]) {
      const fresh = await attempt(fields, 'yes');
      if (fresh !== null) return parseNmcliScan(fresh, { fields, fresh: true, errors });
      const cached = await attempt(fields, 'no');
      if (cached !== null) return parseNmcliScan(cached, { fields, fresh: false, errors });
    }
    const out = emptyResult('nmcli');
    out.errors = errors;
    out.message = 'NetworkManager no entregó la lista de redes.';
    return out;
  }

  return {
    /**
     * @param {{ signal?: AbortSignal }} [opts]
     * @returns {Promise<ReturnType<typeof emptyResult>>}
     */
    async capture({ signal } = {}) {
      if (platform === 'win32') return captureWindows(signal);
      if (platform === 'linux') return captureLinux(signal);
      throw new VRaptorError(ErrorCode.PROCESS_FAILED, { message: 'El escaneo Wi-Fi solo está implementado para Windows y Linux.', detail: `plataforma: ${platform}` });
    },
  };
}
