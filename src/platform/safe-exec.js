/**
 * Ejecución controlada de procesos externos.
 *
 * Es el ÚNICO módulo autorizado a llamar a child_process.spawn.
 * - Solo ejecuta herramientas de una allowlist, por ruta absoluta (sin búsqueda en PATH).
 * - Nunca usa shell: los argumentos se pasan como vector, sin interpretación.
 * - Timeout obligatorio, límite de salida y cancelación mediante AbortSignal.
 * - Al cancelar, por timeout o al cerrar la app, termina el árbol completo de procesos
 *   (en Windows con taskkill /T /F; en Linux, el grupo de procesos) para no dejar huérfanos.
 *
 * Limitación conocida: si el proceso de V-RAPTOR muere de forma abrupta (p. ej. se mata
 * desde el Administrador de tareas), Windows no termina automáticamente a los hijos.
 * Resolverlo requiere Job Objects (API nativa); se evaluará si aparece en la práctica.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ErrorCode, VRaptorError } from '../core/errors.js';

const MAX_ARGS = 64;
const MAX_ARG_LENGTH = 16384; // el script de PowerShell codificado ocupa ~10 KB
const MAX_COMMAND_LINE = 30000; // Windows admite 32 767 caracteres en total
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;

/** Herramientas del sistema permitidas en Windows, resueltas desde %SystemRoot%. */
export function windowsSystemTools(systemRoot = process.env.SystemRoot || 'C:\\Windows') {
  const sys32 = path.win32.join(systemRoot, 'System32');
  return {
    ping: path.win32.join(sys32, 'PING.EXE'),
    tracert: path.win32.join(sys32, 'TRACERT.EXE'),
    powershell: path.win32.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  };
}

/**
 * Candidatos de cada herramienta de Linux, en orden de preferencia (fase 11, §3.1).
 * Rutas fijas: nunca se busca en PATH.
 */
export const LINUX_TOOL_CANDIDATES = Object.freeze({
  ip: ['/usr/sbin/ip', '/usr/bin/ip', '/sbin/ip'],
  ping: ['/usr/bin/ping', '/bin/ping'],
  traceroute: ['/usr/bin/traceroute', '/usr/sbin/traceroute'],
  nmcli: ['/usr/bin/nmcli'],
  resolvectl: ['/usr/bin/resolvectl'],
});

/**
 * Herramientas del sistema permitidas en Linux: para cada una, el primer candidato que exista.
 * Las que no están instaladas no se registran (quien las usa informa que faltan).
 * Se ejecutan con LC_ALL=C para que la salida no dependa del idioma del sistema.
 * @param {{ exists?: (p: string) => boolean }} [opts]
 */
export function linuxSystemTools({ exists = existsSync } = {}) {
  const tools = {};
  for (const [name, candidates] of Object.entries(LINUX_TOOL_CANDIDATES)) {
    const found = candidates.find((c) => exists(c));
    if (found) tools[name] = { path: found, env: { LC_ALL: 'C' } };
  }
  return tools;
}

/** iperf3 instalado por el paquete de la distribución (fase 11, §3.4); null si no está. */
export function linuxIperfPath({ exists = existsSync } = {}) {
  return exists('/usr/bin/iperf3') ? '/usr/bin/iperf3' : null;
}

/** Herramientas del sistema de la plataforma actual. */
export function systemTools(platform = process.platform) {
  if (platform === 'win32') return windowsSystemTools();
  if (platform === 'linux') return linuxSystemTools();
  return {};
}

function killTree(child, platform) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (platform === 'win32') {
    const taskkill = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL'); // grupo de procesos (spawn con detached: true)
    } catch {
      child.kill('SIGKILL');
    }
  }
}

function validateArgs(args) {
  if (!Array.isArray(args) || args.length > MAX_ARGS) {
    throw new VRaptorError(ErrorCode.INVALID_ARG, { detail: 'argumentos de proceso inválidos' });
  }
  let total = 0;
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.length > MAX_ARG_LENGTH || arg.includes('\0')) {
      throw new VRaptorError(ErrorCode.INVALID_ARG, { detail: 'argumento de proceso inválido' });
    }
    total += arg.length + 3;
  }
  if (total > MAX_COMMAND_LINE) {
    throw new VRaptorError(ErrorCode.INVALID_ARG, { detail: 'línea de comandos demasiado larga' });
  }
}

/**
 * Normaliza la definición de una herramienta.
 * Admite una ruta absoluta o { path, prefixArgs?, env? }. prefixArgs existe solo para que
 * las pruebas ejecuten simuladores con Node. env lo fija el main (p. ej. LC_ALL=C en Linux);
 * la interfaz nunca define ninguno de los dos.
 */
