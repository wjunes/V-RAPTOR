/**
 * Medición de throughput en la red local con iperf3 (cliente o servidor).
 * Requiere dos equipos: este y otro con iperf3 (o V-RAPTOR) en modo servidor.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert } from '../components/states.js';
import { metricCard, toneBadge } from '../components/metric-card.js';
import { createThroughputChart } from '../components/throughput-chart.js';
import { formatDateTime, formatMbps, formatMs } from '../lib/format.js';
import { CONNECTION_TYPE, LAN_DIRECTION, LAN_ROLE, TEST_STATUS, labelOf, toneOf } from '../lib/labels.js';
import { os } from '../lib/platform.js';

const pct = (v) => new Intl.NumberFormat('es', { maximumFractionDigits: 2 }).format(v);

function field(id, label, input, hint) {
  const error = el('span', { id: `${id}-error`, class: 'field-error' });
  input.id = id;
  input.setAttribute('aria-describedby', `${id}-hint ${id}-error`);
  return { node: el('div', { class: 'field' }, el('label', { for: id, text: label }), input, el('span', { id: `${id}-hint`, class: 'field-hint', text: hint ?? '' }), error), input, error };
}

const textInput = (value, attrs = {}) => el('input', { class: 'input', type: 'text', autocomplete: 'off', value, ...attrs });

function radios(name, legend, options, checked) {
  return el(
    'fieldset',
    { class: 'choice-group' },
    el('legend', { text: legend }),
    options.map(([value, text]) => el('label', { class: 'choice' }, el('input', { type: 'radio', name, value, checked: value === checked }), text)),
  );
}

const chosen = (fs) => fs.querySelector('input:checked').value;

/** Lee un entero de un campo y marca el error. */
function readInt(f, min, max, label) {
  const raw = f.input.value.trim();
  const ok = /^\d+$/.test(raw) && Number(raw) >= min && Number(raw) <= max;
  f.input.setAttribute('aria-invalid', String(!ok));
  f.error.textContent = ok ? '' : `${label}: entre ${min} y ${max}.`;
  return ok ? Number(raw) : null;
}

/* ---------- Panel de iperf3 ---------- */

function iperfPanel(state, refresh) {
  const status = el('div', { role: 'status' });
  const exeName = os().isWindows ? 'iperf3.exe' : 'iperf3';
  const choose = el('button', { type: 'button', class: 'btn', text: state.iperf ? `Cambiar ${exeName}…` : `Seleccionar ${exeName}…` });
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    status.replaceChildren();
    try {
      await api.lan.chooseIperf();
      await refresh();
    } catch (err) {
      status.replaceChildren(errorState(err, { title: 'No se pudo usar ese archivo' }));
    } finally {
      choose.disabled = false;
    }
  });
  // El iperf3 del sistema (Linux) no se puede quitar: "Quitar" vuelve a él.
  const clear = (state.iperf && state.iperf.source !== 'system') || state.iperfError ? el('button', { type: 'button', class: 'btn btn-link', text: 'Quitar', onClick: async () => { await api.lan.clearIperf(); await refresh(); } }) : null;

  const body = state.iperf
    ? el(
        'dl',
        { class: 'kv' },
        el('dt', { text: 'Versión' }),
        el('dd', { text: state.iperf.version }),
        el('dt', { text: 'Ubicación' }),
        el('dd', { class: 'mono', text: state.iperf.source === 'system' ? `${state.iperf.path} (paquete del sistema)` : state.iperf.path }),
        el('dt', { text: 'Progreso en vivo' }),
        el('dd', { text: state.iperf.jsonStream ? 'Sí (--json-stream)' : 'No: esta versión entrega el resultado al final (se requiere 3.17 o posterior)' }),
      )
    : el('p', {
        text: os().isWindows
          ? 'V-RAPTOR no incluye iperf3. Indique dónde está iperf3.exe en este equipo. ESnet, el autor de iperf3, no publica binarios para Windows: use un build de una fuente de confianza.'
          : 'V-RAPTOR no incluye iperf3. Instale el paquete de su distribución (por ejemplo: sudo apt install iperf3) y vuelva a esta sección, o indique dónde está el ejecutable.',
      });

  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'iperf-title' },
    el('div', { class: 'adapter-head' }, el('h2', { id: 'iperf-title', text: 'iperf3' }), state.iperf ? toneBadge('Configurado', 'ok') : toneBadge('No configurado', 'warn')),
    state.iperfError ? errorState(state.iperfError, { title: 'El iperf3 configurado no está disponible' }) : null,
    body,
    el('div', { class: 'form-actions' }, choose, clear),
    status,
  );
}

