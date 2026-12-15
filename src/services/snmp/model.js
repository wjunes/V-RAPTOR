/**
 * Modelo SNMP (fase 12, bloque 11.4, §5 de la especificación). Funciones puras.
 *
 * Todo se deriva al leer, a partir de la última lectura SNMP de cada equipo (observaciones con
 * método 'snmp'): nada de esto se guarda, así que un relevamiento o una lectura nueva lo cambian
 * sin migrar datos. Lo leído es observado; lo que se concluye lleva su certeza y su fundamento.
 *
 * - Tipo del equipo consultado: puertos de bridge → switch probable; ipForwarding = 1 → router
 *   probable; las dos cosas → switch de capa 3 probable. sysDescr queda como texto, sin interpretar.
 *   El tipo que indicó el usuario y un tipo inferido confirmado tienen prioridad.
 * - Tabla ARP de los equipos consultados: agrega la MAC a equipos del inventario conocidos solo
 *   por IP (relevados a través del router). Si dos lecturas no coinciden, no se agrega.
 * - Enlaces: LLDP o CDP → físico confirmado. Tabla de reenvío, en un puerto sin vecino LLDP/CDP:
 *   una sola MAC → físico probable; varias → inferido (posible switch no administrable o AP).
 *   Las MAC de un puerto con vecino LLDP/CDP (troncal) no ubican equipos finales.
 * - VLAN: las de dot1qVlanStaticTable, observadas en cada switch; la VLAN de un equipo, observada
 *   cuando su MAC aparece en la tabla de reenvío con esa VLAN.
 * - Antigüedad (fase 15, 15.6.3, N-D7): SNMP no informa la edad de una entrada, así que cada
 *   ubicación y cada VLAN observada llevan la fecha de la lectura. Pasado el umbral de días, son
 *   **históricas**: se muestran como tales y el plan no las usa (simulation.bestLocation).
 */
import { forwardingAge } from '../intel/forwarding.js';
import { identify } from '../intel/identify.js';

const TYPE_RANK = { confirmed: 0, probable: 1, possible: 2, unverifiable: 3 };
const USABLE_FDB = new Set(['learned', 'other', null]);
const FDB_TABLES = ['dot1qTpFdbTable', 'dot1dTpFdbTable'];

/**
 * @param {{ devices: object[], readings: { ip: string, runId: number, observedAt: string, credential: object|null, data: object }[], now?: number|null, staleDays?: number }} input
 *   devices: repo.listDevices; readings: la última lectura SNMP de cada IP (repo.listSnmpReadings).
 *   now (milisegundos) y staleDays (N-D7): sin `now` no se calcula la antigüedad (nada es histórico).
 * @returns {{ devices: object[], model: object }} devices con los datos derivados (copias) y el modelo SNMP.
 */
