/**
 * Relevamientos programados (fase 13, bloque 13.4; especificación §5.2). Funciones puras.
 *
 * - Solo mientras la app está abierta (M-D2): el temporizador vive en el proceso principal.
 * - Intervalo de 1 hora a 7 días y vigencia de hasta 90 días (M-D3). Vencida, se detiene sola.
 * - Antes de cada corrida, la verificación de red: este equipo tiene que estar conectado a una
 *   subred del alcance y el gateway de esa subred tiene que tener la MAC observada en el
 *   relevamiento de referencia. Si no coincide, la corrida se omite (no se releva otra red).
 * - No se superpone con otra prueba (se posterga) ni corre con batería (se omite esa vez).
 */
import { SCHEDULE_LIMITS } from '../../core/topology-model.js';
import { normalizeMac } from '../network-info/parse.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * Valida el intervalo y la vigencia de una programación nueva.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateScheduleTiming({ intervalMinutes, validUntil }, now) {
  const errors = [];
  const { minIntervalMinutes, maxIntervalMinutes, maxValidityDays } = SCHEDULE_LIMITS;
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < minIntervalMinutes || intervalMinutes > maxIntervalMinutes) {
    errors.push(`El intervalo tiene que ser de ${minIntervalMinutes / 60} hora(s) a ${maxIntervalMinutes / 60 / 24} días.`);
  }
  const until = Date.parse(validUntil);
  if (!Number.isFinite(until)) errors.push('Indique hasta cuándo vale la autorización.');
  else if (until <= now.getTime()) errors.push('La vigencia tiene que ser una fecha futura.');
  else if (until > now.getTime() + maxValidityDays * DAY) errors.push(`La vigencia puede ser de hasta ${maxValidityDays} días.`);
  else if (Number.isInteger(intervalMinutes) && until < now.getTime() + intervalMinutes * MINUTE) errors.push('Con esa vigencia no llega a hacerse ninguna corrida: el intervalo es más largo.');
  return { ok: errors.length === 0, errors };
}

/** Próxima corrida desde `from`, o null si ya no entra en la vigencia. */
export function nextRunAt(from, intervalMinutes, validUntil) {
  const next = new Date(from.getTime() + intervalMinutes * MINUTE);
  return next.getTime() <= Date.parse(validUntil) ? next.toISOString() : null;
}

/**
 * Qué hacer con una programación en este momento.
 * @returns {{ action: 'wait'|'expire'|'postpone'|'skip'|'run', reason?: string }}
 */
export function decideSchedule(schedule, { now, busy = false, onBattery = false }) {
  if (schedule.status !== 'active') return { action: 'wait' };
  if (Date.parse(schedule.validUntil) <= now.getTime()) return { action: 'expire', reason: 'Venció la vigencia de la autorización.' };
  if (!schedule.nextRunAt || Date.parse(schedule.nextRunAt) > now.getTime()) return { action: 'wait' };
  if (busy) return { action: 'postpone', reason: 'Hay otra prueba en curso: se hace cuando termine.' };
  if (onBattery) return { action: 'skip', reason: 'El equipo funciona con batería.' };
  return { action: 'run' };
}

/**
 * MAC del gateway observada en el relevamiento de referencia (reconstruido con snapshotRun):
 * la del primer gateway con MAC. null si no se observó ninguna.
 */
export function referenceGatewayMac(snapshot) {
  return snapshot.hosts.find((h) => h.gateway && h.mac)?.mac ?? null;
}

/**
 * Verificación de red antes de una corrida programada.
 * @param {object} o.analysis  analyzeScope del alcance programado con la red de hoy
 * @param {object} o.snapshot  información de red de este equipo
 * @param {object[]} o.neighbors  tabla de vecinos de hoy
 * @param {string|null} o.expectedGatewayMac
 * @returns {{ ok: boolean, reason: string|null, gateways: string[] }}
 */
export function checkNetwork({ analysis, snapshot, neighbors, expectedGatewayMac }) {
  const connected = analysis.entries.filter((e) => e.connected);
  if (!analysis.ok || connected.length === 0) return { ok: false, reason: 'Este equipo no está conectado a ninguna subred del alcance.', gateways: [] };
  const interfaces = new Set(connected.map((e) => e.interfaceName).filter(Boolean));
  // Solo con un alcance de 127.0.0.1 (admitido únicamente en las pruebas) no hay interfaz ni gateway.
  if (interfaces.size === 0) return expectedGatewayMac ? { ok: false, reason: 'No hay un gateway para comparar con el del relevamiento de referencia.', gateways: [] } : { ok: true, reason: null, gateways: [] };
  if (!expectedGatewayMac) return { ok: false, reason: 'La programación no tiene la MAC del gateway: no se puede verificar que es la misma red.', gateways: [] };
  const gatewayIps = new Set((snapshot?.adapters ?? []).filter((a) => a.status === 'up' && interfaces.has(a.name)).flatMap((a) => a.gateways?.ipv4 ?? []));
  if (gatewayIps.size === 0) return { ok: false, reason: 'La interfaz conectada al alcance no tiene gateway: no se puede verificar que es la misma red.', gateways: [] };
  const macs = [...new Set(neighbors.filter((n) => gatewayIps.has(n.ip)).map((n) => normalizeMac(n.mac)).filter(Boolean))];
  if (macs.length === 0) return { ok: false, reason: 'La tabla de vecinos no tiene la MAC del gateway: no se puede verificar que es la misma red.', gateways: [] };
  if (!macs.includes(normalizeMac(expectedGatewayMac))) return { ok: false, reason: 'El gateway tiene otra MAC que en el relevamiento de referencia: este equipo parece estar conectado a otra red.', gateways: macs };
  return { ok: true, reason: null, gateways: macs };
}
