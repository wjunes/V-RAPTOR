/**
 * Exportaciones Wi-Fi (fase 14, bloque 14.4): un escaneo y la cobertura de una red. Funciones puras.
 * CSV (estándar y para Excel en español) y JSON con la tabla; PDF y Markdown como documento, con
 * los mismos bloques que el resto de las exportaciones de V-RAPTOR. La anonimización se aplica antes
 * (services/wifi/anonymize.js); acá solo se da formato.
 */
import { csvFromColumns } from './export.js';
import { blocksToHtml, blocksToMarkdown } from './topology.js';
import { SIGNAL_LEVELS } from '../services/wifi/analysis.js';

const SOURCE = { wlanapi: 'API de Wi-Fi de Windows (escaneo nuevo)', netsh: 'netsh (lo último que guardó Windows)', nmcli: 'nmcli' };
const STATUS = { completed: 'Completo', failed: 'Fallido', cancelled: 'Cancelado', timeout: 'Tiempo agotado' };
const PROTOCOL = { open: 'Abierta', owe: 'OWE', wep: 'WEP', wpa: 'WPA', wpa2: 'WPA2', wpa3: 'WPA3', 'wpa2/wpa3': 'WPA2/WPA3' };
const AUTH = { personal: 'Personal', enterprise: 'Enterprise' };
export const LEVEL_LABEL = Object.freeze(Object.fromEntries(SIGNAL_LEVELS.map((l) => [l.key, l.label])));

const yes = (b) => (b ? 'Sí' : 'No');
const bandText = (b) => (b ? `${String(b).replace('.', ',')} GHz` : null);
const ssidText = (r) => (r.hidden ? '(oculta)' : r.ssid);

/** Columnas de lo visto en un escaneo. La fila trae `own` (calculado antes de anonimizar). */
export const SCAN_COLUMNS = Object.freeze([
  ['SSID', ssidText, 'text'],
  ['BSSID', (r) => r.bssid, 'text'],
  ['Propia', (r) => yes(r.own), 'text'],
  ['Señal (dBm)', (r) => r.rssiDbm, 'num'],
  ['Señal (%)', (r) => r.signalPercent, 'num'],
  ['Nivel', (r) => LEVEL_LABEL[r.level] ?? null, 'text'],
  ['Banda', (r) => bandText(r.band), 'text'],
  ['Canal', (r) => r.channel, 'num'],
  ['Ancho (MHz)', (r) => r.widthMHz, 'num'],
  ['Canal central', (r) => r.centerChannel, 'num'],
  ['Seguridad', (r) => (r.security?.protocol ? `${PROTOCOL[r.security.protocol] ?? r.security.protocol}${r.security.auth ? ` ${AUTH[r.security.auth]}` : ''}` : null), 'text'],
  ['Cifrado', (r) => (r.security?.ciphers?.length ? r.security.ciphers.join(' ') : null), 'text'],
  ['Estándar', (r) => r.standard, 'text'],
  ['Estaciones', (r) => r.stations, 'num'],
  ['Uso del canal (%)', (r) => r.utilizationPercent, 'num'],
  ['Conectado', (r) => yes(r.connected), 'text'],
]);

export const COVERAGE_COLUMNS = Object.freeze([
  ['SSID', (r) => r.ssid, 'text'],
  ['Invitados', (r) => yes(r.guest), 'text'],
  ['Punto de medición', (r) => r.location ?? '(sin punto)', 'text'],
  ['Fecha del escaneo', (r) => r.startedAt, 'date'],
  ['Visto', (r) => yes(r.seen), 'text'],
  ['BSSID', (r) => r.bssid, 'text'],
  ['Banda', (r) => bandText(r.band), 'text'],
  ['Canal', (r) => r.channel, 'num'],
  ['Señal (dBm)', (r) => r.rssiDbm, 'num'],
  ['Señal (%)', (r) => r.signalPercent, 'num'],
  ['Nivel', (r) => (r.seen ? (LEVEL_LABEL[r.level] ?? 'Sin clasificar (solo %)') : null), 'text'],
]);

export const SCAN_LIMITATIONS = Object.freeze([
  'Es lo que vio la placa de este equipo en ese punto y en ese momento; otro equipo o la misma placa en otra posición pueden ver otra cosa.',
  'La señal en dBm la da la API de Windows; netsh y nmcli solo dan %, y la relación entre % y dBm de cada sistema no está documentada.',
  'Sin ancho de canal (netsh, o nmcli sin BANDWIDTH) el análisis asume 20 MHz.',
  'Las redes vecinas son datos de terceros: se muestran solo para el análisis de canales.',
]);

