/**
 * Pestaña "Seguridad" (fase 12, bloque 7, §3.6).
 *
 * - Hallazgos de la red actual y de una versión de propuesta, cada uno con severidad, certeza,
 *   evidencias, impacto, recomendación y limitaciones. El usuario les asigna un estado (abierto,
 *   riesgo aceptado, resuelto, falso positivo), que se conserva al repetir el análisis.
 * - Discrepancias entre fuentes (fase 15, 15.6.3): la correlación entre equipos compara lo que
 *   informa cada uno; el usuario les da un estado (abierta, revisada, esperada, falsa) que se
 *   conserva por huella. Las esperadas y las falsas dejan de marcarse en el mapa y de dar hallazgos.
 * - Aislamiento de invitados (fase 15, 15.10.2): por segmento no confiable, las cuatro capas
 *   (configuración observada, inferida, política recomendada y prueba activa) y el resultado. Sin
 *   prueba activa nunca dice «aislado».
 * - Verificación de aislamiento: desde el segmento al que está conectado este equipo, un ping y
 *   una conexión TCP (sin enviar datos) a los destinos internos que indica el usuario. Exige
 *   autorización, como el relevamiento. No modifica ningún equipo.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { formatDateTime } from '../lib/format.js';
import { CERTAINTY, DISCREPANCY_KIND, DISCREPANCY_STATUS, EVIDENCE_SOURCE, FINDING_STATUS, GUEST_RESULT, ISOLATION_OUTCOME, ISOLATION_TRUST, SEVERITY, labelOf, toneOf } from '../lib/labels.js';
import { check, field, selectField, setError } from './topology-forms.js';

const RUN_STATUS = { completed: 'Completa', partial: 'Parcial', failed: 'Falló', cancelled: 'Cancelada', timeout: 'Tiempo agotado' };
const ACTIVE = new Set(['open', 'accepted']);
const ALARMING = new Set(['open', 'reviewed']);

/** Fuente de una de las dos versiones de una discrepancia: «snmp:10.0.0.2» → «SNMP de 10.0.0.2». */
export function discrepancySource(source) {
  if (typeof source !== 'string') return '—';
  if (source.startsWith('snmp:')) return `SNMP de ${source.slice(5)}`;
  return EVIDENCE_SOURCE[source] ?? source;
}

/**
 * Interpreta los destinos escritos por el usuario, uno por línea:
 *   192.168.1.1                → puertos por defecto
 *   192.168.1.10 22,443        → esos puertos
 *   192.168.1.10 22,443 # NAS  → con una etiqueta
 */
