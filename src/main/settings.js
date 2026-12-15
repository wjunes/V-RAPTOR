/**
 * Configuración de la aplicación, persistida en userData/settings.json.
 *
 * - Esquema cerrado: solo se guardan claves conocidas y validadas.
 * - Escritura atómica (archivo temporal + rename) para no corromper el archivo.
 * - Si el archivo está dañado, se conserva como settings.json.corrupt y se usan valores por defecto.
 *
 * No importa 'electron'.
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { boolean, integer, nullable, number, object, oneOf, optional, string } from '../core/validation.js';

export const THEMES = Object.freeze(['system', 'light', 'dark']);

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',
  /** Velocidad contratada declarada por el usuario (Mbps). null = no declarada. */
  contractedDownloadMbps: null,
  contractedUploadMbps: null,
  /** Fecha (ISO) en que el usuario aceptó las condiciones de M-Lab. Solo la modifica internet:setConsent. */
  mlabConsentAt: null,
  /** Ruta de iperf3 elegida por el usuario con el diálogo nativo. Solo la modifica lan:chooseIperf. */
  iperf3Path: null,
  /** Notificación del sistema cuando un relevamiento programado detecta cambios (fase 13, M-D5). */
  monitorNotifications: true,
  /** «Elaborado por» de la portada del informe para el cliente (fase 14). null = no se muestra. */
  reportAuthor: null,
  /** Días tras los que una ubicación por la tabla de reenvío (SNMP) se considera histórica (fase 15, N-D7). */
  fdbStaleDays: 7,
});

const speed = () => nullable(number({ min: 0.01, max: 100000 }));
/** Texto de una línea, sin caracteres de control; vacío = null. */
const author = () => (v, p) => {
  if (v === null) return null;
  const s = string({ maxLength: 120, pattern: /^[^\u0000-\u001f\u007f]*$/ })(v, p).trim();
  return s === '' ? null : s;
};
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * Rutas de iperf3 admitidas en disco: en Windows, C:\...\x.exe; en Linux, una ruta absoluta
 * POSIX sin segmentos "." ni ".." (fase 11, §3.4). La ruta siempre viene del diálogo nativo.
 */
export function iperfPathPattern(platform = process.platform) {
  return platform === 'linux' ? /^(\/(?!\.{1,2}(\/|$))[^/]+)+$/ : /^[a-zA-Z]:\\.+\.exe$/i;
}

/** Validador de una actualización parcial desde la interfaz (settings:update). */
export const validateSettingsPatch = object({
  theme: optional(oneOf(THEMES)),
  contractedDownloadMbps: optional(speed()),
  contractedUploadMbps: optional(speed()),
  monitorNotifications: optional(boolean()),
  reportAuthor: optional(author()),
  fdbStaleDays: optional(integer({ min: 1, max: 90 })),
});

/** Validador de todas las claves, incluidas las internas (para leer el archivo). */
const validateStored = object({
  theme: optional(oneOf(THEMES)),
  contractedDownloadMbps: optional(speed()),
  contractedUploadMbps: optional(speed()),
  mlabConsentAt: optional(nullable(string({ maxLength: 30, pattern: ISO_DATE }))),
  iperf3Path: optional(nullable(string({ maxLength: 1024, pattern: iperfPathPattern() }))),
  monitorNotifications: optional(boolean()),
  reportAuthor: optional(author()),
  fdbStaleDays: optional(integer({ min: 1, max: 90 })),
});

/** Valida un archivo leído de disco: descarta claves inválidas en lugar de fallar entero. */
function sanitize(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!Object.hasOwn(raw, key)) continue;
    try {
      const v = validateStored({ [key]: raw[key] });
      if (Object.hasOwn(v, key)) out[key] = v[key];
    } catch {
      /* clave inválida: se mantiene el valor por defecto */
    }
  }
  return out;
}

export function createSettingsStore({ filePath, onChange = () => {} }) {
  let current = load();

  function load() {
    if (!existsSync(filePath)) return { ...DEFAULT_SETTINGS };
    try {
      return sanitize(JSON.parse(readFileSync(filePath, 'utf8')));
    } catch {
      try {
        renameSync(filePath, `${filePath}.corrupt`);
      } catch {
        /* sin permiso para renombrar: se sobrescribirá en el próximo guardado */
      }
      return { ...DEFAULT_SETTINGS };
    }
  }

  function persist(data) {
    mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }

  return {
    get: () => ({ ...current }),
    /** @param {object} patch  ya validado con validateSettingsPatch */
    update(patch) {
      const next = { ...current, ...patch };
      persist(next);
      const previous = current;
      current = next;
      onChange(next, previous);
      return { ...current };
    },
  };
}