/* ---------- Resultado ---------- */

function resultView(r) {
  if (r.status !== 'completed') {
    return el('section', { class: 'section', 'aria-labelledby': 'lan-result-title' }, el('div', { class: 'section-header' }, el('h2', { id: 'lan-result-title', text: 'Resultado' }), toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status))), infoAlert(labelOf(TEST_STATUS, r.status), el('p', { text: r.errorMessage ?? 'La prueba no se completó.' })));
  }
  const throughput = r.receivedMbps ?? r.sentMbps;
  const cards = [
    metricCard({ label: 'Throughput', source: 'measured', value: formatMbps(throughput), unit: 'Mbps', note: 'Recibido en el extremo receptor (iperf3).' }),
    metricCard({ label: 'Enviado', source: 'measured', value: formatMbps(r.sentMbps), unit: 'Mbps', note: 'Según el emisor.' }),
  ];
  if (r.protocol === 'tcp') {
    cards.push(metricCard({ label: 'Retransmisiones TCP', source: 'measured', value: r.retransmits === null ? null : String(r.retransmits), reason: 'No informadas', note: 'Segmentos retransmitidos por el emisor.' }));
  } else {
    cards.push(
      metricCard({ label: 'Jitter UDP', source: 'measured', value: r.jitterMs === null ? null : formatMs(r.jitterMs), unit: 'ms', reason: 'No informado', note: 'Calculado por iperf3 (RFC 3550).' }),
      metricCard({ label: 'Pérdida de datagramas', source: 'measured', value: r.lostPercent === null ? null : pct(r.lostPercent), unit: '%', reason: 'No informada', note: r.details?.lostPackets != null ? `${r.details.lostPackets} de ${r.details.packets} datagramas.` : null }),
    );
  }
  cards.push(metricCard({ label: 'Velocidad de enlace local', source: 'os', value: r.linkSpeedMbps === null ? null : formatMbps(r.linkSpeedMbps), unit: 'Mbps', reason: 'No disponible', note: r.interfaceName ? (r.interfaceName === CONNECTION_TYPE[r.interfaceType] ? r.interfaceName : `${r.interfaceName} (${CONNECTION_TYPE[r.interfaceType] ?? r.interfaceType})`) : 'Sin adaptador en la subred del otro equipo.' }));

  const rows = [
    ['Fecha', formatDateTime(r.startedAt)],
    ['Rol de este equipo', labelOf(LAN_ROLE, r.role)],
    ['Otro equipo', r.remoteHost ? `${r.remoteHost}${r.details?.resolvedFrom ? ` (${r.details.resolvedFrom})` : ''}` : null],
    ['Puerto', r.port ? String(r.port) : null],
    ['Protocolo', r.protocol?.toUpperCase()],
    ['Sentido', r.direction ? LAN_DIRECTION[r.direction] : null],
    ['Duración', r.durationS ? `${r.durationS} s` : null],
    ['Flujos paralelos', r.streams ? String(r.streams) : null],
    ['Tasa UDP solicitada', r.udpTargetMbps ? `${formatMbps(r.udpTargetMbps)} Mbps` : null],
    ['CPU (local / remoto)', r.details?.cpu ? `${formatMs(r.details.cpu.local)} % / ${formatMs(r.details.cpu.remote)} %` : null],
    ['iperf3', r.iperfVersion],
  ].filter(([, v]) => v);

  return el(
    'section',
    { class: 'section', 'aria-labelledby': 'lan-result-title' },
    el('div', { class: 'section-header' }, el('h2', { id: 'lan-result-title', text: 'Resultado' }), toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status))),
    el('div', { class: 'grid' }, cards),
    r.details?.notes?.length ? infoAlert('Interpretación orientativa', el('ul', { class: 'scope-list' }, r.details.notes.map((n) => el('li', { text: n })))) : null,
    el('div', { class: 'panel' }, el('dl', { class: 'kv' }, rows.map(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]))),
  );
}

