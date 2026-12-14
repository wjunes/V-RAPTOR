/**
 * Formateo y lectura de valores. Funciones puras (sin DOM) para poder probarlas en Node.
 * Unidades: las velocidades se expresan siempre en Mbps (megabits por segundo, 10^6 bit/s).
 */
const LOCALE = 'es';

/** Decimales según magnitud: 2 por debajo de 10, 1 por debajo de 100, ninguno a partir de 100. */
export function formatMbps(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
  return new Intl.NumberFormat(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/**
 * Velocidad de enlace en bit/s → { value, unit } en Mbps o Gbps (decimal, 10^6 / 10^9).
 * Es la velocidad negociada por el adaptador, no un throughput medido.
 */
export function formatLinkSpeed(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return null;
  if (bps >= 1e9) {
    const g = bps / 1e9;
    return { value: new Intl.NumberFormat(LOCALE, { maximumFractionDigits: g % 1 === 0 ? 0 : 1 }).format(g), unit: 'Gbps' };
  }
  const m = bps / 1e6;
  return { value: new Intl.NumberFormat(LOCALE, { maximumFractionDigits: m >= 100 ? 1 : 2 }).format(m), unit: 'Mbps' };
}

export function formatMs(ms) {
  if (!Number.isFinite(ms)) return null;
  // Menos de 1 ms (ping y traceroute de Linux en la red local): dos cifras significativas,
  // para no mostrar "0". Windows nunca entrega tiempos menores a 1 ms.
  if (ms > 0 && ms < 1) return new Intl.NumberFormat(LOCALE, { maximumSignificantDigits: 2 }).format(ms);
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: ms < 10 ? 1 : 0 }).format(ms);
}

export function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(LOCALE, { timeStyle: 'medium' }).format(date);
}

export function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'medium' }).format(date);
}

/**
 * Lee una velocidad escrita por el usuario. Acepta coma o punto decimal.
 * Vacío = no declarada (null).
 * @returns {{ ok: true, value: number|null } | { ok: false, error: string }}
 */
export function parseSpeedInput(text, { min = 0.01, max = 100000 } = {}) {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d+([.,]\d+)?$/.test(trimmed)) return { ok: false, error: 'Ingrese un número, por ejemplo 300 o 7,5.' };
  const value = Number(trimmed.replace(',', '.'));
  if (value < min || value > max) {
    return { ok: false, error: `Debe estar entre ${formatMbps(min)} y ${formatMbps(max)} Mbps.` };
  }
  return { ok: true, value };
}

/** Valor para mostrar en un campo de texto (con coma decimal). */
export function speedToInput(value) {
  return value === null || value === undefined ? '' : String(value).replace('.', ',');
}

/** VLAN en rangos: [1, 2, 3, 10] → «1-3, 10». */
export function vlanRanges(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const out = [];
  let start = list[0];
  let prev = list[0];
  for (const v of [...list.slice(1), null]) {
    if (v === prev + 1) {
      prev = v;
      continue;
    }
    out.push(start === prev ? String(start) : `${start}-${prev}`);
    start = v;
    prev = v;
  }
  return out.join(', ');
}
