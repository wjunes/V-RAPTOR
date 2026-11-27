/**
 * Medición de Internet con M-Lab NDT7.
 * Flujo: consentimiento (una vez) → elegir servidor → medir (progreso en vivo, cancelable) → resultado.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { createThroughputChart } from '../components/throughput-chart.js';
import { resultCards, serverLabel } from '../components/internet-result.js';
import { formatDateTime, formatMbps, formatMs } from '../lib/format.js';
import { os } from '../lib/platform.js';
import { TEST_PHASES, TEST_STATUS, labelOf, toneOf } from '../lib/labels.js';

const PHASE_SECONDS = { download: 10, upload: 10 };
const PHASE_LABEL = Object.fromEntries(TEST_PHASES);

/* ---------- Consentimiento ---------- */

function consentPanel(onAccept) {
  const link = (url, text) => el('button', { type: 'button', class: 'btn btn-link', text, onClick: () => api.app.openExternal(url) });
  const accept = el('button', { type: 'button', class: 'btn btn-primary', text: 'Acepto y deseo continuar' });
  const status = el('span', { class: 'form-status', role: 'status' });
  accept.addEventListener('click', async () => {
    accept.disabled = true;
    try {
      await onAccept();
    } catch (err) {
      status.textContent = err.message;
      status.dataset.tone = 'danger';
      accept.disabled = false;
    }
  });
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'consent-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'consent-title', text: 'Antes de la primera prueba' })),
    el('p', { text: 'La medición utiliza la plataforma abierta M-Lab (Measurement Lab) y su protocolo NDT7.' }),
    el(
      'ul',
      { class: 'scope-list' },
      el('li', { text: 'M-Lab publica los resultados de cada prueba como datos abiertos, incluidas su dirección IP pública y la fecha y hora. Los conserva por tiempo indefinido.' }),
      el('li', { text: 'Cada prueba transfiere datos durante unos 20 segundos (descarga y subida). En conexiones rápidas puede consumir cientos de megabytes: téngalo en cuenta si su conexión tiene límite de datos.' }),
      el('li', { text: 'V-RAPTOR solo envía a M-Lab lo necesario para la prueba y su propio nombre y versión. No envía otros datos de su equipo.' }),
      el('li', { text: 'Si mide la red de un cliente o de un tercero, la IP publicada es la de esa red: infórmele antes de hacer la prueba.' }),
      el('li', { text: 'M-Lab admite hasta 40 pruebas cada 24 horas por usuario. V-RAPTOR aplica ese límite.' }),
    ),
    el('div', { class: 'form-actions' }, link('https://www.measurementlab.net/privacy/', 'Política de privacidad de M-Lab'), link('https://www.measurementlab.net/aup/', 'Política de uso aceptable')),
    el('div', { class: 'form-actions' }, accept, status),
  );
}

/* ---------- Selección de servidor ---------- */

