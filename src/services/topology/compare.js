/**
 * Comparación entre dos relevamientos de la misma red (fase 13, bloque 13.1). Funciones puras.
 *
 * Se deriva al leer: cada relevamiento se reconstruye desde sus observaciones (inmutables) y el
 * tipo de cada equipo se vuelve a calcular con classifyDevice sobre los mismos hechos que vio
 * esa corrida. No se guarda nada.
 *
 * Reglas (especificación de la fase 13, §3):
 * - Identidad: la MAC si se conoce; si no, la IP.
 * - "No respondió" nunca es confirmado: probable si el posterior usó ping o TCP y el equipo se
 *   había visto así; posible si solo se lo vio en la tabla de vecinos (las entradas vencen);
 *   no verificable si el método no se usó. Fuera del alcance del posterior no se cuenta.
 * - Los servicios se comparan solo si los dos completaron la etapa TCP; los nombres, solo si
 *   los dos completaron la de DNS.
 * - MAC aleatoria: un equipo que cambió de MAC aparece como nuevo y como que no respondió; se
 *   marcan "posiblemente el mismo equipo" si comparten IP o nombre.
 * - SNMP: solo si hay lecturas para los dos momentos. Ubicación y VLAN se comparan cuando las
 *   dos lecturas ubican al equipo (la tabla de reenvío olvida las MAC inactivas); los enlaces,
 *   solo los de LLDP/CDP (los de la tabla de reenvío cambian con el tráfico).
 * - Fase 15 (15.6.4), con el modelo unificado de las lecturas de un mismo equipo (misma IP) en los
 *   dos momentos: fabricante, modelo, firmware y sistema (solo si los dos valores salen de la misma
 *   fuente); estado y modo de las interfaces físicas y agregadas; VLAN permitidas en los troncales;
 *   y rutas (solo si las dos tablas se leyeron completas). Son cambios informativos: no se marcan
 *   para revisar y no generan avisos.
 */
import { parseCidr } from '../../core/cidr.js';
import { classifyDevice } from './classify.js';
import { isLocallyAdministeredMac } from './neighbors.js';
import { analyzeScope, inScope } from './scope.js';
import { applySnmp } from '../snmp/model.js';
import { CHANGE_KINDS, COMPARISON_KINDS } from '../../core/topology-model.js';
import { toUnified } from '../intel/model.js';

const OS_NAME = { win32: 'Windows', linux: 'Linux' };
const RANK = { unverifiable: 0, possible: 1, probable: 2, confirmed: 3 };
const lower = (a, b) => (RANK[a] <= RANK[b] ? a : b);
const INFRA = new Set(['router', 'switch', 'firewall', 'access-point']);
/** Puertos cuya aparición conviene revisar: administración y acceso remoto (los de las reglas de Seguridad). */
export const REVIEW_PORTS = Object.freeze([22, 80, 443, 445, 3389, 5060, 8080, 8443]);
const PRESENCE = new Set(['interface', 'route', 'neighbor', 'icmp', 'tcp']);

export { CHANGE_KINDS, COMPARISON_KINDS };

const identityOf = (h) => (h.mac ? `mac:${h.mac}` : `ip:${h.ip}`);

/**
 * Lo que vio un relevamiento, reconstruido desde sus observaciones.
 * @param {{ run: object, observations: Array<{ method: string, ip: string|null, mac: string|null, hostname: string|null, data: object }> }} input
 */
