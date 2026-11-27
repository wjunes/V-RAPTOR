/**
 * Diagnóstico de conectividad: ping, traceroute, DNS, TCP, HTTP(S) y diagnóstico guiado.
 * Todas las pruebas son a un único destino, cancelables y se guardan en este equipo.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { metricCard, toneBadge } from '../components/metric-card.js';
import { formatDateTime, formatMs } from '../lib/format.js';
import { os } from '../lib/platform.js';
import { TEST_STATUS, labelOf, toneOf } from '../lib/labels.js';

const OUTCOME = Object.freeze({ ok: ['Correcto', 'ok'], warn: ['Advertencia', 'warn'], fail: ['Falla', 'danger'] });
const TOOL_LABEL = Object.freeze({ guided: 'Diagnóstico guiado', ping: 'Ping', traceroute: 'Traceroute', dns: 'DNS', tcp: 'Conexión TCP', http: 'HTTP(S)' });
const waitHint = () => `Entre 200 y 5000.${os().isWindows ? '' : ' El sistema usa segundos enteros: se redondea hacia arriba.'}`;
const ms = (v) => (v === null || v === undefined ? '—' : `${formatMs(v)} ms`);

/* ---------- Campos ---------- */

function input(id, label, value, { hint, inputmode, placeholder } = {}) {
  const control = el('input', { id, class: 'input', type: 'text', autocomplete: 'off', value, inputmode, placeholder, 'aria-describedby': `${id}-hint ${id}-error` });
  const error = el('span', { id: `${id}-error`, class: 'field-error' });
  return { node: el('div', { class: 'field' }, el('label', { for: id, text: label }), control, el('span', { id: `${id}-hint`, class: 'field-hint', text: hint ?? '' }), error), control, error };
}

function select(id, label, options, value) {
  const control = el('select', { id, class: 'input' }, options.map(([v, t]) => el('option', { value: v, selected: v === value, text: t })));
  return { node: el('div', { class: 'field' }, el('label', { for: id, text: label }), control), control };
}

const readText = (f, label) => {
  const v = f.control.value.trim();
  f.error.textContent = v ? '' : `Indique ${label}.`;
  f.control.setAttribute('aria-invalid', String(!v));
  return v || null;
};

const readInt = (f, min, max, label) => {
  const raw = f.control.value.trim();
  const ok = /^\d+$/.test(raw) && Number(raw) >= min && Number(raw) <= max;
  f.error.textContent = ok ? '' : `${label}: entre ${min} y ${max}.`;
  f.control.setAttribute('aria-invalid', String(!ok));
  return ok ? Number(raw) : null;
};

/* ---------- Herramientas ---------- */

