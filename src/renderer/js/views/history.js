/**
 * Historial: consulta con filtros, comparación, eliminación y exportación.
 */
import { api } from '../api.js';
import { el } from '../dom.js';
import { errorState, infoAlert, loadingState } from '../components/states.js';
import { toneBadge } from '../components/metric-card.js';
import { loadChartJs } from '../components/throughput-chart.js';
import { formatDateTime, formatMbps, formatMs } from '../lib/format.js';
import { LAN_DIRECTION, LAN_ROLE, TEST_STATUS, labelOf, toneOf } from '../lib/labels.js';

const PAGE = 50;
const KINDS = Object.freeze([
  ['internet', 'Internet'],
  ['lan', 'Red local'],
  ['diag', 'Diagnóstico'],
]);
const OUTCOME = Object.freeze({ ok: ['Correcto', 'ok'], warn: ['Advertencia', 'warn'], fail: ['Falla', 'danger'] });
const TOOL = Object.freeze({ guided: 'Diagnóstico guiado', ping: 'Ping', traceroute: 'Traceroute', dns: 'DNS', tcp: 'Conexión TCP', http: 'HTTP(S)' });
const STATUS_OPTIONS = Object.freeze({
  internet: ['completed', 'partial', 'failed', 'cancelled', 'timeout'],
  lan: ['completed', 'failed', 'cancelled', 'timeout'],
  diag: ['completed', 'failed', 'cancelled', 'timeout'],
});

const num = (v, f = formatMs) => (v === null || v === undefined ? '—' : f(v));
const statusBadge = (r) => toneBadge(labelOf(TEST_STATUS, r.status), toneOf(TEST_STATUS, r.status));
const place = (r) => [r.serverCity, r.serverCountry].filter(Boolean).join(', ') || r.serverMachine || '—';

/** Columnas de la tabla: [encabezado, celda, alineación numérica]. */
const TABLE = {
  internet: [
    ['Fecha', (r) => formatDateTime(r.startedAt)],
    ['Servidor', place],
    ['Descarga (Mbps)', (r) => num(r.downloadMbps, formatMbps), true],
    ['Subida (Mbps)', (r) => num(r.uploadMbps, formatMbps), true],
    ['Latencia (ms)', (r) => num(r.latencyMs), true],
    ['Jitter (ms)', (r) => num(r.jitterMs), true],
    ['Estado', statusBadge],
  ],
  lan: [
    ['Fecha', (r) => formatDateTime(r.startedAt)],
    ['Rol', (r) => labelOf(LAN_ROLE, r.role)],
    ['Otro equipo', (r) => r.remoteHost ?? '—'],
    ['Protocolo', (r) => r.protocol?.toUpperCase() ?? '—'],
    ['Sentido', (r) => (r.direction ? LAN_DIRECTION[r.direction] : '—')],
    ['Throughput (Mbps)', (r) => num(r.receivedMbps ?? r.sentMbps, formatMbps), true],
    ['Estado', statusBadge],
  ],
  diag: [
    ['Fecha', (r) => formatDateTime(r.startedAt)],
    ['Herramienta', (r) => TOOL[r.tool] ?? r.tool],
    ['Destino', (r) => r.target ?? '—'],
    ['Resumen', (r) => r.summary ?? ''],
    ['Resultado', (r) => (r.status === 'completed' ? toneBadge(labelOf(OUTCOME, r.outcome), toneOf(OUTCOME, r.outcome)) : statusBadge(r))],
  ],
};