export function snapshotRun({ run, observations }) {
  const details = run.details ?? {};
  const subnets = (details.subnets ?? []).flatMap((s) => (s.ipv4 ?? []).map((c) => parseCidr(c)).filter(Boolean));
  const sameSubnet = (ip) => {
    const c = parseCidr(ip);
    return Boolean(c) && subnets.some((s) => s.family === c.family && c.first >= s.first && c.first <= s.last);
  };
  const hosts = new Map();
  const host = (ip) => {
    if (!hosts.has(ip)) hosts.set(ip, { ip, mac: null, macRandom: false, hostnames: [], via: new Set(), isSelf: false, gatewayOf: [], icmp: null, openPorts: new Set(), refused: false });
    return hosts.get(ip);
  };
  for (const o of observations) {
    if (!o.ip || o.method === 'snmp') continue;
    const h = host(o.ip);
    if (PRESENCE.has(o.method)) h.via.add(o.method);
    const d = o.data ?? {};
    if (o.method === 'interface') {
      h.isSelf = true;
      if (o.mac) h.mac = o.mac;
    } else if (o.method === 'route') {
      if (!h.gatewayOf.includes(d.interfaceName)) h.gatewayOf.push(d.interfaceName);
    } else if (o.method === 'neighbor') {
      if (o.mac && !h.isSelf) {
        h.mac = o.mac;
        h.macRandom = isLocallyAdministeredMac(o.mac);
      }
    } else if (o.method === 'icmp') {
      if (d.reply) h.icmp = { timeMs: d.timeMs, ttl: d.ttl };
      else h.via.delete('icmp');
    } else if (o.method === 'tcp') {
      if (d.state === 'open' && Number.isInteger(d.port)) h.openPorts.add(d.port);
      else if (d.state === 'closed') h.refused = true;
    } else if (o.method === 'dns') {
      const names = Array.isArray(d.names) && d.names.length ? d.names : o.hostname ? [o.hostname] : [];
      for (const n of names) if (!h.hostnames.includes(n)) h.hostnames.push(n);
    }
  }
  const selfOs = OS_NAME[details.platform] ?? null;
  const present = [...hosts.values()]
    .filter((h) => h.isSelf || h.gatewayOf.length > 0 || h.mac || h.icmp || h.openPorts.size > 0 || h.refused)
    .map((h) => {
      const openPorts = [...h.openPorts].sort((a, b) => a - b);
      const c = classifyDevice({ isSelf: h.isSelf, selfOs, gatewayOf: h.gatewayOf, sameSubnet: sameSubnet(h.ip), icmp: h.icmp, openPorts, macRandom: h.macRandom });
      return { ip: h.ip, mac: h.mac, macRandom: h.macRandom, hostnames: h.hostnames, via: [...h.via].sort(), isSelf: h.isSelf, gateway: h.gatewayOf.length > 0, openPorts, type: c.type, typeCertainty: c.typeCertainty };
    });
  for (const h of present) h.identity = identityOf(h);

  const scope = analyzeScope((run.scope ?? []).map((e) => e.text), { snapshot: null, allowLoopback: true });
  return {
    run: { id: run.id, startedAt: run.startedAt, endedAt: new Date(Date.parse(run.startedAt) + (run.durationMs ?? 0)).toISOString(), status: run.status, methods: run.methods ?? [], interfaceName: run.interfaceName ?? null, scope: (run.scope ?? []).map((e) => e.text) },
    stages: [...(details.stagesDone ?? [])],
    subnets: (details.subnets ?? []).map((s) => ({ interfaceName: s.interfaceName, ipv4: [...(s.ipv4 ?? [])].sort() })),
    scope,
    hosts: present,
  };
}

/**
 * Compara dos relevamientos reconstruidos con snapshotRun.
 * @param {object} input
 * @param {ReturnType<typeof snapshotRun>} input.before  el anterior
 * @param {ReturnType<typeof snapshotRun>} input.after   el posterior
 * @param {{ macs: Set<string>, ips: Set<string> }} [input.earlier] identidades vistas en relevamientos que empezaron antes del posterior
 * @param {object[]} [input.inventory] inventario actual (para nombres, tipo y criticidad del usuario)
 * @param {{ before: object[], after: object[] }} [input.snmp] lecturas SNMP de cada momento (listSnmpReadings)
 * @param {{ before: object[], after: object[] }} [input.api] consultas por API de cada momento (listApiObservations, 15.10.3)
 * @param {Set<string>|null} [input.baseline] identidades aprobadas (fase 13, §4); null si todavía no se usa
 */
