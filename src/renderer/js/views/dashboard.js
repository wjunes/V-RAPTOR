/**
 * Panel principal.
 *
 * - Conexión: datos de la interfaz activa reportados por Windows (Fase 4).
 * - Estado de Internet: comprobación ligera medida por V-RAPTOR (DNS + TCP 443).
 * - Rendimiento: última prueba de Internet guardada (Fase 5); la velocidad contratada la declara el usuario.
 * Las tarjetas sin dato muestran el motivo; nunca un valor de ejemplo.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { icon } from '../components/icons.js';
import { errorState } from '../components/states.js';
import { metricCard, sourceBadge } from '../components/metric-card.js';
import { lastMeasurementCard, resultCards } from '../components/internet-result.js';
import { formatLinkSpeed, formatMbps, formatMs, formatTime } from '../lib/format.js';
import { os as osText } from '../lib/platform.js';
import { ADDRESS_ORIGIN, CONNECTION_TYPE, INTERNET_STATUS, OS_CONNECTIVITY, labelOf, primaryAdapter, toneOf } from '../lib/labels.js';

const CONNECTION_LABELS = ['Interfaz activa', 'Tipo de conexión', 'Velocidad de enlace', 'Dirección IP local', 'Gateway', 'Servidores DNS'];

function contractedCard(label, value) {
  if (value === null) {
    return metricCard({ label, source: 'user', state: 'unavailable', reason: 'No declarada', note: el('a', { href: '#/configuracion', text: 'Declarar en Configuración' }) });
  }
  return metricCard({ label, source: 'user', value: formatMbps(value), unit: 'Mbps', note: 'Según su plan contratado.' });
}

function section(id, title, description, grid) {
  return el(
    'section',
    { class: 'section', 'aria-labelledby': id },
    el('div', { class: 'section-header' }, el('h2', { id, text: title }), el('p', { text: description })),
    grid,
  );
}

/* ---------- Tarjetas de conexión (SO) ---------- */

function connectionCards(p) {
  if (!p) {
    return CONNECTION_LABELS.map((label) => metricCard({ label, source: 'os', state: 'unavailable', reason: 'Sin interfaz activa', note: 'Ningún adaptador tiene ruta por defecto.' }));
  }

  const ipv4 = p.ipv4.find((a) => a.state === 'preferred') ?? p.ipv4[0];
  const speed = formatLinkSpeed(p.linkSpeed?.receiveBps);
  const tx = formatLinkSpeed(p.linkSpeed?.transmitBps);
  const asymmetric = speed && tx && p.linkSpeed.receiveBps !== p.linkSpeed.transmitBps;
  const gateway = p.gateways.ipv4[0] ?? p.gateways.ipv6[0] ?? null;
  const dns = [...p.dns.ipv4, ...p.dns.ipv6];

  return [
    metricCard({ label: 'Interfaz activa', source: 'os', value: p.name, textValue: true, note: p.description }),
    metricCard({
      label: 'Tipo de conexión',
      source: 'os',
      value: CONNECTION_TYPE[p.type] ?? p.type,
      textValue: true,
      note: p.wifi?.ssid ? `Red ${p.wifi.ssid}${p.wifi.signalPercent !== null ? ` · señal ${p.wifi.signalPercent} %` : ''}` : null,
    }),
    metricCard({
      label: 'Velocidad de enlace',
      source: 'os',
      value: speed?.value ?? null,
      unit: speed?.unit,
      reason: 'No informada',
      note: asymmetric ? `Recepción. Transmisión: ${tx.value} ${tx.unit}. No es la velocidad de Internet.` : 'Negociada por el adaptador. No es la velocidad de Internet.',
    }),
    ipv4
      ? metricCard({
          label: 'Dirección IP local',
          source: 'os',
          value: ipv4.address,
          unit: `/${ipv4.prefixLength}`,
          textValue: true,
          tone: ipv4.apipa ? 'warn' : undefined,
          note: ipv4.apipa
            ? el('span', { class: 'is-warning', text: 'Dirección APIPA: el equipo no obtuvo dirección por DHCP.' })
            : `Máscara ${ipv4.mask} · ${ADDRESS_ORIGIN[ipv4.origin] ?? ipv4.origin}`,
        })
      : metricCard({ label: 'Dirección IP local', source: 'os', state: 'unavailable', reason: 'Sin dirección IPv4' }),
    metricCard({ label: 'Gateway', source: 'os', value: gateway, textValue: true, reason: 'Sin gateway' }),
    metricCard({
      label: 'Servidores DNS',
      source: 'os',
      value: dns.length > 0 ? dns.slice(0, 2).join(', ') : null,
      textValue: true,
      reason: 'Sin servidores DNS',
      note: dns.length > 2 ? `y ${dns.length - 2} más` : null,
    }),
  ];
}

