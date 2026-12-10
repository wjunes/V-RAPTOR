/**
 * Simulación y aceptación de una propuesta (fase 12, bloque 8, §3.7), dentro del Planificador.
 *
 * Compara la red actual con la versión abierta (o con la copia sin guardar) y muestra las
 * diferencias, las verificaciones previas a la aceptación y el impacto. La simulación no escribe
 * nada; aceptar solo marca la versión en la propuesta (y queda en el registro de actividad).
 * Para aceptar: versión guardada, sin errores y con los avisos reconocidos.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime } from '../lib/format.js';
import { CERTAINTY, DEVICE_TYPE, SIMULATION_AREA, labelOf, toneOf } from '../lib/labels.js';

const SEG_STATUS = { new: ['Nuevo', 'ok'], kept: ['Se conserva', 'neutral'], changed: ['Cambia la subred', 'warn'], 'no-address': ['Sin subred', 'danger'] };
const LEVEL = { blocker: ['Error', 'danger'], warning: ['Aviso', 'warn'], info: ['Info', 'neutral'] };

function itemCard(it) {
  return el(
    'li',
    { class: 'finding', dataset: { level: it.level, area: it.area, id: it.id } },
    el(
      'div',
      { class: 'finding-head' },
      toneBadge(labelOf(LEVEL, it.level), toneOf(LEVEL, it.level)),
      ' ',
      el('strong', { text: it.title }),
      ' ',
      it.level !== 'blocker' ? toneBadge(labelOf(CERTAINTY, it.certainty), toneOf(CERTAINTY, it.certainty)) : null,
    ),
    el('p', { class: 'field-hint', text: SIMULATION_AREA[it.area] ?? it.area }),
    it.detail ? el('p', { text: it.detail }) : null,
    it.evidence?.length ? el('details', {}, el('summary', { text: 'Evidencias' }), el('ul', { class: 'scope-list' }, it.evidence.map((e) => el('li', { text: e })))) : null,
  );
}

/**
 * @param {{ signal: AbortSignal, getState: () => { proposal: object, version: number, document: object, dirty: boolean, readOnly: boolean }, onAccepted: () => Promise<void> }} ctx
 * @returns {{ node: HTMLElement, reset: () => void, markStale: () => void, refresh: () => void }}
 */