export function compareRuns({ before, after, earlier = { macs: new Set(), ips: new Set() }, inventory = [], snmp = null, api = null, baseline = null }) {
  const comparability = assessComparability(before, after);
  const changes = [];
  const outOfScope = [];

  // Inventario: datos del usuario por MAC o por IP.
  const invByMac = new Map(inventory.filter((d) => d.mac).map((d) => [d.mac, d]));
  const invByIp = new Map(inventory.filter((d) => d.ip).map((d) => [d.ip, d]));
  const inv = (h) => (h.mac && invByMac.get(h.mac)) || invByIp.get(h.ip) || null;
  const nameOf = (h) => inv(h)?.userName ?? h.hostnames?.[0] ?? null;
  const critical = (h) => inv(h)?.userCriticality === 'critical';
  const infra = (h) => INFRA.has(inv(h)?.userType ?? h.type);
  const approved = (h) => (baseline ? baseline.has(h.identity) || (h.mac ? false : baseline.has(`ip:${h.ip}`)) : null);
  const ref = (h) => ({ ip: h.ip, mac: h.mac, macRandom: h.macRandom, name: nameOf(h), type: inv(h)?.userType ?? h.type, deviceId: inv(h)?.id ?? null, approved: approved(h) });
  const push = (kind, h, certainty, detail, extra = {}) => {
    const c = { kind, identity: h.identity, device: ref(h), certainty, review: false, detail, ...extra };
    changes.push(c);
    return c;
  };

  // 1. Emparejar: por MAC; un equipo sin MAC (o que la ganó o la perdió) por IP.
  const byMacBefore = new Map(before.hosts.filter((h) => h.mac).map((h) => [h.mac, h]));
  const byIpBefore = new Map(before.hosts.map((h) => [h.ip, h]));
  const pairs = [];
  const matched = new Set();
  const unmatchedAfter = [];
  for (const a of after.hosts) {
    let b = a.mac ? byMacBefore.get(a.mac) : null;
    if (!b) {
      const c = byIpBefore.get(a.ip);
      if (c && !matched.has(c) && (!c.mac || !a.mac)) b = c;
    }
    if (b && !matched.has(b)) {
      matched.add(b);
      pairs.push([b, a]);
    } else unmatchedAfter.push(a);
  }
  const unmatchedBefore = before.hosts.filter((b) => !matched.has(b));

  // 2. MAC distinta en la misma IP: un solo cambio en lugar de un nuevo y un ausente.
  const afterRest = [];
  const beforeRest = new Set(unmatchedBefore);
  for (const a of unmatchedAfter) {
    const b = a.mac ? unmatchedBefore.find((x) => beforeRest.has(x) && x.ip === a.ip && x.mac && x.mac !== a.mac) : null;
    if (!b) {
      afterRest.push(a);
      continue;
    }
    beforeRest.delete(b);
    push('mac-changed', a, 'confirmed', `La IP ${a.ip} tenía la MAC ${b.mac} y ahora tiene ${a.mac}. Puede ser un reemplazo del equipo, el DHCP que reasignó la dirección o una suplantación.`, { before: { mac: b.mac }, after: { mac: a.mac }, gateway: Boolean(b.gateway || a.gateway) }).review = b.gateway || a.gateway || infra(b) || infra(a) || critical(b) || critical(a);
  }

  // 3. Nuevos y que volvieron.
  for (const a of afterRest) {
    const seen = a.mac ? earlier.macs.has(a.mac) : earlier.ips.has(a.ip);
    if (seen) push('returned', a, 'confirmed', `${label(a)} no estaba en el relevamiento anterior, pero ya se había visto antes en esta red.`);
    else push('new', a, 'confirmed', `${label(a)} no se había visto antes en esta red.${approved(a) ? ' Está aprobado en la línea base.' : ''}`).review = !approved(a);
  }

  // 4. Los que no respondieron en el posterior.
  const afterAvailable = new Set();
  if (after.stages.includes('passive')) ['interface', 'route', 'neighbor'].forEach((m) => afterAvailable.add(m));
  if (after.stages.includes('icmp')) afterAvailable.add('icmp');
  if (after.stages.includes('tcp')) afterAvailable.add('tcp');
  for (const b of beforeRest) {
    if (!inScope(after.scope, b.ip)) {
      outOfScope.push({ identity: b.identity, device: ref(b), detail: `${b.ip} quedó fuera del alcance del relevamiento posterior: no se sabe si sigue en la red.` });
      continue;
    }
    const usable = b.via.filter((m) => afterAvailable.has(m));
    const certainty = usable.some((m) => m === 'icmp' || m === 'tcp') ? 'probable' : usable.length ? 'possible' : 'unverifiable';
    const why =
      certainty === 'probable'
        ? 'No respondió en el relevamiento posterior. Puede estar apagado, desconectado o bloquear el ping.'
        : certainty === 'possible'
          ? 'Antes solo se lo vio en la tabla de vecinos, cuyas entradas vencen: que no esté ahora no prueba que se haya ido.'
          : `El relevamiento posterior no usó el método con el que se lo había visto (${b.via.join(', ') || 'ninguno'}).`;
    push('missing', b, certainty, `${label(b)}: ${why}`).review = critical(b) && certainty !== 'unverifiable';
  }

  // 5. MAC aleatoria: posible mismo equipo con otra MAC.
  const news = changes.filter((c) => c.kind === 'new' && c.device.macRandom);
  const gone = changes.filter((c) => c.kind === 'missing' && c.device.macRandom);
  for (const n of news) {
    const hn = after.hosts.find((h) => h.identity === n.identity);
    for (const g of gone) {
      const hb = before.hosts.find((h) => h.identity === g.identity);
      if (hn.ip === hb.ip || hn.hostnames.some((x) => hb.hostnames.includes(x))) {
        n.possiblySame = [...(n.possiblySame ?? []), g.identity];
        g.possiblySame = [...(g.possiblySame ?? []), n.identity];
      }
    }
  }

  // 6. Cambios de los equipos presentes en los dos.
  const bothTcp = before.stages.includes('tcp') && after.stages.includes('tcp');
  const bothDns = before.stages.includes('dns') && after.stages.includes('dns');
  for (const [b, a] of pairs) {
    if (b.mac && a.mac && b.ip !== a.ip) push('ip-changed', a, 'confirmed', `${label(a)} cambió de dirección: ${b.ip} → ${a.ip}.`, { before: { ip: b.ip }, after: { ip: a.ip } });
    if (bothDns && b.hostnames.length && a.hostnames.length && !a.hostnames.some((n) => b.hostnames.includes(n))) {
      push('name-changed', a, 'confirmed', `Nombre DNS distinto: ${b.hostnames.join(', ')} → ${a.hostnames.join(', ')}.`, { before: { names: b.hostnames }, after: { names: a.hostnames } });
    }
    if (bothTcp) {
      const opened = a.openPorts.filter((p) => !b.openPorts.includes(p));
      const closed = b.openPorts.filter((p) => !a.openPorts.includes(p));
      if (opened.length) {
        push('ports-opened', a, 'confirmed', `${label(a)}: puertos abiertos nuevos ${opened.join(', ')}.`, { ports: opened }).review = opened.some((p) => REVIEW_PORTS.includes(p));
      }
      if (closed.length) push('ports-closed', a, 'confirmed', `${label(a)}: ya no aceptan conexión los puertos ${closed.join(', ')}.`, { ports: closed });
    }
    const sameEvidence = before.stages.includes('tcp') === after.stages.includes('tcp');
    if (sameEvidence && b.type !== a.type && !(b.type === 'unknown' && a.type === 'unknown')) {
      push('type-changed', a, lower(b.typeCertainty, a.typeCertainty), `Tipo estimado distinto: ${b.type} → ${a.type}.`, { before: { type: b.type, certainty: b.typeCertainty }, after: { type: a.type, certainty: a.typeCertainty } });
    }
  }

  // 7. SNMP.
  const snmpResult = compareSnmp({ before, after, pairs, snmp, push, critical });
  // 8. Políticas de firewall leídas por API (15.10.3).
  const apiResult = compareApi({ after, api, push });

  const order = { true: 0, false: 1 };
  changes.sort((x, y) => order[x.review] - order[y.review] || COMPARISON_KINDS.indexOf(x.kind) - COMPARISON_KINDS.indexOf(y.kind) || ipSort(x.device.ip, y.device.ip));
  const counts = Object.fromEntries(COMPARISON_KINDS.map((k) => [k, changes.filter((c) => c.kind === k).length]));
  return {
    before: summary(before),
    after: summary(after),
    comparability,
    changes,
    outOfScope,
    counts,
    review: changes.filter((c) => c.review).length,
    unchanged: pairs.length - new Set(changes.filter((c) => pairs.some(([, a]) => a.identity === c.identity)).map((c) => c.identity)).size,
    snmp: snmpResult,
    api: apiResult,
  };
}

