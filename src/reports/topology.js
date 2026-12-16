/**
 * Informes de topología (fase 12, bloque 9, §5). Funciones puras.
 *
 * - Plan de implementación y arquitectura: el documento (services/topology/plan.js) se convierte
 *   en una lista de bloques (títulos, párrafos, listas, tablas) y de ahí a HTML (para el PDF) o a
 *   Markdown (para editarlo). El JSON es el documento mismo.
 * - Tablas (inventario, VLAN, direccionamiento, matriz, hallazgos; con SNMP, VLAN observadas y
 *   enlaces físicos): CSV (con las mismas
 *   protecciones que el historial), JSON y HTML para PDF.
 *
 * Todo el texto se escapa: en HTML con escapeHtml (y una CSP sin scripts ni recursos externos),
 * en Markdown con barras invertidas, para que un nombre o una justificación no se interprete
 * como formato.
 */
import { csvFromColumns, escapeHtml } from './export.js';
import { localDay } from '../core/dates.js';

const SEVERITY = { critical: 'Crítica', high: 'Alta', medium: 'Media', low: 'Baja', info: 'Informativa' };
const CERTAINTY = { confirmed: 'Confirmado', probable: 'Probable', possible: 'Posible', unverifiable: 'No verificable', inferred: 'Inferido' };
const STATUS = { open: 'Abierto', accepted: 'Riesgo aceptado', resolved: 'Resuelto', 'false-positive': 'Falso positivo' };
const TRUST = { untrusted: 'No confiable', restricted: 'Restringido', internal: 'Interno', critical: 'Crítico', management: 'Gestión' };
const TYPE = { router: 'Router', switch: 'Switch', firewall: 'Firewall', 'access-point': 'Punto de acceso', server: 'Servidor', workstation: 'Estación de trabajo', printer: 'Impresora', 'ip-camera': 'Cámara IP', 'voip-phone': 'Teléfono IP', iot: 'Dispositivo IoT', unknown: 'Desconocido' };
const CRIT = { critical: 'Crítico', normal: 'Normal', low: 'Baja' };
const PHASE = { preparation: 'Preparación', build: 'Creación (sin corte)', migrate: 'Migración', enforce: 'Aplicación de la política', cleanup: 'Cierre' };
const IMPACT = { none: 'Sin corte', brief: 'Corte breve' };
const LEVEL = { blocker: 'Error', warning: 'Aviso', info: 'Info' };
const AREA_ORIGIN = { observed: 'Observado', user: 'Declarado por el usuario' };
const RUN_STATUS = { completed: 'Completo', partial: 'Parcial', cancelled: 'Cancelado', failed: 'Con error', timeout: 'Tiempo agotado' };
const METHOD = { passive: 'pasivo', icmp: 'ping', tcp: 'TCP', dns: 'DNS' };
/** Tipos de cambio (fase 13): los mismos textos que la interfaz. */
/** Etiquetas compartidas con el informe para el cliente (fase 14). */
export const LABELS = Object.freeze({ SEVERITY, CERTAINTY, STATUS, TYPE });

export const CHANGE_KIND_LABEL = Object.freeze({
  new: 'Equipo nuevo',
  returned: 'Volvió a aparecer',
  missing: 'No respondió',
  'ip-changed': 'Cambió de IP',
  'mac-changed': 'Otra MAC en la IP',
  'name-changed': 'Otro nombre DNS',
  'ports-opened': 'Puertos abiertos nuevos',
  'ports-closed': 'Puertos que se cerraron',
  'type-changed': 'Otro tipo estimado',
  'snmp-name-changed': 'Otro nombre de sistema (SNMP)',
  'snmp-location-changed': 'Otro puerto de switch (SNMP)',
  'snmp-vlan-changed': 'Otra VLAN (SNMP)',
  'snmp-link-added': 'Enlace LLDP/CDP nuevo',
  'snmp-link-removed': 'Enlace LLDP/CDP que ya no se informa',
  'snmp-identity-changed': 'Otro modelo, firmware o sistema (SNMP)',
  'snmp-interface-changed': 'Interfaces con otro estado o modo (SNMP)',
  'snmp-trunk-vlans-changed': 'Otras VLAN en un troncal (SNMP)',
  'snmp-routes-changed': 'Rutas distintas (SNMP)',
  'api-policies-changed': 'Políticas de firewall distintas (API)',
});
/**
 * Información de red (fase 15, 15.6.4): los mismos textos que la interfaz (renderer/js/lib/labels.js).
 * tests/unit/intel-labels.test.js exige que cubran todos los valores del servicio.
 */
export const INTEL_LABEL = Object.freeze({
  capability: { snmp: 'SNMP', lldp: 'LLDP', cdp: 'CDP', api: 'API del fabricante', interfaces: 'Interfaces', vlans: 'VLAN', fdb: 'Tablas MAC', arp: 'ARP', routes: 'Rutas', firewall: 'Zonas y políticas de firewall' },
  capabilityState: { verified: 'Disponible y verificada', unverified: 'Disponible, no verificada', unsupported: 'No soportada', disabled: 'No habilitada', 'no-credentials': 'Sin credenciales', unreachable: 'No accesible', unknown: 'Desconocida' },
  interfaceClass: { physical: 'Física', logical: 'Lógica', loopback: 'Loopback', virtual: 'Virtual', vlan: 'VLAN', aggregate: 'Agregado', tunnel: 'Túnel', bridge: 'Bridge', other: 'Otra' },
  portMode: { access: 'Acceso', trunk: 'Troncal', routed: 'Enrutada', unknown: 'Desconocido' },
  discrepancyKind: {
    'neighbor-port-mismatch': 'Vecino y tabla de reenvío en puertos distintos',
    'identity-mismatch': 'Identificación distinta entre fuentes',
    'link-speed-mismatch': 'Velocidad distinta en las dos puntas',
    'native-vlan-mismatch': 'VLAN nativa distinta en las dos puntas',
    'allowed-vlans-mismatch': 'VLAN permitidas distintas en las dos puntas',
    'neighbor-name-mismatch': 'Nombre del vecino distinto del inventario',
  },
  discrepancyStatus: { open: 'Abierta', reviewed: 'Revisada', expected: 'Esperada', 'false-positive': 'Falsa' },
  operStatus: { up: 'Activa', down: 'Caída', testing: 'En prueba', unknown: 'Desconocido', dormant: 'En espera', notPresent: 'Ausente', lowerLayerDown: 'Caída (capa inferior)' },
  duplex: { full: 'Completo', half: 'Medio', unknown: 'Desconocido' },
  // 15.10.3: firewall y aislamiento de invitados (mismos textos que la interfaz, lib/labels.js).
  fwAction: { permit: 'Acepta', deny: 'Deniega' },
  fwEvaluation: { evaluated: 'Evaluada', manual: 'Revisar a mano' },
  fwUnevaluated: { sources: 'objetos de dirección de origen', destinations: 'objetos de dirección de destino', services: 'objetos de servicio', nat: 'NAT', action: 'acción que no es aceptar ni denegar', zones: 'zonas sin segmento conocido' },
  guestResult: {
    'not-isolated': 'No aislado (verificado)',
    mismatch: 'La configuración y la prueba no coinciden',
    'config-allows': 'La configuración permite acceso interno, sin prueba',
    'config-compatible': 'Configuración compatible con aislamiento, sin prueba',
    isolated: 'Aislado para lo probado (verificado)',
    'no-data': 'Sin datos',
  },
});

