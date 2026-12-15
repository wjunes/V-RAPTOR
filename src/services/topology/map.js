/**
 * Mapa de topología (fase 12, bloques 4 y 5). Funciones puras: modelo, disposición y SVG.
 *
 * Modelo (§3.3): capas Internet → gateways → segmentos → equipos.
 * - Segmentos (segmentation.js, los mismos que en la pestaña Segmentación): las subredes IPv4 de
 *   las interfaces de este equipo registradas en cada relevamiento, más las que declaró el
 *   usuario, con su nombre y VLAN configurada. Una subred NO se trata como VLAN.
 * - Equipos fuera de esas subredes (alcanzados a través del router): se agrupan por la entrada
 *   del alcance con la que se relevaron; su subred real no se conoce y así se indica.
 * - Enlaces, cada uno con su fundamento:
 *     Internet–gateway   inferido (ruta predeterminada; el relevamiento no verifica la salida)
 *     gateway–segmento   lógico confirmado (gateway predeterminado de la interfaz, tabla de rutas)
 *     gateway–grupo      inferido (se llegó a través del router; puede haber más routers)
 *     segmento–equipo    lógico confirmado (la IP está dentro de la subred)
 *     grupo–equipo       desconocido (no se conoce la subred ni el camino)
 *     gateway–declarado  inferido si se relevó a través del router; si no, desconocido
 *     declarado–equipo   inferido (la IP está en una subred que indicó el usuario)
 *   Sin enlaces físicos: requieren SNMP (1.3.0).
 *
 * Desde 1.6.0 (fase 15, bloque 15.6.2), con la correlación (services/intel/correlate.js):
 * - cada enlace entre equipos lleva su clase de evidencia (corroborada, confirmada, inferida o
 *   desconocida), su tipo, el troncal con sus VLAN, sus evidencias y sus discrepancias. El dibujo es
 *   el de siempre más una marca para «corroborada» y otra para un enlace con discrepancias abiertas;
 * - cada equipo leído lleva fabricante, modelo, firmware, sistema y los gateways que aloja;
 * - filtros por capa (física o lógica) y por VLAN observada.
 *
 * El SVG usa atributos de presentación (no estilos en línea) para respetar la CSP de la
 * interfaz; la hoja de estilos de la app los reemplaza en el tema oscuro. Todo el texto va escapado.
 */
import { containerLabel, deriveSegments, effectiveType, isSelfDevice } from './segmentation.js';

export const LINK_STYLE = Object.freeze({
  physical: { label: 'Físico confirmado', width: 3, dash: null },
  'physical-probable': { label: 'Físico probable', width: 3, dash: '8 3' },
  logical: { label: 'Lógico confirmado', width: 1.5, dash: null },
  inferred: { label: 'Inferido', width: 1.5, dash: '6 4' },
  unknown: { label: 'Desconocido', width: 1.5, dash: '2 4' },
  proposed: { label: 'Propuesto', width: 2, dash: '10 4 2 4' },
});

export const TYPE_LABEL = {
  router: 'Router',
  switch: 'Switch',
  firewall: 'Firewall',
  'access-point': 'Punto de acceso',
  server: 'Servidor',
  workstation: 'Estación de trabajo',
  printer: 'Impresora',
  'ip-camera': 'Cámara IP',
  'voip-phone': 'Teléfono IP',
  iot: 'Dispositivo IoT',
  unknown: 'Desconocido',
};
const CERTAINTY_LABEL = { confirmed: 'confirmado', probable: 'probable', possible: 'posible', unverifiable: 'no verificable' };
const EVIDENCE_RANK = { corroborated: 0, confirmed: 1, inferred: 2, unknown: 3 };
/** Discrepancias que se marcan en el mapa: las que el usuario no dio por esperadas ni por falsas. */
const ALARMING = new Set(['open', 'reviewed']);

/** Enlaces de la correlación por pareja de equipos del inventario (varios enlaces paralelos se juntan). */
function intelLinksByPair(intel) {
  const byFp = new Map((intel?.discrepancies ?? []).map((d) => [d.fingerprint, d]));
  const out = new Map();
  for (const l of intel?.links ?? []) {
    if (l.a.deviceId === null || l.b.deviceId === null) continue;
    const key = [l.a.deviceId, l.b.deviceId].sort((x, y) => x - y).join('|');
    const prev = out.get(key);
    const discrepancies = l.discrepancies.map((fp) => byFp.get(fp)).filter(Boolean);
    if (!prev) {
      out.set(key, { evidenceClass: l.evidenceClass, type: l.type, trunk: l.trunk, evidence: [...l.evidence], discrepancies, a: l.a, b: l.b });
      continue;
    }
    if (EVIDENCE_RANK[l.evidenceClass] < EVIDENCE_RANK[prev.evidenceClass]) prev.evidenceClass = l.evidenceClass;
    prev.trunk ??= l.trunk;
    prev.evidence.push(...l.evidence);
    prev.discrepancies.push(...discrepancies);
  }
  return out;
}

