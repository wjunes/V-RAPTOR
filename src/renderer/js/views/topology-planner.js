/**
 * Pestaña "Planificador" (fase 12, bloque 6, §3.5).
 *
 * Edita una copia de trabajo del documento de la propuesta (segmentos, equipos asignados y reglas
 * de comunicación). Cada cambio se valida en el proceso principal; "Guardar" crea una versión
 * nueva e inmutable. La matriz es de denegación por defecto: solo se permite lo que una regla
 * permite, y cada regla lleva una justificación escrita. Las sugerencias (direccionamiento y
 * asignación de equipos) se muestran primero y se aplican solo si el usuario las confirma.
 * Debajo de la matriz, la simulación y la aceptación (bloque 8, topology-simulation.js).
 * Nada de esto modifica la red.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime } from '../lib/format.js';
import { CERTAINTY, CRITICALITY, DEVICE_TYPE, TRUST_LEVEL, labelOf, toneOf } from '../lib/labels.js';
import { check, field, selectField, setError } from './topology-forms.js';
import { createSimulationPanel } from './topology-simulation.js';

const CIDR_RE = /^[0-9A-Fa-f.:]+\/\d{1,3}$/;
const IP_RE = /^[0-9A-Fa-f.:]+$/;
const nextKey = (prefix, used) => {
  for (let i = 1; ; i++) if (!used.includes(`${prefix}-${i}`)) return `${prefix}-${i}`;
};

const proposalOptionText = (p) => `${p.name}${p.acceptedVersion ? ` (aceptada: v${p.acceptedVersion})` : ''}${p.archivedAt ? ' (archivada)' : ''}`;

function messageList(items, tone) {
  return el('ul', { class: 'scope-list' }, items.map((m) => el('li', {}, toneBadge(tone === 'danger' ? 'Error' : tone === 'warn' ? 'Aviso' : 'Info', tone), ' ', m.message)));
}

/**
 * @param {{ signal: AbortSignal, onDirtyChange?: (dirty: boolean) => void }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createPlannerPanel({ signal, onDirtyChange = () => {} }) {
  let networkId = null;
  let proposals = [];
  let data = null; // getProposal: { proposal, versions, version, context }
  let doc = null; // copia de trabajo
  let dirty = false;
  let validation = null;
  let validateTimer = null;
  let validateSeq = 0;
  let editingSeg = null; // clave del segmento en edición, o 'new'
  let suggestion = null; // { kind, document, changes }

  const setDirty = (on) => {
    dirty = on;
    onDirtyChange(on);
  };

  /* ---------- Propuestas y versiones ---------- */
  const proposalSelect = el('select', { id: 'topo-plan-select', class: 'input topo-network-select' });
  const versionSelect = el('select', { id: 'topo-plan-version', class: 'input input-inline' });
  const newBtn = el('button', { type: 'button', class: 'btn', text: 'Nueva propuesta' });
  const archiveBtn = el('button', { type: 'button', class: 'btn' });
  const pName = field('topo-plan-name', 'Nombre', { maxLength: 80, required: true, placeholder: 'p. ej. Separar invitados' });
  const pDesc = field('topo-plan-desc', 'Descripción (opcional)', { maxLength: 500 });
  const startOptions = [
    ['template', 'Plantilla recomendada: invitados separados del tráfico crítico (Administración, Servidores críticos, Usuarios, Invitados y reglas mínimas)'],
    ['current', 'Copia de la segmentación actual (subredes, VLAN y equipos de la pestaña Segmentación)'],
    ['empty', 'Vacía'],
  ];
  const startGroup = el(
    'fieldset',
    { class: 'choice-group' },
    el('legend', { text: 'Punto de partida' }),
    startOptions.map(([value, text], i) => el('label', { class: 'choice', for: `topo-plan-start-${value}` }, el('input', { id: `topo-plan-start-${value}`, type: 'radio', name: 'topo-plan-start', value, checked: i === 0 }), text)),
  );
  const createBtn = el('button', { type: 'button', class: 'btn btn-primary', text: 'Crear propuesta' });
  const cancelNewBtn = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const newForm = el('div', { class: 'stack', id: 'topo-plan-new', hidden: true }, el('div', { class: 'form-row' }, pName.node, pDesc.node), startGroup, el('div', { class: 'form-actions' }, createBtn, cancelNewBtn));
  const proposalMsg = el('div', { role: 'alert' });
  const versionInfo = el('p', { class: 'field-hint' });
  const dirtyHint = el('p', { class: 'field-hint', hidden: true, text: 'Hay cambios sin guardar. Guárdelos o descártelos para cambiar de propuesta, de versión o de red.' });

  const header = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-plan-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-plan-title', text: 'Propuestas de segmentación' }), el('p', { text: 'Una propuesta no modifica la red. Cada vez que guarda se crea una versión nueva; las anteriores no cambian.' })),
    el('div', { class: 'form-actions form-actions-wrap' }, el('label', { for: 'topo-plan-select', class: 'visually-hidden', text: 'Propuesta' }), proposalSelect, el('label', { for: 'topo-plan-version', text: 'Versión' }), versionSelect, newBtn, archiveBtn),
    versionInfo,
    dirtyHint,
    newForm,
    proposalMsg,
  );

  /* ---------- Editor ---------- */
  const validationSlot = el('section', { class: 'panel', id: 'topo-plan-validation', 'aria-labelledby': 'topo-plan-val-title', role: 'status' });
  const segmentsSlot = el('section', { class: 'panel', 'aria-labelledby': 'topo-plan-seg-title' });
  const devicesSlot = el('section', { class: 'panel', 'aria-labelledby': 'topo-plan-dev-title' });
  const matrixSlot = el('section', { class: 'panel', 'aria-labelledby': 'topo-plan-matrix-title' });
  const notesField = field('topo-plan-notes', 'Notas de la propuesta', { multiline: true, rows: 3, maxLength: 2000 });
  const saveNote = field('topo-plan-save-note', 'Nota de la versión (opcional)', { maxLength: 500, placeholder: 'Qué cambió' });
  const saveBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-plan-save', text: 'Guardar versión nueva' });
  const discardBtn = el('button', { type: 'button', class: 'btn', text: 'Descartar cambios' });
  const saveMsg = el('div', { role: 'alert' });
  const saveSection = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-plan-save-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-plan-save-title', text: 'Notas y guardado' })),
    notesField.node,
    saveNote.node,
    el('div', { class: 'form-actions' }, saveBtn, discardBtn),
    saveMsg,
  );
  const sim = createSimulationPanel({
    signal,
    getState: () => ({ proposal: data.proposal, version: data.version.version, document: doc, dirty, readOnly: readOnly() }),
    onAccepted: async () => {
      const fresh = await api.topo.getProposal(data.proposal.id, data.version.version);
      if (signal.aborted) return;
      data.proposal = fresh.proposal;
      data.versions = fresh.versions;
      const opt = [...proposalSelect.options].find((o) => o.value === String(fresh.proposal.id));
      if (opt) opt.textContent = proposalOptionText(fresh.proposal);
      paintVersionInfo();
      sim.refresh();
    },
  });
  const editor = el('div', { class: 'stack', hidden: true }, validationSlot, segmentsSlot, devicesSlot, matrixSlot, sim.node, saveSection);
  const profilesSection = el('details', { class: 'panel', id: 'topo-plan-profiles' }, el('summary', { text: 'Perfiles de segmento' }));

  const node = el('div', { class: 'stack' }, header, editor, profilesSection);

  const ctx = () => data.context;
  const readOnly = () => Boolean(data?.proposal.archivedAt);
  const profileName = (key) => ctx().profiles.find((p) => p.key === key)?.name ?? (key ? key : 'Sin perfil');
  const segName = (s) => s.name || s.key;
  const endpointName = (e) => ctx().endpoints[e] ?? segName(doc.segments.find((s) => s.key === e) ?? { key: e });
  const serviceLabel = (k) => ctx().services[k]?.label ?? k;

  /* ---------- Validación (en el proceso principal) ---------- */
  function scheduleValidate() {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(async () => {
      const seq = ++validateSeq;
      try {
        const v = await api.topo.validateProposal(networkId, doc);
        if (seq !== validateSeq || signal.aborted) return;
        validation = v;
      } catch (err) {
        if (seq !== validateSeq) return;
        validation = { ok: false, errors: [{ code: 'schema', message: err.message }], warnings: [], infos: [], summary: null };
      }
      paintValidation();
    }, 250);
  }
  const changed = () => {
    setDirty(true);
    paintAll();
    scheduleValidate();
  };

  function paintValidation() {
    const v = validation;
    if (!v) return validationSlot.replaceChildren(el('h2', { id: 'topo-plan-val-title', text: 'Validación' }), el('p', { class: 'field-hint', text: 'Validando…' }));
    validationSlot.replaceChildren(
      el('div', { class: 'section-header' }, el('h2', { id: 'topo-plan-val-title', text: 'Validación del plan completo' }), v.ok ? toneBadge('Sin errores', 'ok') : toneBadge(`${v.errors.length} error(es)`, 'danger'), v.warnings.length ? toneBadge(`${v.warnings.length} aviso(s)`, 'warn') : null),
      el('p', { class: 'field-hint', text: v.ok ? 'El plan es coherente. Revise los avisos: no impiden guardar ni aceptar, pero conviene entenderlos.' : 'Puede guardar una versión con errores para no perder el trabajo, pero no se podrá aceptar hasta corregirlos.' }),
      v.errors.length ? messageList(v.errors, 'danger') : null,
      v.warnings.length ? messageList(v.warnings, 'warn') : null,
      v.infos.length ? messageList(v.infos, 'neutral') : null,
      v.summary ? el('p', { class: 'field-hint', text: `${v.summary.segments} segmento(s) · ${v.summary.rules} regla(s) · ${v.summary.assignedDevices} equipo(s) asignados, ${v.summary.unassignedDevices} sin asignar · ${v.summary.addresses} direcciones IPv4 asignables` }) : null,
    );
  }

  /* ---------- Segmentos ---------- */
  const sf = {
    name: field('topo-plan-s-name', 'Nombre', { maxLength: 60, required: true }),
    profile: selectField('topo-plan-s-profile', 'Perfil', []),
    vlan: field('topo-plan-s-vlan', 'VLAN', { maxLength: 4, inputMode: 'numeric', placeholder: '1 a 4094' }),
    ipv4: field('topo-plan-s-ipv4', 'Subred IPv4', { maxLength: 50, placeholder: 'p. ej. 10.20.10.0/24' }),
    gateway: field('topo-plan-s-gw', 'Gateway', { maxLength: 45, placeholder: 'p. ej. 10.20.10.1' }),
    ipv6: field('topo-plan-s-ipv6', 'Prefijo IPv6 (opcional, /64)', { maxLength: 50, placeholder: 'p. ej. fd00:20:10::/64' }),
    desc: field('topo-plan-s-desc', 'Descripción y política', { multiline: true, rows: 2, maxLength: 500 }),
    iso: check('topo-plan-s-iso', 'Aislamiento entre clientes (los equipos del segmento no se comunican entre sí)', false),
    log: check('topo-plan-s-log', 'Registro de accesos', false),
  };
  const segOk = el('button', { type: 'button', class: 'btn btn-primary', text: 'Aplicar al plan' });
  const segCancel = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const segTitle = el('h3', { id: 'topo-plan-s-title' });
  const segForm = el(
    'div',
    { class: 'stack', id: 'topo-plan-seg-form', hidden: true },
    segTitle,
    el('div', { class: 'form-row' }, sf.name.node, sf.profile.node, sf.vlan.node),
    el('div', { class: 'form-row' }, sf.ipv4.node, sf.gateway.node, sf.ipv6.node),
    sf.desc.node,
    sf.iso.node,
    sf.log.node,
    el('p', { class: 'field-hint', text: 'Los cambios quedan en la copia de trabajo; se guardan con "Guardar versión nueva".' }),
    el('div', { class: 'form-actions' }, segOk, segCancel),
  );
  sf.profile.control.addEventListener('change', () => {
    // Al elegir un perfil en un segmento nuevo, se proponen sus opciones (el usuario puede cambiarlas).
    if (editingSeg !== 'new') return;
    const p = ctx().profiles.find((x) => x.key === sf.profile.control.value);
    if (!p) return;
    if (!sf.name.control.value.trim()) sf.name.control.value = p.name;
    if (!sf.desc.control.value.trim()) sf.desc.control.value = p.description ?? '';
    sf.iso.control.checked = p.defaults.clientIsolation;
    sf.log.control.checked = p.defaults.logAccess;
  });

  function openSegForm(key) {
    editingSeg = key;
    const s = key === 'new' ? null : doc.segments.find((x) => x.key === key);
    sf.profile.control.replaceChildren(el('option', { value: '', text: 'Sin perfil' }), ...ctx().profiles.map((p) => el('option', { value: p.key, text: p.name })));
    sf.name.control.value = s?.name ?? '';
    sf.profile.control.value = s?.profileKey ?? '';
    sf.vlan.control.value = s?.vlanId ? String(s.vlanId) : '';
    sf.ipv4.control.value = s?.ipv4 ?? '';
    sf.gateway.control.value = s?.gateway ?? '';
    sf.ipv6.control.value = s?.ipv6 ?? '';
    sf.desc.control.value = s?.description ?? '';
    sf.iso.control.checked = s?.clientIsolation ?? false;
    sf.log.control.checked = s?.logAccess ?? false;
    for (const f of [sf.name, sf.vlan, sf.ipv4, sf.gateway, sf.ipv6]) setError(f, null);
    segTitle.textContent = s ? `Editar ${segName(s)}` : 'Agregar segmento';
    segForm.hidden = false;
    sf.name.control.focus();
  }
  segCancel.addEventListener('click', () => {
    editingSeg = null;
    segForm.hidden = true;
  });
  segOk.addEventListener('click', () => {
    const v = (f) => f.control.value.trim();
    const vlan = v(sf.vlan) ? Number(v(sf.vlan)) : null;
    setError(sf.name, v(sf.name) ? null : 'Indique el nombre.');
    setError(sf.vlan, v(sf.vlan) && !(Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094) ? 'La VLAN es un número entre 1 y 4094.' : null);
    setError(sf.ipv4, v(sf.ipv4) && !CIDR_RE.test(v(sf.ipv4)) ? 'Use notación CIDR, por ejemplo 10.20.10.0/24.' : null);
    setError(sf.gateway, v(sf.gateway) && !IP_RE.test(v(sf.gateway)) ? 'Indique una dirección IP.' : null);
    setError(sf.ipv6, v(sf.ipv6) && !CIDR_RE.test(v(sf.ipv6)) ? 'Use notación CIDR, por ejemplo fd00:20:10::/64.' : null);
    if ([sf.name, sf.vlan, sf.ipv4, sf.gateway, sf.ipv6].some((f) => f.control.getAttribute('aria-invalid') === 'true')) return;
    const values = { name: v(sf.name), profileKey: sf.profile.control.value || null, vlanId: vlan, ipv4: v(sf.ipv4) || null, gateway: v(sf.gateway) || null, ipv6: v(sf.ipv6) || null, description: v(sf.desc) || null, clientIsolation: sf.iso.control.checked, logAccess: sf.log.control.checked };
    if (editingSeg === 'new') doc.segments.push({ key: nextKey('seg', doc.segments.map((s) => s.key)), deviceIds: [], ...values });
    else Object.assign(doc.segments.find((s) => s.key === editingSeg), values);
    editingSeg = null;
    segForm.hidden = true;
    changed();
  });

  const baseField = field('topo-plan-base', 'Bloque base para sugerir', { maxLength: 50, value: '10.20.0.0/16', hint: 'Bloque privado donde ubicar las subredes que faltan. Se evitan las subredes actuales y las ya asignadas.' });
  const suggestSlot = el('div', { 'aria-live': 'polite' });

  function removeSegment(key) {
    doc.segments = doc.segments.filter((s) => s.key !== key);
    const dropped = doc.rules.filter((r) => r.from === key || r.to === key).length;
    doc.rules = doc.rules.filter((r) => r.from !== key && r.to !== key);
    changed();
    if (dropped) saveMsg.replaceChildren(infoAlert('Segmento quitado', el('p', { text: `También se quitaron ${dropped} regla(s) que lo usaban.` })));
  }

  function paintSegments() {
    const ro = readOnly();
    const addBtn = el('button', { type: 'button', class: 'btn', text: 'Agregar segmento', disabled: ro, onClick: () => openSegForm('new') });
    const suggestBtn = el('button', { type: 'button', class: 'btn', text: 'Sugerir direccionamiento', disabled: ro });
    suggestBtn.addEventListener('click', async () => {
      setError(baseField, null);
      try {
        const r = await api.topo.suggestAddressing(networkId, doc, baseField.control.value.trim());
        showSuggestion({ kind: 'addressing', ...r });
      } catch (err) {
        setError(baseField, err.message);
      }
    });
    const rows = doc.segments.map((s) => {
      const actions = ro
        ? null
        : el('div', { class: 'cell-actions' }, el('button', { type: 'button', class: 'btn', text: 'Editar', 'aria-label': `Editar ${segName(s)}`, onClick: () => openSegForm(s.key) }), ' ', el('button', { type: 'button', class: 'btn', text: 'Quitar', 'aria-label': `Quitar ${segName(s)}`, onClick: () => removeSegment(s.key) }));
      return el(
        'tr',
        { dataset: { segKey: s.key } },
        el('th', { scope: 'row', class: 'wrap' }, el('strong', { text: segName(s) }), profileName(s.profileKey) !== segName(s) ? el('div', { class: 'field-hint', text: `Perfil: ${profileName(s.profileKey)}` }) : null, actions),
        el('td', { text: s.vlanId ? String(s.vlanId) : '—' }),
        el('td', { class: 'mono', text: s.ipv4 ?? '—' }),
        el('td', { class: 'mono', text: s.gateway ?? '—' }),
        el('td', { class: 'mono wrap', text: s.ipv6 ?? '—' }),
        el('td', { text: String(s.deviceIds.length) }),
        el('td', { class: 'wrap', text: [s.clientIsolation ? 'Aislamiento entre clientes' : null, s.logAccess ? 'Registro de accesos' : null].filter(Boolean).join(' · ') || '—' }),
      );
    });
    segmentsSlot.replaceChildren(
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-plan-seg-title', text: 'Segmentos propuestos' }), el('p', { text: 'Nombre, perfil, VLAN y direccionamiento de cada segmento. Las direcciones se asignan solo cuando usted las indica o confirma una sugerencia.' })),
      doc.segments.length
        ? el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table', id: 'topo-plan-segments' },
              el('caption', { class: 'visually-hidden', text: 'Segmentos propuestos' }),
              el('thead', {}, el('tr', {}, ['Segmento', 'VLAN', 'IPv4', 'Gateway', 'IPv6', 'Equipos', 'Opciones'].map((h) => el('th', { scope: 'col', text: h })))),
              el('tbody', {}, rows),
            ),
          )
        : el('p', { text: 'Sin segmentos todavía.' }),
      ro ? null : el('div', { class: 'form-actions form-actions-wrap' }, addBtn),
      segForm,
      ro ? null : el('div', { class: 'form-row' }, baseField.node, el('div', { class: 'field' }, el('span', { class: 'field-hint', text: ' ' }), suggestBtn)),
      suggestSlot,
    );
  }

  /* ---------- Sugerencias (se confirman) ---------- */
  function showSuggestion(s) {
    suggestion = s;
    const apply = el('button', { type: 'button', class: 'btn btn-primary', text: 'Aplicar sugerencia' });
    const discard = el('button', { type: 'button', class: 'btn', text: 'Descartar' });
    apply.addEventListener('click', () => {
      doc = structuredClone(suggestion.document);
      suggestion = null;
      suggestSlot.replaceChildren();
      assignSuggestSlot.replaceChildren();
      changed();
    });
    discard.addEventListener('click', () => {
      suggestion = null;
      suggestSlot.replaceChildren();
      assignSuggestSlot.replaceChildren();
    });
    const items =
      s.kind === 'addressing'
        ? s.changes.map((c) => `${c.name || c.key}: ${c.ipv4}, gateway ${c.gateway}${c.vlanId ? `, VLAN ${c.vlanId}` : ''}`)
        : s.changes.map((c) => `${c.ip ?? `equipo ${c.deviceId}`} (${labelOf(DEVICE_TYPE, c.type)}${c.typeOrigin === 'user' ? ', según usted' : `, ${labelOf(CERTAINTY, c.certainty).toLowerCase()}`}) → ${c.name || c.key}`);
    const box = s.changes.length
      ? infoAlert(
          s.kind === 'addressing' ? 'Direccionamiento sugerido' : 'Asignación sugerida',
          el('p', { text: `Revise la sugerencia: ${s.validation.ok ? 'con ella el plan no tiene errores.' : `con ella el plan tiene ${s.validation.errors.length} error(es).`} No se aplica hasta que la confirme.` }),
          el('ul', { class: 'scope-list', id: 'topo-plan-suggestion' }, items.map((t) => el('li', { text: t }))),
          el('div', { class: 'alert-actions' }, apply, discard),
        )
      : infoAlert('Sin sugerencias', el('p', { text: s.kind === 'addressing' ? 'Todos los segmentos ya tienen subred.' : 'No hay equipos sin asignar cuyo tipo coincida con el perfil de algún segmento.' }));
    (s.kind === 'addressing' ? suggestSlot : assignSuggestSlot).replaceChildren(box);
    apply.focus();
  }

  /* ---------- Equipos ---------- */
  const assignSuggestSlot = el('div', { 'aria-live': 'polite' });
  function paintDevices() {
    const devices = ctx().devices;
    const ro = readOnly();
    const segOf = new Map(doc.segments.flatMap((s) => s.deviceIds.map((id) => [id, s.key])));
    const suggestBtn = el('button', { type: 'button', class: 'btn', text: 'Sugerir asignación', disabled: ro || !doc.segments.length });
    suggestBtn.addEventListener('click', async () => {
      try {
        showSuggestion({ kind: 'assignment', ...(await api.topo.suggestAssignment(networkId, doc)) });
      } catch (err) {
        assignSuggestSlot.replaceChildren(errorState(err, { title: 'No se pudo sugerir la asignación' }));
      }
    });
    const rows = devices.map((d) => {
      const sel = el('select', { class: 'input input-inline', 'aria-label': `Segmento propuesto para ${d.ip ?? d.mac}`, disabled: ro }, el('option', { value: '', text: 'Sin asignar' }), doc.segments.map((s) => el('option', { value: s.key, text: segName(s), selected: segOf.get(d.id) === s.key })));
      sel.addEventListener('change', () => {
        for (const s of doc.segments) s.deviceIds = s.deviceIds.filter((id) => id !== d.id);
        if (sel.value) doc.segments.find((s) => s.key === sel.value).deviceIds.push(d.id);
        changed();
      });
      return el(
        'tr',
        { dataset: { deviceId: String(d.id) } },
        el('th', { scope: 'row', class: 'wrap' }, el('span', { class: 'mono', text: d.ip ?? d.mac ?? String(d.id) }), d.name ? el('div', { class: 'field-hint', text: d.name }) : null),
        el('td', {}, labelOf(DEVICE_TYPE, d.type), ' ', d.typeOrigin === 'user' ? toneBadge('Usuario', 'neutral') : toneBadge(labelOf(CERTAINTY, d.certainty), toneOf(CERTAINTY, d.certainty))),
        el('td', {}, d.criticality ? toneBadge(labelOf(CRITICALITY, d.criticality), toneOf(CRITICALITY, d.criticality)) : '—'),
        el('td', {}, sel),
      );
    });
    devicesSlot.replaceChildren(
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-plan-dev-title', text: 'Equipos asignados' }), el('p', { text: 'A qué segmento propuesto iría cada equipo del inventario. La sugerencia usa el tipo de cada equipo y los tipos de cada perfil.' })),
      devices.length
        ? el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table', id: 'topo-plan-devices' },
              el('caption', { class: 'visually-hidden', text: 'Asignación de equipos a segmentos propuestos' }),
              el('thead', {}, el('tr', {}, ['Equipo', 'Tipo', 'Criticidad', 'Segmento propuesto'].map((h) => el('th', { scope: 'col', text: h })))),
              el('tbody', {}, rows),
            ),
          )
        : el('p', { text: 'El inventario de esta red está vacío.' }),
      ro ? null : el('div', { class: 'form-actions' }, suggestBtn),
      assignSuggestSlot,
    );
  }

  /* ---------- Matriz y reglas ---------- */
  const rFrom = selectField('topo-plan-r-from', 'Desde', []);
  const rTo = selectField('topo-plan-r-to', 'Hacia', []);
  const rServices = el('fieldset', { class: 'choice-group', id: 'topo-plan-r-services' }, el('legend', { text: 'Servicios permitidos' }));
  const rJust = field('topo-plan-r-just', 'Justificación (obligatoria)', { multiline: true, rows: 2, maxLength: 500, hint: 'Por qué hace falta este permiso. Todo lo que no tiene una regla queda denegado.' });
  const rAdd = el('button', { type: 'button', class: 'btn btn-primary', text: 'Agregar regla' });
  const rMsg = el('div', { role: 'alert' });
  rAdd.addEventListener('click', () => {
    rMsg.replaceChildren();
    const services = [...rServices.querySelectorAll('input:checked')].map((i) => i.value);
    const problems = [];
    if (!services.length) problems.push('Marque al menos un servicio.');
    if (rFrom.control.value === rTo.control.value) problems.push('Origen y destino son el mismo: use la opción de aislamiento del segmento.');
    setError(rJust, rJust.control.value.trim().length < 10 ? 'Escriba la justificación (al menos 10 caracteres).' : null);
    if (rJust.control.getAttribute('aria-invalid') === 'true') problems.push('Falta la justificación.');
    if (problems.length) return rMsg.replaceChildren(errorState({ message: problems.join(' ') }, { title: 'La regla no está completa' }));
    doc.rules.push({ key: nextKey('rule', doc.rules.map((r) => r.key)), from: rFrom.control.value, to: rTo.control.value, services, justification: rJust.control.value.trim() });
    rJust.control.value = '';
    for (const i of rServices.querySelectorAll('input')) i.checked = false;
    changed();
  });

  function paintMatrix() {
    const ro = readOnly();
    const froms = [...doc.segments.map((s) => s.key), 'internet'];
    const tos = [...doc.segments.map((s) => s.key), 'internet', 'gateway'];
    const cells = new Map();
    for (const r of doc.rules) {
      const id = `${r.from}>${r.to}`;
      const set = cells.get(id) ?? new Set();
      for (const s of r.services) set.add(s);
      cells.set(id, set);
    }
    const cellText = (f, t) => {
      if (f === t) {
      const seg = doc.segments.find((s) => s.key === f);
      return !seg ? '—' : seg.clientIsolation ? 'Aislados' : 'Mismo segmento';
    }
      const set = cells.get(`${f}>${t}`);
      if (!set) return null;
      return set.has('any') ? serviceLabel('any') : [...set].map(serviceLabel).join(', ');
    };
    const grid = el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table topo-matrix', id: 'topo-plan-matrix' },
        el('caption', { class: 'visually-hidden', text: 'Matriz de comunicación: filas = origen, columnas = destino. Lo que no figura está denegado.' }),
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Desde \\ Hacia' }), tos.map((t) => el('th', { scope: 'col', class: 'wrap', text: endpointName(t) })))),
        el(
          'tbody',
          {},
          froms.map((f) =>
            el(
              'tr',
              {},
              el('th', { scope: 'row', class: 'wrap', text: endpointName(f) }),
              tos.map((t) => {
                const text = cellText(f, t);
                const allowed = text && f !== t;
                return el('td', { class: `wrap ${allowed ? 'matrix-allow' : 'matrix-deny'}` }, allowed ? text : f === t ? el('span', { class: 'field-hint', text }) : el('span', { class: 'field-hint', text: 'Denegado' }));
              }),
            ),
          ),
        ),
      ),
    );
    const ruleItems = doc.rules.map((r) =>
      el(
        'li',
        { class: 'finding', dataset: { level: 'info', ruleKey: r.key } },
        el('div', { class: 'finding-head' }, el('strong', { text: `${endpointName(r.from)} → ${endpointName(r.to)}` }), el('span', { text: r.services.map(serviceLabel).join(', ') })),
        el('p', { text: r.justification || '(sin justificación)' }),
        ro ? null : el('div', { class: 'cell-actions' }, el('button', { type: 'button', class: 'btn', text: 'Quitar regla', onClick: () => ((doc.rules = doc.rules.filter((x) => x.key !== r.key)), changed()) })),
      ),
    );
    const opts = (list) => list.map((k) => el('option', { value: k, text: endpointName(k) }));
    const keepFrom = rFrom.control.value;
    const keepTo = rTo.control.value;
    rFrom.control.replaceChildren(...opts(froms));
    rTo.control.replaceChildren(...opts(tos));
    if (froms.includes(keepFrom)) rFrom.control.value = keepFrom;
    if (tos.includes(keepTo)) rTo.control.value = keepTo;
    if (!rServices.querySelector('input')) {
      rServices.append(
        ...Object.entries(ctx().services).map(([k, s]) => el('label', { class: 'choice', for: `topo-plan-svc-${k}` }, el('input', { id: `topo-plan-svc-${k}`, type: 'checkbox', value: k }), /\d/.test(s.ports) ? `${s.label} (${s.ports})` : s.label)),
      );
    }
    matrixSlot.replaceChildren(
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-plan-matrix-title', text: 'Matriz de comunicación' }), el('p', { text: 'Denegación por defecto: entre dos segmentos solo pasa lo que permite una regla. "Gateway" son los servicios del router del propio segmento, como DHCP y DNS.' })),
      grid,
      el('h3', { text: `Reglas (${doc.rules.length})` }),
      doc.rules.length ? el('ul', { class: 'finding-list', id: 'topo-plan-rules' }, ruleItems) : el('p', { text: 'Sin reglas: todo el tráfico entre segmentos queda denegado.' }),
      ro || !doc.segments.length ? null : el('div', { class: 'stack' }, el('h3', { text: 'Agregar regla' }), el('div', { class: 'form-row' }, rFrom.node, rTo.node), rServices, rJust.node, el('div', { class: 'form-actions' }, rAdd), rMsg),
    );
  }

  function paintAll() {
    paintSegments();
    paintDevices();
    paintMatrix();
    notesField.control.disabled = readOnly();
    saveBtn.disabled = readOnly() || !dirty;
    discardBtn.disabled = !dirty;
    saveBtn.textContent = `Guardar como versión ${data.proposal.lastVersion + 1}`;
    proposalSelect.disabled = dirty;
    versionSelect.disabled = dirty;
    newBtn.disabled = dirty;
    archiveBtn.disabled = dirty;
    dirtyHint.hidden = !dirty;
  }
  notesField.control.addEventListener('input', () => {
    doc.notes = notesField.control.value.trim() || null;
    setDirty(true);
    saveBtn.disabled = readOnly();
    discardBtn.disabled = false;
    proposalSelect.disabled = versionSelect.disabled = newBtn.disabled = archiveBtn.disabled = true;
    dirtyHint.hidden = false;
    sim.markStale();
  });

  /* ---------- Guardar ---------- */
  saveBtn.addEventListener('click', async () => {
    saveMsg.replaceChildren();
    try {
      const r = await api.topo.saveProposalVersion(data.proposal.id, doc, saveNote.control.value.trim() || null);
      saveNote.control.value = '';
      setDirty(false);
      await openProposal(data.proposal.id, null);
      saveMsg.replaceChildren(infoAlert(`Versión ${r.version} guardada`, el('p', { text: r.validation.ok ? 'El plan no tiene errores.' : `El plan tiene ${r.validation.errors.length} error(es): se guardó para no perder el trabajo.` })));
    } catch (err) {
      saveMsg.replaceChildren(errorState(err, { title: 'No se pudo guardar la versión' }));
    }
  });
  discardBtn.addEventListener('click', async () => {
    setDirty(false);
    saveMsg.replaceChildren();
    await openProposal(data.proposal.id, data.version.version);
  });

  /* ---------- Carga ---------- */
  async function openProposal(id, version) {
    data = await api.topo.getProposal(id, version);
    if (signal.aborted) return;
    doc = structuredClone(data.version.document);
    validation = data.validationNow;
    editingSeg = null;
    suggestion = null;
    segForm.hidden = true;
    suggestSlot.replaceChildren();
    assignSuggestSlot.replaceChildren();
    notesField.control.value = doc.notes ?? '';
    versionSelect.replaceChildren(...data.versions.map((v) => el('option', { value: String(v.version), selected: v.version === data.version.version, text: `v${v.version} · ${formatDateTime(v.createdAt)} · ${v.ok ? 'sin errores' : `${v.errorCount} error(es)`}` })));
    const p = data.proposal;
    paintVersionInfo();
    archiveBtn.textContent = p.archivedAt ? 'Desarchivar' : 'Archivar';
    editor.hidden = false;
    paintAll();
    paintValidation();
    sim.reset();
  }

  function paintVersionInfo() {
    const p = data.proposal;
    const n = data.version.version;
    versionInfo.textContent = `Versión ${n} de ${p.lastVersion}${data.version.note ? ` · ${data.version.note}` : ''}${p.archivedAt ? ' · Archivada: solo lectura' : ''}${n !== p.lastVersion ? ' · Al guardar, se crea una versión nueva a partir de esta.' : ''}${p.acceptedVersion ? ` · Versión aceptada: ${p.acceptedVersion}${p.acceptedVersion === n ? ' (esta)' : ''}` : ''}`;
  }

  async function reloadList(selectId = null) {
    proposals = await api.topo.listProposals(networkId);
    if (signal.aborted) return;
    proposalSelect.replaceChildren(...(proposals.length ? proposals.map((p) => el('option', { value: String(p.id), text: proposalOptionText(p) })) : [el('option', { value: '', text: '— Sin propuestas —' })]));
    const id = selectId ?? proposals[0]?.id ?? null;
    if (id) {
      proposalSelect.value = String(id);
      await openProposal(id, null);
    } else {
      data = null;
      editor.hidden = true;
      versionSelect.replaceChildren();
      versionInfo.textContent = 'Cree una propuesta para diseñar la segmentación de esta red.';
    }
    proposalSelect.disabled = versionSelect.disabled = !proposals.length;
    archiveBtn.hidden = !proposals.length;
    if (!proposals.length) archiveBtn.textContent = 'Archivar';
  }

  proposalSelect.addEventListener('change', () => openProposal(Number(proposalSelect.value), null).catch((err) => proposalMsg.replaceChildren(errorState(err, { title: 'No se pudo abrir la propuesta' }))));
  versionSelect.addEventListener('change', () => openProposal(data.proposal.id, Number(versionSelect.value)).catch((err) => proposalMsg.replaceChildren(errorState(err, { title: 'No se pudo abrir la versión' }))));
  newBtn.addEventListener('click', () => {
    newForm.hidden = false;
    pName.control.focus();
  });
  cancelNewBtn.addEventListener('click', () => {
    newForm.hidden = true;
    newBtn.focus();
  });
  createBtn.addEventListener('click', async () => {
    const name = pName.control.value.trim();
    setError(pName, name ? null : 'Indique el nombre.');
    if (!name) return;
    const start = newForm.querySelector('input[name="topo-plan-start"]:checked')?.value ?? 'template';
    try {
      const r = await api.topo.createProposal({ networkId, name, description: pDesc.control.value.trim() || null, start });
      pName.control.value = '';
      pDesc.control.value = '';
      newForm.hidden = true;
      proposalMsg.replaceChildren();
      await reloadList(r.proposal.id);
    } catch (err) {
      proposalMsg.replaceChildren(errorState(err, { title: 'No se pudo crear la propuesta' }));
    }
  });
  archiveBtn.addEventListener('click', async () => {
    if (!data) return;
    try {
      await api.topo.updateProposal({ proposalId: data.proposal.id, archived: !data.proposal.archivedAt });
      await reloadList(data.proposal.id);
    } catch (err) {
      proposalMsg.replaceChildren(errorState(err, { title: 'No se pudo archivar la propuesta' }));
    }
  });

  /* ---------- Perfiles ---------- */
  async function paintProfiles() {
    let list;
    try {
      list = await api.topo.listProfiles();
    } catch (err) {
      profilesSection.replaceChildren(profilesSection.firstElementChild, errorState(err, { title: 'No se pudieron leer los perfiles' }));
      return;
    }
    const pf = {
      key: selectField('topo-prof-key', 'Perfil', list.map((p) => [p.key, p.name])),
      name: field('topo-prof-name', 'Nombre', { maxLength: 80 }),
      desc: field('topo-prof-desc', 'Descripción', { multiline: true, rows: 2, maxLength: 500 }),
      trust: selectField('topo-prof-trust', 'Confianza', Object.entries(TRUST_LEVEL)),
      prefix: field('topo-prof-prefix', 'Prefijo IPv4 sugerido', { maxLength: 2, inputMode: 'numeric', hint: 'Entre 16 y 30.' }),
      vlan: field('topo-prof-vlan', 'VLAN sugerida (opcional)', { maxLength: 4, inputMode: 'numeric' }),
      iso: check('topo-prof-iso', 'Aislamiento entre clientes', false),
      log: check('topo-prof-log', 'Registro de accesos', false),
      inet: check('topo-prof-inet', 'Salida a Internet sugerida', false),
    };
    const types = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Tipos de equipo que se sugieren para el perfil' }), Object.entries(DEVICE_TYPE).map(([k, t]) => el('label', { class: 'choice', for: `topo-prof-t-${k}` }, el('input', { id: `topo-prof-t-${k}`, type: 'checkbox', value: k }), t)));
    const save = el('button', { type: 'button', class: 'btn btn-primary', text: 'Guardar perfil' });
    const reset = el('button', { type: 'button', class: 'btn', text: 'Restablecer el inicial' });
    const msg = el('div', { role: 'alert' });
    const fill = () => {
      const p = list.find((x) => x.key === pf.key.control.value);
      pf.name.control.value = p.name;
      pf.desc.control.value = p.description ?? '';
      pf.trust.control.value = p.defaults.trust;
      pf.prefix.control.value = String(p.defaults.prefix);
      pf.vlan.control.value = p.defaults.vlan ? String(p.defaults.vlan) : '';
      pf.iso.control.checked = p.defaults.clientIsolation;
      pf.log.control.checked = p.defaults.logAccess;
      pf.inet.control.checked = p.defaults.internet;
      for (const i of types.querySelectorAll('input')) i.checked = p.defaults.deviceTypes.includes(i.value);
      reset.hidden = !p.builtin;
    };
    pf.key.control.addEventListener('change', fill);
    const done = async (p) => {
      msg.replaceChildren(infoAlert('Perfil guardado', el('p', { text: `«${p.name}» se usará en los segmentos nuevos. Los segmentos ya creados no cambian.` })));
      list = await api.topo.listProfiles();
      if (data) data.context.profiles = list;
    };
    save.addEventListener('click', async () => {
      const prefix = Number(pf.prefix.control.value);
      const vlan = pf.vlan.control.value.trim() ? Number(pf.vlan.control.value) : null;
      try {
        const p = await api.topo.updateProfile({
          key: pf.key.control.value,
          name: pf.name.control.value.trim() || pf.key.control.value,
          description: pf.desc.control.value.trim() || null,
          defaults: { trust: pf.trust.control.value, prefix, vlan, clientIsolation: pf.iso.control.checked, logAccess: pf.log.control.checked, internet: pf.inet.control.checked, deviceTypes: [...types.querySelectorAll('input:checked')].map((i) => i.value) },
        });
        await done(p);
      } catch (err) {
        msg.replaceChildren(errorState(err, { title: 'No se pudo guardar el perfil (revise el prefijo, entre 16 y 30, y la VLAN, entre 1 y 4094)' }));
      }
    });
    reset.addEventListener('click', async () => {
      try {
        const p = await api.topo.resetProfile(pf.key.control.value);
        await done(p);
        fill();
      } catch (err) {
        msg.replaceChildren(errorState(err, { title: 'No se pudo restablecer el perfil' }));
      }
    });
    profilesSection.replaceChildren(
      profilesSection.firstElementChild,
      el('p', { class: 'field-hint', text: 'Valores que se proponen al crear un segmento con cada perfil y al sugerir la asignación de equipos. Editarlos no cambia las propuestas existentes.' }),
      el('div', { class: 'form-row' }, pf.key.node, pf.name.node, pf.trust.node),
      pf.desc.node,
      el('div', { class: 'form-row' }, pf.prefix.node, pf.vlan.node),
      pf.iso.node,
      pf.log.node,
      pf.inet.node,
      types,
      el('div', { class: 'form-actions' }, save, reset),
      msg,
    );
    fill();
  }
  profilesSection.addEventListener('toggle', () => profilesSection.open && paintProfiles());

  return {
    node,
    async load(id) {
      if (dirty && id === networkId) return; // no se pisa la copia de trabajo al volver a la pestaña
      networkId = id;
      setDirty(false);
      proposalMsg.replaceChildren();
      saveMsg.replaceChildren();
      newForm.hidden = true;
      if (!networkId) {
        data = null;
        editor.hidden = true;
        proposalSelect.replaceChildren(el('option', { value: '', text: '— Registre una red —' }));
        newBtn.disabled = true;
        archiveBtn.hidden = true;
        versionInfo.textContent = 'Registre o elija una red en la parte superior.';
        return;
      }
      newBtn.disabled = false;
      try {
        await reloadList(data?.proposal.networkId === networkId ? data.proposal.id : null);
      } catch (err) {
        proposalMsg.replaceChildren(errorState(err, { title: 'No se pudieron leer las propuestas' }));
      }
    },
  };
}