/* ---------- Estado de Internet (medido) ---------- */

function internetCard(check) {
  if (check === undefined) return metricCard({ label: 'Estado de Internet', source: 'measured', state: 'loading' });
  if (check instanceof Error) return metricCard({ label: 'Estado de Internet', source: 'measured', state: 'unavailable', reason: 'No se pudo comprobar', note: check.message });
  const best = check.tcp.filter((t) => t.outcome === 'connected').sort((a, b) => a.timeMs - b.timeMs)[0];
  return metricCard({
    label: 'Estado de Internet',
    source: 'measured',
    value: labelOf(INTERNET_STATUS, check.status),
    textValue: true,
    tone: toneOf(INTERNET_STATUS, check.status),
    note: best ? `Conexión TCP a ${best.label} (${best.host}:${best.port}) en ${formatMs(best.timeMs)} ms.` : check.summary,
  });
}

function bannerContent(snapshot, check) {
  const os = snapshot instanceof Error || snapshot === undefined ? null : snapshot.osConnectivity;
  const measured = check && !(check instanceof Error) ? check : null;

  let title = 'Estado general de conectividad: ';
  let tone = 'neutral';
  if (measured) {
    title += labelOf(INTERNET_STATUS, measured.status).toLowerCase();
    tone = toneOf(INTERNET_STATUS, measured.status);
  } else if (check === undefined) {
    title += 'comprobando…';
  } else {
    title += 'sin determinar';
  }

  const lines = [];
  if (measured) lines.push(`Comprobación de V-RAPTOR: ${measured.summary}`);
  if (os) lines.push(`${osText().Name} informa: ${labelOf(OS_CONNECTIVITY, os)}.`);
  if (measured) lines.push(`Última comprobación: ${formatTime(measured.checkedAt)}.`);
  return { title, tone, lines };
}

/* ---------- Vista ---------- */

const LEGEND = [
  ['os', 'Velocidad de enlace', 'Velocidad negociada por el adaptador con el switch o el punto de acceso. Es un máximo teórico del enlace local, no la velocidad de Internet.'],
  ['measured', 'Throughput medido', 'Datos realmente transferidos durante una prueba de V-RAPTOR, en LAN (iperf3) o hacia Internet.'],
  ['user', 'Velocidad contratada', 'La que figura en su plan con el proveedor. V-RAPTOR no la mide: la declara usted.'],
  ['measured', 'Velocidad efectiva de Internet', 'Resultado de una prueba de Internet contra un servidor identificado. Depende del servidor, la hora y la red local.'],
];

function performanceCards(internetState, settings) {
  if (internetState instanceof Error) {
    return [
      ...['Download', 'Upload', 'Latencia', 'Última medición'].map((label) => metricCard({ label, source: 'measured', state: 'unavailable', reason: 'No disponible', note: internetState.message })),
    ];
  }
  const last = internetState.lastValid;
  return [...resultCards(last, settings, { compact: true }), lastMeasurementCard(last)];
}

