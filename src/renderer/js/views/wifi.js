/**
 * Wi-Fi (fase 14, bloque 14.4): escaneo a pedido, SSID propios de cada red, análisis de canales y
 * cobertura, redes vistas, BSSID aprobados, historial y exportaciones.
 *
 * - Solo lectura: V-RAPTOR escanea con la placa de este equipo y nunca cambia un punto de acceso.
 * - El análisis se calcula en el proceso principal al leer (último escaneo de cada punto de la red,
 *   o el escaneo elegido si no tiene red); no se guarda.
 * - Las redes vecinas son datos de terceros: se muestran para el análisis y se anonimizan al exportar.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert, loadingState } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { loadChartJs } from '../components/throughput-chart.js';
import { formatDateTime } from '../lib/format.js';
import { field } from './topology-forms.js';

const SOURCE = { wlanapi: 'API de Wi-Fi de Windows', netsh: 'netsh (lo último que guardó Windows)', nmcli: 'nmcli' };
const STATUS = { completed: ['Completo', 'ok'], failed: ['Fallido', 'danger'], cancelled: ['Cancelado', 'neutral'], timeout: ['Tiempo agotado', 'warn'] };
const LEVEL = { good: ['Buena', 'ok'], fair: ['Aceptable', 'neutral'], weak: ['Débil', 'warn'], 'very-weak': ['Muy débil', 'danger'] };
const PROTOCOL = { open: 'Abierta', owe: 'OWE', wep: 'WEP', wpa: 'WPA', wpa2: 'WPA2', wpa3: 'WPA3', 'wpa2/wpa3': 'WPA2/WPA3' };
const FORMATS = [['pdf', 'PDF'], ['markdown', 'Markdown'], ['csv-es', 'CSV (Excel en español)'], ['csv', 'CSV estándar'], ['json', 'JSON']];
const band = (b) => (b ? `${String(b).replace('.', ',')} GHz` : '—');
const dash = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
// Mismos umbrales que SIGNAL_LEVELS de services/wifi/analysis.js (el renderer no importa fuera de src/renderer).
const levelOf = (dbm) => (!Number.isFinite(dbm) ? null : dbm >= -67 ? 'good' : dbm >= -70 ? 'fair' : dbm >= -80 ? 'weak' : 'very-weak');

function signalText(b) {
  const parts = [Number.isFinite(b.rssiDbm) ? `${b.rssiDbm} dBm` : null, Number.isFinite(b.signalPercent) ? `${b.signalPercent} %` : null].filter(Boolean);
  return parts.join(' · ') || '—';
}
function securityText(s) {
  if (!s?.protocol) return 'No reconocida';
  return `${PROTOCOL[s.protocol] ?? s.protocol}${s.auth === 'enterprise' ? ' Enterprise' : s.auth === 'personal' ? ' Personal' : ''}${s.ciphers?.length ? ` (${s.ciphers.join(', ')})` : ''}`;
}
const table = (id, caption, headers, rows) =>
  el('div', { class: 'table-wrap' }, el('table', { class: 'data-table', id }, el('caption', { class: 'visually-hidden', text: caption }), el('thead', {}, el('tr', {}, headers.map((h) => el('th', { scope: 'col', text: h })))), el('tbody', {}, rows)));

function exportControls(prefix, label, onExport) {
  const format = el('select', { id: `${prefix}-format`, class: 'input input-inline', 'aria-label': `Formato: ${label}` }, FORMATS.map(([value, text]) => el('option', { value, text })));
  const anon = el('input', { id: `${prefix}-anon`, type: 'checkbox', checked: true });
  const btn = el('button', { type: 'button', id: `${prefix}-export`, class: 'btn', text: label });
  const msg = el('div', { role: 'status' });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    msg.replaceChildren();
    try {
      const r = await onExport(format.value, anon.checked);
      msg.replaceChildren(r.saved ? infoAlert('Archivo guardado', el('p', { text: r.fileName })) : el('p', { class: 'field-hint', text: 'Exportación cancelada.' }));
    } catch (err) {
      msg.replaceChildren(errorState(err, { title: 'No se pudo exportar' }));
    } finally {
      btn.disabled = false;
    }
  });
  return { node: el('div', {}, el('div', { class: 'form-actions form-actions-wrap' }, format, el('label', { class: 'choice', for: `${prefix}-anon` }, anon, 'Anonimizar (SSID, BSSID, puntos y red)'), btn), msg), btn, msg };
}

export async function render({ signal }) {
  let networks = [];
  try {
    networks = await api.topo.listNetworks();
  } catch {
    networks = [];
  }
  let networkId = networks[0]?.id ?? null;
  let scans = [];
  let selectedScanId = null;
  let ssids = [];
  let approvals = [];
  let running = null;
  let chart = null;

  /* ---------- Escaneo ---------- */
  const networkSelect = el('select', { id: 'wifi-network', class: 'input' });
  const locations = el('datalist', { id: 'wifi-locations' });
  const location = field('wifi-location', 'Punto de medición (opcional)', { maxLength: 80, hint: 'Por ejemplo «Recepción» u «Oficina 2, junto a la ventana». La cobertura se compara por punto.' });
  location.control.setAttribute('list', 'wifi-locations');
  const scanBtn = el('button', { type: 'button', id: 'wifi-scan', class: 'btn btn-primary', text: 'Escanear' });
  const cancelBtn = el('button', { type: 'button', id: 'wifi-cancel', class: 'btn', text: 'Cancelar', hidden: true });
  const scanStatus = el('div', { id: 'wifi-status', role: 'status', 'aria-live': 'polite' });

  /* ---------- Secciones ---------- */
  const ssidSlot = el('div', { id: 'wifi-ssids' });
  const ssidMsg = el('div', { role: 'status' });
  const analysisSlot = el('div', { id: 'wifi-analysis', 'aria-live': 'polite' });
  const networksSlot = el('div', { id: 'wifi-networks' });
  const historySlot = el('div', { id: 'wifi-history' });
  const historyMsg = el('div', { role: 'status' });
  const bandFilter = el('select', { id: 'wifi-filter-band', class: 'input input-inline' }, [['', 'Todas las bandas'], ['2.4', '2,4 GHz'], ['5', '5 GHz'], ['6', '6 GHz']].map(([value, text]) => el('option', { value, text })));
  const ownFilter = el('select', { id: 'wifi-filter-own', class: 'input input-inline' }, [['', 'Propias y vecinas'], ['own', 'Solo propias'], ['neighbors', 'Solo vecinas']].map(([value, text]) => el('option', { value, text })));
  const scanExport = exportControls('wifi-scan', 'Exportar el escaneo', (format, anon) => api.wifi.exportScan(selectedScanId, format, anon));
  const coverageExport = exportControls('wifi-coverage', 'Exportar la cobertura', (format, anon) => api.wifi.exportCoverage(networkId, format, anon));

  const ownSet = () => new Set(ssids.map((s) => s.ssid));
  const approvedSet = () => new Set(approvals.map((a) => a.bssid));

  function paintNetworks() {
    networkSelect.replaceChildren(el('option', { value: '', text: 'Sin red (escaneo suelto)' }), ...networks.map((n) => el('option', { value: String(n.id), selected: n.id === networkId, text: n.client ? `${n.name} · ${n.client}` : n.name })));
    if (networkId === null) networkSelect.value = '';
  }

  /* ---------- SSID propios y aprobados ---------- */
  async function loadSsids() {
    if (networkId === null) {
      ssids = [];
      approvals = [];
      ssidSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Elija una red para marcar sus SSID propios. Sin red, todas las redes se tratan como vecinas.' }));
      return;
    }
    [ssids, approvals] = await Promise.all([api.wifi.listSsids(networkId), api.wifi.listApprovals(networkId)]);
    if (signal.aborted) return;
    const name = field('wifi-ssid-new', 'SSID propio', { maxLength: 32, hint: 'Tal como lo emite el punto de acceso (distingue mayúsculas).' });
    const guest = el('input', { id: 'wifi-ssid-guest', type: 'checkbox' });
    const add = el('button', { type: 'button', id: 'wifi-ssid-add', class: 'btn', text: 'Agregar' });
    add.addEventListener('click', () => addSsid(name.control.value, guest.checked));
    const rows = ssids.map((s) => {
      const g = el('input', { type: 'checkbox', checked: s.guest, 'aria-label': `${s.ssid}: red de invitados` });
      g.addEventListener('change', () => run(() => api.wifi.updateSsid(s.id, { guest: g.checked }), `«${s.ssid}» ${g.checked ? 'quedó marcada' : 'ya no está marcada'} como de invitados.`));
      const remove = el('button', { type: 'button', class: 'btn', text: 'Quitar', 'aria-label': `Quitar ${s.ssid} de los SSID propios` });
      remove.addEventListener('click', () => run(() => api.wifi.removeSsid(s.id), `«${s.ssid}» ya no se considera propia.`));
      return el('tr', { dataset: { ssid: s.ssid } }, el('td', { class: 'wrap', text: s.ssid }), el('td', {}, el('label', { class: 'choice' }, g, 'Invitados')), el('td', {}, remove));
    });
    const approvalRows = approvals.map((a) => {
      const remove = el('button', { type: 'button', class: 'btn', text: 'Quitar', 'aria-label': `Quitar la aprobación de ${a.bssid}` });
      remove.addEventListener('click', () => run(() => api.wifi.removeApproval(a.id), `${a.bssid} ya no está aprobado.`));
      return el('li', { dataset: { bssid: a.bssid } }, el('span', { class: 'mono', text: a.bssid }), ` · ${a.ssid ?? 'sin SSID'} · aprobado ${formatDateTime(a.approvedAt)} `, remove);
    });
    ssidSlot.replaceChildren(
      ssids.length ? table('wifi-ssid-table', 'SSID propios de la red', ['SSID', 'Invitados', ''], rows) : el('p', { class: 'field-hint', text: 'Esta red todavía no tiene SSID propios. También puede marcarlos desde la tabla de redes vistas.' }),
      el('div', { class: 'form-row' }, name.node),
      el('div', { class: 'form-actions' }, el('label', { class: 'choice', for: 'wifi-ssid-guest' }, guest, 'Es la red de invitados'), add),
      el('h3', { text: 'Puntos de acceso aprobados' }),
      el('p', { class: 'field-hint', text: 'Un BSSID nuevo con un SSID propio aparece como hallazgo en Seguridad hasta que lo aprueba. Apruebe solo los que reconoce.' }),
      approvalRows.length ? el('ul', { class: 'scope-list', id: 'wifi-approvals' }, approvalRows) : el('p', { class: 'field-hint', text: 'Ninguno aprobado.' }),
    );
  }

  async function run(action, okText) {
    ssidMsg.replaceChildren();
    try {
      await action();
      ssidMsg.replaceChildren(infoAlert('Listo', el('p', { text: okText })));
      await Promise.all([loadSsids(), loadAnalysis(), paintScan()]);
    } catch (err) {
      ssidMsg.replaceChildren(errorState(err, { title: 'No se pudo guardar' }));
    }
  }
  const addSsid = (ssid, guest = false) => run(() => api.wifi.addSsid({ networkId, ssid, guest, note: null }), `«${ssid}» quedó como SSID propio.`);

  /* ---------- Análisis ---------- */
  async function loadAnalysis() {
    chart?.destroy();
    chart = null;
    const target = networkId !== null ? { networkId } : selectedScanId !== null ? { scanId: selectedScanId } : null;
    coverageExport.node.hidden = networkId === null;
    if (!target) {
      analysisSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Todavía no hay escaneos para analizar.' }));
      return;
    }
    try {
      const a = await api.wifi.analysis(target);
      if (signal.aborted) return;
      analysisSlot.replaceChildren(...renderAnalysis(a));
      const canvas = analysisSlot.querySelector('#wifi-chart');
      if (canvas) chart = await channelChart(canvas, a).catch(() => null);
    } catch (err) {
      analysisSlot.replaceChildren(errorState(err, { title: 'No se pudo calcular el análisis' }));
    }
  }

  function renderAnalysis(a) {
    if (!a.scans.length) return [infoAlert('Sin escaneos completos', el('p', { text: a.notes[0] ?? 'Escanee para ver el análisis.' }))];
    const out = [
      el('p', { id: 'wifi-analysis-summary', text: `${a.totals.networks} BSSID (${a.totals.own} propio(s), ${a.totals.neighbors} vecino(s)) en ${a.scans.length} escaneo(s): ${a.scans.map((s) => `${s.location ?? 'sin punto'} (${formatDateTime(s.startedAt)})`).join(', ')}.` }),
    ];
    if (a.bands['2.4'].networks || a.bands['5'].networks) {
      out.push(el('h3', { text: 'Ocupación por canal' }), el('div', { class: 'chart-box' }, el('canvas', { id: 'wifi-chart', role: 'img', 'aria-label': 'Redes propias y vecinas por canal de 20 MHz, en 2,4 y 5 GHz. Los datos están en las tablas siguientes.' })));
      const b24 = a.bands['2.4'];
      if (b24.networks) out.push(el('h4', { text: '2,4 GHz' }), table('wifi-occupancy-24', 'Ocupación en 2,4 GHz', ['Canal', 'Redes', 'Propias', 'Vecinas', 'Superpuestas desde otro canal'], b24.channels.map((c) => el('tr', {}, [c.channel, c.networks, c.own, c.neighbors, c.overlapping].map((x) => el('td', { text: String(x) }))))));
      for (const o of b24.own) out.push(el('p', { class: 'field-hint', text: `${o.ssid} (canal ${o.channel}${o.widthKnown ? `, ${o.widthMHz} MHz` : ', ancho supuesto 20 MHz'}): ${o.sameChannel.length} red(es) vecina(s) en el mismo canal (comparten el tiempo de aire) y ${o.overlapping.length} superpuesta(s) desde otro canal.` }));
      const b5 = a.bands['5'];
      if (b5.networks) out.push(el('h4', { text: '5 GHz' }), table('wifi-occupancy-5', 'Ocupación en 5 GHz', ['Canal', 'DFS', 'Principal de', 'Lo cubren', 'Propias', 'Vecinas'], b5.channels.map((c) => el('tr', {}, el('td', { text: String(c.channel) }), el('td', {}, c.dfs ? toneBadge('DFS', 'warn') : '—'), ...[c.primary, c.covering, c.own, c.neighbors].map((x) => el('td', { text: String(x) }))))));
      if (b5.channels.some((c) => c.dfs)) out.push(el('p', { class: 'field-hint', text: 'DFS (canales 52 a 144): el punto de acceso puede tener que dejar el canal si detecta un radar. Es informativo.' }));
    }
    if (a.bands['6'].networks) out.push(el('h4', { text: '6 GHz' }), el('p', { text: `${a.bands['6'].networks} red(es) en los canales ${a.bands['6'].channels.map((c) => c.channel).join(', ')}. Sin análisis de superposición: hay muchos canales libres y pocos datos.` }));

    out.push(el('h3', { text: 'Cobertura por punto' }));
    if (!a.coverage.length) out.push(el('p', { class: 'field-hint', text: 'Marque los SSID propios de la red para ver su cobertura.' }));
    else {
      const rows = a.coverage.flatMap((c) =>
        c.points.map((p) =>
          el(
            'tr',
            {},
            el('td', { class: 'wrap', text: c.ssid }),
            el('td', { class: 'wrap', text: p.location ?? 'Sin punto' }),
            el('td', {}, p.seen ? signalText(p) : toneBadge('No visto', 'danger')),
            el('td', {}, p.level ? toneBadge(...LEVEL[p.level]) : p.seen ? el('span', { class: 'field-hint', text: 'Sin clasificar (solo %)' }) : '—'),
            el('td', { text: p.seen ? `${band(p.band)}, canal ${dash(p.channel)}` : '—' }),
            el('td', { class: 'mono', text: dash(p.bssid) }),
          ),
        ),
      );
      out.push(table('wifi-coverage', 'Cobertura de los SSID propios por punto de medición', ['SSID', 'Punto', 'Mejor señal', 'Nivel', 'Banda y canal', 'BSSID'], rows), el('p', { class: 'field-hint', text: a.signalReference }));
    }

    const sug = ['2.4', '5'].filter((b) => a.suggestions[b]);
    if (sug.length) {
      out.push(
        el('h3', { text: 'Sugerencia de canal' }),
        el(
          'div',
          { id: 'wifi-suggestions', class: 'stack' },
          sug.map((b) => {
            const s = a.suggestions[b];
            return el('div', { dataset: { band: b } }, el('p', {}, el('strong', { text: `${band(b)}: canal ${s.channel}` }), s.current.length ? ` · hoy las redes propias usan el ${s.current.join(', ')}` : ''), el('p', { class: 'field-hint', text: s.basis }), el('p', { class: 'field-hint', text: `Candidatos: ${s.candidates.map((c) => `${c.channel} (${c.networks} red(es), ocupación ${String(c.score).replace('.', ',')})`).join(' · ')}.` }));
          }),
          el('ul', { class: 'scope-list' }, a.suggestionLimits.map((l) => el('li', { text: l }))),
        ),
      );
    }
    if (a.ownSameChannel.length) out.push(el('h3', { text: 'Puntos de acceso propios en el mismo canal' }), el('ul', { class: 'scope-list', id: 'wifi-same-channel' }, a.ownSameChannel.map((x) => el('li', {}, toneBadge('Probable', 'warn'), ` ${x.location ?? 'Sin punto'}: ${band(x.band)}, canal ${x.channel}: ${x.bss.map((y) => `${y.ssid} (${y.bssid}, ${y.rssiDbm} dBm)`).join('; ')}${x.possiblySameAp ? '. Posiblemente el mismo equipo con varios SSID.' : '.'}`))));
    if (a.notes.length) out.push(el('h3', { text: 'Notas' }), el('ul', { class: 'scope-list', id: 'wifi-notes' }, a.notes.map((n) => el('li', { text: n }))));
    return out;
  }

  async function channelChart(canvas, a) {
    const Chart = await loadChartJs();
    if (signal.aborted) return null;
    const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const items = [...a.bands['2.4'].channels.map((c) => ({ label: `2,4 · ${c.channel}`, own: c.own, neighbors: c.neighbors })), ...a.bands['5'].channels.map((c) => ({ label: `5 · ${c.channel}${c.dfs ? ' DFS' : ''}`, own: c.own, neighbors: c.neighbors }))];
    const text = css('--text-muted');
    const grid = css('--border');
    return new Chart(canvas, {
      type: 'bar',
      data: { labels: items.map((i) => i.label), datasets: [{ label: 'Propias', data: items.map((i) => i.own), backgroundColor: css('--accent') }, { label: 'Vecinas', data: items.map((i) => i.neighbors), backgroundColor: css('--user') }] },
      options: { animation: false, locale: 'es', responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { color: text }, grid: { color: grid } }, y: { stacked: true, beginAtZero: true, ticks: { color: text, precision: 0 }, grid: { color: grid }, title: { display: true, text: 'Redes', color: text } } }, plugins: { legend: { labels: { color: text } } } },
    });
  }

  /* ---------- Redes vistas ---------- */
  async function paintScan() {
    scanExport.node.hidden = selectedScanId === null;
    if (selectedScanId === null) {
      networksSlot.replaceChildren(el('p', { class: 'field-hint', text: 'Elija un escaneo del historial o escanee ahora.' }));
      return;
    }
    let scan;
    try {
      scan = await api.wifi.getScan(selectedScanId);
    } catch (err) {
      networksSlot.replaceChildren(errorState(err, { title: 'No se pudo leer el escaneo' }));
      return;
    }
    if (signal.aborted) return;
    const own = ownSet();
    const approved = approvedSet();
    const head = el('p', { id: 'wifi-scan-info' }, toneBadge(...(STATUS[scan.status] ?? [scan.status, 'neutral'])), ` ${formatDateTime(scan.startedAt)} · ${scan.location ?? 'sin punto'} · ${SOURCE[scan.source] ?? 'sin fuente'}${scan.source && !scan.fresh ? ' · resultados guardados por el sistema, no un escaneo nuevo' : ''} · ${scan.bss.length} BSSID`);
    const msg = scan.message ? infoAlert(scan.status === 'completed' ? 'Aviso del sistema' : 'El escaneo no entregó redes', el('p', { text: scan.message })) : null;
    const list = scan.bss.filter((b) => (!bandFilter.value || b.band === bandFilter.value) && (!ownFilter.value || (ownFilter.value === 'own') === (!b.hidden && own.has(b.ssid))));
    const rows = list.map((b) => {
      const isOwn = !b.hidden && own.has(b.ssid);
      const actions = [];
      if (networkId !== null && scan.networkId === networkId && !isOwn && !b.hidden && b.ssid) {
        const mark = el('button', { type: 'button', class: 'btn', text: 'Es propia', 'aria-label': `Marcar ${b.ssid} como SSID propio` });
        mark.addEventListener('click', () => addSsid(b.ssid));
        actions.push(mark);
      }
      if (networkId !== null && scan.networkId === networkId && isOwn && b.bssid && !approved.has(b.bssid)) {
        const ok = el('button', { type: 'button', class: 'btn', text: 'Aprobar', 'aria-label': `Aprobar el punto de acceso ${b.bssid}` });
        ok.addEventListener('click', () => run(() => api.wifi.approveBssid({ networkId, bssid: b.bssid, ssid: b.ssid, note: null }), `${b.bssid} quedó aprobado.`));
        actions.push(ok);
      }
      const lvl = levelOf(b.rssiDbm);
      return el(
        'tr',
        { dataset: { bssid: b.bssid ?? '' } },
        el('td', { class: 'wrap' }, b.hidden ? el('span', { class: 'field-hint', text: '(oculta)' }) : b.ssid, b.connected ? el('div', {}, toneBadge('Conectado', 'ok')) : null),
        el('td', {}, isOwn ? toneBadge('Propia', 'ok') : 'Vecina', isOwn && b.bssid && approved.has(b.bssid) ? el('div', { class: 'field-hint', text: 'Aprobado' }) : null),
        el('td', {}, signalText(b), lvl ? el('div', {}, toneBadge(...LEVEL[lvl])) : null),
        el('td', { text: band(b.band) }),
        el('td', { text: dash(b.channel) }),
        el('td', { text: b.widthMHz ? `${b.widthMHz} MHz` : '—' }),
        el('td', { class: 'wrap', text: securityText(b.security) }),
        el('td', { text: dash(b.standard) }),
        el('td', { text: b.stations !== null || b.utilizationPercent !== null ? `${dash(b.stations)} est. · ${b.utilizationPercent !== null ? `${Math.round(b.utilizationPercent)} %` : '—'}` : '—' }),
        el('td', { class: 'mono', text: dash(b.bssid) }),
        el('td', {}, actions.length ? el('div', { class: 'cell-actions cell-stack' }, actions) : '—'),
      );
    });
    networksSlot.replaceChildren(
      head,
      msg,
      el('div', { class: 'form-actions' }, el('label', { for: 'wifi-filter-band', class: 'visually-hidden', text: 'Banda' }), bandFilter, el('label', { for: 'wifi-filter-own', class: 'visually-hidden', text: 'Propias o vecinas' }), ownFilter),
      rows.length ? table('wifi-bss-table', 'Redes vistas en el escaneo', ['SSID', 'Propia', 'Señal', 'Banda', 'Canal', 'Ancho', 'Seguridad', 'Estándar', 'Estaciones y uso', 'BSSID', 'Acciones'], rows) : el('p', { class: 'field-hint', text: scan.bss.length ? 'Ninguna red con ese filtro.' : 'Sin redes.' }),
    );
  }
  bandFilter.addEventListener('change', paintScan);
  ownFilter.addEventListener('change', paintScan);

  /* ---------- Historial ---------- */
  async function loadHistory() {
    scans = await api.wifi.listScans(networkId);
    if (signal.aborted) return;
    if (selectedScanId !== null && !scans.some((s) => s.id === selectedScanId)) selectedScanId = null;
    selectedScanId ??= scans.find((s) => s.status === 'completed')?.id ?? scans[0]?.id ?? null;
    if (!scans.length) {
      historySlot.replaceChildren(el('p', { class: 'field-hint', text: networkId === null ? 'No hay escaneos sin red.' : 'Esta red todavía no tiene escaneos.' }));
      return;
    }
    historySlot.replaceChildren(
      table(
        'wifi-history-table',
        'Escaneos',
        ['Fecha', 'Punto', 'Estado', 'Fuente', 'BSSID', 'Acciones'],
        scans.map((s) => {
          const view = el('button', { type: 'button', class: 'btn', text: s.id === selectedScanId ? 'Viendo' : 'Ver', disabled: s.id === selectedScanId, 'aria-label': `Ver el escaneo del ${formatDateTime(s.startedAt)}` });
          view.addEventListener('click', async () => {
            selectedScanId = s.id;
            await Promise.all([loadHistory(), paintScan(), networkId === null ? loadAnalysis() : null]);
          });
          const del = el('button', { type: 'button', class: 'btn', text: 'Borrar', 'aria-label': `Borrar el escaneo del ${formatDateTime(s.startedAt)}` });
          del.addEventListener('click', () => confirmDelete(s));
          return el(
            'tr',
            { dataset: { scanId: String(s.id) } },
            el('td', { text: formatDateTime(s.startedAt) }),
            el('td', { class: 'wrap', text: s.location ?? '—' }),
            el('td', {}, toneBadge(...(STATUS[s.status] ?? [s.status, 'neutral']))),
            el('td', { text: s.source ? `${s.source}${s.fresh ? '' : ' (guardado)'}` : '—' }),
            el('td', { text: String(s.bssCount) }),
            el('td', {}, el('div', { class: 'cell-actions' }, view, del)),
          );
        }),
      ),
    );
  }

  function confirmDelete(s) {
    const yes = el('button', { type: 'button', class: 'btn btn-primary', text: 'Borrar' });
    const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => historyMsg.replaceChildren() });
    yes.addEventListener('click', async () => {
      try {
        await api.wifi.deleteScan(s.id);
        historyMsg.replaceChildren(infoAlert('Escaneo borrado', el('p', { text: `El escaneo del ${formatDateTime(s.startedAt)} y lo visto en él se borraron.` })));
        if (selectedScanId === s.id) selectedScanId = null;
        await refreshAll();
      } catch (err) {
        historyMsg.replaceChildren(errorState(err, { title: 'No se pudo borrar' }));
      }
    });
    historyMsg.replaceChildren(el('div', { class: 'alert', role: 'alertdialog', 'aria-label': 'Confirmar el borrado' }, el('div', { class: 'alert-body' }, el('strong', { text: `¿Borrar el escaneo del ${formatDateTime(s.startedAt)}?` }), el('p', { text: 'Se borra lo visto en él. No se puede deshacer.' }), el('div', { class: 'alert-actions' }, yes, no))));
    yes.focus();
  }

  async function loadLocations() {
    const list = networkId === null ? [] : await api.wifi.listLocations(networkId).catch(() => []);
    locations.replaceChildren(...list.map((l) => el('option', { value: l })));
  }

  async function refreshAll() {
    try {
      await Promise.all([loadSsids(), loadLocations()]);
      await loadHistory();
      await Promise.all([loadAnalysis(), paintScan()]);
    } catch (err) {
      if (!signal.aborted) analysisSlot.replaceChildren(errorState(err, { title: 'No se pudieron leer los datos Wi-Fi', onRetry: refreshAll }));
    }
  }

  networkSelect.addEventListener('change', async () => {
    networkId = networkSelect.value ? Number(networkSelect.value) : null;
    selectedScanId = null;
    ssidMsg.replaceChildren();
    historyMsg.replaceChildren();
    await refreshAll();
  });

  /* ---------- Escanear ---------- */
  function setRunning(r) {
    running = r;
    scanBtn.disabled = Boolean(r);
    networkSelect.disabled = Boolean(r);
    cancelBtn.hidden = !r;
  }
  scanBtn.addEventListener('click', async () => {
    scanStatus.replaceChildren();
    try {
      const loc = location.control.value.trim();
      const { jobId } = await api.wifi.scan(networkId, loc === '' ? null : loc);
      setRunning({ jobId });
      scanStatus.replaceChildren(loadingState('Escaneando con la placa Wi-Fi de este equipo… puede tardar unos segundos.'));
      // El escaneo pudo terminar antes de que llegara la respuesta (por ejemplo, si falla al instante).
      if (early.has(jobId)) await onFinished(early.get(jobId));
    } catch (err) {
      scanStatus.replaceChildren(errorState(err, { title: 'No se pudo escanear' }));
    }
  });
  cancelBtn.addEventListener('click', () => running && api.wifi.cancel(running.jobId).catch(() => {}));

  // Eventos 'finished' que llegan antes de conocer el jobId del escaneo pedido.
  const early = new Map();
  const unsubscribe = api.wifi.onEvent((e) => {
    if (signal.aborted || e.type !== 'finished') return;
    if (e.jobId === running?.jobId) onFinished(e);
    else early.set(e.jobId, e);
  });
  async function onFinished(e) {
    early.delete(e.jobId);
    setRunning(null);
    const [text, tone] = STATUS[e.status] ?? [e.status, 'neutral'];
    scanStatus.replaceChildren(e.status === 'completed' ? infoAlert('Escaneo terminado', el('p', {}, toneBadge(text, tone), ' Lo visto quedó guardado.')) : errorState(e.error ?? { message: 'El sistema no entregó redes. El escaneo quedó guardado como fallido, con el motivo.' }, { title: `Escaneo ${text.toLowerCase()}` }));
    if (e.scanId) selectedScanId = e.scanId;
    await refreshAll();
  }
  signal.addEventListener('abort', () => {
    unsubscribe();
    chart?.destroy();
  });

  // Estado inicial: un escaneo en curso (por ejemplo, al volver a la vista).
  try {
    const st = await api.wifi.getState();
    if (st.running) {
      networkId = st.running.networkId;
      setRunning({ jobId: st.running.jobId });
      scanStatus.replaceChildren(loadingState('Hay un escaneo en curso…'));
    }
  } catch {
    /* sin estado: se muestra la vista igual */
  }
  paintNetworks();
  await refreshAll();

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Wi-Fi' }), el('p', { text: 'Redes Wi-Fi que ve la placa de este equipo: ocupación de canales, cobertura por punto y sugerencia de canal. Solo lectura: V-RAPTOR no cambia la configuración de ningún punto de acceso.' })),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'wifi-scan-title' },
      el('div', { class: 'panel-header' }, el('h2', { id: 'wifi-scan-title', text: 'Escanear' }), el('p', { text: 'Asocie el escaneo a una red de la Topología para que cuente en su análisis y en su informe. Las redes vecinas son datos de terceros: quedan en este equipo y se anonimizan al exportar.' })),
      el('div', { class: 'form-row' }, el('div', { class: 'field' }, el('label', { for: 'wifi-network', text: 'Red' }), networkSelect), location.node, locations),
      el('div', { class: 'form-actions' }, scanBtn, cancelBtn),
      scanStatus,
    ),
    el('section', { class: 'panel', 'aria-labelledby': 'wifi-ssids-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'wifi-ssids-title', text: 'SSID propios de la red' }), el('p', { text: 'Los SSID que pertenecen a la red. Con ellos el análisis distingue los puntos de acceso propios de los vecinos, y Seguridad revisa su cifrado.' })), ssidMsg, ssidSlot),
    el('section', { class: 'panel', 'aria-labelledby': 'wifi-analysis-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'wifi-analysis-title', text: 'Análisis' }), el('p', { text: 'Con una red: el último escaneo de cada punto de medición. Sin red: el escaneo elegido. Se calcula al leer.' })), analysisSlot, coverageExport.node),
    el('section', { class: 'panel', 'aria-labelledby': 'wifi-bss-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'wifi-bss-title', text: 'Redes vistas' })), networksSlot, scanExport.node),
    el('section', { class: 'panel', 'aria-labelledby': 'wifi-history-title' }, el('div', { class: 'panel-header' }, el('h2', { id: 'wifi-history-title', text: 'Historial de escaneos' })), historyMsg, historySlot),
  );
}
