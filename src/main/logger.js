/**
 * Registro técnico para depuración (especificación §8).
 *
 * - Archivo: <userData>/logs/v-raptor.log, en UTF-8, una línea por evento.
 * - Rotación: al superar 1 MiB se renombra a v-raptor.1.log (se conserva uno anterior).
 * - Solo eventos técnicos (errores internos, caídas de procesos, fallas de base de datos).
 *   No se registran resultados de mediciones, IP públicas, SSID ni rutas elegidas por el usuario.
 * - Si el archivo no se puede escribir, el error se ignora: el registro nunca debe romper la app.
 *
 * No importa 'electron'.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

export const MAX_LOG_BYTES = 1024 * 1024;

/** Resume un error sin datos del usuario: nombre, código y stack recortado. */
export function describeError(err) {
  if (!err) return '';
  if (typeof err !== 'object') return String(err).slice(0, 500);
  const head = [err.name, err.code].filter(Boolean).join(' ');
  const stack = typeof err.stack === 'string' ? err.stack.split('\n').slice(0, 8).join(' | ') : String(err.message ?? '');
  return `${head ? `${head}: ` : ''}${stack}`.slice(0, 2000);
}

export function createLogger({ dir, now = () => new Date(), maxBytes = MAX_LOG_BYTES, echo = false }) {
  const file = path.join(dir, 'v-raptor.log');
  let ready = false;

  function write(level, scope, message, err) {
    const line = `${now().toISOString()} ${level.toUpperCase()} [${scope}] ${String(message).replace(/\s+/g, ' ')}${err ? ` — ${describeError(err)}` : ''}\n`;
    if (echo) (level === 'error' ? console.error : console.log)(line.trimEnd());
    try {
      if (!ready) {
        mkdirSync(dir, { recursive: true });
        ready = true;
      }
      try {
        if (statSync(file).size > maxBytes) renameSync(file, path.join(dir, 'v-raptor.1.log'));
      } catch {
        /* todavía no existe */
      }
      appendFileSync(file, line, 'utf8');
    } catch {
      /* el registro nunca debe interrumpir la aplicación */
    }
  }

  return {
    file,
    info: (scope, message) => write('info', scope, message),
    warn: (scope, message, err) => write('warn', scope, message, err),
    error: (scope, message, err) => write('error', scope, message, err),
  };
}
