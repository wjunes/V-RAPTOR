/**
 * Pestaña "Informe" de Topología (fase 14, bloque 14.5, §4): informe para el cliente.
 *
 * - El técnico elige las secciones, el período, las pruebas de Internet, LAN y diagnósticos
 *   (no están asociadas a una red: se eligen con casillas), escribe sus conclusiones y decide si
 *   anonimizar. La vista previa son los mismos bloques que el PDF y el Markdown.
 * - El borrador se guarda por red. De cada informe generado queda la fecha, el formato y el
 *   SHA-256 del archivo, no una copia. La ruta la elige el usuario en el diálogo del sistema.
 * Nada de esto modifica la red.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { formatDateTime } from '../lib/format.js';
import { renderBlocks } from './topology-plan.js';
import { check } from './topology-forms.js';

export const REPORT_SECTIONS = Object.freeze([
  ['summary', 'Resumen'],
  ['inventory', 'Inventario'],
  ['security', 'Seguridad'],
  ['changes', 'Cambios'],
  ['wifi', 'Wi-Fi'],
  ['performance', 'Rendimiento'],
  ['proposal', 'Propuesta'],
  ['conclusions', 'Conclusiones y recomendaciones del técnico'],
  ['methodology', 'Metodología y limitaciones'],
]);
const KINDS = [
  ['internet', 'Pruebas de Internet'],
  ['lan', 'Pruebas de red local (iperf3)'],
  ['diag', 'Diagnósticos de conectividad'],
];
const FORMATS = [
  ['pdf', 'PDF'],
  ['markdown', 'Markdown (para editar)'],
  ['json', 'JSON'],
];
const FORMAT_LABEL = Object.fromEntries(FORMATS);
const TEST_STATUS = { completed: 'completa', partial: 'parcial', failed: 'fallida', cancelled: 'cancelada', timeout: 'tiempo agotado' };

/**
 * @param {{ signal: AbortSignal }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createReportPanel({ signal }) {
  let networkId = null;
  let chosen = { internet: new Set(), lan: new Set(), diag: new Set() };
  let busy = false;
  let loadSeq = 0;

  const authorInfo = el('p', { class: 'field-hint', id: 'topo-rep-author' });
  const sectionChecks = REPORT_SECTIONS.map(([key, label]) => [key, check(`topo-rep-sec-${key}`, label, true)]);
  const fromInput = el('input', { id: 'topo-rep-from', class: 'input input-inline', type: 'date' });
  const toInput = el('input', { id: 'topo-rep-to', class: 'input input-inline', type: 'date' });
  const periodMsg = el('p', { class: 'field-error', role: 'alert' });
  const candidatesSlot = el('div', { id: 'topo-rep-candidates' });
  const conclusions = el('textarea', { id: 'topo-rep-conclusions', class: 'input', rows: '8', maxlength: '10000', 'aria-describedby': 'topo-rep-conclusions-hint' });
  const anon = check('topo-rep-anon', 'Anonimizar (nombres de la red, del cliente, de los equipos, SSID, BSSID y puntos de medición; sin «Elaborado por»)', false);
  const formatSelect = el('select', { id: 'topo-rep-format', class: 'input input-inline' }, FORMATS.map(([value, text]) => el('option', { value, text })));
  const saveBtn = el('button', { type: 'button', class: 'btn', id: 'topo-rep-save', text: 'Guardar borrador' });
  const previewBtn = el('button', { type: 'button', class: 'btn', id: 'topo-rep-preview', text: 'Vista previa' });
  const generateBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-rep-generate', text: 'Generar informe' });
  const msg = el('p', { class: 'field-hint', id: 'topo-rep-msg', role: 'status', 'aria-live': 'polite' });
  const previewSlot = el('div', { id: 'topo-rep-preview-view', class: 'plan-view' });
  const generatedSlot = el('div', { id: 'topo-rep-generated' });
  const body = el('div', { hidden: true });
  const empty = el('div');

  const node = el(
    'div',
    {},
    empty,
    body,
  );
  body.append(
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'topo-rep-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-rep-title', text: 'Informe para el cliente' }), el('p', { text: 'Junta en un documento lo medido en esta red: inventario, seguridad, cambios, Wi-Fi, rendimiento y propuesta. Cada sección dice de dónde salen los datos; una sección elegida sin datos se omite y el índice lo aclara.' })),
      authorInfo,
      el('fieldset', { class: 'choice-group report-block' }, el('legend', { text: 'Secciones' }), sectionChecks.map(([, c]) => c.node)),
      el(
        'div',
        { class: 'report-block', role: 'group', 'aria-labelledby': 'topo-rep-period-title' },
        el('h3', { id: 'topo-rep-period-title', text: 'Período' }),
        el('p', { class: 'field-hint', text: 'Limita los cambios y las pruebas al período (días de este equipo). Vacío: sin límite.' }),
        el('div', { class: 'form-actions' }, el('label', { for: 'topo-rep-from', text: 'Desde' }), fromInput, el('label', { for: 'topo-rep-to', text: 'Hasta' }), toInput),
        periodMsg,
      ),
      el('div', { class: 'report-block', role: 'group', 'aria-labelledby': 'topo-rep-tests-title' }, el('h3', { id: 'topo-rep-tests-title', text: 'Pruebas de rendimiento' }), el('p', { class: 'field-hint', text: 'Las pruebas no quedan asociadas a una red: marque las que se hicieron en esta. Solo entran las que están dentro del período.' }), candidatesSlot),
      el('div', { class: 'field' }, el('label', { for: 'topo-rep-conclusions', text: 'Conclusiones y recomendaciones del técnico' }), conclusions, el('span', { id: 'topo-rep-conclusions-hint', class: 'field-hint', text: 'Texto libre. Es lo único del informe que no sale de los datos, y se rotula así.' })),
      anon.node,
      el('div', { class: 'form-actions' }, saveBtn, previewBtn, el('label', { for: 'topo-rep-format', text: 'Formato' }), formatSelect, generateBtn),
      msg,
    ),
    el('section', { class: 'panel', 'aria-labelledby': 'topo-rep-prev-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-rep-prev-title', text: 'Vista previa' })), previewSlot),
    el('section', { class: 'panel', 'aria-labelledby': 'topo-rep-gen-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'topo-rep-gen-title', text: 'Informes generados' }), el('p', { text: 'Se registra la fecha, el formato, las opciones y el SHA-256 del archivo (para comprobar que no cambió), no una copia.' })), generatedSlot),
  );

  function readOptions() {
    return {
      sections: Object.fromEntries(sectionChecks.map(([key, c]) => [key, c.control.checked])),
      period: { from: fromInput.value || null, to: toInput.value || null },
      tests: Object.fromEntries(KINDS.map(([k]) => [k, [...chosen[k]]])),
      anonymize: anon.control.checked,
    };
  }
  const readConclusions = () => (conclusions.value.trim() ? conclusions.value : null);

  function periodError() {
    const { from, to } = readOptions().period;
    return from && to && from > to ? 'El comienzo del período es posterior al final.' : '';
  }

  function setBusy(b) {
    busy = b;
    for (const btn of [saveBtn, previewBtn, generateBtn]) btn.disabled = b;
  }

  function paintCandidates(candidates) {
    candidatesSlot.replaceChildren(
      ...KINDS.map(([kind, title]) => {
        const { items, total } = candidates[kind];
        const ids = new Set(items.map((x) => x.id));
        // Lo marcado que quedó fuera del período no se ofrece ni se envía.
        chosen[kind] = new Set([...chosen[kind]].filter((id) => ids.has(id)));
        const list = items.length
          ? el(
              'ul',
              { class: 'report-checks' },
              items.map((x) => {
                const c = check(`topo-rep-${kind}-${x.id}`, `${formatDateTime(x.startedAt)} · ${x.text}${x.status && x.status !== 'completed' ? ` (${TEST_STATUS[x.status] ?? x.status})` : ''}`, chosen[kind].has(x.id));
                c.control.addEventListener('change', () => {
                  if (c.control.checked) chosen[kind].add(x.id);
                  else chosen[kind].delete(x.id);
                });
                return el('li', {}, c.node);
              }),
            )
          : el('p', { class: 'field-hint', text: 'No hay pruebas de este tipo en el período.' });
        return el('div', { class: 'field' }, el('h4', { text: `${title}${total > items.length ? ` (las ${items.length} más recientes de ${total})` : ''}` }), list);
      }),
    );
  }

  function paintGenerated(list) {
    generatedSlot.replaceChildren(
      list.length
        ? el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table' },
              el('thead', {}, el('tr', {}, ['Fecha', 'Formato', 'Anonimizado', 'Secciones', 'SHA-256'].map((t) => el('th', { scope: 'col', text: t })))),
              el(
                'tbody',
                {},
                list.map((r) =>
                  el(
                    'tr',
                    {},
                    el('td', { text: formatDateTime(r.createdAt) }),
                    el('td', { text: FORMAT_LABEL[r.format] ?? r.format }),
                    el('td', { text: r.options?.anonymize ? 'Sí' : 'No' }),
                    el('td', { class: 'wrap', text: REPORT_SECTIONS.filter(([k]) => r.options?.sections?.[k]).map(([, t]) => t).join(', ') || '—' }),
                    el('td', { class: 'wrap mono', text: r.sha256 }),
                  ),
                ),
              ),
            ),
          )
        : el('p', { class: 'field-hint', text: 'Todavía no se generó ningún informe de esta red.' }),
    );
  }

  async function refreshCandidates() {
    const err = periodError();
    periodMsg.textContent = err;
    if (err) return;
    const seq = loadSeq;
    try {
      const c = await api.report.listCandidates(readOptions().period);
      if (signal.aborted || seq !== loadSeq) return;
      paintCandidates(c);
    } catch (e) {
      if (!signal.aborted) candidatesSlot.replaceChildren(errorState(e, { title: 'No se pudieron leer las pruebas' }));
    }
  }
  fromInput.addEventListener('change', refreshCandidates);
  toInput.addEventListener('change', refreshCandidates);

  /** Corre una acción con los datos del formulario; valida el período antes. */
  async function run(action) {
    if (busy || !networkId) return;
    const err = periodError();
    periodMsg.textContent = err;
    if (err) {
      fromInput.focus();
      return;
    }
    setBusy(true);
    msg.textContent = '';
    try {
      await action(readOptions(), readConclusions());
    } catch (e) {
      if (!signal.aborted) msg.replaceChildren(errorState(e));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  saveBtn.addEventListener('click', () =>
    run(async (options, text) => {
      await api.report.saveDraft(networkId, options, text);
      msg.textContent = 'Borrador guardado.';
    }),
  );
  previewBtn.addEventListener('click', () =>
    run(async (options, text) => {
      const r = await api.report.preview(networkId, options, text);
      if (signal.aborted) return;
      previewSlot.replaceChildren(...renderBlocks(r.blocks));
      msg.textContent = 'Vista previa actualizada (sin guardar el borrador).';
    }),
  );
  generateBtn.addEventListener('click', () =>
    run(async (options, text) => {
      const r = await api.report.generate(networkId, options, text, formatSelect.value);
      if (signal.aborted) return;
      if (!r.saved) {
        msg.textContent = 'Generación cancelada. El borrador quedó guardado.';
        return;
      }
      msg.textContent = `Informe guardado: ${r.fileName}. SHA-256: ${r.sha256}.`;
      paintGenerated(await api.report.listGenerated(networkId));
    }),
  );

  async function load(id) {
    networkId = id;
    const seq = ++loadSeq;
    if (!id) {
      body.hidden = true;
      empty.replaceChildren(infoAlert('Sin red elegida', 'Elija o registre una red para armar su informe.'));
      return;
    }
    empty.replaceChildren();
    try {
      const ctx = await api.report.getContext(id);
      if (signal.aborted || seq !== loadSeq) return;
      const o = ctx.options;
      for (const [key, c] of sectionChecks) c.control.checked = o.sections[key] !== false;
      fromInput.value = o.period.from ?? '';
      toInput.value = o.period.to ?? '';
      periodMsg.textContent = '';
      anon.control.checked = o.anonymize;
      conclusions.value = ctx.conclusions ?? '';
      chosen = Object.fromEntries(KINDS.map(([k]) => [k, new Set(o.tests[k] ?? [])]));
      authorInfo.textContent = ctx.author ? `Elaborado por: ${ctx.author} (se cambia en Configuración).` : 'Sin «Elaborado por»: se define en Configuración.';
      msg.textContent = ctx.draft ? `Borrador del ${formatDateTime(ctx.draft.updatedAt)}.` : '';
      paintCandidates(ctx.candidates);
      paintGenerated(ctx.generated);
      previewSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Pulse «Vista previa» para ver el informe con las opciones elegidas.' }));
      body.hidden = false;
    } catch (e) {
      if (signal.aborted || seq !== loadSeq) return;
      body.hidden = true;
      empty.replaceChildren(errorState(e, { title: 'No se pudo abrir el informe', onRetry: () => load(id) }));
    }
  }

  return { node, load };
}
