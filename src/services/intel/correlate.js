/**
 * Correlación entre equipos (fase 15, bloque 15.6; especificación §8). Función pura, derivada al
 * leer: nada de esto se guarda, salvo el estado que el usuario da a cada discrepancia.
 *
 * A partir de la última lectura de cada equipo, convertida al modelo unificado:
 * - **Asocia** cada equipo leído con el inventario: por IP de administración, MAC de chasis o MAC
 *   de una interfaz. Dos lecturas del mismo equipo por IP distintas se reconocen por el número de
 *   serie confirmado o la MAC de chasis.
 * - **Enlaces:** los informados por LLDP, CDP o la tabla de vecinos del fabricante, deduplicados
 *   cuando los informan los dos extremos o los dos protocolos. Cada uno lleva su clase de evidencia
 *   (§8.1): **corroborada** si lo confirman dos fuentes independientes (los dos extremos, o un
 *   protocolo de vecinos más la tabla de reenvío); **confirmada** con una sola fuente directa;
 *   **desconocida** si se sabe que hay un vecino pero no quién es. Los enlaces que salen solo de la
 *   tabla de reenvío son **inferidos** y los arma services/snmp/model.js (applySnmp).
 * - **Tipo de enlace:** entre switches, de router, de firewall, de AP, hacia un equipo final u otro;
 *   troncal con sus VLAN permitidas si alguna punta es troncal.
 * - **Capa lógica:** gateways por interfaz de VLAN (`irb`, `vlan`, SVI) o subinterfaz, y las
 *   subredes que enruta cada equipo.
 * - **Discrepancias** (§8.3): diferencias entre fuentes que no se resuelven solas.
 *
 * Una conexión física nunca es confirmada si solo sale de datos indirectos.
 */
import { toUnified } from './model.js';

/** Clases de evidencia, de mayor a menor (§8.1). */
export const EVIDENCE_CLASSES = Object.freeze(['corroborated', 'confirmed', 'inferred', 'unknown']);

/** Tipos de enlace (§8.2). */
export const LINK_TYPES = Object.freeze(['switch-switch', 'router', 'firewall', 'access-point', 'end-device', 'other']);

/** Tipos de discrepancia (§8.3). `vlan-mismatch` sigue en la segmentación (fase 12). */
export const DISCREPANCY_KINDS = Object.freeze([
  'neighbor-port-mismatch', // el vecino por LLDP/CDP en un puerto y su MAC en la tabla de reenvío de otro
  'identity-mismatch', // dos fuentes confirmadas dan distinto fabricante, modelo, firmware, sistema o serie
  'link-speed-mismatch', // las dos puntas de un enlace con velocidades distintas
  'native-vlan-mismatch', // dos troncales enfrentados con distinta VLAN nativa
  'allowed-vlans-mismatch', // una VLAN permitida en una punta de un troncal y no en la otra
  'neighbor-name-mismatch', // el nombre que anuncia un vecino no es el del inventario
]);

/** Estados que el usuario da a una discrepancia (tabla intel_discrepancies, migración v8). */
export const DISCREPANCY_STATUSES = Object.freeze(['open', 'reviewed', 'expected', 'false-positive']);

const END_DEVICE_TYPES = new Set(['server', 'workstation', 'printer', 'ip-camera', 'voip-phone', 'iot']);
const LOCATING = new Set(['learned', 'other']);
const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const lower = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
/** Nombre corto: sin el dominio («sw1.empresa.local» → «sw1»). */
const shortName = (s) => lower(s).split('.')[0];
const sortedNums = (list) => [...new Set(list)].sort((a, b) => a - b);

