/**
 * Segmentación de la red actual (fase 12, bloque 5, §3.4). Funciones puras.
 *
 * Fuentes de los segmentos:
 * - Observados: las subredes de las interfaces de este equipo registradas en cada relevamiento
 *   (run.details.subnets), con los gateways de su tabla de rutas.
 * - Declarados por el usuario: filas de `segments` con origin 'user' (por ejemplo, una subred
 *   a la que se llega a través del router y cuya máscara el usuario conoce).
 * - Anotaciones del usuario sobre un segmento observado (nombre, VLAN, notas): filas con origin
 *   'observed'. La anotación nunca cambia lo observado.
 *
 * Una subred NO se trata como VLAN. La VLAN que indica el usuario es "configurada"; en 1.2.0 no
 * hay datos de los que inferir una VLAN (sin SNMP), así que no se marca ninguna como "inferida".
 *
 * Detecciones (cada una con certeza, evidencias y limitaciones):
 *   overlap              segmentos que se solapan
 *   ip-multiple-mac      una IP vista con más de una MAC
 *   multiple-gateways    más de un gateway (o más de un router) en un segmento
 *   critical-in-general  equipos críticos en un segmento con equipos de uso general
 *   vlan-shared          la misma VLAN indicada en más de un segmento
 * Y la información que falta por segmento ("gaps"): no relevado, relevado en parte, corridas
 * incompletas, sin ping, sin gateway, subred desconocida.
 */
import { checkGateway, cidrOf, formatIp, parseCidr, parseIp, relation, usableHosts } from '../../core/cidr.js';
import { localDay } from '../../core/dates.js';