export function parseTargets(text, defaultPorts) {
  const targets = [];
  const errors = [];
  for (const [n, raw] of text.split('\n').entries()) {
    const [body, ...rest] = raw.split('#');
    const line = body.trim();
    if (!line) continue;
    const [ip, portText] = line.split(/\s+/, 2);
    let ports = defaultPorts;
    if (portText) {
      const list = portText.split(',').map((p) => p.trim()).filter(Boolean);
      if (!list.every((p) => /^\d{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535)) {
        errors.push(`Línea ${n + 1}: puertos no válidos («${portText}»).`);
        continue;
      }
      ports = [...new Set(list.map(Number))];
    }
    if (!/^[0-9A-Fa-f.:]+$/.test(ip)) {
      errors.push(`Línea ${n + 1}: «${ip}» no es una dirección IP.`);
      continue;
    }
    targets.push({ ip, label: rest.join('#').trim() || null, ports });
  }
  return { targets, errors };
}

/**
 * @param {{ signal: AbortSignal, initialRunning?: object|null, onBusyChange?: (busy: boolean) => void }} ctx
 */
export function createSecurityPanel({ signal, initialRunning = null, onBusyChange = () => {} }) {
  let networkId = null;
  let data = null;
  let rules = {};
  let jobId = initialRunning?.kind === 'isolation' ? initialRunning.jobId : null;
  let statusFilter = 'active';

  /* ---------- Hallazgos ---------- */
  function findingCard(f, onSaved) {
    const statusSel = el('select', { id: `topo-sec-st-${f.id}`, class: 'input input-inline' }, Object.entries(FINDING_STATUS).map(([k, t]) => el('option', { value: k, text: t, selected: k === f.status })));
    const note = el('input', { id: `topo-sec-note-${f.id}`, class: 'input', type: 'text', maxlength: 500, value: f.statusNote ?? '', placeholder: 'Nota (obligatoria para falso positivo)', autocomplete: 'off' });
    const save = el('button', { type: 'button', class: 'btn', text: 'Guardar estado' });
    const msg = el('div', { role: 'alert' });
    save.addEventListener('click', async () => {
      msg.replaceChildren();
      try {
        await api.topo.setFindingStatus(f.id, statusSel.value, note.value.trim() || null);
        await onSaved();
      } catch (err) {
        msg.replaceChildren(errorState(err, { title: 'No se pudo guardar el estado' }));
      }
    });
    return el(
      'li',
      { class: 'finding', dataset: { level: ['critical', 'high', 'medium'].includes(f.severity) ? 'warning' : 'info', rule: f.rule, severity: f.severity, fingerprint: f.fingerprint } },
      el(
        'div',
        { class: 'finding-head' },
        el('strong', { text: f.title }),
        ' ',
        toneBadge(`Severidad: ${labelOf(SEVERITY, f.severity)}`, toneOf(SEVERITY, f.severity)),
        ' ',
        toneBadge(labelOf(CERTAINTY, f.certainty), toneOf(CERTAINTY, f.certainty)),
        f.status !== 'open' ? toneBadge(FINDING_STATUS[f.status], 'neutral') : null,
      ),
      el('p', { class: 'field-hint', text: rules[f.rule] ?? f.rule }),
      el('p', { text: f.description }),
      el(
        'details',
        {},
        el('summary', { text: 'Evidencias, impacto y recomendación' }),
        el('ul', { class: 'scope-list' }, f.evidence.map((e) => el('li', { text: e }))),
        el('p', {}, el('strong', { text: 'Impacto: ' }), f.impact),
        el('p', {}, el('strong', { text: 'Recomendación: ' }), f.recommendation),
        el('p', {}, el('strong', { text: 'Limitaciones: ' }), f.limitations),
        f.statusNote ? el('p', {}, el('strong', { text: 'Nota: ' }), f.statusNote) : null,
        el('div', { class: 'form-actions form-actions-wrap' }, el('label', { for: `topo-sec-st-${f.id}`, text: 'Estado' }), statusSel, el('label', { for: `topo-sec-note-${f.id}`, class: 'visually-hidden', text: 'Nota del estado' }), note, save),
        msg,
      ),
    );
  }

  const summaryBadges = (s) =>
    el(
      'div',
      { class: 'form-actions form-actions-wrap', id: 'topo-sec-summary' },
      ['critical', 'high', 'medium', 'low', 'info'].map((k) => toneBadge(`${labelOf(SEVERITY, k)}: ${s[k]}`, s[k] ? toneOf(SEVERITY, k) : 'neutral')),
    );

  const currentSlot = el('section', { class: 'panel', 'aria-labelledby': 'topo-sec-cur-title' });
  const filterSel = selectField('topo-sec-filter', 'Mostrar', [
    ['active', 'Abiertos y aceptados'],
    ['open', 'Solo abiertos'],
    ['all', 'Todos'],
    ['closed', 'Resueltos y falsos positivos'],
  ]);
  filterSel.control.addEventListener('change', () => {
    statusFilter = filterSel.control.value;
    paintCurrent();
  });
  const show = (f) => (statusFilter === 'all' ? true : statusFilter === 'active' ? ACTIVE.has(f.status) : statusFilter === 'open' ? f.status === 'open' : !ACTIVE.has(f.status));

  function paintCurrent() {
    if (!data) return;
    const list = data.findings.filter(show);
    currentSlot.replaceChildren(
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-sec-cur-title', text: 'Hallazgos de la red actual' }), el('p', { text: 'Condiciones de riesgo según lo relevado, la segmentación y las verificaciones de aislamiento. La certeza indica cuánto está probado; la severidad, qué tan grave sería.' })),
      el('p', { class: 'field-hint', text: 'Abiertos y aceptados por severidad:' }),
      summaryBadges(data.summary.active),
      el('div', { class: 'form-row' }, filterSel.node),
      list.length
        ? el('ul', { class: 'finding-list', id: 'topo-sec-current' }, list.map((f) => findingCard(f, () => load(networkId))))
        : el('p', { id: 'topo-sec-current-empty', text: data.findings.length ? 'Ningún hallazgo con este filtro.' : data.analyzedRuns ? 'Sin hallazgos con los datos disponibles. Que no haya hallazgos no garantiza que la red sea segura.' : 'No hay relevamientos de esta red: releve la red para analizarla.' }),
      infoAlert('Limitaciones del análisis', el('ul', { class: 'scope-list' }, data.limitations.map((t) => el('li', { text: t })))),
    );
  }

  /* ---------- Discrepancias (fase 15, 15.6.3) ---------- */
  let discFilter = 'alarming';
  const discSlot = el('section', { class: 'panel', 'aria-labelledby': 'topo-sec-disc-title', id: 'topo-sec-disc' });
  const discFilterSel = selectField('topo-sec-disc-filter', 'Mostrar', [
    ['alarming', 'Abiertas y revisadas'],
    ['all', 'Todas'],
    ['closed', 'Esperadas y falsas'],
  ]);
  discFilterSel.control.addEventListener('change', () => {
    discFilter = discFilterSel.control.value;
    paintDiscrepancies();
  });
  const showDisc = (d) => (discFilter === 'all' ? true : discFilter === 'alarming' ? ALARMING.has(d.status) : !ALARMING.has(d.status));

  function discrepancyCard(d, i) {
    const id = `topo-sec-disc-${i}`;
    const statusSel = el('select', { id: `${id}-st`, class: 'input input-inline' }, Object.entries(DISCREPANCY_STATUS).map(([k, [t]]) => el('option', { value: k, text: t, selected: k === d.status })));
    const note = el('input', { id: `${id}-note`, class: 'input', type: 'text', maxlength: 500, value: d.note ?? '', placeholder: 'Nota (opcional)', autocomplete: 'off' });
    const save = el('button', { type: 'button', class: 'btn', text: 'Guardar estado' });
    const msg = el('div', { role: 'alert' });
    save.addEventListener('click', async () => {
      msg.replaceChildren();
      try {
        await api.topo.setDiscrepancyStatus(networkId, d.fingerprint, statusSel.value, note.value.trim() || null);
        await load(networkId);
      } catch (err) {
        msg.replaceChildren(errorState(err, { title: 'No se pudo guardar el estado' }));
      }
    });
    const side = (x) => el('li', {}, el('strong', { text: `${discrepancySource(x.source)}: ` }), x.value ?? '—', el('div', { class: 'field-hint', text: x.detail }));
    return el(
      'li',
      { class: 'finding', dataset: { level: ALARMING.has(d.status) ? 'warning' : 'info', kind: d.kind, fingerprint: d.fingerprint } },
      el('div', { class: 'finding-head' }, el('strong', { text: d.title }), ' ', toneBadge(labelOf(DISCREPANCY_STATUS, d.status), toneOf(DISCREPANCY_STATUS, d.status))),
      el('p', { class: 'field-hint', text: `${labelOf(DISCREPANCY_KIND, d.kind)} · lecturas del ${d.observedAt ? formatDateTime(d.observedAt) : '¿?'} o posteriores${d.devices?.length ? ` · ${d.devices.join(', ')}` : ''}` }),
      el('ul', { class: 'scope-list' }, side(d.a), side(d.b)),
      d.note ? el('p', {}, el('strong', { text: 'Nota: ' }), d.note) : null,
      d.statusUpdatedAt ? el('p', { class: 'field-hint', text: `Estado cambiado el ${formatDateTime(d.statusUpdatedAt)}.` }) : null,
      el('div', { class: 'form-actions form-actions-wrap' }, el('label', { for: `${id}-st`, text: 'Estado' }), statusSel, el('label', { for: `${id}-note`, class: 'visually-hidden', text: 'Nota del estado' }), note, save),
      msg,
    );
  }

  function paintDiscrepancies() {
    const all = data?.discrepancies ?? [];
    discSlot.hidden = !data;
    if (!data) return discSlot.replaceChildren();
    const header = (p) => el('div', { class: 'panel-header' }, el('h2', { id: 'topo-sec-disc-title', text: 'Discrepancias entre fuentes' }), p ? el('p', { text: p }) : null);
    if (!all.length) {
      discSlot.replaceChildren(header(null), el('p', { id: 'topo-sec-disc-empty', text: 'Sin discrepancias. Se evalúan solo con lecturas SNMP: entre las dos puntas de un enlace leídas, y entre lo que anuncian los vecinos LLDP o CDP, la tabla de reenvío y el inventario.' }));
      return;
    }
    const list = all.filter(showDisc);
    const open = all.filter((d) => ALARMING.has(d.status)).length;
    discSlot.replaceChildren(
      header('Datos que dos fuentes informan distinto: un vecino LLDP y la tabla de reenvío, las dos puntas de un enlace o el inventario. Marque cada una como revisada, esperada o falsa: las esperadas y las falsas dejan de marcarse en el mapa y no dan hallazgos.'),
      el('p', { class: 'field-hint', id: 'topo-sec-disc-count', text: `${all.length} discrepancia(s), ${open} abierta(s) o revisada(s).` }),
      el('div', { class: 'form-row' }, discFilterSel.node),
      list.length ? el('ul', { class: 'finding-list', id: 'topo-sec-disc-list' }, list.map((d) => discrepancyCard(d, all.indexOf(d)))) : el('p', { text: 'Ninguna discrepancia con este filtro.' }),
    );
  }

  /* ---------- Aislamiento de invitados (fase 15, 15.10.2) ---------- */
  const guestSlot = el('section', { class: 'panel', 'aria-labelledby': 'topo-sec-guest-title', id: 'topo-sec-guest' });
  const CERT_TEXT = { confirmed: 'confirmado', probable: 'probable', possible: 'posible' };

  function guestLayer(title, items, id) {
    return el(
      'div',
      { class: 'stack', dataset: { layer: id } },
      el('h3', { text: title }),
      items.length
        ? el(
            'ul',
            { class: 'scope-list' },
            items.map((x) =>
              el(
                'li',
                { dataset: { topic: x.topic } },
                x.tone ? toneBadge(x.tone === 'ok' ? 'Bien' : x.tone === 'danger' ? 'Riesgo' : 'Revisar', x.tone) : null,
                x.tone ? ' ' : null,
                x.text,
                x.certainty ? el('span', { class: 'field-hint', text: ` (${CERT_TEXT[x.certainty] ?? x.certainty})` }) : null,
                x.source ? el('span', { class: 'field-hint', text: ` · ${x.source}` }) : null,
                x.manual?.length ? el('span', { class: 'field-hint', text: ' · sin evaluar: objetos o NAT, revisar a mano' }) : null,
              ),
            ),
          )
        : el('p', { class: 'field-hint', text: 'Sin datos.' }),
    );
  }

  function guestCard(g) {
    const t = g.layers.test;
    const test = [
      { topic: 'test', text: t.text, source: t.done ? `autorizó: ${t.authorizedBy ?? '¿?'}` : null },
      ...(t.done && t.reached.length ? t.reached.map((x) => ({ topic: 'reached', text: `${x.ip}${x.label ? ` (${x.label})` : ''}${x.segment ? ` en ${x.segment}` : ''}: ${x.open.length ? `puertos ${x.open.join(', ')}` : 'respondió al ping'}.`, tone: 'danger' })) : []),
      ...t.dependencies,
    ];
    const go = el('button', { type: 'button', class: 'btn', text: 'Ir a la verificación de aislamiento' });
    go.addEventListener('click', () => {
      if (!isoOrigin.control.value.trim()) isoOrigin.control.value = g.segment.name ?? g.segment.cidr;
      isoTrust.control.value = 'untrusted';
      isoOrigin.control.focus();
    });
    return el(
      'li',
      { class: 'finding', dataset: { segment: g.segment.cidr, result: g.result.state, level: ['not-isolated', 'config-allows'].includes(g.result.state) ? 'warning' : 'info' } },
      el('div', { class: 'finding-head' }, el('strong', { text: `${g.segment.name ?? 'Segmento'} (${g.segment.cidr})${g.segment.vlan?.id ? ` · VLAN ${g.segment.vlan.id}` : ''}` }), ' ', toneBadge(labelOf(GUEST_RESULT, g.result.state), toneOf(GUEST_RESULT, g.result.state))),
      ...g.result.notes.map((n) => el('p', { class: 'field-hint', text: n })),
      el(
        'details',
        { open: ['not-isolated', 'config-allows', 'mismatch'].includes(g.result.state) },
        el('summary', { text: 'Las cuatro capas' }),
        guestLayer('Configuración observada', g.layers.observed, 'observed'),
        guestLayer('Configuración inferida', g.layers.inferred, 'inferred'),
        guestLayer('Política recomendada', g.layers.recommended, 'recommended'),
        guestLayer('Prueba activa', test, 'test'),
        el('div', { class: 'form-actions' }, go),
      ),
    );
  }

  function paintGuest() {
    guestSlot.hidden = !data;
    if (!data) return guestSlot.replaceChildren();
    const gi = data.guestIsolation ?? { segments: [], limitations: [] };
    guestSlot.replaceChildren(
      el('div', { class: 'panel-header' }, el('h2', { id: 'topo-sec-guest-title', text: 'Aislamiento de invitados' }), el('p', { text: 'Por cada segmento no confiable, cuatro capas separadas: lo leído de los equipos, lo que se deduce, lo que se recomienda y la prueba activa. Sin prueba activa nunca se afirma que esté aislado.' })),
      gi.segments.length
        ? el('ul', { class: 'finding-list', id: 'topo-sec-guest-list' }, gi.segments.map(guestCard))
        : el('p', { id: 'topo-sec-guest-empty', text: 'Ningún segmento tiene un uso no confiable. Indique en la pestaña Segmentación cuál es el de invitados (uso «Invitados» u otro perfil no confiable).' }),
      gi.limitations.length ? infoAlert('Limitaciones', el('ul', { class: 'scope-list' }, gi.limitations.map((x) => el('li', { text: x })))) : null,
    );
  }

  /* ---------- Propuesta ---------- */
  const proposalSelect = el('select', { id: 'topo-sec-proposal', class: 'input topo-network-select' });
  const proposalSlot = el('div', {});
  const proposalSection = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-sec-prop-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-sec-prop-title', text: 'Hallazgos de una propuesta' }), el('p', { text: 'Se analiza la última versión de la propuesta: reglas, perfiles, asignación de equipos y direccionamiento. Lo que dice el documento está confirmado; si se cumple en la red, se verá al implementarla.' })),
    el('div', { class: 'form-actions' }, el('label', { for: 'topo-sec-proposal', class: 'visually-hidden', text: 'Propuesta' }), proposalSelect),
    proposalSlot,
  );
  async function paintProposal() {
    const id = Number(proposalSelect.value);
    if (!id) return proposalSlot.replaceChildren(el('p', { text: 'Sin propuestas: créelas en la pestaña Planificador.' }));
    try {
      const r = await api.topo.getProposalSecurity(id, null);
      if (signal.aborted) return;
      proposalSlot.replaceChildren(
        el('p', { class: 'field-hint', text: `Versión ${r.version} de «${r.proposal.name}»${r.validationOk ? '' : ' · El plan tiene errores de validación (ver Planificador).'}` }),
        summaryBadges(r.summary.bySeverity),
        r.findings.length ? el('ul', { class: 'finding-list', id: 'topo-sec-prop-list' }, r.findings.map((f) => findingCard(f, paintProposal))) : el('p', { id: 'topo-sec-prop-empty', text: 'Sin hallazgos en esta versión.' }),
      );
    } catch (err) {
      proposalSlot.replaceChildren(errorState(err, { title: 'No se pudo analizar la propuesta' }));
    }
  }
  proposalSelect.addEventListener('change', paintProposal);

  /* ---------- Verificación de aislamiento ---------- */
  const isoOrigin = field('topo-iso-origin', 'Segmento al que está conectado este equipo', { maxLength: 80, required: true, placeholder: 'p. ej. Wi-Fi de invitados' });
  const isoTrust = selectField('topo-iso-trust', 'Confianza de ese segmento', Object.entries(ISOLATION_TRUST), { hint: 'Define la severidad si un destino responde: alta desde una red no confiable.' });
  const isoTargets = field('topo-iso-targets', 'Destinos internos', { multiline: true, rows: 5, maxLength: 4000, placeholder: '192.168.1.1\n192.168.10.5 22,443 # servidor de archivos', hint: 'Uno por línea: dirección IP, opcionalmente los puertos separados por comas y una etiqueta después de «#». Solo direcciones privadas.' });
  const isoPorts = field('topo-iso-ports', 'Puertos por defecto', { maxLength: 120, value: '22, 53, 80, 443, 445, 3389, 8080, 8443' });
  const isoIcmp = check('topo-iso-icmp', 'Además, un ping a cada destino', true);
  const isoBy = field('topo-iso-auth-by', 'Autorizado por', { maxLength: 120, required: true });
  const isoNote = field('topo-iso-auth-note', 'Nota de la autorización (opcional)', { maxLength: 500 });
  const isoOk = check('topo-iso-auth-ok', 'Confirmo que tengo autorización para probar estas conexiones en esta red.', false);
  const isoSuggest = el('button', { type: 'button', class: 'btn', text: 'Agregar destinos sugeridos' });
  const isoStart = el('button', { type: 'button', class: 'btn btn-primary', id: 'topo-iso-start', text: 'Iniciar verificación' });
  const isoCancel = el('button', { type: 'button', class: 'btn', id: 'topo-iso-cancel', text: 'Cancelar', hidden: true });
  const isoBar = el('progress', { max: '100', value: '0', 'aria-label': 'Progreso de la verificación' });
  const isoStage = el('p', { class: 'field-hint', 'aria-live': 'polite' });
  const isoLive = el('div', { class: 'stack', hidden: true }, isoStage, isoBar);
  const isoMsg = el('div', { role: 'alert' });
  const isoWhere = el('p', { class: 'field-hint', id: 'topo-iso-where' });
  const runsSlot = el('div', {});

  isoSuggest.addEventListener('click', () => {
    const have = new Set(parseTargets(isoTargets.control.value, []).targets.map((t) => t.ip));
    const add = (data?.suggestions ?? []).filter((s) => !have.has(s.ip)).map((s) => `${s.ip}${s.label || s.type ? ` # ${[s.label, s.critical ? 'crítico' : s.type].filter(Boolean).join(', ')}` : ''}`);
    if (!add.length) return isoMsg.replaceChildren(infoAlert('Sin sugerencias nuevas', el('p', { text: 'No hay gateways, servidores, equipos de infraestructura ni equipos críticos en el inventario que no estén ya en la lista.' })));
    isoTargets.control.value = [isoTargets.control.value.trim(), ...add].filter(Boolean).join('\n');
  });

  const setIsoRunning = (on, { notify = true } = {}) => {
    isoStart.hidden = on;
    isoCancel.hidden = !on;
    isoLive.hidden = !on;
    for (const c of [isoOrigin.control, isoTrust.control, isoTargets.control, isoPorts.control, isoIcmp.control, isoBy.control, isoNote.control, isoOk.control, isoSuggest]) c.disabled = on;
    if (notify) onBusyChange(on);
  };

  isoStart.addEventListener('click', async () => {
    isoMsg.replaceChildren();
    const problems = [];
    const label = isoOrigin.control.value.trim();
    setError(isoOrigin, label ? null : 'Indique el segmento.');
    if (!label) problems.push('Indique a qué segmento está conectado este equipo.');
    const portList = isoPorts.control.value.split(',').map((p) => p.trim()).filter(Boolean);
    const portsOk = portList.length > 0 && portList.every((p) => /^\d{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535);
    setError(isoPorts, portsOk ? null : 'Indique puertos entre 1 y 65535, separados por comas.');
    if (!portsOk) problems.push('Revise los puertos por defecto.');
    const parsed = parseTargets(isoTargets.control.value, [...new Set(portList.map(Number))]);
    problems.push(...parsed.errors);
    if (!parsed.targets.length && !parsed.errors.length) problems.push('Indique al menos un destino.');
    const by = isoBy.control.value.trim();
    setError(isoBy, by ? null : 'Indique quién autorizó la verificación.');
    if (!by) problems.push('Indique quién autorizó la verificación.');
    if (!isoOk.control.checked) problems.push('Confirme que tiene autorización.');
    setError(isoTargets, parsed.errors.length ? parsed.errors[0] : null);
    if (problems.length) return isoMsg.replaceChildren(errorState({ message: problems.join(' ') }, { title: 'Faltan datos para iniciar' }));
    try {
      isoStage.textContent = 'Iniciando…';
      isoBar.value = '0';
      ({ jobId } = await api.topo.startIsolation({ networkId, origin: { label, trust: isoTrust.control.value }, targets: parsed.targets, icmp: isoIcmp.control.checked, authorization: { by, note: isoNote.control.value.trim() || null, confirmed: true } }));
      setIsoRunning(true);
      isoCancel.focus();
    } catch (err) {
      isoMsg.replaceChildren(errorState(err, { title: 'No se pudo iniciar la verificación' }));
    }
  });
  isoCancel.addEventListener('click', () => jobId && api.topo.cancel(jobId));

  const unsubscribe = api.topo.onEvent((e) => {
    if (signal.aborted || e.kind !== 'isolation' || (jobId && e.jobId !== jobId)) return;
    if (e.type === 'progress') {
      isoStage.textContent = `Probando conexiones · ${e.data.done} de ${e.data.total}`;
      isoBar.value = e.data.total ? String(Math.round((e.data.done / e.data.total) * 100)) : '0';
    } else if (e.type === 'finished') {
      jobId = null;
      setIsoRunning(false);
      isoMsg.replaceChildren(e.error && e.status !== 'cancelled' ? errorState(e.error, { title: 'La verificación terminó con error' }) : infoAlert(`Verificación ${RUN_STATUS[e.status]?.toLowerCase() ?? e.status}`, el('p', { text: 'Los resultados están abajo y los hallazgos de la red actual se actualizaron.' })));
      if (networkId === e.networkId) load(networkId);
      isoStart.focus();
    }
  });
  signal.addEventListener('abort', unsubscribe);

  function runTable(run) {
    return el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table', dataset: { runId: String(run.id) } },
        el('caption', { class: 'visually-hidden', text: `Resultados de la verificación del ${formatDateTime(run.startedAt)}` }),
        el('thead', {}, el('tr', {}, ['Destino', 'Ping', 'Puertos'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          run.results.map((t) =>
            el(
              'tr',
              {},
              el('th', { scope: 'row', class: 'wrap' }, el('span', { class: 'mono', text: t.ip }), t.label ? el('div', { class: 'field-hint', text: t.label }) : null),
              el('td', { text: t.ping ? (t.ping.reply ? `Respondió${t.ping.timeMs != null ? ` (${Math.round(t.ping.timeMs)} ms)` : ''}` : t.ping.error ? 'Error del ping' : 'Sin respuesta') : 'No se probó' }),
              el('td', { class: 'wrap' }, t.tcp.length ? t.tcp.map((p) => el('span', { class: 'iso-port' }, toneBadge(`${p.port}: ${labelOf(ISOLATION_OUTCOME, p.outcome)}`, toneOf(ISOLATION_OUTCOME, p.outcome)), ' ')) : '—'),
            ),
          ),
        ),
      ),
    );
  }

  function paintRuns() {
    const runs = data?.isolationRuns ?? [];
    runsSlot.replaceChildren(
      el('h3', { text: `Verificaciones anteriores (${runs.length})` }),
      runs.length
        ? el(
            'div',
            { class: 'stack', id: 'topo-iso-runs' },
            runs.slice(0, 10).map((r, i) =>
              el(
                'details',
                { open: i === 0, dataset: { runId: String(r.id) } },
                el('summary', { text: `${formatDateTime(r.startedAt)} · desde «${r.origin.label}» (${ISOLATION_TRUST[r.origin.trust]?.split(' (')[0] ?? r.origin.trust}) · ${RUN_STATUS[r.status] ?? r.status} · ${r.probes} de ${r.total} pruebas` }),
                el('p', { class: 'field-hint', text: `Este equipo estaba en ${r.origin.subnets?.join(', ') || 'una subred no registrada'}${r.origin.gateways?.length ? `, gateway ${r.origin.gateways.join(', ')}` : ''}. Autorizó: ${r.authorizedBy}.` }),
                runTable(r),
              ),
            ),
          )
        : el('p', { text: 'Todavía no se hizo ninguna verificación en esta red.' }),
    );
  }

  const isoSection = el(
    'section',
    { class: 'panel', 'aria-labelledby': 'topo-iso-title', id: 'topo-iso' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'topo-iso-title', text: 'Verificación de aislamiento' }), el('p', { text: 'Conecte este equipo al segmento que debería estar aislado (por ejemplo, la red de invitados) e indique destinos internos: gateways, servidores, equipos de gestión. Se intenta un ping y una conexión TCP a cada puerto, sin enviar datos. Si un destino responde, el aislamiento no es efectivo: es la única forma de confirmarlo desde un solo equipo.' })),
    isoWhere,
    el('div', { class: 'form-row' }, isoOrigin.node, isoTrust.node),
    isoTargets.node,
    el('div', { class: 'form-actions form-actions-wrap' }, isoSuggest),
    el('div', { class: 'form-row' }, isoPorts.node),
    isoIcmp.node,
    el('h3', { text: 'Autorización' }),
    el('p', { class: 'field-hint', text: 'Estas conexiones pueden disparar alertas en un firewall o IDS. La autorización queda registrada.' }),
    el('div', { class: 'form-row' }, isoBy.node, isoNote.node),
    isoOk.node,
    el('div', { class: 'form-actions' }, isoStart, isoCancel),
    isoLive,
    isoMsg,
    runsSlot,
    infoAlert(
      'Cómo leer el resultado',
      el(
        'ul',
        { class: 'scope-list' },
        el('li', { text: '«Abierto» o ping respondido: el destino es alcanzable desde este segmento (confirmado).' }),
        el('li', { text: '«Cerrado (respondió)»: alguien respondió; puede ser el destino o un firewall que rechaza.' }),
        el('li', { text: '«Sin respuesta»: bloqueado o destino apagado. Para distinguirlo, repita la prueba desde un segmento interno: si desde ahí responde, el bloqueo queda confirmado.' }),
        el('li', { text: 'En el gateway del propio segmento, DNS y ping son esperables y no cuentan como falta de aislamiento.' }),
      ),
    ),
  );

  const node = el('div', { class: 'stack' }, currentSlot, discSlot, guestSlot, proposalSection, isoSection);

  async function load(id) {
    networkId = id;
    if (!networkId) {
      data = null;
      currentSlot.replaceChildren(el('p', { text: 'Registre o elija una red en la parte superior.' }));
      paintDiscrepancies();
      paintGuest();
      proposalSelect.replaceChildren();
      proposalSlot.replaceChildren();
      runsSlot.replaceChildren();
      isoStart.disabled = true;
      return;
    }
    isoStart.disabled = false;
    try {
      const [sec, proposals, scopes] = await Promise.all([api.topo.getSecurity(networkId), api.topo.listProposals(networkId), api.topo.suggestScopes().catch(() => [])]);
      if (signal.aborted || id !== networkId) return;
      data = sec;
      rules = sec.rules;
      isoWhere.textContent = scopes.length ? `Este equipo está conectado ahora a: ${scopes.map((s) => `${s.cidr} (${s.interfaceName})`).join(', ')}.` : 'No se detectaron subredes IPv4 activas en este equipo.';
      paintCurrent();
      paintDiscrepancies();
      paintGuest();
      paintRuns();
      const keep = Number(proposalSelect.value);
      const active = proposals.filter((p) => !p.archivedAt);
      proposalSelect.replaceChildren(...(active.length ? active.map((p) => el('option', { value: String(p.id), text: `${p.name} (v${p.lastVersion})`, selected: p.id === keep })) : [el('option', { value: '', text: '— Sin propuestas —' })]));
      proposalSelect.disabled = !active.length;
      await paintProposal();
    } catch (err) {
      currentSlot.replaceChildren(errorState(err, { title: 'No se pudo analizar la seguridad de la red' }));
    }
  }

  if (jobId) setIsoRunning(true, { notify: false }); // la vista ya lo sabe por getState
  return { node, load };
}