function toolSpec(name, spec) {
  const s = typeof spec === "string" ? { path: spec } : spec;
  if (!s || typeof s.path !== "string" || (!path.isAbsolute(s.path) && !path.win32.isAbsolute(s.path))) {
    throw new TypeError(`La herramienta ${name} debe tener ruta absoluta`);
  }
  const prefixArgs = s.prefixArgs ?? [];
  validateArgs(prefixArgs);
  return { path: s.path, prefixArgs, env: s.env ?? null };
}

/**
 * @param {object} opts
 * @param {Record<string, string | { path: string, prefixArgs?: string[], env?: object }>} opts.tools
 *        nombre lógico → ruta absoluta del ejecutable
 * @param {string} [opts.platform]
 */
export function createSafeExec({ tools, platform = process.platform }) {
  const allowlist = new Map();
  for (const [name, spec] of Object.entries(tools)) allowlist.set(name, toolSpec(name, spec));
  const running = new Set();

  /**
   * @param {string} tool   nombre lógico de la allowlist
   * @param {string[]} args
   * @param {object} opts
   * @param {number} opts.timeoutMs              obligatorio
   * @param {AbortSignal} [opts.signal]
   * @param {number} [opts.maxOutputBytes]
   * @param {(chunk: string) => void} [opts.onStdout]  salida incremental (progreso)
   * @returns {Promise<{ exitCode: number|null, stdout: string, stderr: string, durationMs: number }>}
   */
  function run(tool, args, { timeoutMs, signal, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES, onStdout } = {}) {
    const spec = allowlist.get(tool);
    if (!spec) return Promise.reject(new VRaptorError(ErrorCode.FORBIDDEN, { detail: `herramienta no permitida: ${tool}` }));
    try {
      validateArgs(args);
    } catch (err) {
      return Promise.reject(err);
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
      return Promise.reject(new VRaptorError(ErrorCode.INVALID_ARG, { detail: 'timeout de proceso inválido' }));
    }
    if (signal?.aborted) return Promise.reject(new VRaptorError(ErrorCode.CANCELLED));

    return new Promise((resolve, reject) => {
      const started = process.hrtime.bigint();
      const child = spawn(spec.path, [...spec.prefixArgs, ...args], {
        shell: false,
        env: spec.env ? { ...process.env, ...spec.env } : process.env,
        windowsHide: true,
        detached: platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      running.add(child);

      const stdout = [];
      const stderr = [];
      let outputBytes = 0;
      let settled = false;

      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn(value);
      };
      const abortWith = (error) => {
        killTree(child, platform);
        finish(reject, error);
      };
      const onAbort = () => abortWith(new VRaptorError(ErrorCode.CANCELLED));
      const timer = setTimeout(
        () => abortWith(new VRaptorError(ErrorCode.TIMEOUT, { detail: `${tool} superó ${timeoutMs} ms` })),
        timeoutMs,
      );
      signal?.addEventListener('abort', onAbort, { once: true });

      const collect = (target, isStdout) => (chunk) => {
        outputBytes += chunk.length;
        if (outputBytes > maxOutputBytes) {
          abortWith(new VRaptorError(ErrorCode.PROCESS_FAILED, { detail: `${tool}: salida excede el límite` }));
          return;
        }
        target.push(chunk);
        if (isStdout && onStdout) onStdout(chunk.toString('utf8'));
      };
      child.stdout.on('data', collect(stdout, true));
      child.stderr.on('data', collect(stderr, false));

      child.on('error', (err) => {
        running.delete(child);
        finish(reject, new VRaptorError(ErrorCode.PROCESS_FAILED, { detail: `${tool}: ${err.code ?? 'error al iniciar'}`, cause: err }));
      });
      child.on('close', (exitCode) => {
        running.delete(child);
        finish(resolve, {
          exitCode,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          durationMs: Number(process.hrtime.bigint() - started) / 1e6,
        });
      });
    });
  }

  /** Termina todos los procesos en curso (se usa al cerrar la aplicación). */
  function killAll() {
    for (const child of running) killTree(child, platform);
    running.clear();
  }

  /**
   * Registra o reemplaza una herramienta elegida por el usuario (p. ej. iperf3).
   * Quien llama debe verificar antes que el ejecutable sea la herramienta esperada.
   */
  function setTool(name, spec) {
    if (spec === null) allowlist.delete(name);
    else allowlist.set(name, toolSpec(name, spec));
  }

  return { run, killAll, setTool, hasTool: (name) => allowlist.has(name), runningCount: () => running.size };
}
