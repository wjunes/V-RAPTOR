/**
 * Pestaña "Topología" (fase 12, bloques 4 y 5): mapa lógico y su tabla equivalente; filtros por
 * tipo, subred y VLAN configurada.
 *
 * El proceso principal arma el modelo, la disposición y el SVG (src/services/topology/map.js):
 * la misma imagen que se exporta. Aquí solo se agrega la interacción: zoom, desplazamiento,
 * selección con panel de propiedades, filtros, búsqueda y la vista de tabla para teclado y
 * lectores de pantalla. El SVG llega con todo el texto escapado y se importa como documento
 * XML (nunca como HTML).
 *
 * Con lecturas SNMP (bloque 11.5): enlaces físicos e inferidos entre equipos, con el puerto de cada
 * extremo, en el mapa, en las propiedades y en una tabla propia; y los vecinos LLDP/CDP que no
 * están en el inventario.
 *
 * Desde 1.6.0 (bloque 15.6.2): cada enlace entre equipos se puede elegir y muestra su clase de
 * evidencia, tipo, troncal, evidencias y discrepancias; los equipos leídos muestran fabricante,
 * modelo, firmware y los gateways que alojan; filtros por capa y por VLAN observada.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime, vlanRanges } from '../lib/format.js';
import { CERTAINTY, DEVICE_TYPE, DISCREPANCY_KIND, DISCREPANCY_STATUS, EVIDENCE_CLASS, EVIDENCE_SOURCE, LINK_KIND, LINK_TYPE, labelOf, toneOf, portsText } from '../lib/labels.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function parseSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.namespaceURI !== SVG_NS || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) throw new Error('El mapa no tiene el formato esperado.');
  return document.importNode(root, true);
}

function typeText(n) {
  const type = labelOf(DEVICE_TYPE, n.type);
  if (n.typeOrigin === 'user') return [type, ' ', toneBadge('Usuario', 'neutral')];
  if (n.typeOrigin === 'route') return [type, ' ', toneBadge('Confirmado (tabla de rutas)', 'ok')];
  return [type, ' ', toneBadge(labelOf(CERTAINTY, n.typeCertainty), toneOf(CERTAINTY, n.typeCertainty))];
}

/**
 * @param {{ signal: AbortSignal }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createMapPanel({ signal }) {
  let networkId = null;
  let data = null;
  const EMPTY_FILTER = { types: null, segments: null, vlans: null, unknownOnly: false, layer: null, observedVlan: null };
  let filter = { ...EMPTY_FILTER };
  let view = 'map';
  let vb = null;
  let selected = null;

  /* Barra de herramientas */
  const search = el('input', { id: 'topo-map-search', class: 'input', type: 'search', placeholder: 'IP, nombre o MAC', autocomplete: 'off', 'aria-describedby': 'topo-map-search-result' });
  const searchResult = el('span', { id: 'topo-map-search-result', class: 'field-hint', 'aria-live': 'polite' });
  const searchBtn = el('button', { type: 'button', class: 'btn', text: 'Buscar' });
  const zoomIn = el('button', { type: 'button', class: 'btn', text: '+', 'aria-label': 'Acercar' });
  const zoomOut = el('button', { type: 'button', class: 'btn', text: '−', 'aria-label': 'Alejar' });
  const fitBtn = el('button', { type: 'button', class: 'btn', text: 'Ajustar' });
  const mapBtn = el('button', { type: 'button', class: 'btn', text: 'Mapa', 'aria-pressed': 'true' });
  const tableBtn = el('button', { type: 'button', class: 'btn', text: 'Tabla', 'aria-pressed': 'false' });
  const refreshBtn = el('button', { type: 'button', class: 'btn', text: 'Actualizar' });
  const svgBtn = el('button', { type: 'button', class: 'btn', text: 'Exportar SVG' });
  const pngBtn = el('button', { type: 'button', class: 'btn', text: 'Exportar PNG' });
  const exportMsg = el('div', { role: 'status' });
  const toolbar = el(
    'div',
    { class: 'topo-map-toolbar' },
    el('div', { class: 'form-actions topo-map-search' }, el('label', { for: 'topo-map-search', class: 'visually-hidden', text: 'Buscar en el mapa' }), search, searchBtn, searchResult),
    el('div', { class: 'form-actions form-actions-wrap' }, el('div', { class: 'btn-group', role: 'group', 'aria-label': 'Vista' }, mapBtn, tableBtn), el('div', { class: 'btn-group', role: 'group', 'aria-label': 'Zoom' }, zoomOut, zoomIn, fitBtn), refreshBtn, svgBtn, pngBtn),
  );

  /* Filtros */
  const typeBox = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Tipos de equipo' }));
  const segBox = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Subredes y grupos' }));
  const vlanBox = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'VLAN (configuradas por el usuario)' }));
  // Línea base (fase 13.3): solo los equipos que no están aprobados.
  const unknownCheck = el('input', { id: 'topo-map-unknown', type: 'checkbox' });
  unknownCheck.addEventListener('change', () => {
    filter = { ...filter, unknownOnly: unknownCheck.checked };
    reload();
  });
  const unknownBox = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Línea base' }), el('label', { class: 'choice', for: 'topo-map-unknown' }, unknownCheck, 'Solo los equipos que no están en la línea base'));
  // Capa y VLAN observada (15.6.2).
  const layerRadios = [['', 'Todas'], ['physical', 'Física (enlaces entre equipos)'], ['logical', 'Lógica (subredes y gateways)']].map(([value, label], i) => {
    const input = el('input', { id: `topo-map-layer-${i}`, type: 'radio', name: 'topo-map-layer', value, checked: value === '' });
    input.addEventListener('change', () => {
      filter = { ...filter, layer: input.value || null };
      reload();
    });
    return el('label', { class: 'choice', for: input.id }, input, label);
  });
  const layerBox = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Capa' }), ...layerRadios);
  const observedSelect = el('select', { id: 'topo-map-observed-vlan', class: 'input' });
  observedSelect.addEventListener('change', () => {
    filter = { ...filter, observedVlan: observedSelect.value ? Number(observedSelect.value) : null };
    reload();
  });
  const observedBox = el('div', { class: 'field' }, el('label', { for: 'topo-map-observed-vlan', text: 'VLAN observada (SNMP)' }), observedSelect, el('p', { class: 'field-hint', text: 'Muestra los enlaces que llevan esa VLAN y atenúa los equipos que no se vieron en ella.' }));
  const filters = el(
    'details',
    { class: 'topo-map-filters' },
    el('summary', { text: 'Filtros' }),
    typeBox,
    segBox,
    vlanBox,
    unknownBox,
    layerBox,
    observedBox,
    el('p', { class: 'field-hint', text: 'Los gateways se muestran siempre. «NUEVO» marca los equipos que aparecieron en el último relevamiento completo. Las VLAN del filtro son las que indicó el usuario en la pestaña Segmentación; las observadas por SNMP están en esa pestaña.' }),
  );

  /* Mapa, propiedades y tabla */
  const mapBox = el('div', { class: 'topo-map-box', tabindex: '0', role: 'group', 'aria-label': 'Mapa de topología. Flechas: desplazar; + y −: zoom; Tab: recorrer los elementos.' });
  const props = el('aside', { class: 'topo-map-props', 'aria-live': 'polite', 'aria-label': 'Propiedades del elemento seleccionado' });
  const mapArea = el('div', { class: 'topo-map-area' }, mapBox, props);
  const tableSlot = el('div', { hidden: true });
  const notes = el('div');
  const body = el('div');

  const node = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-map-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-map-title', text: 'Topología lógica' }), el('p', { text: 'Armada con lo observado en los relevamientos de esta red. Cada conexión indica su tipo y en qué se basa.' })),
    body,
  );

  /* ---------- Zoom y desplazamiento (viewBox) ---------- */
  const svgEl = () => mapBox.querySelector('svg');
  const applyVb = () => svgEl()?.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  const fit = () => {
    if (!data) return;
    vb = { x: 0, y: 0, w: data.width, h: data.height };
    applyVb();
  };
  const zoom = (factor, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) => {
    const w = Math.min(data.width * 4, Math.max(120, vb.w * factor));
    const h = (vb.h / vb.w) * w;
    vb = { x: cx - ((cx - vb.x) / vb.w) * w, y: cy - ((cy - vb.y) / vb.h) * h, w, h };
    applyVb();
  };
  const pan = (dx, dy) => {
    vb = { ...vb, x: vb.x + dx, y: vb.y + dy };
    applyVb();
  };
  const toSvgPoint = (evt) => {
    const r = svgEl().getBoundingClientRect();
    const s = Math.max(vb.w / r.width, vb.h / r.height);
    // preserveAspectRatio xMidYMid meet: el contenido queda centrado.
    const ox = (r.width - vb.w / s) / 2;
    const oy = (r.height - vb.h / s) / 2;
    return { x: vb.x + (evt.clientX - r.left - ox) * s, y: vb.y + (evt.clientY - r.top - oy) * s, scale: s };
  };
  mapBox.addEventListener(
    'wheel',
    (e) => {
      if (!svgEl()) return;
      e.preventDefault();
      const p = toSvgPoint(e);
      zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15, p.x, p.y);
    },
    { passive: false },
  );
  let drag = null;
  mapBox.addEventListener('pointerdown', (e) => {
    if (!svgEl() || e.button !== 0 || e.target.closest('[data-node-id], [data-link-id]')) return;
    drag = { x: e.clientX, y: e.clientY, scale: toSvgPoint(e).scale };
    mapBox.setPointerCapture(e.pointerId);
    mapBox.classList.add('is-dragging');
  });
  mapBox.addEventListener('pointermove', (e) => {
    if (!drag) return;
    pan(-(e.clientX - drag.x) * drag.scale, -(e.clientY - drag.y) * drag.scale);
    drag.x = e.clientX;
    drag.y = e.clientY;
  });
  const endDrag = () => {
    drag = null;
    mapBox.classList.remove('is-dragging');
  };
  mapBox.addEventListener('pointerup', endDrag);
  mapBox.addEventListener('pointercancel', endDrag);
  mapBox.addEventListener('keydown', (e) => {
    if (!svgEl()) return;
    const step = vb.w / 10;
    const keys = { ArrowLeft: () => pan(-step, 0), ArrowRight: () => pan(step, 0), ArrowUp: () => pan(0, -step), ArrowDown: () => pan(0, step), '+': () => zoom(1 / 1.25), '=': () => zoom(1 / 1.25), '-': () => zoom(1.25), 0: fit };
    const target = e.target.closest?.('[data-node-id], [data-link-id]');
    if (target && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      select(target.dataset.nodeId ?? target.dataset.linkId);
    } else if (keys[e.key] && (!target || !e.key.startsWith('Arrow'))) {
      e.preventDefault();
      keys[e.key]();
    }
  });
  mapBox.addEventListener('click', (e) => {
    const target = e.target.closest?.('[data-node-id], [data-link-id]');
    if (target) select(target.dataset.nodeId ?? target.dataset.linkId);
  });
  zoomIn.addEventListener('click', () => svgEl() && zoom(1 / 1.25));
  zoomOut.addEventListener('click', () => svgEl() && zoom(1.25));
  fitBtn.addEventListener('click', fit);

  /* ---------- Selección y propiedades ---------- */
  const container = (id) => data.model.containers.find((c) => c.id === id);
  const nodeById = (id) => data.model.nodes.find((n) => n.id === id);
  const labelFor = (id) => (id === 'internet' ? 'Internet' : container(id)?.label ?? (nodeById(id) ? `${nodeById(id).ip}${nodeById(id).name ? ` (${nodeById(id).name})` : ''}` : id));
  const linksOf = (id) => data.model.links.filter((l) => l.from === id || l.to === id);
  const row = (k, v) => [el('dt', { text: k }), el('dd', {}, v ?? '—')];
  /** Puertos de un enlace SNMP vistos desde el elemento id: «puerto local → puerto remoto». */
  const portsOf = (l, id) => {
    if (!l.source) return '';
    const [mine, other] = l.from === id ? [l.fromPort, l.toPort] : [l.toPort, l.fromPort];
    return mine || other ? ` (${mine ?? 'puerto desconocido'} → ${other ?? 'puerto desconocido'})` : '';
  };

  const linkById = (id) => data.model.links.find((l) => l.id === id);
  const evidenceBadge = (l) => (l.evidenceClass ? toneBadge(labelOf(EVIDENCE_CLASS, l.evidenceClass), toneOf(EVIDENCE_CLASS, l.evidenceClass)) : null);

  /** Discrepancias de un enlace: las dos versiones con su fuente y el estado que les dio el usuario. */
  const discrepancyList = (list) =>
    el(
      'ul',
      { class: 'scope-list' },
      list.map((d) =>
        el(
          'li',
          {},
          toneBadge(labelOf(DISCREPANCY_STATUS, d.status), toneOf(DISCREPANCY_STATUS, d.status)),
          ' ',
          el('strong', { text: d.title }),
          el('div', { class: 'field-hint', text: `${labelOf(DISCREPANCY_KIND, d.kind)}. ${d.a.detail} ${d.a.value} · ${d.b.detail} ${d.b.value}` }),
          d.note ? el('div', { class: 'field-hint', text: `Nota: ${d.note}` }) : null,
        ),
      ),
    );

  function linkContent(l) {
    const trunk = l.trunk;
    return [
      el('h3', { text: `${labelFor(l.from)} ↔ ${labelFor(l.to)}` }),
      el(
        'dl',
        { class: 'kv' },
        row('Enlace', LINK_KIND[l.kind]),
        row('Evidencia', evidenceBadge(l)),
        row('Tipo', l.linkType ? labelOf(LINK_TYPE, l.linkType) : null),
        row('Puertos', `${l.fromPort ?? 'desconocido'} → ${l.toPort ?? 'desconocido'}`),
        trunk ? row('Troncal', `VLAN permitidas: ${trunk.allowedVlans ? vlanRanges(trunk.allowedVlans) || 'ninguna en común' : 'sin datos'}${trunk.nativeVlans.length ? ` · nativa: ${trunk.nativeVlans.join(' / ')}` : ''}${trunk.bothEnds ? '' : ' (dato de una sola punta)'}`) : null,
      ),
      el('p', { class: 'field-hint', text: l.basis }),
      l.evidence.length ? el('h4', { text: 'Evidencias' }) : null,
      l.evidence.length ? el('ul', { class: 'scope-list' }, l.evidence.map((e) => el('li', {}, el('strong', { text: labelOf(EVIDENCE_SOURCE, e.source) }), ` · ${formatDateTime(e.observedAt)}. ${e.detail}`))) : null,
      l.discrepancies.length ? el('h4', { text: 'Discrepancias' }) : null,
      l.discrepancies.length ? discrepancyList(l.discrepancies) : null,
      l.discrepancies.length ? el('p', { class: 'field-hint', text: 'El estado de cada discrepancia se cambia en la pestaña Seguridad.' }) : null,
    ];
  }

  /** Lo leído por SNMP de un equipo del mapa: identificación y gateways que aloja. */
  const intelRows = (n) => {
    const x = n.intel;
    if (!x) return [];
    return [
      row('Fabricante y modelo', [x.vendor, x.model].filter(Boolean).join(' ') || null),
      row('Firmware', x.firmware),
      row('Sistema (SNMP)', x.os),
      row('Adaptador', x.adapter),
      x.gateways.length ? row('Gateway de', x.gateways.map((g) => `${g.ip}/${g.prefix ?? '?'} en ${g.interface ?? 'interfaz sin nombre'}${g.vlan ? ` (VLAN ${g.vlan}${g.vlanCertainty === 'probable' ? ', probable' : ''})` : ''}`).join('; ')) : null,
    ];
  };

  function select(id) {
    selected = id;
    for (const g of mapBox.querySelectorAll('[data-node-id], [data-link-id]')) g.classList.toggle('tm-selected', (g.dataset.nodeId ?? g.dataset.linkId) === id);
    const c = container(id);
    const n = nodeById(id);
    const lk = String(id).startsWith('l:') ? linkById(id) : null;
    let content;
    if (lk) {
      props.replaceChildren(...linkContent(lk));
      return;
    }
    if (id === 'internet') {
      content = [el('h3', { text: 'Internet' }), el('p', { text: 'Se muestra porque este equipo tiene una ruta predeterminada. El relevamiento no verifica la salida a Internet: use la prueba de Internet o el diagnóstico.' })];
    } else if (c) {
      content = [
        el('h3', { text: c.label }),
        el('p', { class: 'field-hint', text: c.note }),
        el(
          'dl',
          { class: 'kv' },
          c.kind === 'segment' ? row('Origen', c.origin === 'observed' ? 'Observado' : 'Declarado por el usuario') : null,
          c.kind === 'segment' ? row('VLAN', c.vlanId ? `${c.vlanId} (configurada, no verificada)` : 'Sin datos') : null,
          row('Equipos', String(c.deviceIds.length)),
          c.interfaces.length ? row('Interfaz de este equipo', c.interfaces.join(', ')) : null,
          c.gateways.length ? row('Gateway', `${c.gateways.join(', ')}${c.origin === 'user' ? ' (indicado por el usuario)' : ''}`) : null,
        ),
      ];
    } else if (n) {
      content = [
        el('h3', { text: n.name ?? n.ip }),
        el(
          'dl',
          { class: 'kv' },
          row('IP', n.ip),
          row('MAC', n.mac ? `${n.mac}${n.macRandom ? ' (aleatoria)' : ''}` : null),
          row('Nombre', n.name),
          row('Tipo', typeText(n)),
          row('Sistema', n.os ? [n.os, ' ', toneBadge(labelOf(CERTAINTY, n.osCertainty), toneOf(CERTAINTY, n.osCertainty))] : null),
          row('Servicios abiertos', portsText(n.openPorts, n.tcpProbed)),
          row('Rol', n.isSelf ? 'Este equipo' : n.kind === 'gateway' ? 'Gateway predeterminado' : null),
          ...intelRows(n),
          n.observedVlans?.length ? row('VLAN observadas', n.observedVlans.join(', ')) : null,
          row('Visto por última vez', n.lastSeenAt ? formatDateTime(n.lastSeenAt) : 'No está en el inventario (solo en la tabla de rutas)'),
        ),
      ];
    } else return;
    const links = linksOf(id);
    props.replaceChildren(
      ...content,
      links.length ? el('h4', { text: 'Conexiones' }) : null,
      links.length ? el('ul', { class: 'scope-list' }, links.map((l) => el('li', {}, el('strong', { text: labelFor(l.from === id ? l.to : l.from) }), ` · ${LINK_KIND[l.kind]}${portsOf(l, id)} `, evidenceBadge(l), l.discrepancies?.length ? [' ', toneBadge(`${l.discrepancies.length} discrepancia(s)`, 'warn')] : null, `. ${l.basis}`))) : null,
    );
  }

  /* ---------- Búsqueda ---------- */
  function runSearch() {
    const q = search.value.trim().toLowerCase();
    for (const g of mapBox.querySelectorAll('.tm-match')) g.classList.remove('tm-match');
    if (!q || !data) return (searchResult.textContent = '');
    const hits = data.model.nodes.filter((n) => [n.ip, n.name, n.mac].some((v) => v && v.toLowerCase().includes(q)));
    searchResult.textContent = hits.length ? `${hits.length} coincidencia(s)` : 'Sin coincidencias (revise los filtros)';
    if (!hits.length) return;
    for (const h of hits) mapBox.querySelector(`[data-node-id="${CSS.escape(h.id)}"]`)?.classList.add('tm-match');
    select(hits[0].id);
    const g = mapBox.querySelector(`[data-node-id="${CSS.escape(hits[0].id)}"]`);
    if (g && view === 'map') {
      const b = g.getBBox();
      vb = { ...vb, x: b.x + b.width / 2 - vb.w / 2, y: b.y + b.height / 2 - vb.h / 2 };
      applyVb();
      g.focus();
    }
  }
  searchBtn.addEventListener('click', runSearch);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runSearch();
    }
  });

  /* ---------- Vista de tabla ---------- */
  function renderTable() {
    const m = data.model;
    const parentLink = (id) => m.links.find((l) => l.to === id);
    const rows = [];
    if (m.hasInternet) rows.push({ id: 'internet', name: 'Internet', type: '—' });
    for (const n of m.nodes.filter((x) => x.kind === 'gateway')) rows.push({ id: n.id, name: `${n.ip}${n.name ? ` · ${n.name}` : ''}`, type: typeText(n) });
    for (const c of m.containers) {
      rows.push({ id: c.id, name: c.label, type: c.kind === 'segment' ? `${c.origin === 'user' ? 'Subred declarada' : 'Subred'}${c.vlanId ? ` · VLAN ${c.vlanId}` : ''}` : 'Grupo (subred desconocida)' });
      for (const id of c.deviceIds) {
        const n = nodeById(id);
        rows.push({ id, name: `${n.ip}${n.name ? ` · ${n.name}` : ''}${n.isSelf ? ' · este equipo' : ''}`, type: typeText(n) });
      }
    }
    const physical = m.links.filter((l) => l.source);
    const unsurveyed = m.snmp?.unsurveyed ?? [];
    tableSlot.replaceChildren(
      el(
        'div',
        { class: 'table-wrap' },
        el(
          'table',
          { class: 'data-table', id: 'topo-map-table' },
          el('caption', { class: 'visually-hidden', text: 'Elementos del mapa de topología y sus conexiones' }),
          el('thead', {}, el('tr', {}, ['Elemento', 'Tipo', 'Conectado a', 'Conexión'].map((h) => el('th', { scope: 'col', text: h })))),
          el(
            'tbody',
            {},
            rows.map((r) => {
              const l = parentLink(r.id);
              return el('tr', {}, el('th', { scope: 'row', class: 'wrap', text: r.name }), el('td', {}, r.type), el('td', { class: 'wrap', text: l ? labelFor(l.from) : '—' }), el('td', { class: 'wrap' }, l ? [el('strong', { text: LINK_KIND[l.kind] }), `. ${l.basis}`] : '—'));
            }),
          ),
        ),
      ),
      physical.length
        ? el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table', id: 'topo-map-links' },
              el('caption', { text: 'Enlaces entre equipos (lectura SNMP)' }),
              el('thead', {}, el('tr', {}, ['Desde', 'Puerto', 'Hasta', 'Puerto', 'Enlace', 'Evidencia', 'Tipo y troncal', 'Discrepancias', 'Fundamento'].map((h) => el('th', { scope: 'col', text: h })))),
              el(
                'tbody',
                {},
                physical.map((l) =>
                  el(
                    'tr',
                    {},
                    el('th', { scope: 'row', class: 'wrap', text: labelFor(l.from) }),
                    el('td', { class: 'wrap', text: l.fromPort ?? '—' }),
                    el('td', { class: 'wrap', text: labelFor(l.to) }),
                    el('td', { class: 'wrap', text: l.toPort ?? '—' }),
                    el('td', {}, toneBadge(LINK_KIND[l.kind], l.certainty === 'confirmed' ? 'ok' : 'warn')),
                    el('td', {}, evidenceBadge(l) ?? '—'),
                    el('td', { class: 'wrap', text: [l.linkType ? labelOf(LINK_TYPE, l.linkType) : null, l.trunk ? `troncal: ${l.trunk.allowedVlans ? vlanRanges(l.trunk.allowedVlans) || 'sin VLAN en común' : 'VLAN sin datos'}` : null].filter(Boolean).join(' · ') || '—' }),
                    el('td', { class: 'wrap' }, l.discrepancies?.length ? discrepancyList(l.discrepancies) : '—'),
                    el('td', { class: 'wrap', text: l.basis }),
                  ),
                ),
              ),
            ),
          )
        : null,
      unsurveyed.length
        ? el('div', { class: 'stack' }, el('h3', { text: 'Vecinos LLDP/CDP no relevados' }), el('ul', { class: 'scope-list', id: 'topo-map-unsurveyed' }, unsurveyed.map((n) => el('li', {}, el('strong', { text: n.name ?? n.chassis ?? 'Sin nombre' }), ` (${n.protocol}${n.addresses.length ? `, ${n.addresses.join(', ')}` : ''}), en ${n.from.name ?? n.from.ip} ${n.from.port}${n.port ? ` → ${n.port}` : ''}. No está en el inventario: releve su subred para ubicarlo.`))))
        : null,
    );
  }

  const setView = (v) => {
    view = v;
    mapBtn.setAttribute('aria-pressed', String(v === 'map'));
    tableBtn.setAttribute('aria-pressed', String(v === 'table'));
    mapArea.hidden = v !== 'map';
    tableSlot.hidden = v !== 'table';
    for (const b of [zoomIn, zoomOut, fitBtn]) b.disabled = v !== 'map';
  };
  mapBtn.addEventListener('click', () => setView('map'));
  tableBtn.addEventListener('click', () => setView('table'));

  /* ---------- Filtros ---------- */
  function paintFilters() {
    // Todos los tipos del inventario, también los ocultos por el filtro, para poder volver a marcarlos.
    const types = data.model.allTypes;
    const checks = (box, items, selectedSet, onChange) =>
      box.replaceChildren(
        box.querySelector('legend'),
        ...items.map(([value, label], i) => {
          const id = `${box === typeBox ? 'topo-ft' : box === segBox ? 'topo-fs' : 'topo-fv'}-${i}`;
          const input = el('input', { id, type: 'checkbox', checked: !selectedSet || selectedSet.has(value), value });
          input.addEventListener('change', onChange);
          return el('label', { class: 'choice', for: id }, input, label);
        }),
      );
    const collect = (box, all) => {
      const on = [...box.querySelectorAll('input:checked')].map((i) => i.value);
      return on.length === all ? null : on;
    };
    checks(typeBox, types.map((t) => [t, labelOf(DEVICE_TYPE, t)]), filter.types && new Set(filter.types), () => {
      filter = { ...filter, types: collect(typeBox, types.length) };
      reload();
    });
    checks(segBox, data.model.allSegments.map((s) => [s.id, s.label]), filter.segments && new Set(filter.segments), () => {
      filter = { ...filter, segments: collect(segBox, data.model.allSegments.length) };
      reload();
    });
    const vlans = data.model.allVlans;
    // Con una sola opción (por ejemplo, ninguna VLAN indicada) el filtro no sirve.
    vlanBox.hidden = vlans.length < 2;
    checks(vlanBox, vlans.map((v) => [String(v), v === 0 ? 'Sin VLAN indicada' : `VLAN ${v}`]), filter.vlans && new Set(filter.vlans.map(String)), () => {
      const on = collect(vlanBox, vlans.length);
      filter = { ...filter, vlans: on && on.map(Number) };
      reload();
    });
    const observed = data.model.allObservedVlans ?? [];
    observedBox.hidden = observed.length === 0;
    observedSelect.replaceChildren(el('option', { value: '', text: 'Todas' }), ...observed.map((v) => el('option', { value: String(v), selected: filter.observedVlan === v, text: `VLAN ${v}` })));
    for (const r of layerRadios) {
      const input = r.querySelector('input');
      input.checked = (input.value || null) === (filter.layer ?? null);
    }
  }

  /* ---------- Exportación ---------- */
  async function doExport(format) {
    exportMsg.replaceChildren();
    try {
      const r = await api.topo.exportMap(networkId, apiFilter(), format);
      if (r.saved) exportMsg.replaceChildren(infoAlert('Mapa exportado', el('p', { text: `Se guardó ${r.fileName}. Contiene direcciones y nombres de la red: compártalo solo con quien corresponda.` })));
    } catch (err) {
      exportMsg.replaceChildren(errorState(err, { title: 'No se pudo exportar el mapa' }));
    }
  }
  svgBtn.addEventListener('click', () => doExport('svg'));
  pngBtn.addEventListener('click', () => doExport('png'));
  refreshBtn.addEventListener('click', () => reload());

  const apiFilter = () => ({ types: filter.types, segments: filter.segments, vlans: filter.vlans, unknownOnly: filter.unknownOnly, layer: filter.layer, observedVlan: filter.observedVlan });

  /* ---------- Carga ---------- */
  async function reload({ keepView = true } = {}) {
    if (!networkId) {
      data = null;
      body.replaceChildren(infoAlert('Sin red', el('p', { text: 'Registre o elija una red en la parte superior.' })));
      return;
    }
    try {
      const next = await api.topo.getMap(networkId, apiFilter());
      if (signal.aborted) return;
      const prevVb = keepView && data && vb ? vb : null;
      data = next;
      if (data.model.counts.devices === 0) {
        body.replaceChildren(infoAlert('Sin datos', el('p', { text: 'Esta red todavía no tiene equipos relevados. Use la pestaña Relevamiento.' })));
        return;
      }
      const svg = parseSvg(data.svg);
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      mapBox.replaceChildren(svg);
      // La altura acompaña la proporción del mapa (entre 320 y 640 px); CSSOM, permitido por la CSP.
      mapBox.style.aspectRatio = `${data.width} / ${data.height}`;
      vb = prevVb && prevVb.w <= data.width * 4 ? prevVb : { x: 0, y: 0, w: data.width, h: data.height };
      applyVb();
      paintFilters();
      renderTable();
      const intelNotes = data.model.intel
        ? [
            data.model.intel.discrepancies ? el('li', { text: `${data.model.intel.discrepancies} discrepancia(s) abierta(s) o revisada(s) entre fuentes: se marcan con «!» en el enlace y se listan en la pestaña Seguridad.` }) : null,
            data.model.intel.unknownPorts ? el('li', { text: `${data.model.intel.unknownPorts} puerto(s) de switch con MAC que no están en el inventario (evidencia desconocida).` }) : null,
          ]
        : [];
      notes.replaceChildren(el('ul', { class: 'scope-list' }, data.model.notes.map((t) => el('li', { text: t })), ...intelNotes, el('li', { text: `${data.model.counts.shown} de ${data.model.counts.devices} equipo(s) del inventario en el mapa.` })));
      body.replaceChildren(toolbar, filters, exportMsg, mapArea, tableSlot, notes);
      setView(view);
      if (selected && (selected === 'internet' || container(selected) || nodeById(selected) || linkById(selected))) select(selected);
      else props.replaceChildren(el('p', { class: 'field-hint', text: 'Seleccione un elemento o un enlace entre equipos del mapa (clic, o Tab y Enter) para ver sus datos, evidencias y conexiones.' }));
      runSearchSilently();
    } catch (err) {
      body.replaceChildren(errorState(err, { title: 'No se pudo armar el mapa' }));
    }
  }
  const runSearchSilently = () => {
    if (search.value.trim()) for (const n of data.model.nodes.filter((x) => [x.ip, x.name, x.mac].some((v) => v && v.toLowerCase().includes(search.value.trim().toLowerCase())))) mapBox.querySelector(`[data-node-id="${CSS.escape(n.id)}"]`)?.classList.add('tm-match');
  };

  return {
    node,
    async load(id) {
      if (id !== networkId) {
        networkId = id;
        filter = { ...EMPTY_FILTER };
        unknownCheck.checked = false;
        selected = null;
        search.value = '';
        searchResult.textContent = '';
        data = null;
      }
      await reload({ keepView: Boolean(data) });
    },
  };
}
