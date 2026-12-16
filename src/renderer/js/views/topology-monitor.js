/**
 * Cambios en la red (fase 13, bloque 13.3): avisos, comparación entre relevamientos, lista de
 * relevamientos (con "Repetir"), relevamientos programados (13.4) y línea base.
 *
 * - La comparación se calcula en el proceso principal desde lo observado; no se guarda.
 * - Los avisos son los cambios que conviene revisar; su estado (nuevo, revisado, esperado) lo da
 *   el usuario y se conserva si el mismo cambio vuelve a aparecer.
 * - "Repetir" no releva por su cuenta: completa el formulario de Relevamiento con el mismo alcance
 *   y los mismos métodos, y la autorización se vuelve a indicar.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime } from '../lib/format.js';
import { CERTAINTY, CHANGE_KIND, EVENT_STATUS, TEST_STATUS, labelOf, toneOf } from '../lib/labels.js';
import { field } from './topology-forms.js';
import { createSchedulePanel } from './topology-schedule.js';

const METHOD_TEXT = { passive: 'pasivo', icmp: 'ping', tcp: 'TCP', dns: 'DNS' };
const runText = (r) => `${formatDateTime(r.startedAt)} · ${labelOf(TEST_STATUS, r.status)} · ${r.scope.map((e) => e.text).join(', ')}`;
const deviceText = (d) => [d.ip, d.name, d.mac].filter(Boolean).join(' · ') || '—';

function approvedBadge(approved) {
  if (approved === true) return toneBadge('Aprobado', 'ok');
  if (approved === false) return toneBadge('Desconocido', 'warn');
  return el('span', { class: 'field-hint', text: 'Sin línea base' });
}

/**
 * @param {{ signal: AbortSignal, onRepeat: (run: object) => void, onChanged: () => void }} options
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void>, compare: (beforeRunId: number|null, afterRunId: number|null) => Promise<void> }}
 */