/** Textos de una política de firewall analizada (15.10.3), para las tablas y el informe. */
export const fwPolicyText = {
  side: (zones, side) => (side?.any ? 'Cualquiera' : (zones ?? []).join(', ') || '—'),
  action: (p) => `${INTEL_LABEL.fwAction[p.action] ?? p.vendorAction ?? '—'}${p.vendorAction && INTEL_LABEL.fwAction[p.action] && p.vendorAction !== { permit: 'accept', deny: 'deny' }[p.action] ? ` (${p.vendorAction})` : ''}`,
  state: (p) => (p.enabled === false ? 'Deshabilitada' : p.shadowedBy ? `Sin efecto (la cubre ${p.shadowedBy.name ? `«${p.shadowedBy.name}»` : `la de orden ${p.shadowedBy.order ?? '¿?'}`})` : 'Habilitada'),
  evaluation: (p) => `${INTEL_LABEL.fwEvaluation[p.evaluation] ?? p.evaluation}${p.unevaluated?.length ? `: ${p.unevaluated.map((u) => INTEL_LABEL.fwUnevaluated[u] ?? u).join(', ')}` : ''}`,
};
const layerText = (items) => (items ?? []).map((x) => x.text).join(' ') || null;
const sourceText = (s) => (typeof s === 'string' && s.startsWith('snmp:') ? `SNMP de ${s.slice(5)}` : ({ lldp: 'LLDP', cdp: 'CDP', fdb: 'Tabla de reenvío', discovery: 'Relevamiento' })[s] ?? s ?? null);
const vlanList = (list) => (Array.isArray(list) ? (list.length ? list.join(' ') : '—') : null);

const APPROVED = (a) => (a === true ? 'Aprobado' : a === false ? 'Desconocido' : 'Sin línea base');

const v = (x) => (x === null || x === undefined || x === '' ? '—' : String(x));
const yes = (b) => (b === null || b === undefined ? 'No se sabe' : b ? 'Sí' : 'No');
const typesText = (types) =>
  Object.entries(types ?? {})
    .map(([t, n]) => `${n} ${TYPE[t]?.toLowerCase() ?? t}`)
    .join(', ') || '—';
const devText = (d) => `${d.ip ?? `equipo ${d.id}`}${d.deviceName ? ` (${d.deviceName})` : ''}`;

/* ---------- Bloques del plan y de la arquitectura ---------- */

/**
 * @param {object} doc  buildPlan(...) o buildArchitecture(...)
 * @param {{ timeZone?: string }} [opts]
 * @returns {object[]}  bloques: { h: 1|2|3, text } | { p, strong? } | { notice } | { list: string[] } | { table: { headers, rows } }
 */