/**
 * @param {{ devices: object[], runs: object[], segments?: object[], snmp?: object|null, intel?: object|null }} input
 *   repo.listDevices (o applySnmp), repo.listRuns (más reciente primero), repo.listSegments
 *   (datos del usuario), el modelo SNMP de applySnmp y la correlación (correlate, desde 15.6.2)
 * @param {{ types?: string[]|null, segments?: string[]|null, vlans?: number[]|null, layer?: 'physical'|'logical'|null,
 *   observedVlan?: number|null, unknownOnly?: boolean }} [filter]
 *   null = todos; [] = ninguno. En vlans, 0 = sin VLAN indicada. `layer`: solo los enlaces entre
 *   equipos (física) o solo la estructura de subredes (lógica). `observedVlan`: los enlaces que
 *   llevan esa VLAN y los equipos vistos en ella; los demás equipos quedan atenuados.
 */
export function buildTopologyModel({ devices, runs, segments: stored = [], snmp = null, intel = null }, filter = {}) {
  const intelDevices = new Map((intel?.devices ?? []).filter((x) => x.deviceId !== null).map((x) => [x.deviceId, x]));
  const gatewaysOf = (id) => (intel?.logical?.gateways ?? []).filter((g) => g.deviceId === id).map((g) => ({ ip: g.ip, prefix: g.prefix, interface: g.interface, vlan: g.vlan, vlanCertainty: g.vlanCertainty }));
  // 1. Segmentos (observados y declarados), grupos y pertenencia: los mismos que en la pestaña Segmentación.
  const derived = deriveSegments({ devices: devices ?? [], runs: runs ?? [], stored });
  const segments = derived.segments;
  const groups = derived.groups;
  const gatewayIps = derived.gatewayIps;
  const deviceNodes = [];
  for (const d of devices ?? []) {
    deviceNodes.push({
      id: `d:${d.id}`,
      kind: gatewayIps.has(d.ip) ? 'gateway' : 'device',
      deviceId: d.id,
      groupId: derived.assignment.get(d.id),
      ip: d.ip,
      mac: d.mac,
      macRandom: d.macRandom,
      name: d.userName ?? d.hostname ?? null,
      type: effectiveType(d),
      typeOrigin: d.userType ? 'user' : 'inferred',
      typeCertainty: d.userType ? null : d.inferredTypeCertainty ?? 'unverifiable',
      os: d.inferredOs ?? null,
      osCertainty: d.inferredOsCertainty ?? null,
      criticality: d.userCriticality ?? null,
      openPorts: d.openPorts ?? [],
      tcpProbed: d.tcpProbed ?? null,
      isSelf: isSelfDevice(d),
      lastSeenAt: d.lastSeenAt,
      // Monitoreo (fase 13.3): línea base y equipo nuevo en la última comparación.
      approved: d.monitor?.approved ?? null,
      isNew: d.monitor?.isNew ?? false,
      // SNMP y correlación (15.6.2): VLAN en que se vio el equipo y lo leído de él.
      observedVlans: [...new Set((d.snmp?.vlans ?? []).map((v) => v.vlan))].sort((a, b) => a - b),
      intel: intelDevices.has(d.id) ? deviceIntel(intelDevices.get(d.id), gatewaysOf(d.id)) : null,
    });
  }

  // Gateways de la tabla de rutas que no están en el inventario (relevamientos con otro alcance).
  for (const ip of gatewayIps) {
    if (deviceNodes.some((n) => n.ip === ip)) continue;
    const seg = [...segments.values()].find((s) => s.gateways.has(ip));
    deviceNodes.push({ id: `r:${ip}`, kind: 'gateway', deviceId: null, groupId: seg.id, ip, mac: null, macRandom: false, name: null, type: 'router', typeOrigin: 'route', typeCertainty: 'confirmed', os: null, osCertainty: null, criticality: null, openPorts: [], isSelf: false, lastSeenAt: null, observedVlans: [], intel: null });
  }

  // 2. Filtros: por tipo (los gateways se muestran siempre: sostienen la estructura), por segmento y por VLAN.
  // null = sin filtro; una lista vacía = ninguno.
  const typeFilter = Array.isArray(filter.types) ? new Set(filter.types) : null;
  const segFilter = Array.isArray(filter.segments) ? new Set(filter.segments) : null;
  const vlanFilter = Array.isArray(filter.vlans) ? new Set(filter.vlans) : null;
  // Solo desconocidos (fase 13.3): equipos que no están en la línea base.
  const unknownOnly = filter.unknownOnly === true;
  const vlanOf = (c) => c.vlanId ?? 0;
  const allContainers = [...segments.values()]
    .map((s) => ({ ...s, kind: 'segment', scanned: s.scannedBy.length > 0 }))
    .filter((s) => s.scanned || s.declared || deviceNodes.some((n) => n.groupId === s.id))
    .concat([...groups.values()].map((g) => ({ ...g, vlanId: null })));
  const containers = allContainers.filter((c) => (!segFilter || segFilter.has(c.id)) && (!vlanFilter || vlanFilter.has(vlanOf(c))));
  const shownContainerIds = new Set(containers.map((c) => c.id));
  const nodes = deviceNodes.filter((n) => shownContainerIds.has(n.groupId) && (n.kind === 'gateway' || ((!typeFilter || typeFilter.has(n.type)) && (!unknownOnly || n.approved !== true))));
  for (const c of containers) c.deviceIds = nodes.filter((n) => n.groupId === c.id && n.kind === 'device').map((n) => n.id);
  // Un segmento sin equipos se muestra solo si se relevó (entró en algún alcance) o lo declaró el usuario:
  // así "0 equipos" no significa "subred de otra interfaz que nunca se relevó".
  const visibleContainers = containers.filter((c) => c.deviceIds.length > 0 || (c.kind === 'segment' && (c.scanned || c.declared)));

  // 3. Enlaces. Con la capa física, solo los enlaces entre equipos; con la lógica, solo la estructura.
  const layer = filter.layer === 'physical' || filter.layer === 'logical' ? filter.layer : null;
  const observedVlan = Number.isInteger(filter.observedVlan) ? filter.observedVlan : null;
  const links = [];
  const gatewayNodes = nodes.filter((n) => n.kind === 'gateway');
  const hasInternet = gatewayNodes.length > 0;
  for (const g of gatewayNodes) {
    const seg = segments.get(g.groupId);
    const ifaces = seg ? [...seg.interfaces].join(', ') : '';
    links.push({ from: 'internet', to: g.id, kind: 'inferred', basis: `Ruta predeterminada de ${ifaces || 'este equipo'}. El relevamiento no verifica la salida a Internet.` });
  }
  for (const c of visibleContainers) {
    if (c.kind === 'segment' && c.observed) {
      for (const ip of c.gateways) {
        const g = gatewayNodes.find((n) => n.ip === ip);
        if (g) links.push({ from: g.id, to: c.id, kind: 'logical', basis: `Gateway predeterminado de ${[...c.interfaces].join(', ')} en ${c.cidr} (tabla de rutas de este equipo).` });
      }
      for (const id of c.deviceIds) {
        const n = nodes.find((x) => x.id === id);
        links.push({ from: c.id, to: id, kind: 'logical', basis: n.isSelf ? `Dirección de este equipo en ${c.cidr}.` : `La IP ${n.ip} está dentro de ${c.cidr}.` });
      }
    } else if (c.kind === 'segment') {
      // Declarado por el usuario y no observado desde este equipo.
      for (const g of gatewayNodes) {
        links.push(c.scanned ? { from: g.id, to: c.id, kind: 'inferred', basis: `Se llegó a ${c.cidr} a través del router; puede haber más routers en el camino.` } : { from: g.id, to: c.id, kind: 'unknown', basis: `${c.cidr} es una subred declarada por el usuario; no se relevó y no se conoce el camino.` });
      }
      for (const id of c.deviceIds) {
        const n = nodes.find((x) => x.id === id);
        links.push({ from: c.id, to: id, kind: 'inferred', basis: `La IP ${n.ip} está dentro de ${c.cidr}, subred declarada por el usuario (no observada desde este equipo).` });
      }
    } else {
      if (c.kind === 'scope-group') {
        for (const g of gatewayNodes) links.push({ from: g.id, to: c.id, kind: 'inferred', basis: `Se llegó a ${c.cidr} a través del router; puede haber más routers en el camino.` });
      }
      for (const id of c.deviceIds) links.push({ from: c.id, to: id, kind: 'unknown', basis: 'Se desconocen la subred y el camino hasta este equipo.' });
    }
  }

  if (layer === 'physical') links.length = 0;

  // Enlaces físicos e inferidos de las lecturas SNMP, entre equipos que se muestran, con lo que
  // agrega la correlación: clase de evidencia, tipo, troncal, evidencias y discrepancias.
  const shownIds = new Set(nodes.map((n) => n.id));
  const nodeOf = new Map(nodes.map((n) => [n.id, n]));
  const byPair = intelLinksByPair(intel);
  let snmpLinks = 0;
  const allObserved = new Set(deviceNodes.flatMap((n) => n.observedVlans));
  for (const l of layer === 'logical' ? [] : snmp?.links ?? []) {
    if (l.from.deviceId === null || l.to.deviceId === null) continue;
    const from = `d:${l.from.deviceId}`;
    const to = `d:${l.to.deviceId}`;
    if (!shownIds.has(from) || !shownIds.has(to)) continue;
    const direct = l.source === 'lldp' || l.source === 'cdp';
    const il = direct ? byPair.get([l.from.deviceId, l.to.deviceId].sort((x, y) => x - y).join('|')) ?? null : null;
    for (const v of il?.trunk?.allowedVlans ?? []) allObserved.add(v);
    if (observedVlan !== null) {
      const carries = il?.trunk?.allowedVlans?.includes(observedVlan) || [from, to].some((id) => nodeOf.get(id).observedVlans.includes(observedVlan));
      if (!carries) continue;
    }
    snmpLinks++;
    links.push({
      id: `l:${snmpLinks}`,
      from,
      to,
      kind: l.kind === 'physical' && l.certainty === 'probable' ? 'physical-probable' : l.kind,
      certainty: l.certainty,
      source: l.source,
      fromPort: l.from.port,
      toPort: l.to.port,
      basis: l.basis,
      // Clase de evidencia (§8.1): la tabla de reenvío sola es indirecta, nunca confirmada.
      evidenceClass: direct ? (il?.evidenceClass ?? 'confirmed') : 'inferred',
      linkType: il?.type ?? null,
      trunk: il?.trunk ?? null,
      evidence: il?.evidence ?? [],
      discrepancies: (il?.discrepancies ?? []).map((d) => ({ fingerprint: d.fingerprint, kind: d.kind, title: d.title, status: d.status, note: d.note, a: d.a, b: d.b })),
    });
  }
  // Enlaces que solo informa un vecino leído por API (15.9.3.2): applySnmp no los arma porque salen de la
  // consulta por API, no de una lectura SNMP. Mismas reglas que los de arriba.
  const covered = new Set(links.filter((l) => l.source).map((l) => [l.from, l.to].sort().join('|')));
  for (const [pair, il] of layer === 'logical' ? [] : byPair) {
    if (!il.evidence.some((e) => e.method === 'API (vecinos LLDP)')) continue;
    const [x, y] = pair.split('|').map(Number);
    const from = `d:${x}`;
    const to = `d:${y}`;
    if (!shownIds.has(from) || !shownIds.has(to) || covered.has([from, to].sort().join('|'))) continue;
    for (const v of il.trunk?.allowedVlans ?? []) allObserved.add(v);
    if (observedVlan !== null && !(il.trunk?.allowedVlans?.includes(observedVlan) || [from, to].some((id) => nodeOf.get(id).observedVlans.includes(observedVlan)))) continue;
    const end = (id) => (il.a.deviceId === id ? il.a : il.b);
    snmpLinks++;
    links.push({
      id: `l:${snmpLinks}`,
      from,
      to,
      kind: 'physical',
      certainty: 'confirmed',
      source: 'lldp',
      fromPort: end(x).port ?? null,
      toPort: end(y).port ?? null,
      basis: `Vecino LLDP leído por la API del equipo. ${il.evidence.find((e) => e.method === 'API (vecinos LLDP)').detail}`,
      evidenceClass: il.evidenceClass,
      linkType: il.type ?? null,
      trunk: il.trunk ?? null,
      evidence: il.evidence,
      discrepancies: il.discrepancies.map((d) => ({ fingerprint: d.fingerprint, kind: d.kind, title: d.title, status: d.status, note: d.note, a: d.a, b: d.b })),
    });
  }
  // Con una VLAN elegida, los equipos que no se vieron en ella ni están en un enlace que la lleva quedan atenuados.
  if (observedVlan !== null) {
    const inVlan = new Set(links.filter((l) => l.source).flatMap((l) => [l.from, l.to]));
    for (const n of nodes) n.dimmed = n.kind === 'device' && !inVlan.has(n.id) && !n.observedVlans.includes(observedVlan);
  }

  const vlanText = (c) => (c.vlanId ? `VLAN ${c.vlanId} (configurada por el usuario, no verificada).` : 'No se sabe si es una VLAN.');
  const containerOut = visibleContainers.map((c) => ({
    id: c.id,
    kind: c.kind,
    cidr: c.cidr,
    name: c.name ?? null,
    vlanId: c.vlanId ?? null,
    origin: c.kind === 'segment' ? (c.observed ? 'observed' : 'user') : null,
    label: containerLabel(c),
    note:
      c.kind === 'segment'
        ? c.observed
          ? `Subred de ${[...c.interfaces].join(', ')}. ${vlanText(c)}`
          : `Subred declarada por el usuario; no se observó desde este equipo. ${vlanText(c)}`
        : c.kind === 'scope-group'
          ? 'Entrada del alcance relevada a través del router: la subred real no se conoce.'
          : 'Equipos sin subred ni entrada de alcance conocidas (por ejemplo, IPv6).',
    interfaces: c.kind === 'segment' ? [...c.interfaces] : [],
    gateways: c.kind === 'segment' ? (c.observed ? [...c.gateways] : c.userGateway ? [c.userGateway] : []) : [],
    deviceIds: c.deviceIds,
  }));

  return {
    hasInternet,
    containers: containerOut,
    nodes,
    links,
    allTypes: [...new Set(deviceNodes.filter((n) => n.kind === 'device').map((n) => n.type))].sort(),
    allSegments: allContainers.map((c) => ({ id: c.id, label: containerLabel(c) })),
    allVlans: [...new Set(allContainers.map(vlanOf))].sort((a, b) => a - b),
    allObservedVlans: [...allObserved].sort((a, b) => a - b),
    layer,
    observedVlan,
    intel: intel ? { discrepancies: intel.discrepancies.filter((d) => ALARMING.has(d.status)).length, unknownPorts: intel.unknownPorts.length } : null,
    counts: { devices: deviceNodes.filter((n) => n.deviceId !== null).length, shown: nodes.filter((n) => n.deviceId !== null).length },
    snmp: snmp?.available ? { unsurveyed: snmp.unsurveyed, notInInventory: snmp.notInInventory, links: snmpLinks } : null,
    notes: [
      snmp?.available
        ? `Enlaces físicos de las lecturas SNMP: ${snmpLinks} entre equipos del mapa${snmp.unsurveyed.length ? `, más ${snmp.unsurveyed.length} vecino(s) LLDP/CDP no relevado(s)` : ''}. Un enlace probable puede tener un switch no administrable o un AP en el medio.`
        : 'No hay enlaces físicos: requieren leer los switches por SNMP.',
      'Las subredes son las de las interfaces de este equipo en cada relevamiento, más las que declaró el usuario; una subred no equivale a una VLAN.',
    ],
  };
}