export function createMonitorPanel({ signal, onRepeat, onChanged }) {
  let networkId = null;
  let runs = [];

  /* ---------- Avisos ---------- */
  const statusFilter = el(
    'select',
    { id: 'topo-events-status', class: 'input input-inline' },
    el('option', { value: 'new', text: 'Nuevos' }),
    el('option', { value: 'reviewed', text: 'Revisados' }),
    el('option', { value: 'expected', text: 'Esperados' }),
    el('option', { value: '', text: 'Todos' }),
  );
  const eventsSlot = el('div', { id: 'topo-events', 'aria-live': 'polite' });
  const eventsMsg = el('div', { role: 'status' });

  /* ---------- Comparación ---------- */
  const beforeSelect = el('select', { id: 'topo-compare-before', class: 'input' });
  const afterSelect = el('select', { id: 'topo-compare-after', class: 'input' });
  const compareBtn = el('button', { type: 'button', id: 'topo-compare-run', class: 'btn btn-primary', text: 'Comparar' });
  const compareSlot = el('div', { id: 'topo-compare-result', 'aria-live': 'polite' });
  // Exportación de la comparación (13.5): los dos relevamientos elegidos arriba.
  const expFormat = el(
    'select',
    { id: 'topo-compare-format', class: 'input input-inline', 'aria-label': 'Formato de la exportación' },
    [['pdf', 'PDF'], ['markdown', 'Markdown'], ['csv-es', 'CSV (Excel en español)'], ['csv', 'CSV estándar'], ['json', 'JSON']].map(([value, text]) => el('option', { value, text })),
  );
  const expAnon = el('input', { id: 'topo-compare-anon', type: 'checkbox' });
  const expBtn = el('button', { type: 'button', id: 'topo-compare-export', class: 'btn', text: 'Exportar la comparación' });
  const expMsg = el('div', { role: 'status' });

  /* ---------- Relevamientos y línea base ---------- */
  const runsSlot = el('div', { id: 'topo-runs' });
  const baselineSlot = el('div', { id: 'topo-baseline' });
  const baselineMsg = el('div', { role: 'status' });
  const schedule = createSchedulePanel({ signal });
  const note = field('topo-baseline-note', 'Nota de la aprobación (opcional)', { maxLength: 500, hint: 'Por ejemplo: «revisado con el responsable de TI».' });

  const node = el(
    'section',
    { class: 'panel', id: 'topo-monitor', 'aria-labelledby': 'topo-monitor-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-monitor-title', text: 'Cambios en la red' }), el('p', { text: 'Qué cambió entre relevamientos de esta red, calculado con lo observado en cada uno. Cada cambio indica su certeza: un equipo que no respondió nunca se da por confirmado (puede estar apagado o bloquear el ping).' })),
    el('h3', { text: 'Avisos' }),
    el('p', { class: 'field-hint', text: 'Los cambios que conviene revisar: equipo nuevo que no está en la línea base, otra MAC en el gateway, en un equipo de infraestructura o en uno crítico, un servicio nuevo de administración o de acceso remoto, un equipo crítico que no respondió y, con SNMP, un equipo crítico en otra VLAN. Se generan al terminar cada relevamiento completo.' }),
    el('div', { class: 'form-actions' }, el('label', { for: 'topo-events-status', text: 'Mostrar' }), statusFilter),
    eventsMsg,
    eventsSlot,
    el('h3', { text: 'Comparar relevamientos' }),
    el('div', { class: 'form-row' }, el('div', { class: 'field' }, el('label', { for: 'topo-compare-before', text: 'Anterior' }), beforeSelect), el('div', { class: 'field' }, el('label', { for: 'topo-compare-after', text: 'Posterior' }), afterSelect)),
    el('div', { class: 'form-actions' }, compareBtn),
    compareSlot,
    el('div', { class: 'form-actions form-actions-wrap' }, expFormat, el('label', { class: 'choice', for: 'topo-compare-anon' }, expAnon, 'Anonimizar (sin MAC, nombres ni cliente)'), expBtn),
    expMsg,
    el('h3', { text: 'Relevamientos de esta red' }),
    runsSlot,
    schedule.node,
    el('h3', { text: 'Línea base' }),
    el('p', { class: 'field-hint', text: 'Los equipos que usted reconoce. Un equipo que no está aprobado aparece como «Desconocido» en el inventario, el mapa y los cambios: no significa que sea malicioso, solo que nadie lo reconoció. Un equipo con MAC aleatoria puede volver con otra MAC y no coincidir.' }),
    note.node,
    baselineMsg,
    baselineSlot,
  );

  /* ---------- Avisos ---------- */
  async function loadEvents() {
    if (!networkId) return eventsSlot.replaceChildren();
    try {
      const { events, counts } = await api.topo.listEvents(networkId, statusFilter.value || null);
      if (signal.aborted) return;
      const summary = `${counts.new ?? 0} nuevo(s) · ${counts.reviewed ?? 0} revisado(s) · ${counts.expected ?? 0} esperado(s)`;
      if (!events.length) {
        eventsSlot.replaceChildren(el('p', { class: 'field-hint', text: `Sin avisos con ese estado (${summary}).` }));
        return;
      }
      eventsSlot.replaceChildren(
        el('p', { class: 'field-hint', text: summary }),
        el(
          'div',
          { class: 'table-wrap' },
          el(
            'table',
            { class: 'data-table', id: 'topo-events-table' },
            el('caption', { class: 'visually-hidden', text: 'Avisos de cambios' }),
            el('thead', {}, el('tr', {}, ['Detectado', 'Cambio', 'Equipo', 'Detalle', 'Estado'].map((h) => el('th', { scope: 'col', text: h })))),
            el('tbody', {}, events.map(eventRow)),
          ),
        ),
      );
    } catch (err) {
      eventsSlot.replaceChildren(errorState(err, { title: 'No se pudieron leer los avisos' }));
    }
  }

  function eventRow(e) {
    const select = el('select', { class: 'input', 'aria-label': `Estado del aviso: ${labelOf(CHANGE_KIND, e.kind)}, ${e.detail.device?.ip ?? ''}` }, Object.keys(EVENT_STATUS).map((k) => el('option', { value: k, selected: k === e.status, text: labelOf(EVENT_STATUS, k) })));
    const noteInput = el('input', { class: 'input', type: 'text', maxlength: 500, value: e.statusNote ?? '', placeholder: 'Nota (opcional)', 'aria-label': 'Nota del estado' });
    const save = el('button', { type: 'button', class: 'btn', text: 'Guardar' });
    save.addEventListener('click', async () => {
      try {
        await api.topo.setEventStatus(e.id, select.value, noteInput.value.trim() || null);
        eventsMsg.replaceChildren(infoAlert('Estado guardado', el('p', { text: `El aviso quedó como «${labelOf(EVENT_STATUS, select.value)}».` })));
        await loadEvents();
        onChanged();
      } catch (err) {
        eventsMsg.replaceChildren(errorState(err, { title: 'No se pudo guardar el estado' }));
      }
    });
    return el(
      'tr',
      { dataset: { eventId: String(e.id) } },
      el('td', { text: formatDateTime(e.createdAt) }),
      el('td', {}, labelOf(CHANGE_KIND, e.kind), ' ', toneBadge(labelOf(CERTAINTY, e.certainty), toneOf(CERTAINTY, e.certainty))),
      el('td', { class: 'mono wrap', text: deviceText(e.detail.device ?? {}) }),
      el('td', { class: 'wrap', text: e.detail.text }),
      el('td', { class: 'wrap' }, toneBadge(labelOf(EVENT_STATUS, e.status), toneOf(EVENT_STATUS, e.status)), el('div', { class: 'cell-actions cell-stack' }, select, noteInput, save)),
    );
  }
  statusFilter.addEventListener('change', () => loadEvents());

  /* ---------- Comparación ---------- */
  function paintRunSelects() {
    const discovery = runs;
    const opts = (sel, chosen) =>
      sel.replaceChildren(...discovery.map((r) => el('option', { value: String(r.id), selected: r.id === chosen, text: runText(r) })));
    const completed = discovery.filter((r) => r.status === 'completed');
    opts(afterSelect, completed[0]?.id ?? discovery[0]?.id);
    opts(beforeSelect, completed[1]?.id ?? discovery[1]?.id);
    compareBtn.disabled = expBtn.disabled = discovery.length < 2;
  }

  async function compare(beforeRunId = null, afterRunId = null) {
    if (!networkId) return;
    if (beforeRunId !== null) beforeSelect.value = String(beforeRunId);
    if (afterRunId !== null) afterSelect.value = String(afterRunId);
    compareSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Comparando…' }));
    try {
      const res = beforeRunId === null && afterRunId === null ? await api.topo.compareRuns(networkId) : await api.topo.compareRuns(networkId, beforeRunId, afterRunId);
      if (signal.aborted) return;
      compareSlot.replaceChildren(renderComparison(res));
    } catch (err) {
      compareSlot.replaceChildren(errorState(err, { title: 'No se pudo comparar' }));
    }
  }
  expBtn.addEventListener('click', async () => {
    const b = Number(beforeSelect.value);
    const a = Number(afterSelect.value);
    expMsg.replaceChildren();
    if (!b || !a || a === b) {
      expMsg.replaceChildren(errorState({ message: 'Elija dos relevamientos distintos.' }, { title: 'No se puede exportar' }));
      return;
    }
    expBtn.disabled = true;
    try {
      const r = await api.topo.exportComparison({ networkId, beforeRunId: b, afterRunId: a, format: expFormat.value, anonymize: expAnon.checked });
      expMsg.replaceChildren(r.saved ? infoAlert('Archivo guardado', el('p', { text: r.fileName })) : el('p', { class: 'field-hint', text: 'Exportación cancelada.' }));
    } catch (err) {
      expMsg.replaceChildren(errorState(err, { title: 'No se pudo exportar la comparación' }));
    } finally {
      expBtn.disabled = false;
    }
  });
  compareBtn.addEventListener('click', () => {
    const b = Number(beforeSelect.value);
    const a = Number(afterSelect.value);
    if (!b || !a || a === b) {
      compareSlot.replaceChildren(errorState({ message: 'Elija dos relevamientos distintos.' }, { title: 'No se puede comparar' }));
      return;
    }
    compare(b, a);
  });

  function renderComparison(res) {
    if (!res.available) return infoAlert('Sin comparación', el('p', { text: res.reason }));
    const c = res.comparability;
    const notes = c.notes.length ? el('ul', { class: 'scope-list', id: 'topo-compare-notes' }, c.notes.map((n) => el('li', {}, toneBadge(n.level === 'error' ? 'No comparable' : n.level === 'warning' ? 'Aviso' : 'Información', n.level === 'error' ? 'danger' : n.level === 'warning' ? 'warn' : 'neutral'), ' ', n.text))) : null;
    const head = el('p', { text: `Anterior: ${formatDateTime(res.before.startedAt)} (${labelOf(TEST_STATUS, res.before.status)}, ${res.before.hostCount} equipo(s)). Posterior: ${formatDateTime(res.after.startedAt)} (${labelOf(TEST_STATUS, res.after.status)}, ${res.after.hostCount} equipo(s)).` });
    if (!c.comparable) return el('div', { class: 'stack' }, head, notes);
    const summary = el('p', { id: 'topo-compare-summary', text: `${res.changes.length} cambio(s), ${res.review} para revisar. ${res.unchanged} equipo(s) sin cambios.` });
    const table = res.changes.length
      ? el(
          'div',
          { class: 'table-wrap' },
          el(
            'table',
            { class: 'data-table', id: 'topo-compare-changes' },
            el('caption', { class: 'visually-hidden', text: 'Cambios entre los dos relevamientos' }),
            el('thead', {}, el('tr', {}, ['Revisar', 'Cambio', 'Equipo', 'Línea base', 'Certeza', 'Detalle'].map((h) => el('th', { scope: 'col', text: h })))),
            el('tbody', {}, res.changes.map((ch) => changeRow(ch))),
          ),
        )
      : infoAlert('Sin cambios', el('p', { text: 'Los equipos y lo comparable de cada uno son iguales en los dos relevamientos.' }));
    const out = res.outOfScope.length ? el('div', {}, el('h4', { text: 'Fuera del alcance del posterior' }), el('ul', { class: 'scope-list' }, res.outOfScope.map((o) => el('li', { text: o.detail })))) : null;
    const snmp = res.snmp?.available ? null : el('p', { class: 'field-hint', text: `SNMP: ${res.snmp?.reason ?? 'sin lecturas'}` });
    // Políticas de firewall (15.10.3): solo si hay consultas por API de los dos momentos.
    const apiNote = res.api?.available ? el('p', { class: 'field-hint', text: `API: políticas de firewall comparadas en ${res.api.devicesCompared} equipo(s) con una consulta por API de cada momento.` }) : null;
    return el('div', { class: 'stack' }, head, notes, summary, table, out, snmp, apiNote);
  }

  function changeRow(ch) {
    const approve = ch.device.approved === false && ch.device.deviceId && ch.kind !== 'missing' ? el('button', { type: 'button', class: 'btn', text: 'Aprobar', 'aria-label': `Aprobar ${ch.device.ip} en la línea base` }) : null;
    approve?.addEventListener('click', async () => {
      try {
        await api.topo.approveBaseline({ networkId, deviceIds: [ch.device.deviceId], note: note.control.value.trim() || null });
        baselineMsg.replaceChildren(infoAlert('Equipo aprobado', el('p', { text: `${ch.device.ip} quedó en la línea base.` })));
        await Promise.all([loadBaseline(), compare(Number(beforeSelect.value), Number(afterSelect.value))]);
        onChanged();
      } catch (err) {
        baselineMsg.replaceChildren(errorState(err, { title: 'No se pudo aprobar el equipo' }));
      }
    });
    return el(
      'tr',
      { dataset: { kind: ch.kind } },
      el('td', {}, ch.review ? toneBadge('Revisar', 'warn') : '—'),
      el('td', { text: labelOf(CHANGE_KIND, ch.kind) }),
      el('td', { class: 'mono wrap', text: deviceText(ch.device) }),
      el('td', {}, approvedBadge(ch.device.approved), approve ? el('div', { class: 'cell-actions' }, approve) : null),
      el('td', {}, toneBadge(labelOf(CERTAINTY, ch.certainty), toneOf(CERTAINTY, ch.certainty))),
      el('td', { class: 'wrap' }, ch.detail, ch.possiblySame?.length ? el('div', { class: 'field-hint', text: `Posiblemente el mismo equipo que ${ch.possiblySame.map((x) => x.replace(/^(mac|ip):/, '')).join(', ')} (MAC aleatoria).` }) : null),
    );
  }

  /* ---------- Relevamientos ---------- */
  function paintRuns() {
    if (!runs.length) {
      runsSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Esta red todavía no tiene relevamientos.' }));
      return;
    }
    runsSlot.replaceChildren(
      el(
        'div',
        { class: 'table-wrap' },
        el(
          'table',
          { class: 'data-table', id: 'topo-runs-table' },
          el('caption', { class: 'visually-hidden', text: 'Relevamientos de esta red' }),
          el('thead', {}, el('tr', {}, ['Fecha', 'Estado', 'Alcance', 'Métodos', 'Autorizado por', 'Acciones'].map((h) => el('th', { scope: 'col', text: h })))),
          el(
            'tbody',
            {},
            runs.map((r) => {
              const repeat = el('button', { type: 'button', class: 'btn', text: 'Repetir', 'aria-label': `Repetir el relevamiento del ${formatDateTime(r.startedAt)}` });
              repeat.addEventListener('click', () => onRepeat(r));
              const approve = el('button', { type: 'button', class: 'btn', text: 'Aprobar sus equipos', 'aria-label': `Aprobar en la línea base los equipos del relevamiento del ${formatDateTime(r.startedAt)}` });
              approve.addEventListener('click', () => approveFrom({ runId: r.id }, `los equipos del relevamiento del ${formatDateTime(r.startedAt)}`));
              return el(
                'tr',
                { dataset: { runId: String(r.id) } },
                el('td', { text: formatDateTime(r.startedAt) }),
                el('td', {}, toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status)), r.scheduleId ? el('div', { class: 'field-hint', text: 'Programado' }) : null),
                el('td', { class: 'mono wrap', text: r.scope.map((e) => e.text).join(', ') }),
                el('td', { text: r.methods.map((m) => METHOD_TEXT[m] ?? m).join(', ') }),
                el('td', { class: 'wrap', text: r.authorizedBy }),
                el('td', {}, el('div', { class: 'cell-actions cell-stack' }, repeat, approve)),
              );
            }),
          ),
        ),
      ),
    );
  }

  /* ---------- Línea base ---------- */
  async function approveFrom(source, what) {
    try {
      const r = await api.topo.approveBaseline({ networkId, ...source, note: note.control.value.trim() || null });
      baselineMsg.replaceChildren(infoAlert('Línea base actualizada', el('p', { text: r.added ? `Se aprobaron ${r.added} equipo(s) nuevos de ${what}.` : `Todos ${what} ya estaban aprobados.` })));
      await loadBaseline();
      onChanged();
    } catch (err) {
      baselineMsg.replaceChildren(errorState(err, { title: 'No se pudo actualizar la línea base' }));
    }
  }

  async function loadBaseline() {
    if (!networkId) return baselineSlot.replaceChildren();
    try {
      const list = await api.topo.listBaseline(networkId);
      if (signal.aborted) return;
      const all = el('button', { type: 'button', id: 'topo-baseline-all', class: 'btn', text: 'Aprobar todo el inventario' });
      all.addEventListener('click', () => {
        const yes = el('button', { type: 'button', class: 'btn btn-primary', text: 'Aprobar todos' });
        const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => baselineMsg.replaceChildren() });
        yes.addEventListener('click', () => approveFrom({ all: true }, 'los equipos del inventario'));
        baselineMsg.replaceChildren(el('div', { class: 'alert', role: 'alertdialog', 'aria-label': 'Confirmar aprobación' }, el('div', { class: 'alert-body' }, el('strong', { text: '¿Aprobar todos los equipos del inventario?' }), el('p', { text: 'Apruebe solo los que reconoce. Después, un equipo nuevo que no esté aprobado aparece como aviso.' }), el('div', { class: 'alert-actions' }, yes, no))));
        yes.focus();
      });
      baselineSlot.replaceChildren(
        el('div', { class: 'form-actions' }, all),
        list.length
          ? el(
              'ul',
              { class: 'scope-list', id: 'topo-baseline-list' },
              list.map((b) => {
                const remove = el('button', { type: 'button', class: 'btn', text: 'Quitar', 'aria-label': `Quitar ${b.identity} de la línea base` });
                remove.addEventListener('click', async () => {
                  try {
                    await api.topo.removeBaseline(networkId, [b.identity]);
                    await loadBaseline();
                    onChanged();
                  } catch (err) {
                    baselineMsg.replaceChildren(errorState(err, { title: 'No se pudo quitar el equipo' }));
                  }
                });
                return el('li', { dataset: { identity: b.identity } }, el('span', { class: 'mono', text: b.identity.replace(/^(mac|ip):/, '') }), ` · aprobado ${formatDateTime(b.approvedAt)}${b.note ? ` · ${b.note}` : ''} `, remove);
              }),
            )
          : el('p', { class: 'field-hint', text: 'Todavía no hay equipos aprobados en esta red.' }),
      );
    } catch (err) {
      baselineSlot.replaceChildren(errorState(err, { title: 'No se pudo leer la línea base' }));
    }
  }

  async function load(id) {
    if (id !== networkId) {
      networkId = id;
      compareSlot.replaceChildren();
      expMsg.replaceChildren();
      eventsMsg.replaceChildren();
      baselineMsg.replaceChildren();
    }
    if (!networkId) {
      runs = [];
      for (const s of [eventsSlot, runsSlot, baselineSlot, compareSlot]) s.replaceChildren();
      await schedule.load(null, []);
      eventsSlot.replaceChildren(infoAlert('Sin red', el('p', { text: 'Registre o elija una red en la parte superior.' })));
      return;
    }
    try {
      runs = await api.topo.listRuns(networkId);
      if (signal.aborted) return;
      paintRunSelects();
      paintRuns();
      await schedule.load(networkId, runs);
    } catch (err) {
      runsSlot.replaceChildren(errorState(err, { title: 'No se pudieron leer los relevamientos' }));
    }
    await Promise.all([loadEvents(), loadBaseline()]);
  }

  // Una corrida programada que termina, se omite o vence actualiza la lista y la programación.
  const unsubscribe = api.topo.onEvent((e) => {
    if (signal.aborted || !networkId || e.networkId !== networkId) return;
    if (e.kind === 'schedule' || (e.type === 'finished' && e.scheduleId)) load(networkId);
  });
  signal.addEventListener('abort', unsubscribe);

  return { node, load, compare };
}
