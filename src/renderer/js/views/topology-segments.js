/**
 * Pestaña "Segmentación" (fase 12, bloque 5, §3.4).
 *
 * Muestra los segmentos de la red actual (observados y declarados por el usuario) con su rango,
 * gateway, VLAN y equipos; las detecciones con su certeza y evidencias; y la información que
 * falta. El usuario puede nombrar un segmento, indicar su VLAN (queda como "configurada", no
 * verificada) y declarar segmentos que no se observan desde este equipo. Lo observado no se edita.
 *
 * Con lecturas SNMP (bloque 11.5): tabla de VLAN observadas en los switches (nombre, switches y
 * puertos, equipos, MAC sin relevar y subred inferida) y, en cada segmento, sus VLAN observadas.
 * La relación subred–VLAN es inferida: el usuario puede adoptarla como VLAN configurada.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { CERTAINTY, CRITICALITY, DEVICE_TYPE, SEGMENT_ORIGIN, labelOf, toneOf } from '../lib/labels.js';
import { field, selectField, setError } from './topology-forms.js';

const LEVEL = { warning: ['Revisar', 'warn'], info: ['Informativo', 'neutral'] };

function deviceList(devices) {
  if (!devices.length) return el('span', { class: 'field-hint', text: 'Sin equipos' });
  return el(
    'details',
    {},
    el('summary', { text: `${devices.length} equipo(s)` }),
    el(
      'ul',
      { class: 'scope-list' },
      devices.map((d) => el('li', {}, el('span', { class: 'mono', text: d.ip ?? '—' }), d.name ? ` ${d.name}` : '', ` · ${labelOf(DEVICE_TYPE, d.type)}${d.typeOrigin === 'user' ? ' (usuario)' : ''}`, d.criticality ? [' ', toneBadge(labelOf(CRITICALITY, d.criticality), toneOf(CRITICALITY, d.criticality))] : null)),
    ),
  );
}

/**
 * @param {{ signal: AbortSignal, onChanged?: () => void }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createSegmentsPanel({ signal, onChanged = () => {} }) {
  let networkId = null;
  let data = null;
  let editing = null; // { cidr, observed } o { new: true }

  /* Formulario de edición */
  const fCidr = field('topo-seg-cidr', 'Subred (CIDR)', { placeholder: 'p. ej. 10.0.20.0/24', maxLength: 50, required: true });
  const fName = field('topo-seg-name', 'Nombre (opcional)', { placeholder: 'p. ej. Servidores, Invitados', maxLength: 80 });
  const fVlan = field('topo-seg-vlan', 'VLAN (opcional)', { placeholder: '1 a 4094', maxLength: 4, inputMode: 'numeric', hint: 'La VLAN que usted indica queda como "configurada": V-RAPTOR no la verifica.' });
  const fGateway = field('topo-seg-gateway', 'Gateway (opcional)', { placeholder: 'p. ej. 10.0.20.1', maxLength: 45 });
  const fNotes = field('topo-seg-notes', 'Notas (opcional)', { multiline: true, rows: 2, maxLength: 2000 });
  const fProfile = selectField('topo-seg-profile', 'Uso del segmento (opcional)', [['', 'Sin indicar']], { hint: 'Perfil del Planificador que describe este segmento (por ejemplo, Administración o Invitados). Con SNMP se usa para detectar equipos de usuarios en la VLAN de gestión.' });
  let profiles = [];
  const saveBtn = el('button', { type: 'button', class: 'btn btn-primary', text: 'Guardar' });
  const removeBtn = el('button', { type: 'button', class: 'btn btn-danger' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', text: 'Cancelar' });
  const formTitle = el('h3', { id: 'topo-seg-form-title' });
  const formHint = el('p', { class: 'field-hint' });
  const formMsg = el('div', { role: 'alert' });
  const form = el(
    'section',
    { class: 'panel', id: 'topo-seg-form', 'aria-labelledby': 'topo-seg-form-title', hidden: true },
    formTitle,
    formHint,
    el('div', { class: 'form-row' }, fCidr.node, fName.node, fVlan.node, fGateway.node),
    el('div', { class: 'form-row' }, fProfile.node),
    fNotes.node,
    el('div', { class: 'form-actions' }, saveBtn, removeBtn, cancelBtn),
    formMsg,
  );

  const declareBtn = el('button', { type: 'button', class: 'btn', text: 'Declarar segmento' });
  const status = el('div', { role: 'status' });
  const tableSlot = el('div');
  const body = el('div', { class: 'stack' });
  const node = el(
    'div',
    { class: 'stack' },
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'topo-seg-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-seg-title', text: 'Segmentos de la red actual' }), el('p', { text: 'Subredes observadas desde este equipo y las que usted declare. Una subred no equivale a una VLAN.' })),
      el('div', { class: 'form-actions' }, declareBtn),
      status,
      tableSlot,
    ),
    form,
    body,
  );

  function openForm(target) {
    editing = target;
    formMsg.replaceChildren();
    for (const f of [fCidr, fName, fVlan, fGateway, fNotes]) setError(f, null);
    const seg = target.cidr ? data.segments.find((s) => s.cidr === target.cidr) : null;
    fCidr.control.value = target.cidr ?? target.prefill ?? '';
    fCidr.control.disabled = Boolean(seg);
    fName.control.value = seg?.name ?? '';
    fVlan.control.value = seg?.vlan ? String(seg.vlan.id) : '';
    fGateway.control.value = seg?.userGateway ?? '';
    fGateway.node.hidden = Boolean(seg?.observed);
    fNotes.control.value = seg?.notes ?? '';
    fProfile.control.replaceChildren(el('option', { value: '', text: 'Sin indicar' }), ...profiles.map((p) => el('option', { value: p.key, text: p.name })));
    fProfile.control.value = seg?.profileKey ?? '';
    formTitle.textContent = seg ? `Editar ${seg.cidr}` : 'Declarar segmento';
    formHint.textContent = seg?.observed
      ? 'Segmento observado: la subred, el gateway y los equipos salen de los relevamientos y no se editan. Puede agregar nombre, VLAN y notas.'
      : 'Declare una subred que conoce pero que no se observa desde este equipo (por ejemplo, una a la que se llega a través del router). Los equipos del inventario que estén dentro pasan a este segmento.';
    removeBtn.hidden = !seg?.annotated;
    removeBtn.textContent = seg?.observed ? 'Quitar mis datos' : 'Eliminar segmento';
    form.hidden = false;
    (seg ? fName : fCidr).control.focus();
  }
  const closeForm = (focusTarget = declareBtn) => {
    editing = null;
    form.hidden = true;
    focusTarget?.focus();
  };

  declareBtn.addEventListener('click', () => openForm({ new: true }));
  cancelBtn.addEventListener('click', () => closeForm());
  saveBtn.addEventListener('click', async () => {
    const cidr = fCidr.control.value.trim();
    const vlanText = fVlan.control.value.trim();
    const vlan = vlanText ? Number(vlanText) : null;
    setError(fCidr, cidr ? null : 'Indique la subred.');
    setError(fVlan, vlanText && !(Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094) ? 'La VLAN es un número entre 1 y 4094.' : null);
    if (!cidr || fVlan.control.getAttribute('aria-invalid') === 'true') return;
    const seg = editing?.cidr ? data.segments.find((s) => s.cidr === editing.cidr) : null;
    try {
      await api.topo.saveSegment({ networkId, cidr, name: fName.control.value.trim() || null, gateway: seg?.observed ? null : fGateway.control.value.trim() || null, vlanId: vlan, notes: fNotes.control.value.trim() || null, profileKey: fProfile.control.value || null });
      closeForm(null);
      status.replaceChildren(infoAlert('Segmento guardado', el('p', { text: `Se guardaron los datos de ${cidr}.` })));
      await reload();
      onChanged();
    } catch (err) {
      formMsg.replaceChildren(errorState(err, { title: 'No se pudo guardar el segmento' }));
    }
  });
  removeBtn.addEventListener('click', async () => {
    const seg = data.segments.find((s) => s.cidr === editing?.cidr);
    if (!seg) return;
    try {
      await api.topo.deleteSegment(networkId, seg.cidr);
      closeForm(null);
      status.replaceChildren(infoAlert(seg.observed ? 'Datos quitados' : 'Segmento eliminado', el('p', { text: seg.observed ? `${seg.cidr} sigue en la lista porque se observó; se quitaron su nombre, VLAN y notas.` : `Se eliminó ${seg.cidr}. Sus equipos vuelven a su grupo anterior.` })));
      await reload();
      onChanged();
    } catch (err) {
      formMsg.replaceChildren(errorState(err, { title: 'No se pudo quitar el segmento' }));
    }
  });

  /* ---------- Tablas y listas ---------- */
  function segmentsTable() {
    if (!data.segments.length) return infoAlert('Sin segmentos', el('p', { text: 'Todavía no hay segmentos: releve la red o declare uno.' }));
    return el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table', id: 'topo-seg-table' },
        el('caption', { class: 'visually-hidden', text: 'Segmentos de la red actual' }),
        el('thead', {}, el('tr', {}, ['Segmento', 'VLAN', 'Gateway', 'Rango', 'Equipos', 'Relevado'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          data.segments.map((s) => {
            const edit = el('button', { type: 'button', class: 'btn', text: 'Editar', 'aria-label': `Editar ${s.cidr}` });
            edit.addEventListener('click', () => openForm({ cidr: s.cidr }));
            const coverage = s.coverage.addresses === s.coverage.total ? 'completo' : `${s.coverage.addresses} de ${s.coverage.total} direcciones`;
            return el(
              'tr',
              { dataset: { segmentId: s.id } },
              el(
                'th',
                { scope: 'row', class: 'wrap' },
                s.name ? [el('strong', { text: s.name }), el('br')] : null,
                el('span', { class: 'mono', text: s.cidr }),
                el('div', {}, toneBadge(labelOf(SEGMENT_ORIGIN, s.origin), s.observed ? 'ok' : 'neutral')),
                s.interfaces.length ? el('div', { class: 'field-hint', text: `Interfaz: ${s.interfaces.join(', ')}` }) : null,
                s.profileKey ? el('div', { class: 'field-hint', text: `Uso: ${profiles.find((p) => p.key === s.profileKey)?.name ?? s.profileKey}` }) : null,
                el('div', { class: 'cell-actions' }, edit),
              ),
              el(
                'td',
                { class: 'wrap' },
                s.vlan ? [String(s.vlan.id), ' ', toneBadge('Configurada', 'neutral')] : el('span', { class: 'field-hint', text: 'Sin datos' }),
                s.observedVlans ? el('div', { class: 'field-hint', text: `Observadas (SNMP): ${s.observedVlans.list.map((v) => `${v.vlan} (${v.devices} equipo${v.devices === 1 ? '' : 's'})`).join(', ')} de ${s.observedVlans.known} con VLAN conocida` }) : null,
              ),
              el('td', { class: 'mono wrap' }, s.gateways.length ? s.gateways.join(', ') : s.userGateway ? [s.userGateway, el('span', { class: 'field-hint', text: ' (usuario)' })] : '—'),
              el('td', { class: 'wrap' }, el('span', { class: 'mono', text: `${s.range.first} – ${s.range.last}` }), el('div', { class: 'field-hint', text: `${s.range.usable} direcciones asignables${s.range.broadcast ? ` · broadcast ${s.range.broadcast}` : ''}` })),
              el('td', { class: 'wrap' }, deviceList(s.devices), s.usagePct !== null ? el('div', { class: 'field-hint', text: `${s.usagePct} % del rango` }) : null),
              el('td', { class: 'wrap', text: s.scanned ? `Sí, ${coverage} · ${s.runCount} relevamiento(s)` : 'No' }),
            );
          }),
        ),
      ),
    );
  }

  /** VLAN observadas en los switches leídos por SNMP. */
  function observedVlansSection() {
    if (!data.observedVlans?.length) return null;
    const briefs = new Map([...data.segments.flatMap((x) => x.devices), ...data.groups.flatMap((g) => g.devices)].map((d) => [d.id, d]));
    return el(
      'section',
      { class: 'panel', 'aria-labelledby': 'topo-seg-vlans-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-seg-vlans-title', text: 'VLAN observadas (SNMP)' }), el('p', { text: 'Las VLAN configuradas en los switches leídos y los equipos vistos en cada una (tabla de reenvío). La subred de una VLAN es inferida por los equipos que se vieron en ella: puede adoptarla como VLAN configurada del segmento.' })),
      el(
        'div',
        { class: 'table-wrap' },
        el(
          'table',
          { class: 'data-table', id: 'topo-seg-vlans' },
          el('caption', { class: 'visually-hidden', text: 'VLAN observadas en los switches' }),
          el('thead', {}, el('tr', {}, ['VLAN', 'Switches y puertos', 'Equipos', 'Subred (inferida)'].map((h) => el('th', { scope: 'col', text: h })))),
          el(
            'tbody',
            {},
            data.observedVlans.map((v) =>
              el(
                'tr',
                { dataset: { vlan: String(v.id) } },
                el('th', { scope: 'row', class: 'wrap' }, el('strong', { text: String(v.id) }), v.names.length ? el('div', { text: v.names.join(' / ') }) : null, toneBadge('Observada', 'ok')),
                el(
                  'td',
                  { class: 'wrap' },
                  v.switches.length
                    ? v.switches.map((sw) => el('div', {}, el('strong', { text: sw.name ?? sw.ip }), `: sin etiqueta ${sw.untaggedPorts.join(', ') || '—'}; con etiqueta ${sw.taggedPorts.join(', ') || '—'}`))
                    : el('span', { class: 'field-hint', text: 'Solo en la tabla de reenvío' }),
                ),
                el('td', { class: 'wrap' }, deviceList(v.deviceIds.map((id) => briefs.get(id)).filter(Boolean)), v.unknownMacs ? el('div', { class: 'field-hint', text: `${v.unknownMacs} MAC sin relevar` }) : null),
                el(
                  'td',
                  { class: 'wrap' },
                  v.subnets.length
                    ? v.subnets.map((sub) => {
                        const seg = data.segments.find((x) => x.id === sub.segmentId);
                        const adopt = seg && seg.vlan?.id !== v.id ? el('button', { type: 'button', class: 'btn', text: 'Adoptar como VLAN del segmento', 'aria-label': `Adoptar la VLAN ${v.id} como VLAN de ${seg.cidr}` }) : null;
                        adopt?.addEventListener('click', () => adoptVlan(seg, v.id));
                        return el('div', {}, el('span', { class: 'mono', text: sub.cidr ?? '—' }), ` · ${sub.devices} equipo(s) `, toneBadge('Inferida', 'warn'), seg?.vlan?.id === v.id ? [' ', toneBadge('Configurada', 'neutral')] : null, adopt ? [' ', adopt] : null);
                      })
                    : el('span', { class: 'field-hint', text: 'Sin equipos del inventario en esta VLAN' }),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /** La VLAN observada pasa a ser la configurada del segmento (dato del usuario; se conservan nombre y notas). */
  async function adoptVlan(seg, vlanId) {
    try {
      await api.topo.saveSegment({ networkId, cidr: seg.cidr, name: seg.name ?? null, gateway: seg.observed ? null : seg.userGateway ?? null, vlanId, notes: seg.notes ?? null });
      status.replaceChildren(infoAlert('VLAN adoptada', el('p', { text: `${seg.cidr} queda con la VLAN ${vlanId} como configurada.` })));
      await reload();
      onChanged();
    } catch (err) {
      status.replaceChildren(errorState(err, { title: 'No se pudo guardar la VLAN del segmento' }));
    }
  }

  function groupsSection() {
    if (!data.groups.length) return null;
    return el(
      'section',
      { class: 'panel', 'aria-labelledby': 'topo-seg-groups-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-seg-groups-title', text: 'Equipos sin segmento conocido' }), el('p', { text: 'Se relevaron a través del router o no tienen subred conocida. Si conoce la subred, declárela.' })),
      el(
        'ul',
        { class: 'scope-list' },
        data.groups.map((g) => {
          const declare = g.kind === 'scope-group' && g.cidr.includes('/') ? el('button', { type: 'button', class: 'btn', text: 'Declarar como segmento', 'aria-label': `Declarar ${g.cidr} como segmento` }) : null;
          declare?.addEventListener('click', () => openForm({ new: true, prefill: g.cidr }));
          return el('li', {}, el('strong', { text: g.label }), ' ', deviceList(g.devices), declare ? [' ', declare] : null);
        }),
      ),
    );
  }

  function issuesSection() {
    return el(
      'section',
      { class: 'panel', 'aria-labelledby': 'topo-seg-issues-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-seg-issues-title', text: 'Detecciones' }), el('p', { text: 'Cada detección indica su certeza y en qué se basa. Una condición posible no es un problema confirmado.' })),
      data.issues.length
        ? el(
            'ul',
            { class: 'finding-list', id: 'topo-seg-issues' },
            data.issues.map((i) =>
              el(
                'li',
                { class: 'finding', dataset: { rule: i.rule, level: i.level } },
                el('div', { class: 'finding-head' }, el('strong', { text: i.title }), ' ', toneBadge(labelOf(CERTAINTY, i.certainty), toneOf(CERTAINTY, i.certainty)), ' ', toneBadge(labelOf(LEVEL, i.level), toneOf(LEVEL, i.level))),
                el('p', { text: i.detail }),
                el('details', {}, el('summary', { text: 'Evidencias' }), el('ul', { class: 'scope-list' }, i.evidence.map((e) => el('li', { text: e })))),
                i.limitations ? el('p', { class: 'field-hint', text: `Limitación: ${i.limitations}` }) : null,
              ),
            ),
          )
        : el('p', { text: 'Sin detecciones con los datos actuales. Esto no garantiza que la segmentación sea correcta: vea la información que falta.' }),
    );
  }

  function gapsSection() {
    return el(
      'section',
      { class: 'panel', 'aria-labelledby': 'topo-seg-gaps-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-seg-gaps-title', text: 'Información que falta' })),
      data.gaps.length ? el('ul', { class: 'scope-list', id: 'topo-seg-gaps' }, data.gaps.map((g) => el('li', {}, el('strong', { text: g.title }), `: ${g.text}`))) : el('p', { text: 'Todos los segmentos se relevaron completos, con ping y con gateway conocido.' }),
      el('h3', { text: 'Limitaciones' }),
      el('ul', { class: 'scope-list' }, data.notes.map((t) => el('li', { text: t }))),
    );
  }

  async function reload() {
    if (!networkId) {
      data = null;
      tableSlot.replaceChildren(infoAlert('Sin red', el('p', { text: 'Registre o elija una red en la parte superior.' })));
      body.replaceChildren();
      declareBtn.disabled = true;
      return;
    }
    declareBtn.disabled = false;
    try {
      const [next, profs] = await Promise.all([api.topo.getSegmentation(networkId), api.topo.listProfiles().catch(() => [])]);
      if (signal.aborted) return;
      profiles = profs;
      data = next;
      tableSlot.replaceChildren(segmentsTable());
      body.replaceChildren(...[observedVlansSection(), groupsSection(), issuesSection(), gapsSection()].filter(Boolean));
    } catch (err) {
      tableSlot.replaceChildren(errorState(err, { title: 'No se pudo analizar la segmentación' }));
      body.replaceChildren();
    }
  }

  return {
    node,
    async load(id) {
      if (id !== networkId) {
        networkId = id;
        status.replaceChildren();
        if (editing) closeForm(null);
      }
      await reload();
    },
  };
}