/* ---------- Disposición ---------- */

export const LAYOUT = Object.freeze({ margin: 24, nodeW: 168, nodeH: 58, gap: 14, pad: 14, header: 46, maxCols: 4, groupGap: 36, internetY: 24, gatewayY: 124, segmentY: 236, legendH: 64 });

/** Posiciones de cada elemento. Determinista: el mismo modelo da el mismo mapa. */
export function layoutTopology(model, L = LAYOUT) {
  const pos = new Map();
  // Encabezado de tres líneas si algún segmento tiene nombre o VLAN (el mismo para todos, para alinear las filas).
  const header = model.containers.some((c) => headerLines(c).length > 2) ? L.header + 14 : L.header;
  let x = L.margin;
  let maxBottom = L.segmentY;
  for (const c of model.containers) {
    const n = c.deviceIds.length;
    const cols = Math.max(1, Math.min(L.maxCols, n));
    const rows = Math.max(1, Math.ceil(n / cols));
    const w = cols * L.nodeW + (cols - 1) * L.gap + 2 * L.pad;
    const h = header + rows * L.nodeH + (rows - 1) * L.gap + L.pad;
    pos.set(c.id, { x, y: L.segmentY, w, h });
    c.deviceIds.forEach((id, i) => {
      pos.set(id, { x: x + L.pad + (i % cols) * (L.nodeW + L.gap), y: L.segmentY + header + Math.floor(i / cols) * (L.nodeH + L.gap), w: L.nodeW, h: L.nodeH });
    });
    x += w + L.groupGap;
    maxBottom = Math.max(maxBottom, L.segmentY + h);
  }
  let width = Math.max(x - L.groupGap + L.margin, 2 * L.margin + L.nodeW);

  // Gateways centrados sobre sus segmentos, sin superponerse.
  const gateways = model.nodes.filter((nd) => nd.kind === 'gateway');
  const wanted = gateways.map((g) => {
    const targets = model.links.filter((l) => l.from === g.id && l.to !== 'internet').map((l) => pos.get(l.to)).filter(Boolean);
    const center = targets.length ? targets.reduce((a, p) => a + p.x + p.w / 2, 0) / targets.length : width / 2;
    return { g, center };
  });
  wanted.sort((a, b) => a.center - b.center);
  let minX = L.margin;
  for (const { g, center } of wanted) {
    const gx = Math.max(minX, center - L.nodeW / 2);
    pos.set(g.id, { x: gx, y: L.gatewayY, w: L.nodeW, h: L.nodeH });
    minX = gx + L.nodeW + L.gap;
  }
  width = Math.max(width, minX - L.gap + L.margin);
  if (model.hasInternet) {
    const gws = wanted.map(({ g }) => pos.get(g.id));
    const center = (gws[0].x + gws.at(-1).x + L.nodeW) / 2;
    pos.set('internet', { x: center - L.nodeW / 2, y: L.internetY, w: L.nodeW, h: L.nodeH - 10 });
  }
  // La leyenda: una entrada por tipo de línea y por marca.
  width = Math.max(width, 2 * L.margin + legendEntries(model).length * 170);
  // Los enlaces entre equipos (SNMP) pasan por debajo de los recuadros: más espacio abajo.
  const height = maxBottom + L.margin + L.legendH + (model.links.some((l) => l.source) ? 40 : 0);
  return { width: Math.ceil(width), height: Math.ceil(height), positions: pos };
}

