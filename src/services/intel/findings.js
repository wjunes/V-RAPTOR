/**
 * Hallazgos de un equipo leído (fase 15, bloque 15.4; especificación §6.1). Función pura sobre el
 * modelo unificado. Tienen la forma de los hallazgos de Seguridad (services/topology/security.js:
 * regla, huella, evidencias, severidad, certeza, impacto, recomendación y limitaciones); se suman a
 * la pestaña de Seguridad en 15.6.3 (security.js, intelFindings).
 *
 * Los de un solo equipo:
 * - errores o descartes por encima del 1 % de los paquetes en una interfaz activa;
 * - dúplex medio en un enlace de 100 Mb/s o más;
 * - puertos troncales activos sin vecino LLDP ni CDP.
 * Solo sobre lo leído por SNMP (15.9.3.1): una interfaz que solo vio la API, o un dato que completó
 * la API, no da hallazgos todavía (el análisis de lo leído por API es de 15.10).
 * El de dos equipos (velocidades distintas en las dos puntas de un enlace LLDP) necesita la
 * correlación entre equipos: sale de la discrepancia `link-speed-mismatch` (security.js, 15.6.3).
 */
import { localDay } from '../../core/dates.js';
import { ERROR_RATE_THRESHOLD, MIN_PACKETS, errorRates } from './interfaces.js';

export const INTEL_RULES = Object.freeze({
  'interface-errors': 'Interfaces con errores o descartes',
  'interface-half-duplex': 'Enlaces en dúplex medio',
  'trunk-without-neighbor': 'Troncales sin vecino LLDP ni CDP',
});

const pct = (x) => `${(x * 100).toLocaleString('es-UY', { maximumFractionDigits: 2 })} %`;
/** Si un dato de la interfaz vino de la API (15.9.3.1). */
const fromApi = (i, ...fields) => i.source === 'api' || fields.some((f) => i.apiFields?.includes(f));
const ifLabel = (i) => i.name ?? i.descr ?? `interfaz ${i.index}`;

/** Tiempo encendido en texto (sysUpTime en centésimas de segundo). */
function upTimeText(ticks) {
  if (!Number.isFinite(ticks)) return null;
  const days = Math.floor(ticks / 8_640_000);
  const hours = Math.floor((ticks % 8_640_000) / 360_000);
  return days > 0 ? `${days} d ${hours} h` : `${hours} h`;
}

/**
 * @param {ReturnType<import('./model.js').toUnified>} u
 * @param {{ deviceId?: string|null }} [o] equipo del inventario, para las referencias
 */