/**
 * @param {object} input
 * @param {object[]} input.devices  inventario (repo.listDevices, o la salida de applySnmp)
 * @param {{ ip: string, runId: number, observedAt: string, data: object }[]} input.readings  la última lectura de cada IP
 * @param {number|null} [input.now]  milisegundos, para la antigüedad de la tabla de reenvío (N-D7)
 * @param {number} [input.staleDays]
 * @param {Map<string, {status: string, note: string|null, updatedAt: string}>} [input.statuses]  estado de cada discrepancia por huella
 * @param {Set<string>} [input.apiAdapters]  adaptadores con una credencial de API en la red (15.9.1), para el perfil de capacidades
 * @param {object[]} [input.apiReadings]  la última lectura por API de cada IP (15.9.3.1, repo.listApiReadings): se
 *   une con la SNMP de la misma IP; una IP leída solo por API también es un equipo leído
 */
export function correlate({ devices = [], readings = [], now = null, staleDays, statuses = new Map(), apiAdapters = null, apiReadings = [] } = {}) {
  const byIp = new Map(devices.filter((d) => d.ip).map((d) => [d.ip, d]));
  const byMac = new Map(devices.filter((d) => d.mac).map((d) => [d.mac, d]));

  // 1. Cada lectura en el modelo unificado, con las direcciones y las MAC propias del equipo.
  // Con la lectura por API de la misma IP (15.9.3.1); las IP leídas solo por API, al final.
  const apiByIp = new Map(apiReadings.filter((a) => a?.ip).map((a) => [a.ip, a]));
  const snmpIps = new Set(readings.map((r) => r.ip));
  const all = [
    ...readings.map((r) => ({ r, api: apiByIp.get(r.ip) ?? null })),
    ...apiReadings.filter((a) => a?.ip && a.data && !snmpIps.has(a.ip)).map((a) => ({ r: { ip: a.ip, runId: a.runId, observedAt: a.observedAt, data: null }, api: a })),
  ];
  const nodes = all.map(({ r, api }) => {
    const u = toUnified(r.data, { ip: r.ip, observedAt: r.observedAt, now, staleDays, apiCredential: apiAdapters ?? false, api });
    const ips = new Set([r.ip, ...u.addresses.map((a) => a.ip)].filter(Boolean));
    const chassis = new Set([u.device.chassisMac, u.device.lldpChassisId].filter((m) => typeof m === 'string' && MAC_RE.test(m)));
    const portMacs = new Set(u.interfaces.map((i) => i.mac).filter(Boolean));
    return { r, u, ips, chassis, portMacs, key: `ip:${r.ip}` };
  });

  // 2. Asociación con el inventario.
  for (const n of nodes) {
    const matchedBy = [];
    let device = byIp.get(n.r.ip) ?? null;
    if (device) matchedBy.push('ip');
    if (!device) {
      for (const ip of n.ips) if (byIp.has(ip)) { device = byIp.get(ip); matchedBy.push('ip'); break; }
    }
    const chassisDevice = [...n.chassis].map((m) => byMac.get(m)).find(Boolean) ?? null;
    if (chassisDevice && (!device || device.id === chassisDevice.id)) {
      device ??= chassisDevice;
      matchedBy.push('chassis-mac');
    }
    const portDevice = [...n.portMacs].map((m) => byMac.get(m)).find(Boolean) ?? null;
    if (portDevice && (!device || device.id === portDevice.id)) {
      device ??= portDevice;
      matchedBy.push('port-mac');
    }
    n.device = device;
    n.matchedBy = [...new Set(matchedBy)];
    if (device) n.key = `device:${device.id}`;
  }
  // El mismo equipo leído por dos IP: número de serie confirmado o MAC de chasis iguales.
  const serialOf = (n) => (n.u.device.identity?.serial?.certainty === 'confirmed' ? n.u.device.serial : null);
  for (const n of nodes) {
    n.sameAs = nodes.filter((o) => o !== n && ((serialOf(n) && serialOf(n) === serialOf(o)) || [...n.chassis].some((m) => o.chassis.has(m)))).map((o) => o.r.ip);
  }

  /** Lectura de un vecino: por MAC de chasis o de interfaz, por dirección de administración o por nombre. */
  const nodeOf = (from, nb) => {
    const chassis = nb.remoteChassisIdSubtype === 'macAddress' || nb.protocol !== 'lldp' ? nb.remoteChassisId : null;
    const portMac = nb.remotePortIdSubtype === 'macAddress' ? nb.remotePortId : null;
    for (const o of nodes) {
      if (o === from) continue;
      if (chassis && (o.chassis.has(chassis) || o.portMacs.has(chassis))) return o;
      if (portMac && o.portMacs.has(portMac)) return o;
      if (nb.managementAddresses.some((ip) => o.ips.has(ip))) return o;
    }
    if (!chassis && nb.remoteName) {
      const same = nodes.filter((o) => o !== from && shortName(o.u.device.name) && shortName(o.u.device.name) === shortName(nb.remoteName));
      if (same.length === 1) return same[0];
    }
    return null;
  };
  const deviceOf = (nb) => {
    for (const ip of nb.managementAddresses) if (byIp.has(ip)) return byIp.get(ip);
    for (const m of [nb.remoteChassisId, nb.remotePortIdSubtype === 'macAddress' ? nb.remotePortId : null]) if (m && byMac.has(m)) return byMac.get(m);
    return null;
  };

  // 3. Enlaces informados por los vecinos.
  const segments = [];
  const evidenceOf = (n, nb) => ({
    source: nb.protocol === 'lldp' || nb.protocol === 'cdp' ? nb.protocol : `vendor:${nb.protocol}`,
    method: nb.via === 'api' ? 'API (vecinos LLDP)' : nb.protocol === 'lldp' ? 'lldpRemTable' : nb.protocol === 'cdp' ? 'cdpCacheTable' : 'tabla de vecinos del fabricante',
    origin: n.r.ip,
    runId: n.r.runId,
    observedAt: n.r.observedAt,
    detail: `${n.u.device.name ?? n.r.ip} informa en ${portName(n, nb.localIfIndex) ?? nb.localPortName ?? 'un puerto sin identificar'} al vecino ${nb.remoteName ?? nb.remoteChassisId ?? nb.managementAddresses[0] ?? 'sin nombre'}${nb.remotePortId ? ` (puerto ${nb.remotePortDesc ?? nb.remotePortId})` : ''}.`,
  });
  for (const n of nodes) {
    for (const nb of n.u.neighbors) {
      const other = nodeOf(n, nb);
      const inv = other ? other.device : deviceOf(nb);
      const localIf = Number.isInteger(nb.localIfIndex) ? nb.localIfIndex : null;
      const remoteIf = other ? matchInterface(other.u.interfaces, nb) : null;
      // Sin índice (una interfaz leída solo por API, 15.9.3.1): el nombre del puerto local.
      const a = { node: n, ifIndex: localIf, portName: localIf === null ? (nb.localPortName ?? null) : null };
      const b = other
        ? { node: other, ifIndex: remoteIf }
        : { node: null, device: inv, ifIndex: null, external: { name: nb.remoteName, chassis: nb.remoteChassisId, addresses: nb.managementAddresses, port: nb.remotePortDesc ?? nb.remotePortId, capabilities: nb.capabilities, platform: nb.platform } };
      if ((other && other.key === n.key) || (inv && n.device && inv.id === n.device.id)) continue;
      addSegment(segments, a, b, evidenceOf(n, nb), nb);
    }
  }

  // 4. Corroboración por la tabla de reenvío: la MAC del otro extremo aprendida en ese puerto.
  for (const s of segments) {
    for (const [here, there] of [[s.a, s.b], [s.b, s.a]]) {
      if (!here.node || here.ifIndex === null) continue;
      // MAC del otro extremo: las propias si se leyó; si no, la del inventario o la de chasis que anuncia.
      const own = there.node
        ? new Set([...there.node.chassis, ...there.node.portMacs])
        : new Set([there.device?.mac, there.external?.chassis].filter((m) => typeof m === 'string' && MAC_RE.test(m)));
      if (!own.size) continue;
      const group = aggregateGroup(here.node.u.interfaces, here.ifIndex);
      const hit = here.node.u.fdb.find((f) => LOCATING.has(f.status) && own.has(f.mac) && group.has(f.ifIndex));
      if (hit) {
        s.evidence.push({ source: 'fdb', method: 'tabla de reenvío', origin: here.node.r.ip, runId: here.node.r.runId, observedAt: here.node.r.observedAt, detail: `La MAC ${hit.mac} de ${nodeName(there.node) ?? there.device?.hostname ?? there.external?.name ?? 'el vecino'} está aprendida en ${portName(here.node, hit.ifIndex) ?? `la interfaz ${hit.ifIndex}`} de ${nodeName(here.node)}.` });
      }
    }
  }

  // 5. Clase, tipo, troncal y discrepancias de cada enlace.
  const discrepancies = [];
  const pushDiscrepancy = (d) => {
    if (discrepancies.some((x) => x.fingerprint === d.fingerprint)) return;
    const st = statuses.get(d.fingerprint);
    discrepancies.push({ ...d, status: st?.status ?? 'open', note: st?.note ?? null, statusUpdatedAt: st?.updatedAt ?? null });
  };
  const links = segments.map((s) => {
    const sources = new Set(s.evidence.map((e) => e.source));
    const origins = new Set(s.evidence.filter((e) => e.source !== 'fdb').map((e) => e.origin));
    const direct = s.evidence.some((e) => e.source !== 'fdb');
    const known = (e) => Boolean(e.node || e.device || e.external?.name || e.external?.chassis || e.external?.addresses?.length);
    const knownRemote = known(s.a) && known(s.b);
    let evidenceClass;
    if (!knownRemote) evidenceClass = 'unknown';
    else if (direct && (origins.size >= 2 || sources.has('fdb'))) evidenceClass = 'corroborated';
    else evidenceClass = 'confirmed';
    const ia = ifaceOf(s.a);
    const ib = ifaceOf(s.b);
    const trunk = trunkOf(ia, ib);
    const link = {
      key: s.key,
      a: endpoint(s.a),
      b: endpoint(s.b),
      type: linkType(s.a, s.b, s.capabilities),
      evidenceClass,
      certainty: evidenceClass === 'unknown' ? 'possible' : 'confirmed',
      trunk,
      evidence: s.evidence,
      discrepancies: [],
    };
    for (const d of linkDiscrepancies(s, ia, ib)) {
      pushDiscrepancy(d);
      link.discrepancies.push(d.fingerprint);
    }
    return link;
  });

  // 6. Discrepancias de cada equipo: vecino en un puerto y su MAC en otro; identidad; nombre.
  for (const s of segments) {
    for (const [here, there] of [[s.a, s.b], [s.b, s.a]]) {
      if (!here.node || here.ifIndex === null) continue;
      const chassis = there.node ? [...there.node.chassis] : (there.external?.chassis && MAC_RE.test(there.external.chassis) ? [there.external.chassis] : []);
      if (!chassis.length) continue;
      const group = aggregateGroup(here.node.u.interfaces, here.ifIndex);
      // Puertos de esta misma pareja de equipos (enlaces paralelos): ahí la MAC también es correcta.
      const sameLinkIfs = new Set(segments.filter((o) => o.key.split('#')[0] === s.key.split('#')[0]).flatMap((o) => [o.a, o.b]).filter((e) => e.node === here.node && e.ifIndex !== null).flatMap((e) => [...aggregateGroup(here.node.u.interfaces, e.ifIndex)]));
      const elsewhere = here.node.u.fdb.find((f) => LOCATING.has(f.status) && chassis.includes(f.mac) && Number.isInteger(f.ifIndex) && !group.has(f.ifIndex) && !sameLinkIfs.has(f.ifIndex));
      if (!elsewhere) continue;
      const proto = s.evidence.find((e) => e.origin === here.node.r.ip && e.source !== 'fdb')?.source ?? s.evidence.find((e) => e.source !== 'fdb')?.source ?? 'lldp';
      pushDiscrepancy({
        fingerprint: `neighbor-port-mismatch:${here.node.r.ip}:${here.ifIndex}:${elsewhere.mac}`,
        kind: 'neighbor-port-mismatch',
        devices: [here.node.r.ip],
        title: `${nodeName(there.node) ?? there.external?.name ?? elsewhere.mac}: ${proto.toUpperCase()} y la tabla de reenvío no coinciden en el puerto`,
        a: { source: proto, value: portName(here.node, here.ifIndex) ?? `interfaz ${here.ifIndex}`, detail: `${proto.toUpperCase()} lo informa como vecino en ese puerto.` },
        b: { source: 'fdb', value: portName(here.node, elsewhere.ifIndex) ?? `interfaz ${elsewhere.ifIndex}`, detail: `La tabla de reenvío aprendió la MAC ${elsewhere.mac} en ese puerto.` },
        observedAt: here.node.r.observedAt,
      });
    }
    // Nombre anunciado por el vecino frente al del inventario (nombre DNS o NetBIOS relevado).
    for (const e of s.evidence.filter((x) => x.source !== 'fdb')) {
      const reporter = s.a.node?.r.ip === e.origin ? s.a : s.b;
      const remote = reporter === s.a ? s.b : s.a;
      const announced = remote.node ? null : remote.external?.name;
      const inv = remote.node?.device ?? remote.device;
      if (!announced || !inv?.hostname || shortName(announced) === shortName(inv.hostname)) continue;
      pushDiscrepancy({
        fingerprint: `neighbor-name-mismatch:${inv.ip ?? inv.id}:${shortName(announced)}`,
        kind: 'neighbor-name-mismatch',
        devices: [e.origin, inv.ip].filter(Boolean),
        title: `${inv.ip ?? 'Equipo'}: el nombre anunciado por ${e.source.toUpperCase()} no es el del inventario`,
        a: { source: e.source, value: announced, detail: e.detail },
        b: { source: 'discovery', value: inv.hostname, detail: 'Nombre del inventario (DNS o NetBIOS).' },
        observedAt: e.observedAt,
      });
    }
  }
  for (const n of nodes) {
    for (const [field, idf] of Object.entries(n.u.device.identity ?? {})) {
      if (!idf || typeof idf !== 'object' || idf.certainty !== 'confirmed') continue;
      for (const o of idf.others ?? []) {
        if (o.certainty !== 'confirmed') continue;
        pushDiscrepancy({
          fingerprint: `identity-mismatch:${n.r.ip}:${field}:${lower(o.value)}`,
          kind: 'identity-mismatch',
          devices: [n.r.ip],
          field,
          title: `${nodeName(n)}: dos fuentes confirmadas dan distinto ${FIELD_LABEL[field] ?? field}`,
          a: { source: idf.source, value: idf.value, detail: 'Valor que se muestra.' },
          b: { source: o.source, value: o.value, detail: 'Otra fuente confirmada.' },
          observedAt: n.r.observedAt,
        });
      }
    }
  }

  // 7. Capa lógica: gateways por interfaz de VLAN o subinterfaz, y subredes enrutadas.
  const gateways = [];
  const routed = [];
  for (const n of nodes) {
    const ifs = new Map(n.u.interfaces.map((i) => [i.index, i]));
    for (const a of n.u.addresses) {
      const i = ifs.get(a.ifIndex);
      if (!i || !(i.class === 'vlan' || i.class === 'logical')) continue;
      const v = vlanOfInterface(i);
      gateways.push({ ip: a.ip, prefix: a.prefix, deviceIp: n.r.ip, deviceId: n.device?.id ?? null, ifIndex: i.index, interface: i.name ?? i.descr, class: i.class, vlan: v.vlan, vlanCertainty: v.certainty });
    }
    for (const x of n.u.routing?.routed ?? []) routed.push({ ...x, deviceIp: n.r.ip, deviceId: n.device?.id ?? null });
  }

  const unknownPorts = [];
  const readMacs = new Set(nodes.flatMap((n) => [...n.chassis, ...n.portMacs]));
  for (const n of nodes) {
    const withNeighbor = new Set(segments.flatMap((s) => [s.a, s.b]).filter((e) => e.node === n && e.ifIndex !== null).map((e) => e.ifIndex));
    const byIf = new Map();
    for (const f of n.u.fdb) {
      if (!f.locates || !Number.isInteger(f.ifIndex) || withNeighbor.has(f.ifIndex) || readMacs.has(f.mac)) continue;
      byIf.set(f.ifIndex, [...(byIf.get(f.ifIndex) ?? []), f.mac]);
    }
    for (const [ifIndex, macs] of byIf) {
      if (macs.some((m) => byMac.has(m))) continue;
      unknownPorts.push({ deviceIp: n.r.ip, deviceId: n.device?.id ?? null, ifIndex, port: portName(n, ifIndex), macs: new Set(macs).size, historical: n.u.fdbAge?.historical ?? null, evidenceClass: 'unknown' });
    }
  }

  return {
    devices: nodes.map((n) => ({
      ip: n.r.ip,
      deviceId: n.device?.id ?? null,
      matchedBy: n.matchedBy,
      sameAs: n.sameAs,
      runId: n.r.runId,
      observedAt: n.r.observedAt,
      name: n.u.device.name,
      vendor: n.u.device.vendor,
      model: n.u.device.model,
      firmware: n.u.device.firmware,
      os: n.u.device.os,
      serial: n.u.device.serial,
      identity: n.u.device.identity,
      functions: n.u.device.functions,
      vendorDetails: n.u.device.vendorDetails,
      adapter: n.u.adapter,
      readings: n.u.readings,
      firewall: n.u.firewall,
      ssids: n.u.ssids,
      capabilities: n.u.capabilities,
      fdbAge: n.u.fdbAge,
      interfaces: n.u.interfaces,
      // Direcciones de las interfaces (15.10.1): relacionan las zonas del firewall con los segmentos.
      addresses: n.u.addresses,
      vlans: n.u.vlans,
      findings: n.u.findings,
    })),
    links,
    unknownPorts,
    logical: { gateways, routed },
    discrepancies,
  };
}