/** Entradas de la leyenda: los tipos de línea que hay y las marcas de la correlación. */
function legendEntries(model) {
  const physical = model.links.some((l) => l.kind === 'physical' || l.kind === 'physical-probable');
  return [
    ...(physical ? ['physical', 'physical-probable'] : []),
    ...(model.layer === 'physical' ? [] : ['logical']),
    'inferred',
    'unknown',
    ...(model.links.some((l) => l.evidenceClass === 'corroborated') ? ['mark-corroborated'] : []),
    ...(model.links.some(hasAlarm) ? ['mark-discrepancy'] : []),
  ];
}
const hasAlarm = (l) => (l.discrepancies ?? []).some((d) => ALARMING.has(d.status));

/** Datos del equipo leído para el mapa: identificación, funciones y gateways que aloja. */
function deviceIntel(x, gateways) {
  return {
    vendor: x.vendor,
    model: x.model,
    firmware: x.firmware,
    os: x.os,
    modelCertainty: x.identity?.model?.certainty ?? null,
    functions: x.functions,
    adapter: x.adapter?.name ?? null,
    gateways,
  };
}

export const EVIDENCE_LABEL = Object.freeze({ corroborated: 'corroborado', confirmed: 'confirmado', inferred: 'inferido', unknown: 'desconocido' });

