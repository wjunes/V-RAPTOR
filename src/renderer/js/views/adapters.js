/**
 * Adaptadores de red: todo lo que el sistema (Windows o Linux) informa de cada interfaz.
 * Datos de origen SO; V-RAPTOR no mide nada en esta vista.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert, loadingState } from '../components/states.js';
import { sourceBadge, toneBadge } from '../components/metric-card.js';
import { formatLinkSpeed, formatTime } from '../lib/format.js';
import { os } from '../lib/platform.js';
import { ADAPTER_STATUS, ADDRESS_ORIGIN, CONNECTION_TYPE, NETWORK_CATEGORY, OS_CONNECTIVITY, labelOf, toneOf } from '../lib/labels.js';

const IPV6_SCOPE = { global: 'global', 'unique-local': 'local única', 'link-local': 'vínculo local', loopback: 'loopback', other: 'otra' };

function speedText(linkSpeed) {
  const rx = formatLinkSpeed(linkSpeed?.receiveBps);
  const tx = formatLinkSpeed(linkSpeed?.transmitBps);
  if (!rx) return null;
  if (!tx || linkSpeed.receiveBps === linkSpeed.transmitBps) return `${rx.value} ${rx.unit}`;
  return `Recepción ${rx.value} ${rx.unit} · Transmisión ${tx.value} ${tx.unit}`;
}

/** Filas [etiqueta, valor | valor[]]. Las filas sin valor se omiten. */
function rowsFor(a) {
  const rows = [
    ['Descripción', a.description],
    ['Dirección MAC', a.mac],
    ['Velocidad de enlace', speedText(a.linkSpeed)],
    ['IPv4', a.ipv4.map((x) => `${x.address}/${x.prefixLength} (máscara ${x.mask}) · ${ADDRESS_ORIGIN[x.origin] ?? x.origin}${x.apipa ? ' · APIPA' : ''}`)],
    ['DHCP (IPv4)', a.dhcpV4 === null ? null : a.dhcpV4 ? 'Habilitado' : 'Deshabilitado'],
    ['IPv6', a.ipv6.map((x) => `${x.address}/${x.prefixLength} · ${IPV6_SCOPE[x.scope] ?? x.scope}`)],
    ['Gateway IPv4', a.gateways.ipv4],
    ['Gateway IPv6', a.gateways.ipv6],
    ['DNS IPv4', a.dns.ipv4],
    ['DNS IPv6', a.dns.ipv6],
    ['Métrica de interfaz (IPv4)', a.interfaceMetricV4 === null ? null : String(a.interfaceMetricV4)],
  ];
  if (a.profile) {
    // En Linux la red no tiene categoría y la conectividad puede ser desconocida.
    rows.push(['Red', a.profile.category ? `${a.profile.name} · ${NETWORK_CATEGORY[a.profile.category] ?? a.profile.category}` : a.profile.name]);
    const conn = [['IPv4', a.profile.ipv4Connectivity], ['IPv6', a.profile.ipv6Connectivity]].filter(([, v]) => v).map(([f, v]) => `${f}: ${labelOf(OS_CONNECTIVITY, v)}`);
    rows.push([`Conectividad según ${os().name}`, conn.join(' · ') || null]);
  }
  if (a.wifi) {
    const w = a.wifi;
    rows.push(['SSID', w.ssid]);
    rows.push(['BSSID (punto de acceso)', w.bssid]);
    const signal = [w.signalPercent !== null ? `${w.signalPercent} %` : null, w.rssiDbm !== null ? `${w.rssiDbm} dBm` : null].filter(Boolean).join(' · ');
    rows.push(['Señal', signal || null]);
    rows.push(['Estándar', w.radioType]);
    rows.push(['Banda', w.bandGHz !== null ? `${String(w.bandGHz).replace('.', ',')} GHz` : null]);
    rows.push(['Canal', Number.isInteger(w.channel) ? String(w.channel) : null]);
  }
  return rows.filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== ''));
}

function adapterPanel(a, isPrimary) {
  const titleId = `adapter-${a.index}`;
  return el(
    'section',
    { class: 'panel adapter', 'aria-labelledby': titleId, dataset: { index: String(a.index) } },
    el(
      'div',
      { class: 'adapter-head' },
      el('h2', { id: titleId, text: a.name }),
      el(
        'div',
        { class: 'badges' },
        isPrimary ? toneBadge('Interfaz activa', 'ok') : null,
        toneBadge(CONNECTION_TYPE[a.type] ?? a.type, 'neutral'),
        toneBadge(labelOf(ADAPTER_STATUS, a.status), toneOf(ADAPTER_STATUS, a.status)),
        sourceBadge('os'),
      ),
    ),
    el(
      'dl',
      { class: 'kv' },
      rowsFor(a).map(([label, value]) => [
        el('dt', { text: label }),
        el('dd', {}, Array.isArray(value) ? el('ul', { class: 'plain-list' }, value.map((v) => el('li', { text: v }))) : value),
      ]),
    ),
  );
}

function content(snapshot) {
  const notes = [];
  if (snapshot.notes.wifiUnavailable) {
    notes.push(
      infoAlert(
        `${os().Name} no entregó los datos Wi-Fi (SSID, señal, banda)`,
        el('p', { text: `Mensaje del sistema: «${snapshot.notes.wifiUnavailable}»` }),
        el('p', {
          text: os().isWindows
            ? 'En Windows 11 puede requerir que los servicios de ubicación estén habilitados. El resto de la información no se ve afectada.'
            : 'El resto de la información no se ve afectada.',
        }),
      ),
    );
  }
  if (snapshot.notes.collectionErrors.length > 0) {
    notes.push(infoAlert('Parte de la información no pudo obtenerse', el('ul', { class: 'scope-list' }, snapshot.notes.collectionErrors.map((e) => el('li', { text: e })))));
  }
  const adapters = snapshot.adapters.length > 0 ? snapshot.adapters.map((a) => adapterPanel(a, a.index === snapshot.primaryIndex)) : [infoAlert('No se encontraron adaptadores de red', el('p', { text: `${os().Name} no informa ningún adaptador visible.` }))];

  return [
    el('p', { class: 'collected-at', text: `Datos reportados por ${os().name} a las ${formatTime(snapshot.collectedAt)}. ${snapshot.adapters.length} adaptador(es).` }),
    ...notes,
    ...adapters,
  ];
}

export async function render({ signal }) {
  const body = el('div', { class: 'page-body' });
  const refresh = el('button', { type: 'button', class: 'btn', text: 'Actualizar' });

  async function load() {
    refresh.disabled = true;
    body.setAttribute('aria-busy', 'true');
    body.replaceChildren(loadingState(`Consultando ${os().toName}…`));
    try {
      const snapshot = await api.network.getSnapshot();
      if (!signal.aborted) body.replaceChildren(...content(snapshot));
    } catch (err) {
      if (!signal.aborted) body.replaceChildren(errorState(err, { title: 'No se pudo obtener la información de red', onRetry: load }));
    } finally {
      body.removeAttribute('aria-busy');
      refresh.disabled = false;
    }
  }

  refresh.addEventListener('click', load);
  await load();

  return el(
    'div',
    { class: 'page' },
    el(
      'header',
      { class: 'page-header page-header-actions' },
      el('div', {}, el('h1', { tabindex: '-1', text: 'Adaptadores' }), el('p', { text: 'Información de los adaptadores de red reportada por el sistema operativo.' })),
      refresh,
    ),
    body,
  );
}