const TOOLS = {
  guided: {
    intro: 'Comprueba la conexión paso a paso: adaptador, gateway, DNS, salida a Internet y acceso web. Indica en qué nivel está el problema.',
    form: () => ({ nodes: [], read: () => ({}) }),
    live: (list, d) => d.kind === 'step' && list.append(stepItem(d.step)),
    result: (r) => [
      el('ol', { class: 'step-list' }, r.steps.map(stepItem)),
      infoAlert('Conclusión', el('p', { text: r.conclusion })),
    ],
  },
  ping: {
    intro: 'Envía ecos ICMP al destino y mide el tiempo de respuesta. Que un equipo no responda al ping no significa que esté fuera de servicio.',
    form() {
      const host = input('d-ping-host', 'Destino (IP o nombre)', '', { placeholder: 'p. ej. 192.168.0.1 o www.ejemplo.com' });
      const count = input('d-ping-count', 'Cantidad de ecos', '4', { inputmode: 'numeric', hint: 'Entre 1 y 100 (uno por segundo).' });
      const wait = input('d-ping-wait', 'Espera por eco (ms)', '1000', { inputmode: 'numeric', hint: waitHint() });
      return {
        nodes: [el('div', { class: 'form-row' }, host.node, count.node, wait.node)],
        read: () => {
          const h = readText(host, 'el destino');
          const c = readInt(count, 1, 100, 'Cantidad');
          const w = readInt(wait, 200, 5000, 'Espera');
          return h && c && w ? { host: h, count: c, timeoutMs: w } : null;
        },
      };
    },
    live: (list, d) => d.kind === 'ping' && list.append(el('li', { text: d.probe.reply ? `Eco ${d.probe.seq}: ${d.probe.lessThan ? '<1' : formatMs(d.probe.timeMs)} ms${d.probe.ttl ? ` · TTL ${d.probe.ttl}` : ''}` : `Eco ${d.probe.seq}: sin respuesta${d.probe.from ? ` (informado por ${d.probe.from})` : ''}` })),
    result: (r) => [
      el(
        'div',
        { class: 'grid' },
        metricCard({ label: 'Respuestas', source: 'measured', value: `${r.summary.received} de ${r.summary.sent}`, textValue: true, note: `Destino: ${r.target}` }),
        metricCard({ label: 'Pérdida', source: 'measured', value: formatMs(r.summary.lossPercent), unit: '%' }),
        metricCard({ label: 'Tiempo medio', source: 'measured', value: r.summary.avgMs === null ? null : formatMs(r.summary.avgMs), unit: 'ms', reason: 'Sin respuestas', note: r.summary.minMs !== null ? `Mín. ${ms(r.summary.minMs)} · máx. ${ms(r.summary.maxMs)}` : null }),
        metricCard({ label: 'Jitter', source: 'measured', value: r.summary.jitterMs === null ? null : formatMs(r.summary.jitterMs), unit: 'ms', reason: 'Insuficientes respuestas', note: 'Variación media entre respuestas consecutivas.' }),
      ),
    ],
  },
  traceroute: {
    intro: 'Muestra los equipos (saltos) por los que pasa el tráfico hasta el destino. Los saltos que no responden (*) son habituales.',
    form() {
      const host = input('d-tr-host', 'Destino (IP o nombre)', '', { placeholder: 'p. ej. 8.8.8.8' });
      const hops = input('d-tr-hops', 'Saltos máximos', '20', { inputmode: 'numeric', hint: 'Entre 1 y 30.' });
      const wait = input('d-tr-wait', 'Espera por sonda (ms)', '1000', { inputmode: 'numeric', hint: waitHint() });
      return {
        nodes: [el('div', { class: 'form-row' }, host.node, hops.node, wait.node)],
        read: () => {
          const h = readText(host, 'el destino');
          const m = readInt(hops, 1, 30, 'Saltos');
          const w = readInt(wait, 200, 5000, 'Espera');
          return h && m && w ? { host: h, maxHops: m, timeoutMs: w } : null;
        },
      };
    },
    live: (list, d) => d.kind === 'hop' && list.append(el('li', { text: hopText(d.hop) })),
    result: (r) => [hopTable(r.hops)],
  },
  dns: {
    intro: 'Resuelve un nombre con el sistema o consulta un tipo de registro a un servidor DNS concreto.',
    form() {
      const name = input('d-dns-name', 'Nombre', '', { placeholder: 'p. ej. www.ejemplo.com' });
      const type = select('d-dns-type', 'Consulta', [['system', 'Resolución del sistema (como las aplicaciones)'], ['A', 'Registro A (IPv4)'], ['AAAA', 'Registro AAAA (IPv6)'], ['CNAME', 'CNAME'], ['MX', 'MX (correo)'], ['TXT', 'TXT'], ['NS', 'NS']], 'system');
      const server = input('d-dns-server', 'Servidor DNS (opcional)', '', { placeholder: 'p. ej. 1.1.1.1', hint: `Vacío: los configurados en ${os().name}. No aplica a la resolución del sistema.` });
      return {
        nodes: [el('div', { class: 'form-row' }, name.node, type.node, server.node)],
        read: () => {
          const n = readText(name, 'el nombre');
          const s = server.control.value.trim() || null;
          return n ? { name: n, type: type.control.value, server: type.control.value === 'system' ? null : s } : null;
        },
      };
    },
    live: () => {},
    result: (r) => [
      el(
        'dl',
        { class: 'kv' },
        el('dt', { text: 'Método' }),
        el('dd', { text: r.method === 'getaddrinfo' ? 'Resolución del sistema (getaddrinfo: incluye archivo hosts y caché)' : `Consulta DNS directa (${r.type})` }),
        el('dt', { text: 'Servidores' }),
        el('dd', { text: r.servers.join(', ') || '—' }),
        el('dt', { text: 'Tiempo' }),
        el('dd', { text: ms(r.timeMs) }),
        el('dt', { text: 'Resultado' }),
        el('dd', {}, r.records.length ? el('ul', { class: 'plain-list' }, r.records.map((x) => el('li', { text: x }))) : (r.error?.message ?? 'Sin registros')),
      ),
    ],
  },
  tcp: {
    intro: 'Comprueba si un servicio acepta conexiones en un puerto. Distingue puerto cerrado, filtrado por firewall y destino inaccesible.',
    form() {
      const host = input('d-tcp-host', 'Destino (IP o nombre)', '', { placeholder: 'p. ej. 192.168.0.10' });
      const port = input('d-tcp-port', 'Puerto', '443', { inputmode: 'numeric', hint: 'Un único puerto.' });
      const attempts = input('d-tcp-n', 'Intentos', '3', { inputmode: 'numeric', hint: 'Entre 1 y 10.' });
      const wait = input('d-tcp-wait', 'Espera (ms)', '3000', { inputmode: 'numeric', hint: 'Entre 500 y 10000.' });
      return {
        nodes: [el('div', { class: 'form-row' }, host.node, port.node, attempts.node, wait.node)],
        read: () => {
          const h = readText(host, 'el destino');
          const p = readInt(port, 1, 65535, 'Puerto');
          const a = readInt(attempts, 1, 10, 'Intentos');
          const w = readInt(wait, 500, 10000, 'Espera');
          return h && p && a && w ? { host: h, port: p, attempts: a, timeoutMs: w } : null;
        },
      };
    },
    live: (list, d) => d.kind === 'attempt' && list.append(el('li', { text: attemptText(d.attempt) })),
    result: (r) => [
      el('div', { class: 'grid' }, metricCard({ label: 'Conexiones establecidas', source: 'measured', value: `${r.connected} de ${r.attempts.length}`, textValue: true, note: `${r.ip}:${r.port}` }), metricCard({ label: 'Tiempo de conexión (mediana)', source: 'measured', value: r.medianMs === null ? null : formatMs(r.medianMs), unit: 'ms', reason: 'Sin conexiones' })),
      el('ul', { class: 'plain-list' }, r.attempts.map((a) => el('li', { text: attemptText(a) }))),
    ],
  },
  http: {
    intro: 'Pide una página web y mide cada fase: resolución, conexión, TLS y primer byte. No sigue redirecciones; las informa.',
    form() {
      const url = input('d-http-url', 'URL', 'https://', { placeholder: 'https://www.ejemplo.com/' });
      return {
        nodes: [el('div', { class: 'form-row form-row-wide' }, url.node)],
        read: () => {
          const u = url.control.value.trim();
          const ok = /^https?:\/\/[^/\s]+/i.test(u);
          url.error.textContent = ok ? '' : 'Indique una URL que empiece con http:// o https://.';
          return ok ? { url: u } : null;
        },
      };
    },
    live: () => {},
    result: (r) =>
      r.outcome !== 'response'
        ? []
        : [
            el('div', { class: 'grid' }, metricCard({ label: 'Respuesta', source: 'measured', value: `${r.httpStatus} ${r.statusText}`.trim(), textValue: true, note: r.remote ? `Servidor ${r.remote}` : null }), metricCard({ label: 'Primer byte', source: 'measured', value: formatMs(r.timings.ttfbMs), unit: 'ms' })),
            el(
              'dl',
              { class: 'kv' },
              [
                ['DNS', ms(r.timings.dnsMs)],
                ['Conexión TCP', ms(r.timings.connectMs)],
                ['TLS', r.timings.tlsMs === null ? 'No aplica' : ms(r.timings.tlsMs)],
                ['Primer byte', ms(r.timings.ttfbMs)],
                ['Total', ms(r.timings.totalMs)],
                ...(r.tls ? [['Certificado', `${r.tls.subject ?? '—'} · emisor ${r.tls.issuer ?? '—'} · vence ${r.tls.validTo ?? '—'} · ${r.tls.authorized ? 'válido' : `no válido (${r.tls.authorizationError})`}`], ['Protocolo TLS', r.tls.protocol ?? '—']] : []),
                ...(r.headers.location ? [['Redirige a', r.headers.location]] : []),
                ...(r.headers.server ? [['Servidor web', r.headers.server]] : []),
              ].map(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]),
            ),
          ],
  },
};