const FIELD_LABEL = { vendor: 'fabricante', model: 'modelo', firmware: 'firmware', os: 'sistema', serial: 'número de serie' };

function nodeName(n) {
  return n ? (n.u.device.name ?? n.device?.userName ?? n.device?.hostname ?? n.r.ip) : null;
}

function portName(n, ifIndex) {
  if (!n || !Number.isInteger(ifIndex)) return null;
  const i = n.u.interfaces.find((x) => x.index === ifIndex);
  return i ? (i.name ?? i.descr ?? `interfaz ${ifIndex}`) : null;
}

/** La interfaz de `ifaces` que corresponde al puerto que informa un vecino. */
export function matchInterface(ifaces, nb) {
  if (nb.remotePortIdSubtype === 'macAddress' && nb.remotePortId) {
    const byMac = ifaces.filter((i) => i.mac === nb.remotePortId);
    if (byMac.length === 1) return byMac[0].index;
  }
  for (const want of [nb.remotePortId, nb.remotePortDesc]) {
    const w = lower(want);
    if (!w) continue;
    const hits = ifaces.filter((i) => [i.name, i.descr, i.alias].some((x) => lower(x) === w));
    if (hits.length === 1) return hits[0].index;
  }
  return null;
}

/** La interfaz, sus miembros y su agregado: una MAC aprendida en cualquiera de ellos es del mismo enlace. */
function aggregateGroup(ifaces, ifIndex) {
  const out = new Set([ifIndex]);
  const i = ifaces.find((x) => x.index === ifIndex);
  if (!i) return out;
  if (Number.isInteger(i.aggregateIndex)) out.add(i.aggregateIndex);
  for (const m of i.members ?? []) out.add(m);
  if (Number.isInteger(i.aggregateIndex)) for (const x of ifaces) if (x.aggregateIndex === i.aggregateIndex) out.add(x.index);
  return out;
}

