/**
 * Analizador de rutas (fase 15, bloque 15.4; especificación §6.4). Función pura.
 *
 * De la tabla de rutas de un equipo saca:
 * - las **redes conectadas** (las de sus interfaces), por la tabla de rutas y por sus direcciones;
 * - los **gateways por omisión** (ruta 0.0.0.0/0 o ::/0 con siguiente salto);
 * - las **subredes que enruta** hacia otro equipo (rutas con siguiente salto), con el protocolo.
 *
 * Es lo que el equipo informa: no se verifica que los caminos funcionen.
 */
import { cidrOf } from '../../core/cidr.js';

const netText = (ip, prefix) => cidrOf(ip, prefix)?.text ?? null;

/**
 * @param {Array<{ dest, prefix, nextHop, ifIndex, type, proto, metric }>|null} routes
 * @param {Array<{ ip, prefix, ifIndex }>} [addresses]
 * @returns {{ connected: Array<{ network, ifIndex, source }>, defaultGateways: Array<{ nextHop, ifIndex, proto }>,
 *   routed: Array<{ network, nextHop, ifIndex, proto, metric }> } | null}  null si no hay rutas leídas
 */
export function routingSummary(routes, addresses = []) {
  if (!Array.isArray(routes)) return null;
  const connected = new Map();
  for (const r of routes) {
    if (r.nextHop || r.type === 'reject' || r.type === 'blackhole') continue;
    if (r.proto !== 'connected' && r.type !== 'local') continue;
    const network = netText(r.dest, r.prefix);
    // Las rutas de host de las propias direcciones (/32 o /128) no son redes.
    if (network && r.prefix < (r.dest.includes(':') ? 128 : 32) && !connected.has(network)) connected.set(network, { network, ifIndex: r.ifIndex ?? null, source: 'route' });
  }
  for (const a of addresses) {
    if (!Number.isInteger(a.prefix)) continue;
    const network = netText(a.ip, a.prefix);
    if (network && a.prefix < (a.ip.includes(':') ? 128 : 32) && !connected.has(network)) connected.set(network, { network, ifIndex: a.ifIndex ?? null, source: 'address' });
  }
  const defaultGateways = routes
    .filter((r) => r.prefix === 0 && r.nextHop && r.type !== 'reject' && r.type !== 'blackhole')
    .map((r) => ({ nextHop: r.nextHop, ifIndex: r.ifIndex ?? null, proto: r.proto ?? null }));
  const routed = routes
    .filter((r) => r.prefix > 0 && r.nextHop && r.type !== 'reject' && r.type !== 'blackhole')
    .map((r) => ({ network: netText(r.dest, r.prefix), nextHop: r.nextHop, ifIndex: r.ifIndex ?? null, proto: r.proto ?? null, metric: r.metric ?? null }))
    .filter((r) => r.network);
  return { connected: [...connected.values()], defaultGateways, routed };
}