function stepItem(s) {
  return el('li', { class: 'step', dataset: { status: s.status } }, el('div', { class: 'adapter-head' }, el('strong', { text: s.label }), toneBadge(labelOf(OUTCOME, s.status), toneOf(OUTCOME, s.status))), el('p', { text: s.detail }));
}

const rttText = (r) => (r === null ? '*' : `${formatMs(r)} ms`);
// En Linux cada sonda de un salto puede responder desde una IP distinta.
const hopIps = (h) => (h.ips?.length > 1 ? h.ips.join(', ') : h.ip);

function hopText(h) {
  const t = h.rtts.map(rttText).join('  ');
  return `${h.hop}.  ${t}  ${hopIps(h) ?? ''} ${h.note ?? ''}`.trim();
}

function hopTable(hops) {
  return el(
    'div',
    { class: 'table-wrap' },
    el(
      'table',
      { class: 'data-table' },
      el('thead', {}, el('tr', {}, ['Salto', 'Sonda 1', 'Sonda 2', 'Sonda 3', 'Equipo', 'Nota'].map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, hops.map((h) => el('tr', {}, el('td', { class: 'num', text: String(h.hop) }), ...h.rtts.map((r) => el('td', { class: 'num', text: rttText(r) })), el('td', { class: 'mono', text: hopIps(h) ?? '—' }), el('td', { text: h.note ?? '' })))),
    ),
  );
}

function attemptText(a) {
  const LABEL = { connected: 'conectado', refused: 'rechazado (puerto cerrado)', timeout: 'sin respuesta', unreachable: 'inaccesible', error: 'error' };
  return `Intento ${a.attempt}: ${LABEL[a.outcome] ?? a.outcome}${a.timeMs !== null ? ` en ${formatMs(a.timeMs)} ms` : ''}`;
}

/* ---------- Resultado y recientes ---------- */

function resultView(record) {
  const def = TOOLS[record.tool];
  const r = record.details?.result;
  const header = el(
    'div',
    { class: 'section-header' },
    el('h2', { id: 'diag-result-title', text: `Resultado · ${TOOL_LABEL[record.tool]}` }),
    record.status === 'completed' ? toneBadge(labelOf(OUTCOME, record.outcome), toneOf(OUTCOME, record.outcome)) : toneBadge(labelOf(TEST_STATUS, record.status), toneOf(TEST_STATUS, record.status)),
  );
  if (record.status !== 'completed' || !r) {
    return el('section', { class: 'section', 'aria-labelledby': 'diag-result-title' }, header, infoAlert(labelOf(TEST_STATUS, record.status), el('p', { text: record.errorMessage ?? 'El diagnóstico no se completó.' })));
  }
  return el(
    'section',
    { class: 'section', 'aria-labelledby': 'diag-result-title' },
    header,
    r.notes?.length && record.tool !== 'guided' ? infoAlert('Interpretación', el('ul', { class: 'scope-list' }, r.notes.map((n) => el('li', { text: n })))) : null,
    el('div', { class: 'panel' }, def.result(r)),
    el('p', { class: 'collected-at', text: `${formatDateTime(record.startedAt)} · ${formatMs(record.durationMs / 1000)} s` }),
  );
}

function recentTable(records) {
  if (!records.length) return '';
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'diag-recent-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'diag-recent-title', text: 'Últimos diagnósticos' }), el('p', { text: 'Guardados en este equipo.' })),
    el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Fecha', 'Herramienta', 'Destino', 'Resumen', 'Resultado'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          records.map((r) =>
            el(
              'tr',
              {},
              el('td', { text: formatDateTime(r.startedAt) }),
              el('td', { text: TOOL_LABEL[r.tool] }),
              el('td', { class: 'mono', text: r.target ?? '—' }),
              el('td', { class: 'wrap', text: r.summary ?? '' }),
              el('td', {}, r.status === 'completed' ? toneBadge(labelOf(OUTCOME, r.outcome), toneOf(OUTCOME, r.outcome)) : toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status))),
            ),
          ),
        ),
      ),
    ),
  );
}

