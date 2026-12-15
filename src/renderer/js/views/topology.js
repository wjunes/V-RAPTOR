/**
 * Topología y segmentación (fase 12). La red elegida arriba es común a todas las pestañas.
 *
 * Relevamiento (bloque 3): elegir o registrar la red → indicar el alcance → revisar el alcance
 * (sin tráfico) → indicar quién autorizó → relevar. El inventario muestra cada dato con su
 * origen y cada clasificación con su certeza y evidencias.
 * Topología (bloque 4): mapa lógico y tabla equivalente (views/topology-map.js).
 * Segmentación (bloque 5): segmentos, VLAN configuradas, detecciones (views/topology-segments.js).
 * Seguridad (bloque 7): hallazgos y verificación de aislamiento (views/topology-security.js).
 * Planificador (bloque 6): propuestas con versiones, matriz de comunicación (views/topology-planner.js).
 * Plan de implementación (bloque 9): plan de la versión aceptada y exportaciones (views/topology-plan.js).
 * SNMP (bloque 11.5): panel de credenciales y consulta en Relevamiento (views/topology-snmp.js); en el
 * inventario, lo leído de cada equipo consultado y el switch y el puerto donde se vio cada equipo.
 * Cambios (fase 13.3): avisos, comparación entre relevamientos, «Repetir» y línea base
 * (views/topology-monitor.js); en el inventario, si cada equipo está en la línea base y qué cambió.
 * En el inventario, el usuario puede indicar nombre, tipo, criticidad y notas de cada equipo:
 * quedan en campos propios y los relevamientos siguientes no los pisan.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { metricCard, toneBadge } from '../components/metric-card.js';
import { formatDateTime, formatMs, vlanRanges } from '../lib/format.js';
import { CERTAINTY, CHANGE_KIND, CRITICALITY, DEVICE_TYPE, DISCOVERY_STAGE, SNMP_VERSION, TEST_STATUS, labelOf, toneOf, portsText, CAPABILITY, CAPABILITY_STATE, IDENTITY_FIELD, INTERFACE_CLASS, PORT_MODE, FW_ACTION, FW_EVALUATION, FW_UNEVALUATED, TRUST_LEVEL } from '../lib/labels.js';
import { createMapPanel } from './topology-map.js';
import { createSegmentsPanel } from './topology-segments.js';
import { createPlannerPanel } from './topology-planner.js';
import { createSecurityPanel } from './topology-security.js';
import { createImplementationPanel } from './topology-plan.js';
import { createSnmpPanel } from './topology-snmp.js';
import { createApiPanel } from './topology-api.js';
import { createMonitorPanel } from './topology-monitor.js';
import { createReportPanel } from './topology-report.js';
import { check, field, selectField, setError } from './topology-forms.js';

const TABS = [
  ['relevamiento', 'Relevamiento'],
  ['cambios', 'Cambios'],
  ['topologia', 'Topología'],
  ['segmentacion', 'Segmentación'],
  ['seguridad', 'Seguridad'],
  ['planificador', 'Planificador'],
  ['plan', 'Plan de implementación'],
  ['informe', 'Informe'],
];

/** Pestañas accesibles (patrón WAI-ARIA: flechas para moverse, activación al enfocar). */
function tabs(items, onChange) {
  const buttons = items.map(([key, label], i) =>
    el('button', { type: 'button', role: 'tab', id: `topo-tab-${key}`, 'aria-controls': `topo-panel-${key}`, 'aria-selected': String(i === 0), tabindex: i === 0 ? '0' : '-1', class: 'tab', text: label }),
  );
  const panels = items.map(([key], i) => el('div', { role: 'tabpanel', id: `topo-panel-${key}`, 'aria-labelledby': `topo-tab-${key}`, hidden: i !== 0, class: 'stack' }));
  const activate = (i, focus) => {
    buttons.forEach((b, j) => {
      b.setAttribute('aria-selected', String(i === j));
      b.tabIndex = i === j ? 0 : -1;
      panels[j].hidden = i !== j;
    });
    if (focus) buttons[i].focus();
    onChange(items[i][0]);
  };
  buttons.forEach((b, i) => {
    b.addEventListener('click', () => activate(i, false));
    b.addEventListener('keydown', (e) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: items.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      activate((next + items.length) % items.length, true);
    });
  });
  return { list: el('div', { role: 'tablist', 'aria-label': 'Secciones de topología', class: 'tabs' }, buttons), panels, buttons, activate };
}

const LIMITATIONS = [
  'Un equipo puede estar conectado y no responder al ping: muchos sistemas y firewalls lo bloquean.',
  'Un firewall puede bloquear las conexiones de prueba; un puerto filtrado no aparece como abierto.',
  'Las VLAN separan los segmentos: desde este equipo solo se ven directamente los equipos de sus propias subredes.',
  'Los switches no administrables no se ven. La topología física sale solo de la lectura SNMP de los switches administrables (panel SNMP).',
  'Las MAC de equipos en otras subredes no se conocen (la tabla de vecinos solo tiene los de las subredes conectadas).',
  'Las clasificaciones son estimaciones basadas en evidencias; cada una indica su certeza.',
];

const scopeLines = (text) => [...new Set(text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean))];

/* ---------- Inventario ---------- */

function certaintyBadge(certainty) {
  return toneBadge(labelOf(CERTAINTY, certainty), toneOf(CERTAINTY, certainty));
}

function responseText(d) {
  const parts = [];
  if (d.icmp?.timeMs !== undefined && d.icmp?.timeMs !== null) parts.push(`ICMP ${formatMs(d.icmp.timeMs)} ms`);
  if (d.openPorts.length) parts.push('TCP');
  if (d.mac && !d.icmp) parts.push('ARP/NDP');
  return parts.join(' · ') || '—';
}

function evidenceDetails(d) {
  if (!d.evidence.length) return el('span', { class: 'field-hint', text: 'Sin evidencias' });
  return el(
    'details',
    {},
    el('summary', { text: `${d.evidence.length} evidencia(s)` }),
    el('ul', { class: 'scope-list' }, d.evidence.map((e) => el('li', {}, certaintyBadge(e.certainty), ' ', e.detail))),
  );
}

/** Dónde se vio el equipo (tabla de reenvío de los switches) y, si se lo consultó, lo leído. */
function snmpCell(d, onShowReading) {
  const s = d.snmp;
  if (!s) return '—';
  const parts = [];
  for (const l of s.locations ?? []) {
    parts.push(
      el(
        'div',
        { dataset: l.historical ? { historical: 'true' } : {} },
        `${l.switchName ?? l.switchIp}, ${l.port}${l.vlan ? ` · VLAN ${l.vlan}` : ''} `,
        l.historical ? toneBadge('Histórica', 'neutral') : certaintyBadge(l.certainty),
        l.alone ? null : el('span', { class: 'field-hint', text: ' (con otros equipos en el puerto)' }),
        l.historical ? el('div', { class: 'field-hint', text: `Lectura del ${formatDateTime(l.observedAt)}: el equipo pudo cambiar de puerto. El plan no usa esta ubicación.` }) : null,
      ),
    );
  }
  const vlans = [...new Set((s.vlans ?? []).map((v) => v.vlan))];
  if (vlans.length && !(s.locations ?? []).length) parts.push(el('div', { text: `VLAN observada: ${vlans.join(', ')}${(s.vlans ?? []).every((v) => v.historical) ? ' (histórica)' : ''}` }));
  if (s.reading) {
    const r = s.reading;
    const btn = el('button', { type: 'button', class: 'btn', text: 'Ver lo leído', 'aria-label': `Ver lo leído por SNMP de ${d.ip}` });
    btn.addEventListener('click', () => onShowReading(d, btn));
    parts.push(
      el(
        'div',
        {},
        toneBadge('Consultado por SNMP', 'ok'),
        el('div', { class: 'field-hint', text: `${r.system.name ?? 'Sin nombre'} · ${formatDateTime(r.observedAt)} · ${labelOf(SNMP_VERSION, r.credential?.version)}${r.vlans.length ? ` · VLAN ${r.vlans.join(', ')}` : ''}${r.neighbors ? ` · ${r.neighbors} vecino(s)` : ''}` }),
        el('div', { class: 'cell-actions' }, btn),
      ),
    );
  }
  return parts.length ? parts : '—';
}

