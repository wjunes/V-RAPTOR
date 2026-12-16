/**
 * Plan de implementación y arquitectura (fase 12, bloque 9, §3.8 y §5). Funciones puras.
 *
 * El plan se arma a partir de una versión **aceptada** de una propuesta, de su simulación
 * (bloque 8) y de la red actual. Es un documento JSON (esquema propio, `schemaVersion: 1`) que
 * después se presenta en la app y se exporta a PDF, JSON y Markdown (src/reports/topology.js).
 *
 * - Neutral respecto del fabricante: dice *qué* configurar, nunca con qué comandos.
 * - Todo el documento lleva la marca de *propuesta que requiere revisión técnica*.
 * - Orden de los pasos: el que minimiza los cortes. Primero lo que no afecta a nadie (respaldos,
 *   VLAN, interfaces, DHCP y reglas de los segmentos nuevos, con reglas de transición hacia las
 *   subredes actuales); después la gestión; después cada segmento, de menor a mayor criticidad;
 *   al final se quitan las reglas de transición y, tras un período de estabilidad, lo viejo.
 * - El rollback se apoya en eso: lo viejo sigue funcionando hasta el último paso.
 *
 * `anonymize` quita las MAC, los nombres de equipos y los datos del cliente de cualquier documento.
 */
import { formatIp, parseCidr, usableHosts } from '../../core/cidr.js';
import { criticalityOf, effectiveType, isSelfDevice } from './segmentation.js';
import { ENDPOINTS, SERVICES, communicationMatrix } from './planner.js';
import { TYPE_LABEL } from './map.js';
import { analyzeFirewall, isActivePermit } from '../intel/firewall.js';

export const PLAN_NOTICE =
  'Propuesta que requiere revisión técnica. La generó V-RAPTOR a partir de lo que se observa desde un solo equipo y de los datos que indicó el usuario. No incluye comandos de configuración: adáptela a los equipos de la red y revísela con quien los administra antes de aplicarla.';

const TRUST_ORDER = { management: 0, untrusted: 1, restricted: 2, internal: 3, critical: 4 };
const TRUST_NAME = { untrusted: 'no confiable', restricted: 'restringido', internal: 'interno', critical: 'crítico', management: 'gestión' };
const INFRA = { router: 'routers', firewall: 'firewalls', switch: 'switches', 'access-point': 'puntos de acceso' };
const svcLabel = (k) => SERVICES[k]?.label ?? k;
const typeName = (t) => (TYPE_LABEL[t] ?? t).toLowerCase();

/** Equipo con sus datos estructurados (para anonimizar sin tocar los textos a mano). */
function deviceBrief(d) {
  return { id: d.id, ip: d.ip ?? null, mac: d.mac ?? null, deviceName: d.userName ?? d.hostname ?? null, type: effectiveType(d), criticality: criticalityOf(d)?.value ?? null, self: isSelfDevice(d) };
}

const devText = (d) => `${d.ip ?? `equipo ${d.id}`}${d.deviceName ? ` (${d.deviceName})` : ''}`;

/** Rango y datos de direccionamiento de un segmento propuesto. */
function addressingOf(s) {
  const c = s.ipv4 ? parseCidr(s.ipv4) : null;
  if (!c || c.family !== 4) return { subnet: s.ipv4, mask: null, firstHost: null, lastHost: null, usable: null };
  const h = usableHosts(c);
  const mask = formatIp(4, ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - c.prefix)) - 1n));
  return { subnet: c.text, mask, firstHost: formatIp(4, h.first), lastHost: formatIp(4, h.last), usable: Number(h.count) };
}

/** VLAN observadas por SNMP y switches leídos (estado actual); null sin lecturas SNMP. */
function observedState(segmentation, snmp) {
  if (!snmp?.available) return null;
  return {
    switches: snmp.queried.map((q) => ({
      ip: q.ip,
      deviceName: q.system.name ?? null,
      type: q.type?.value ?? null,
      layer3: q.type?.layer3 ?? false,
      observedAt: q.observedAt,
      vlans: q.vlans.length,
      // Fase 15 (15.6.4): identificación leída; `serial` se quita al anonimizar.
      vendor: q.identification?.vendor?.value ?? null,
      model: q.identification?.model?.value ?? null,
      firmware: q.identification?.firmware?.value ?? q.identification?.os?.value ?? null,
      serial: q.identification?.serial?.value ?? null,
      identityCertainty: q.identification?.model?.certainty ?? q.identification?.vendor?.certainty ?? null,
    })),
    vlans: (segmentation.observedVlans ?? []).map((v) => ({ id: v.id, name: v.name, switches: v.switches.map((sw) => sw.name ?? sw.ip), devices: v.deviceIds.length, unknownMacs: v.unknownMacs, subnets: v.subnets.map((x) => `${x.cidr ?? '—'} (${x.devices})`) })),
  };
}

/** Segmentos actuales (lo que hay hoy), desde la segmentación del bloque 5. */
function currentState(segmentation, devices, currentFindings, snmp = null) {
  const byId = new Map(devices.map((d) => [d.id, d]));
  return {
    segments: segmentation.segments.map((s) => ({
      cidr: s.cidr,
      name: s.name,
      origin: s.origin,
      vlan: s.vlan?.id ?? null,
      gateways: s.gateways.length ? s.gateways : s.userGateway ? [s.userGateway] : [],
      devices: s.deviceIds.length,
      types: countTypes(s.deviceIds.map((id) => byId.get(id)).filter(Boolean)),
    })),
    groups: segmentation.groups.filter((g) => g.deviceIds.length).map((g) => ({ label: g.label, devices: g.deviceIds.length })),
    devices: devices.length,
    infrastructure: devices.filter((d) => INFRA[effectiveType(d)]).map(deviceBrief),
    findings: currentFindings ? summarizeFindings(currentFindings) : null,
    observed: observedState(segmentation, snmp),
  };
}