/** Líneas del encabezado de un segmento o grupo: [título, ...subtítulos]. */
function headerLines(c) {
  const count = `${c.deviceIds.length} equipo(s)`;
  if (c.kind === 'unknown-group') return [c.label, count];
  if (c.kind === 'scope-group') return [c.cidr, `Vía router · ${count}`];
  const second = [c.name ? c.cidr : null, c.vlanId ? `VLAN ${c.vlanId}` : null].filter(Boolean).join(' · ');
  const last = `${c.origin === 'user' ? 'Declarada' : c.interfaces.join(', ')} · ${count}`;
  return second ? [c.name ?? c.cidr, second, last] : [c.cidr, last];
}

/* ---------- SVG ---------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Colores del tema claro (exportación); la app los reemplaza por CSS en el tema oscuro. */
const COLORS = { bg: '#ffffff', text: '#1b2430', muted: '#5b6573', border: '#c9d1db', node: '#f4f6f9', self: '#e3edfb', gateway: '#e8f4ec', accent: '#1f5fbf', link: '#5b6573', unknown: '#9aa3ae', warn: '#b26a00' };

/**
 * @param {object} model   buildTopologyModel
 * @param {object} layout  layoutTopology
 * @param {{ title: string, generatedAt?: string }} meta
 */
export function renderTopologySvg(model, layout, { title, generatedAt = null }) {
  const P = layout.positions;
  const out = [];
  const center = (p) => ({ x: p.x + p.w / 2, top: p.y, bottom: p.y + p.h });
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" class="topo-svg" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" role="img" aria-labelledby="topo-svg-title topo-svg-desc" font-family="Segoe UI, Ubuntu, Arial, sans-serif">`);
  out.push(`<title id="topo-svg-title">${esc(title)}</title>`);
  out.push(`<desc id="topo-svg-desc">${esc(`Mapa lógico: ${model.counts.shown} equipo(s) en ${model.containers.length} grupo(s). ${model.notes.join(' ')}${generatedAt ? ` Generado: ${generatedAt}.` : ''}`)}</desc>`);
  out.push(`<rect class="tm-bg" x="0" y="0" width="${layout.width}" height="${layout.height}" fill="${COLORS.bg}"/>`);

  // Enlaces entre capas (los de pertenencia a un segmento se representan por contención).
  out.push('<g class="tm-links">');
  for (const l of model.links) {
    const a = P.get(l.from);
    const b = P.get(l.to);
    if (!a || !b || model.containers.some((c) => c.id === l.from && c.deviceIds.includes(l.to))) continue;
    const s = LINK_STYLE[l.kind];
    const ca = center(a);
    const cb = center(b);
    const attrs = `stroke="${l.kind === 'unknown' ? COLORS.unknown : COLORS.link}" stroke-width="${s.width}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}`;
    const title = `<title>${esc(`${s.label}: ${l.basis}`)}</title>`;
    if (l.source) {
      // Enlace entre dos equipos (SNMP): curva por debajo de los dos, para no tapar los recuadros de la misma fila.
      const yLow = Math.max(ca.bottom, cb.bottom);
      const dip = 22 + Math.min(40, Math.abs(ca.x - cb.x) / 8);
      const d = `M ${ca.x} ${ca.bottom} C ${ca.x} ${yLow + dip}, ${cb.x} ${yLow + dip}, ${cb.x} ${cb.bottom}`;
      const alarm = hasAlarm(l);
      const label = `${s.label}, ${EVIDENCE_LABEL[l.evidenceClass] ?? ''}${alarm ? ', con discrepancias' : ''}: ${l.basis}`;
      // Seleccionable (15.6.2): el grupo lleva el id del enlace y un trazo invisible más ancho para el clic.
      out.push(`<g class="tm-link-group${l.evidenceClass === 'corroborated' ? ' tm-corroborated' : ''}${alarm ? ' tm-discrepancy' : ''}" data-link-id="${esc(l.id)}" tabindex="0" aria-label="${esc(label)}">`);
      out.push(`<path class="tm-link tm-link-${l.kind}" d="${d}" fill="none" ${attrs}>${title}</path>`);
      out.push(`<path class="tm-link-hit" d="${d}" fill="none" stroke="transparent" stroke-width="12"/>`);
      // Punto medio de la curva (Bézier cúbica en t = 0,5), para las marcas.
      const mx = (ca.x + cb.x) / 2;
      const my = (ca.bottom + cb.bottom + 6 * (yLow + dip)) / 8;
      if (l.evidenceClass === 'corroborated') out.push(`<circle class="tm-mark-corroborated" cx="${mx}" cy="${my}" r="5" fill="${COLORS.accent}"/>`);
      if (alarm) out.push(`<g class="tm-mark-discrepancy"><circle cx="${mx + 14}" cy="${my}" r="7" fill="${COLORS.warn}"/><text x="${mx + 14}" y="${my + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#ffffff">!</text></g>`);
      out.push('</g>');
    } else out.push(`<line class="tm-link tm-link-${l.kind}" x1="${ca.x}" y1="${ca.bottom}" x2="${cb.x}" y2="${cb.top}" ${attrs}>${title}</line>`);
  }
  out.push('</g>');

  // Segmentos y grupos.
  for (const c of model.containers) {
    const p = P.get(c.id);
    const dash = c.kind === 'segment' && c.origin === 'observed' ? '' : ` stroke-dasharray="${LINK_STYLE.unknown.dash}"`;
    out.push(`<g class="tm-container tm-${c.kind}" data-node-id="${esc(c.id)}" tabindex="0" aria-label="${esc(`${c.label}. ${c.note} ${c.deviceIds.length} equipo(s).`)}">`);
    out.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="10" fill="none" stroke="${c.kind === 'segment' && c.origin === 'observed' ? COLORS.border : COLORS.unknown}" stroke-width="1.5"${dash}/>`);
    // Recorte según el ancho del recuadro (~7,5 px por carácter a 13 px; ~6,2 px a 11 px).
    const [title, ...subs] = headerLines(c);
    out.push(`<text class="tm-title" x="${p.x + 14}" y="${p.y + 20}" font-size="13" font-weight="600" fill="${COLORS.text}">${esc(cut(title, Math.floor((p.w - 28) / 7.5)))}</text>`);
    subs.forEach((sub, i) => out.push(`<text class="tm-sub" x="${p.x + 14}" y="${p.y + 36 + i * 14}" font-size="11" fill="${COLORS.muted}">${esc(cut(sub, Math.floor((p.w - 28) / 6.2)))}</text>`));
    out.push('</g>');
  }

  // Internet.
  if (model.hasInternet) {
    const p = P.get('internet');
    out.push(`<g class="tm-node tm-internet" data-node-id="internet" tabindex="0" aria-label="Internet (no verificada en el relevamiento)">`);
    out.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="24" fill="${COLORS.node}" stroke="${COLORS.border}" stroke-width="1.5"/>`);
    out.push(`<text class="tm-title" x="${p.x + p.w / 2}" y="${p.y + p.h / 2 + 5}" text-anchor="middle" font-size="14" font-weight="600" fill="${COLORS.text}">Internet</text>`);
    out.push('</g>');
  }

  // Equipos y gateways.
  for (const n of model.nodes) {
    const p = P.get(n.id);
    if (!p) continue;
    const fill = n.kind === 'gateway' ? COLORS.gateway : n.isSelf ? COLORS.self : COLORS.node;
    const typeText = `${TYPE_LABEL[n.type] ?? n.type}${n.typeOrigin === 'user' ? ' (usuario)' : n.typeCertainty ? ` · ${CERTAINTY_LABEL[n.typeCertainty]}` : ''}`;
    const line1 = n.isSelf ? `${n.ip} · este equipo` : n.ip;
    const vendorText = n.intel ? [n.intel.vendor, n.intel.model].filter(Boolean).join(' ') : '';
    const aria = [n.name, n.ip, n.isSelf ? 'este equipo' : null, n.kind === 'gateway' ? 'gateway' : null, typeText, vendorText || null, n.mac ? `MAC ${n.mac}` : null, n.isNew ? 'nuevo en el último relevamiento' : null, n.approved === false ? 'no está en la línea base' : null, n.dimmed ? 'no se vio en la VLAN elegida' : null].filter(Boolean).join(', ');
    out.push(`<g class="tm-node tm-${n.kind}${n.isSelf ? ' tm-self' : ''}${n.isNew ? ' tm-new-device' : ''}${n.approved === false ? ' tm-unknown' : ''}${n.dimmed ? ' tm-dim' : ''}"${n.dimmed ? ' opacity="0.35"' : ''} data-node-id="${esc(n.id)}" data-type="${esc(n.type)}" tabindex="0" aria-label="${esc(aria)}">`);
    out.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8" fill="${fill}" stroke="${n.kind === 'gateway' ? COLORS.accent : COLORS.border}" stroke-width="${n.kind === 'gateway' ? 2 : 1}"/>`);
    out.push(`<text class="tm-title" x="${p.x + 10}" y="${p.y + 18}" font-size="12" font-weight="600" fill="${COLORS.text}">${esc(cut(line1, 26))}</text>`);
    out.push(`<text class="tm-sub" x="${p.x + 10}" y="${p.y + 34}" font-size="11" fill="${COLORS.muted}">${esc(cut(n.name ?? (n.mac ? n.mac : 'Sin nombre'), 28))}</text>`);
    out.push(`<text class="tm-sub" x="${p.x + 10}" y="${p.y + 49}" font-size="11" fill="${COLORS.muted}">${esc(cut(typeText, 28))}</text>`);
    if (n.isNew) out.push(`<text class="tm-new" x="${p.x + p.w - 8}" y="${p.y + 14}" font-size="10" font-weight="700" text-anchor="end" fill="${COLORS.accent}">NUEVO</text>`);
    out.push(`<title>${esc(aria)}</title>`);
    out.push('</g>');
  }

  // Leyenda.
  const ly = layout.height - LAYOUT.legendH + 18;
  out.push(`<g class="tm-legend" aria-hidden="true">`);
  let lx = LAYOUT.margin;
  for (const kind of legendEntries(model)) {
    if (kind === 'mark-corroborated') {
      out.push(`<circle class="tm-mark-corroborated" cx="${lx + 18}" cy="${ly}" r="5" fill="${COLORS.accent}"/>`);
      out.push(`<text class="tm-sub" x="${lx + 44}" y="${ly + 4}" font-size="11" fill="${COLORS.muted}">Corroborado (2 fuentes)</text>`);
      lx += 170;
      continue;
    }
    if (kind === 'mark-discrepancy') {
      out.push(`<g class="tm-mark-discrepancy"><circle cx="${lx + 18}" cy="${ly}" r="7" fill="${COLORS.warn}"/><text x="${lx + 18}" y="${ly + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#ffffff">!</text></g>`);
      out.push(`<text class="tm-sub" x="${lx + 44}" y="${ly + 4}" font-size="11" fill="${COLORS.muted}">Con discrepancias</text>`);
      lx += 170;
      continue;
    }
    const s = LINK_STYLE[kind];
    out.push(`<line class="tm-link tm-link-${kind}" x1="${lx}" y1="${ly}" x2="${lx + 36}" y2="${ly}" stroke="${kind === 'unknown' ? COLORS.unknown : COLORS.link}" stroke-width="${s.width}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`);
    out.push(`<text class="tm-sub" x="${lx + 44}" y="${ly + 4}" font-size="11" fill="${COLORS.muted}">${esc(s.label)}</text>`);
    lx += 170;
  }
  out.push(`<text class="tm-sub" x="${LAYOUT.margin}" y="${ly + 26}" font-size="11" fill="${COLORS.muted}">${esc(model.notes[0])}</text>`);
  out.push('</g>');
  out.push('</svg>');
  return out.join('\n');
}