/** Origen de una interfaz en lo leído (15.9.3.1). */
function ifSourceText(i) {
  if (i.source === 'api') return 'solo API';
  if (i.source === 'snmp+api' && (i.apiFields ?? []).some((f) => f !== 'zone' && f !== 'role' && f !== 'vlan')) return `completada por API: ${i.apiFields.filter((f) => f !== 'zone' && f !== 'role' && f !== 'vlan').join(', ')}`;
  return null;
}

/** Celdas de una interfaz de lo leído, desde la zona (15.6.2, zona desde 15.9.3.1). */
function intelIfCells(i) {
  return [
    [i.zone, i.role ? `rol ${i.role}` : null].filter(Boolean).join(' · ') || null,
    [i.adminStatus, i.operStatus].filter(Boolean).join(' / '),
    [i.speedMbps != null ? `${i.speedMbps} Mbps` : null, i.duplex && i.duplex !== 'unknown' ? (i.duplex === 'full' ? 'dúplex completo' : 'dúplex medio') : null].filter(Boolean).join(', ') || null,
    i.mode ? labelOf(PORT_MODE, i.mode) : null,
    i.nativeVlan != null ? String(i.nativeVlan) : null,
    vlanRanges(i.allowedVlans) || null,
    i.errors ? `entrada ${i.errors.inErrors ?? '?'} / ${i.errors.inDiscards ?? '?'} · salida ${i.errors.outErrors ?? '?'} / ${i.errors.outDiscards ?? '?'}` : null,
  ];
}

/** De qué lecturas sale lo leído de un equipo (15.9.3.1). */
function readingsText(x) {
  const r = x?.readings;
  if (!r) return null;
  if (r.snmp && r.api) return 'Leído por SNMP y por API';
  if (r.api) return 'Leído solo por API';
  return null;
}

/** Fabricante y modelo leídos por SNMP o por API (15.6.2, 15.9.3.1), con la certeza del modelo. */
function vendorCell(d, onShowReading) {
  const x = d.intel;
  if (!x) return '—';
  const name = [x.vendor, x.model].filter(Boolean).join(' ');
  const extra = [x.firmware ? `firmware ${x.firmware}` : null, x.os].filter(Boolean).join(' · ');
  const via = readingsText(x);
  // Un equipo leído solo por API no tiene el botón de la lectura SNMP: se abre desde aquí.
  let btn = null;
  if (!d.snmp?.reading && x.readings?.api) {
    btn = el('button', { type: 'button', class: 'btn', text: 'Ver lo leído', 'aria-label': `Ver lo leído por API de ${d.ip ?? d.mac}` });
    btn.addEventListener('click', () => onShowReading(d, btn));
  }
  return [
    name ? el('div', {}, name, ' ', x.identity?.model ? certaintyBadge(x.identity.model.certainty) : null) : el('span', { class: 'field-hint', text: 'Sin identificar' }),
    extra ? el('div', { class: 'field-hint', text: extra }) : null,
    via ? el('div', { class: 'field-hint', text: via }) : null,
    btn ? el('div', { class: 'cell-actions' }, btn) : null,
  ];
}

/** Línea base (fase 13.3): aprobado, desconocido o, si la red no tiene línea base, sin dato. */
function baselineCell(d) {
  const a = d.monitor?.approved;
  if (a === true) return toneBadge('Aprobado', 'ok');
  if (a === false) return toneBadge('Desconocido', 'warn');
  return el('span', { class: 'field-hint', text: 'Sin línea base' });
}

/** Cambios de la última comparación (los dos últimos relevamientos completos). */
function changesCell(d) {
  const list = d.monitor?.changes ?? [];
  if (!list.length) return '—';
  return list.map((c) => el('div', { title: c.detail }, c.review ? toneBadge(labelOf(CHANGE_KIND, c.kind), 'warn') : labelOf(CHANGE_KIND, c.kind)));
}

function inventoryTable(devices, ports, onEdit, onShowReading) {
  if (!devices.length) return infoAlert('Sin equipos', el('p', { text: 'Esta red todavía no tiene equipos relevados.' }));
  const service = new Map(ports.map((p) => [p.port, p.service]));
  return el(
    'div',
    { class: 'table-wrap' },
    el(
      'table',
      { class: 'data-table', id: 'topo-inventory' },
      el('caption', { class: 'visually-hidden', text: 'Inventario de equipos relevados' }),
      el('thead', {}, el('tr', {}, ['IP', 'MAC', 'Nombre', 'Tipo y criticidad', 'Línea base', 'Cambios', 'Sistema estimado', 'Fabricante y modelo (SNMP o API)', 'Segmento', 'Switch y puerto (SNMP)', 'Servicios abiertos', 'Respuesta', 'Evidencias', 'Visto por última vez'].map((h) => el('th', { scope: 'col', text: h })))),
      el(
        'tbody',
        {},
        devices.map((d) => {
          const edit = el('button', { type: 'button', class: 'btn', text: 'Editar', 'aria-label': `Editar ${d.ip ?? d.mac}` });
          edit.addEventListener('click', () => onEdit(d, edit));
          return el(
            'tr',
            { dataset: { deviceId: String(d.id) } },
            el('td', {}, el('span', { class: 'mono', text: d.ip ?? '—' }), el('div', { class: 'cell-actions' }, edit)),
            el('td', { class: 'mono' }, d.mac ?? '—', d.macRandom ? el('span', { class: 'field-hint', text: ' (aleatoria)' }) : null, d.snmp?.macOrigin === 'snmp-arp' ? el('span', { class: 'field-hint', text: ' (tabla ARP, SNMP)' }) : null),
            el('td', {}, d.userName ?? d.hostname ?? '—', d.userName ? el('span', { class: 'field-hint', text: ' (usuario)' }) : null),
            el(
              'td',
              {},
              labelOf(DEVICE_TYPE, d.userType ?? d.inferredType ?? 'unknown'),
              ' ',
              d.userType ? toneBadge('Usuario', 'neutral') : certaintyBadge(d.inferredTypeCertainty ?? 'unverifiable'),
              d.userCriticality ? el('div', {}, toneBadge(labelOf(CRITICALITY, d.userCriticality), toneOf(CRITICALITY, d.userCriticality))) : null,
            ),
            el('td', {}, baselineCell(d)),
            el('td', { class: 'wrap' }, changesCell(d)),
            el('td', {}, d.inferredOs ? [d.inferredOs, ' ', certaintyBadge(d.inferredOsCertainty)] : '—'),
            el('td', { class: 'wrap' }, vendorCell(d, onShowReading)),
            el('td', { class: 'wrap', text: d.segmentLabel ?? '—' }),
            el('td', { class: 'wrap' }, snmpCell(d, onShowReading)),
            el('td', { class: 'wrap', text: portsText(d.openPorts.map((p) => `${p} ${service.get(p) ?? ''}`.trim()), d.tcpProbed) ?? '—' }),
            el('td', { text: responseText(d) }),
            el('td', { class: 'wrap' }, evidenceDetails(d)),
            el('td', { text: formatDateTime(d.lastSeenAt) }),
          );
        }),
      ),
    ),
  );
}

