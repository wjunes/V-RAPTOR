/**
 * Informe para el cliente (fase 14, bloque 14.5): junta los datos de la red y las pruebas elegidas,
 * arma el documento (services/report/client-report.js), lo anonimiza si se pide y lo genera en PDF,
 * Markdown o JSON. El borrador se guarda por red; de cada informe generado se registra la fecha,
 * las opciones y el SHA-256 del archivo, nunca una copia.
 *
 * - Las pruebas de Internet, LAN y diagnósticos no están asociadas a una red: el técnico las elige
 *   dentro de un período, y el informe lo aclara.
 * - La ruta del archivo la elige el proceso principal con el diálogo; la interfaz nunca la envía.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { buildClientReport, clientReportBlocks, defaultOptions, TEST_KINDS } from '../services/report/client-report.js';
import { analyzeWifi } from '../services/wifi/analysis.js';
import { createWifiAnonymizer } from '../services/wifi/anonymize.js';
import { ANONYMOUS_NETWORK, anonymize } from '../services/topology/plan.js';
import { blocksToHtml, blocksToMarkdown, topologyFileName } from '../reports/topology.js';

const CANDIDATE_LIMIT = 500;

/** Día local 'AAAA-MM-DD' → instante ISO del comienzo de ese día en este equipo. */
const dayStart = (s) => new Date(`${s}T00:00:00`).toISOString();
const nextDayStart = (s) => {
  const d = new Date(`${s}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return d.toISOString();
};

/**
 * @param {object} deps
 * @param {{ reportData: (o: { networkId: number }) => object }} deps.topology
 * @param {object} deps.wifiRepo        createWifiRepository
 * @param {object} deps.historyRepo     createHistoryRepository
 * @param {object} deps.reportsRepo     createClientReportRepository
 * @param {{ get: () => object }} deps.settings
 */
export function createClientReportService({ topology, wifiRepo, historyRepo, reportsRepo, settings, renderPdf = null, writeFile = null, chooseSavePath = null, appVersion = 'dev', logoDataUri = null, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, now = () => new Date() }) {
  const range = (period) => ({ from: period?.from ? dayStart(period.from) : undefined, to: period?.to ? nextDayStart(period.to) : undefined });

  /** Pruebas candidatas del período (las más recientes primero), para elegir con casillas. */
  function listCandidates({ period }) {
    const r = range(period);
    const out = {};
    for (const kind of TEST_KINDS) {
      const { items, total } = historyRepo.list(kind, { ...r, limit: CANDIDATE_LIMIT });
      out[kind] = { total, items: items.map((x) => ({ id: x.id, startedAt: x.startedAt, status: x.status, ...brief(kind, x) })) };
    }
    return out;
  }
  const brief = (kind, x) =>
    kind === 'internet'
      ? { text: `${x.serverCity ?? x.serverMachine ?? 'Servidor sin nombre'} · ↓ ${x.downloadMbps ?? '—'} Mbps · ↑ ${x.uploadMbps ?? '—'} Mbps` }
      : kind === 'lan'
        ? { text: `${x.remoteHost ?? '—'} · ${x.protocol?.toUpperCase() ?? ''} · ${x.receivedMbps ?? '—'} Mbps` }
        : { text: `${x.tool} · ${x.target ?? '—'}${x.summary ? ` · ${x.summary}` : ''}` };

  /** Contexto de la pestaña: borrador (o las opciones por defecto), «Elaborado por» e informes generados. */
  function getContext({ networkId }) {
    const draft = reportsRepo.getDraft(networkId);
    const options = draft?.options ?? defaultOptions();
    return { draft: draft ? { options, conclusions: draft.conclusions, updatedAt: draft.updatedAt } : null, options, conclusions: draft?.conclusions ?? null, author: settings.get().reportAuthor ?? null, candidates: listCandidates({ period: options.period }), generated: reportsRepo.listGenerated(networkId) };
  }

  /** Las pruebas elegidas, solo las que están en el período (lo de afuera no entra aunque se haya marcado). */
  function chosenTests(options) {
    const r = range(options.period);
    const out = {};
    for (const kind of TEST_KINDS) {
      const ids = options.tests?.[kind] ?? [];
      out[kind] = historyRepo.getMany(kind, ids).filter((x) => (!r.from || x.startedAt >= r.from) && (!r.to || x.startedAt < r.to)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    }
    return out;
  }

  /** Documento del informe, anonimizado si las opciones lo piden. */
  function buildDocument({ networkId, options, conclusions }) {
    const base = topology.reportData({ networkId });
    const r = range(options.period);
    const events = base.events.filter((e) => (!r.from || e.createdAt >= r.from) && (!r.to || e.createdAt < r.to));
    const ssids = wifiRepo.listSsids(networkId);
    const scans = wifiRepo.latestScansByLocation(networkId);
    let wifi = scans.length ? { analysis: analyzeWifi({ scans, ssids }), findings: base.findings.filter((f) => f.rule.startsWith('wifi-')) } : null;
    let network = base.network;
    let author = settings.get().reportAuthor ?? null;
    let perf = chosenTests(options);
    let text = conclusions;
    let data = { inventory: base.inventory, findings: base.findings, events, wifi, performance: perf, proposal: base.proposal };
    if (options.anonymize) {
      // Primero lo Wi-Fi (vecinas, BSSID y puntos, con la misma numeración que los hallazgos), después los nombres de la red.
      // La anonimización de topología vacía toda clave «location»: el análisis Wi-Fi (que ya trae
      // «Punto N») queda afuera, y sus hallazgos pasan por los mismos reemplazos que el resto.
      const wa = createWifiAnonymizer({ ownSsids: ssids.map((x) => x.ssid), locations: wifiRepo.listLocations(networkId) });
      perf = Object.fromEntries(Object.entries(perf).map(([k, rows]) => [k, rows.map((x) => ({ ...x, interfaceName: null, details: null }))]));
      data = { ...anonymize({ ...data, wifi: null, performance: perf }, base.anonymizeOptions), wifi: wifi ? { analysis: wa.anonymize(wifi.analysis), findings: anonymize(wifi.findings, base.anonymizeOptions) } : null };
      text = text ? anonymize(text, base.anonymizeOptions) : text;
      network = { name: ANONYMOUS_NETWORK, client: null, location: null };
      author = null;
    }
    const doc = buildClientReport({ network, author, generatedAt: now().toISOString(), appVersion, timeZone, options, conclusions: text, data });
    return options.anonymize ? { ...doc, title: 'Informe de la red' } : doc;
  }

  /** Vista previa: los mismos bloques que el PDF, para mostrarlos en la app. */
  function preview(input) {
    const doc = buildDocument(input);
    return { blocks: clientReportBlocks(doc, { timeZone }), sections: doc.sections };
  }

  async function generate({ networkId, options, conclusions, format }) {
    if (!chooseSavePath || !writeFile || (format === 'pdf' && !renderPdf)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La generación del informe no está disponible.', detail: 'sin dependencias de exportación' });
    reportsRepo.saveDraft(networkId, { options, conclusions });
    const doc = buildDocument({ networkId, options, conclusions });
    const file = await chooseSavePath({ defaultName: topologyFileName('informe', options.anonymize ? 'red' : doc.network.name, format, now()), format });
    if (!file) return { saved: false };
    let content;
    if (format === 'json') content = `${JSON.stringify({ generator: { name: 'V-RAPTOR', version: appVersion }, ...doc }, null, 2)}\n`;
    else {
      const blocks = clientReportBlocks(doc, { timeZone });
      content = format === 'markdown' ? blocksToMarkdown(blocks) : await renderPdf(blocksToHtml(blocks, { logoDataUri, landscape: false }), { landscape: false, headerText: doc.network.name });
    }
    try {
      await writeFile(file, content);
    } catch (err) {
      throw new VRaptorError(ErrorCode.PERMISSION, { message: 'No se pudo guardar el archivo en la ubicación elegida.', detail: err?.code, cause: err });
    }
    const sha256 = createHash('sha256').update(content).digest('hex');
    const record = reportsRepo.recordGenerated(networkId, { options, conclusions, format, sha256 });
    return { saved: true, fileName: path.basename(file), sha256, reportId: record.id };
  }

  return {
    getContext,
    listCandidates,
    saveDraft: ({ networkId, options, conclusions }) => reportsRepo.saveDraft(networkId, { options, conclusions }),
    preview,
    generate,
    listGenerated: ({ networkId }) => reportsRepo.listGenerated(networkId),
  };
}
