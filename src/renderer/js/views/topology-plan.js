/**
 * Pestaña "Plan de implementación" (fase 12, bloque 9, §3.8 y §5).
 *
 * - Genera el plan de la versión aceptada de una propuesta (el proceso principal vuelve a
 *   simularla) y lo muestra. El contenido llega ya armado en bloques (títulos, párrafos, listas,
 *   tablas), los mismos que se exportan a PDF y Markdown: lo que se ve es lo que se exporta.
 * - Exporta el plan (PDF, JSON, Markdown), la arquitectura (PDF, JSON, Markdown) y las tablas
 *   (inventario, VLAN, direccionamiento, matriz, hallazgos: CSV, JSON, PDF), con la opción de
 *   anonimizar. La ruta la elige el usuario en el diálogo del sistema.
 * Nada de esto modifica la red.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { formatDateTime } from '../lib/format.js';

const PLAN_FORMATS = [
  ['pdf', 'PDF'],
  ['markdown', 'Markdown (para editar)'],
  ['json', 'JSON'],
];
const TABLE_FORMATS = [
  ['csv-es', 'CSV (Excel en español)'],
  ['csv', 'CSV estándar'],
  ['json', 'JSON'],
  ['pdf', 'PDF'],
];
const EXPORTS = [
  ['architecture', 'Arquitectura (actual y propuesta)', 'optional'],
  ['inventory', 'Inventario de equipos', 'none'],
  ['findings', 'Hallazgos de seguridad', 'optional'],
  ['vlans', 'Tabla de VLAN', 'required'],
  ['addressing', 'Plan de direccionamiento', 'required'],
  ['matrix', 'Matriz de comunicación', 'required'],
  ['snmp-vlans', 'VLAN observadas (SNMP)', 'none'],
  ['snmp-links', 'Enlaces físicos (SNMP)', 'none'],
  ['snmp-capabilities', 'Capacidades de los equipos leídos (SNMP)', 'none'],
  ['snmp-interfaces', 'Interfaces de los equipos leídos (SNMP)', 'none'],
  ['discrepancies', 'Discrepancias entre fuentes (SNMP)', 'none'],
  ['fw-zones', 'Zonas de firewall (API)', 'none'],
  ['fw-policies', 'Políticas de firewall (API)', 'none'],
  ['guest-isolation', 'Aislamiento de invitados', 'none'],
  ['baseline', 'Línea base (equipos aprobados)', 'none'],
];

const options = (list, selected) => list.map(([value, text]) => el('option', { value, text, selected: value === selected }));

/** Dibuja los bloques del documento (los mismos del PDF y del Markdown). */
export function renderBlocks(blocks) {
  return blocks.map((b) => {
    if (b.h) return el(`h${Math.min(b.h + 1, 4)}`, { text: b.text });
    if (b.notice) return el('p', { class: 'plan-notice', text: b.notice });
    if (b.p !== undefined) return el('p', { text: b.p });
    if (b.list) return el('ul', { class: 'scope-list' }, b.list.map((t) => el('li', { text: t })));
    if (b.table) return el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' }, el('thead', {}, el('tr', {}, b.table.headers.map((t) => el('th', { scope: 'col', text: t })))), el('tbody', {}, b.table.rows.map((r) => el('tr', {}, r.map((c) => el('td', { class: 'wrap', text: c })))))));
    return null;
  });
}

/**
 * @param {{ signal: AbortSignal }} ctx
 * @returns {{ node: HTMLElement, load: (networkId: number|null) => Promise<void> }}
 */