function label(h) {
  return h.mac ? `${h.ip} (${h.mac})` : h.ip;
}

function ipSort(a, b) {
  const pa = parseCidr(a ?? '');
  const pb = parseCidr(b ?? '');
  if (!pa || !pb) return String(a).localeCompare(String(b));
  return pa.family - pb.family || (pa.first < pb.first ? -1 : pa.first > pb.first ? 1 : 0);
}

function summary(s) {
  return { ...s.run, stages: s.stages, hostCount: s.hosts.length };
}

/** ¿Se pueden comparar? Avisos sobre alcance, métodos, subred de este equipo y estado. */
export function assessComparability(before, after) {
  const notes = [];
  const note = (code, level, text) => notes.push({ code, level, text });
  const sb = [...before.run.scope].sort();
  const sa = [...after.run.scope].sort();
  let overlap = true;
  if (sb.join('|') !== sa.join('|')) {
    const onlyBefore = sb.filter((x) => !sa.includes(x));
    const onlyAfter = sa.filter((x) => !sb.includes(x));
    overlap = before.scope.entries.some((e) => after.scope.entries.some((f) => e.family === f.family && e.span.first <= f.span.last && f.span.first <= e.span.last));
    note('scope', overlap ? 'warning' : 'error', overlap ? `Los alcances no son iguales${onlyBefore.length ? `; solo en el anterior: ${onlyBefore.join(', ')}` : ''}${onlyAfter.length ? `; solo en el posterior: ${onlyAfter.join(', ')}` : ''}. Lo que quedó fuera del posterior no se cuenta como ausente.` : 'Los alcances no tienen direcciones en común: no se pueden comparar.');
  }
  const has = (s, st) => s.stages.includes(st);
  if (has(before, 'icmp') !== has(after, 'icmp')) note('icmp', 'warning', `El ping se usó solo en el ${has(before, 'icmp') ? 'anterior' : 'posterior'}: los equipos que solo respondieron al ping pueden aparecer o faltar por eso.`);
  if (has(before, 'tcp') !== has(after, 'tcp')) note('tcp', 'warning', `La etapa TCP se completó solo en el ${has(before, 'tcp') ? 'anterior' : 'posterior'}: no se comparan los servicios ni el tipo estimado.`);
  else if (!has(before, 'tcp')) note('tcp', 'info', 'Ninguno de los dos completó la etapa TCP: no se comparan los servicios.');
  if (has(before, 'dns') !== has(after, 'dns') || !has(before, 'dns')) note('dns', 'info', 'No se comparan los nombres DNS: hace falta que los dos relevamientos hayan completado esa etapa.');
  const subnetsOf = (s) => s.subnets.map((x) => `${x.interfaceName}: ${x.ipv4.join(', ')}`).sort().join(' · ');
  if (subnetsOf(before) !== subnetsOf(after)) note('subnets', 'warning', `Este equipo estaba conectado distinto (anterior: ${subnetsOf(before) || 'sin datos'}; posterior: ${subnetsOf(after) || 'sin datos'}). Cambia lo que se ve de la tabla de vecinos.`);
  for (const [s, which] of [[before, 'anterior'], [after, 'posterior']]) {
    if (s.run.status !== 'completed') note(`status-${which}`, 'warning', `El relevamiento ${which} terminó como «${s.run.status}»: lo que no llegó a relevar no cuenta como ausente ni como cambio.`);
  }
  return { comparable: overlap, notes };
}