function runSummary(e) {
  const s = e.stats;
  return el(
    'section',
    { class: 'section', 'aria-labelledby': 'topo-result-title' },
    el('div', { class: 'section-header' }, el('h2', { id: 'topo-result-title', text: 'Último relevamiento' }), toneBadge(labelOf(TEST_STATUS, e.status), toneOf(TEST_STATUS, e.status))),
    e.status !== 'completed'
      ? infoAlert(
          e.status === 'partial' ? 'Relevamiento parcial' : 'El relevamiento no se completó',
          el('p', { text: e.status === 'partial' ? 'Algunas etapas no pudieron ejecutarse: el inventario puede estar incompleto.' : `${e.error?.message ?? ''} Se guardó lo relevado hasta ese momento.`.trim() }),
        )
      : null,
    s
      ? el(
          'div',
          { class: 'grid' },
          metricCard({ label: 'Equipos encontrados', source: 'measured', value: String(e.deviceCount), textValue: true }),
          metricCard({ label: 'Respondieron al ping', source: 'measured', value: `${s.icmpReplies} de ${s.addressesProbed}`, textValue: true, note: s.addressesProbed ? null : 'El ping no se usó.' }),
          metricCard({ label: 'En la tabla de vecinos', source: 'os', value: String(s.neighborsInScope + s.neighborsAfterIcmp), textValue: true, note: s.neighborsAfterIcmp ? `${s.neighborsAfterIcmp} aparecieron después del ping.` : null }),
          metricCard({ label: 'Puertos abiertos', source: 'measured', value: String(s.tcpOpen), textValue: true }),
        )
      : null,
    e.warnings?.length ? infoAlert('Avisos', el('ul', { class: 'scope-list' }, e.warnings.slice(0, 20).map((w) => el('li', { text: w })))) : null,
  );
}

/* ---------- Vista ---------- */