export function createImplementationPanel({ signal }) {
  let networkId = null;
  let proposals = [];
  let plans = [];
  let current = null; // plan abierto

  /* ---------- Generar ---------- */
  const propSelect = el('select', { id: 'topo-impl-proposal', class: 'input topo-network-select' });
  const genBtn = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-impl-generate', text: 'Generar plan' });
  const genHint = el('p', { class: 'field-hint', id: 'topo-impl-gen-hint' });
  const genMsg = el('div', { role: 'alert' });
  const genSection = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-impl-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-impl-title', text: 'Plan de implementación' }), el('p', { text: 'Se genera a partir de la versión aceptada de una propuesta (Planificador → Simulación y aceptación). Es un documento para revisar: no modifica la red ni incluye comandos de configuración.' })),
    el('div', { class: 'form-actions form-actions-wrap' }, el('label', { for: 'topo-impl-proposal', text: 'Propuesta' }), propSelect, genBtn),
    genHint,
    genMsg,
  );

  /* ---------- Planes generados ---------- */
  const planSelect = el('select', { id: 'topo-impl-plans', class: 'input topo-network-select' });
  const planFormat = el('select', { id: 'topo-impl-plan-format', class: 'input input-inline' }, options(PLAN_FORMATS, 'pdf'));
  const planAnon = el('input', { type: 'checkbox', id: 'topo-impl-plan-anon' });
  const planExportBtn = el('button', { type: 'button', class: 'btn', id: 'topo-impl-plan-export', text: 'Exportar plan' });
  const planMsg = el('div', { role: 'alert' });
  const planView = el('div', { class: 'stack plan-view', id: 'topo-impl-view' });
  const plansSection = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-impl-plans-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-impl-plans-title', text: 'Planes generados' }), el('p', { text: 'Cada generación queda guardada tal como se generó; las siguientes no la cambian.' })),
    el('div', { class: 'form-actions form-actions-wrap' }, el('label', { for: 'topo-impl-plans', class: 'visually-hidden', text: 'Plan' }), planSelect),
    el('div', { class: 'form-actions form-actions-wrap' }, el('label', { for: 'topo-impl-plan-format', text: 'Formato' }), planFormat, el('label', { class: 'choice', for: 'topo-impl-plan-anon' }, planAnon, 'Anonimizar (sin MAC, nombres ni datos del cliente)'), planExportBtn),
    planMsg,
    planView,
  );

  /* ---------- Exportar datos ---------- */
  const expKind = el('select', { id: 'topo-exp-kind', class: 'input input-inline' }, options(EXPORTS.map(([k, t]) => [k, t]), 'architecture'));
  const expProposal = el('select', { id: 'topo-exp-proposal', class: 'input input-inline' });
  const expFormat = el('select', { id: 'topo-exp-format', class: 'input input-inline' });
  const expAnon = el('input', { type: 'checkbox', id: 'topo-exp-anon' });
  const expBtn = el('button', { type: 'button', class: 'btn', id: 'topo-exp-run', text: 'Exportar' });
  const expHint = el('p', { class: 'field-hint', id: 'topo-exp-hint' });
  const expMsg = el('div', { role: 'alert' });
  const expSection = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-exp-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-exp-title', text: 'Exportar datos' }), el('p', { text: 'Elija qué exportar y dónde guardarlo. Las tablas de VLAN, direccionamiento y matriz son de una propuesta (la versión aceptada o, si no hay, la última).' })),
    el(
      'div',
      { class: 'form-actions form-actions-wrap' },
      el('label', { for: 'topo-exp-kind', text: 'Qué' }),
      expKind,
      el('label', { for: 'topo-exp-proposal', text: 'Propuesta' }),
      expProposal,
      el('label', { for: 'topo-exp-format', text: 'Formato' }),
      expFormat,
    ),
    el('div', { class: 'form-actions form-actions-wrap' }, el('label', { class: 'choice', for: 'topo-exp-anon' }, expAnon, 'Anonimizar (sin MAC, nombres ni datos del cliente)'), expBtn),
    expHint,
    expMsg,
  );

  const node = el('div', { class: 'stack' }, genSection, plansSection, expSection);

  /* ---------- Pintado ---------- */
  function paintProposals() {
    const accepted = proposals.filter((p) => p.acceptedVersion && !p.archivedAt);
    propSelect.replaceChildren(...(accepted.length ? accepted.map((p) => el('option', { value: String(p.id), text: `${p.name} (versión aceptada: ${p.acceptedVersion})` })) : [el('option', { value: '', text: '— Ninguna propuesta aceptada —' })]));
    propSelect.disabled = genBtn.disabled = !accepted.length;
    genHint.textContent = accepted.length ? 'El plan se arma con el inventario de hoy: antes de generarlo se vuelve a simular la versión aceptada.' : proposals.length ? 'Ninguna propuesta tiene una versión aceptada. Simule y acepte una en el Planificador.' : 'Esta red no tiene propuestas. Cree una en el Planificador.';
    const keep = expProposal.value;
    expProposal.replaceChildren(el('option', { value: '', text: 'Sin propuesta' }), ...proposals.map((p) => el('option', { value: String(p.id), text: `${p.name} (v${p.acceptedVersion ?? p.lastVersion}${p.acceptedVersion ? ', aceptada' : ''})` })));
    const pick = proposals.find((p) => String(p.id) === keep) ?? proposals.find((p) => p.acceptedVersion) ?? proposals[0];
    expProposal.value = pick ? String(pick.id) : '';
    paintExportForm();
  }

  function paintExportForm() {
    const [kind, , needs] = EXPORTS.find(([k]) => k === expKind.value);
    const formats = kind === 'architecture' ? PLAN_FORMATS : TABLE_FORMATS;
    const keep = expFormat.value;
    expFormat.replaceChildren(...options(formats, formats.some(([f]) => f === keep) ? keep : formats[0][0]));
    expProposal.disabled = needs === 'none';
    const missing = needs === 'required' && !expProposal.value;
    expBtn.disabled = !networkId || missing;
    expHint.textContent = missing ? 'Esta tabla es de una propuesta: elija una.' : needs === 'none' ? (kind.startsWith('snmp-') ? 'Es de la red actual, según las lecturas SNMP; sin lecturas, la tabla queda vacía.' : kind === 'baseline' ? 'Los equipos aprobados de esta red (pestaña Cambios). La comparación entre relevamientos se exporta desde esa pestaña.' : 'El inventario es de la red actual.') : needs === 'optional' ? (expProposal.value ? 'Incluye la red actual y la propuesta elegida.' : 'Solo la red actual.') : '';
  }

  function paintPlans() {
    planSelect.replaceChildren(...(plans.length ? plans.map((p) => el('option', { value: String(p.id), text: `${formatDateTime(p.createdAt)} · ${p.proposalName} · versión ${p.version}` })) : [el('option', { value: '', text: '— Sin planes generados —' })]));
    planSelect.disabled = planExportBtn.disabled = planFormat.disabled = planAnon.disabled = !plans.length;
    if (current) planSelect.value = String(current.id);
  }

  async function openPlan(id) {
    planMsg.replaceChildren();
    if (!id) {
      current = null;
      planView.replaceChildren(el('p', { class: 'field-hint', text: 'Genere un plan para verlo aquí.' }));
      return;
    }
    current = await api.topo.getPlan(id);
    if (signal.aborted) return;
    planView.replaceChildren(el('p', { class: 'field-hint', id: 'topo-impl-view-meta', text: `Generado el ${formatDateTime(current.createdAt)} con V-RAPTOR ${current.appVersion}.` }), ...renderBlocks(current.blocks));
    paintPlans();
  }

  async function load(id) {
    networkId = id;
    genMsg.replaceChildren();
    expMsg.replaceChildren();
    if (!id) {
      proposals = [];
      plans = [];
      current = null;
      paintProposals();
      paintPlans();
      planView.replaceChildren();
      return;
    }
    try {
      [proposals, plans] = await Promise.all([api.topo.listProposals(id), api.topo.listPlans(id)]);
      if (signal.aborted || networkId !== id) return;
      paintProposals();
      if (!current || !plans.some((p) => p.id === current.id)) current = null;
      paintPlans();
      await openPlan(current?.id ?? plans[0]?.id ?? null);
    } catch (err) {
      genMsg.replaceChildren(errorState(err, { title: 'No se pudieron leer las propuestas y los planes' }));
    }
  }

  /* ---------- Acciones ---------- */
  genBtn.addEventListener('click', async () => {
    genMsg.replaceChildren();
    genBtn.disabled = true;
    try {
      const plan = await api.topo.generatePlan(Number(propSelect.value));
      plans = await api.topo.listPlans(networkId);
      current = null;
      await openPlan(plan.id);
      genMsg.replaceChildren(infoAlert('Plan generado', el('p', { text: `${plan.title}. Quedó en el registro de actividad.` })));
    } catch (err) {
      genMsg.replaceChildren(errorState(err, { title: 'No se pudo generar el plan' }));
    } finally {
      genBtn.disabled = !propSelect.value;
    }
  });
  planSelect.addEventListener('change', () => openPlan(Number(planSelect.value)).catch((err) => planMsg.replaceChildren(errorState(err, { title: 'No se pudo abrir el plan' }))));

  const exported = (slot, r) => slot.replaceChildren(r.saved ? infoAlert('Archivo guardado', el('p', { text: r.fileName })) : el('p', { class: 'field-hint', text: 'Exportación cancelada.' }));
  planExportBtn.addEventListener('click', async () => {
    planMsg.replaceChildren();
    planExportBtn.disabled = true;
    try {
      exported(planMsg, await api.topo.exportPlan(current.id, planFormat.value, planAnon.checked));
    } catch (err) {
      planMsg.replaceChildren(errorState(err, { title: 'No se pudo exportar el plan' }));
    } finally {
      planExportBtn.disabled = false;
    }
  });
  expKind.addEventListener('change', paintExportForm);
  expProposal.addEventListener('change', paintExportForm);
  expBtn.addEventListener('click', async () => {
    expMsg.replaceChildren();
    expBtn.disabled = true;
    const kind = expKind.value;
    const proposalId = expProposal.disabled || !expProposal.value ? null : Number(expProposal.value);
    try {
      const r = kind === 'architecture' ? await api.topo.exportArchitecture({ networkId, proposalId, version: null, format: expFormat.value, anonymize: expAnon.checked }) : await api.topo.exportTable({ networkId, kind, proposalId, version: null, format: expFormat.value, anonymize: expAnon.checked });
      exported(expMsg, r);
    } catch (err) {
      expMsg.replaceChildren(errorState(err, { title: 'No se pudo exportar' }));
    } finally {
      paintExportForm();
    }
  });

  paintProposals();
  paintPlans();
  return { node, load };
}