function compareSnmp({ before, after, pairs, snmp, push, critical }) {
  if (!snmp?.before?.length || !snmp?.after?.length) return { available: false, reason: 'Hace falta una lectura SNMP para cada momento.' };
  const model = (s, readings) => {
    const devices = s.hosts.map((h) => ({ id: h.identity, ip: h.ip, mac: h.mac, hostname: h.hostnames[0] ?? null, inferredType: h.type, inferredTypeCertainty: h.typeCertainty }));
    const r = applySnmp({ devices, readings });
    return { byId: new Map(r.devices.map((d) => [d.id, d])), model: r.model };
  };
  const mb = model(before, snmp.before);
  const ma = model(after, snmp.after);
  const best = (d) => {
    const list = d?.snmp?.locations ?? [];
    return list.find((x) => x.certainty === 'probable') ?? list[0] ?? null;
  };
  for (const [b, a] of pairs) {
    const lb = best(mb.byId.get(b.identity));
    const la = best(ma.byId.get(a.identity));
    if (lb && la && (lb.switchIp !== la.switchIp || lb.port !== la.port)) {
      push('snmp-location-changed', a, lower(lb.certainty, la.certainty), `Se lo vio en otro puerto: ${lb.switchName ?? lb.switchIp} ${lb.port} → ${la.switchName ?? la.switchIp} ${la.port}.`, { before: { switchIp: lb.switchIp, port: lb.port }, after: { switchIp: la.switchIp, port: la.port } });
    }
    const vb = new Set((mb.byId.get(b.identity)?.snmp?.vlans ?? []).map((v) => v.vlan));
    const va = new Set((ma.byId.get(a.identity)?.snmp?.vlans ?? []).map((v) => v.vlan));
    if (vb.size && va.size && ([...vb].some((v) => !va.has(v)) || [...va].some((v) => !vb.has(v)))) {
      push('snmp-vlan-changed', a, lower(lb?.certainty ?? 'probable', la?.certainty ?? 'probable'), `VLAN observada distinta: ${[...vb].join(', ')} → ${[...va].join(', ')}.`, { before: { vlans: [...vb] }, after: { vlans: [...va] } }).review = critical(a) || critical(b);
    }
  }
  // Nombre del sistema de los equipos consultados en los dos momentos.
  const sysB = new Map(snmp.before.map((r) => [r.ip, r.data?.system?.name ?? null]));
  for (const r of snmp.after) {
    const nb = sysB.get(r.ip);
    const na = r.data?.system?.name ?? null;
    if (nb && na && nb !== na) {
      const h = after.hosts.find((x) => x.ip === r.ip) ?? { ip: r.ip, mac: null, macRandom: false, hostnames: [], identity: `ip:${r.ip}`, type: 'unknown' };
      push('snmp-name-changed', h, 'confirmed', `Nombre del sistema (SNMP) distinto: ${nb} → ${na}.`, { before: { name: nb }, after: { name: na } });
    }
  }
  // Enlaces LLDP/CDP.
  const key = (l) => [`${l.from.ip}:${l.from.port}`, `${l.to.ip ?? l.to.deviceId}:${l.to.port ?? ''}`].sort().join(' ↔ ');
  const links = (m) => new Map(m.model.links.filter((l) => l.source === 'lldp' || l.source === 'cdp').map((l) => [key(l), l]));
  const lb = links(mb);
  const la = links(ma);
  const fake = (l) => ({ ip: l.from.ip, mac: null, macRandom: false, hostnames: l.from.name ? [l.from.name] : [], identity: `ip:${l.from.ip}`, type: 'unknown' });
  for (const [k, l] of la) if (!lb.has(k)) push('snmp-link-added', fake(l), 'confirmed', `Enlace ${l.source.toUpperCase()} nuevo: ${k}.`, { link: k });
  for (const [k, l] of lb) if (!la.has(k)) push('snmp-link-removed', fake(l), 'probable', `Enlace ${l.source.toUpperCase()} que ya no se informa: ${k}. Puede estar desconectado o el vecino dejó de anunciarse.`, { link: k });

  // Fase 15 (15.6.4): lo leído de cada equipo consultado en los dos momentos.
  const readB = new Map(snmp.before.map((r) => [r.ip, r]));
  let devicesCompared = 0;
  for (const r of snmp.after) {
    const rb = readB.get(r.ip);
    if (!rb?.data || !r.data) continue;
    devicesCompared++;
    const h = after.hosts.find((x) => x.ip === r.ip) ?? { ip: r.ip, mac: null, macRandom: false, hostnames: r.data.system?.name ? [r.data.system.name] : [], identity: `ip:${r.ip}`, type: 'unknown' };
    for (const c of compareReadings(toUnified(rb.data, { ip: rb.ip, observedAt: rb.observedAt }), toUnified(r.data, { ip: r.ip, observedAt: r.observedAt }), { before: rb.data, after: r.data })) {
      push(c.kind, h, c.certainty, c.detail, c.extra);
    }
  }
  return { available: true, readings: { before: snmp.before.length, after: snmp.after.length }, devicesCompared };
}

