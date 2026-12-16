/**
 * Informe para el cliente (fase 14, §4). Funciones puras: el proceso principal junta los datos de
 * la red (inventario, seguridad, cambios, Wi-Fi, propuesta) y las pruebas que eligió el técnico, y
 * acá se arma el documento y sus bloques (los mismos para la vista previa, el PDF y el Markdown).
 *
 * - El resumen son frases calculadas a partir de los datos, sin valoraciones.
 * - Una sección elegida sin datos no se incluye vacía: se omite y el índice lo dice.
 * - Las conclusiones del técnico son el único texto que no sale de los datos, y se rotulan así.
 */
import { documentBlocks, CHANGE_KIND_LABEL, INTEL_LABEL, LABELS, TABLES, fwPolicyText } from '../../reports/topology.js';
import { analysisBlocks, coverageRows, COVERAGE_COLUMNS, SCAN_LIMITATIONS } from '../../reports/wifi.js';
import { LIMITATIONS } from '../../reports/definitions.js';

export const SECTIONS = Object.freeze([
  ['summary', 'Resumen'],
  ['inventory', 'Inventario'],
  ['security', 'Seguridad'],
  ['changes', 'Cambios'],
  ['wifi', 'Wi-Fi'],
  ['performance', 'Rendimiento'],
  ['proposal', 'Propuesta'],
  ['conclusions', 'Conclusiones y recomendaciones del técnico'],
  ['methodology', 'Metodología y limitaciones'],
]);
export const SECTION_KEYS = Object.freeze(SECTIONS.map(([k]) => k));
export const TEST_KINDS = Object.freeze(['internet', 'lan', 'diag']);

const { SEVERITY, CERTAINTY, STATUS, TYPE } = LABELS;
const SEV_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const SEV_WORD = { critical: ['crítico', 'críticos'], high: ['alto', 'altos'], medium: ['medio', 'medios'], low: ['bajo', 'bajos'], info: ['informativo', 'informativos'] };
const EVENT_STATUS = { new: 'Nuevo', reviewed: 'Revisado', expected: 'Esperado' };
const TEST_STATUS = { completed: 'Completa', partial: 'Parcial', failed: 'Fallida', cancelled: 'Cancelada', timeout: 'Tiempo agotado' };
const OUTCOME = { ok: 'Correcto', warn: 'Advertencia', fail: 'Falla' };
const TOOL = { guided: 'Diagnóstico guiado', ping: 'Ping', traceroute: 'Traceroute', dns: 'DNS', tcp: 'Conexión TCP', http: 'HTTP(S)' };
const KIND_TITLE = { internet: 'Pruebas de Internet', lan: 'Pruebas de red local (iperf3)', diag: 'Diagnósticos de conectividad' };

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const num = (x) => (Number.isFinite(x) ? String(Math.round(x * 10) / 10).replace('.', ',') : '—');
const v = (x) => (x === null || x === undefined || x === '' ? '—' : String(x));

/** Mediana, mínimo y máximo de los valores numéricos; null si no hay ninguno. */
export function stats(values) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return { n: xs.length, median: xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2, min: xs[0], max: xs.at(-1) };
}

/** Opciones por defecto: todas las secciones, sin período ni pruebas. */
export function defaultOptions() {
  return { sections: Object.fromEntries(SECTION_KEYS.map((k) => [k, true])), period: { from: null, to: null }, tests: { internet: [], lan: [], diag: [] }, anonymize: false };
}

const usable = (r) => r.status === 'completed' || r.status === 'partial';

function performanceOf(perf) {
  const out = {};
  for (const kind of TEST_KINDS) {
    const rows = perf?.[kind] ?? [];
    if (!rows.length) continue;
    const ok = rows.filter(usable);
    if (kind === 'internet') out[kind] = { rows, download: stats(ok.map((r) => r.downloadMbps)), upload: stats(ok.map((r) => r.uploadMbps)), latency: stats(ok.map((r) => r.latencyMs)) };
    else if (kind === 'lan') out[kind] = { rows, received: stats(ok.map((r) => r.receivedMbps)) };
    else out[kind] = { rows, outcomes: { ok: rows.filter((r) => r.outcome === 'ok').length, warn: rows.filter((r) => r.outcome === 'warn').length, fail: rows.filter((r) => r.outcome === 'fail').length } };
  }
  return out;
}