export function applySnmp({ devices = [], readings = [], now = null, staleDays }) {
  if (!readings.length) return { devices, model: emptyModel() };

  // 1. MAC por ARP para equipos conocidos solo por IP.
  const arpByIp = new Map();
  for (const r of readings) {
    for (const a of r.data.arp ?? []) {
      if (!a.ip || !a.mac || a.type === 'invalid') continue;
      const list = arpByIp.get(a.ip) ?? [];
      list.push({ mac: a.mac, source: r });
      arpByIp.set(a.ip, list);
    }
  }
  const out = devices.map((d) => ({ ...d, evidence: [...(d.evidence ?? [])], snmp: { reading: null, locations: [], vlans: [], macOrigin: d.mac ? 'discovery' : null } }));
  for (const d of out) {
    if (d.mac || !d.ip) continue;
    const list = arpByIp.get(d.ip);
    if (!list) continue;
    const macs = [...new Set(list.map((x) => x.mac))];
    if (macs.length !== 1) continue;
    d.mac = macs[0];
    d.snmp.macOrigin = 'snmp-arp';
    d.evidence.push({ kind: 'snmp', detail: `MAC ${macs[0]} en la tabla ARP de ${list.map((x) => readingLabel(x.source)).join(', ')}.`, supports: 'mac', certainty: 'confirmed' });
  }

  const byIp = new Map(out.filter((d) => d.ip).map((d) => [d.ip, d]));
  const byMac = new Map();
  for (const d of out) if (d.mac) byMac.set(d.mac, d);

  // 2. Equipos consultados: tipo, MAC propias y asociación con el inventario.
  const queried = readings.map((r) => {
    const data = r.data;
    const ownMacs = new Set([data.bridge?.address, data.lldp?.local?.chassisIdSubtype === 'macAddress' ? data.lldp.local.chassisId : null, ...(data.interfaces ?? []).map((i) => i.mac)].filter(Boolean));
    const ownIps = new Set([r.ip, ...(data.addresses ?? []).map((a) => a.ip)]);
    const device = byIp.get(r.ip) ?? null;
    return { r, data, ownMacs, ownIps, device, type: snmpType(data), age: forwardingAge(r.observedAt, { now, staleDays }) };
  });
  for (const q of queried) {
    if (!q.device) continue;
    const d = q.device;
    d.snmp.reading = readingSummary(q);
    if (!q.type) continue;
    d.evidence.push({ kind: 'snmp', detail: q.type.evidence, supports: q.type.value, certainty: 'probable' });
    if (d.userType) continue;
    if (d.inferredType && TYPE_RANK[d.inferredTypeCertainty] === 0 && d.inferredType !== q.type.value) continue;
    d.inferredType = q.type.value;
    d.inferredTypeCertainty = 'probable';
    d.snmp.typeOrigin = 'snmp';
  }

  /** Equipo del inventario de un extremo informado por LLDP/CDP, o de una MAC. */
  const resolve = ({ macs = [], ips = [] }) => {
    for (const q of queried) if (q.device && (ips.some((ip) => q.ownIps.has(ip)) || macs.some((m) => q.ownMacs.has(m)))) return q.device;
    for (const ip of ips) if (byIp.has(ip)) return byIp.get(ip);
    for (const m of macs) if (byMac.has(m)) return byMac.get(m);
    return null;
  };

  // 3. Enlaces, ubicaciones y VLAN.
  const links = [];
  const linkKeys = new Map();
  const unsurveyed = [];
  const notInInventory = [];
  const ports = [];
  const vlanMap = new Map();
  const vlanOf = (id) => {
    if (!vlanMap.has(id)) vlanMap.set(id, { id, names: new Set(), switches: [], deviceIds: new Set(), unknownMacs: new Set() });
    return vlanMap.get(id);
  };
  const end = (q) => ({ deviceId: q.device?.id ?? null, ip: q.r.ip, name: q.data.system?.name ?? q.device?.userName ?? q.device?.hostname ?? null });

  for (const q of queried) {
    const { data } = q;
    if (!q.device) notInInventory.push({ ip: q.r.ip, name: data.system?.name ?? null });
    const portLabel = portLabeler(data);
    const bridgeByIf = new Map((data.bridge?.ports ?? []).map((p) => [p.ifIndex, p.port]));

    // Vecinos por puerto (LLDP por número de puerto local; CDP por ifIndex → puerto de bridge).
    const neighbors = new Map();
    const addNeighbor = (port, n) => neighbors.set(port, [...(neighbors.get(port) ?? []), n]);
    for (const n of data.lldp?.neighbors ?? []) {
      const macs = n.chassisIdSubtype === 'macAddress' ? [n.chassisId] : [];
      if (n.portIdSubtype === 'macAddress') macs.push(n.portId);
      const ips = [...(n.managementAddresses ?? []), ...(n.chassisIdSubtype === 'networkAddress' && n.chassisId ? [n.chassisId] : [])];
      addNeighbor(n.localPort, { protocol: 'LLDP', name: n.sysName, port: n.portDesc ?? n.portId, macs, ips, descr: n.sysDesc, caps: n.capsEnabled?.length ? n.capsEnabled : n.capsSupported ?? [] });
    }
    for (const c of data.cdp ?? []) {
      const port = bridgeByIf.get(c.ifIndex) ?? null;
      addNeighbor(port ?? `if${c.ifIndex}`, { protocol: 'CDP', name: c.deviceId, port: c.devicePort, macs: [], ips: c.address ? [c.address] : [], descr: c.platform, caps: c.capabilities ?? [], ifIndex: c.ifIndex });
    }
    for (const [port, list] of neighbors) {
      for (const n of list) {
        const other = resolve({ macs: n.macs, ips: n.ips });
        const local = typeof port === 'number' ? portLabel(port) : `interfaz ${String(port).slice(2)}`;
        const basis = `${n.protocol}: ${end(q).name ?? q.r.ip} informa en ${local} al vecino ${n.name ?? n.macs[0] ?? n.ips[0] ?? 'sin nombre'}${n.port ? ` (puerto ${n.port})` : ''}.`;
        if (!other) {
          unsurveyed.push({ from: { ...end(q), port: local }, protocol: n.protocol, name: n.name, port: n.port, chassis: n.macs[0] ?? null, addresses: n.ips, descr: n.descr, capabilities: n.caps, basis: `${basis} No está en el inventario: vecino ${n.protocol} no relevado.` });
          continue;
        }
        if (other.id === q.device?.id) continue;
        const a = end(q);
        const key = [a.deviceId ?? `ip:${a.ip}`, other.id].map(String).sort().join('|');
        const existing = linkKeys.get(key);
        if (existing) {
          // El otro extremo también lo informó: se completa su puerto.
          if (existing.to.deviceId === a.deviceId && !existing.to.port) existing.to.port = local;
          if (!existing.basis.includes(basis)) existing.basis += ` ${basis}`;
          continue;
        }
        const link = { kind: 'physical', certainty: 'confirmed', source: n.protocol.toLowerCase(), from: { ...a, port: local }, to: { deviceId: other.id, ip: other.ip, name: other.userName ?? other.hostname ?? n.name ?? null, port: n.port ?? null }, basis };
        linkKeys.set(key, link);
        links.push(link);
      }
    }

    // Tabla de reenvío: MAC aprendidas por puerto, sin las propias del equipo.
    const fdbTable = FDB_TABLES.map((k) => data.tables?.[k]).find((t) => t && t.status !== 'unavailable' && t.status !== 'skipped');
    const fdbComplete = !fdbTable || fdbTable.status === 'ok';
    const entries = (data.fdb ?? []).filter((e) => USABLE_FDB.has(e.status) && Number.isInteger(e.port) && e.port > 0 && !q.ownMacs.has(e.mac));
    const byPort = new Map();
    for (const e of entries) byPort.set(e.port, [...(byPort.get(e.port) ?? []), e]);

    // VLAN de cada MAC (en cualquier puerto, también troncales).
    for (const e of entries) {
      if (e.vlan === null || e.vlan === undefined) continue;
      const v = vlanOf(e.vlan);
      const d = byMac.get(e.mac);
      if (d) {
        v.deviceIds.add(d.id);
        if (!d.snmp.vlans.some((x) => x.vlan === e.vlan)) d.snmp.vlans.push({ vlan: e.vlan, switchIp: q.r.ip, switchName: end(q).name, port: portLabel(e.port), observedAt: q.r.observedAt, historical: q.age.historical === true });
      } else v.unknownMacs.add(e.mac);
    }
    for (const sv of data.vlans ?? []) {
      const v = vlanOf(sv.id);
      if (sv.name) v.names.add(sv.name);
      const untagged = new Set(sv.untaggedPorts ?? []);
      v.switches.push({ ...end(q), untaggedPorts: (sv.untaggedPorts ?? []).map(portLabel), taggedPorts: (sv.egressPorts ?? []).filter((p) => !untagged.has(p)).map(portLabel) });
    }

    // Puertos de acceso: ubicación de los equipos finales.
    const historical = q.age.historical === true;
    const ageNote = historical ? ` La lectura tiene ${q.age.ageDays} día(s), más que el umbral de ${q.age.staleDays}: la ubicación es histórica.` : '';
    for (const [port, list] of [...byPort].sort((a, b) => a[0] - b[0])) {
      const label = portLabel(port);
      const macs = [...new Set(list.map((e) => e.mac))];
      const trunk = neighbors.has(port);
      ports.push({ ...end(q), port: label, macs: macs.length, trunk, known: macs.filter((m) => byMac.has(m)).length });
      if (trunk) continue;
      const single = macs.length === 1;
      for (const mac of macs) {
        const d = byMac.get(mac);
        if (!d || d.id === q.device?.id) continue;
        const vlan = list.find((e) => e.mac === mac)?.vlan ?? null;
        const certainty = single && fdbComplete ? 'probable' : 'inferred';
        d.snmp.locations.push({ switchDeviceId: q.device?.id ?? null, switchIp: q.r.ip, switchName: end(q).name, port: label, vlan, alone: single, certainty, observedAt: q.r.observedAt, historical });
        if (!q.device) continue;
        const basis = single
          ? `La MAC ${mac} es la única aprendida en ${label} de ${end(q).name ?? q.r.ip}, que no tiene vecino LLDP/CDP en ese puerto. Puede haber un switch no administrable o un AP en el medio.${fdbComplete ? '' : ' La tabla de reenvío se leyó incompleta.'}`
          : `Detrás de ${label} de ${end(q).name ?? q.r.ip} hay ${macs.length} equipos (MAC aprendidas en ese puerto, sin vecino LLDP/CDP): posible switch no administrable o AP.`;
        links.push({ kind: single && fdbComplete ? 'physical' : 'inferred', certainty, source: 'fdb', from: { ...end(q), port: label }, to: { deviceId: d.id, ip: d.ip, name: d.userName ?? d.hostname ?? null, port: null }, basis: basis + ageNote, observedAt: q.r.observedAt, historical });
      }
    }
  }

  const vlans = [...vlanMap.values()]
    .sort((a, b) => a.id - b.id)
    .map((v) => ({ id: v.id, names: [...v.names], switches: v.switches, deviceIds: [...v.deviceIds], unknownMacs: v.unknownMacs.size }));

  const historicalReadings = queried.filter((q) => q.age.historical === true);
  const model = {
    available: true,
    staleDays: queried[0]?.age.staleDays ?? null,
    queried: queried.map(readingSummary),
    notInInventory,
    links,
    unsurveyed,
    ports,
    vlans,
    arpMacs: out.filter((d) => d.snmp.macOrigin === 'snmp-arp').map((d) => ({ deviceId: d.id, ip: d.ip, mac: d.mac })),
    notes: [
      'Los datos SNMP son los de la última lectura de cada equipo; un equipo que no se leyó no aporta enlaces ni VLAN.',
      'Un enlace por tabla de reenvío es probable: entre el switch y el equipo puede haber un switch no administrable o un AP.',
      ...(historicalReadings.length ? [`La tabla de reenvío de ${historicalReadings.map((q) => readingLabel(q.r)).join(', ')} es de una lectura de hace más de ${historicalReadings[0].age.staleDays} día(s): sus ubicaciones y VLAN observadas son históricas y el plan no las usa.`] : []),
      ...(notInInventory.length ? [`${notInInventory.length} equipo(s) leído(s) por SNMP no está(n) en el inventario (${notInInventory.map((x) => x.ip).join(', ')}): releve su subred para ubicarlos en el mapa.`] : []),
    ],
  };
  return { devices: out, model };
}