export function documentBlocks(doc, { timeZone } = {}) {
  const df = new Intl.DateTimeFormat('es', { timeZone, dateStyle: 'short', timeStyle: 'short' });
  const date = (iso) => (iso ? df.format(new Date(iso)) : '—');
  const b = [];
  const h = (level, text) => b.push({ h: level, text });
  const p = (text) => b.push({ p: text });
  const list = (items) => items.length && b.push({ list: items });
  const table = (headers, rows) => b.push({ table: { headers, rows: rows.map((r) => r.map(v)) } });

  h(1, doc.title);
  b.push({ notice: doc.notice });
  const net = doc.network;
  p(`Red: ${net.name}${net.client ? ` · Cliente: ${net.client}` : ''}${net.location ? ` · Ubicación: ${net.location}` : ''}. Generado el ${date(doc.generatedAt)} con V-RAPTOR ${doc.appVersion}.`);
  if (doc.kind === 'plan') {
    p(`Propuesta «${doc.proposal.name}», versión ${doc.proposal.version} (aceptada)${doc.proposal.note ? `: ${doc.proposal.note}` : ''}. ${doc.basis.runAt ? `Red actual según el relevamiento del ${date(doc.basis.runAt)}` : 'Sin relevamientos: red actual según los datos del usuario'} (${doc.basis.devices} equipo(s), ${doc.basis.currentSegments} segmento(s)).`);
  }

  // Estado actual.
  const cur = doc.current;
  h(2, 'Estado actual');
  if (cur.segments.length) {
    table(
      ['Subred', 'Nombre', 'Origen', 'VLAN (indicada)', 'Gateway', 'Equipos', 'Tipos'],
      cur.segments.map((s) => [s.cidr, s.name, AREA_ORIGIN[s.origin] ?? s.origin, s.vlan, s.gateways.join(', '), s.devices, typesText(s.types)]),
    );
  } else p('No hay segmentos observados ni declarados.');
  if (cur.groups.length) list(cur.groups.map((g) => `${g.label}: ${g.devices} equipo(s) sin segmento conocido.`));
  if (cur.infrastructure.length) {
    h(3, 'Equipos de infraestructura detectados');
    list(cur.infrastructure.map((d) => `${devText(d)} · ${TYPE[d.type] ?? d.type}`));
  }
  if (cur.observed) {
    h(3, 'Leído por SNMP');
    list(cur.observed.switches.map((sw) => `${sw.ip}${sw.deviceName ? ` (${sw.deviceName})` : ''} · ${sw.type ? `${TYPE[sw.type] ?? sw.type}${sw.layer3 ? ' de capa 3' : ''} (probable)` : 'tipo sin estimar'} · ${sw.vlans} VLAN · leído el ${date(sw.observedAt)}`));
    // Fase 15 (15.6.4): fabricante, modelo y firmware leídos (anonimizado, sin número de serie).
    const ided = cur.observed.switches.filter((sw) => sw.vendor || sw.model || sw.firmware);
    if (ided.length) table(['Equipo', 'Fabricante', 'Modelo', 'Firmware o sistema', 'Número de serie', 'Certeza'], ided.map((sw) => [`${sw.ip}${sw.deviceName ? ` (${sw.deviceName})` : ''}`, v(sw.vendor), v(sw.model), v(sw.firmware), v(sw.serial), CERTAINTY[sw.identityCertainty] ?? '—']));
    if (cur.observed.vlans.length) table(['VLAN observada', 'Nombre', 'Switches', 'Equipos', 'MAC sin relevar', 'Subred (inferida, equipos)'], cur.observed.vlans.map((x) => [x.id, x.name, x.switches.join(', '), x.devices, x.unknownMacs, x.subnets.join(', ')]));
  }
  if (cur.findings) {
    h(3, 'Hallazgos de seguridad activos');
    const by = cur.findings.bySeverity;
    p(`${cur.findings.total} activo(s): ${Object.entries(by).map(([k, n]) => `${SEVERITY[k]} ${n}`).join(', ')}.`);
    list(cur.findings.top.map((f) => `${f.title} (${SEVERITY[f.severity]}, ${CERTAINTY[f.certainty]}${f.status !== 'open' ? `, ${STATUS[f.status]}` : ''})`));
  }

  // Arquitectura propuesta.
  const arch = doc.kind === 'plan' ? doc.proposed : doc.proposal;
  if (arch) {
    h(2, doc.kind === 'plan' ? 'Arquitectura propuesta' : `Arquitectura propuesta: «${arch.name}», versión ${arch.version}${arch.accepted ? ' (aceptada)' : ''}`);
    table(
      ['Segmento', 'Perfil', 'Confianza', 'VLAN', 'Subred', 'Gateway', 'Rango asignable', 'Equipos', 'Aislamiento entre clientes', 'Registro de accesos'],
      arch.segments.map((s) => [s.name, s.profile, TRUST[s.trust] ?? s.trust, s.vlanId, s.subnet, s.gateway, s.firstHost ? `${s.firstHost}–${s.lastHost} (${s.usable})` : null, s.devices, yes(s.clientIsolation), yes(s.logAccess)]),
    );
    h(3, 'Reglas (denegación por defecto)');
    if (arch.rules.length) table(['Desde', 'Hacia', 'Servicios', 'Justificación'], arch.rules.map((r) => [r.from, r.to, r.services.join(', '), r.justification]));
    else p('Sin reglas: todo el tráfico entre segmentos queda denegado.');
    if (arch.notes) p(`Notas: ${arch.notes}`);
  }

  if (doc.kind === 'plan') {
    h(2, 'VLAN');
    if (doc.vlans.length) table(['VLAN', 'Nombre', 'Subred', 'Gateway', 'Confianza', 'Propósito'], doc.vlans.map((x) => [x.id, x.name, x.subnet, x.gateway, TRUST[x.trust] ?? x.trust, x.purpose]));
    else p('La propuesta no define VLAN.');

    h(2, 'Direccionamiento');
    table(['Segmento', 'VLAN', 'Subred', 'Máscara', 'Gateway', 'Primera', 'Última', 'Asignables', 'Equipos', 'IPv6'], doc.addressing.map((a) => [a.segment, a.vlanId, a.subnet, a.mask, a.gateway, a.firstHost, a.lastHost, a.usable, a.assigned, a.ipv6]));

    h(2, 'Equipos afectados');
    if (doc.affected.length) {
      const withPorts = doc.affected.some((a) => a.switchPort);
      table(
        ['Equipo', 'MAC', 'Tipo', 'Hoy', 'Propuesto', 'Cambia de dirección', 'Dirección probablemente fija', ...(withPorts ? ['Switch y puerto (SNMP)'] : [])],
        doc.affected.map((a) => [devText(a), a.mac, TYPE[a.type] ?? a.type, a.from, a.to, yes(a.readdress), a.readdress ? yes(a.staticLikely) : '—', ...(withPorts ? [a.switchPort ? `${a.switchPort.switchName ?? a.switchPort.switchIp}, ${a.switchPort.port}` : '—'] : [])]),
      );
    } else p('Ningún equipo cambia de segmento.');
    if (doc.unassigned.length) {
      h(3, 'Sin asignar');
      list(doc.unassigned.map((a) => `${devText(a)} · ${TYPE[a.type] ?? a.type}${a.from ? ` · hoy en ${a.from}` : ''}`));
    }

    h(2, 'Cambios por tipo de equipo');
    for (const [key, title] of [['switches', 'Switches'], ['routers', 'Routers y firewalls'], ['accessPoints', 'Puntos de acceso']]) {
      const c = doc.changes[key];
      h(3, title);
      p(c.detected.length ? `Detectados: ${c.detected.map((d) => devText(d)).join(', ')}.` : 'No se detectó ninguno de este tipo en el inventario (puede haberlos: un switch no administrable no se ve).');
      list(c.items);
      if (key === 'switches' && c.ports?.length) {
        h(3, 'Puertos a cambiar');
        p('Según la tabla de reenvío de los switches leídos por SNMP. Verifique cada puerto en el lugar antes de cambiarlo.');
        table(
          ['Switch', 'Puerto', 'VLAN hoy', 'VLAN nueva (sin etiquetar)', 'Segmento', 'Equipos', 'Certeza'],
          c.ports.map((x) => [x.switchName, x.port, x.currentVlan, x.conflict ? 'Varias: ver avisos' : x.newVlan, x.segment, x.devices.join(', '), `${CERTAINTY[x.certainty] ?? 'Inferido'}${x.shared ? ' (con otros equipos en el puerto)' : ''}`]),
        );
      }
    }
    // Firewalls leídos por API (15.10.3): zonas por segmento propuesto y verificaciones previas.
    for (const f of doc.changes.firewall?.devices ?? []) {
      h(3, `Firewall ${f.label} (leído por API)`);
      table(['Segmento propuesto', 'Subred', 'Zonas e interfaces de hoy'], f.segments.map((x) => [x.name, x.subnet, x.zones.length ? x.zones.map((z) => `${z.name}${z.interfaces.length ? ` (${z.interfaces.join(', ')})` : ''}`).join('; ') : 'Ninguna: hay que crearla']));
      if (f.prechecks.length) {
        p('Políticas que contradicen la matriz de la propuesta (revisarlas antes de aplicar):');
        list(f.prechecks.map((c) => c.text));
      } else p('Ninguna política leída contradice la matriz de la propuesta (comparación por zonas).');
    }
    if (doc.changes.guestSsid.length) {
      h(3, 'SSID de invitados');
      for (const g of doc.changes.guestSsid) {
        p(`«${g.segment}» (VLAN ${v(g.vlanId)}):`);
        list(g.items);
      }
    }

    h(2, 'Pasos');
    p('En este orden, para minimizar los cortes. Lo actual sigue funcionando hasta el final, lo que permite volver atrás.');
    for (const s of doc.steps) {
      h(3, `${s.n}. ${s.title}`);
      p(`${PHASE[s.phase] ?? s.phase} · ${IMPACT[s.impact] ?? s.impact}. ${s.detail}`);
      list(s.items);
    }

    h(2, 'Pruebas de validación');
    table(['Prueba', 'Cómo', 'Resultado esperado'], doc.tests.map((t) => [t.title, t.how, t.expected.join(' ')]));

    h(2, 'Rollback');
    list(doc.rollback.map((r) => `${r.title}: ${r.detail}`));

    if (doc.warnings.length) {
      h(2, 'Avisos de la simulación');
      list(doc.warnings.map((w) => `${LEVEL[w.level] ?? w.level} (${CERTAINTY[w.certainty] ?? w.certainty}): ${w.title}${w.detail ? ` ${w.detail}` : ''}`));
    }
    h(2, 'Seguridad de la propuesta');
    p(doc.security.total ? `${doc.security.total} hallazgo(s) activo(s): ${Object.entries(doc.security.bySeverity).map(([k, n]) => `${SEVERITY[k]} ${n}`).join(', ')}.` : 'Sin hallazgos activos en esta versión.');
    list(doc.security.top.map((f) => `${f.title} (${SEVERITY[f.severity]}, ${CERTAINTY[f.certainty]}${f.status !== 'open' ? `, ${STATUS[f.status]}` : ''})`));
  }

  h(2, 'Limitaciones');
  list(doc.limitations);
  return b;
}