export async function render({ signal }) {
  let [state, networks, suggestions] = await Promise.all([api.topo.getState(), api.topo.listNetworks(), api.topo.suggestScopes().catch(() => [])]);
  let networkId = state.running?.networkId ?? networks[0]?.id ?? null;
  // jobId es el del relevamiento; una verificación de aislamiento en curso se sigue en la pestaña Seguridad,
  // y una consulta SNMP, en su panel (views/topology-snmp.js): sus eventos se ignoran aquí.
  const isDiscovery = (kind) => kind === undefined || kind === 'discovery';
  let jobId = isDiscovery(state.running?.kind) ? (state.running?.jobId ?? null) : null;
  let isolationBusy = state.running?.kind === 'isolation';
  let snmpBusy = state.running?.kind === 'snmp';
  let apiBusy = state.running?.kind === 'api';
  let preview = null;
  let activeTab = 'relevamiento';
  const mapPanel = createMapPanel({ signal });
  const segmentsPanel = createSegmentsPanel({ signal, onChanged: () => loadInventory() });
  let paintNetworksLater = () => {};
  const securityPanel = createSecurityPanel({
    signal,
    initialRunning: state.running,
    // Mientras corre una verificación no se cambia de red.
    onBusyChange: (busy) => {
      isolationBusy = busy;
      paintNetworksLater();
    },
  });
  let plannerDirty = false;
  const plannerPanel = createPlannerPanel({
    signal,
    // Con cambios sin guardar en el planificador no se cambia de red (se perderían).
    onDirtyChange: (dirty) => {
      plannerDirty = dirty;
      paintNetworks();
    },
  });
  const implementationPanel = createImplementationPanel({ signal });
  const reportPanel = createReportPanel({ signal });
  // «Repetir» completa el formulario con el alcance y los métodos de ese relevamiento; al terminar, se ofrece la comparación.
  let repeatOf = null;
  let selectTab = () => {};
  const monitorPanel = createMonitorPanel({
    signal,
    onRepeat: (run) => repeatRun(run),
    onChanged: () => {
      loadInventory();
      refreshBadge();
    },
  });
  let refreshBadge = () => {};
  const snmpPanel = createSnmpPanel({
    signal,
    initialRunning: state.running,
    // Mientras corre una consulta SNMP no se cambia de red.
    onBusyChange: (busy) => {
      snmpBusy = busy;
      paintNetworksLater();
    },
    onFinished: () => {
      refreshNetworks().then(() => {
        loadInventory();
        refreshMap();
      });
    },
  });
  // APIs de los equipos (fase 15, bloques 15.8.2 y 15.9.3.2): credenciales, huellas TLS y consulta, debajo de SNMP.
  const apiPanel = createApiPanel({
    signal,
    initialRunning: state.running,
    // Mientras corre una consulta por API no se cambia de red.
    onBusyChange: (busy) => {
      apiBusy = busy;
      paintNetworksLater();
    },
    onFinished: () => {
      refreshNetworks().then(() => {
        loadInventory();
        refreshMap();
      });
    },
  });
  // Actualiza la pestaña visible (mapa o segmentación) después de un cambio de red o de datos.
  const refreshMap = () => {
    if (activeTab === 'cambios') monitorPanel.load(networkId);
    else if (activeTab === 'topologia') mapPanel.load(networkId);
    else if (activeTab === 'segmentacion') segmentsPanel.load(networkId);
    else if (activeTab === 'planificador') plannerPanel.load(networkId);
    else if (activeTab === 'seguridad') securityPanel.load(networkId);
    else if (activeTab === 'plan') implementationPanel.load(networkId);
    else if (activeTab === 'informe') reportPanel.load(networkId);
  };

  /* Red registrada */
  const networkSelect = el('select', { id: 'topo-network', class: 'input topo-network-select' });
  const networkInfo = el('p', { class: 'field-hint' });
  const newBtn = el('button', { type: 'button', class: 'btn', text: 'Nueva red' });
  const deleteBtn = el('button', { type: 'button', class: 'btn', text: 'Eliminar red' });
  const nName = field('topo-n-name', 'Nombre', { placeholder: 'p. ej. Oficina central', required: true, maxLength: 80 });
  const nClient = field('topo-n-client', 'Cliente (opcional)', { maxLength: 120 });
  const nLocation = field('topo-n-location', 'Ubicación (opcional)', { maxLength: 120 });
  const nNotes = field('topo-n-notes', 'Notas (opcional)', { multiline: true, rows: 2, maxLength: 2000 });
  const nSave = el('button', { type: 'button', class: 'btn btn-primary', text: 'Guardar red' });
  const nCancel = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const newForm = el('div', { class: 'stack', hidden: true }, el('div', { class: 'form-row' }, nName.node, nClient.node, nLocation.node), nNotes.node, el('div', { class: 'form-actions' }, nSave, nCancel));
  const networkMsg = el('div', { role: 'alert' });

  /* Alcance */
  const suggestBox = el('div', { class: 'form-actions form-actions-wrap', id: 'topo-suggestions' });
  const scopeField = field('topo-scope', 'Alcance', { multiline: true, rows: 3, placeholder: 'Una entrada por línea: 192.168.1.0/24, 10.0.0.10-10.0.0.50 o 192.168.1.20', hint: 'Solo redes privadas. Máximo 1024 direcciones por relevamiento.' });
  const mPassive = check('topo-m-passive', 'Tabla de vecinos, interfaces y rutas (pasivo, sin tráfico; siempre)', true, { disabled: true });
  const mIcmp = check('topo-m-icmp', 'Ping (ICMP): un eco por dirección', true);
  const mTcp = check('topo-m-tcp', `Conexión TCP a ${state.ports.length} puertos conocidos (${state.ports.map((p) => p.port).join(', ')}): solo se abre la conexión`, true);
  const mDns = check('topo-m-dns', 'Nombres por DNS inverso', true);
  const methods = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Métodos, de menor a mayor impacto' }), mPassive.node, mIcmp.node, mTcp.node, mDns.node);
  const previewBtn = el('button', { type: 'button', class: 'btn', text: 'Revisar alcance' });
  const previewSlot = el('div', { 'aria-live': 'polite' });
  const routedCheck = check('topo-routed', 'Confirmo que quiero relevar redes fuera de las subredes de este equipo, a través del router.', false);
  routedCheck.node.hidden = true;

  /* Autorización */
  const authBy = field('topo-auth-by', 'Autorizado por', { placeholder: 'Nombre y cargo de quien autorizó', required: true, maxLength: 120 });
  const authNote = field('topo-auth-note', 'Referencia (opcional)', { placeholder: 'p. ej. orden de trabajo, correo, contrato', maxLength: 500 });
  const authConfirm = check('topo-auth-ok', 'Confirmo que tengo autorización para relevar esta red y que el alcance es correcto.', false);

  /* Ejecución */
  const startBtn = el('button', { type: 'button', class: 'btn btn-primary btn-large', text: 'Iniciar relevamiento' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', text: 'Cancelar', hidden: true });
  const status = el('div', { role: 'alert' });
  const stageText = el('p', { class: 'field-hint', 'aria-live': 'polite' });
  const bar = el('progress', { class: 'phase-progress', max: '100', value: '0', 'aria-label': 'Progreso de la etapa' });
  const liveOrigin = el('p', { id: 'topo-live-origin', class: 'field-hint', hidden: true });
  const liveSection = el('section', { class: 'panel', 'aria-labelledby': 'topo-live-title', hidden: true }, el('h2', { id: 'topo-live-title', text: 'Relevamiento en curso' }), liveOrigin, stageText, bar);
  const resultSlot = el('div');
  const inventorySlot = el('div');

  /* Edición de un equipo (datos del usuario) */
  const dName = field('topo-d-name', 'Nombre', { maxLength: 80, hint: 'Vacío: se usa el nombre DNS, si lo hay.' });
  const dType = selectField('topo-d-type', 'Tipo', [['', 'Usar el estimado'], ...Object.entries(DEVICE_TYPE)]);
  const dCrit = selectField('topo-d-crit', 'Criticidad', [['', 'Sin indicar'], ...Object.entries(CRITICALITY).map(([k, [t]]) => [k, t])], { hint: 'Los equipos críticos se revisan en la segmentación y en el análisis de seguridad.' });
  const dNotes = field('topo-d-notes', 'Notas', { multiline: true, rows: 2, maxLength: 2000 });
  const dSave = el('button', { type: 'button', class: 'btn btn-primary', text: 'Guardar' });
  const dCancel = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const dTitle = el('h3', { id: 'topo-d-title' });
  const dMsg = el('div', { role: 'alert' });
  const deviceForm = el(
    'section',
    { class: 'panel', id: 'topo-device-form', 'aria-labelledby': 'topo-d-title', hidden: true },
    dTitle,
    el('p', { class: 'field-hint', text: 'Estos datos son suyos: se guardan aparte de lo observado y los relevamientos siguientes no los cambian.' }),
    el('div', { class: 'form-row' }, dName.node, dType.node, dCrit.node),
    dNotes.node,
    el('div', { class: 'form-actions' }, dSave, dCancel),
    dMsg,
  );
  let editingDevice = null;
  const openDeviceForm = (d, opener) => {
    editingDevice = { d, opener };
    dTitle.textContent = `Editar ${d.ip ?? d.mac}${d.hostname ? ` (${d.hostname})` : ''}`;
    dName.control.value = d.userName ?? '';
    dType.control.value = d.userType ?? '';
    dType.hint.textContent = `Estimado: ${labelOf(DEVICE_TYPE, d.inferredType ?? 'unknown')} (${labelOf(CERTAINTY, d.inferredTypeCertainty ?? 'unverifiable').toLowerCase()}).`;
    dCrit.control.value = d.userCriticality ?? '';
    dNotes.control.value = d.userNotes ?? '';
    dMsg.replaceChildren();
    setError(dName, null);
    deviceForm.hidden = false;
    dName.control.focus();
  };
  const closeDeviceForm = () => {
    const opener = editingDevice?.opener;
    editingDevice = null;
    deviceForm.hidden = true;
    if (opener?.isConnected) opener.focus();
  };
  dCancel.addEventListener('click', closeDeviceForm);
  dSave.addEventListener('click', async () => {
    if (!editingDevice) return;
    const id = editingDevice.d.id;
    try {
      await api.topo.updateDevice({ id, userName: dName.control.value.trim() || null, userType: dType.control.value || null, userCriticality: dCrit.control.value || null, userNotes: dNotes.control.value.trim() || null });
      editingDevice = null;
      deviceForm.hidden = true;
      await loadInventory();
      inventorySlot.querySelector(`tr[data-device-id="${id}"] .cell-actions button`)?.focus();
    } catch (err) {
      dMsg.replaceChildren(errorState(err, { title: 'No se pudieron guardar los datos del equipo' }));
    }
  });

  /* Lo leído por SNMP de un equipo consultado (interfaces, VLAN y vecinos), desde su corrida. */
  const readingSlot = el('div', { id: 'topo-snmp-reading', 'aria-live': 'polite' });
  const showReading = async (d, opener) => {
    const r = d.snmp?.reading;
    if (!r) return showApiOnly(d, opener);
    try {
      const run = await api.topo.getSnmpRun(r.runId);
      if (signal.aborted) return;
      const dev = run.devices.find((x) => x.ip === r.ip);
      if (!dev) throw new Error('La consulta ya no tiene los datos de este equipo.');
      const close = el('button', { type: 'button', class: 'btn', text: 'Cerrar' });
      close.addEventListener('click', () => {
        readingSlot.replaceChildren();
        if (opener.isConnected) opener.focus();
      });
      const table = (caption, head, rows) =>
        rows.length
          ? el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' }, el('caption', { text: caption }), el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col', text: h })))), el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((c) => el('td', { class: 'wrap', text: c ?? '—' })))))))
          : el('p', { class: 'field-hint', text: `${caption}: sin datos (la tabla no existe en el equipo o está vacía).` });
      const neighbors = [...(dev.lldp?.neighbors ?? []).map((n) => ['LLDP', String(n.localPort), n.sysName, n.portDesc ?? n.portId, n.managementAddresses.join(', ') || n.chassisId]), ...(dev.cdp ?? []).map((n) => ['CDP', `interfaz ${n.ifIndex}`, n.deviceId, n.devicePort, n.address])];
      readingSlot.replaceChildren(
        el(
          'section',
          { class: 'panel', 'aria-labelledby': 'topo-snmp-reading-title' },
          el('div', { class: 'panel-header' }, el('h2', { id: 'topo-snmp-reading-title', tabindex: '-1', text: `Leído por SNMP: ${dev.system?.name ?? r.ip} (${r.ip})` }), el('p', { text: `Consulta del ${formatDateTime(r.observedAt)}. Datos observados en el equipo; el tipo es una estimación.` })),
          el(
            'dl',
            { class: 'kv' },
            ...[
              ['Descripción', dev.system?.descr],
              ['Ubicación', dev.system?.location],
              ['Empresa (sysObjectID)', dev.system?.enterprise != null ? `${dev.system.enterprise} (número de IANA)` : null],
              ['Tipo estimado', r.type ? `${labelOf(DEVICE_TYPE, r.type.value)}${r.type.layer3 ? ' de capa 3' : ''} (probable). ${r.type.evidence}` : 'Sin datos para estimarlo'],
              ['Enruta (ipForwarding)', dev.ipForwarding === true ? 'Sí' : dev.ipForwarding === false ? 'No' : null],
              ['Estado de la lectura', `${dev.status}${dev.truncated ? ' · se alcanzó el límite de valores' : ''}`],
            ].flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v ?? '—' })]),
          ),
          ...intelSections(d.intel),
          d.intel
            ? table('Interfaces', ['Índice', 'Nombre', 'Clase', 'Zona', 'Estado', 'Velocidad y dúplex', 'Modo', 'VLAN nativa', 'VLAN permitidas', 'Errores y descartes'], d.intel.interfaces.slice(0, 200).map((i) => [
                i.index != null ? String(i.index) : null,
                [i.name, i.alias, ifSourceText(i)].filter(Boolean).join(' · '),
                i.class ? labelOf(INTERFACE_CLASS, i.class) : null,
                ...intelIfCells(i),
              ]))
            : table('Interfaces', ['Índice', 'Nombre', 'Alias', 'Estado', 'Velocidad', 'MAC'], (dev.interfaces ?? []).slice(0, 200).map((i) => [String(i.index), i.name ?? i.descr, i.alias, [i.adminStatus, i.operStatus].filter(Boolean).join(' / '), i.speedMbps != null ? `${i.speedMbps} Mbps` : null, i.mac])),
          table('VLAN', ['VLAN', 'Nombre', 'Puertos sin etiqueta', 'Puertos con etiqueta'], (dev.vlans ?? []).map((v) => [String(v.id), v.name, v.untaggedPorts.join(', '), v.egressPorts.filter((p) => !v.untaggedPorts.includes(p)).join(', ')])),
          table('Vecinos', ['Protocolo', 'Puerto local', 'Nombre', 'Puerto remoto', 'Dirección o chasis'], neighbors),
          el('p', { class: 'field-hint', text: `Tabla de reenvío: ${dev.fdb?.length ?? 0} entrada(s). Tabla ARP: ${dev.arp?.length ?? 0} entrada(s). Direcciones propias: ${(dev.addresses ?? []).map((a) => `${a.ip}${a.prefix != null ? `/${a.prefix}` : ''}`).join(', ') || '—'}.` }),
          el('div', { class: 'form-actions' }, close),
        ),
      );
      readingSlot.querySelector('#topo-snmp-reading-title')?.focus();
    } catch (err) {
      readingSlot.replaceChildren(errorState(err, { title: 'No se pudo leer la consulta SNMP' }));
    }
  };

  /** Un equipo leído solo por API (15.9.3.1): identificación, capacidades, interfaces y firewall. */
  function showApiOnly(d, opener) {
    const x = d.intel;
    if (!x) return;
    const close = el('button', { type: 'button', class: 'btn', text: 'Cerrar' });
    close.addEventListener('click', () => {
      readingSlot.replaceChildren();
      if (opener.isConnected) opener.focus();
    });
    const rows = x.interfaces.slice(0, 200).map((i) => [i.index != null ? String(i.index) : null, [i.name, i.alias].filter(Boolean).join(' · '), i.class ? labelOf(INTERFACE_CLASS, i.class) : null, ...intelIfCells(i)]);
    readingSlot.replaceChildren(
      el(
        'section',
        { class: 'panel', 'aria-labelledby': 'topo-snmp-reading-title' },
        el('div', { class: 'panel-header' }, el('h2', { id: 'topo-snmp-reading-title', tabindex: '-1', text: `Leído por API: ${d.userName ?? d.hostname ?? d.ip} (${d.ip})` }), el('p', { text: `Consulta por API del ${formatDateTime(x.readings.api.observedAt)}. Datos observados en el equipo; este equipo no tiene lectura SNMP.` })),
        ...intelSections(x),
        rows.length
          ? el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' }, el('caption', { text: 'Interfaces' }), el('thead', {}, el('tr', {}, ['Índice', 'Nombre', 'Clase', 'Zona', 'Estado', 'Velocidad y dúplex', 'Modo', 'VLAN nativa', 'VLAN permitidas', 'Errores y descartes'].map((h) => el('th', { scope: 'col', text: h })))), el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((c) => el('td', { class: 'wrap', text: c ?? '—' })))))))
          : el('p', { class: 'field-hint', text: 'Interfaces: sin datos.' }),
        el('div', { class: 'form-actions' }, close),
      ),
    );
    readingSlot.querySelector('#topo-snmp-reading-title')?.focus();
  }

  /** Identificación con su fuente y certeza, adaptador y perfil de capacidades (15.6.2). */
  function intelSections(x) {
    if (!x) return [];
    const api = x.readings?.api;
    const fw = x.firewall;
    const ident = Object.entries(IDENTITY_FIELD).map(([k, label]) => {
      const f = x.identity?.[k];
      return [el('dt', { text: label }), el('dd', {}, f ? [f.value, ' ', certaintyBadge(f.certainty), el('span', { class: 'field-hint', text: ` (${f.source}${f.others?.length ? `; otras fuentes: ${f.others.map((o) => `${o.value} (${o.source})`).join(', ')}` : ''})` })] : '—')];
    });
    const caps = x.capabilities ?? [];
    return [
      el('h3', { text: 'Identificación' }),
      el(
        'dl',
        { class: 'kv' },
        ...ident.flat(),
        el('dt', { text: 'Adaptador' }),
        el('dd', { text: x.adapter ? `${x.adapter.name}${x.adapter.fallback ? ' (falló el del fabricante; se usó el genérico)' : ''}` : '—' }),
        // Lecturas que dieron el modelo (15.9.3.1, A-D2): lo de SNMP manda; la API completa lo que falta.
        el('dt', { text: 'Lecturas' }),
        el('dd', { text: [x.readings?.snmp ? `SNMP del ${formatDateTime(x.readings.snmp.observedAt)}` : 'sin lectura SNMP', api ? `API del ${formatDateTime(api.observedAt)}${api.version ? ` (versión ${api.version})` : ''}${api.vdom ? `, VDOM ${api.vdom}` : ''}${api.status === 'partial' ? ', lectura parcial' : ''}` : 'sin consulta por API'].join(' · ') }),
        fw ? el('dt', { text: 'Firewall (API)' }) : null,
        fw ? el('dd', { text: `${fw.zones != null ? `${fw.zones} zona(s)` : 'zonas sin leer'} · ${fw.policies != null ? `${fw.policies} política(s)` : 'políticas sin leer'}${fw.sources?.length ? ` (${fw.sources.join(', ')})` : ''}.` }) : null,
      ),
      caps.length
        ? el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table' },
              el('caption', { text: 'Perfil de capacidades' }),
              el('thead', {}, el('tr', {}, ['Capacidad', 'Estado', 'Motivo', 'Fuente'].map((h) => el('th', { scope: 'col', text: h })))),
              el('tbody', {}, caps.map((c) => el('tr', {}, el('th', { scope: 'row', text: labelOf(CAPABILITY, c.id) }), el('td', {}, toneBadge(labelOf(CAPABILITY_STATE, c.state), toneOf(CAPABILITY_STATE, c.state))), el('td', { class: 'wrap', text: c.reason || '—' }), el('td', { class: 'wrap', text: c.source ?? '—' })))),
            ),
          )
        : null,
      x.fdbAge?.historical ? el('p', { class: 'field-hint', text: `La tabla de reenvío de esta lectura tiene ${x.fdbAge.ageDays} día(s): sus ubicaciones son históricas.` }) : null,
      ...firewallTables(fw?.analysis),
    ];
  }

  /**
   * Zonas y políticas leídas por API, con su evaluación (15.10.1, §6.5). Las políticas se listan tal
   * cual, en su orden; lo que no se evalúa queda «Revisar a mano» con el motivo.
   */
  function firewallTables(a) {
    if (!a) return [];
    const segText = (list) => (list.length ? list.map((s) => `${s.name ? `${s.name} (${s.cidr})` : s.cidr}${s.trust ? `, ${labelOf(TRUST_LEVEL, s.trust).toLowerCase()}` : ''}`).join('; ') : 'sin segmento conocido');
    const sideText = (names, side) => (side.any ? 'Cualquier zona' : names.length ? names.join(', ') : '—');
    const list = (v) => (v.length ? v.join(', ') : '—');
    const zoneRows = a.zones.map((z) => el('tr', {}, el('th', { scope: 'row', text: z.name }), el('td', { class: 'wrap', text: z.interfaces.map((i) => `${i.name}${i.addresses.length ? ` (${i.addresses.map((x) => `${x.ip}${x.prefix != null ? `/${x.prefix}` : ''}`).join(', ')})` : ''}`).join('; ') || '—' }), el('td', { class: 'wrap', text: segText(z.segments) })));
    const policyRows = a.policies.map((p) => {
      const state = p.enabled === false ? 'Deshabilitada' : p.shadowedBy ? `Sin efecto: la cubre la política ${p.shadowedBy.order ?? ''}${p.shadowedBy.name ? ` «${p.shadowedBy.name}»` : ''}` : 'Habilitada';
      const why = p.unevaluated.map((k) => labelOf(FW_UNEVALUATED, k)).join(', ');
      return el(
        'tr',
        { 'data-policy': p.key, 'data-evaluation': p.evaluation },
        el('td', { text: p.order != null ? String(p.order) : '—' }),
        el('th', { scope: 'row', class: 'wrap', text: `${p.name ?? '(sin nombre)'}${p.id != null ? ` · id ${p.id}` : ''}${p.global ? ' · global' : ''}` }),
        el('td', { class: 'wrap', text: `${sideText(p.fromZones, p.from)} → ${sideText(p.toZones, p.to)}` }),
        el('td', { class: 'wrap', text: `${list(p.sources)} → ${list(p.destinations)}` }),
        el('td', { class: 'wrap', text: list(p.services) }),
        el('td', {}, p.action ? toneBadge(labelOf(FW_ACTION, p.action), toneOf(FW_ACTION, p.action)) : el('span', { text: p.vendorAction ?? '—' })),
        el('td', { class: 'wrap', text: state }),
        el('td', { text: p.log === true ? 'Sí' : p.log === false ? 'No' : 'No informado' }),
        el('td', { class: 'wrap' }, toneBadge(labelOf(FW_EVALUATION, p.evaluation), toneOf(FW_EVALUATION, p.evaluation)), why ? el('span', { class: 'field-hint', text: ` ${why}` }) : null),
      );
    });
    return [
      zoneRows.length
        ? el('div', { class: 'table-wrap' }, el('table', { class: 'data-table', id: 'topo-fw-zones' }, el('caption', { text: 'Zonas del firewall (API) y su segmento, por las direcciones de sus interfaces' }), el('thead', {}, el('tr', {}, ['Zona', 'Interfaces', 'Segmento'].map((h) => el('th', { scope: 'col', text: h })))), el('tbody', {}, zoneRows)))
        : null,
      policyRows.length
        ? el('div', { class: 'table-wrap' }, el('table', { class: 'data-table', id: 'topo-fw-policies' }, el('caption', { text: 'Políticas del firewall (API), en su orden' }), el('thead', {}, el('tr', {}, ['Orden', 'Política', 'Zonas', 'Direcciones', 'Servicios', 'Acción', 'Estado', 'Registro', 'Evaluación'].map((h) => el('th', { scope: 'col', text: h })))), el('tbody', {}, policyRows)))
        : null,
      policyRows.length ? el('p', { class: 'field-hint', text: 'Solo se evalúa lo que no depende de objetos: «cualquiera» es el valor literal (all, ALL o any). Los objetos de dirección y de servicio, NAT y otras acciones no se leen ni se interpretan: quedan para revisar a mano. El segmento de cada zona sale de las direcciones de sus interfaces; su uso, del perfil que usted le asignó al segmento.' }) : null,
    ];
  }

  const paintNetworks = () => {
    networkSelect.replaceChildren(...(networks.length ? networks.map((n) => el('option', { value: String(n.id), selected: n.id === networkId, text: n.client ? `${n.name} · ${n.client}` : n.name })) : [el('option', { value: '', text: '— Registre una red —' })]));
    const n = networks.find((x) => x.id === networkId);
    networkInfo.textContent = n ? `${n.deviceCount} equipo(s) en el inventario · ${n.lastRunAt ? `último relevamiento: ${formatDateTime(n.lastRunAt)}` : 'sin relevamientos'}${n.location ? ` · ${n.location}` : ''}` : 'Registre la red (cliente o sitio) antes de relevarla: el inventario y los relevamientos quedan asociados a ella.';
    deleteBtn.disabled = !n || Boolean(jobId) || plannerDirty || isolationBusy || snmpBusy || apiBusy;
    networkSelect.disabled = Boolean(jobId) || plannerDirty || isolationBusy || snmpBusy || apiBusy;
  };
  paintNetworksLater = paintNetworks;
  const loadInventory = async () => {
    readingSlot.replaceChildren();
    if (!networkId) {
      snmpPanel.load(null, []);
      apiPanel.load(null);
      return inventorySlot.replaceChildren();
    }
    try {
      const devices = await api.topo.listDevices(networkId);
      if (signal.aborted) return;
      snmpPanel.load(networkId, devices);
      apiPanel.load(networkId);
      inventorySlot.replaceChildren(el('section', { class: 'panel', 'aria-labelledby': 'topo-inv-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-inv-title', text: 'Inventario' }), el('p', { text: 'Datos observados en el último relevamiento de cada equipo, más lo leído por SNMP (switch y puerto donde se vio cada equipo; tipo de los equipos consultados). Tipo y sistema son estimaciones con su certeza, salvo que usted indique el tipo. Con "Editar" puede agregar nombre, tipo, criticidad y notas.' })), inventoryTable(devices, state.ports, openDeviceForm, showReading)));
    } catch (err) {
      inventorySlot.replaceChildren(errorState(err, { title: 'No se pudo leer el inventario' }));
    }
  };
  const refreshNetworks = async () => {
    networks = await api.topo.listNetworks();
    if (!networks.some((n) => n.id === networkId)) networkId = networks[0]?.id ?? null;
    paintNetworks();
  };

  networkSelect.addEventListener('change', () => {
    networkId = Number(networkSelect.value) || null;
    resultSlot.replaceChildren();
    repeatOf = null;
    if (editingDevice) closeDeviceForm();
    paintNetworks();
    loadInventory();
    refreshMap();
    refreshBadge();
  });
  newBtn.addEventListener('click', () => {
    newForm.hidden = false;
    nName.control.focus();
  });
  nCancel.addEventListener('click', () => {
    newForm.hidden = true;
    newBtn.focus();
  });
  nSave.addEventListener('click', async () => {
    const name = nName.control.value.trim();
    nName.error.textContent = name ? '' : 'Indique el nombre.';
    nName.control.setAttribute('aria-invalid', String(!name));
    if (!name) return;
    const opt = (f) => f.control.value.trim() || null;
    try {
      const n = await api.topo.createNetwork({ name, client: opt(nClient), location: opt(nLocation), notes: opt(nNotes) });
      networkId = n.id;
      for (const f of [nName, nClient, nLocation, nNotes]) f.control.value = '';
      newForm.hidden = true;
      networkMsg.replaceChildren();
      await refreshNetworks();
      loadInventory();
      refreshMap();
    } catch (err) {
      networkMsg.replaceChildren(errorState(err, { title: 'No se pudo registrar la red' }));
    }
  });
  deleteBtn.addEventListener('click', () => {
    const n = networks.find((x) => x.id === networkId);
    if (!n) return;
    const yes = el('button', { type: 'button', class: 'btn btn-danger', text: 'Eliminar red' });
    const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => networkMsg.replaceChildren() });
    yes.addEventListener('click', async () => {
      try {
        await api.topo.deleteNetwork(n.id);
        networkMsg.replaceChildren(infoAlert('Red eliminada', el('p', { text: `Se eliminaron «${n.name}», su inventario y sus relevamientos. El registro de actividad se conserva.` })));
        resultSlot.replaceChildren();
        await refreshNetworks();
        loadInventory();
        refreshMap();
      } catch (err) {
        networkMsg.replaceChildren(errorState(err, { title: 'No se pudo eliminar la red' }));
      }
    });
    networkMsg.replaceChildren(el('div', { class: 'alert alert-error', role: 'alertdialog', 'aria-label': 'Confirmar eliminación' }, el('div', { class: 'alert-body' }, el('strong', { text: `¿Eliminar la red «${n.name}»?` }), el('p', { text: `Se eliminan ${n.deviceCount} equipo(s) del inventario y todos sus relevamientos. No se puede deshacer.` }), el('div', { class: 'alert-actions' }, yes, no))));
    no.focus();
  });

  /* Sugerencias de alcance: las subredes de las interfaces activas. */
  suggestBox.replaceChildren(
    ...suggestions
      .filter((s) => s.private)
      .map((s) =>
        el('button', {
          type: 'button',
          class: 'btn',
          disabled: s.tooLarge,
          title: s.tooLarge ? `La subred tiene ${s.addressCount} direcciones: supera el máximo. Indique una parte.` : null,
          text: `${s.cidr} · ${s.interfaceName} (${s.addressCount} direcciones)`,
          onClick: () => {
            const lines = scopeLines(scopeField.control.value);
            if (!lines.includes(s.cidr)) scopeField.control.value = [...lines, s.cidr].join('\n');
            preview = null;
            previewSlot.replaceChildren();
          },
        }),
      ),
  );
  if (!suggestions.some((s) => s.private)) suggestBox.replaceChildren(el('span', { class: 'field-hint', text: 'No hay subredes privadas activas en este equipo para sugerir.' }));

  const showPreview = (p) => {
    preview = p;
    routedCheck.node.hidden = !p.routed;
    if (!p.routed) routedCheck.control.checked = false;
    previewSlot.replaceChildren(
      p.ok
        ? infoAlert(
            `${p.addressCount} dirección(es) a recorrer`,
            el('ul', { class: 'scope-list' }, p.entries.map((e) => el('li', { text: `${e.text}: ${e.addressCount} dirección(es) · ${e.connected ? `subred conectada (${e.interfaceName ?? 'este equipo'})` : 'a través del router'}` }))),
            p.warnings.length ? el('ul', { class: 'scope-list' }, p.warnings.map((w) => el('li', { text: w }))) : null,
          )
        : errorState({ message: p.errors.join(' ') }, { title: 'El alcance no es válido' }),
    );
  };
  previewBtn.addEventListener('click', async () => {
    const lines = scopeLines(scopeField.control.value);
    if (!lines.length) {
      previewSlot.replaceChildren(errorState({ message: 'Indique al menos una red, rango o dirección.' }, { title: 'El alcance no es válido' }));
      return;
    }
    previewBtn.disabled = true;
    previewSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Revisando el alcance con las interfaces de este equipo…' }));
    try {
      showPreview(await api.topo.previewScope(lines));
    } catch (err) {
      previewSlot.replaceChildren(errorState(err, { title: 'No se pudo revisar el alcance' }));
    } finally {
      previewBtn.disabled = false;
    }
  });
  scopeField.control.addEventListener('input', () => {
    preview = null;
    previewSlot.replaceChildren();
    routedCheck.node.hidden = true;
  });

  const setRunning = (on) => {
    startBtn.hidden = on;
    cancelBtn.hidden = !on;
    liveSection.hidden = !on;
    for (const c of [scopeField.control, mIcmp.control, mTcp.control, mDns.control, authBy.control, authNote.control, authConfirm.control, previewBtn, newBtn]) c.disabled = on;
    paintNetworks();
  };

  const unsubscribe = api.topo.onEvent((e) => {
    if (signal.aborted || !isDiscovery(e.kind) || (jobId && e.jobId !== jobId)) return;
    // Una corrida programada (13.4) que empieza con la pantalla abierta: se muestra y se puede cancelar.
    if (!jobId && e.scheduleId && e.type === 'progress') {
      jobId = e.jobId;
      const net = networks.find((n) => n.id === e.networkId);
      liveOrigin.textContent = `Relevamiento programado${net ? ` de la red ${net.name}` : ''}.`;
      liveOrigin.hidden = false;
      setRunning(true);
    }
    if (e.type === 'progress') {
      const d = e.data;
      stageText.textContent = `${DISCOVERY_STAGE[d.stage] ?? d.stage}${d.total ? ` · ${d.done} de ${d.total}` : ''}${Number.isInteger(d.found) ? ` · ${d.found} equipo(s) encontrados` : ''}`;
      bar.value = d.total ? String(Math.round((d.done / d.total) * 100)) : '0';
    } else if (e.type === 'finished') {
      jobId = null;
      liveOrigin.hidden = true;
      setRunning(false);
      resultSlot.replaceChildren(runSummary(e), monitorSummary(e));
      refreshBadge();
      refreshNetworks().then(() => {
        loadInventory();
        refreshMap();
      });
      startBtn.focus();
    }
  });
  signal.addEventListener('abort', unsubscribe);

  startBtn.addEventListener('click', async () => {
    status.replaceChildren();
    const lines = scopeLines(scopeField.control.value);
    const by = authBy.control.value.trim();
    authBy.error.textContent = by ? '' : 'Indique quién autorizó el relevamiento.';
    authBy.control.setAttribute('aria-invalid', String(!by));
    const problems = [];
    if (!networkId) problems.push('Registre o elija la red.');
    if (!lines.length) problems.push('Indique el alcance.');
    if (!by) problems.push('Indique quién autorizó el relevamiento.');
    if (!authConfirm.control.checked) problems.push('Confirme que tiene autorización.');
    if (!mIcmp.control.checked && !mTcp.control.checked && !mDns.control.checked) problems.push('Con solo el método pasivo, se registran los equipos de la tabla de vecinos.');
    const blocking = problems.filter((p) => !p.startsWith('Con solo'));
    if (blocking.length) {
      status.replaceChildren(errorState({ message: blocking.join(' ') }, { title: 'Faltan datos para iniciar' }));
      return;
    }
    // Siempre se revisa el alcance antes de empezar, para mostrar a qué se va a enviar tráfico.
    if (!preview) {
      startBtn.disabled = true;
      status.replaceChildren(el('p', { class: 'field-hint', text: 'Revisando el alcance…' }));
      try {
        showPreview(await api.topo.previewScope(lines));
        status.replaceChildren();
      } catch (err) {
        status.replaceChildren(errorState(err, { title: 'No se pudo revisar el alcance' }));
        return;
      } finally {
        startBtn.disabled = false;
      }
    }
    if (!preview.ok) return;
    if (preview.routed && !routedCheck.control.checked) {
      status.replaceChildren(errorState({ message: 'El alcance incluye redes a las que se llega a través del router: confírmelo para continuar.' }, { title: 'Confirmación necesaria' }));
      routedCheck.control.focus();
      return;
    }
    resultSlot.replaceChildren();
    stageText.textContent = 'Iniciando…';
    bar.value = '0';
    try {
      ({ jobId } = await api.topo.start({
        networkId,
        scope: lines,
        methods: { icmp: mIcmp.control.checked, tcp: mTcp.control.checked, dns: mDns.control.checked },
        authorization: { by, note: authNote.control.value.trim() || null, confirmed: authConfirm.control.checked },
        confirmRouted: routedCheck.control.checked,
      }));
      setRunning(true);
      cancelBtn.focus();
    } catch (err) {
      status.replaceChildren(errorState(err, { title: 'No se pudo iniciar el relevamiento' }));
    }
  });
  cancelBtn.addEventListener('click', () => jobId && api.topo.cancel(jobId));

  /* Monitoreo (fase 13.3) */
  function repeatRun(run) {
    scopeField.control.value = run.scope.map((x) => x.text).join('\n');
    mIcmp.control.checked = run.methods.includes('icmp');
    mTcp.control.checked = run.methods.includes('tcp');
    mDns.control.checked = run.methods.includes('dns');
    authConfirm.control.checked = false;
    preview = null;
    previewSlot.replaceChildren();
    routedCheck.node.hidden = true;
    repeatOf = run.id;
    selectTab('relevamiento');
    status.replaceChildren(infoAlert('Repetir relevamiento', el('p', { text: `Se cargaron el alcance y los métodos del relevamiento del ${formatDateTime(run.startedAt)}. Indique quién autoriza esta vez, confirme e inicie. Al terminar, puede ver la comparación con aquel.` })));
    authBy.control.focus();
  }

  function monitorSummary(e) {
    if (e.status !== 'completed' || !e.runId) return '';
    const before = repeatOf;
    repeatOf = null;
    const m = e.monitor;
    const text = m?.error
      ? `No se pudo comparar con el relevamiento anterior: ${m.error.message ?? ''}`.trim()
      : m
        ? `${m.total} cambio(s) para revisar respecto del relevamiento completo anterior${m.created ? `, ${m.created} aviso(s) nuevo(s)` : ''}.`
        : 'Es el primer relevamiento completo de esta red: todavía no hay con qué compararlo.';
    const show = el('button', { type: 'button', id: 'topo-show-changes', class: 'btn', text: before ? 'Ver los cambios respecto del relevamiento repetido' : 'Ver los cambios' });
    show.addEventListener('click', async () => {
      selectTab('cambios');
      await monitorPanel.load(networkId);
      await monitorPanel.compare(before, before ? e.runId : null);
    });
    return el('section', { class: 'section', 'aria-labelledby': 'topo-monitor-result-title' }, el('h3', { id: 'topo-monitor-result-title', text: 'Cambios' }), el('p', { text }), m || before ? el('div', { class: 'form-actions' }, show) : null);
  }

  paintNetworks();
  if (jobId && state.running?.scheduleId) {
    liveOrigin.textContent = 'Relevamiento programado.';
    liveOrigin.hidden = false;
  }
  setRunning(Boolean(jobId));
  loadInventory();

  const tabSet = tabs(TABS, (key) => {
    activeTab = key;
    refreshMap();
  });
  const [discoveryPanel, changesTabPanel, mapTabPanel, segTabPanel, secTabPanel, planTabPanel, implTabPanel, reportTabPanel] = tabSet.panels;
  changesTabPanel.append(monitorPanel.node);
  selectTab = (key) => tabSet.activate(TABS.findIndex(([k]) => k === key), false);
  // Contador de avisos nuevos de la red elegida en la pestaña «Cambios».
  const changesTab = tabSet.buttons[TABS.findIndex(([k]) => k === 'cambios')];
  refreshBadge = async () => {
    try {
      const summary = await api.topo.getMonitorSummary();
      if (signal.aborted) return;
      const n = summary.byNetwork.find((x) => x.networkId === networkId)?.count ?? 0;
      changesTab.textContent = n ? `Cambios (${n})` : 'Cambios';
      changesTab.setAttribute('aria-label', n ? `Cambios: ${n} aviso(s) sin revisar` : 'Cambios');
    } catch {
      changesTab.textContent = 'Cambios';
    }
  };
  refreshBadge();
  implTabPanel.append(implementationPanel.node);
  reportTabPanel.append(reportPanel.node);
  secTabPanel.append(securityPanel.node);
  planTabPanel.append(plannerPanel.node);
  mapTabPanel.append(mapPanel.node);
  segTabPanel.append(segmentsPanel.node);
  discoveryPanel.append(
    el('section', { class: 'panel', 'aria-labelledby': 'topo-scope-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-scope-title', text: 'Alcance y métodos' }), el('p', { text: 'Subredes de este equipo:' })), suggestBox, scopeField.node, el('div', { class: 'form-actions' }, previewBtn), previewSlot, routedCheck.node, methods),
    el('section', { class: 'panel', 'aria-labelledby': 'topo-auth-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-auth-title', text: 'Autorización' }), el('p', { text: 'Relevar una red sin autorización puede ser ilegal y disparar alertas de seguridad. La autorización queda registrada.' })), el('div', { class: 'form-row' }, authBy.node, authNote.node), authConfirm.node),
    el('div', { class: 'form-actions' }, startBtn, cancelBtn),
    status,
    liveSection,
    resultSlot,
    snmpPanel.node,
    apiPanel.node,
    inventorySlot,
    readingSlot,
    deviceForm,
    el('section', { class: 'panel', 'aria-labelledby': 'topo-limits-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-limits-title', text: 'Limitaciones del relevamiento' })), el('ul', { class: 'scope-list' }, LIMITATIONS.map((t) => el('li', { text: t })))),
  );

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Topología y segmentación' }), el('p', { text: 'Relevamiento de redes autorizadas, inventario, mapa lógico, segmentación, análisis de seguridad, planificación, plan de implementación e informe para el cliente, con el origen y la certeza de cada dato. No se modifica ningún equipo.' })),
    el('section', { class: 'panel', 'aria-labelledby': 'topo-net-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-net-title', text: 'Red' })), el('div', { class: 'form-actions' }, el('label', { for: 'topo-network', class: 'visually-hidden', text: 'Red registrada' }), networkSelect, newBtn, deleteBtn), networkInfo, newForm, networkMsg),
    tabSet.list,
    ...tabSet.panels,
  );
}