const cellsOf = (cols, rows) => rows.map((r) => Object.fromEntries(cols.map(([hd, get]) => [hd, get(r) ?? null])));
const head = (meta) => ({ generator: { name: 'V-RAPTOR', version: meta.appVersion }, exportedAt: meta.exportedAt, network: meta.network?.name ?? null, anonymized: meta.anonymized });
const dfOf = (meta) => new Intl.DateTimeFormat('es', { timeZone: meta.timeZone, dateStyle: 'short', timeStyle: 'short' });
const tableRows = (cols, rows, df) => rows.map((r) => cols.map(([, get, type]) => {
  const x = get(r);
  if (x === null || x === undefined || x === '') return '—';
  return type === 'date' ? df.format(new Date(x)) : String(x);
}));
const render = (blocks, format, meta) => (format === 'markdown' ? blocksToMarkdown(blocks) : blocksToHtml(blocks, { logoDataUri: meta.logoDataUri, landscape: true }));

/** Bloques de la ocupación y la sugerencia de un análisis. */
export function analysisBlocks(a) {
  const b = [];
  const b24 = a.bands['2.4'];
  if (b24.networks) {
    b.push({ h: 3, text: '2,4 GHz' }, { table: { headers: ['Canal', 'Redes', 'Propias', 'Vecinas', 'Superpuestas (otro canal)'], rows: b24.channels.map((c) => [c.channel, c.networks, c.own, c.neighbors, c.overlapping].map(String)) } });
  }
  const b5 = a.bands['5'];
  if (b5.networks) {
    b.push({ h: 3, text: '5 GHz' }, { table: { headers: ['Canal', 'DFS', 'Canal principal de', 'Lo cubren', 'Propias', 'Vecinas'], rows: b5.channels.map((c) => [String(c.channel), yes(c.dfs), String(c.primary), String(c.covering), String(c.own), String(c.neighbors)]) } });
  }
  if (a.bands['6'].networks) b.push({ h: 3, text: '6 GHz' }, { p: `${a.bands['6'].networks} red(es) en los canales ${a.bands['6'].channels.map((c) => c.channel).join(', ')}. Sin análisis de superposición.` });
  for (const band of ['2.4', '5']) {
    const s = a.suggestions[band];
    if (!s) continue;
    b.push(
      { h: 3, text: `Canal sugerido en ${bandText(band)}: ${s.channel}` },
      { p: `${s.basis}${s.current.length ? ` Hoy, las redes propias usan el canal ${s.current.join(', ')}.` : ''}` },
      { table: { headers: ['Canal', 'Redes vecinas', 'Ocupación ponderada'], rows: s.candidates.map((c) => [String(c.channel), String(c.networks), String(c.score).replace('.', ',')]) } },
    );
  }
  if (Object.keys(a.suggestions).length) b.push({ p: 'Límites de la sugerencia:' }, { list: a.suggestionLimits });
  if (a.ownSameChannel.length) {
    b.push({ h: 3, text: 'Puntos de acceso propios en el mismo canal (probable competencia)' }, { list: a.ownSameChannel.map((x) => `${x.location ?? 'Sin punto'}: ${bandText(x.band)}, canal ${x.channel}: ${x.bss.map((y) => `${y.ssid ?? '(oculta)'}${y.bssid ? ` (${y.bssid})` : ''} ${y.rssiDbm} dBm`).join('; ')}${x.possiblySameAp ? ' (posiblemente el mismo equipo)' : ''}.`) });
  }
  return b;
}

/**
 * @param {object} scan  escaneo con `bss` (cada uno con `own` y `level`), ya anonimizado si corresponde
 * @param {object} analysis  analyzeWifi de ese escaneo (anonimizado igual)
 * @param {{ format: 'csv'|'csv-es'|'json'|'pdf'|'markdown', meta: { appVersion, exportedAt, timeZone?, network: { name }|null, anonymized: boolean, logoDataUri? } }} o
 */