function serverPanel(getSelection) {
  const list = el('div', { class: 'server-list', role: 'radiogroup', 'aria-label': 'Servidores disponibles' });
  const status = el('span', { class: 'form-status', role: 'status' });
  const find = el('button', { type: 'button', class: 'btn', text: 'Buscar servidores' });
  const manualBox = el('div', { class: 'stack', hidden: true }, el('div', { class: 'form-actions' }, find, status), list);
  let servers = [];

  const mode = el(
    'fieldset',
    { class: 'choice-group' },
    el('legend', { text: 'Servidor de medición' }),
    el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'server-mode', value: 'auto', checked: true }), 'Automático (el más cercano según M-Lab)'),
    el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'server-mode', value: 'manual' }), 'Elegir servidor'),
  );
  mode.addEventListener('change', (e) => {
    manualBox.hidden = e.target.value !== 'manual';
  });

  find.addEventListener('click', async () => {
    find.disabled = true;
    status.textContent = 'Consultando a M-Lab…';
    delete status.dataset.tone;
    try {
      servers = await api.internet.listServers();
      list.replaceChildren(
        ...servers.map((s, i) =>
          el(
            'label',
            { class: 'choice' },
            el('input', { type: 'radio', name: 'server', value: s.machine, checked: i === 0 }),
            `${[s.city, s.country].filter(Boolean).join(', ') || 'Ubicación no informada'} · ${s.machine}`,
          ),
        ),
      );
      status.textContent = `${servers.length} servidor(es) cercano(s).`;
    } catch (err) {
      status.textContent = err.message;
      status.dataset.tone = 'danger';
    } finally {
      find.disabled = false;
    }
  });

  getSelection.current = () => {
    if (mode.querySelector('input:checked').value === 'auto') return { mode: 'auto' };
    const machine = list.querySelector('input:checked')?.value;
    const s = servers.find((x) => x.machine === machine);
    if (!s) return null;
    return { mode: 'manual', machine: s.machine, site: s.site };
  };

  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'server-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'server-title', text: 'Servidor' }), el('p', { text: 'M-Lab asigna servidores según su ubicación. Las credenciales de acceso duran un minuto, así que se piden de nuevo al iniciar la prueba.' })),
    infoAlert(
      'M-Lab no tiene servidores en todos los países',
      el('p', { text: 'Se muestran los servidores más cercanos disponibles, que pueden estar en otro país (por ejemplo, desde Uruguay suelen ser Buenos Aires o el sur de Brasil). La medición refleja la salida a Internet hasta ese servidor, incluido el enlace internacional; puede diferir de pruebas contra servidores dentro de la red de su proveedor.' }),
    ),
    mode,
    manualBox,
  );
}

/* ---------- Prueba en curso ---------- */

function livePanel() {
  const steps = el('ol', { class: 'phase-list' }, TEST_PHASES.map(([id, label]) => el('li', { dataset: { phase: id, state: 'pending' }, text: label })));
  const value = el('div', { class: 'live-value', 'aria-live': 'off' }, el('span', { class: 'live-number', text: '—' }), el('span', { class: 'card-unit', text: 'Mbps' }));
  const label = el('div', { class: 'live-label', role: 'status', text: 'Preparando…' });
  const bar = el('progress', { class: 'phase-progress', max: '100', value: '0', 'aria-label': 'Progreso de la fase' });
  const server = el('p', { class: 'collected-at' });
  return { node: el('div', { class: 'live' }, steps, el('div', { class: 'live-main' }, label, value, bar, server)), steps, value, label, bar, server };
}

/* ---------- Resultado ---------- */

function resultPanel(r, settings) {
  const warnings = r.details?.warnings ?? [];
  const errors = [r.details?.errors?.download && `Descarga: ${r.details.errors.download.message}`, r.details?.errors?.upload && `Subida: ${r.details.errors.upload.message}`].filter(Boolean);
  const rows = [
    ['Fecha', formatDateTime(r.startedAt)],
    ['Estado', labelOf(TEST_STATUS, r.status)],
    ['Servidor', r.serverMachine ? `${serverLabel(r)} · ${r.serverMachine}` : null],
    ['Interfaz utilizada', r.interfaceName ? `${r.interfaceName} (según la ruta por defecto ${os().ofName})` : null],
    ['Latencia mínima (servidor)', r.minRttMs != null ? `${formatMs(r.minRttMs)} ms (MinRTT de TCP durante la descarga)` : null],
    ['Duración', `${formatMs(r.durationMs / 1000)} s`],
    ['Motor', 'M-Lab NDT7'],
  ].filter(([, v]) => v);

  return el(
    'section',
    { class: 'section', 'aria-labelledby': 'result-title' },
    el('div', { class: 'section-header' }, el('h2', { id: 'result-title', text: 'Resultado' }), toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status))),
    r.status === 'failed' || r.status === 'cancelled' || r.status === 'timeout'
      ? infoAlert(labelOf(TEST_STATUS, r.status), el('p', { text: r.errorMessage ?? 'La prueba no se completó.' }))
      : el('div', { class: 'grid' }, resultCards(r, settings)),
    errors.length || warnings.length ? infoAlert('Observaciones', el('ul', { class: 'scope-list' }, [...errors, ...warnings].map((w) => el('li', { text: w })))) : null,
    el('div', { class: 'panel' }, el('dl', { class: 'kv' }, rows.map(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]))),
  );
}