/** Mejor nivel de señal propia en cada punto (el último escaneo de cada punto). */
function wifiPoints(analysis) {
  const byScan = new Map(analysis.scans.map((s) => [s.id, { location: s.location, levels: [], seen: false, percentOnly: false }]));
  for (const c of analysis.coverage) {
    for (const p of c.points) {
      const x = byScan.get(p.scanId);
      if (!x || !p.seen) continue;
      x.seen = true;
      if (p.level) x.levels.push(p.level);
      else x.percentOnly = true;
    }
  }
  const order = ['good', 'fair', 'weak', 'very-weak'];
  return [...byScan.values()].map((x) => ({ ...x, best: x.levels.sort((a, b) => order.indexOf(a) - order.indexOf(b))[0] ?? null }));
}

/**
 * @param {object} input
 * @param {{ name: string, client?: string|null, location?: string|null }} input.network
 * @param {string|null} input.author
 * @param {string} input.generatedAt  ISO
 * @param {string} input.appVersion
 * @param {string} [input.timeZone]
 * @param {{ sections: Record<string, boolean>, period: { from: string|null, to: string|null }, tests: object, anonymize?: boolean }} input.options
 * @param {string|null} input.conclusions
 * @param {object} input.data  { inventory, findings, events, wifi, performance, proposal } (ver arriba)
 */