export function exportWifiScan(scan, analysis, { format, meta }) {
  if (format === 'csv' || format === 'csv-es') return csvFromColumns(SCAN_COLUMNS, scan.bss, { variant: format, timeZone: meta.timeZone });
  const info = { startedAt: scan.startedAt, location: scan.location, source: scan.source, fresh: scan.fresh, status: scan.status, message: scan.message, durationMs: scan.durationMs };
  if (format === 'json') {
    return `${JSON.stringify({ ...head(meta), kind: 'wifi-scan', title: 'Escaneo Wi-Fi', scan: info, count: scan.bss.length, rows: cellsOf(SCAN_COLUMNS, scan.bss), totals: analysis.totals, suggestions: analysis.suggestions, notes: analysis.notes, signalReference: analysis.signalReference, limitations: [...SCAN_LIMITATIONS, ...analysis.suggestionLimits] }, null, 2)}\n`;
  }
  const df = dfOf(meta);
  const blocks = [
    { h: 1, text: 'Escaneo Wi-Fi' },
    { p: `${meta.network ? `Red: ${meta.network.name} · ` : ''}Generado el ${df.format(new Date(meta.exportedAt))} con V-RAPTOR ${meta.appVersion}${meta.anonymized ? ' · Anonimizado' : ''}` },
    { h: 2, text: 'Escaneo' },
    { list: [`Fecha: ${df.format(new Date(scan.startedAt))}.`, `Punto de medición: ${scan.location ?? 'sin indicar'}.`, `Fuente: ${SOURCE[scan.source] ?? scan.source ?? 'ninguna'}${scan.source && !scan.fresh ? ' · resultados guardados por el sistema, no un escaneo nuevo' : ''}.`, `Estado: ${STATUS[scan.status] ?? scan.status}${scan.message ? ` · ${scan.message}` : ''}.`, `${scan.bss.length} BSSID: ${analysis.totals.own} propio(s) y ${analysis.totals.neighbors} vecino(s).`] },
    { h: 2, text: 'Redes vistas' },
    scan.bss.length ? { table: { headers: SCAN_COLUMNS.map(([hd]) => hd), rows: tableRows(SCAN_COLUMNS, scan.bss, df) } } : { p: 'El escaneo no tiene redes.' },
    { h: 2, text: 'Ocupación y sugerencia de canal' },
    ...analysisBlocks(analysis),
  ];
  if (analysis.notes.length) blocks.push({ h: 2, text: 'Notas' }, { list: analysis.notes });
  blocks.push({ h: 2, text: 'Limitaciones' }, { list: [...SCAN_LIMITATIONS, analysis.signalReference] });
  return render(blocks, format, meta);
}

/** Filas de cobertura: una por SSID propio y punto. */
export const coverageRows = (analysis) => analysis.coverage.flatMap((c) => c.points.map((p) => ({ ssid: c.ssid, guest: c.guest, ...p })));

/**
 * @param {object} analysis  analyzeWifi de una red (último escaneo de cada punto), anonimizado si corresponde
 * @param {{ format, meta }} o  como en exportWifiScan
 */
export function exportWifiCoverage(analysis, { format, meta }) {
  const rows = coverageRows(analysis);
  if (format === 'csv' || format === 'csv-es') return csvFromColumns(COVERAGE_COLUMNS, rows, { variant: format, timeZone: meta.timeZone });
  if (format === 'json') {
    return `${JSON.stringify({ ...head(meta), kind: 'wifi-coverage', title: 'Cobertura Wi-Fi', scans: analysis.scans, count: rows.length, rows: cellsOf(COVERAGE_COLUMNS, rows), totals: analysis.totals, suggestions: analysis.suggestions, ownSameChannel: analysis.ownSameChannel, notes: analysis.notes, signalReference: analysis.signalReference, limitations: [...SCAN_LIMITATIONS, ...analysis.suggestionLimits] }, null, 2)}\n`;
  }
  const df = dfOf(meta);
  const blocks = [
    { h: 1, text: 'Cobertura Wi-Fi' },
    { p: `${meta.network ? `Red: ${meta.network.name} · ` : ''}Generado el ${df.format(new Date(meta.exportedAt))} con V-RAPTOR ${meta.appVersion}${meta.anonymized ? ' · Anonimizado' : ''}` },
    { h: 2, text: 'Escaneos incluidos' },
    analysis.scans.length ? { list: analysis.scans.map((s) => `${s.location ?? 'Sin punto'}: ${df.format(new Date(s.startedAt))} · ${SOURCE[s.source] ?? s.source}${s.fresh ? '' : ' · resultados guardados por el sistema'} · ${s.bssCount} BSSID.`) } : { p: 'No hay escaneos completos de esta red.' },
    { h: 2, text: 'Cobertura por punto' },
    rows.length ? { table: { headers: COVERAGE_COLUMNS.map(([hd]) => hd), rows: tableRows(COVERAGE_COLUMNS, rows, df) } } : { p: 'La red no tiene SSID propios marcados: no hay cobertura que mostrar.' },
    { p: analysis.signalReference },
    { h: 2, text: 'Ocupación y sugerencia de canal' },
    ...analysisBlocks(analysis),
  ];
  if (analysis.notes.length) blocks.push({ h: 2, text: 'Notas' }, { list: analysis.notes });
  blocks.push({ h: 2, text: 'Limitaciones' }, { list: SCAN_LIMITATIONS });
  return render(blocks, format, meta);
}

/** Nombre de archivo sugerido: v-raptor-wifi-escaneo-oficina-2026-12-12.pdf */
export { topologyFileName as wifiFileName } from './topology.js';
