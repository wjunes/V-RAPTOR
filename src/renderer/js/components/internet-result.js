/**
 * Presentación de un resultado guardado de prueba de Internet (registro de la base local).
 * Usado por la vista Internet y por el Panel.
 */
import { el } from '../dom.js';
import { metricCard } from './metric-card.js';
import { formatDateTime, formatMbps, formatMs } from '../lib/format.js';

const pct = (v) => new Intl.NumberFormat('es', { maximumFractionDigits: v < 10 ? 1 : 0 }).format(v);

/** "65 % de lo contratado" si hay velocidad declarada. */
export function contractedNote(measured, contracted) {
  if (!Number.isFinite(measured) || !Number.isFinite(contracted) || contracted <= 0) return null;
  return `${pct((measured / contracted) * 100)} % de lo contratado (${formatMbps(contracted)} Mbps).`;
}

export function serverLabel(r) {
  const place = [r.serverCity, r.serverCountry].filter(Boolean).join(', ');
  return place || r.serverMachine || 'Servidor desconocido';
}

/** Tarjetas de un resultado. `compact` = solo velocidad y latencia (Panel). */
export function resultCards(r, settings, { compact = false } = {}) {
  const dl = r?.downloadMbps ?? null;
  const ul = r?.uploadMbps ?? null;
  const cards = [
    metricCard({
      label: 'Download',
      source: 'measured',
      value: dl === null ? null : formatMbps(dl),
      unit: 'Mbps',
      reason: r ? 'No medido' : 'Sin mediciones',
      note: contractedNote(dl, settings?.contractedDownloadMbps) ?? (r ? `M-Lab · ${serverLabel(r)}` : 'Realice una prueba en la sección Internet.'),
    }),
    metricCard({
      label: 'Upload',
      source: 'measured',
      value: ul === null ? null : formatMbps(ul),
      unit: 'Mbps',
      reason: r ? 'No medido' : 'Sin mediciones',
      note: contractedNote(ul, settings?.contractedUploadMbps) ?? (r ? 'Según el servidor (TCPInfo).' : null),
    }),
    metricCard({
      label: 'Latencia',
      source: 'measured',
      value: r?.latencyMs == null ? null : formatMs(r.latencyMs),
      unit: 'ms',
      reason: r ? 'No medida' : 'Sin mediciones',
      note: r?.latencyMs != null ? `Mediana de ${r.latencySamples} conexiones TCP en reposo.` : null,
    }),
  ];
  if (compact) return cards;

  cards.push(
    metricCard({
      label: 'Jitter',
      source: 'measured',
      value: r?.jitterMs == null ? null : formatMs(r.jitterMs),
      unit: 'ms',
      reason: 'No medido',
      note: 'Variación media entre muestras de latencia consecutivas.',
    }),
    metricCard({
      label: 'Pérdida de paquetes',
      source: 'measured',
      state: 'unavailable',
      reason: 'No medida',
      note: 'NDT7 funciona sobre TCP y no permite medirla de forma confiable.',
    }),
    metricCard({
      label: 'Retransmisiones TCP',
      source: 'measured',
      value: r?.downloadRetransPct == null ? null : pct(r.downloadRetransPct),
      unit: '%',
      reason: 'No informadas',
      note: 'Durante la descarga, según el servidor. No equivale a pérdida de paquetes.',
    }),
  );
  return cards;
}

export function lastMeasurementCard(r) {
  if (!r) return metricCard({ label: 'Última medición', source: 'measured', state: 'unavailable', reason: 'Sin mediciones', note: el('a', { href: '#/internet', text: 'Medir en la sección Internet' }) });
  return metricCard({ label: 'Última medición', source: 'measured', value: formatDateTime(r.startedAt), textValue: true, note: `${serverLabel(r)} · ${r.status === 'partial' ? 'resultado parcial' : 'completa'}` });
}