function recentTable(records) {
  if (records.length === 0) return null;
  const fmt = (v, f) => (v == null ? '—' : f(v));
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'recent-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'recent-title', text: 'Últimas pruebas' }), el('p', { text: 'Guardadas en este equipo.' })),
    el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Fecha', 'Servidor', 'Descarga (Mbps)', 'Subida (Mbps)', 'Latencia (ms)', 'Jitter (ms)', 'Estado'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          records.map((r) =>
            el(
              'tr',
              {},
              el('td', { text: formatDateTime(r.startedAt) }),
              el('td', { text: r.serverMachine ? serverLabel(r) : '—' }),
              el('td', { class: 'num', text: fmt(r.downloadMbps, formatMbps) }),
              el('td', { class: 'num', text: fmt(r.uploadMbps, formatMbps) }),
              el('td', { class: 'num', text: fmt(r.latencyMs, formatMs) }),
              el('td', { class: 'num', text: fmt(r.jitterMs, formatMs) }),
              el('td', {}, toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status))),
            ),
          ),
        ),
      ),
    ),
  );
}

/* ---------- Vista ---------- */

export async function render({ signal }) {
  let [state, settings] = await Promise.all([api.internet.getState(), api.settings.get()]);

  const body = el('div', { class: 'page-body' });
  const getSelection = {};
  const startBtn = el('button', { type: 'button', class: 'btn btn-primary btn-large', text: 'Iniciar prueba' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', text: 'Cancelar prueba', hidden: true });
  const counter = el('span', { class: 'form-status' });
  const startStatus = el('div', { role: 'alert' });
  const live = livePanel();
  const liveSection = el('section', { class: 'panel', 'aria-labelledby': 'live-title', hidden: true }, el('h2', { id: 'live-title', text: 'Prueba en curso' }), live.node);
  const canvas = el('canvas', { role: 'img', 'aria-label': 'Gráfico de throughput de descarga y subida en Mbps por segundo de cada fase' });
  const chartSection = el('section', { class: 'panel chart-panel', 'aria-labelledby': 'chart-title' }, el('h2', { id: 'chart-title', text: 'Throughput durante la prueba' }), el('div', { class: 'chart-box' }, canvas));
  const resultSlot = el('div');
  const recentSlot = el('div');
  let chart = null;
  let jobId = state.runningJobId;

  const paintCounter = () => {
    counter.textContent = `${state.dailyCount} de ${state.dailyLimit} pruebas en las últimas 24 horas.`;
  };
  const paintRecent = () => recentSlot.replaceChildren(recentTable(state.recent) ?? '');
  const showResult = (r) => {
    resultSlot.replaceChildren(r ? resultPanel(r, settings) : '');
    if (chart && r?.details) chart.set(r.details.download?.samples ?? [], r.details.upload?.samples ?? []);
  };
  const setRunning = (running) => {
    startBtn.disabled = running;
    startBtn.hidden = running;
    cancelBtn.hidden = !running;
    liveSection.hidden = !running;
  };

  const resetLive = () => {
    for (const li of live.steps.children) li.dataset.state = 'pending';
    live.label.textContent = 'Preparando…';
    live.value.firstChild.textContent = '—';
    live.bar.value = 0;
    live.server.textContent = '';
    chart?.reset();
  };

  let currentPhase = null;
  const unsubscribe = api.internet.onEvent((e) => {
    if (signal.aborted || (jobId && e.jobId !== jobId)) return;
    if (e.type === 'phase') {
      currentPhase = e.phase;
      let passed = true;
      for (const li of live.steps.children) {
        if (li.dataset.phase === e.phase) {
          li.dataset.state = 'active';
          passed = false;
        } else li.dataset.state = passed ? 'done' : 'pending';
      }
      live.label.textContent = `${PHASE_LABEL[e.phase] ?? e.phase}…`;
      live.value.firstChild.textContent = '—';
      live.bar.value = 0;
    } else if (e.type === 'server') {
      live.server.textContent = `Servidor: ${[e.server.city, e.server.country].filter(Boolean).join(', ')} · ${e.server.machine}`;
    } else if (e.type === 'progress') {
      live.label.textContent = e.direction === 'download' ? 'Descarga' : 'Subida';
      live.value.firstChild.textContent = formatMbps(e.mbps) ?? '—';
      live.bar.value = Math.min(100, (e.t / 1000 / PHASE_SECONDS[e.direction]) * 100);
      chart?.add(e.direction, e.t, e.mbps);
    } else if (e.type === 'finished') {
      for (const li of live.steps.children) if (li.dataset.state === 'active') li.dataset.state = e.status === 'completed' || e.status === 'partial' ? 'done' : 'failed';
      jobId = null;
      currentPhase = null;
      setRunning(false);
      api.internet.getState().then((s) => {
        if (signal.aborted) return;
        state = s;
        paintCounter();
        paintRecent();
        showResult(e.record ?? s.recent[0] ?? null);
        startBtn.focus();
      });
    }
  });
  signal.addEventListener('abort', () => {
    unsubscribe();
    chart?.destroy();
  });

  startBtn.addEventListener('click', async () => {
    startStatus.replaceChildren();
    const selection = getSelection.current?.();
    if (!selection) {
      startStatus.replaceChildren(errorState({ message: 'Busque los servidores y elija uno, o use la selección automática.' }, { title: 'Falta elegir el servidor' }));
      return;
    }
    resetLive();
    setRunning(true);
    try {
      ({ jobId } = await api.internet.start(selection));
      cancelBtn.focus();
    } catch (err) {
      setRunning(false);
      startStatus.replaceChildren(errorState(err, { title: 'No se pudo iniciar la prueba' }));
    }
  });
  cancelBtn.addEventListener('click', () => {
    if (jobId) api.internet.cancel(jobId);
    live.label.textContent = 'Cancelando…';
  });

  async function paint() {
    if (!state.consentAt) {
      body.replaceChildren(
        consentPanel(async () => {
          state = await api.internet.setConsent(true);
          paint();
        }),
      );
      return;
    }
    const withdraw = el('button', { type: 'button', class: 'btn btn-link', text: 'Retirar consentimiento' });
    withdraw.addEventListener('click', async () => {
      state = await api.internet.setConsent(false);
      paint();
    });
    body.replaceChildren(
      serverPanel(getSelection),
      el('div', { class: 'form-actions' }, startBtn, cancelBtn, counter),
      startStatus,
      liveSection,
      chartSection,
      resultSlot,
      recentSlot,
      el('p', { class: 'collected-at' }, 'Resultados medidos con M-Lab NDT7. ', withdraw),
    );
    paintCounter();
    paintRecent();
    try {
      chart ??= await createThroughputChart(canvas);
    } catch (err) {
      chartSection.replaceChildren(errorState(err, { title: 'Gráfico no disponible' }));
    }
    showResult(state.recent[0] ?? null);
    setRunning(Boolean(jobId));
    if (jobId) live.label.textContent = currentPhase ? `${PHASE_LABEL[currentPhase]}…` : 'Prueba en curso…';
  }

  await paint();

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Internet' }), el('p', { text: 'Velocidad efectiva de descarga y subida, latencia y jitter, medidos contra un servidor identificado.' })),
    body,
  );
}