/**
 * Agrega la evidencia de un vecino al enlace que corresponde: la misma pareja de equipos y las
 * mismas interfaces (una interfaz desconocida es compatible con cualquiera). Así se deduplican los
 * informes de los dos extremos y de los dos protocolos.
 */
function addSegment(segments, a, b, evidence, nb) {
  const keyOf = (e) => (e.node ? e.node.key : e.device ? `device:${e.device.id}` : `ext:${lower(e.external?.chassis) || lower(e.external?.name) || (e.external?.addresses ?? [])[0] || '?'}`);
  let [x, y] = [a, b];
  if (keyOf(x) > keyOf(y)) [x, y] = [y, x];
  const pair = `${keyOf(x)}|${keyOf(y)}`;
  const compatible = (p, q) => p === null || q === null || p === q;
  const found = segments.find((s) => s.pair === pair && compatible(s.a.ifIndex, x.ifIndex) && compatible(s.b.ifIndex, y.ifIndex) && compatible(s.a.portName ?? null, x.portName ?? null) && compatible(s.b.portName ?? null, y.portName ?? null));
  if (found) {
    found.a.ifIndex ??= x.ifIndex;
    found.b.ifIndex ??= y.ifIndex;
    if (x.portName) found.a.portName ??= x.portName;
    if (y.portName) found.b.portName ??= y.portName;
    if (!found.b.external && y.external) found.b.external = y.external;
    if (!found.a.external && x.external) found.a.external = x.external;
    found.evidence.push(evidence);
    found.capabilities.push(...(nb.capabilities ?? []));
    return;
  }
  const n = segments.filter((s) => s.pair === pair).length;
  segments.push({ pair, key: n ? `${pair}#${n + 1}` : pair, a: { ...x }, b: { ...y }, evidence: [evidence], capabilities: [...(nb.capabilities ?? [])] });
}