function recentTable(records) {
  if (records.length === 0) return '';
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'lan-recent-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'lan-recent-title', text: 'Últimas pruebas LAN' }), el('p', { text: 'Guardadas en este equipo.' })),
    el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Fecha', 'Rol', 'Otro equipo', 'Protocolo', 'Sentido', 'Throughput (Mbps)', 'Estado'].map((h) => el('th', { scope: 'col', text: h })))),
        el(
          'tbody',
          {},
          records.map((r) =>
            el(
              'tr',
              {},
              el('td', { text: formatDateTime(r.startedAt) }),
              el('td', { text: labelOf(LAN_ROLE, r.role) }),
              el('td', { text: r.remoteHost ?? '—' }),
              el('td', { text: r.protocol?.toUpperCase() ?? '—' }),
              el('td', { text: r.direction ? LAN_DIRECTION[r.direction] : '—' }),
              el('td', { class: 'num', text: formatMbps(r.receivedMbps ?? r.sentMbps) ?? '—' }),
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
  let state = await api.lan.getState();
  const body = el('div', { class: 'page-body' });

  // Formulario de cliente
  const host = field('lan-host', 'Otro equipo (IP o nombre)', textInput('', { placeholder: '192.168.1.20' }), 'Solo direcciones de la red local.');
  const port = field('lan-port', 'Puerto', textInput('5201', { inputmode: 'numeric' }));
  const duration = field('lan-duration', 'Duración (s)', textInput('10', { inputmode: 'numeric' }), 'Entre 1 y 60.');
  const streams = field('lan-streams', 'Flujos paralelos', textInput('1', { inputmode: 'numeric' }), 'TCP: entre 1 y 8.');
  const udpRate = field('lan-udp', 'Tasa objetivo UDP (Mbps)', textInput('100', { inputmode: 'decimal' }), 'iperf3 enviará a esta tasa.');
  const protocol = radios('lan-protocol', 'Protocolo', [['tcp', 'TCP'], ['udp', 'UDP']], 'tcp');
  const direction = radios('lan-direction', 'Sentido', Object.entries(LAN_DIRECTION), 'upload');
  const syncProtocol = () => {
    const isUdp = chosen(protocol) === 'udp';
    udpRate.node.hidden = !isUdp;
    streams.node.hidden = isUdp;
  };
  protocol.addEventListener('change', syncProtocol);
  syncProtocol();

  // Formulario de servidor
  const serverPort = field('lan-server-port', 'Puerto', textInput('5201', { inputmode: 'numeric' }), 'Entre 1024 y 65535.');
  const localAddrs = el('ul', { class: 'plain-list mono' });

  const mode = radios('lan-mode', 'Rol de este equipo', [['client', 'Cliente: medir contra otro equipo'], ['server', 'Servidor: esperar la prueba de otro equipo']], 'client');
  const clientBox = el('div', { class: 'stack' }, el('div', { class: 'form-row' }, host.node, port.node), protocol, direction, el('div', { class: 'form-row' }, duration.node, streams.node, udpRate.node));
  const serverBox = el(
    'div',
    { class: 'stack', hidden: true },
    el('div', { class: 'form-row' }, serverPort.node),
    el('div', {}, el('strong', { text: 'Direcciones de este equipo para indicar en el otro:' }), localAddrs),
    os().isWindows
      ? infoAlert('Firewall de Windows', el('p', { text: 'La primera vez que iperf3 espere conexiones, Windows puede pedir permiso para permitirlo en la red. Sin ese permiso, el otro equipo no podrá conectarse. El servidor atiende una sola prueba y se cierra; también se cierra a los 10 minutos si nadie se conecta.' }))
      : infoAlert('Firewall', el('p', { text: 'Si este equipo tiene un firewall activo (por ejemplo ufw), debe permitir conexiones entrantes al puerto elegido, por TCP y UDP; V-RAPTOR no lo modifica. El servidor atiende una sola prueba y se cierra; también se cierra a los 10 minutos si nadie se conecta.' })),
  );
  mode.addEventListener('change', () => {
    const server = chosen(mode) === 'server';
    clientBox.hidden = server;
    serverBox.hidden = !server;
  });

  const startBtn = el('button', { type: 'button', class: 'btn btn-primary btn-large', text: 'Iniciar' });
  const cancelBtn = el('button', { type: 'button', class: 'btn', text: 'Cancelar', hidden: true });
  const startStatus = el('div', { role: 'alert' });
  const liveLabel = el('div', { class: 'live-label', role: 'status' });
  const liveValue = el('div', { class: 'live-value' }, el('span', { class: 'live-number', text: '—' }), el('span', { class: 'card-unit', text: 'Mbps' }));
  const liveBar = el('progress', { class: 'phase-progress', max: '100', value: '0', 'aria-label': 'Progreso de la prueba' });
  const liveSection = el('section', { class: 'panel', 'aria-labelledby': 'lan-live-title', hidden: true }, el('h2', { id: 'lan-live-title', text: 'Prueba en curso' }), el('div', { class: 'live-main' }, liveLabel, liveValue, liveBar));
  const canvas = el('canvas', { role: 'img', 'aria-label': 'Gráfico de throughput en Mbps por segundo' });
  const chartSection = el('section', { class: 'panel', 'aria-labelledby': 'lan-chart-title' }, el('h2', { id: 'lan-chart-title', text: 'Throughput por segundo' }), el('div', { class: 'chart-box' }, canvas));
  const resultSlot = el('div');
  const recentSlot = el('div');
  let chart = null;
  let jobId = state.running?.jobId ?? null;
  let current = null; // { direction, durationS }

  const setRunning = (on) => {
    startBtn.hidden = on;
    cancelBtn.hidden = !on;
    liveSection.hidden = !on;
    mode.disabled = on;
  };
  const showResult = (r) => {
    resultSlot.replaceChildren(r ? resultView(r) : '');
    if (chart && r) {
      const series = r.details?.intervals ?? [];
      chart.set(r.direction === 'download' ? series : [], r.direction === 'download' ? [] : series);
    }
  };

  const unsubscribe = api.lan.onEvent((e) => {
    if (signal.aborted || (jobId && e.jobId !== jobId)) return;
    if (e.type === 'listening') liveLabel.textContent = `Esperando una prueba en el puerto ${e.params.port}…`;
    else if (e.type === 'started') liveLabel.textContent = `Midiendo contra ${e.params.host}…`;
    else if (e.type === 'progress') {
      liveLabel.textContent = 'Midiendo…';
      liveValue.firstChild.textContent = formatMbps(e.mbps) ?? '—';
      if (current?.durationS) liveBar.value = Math.min(100, (e.t / 1000 / current.durationS) * 100);
      chart?.add(current?.direction === 'download' ? 'download' : 'upload', e.t, e.mbps);
    } else if (e.type === 'finished') {
      jobId = null;
      setRunning(false);
      api.lan.getState().then((s) => {
        if (signal.aborted) return;
        state = s;
        recentSlot.replaceChildren(recentTable(state.recent));
        showResult(e.record ?? state.recent[0] ?? null);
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
    let params;
    try {
      if (chosen(mode) === 'client') {
        const p = readInt(port, 1, 65535, 'Puerto');
        const d = readInt(duration, 1, 60, 'Duración');
        const isUdp = chosen(protocol) === 'udp';
        const s = isUdp ? 1 : readInt(streams, 1, 8, 'Flujos');
        const rate = isUdp ? Number(udpRate.input.value.replace(',', '.')) : null;
        const rateOk = !isUdp || (Number.isFinite(rate) && rate >= 0.1 && rate <= 10000);
        udpRate.error.textContent = rateOk ? '' : 'Tasa: entre 0,1 y 10 000 Mbps.';
        const h = host.input.value.trim();
        host.error.textContent = h ? '' : 'Indique el otro equipo.';
        if (p === null || d === null || s === null || !rateOk || !h) return;
        params = { host: h, port: p, protocol: chosen(protocol), direction: chosen(direction), durationS: d, streams: s, udpMbps: rate };
        current = { direction: params.direction, durationS: d };
        chart?.reset();
        setRunning(true);
        liveLabel.textContent = 'Iniciando…';
        liveValue.firstChild.textContent = '—';
        liveBar.value = 0;
        ({ jobId } = await api.lan.startClient(params));
      } else {
        const p = readInt(serverPort, 1024, 65535, 'Puerto');
        if (p === null) return;
        current = { direction: 'download', durationS: null };
        chart?.reset();
        setRunning(true);
        liveBar.removeAttribute('value');
        ({ jobId } = await api.lan.startServer(p));
      }
      cancelBtn.focus();
    } catch (err) {
      setRunning(false);
      startStatus.replaceChildren(errorState(err, { title: 'No se pudo iniciar la prueba' }));
    }
  });
  cancelBtn.addEventListener('click', () => jobId && api.lan.cancel(jobId));

  async function refresh() {
    state = await api.lan.getState();
    await paint();
  }

  async function paint() {
    const ready = Boolean(state.iperf);
    body.replaceChildren(
      infoAlert(
        'Esta medición necesita dos equipos',
        el('p', { text: 'Mide el throughput real entre este equipo y otro de la red local, que debe tener iperf3 (o V-RAPTOR) en modo servidor. Una prueba contra el router no mide la capacidad de la LAN: el router suele ser el límite.' }),
      ),
      iperfPanel(state, refresh),
      ready ? el('section', { class: 'panel', 'aria-labelledby': 'lan-config-title' }, el('h2', { id: 'lan-config-title', text: 'Prueba' }), mode, clientBox, serverBox) : '',
      ready ? el('div', { class: 'form-actions' }, startBtn, cancelBtn) : '',
      startStatus,
      liveSection,
      ready ? chartSection : '',
      resultSlot,
      recentSlot,
    );
    recentSlot.replaceChildren(recentTable(state.recent));
    if (ready) {
      try {
        chart ??= await createThroughputChart(canvas, { downloadLabel: 'Este equipo recibe', uploadLabel: 'Este equipo envía', xTitle: 'Tiempo (s)' });
      } catch (err) {
        chartSection.replaceChildren(errorState(err, { title: 'Gráfico no disponible' }));
      }
    }
    showResult(state.recent[0] ?? null);
    setRunning(Boolean(jobId));
  }

  api.network
    .getSnapshot()
    .then((s) => {
      const addrs = s.adapters.filter((a) => a.status === 'up').flatMap((a) => a.ipv4.filter((x) => !x.apipa).map((x) => `${x.address} — ${a.name}`));
      localAddrs.replaceChildren(...(addrs.length ? addrs.map((t) => el('li', { text: t })) : [el('li', { text: 'No se encontraron direcciones IPv4.' })]));
    })
    .catch(() => localAddrs.replaceChildren(el('li', { text: 'No se pudieron obtener las direcciones de este equipo.' })));

  await paint();

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Red local' }), el('p', { text: 'Throughput real entre dos equipos de la red local, medido con iperf3.' })),
    body,
  );
}