const IDENTITY_LABEL = { vendor: 'Fabricante', model: 'Modelo', firmware: 'Firmware', os: 'Sistema' };
const OPER = { up: 'activa', down: 'caída', lowerLayerDown: 'caída', dormant: 'en espera', notPresent: 'ausente' };
const MODE = { access: 'acceso', trunk: 'troncal', routed: 'enrutada' };
const COMPARED_CLASSES = new Set(['physical', 'aggregate']);
const MAX_LISTED = 10;
const listText = (items) => (items.length > MAX_LISTED ? `${items.slice(0, MAX_LISTED).join('; ')}; y ${items.length - MAX_LISTED} más` : items.join('; '));
const ifName = (i) => i.name ?? i.descr ?? `interfaz ${i.index}`;
const vlanText = (list) => (list.length ? list.join(', ') : '—');

/** Si la tabla de rutas de una lectura está completa (ni cortada ni con error). */
function routesComplete(data) {
  const t = data?.tables ?? {};
  const st = ['inetCidrRouteTable', 'ipCidrRouteTable'].map((k) => t[k]?.status).filter(Boolean);
  return st.includes('ok') && !st.includes('truncated');
}

/**
 * Cambios entre dos lecturas del mismo equipo (fase 15, 15.6.4), sobre el modelo unificado.
 * @returns {Array<{ kind: string, certainty: string, detail: string, extra: object }>}
 */