export function deviceFindings(u, { deviceId = null } = {}) {
  if (!u?.device) return [];
  const out = [];
  const who = [u.device.name, u.ip].filter(Boolean).join(' ') || 'el equipo';
  const key = u.ip ?? u.device.name ?? 'sin-ip';
  const at = `lectura SNMP del ${u.observedAt ? (localDay(u.observedAt) ?? '¿?') : '¿?'}`;
  const refs = deviceId ? { devices: [deviceId] } : {};
  const up = upTimeText(u.device.upTimeTicks);
  const since = up ? `Los contadores son acumulados desde el último arranque del equipo (hace ${up}).` : 'Los contadores son acumulados desde el último arranque del equipo (no se leyó cuándo fue).';

  for (const i of u.interfaces ?? []) {
    if (i.operStatus !== 'up' || fromApi(i, 'operStatus')) continue;
    const rates = fromApi(i, 'counters') ? null : errorRates(i.counters);
    if (rates) {
      const over = Object.entries(rates).filter(([, r]) => r !== null && r > ERROR_RATE_THRESHOLD);
      if (over.length) {
        const names = { inErrors: 'errores de entrada', inDiscards: 'descartes de entrada', outErrors: 'errores de salida', outDiscards: 'descartes de salida' };
        const errorsOnly = over.some(([k]) => k.endsWith('Errors'));
        out.push({
          rule: 'interface-errors',
          fingerprint: `interface-errors:${key}:${i.index}`,
          title: `${who}: ${ifLabel(i)} con ${over.map(([k, r]) => `${pct(r)} de ${names[k]}`).join(' y ')}`,
          description: errorsOnly
            ? 'Una proporción de errores así suele indicar un cable, conector o transceptor en mal estado, o un desacuerdo de dúplex o velocidad con el otro extremo.'
            : 'Los descartes suelen indicar congestión (colas llenas) o tráfico que el equipo filtra.',
          evidence: [`${ifLabel(i)} (índice ${i.index}): ${over.map(([k, r]) => `${names[k]} ${i.counters[k]} sobre ${i.counters[k.startsWith('in') ? 'inPackets' : 'outPackets']} paquetes (${pct(r)})`).join('; ')}, en la ${at}.`],
          severity: errorsOnly ? 'medium' : 'low',
          certainty: 'confirmed',
          impact: 'Retransmisiones, lentitud y cortes intermitentes para lo que pasa por esa interfaz.',
          recommendation: errorsOnly
            ? 'Revisar el cable, los conectores y el transceptor, y que los dos extremos negocien la misma velocidad y dúplex. Comparar con una lectura nueva para ver si los errores siguen aumentando.'
            : 'Revisar la carga del enlace y las colas del equipo; comparar con una lectura nueva para ver si los descartes siguen aumentando.',
          limitations: `${since} Una lectura sola no dice si los errores son recientes; el umbral es del ${pct(ERROR_RATE_THRESHOLD)} y solo se evalúa con al menos ${MIN_PACKETS.toLocaleString('es-UY')} paquetes.`,
          refs,
        });
      }
    }
    if (i.duplex === 'half' && Number.isFinite(i.speedMbps) && i.speedMbps >= 100 && !fromApi(i, 'duplex', 'speedMbps')) {
      out.push({
        rule: 'interface-half-duplex',
        fingerprint: `interface-half-duplex:${key}:${i.index}`,
        title: `${who}: ${ifLabel(i)} en dúplex medio a ${i.speedMbps} Mb/s`,
        description: 'A 100 Mb/s o más, el dúplex medio casi siempre es un error de negociación: un extremo quedó fijo y el otro en automático.',
        evidence: [`${ifLabel(i)} (índice ${i.index}): dot3StatsDuplexStatus = halfDuplex, velocidad ${i.speedMbps} Mb/s, en la ${at}.`],
        severity: 'medium',
        certainty: 'confirmed',
        impact: 'Colisiones, errores y rendimiento muy por debajo de la velocidad del enlace.',
        recommendation: 'Configurar los dos extremos igual: los dos en automático o los dos fijos en la misma velocidad y en dúplex completo.',
        limitations: 'Se ve el extremo leído; el otro extremo no se leyó por este hallazgo.',
        refs,
      });
    }
  }

  // Troncales activos sin vecino. Solo si LLDP o CDP se leyeron en este equipo.
  const lldp = u.capabilities?.find((c) => c.id === 'lldp')?.state === 'verified';
  const cdp = u.capabilities?.find((c) => c.id === 'cdp')?.state === 'verified';
  if (lldp || cdp) {
    const withNeighbor = new Set(u.neighbors.map((n) => n.localIfIndex).filter((x) => x !== null));
    const unresolved = u.neighbors.some((n) => n.localIfIndex === null);
    for (const i of u.interfaces ?? []) {
      if (i.mode !== 'trunk' || i.operStatus !== 'up' || fromApi(i, 'operStatus') || withNeighbor.has(i.index)) continue;
      out.push({
        rule: 'trunk-without-neighbor',
        fingerprint: `trunk-without-neighbor:${key}:${i.index}`,
        title: `${who}: troncal ${ifLabel(i)} sin vecino ${[lldp && 'LLDP', cdp && 'CDP'].filter(Boolean).join(' ni ')}`,
        description: 'Un puerto troncal lleva varias VLAN. Si del otro lado no hay un switch, AP o router que se anuncie, puede ser un equipo final o un switch no administrable que recibe VLAN que no necesita.',
        evidence: [`${ifLabel(i)} (índice ${i.index}): troncal con las VLAN ${(i.allowedVlans ?? []).join(', ') || '—'}${i.nativeVlan !== null ? ` (nativa ${i.nativeVlan})` : ''}, activo, sin vecino en la ${at}.`],
        severity: 'low',
        certainty: unresolved ? 'probable' : 'confirmed',
        impact: 'Un equipo conectado a un troncal puede acceder a VLAN de otros segmentos.',
        recommendation: 'Verificar qué está conectado. Si es un equipo final, pasar el puerto a acceso en su VLAN; si es un switch o AP, habilitar LLDP en él.',
        limitations: `${unresolved ? 'Algún vecino no se pudo asociar a una interfaz por su nombre, así que podría ser el de este puerto. ' : ''}Muchos equipos no anuncian LLDP ni CDP aunque sean de infraestructura.`,
        refs,
      });
    }
  }
  return out;
}