export function buildClientReport({ network, author = null, generatedAt, appVersion, timeZone, options, conclusions = null, data }) {
  const df = new Intl.DateTimeFormat('es', { timeZone, dateStyle: 'short' });
  const date = (iso) => (iso ? df.format(new Date(iso)) : '—');
  const inv = data.inventory ?? null;
  const findings = data.findings ?? [];
  const guest = data.guestIsolation ?? [];
  const events = data.events ?? [];
  const wifi = data.wifi?.analysis?.scans?.length ? data.wifi : null;
  const perf = performanceOf(data.performance);
  const proposal = data.proposal ?? null;
  const text = (conclusions ?? '').trim();

  const has = {
    summary: true,
    inventory: Boolean(inv && (inv.deviceCount > 0 || inv.lastRun)),
    security: findings.length > 0 || guest.length > 0,
    changes: events.length > 0,
    wifi: Boolean(wifi),
    performance: Object.keys(perf).length > 0,
    proposal: Boolean(proposal),
    conclusions: text.length > 0,
    methodology: true,
  };
  const NO_DATA = {
    inventory: 'la red no tiene relevamientos ni equipos',
    security: 'no hay hallazgos de seguridad',
    changes: 'no hay cambios registrados en el período',
    wifi: 'no hay escaneos Wi-Fi completos de esta red',
    performance: 'no se eligieron pruebas',
    proposal: 'no hay una propuesta aceptada',
    conclusions: 'el técnico no escribió conclusiones',
  };
  const sections = SECTIONS.map(([key, title]) => {
    const selected = options.sections?.[key] !== false;
    const status = !selected ? 'not-selected' : has[key] ? 'included' : 'no-data';
    return { key, title, status, reason: status === 'not-selected' ? 'no incluida por el técnico' : status === 'no-data' ? `omitida: ${NO_DATA[key]}` : null };
  });
  const included = new Set(sections.filter((s) => s.status === 'included').map((s) => s.key));

  // Hallazgos por estado (activos = abiertos).
  const active = findings.filter((f) => f.status === 'open').sort((a, b) => SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(b.severity));
  const accepted = findings.filter((f) => f.status === 'accepted');
  const falsePositive = findings.filter((f) => f.status === 'false-positive');
  const resolved = findings.filter((f) => f.status === 'resolved');

  /* ---------- Resumen (frases calculadas) ---------- */
  const summary = [];
  if (included.has('inventory')) summary.push(`Se relevaron ${plural(inv.deviceCount, 'equipo', 'equipos')} en ${plural(inv.segmentCount, 'segmento', 'segmentos')}${inv.lastRun ? `; último relevamiento completo del ${date(inv.lastRun.startedAt)}` : ''}.`);
  if (included.has('security')) {
    const by = SEV_ORDER.map((s) => [s, active.filter((f) => f.severity === s).length]).filter(([, n]) => n);
    summary.push(active.length ? `${plural(active.length, 'hallazgo activo', 'hallazgos activos')}: ${by.map(([s, n]) => `${n} ${SEV_WORD[s][n === 1 ? 0 : 1]}`).join(', ')}.` : 'Ningún hallazgo activo.');
    const other = [accepted.length && plural(accepted.length, 'con riesgo aceptado', 'con riesgo aceptado'), falsePositive.length && plural(falsePositive.length, 'falso positivo', 'falsos positivos'), resolved.length && plural(resolved.length, 'resuelto', 'resueltos')].filter(Boolean);
    if (other.length) summary.push(`Además: ${other.join(', ')}.`);
  }
  if (included.has('changes')) {
    const c = (s) => events.filter((e) => e.status === s).length;
    summary.push(`${plural(events.length, 'cambio registrado', 'cambios registrados')} en el período: ${c('new')} sin revisar, ${c('reviewed')} revisado(s) y ${c('expected')} esperado(s).`);
  }
  if (included.has('wifi')) {
    const pts = wifiPoints(wifi.analysis);
    if (!wifi.analysis.coverage.length) summary.push(`Wi-Fi: ${plural(wifi.analysis.totals.networks, 'red vista', 'redes vistas')} en ${plural(pts.length, 'punto', 'puntos')}; la red no tiene SSID propios marcados.`);
    else {
      const classified = pts.filter((p) => p.best);
      const good = classified.filter((p) => p.best === 'good').length;
      const unseen = pts.filter((p) => !p.seen).length;
      if (classified.length) summary.push(`Señal propia buena en ${good} de ${plural(pts.length, 'punto medido', 'puntos medidos')}${unseen ? `; en ${plural(unseen, 'punto', 'puntos')} no se vio ningún SSID propio` : ''}.`);
      else summary.push(`Cobertura medida en ${plural(pts.length, 'punto', 'puntos')}, sin clasificar: la fuente solo dio la señal en %${unseen ? `; en ${plural(unseen, 'punto', 'puntos')} no se vio ningún SSID propio` : ''}.`);
    }
  }
  if (included.has('performance')) {
    if (perf.internet) summary.push(`${plural(perf.internet.rows.length, 'prueba de Internet', 'pruebas de Internet')}${perf.internet.download ? `: mediana de descarga ${num(perf.internet.download.median)} Mbps${perf.internet.upload ? ` y de subida ${num(perf.internet.upload.median)} Mbps` : ''}` : ', sin resultados completos'}.`);
    if (perf.lan) summary.push(`${plural(perf.lan.rows.length, 'prueba de red local', 'pruebas de red local')}${perf.lan.received ? `: mediana del throughput recibido ${num(perf.lan.received.median)} Mbps` : ', sin resultados completos'}.`);
    if (perf.diag) summary.push(`${plural(perf.diag.rows.length, 'diagnóstico', 'diagnósticos')}: ${perf.diag.outcomes.ok} correcto(s), ${perf.diag.outcomes.warn} con advertencia y ${perf.diag.outcomes.fail} con falla.`);
  }
  if (included.has('proposal')) summary.push(`Hay una propuesta aceptada: «${proposal.name}», versión ${proposal.version} (${plural(proposal.segments, 'segmento', 'segmentos')}, ${plural(proposal.vlans, 'VLAN', 'VLAN')}).`);

  /* ---------- Metodología ---------- */
  const methodology = [];
  if (included.has('inventory')) {
    methodology.push({
      section: 'Inventario',
      items: [
        ...(inv.architecture?.limitations ?? []),
        ...(inv.intel ? ['Fabricante, modelo, firmware, capacidades e interfaces son los que informó cada equipo en su última lectura SNMP. Una capacidad «disponible y verificada» se leyó de verdad; una discrepancia dice que dos fuentes informan distinto, no cuál tiene razón.'] : []),
      ],
    });
  }
  if (included.has('security')) methodology.push({ section: 'Seguridad', items: ['La severidad dice qué tan grave sería el problema; la certeza, qué tan probado está el hecho. Un riesgo potencial nunca se presenta como una vulnerabilidad confirmada.', 'Cada hallazgo indica sus propias limitaciones.'] });
  if (included.has('changes')) methodology.push({ section: 'Cambios', items: TABLES.comparison.limitations });
  if (included.has('wifi')) methodology.push({ section: 'Wi-Fi', items: [...SCAN_LIMITATIONS, wifi.analysis.signalReference, ...wifi.analysis.suggestionLimits] });
  if (included.has('performance')) for (const k of TEST_KINDS) if (perf[k]) methodology.push({ section: KIND_TITLE[k], items: LIMITATIONS[k] });
  methodology.push({ section: 'Informe', items: ['El resumen y las secciones salen de los datos guardados en V-RAPTOR; solo las conclusiones son texto del técnico.', 'Lo medido refleja la red en el momento de cada medición, desde el equipo que la hizo.'] });

  return {
    schemaVersion: 1,
    kind: 'client-report',
    title: `Informe de la red ${network.name}`,
    generatedAt,
    appVersion,
    anonymized: Boolean(options.anonymize),
    network: { name: network.name, client: network.client ?? null, location: network.location ?? null },
    author,
    period: { from: options.period?.from ?? null, to: options.period?.to ?? null },
    sections,
    summary,
    inventory: included.has('inventory') ? { lastRun: inv.lastRun, deviceCount: inv.deviceCount, segmentCount: inv.segmentCount, typeCounts: inv.typeCounts ?? {}, architecture: inv.architecture, intel: inv.intel ?? null } : null,
    security: included.has('security') ? { active, accepted, falsePositive, resolved, guestIsolation: guest } : null,
    changes: included.has('changes') ? { events } : null,
    wifi: included.has('wifi') ? { analysis: wifi.analysis, findings: wifi.findings ?? [] } : null,
    performance: included.has('performance') ? perf : null,
    proposal: included.has('proposal') ? proposal : null,
    conclusions: included.has('conclusions') ? text : null,
    methodology,
  };
}