const STYLE = `
  @page { size: A4; margin: 14mm 12mm 16mm; }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 9pt; color: #18202a; margin: 0; }
  header { display: flex; align-items: center; gap: 14px; border-bottom: 2px solid #1f5fbf; padding-bottom: 8px; margin-bottom: 10px; }
  header img { width: 48px; height: 48px; object-fit: contain; }
  h1 { font-size: 15pt; margin: 0; }
  h2 { font-size: 12pt; margin: 18px 0 6px; border-bottom: 1px solid #d5dbe3; padding-bottom: 2px; }
  h3 { font-size: 10pt; margin: 12px 0 4px; }
  p { margin: 4px 0; }
  .notice { border: 1px solid #b26a00; background: #fff4e0; padding: 6px 10px; font-weight: 600; margin: 8px 0; }
  table { border-collapse: collapse; width: 100%; margin: 4px 0; }
  th, td { border-bottom: 1px solid #d5dbe3; padding: 3px 5px; text-align: left; vertical-align: top; }
  th { background: #eef1f5; font-weight: 600; font-size: 8pt; }
  tr { page-break-inside: avoid; }
  ul { margin: 4px 0; padding-left: 18px; }
  li { margin: 2px 0; }
  .meta { color: #4f5b69; font-size: 8.5pt; }`;

function htmlPage(title, body, { logoDataUri = null, landscape = false } = {}) {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${escapeHtml(title)} · V-RAPTOR</title>
<style>${STYLE}${landscape ? '\n  @page { size: A4 landscape; }' : ''}</style></head><body>
<header>${logoDataUri ? `<img src="${escapeHtml(logoDataUri)}" alt="">` : ''}<div><h1>${escapeHtml(title)}</h1><div class="meta">V-RAPTOR</div></div></header>
${body}
</body></html>`;
}

/** HTML autocontenido para imprimir a PDF. */
export function blocksToHtml(blocks, meta = {}) {
  const [first, ...rest] = blocks;
  const body = rest
    .map((x) => {
      if (x.h) return `<h${x.h}>${escapeHtml(x.text)}</h${x.h}>`;
      if (x.notice) return `<p class="notice">${escapeHtml(x.notice)}</p>`;
      if (x.p !== undefined) return `<p>${escapeHtml(x.p)}</p>`;
      if (x.list) return `<ul>${x.list.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`;
      if (x.table) return `<table><thead><tr>${x.table.headers.map((t) => `<th>${escapeHtml(t)}</th>`).join('')}</tr></thead><tbody>${x.table.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      return '';
    })
    .join('\n');
  return htmlPage(first.text, body, meta);
}