export function createSimulationPanel({ signal, getState, onAccepted }) {
  let result = null;
  let stale = false;
  let seq = 0;

  const acceptedInfo = el('p', { id: 'topo-sim-accepted', class: 'field-hint' });
  const runBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-sim-run', text: 'Simular' });
  const staleHint = el('p', { class: 'field-hint', id: 'topo-sim-stale', hidden: true, text: 'La propuesta cambió desde la última simulación: vuelva a simular.' });
  const msg = el('div', { role: 'alert' });
  const out = el('div', { class: 'stack', id: 'topo-sim-result' });
  const ack = el('input', { type: 'checkbox', id: 'topo-sim-ack' });
  const acceptBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-sim-accept' });
  const withdrawBtn = el('button', { type: 'button', class: 'btn', id: 'topo-sim-withdraw', text: 'Retirar la aceptación' });
  const acceptHint = el('p', { class: 'field-hint', id: 'topo-sim-accept-hint' });
  const acceptMsg = el('div', { role: 'alert' });
  const acceptBox = el(
    'div',
    { class: 'stack', id: 'topo-sim-accept-box' },
    el('h3', { text: 'Aceptación' }),
    el('p', { text: 'Aceptar marca esta versión como la que se va a implementar; el plan de implementación se genera a partir de ella. No cambia la red ni los datos observados.' }),
    el('label', { class: 'choice', for: 'topo-sim-ack' }, ack, 'Revisé los avisos y el impacto de esta simulación.'),
    el('div', { class: 'form-actions form-actions-wrap' }, acceptBtn, withdrawBtn),
    acceptHint,
    acceptMsg,
  );

  const node = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-sim-title', id: 'topo-sim' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-sim-title', text: 'Simulación y aceptación' }), el('p', { text: 'Compara la red actual (último relevamiento y segmentación) con esta propuesta. Solo calcula: no modifica la red ni los datos observados.' })),
    acceptedInfo,
    el('div', { class: 'form-actions' }, runBtn),
    staleHint,
    msg,
    out,
    acceptBox,
  );

  function paintAcceptance() {
    const st = getState();
    const p = st.proposal;
    acceptedInfo.textContent = p.acceptedVersion ? `Versión aceptada: ${p.acceptedVersion}.` : 'Esta propuesta no tiene una versión aceptada.';
    runBtn.textContent = st.dirty ? 'Simular los cambios sin guardar' : `Simular la versión ${st.version}`;
    withdrawBtn.hidden = !p.acceptedVersion;
    withdrawBtn.disabled = st.readOnly;
    acceptBtn.textContent = p.acceptedVersion === st.version ? `Versión ${st.version} aceptada` : `Aceptar la versión ${st.version}`;
    const fresh = result && !stale && !result.unsaved && result.version === st.version;
    const reasons = [];
    if (st.readOnly) reasons.push('la propuesta está archivada');
    if (st.dirty) reasons.push('hay cambios sin guardar');
    if (!fresh && !st.dirty) reasons.push(`primero simule la versión ${st.version}`);
    if (fresh && !result.summary.canAccept) reasons.push(`la simulación tiene ${result.summary.blockers} error(es)`);
    if (fresh && result.summary.warnings && !ack.checked) reasons.push('confirme que revisó los avisos');
    const already = p.acceptedVersion === st.version;
    acceptBtn.disabled = already || reasons.length > 0;
    acceptHint.textContent = already ? 'Esta es la versión aceptada.' : reasons.length ? `Para aceptar: ${reasons.join('; ')}.` : 'Lista para aceptar.';
    ack.disabled = !fresh || !result.summary.warnings;
  }

  function paintResult() {
    if (!result) return out.replaceChildren();
    const r = result;
    const s = r.summary;
    const segRows = r.segments.map((x) =>
      el(
        'tr',
        { dataset: { key: x.key, status: x.status } },
        el('td', {}, el('strong', { text: x.name }), x.profile && x.profile !== x.name ? el('div', { class: 'field-hint', text: x.profile }) : null),
        el('td', { text: x.ipv4 ?? '—' }),
        el('td', { text: x.vlanId ? String(x.vlanId) : '—' }),
        el('td', {}, toneBadge(labelOf(SEG_STATUS, x.status), toneOf(SEG_STATUS, x.status)), x.current.length ? el('div', { class: 'field-hint', text: `Hoy: ${x.current.map((c) => c.cidr).join(', ')}` }) : null),
        el('td', { class: 'wrap' }, x.devices ? `${x.devices}: ${x.devicesFrom.map((f) => `${f.count} de ${f.label}`).join('; ')}` : '0'),
        el('td', { class: 'wrap' }, x.changes.length ? el('ul', { class: 'scope-list' }, x.changes.map((c) => el('li', { text: c }))) : '—'),
      ),
    );
    const readdressText = (m) => (m.readdress === null ? 'No se sabe (segmento sin subred)' : m.readdress ? 'Sí' : 'No');
    const moveRows = r.devices.moves.map((m) =>
      el('tr', { dataset: { deviceId: String(m.deviceId) } }, el('td', {}, m.label, m.self ? el('div', { class: 'field-hint', text: 'Este equipo' }) : null), el('td', { text: labelOf(DEVICE_TYPE, m.type) }), el('td', { text: m.from ?? '—' }), el('td', { text: m.to }), el('td', { text: readdressText(m) })),
    );
    const checks = r.checks;
    out.replaceChildren(
      el(
        'div',
        { class: 'section-header', id: 'topo-sim-summary' },
        el('h3', { text: r.unsaved ? 'Resultado (cambios sin guardar)' : `Resultado (versión ${r.version})` }),
        s.blockers ? toneBadge(`${s.blockers} error(es)`, 'danger') : toneBadge('Sin errores', 'ok'),
        s.warnings ? toneBadge(`${s.warnings} aviso(s)`, 'warn') : null,
      ),
      el('p', { class: 'field-hint', text: r.basis.runAt ? `Red actual: relevamiento del ${formatDateTime(r.basis.runAt)}, ${r.basis.devices} equipo(s), ${r.basis.currentSegments} segmento(s) actuales.` : `Red actual: sin relevamientos; ${r.basis.devices} equipo(s) y ${r.basis.currentSegments} segmento(s) declarados.` }),

      el('h3', { text: 'Segmentos' }),
      el('div', { class: 'table-wrap' }, el('table', { class: 'data-table', id: 'topo-sim-segments' }, el('thead', {}, el('tr', {}, ['Segmento', 'Subred', 'VLAN', 'Frente a hoy', 'Equipos (de dónde vienen)', 'Cambios'].map((t) => el('th', { scope: 'col', text: t })))), el('tbody', {}, segRows))),
      r.retired.length
        ? el('div', {}, el('p', { text: 'Subredes actuales que dejan de usarse o se reemplazan:' }), el('ul', { class: 'scope-list', id: 'topo-sim-retired' }, r.retired.map((x) => el('li', { text: `${x.cidr}${x.name ? ` (${x.name})` : ''}: ${x.devices} equipo(s) hoy; ${x.status === 'replaced' ? `se solapa con ${x.replacedBy.join(', ')}` : 'ningún segmento propuesto la usa'}.` }))))
        : null,

      el('h3', { text: 'Equipos' }),
      el('p', { id: 'topo-sim-devices-summary', text: `${r.devices.total} en el inventario: ${r.devices.stays} quedan en su subred, ${r.devices.moves.length} cambian de segmento (${r.devices.moves.filter((m) => m.readdress).length} de dirección) y ${r.devices.unassigned.length} sin asignar.` }),
      moveRows.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data-table', id: 'topo-sim-moves' }, el('thead', {}, el('tr', {}, ['Equipo', 'Tipo', 'Hoy', 'Propuesto', 'Cambia de dirección'].map((t) => el('th', { scope: 'col', text: t })))), el('tbody', {}, moveRows))) : null,
      r.devices.unassigned.length ? el('details', {}, el('summary', { text: `Sin asignar (${r.devices.unassigned.length})` }), el('ul', { class: 'scope-list' }, r.devices.unassigned.map((m) => el('li', { text: `${m.label} · ${labelOf(DEVICE_TYPE, m.type)}${m.from ? ` · hoy en ${m.from}` : ''}` })))) : null,

      el('h3', { text: 'Reglas' }),
      el('p', { text: `${r.rules.total} regla(s) propuestas: ${r.rules.toInternet} hacia Internet, ${r.rules.toGateway} hacia el gateway, ${r.rules.between} entre segmentos y ${r.rules.fromInternet} desde Internet. Las reglas que aplica hoy la red no se conocen: todo lo que no permite una regla quedará bloqueado.` }),

      el('h3', { text: 'Verificaciones antes de aceptar' }),
      checks.length ? el('ul', { class: 'finding-list', id: 'topo-sim-checks' }, checks.map(itemCard)) : el('p', { id: 'topo-sim-checks-empty', text: 'Sin errores ni avisos.' }),

      el('h3', { text: 'Impacto' }),
      r.impacts.length ? el('ul', { class: 'finding-list', id: 'topo-sim-impacts' }, r.impacts.map(itemCard)) : el('p', { id: 'topo-sim-impacts-empty', text: 'Sin advertencias de impacto con los datos disponibles.' }),

      el('details', {}, el('summary', { text: 'Limitaciones' }), el('ul', { class: 'scope-list' }, r.limitations.map((t) => el('li', { text: t })))),
    );
  }

  runBtn.addEventListener('click', async () => {
    const st = getState();
    const mine = ++seq;
    msg.replaceChildren();
    runBtn.disabled = true;
    try {
      const r = await api.topo.simulate(st.proposal.id, st.dirty ? { document: st.document } : { version: st.version });
      if (mine !== seq || signal.aborted) return;
      result = r;
      stale = false;
      staleHint.hidden = true;
      ack.checked = false;
      paintResult();
    } catch (err) {
      if (mine === seq) msg.replaceChildren(errorState(err, { title: 'No se pudo simular la propuesta' }));
    } finally {
      runBtn.disabled = false;
      paintAcceptance();
    }
  });
  ack.addEventListener('change', paintAcceptance);
  acceptBtn.addEventListener('click', async () => {
    const st = getState();
    acceptMsg.replaceChildren();
    try {
      await api.topo.acceptProposal(st.proposal.id, st.version, ack.checked);
      await onAccepted();
      acceptMsg.replaceChildren(infoAlert(`Versión ${st.version} aceptada`, el('p', { text: 'Quedó anotado en el registro de actividad. La red no se modificó.' })));
    } catch (err) {
      acceptMsg.replaceChildren(errorState(err, { title: 'No se pudo aceptar la versión' }));
    }
  });
  withdrawBtn.addEventListener('click', async () => {
    const st = getState();
    acceptMsg.replaceChildren();
    try {
      await api.topo.withdrawAcceptance(st.proposal.id);
      await onAccepted();
      acceptMsg.replaceChildren(infoAlert('Aceptación retirada', el('p', { text: 'La propuesta queda sin versión aceptada.' })));
    } catch (err) {
      acceptMsg.replaceChildren(errorState(err, { title: 'No se pudo retirar la aceptación' }));
    }
  });

  return {
    node,
    /** Propuesta o versión nueva: se descarta el resultado anterior. */
    reset() {
      seq++;
      result = null;
      stale = false;
      staleHint.hidden = true;
      ack.checked = false;
      msg.replaceChildren();
      out.replaceChildren();
      paintAcceptance();
    },
    /** La copia de trabajo cambió. */
    markStale() {
      if (result) {
        stale = true;
        staleHint.hidden = false;
      }
      paintAcceptance();
    },
    /** Después de aceptar o retirar: conserva el resultado. */
    refresh() {
      paintAcceptance();
    },
  };
}