export async function render({ signal }) {
  const [settings, internetState] = await Promise.all([api.settings.get(), api.internet.getState().catch((err) => err)]);

  const banner = el('div', { class: 'status-banner', role: 'status' });
  const connectionGrid = el('div', { class: 'grid', id: 'dash-connection-grid' });
  const connectionError = el('div');
  const internetSlot = el('div', { class: 'grid' });
  const refresh = el('button', { type: 'button', class: 'btn', text: 'Actualizar' });

  let snapshot;
  let check;

  const paintBanner = () => {
    const { title, tone, lines } = bannerContent(snapshot, check);
    banner.dataset.tone = tone;
    banner.replaceChildren(icon('activity', 22), el('div', {}, el('h2', { text: title }), lines.map((l) => el('p', { text: l }))));
  };

  function load() {
    refresh.disabled = true;
    snapshot = undefined;
    check = undefined;
    connectionError.replaceChildren();
    connectionGrid.replaceChildren(...CONNECTION_LABELS.map((label) => metricCard({ label, source: 'os', state: 'loading' })));
    internetSlot.replaceChildren(internetCard(undefined));
    paintBanner();

    const s = api.network.getSnapshot().then(
      (data) => {
        snapshot = data;
        if (signal.aborted) return;
        connectionGrid.replaceChildren(...connectionCards(primaryAdapter(data)));
        paintBanner();
      },
      (err) => {
        snapshot = err;
        if (signal.aborted) return;
        connectionGrid.replaceChildren(...CONNECTION_LABELS.map((label) => metricCard({ label, source: 'os', state: 'unavailable', reason: 'Error' })));
        connectionError.replaceChildren(errorState(err, { title: 'No se pudo obtener la información de red', onRetry: load }));
        paintBanner();
      },
    );
    const c = api.network.checkConnectivity().then(
      (data) => {
        check = data;
      },
      (err) => {
        check = err;
      },
    ).then(() => {
      if (signal.aborted) return;
      internetSlot.replaceChildren(internetCard(check));
      paintBanner();
    });
    Promise.allSettled([s, c]).then(() => {
      refresh.disabled = false;
    });
  }

  // Monitoreo (fase 13.3): avisos sin revisar de las redes de Topología.
  const monitorSlot = el('div', { class: 'grid', id: 'dash-monitor-grid' });
  const loadMonitor = () =>
    api.topo.getMonitorSummary().then(
      (m) => {
        if (signal.aborted) return;
        monitorSlot.replaceChildren(
          metricCard({
            label: 'Cambios sin revisar',
            source: 'measured',
            value: String(m.total),
            textValue: true,
            note: el('span', {}, m.byNetwork.length ? `${m.byNetwork.map((x) => `${x.name}: ${x.count}`).join(' · ')}. ` : 'Ningún aviso nuevo en las redes registradas. ', el('a', { href: '#/topologia', text: 'Ver en Topología' })),
          }),
        );
      },
      (err) => {
        if (signal.aborted) return;
        monitorSlot.replaceChildren(metricCard({ label: 'Cambios sin revisar', source: 'measured', state: 'unavailable', reason: 'No se pudo leer', note: err.message }));
      },
    );

  refresh.addEventListener('click', () => {
    load();
    loadMonitor();
  });
  load();
  loadMonitor();

  return el(
    'div',
    { class: 'page' },
    el(
      'header',
      { class: 'page-header page-header-actions' },
      el('div', {}, el('h1', { tabindex: '-1', text: 'Panel' }), el('p', { text: 'Estado de la conexión y resumen de rendimiento.' })),
      refresh,
    ),
    banner,
    section('dash-connection', 'Conexión', `Interfaz activa, según ${osText().name}.`, el('div', {}, connectionError, connectionGrid)),
    section('dash-internet', 'Internet', 'Comprobación ligera de V-RAPTOR: resolución DNS y conexión TCP al puerto 443.', internetSlot),
    section('dash-monitor', 'Monitoreo de redes', 'Avisos de cambios entre relevamientos (sección Topología, pestaña Cambios).', monitorSlot),
    section(
      'dash-performance',
      'Rendimiento',
      'Mediciones de V-RAPTOR y velocidad declarada.',
      el('div', { class: 'grid' }, [
        ...performanceCards(internetState, settings),
        contractedCard('Contratada · bajada', settings.contractedDownloadMbps),
        contractedCard('Contratada · subida', settings.contractedUploadMbps),
      ]),
    ),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'legend-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'legend-title', text: 'Cómo leer las velocidades' }), el('p', { text: 'Cada valor indica su origen. Estos cuatro conceptos no son equivalentes.' })),
      el('ul', { class: 'legend' }, LEGEND.map(([source, title, text]) => el('li', {}, el('div', { class: 'card-head' }, el('strong', { text: title }), sourceBadge(source)), el('p', { text })))),
    ),
  );
}