const ipValue = (ip) => parseIp(ip ?? '');
export const inBlock = (block, ip) => {
  const p = ipValue(ip);
  return Boolean(p && p.family === block.family && p.value >= block.first && p.value <= block.last);
};
export const effectiveType = (d) => d.userType ?? d.inferredType ?? 'unknown';
export const isSelfDevice = (d) => (d.evidence ?? []).some((e) => e.kind === 'self');
export const deviceLabel = (d) => `${d.ip ?? d.mac ?? `equipo ${d.id}`}${d.userName ?? d.hostname ? ` (${d.userName ?? d.hostname})` : ''}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const dateOf = (iso) => (iso ? localDay(iso) ?? '¿?' : '¿?');

/** Intervalo { family, first, last } de una entrada del alcance ("cidr", "a-b" o una IP). */
export function scopeSpan(text) {
  if (text.includes('-')) {
    const [a, b] = text.split('-');
    const pa = ipValue(a);
    const pb = ipValue(b);
    return pa && pb && pa.family === pb.family ? { family: pa.family, first: pa.value, last: pb.value } : null;
  }
  const c = parseCidr(text);
  return c ? { family: c.family, first: c.first, last: c.last } : null;
}

/** Límites del prefijo de un segmento declarado. */
export const SEGMENT_PREFIX = Object.freeze({ 4: { min: 8, max: 30 }, 6: { min: 16, max: 64 } });

/**
 * Valida los datos de un segmento que guarda el usuario.
 * @returns {{ ok: true, cidr: string, family: 4|6 } | { ok: false, error: string }}
 */
export function validateSegmentInput({ cidr, gateway = null, observed = false }) {
  const c = parseCidr(cidr ?? '');
  if (!c || !String(cidr).includes('/')) return { ok: false, error: 'Indique la subred en notación CIDR, por ejemplo 192.168.10.0/24.' };
  const lim = SEGMENT_PREFIX[c.family];
  if (c.prefix < lim.min || c.prefix > lim.max) return { ok: false, error: `El prefijo debe estar entre /${lim.min} y /${lim.max} para IPv${c.family}.` };
  if (c.hostBitsSet) return { ok: false, error: `La dirección tiene bits de host: la red es ${c.text}.` };
  if (gateway) {
    if (observed) return { ok: false, error: 'El gateway de un segmento observado sale de la tabla de rutas: no se indica a mano.' };
    const g = checkGateway(c, gateway);
    const msg = { invalid: 'El gateway no es una dirección IP válida.', family: 'El gateway no es de la misma familia (IPv4/IPv6) que la subred.', outside: `El gateway no está dentro de ${c.text}.`, network: 'El gateway no puede ser la dirección de red.', broadcast: 'El gateway no puede ser la dirección de broadcast.' }[g];
    if (msg) return { ok: false, error: msg };
  }
  return { ok: true, cidr: c.text, family: c.family };
}

/** Unión de intervalos (BigInt) recortada a un bloque: cantidad de direcciones cubiertas. */
function coveredCount(block, spans) {
  const parts = spans
    .filter((s) => s.family === block.family && s.last >= block.first && s.first <= block.last)
    .map((s) => [s.first > block.first ? s.first : block.first, s.last < block.last ? s.last : block.last])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  let total = 0n;
  let cur = null;
  for (const [a, b] of parts) {
    if (cur && a <= cur[1] + 1n) cur[1] = b > cur[1] ? b : cur[1];
    else {
      if (cur) total += cur[1] - cur[0] + 1n;
      cur = [a, b];
    }
  }
  if (cur) total += cur[1] - cur[0] + 1n;
  return total;
}

/**
 * Segmentos y grupos de la red, y a cuál pertenece cada equipo (el segmento más específico).
 * Lo usan el mapa (map.js) y la pestaña Segmentación, para que ambos coincidan.
 *
 * @param {{ devices: object[], runs: object[], stored?: object[] }} input
 *   devices: repo.listDevices · runs: repo.listRuns (más reciente primero) · stored: repo.listSegments
 */
export function deriveSegments({ devices = [], runs = [], stored = [] }) {
  const segments = new Map();
  const blank = (block) => ({ id: `s:${block.text}`, cidr: block.text, family: block.family, block, observed: false, declared: false, storedId: null, profileKey: null, name: null, vlanId: null, vlanOrigin: null, notes: null, userGateway: null, interfaces: new Set(), gateways: new Set(), gatewaysByRun: [], scannedBy: [], deviceIds: [] });

  // 1. Observados.
  for (const run of runs) {
    for (const s of run.details?.subnets ?? []) {
      // Los adaptadores virtuales internos de este equipo (Hyper-V, WSL, Docker) no son segmentos de la
      // red relevada. Cuentan si tienen gateway (por ejemplo, una VPN) o si el relevamiento salió por ellos.
      if (s.type === 'virtual' && !s.gateways?.length && s.interfaceName !== run.interfaceName) continue;
      for (const text of s.ipv4 ?? []) {
        const [addr, prefix] = text.split('/');
        const block = cidrOf(addr, Number(prefix));
        if (!block || block.prefix >= 31) continue;
        const seg = segments.get(`s:${block.text}`) ?? blank(block);
        seg.observed = true;
        seg.interfaces.add(s.interfaceName);
        const gws = (s.gateways ?? []).filter((gw) => inBlock(block, gw));
        for (const gw of gws) seg.gateways.add(gw);
        seg.gatewaysByRun.push({ runId: run.id, startedAt: run.startedAt, interfaceName: s.interfaceName, gateways: gws });
        segments.set(seg.id, seg);
      }
    }
  }
  // 2. Datos del usuario: anotaciones de los observados y segmentos declarados.
  for (const row of stored) {
    const block = parseCidr(row.cidr);
    if (!block) continue;
    const seg = segments.get(`s:${block.text}`) ?? blank(block);
    if (row.origin === 'user') seg.declared = true;
    Object.assign(seg, { storedId: row.id, profileKey: row.profileKey ?? null, name: row.name, vlanId: row.vlanId, vlanOrigin: row.vlanOrigin, notes: row.notes, userGateway: seg.observed ? null : row.gateway });
    segments.set(seg.id, seg);
  }
  // Solo los observados o declarados (una anotación huérfana de un observado que ya no aparece no cuenta).
  for (const [id, seg] of segments) if (!seg.observed && !seg.declared) segments.delete(id);

  // 3. Qué corridas relevaron cada segmento (su alcance se solapa con la subred).
  const scopeEntries = [];
  for (const run of runs) {
    const spans = (run.scope ?? []).map((e) => ({ e, span: scopeSpan(e.text) })).filter((x) => x.span);
    for (const seg of segments.values()) {
      const hit = spans.filter((x) => relation(seg.block, x.span) !== 'disjoint');
      if (hit.length) seg.scannedBy.push({ runId: run.id, startedAt: run.startedAt, status: run.status, methods: run.methods ?? [], spans: hit.map((x) => x.span) });
    }
    for (const { e, span } of spans) if (!e.connected && !scopeEntries.some((x) => x.text === e.text)) scopeEntries.push({ text: e.text, span });
  }

  // 4. Asignación de equipos.
  const groups = new Map();
  const assignment = new Map();
  const all = [...segments.values()];
  for (const d of devices) {
    const candidates = all.filter((s) => inBlock(s.block, d.ip)).sort((a, b) => b.block.prefix - a.block.prefix || Number(b.observed) - Number(a.observed));
    let id;
    if (candidates.length) {
      id = candidates[0].id;
      candidates[0].deviceIds.push(d.id);
    } else {
      const entry = scopeEntries.find((e) => inBlock(e.span, d.ip));
      id = entry ? `g:${entry.text}` : 'g:unknown';
      if (!groups.has(id)) groups.set(id, entry ? { id, kind: 'scope-group', cidr: entry.text, deviceIds: [] } : { id, kind: 'unknown-group', cidr: null, deviceIds: [] });
      groups.get(id).deviceIds.push(d.id);
    }
    assignment.set(d.id, id);
  }

  const gatewayIps = new Set(all.flatMap((s) => [...s.gateways]));
  return { segments, groups, assignment, gatewayIps };
}

/** Texto para mostrar un segmento o grupo. */
export function containerLabel(c) {
  if (c.kind === 'scope-group') return `${c.cidr} (a través del router)`;
  if (c.kind === 'unknown-group') return 'Sin subred conocida';
  return c.name ? `${c.name} · ${c.cidr}` : c.cidr;
}

/** Criticidad de un equipo: la del usuario o, para los servidores, inferida como posible. */
export function criticalityOf(d) {
  if (d.userCriticality) return { value: d.userCriticality, origin: 'user', certainty: null };
  if (effectiveType(d) === 'server') return { value: 'critical', origin: 'inferred', certainty: 'possible' };
  return null;
}

/** Equipo de uso general: estación de trabajo, IoT o MAC aleatoria (teléfonos y portátiles personales). */
export function generalUseReason(d) {
  const t = effectiveType(d);
  if (t === 'workstation' || t === 'iot') return `${t === 'workstation' ? 'estación de trabajo' : 'dispositivo IoT'}${d.userType ? ' (indicado por el usuario)' : ''}`;
  if (d.macRandom && t === 'unknown') return 'MAC aleatoria (habitual en teléfonos y portátiles personales)';
  return null;
}

/**
 * Análisis de segmentación de la red actual.
 * @param {{ devices: object[], runs: object[], stored?: object[], ipMacs?: { runId: number, startedAt: string, ip: string, mac: string }[] }} input
 */
export function analyzeSegmentation({ devices = [], runs = [], stored = [], ipMacs = [], snmp = null }) {
  const derived = deriveSegments({ devices, runs, stored });
  // VLAN observadas de cada equipo (tabla de reenvío de los switches leídos por SNMP).
  const vlansOf = (d) => new Set((d.snmp?.vlans ?? []).map((v) => v.vlan));
  const byId = new Map(devices.map((d) => [d.id, d]));
  // Primero los relevados; dentro de cada grupo, los observados antes que los declarados.
  const segList = [...derived.segments.values()].sort((a, b) => Number(b.scannedBy.length > 0) - Number(a.scannedBy.length > 0) || Number(b.observed) - Number(a.observed) || a.cidr.localeCompare(b.cidr, 'en', { numeric: true }));
  const issues = [];
  const gaps = [];
  const issue = (o) => issues.push({ level: 'warning', evidence: [], segmentIds: [], limitations: null, ...o });

  // Solapamientos.
  for (let i = 0; i < segList.length; i++) {
    for (let j = i + 1; j < segList.length; j++) {
      const a = segList[i];
      const b = segList[j];
      const rel = relation(a.block, b.block);
      if (rel === 'disjoint') continue;
      const origin = (s) => (s.observed ? 'observado' : 'declarado por el usuario');
      issue({
        id: `overlap:${a.cidr}|${b.cidr}`,
        rule: 'overlap',
        certainty: 'confirmed',
        title: `${a.cidr} y ${b.cidr} se solapan`,
        detail: rel === 'overlap' ? 'Las dos subredes comparten direcciones.' : `${rel === 'contains' ? a.cidr : b.cidr} contiene a ${rel === 'contains' ? b.cidr : a.cidr}.`,
        evidence: [`${a.cidr}: ${origin(a)}${a.interfaces.size ? ` (${[...a.interfaces].join(', ')})` : ''}.`, `${b.cidr}: ${origin(b)}${b.interfaces.size ? ` (${[...b.interfaces].join(', ')})` : ''}.`],
        segmentIds: [a.id, b.id],
        limitations: 'Si uno de los dos es un dato del usuario, puede ser un error de carga y no un problema de la red.',
      });
    }
  }

  // Una IP con más de una MAC.
  const macsByIp = new Map();
  for (const o of ipMacs) {
    if (!o.ip || !o.mac) continue;
    const list = macsByIp.get(o.ip) ?? [];
    if (!list.some((x) => x.mac === o.mac && x.runId === o.runId)) list.push(o);
    macsByIp.set(o.ip, list);
  }
  for (const [ip, list] of macsByIp) {
    const macs = [...new Set(list.map((x) => x.mac))];
    if (macs.length < 2) continue;
    const runsWithMany = new Set(list.map((x) => x.runId).filter((r) => new Set(list.filter((x) => x.runId === r).map((x) => x.mac)).size > 1));
    const sameRun = runsWithMany.size > 0;
    const dev = devices.find((d) => d.ip === ip);
    const segId = dev ? derived.assignment.get(dev.id) : null;
    issue({
      id: `ip-multiple-mac:${ip}`,
      rule: 'ip-multiple-mac',
      certainty: sameRun ? 'probable' : 'possible',
      title: `${ip} se vio con ${macs.length} MAC distintas`,
      detail: sameRun
        ? 'En un mismo relevamiento la tabla de vecinos cambió de MAC para esta IP: posible conflicto de direcciones (dos equipos con la misma IP).'
        : 'En distintos relevamientos esta IP tuvo MAC distintas: la IP pudo pasar a otro equipo (DHCP) o el equipo se reemplazó.',
      evidence: list.map((x) => `${x.mac} en el relevamiento del ${dateOf(x.startedAt)}.`),
      segmentIds: segId ? [segId] : [],
      level: sameRun ? 'warning' : 'info',
      limitations: 'También lo producen equipos que responden por otros (proxy ARP) o pares en alta disponibilidad que comparten una IP.',
    });
  }

  for (const seg of segList) {
    const label = seg.cidr;
    // Varios gateways.
    const runMulti = seg.gatewaysByRun.find((g) => new Set(g.gateways).size > 1);
    if (runMulti) {
      issue({ id: `multiple-gateways:${seg.cidr}`, rule: 'multiple-gateways', certainty: 'confirmed', title: `Varios gateways en ${label}`, detail: `La tabla de rutas de este equipo tiene ${runMulti.gateways.length} gateways predeterminados en este segmento.`, evidence: [`${runMulti.interfaceName}: ${runMulti.gateways.join(', ')} (relevamiento del ${dateOf(runMulti.startedAt)}).`], segmentIds: [seg.id], limitations: 'Puede ser una configuración intencional (dos salidas a Internet); conviene confirmarlo.' });
    } else if (seg.gateways.size > 1) {
      issue({ id: `multiple-gateways:${seg.cidr}`, rule: 'multiple-gateways', certainty: 'possible', level: 'info', title: `El gateway de ${label} cambió entre relevamientos`, detail: 'En cada relevamiento hubo un gateway, pero no siempre el mismo.', evidence: seg.gatewaysByRun.filter((g) => g.gateways.length).map((g) => `${g.gateways.join(', ')} (${g.interfaceName}, ${dateOf(g.startedAt)}).`), segmentIds: [seg.id], limitations: 'Puede deberse a un cambio de router o a que este equipo se conectó a otra red con la misma subred.' });
    }
    const routers = seg.deviceIds.map((id) => byId.get(id)).filter((d) => effectiveType(d) === 'router' && !seg.gateways.has(d.ip) && !isSelfDevice(d));
    if (routers.length) {
      issue({
        id: `multiple-gateways:routers:${seg.cidr}`,
        rule: 'multiple-gateways',
        certainty: routers.some((d) => d.userType === 'router') ? 'probable' : 'possible',
        level: 'info',
        title: `Otros routers en ${label}`,
        detail: `Además del gateway predeterminado, ${plural(routers.length, 'equipo está clasificado', 'equipos están clasificados')} como router.`,
        evidence: routers.map((d) => `${deviceLabel(d)}: router ${d.userType ? 'según el usuario' : `(certeza: ${d.inferredTypeCertainty ?? 'no verificable'})`}.`),
        segmentIds: [seg.id],
        limitations: 'Un punto de acceso o un repetidor también puede tener servicios de router sin enrutar entre segmentos.',
      });
    }

    // Críticos en segmentos de uso general.
    const members = seg.deviceIds.map((id) => byId.get(id)).filter((d) => !isSelfDevice(d) && !seg.gateways.has(d.ip));
    const critical = members.map((d) => ({ d, c: criticalityOf(d) })).filter((x) => x.c?.value === 'critical');
    const general = members.map((d) => ({ d, why: generalUseReason(d) })).filter((x) => x.why && !critical.some((c) => c.d === x.d));
    if (critical.length && general.length) {
      // La tabla de reenvío prueba que comparten VLAN (el mismo dominio de difusión).
      const shared = [];
      for (const c of critical) for (const g of general) for (const v of vlansOf(c.d)) if (vlansOf(g.d).has(v)) shared.push({ c, g, v });
      const sharedVlans = [...new Set(shared.map((x) => x.v))].sort((a, b) => a - b);
      const userCritical = critical.some((x) => x.c.origin === 'user');
      issue({
        id: `critical-in-general:${seg.cidr}`,
        rule: 'critical-in-general',
        certainty: shared.length ? (shared.some((x) => x.c.c.origin === 'user') ? 'confirmed' : 'probable') : userCritical ? 'probable' : 'possible',
        title: `Equipos críticos en un segmento de uso general (${label})`,
        detail: `${plural(critical.length, 'equipo crítico comparte', 'equipos críticos comparten')} la subred con ${plural(general.length, 'equipo de uso general', 'equipos de uso general')}.`,
        evidence: [
          ...critical.map((x) => `Crítico: ${deviceLabel(x.d)}, ${x.c.origin === 'user' ? 'según el usuario' : 'inferido por ser un servidor (posible)'}.`),
          ...general.slice(0, 8).map((x) => `Uso general: ${deviceLabel(x.d)}, ${x.why}.`),
          ...(general.length > 8 ? [`… y ${general.length - 8} equipo(s) de uso general más.`] : []),
          ...(sharedVlans.length ? [`La tabla de reenvío de los switches muestra equipos críticos y de uso general en la VLAN ${sharedVlans.join(', ')} (SNMP).`] : []),
        ],
        segmentIds: [seg.id],
        limitations: 'Estar en la misma subred (o en la misma VLAN) no prueba que se puedan comunicar: el switch o el punto de acceso pueden aislar a los clientes. Este equipo no se cuenta como de uso general.',
      });
    }

    // Información que falta.
    const gap = (rule, text) => gaps.push({ id: `${rule}:${seg.cidr}`, rule, segmentId: seg.id, title: label, text });
    if (!seg.scannedBy.length) gap('not-scanned', seg.observed ? 'Subred de este equipo que no entró en ningún alcance: no se relevó.' : 'Declarado por el usuario y no relevado.');
    else {
      const covered = coveredCount(seg.block, seg.scannedBy.flatMap((r) => r.spans));
      if (covered < seg.block.size) gap('partial-coverage', `Se relevó solo una parte: ${covered} de ${seg.block.size} direcciones.`);
      if (!seg.scannedBy.some((r) => r.status === 'completed')) gap('incomplete-runs', `Ningún relevamiento de este segmento se completó (${[...new Set(seg.scannedBy.map((r) => r.status))].join(', ')}).`);
      if (!seg.scannedBy.some((r) => r.methods.includes('icmp'))) gap('no-icmp', 'Se relevó sin ping: solo aparecen los equipos que ya estaban en la tabla de vecinos.');
      if (!seg.observed) gap('declared-routed', 'Se relevó a través del router: no hay MAC ni datos de la tabla de vecinos, y la máscara y el gateway son los que indicó el usuario.');
    }
    if (seg.observed && seg.gateways.size === 0) gap('no-gateway', 'Sin gateway en la tabla de rutas: no se sabe cómo sale este segmento.');
    if (!seg.observed && !seg.userGateway) gap('no-gateway', 'Sin gateway declarado.');
  }
  for (const g of derived.groups.values()) {
    gaps.push(
      g.kind === 'scope-group'
        ? { id: `unknown-subnet:${g.cidr}`, rule: 'unknown-subnet', segmentId: g.id, title: containerLabel(g), text: `${plural(g.deviceIds.length, 'equipo relevado', 'equipos relevados')} a través del router: la subred, la máscara y el gateway reales no se conocen. Si los conoce, declare el segmento.` }
        : { id: 'unknown-subnet:unknown', rule: 'unknown-subnet', segmentId: g.id, title: containerLabel(g), text: `${plural(g.deviceIds.length, 'equipo', 'equipos')} sin subred ni entrada de alcance conocidas (por ejemplo, IPv6).` },
    );
  }

  // VLAN observadas por SNMP y su relación con las subredes (inferida: una subred no es una VLAN).
  const observedVlans = (snmp?.vlans ?? []).map((v) => {
    const counts = new Map();
    for (const id of v.deviceIds) {
      const segId = derived.assignment.get(id);
      if (segId) counts.set(segId, (counts.get(segId) ?? 0) + 1);
    }
    const subnets = [...counts]
      .map(([segmentId, n]) => ({ segmentId, cidr: (derived.segments.get(segmentId) ?? derived.groups.get(segmentId))?.cidr ?? null, devices: n }))
      .sort((a, b) => b.devices - a.devices);
    return { id: v.id, name: v.names[0] ?? null, names: v.names, switches: v.switches, deviceIds: v.deviceIds, unknownMacs: v.unknownMacs, subnets, origin: 'observed' };
  });
  const vlansBySegment = new Map();
  for (const seg of segList) {
    const counts = new Map();
    let known = 0;
    for (const id of seg.deviceIds) {
      const set = vlansOf(byId.get(id));
      if (set.size) known++;
      for (const v of set) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    if (!counts.size) continue;
    const list = [...counts].map(([vlan, n]) => ({ vlan, devices: n })).sort((a, b) => b.devices - a.devices || a.vlan - b.vlan);
    vlansBySegment.set(seg.id, { list, known, total: seg.deviceIds.length });
    if (seg.vlanId && !counts.has(seg.vlanId)) {
      issue({
        id: `vlan-mismatch:${seg.cidr}`,
        rule: 'vlan-mismatch',
        certainty: 'probable',
        title: `La VLAN de ${seg.cidr} no coincide con la observada`,
        detail: `Se indicó la VLAN ${seg.vlanId}, pero la tabla de reenvío de los switches ubica a los equipos de esta subred en ${list.map((x) => `la VLAN ${x.vlan}`).join(' y ')}.`,
        evidence: [`VLAN indicada: ${seg.vlanId}${seg.vlanOrigin === 'user' ? ' (por el usuario)' : ''}.`, ...list.map((x) => `VLAN ${x.vlan}: ${plural(x.devices, 'equipo', 'equipos')} de ${known} con VLAN observada (SNMP).`)],
        segmentIds: [seg.id],
        limitations: 'La relación entre una subred y una VLAN se infiere de los equipos vistos; un equipo con dos interfaces o un router en un troncal puede aparecer en varias VLAN.',
      });
    }
  }

  // La misma VLAN en varios segmentos.
  const byVlan = new Map();
  for (const s of segList) if (s.vlanId) byVlan.set(s.vlanId, [...(byVlan.get(s.vlanId) ?? []), s]);
  for (const [vlan, list] of byVlan) {
    if (list.length < 2) continue;
    issue({ id: `vlan-shared:${vlan}`, rule: 'vlan-shared', certainty: 'confirmed', level: 'info', title: `VLAN ${vlan} indicada en ${list.length} segmentos`, detail: 'Puede ser válido (varias subredes en la misma VLAN), pero conviene confirmarlo.', evidence: list.map((s) => `${s.cidr}${s.name ? ` (${s.name})` : ''}.`), segmentIds: list.map((s) => s.id), limitations: 'Las VLAN son las que indicó el usuario: V-RAPTOR no las verifica sin SNMP.' });
  }

  const order = { warning: 0, info: 1 };
  const certaintyOrder = { confirmed: 0, probable: 1, possible: 2, unverifiable: 3 };
  issues.sort((a, b) => order[a.level] - order[b.level] || certaintyOrder[a.certainty] - certaintyOrder[b.certainty] || a.id.localeCompare(b.id));

  return {
    segments: segList.map((s) => ({ ...publicSegment(s), observedVlans: vlansBySegment.get(s.id) ?? null })),
    observedVlans,
    groups: [...derived.groups.values()].map((g) => ({ id: g.id, kind: g.kind, cidr: g.cidr, label: containerLabel(g), deviceIds: g.deviceIds })),
    assignment: Object.fromEntries(derived.assignment),
    issues,
    gaps,
    notes: [
      'Una subred no equivale a una VLAN. La VLAN de cada segmento es la que indicó el usuario (configurada).',
      snmp?.available
        ? 'Las VLAN observadas salen de la lectura SNMP de los switches; la relación entre una subred y una VLAN es inferida, por los equipos de la subred vistos en esa VLAN.'
        : 'Sin lecturas SNMP no hay VLAN observadas: las de los segmentos no están verificadas.',
      'Desde un solo equipo no se ve si hay filtrado entre segmentos ni entre equipos del mismo segmento.',
    ],
  };
}

function publicSegment(s) {
  const hosts = usableHosts(s.block);
  const broadcast = s.family === 4 && s.block.prefix <= 30 ? formatIp(4, s.block.last) : null;
  const covered = s.scannedBy.length ? coveredCount(s.block, s.scannedBy.flatMap((r) => r.spans)) : 0n;
  const usable = hosts.count;
  return {
    id: s.id,
    cidr: s.cidr,
    family: s.family,
    prefix: s.block.prefix,
    origin: s.observed ? 'observed' : 'user',
    observed: s.observed,
    declared: s.declared,
    annotated: s.storedId !== null,
    profileKey: s.profileKey,
    name: s.name,
    vlan: s.vlanId ? { id: s.vlanId, origin: s.vlanOrigin } : null,
    notes: s.notes,
    interfaces: [...s.interfaces],
    gateways: [...s.gateways],
    userGateway: s.userGateway,
    range: { network: formatIp(s.family, s.block.first), first: formatIp(s.family, hosts.first), last: formatIp(s.family, hosts.last), broadcast, usable: String(usable) },
    deviceIds: s.deviceIds,
    usagePct: s.family === 4 && usable > 0n ? Math.round((s.deviceIds.length / Number(usable)) * 1000) / 10 : null,
    scanned: s.scannedBy.length > 0,
    coverage: { addresses: String(covered), total: String(s.block.size) },
    runCount: s.scannedBy.length,
  };
}