function emptyModel() {
  return { available: false, queried: [], notInInventory: [], links: [], unsurveyed: [], ports: [], vlans: [], arpMacs: [], notes: [] };
}

/** Tipo según lo leído; null si no hay datos para decidir. */
export function snmpType(data) {
  const bridged = (data.bridge?.numPorts ?? 0) > 0 || (data.bridge?.ports?.length ?? 0) > 0;
  const routes = data.ipForwarding === true;
  if (bridged && routes) return { value: 'switch', layer3: true, evidence: `SNMP: tiene puertos de bridge (BRIDGE-MIB) y enruta (ipForwarding = 1): switch de capa 3 probable.` };
  if (bridged) return { value: 'switch', layer3: false, evidence: 'SNMP: tiene puertos de bridge (BRIDGE-MIB): switch probable.' };
  if (routes) return { value: 'router', layer3: false, evidence: 'SNMP: enruta (ipForwarding = 1): router probable.' };
  return null;
}

function readingLabel(r) {
  return r.data.system?.name ? `${r.data.system.name} (${r.ip})` : r.ip;
}

function readingSummary(q) {
  return {
    ip: q.r.ip,
    deviceId: q.device?.id ?? null,
    runId: q.r.runId,
    observedAt: q.r.observedAt,
    status: q.data.status ?? null,
    truncated: Boolean(q.data.truncated),
    credential: q.r.credential ? { name: q.r.credential.name ?? null, version: q.r.credential.version ?? null, level: q.r.credential.level ?? null, defaultCommunity: q.r.credential.defaultCommunity ?? null } : null,
    system: { name: q.data.system?.name ?? null, descr: q.data.system?.descr ?? null, location: q.data.system?.location ?? null, enterprise: q.data.system?.enterprise ?? null, upTimeTicks: q.data.system?.upTimeTicks ?? null },
    type: q.type ? { value: q.type.value, layer3: q.type.layer3, certainty: 'probable', evidence: q.type.evidence } : null,
    ipForwarding: q.data.ipForwarding ?? null,
    interfaces: q.data.interfaces?.length ?? 0,
    vlans: (q.data.vlans ?? []).map((v) => v.id),
    neighbors: (q.data.lldp?.neighbors?.length ?? 0) + (q.data.cdp?.length ?? 0),
    fdbEntries: q.data.fdb?.length ?? 0,
    fdbAge: q.age,
    // Identificación (fase 15, 15.3): el valor y la certeza de cada campo, para el documento de
    // arquitectura, el informe y las exportaciones (15.6.4). El número de serie se quita al anonimizar.
    identification: identificationOf(q.data),
  };
}

/** Fabricante, modelo, firmware, sistema y número de serie de una lectura, con su certeza. */
function identificationOf(data) {
  const id = identify(data);
  const out = {};
  for (const f of ['vendor', 'model', 'firmware', 'os', 'serial']) out[f] = id[f]?.value ? { value: id[f].value, certainty: id[f].certainty } : null;
  return out;
}

/** Nombre de un puerto de bridge: nombre de la interfaz (IF-MIB) o descripción LLDP; si no, el número. */
function portLabeler(data) {
  const ifByIndex = new Map((data.interfaces ?? []).map((i) => [i.index, i]));
  const ifOfPort = new Map((data.bridge?.ports ?? []).map((p) => [p.port, p.ifIndex]));
  const lldpOf = new Map((data.lldp?.ports ?? []).map((p) => [p.num, p]));
  return (port) => {
    const i = ifByIndex.get(ifOfPort.get(port));
    const name = i?.name || i?.descr || lldpOf.get(port)?.desc || null;
    return name ? `puerto ${port} (${name})` : `puerto ${port}`;
  };
}