/* ---------- Vista ---------- */

export async function render({ signal }) {
  let state = await api.diag.getState();
  let tool = 'guided';
  let jobId = state.running?.jobId ?? null;
  let form = null;

  const toolGroup = el(
    'fieldset',
    { class: 'choice-group' },
    el('legend', { text: 'Herramienta' }),
    Object.entries(TOOL_LABEL).map(([id, label]) => el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'diag-tool', value: id, checked: id === tool }), label)),
  );
  const intro = el('p', { class: 'field-hint' });
  const formBox = el('div', { class: 'stack' });
  const runBtn = el('button', { type: 'button', class: 'btn btn-primary btn-large', text: 'Ejecutar' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', text: 'Cancelar', hidden: true });
  const status = el('div', { role: 'alert' });
  const liveList = el('ol', { class: 'plain-list live-list mono', 'aria-live': 'polite' });
  const liveSection = el('section', { class: 'panel', 'aria-labelledby': 'diag-live-title', hidden: true }, el('h2', { id: 'diag-live-title', text: 'En curso' }), liveList);
  const resultSlot = el('div');
  const recentSlot = el('div');

  const paintForm = () => {
    form = TOOLS[tool].form();
    intro.textContent = TOOLS[tool].intro;
    formBox.replaceChildren(...form.nodes);
  };
  toolGroup.addEventListener('change', (e) => {
    tool = e.target.value;
    paintForm();
  });
  const setRunning = (on) => {
    runBtn.hidden = on;
    cancelBtn.hidden = !on;
    liveSection.hidden = !on;
    toolGroup.disabled = on;
  };

  const unsubscribe = api.diag.onEvent((e) => {
    if (signal.aborted || (jobId && e.jobId !== jobId)) return;
    if (e.type === 'progress') TOOLS[e.tool].live(liveList, e.data);
    else if (e.type === 'finished') {
      jobId = null;
      setRunning(false);
      api.diag.getState().then((s) => {
        if (signal.aborted) return;
        state = s;
        recentSlot.replaceChildren(recentTable(state.recent));
        const rec = e.record ?? state.recent[0];
        resultSlot.replaceChildren(rec ? resultView(rec) : errorState(e.error ?? {}, { title: 'El diagnóstico no se completó' }));
        runBtn.focus();
      });
    }
  });
  signal.addEventListener('abort', unsubscribe);

  runBtn.addEventListener('click', async () => {
    status.replaceChildren();
    const params = form.read();
    if (!params) return;
    liveList.replaceChildren();
    resultSlot.replaceChildren();
    setRunning(true);
    try {
      ({ jobId } = await api.diag.run(tool, params));
      cancelBtn.focus();
    } catch (err) {
      setRunning(false);
      status.replaceChildren(errorState(err, { title: 'No se pudo iniciar el diagnóstico' }));
    }
  });
  cancelBtn.addEventListener('click', () => jobId && api.diag.cancel(jobId));

  paintForm();
  setRunning(Boolean(jobId));
  recentSlot.replaceChildren(recentTable(state.recent));
  if (state.recent[0]) resultSlot.replaceChildren(resultView(state.recent[0]));

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Diagnóstico' }), el('p', { text: 'Herramientas para localizar problemas de conectividad. Un destino por prueba.' })),
    el('section', { class: 'panel', 'aria-labelledby': 'diag-tool-title' }, el('h2', { id: 'diag-tool-title', class: 'visually-hidden', text: 'Configuración' }), toolGroup, intro, formBox),
    el('div', { class: 'form-actions' }, runBtn, cancelBtn),
    status,
    liveSection,
    resultSlot,
    recentSlot,
  );
}