export function compareReadings(ub, ua, { before = null, after = null } = {}) {
  const out = [];
  const who = ua.device.name ?? ua.ip ?? 'el equipo';

  // Identificación: solo si las dos lecturas sacan el dato de la misma fuente.
  for (const field of Object.keys(IDENTITY_LABEL)) {
    const b = ub.device.identity?.[field];
    const a = ua.device.identity?.[field];
    if (!b?.value || !a?.value || b.source !== a.source) continue;
    if (String(b.value).trim().toLowerCase() === String(a.value).trim().toLowerCase()) continue;
    out.push({
      kind: 'snmp-identity-changed',
      certainty: lower(b.certainty === 'confirmed' ? 'confirmed' : 'probable', a.certainty === 'confirmed' ? 'confirmed' : 'probable'),
      detail: `${who}: ${IDENTITY_LABEL[field]} distinto: ${b.value} → ${a.value}.`,
      extra: { field, source: a.source, before: { value: b.value }, after: { value: a.value } },
    });
  }

  // Interfaces físicas y agregadas: por nombre si es único en las dos lecturas; si no, por índice.
  const keyed = (list) => {
    const names = new Map();
    for (const i of list) names.set(ifName(i), (names.get(ifName(i)) ?? 0) + 1);
    return new Map(list.map((i) => [names.get(ifName(i)) === 1 ? `n:${ifName(i)}` : `i:${i.index}`, i]));
  };
  const ib = keyed(ub.interfaces ?? []);
  const ia = keyed(ua.interfaces ?? []);
  const state = [];
  const trunks = [];
  for (const [k, a] of ia) {
    const b = ib.get(k);
    if (!b || !COMPARED_CLASSES.has(a.class) || !COMPARED_CLASSES.has(b.class)) continue;
    const parts = {};
    if (OPER[b.operStatus] && OPER[a.operStatus] && OPER[b.operStatus] !== OPER[a.operStatus]) parts.operStatus = [b.operStatus, a.operStatus];
    if (MODE[b.mode] && MODE[a.mode] && b.mode !== a.mode) parts.mode = [b.mode, a.mode];
    if (Object.keys(parts).length) state.push({ name: ifName(a), index: a.index, ...parts });
    if (b.mode === 'trunk' && a.mode === 'trunk' && Array.isArray(b.allowedVlans) && Array.isArray(a.allowedVlans)) {
      const added = a.allowedVlans.filter((v) => !b.allowedVlans.includes(v));
      const removed = b.allowedVlans.filter((v) => !a.allowedVlans.includes(v));
      if (added.length || removed.length) trunks.push({ name: ifName(a), index: a.index, added, removed });
    }
  }
  if (state.length) {
    const text = state.map((x) => [x.operStatus && `${OPER[x.operStatus[0]]} → ${OPER[x.operStatus[1]]}`, x.mode && `${MODE[x.mode[0]]} → ${MODE[x.mode[1]]}`].filter(Boolean).join(', ')).map((t, n) => `${state[n].name}: ${t}`);
    out.push({
      kind: 'snmp-interface-changed',
      certainty: 'confirmed',
      detail: `${who}: ${state.length} interfaz(es) cambiaron de estado o de modo: ${listText(text)}.`,
      extra: { interfaces: state },
    });
  }
  for (const t of trunks) {
    out.push({
      kind: 'snmp-trunk-vlans-changed',
      certainty: 'confirmed',
      detail: `${who}, troncal ${t.name}: ${[t.added.length && `VLAN agregadas ${vlanText(t.added)}`, t.removed.length && `VLAN quitadas ${vlanText(t.removed)}`].filter(Boolean).join('; ')}.`,
      extra: { interface: t.name, index: t.index, added: t.added, removed: t.removed },
    });
  }

  // Rutas: red de destino → siguientes saltos, solo con las dos tablas completas.
  if (ub.routing && ua.routing && (!before || routesComplete(before)) && (!after || routesComplete(after))) {
    const table = (u) => {
      const m = new Map();
      const add = (network, hop) => m.set(network, [...new Set([...(m.get(network) ?? []), hop])].sort());
      for (const g of u.routing.defaultGateways) add(g.nextHop.includes(':') ? '::/0' : '0.0.0.0/0', g.nextHop);
      for (const x of u.routing.routed) add(x.network, x.nextHop);
      return m;
    };
    const rb = table(ub);
    const ra = table(ua);
    const added = [...ra.keys()].filter((n) => !rb.has(n)).map((n) => ({ network: n, nextHops: ra.get(n) }));
    const removed = [...rb.keys()].filter((n) => !ra.has(n)).map((n) => ({ network: n, nextHops: rb.get(n) }));
    const changed = [...ra.keys()].filter((n) => rb.has(n) && rb.get(n).join() !== ra.get(n).join()).map((n) => ({ network: n, before: rb.get(n), after: ra.get(n) }));
    if (added.length || removed.length || changed.length) {
      const parts = [
        added.length && `agregadas ${listText(added.map((x) => `${x.network} por ${x.nextHops.join(', ')}`))}`,
        removed.length && `quitadas ${listText(removed.map((x) => `${x.network} por ${x.nextHops.join(', ')}`))}`,
        changed.length && `con otro siguiente salto ${listText(changed.map((x) => `${x.network}: ${x.before.join(', ')} → ${x.after.join(', ')}`))}`,
      ].filter(Boolean);
      out.push({ kind: 'snmp-routes-changed', certainty: 'confirmed', detail: `${who}: rutas ${parts.join('; ')}.`, extra: { added, removed, changed } });
    }
  }
  return out;
}

/* ---------- Políticas de firewall (fase 15, bloque 15.10.3) ---------- */

const POLICY_FIELDS = Object.freeze({ action: 'acción', enabled: 'estado', fromZones: 'origen (zonas)', toZones: 'destino (zonas)', sources: 'direcciones de origen', destinations: 'direcciones de destino', services: 'servicios', log: 'registro', nat: 'NAT' });
const policyId = (p) => (p.id !== null && p.id !== undefined ? `id:${p.id}` : p.name ? `name:${p.name}` : null);
const policyText = (p) => `${p.name ? `«${p.name}»` : 'sin nombre'}${p.id !== null && p.id !== undefined ? ` (id ${p.id})` : ''}`;
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Políticas agregadas, quitadas y cambiadas entre dos lecturas del mismo equipo, por su id o, si no
 * tiene, por su nombre. Una política sin id ni nombre no se puede seguir: no se compara. El cambio de
 * posición se informa aparte del de los campos.
 */