function countTypes(list) {
  const out = {};
  for (const d of list) {
    const t = effectiveType(d);
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

function summarizeFindings(findings) {
  const active = findings.filter((f) => f.status === 'open' || f.status === 'accepted');
  const by = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of active) by[f.severity]++;
  return { total: active.length, bySeverity: by, top: active.filter((f) => ['critical', 'high', 'medium'].includes(f.severity)).slice(0, 15).map((f) => ({ title: f.title, severity: f.severity, certainty: f.certainty, status: f.status })) };
}

/** Arquitectura propuesta: segmentos con su direccionamiento, VLAN y reglas. */
function proposedArchitecture(doc, { profiles, devices }) {
  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const byId = new Map(devices.map((d) => [d.id, d]));
  const segName = new Map(doc.segments.map((s) => [s.key, s.name || s.key]));
  const endpoint = (e) => ENDPOINTS[e] ?? segName.get(e) ?? e;
  const segments = doc.segments.map((s) => {
    const p = profileByKey.get(s.profileKey);
    return {
      key: s.key,
      name: s.name || s.key,
      profile: p?.name ?? null,
      trust: p?.defaults.trust ?? null,
      vlanId: s.vlanId,
      ...addressingOf(s),
      gateway: s.gateway,
      ipv6: s.ipv6,
      clientIsolation: s.clientIsolation,
      logAccess: s.logAccess,
      description: s.description,
      devices: s.deviceIds.length,
      types: countTypes(s.deviceIds.map((id) => byId.get(id)).filter(Boolean)),
    };
  });
  return {
    segments,
    rules: doc.rules.map((r) => ({ from: endpoint(r.from), to: endpoint(r.to), services: r.services.map(svcLabel), justification: r.justification })),
    matrix: communicationMatrix(doc).map((c) => ({ from: endpoint(c.from), to: endpoint(c.to), services: c.services.map(svcLabel) })),
    notes: doc.notes,
  };
}

/** VLAN, direccionamiento y reglas de una propuesta (para exportarlos como tablas). */
export function proposalTables(doc, { profiles = [], devices = [] } = {}) {
  const arch = proposedArchitecture(doc, { profiles, devices });
  return {
    vlans: arch.segments.filter((s) => s.vlanId).map((s) => ({ id: s.vlanId, name: s.name, subnet: s.subnet, gateway: s.gateway, trust: s.trust, purpose: s.profile ?? s.description ?? null })),
    addressing: arch.segments.map((s) => ({ segment: s.name, vlanId: s.vlanId, subnet: s.subnet, mask: s.mask, gateway: s.gateway, firstHost: s.firstHost, lastHost: s.lastHost, usable: s.usable, assigned: s.devices, ipv6: s.ipv6 })),
    rules: arch.rules,
  };
}

/**
 * Documento de arquitectura (estado actual y, si se indica, la propuesta). Sin pasos.
 */
export function buildArchitecture({ network, segmentation, devices, currentFindings = null, proposal = null, profiles = [], generatedAt, appVersion, snmp = null }) {
  return {
    schemaVersion: 1,
    kind: 'architecture',
    title: `Arquitectura de la red ${network.name}`,
    generatedAt,
    appVersion,
    notice: PLAN_NOTICE,
    network: { name: network.name, client: network.client ?? null, location: network.location ?? null },
    current: currentState(segmentation, devices, currentFindings, snmp),
    proposal: proposal ? { name: proposal.name, version: proposal.version, accepted: proposal.accepted, ...proposedArchitecture(proposal.document, { profiles, devices }) } : null,
    limitations: baseLimitations(snmp),
  };
}

function baseLimitations(snmp = null) {
  return [
    snmp?.available
      ? 'Lo actual es lo que se ve desde el equipo que hizo los relevamientos, más lo leído por SNMP de los switches y routers consultados: la topología física y las VLAN observadas cubren solo esos equipos, y no se ven las reglas que hoy aplica la red.'
      : 'Lo actual es lo que se ve desde el equipo que hizo los relevamientos: no incluye la topología física, las VLAN que no indicó el usuario ni las reglas que hoy aplica la red.',
    'El tipo de cada equipo es una estimación con su certeza; los nombres son los que resolvió el DNS o los que indicó el usuario.',
  ];
}

/**
 * Plan de implementación de una versión aceptada.
 *
 * @param {object} o
 * @param {object} o.network
 * @param {{ id: number, name: string, version: number, document: object, note?: string|null }} o.proposal
 * @param {object} o.simulation   simulateProposal(document, ...) con el inventario de hoy
 * @param {object} o.segmentation analyzeSegmentation(...) de la red actual
 * @param {object[]} o.devices    inventario
 * @param {object[]} o.profiles
 * @param {object[]} [o.proposalFindings]  hallazgos de seguridad de la versión
 * @param {object[]} [o.currentFindings]   hallazgos de la red actual
 * @param {{ devices?: object[] } | null} [o.intel]  correlación de intel/correlate.js: los firewalls leídos por API (15.10.3)
 */
export function buildPlan({ network, proposal, simulation, segmentation, devices, profiles, proposalFindings = [], currentFindings = null, generatedAt, appVersion, snmp = null, intel = null }) {
  const doc = proposal.document;
  const arch = proposedArchitecture(doc, { profiles, devices });
  const byId = new Map(devices.map((d) => [d.id, d]));
  const segByKey = new Map(arch.segments.map((s) => [s.key, s]));
  const simSeg = new Map(simulation.segments.map((s) => [s.key, s]));
  const name = (s) => `«${s.name}»`;

  // Equipos afectados: los que cambian de segmento o de dirección, con la dirección de hoy (para el rollback).
  const affected = simulation.devices.moves.map((m) => {
    const d = byId.get(m.deviceId);
    const l = m.location ?? null;
    return { ...deviceBrief(d ?? { id: m.deviceId }), from: m.from, to: m.to, toKey: m.toKey, readdress: m.readdress, staticLikely: m.staticLikely, switchPort: l ? { switchIp: l.switchIp, switchName: l.switchName, port: l.port, currentVlan: l.vlan, certainty: l.certainty, alone: l.alone } : null };
  });
  const unassigned = simulation.devices.unassigned.map((m) => ({ ...deviceBrief(byId.get(m.deviceId) ?? { id: m.deviceId }), from: m.from }));

  const { vlans, addressing } = proposalTables(doc, { profiles, devices });

  const ordered = [...arch.segments].sort((a, b) => (TRUST_ORDER[a.trust] ?? 3) - (TRUST_ORDER[b.trust] ?? 3) || a.name.localeCompare(b.name));
  const withDevices = ordered.filter((s) => s.devices > 0);
  const untrusted = arch.segments.filter((s) => s.trust === 'untrusted');
  const retired = simulation.retired;
  const hasRetired = retired.length > 0;
  const infraOf = (t) => devices.filter((d) => effectiveType(d) === t).map(deviceBrief);
  const wanToInternet = new Set(doc.rules.filter((r) => r.to === 'internet').map((r) => r.from));
  const inbound = doc.rules.filter((r) => r.from === 'internet');
  const hasVoip = arch.segments.some((s) => s.profile && doc.segments.find((x) => x.key === s.key)?.profileKey === 'voip') || devices.some((d) => effectiveType(d) === 'voip-phone');
  const selfMove = affected.find((a) => a.self);
  const remoteRisk = simulation.impacts.some((i) => i.id === 'remote-admin:self');

  /* ---------- Puertos de switch y troncales (lecturas SNMP, bloque 11.6) ---------- */

  // Puertos de acceso a pasar a otra VLAN: los de los equipos afectados cuyo puerto se conoce.
  // Un puerto con equipos que van a segmentos distintos no se puede resolver con una VLAN: queda marcado.
  const portMap = new Map();
  for (const a of affected) {
    if (!a.switchPort || !a.toKey) continue;
    const k = `${a.switchPort.switchIp}|${a.switchPort.port}`;
    const e = portMap.get(k) ?? { switchName: a.switchPort.switchName ?? a.switchPort.switchIp, switchIp: a.switchPort.switchIp, port: a.switchPort.port, currentVlan: a.switchPort.currentVlan, keys: new Set(), devices: [], certainty: a.switchPort.certainty, shared: !a.switchPort.alone };
    e.keys.add(a.toKey);
    e.devices.push(devText(a));
    if (a.switchPort.certainty !== 'probable') e.certainty = a.switchPort.certainty;
    portMap.set(k, e);
  }
  const ports = [...portMap.values()]
    .map(({ keys, ...e }) => {
      const segs = [...keys].map((k) => segByKey.get(k)).filter(Boolean);
      return { ...e, conflict: segs.length > 1, segment: segs.map((x) => x.name).join(' / '), newVlan: segs.length === 1 ? segs[0].vlanId ?? null : null };
    })
    .sort((a, b) => a.switchName.localeCompare(b.switchName, 'es', { numeric: true }) || a.port.localeCompare(b.port, 'es', { numeric: true }));
  // Troncales: enlaces LLDP/CDP entre equipos de infraestructura (o con un vecino no relevado).
  const infraTypes = new Set(Object.keys(INFRA));
  const typeOfId = (id) => (id ? effectiveType(byId.get(id) ?? {}) : null);
  const trunks = (snmp?.links ?? [])
    .filter((l) => l.source === 'lldp' || l.source === 'cdp')
    .filter((l) => infraTypes.has(typeOfId(l.from.deviceId)) || infraTypes.has(typeOfId(l.to.deviceId)))
    .map((l) => ({ from: `${l.from.name ?? l.from.ip}, ${l.from.port ?? 'puerto desconocido'}`, to: `${l.to.name ?? l.to.ip}${l.to.port ? `, ${l.to.port}` : ''}`, source: l.source.toUpperCase() }))
    .concat((snmp?.unsurveyed ?? []).map((n) => ({ from: `${n.from.name ?? n.from.ip}, ${n.from.port}`, to: `${n.name ?? n.chassis ?? 'vecino sin nombre'}${n.port ? `, ${n.port}` : ''} (no relevado)`, source: n.protocol })));

  /* ---------- Firewalls leídos por API (bloque 15.10.3) ---------- */

  const firewall = firewallPlan({ doc, arch, intel });

  /* ---------- Cambios por tipo de equipo (sin comandos) ---------- */

  const changes = {
    switches: {
      detected: infraOf('switch'),
      items: [
        vlans.length ? `Crear las VLAN: ${vlans.map((v) => `${v.id} (${v.name})`).join(', ')}.` : 'La propuesta no define VLAN: sin VLAN, los segmentos no quedan separados en los switches.',
        'Llevar esas VLAN etiquetadas por los enlaces troncales: entre switches, hacia el router o firewall y hacia los puntos de acceso que publiquen más de una red.',
        ...trunks.map((t) => `Troncal observado (${t.source}): ${t.from} ↔ ${t.to}.`),
        ports.length ? `Puertos de acceso conocidos por SNMP: ${ports.length} (ver "Puertos a cambiar"; la VLAN de hoy sirve para volver atrás).` : null,
        ...ports.filter((x) => x.conflict).map((x) => `${x.switchName}, ${x.port}: tiene equipos que van a ${x.segment}; un puerto de acceso lleva una sola VLAN sin etiquetar (posible switch no administrable o AP detrás).`),
        ...withDevices.map((s) => `Puertos de acceso de los equipos de ${name(s)}: VLAN ${s.vlanId ?? '(sin definir)'} sin etiquetar (${s.devices} equipo(s); ver "Equipos afectados").`),
        hasVoip ? 'VoIP: en los puertos con teléfono y un equipo detrás, VLAN de datos sin etiquetar y VLAN de voz etiquetada; LLDP-MED (o la opción DHCP equivalente) para que el teléfono aprenda la VLAN de voz; prioridad para el tráfico de voz.' : null,
        'No usar la VLAN 1 para tráfico de usuarios y dejar los puertos libres en una VLAN sin uso o deshabilitados.',
        'Los switches no administrables no manejan VLAN: los equipos conectados a uno quedan todos en la misma VLAN que el puerto del switch administrable al que se conecta.',
      ].filter(Boolean),
      ports,
      trunks,
    },
    routers: {
      detected: [...infraOf('router'), ...infraOf('firewall')],
      items: [
        ...arch.segments.map((s) => `Interfaz (o subinterfaz) de ${name(s)} en la VLAN ${s.vlanId ?? '(sin definir)'}: ${s.gateway ?? '(sin gateway)'} ${s.mask ? `máscara ${s.mask}` : ''} (${s.subnet ?? 'sin subred'}).`.replace(/\s+\(/, ' (')),
        ...arch.segments.filter((s) => s.devices > 0 || s.trust === 'untrusted').map((s) => `DHCP de ${name(s)}: ámbito ${s.firstHost && s.lastHost ? `dentro de ${s.firstHost}–${s.lastHost}` : '(sin subred)'}, excluyendo el gateway ${s.gateway ?? ''} y las direcciones fijas; o relay (ip helper) hacia el servidor DHCP central si queda en otro segmento.`),
        'Política entre segmentos con denegación por defecto: solo lo que permite la matriz de comunicación (ver "Reglas"). Cada regla con su justificación como comentario.',
        ...arch.segments.filter((s) => s.logAccess).map((s) => `Registrar los accesos permitidos hacia ${name(s)}.`),
        wanToInternet.size ? `Salida a Internet (NAT) para: ${[...wanToInternet].map((k) => name(segByKey.get(k) ?? { name: k })).join(', ')}.` : 'Ningún segmento tiene salida a Internet en la propuesta.',
        inbound.length ? `Accesos desde Internet (publicación): ${inbound.map((r) => `hacia ${name(segByKey.get(r.to) ?? { name: ENDPOINTS[r.to] ?? r.to })}: ${r.services.map(svcLabel).join(', ')}`).join('; ')}. Publicar solo lo indicado.` : null,
        ...firewall.devices.flatMap((d) => d.segments.map((x) => `${d.label}: ${name(segByKey.get(x.key) ?? { name: x.key })} ${x.zones.length ? `lo sirve hoy ${x.zones.map((z) => `la zona «${z.name}»${z.interfaces.length ? ` (${z.interfaces.join(', ')})` : ''}`).join(' y ')}` : 'no tiene hoy ninguna interfaz con una dirección en su subred: hay que crearla'}.`)),
        hasRetired ? `Durante la migración, reglas de transición que permiten el tráfico entre los segmentos nuevos y las subredes actuales (${retired.map((r) => r.cidr).join(', ')}); se quitan en el paso final.` : null,
      ].filter(Boolean),
    },
    firewall,
    accessPoints: {
      detected: infraOf('access-point'),
      items: [
        'Una red inalámbrica (SSID) por segmento que necesite acceso inalámbrico, asociada a su VLAN.',
        'La gestión de los puntos de acceso, en el segmento de gestión o de infraestructura.',
        ...arch.segments.filter((s) => s.clientIsolation).map((s) => `Aislamiento entre clientes en la red inalámbrica de ${name(s)}.`),
      ],
    },
    guestSsid: untrusted.map((s) => ({
      segment: s.name,
      vlanId: s.vlanId,
      items: [
        `SSID propio asociado a la VLAN ${s.vlanId ?? '(sin definir)'} (${s.subnet ?? 'sin subred'}).`,
        'Seguridad WPA2 o WPA3 con una clave que se cambia periódicamente, o un portal cautivo si existe.',
        s.clientIsolation ? 'Aislamiento entre clientes activado.' : 'La propuesta no activa el aislamiento entre clientes: conviene activarlo en una red de invitados.',
        'Sin acceso a los segmentos internos ni a la gestión: solo DHCP, DNS e Internet según la matriz.',
        'Opcional: límite de ancho de banda por cliente.',
      ],
    })),
  };

  /* ---------- Pasos ---------- */

  const steps = [];
  const step = (phase, title, detail, { impact = 'none', items = [], tests = [] } = {}) => steps.push({ n: steps.length + 1, phase, title, detail, impact, items, tests });

  step('preparation', 'Respaldar la configuración', 'Guardar una copia de la configuración de switches, routers, firewalls y puntos de acceso, y anotar cómo restaurarla.', { items: [...changes.switches.detected, ...changes.routers.detected, ...changes.accessPoints.detected].map((d) => `${d.ip ?? ''}${d.deviceName ? ` (${d.deviceName})` : ''} · ${typeName(d.type)}`) });
  step('preparation', 'Acordar la ventana de mantenimiento', `Los pasos con corte afectan a ${affected.length} equipo(s). Avisar a los usuarios y a los responsables de los sistemas afectados.`, { items: simulation.impacts.filter((i) => ['control', 'cctv', 'voip', 'dns-ad'].includes(i.area)).map((i) => i.title) });
  const prechecks = firewall.devices.flatMap((d) => d.prechecks.map((c) => `${d.label}: ${c.text}`));
  if (prechecks.length) step('preparation', 'Revisar las políticas actuales del firewall', 'Políticas leídas por API que contradicen la matriz de comunicación de la propuesta. Revisarlas antes de aplicar: si quedan, el tráfico que la propuesta separa sigue pasando (o el que permite no pasa).', { items: prechecks });
  if (remoteRisk || selfMove) step('preparation', 'Asegurar el acceso de administración', 'Hacer los cambios desde un equipo que no se mueva durante la migración o desde la consola de los equipos: si el equipo desde el que se trabaja cambia de segmento, puede perder el acceso a mitad de camino.', { items: simulation.impacts.filter((i) => i.area === 'remote-admin').map((i) => i.title) });

  step('build', 'Crear las VLAN en los switches', 'Crear las VLAN y llevarlas por los troncales. Ningún puerto de acceso cambia todavía.', { items: changes.switches.items.slice(0, 2) });
  step('build', 'Crear las interfaces y el DHCP de los segmentos nuevos', 'En el router o firewall, una interfaz por segmento con su gateway, y su DHCP (o relay).', { items: changes.routers.items.filter((t) => /^Interfaz|^DHCP/.test(t)) });
  step('build', 'Cargar las reglas', `Cargar la matriz de comunicación con denegación por defecto para los segmentos nuevos${hasRetired ? ', más las reglas de transición hacia las subredes actuales' : ''}. Lo que hoy funciona no cambia.`, { items: arch.rules.map((r) => `${r.from} → ${r.to}: ${r.services.join(', ')}`), tests: ['segments'] });

  for (const s of withDevices) {
    const sim = simSeg.get(s.key);
    const moving = affected.filter((a) => a.toKey === s.key);
    const fixed = moving.filter((a) => a.readdress && a.staticLikely);
    const impact = moving.length ? 'brief' : 'none';
    step(
      'migrate',
      `Migrar ${name(s)}${s.trust ? ` (${TRUST_NAME[s.trust]})` : ''}`,
      moving.length
        ? `Pasar los puertos (o la red inalámbrica) de estos equipos a la VLAN ${s.vlanId ?? '(sin definir)'}. Los que usan DHCP toman la dirección nueva al reconectarse; ${fixed.length ? `a ${fixed.length === 1 ? '1 equipo de un tipo que suele tener la dirección fija hay que cambiársela' : `${fixed.length} equipos de tipos que suelen tener la dirección fija hay que cambiársela`} a mano` : 'ninguno parece tener la dirección fija'}.${sim?.status === 'kept' ? ' La subred no cambia.' : ''}`
        : 'Sin equipos que cambien de segmento: alcanza con verificar el segmento.',
      { impact, items: moving.map((a) => `${a.ip ?? ''}${a.deviceName ? ` (${a.deviceName})` : ''} · ${typeName(a.type)}${a.readdress ? ' · cambia de dirección' : ''}${a.readdress && a.staticLikely ? ' (probablemente fija)' : ''}${a.switchPort ? ` · ${a.switchPort.switchName ?? a.switchPort.switchIp}, ${a.switchPort.port}` : ''}`), tests: [`segment:${s.key}`] },
    );
  }
  for (const s of untrusted.filter((x) => !x.devices)) step('migrate', `Publicar la red de ${name(s)}`, 'Crear su red inalámbrica (ver "SSID de invitados"). Es nueva: no corta nada.', { tests: [`segment:${s.key}`, `isolation:${s.key}`] });

  if (hasRetired) step('enforce', 'Quitar las reglas de transición', 'Cuando todos los equipos estén en sus segmentos y las pruebas pasen, quitar las reglas de transición: queda solo la matriz de la propuesta.', { impact: 'brief', items: retired.map((r) => `${r.cidr}${r.name ? ` (${r.name})` : ''}`), tests: ['isolation', 'dependencies'] });
  step('enforce', 'Verificar el aislamiento', 'Desde cada segmento no confiable o restringido, una verificación de aislamiento de V-RAPTOR hacia los demás (ver "Pruebas").', { tests: ['isolation'] });
  if (hasRetired) step('cleanup', 'Retirar lo anterior', 'Después de un período de estabilidad (por ejemplo, una semana), quitar las subredes y ámbitos DHCP que dejan de usarse y actualizar la documentación.', { items: retired.map((r) => `${r.cidr}${r.name ? ` (${r.name})` : ''}: ${r.status === 'replaced' ? `reemplazada por ${r.replacedBy.join(', ')}` : 'sin uso en la propuesta'}`) });
  step('cleanup', 'Relevar de nuevo', 'Un relevamiento con V-RAPTOR desde cada segmento para comparar lo que quedó con este plan.');

  /* ---------- Pruebas ---------- */

  const tests = [];
  const test = (id, title, how, expected) => tests.push({ id, title, how, expected });
  for (const s of ordered.filter((x) => x.devices > 0 || x.trust === 'untrusted')) {
    const out = doc.rules.filter((r) => r.from === s.key);
    const toGateway = out.filter((r) => r.to === 'gateway').flatMap((r) => r.services);
    test(`segment:${s.key}`, `Conectividad básica de ${name(s)}`, `Conectar un equipo al segmento (puerto o red inalámbrica de la VLAN ${s.vlanId ?? '(sin definir)'}).`, [
      toGateway.includes('dhcp') || toGateway.includes('any') ? `Obtiene por DHCP una dirección de ${s.subnet ?? '(sin subred)'} con gateway ${s.gateway ?? '(sin gateway)'}.` : `Sin regla de DHCP: configurar a mano una dirección de ${s.subnet ?? '(sin subred)'}.`,
      `El gateway ${s.gateway ?? ''} responde.`.replace('  ', ' '),
      out.some((r) => r.to === 'internet') ? 'Navega por Internet y resuelve nombres.' : 'No sale a Internet (la propuesta no lo permite).',
    ]);
  }
  for (const r of doc.rules.filter((x) => segByKey.has(x.from) && segByKey.has(x.to))) {
    test(`rule:${r.key}`, `Permiso ${name(segByKey.get(r.from))} → ${name(segByKey.get(r.to))}`, `Desde un equipo de ${name(segByKey.get(r.from))}, usar ${r.services.map(svcLabel).join(', ')} hacia un equipo de ${name(segByKey.get(r.to))}.`, ['Funciona.']);
  }
  for (const s of arch.segments.filter((x) => ['untrusted', 'restricted', 'internal'].includes(x.trust))) {
    const allowedTo = doc.rules.filter((r) => r.from === s.key && segByKey.has(r.to)).map((r) => `${name(segByKey.get(r.to))} (${r.services.map(svcLabel).join(', ')})`);
    const targets = arch.segments.filter((o) => o.key !== s.key && o.gateway).map((o) => `${o.gateway} (gateway de ${o.name})`);
    test(`isolation:${s.key}`, `Aislamiento de ${name(s)}`, `Con un equipo conectado a ${name(s)}, verificación de aislamiento de V-RAPTOR (pestaña Seguridad, confianza «${TRUST_NAME[s.trust]}») hacia: ${targets.join(', ') || 'los demás segmentos'} y los servidores críticos en sus direcciones nuevas.`, [
      allowedTo.length ? `Solo responde lo permitido: ${allowedTo.join('; ')}.` : 'Ningún destino responde (salvo DNS y ping del gateway propio).',
    ]);
  }
  for (const s of arch.segments.filter((x) => x.clientIsolation)) test(`client-isolation:${s.key}`, `Aislamiento entre clientes de ${name(s)}`, 'Con dos equipos en el segmento, intentar llegar de uno al otro (ping o un recurso compartido).', ['No se ven entre sí.']);
  for (const c of simulation.checks.filter((x) => x.area === 'dependencies')) test(`dependency:${c.id}`, 'Dependencia de servicio', c.title, ['El servicio sigue disponible para quien lo usa, o se agregó la regla que hacía falta.']);

  /* ---------- Rollback ---------- */

  const rollback = [
    { n: 1, title: 'Criterio', detail: 'Volver atrás si una prueba de un servicio crítico falla y no se resuelve dentro de la ventana. Anotar qué falló antes de revertir.' },
    { n: 2, title: 'Durante la creación (VLAN, interfaces, DHCP, reglas)', detail: 'Quitar lo creado. Nadie usa todavía los segmentos nuevos: no hay corte.' },
    { n: 3, title: 'Durante la migración de un segmento', detail: `Devolver los puertos o la red inalámbrica a la VLAN anterior y, en los equipos con dirección fija, restaurar la dirección anterior (columna "Hoy" de "Equipos afectados").${ports.length ? ' La VLAN de hoy de cada puerto conocido está en "Puertos a cambiar".' : ''} ${hasRetired ? 'Las subredes y el DHCP actuales siguen activos hasta el final, así que los equipos vuelven a funcionar como antes.' : ''}`.trim() },
    hasRetired ? { n: 4, title: 'Después de quitar las reglas de transición', detail: 'Volver a cargar las reglas de transición mientras se corrige la regla que faltaba.' } : null,
    { n: hasRetired ? 5 : 4, title: 'Último recurso', detail: 'Restaurar las configuraciones respaldadas en el primer paso.' },
  ].filter(Boolean);

  return {
    schemaVersion: 1,
    kind: 'plan',
    title: `Plan de implementación: ${proposal.name} (versión ${proposal.version})`,
    generatedAt,
    appVersion,
    notice: PLAN_NOTICE,
    network: { name: network.name, client: network.client ?? null, location: network.location ?? null },
    proposal: { id: proposal.id, name: proposal.name, version: proposal.version, note: proposal.note ?? null },
    basis: simulation.basis,
    current: currentState(segmentation, devices, currentFindings, snmp),
    proposed: arch,
    vlans,
    addressing,
    affected,
    unassigned,
    changes,
    steps,
    tests,
    rollback,
    warnings: [...simulation.checks, ...simulation.impacts].filter((x) => x.level !== 'info').map((x) => ({ area: x.area, level: x.level, certainty: x.certainty, title: x.title, detail: x.detail ?? null })),
    security: summarizeFindings(proposalFindings),
    limitations: [
      ...baseLimitations(snmp),
      ...simulation.limitations,
      'Los pasos y las pruebas son genéricos y neutrales respecto del fabricante: no reemplazan la revisión de quien conoce los equipos.',
      ...(firewall.devices.length ? ['Las zonas del firewall se relacionan con los segmentos propuestos por las direcciones de sus interfaces leídas por API, no por su nombre. Las verificaciones de las políticas comparan zonas con la matriz: los objetos de dirección y de servicio no se interpretan, y una política que los usa queda para revisar a mano.'] : []),
      ...(snmp?.available ? [`Los puertos de switch salen de la última lectura SNMP de la tabla de reenvío: un equipo pudo cambiar de puerto desde entonces. Verifique cada puerto en el lugar antes de cambiarlo.${snmp.staleDays ? ` Una ubicación de una lectura de hace más de ${snmp.staleDays} día(s) es histórica y no se usa.` : ''}`] : []),
    ],
  };
}

/* ---------- Firewalls leídos por API (bloque 15.10.3) ---------- */

const MAX_PAIRS = 4;
const policyLabel = (p) => `política ${p.name ? `«${p.name}»` : 'sin nombre'}${p.id !== null && p.id !== undefined ? ` (id ${p.id})` : ''}`;

/**
 * Lo que el plan dice de cada firewall leído por API, sin comandos (N-D6): las zonas e interfaces
 * que sirven hoy la subred de cada segmento propuesto (por sus direcciones, F-D1) y las políticas
 * leídas que contradicen la matriz de la propuesta. El análisis es el de intel/firewall.js con los
 * segmentos propuestos en lugar de los actuales.
 *
 * Verificaciones previas (solo políticas habilitadas y con efecto):
 * - **permit-outside-matrix:** acepta de un segmento propuesto a otro sin una regla de la matriz.
 * - **permit-wider-services:** la matriz lo permite con servicios concretos y la política acepta
 *   literalmente cualquier servicio.
 * - **deny-blocks-matrix:** deniega todo (origen, destino y servicios literalmente «cualquiera»)
 *   entre dos segmentos que la matriz comunica.
 * Una política con objetos sin leer se compara por sus zonas y lo dice.
 */
export function firewallPlan({ doc, arch, intel }) {
  const fws = (intel?.devices ?? []).filter((d) => d.firewall && (d.firewall.zones || d.firewall.policies));
  if (!fws.length) return { available: false, devices: [] };
  const trust = new Map(arch.segments.map((x) => [x.key, x.trust]));
  const segments = arch.segments.filter((x) => x.subnet).map((x) => ({ id: x.key, cidr: x.subnet, name: x.name, profileKey: x.key }));
  const segName = new Map(arch.segments.map((x) => [x.key, x.name]));
  const matrix = new Map(communicationMatrix(doc).map((c) => [`${c.from}>${c.to}`, c.services]));
  const devices = fws.map((d) => {
    const a = analyzeFirewall(d, { segments, trustOf: (k) => trust.get(k) ?? null });
    const label = `${d.name ?? d.ip}${d.readings?.api?.vdom ? ` (VDOM ${d.readings.api.vdom})` : ''}`;
    const zonesOf = (key) => (a?.zones ?? []).filter((z) => z.segments.some((x) => x.id === key)).map((z) => ({ name: z.name, interfaces: z.interfaces.map((i) => i.name) }));
    const prechecks = [];
    for (const p of a?.policies ?? []) {
      const enabled = p.enabled !== false && !p.shadowedBy;
      if (!enabled) continue;
      const pairs = [];
      for (const f of p.from.segments) for (const t of p.to.segments) if (f.id !== t.id) pairs.push([f.id, t.id]);
      if (!pairs.length) continue;
      const objects = p.unevaluated.filter((u) => ['sources', 'destinations', 'services'].includes(u)).length > 0;
      const note = objects ? ' Usa objetos que no se leyeron: la comparación es por zonas.' : '';
      const pairText = (list) => `${list.slice(0, MAX_PAIRS).map(([x, y]) => `«${segName.get(x)}» → «${segName.get(y)}»`).join(', ')}${list.length > MAX_PAIRS ? ` y ${list.length - MAX_PAIRS} más` : ''}`;
      const ref = { key: p.key, id: p.id, name: p.name, order: p.order };
      if (isActivePermit(p)) {
        const outside = pairs.filter(([x, y]) => !matrix.has(`${x}>${y}`));
        if (outside.length) prechecks.push({ kind: 'permit-outside-matrix', policy: ref, pairs: outside, text: `la ${policyLabel(p)} acepta ${pairText(outside)}, que la matriz de la propuesta no permite: revisarla antes de aplicar.${note}` });
        const wider = p.any.services ? pairs.filter(([x, y]) => matrix.has(`${x}>${y}`) && !matrix.get(`${x}>${y}`).includes('any')) : [];
        if (wider.length) prechecks.push({ kind: 'permit-wider-services', policy: ref, pairs: wider, text: `la ${policyLabel(p)} acepta cualquier servicio en ${pairText(wider)}; la matriz permite solo ${[...new Set(wider.flatMap(([x, y]) => matrix.get(`${x}>${y}`)))].map(svcLabel).join(', ')}: revisarla antes de aplicar.${note}` });
      } else if (p.action === 'deny' && p.any.sources && p.any.destinations && p.any.services) {
        const blocked = pairs.filter(([x, y]) => matrix.has(`${x}>${y}`));
        if (blocked.length) prechecks.push({ kind: 'deny-blocks-matrix', policy: ref, pairs: blocked, text: `la ${policyLabel(p)} deniega todo en ${pairText(blocked)}, que la matriz de la propuesta permite: revisar su posición antes de aplicar.` });
      }
    }
    return {
      ip: d.ip,
      name: d.name ?? null,
      vdom: d.readings?.api?.vdom ?? null,
      observedAt: d.readings?.api?.observedAt ?? null,
      label,
      segments: arch.segments.map((x) => ({ key: x.key, name: x.name, subnet: x.subnet ?? null, zones: zonesOf(x.key) })),
      prechecks,
    };
  });
  return { available: true, devices };
}

/* ---------- Anonimización ---------- */

/** Nombre de la red en un documento anonimizado. */
export const ANONYMOUS_NETWORK = 'Red (anonimizada)';

const MAC_RE = /\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b/g;

/**
 * Copia anonimizada de un documento (plan, arquitectura o filas de una tabla): sin MAC, sin nombres
 * de equipos y sin cliente ni ubicación de la red. Los nombres se buscan también dentro de los
 * textos ("192.168.0.20 (NAS)" → "192.168.0.20"). Los textos que escribió el usuario
 * (justificaciones, notas) se conservan, salvo esos reemplazos.
 *
 * @param {unknown} value
 * @param {{ names: string[], networkName?: string|null, extra?: string[], aliases?: Array<[string, string]>, exact?: Array<[string, string]> }} known  nombres a quitar;
 *   aliases: reemplazos con nombre propio (por ejemplo, un SSID → «Red propia 1»), que se aplican antes que los demás;
 *   exact: reemplazos solo del valor completo o entre comillas angulares (nombres de zonas y políticas de
 *   firewall, 15.10.3, que suelen ser cortos: «lan» suelto también está dentro de «plan»)
 */
export function anonymize(value, { names = [], networkName = null, extra = [], aliases = [], exact = [] } = {}) {
  const list = [...new Set([...names, ...extra].filter((n) => n && n.trim().length >= 2))].sort((a, b) => b.length - a.length);
  const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Una sola pasada, los más largos primero, para que un reemplazo no se vuelva a reemplazar (un punto
  // «Red» dentro de «Red propia 1»). Con un solo carácter, solo entre comillas angulares: suelto
  // reemplazaría letras de cualquier texto.
  const aliasMap = new Map();
  for (const [from, to] of aliases) if (from && !aliasMap.has(from)) aliasMap.set(from, to);
  const aliasKeys = [...aliasMap.keys()].sort((a, b) => b.length - a.length);
  const aliasRe = aliasKeys.length ? new RegExp(aliasKeys.map((k) => (k.length >= 2 ? escape(k) : `«${escape(k)}»`)).join('|'), 'g') : null;
  const aliasOf = (m) => (aliasMap.has(m) ? aliasMap.get(m) : `«${aliasMap.get(m.slice(1, -1))}»`);
  const exactMap = new Map();
  for (const [from, to] of exact) if (from && !exactMap.has(from)) exactMap.set(from, to);
  const exactKeys = [...exactMap.keys()].sort((a, b) => b.length - a.length);
  const exactRe = exactKeys.length ? new RegExp(`«(${exactKeys.map(escape).join('|')})»`, 'g') : null;
  const patterns = list.map((n) => ({ paren: new RegExp(` \\(${escape(n)}\\)`, 'g'), bare: new RegExp(escape(n), 'g') }));
  const netRe = networkName && networkName.trim().length >= 2 ? new RegExp(escape(networkName), 'g') : null;
  const text = (t) => {
    if (exactMap.has(t)) return exactMap.get(t);
    let s = t.replace(MAC_RE, '[MAC]');
    if (exactRe) s = s.replace(exactRe, (m, k) => `«${exactMap.get(k)}»`);
    if (aliasRe) s = s.replace(aliasRe, aliasOf);
    for (const p of patterns) s = s.replace(p.paren, '').replace(p.bare, '[nombre]');
    if (netRe) s = s.replace(netRe, 'la red');
    return s;
  };
  const walk = (v) => {
    if (v === null || v === undefined) return v;
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        // Fase 15 (15.6.4): número de serie y descripción de interfaz (ifAlias, la escribe quien administra el equipo).
        if (['mac', 'deviceName', 'hostname', 'userName', 'userNotes', 'client', 'location', 'serial', 'alias'].includes(k)) out[k] = null;
        else out[k] = walk(x);
      }
      return out;
    }
    return v;
  };
  const out = walk(value);
  if (out && typeof out === 'object' && out.network) out.network = { name: ANONYMOUS_NETWORK, client: null, location: null };
  return out;
}