const ifaceOf = (e) => (e.node && e.ifIndex !== null ? e.node.u.interfaces.find((i) => i.index === e.ifIndex) ?? null : null);

function endpoint(e) {
  const i = ifaceOf(e);
  if (e.node) return { deviceId: e.node.device?.id ?? null, ip: e.node.r.ip, name: nodeName(e.node), ifIndex: e.ifIndex, port: i ? (i.name ?? i.descr) : (e.portName ?? null), read: true };
  if (e.device) return { deviceId: e.device.id, ip: e.device.ip ?? null, name: e.device.userName ?? e.device.hostname ?? e.external?.name ?? null, ifIndex: null, port: e.external?.port ?? null, read: false };
  return { deviceId: null, ip: e.external?.addresses?.[0] ?? null, name: e.external?.name ?? null, chassis: e.external?.chassis ?? null, ifIndex: null, port: e.external?.port ?? null, read: false };
}

/** Tipo de un extremo: por lo leído, por el inventario o por las capacidades que anuncia. */
function endType(e, caps) {
  const inv = e.node?.device ?? e.device;
  const t = inv?.userType ?? inv?.inferredType ?? null;
  if (t && t !== 'unknown') return t;
  const fn = e.node?.u.device.functions ?? [];
  // Zonas o políticas leídas por API (15.9.3.1).
  if (fn.includes('firewall')) return 'firewall';
  if (fn.includes('switch')) return 'switch';
  if (fn.includes('router')) return 'router';
  if (e.node) return 'unknown';
  if (caps.includes('wlanAccessPoint')) return 'access-point';
  if (caps.includes('router')) return 'router';
  if (caps.includes('bridge') || caps.includes('switch') || caps.includes('transparentBridge')) return 'switch';
  if (caps.includes('stationOnly') || caps.includes('host') || caps.includes('telephone')) return 'workstation';
  return 'unknown';
}