/** Bloques del estado actual de un documento de arquitectura, sin sus hallazgos (van en Seguridad). */
function inventoryBlocks(architecture, timeZone) {
  if (!architecture) return [];
  const all = documentBlocks(architecture, { timeZone });
  const start = all.findIndex((b) => b.h === 2 && b.text === 'Estado actual');
  if (start < 0) return [];
  const out = [];
  let skip = false;
  for (const b of all.slice(start + 1)) {
    if (b.h === 2) break;
    if (b.h) skip = b.text === 'Hallazgos de seguridad activos';
    if (!skip) out.push(b.h ? { ...b, h: 3 } : b);
  }
  return out;
}

/**
 * Bloques del informe: portada, índice y secciones numeradas.
 * @param {object} doc  buildClientReport(...)
 * @param {{ timeZone?: string }} [opts]
 */
export function clientReportBlocks(doc, { timeZone } = {}) {
  const dt = new Intl.DateTimeFormat('es', { timeZone, dateStyle: 'short', timeStyle: 'short' });
  const d = new Intl.DateTimeFormat('es', { timeZone, dateStyle: 'short' });
  const when = (iso) => (iso ? dt.format(new Date(iso)) : '—');
  const day = (s) => (s ? d.format(new Date(`${s}T12:00:00Z`)) : null);
  const b = [];
  const p = (text) => b.push({ p: text });
  const list = (items) => items.length && b.push({ list: items });
  const table = (headers, rows) => b.push({ table: { headers, rows: rows.map((r) => r.map(v)) } });

  b.push({ h: 1, text: doc.title });
  if (doc.anonymized) b.push({ notice: 'Informe anonimizado: sin nombres de equipos, MAC, números de serie, descripciones de interfaz, SSID, BSSID, puntos de medición ni datos del cliente.' });
  list([
    `Red: ${doc.network.name}`,
    doc.network.client ? `Cliente: ${doc.network.client}` : null,
    doc.network.location ? `Ubicación: ${doc.network.location}` : null,
    `Fecha: ${when(doc.generatedAt)}`,
    doc.author ? `Elaborado por: ${doc.author}` : null,
    doc.period.from || doc.period.to ? `Período: ${day(doc.period.from) ?? 'desde el inicio'} a ${day(doc.period.to) ?? 'hoy'}` : null,
    `Generado con V-RAPTOR ${doc.appVersion}`,
  ].filter(Boolean));

  b.push({ h: 2, text: 'Índice' });
  let n = 0;
  const numbers = {};
  for (const s of doc.sections) if (s.status === 'included') numbers[s.key] = ++n;
  list(doc.sections.map((s) => (s.status === 'included' ? `${numbers[s.key]}. ${s.title}` : `${s.title} (${s.reason})`)));
  const h2 = (key) => b.push({ h: 2, text: `${numbers[key]}. ${doc.sections.find((s) => s.key === key).title}` });

  if (numbers.summary) {
    h2('summary');
    list(doc.summary.length ? doc.summary : ['No hay datos para resumir en las secciones elegidas.']);
  }

  if (doc.inventory) {
    h2('inventory');
    const i = doc.inventory;
    p(`${i.lastRun ? `Según el último relevamiento completo, del ${when(i.lastRun.startedAt)}` : 'Sin relevamientos completos: según los datos del usuario'}: ${i.deviceCount} equipo(s) en ${i.segmentCount} segmento(s).`);
    const types = Object.entries(i.typeCounts).sort((a, c) => c[1] - a[1]);
    if (types.length) table(['Tipo de equipo', 'Cantidad'], types.map(([t, c]) => [TYPE[t] ?? t, c]));
    b.push(...inventoryBlocks(i.architecture, timeZone));
    if (i.intel?.devices.length) {
      const who = (x) => [x.ip, x.deviceName].filter(Boolean).join(' · ');
      const caps = (x, states) => x.capabilities.filter((c) => states.includes(c.state)).map((c) => INTEL_LABEL.capability[c.id] ?? c.id).join(', ') || '—';
      b.push({ h: 3, text: 'Capacidades de los equipos leídos (SNMP)' });
      table(['Equipo', 'Disponibles y verificadas', 'No accesibles', 'No soportadas o no habilitadas', 'Lectura'], i.intel.devices.map((x) => [who(x), caps(x, ['verified']), caps(x, ['unreachable']), caps(x, ['unsupported', 'disabled']), when(x.observedAt)]));
      b.push({ h: 3, text: 'Interfaces físicas y agregados (SNMP)' });
      table(['Equipo', 'Interfaces', 'Activas', 'Troncales', 'De acceso', 'En dúplex medio'], i.intel.devices.map((x) => [who(x), x.interfaces.total, x.interfaces.up, x.interfaces.trunks, x.interfaces.access, x.interfaces.halfDuplex]));
      p('El detalle de cada interfaz se exporta desde el Plan de implementación (tabla «Interfaces de los equipos leídos»).');
    }
    // 15.10.3: zonas y políticas leídas por API.
    if (i.intel?.zones?.length) {
      b.push({ h: 3, text: 'Zonas de firewall (API)' });
      table(['Equipo', 'Zona', 'Interfaces', 'Segmentos'], i.intel.zones.map((z) => [[z.ip, z.deviceName, z.vdom && `VDOM ${z.vdom}`].filter(Boolean).join(' · '), z.zone, z.interfaces.map((x) => x.name).join(', ') || '—', z.segments.join('; ') || 'Sin segmento conocido']));
    }
    if (i.intel?.policies?.length) {
      b.push({ h: 3, text: 'Políticas de firewall (API)' });
      table(['Equipo', 'Orden', 'Política', 'Origen', 'Destino', 'Servicios', 'Acción', 'Estado', 'Evaluación'], i.intel.policies.map((x) => [[x.ip, x.deviceName].filter(Boolean).join(' · '), x.order, x.name ?? (x.id ? `id ${x.id}` : '—'), fwPolicyText.side(x.fromZones, x.from), fwPolicyText.side(x.toZones, x.to), x.services.join(', ') || '—', fwPolicyText.action(x), fwPolicyText.state(x), fwPolicyText.evaluation(x)]));
      p('«Revisar a mano»: la política usa objetos de dirección o de servicio que no se leyeron; no se supone su contenido.');
    }
    if (i.intel?.discrepancies.length) {
      const src = (s) => (typeof s === 'string' && s.startsWith('snmp:') ? `SNMP de ${s.slice(5)}` : s);
      b.push({ h: 3, text: 'Discrepancias entre fuentes' });
      table(['Estado', 'Tipo', 'Discrepancia', 'Una fuente', 'Otra fuente', 'Nota'], i.intel.discrepancies.map((x) => [INTEL_LABEL.discrepancyStatus[x.status] ?? x.status, INTEL_LABEL.discrepancyKind[x.kind] ?? x.kind, x.title, `${src(x.a?.source)}: ${v(x.a?.value)}`, `${src(x.b?.source)}: ${v(x.b?.value)}`, x.userNotes ?? null]));
    }
  }

  if (doc.security) {
    h2('security');
    const s = doc.security;
    if (!s.active.length) p('Ningún hallazgo activo.');
    for (const f of s.active) {
      b.push({ h: 3, text: `${SEVERITY[f.severity]} · ${CERTAINTY[f.certainty]}: ${f.title}` });
      p(f.description);
      if (f.evidence?.length) list(f.evidence);
      p(`Impacto: ${f.impact}`);
      p(`Recomendación: ${f.recommendation}`);
      if (f.limitations) p(`Limitaciones: ${f.limitations}`);
    }
    const other = [...s.accepted, ...s.falsePositive, ...s.resolved];
    if (other.length) {
      b.push({ h: 3, text: 'Riesgos aceptados, falsos positivos y resueltos' });
      table(['Estado', 'Severidad', 'Hallazgo', 'Nota'], other.map((f) => [STATUS[f.status] ?? f.status, SEVERITY[f.severity], f.title, f.statusNote ?? null]));
    }
    // 15.10.3: aislamiento de invitados con sus cuatro capas.
    if (s.guestIsolation?.length) {
      b.push({ h: 3, text: 'Aislamiento de invitados' });
      for (const g of s.guestIsolation) {
        b.push({ h: 4, text: `${g.segment ?? g.cidr} (${g.cidr}): ${INTEL_LABEL.guestResult[g.state] ?? g.state}` });
        const layer = (title, items) => `${title}: ${(items ?? []).map((x) => x.text).join(' ') || 'sin datos.'}`;
        list([layer('Configuración observada', g.observed), layer('Inferido', g.inferred), layer('Recomendado', g.recommended), `Prueba activa: ${g.test}`, ...(g.dependencies ?? []).map((x) => x.text)]);
        if (g.notes.length) p(g.notes.join(' '));
      }
    }
  }

  if (doc.changes) {
    h2('changes');
    table(['Detectado', 'Cambio', 'Equipo', 'Detalle', 'Certeza', 'Estado'], doc.changes.events.map((e) => [when(e.createdAt), CHANGE_KIND_LABEL[e.kind] ?? e.kind, [e.detail?.device?.ip, e.detail?.device?.name].filter(Boolean).join(' · ') || null, e.detail?.text, CERTAINTY[e.certainty] ?? e.certainty, EVENT_STATUS[e.status] ?? e.status]));
  }

  if (doc.wifi) {
    h2('wifi');
    const a = doc.wifi.analysis;
    p(`Último escaneo de cada punto de medición: ${a.scans.map((s) => `${s.location ?? 'sin punto'} (${when(s.startedAt)}${s.fresh ? '' : ', resultados guardados por el sistema'})`).join('; ')}. ${a.totals.networks} BSSID: ${a.totals.own} propio(s) y ${a.totals.neighbors} vecino(s).`);
    b.push({ h: 3, text: 'Cobertura por punto' });
    const rows = coverageRows(a);
    if (rows.length) table(COVERAGE_COLUMNS.filter(([hd]) => hd !== 'Fecha del escaneo').map(([hd]) => hd), rows.map((r) => COVERAGE_COLUMNS.filter(([hd]) => hd !== 'Fecha del escaneo').map(([, get]) => get(r))));
    else p('La red no tiene SSID propios marcados.');
    p(a.signalReference);
    b.push({ h: 3, text: 'Ocupación de canales y sugerencia' });
    b.push(...analysisBlocks(a).map((x) => (x.h ? { ...x, h: 4 } : x)));
    if (doc.wifi.findings.length) {
      b.push({ h: 3, text: 'Hallazgos Wi-Fi' });
      list(doc.wifi.findings.map((f) => `${f.title} (${SEVERITY[f.severity]}, ${CERTAINTY[f.certainty]}${f.status !== 'open' ? `, ${STATUS[f.status] ?? f.status}` : ''}). Detalle en Seguridad.`));
    }
    if (a.notes.length) list(a.notes);
  }

  if (doc.performance) {
    h2('performance');
    p('Pruebas elegidas por el técnico. No están asociadas a una red: el técnico indicó cuáles corresponden a esta.');
    const st = (s, unit) => (s ? `mediana ${num(s.median)} ${unit} (mínimo ${num(s.min)}, máximo ${num(s.max)}, ${s.n} prueba(s))` : 'sin resultados completos');
    const perf = doc.performance;
    if (perf.internet) {
      b.push({ h: 3, text: KIND_TITLE.internet });
      list([`Descarga: ${st(perf.internet.download, 'Mbps')}.`, `Subida: ${st(perf.internet.upload, 'Mbps')}.`, `Latencia: ${st(perf.internet.latency, 'ms')}.`]);
      table(['Fecha', 'Estado', 'Servidor', 'Descarga (Mbps)', 'Subida (Mbps)', 'Latencia (ms)', 'Jitter (ms)'], perf.internet.rows.map((r) => [when(r.startedAt), TEST_STATUS[r.status] ?? r.status, [r.serverCity, r.serverCountry].filter(Boolean).join(', ') || r.serverMachine, num(r.downloadMbps), num(r.uploadMbps), num(r.latencyMs), num(r.jitterMs)]));
    }
    if (perf.lan) {
      b.push({ h: 3, text: KIND_TITLE.lan });
      list([`Throughput recibido: ${st(perf.lan.received, 'Mbps')}.`]);
      table(['Fecha', 'Estado', 'Otro equipo', 'Protocolo', 'Throughput recibido (Mbps)', 'Jitter UDP (ms)', 'Pérdida UDP (%)'], perf.lan.rows.map((r) => [when(r.startedAt), TEST_STATUS[r.status] ?? r.status, r.remoteHost, r.protocol?.toUpperCase(), num(r.receivedMbps), num(r.jitterMs), num(r.lostPercent)]));
    }
    if (perf.diag) {
      b.push({ h: 3, text: KIND_TITLE.diag });
      table(['Fecha', 'Herramienta', 'Destino', 'Resultado', 'Resumen'], perf.diag.rows.map((r) => [when(r.startedAt), TOOL[r.tool] ?? r.tool, r.target, OUTCOME[r.outcome] ?? null, r.summary]));
    }
  }

  if (doc.proposal) {
    h2('proposal');
    const pr = doc.proposal;
    list([
      `Propuesta «${pr.name}», versión ${pr.version}, aceptada.`,
      `${pr.segments} segmento(s) y ${pr.vlans} VLAN.`,
      pr.plan ? `Plan de implementación del ${when(pr.plan.createdAt)}: ${pr.plan.steps} paso(s) y ${pr.plan.affected} equipo(s) afectado(s).` : 'Todavía no se generó el plan de implementación.',
    ]);
    p('El plan completo es un documento aparte (Topología, pestaña Plan de implementación); no se copia en este informe.');
  }

  if (doc.conclusions) {
    h2('conclusions');
    b.push({ notice: 'Texto escrito por el técnico: no sale de los datos medidos.' });
    for (const para of doc.conclusions.split(/\n\s*\n/)) p(para.replace(/\s*\n\s*/g, ' '));
  }

  if (numbers.methodology) {
    h2('methodology');
    for (const m of doc.methodology) {
      b.push({ h: 3, text: m.section });
      list(m.items);
    }
  }
  return b;
}