/** Texto seguro para Markdown: sin saltos de línea y con los caracteres de formato escapados. */
export function mdEscape(text) {
  return String(text ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/([\\`*_[\]<>#|~])/g, '\\$1')
    .replace(/^(\s*)([-=+])/, '$1\\$2')
    .replace(/^(\d+)\.(\s)/, '$1\\.$2');
}

export function blocksToMarkdown(blocks) {
  const out = [];
  for (const x of blocks) {
    if (x.h) out.push(`${'#'.repeat(x.h)} ${mdEscape(x.text)}`, '');
    else if (x.notice) out.push(`> **${mdEscape(x.notice)}**`, '');
    else if (x.p !== undefined) out.push(mdEscape(x.p), '');
    else if (x.list) out.push(...x.list.map((i) => `- ${mdEscape(i)}`), '');
    else if (x.table) {
      out.push(`| ${x.table.headers.map(mdEscape).join(' | ')} |`, `| ${x.table.headers.map(() => '---').join(' | ')} |`);
      for (const r of x.table.rows) out.push(`| ${r.map(mdEscape).join(' | ')} |`);
      out.push('');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}

/* ---------- Tablas ---------- */

/** Columnas de cada tabla exportable: [encabezado, (fila) => valor, tipo]. */
export const TABLES = Object.freeze({
  inventory: {
    title: 'Inventario de equipos',
    columns: [
      ['IP', (d) => d.ip],
      ['MAC', (d) => d.mac],
      ['MAC aleatoria', (d) => (d.macRandom ? 'Sí' : 'No')],
      ['Nombre', (d) => d.userName ?? d.hostname],
      ['Tipo', (d) => TYPE[d.userType ?? d.inferredType] ?? d.userType ?? d.inferredType],
      ['Origen del tipo', (d) => (d.userType ? 'Usuario' : 'Inferido')],
      ['Certeza del tipo', (d) => (d.userType ? null : CERTAINTY[d.inferredTypeCertainty])],
      ['Sistema estimado', (d) => d.os],
      ['Criticidad', (d) => CRIT[d.userCriticality] ?? null],
      ['Segmento', (d) => d.segmentLabel],
      ['VLAN (indicada)', (d) => d.vlanId],
      ['Switch y puerto (SNMP)', (d) => (d.snmp?.locations ?? []).map((l) => `${l.switchName ?? l.switchIp}, ${l.port}${l.vlan ? ` (VLAN ${l.vlan})` : ''}, ${CERTAINTY[l.certainty] ?? l.certainty}`).join(' | ') || null],
      ['VLAN observadas (SNMP)', (d) => [...new Set((d.snmp?.vlans ?? []).map((x) => x.vlan))].join(' ') || null],
      ['Consultado por SNMP', (d) => (d.snmp?.reading ? `Sí: ${d.snmp.reading.system.name ?? 'sin nombre'}` : null)],
      ['Fabricante (SNMP)', (d) => d.intel?.vendor ?? null],
      ['Modelo (SNMP)', (d) => d.intel?.model ?? null],
      ['Firmware o sistema (SNMP)', (d) => d.intel?.firmware ?? d.intel?.os ?? null],
      ['Número de serie (SNMP)', (d) => d.intel?.serial ?? null],
      ['Puertos abiertos', (d) => (d.tcpProbed === false ? (d.openPorts?.length ? `${d.openPorts.join(' ')} (prueba incompleta)` : 'no probados') : (d.openPorts ?? []).join(' '))],
      ['Visto por primera vez', (d) => d.firstSeenAt, 'date'],
      ['Visto por última vez', (d) => d.lastSeenAt, 'date'],
      ['Notas', (d) => d.userNotes],
    ],
    limitations: ['Lo que se ve desde este equipo: un equipo que no responde y no está en la tabla de vecinos no aparece.', 'El tipo y el sistema son estimaciones con su certeza; la VLAN indicada es la del usuario. El switch, el puerto y las VLAN observadas salen de la última lectura SNMP de cada switch.', 'Fabricante, modelo, firmware y número de serie son los que informa el equipo leído por SNMP; la anonimización quita el número de serie.'],
  },
  // Fase 15 (15.6.4): lo leído de cada equipo consultado por SNMP y las discrepancias entre fuentes.
  'snmp-capabilities': {
    title: 'Capacidades de los equipos leídos (SNMP)',
    columns: [
      ['IP', (c) => c.ip],
      ['Equipo', (c) => c.deviceName],
      ['Capacidad', (c) => INTEL_LABEL.capability[c.id] ?? c.id],
      ['Estado', (c) => INTEL_LABEL.capabilityState[c.state] ?? c.state],
      ['Motivo', (c) => c.reason],
      ['Fuente', (c) => c.source],
      ['Lectura', (c) => c.observedAt, 'date'],
    ],
    limitations: ['«Disponible y verificada» sale solo de una lectura real del equipo. Lo que un modelo suele tener no se muestra como verificado.'],
  },
  'snmp-interfaces': {
    title: 'Interfaces de los equipos leídos (SNMP)',
    columns: [
      ['IP', (i) => i.ip],
      ['Equipo', (i) => i.deviceName],
      ['Índice', (i) => i.index, 'num'],
      ['Interfaz', (i) => i.name],
      ['Descripción', (i) => i.alias],
      ['Clase', (i) => INTEL_LABEL.interfaceClass[i.class] ?? i.class],
      ['Estado', (i) => INTEL_LABEL.operStatus[i.operStatus] ?? i.operStatus],
      ['Habilitada', (i) => (i.adminStatus === 'up' ? 'Sí' : i.adminStatus === 'down' ? 'No' : null)],
      ['Velocidad (Mb/s)', (i) => i.speedMbps, 'num'],
      ['Dúplex', (i) => INTEL_LABEL.duplex[i.duplex] ?? i.duplex],
      ['MTU', (i) => i.mtu, 'num'],
      ['Modo', (i) => INTEL_LABEL.portMode[i.mode] ?? i.mode],
      ['VLAN nativa', (i) => i.nativeVlan, 'num'],
      ['VLAN permitidas', (i) => vlanList(i.allowedVlans)],
      ['Errores de entrada', (i) => i.errors?.inErrors ?? null],
      ['Errores de salida', (i) => i.errors?.outErrors ?? null],
      ['Descartes de entrada', (i) => i.errors?.inDiscards ?? null],
      ['Descartes de salida', (i) => i.errors?.outDiscards ?? null],
      ['Lectura', (i) => i.observedAt, 'date'],
    ],
    limitations: ['Los errores y descartes son acumulados desde el último arranque del equipo, no tasas.', 'El modo y las VLAN salen de las tablas de VLAN del equipo (Q-BRIDGE o la MIB del fabricante); si no las informa, quedan sin dato. La anonimización quita la descripción de cada interfaz.'],
  },
  discrepancies: {
    title: 'Discrepancias entre fuentes',
    columns: [
      ['Tipo', (x) => INTEL_LABEL.discrepancyKind[x.kind] ?? x.kind],
      ['Título', (x) => x.title],
      ['Estado', (x) => INTEL_LABEL.discrepancyStatus[x.status] ?? x.status],
      ['Nota del estado', (x) => x.userNotes],
      ['Fuente A', (x) => sourceText(x.a?.source)],
      ['Valor A', (x) => x.a?.value],
      ['Fuente B', (x) => sourceText(x.b?.source)],
      ['Valor B', (x) => x.b?.value],
      ['Equipos', (x) => (x.devices ?? []).join(' ')],
      ['Lectura', (x) => x.observedAt, 'date'],
    ],
    limitations: ['Una discrepancia dice que dos fuentes informan distinto, no cuál tiene razón. Las lecturas de cada equipo pueden ser de fechas distintas.'],
  },
  // Fase 15 (15.10.3): zonas y políticas leídas por API y aislamiento de invitados.
  'fw-zones': {
    title: 'Zonas de firewall (API)',
    columns: [
      ['IP', (z) => z.ip],
      ['Equipo', (z) => z.deviceName],
      ['VDOM', (z) => z.vdom],
      ['Zona', (z) => z.zone],
      ['Interfaces', (z) => z.interfaces.map((i) => `${i.name}${i.addresses.length ? ` (${i.addresses.join(', ')})` : ''}`).join('; ') || null],
      ['Segmentos', (z) => z.segments.join('; ') || null],
      ['Lectura', (z) => z.observedAt, 'date'],
    ],
    limitations: ['Una zona corresponde a un segmento por las direcciones leídas de sus interfaces, no por su nombre. Una zona sin segmento puede ser la de Internet o una red que no se relevó. La anonimización cambia los nombres de las zonas por «[zona N]».'],
  },
  'fw-policies': {
    title: 'Políticas de firewall (API)',
    columns: [
      ['IP', (p) => p.ip],
      ['Equipo', (p) => p.deviceName],
      ['VDOM', (p) => p.vdom],
      ['Orden', (p) => p.order, 'num'],
      ['Id', (p) => p.id],
      ['Política', (p) => p.name],
      ['Origen', (p) => fwPolicyText.side(p.fromZones, p.from)],
      ['Destino', (p) => fwPolicyText.side(p.toZones, p.to)],
      ['Direcciones de origen', (p) => p.sources.join(', ') || null],
      ['Direcciones de destino', (p) => p.destinations.join(', ') || null],
      ['Servicios', (p) => p.services.join(', ') || null],
      ['Acción', (p) => fwPolicyText.action(p)],
      ['Estado', (p) => fwPolicyText.state(p)],
      ['Registro', (p) => (p.log === true ? 'Sí' : p.log === false ? 'No' : null)],
      ['NAT', (p) => (p.nat === true ? 'Sí' : p.nat === false ? 'No' : null)],
      ['Segmentos de origen', (p) => p.fromSegments.join('; ') || null],
      ['Segmentos de destino', (p) => p.toSegments.join('; ') || null],
      ['Evaluación', (p) => fwPolicyText.evaluation(p)],
      ['Lectura', (p) => p.observedAt, 'date'],
    ],
    limitations: ['Las políticas están en el orden del equipo. «Cualquiera» es solo el valor literal (all, any); los demás nombres son objetos que no se leyeron y quedan para revisar a mano. Solo se afirma que una política no tiene efecto si una denegación anterior la cubre con todo literal. La anonimización cambia los nombres de las políticas por «[política N]».'],
  },
  'guest-isolation': {
    title: 'Aislamiento de invitados',
    columns: [
      ['Segmento', (g) => g.segment],
      ['Subred', (g) => g.cidr],
      ['Resultado', (g) => INTEL_LABEL.guestResult[g.state] ?? g.state],
      ['Configuración observada', (g) => layerText(g.observed)],
      ['Inferido', (g) => layerText(g.inferred)],
      ['Recomendado', (g) => layerText(g.recommended)],
      ['Prueba activa', (g) => g.test],
      ['Dependencias', (g) => layerText(g.dependencies)],
      ['Notas', (g) => g.notes.join(' ') || null],
    ],
    limitations: ['Solo la verificación de aislamiento hecha desde el segmento prueba el aislamiento, y vale para los destinos y puertos probados. La configuración observada sale de las lecturas por API (zonas, políticas y SSID); los objetos de dirección y de servicio no se interpretan.'],
  },
  'snmp-vlans': {
    title: 'VLAN observadas (SNMP)',
    columns: [
      ['VLAN', (x) => x.id, 'num'],
      ['Nombre', (x) => x.names.join(' / ') || null],
      ['Switches y puertos', (x) => x.switches.map((sw) => `${sw.name ?? sw.ip}: sin etiqueta ${sw.untaggedPorts.join(', ') || '—'}; con etiqueta ${sw.taggedPorts.join(', ') || '—'}`).join(' | ') || null],
      ['Equipos del inventario', (x) => x.deviceIds.length, 'num'],
      ['MAC sin relevar', (x) => x.unknownMacs, 'num'],
      ['Subred (inferida)', (x) => x.subnets.map((s) => `${s.cidr ?? '—'} (${s.devices})`).join(', ') || null],
    ],
    limitations: ['Las VLAN y sus puertos son los configurados en los switches leídos; la subred de cada VLAN es inferida por los equipos vistos en ella (una subred no es una VLAN).'],
  },
  'snmp-links': {
    title: 'Enlaces físicos (SNMP)',
    columns: [
      ['Desde', (l) => l.from.name ?? l.from.ip],
      ['Puerto', (l) => l.from.port],
      ['Hasta', (l) => l.to.name ?? l.to.ip ?? l.to.chassis],
      ['Puerto remoto', (l) => l.to.port],
      ['Enlace', (l) => ({ physical: 'Físico', inferred: 'Inferido' })[l.kind] ?? l.kind],
      ['Certeza', (l) => CERTAINTY[l.certainty] ?? l.certainty],
      ['Origen', (l) => ({ lldp: 'LLDP', cdp: 'CDP', fdb: 'Tabla de reenvío' })[l.source] ?? l.source],
      ['Fundamento', (l) => l.basis],
    ],
    limitations: ['LLDP y CDP confirman el vecino; la tabla de reenvío solo dice dónde se aprendió una MAC (puede haber un switch no administrable o un AP en el medio). Los vecinos no relevados no están en el inventario.'],
  },
  vlans: {
    title: 'Tabla de VLAN de la propuesta',
    columns: [
      ['VLAN', (x) => x.id, 'num'],
      ['Nombre', (x) => x.name],
      ['Subred', (x) => x.subnet],
      ['Gateway', (x) => x.gateway],
      ['Confianza', (x) => TRUST[x.trust] ?? x.trust],
      ['Propósito', (x) => x.purpose],
    ],
    limitations: ['Es el diseño de la propuesta: no refleja la configuración actual de los switches.'],
  },
  addressing: {
    title: 'Plan de direccionamiento de la propuesta',
    columns: [
      ['Segmento', (a) => a.segment],
      ['VLAN', (a) => a.vlanId, 'num'],
      ['Subred', (a) => a.subnet],
      ['Máscara', (a) => a.mask],
      ['Gateway', (a) => a.gateway],
      ['Primera asignable', (a) => a.firstHost],
      ['Última asignable', (a) => a.lastHost],
      ['Asignables', (a) => a.usable, 'num'],
      ['Equipos asignados', (a) => a.assigned, 'num'],
      ['IPv6', (a) => a.ipv6],
    ],
    limitations: ['Es el diseño de la propuesta. Las direcciones fijas y las reservas DHCP de cada equipo se definen al implementarla.'],
  },
  matrix: {
    title: 'Matriz de comunicación de la propuesta',
    columns: [
      ['Desde', (r) => r.from],
      ['Hacia', (r) => r.to],
      ['Servicios', (r) => r.services.join(', ')],
      ['Justificación', (r) => r.justification],
    ],
    limitations: ['Denegación por defecto: lo que no figura está denegado. El tráfico dentro de un segmento se controla con el aislamiento entre clientes.'],
  },
  findings: {
    title: 'Hallazgos de seguridad',
    columns: [
      ['Ámbito', (f) => f.scopeLabel],
      ['Regla', (f) => f.ruleLabel],
      ['Título', (f) => f.title],
      ['Severidad', (f) => SEVERITY[f.severity]],
      ['Certeza', (f) => CERTAINTY[f.certainty]],
      ['Estado', (f) => STATUS[f.status]],
      ['Nota del estado', (f) => f.statusNote],
      ['Descripción', (f) => f.description],
      ['Evidencias', (f) => (f.evidence ?? []).join(' | ')],
      ['Impacto', (f) => f.impact],
      ['Recomendación', (f) => f.recommendation],
      ['Limitaciones', (f) => f.limitations],
    ],
    limitations: ['La certeza dice cuánto está probado el hecho; la severidad, qué tan grave sería. Una condición de riesgo no es una vulnerabilidad confirmada.'],
  },
  baseline: {
    title: 'Línea base de la red',
    columns: [
      ['Identidad', (b) => b.identity],
      ['IP en el inventario', (b) => b.ip],
      ['Nombre', (b) => b.deviceName],
      ['Aprobado el', (b) => b.approvedAt, 'date'],
      ['Nota', (b) => b.userNotes],
    ],
    limitations: ['Son los equipos que el usuario reconoce: no aprobado no significa malicioso. Un equipo con MAC aleatoria puede volver con otra MAC y no coincidir.'],
  },
  // Fase 13: la comparación se exporta con exportComparison (elige los dos relevamientos).
  comparison: {
    title: 'Cambios entre relevamientos',
    columns: [
      ['Revisar', (c) => (c.review ? 'Sí' : 'No')],
      ['Cambio', (c) => CHANGE_KIND_LABEL[c.kind] ?? c.kind],
      ['IP', (c) => c.device?.ip],
      ['MAC', (c) => c.device?.mac],
      ['Nombre', (c) => c.device?.name],
      ['Línea base', (c) => APPROVED(c.device?.approved)],
      ['Certeza', (c) => CERTAINTY[c.certainty]],
      ['Detalle', (c) => c.detail],
      ['Posiblemente el mismo equipo que', (c) => (c.possiblySame ?? []).map((x) => x.replace(/^(mac|ip):/, '')).join(', ')],
    ],
    limitations: [
      'Se calcula con lo observado en cada relevamiento: lo que no se vio no se da por ausente con certeza. «No respondió» nunca es confirmado (puede estar apagado o bloquear el ping).',
      'Los servicios se comparan solo si los dos relevamientos completaron la conexión TCP; los nombres, solo si los dos consultaron el DNS.',
    ],
  },
});

/** Tablas que se exportan con topo:exportTable (la comparación tiene su propio canal). */
export const TABLE_KINDS = Object.freeze(Object.keys(TABLES).filter((k) => k !== 'comparison'));

/**
 * @param {string} kind
 * @param {object[]} rows
 * @param {{ format: 'csv'|'csv-es'|'json'|'pdf', meta: { appVersion, exportedAt, timeZone?, network: { name }, subtitle?: string|null, anonymized: boolean, logoDataUri? } }} o
 * @returns {string}  CSV o JSON; para 'pdf', el HTML a imprimir
 */
export function exportTable(kind, rows, { format, meta }) {
  const t = TABLES[kind];
  if (format === 'csv' || format === 'csv-es') return csvFromColumns(t.columns, rows, { variant: format, timeZone: meta.timeZone });
  const cells = rows.map((r) => Object.fromEntries(t.columns.map(([hd, get]) => [hd, get(r) ?? null])));
  if (format === 'json') {
    return `${JSON.stringify({ generator: { name: 'V-RAPTOR', version: meta.appVersion }, exportedAt: meta.exportedAt, kind, title: t.title, network: meta.network.name, subtitle: meta.subtitle ?? null, anonymized: meta.anonymized, count: rows.length, limitations: t.limitations, rows: cells }, null, 2)}\n`;
  }
  const df = new Intl.DateTimeFormat('es', { timeZone: meta.timeZone, dateStyle: 'short', timeStyle: 'short' });
  const fmt = (x, type) => (x === null || x === undefined || x === '' ? '—' : type === 'date' ? df.format(new Date(x)) : String(x));
  const blocks = [
    { h: 1, text: t.title },
    { p: `Red: ${meta.network.name}${meta.subtitle ? ` · ${meta.subtitle}` : ''} · Generado el ${df.format(new Date(meta.exportedAt))} con V-RAPTOR ${meta.appVersion} · ${rows.length} fila(s)${meta.anonymized ? ' · Anonimizado' : ''}` },
    rows.length ? { table: { headers: t.columns.map(([hd]) => hd), rows: rows.map((r) => t.columns.map(([, get, type]) => fmt(get(r), type))) } } : { p: 'Sin filas.' },
    { h: 2, text: 'Limitaciones' },
    { list: t.limitations },
  ];
  return blocksToHtml(blocks, { logoDataUri: meta.logoDataUri, landscape: t.columns.length > 7 });
}

/**
 * Comparación entre dos relevamientos (fase 13, 13.5): CSV y JSON con la tabla de cambios; PDF y
 * Markdown como documento (relevamientos, comparabilidad, resumen, cambios, fuera del alcance).
 * @param {object} result  compareRuns del servicio (available: true)
 * @param {{ format: 'csv'|'csv-es'|'json'|'pdf'|'markdown', meta: object }} o  meta como en exportTable
 */
export function exportComparison(result, { format, meta }) {
  const t = TABLES.comparison;
  if (format === 'csv' || format === 'csv-es') return csvFromColumns(t.columns, result.changes, { variant: format, timeZone: meta.timeZone });
  const runInfo = (r) => ({ startedAt: r.startedAt, status: r.status, methods: r.methods, scope: r.scope, devices: r.hostCount });
  if (format === 'json') {
    const rows = result.changes.map((r) => Object.fromEntries(t.columns.map(([hd, get]) => [hd, get(r) ?? null])));
    return `${JSON.stringify({ generator: { name: 'V-RAPTOR', version: meta.appVersion }, exportedAt: meta.exportedAt, kind: 'comparison', title: t.title, network: meta.network.name, anonymized: meta.anonymized, before: runInfo(result.before), after: runInfo(result.after), comparable: result.comparability.comparable, notes: result.comparability.notes.map((n) => n.text), review: result.review, unchanged: result.unchanged, count: rows.length, rows, outOfScope: result.outOfScope.map((o) => o.detail), snmp: result.snmp?.available ? 'con lecturas SNMP de los dos momentos' : (result.snmp?.reason ?? null), api: result.api?.available ? `políticas comparadas en ${result.api.devicesCompared} equipo(s)` : null, limitations: t.limitations }, null, 2)}\n`;
  }
  const df = new Intl.DateTimeFormat('es', { timeZone: meta.timeZone, dateStyle: 'short', timeStyle: 'short' });
  const runText = (r) => `${df.format(new Date(r.startedAt))} · ${RUN_STATUS[r.status] ?? r.status} · ${r.methods.map((m) => METHOD[m] ?? m).join(', ')} · alcance ${r.scope.join(', ')} · ${r.hostCount} equipo(s)`;
  const blocks = [
    { h: 1, text: t.title },
    { p: `Red: ${meta.network.name} · Generado el ${df.format(new Date(meta.exportedAt))} con V-RAPTOR ${meta.appVersion}${meta.anonymized ? ' · Anonimizado' : ''}` },
    { h: 2, text: 'Relevamientos comparados' },
    { list: [`Anterior: ${runText(result.before)}.`, `Posterior: ${runText(result.after)}.`] },
    { h: 2, text: 'Comparabilidad' },
    result.comparability.notes.length ? { list: result.comparability.notes.map((n) => `${LEVEL[n.level === 'error' ? 'blocker' : n.level] ?? n.level}: ${n.text}`) } : { p: 'Mismo alcance y mismos métodos.' },
    { h: 2, text: 'Resumen' },
    { p: `${result.changes.length} cambio(s), ${result.review} para revisar. ${result.unchanged} equipo(s) sin cambios.` },
    { h: 2, text: 'Cambios' },
    result.changes.length ? { table: { headers: t.columns.map(([hd]) => hd), rows: result.changes.map((c) => t.columns.map(([, get]) => v(get(c)))) } } : { p: 'Sin cambios.' },
  ];
  if (result.outOfScope.length) blocks.push({ h: 2, text: 'Fuera del alcance del posterior' }, { list: result.outOfScope.map((o) => o.detail) });
  blocks.push({ h: 2, text: 'SNMP' }, { p: result.snmp?.available ? 'Comparado con las lecturas SNMP de los dos momentos.' : `Sin comparación SNMP: ${result.snmp?.reason ?? 'sin lecturas'}.` });
  if (result.api?.available) blocks.push({ h: 2, text: 'API' }, { p: `Políticas de firewall comparadas en ${result.api.devicesCompared} equipo(s) con una consulta por API de cada momento.` });
  blocks.push({ h: 2, text: 'Limitaciones' }, { list: t.limitations });
  return format === 'markdown' ? blocksToMarkdown(blocks) : blocksToHtml(blocks, { logoDataUri: meta.logoDataUri, landscape: true });
}

/** Nombre de archivo sugerido: v-raptor-plan-oficina-2026-12-10.md */
export function topologyFileName(what, networkName, format, now = new Date()) {
  const safe = String(networkName ?? '').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'red';
  const ext = { 'csv-es': 'csv', markdown: 'md' }[format] ?? format;
  return `v-raptor-${what}-${safe}-${localDay(now)}.${ext}`;
}