function linkType(a, b, caps) {
  // Las capacidades anunciadas describen al vecino informado, no al que informa.
  const ta = endType(a, a.node ? [] : caps);
  const tb = endType(b, b.node ? [] : caps);
  const both = [ta, tb];
  if (both.includes('firewall')) return 'firewall';
  if (both.includes('access-point')) return 'access-point';
  if (ta === 'switch' && tb === 'switch') return 'switch-switch';
  if (both.includes('router')) return 'router';
  if (both.some((t) => END_DEVICE_TYPES.has(t))) return 'end-device';
  return 'other';
}

/** Troncal: si alguna punta lo es, con las VLAN permitidas en las dos (o en la que se conoce). */
function trunkOf(ia, ib) {
  const ends = [ia, ib].filter((i) => i?.mode === 'trunk');
  if (!ends.length) return null;
  const known = ends.filter((i) => Array.isArray(i.allowedVlans));
  let allowed = null;
  if (known.length === 2) allowed = known[0].allowedVlans.filter((v) => known[1].allowedVlans.includes(v));
  else if (known.length === 1) allowed = [...known[0].allowedVlans];
  return { allowedVlans: allowed, nativeVlans: sortedNums(ends.map((i) => i.nativeVlan).filter(Number.isInteger)), bothEnds: ends.length === 2 };
}

