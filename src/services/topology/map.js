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

/**
 * @param {{ devices: object[], runs: object[], segments?: object[], snmp?: object|null }} input
 *   repo.listDevices (o applySnmp), repo.listRuns (más reciente primero), repo.listSegments
 *   (datos del usuario) y el modelo SNMP de applySnmp
 * @param {{ types?: string[]|null, segments?: string[]|null, vlans?: number[]|null }} [filter]
 *   null = todos; [] = ninguno. En vlans, 0 = sin VLAN indicada.
 */
export function buildTopologyModel({ devices, runs, segments: stored = [], snmp = null }, filter = {}) {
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
    });
  }

  // Gateways de la tabla de rutas que no están en el inventario (relevamientos con otro alcance).
  for (const ip of gatewayIps) {
    if (deviceNodes.some((n) => n.ip === ip)) continue;
    const seg = [...segments.values()].find((s) => s.gateways.has(ip));
    deviceNodes.push({ id: `r:${ip}`, kind: 'gateway', deviceId: null, groupId: seg.id, ip, mac: null, macRandom: false, name: null, type: 'router', typeOrigin: 'route', typeCertainty: 'confirmed', os: null, osCertainty: null, criticality: null, openPorts: [], isSelf: false, lastSeenAt: null });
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

  // 3. Enlaces.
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

  // Enlaces físicos e inferidos de las lecturas SNMP, entre equipos que se muestran.
  const shownIds = new Set(nodes.map((n) => n.id));
  let snmpLinks = 0;
  for (const l of snmp?.links ?? []) {
    if (l.from.deviceId === null || l.to.deviceId === null) continue;
    const from = `d:${l.from.deviceId}`;
    const to = `d:${l.to.deviceId}`;
    if (!shownIds.has(from) || !shownIds.has(to)) continue;
    snmpLinks++;
    links.push({ from, to, kind: l.kind === 'physical' && l.certainty === 'probable' ? 'physical-probable' : l.kind, certainty: l.certainty, source: l.source, fromPort: l.from.port, toPort: l.to.port, basis: l.basis });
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
  // Con enlaces físicos, la leyenda suma dos entradas.
  if (model.links.some((l) => l.kind === 'physical' || l.kind === 'physical-probable')) width = Math.max(width, 2 * L.margin + 5 * 170);
  // Los enlaces entre equipos (SNMP) pasan por debajo de los recuadros: más espacio abajo.
  const height = maxBottom + L.margin + L.legendH + (model.links.some((l) => l.source) ? 40 : 0);
  return { width: Math.ceil(width), height: Math.ceil(height), positions: pos };
}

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
const COLORS = { bg: '#ffffff', text: '#1b2430', muted: '#5b6573', border: '#c9d1db', node: '#f4f6f9', self: '#e3edfb', gateway: '#e8f4ec', accent: '#1f5fbf', link: '#5b6573', unknown: '#9aa3ae' };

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
      out.push(`<path class="tm-link tm-link-${l.kind}" d="M ${ca.x} ${ca.bottom} C ${ca.x} ${yLow + dip}, ${cb.x} ${yLow + dip}, ${cb.x} ${cb.bottom}" fill="none" ${attrs}>${title}</path>`);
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
    const aria = [n.name, n.ip, n.isSelf ? 'este equipo' : null, n.kind === 'gateway' ? 'gateway' : null, typeText, n.mac ? `MAC ${n.mac}` : null, n.isNew ? 'nuevo en el último relevamiento' : null, n.approved === false ? 'no está en la línea base' : null].filter(Boolean).join(', ');
    out.push(`<g class="tm-node tm-${n.kind}${n.isSelf ? ' tm-self' : ''}${n.isNew ? ' tm-new-device' : ''}${n.approved === false ? ' tm-unknown' : ''}" data-node-id="${esc(n.id)}" data-type="${esc(n.type)}" tabindex="0" aria-label="${esc(aria)}">`);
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
  for (const kind of [...(model.links.some((l) => l.kind === 'physical' || l.kind === 'physical-probable') ? ['physical', 'physical-probable'] : []), 'logical', 'inferred', 'unknown']) {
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