export function comparePolicies(before = [], after = []) {
  const map = (list) => new Map(list.map((p) => [policyId(p), p]).filter(([k]) => k));
  const b = map(before);
  const a = map(after);
  const added = [...a.entries()].filter(([k]) => !b.has(k)).map(([k, p]) => ({ key: k, name: p.name ?? null, id: p.id ?? null, order: p.order ?? null, action: p.action ?? null, vendorAction: p.vendorAction ?? null }));
  const removed = [...b.entries()].filter(([k]) => !a.has(k)).map(([k, p]) => ({ key: k, name: p.name ?? null, id: p.id ?? null, order: p.order ?? null, action: p.action ?? null, vendorAction: p.vendorAction ?? null }));
  const changed = [];
  for (const [k, pa] of a) {
    const pb = b.get(k);
    if (!pb) continue;
    // La acción se compara con la del equipo tal cual: «deny» y «reject» son ambas una denegación.
    const val = (p, f) => (f === 'action' ? p.vendorAction ?? p.action ?? null : p[f] ?? null);
    const fields = Object.keys(POLICY_FIELDS).filter((f) => !same(val(pb, f), val(pa, f)));
    const moved = (pb.order ?? null) !== (pa.order ?? null);
    if (fields.length || moved) changed.push({ key: k, name: pa.name ?? null, id: pa.id ?? null, fields, before: Object.fromEntries(fields.map((f) => [f, val(pb, f)])), after: Object.fromEntries(fields.map((f) => [f, val(pa, f)])), order: moved ? { before: pb.order ?? null, after: pa.order ?? null } : null });
  }
  return { added, removed, changed };
}

function compareApi({ after, api, push }) {
  if (!api?.before?.length || !api?.after?.length) return { available: false, reason: 'Hace falta una consulta por API del equipo para cada momento.' };
  const readB = new Map(api.before.map((r) => [r.ip, r]));
  let devicesCompared = 0;
  for (const r of api.after) {
    const rb = readB.get(r.ip);
    if (!Array.isArray(rb?.data?.policies) || !Array.isArray(r.data?.policies)) continue;
    devicesCompared++;
    if (rb.runId === r.runId) continue;
    const d = comparePolicies(rb.data.policies, r.data.policies);
    if (!d.added.length && !d.removed.length && !d.changed.length) continue;
    const h = after.hosts.find((x) => x.ip === r.ip) ?? { ip: r.ip, mac: null, macRandom: false, hostnames: r.data.system?.name ? [r.data.system.name] : [], identity: `ip:${r.ip}`, type: 'unknown' };
    const who = r.data.system?.name ?? r.ip;
    const parts = [
      d.added.length && `agregadas ${listText(d.added.map(policyText))}`,
      d.removed.length && `quitadas ${listText(d.removed.map(policyText))}`,
      d.changed.length && `cambiadas ${listText(d.changed.map((c) => `${policyText(c)}: ${[...c.fields.map((f) => POLICY_FIELDS[f]), ...(c.order ? [`posición ${c.order.before ?? '¿?'} → ${c.order.after ?? '¿?'}`] : [])].join(', ')}`))}`,
    ].filter(Boolean);
    push('api-policies-changed', h, 'confirmed', `${who}: políticas de firewall (API) ${parts.join('; ')}.`, { readings: { before: { runId: rb.runId, observedAt: rb.observedAt }, after: { runId: r.runId, observedAt: r.observedAt } }, added: d.added, removed: d.removed, changed: d.changed });
  }
  return { available: true, readings: { before: api.before.length, after: api.after.length }, devicesCompared };
}

/**
 * Eventos (avisos) de una comparación (fase 13, §6): los cambios marcados para revisar. El
 * `fingerprint` es estable para que el estado que les da el usuario se conserve:
 * - un equipo nuevo, una MAC que cambió en una IP, puertos nuevos o una VLAN distinta son el
 *   mismo evento si se repiten igual (por ejemplo, una MAC que vuelve a alternar);
 * - "no respondió" y "volvió" son de ese par de relevamientos.
 */
export function eventsFromComparison(result) {
  const afterId = result.after.id;
  return result.changes
    .filter((c) => c.review)
    .map((c) => {
      let fingerprint;
      if (c.kind === 'new') fingerprint = `new:${c.identity}`;
      else if (c.kind === 'mac-changed') fingerprint = `mac-changed:${c.device.ip}:${c.before.mac}>${c.after.mac}`;
      else if (c.kind === 'ports-opened') fingerprint = `ports-opened:${c.identity}:${c.ports.join(',')}`;
      else if (c.kind === 'snmp-vlan-changed') fingerprint = `snmp-vlan-changed:${c.identity}:${c.before.vlans.join(',')}>${c.after.vlans.join(',')}`;
      else fingerprint = `${c.kind}:${c.identity}:${afterId}`;
      const { kind, identity, certainty, detail, device, ...rest } = c;
      delete rest.review;
      return { kind, identity, certainty, fingerprint, detail: { text: detail, device, ...rest } };
    });
}
