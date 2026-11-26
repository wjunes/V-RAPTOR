/**
 * Gráfico de throughput (Mbps vs. segundos) para descarga y subida, con Chart.js.
 * Chart.js se carga a demanda desde vendor/ (mismo origen; lo permite la CSP).
 * Sin animaciones: los valores se leen mejor y no distraen.
 */
let loading = null;

export function loadChartJs() {
  if (window.Chart) return Promise.resolve(window.Chart);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/chart/chart.umd.min.js';
    s.onload = () => resolve(window.Chart);
    s.onerror = () => {
      loading = null;
      reject(new Error('No se pudo cargar la biblioteca de gráficos.'));
    };
    document.head.append(s);
  });
  return loading;
}

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ downloadLabel?: string, uploadLabel?: string, xTitle?: string }} [opts]
 * @returns {Promise<{ add(direction: 'download'|'upload', tMs: number, mbps: number): void, set(download: Array, upload: Array): void, reset(): void, destroy(): void }>}
 */
export async function createThroughputChart(canvas, { downloadLabel = 'Descarga', uploadLabel = 'Subida', xTitle = 'Tiempo de la fase (s)' } = {}) {
  const Chart = await loadChartJs();
  const text = cssVar('--text-muted');
  const grid = cssVar('--border');
  const chart = new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [
        { label: downloadLabel, data: [], borderColor: cssVar('--accent'), backgroundColor: cssVar('--accent'), borderWidth: 2, pointRadius: 0, tension: 0.2 },
        { label: uploadLabel, data: [], borderColor: cssVar('--user'), backgroundColor: cssVar('--user'), borderWidth: 2, pointRadius: 0, tension: 0.2 },
      ],
    },
    options: {
      animation: false,
      locale: 'es',
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      interaction: { mode: 'nearest', intersect: false },
      scales: {
        x: { type: 'linear', min: 0, suggestedMax: 10, title: { display: true, text: xTitle, color: text }, ticks: { color: text }, grid: { color: grid } },
        y: { type: 'linear', min: 0, title: { display: true, text: 'Throughput (Mbps)', color: text }, ticks: { color: text }, grid: { color: grid } },
      },
      plugins: {
        legend: { labels: { color: text } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y.toFixed(1)} Mbps a ${c.parsed.x.toFixed(1)} s` } },
      },
    },
  });

  const index = { download: 0, upload: 1 };
  return {
    add(direction, tMs, mbps) {
      if (!Number.isFinite(mbps)) return;
      chart.data.datasets[index[direction]].data.push({ x: tMs / 1000, y: mbps });
      chart.update('none');
    },
    /** Series guardadas: [[tMs, mbps], ...] */
    set(download = [], upload = []) {
      chart.data.datasets[0].data = download.map(([t, v]) => ({ x: t / 1000, y: v }));
      chart.data.datasets[1].data = upload.map(([t, v]) => ({ x: t / 1000, y: v }));
      chart.update('none');
    },
    reset() {
      for (const d of chart.data.datasets) d.data = [];
      chart.update('none');
    },
    destroy: () => chart.destroy(),
  };
}
