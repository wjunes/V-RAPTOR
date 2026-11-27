/**
 * Diagnóstico guiado: comprueba la conexión de abajo hacia arriba y concluye en el
 * primer nivel que falla.
 *   1. Adaptador: hay una interfaz con ruta por defecto y dirección IP (no APIPA).
 *   2. Gateway: responde a ping (si no responde, puede estar filtrando ICMP: advertencia).
 *   3. DNS: el resolvedor del sistema resuelve un nombre conocido.
 *   4. Internet (TCP): conexión al puerto 443 de destinos por IP literal.
 *   5. Web (HTTP): la página de prueba de conectividad de Windows (NCSI, también desde Linux) devuelve el contenido
 *      esperado; si no, hay un portal cautivo o un proxy que modifica el tráfico.
 */
import { osTexts } from '../../renderer/js/lib/platform.js';

const OS = osTexts(process.platform);

export const NCSI_URL = 'http://www.msftconnecttest.com/connecttest.txt';

/** Milisegundos con coma decimal, como el resto de la interfaz. */
const fmt = (n) => new Intl.NumberFormat('es', { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n);
export const NCSI_EXPECTED = 'Microsoft Connect Test';

const STEP_LABELS = Object.freeze({
  adapter: 'Adaptador de red',
  gateway: 'Gateway (router)',
  dns: 'Resolución de nombres (DNS)',
  internet: 'Conexión a Internet (TCP 443)',
  web: 'Acceso web (HTTP)',
});

/**
 * @param {object} deps
 * @param {() => Promise<object>} deps.getSnapshot
 * @param {(ip: string) => Promise<{ summary: object }>} deps.ping
 * @param {() => Promise<object>} deps.checkConnectivity  (connectivity.check)
 * @param {(url: string) => Promise<object>} deps.httpGet
 * @param {(step: object) => void} [deps.onStep]
 * @param {AbortSignal} [deps.signal]
 */
export async function runGuided({ getSnapshot, ping, checkConnectivity, httpGet, onStep = () => {}, signal }) {
  const steps = [];
  const push = (id, status, detail) => {
    const step = { id, label: STEP_LABELS[id], status, detail };
    steps.push(step);
    onStep(step);
    return step;
  };
  const aborted = () => signal?.aborted;

  // 1. Adaptador
  let primary = null;
  try {
    const snap = await getSnapshot();
    primary = snap.adapters.find((a) => a.index === snap.primaryIndex) ?? null;
  } catch {
    push('adapter', 'fail', `No se pudo consultar la información de red ${OS.ofName}.`);
    return conclude(steps);
  }
  const ipv4 = primary?.ipv4.find((a) => a.state === 'preferred') ?? primary?.ipv4[0];
  if (!primary) {
    push('adapter', 'fail', 'Ningún adaptador tiene ruta por defecto: el equipo no está conectado a una red con salida.');
    return conclude(steps);
  }
  if (ipv4?.apipa) {
    push('adapter', 'fail', `${primary.name} tiene una dirección APIPA (${ipv4.address}): no obtuvo dirección del servidor DHCP.`);
    return conclude(steps);
  }
  push('adapter', 'ok', `${primary.name} conectado${ipv4 ? ` con ${ipv4.address}/${ipv4.prefixLength}` : ''}.`);
  if (aborted()) return conclude(steps);

  // 2. Gateway
  const gateway = primary.gateways.ipv4[0] ?? null;
  if (!gateway) {
    push('gateway', 'warn', 'No hay gateway IPv4 configurado.');
  } else {
    const { summary } = await ping(gateway);
    if (summary.received > 0) push('gateway', summary.received === summary.sent ? 'ok' : 'warn', `${gateway} respondió ${summary.received} de ${summary.sent} ecos (${fmt(summary.avgMs)} ms de media).`);
    else push('gateway', 'warn', `${gateway} no respondió al ping. Puede que el router no responda a ICMP; se continúa con las siguientes pruebas.`);
  }
  if (aborted()) return conclude(steps);

  // 3 y 4. DNS e Internet (comprobación de conectividad existente)
  const c = await checkConnectivity();
  if (c.dns.outcome === 'resolved') push('dns', 'ok', `${c.dns.name} resuelto en ${fmt(c.dns.timeMs)} ms.`);
  else push('dns', 'fail', `No se pudo resolver ${c.dns.name} (${c.dns.code ?? c.dns.outcome}). Revise los servidores DNS configurados.`);
  const tcpOk = c.tcp.filter((t) => t.outcome === 'connected');
  if (tcpOk.length > 0) push('internet', 'ok', `Conexión TCP a ${tcpOk.map((t) => `${t.label} (${fmt(t.timeMs)} ms)`).join(', ')}.`);
  else push('internet', 'fail', `Sin conexión TCP a ${c.tcp.map((t) => `${t.host}:${t.port} (${t.outcome})`).join(', ')}.`);
  if (aborted() || tcpOk.length === 0 || c.dns.outcome !== 'resolved') return conclude(steps);

  // 5. Web
  const r = await httpGet(NCSI_URL);
  if (r.outcome !== 'response') push('web', 'fail', `La prueba web falló: ${r.error?.message ?? 'sin respuesta'}.`);
  else if (r.httpStatus === 200 && r.bodyPreview.trim() === NCSI_EXPECTED) push('web', 'ok', `Respuesta esperada en ${fmt(r.timings.ttfbMs)} ms.`);
  else if (r.httpStatus >= 300 && r.httpStatus < 400) push('web', 'warn', `La red redirige a ${r.headers.location ?? 'otra página'}: probablemente hay un portal cautivo que pide iniciar sesión.`);
  else push('web', 'warn', `Respuesta inesperada (${r.httpStatus}): un portal cautivo o un proxy está modificando el tráfico web.`);
  return conclude(steps);
}

const CONCLUSIONS = Object.freeze({
  adapter: 'El problema está en la conexión local del equipo (adaptador o DHCP).',
  gateway: 'El equipo no se comunica con el router.',
  dns: 'Hay conexión a Internet, pero falla la resolución de nombres: revise los servidores DNS.',
  internet: 'La red local funciona, pero no hay salida a Internet (router, módem o proveedor).',
  web: 'Hay acceso a Internet, pero el tráfico web está interceptado (portal cautivo o proxy).',
});

export function conclude(steps) {
  const failed = steps.find((s) => s.status === 'fail');
  const webWarn = steps.find((s) => s.id === 'web' && s.status === 'warn');
  let status = 'ok';
  let conclusion = 'La conexión funciona en todos los niveles comprobados.';
  if (failed) {
    status = 'fail';
    conclusion = CONCLUSIONS[failed.id];
  } else if (webWarn) {
    status = 'warn';
    conclusion = CONCLUSIONS.web;
  } else if (steps.some((s) => s.status === 'warn')) {
    status = 'warn';
    conclusion = 'La conexión funciona, con advertencias en algún nivel (ver detalle).';
  }
  return { steps, status, conclusion };
}