function linkDiscrepancies(s, ia, ib) {
  if (!ia || !ib) return [];
  const out = [];
  const ends = [s.a, s.b];
  const fp = (kind) => `${kind}:${[`${s.a.node.r.ip}:${ia.index}`, `${s.b.node.r.ip}:${ib.index}`].sort().join('|')}`;
  const side = (e, i, value, detail) => ({ source: `snmp:${e.node.r.ip}`, value, detail: `${nodeName(e.node)}, ${i.name ?? i.descr ?? `interfaz ${i.index}`}: ${detail}` });
  const base = (kind, title) => ({ fingerprint: fp(kind), kind, devices: ends.map((e) => e.node.r.ip), title, observedAt: [s.a.node.r.observedAt, s.b.node.r.observedAt].sort()[0] });
  const up = ia.operStatus === 'up' && ib.operStatus === 'up';
  if (up && ia.speedMbps > 0 && ib.speedMbps > 0 && ia.speedMbps !== ib.speedMbps) {
    out.push({ ...base('link-speed-mismatch', 'Las dos puntas del enlace tienen velocidades distintas'), a: side(s.a, ia, `${ia.speedMbps} Mb/s`, 'velocidad informada.'), b: side(s.b, ib, `${ib.speedMbps} Mb/s`, 'velocidad informada.') });
  }
  if (ia.mode === 'trunk' && ib.mode === 'trunk') {
    if (Number.isInteger(ia.nativeVlan) && Number.isInteger(ib.nativeVlan) && ia.nativeVlan !== ib.nativeVlan) {
      out.push({ ...base('native-vlan-mismatch', 'Las dos puntas del troncal tienen distinta VLAN nativa'), a: side(s.a, ia, `VLAN ${ia.nativeVlan}`, 'VLAN nativa.'), b: side(s.b, ib, `VLAN ${ib.nativeVlan}`, 'VLAN nativa.') });
    }
    if (Array.isArray(ia.allowedVlans) && Array.isArray(ib.allowedVlans)) {
      const onlyA = ia.allowedVlans.filter((v) => !ib.allowedVlans.includes(v));
      const onlyB = ib.allowedVlans.filter((v) => !ia.allowedVlans.includes(v));
      if (onlyA.length || onlyB.length) {
        out.push({ ...base('allowed-vlans-mismatch', 'Hay VLAN permitidas en una punta del troncal y no en la otra'), a: side(s.a, ia, onlyA.length ? onlyA.join(', ') : '—', 'VLAN permitidas solo en esta punta.'), b: side(s.b, ib, onlyB.length ? onlyB.join(', ') : '—', 'VLAN permitidas solo en esta punta.') });
      }
    }
  }
  return out;
}

/** VLAN de una interfaz lógica por su nombre: confirmada en una SVI («Vlan20»), probable en `irb.20`. */
export function vlanOfInterface(i) {
  const name = (i.name ?? i.descr ?? '').trim();
  let m = /^vlan\s?(\d{1,4})$/i.exec(name);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 4094) return { vlan: Number(m[1]), certainty: 'confirmed' };
  m = /^(?:irb|vlan|vlanif|vl)[.\s-]?(\d{1,4})$/i.exec(name) ?? /\.(\d{1,4})$/.exec(name);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 4094) return { vlan: Number(m[1]), certainty: 'probable' };
  return { vlan: null, certainty: null };
}