/** Filas de la comparación: [métrica, valor numérico o texto, unidad, ¿mayor es mejor?]. */
const COMPARE = {
  internet: [
    ['Fecha', (r) => formatDateTime(r.startedAt)],
    ['Servidor', place],
    ['Interfaz', (r) => r.interfaceName ?? '—'],
    ['Descarga', (r) => r.downloadMbps, 'Mbps', true],
    ['Subida', (r) => r.uploadMbps, 'Mbps', true],
    ['Latencia', (r) => r.latencyMs, 'ms', false],
    ['Jitter', (r) => r.jitterMs, 'ms', false],
    ['MinRTT (servidor)', (r) => r.minRttMs, 'ms', false],
    ['Retransmisiones TCP', (r) => r.downloadRetransPct, '%', false],
  ],
  lan: [
    ['Fecha', (r) => formatDateTime(r.startedAt)],
    ['Otro equipo', (r) => r.remoteHost ?? '—'],
    ['Protocolo y sentido', (r) => `${r.protocol?.toUpperCase() ?? '—'} · ${r.direction ? LAN_DIRECTION[r.direction] : '—'}`],
    ['Throughput', (r) => r.receivedMbps ?? r.sentMbps, 'Mbps', true],
    ['Retransmisiones TCP', (r) => r.retransmits, '', false],
    ['Jitter UDP', (r) => r.jitterMs, 'ms', false],
    ['Pérdida UDP', (r) => r.lostPercent, '%', false],
    ['Enlace local', (r) => r.linkSpeedMbps, 'Mbps', null],
  ],
};

function comparison(kind, records) {
  const base = records[0];
  const rows = COMPARE[kind].map(([label, get, unit, higherBetter]) => {
    const cells = records.map((r, i) => {
      const v = get(r);
      if (unit === undefined) return el('td', { text: v ?? '—' });
      if (v === null || v === undefined) return el('td', { class: 'num', text: '—' });
      const b = get(base);
      let delta = null;
      if (i > 0 && Number.isFinite(b) && b !== 0) {
        const pct = ((v - b) / Math.abs(b)) * 100;
        const better = higherBetter === null || Math.abs(pct) < 0.5 ? 'neutral' : pct > 0 === higherBetter ? 'ok' : 'danger';
        delta = el('span', { class: `delta delta-${better}`, text: ` (${pct > 0 ? '+' : ''}${formatMs(pct)} %)` });
      }
      return el('td', { class: 'num' }, `${unit === 'Mbps' ? formatMbps(v) : formatMs(v)}${unit ? ` ${unit}` : ''}`, delta);
    });
    return el('tr', {}, el('th', { scope: 'row', text: label }), ...cells);
  });
  return el(
    'section',
    { class: 'panel', 'aria-labelledby': 'cmp-title' },
    el('div', { class: 'panel-header' }, el('h2', { id: 'cmp-title', text: 'Comparación' }), el('p', { text: 'Las diferencias se calculan respecto de la primera columna (la más reciente de las elegidas). Verde: mejor; rojo: peor.' })),
    el('div', { class: 'table-wrap' }, el('table', { class: 'data-table compare-table' }, el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Métrica' }), records.map((_, i) => el('th', { scope: 'col', text: i === 0 ? 'Referencia' : `Prueba ${i + 1}` })))), el('tbody', {}, rows))),
  );
}

/** Gráfico de evolución de Internet (descarga y subida en el período filtrado). */
async function trendChart(canvas, records) {
  const Chart = await loadChartJs();
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const valid = records.filter((r) => r.status === 'completed' || r.status === 'partial').reverse();
  const pts = (get) => valid.filter((r) => get(r) !== null).map((r) => ({ x: new Date(r.startedAt).getTime(), y: get(r) }));
  const dateFmt = new Intl.DateTimeFormat('es', { dateStyle: 'short', timeStyle: 'short' });
  // Rango del eje: los datos con un margen del 5 %, y como mínimo una hora (con una sola
  // prueba, Chart.js abriría el eje varios años).
  const times = valid.map((r) => new Date(r.startedAt).getTime());
  const lo = Math.min(...times);
  const hi = Math.max(...times);
  const pad = Math.max((hi - lo) * 0.05, 30 * 60 * 1000);
  return new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [
        { label: 'Descarga (Mbps)', data: pts((r) => r.downloadMbps), borderColor: css('--accent'), backgroundColor: css('--accent'), pointRadius: 3, borderWidth: 2 },
        { label: 'Subida (Mbps)', data: pts((r) => r.uploadMbps), borderColor: css('--user'), backgroundColor: css('--user'), pointRadius: 3, borderWidth: 2 },
      ],
    },
    options: {
      animation: false,
      locale: 'es',
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      scales: {
        x: { type: 'linear', min: times.length ? lo - pad : undefined, max: times.length ? hi + pad : undefined, ticks: { color: css('--text-muted'), maxTicksLimit: 8, callback: (v) => dateFmt.format(new Date(v)) }, grid: { color: css('--border') } },
        y: { min: 0, title: { display: true, text: 'Mbps', color: css('--text-muted') }, ticks: { color: css('--text-muted') }, grid: { color: css('--border') } },
      },
      plugins: { legend: { labels: { color: css('--text-muted') } }, tooltip: { callbacks: { title: (items) => dateFmt.format(new Date(items[0].parsed.x)), label: (c) => `${c.dataset.label}: ${formatMbps(c.parsed.y)}` } } },
    },
  });
}

/* ---------- Vista ---------- */

export async function render({ signal }) {
  let kind = 'internet';
  let offset = 0;
  let filter = { from: null, to: null, status: null };
  let page = { items: [], total: 0 };
  const selected = new Set();
  let chart = null;

  const kindGroup = el('fieldset', { class: 'choice-group' }, el('legend', { text: 'Tipo de prueba' }), KINDS.map(([v, t]) => el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'hist-kind', value: v, checked: v === kind }), t)));
  const fromInput = el('input', { id: 'hist-from', class: 'input', type: 'date' });
  const toInput = el('input', { id: 'hist-to', class: 'input', type: 'date' });
  const statusSelect = el('select', { id: 'hist-status', class: 'input' });
  const applyBtn = el('button', { type: 'button', class: 'btn', text: 'Aplicar filtro' });
  const clearBtn = el('button', { type: 'button', class: 'btn btn-link', text: 'Quitar filtro' });
  const filterError = el('span', { class: 'field-error', role: 'alert' });

  const tableSlot = el('div');
  const pager = el('div', { class: 'form-actions' });
  const actionBar = el('div', { class: 'form-actions action-bar' });
  const message = el('div', { role: 'status' });
  const compareSlot = el('div');
  const trendBox = el('section', { class: 'panel', 'aria-labelledby': 'trend-title' }, el('h2', { id: 'trend-title', text: 'Evolución en el período (hasta 500 pruebas)' }), el('div', { class: 'chart-box' }, el('canvas', { role: 'img', 'aria-label': 'Gráfico de descarga y subida a lo largo del tiempo' })));

  const fillStatus = () => {
    statusSelect.replaceChildren(el('option', { value: '', text: 'Todos' }), ...STATUS_OPTIONS[kind].map((s) => el('option', { value: s, text: labelOf(TEST_STATUS, s) })));
  };

  const readFilter = () => {
    const from = fromInput.value ? new Date(`${fromInput.value}T00:00:00`) : null;
    const toDay = toInput.value ? new Date(`${toInput.value}T00:00:00`) : null;
    const to = toDay ? new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate() + 1) : null; // hasta el final del día
    if (from && to && from >= to) {
      filterError.textContent = 'La fecha "desde" debe ser anterior o igual a "hasta".';
      return null;
    }
    filterError.textContent = '';
    return { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null, status: statusSelect.value || null };
  };

  function paintActions() {
    const n = selected.size;
    const canCompare = kind !== 'diag' && n >= 2 && n <= 5;
    const formatSel = el('select', { class: 'input input-inline', 'aria-label': 'Formato de exportación' }, [
      ['csv-es', 'CSV (Excel en español)'],
      ['csv', 'CSV estándar'],
      ['json', 'JSON'],
      ['pdf', 'PDF'],
    ].map(([v, t]) => el('option', { value: v, text: t })));
    const doExport = async (ids) => {
      message.replaceChildren(loadingState('Generando el archivo…'));
      try {
        const r = await api.history.export(kind, formatSel.value, ids ? { ids } : { filter });
        message.replaceChildren(r.saved ? infoAlert('Exportación completada', el('p', { text: `${r.count} registro(s) guardados en ${r.fileName}.` })) : '');
      } catch (err) {
        message.replaceChildren(errorState(err, { title: 'No se pudo exportar' }));
      }
    };
    actionBar.replaceChildren(
      el('span', { class: 'form-status', text: n ? `${n} seleccionada(s)` : 'Seleccione filas para comparar, eliminar o exportar solo esas.' }),
      kind !== 'diag' ? el('button', { type: 'button', class: 'btn', text: 'Comparar', disabled: !canCompare, title: 'Entre 2 y 5 pruebas', onClick: compare }) : null,
      el('button', { type: 'button', class: 'btn', text: 'Eliminar', disabled: n === 0, onClick: confirmDelete }),
      formatSel,
      el('button', { type: 'button', class: 'btn', text: n ? 'Exportar selección' : 'Exportar todo el filtro', disabled: page.total === 0, onClick: () => doExport(n ? [...selected] : null) }),
    );
  }

  function paintTable() {
    const cols = TABLE[kind];
    if (page.items.length === 0) {
      tableSlot.replaceChildren(infoAlert('Sin registros', el('p', { text: filter.from || filter.to || filter.status ? 'No hay pruebas que cumplan el filtro.' : 'Todavía no hay pruebas de este tipo.' })));
    } else {
      const allOnPage = page.items.every((r) => selected.has(r.id));
      const selectAll = el('input', { type: 'checkbox', 'aria-label': 'Seleccionar todas las de esta página', checked: allOnPage });
      selectAll.addEventListener('change', () => {
        for (const r of page.items) selectAll.checked ? selected.add(r.id) : selected.delete(r.id);
        paintTable();
        paintActions();
      });
      tableSlot.replaceChildren(
        el(
          'div',
          { class: 'table-wrap' },
          el(
            'table',
            { class: 'data-table' },
            el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, selectAll), cols.map(([h]) => el('th', { scope: 'col', text: h })))),
            el(
              'tbody',
              {},
              page.items.map((r) => {
                const box = el('input', { type: 'checkbox', checked: selected.has(r.id), 'aria-label': `Seleccionar prueba del ${formatDateTime(r.startedAt)}` });
                box.addEventListener('change', () => {
                  box.checked ? selected.add(r.id) : selected.delete(r.id);
                  paintActions();
                });
                return el('tr', {}, el('td', {}, box), cols.map(([, cell, isNum]) => el('td', { class: isNum ? 'num' : kind === 'diag' ? 'wrap' : null }, cell(r))));
              }),
            ),
          ),
        ),
      );
    }
    const first = page.total ? offset + 1 : 0;
    const last = Math.min(offset + PAGE, page.total);
    pager.replaceChildren(
      el('button', { type: 'button', class: 'btn', text: 'Anteriores', disabled: offset === 0, onClick: () => load(offset - PAGE) }),
      el('span', { class: 'form-status', text: `${first}–${last} de ${page.total}` }),
      el('button', { type: 'button', class: 'btn', text: 'Siguientes', disabled: last >= page.total, onClick: () => load(offset + PAGE) }),
    );
  }

  async function paintTrend() {
    chart?.destroy();
    chart = null;
    trendBox.hidden = kind !== 'internet';
    if (kind !== 'internet' || page.total === 0) {
      trendBox.hidden = true;
      return;
    }
    try {
      const all = await api.history.list('internet', filter, 500, 0);
      if (!signal.aborted) chart = await trendChart(trendBox.querySelector('canvas'), all.items);
    } catch (err) {
      trendBox.replaceChildren(errorState(err, { title: 'Gráfico no disponible' }));
    }
  }

  async function load(newOffset = 0) {
    offset = Math.max(0, newOffset);
    tableSlot.replaceChildren(loadingState());
    try {
      page = await api.history.list(kind, filter, PAGE, offset);
      if (signal.aborted) return;
      paintTable();
      paintActions();
      if (offset === 0) paintTrend();
    } catch (err) {
      tableSlot.replaceChildren(errorState(err, { title: 'No se pudo leer el historial', onRetry: () => load(offset) }));
    }
  }

  async function compare() {
    compareSlot.replaceChildren(loadingState());
    try {
      const ids = page.items.filter((r) => selected.has(r.id)).map((r) => r.id);
      const missing = [...selected].filter((id) => !ids.includes(id));
      const records = await api.history.get(kind, [...ids, ...missing]);
      compareSlot.replaceChildren(comparison(kind, records));
      compareSlot.scrollIntoView({ block: 'start' });
    } catch (err) {
      compareSlot.replaceChildren(errorState(err, { title: 'No se pudo comparar' }));
    }
  }

  function confirmDelete() {
    const n = selected.size;
    const yes = el('button', { type: 'button', class: 'btn btn-danger', text: `Eliminar ${n}` });
    const no = el('button', { type: 'button', class: 'btn', text: 'Cancelar', onClick: () => message.replaceChildren() });
    yes.addEventListener('click', async () => {
      try {
        const r = await api.history.delete(kind, [...selected]);
        selected.clear();
        compareSlot.replaceChildren();
        message.replaceChildren(infoAlert('Registros eliminados', el('p', { text: `Se eliminaron ${r.deleted} registro(s).` })));
        await load(offset);
      } catch (err) {
        message.replaceChildren(errorState(err, { title: 'No se pudo eliminar' }));
      }
    });
    message.replaceChildren(
      el('div', { class: 'alert alert-error', role: 'alertdialog', 'aria-label': 'Confirmar eliminación' }, el('div', { class: 'alert-body' }, el('strong', { text: `¿Eliminar ${n} prueba(s) del historial?` }), el('p', { text: 'Esta acción no se puede deshacer.' }), el('div', { class: 'alert-actions' }, yes, no))),
    );
    no.focus();
  }

  kindGroup.addEventListener('change', (e) => {
    kind = e.target.value;
    selected.clear();
    compareSlot.replaceChildren();
    message.replaceChildren();
    fillStatus();
    filter = { ...filter, status: null };
    load(0);
  });
  applyBtn.addEventListener('click', () => {
    const f = readFilter();
    if (!f) return;
    filter = f;
    selected.clear();
    compareSlot.replaceChildren();
    load(0);
  });
  clearBtn.addEventListener('click', () => {
    fromInput.value = '';
    toInput.value = '';
    statusSelect.value = '';
    filterError.textContent = '';
    filter = { from: null, to: null, status: null };
    load(0);
  });
  signal.addEventListener('abort', () => chart?.destroy());

  fillStatus();
  await load(0);

  return el(
    'div',
    { class: 'page' },
    el('header', { class: 'page-header' }, el('h1', { tabindex: '-1', text: 'Historial' }), el('p', { text: 'Pruebas y diagnósticos guardados en este equipo.' })),
    el(
      'section',
      { class: 'panel', 'aria-labelledby': 'hist-filter-title' },
      el('h2', { id: 'hist-filter-title', class: 'visually-hidden', text: 'Filtros' }),
      kindGroup,
      el(
        'div',
        { class: 'form-row' },
        el('div', { class: 'field' }, el('label', { for: 'hist-from', text: 'Desde' }), fromInput),
        el('div', { class: 'field' }, el('label', { for: 'hist-to', text: 'Hasta (inclusive)' }), toInput),
        el('div', { class: 'field' }, el('label', { for: 'hist-status', text: 'Estado' }), statusSelect),
      ),
      el('div', { class: 'form-actions' }, applyBtn, clearBtn, filterError),
    ),
    trendBox,
    actionBar,
    message,
    tableSlot,
    pager,
    compareSlot,
  );
}
