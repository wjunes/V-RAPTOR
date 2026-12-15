/**
 * Análisis de seguridad y verificación de aislamiento (fase 12, bloque 7, §3.6). Funciones puras,
 * salvo runIsolation, que recibe inyectado todo lo que genera tráfico.
 *
 * Cada hallazgo lleva regla, huella estable (para conservar el estado que le asigna el usuario
 * entre análisis), título, descripción, evidencias, severidad, certeza, impacto, recomendación y
 * limitaciones. Una condición de riesgo potencial nunca se presenta como vulnerabilidad
 * confirmada: la certeza dice qué tan probado está el hecho, la severidad qué tan grave sería.
 *
 * - Red actual: sale de la segmentación (bloque 5), de los puertos abiertos del inventario y de
 *   las verificaciones de aislamiento. Lo único que confirma un fallo de aislamiento desde un solo
 *   equipo es una conexión que funciona desde el segmento que debería estar aislado.
 * - SNMP (bloque 11.4): la versión y la credencial con que respondió cada equipo leído, y las VLAN
 *   observadas en la tabla de reenvío de los switches.
 * - Correlación (fase 15, bloque 15.6.3): los hallazgos de cada equipo leído (errores, dúplex
 *   medio, troncales sin vecino; intel/findings.js) y las velocidades distintas en las dos puntas
 *   de un enlace, que salen de la discrepancia de la correlación mientras esté abierta o revisada.
 * - Firewall (fase 15, bloque 15.10.1): las políticas leídas por API, con las zonas relacionadas con
 *   los segmentos por las direcciones de sus interfaces (intel/firewall.js). Solo lo que se afirma
 *   sin interpretar objetos (§6.5).
 * - Propuesta: sale del documento (bloque 6) y de los perfiles. Lo que dice el documento está
 *   confirmado (es el diseño); si se cumplirá en la red, no se sabe hasta implementarlo.
 */
import { parseIp, specialRangesOf, parseCidr, isPrivateScope } from '../../core/cidr.js';
import { criticalityOf, deviceLabel, effectiveType, generalUseReason, isSelfDevice } from './segmentation.js';
import { SERVICES } from './planner.js';
import { mapLimit } from './discovery.js';
import { localDay } from '../../core/dates.js';
import { INTEL_RULES } from '../intel/findings.js';
import { UNEVALUATED, analyzeFirewalls, guestSegments, internalSegments, isActivePermit } from '../intel/firewall.js';

/** Reglas de hallazgos, con su nombre para la interfaz. */
export const SECURITY_RULES = Object.freeze({
  'guest-internal-access': 'Invitados con acceso interno',
  'critical-in-user-segment': 'Equipos críticos en segmentos de usuarios',
  'management-from-untrusted': 'Administración accesible desde redes no confiables',
  'no-client-isolation': 'Segmentos sin aislamiento',
  'permissive-rule': 'Reglas demasiado permisivas',
  'rule-conflict': 'Reglas repetidas o superpuestas',
  'addressing-conflict': 'Direccionamiento conflictivo',
  'critical-no-segment': 'Equipos críticos sin segmento',
  'exposed-service': 'Servicios expuestos que conviene revisar',
  'insecure-admin': 'Administración sin cifrar',
  'no-access-log': 'Sin registro de accesos',
  'isolation-breach': 'Aislamiento no efectivo (verificado)',
  'isolation-verified': 'Aislamiento verificado',
  'snmp-v2c': 'SNMP sin cifrar (v2c)',
  'snmp-default-community': 'Comunidad SNMP por defecto',
  'untrusted-in-management-vlan': 'Equipos de usuarios o invitados en la VLAN de gestión',
  'vlan1-endpoints': 'Equipos finales en la VLAN 1',
  'unknown-in-critical-segment': 'Equipos desconocidos en un segmento crítico o de gestión',
  'gateway-mac-changed': 'Cambio de MAC en un gateway',
  'wifi-open': 'Red Wi-Fi propia sin cifrado',
  'wifi-wep': 'Red Wi-Fi propia con WEP',
  'wifi-legacy-wpa': 'Red Wi-Fi propia con WPA o TKIP',
  'wifi-no-wpa3': 'Red Wi-Fi propia sin WPA3',
  'wifi-unknown-bssid-own-ssid': 'Punto de acceso desconocido con un SSID propio',
  ...INTEL_RULES,
  'link-speed-mismatch': 'Enlaces con velocidades distintas en las dos puntas',
  'fw-guest-to-internal': 'Política de firewall que permite de invitados a redes internas',
  'fw-any-any': 'Política de firewall que permite todo',
  'fw-no-log': 'Política de firewall que permite sin registrar',
});

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const CERTAINTY_ORDER = { confirmed: 0, probable: 1, possible: 2, unverifiable: 3 };
const lower = { critical: 'high', high: 'medium', medium: 'low', low: 'info', info: 'info' };

export function sortFindings(list) {
  return list.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || CERTAINTY_ORDER[a.certainty] - CERTAINTY_ORDER[b.certainty] || a.fingerprint.localeCompare(b.fingerprint, 'en', { numeric: true }));
}

const finding = (o) => ({ evidence: [], refs: {}, ...o });
const dateOf = (iso) => (iso ? localDay(iso) ?? '¿?' : '¿?');

/* ---------- Red actual ---------- */

/** Puertos del relevamiento que conviene revisar, según el tipo de equipo. */
const INFRA_TYPES = new Set(['router', 'switch', 'firewall', 'access-point', 'printer', 'ip-camera', 'iot', 'voip-phone']);
function exposedPorts(d) {
  const t = effectiveType(d);
  const out = [];
  for (const port of d.openPorts ?? []) {
    if (port === 3389) out.push({ port, name: 'Escritorio remoto (RDP)', severity: 'medium', why: 'El escritorio remoto expuesto a toda la red es una vía habitual de acceso no autorizado y de propagación.', rec: 'Limitar el acceso al segmento de administración o a una VPN, con autenticación a nivel de red (NLA).' });
    else if (port === 445) out.push({ port, name: 'Recursos compartidos (SMB)', severity: t === 'server' ? 'low' : 'medium', why: t === 'server' ? 'Un servidor de archivos usa SMB, pero conviene que solo lo alcancen los segmentos que lo necesitan.' : 'SMB abierto en un equipo que no es servidor facilita la propagación de malware entre equipos.', rec: t === 'server' ? 'Permitir SMB solo desde los segmentos que usan el servidor.' : 'Desactivar el uso compartido si no hace falta, o filtrarlo en el firewall del equipo.' });
    else if (port === 22) out.push({ port, name: 'SSH', severity: 'low', why: 'Interfaz de administración accesible desde este segmento.', rec: 'Permitir SSH solo desde el segmento de administración, con claves y sin contraseñas débiles.' });
    else if ((port === 80 || port === 8080) && INFRA_TYPES.has(t)) out.push({ port, name: port === 80 ? 'HTTP' : 'HTTP alternativo', severity: 'low', why: 'Probable interfaz web de administración sin cifrar: las credenciales viajan en claro.', rec: 'Usar HTTPS para administrar el equipo y limitar el acceso al segmento de administración.' });
    else if (port === 554 && (t === 'ip-camera' || t === 'iot' || t === 'unknown')) out.push({ port, name: 'RTSP (video)', severity: 'low', why: 'El video puede verse desde este segmento si la cámara no exige autenticación.', rec: 'Llevar las cámaras a un segmento propio (CCTV) al que solo acceda el grabador.' });
    else if (port === 5060) out.push({ port, name: 'SIP (telefonía IP)', severity: 'low', why: 'La telefonía accesible desde cualquier equipo se presta a llamadas no autorizadas y fraude.', rec: 'Llevar la telefonía a un segmento de voz y limitar SIP a la central.' });
  }
  return out;
}

/** Clave estable del origen de una verificación de aislamiento. */
export const originKey = (origin) => `${origin.trust}:${origin.label.trim().toLowerCase().replace(/\s+/g, ' ')}`;

/**
 * Resultado de cada destino de una verificación.
 * - connected: el puerto aceptó la conexión (alcance confirmado).
 * - ping: el destino respondió al eco (alcance de red confirmado).
 * - refused: algo respondió que el puerto está cerrado; puede ser el destino o un firewall que rechaza.
 * En el gateway del propio segmento se esperan DNS y el ping: no cuentan.
 */
export function interpretIsolationTarget(t, { originGateways = [] } = {}) {
  const ownGateway = originGateways.includes(t.ip);
  const expected = ownGateway ? new Set([53]) : new Set();
  const tcp = (t.tcp ?? []).filter((p) => !expected.has(p.port));
  const open = tcp.filter((p) => p.outcome === 'connected').map((p) => p.port);
  const refused = tcp.filter((p) => p.outcome === 'refused').map((p) => p.port);
  const pingReply = !ownGateway && t.ping?.reply === true;
  const reached = open.length > 0 || pingReply;
  return { ip: t.ip, label: t.label ?? null, ownGateway, open, refused, pingReply, reached, answered: reached || refused.length > 0 };
}

function isolationFindings(isoRuns) {
  const out = [];
  const done = isoRuns.filter((r) => r.status === 'completed' || r.status === 'partial');
  // Destinos alcanzados desde algún origen: sirven de control (el destino estaba encendido).
  const reachedFrom = new Map();
  for (const r of done) {
    for (const t of r.details.results ?? []) {
      const i = interpretIsolationTarget(t, { originGateways: r.details.origin.gateways ?? [] });
      if (i.reached) reachedFrom.set(t.ip, [...(reachedFrom.get(t.ip) ?? []), r]);
    }
  }
  // Última verificación de cada origen.
  const latest = new Map();
  for (const r of done) {
    const k = originKey(r.details.origin);
    if (!latest.has(k) || latest.get(k).startedAt < r.startedAt) latest.set(k, r);
  }
  for (const [k, r] of latest) {
    const { origin } = r.details;
    const sub = (origin.subnets ?? []).join(', ') || 'subred no registrada';
    const where = `«${origin.label}» (${sub})`;
    const base = r.details.results.map((t) => interpretIsolationTarget(t, { originGateways: origin.gateways ?? [] }));
    const sev = { untrusted: 'high', restricted: 'medium', internal: 'low' }[origin.trust] ?? 'low';
    const reachedTargets = base.filter((t) => t.reached);
    for (const t of reachedTargets) {
      const name = t.label ? `${t.ip} (${t.label})` : t.ip;
      const severity = t.open.length ? sev : lower[sev];
      out.push(
        finding({
          rule: 'isolation-breach',
          fingerprint: `isolation-breach:${k}:${t.ip}`,
          title: `${name} es alcanzable desde ${where}`,
          description: t.open.length ? `Desde este segmento se abrió una conexión TCP a ${name} en ${t.open.length === 1 ? 'el puerto' : 'los puertos'} ${t.open.join(', ')}.` : `Desde este segmento, ${name} respondió al ping: hay alcance de red, aunque ningún puerto probado aceptó la conexión.`,
          evidence: [
            `Verificación del ${dateOf(r.startedAt)} desde ${where}, autorizada por ${r.authorizedBy}.`,
            ...(t.open.length ? [`Puertos que aceptaron la conexión: ${t.open.join(', ')}.`] : []),
            ...(t.pingReply ? ['Respondió al ping (ICMP).'] : []),
            ...(t.refused.length ? [`Puertos que respondieron cerrados: ${t.refused.join(', ')}.`] : []),
            ...(t.ownGateway ? ['Es el gateway del propio segmento: DNS y ping no se cuentan (son esperables).'] : []),
          ],
          severity,
          certainty: 'confirmed',
          impact: origin.trust === 'untrusted' ? 'Un equipo de una red no confiable (por ejemplo, un invitado) llega a un destino interno: puede intentar acceder a sus servicios.' : 'El segmento no está separado de este destino como se esperaba.',
          recommendation: 'Agregar en el router o firewall entre segmentos una regla que bloquee este tráfico y repetir la verificación.',
          limitations: 'Vale para los destinos y puertos probados, en ese momento y desde ese equipo. Que un destino sea alcanzable no implica que sus servicios sean vulnerables.',
          refs: { runId: r.id, targets: [t.ip] },
        }),
      );
    }
    const refusedOnly = base.filter((t) => !t.reached && t.refused.length);
    for (const t of refusedOnly) {
      const name = t.label ? `${t.ip} (${t.label})` : t.ip;
      out.push(
        finding({
          rule: 'isolation-breach',
          fingerprint: `isolation-refused:${k}:${t.ip}`,
          title: `${name} respondió (puerto cerrado) desde ${where}`,
          description: `Ningún puerto aceptó la conexión, pero ${t.refused.length === 1 ? 'el puerto' : 'los puertos'} ${t.refused.join(', ')} respondieron «cerrado». Puede responder el propio destino (hay alcance de red) o un firewall que rechaza en lugar de descartar.`,
          evidence: [`Verificación del ${dateOf(r.startedAt)} desde ${where}.`, `Respuesta de puerto cerrado: ${t.refused.join(', ')}.`],
          severity: lower[lower[sev]],
          certainty: 'possible',
          impact: 'Si responde el destino, hay alcance de red y otros puertos podrían estar abiertos.',
          recommendation: 'Revisar las reglas entre segmentos. Si el firewall rechaza a propósito, este hallazgo se puede marcar como falso positivo.',
          limitations: 'Una respuesta de puerto cerrado no dice quién la envió.',
          refs: { runId: r.id, targets: [t.ip] },
        }),
      );
    }
    const silent = base.filter((t) => !t.answered);
    if (silent.length && !reachedTargets.length) {
      const controlled = silent.filter((t) => (reachedFrom.get(t.ip) ?? []).some((x) => originKey(x.details.origin) !== k));
      const certainty = controlled.length === silent.length ? 'confirmed' : controlled.length ? 'probable' : 'possible';
      out.push(
        finding({
          rule: 'isolation-verified',
          fingerprint: `isolation-verified:${k}`,
          title: `Ningún destino probado respondió desde ${where}`,
          description: `${silent.length} destino(s) probados sin respuesta: el tráfico parece bloqueado.`,
          evidence: [
            `Verificación del ${dateOf(r.startedAt)}: ${silent.map((t) => t.ip).join(', ')}.`,
            controlled.length ? `Destinos que sí respondieron desde otro segmento (estaban encendidos): ${controlled.map((t) => t.ip).join(', ')}.` : 'Ningún destino se verificó desde otro segmento: puede que estuvieran apagados.',
          ],
          severity: 'info',
          certainty,
          impact: 'Indica que la separación funciona para esos destinos y puertos.',
          recommendation: controlled.length === silent.length ? 'Repetir la verificación después de cada cambio en la red.' : 'Para confirmarlo, repita la verificación desde un segmento interno: si desde ahí los destinos responden, el bloqueo queda confirmado.',
          limitations: 'Solo vale para los destinos y puertos probados. Un destino apagado tampoco responde.',
          refs: { runId: r.id, targets: silent.map((t) => t.ip) },
        }),
      );
    }
  }
  return out;
}

/**
 * Hallazgos de la red actual.
 * @param {{ devices: object[], segmentation: object, isolationRuns?: object[], runs?: object[], snmp?: object|null, wifi?: object|null }} input
 *   segmentation: resultado de analyzeSegmentation · isolationRuns: corridas kind = 'isolation'
 *   wifi (fase 14): { ssids, scans, approvals, history } (ver wifiFindings)
 *   intel (fase 15): resultado de intel/correlate.js, o null sin lecturas SNMP (ver intelFindings)
 *   profiles (15.10.1): perfiles de segmento, para la confianza de cada segmento en el análisis del firewall
 */
export function analyzeCurrentSecurity({ devices = [], segmentation, isolationRuns = [], runs = [], snmp = null, wifi = null, intel = null, profiles = [] }) {
  const out = [];
  const byId = new Map(devices.map((d) => [d.id, d]));
  const lastRunDate = new Map(runs.map((r) => [r.id, r.startedAt]));

  for (const i of segmentation.issues) {
    if (i.rule === 'critical-in-general') {
      out.push(
        finding({
          rule: 'critical-in-user-segment',
          fingerprint: `critical-in-user-segment:${i.segmentIds.join('|')}`,
          title: i.title,
          description: `${i.detail} Si un equipo de uso general se infecta o lo usa alguien no autorizado, llega directamente a los críticos.`,
          evidence: i.evidence,
          severity: i.certainty === 'confirmed' || i.certainty === 'probable' ? 'high' : 'medium',
          certainty: i.certainty,
          impact: 'Los equipos críticos quedan expuestos a todo lo que pase en los equipos de uso general.',
          recommendation: 'Llevar los equipos críticos a un segmento propio y permitir solo los servicios que los usuarios necesitan (Planificador).',
          limitations: i.limitations,
          refs: { segments: i.segmentIds },
        }),
      );
    } else if (i.level === 'warning' && ['overlap', 'ip-multiple-mac', 'multiple-gateways'].includes(i.rule)) {
      out.push(
        finding({
          rule: 'addressing-conflict',
          fingerprint: `addressing-conflict:${i.id}`,
          title: i.title,
          description: i.detail,
          evidence: i.evidence,
          severity: i.rule === 'multiple-gateways' ? 'low' : 'medium',
          certainty: i.certainty,
          impact: i.rule === 'ip-multiple-mac' ? 'Un conflicto de direcciones corta la conexión de forma intermitente; también puede indicar suplantación (ARP spoofing).' : i.rule === 'overlap' ? 'Con subredes solapadas, el enrutamiento y las reglas de firewall no se comportan como se espera.' : 'Con varias salidas, el tráfico puede evitar el firewall principal.',
          recommendation: i.rule === 'ip-multiple-mac' ? 'Identificar los dos equipos (por la MAC) y corregir la asignación; si no corresponde a ningún equipo conocido, investigarlo.' : i.rule === 'overlap' ? 'Revisar el direccionamiento: cada segmento debe tener su propio rango.' : 'Confirmar que las dos salidas son intencionales y que las dos pasan por los mismos controles.',
          limitations: i.limitations,
          refs: { segments: i.segmentIds },
        }),
      );
    }
  }

  // Críticos sin segmento conocido.
  for (const g of segmentation.groups) {
    const crit = g.deviceIds.map((id) => byId.get(id)).filter((d) => d && criticalityOf(d)?.value === 'critical');
    if (!crit.length) continue;
    out.push(
      finding({
        rule: 'critical-no-segment',
        fingerprint: `critical-no-segment:${g.id}`,
        title: `Equipos críticos sin segmento conocido (${g.label})`,
        description: `${crit.length} equipo(s) crítico(s) en una subred que no se conoce: no se puede evaluar con quién comparten la red.`,
        evidence: crit.map((d) => `${deviceLabel(d)}: ${criticalityOf(d).origin === 'user' ? 'crítico según el usuario' : 'servidor, posiblemente crítico'}.`),
        severity: 'low',
        certainty: 'confirmed',
        impact: 'El análisis de segmentación no cubre estos equipos.',
        recommendation: 'Declarar el segmento en la pestaña Segmentación (subred, gateway y VLAN), o relevarlo desde un equipo conectado a él.',
        limitations: 'Lo confirmado es que falta información, no que haya un riesgo.',
        refs: { devices: crit.map((d) => d.id) },
      }),
    );
  }

  // Servicios expuestos.
  for (const d of devices) {
    if (isSelfDevice(d)) continue;
    for (const p of exposedPorts(d)) {
      const crit = criticalityOf(d)?.value === 'critical';
      out.push(
        finding({
          rule: 'exposed-service',
          fingerprint: `exposed-service:${d.identity ?? d.ip}:${p.port}`,
          title: `${p.name} (${p.port}) accesible en ${deviceLabel(d)}`,
          description: p.why,
          evidence: [`El puerto ${p.port} aceptó una conexión desde este equipo en el relevamiento del ${dateOf(lastRunDate.get(d.lastRunId) ?? d.lastSeenAt)}.`, `Tipo: ${effectiveType(d)}${d.userType ? ' (según el usuario)' : d.inferredTypeCertainty ? ` (${d.inferredTypeCertainty})` : ''}.`, ...(crit ? ['El equipo es crítico.'] : [])],
          severity: crit && p.severity === 'low' ? 'medium' : p.severity,
          certainty: 'confirmed',
          impact: 'Un servicio accesible desde más lugares de los necesarios amplía la superficie de ataque.',
          recommendation: p.rec,
          limitations: 'Se confirmó que el puerto estaba abierto desde este equipo, no qué software atiende ni si es vulnerable. Desde otro segmento el resultado puede ser distinto.',
          refs: { devices: [d.id] },
        }),
      );
    }
  }

  const isolation = isolationFindings(isolationRuns);
  out.push(...isolation);
  if (wifi) out.push(...wifiFindings(wifi, { guestIsolated: guestIsolationVerified(isolation) }));
  if (snmp?.available) out.push(...snmpFindings({ devices, segmentation, snmp }));
  if (intel) out.push(...intelFindings(intel));
  if (intel) out.push(...firewallFindings(analyzeFirewalls(intel, { segments: segmentation.segments ?? [], profiles })));
  out.push(...monitorFindings({ devices, segmentation }));
  return sortFindings(out);
}

/* ---------- Monitoreo (fase 13, bloque 13.5) ---------- */

/** Perfiles de segmento en los que un equipo desconocido es un riesgo alto. */
const SENSITIVE_PROFILES = new Set(['management', 'infrastructure', 'critical-servers']);

/**
 * Reglas del monitoreo, con lo que trae cada equipo en `monitor` (línea base y la comparación de
 * los dos últimos relevamientos completos):
 * - Equipo desconocido en un segmento crítico o de gestión: solo si la red tiene línea base (sin
 *   ella, ningún equipo está "sin aprobar"). Confirmado que no está aprobado; no que sea malicioso.
 * - Cambio de MAC en un gateway: probable, porque puede ser un reemplazo legítimo.
 */
function monitorFindings({ devices, segmentation }) {
  const out = [];
  const assignment = segmentation.assignment ?? {};
  for (const sgm of segmentation.segments ?? []) {
    if (!SENSITIVE_PROFILES.has(sgm.profileKey)) continue;
    const unknown = devices.filter((d) => !isSelfDevice(d) && assignment[d.id] === sgm.id && d.monitor?.approved === false);
    if (!unknown.length) continue;
    const label = sgm.name ?? sgm.cidr;
    out.push(
      finding({
        rule: 'unknown-in-critical-segment',
        fingerprint: `unknown-in-critical-segment:${sgm.id}`,
        title: `Equipos desconocidos en el segmento ${label}`,
        description: `${unknown.length} equipo(s) del segmento ${label} (${sgm.profileKey === 'critical-servers' ? 'servidores críticos' : 'gestión'}) no están en la línea base de la red: nadie los reconoció.`,
        evidence: unknown.slice(0, 10).map((d) => `${deviceLabel(d)}: no está aprobado en la línea base${d.monitor?.isNew ? '; apareció en el último relevamiento' : ''}.`).concat(unknown.length > 10 ? [`… y ${unknown.length - 10} más.`] : []),
        severity: 'high',
        certainty: 'confirmed',
        impact: 'Un equipo no reconocido en un segmento de gestión o de servidores críticos llega a lo más sensible de la red.',
        recommendation: 'Identificar cada equipo. Si corresponde, aprobarlo en la línea base (pestaña Cambios); si no, desconectarlo e investigar cómo llegó a ese segmento.',
        limitations: 'Lo confirmado es que no está aprobado, no que sea malicioso. Un equipo con MAC aleatoria puede volver con otra MAC y figurar como desconocido.',
        refs: { segments: [sgm.id], devices: unknown.map((d) => d.id) },
      }),
    );
  }
  for (const d of devices) {
    for (const c of d.monitor?.changes ?? []) {
      if (c.kind !== 'mac-changed' || !c.gateway) continue;
      out.push(
        finding({
          rule: 'gateway-mac-changed',
          fingerprint: `gateway-mac-changed:${d.ip}:${c.before?.mac}>${c.after?.mac}`,
          title: `Cambio de MAC en el gateway ${d.ip}`,
          description: `Entre los dos últimos relevamientos, el gateway ${d.ip} pasó de la MAC ${c.before?.mac} a ${c.after?.mac}.`,
          evidence: [c.detail],
          severity: 'high',
          certainty: 'probable',
          impact: 'Si no es un reemplazo del router, otro equipo puede estar respondiendo por el gateway (suplantación ARP) y ver o desviar el tráfico de la red.',
          recommendation: 'Confirmar si se cambió el router o su interfaz. Si no, buscar el equipo con la MAC nueva y revisar la tabla ARP de los equipos de la red.',
          limitations: 'Un reemplazo del router, un cambio de placa o una dirección virtual (VRRP/HSRP) también cambian la MAC. Se basa en las tablas de vecinos de este equipo en cada relevamiento.',
          refs: { devices: [d.id] },
        }),
      );
    }
  }
  return out;
}

/** Hallazgos de las lecturas SNMP (§5 de la especificación del bloque 11). */
function snmpFindings({ devices, segmentation, snmp }) {
  const out = [];
  const byId = new Map(devices.map((d) => [d.id, d]));
  const label = (q) => (q.deviceId && byId.get(q.deviceId) ? deviceLabel(byId.get(q.deviceId)) : `${q.system.name ? `${q.system.name} ` : ''}${q.ip}`);
  const at = (q) => `lectura SNMP del ${dateOf(q.observedAt)}`;

  for (const q of snmp.queried) {
    if (q.credential?.version !== '2c') continue;
    const refs = q.deviceId ? { devices: [q.deviceId] } : {};
    if (q.credential.defaultCommunity) {
      out.push(
        finding({
          rule: 'snmp-default-community',
          fingerprint: `snmp-default-community:${q.ip}`,
          title: `${label(q)} responde por SNMP con la comunidad «${q.credential.defaultCommunity}»`,
          description: 'La comunidad que funcionó es una de las conocidas por defecto: cualquiera en la red puede leer la configuración del equipo, y si además permite escritura, cambiarla.',
          evidence: [`Respondió con la credencial «${q.credential.name ?? 'sin guardar'}» (SNMPv2c, comunidad conocida por defecto) en la ${at(q)}.`],
          severity: 'high',
          certainty: 'confirmed',
          impact: 'Expone interfaces, VLAN, vecinos y equipos conectados; es lo primero que se prueba en un ataque.',
          recommendation: 'Cambiar la comunidad por una larga y propia o, mejor, pasar a SNMPv3 con autenticación y cifrado; limitar el acceso SNMP a la red de gestión.',
          limitations: 'Se sabe porque el usuario cargó esa credencial; V-RAPTOR no prueba comunidades por su cuenta. No se verificó si permite escritura.',
          refs,
        }),
      );
    }
    out.push(
      finding({
        rule: 'snmp-v2c',
        fingerprint: `snmp-v2c:${q.ip}`,
        title: `${label(q)} responde por SNMPv2c`,
        description: 'En SNMPv2c la comunidad viaja en texto claro: quien capture el tráfico la obtiene.',
        evidence: [`Respondió por SNMPv2c en la ${at(q)}.`],
        severity: 'medium',
        certainty: 'confirmed',
        impact: 'Con la comunidad, cualquiera en el camino puede leer los datos del equipo.',
        recommendation: 'Usar SNMPv3 con autenticación y cifrado (authPriv), y desactivar v1/v2c si nada los necesita.',
        limitations: 'Se confirmó que responde por v2c con la credencial cargada; puede responder también por v3.',
        refs,
      }),
    );
  }

  // VLAN de los segmentos de gestión (perfil indicado por el usuario).
  const mgmt = new Map();
  for (const sgm of segmentation.segments ?? []) if (sgm.vlan?.id && ['management', 'infrastructure'].includes(sgm.profileKey)) mgmt.set(sgm.vlan.id, sgm);
  const userSegIds = new Set((segmentation.segments ?? []).filter((x) => ['users', 'guests'].includes(x.profileKey)).map((x) => x.id));
  const assignment = segmentation.assignment ?? {};
  for (const [vlan, sgm] of mgmt) {
    const hits = devices
      .filter((d) => !isSelfDevice(d) && (d.snmp?.vlans ?? []).some((v) => v.vlan === vlan))
      .map((d) => ({ d, why: userSegIds.has(assignment[d.id]) ? 'su IP está en un segmento de usuarios o invitados' : generalUseReason(d) }))
      .filter((x) => x.why);
    if (!hits.length) continue;
    out.push(
      finding({
        rule: 'untrusted-in-management-vlan',
        fingerprint: `untrusted-in-management-vlan:${vlan}`,
        title: `Equipos de usuarios o invitados en la VLAN ${vlan} (gestión)`,
        description: `La VLAN ${vlan} es la del segmento de gestión ${sgm.name ?? sgm.cidr}, pero la tabla de reenvío muestra en ella ${hits.length} equipo(s) que no son de gestión.`,
        evidence: hits.slice(0, 10).map((x) => `${deviceLabel(x.d)}: ${x.why}; visto en la VLAN ${vlan} (SNMP).`).concat(hits.length > 10 ? [`… y ${hits.length - 10} más.`] : []),
        severity: 'medium',
        certainty: 'confirmed',
        impact: 'Desde la VLAN de gestión se llega a las interfaces de administración de la red.',
        recommendation: 'Mover esos equipos a su VLAN (puerto de acceso o SSID) y dejar en la de gestión solo los equipos de administración.',
        limitations: 'La VLAN de gestión es la que indicó el usuario para ese segmento. El tipo de los equipos puede ser inferido.',
        refs: { segments: [sgm.id], devices: hits.map((x) => x.d.id) },
      }),
    );
  }

  // VLAN 1 con equipos finales.
  const v1 = snmp.vlans.find((v) => v.id === 1);
  if (v1) {
    const finals = v1.deviceIds.map((id) => byId.get(id)).filter((d) => d && !isSelfDevice(d) && !['router', 'switch', 'firewall', 'access-point'].includes(effectiveType(d)));
    if (finals.length || v1.unknownMacs) {
      out.push(
        finding({
          rule: 'vlan1-endpoints',
          fingerprint: 'vlan1-endpoints:1',
          title: 'Equipos finales en la VLAN 1',
          description: `La VLAN 1 (la predeterminada de los switches) tiene ${finals.length} equipo(s) final(es) del inventario${v1.unknownMacs ? ` y ${v1.unknownMacs} MAC sin relevar` : ''}.`,
          evidence: [...finals.slice(0, 10).map((d) => `${deviceLabel(d)} en la VLAN 1 (SNMP).`), ...(finals.length > 10 ? [`… y ${finals.length - 10} más.`] : []), `Switches: ${v1.switches.map((x) => x.name ?? x.ip).join(', ') || 'los leídos'}.`],
          severity: 'low',
          certainty: 'confirmed',
          impact: 'La VLAN 1 suele ser la nativa de los troncales y la de gestión por defecto: mezclar en ella equipos finales facilita el salto de VLAN y el acceso a la gestión.',
          recommendation: 'Usar VLAN propias para los equipos finales y dejar la VLAN 1 sin uso.',
          limitations: 'En redes pequeñas sin VLAN es lo habitual; es informativo.',
          refs: { devices: finals.map((d) => d.id) },
        }),
      );
    }
  }
  return out;
}

/* ---------- Correlación (fase 15, bloque 15.6.3) ---------- */

/** Estados de una discrepancia que siguen pidiendo atención (los mismos que marca el mapa). */
const ALARMING_DISCREPANCY = new Set(['open', 'reviewed']);

/**
 * Hallazgos de la correlación entre equipos.
 * - Los de cada equipo leído salen tal cual de intel/findings.js, con la referencia al inventario.
 * - Velocidades distintas en las dos puntas de un enlace: sale de la discrepancia
 *   `link-speed-mismatch`. Si el usuario la marcó como esperada o falsa, no se informa.
 * @param {ReturnType<import('../intel/correlate.js').correlate>} intel
 */
export function intelFindings(intel) {
  const out = [];
  for (const d of intel.devices ?? []) {
    for (const f of d.findings ?? []) out.push(finding({ ...f, refs: d.deviceId ? { devices: [d.deviceId] } : (f.refs ?? {}) }));
  }
  for (const x of intel.discrepancies ?? []) {
    if (x.kind !== 'link-speed-mismatch' || !ALARMING_DISCREPANCY.has(x.status)) continue;
    const link = (intel.links ?? []).find((l) => l.discrepancies.includes(x.fingerprint));
    const end = (e, side) => (e ? `${e.name ?? e.ip}${e.port ? `, ${e.port}` : ''}` : side.detail);
    const a = end(link?.a, x.a);
    const b = end(link?.b, x.b);
    const ids = [link?.a.deviceId, link?.b.deviceId].filter(Boolean);
    out.push(
      finding({
        rule: 'link-speed-mismatch',
        fingerprint: x.fingerprint,
        title: `Velocidades distintas en las dos puntas: ${a} (${x.a.value}) y ${b} (${x.b.value})`,
        description: 'Las dos puntas de un mismo enlace informan velocidades distintas. Suele ser un error de negociación, un cable que no soporta la velocidad mayor o un convertidor en el medio; también puede ser un enlace mal asociado.',
        evidence: [
          `${a}: ${x.a.value}, en la lectura SNMP de ${x.a.source.replace(/^snmp:/, '')}.`,
          `${b}: ${x.b.value}, en la lectura SNMP de ${x.b.source.replace(/^snmp:/, '')}.`,
          ...(link ? [`El enlace es ${link.evidenceClass === 'corroborated' ? 'corroborado (dos fuentes independientes)' : link.evidenceClass === 'confirmed' ? 'confirmado por una fuente directa' : 'de evidencia desconocida'}.`] : []),
          `Lecturas del ${dateOf(x.observedAt)} o posteriores.`,
          ...(x.status === 'reviewed' ? [`Discrepancia marcada como revisada${x.note ? `: ${x.note}` : ''}.`] : []),
        ],
        severity: 'medium',
        certainty: link?.evidenceClass === 'corroborated' ? 'confirmed' : 'probable',
        impact: 'El enlace trabaja a la velocidad menor, o con errores y cortes si la negociación falló en una punta.',
        recommendation: 'Revisar la configuración de velocidad y dúplex de las dos puntas (las dos en automático o las dos fijas igual) y el cableado. Si la diferencia es intencional, marcar la discrepancia como esperada en la lista de discrepancias.',
        limitations: 'Cada velocidad es la que informa su equipo (ifHighSpeed o ifSpeed), en lecturas que pueden ser de fechas distintas. Si el enlace se asoció mal, la diferencia no es real.',
        refs: ids.length ? { devices: ids } : {},
      }),
    );
  }
  return out;
}

/* ---------- Firewall (fase 15, bloque 15.10.1, §6.5) ---------- */

const TRUST_TEXT = { untrusted: 'no confiable', restricted: 'restringido', internal: 'interno', critical: 'crítico', management: 'de gestión' };
const segText = (s) => `${s.name ? `${s.name} (${s.cidr})` : s.cidr}${s.trust ? `, ${TRUST_TEXT[s.trust] ?? s.trust}` : ''}`;
const sideText = (names, side) => (side.any ? 'cualquier zona' : names.length ? names.join(', ') : 'sin zona');
const valuesText = (list) => (list.length ? list.join(', ') : '—');
const policyName = (p) => `${p.name ? `«${p.name}»` : 'sin nombre'}${p.id !== null ? ` (id ${p.id})` : ''}`;

/** Evidencias comunes de una política: cómo se leyó y qué tiene. */
function policyEvidence(fw, p) {
  return [
    `Política ${p.order ?? '¿?'} de ${fw.name ?? fw.ip}${fw.vdom ? ` (VDOM ${fw.vdom})` : ''}, leída por API el ${dateOf(fw.observedAt)}${fw.analysis.sources.length ? ` (${fw.analysis.sources.join(', ')})` : ''}.`,
    `De ${sideText(p.fromZones, p.from)} a ${sideText(p.toZones, p.to)}${p.global ? ' (política global)' : ''}; acción ${p.vendorAction ?? p.action ?? '¿?'}.`,
    `Origen: ${valuesText(p.sources)}. Destino: ${valuesText(p.destinations)}. Servicios: ${valuesText(p.services)}.`,
  ];
}

/** Lo que queda sin evaluar de una política, como limitación. */
function unevaluatedText(p) {
  const list = p.unevaluated.filter((k) => k !== 'zones').map((k) => UNEVALUATED[k]);
  return list.length ? ` No se evaluaron (revisar a mano): ${list.join(', ')}.` : '';
}

/**
 * Hallazgos de las políticas leídas (§6.5). Solo políticas habilitadas que aceptan y no están
 * cubiertas por una denegación anterior.
 * - fw-guest-to-internal: de una zona de un segmento no confiable a una de un segmento interno,
 *   crítico o de gestión. Confirmada con origen y destino «cualquiera» literales; probable con objetos.
 * - fw-any-any: origen, destino y servicios «cualquiera» literales, hacia cualquier zona o hacia una
 *   de un segmento interno, crítico, de gestión o restringido. La salida a Internet no se marca.
 * - fw-no-log: la respuesta dice que no registra (log: false); null no se afirma.
 */
export function firewallFindings(firewalls) {
  const out = [];
  for (const fw of firewalls ?? []) {
    const refs = fw.deviceId ? { devices: [fw.deviceId] } : {};
    for (const p of fw.analysis.policies) {
      if (!isActivePermit(p)) continue;
      const fp = `${fw.ip}:${p.key}`;
      const guests = guestSegments(p.from);
      const internal = internalSegments(p.to);
      const guestToInternal = guests.length > 0 && internal.length > 0;
      if (guestToInternal) {
        const literal = p.any.sources && p.any.destinations && !p.from.any && !p.to.any;
        out.push(
          finding({
            rule: 'fw-guest-to-internal',
            fingerprint: `fw-guest-to-internal:${fp}`,
            title: `La política ${policyName(p)} de ${fw.name ?? fw.ip} permite de invitados a redes internas`,
            description: `Una política habilitada acepta tráfico desde ${guests.map(segText).join(', ')} hacia ${internal.map(segText).join(', ')}.${p.any.services ? ' Con cualquier servicio.' : ` Con los servicios ${valuesText(p.services)}.`}`,
            evidence: [
              ...policyEvidence(fw, p),
              `Las zonas se relacionaron con los segmentos por las direcciones de sus interfaces (${[...guests, ...internal].map((s) => s.cidr).join(', ')}).`,
              ...(p.from.any || p.to.any ? ['La política vale para cualquier zona: incluye las de los dos segmentos.'] : []),
            ],
            severity: 'high',
            certainty: literal ? 'confirmed' : 'probable',
            impact: 'Un equipo de la red de invitados puede llegar a equipos internos: es justo lo que la separación de invitados busca impedir.',
            recommendation: 'Quitar la política, o limitarla a los destinos y servicios que los invitados necesitan de verdad (normalmente ninguno interno), y repetir la verificación de aislamiento desde la red de invitados.',
            limitations: `El uso de cada segmento es el que indicó el usuario. Lo leído es la configuración: si el tráfico pasa de verdad lo dice la verificación de aislamiento.${literal ? '' : ' Con objetos de dirección o con «cualquier zona» no se sabe a qué direcciones alcanza.'}${unevaluatedText(p)}`,
            refs,
          }),
        );
      }
      const anyToSensitive = p.to.any || p.to.segments.some((s) => ['internal', 'critical', 'management', 'restricted'].includes(s.trust));
      if (!guestToInternal && p.any.sources && p.any.destinations && p.any.services && anyToSensitive) {
        out.push(
          finding({
            rule: 'fw-any-any',
            fingerprint: `fw-any-any:${fp}`,
            title: `La política ${policyName(p)} de ${fw.name ?? fw.ip} permite todo`,
            description: `Una política habilitada acepta cualquier origen, cualquier destino y cualquier servicio de ${sideText(p.fromZones, p.from)} a ${sideText(p.toZones, p.to)}${p.to.segments.length && !p.to.any ? ` (${p.to.segments.map(segText).join(', ')})` : ''}.`,
            evidence: policyEvidence(fw, p),
            severity: 'medium',
            certainty: 'confirmed',
            impact: 'Una política que permite todo hacia una red interna anula la separación entre segmentos: cualquier equipo del origen llega a cualquier servicio del destino.',
            recommendation: 'Reemplazarla por políticas con los destinos y servicios que se necesitan, cada una con su justificación (la matriz del Planificador sirve de guía).',
            limitations: `Se afirma por los valores literales «cualquiera» de la política. Una política así hacia Internet (salida) no se marca.${unevaluatedText(p)}`,
            refs,
          }),
        );
      }
      if (p.log === false) {
        out.push(
          finding({
            rule: 'fw-no-log',
            fingerprint: `fw-no-log:${fp}`,
            title: `La política ${policyName(p)} de ${fw.name ?? fw.ip} permite sin registrar`,
            description: 'Una política habilitada acepta tráfico y la respuesta del equipo dice que no lo registra.',
            evidence: policyEvidence(fw, p),
            severity: 'low',
            certainty: 'confirmed',
            impact: 'Sin registro no queda rastro de lo que pasó por esa política: no se puede investigar un incidente.',
            recommendation: 'Activar el registro del tráfico permitido en la política, al menos en las que llegan a redes internas, críticas o de gestión.',
            limitations: 'Solo se informa cuando la respuesta dice que no registra; si no lo dice, no se afirma nada.',
            refs,
          }),
        );
      }
    }
  }
  return out;
}

/* ---------- Wi-Fi (fase 14, §3.4) ---------- */

/**
 * ¿Hay una verificación de aislamiento confirmada desde un origen no confiable, sin ningún destino
 * alcanzado desde un origen no confiable? Es lo que permite bajar la severidad de un SSID de
 * invitados abierto. No se sabe si la verificación se hizo conectado a ese SSID: se dice.
 */
function guestIsolationVerified(isolation) {
  const verified = isolation.some((f) => f.rule === 'isolation-verified' && f.certainty === 'confirmed' && f.fingerprint.startsWith('isolation-verified:untrusted:'));
  const breached = isolation.some((f) => f.fingerprint.startsWith('isolation-breach:untrusted:'));
  return verified && !breached;
}

const WIFI_PROTOCOL = { open: 'abierta, sin cifrado', owe: 'OWE (cifrada sin contraseña)', wep: 'WEP', wpa: 'WPA', wpa2: 'WPA2', wpa3: 'WPA3', 'wpa2/wpa3': 'WPA2/WPA3 (transición)' };
const WIFI_SOURCE = { wlanapi: 'API de Wi-Fi de Windows', netsh: 'netsh', nmcli: 'nmcli' };

/** Texto de la seguridad de un BSS. */
const wifiSecurityText = (sec) => {
  if (!sec?.protocol) return 'seguridad no reconocida';
  const auth = sec.auth === 'enterprise' ? ' Enterprise' : sec.auth === 'personal' ? ' Personal' : '';
  const ciphers = sec.ciphers?.length && sec.protocol !== 'wep' ? `, cifrado ${sec.ciphers.join(', ')}` : '';
  return `${WIFI_PROTOCOL[sec.protocol] ?? sec.protocol}${auth}${ciphers}`;
};

/** Evidencias: cada BSSID, dónde y cuándo se vio, y con qué seguridad (máximo 10). */
function wifiEvidence(list) {
  const lines = list.slice(0, 10).map((b) => `BSSID ${b.bssid ?? 'sin BSSID'}${b.scan.location ? ` en «${b.scan.location}»` : ''} (${b.band ?? '¿?'} GHz, canal ${b.channel ?? '¿?'}): ${wifiSecurityText(b.security)}. Escaneo del ${dateOf(b.scan.startedAt)} (${WIFI_SOURCE[b.scan.source] ?? b.scan.source}).`);
  return list.length > 10 ? [...lines, `… y ${list.length - 10} más.`] : lines;
}

/**
 * Reglas Wi-Fi, sobre los SSID propios de la red y el último escaneo completo de cada punto de
 * medición. Las redes vecinas no generan hallazgos.
 * @param {{ ssids: Array<{ ssid, guest }>, scans: Array<{ id, location, startedAt, source, bss: object[] }>,
 *           approvals: Array<{ bssid }>, history: Array<{ bssid, ssid, firstSeenAt }> }} wifi
 * @param {{ guestIsolated: boolean }} ctx
 */
export function wifiFindings({ ssids = [], scans = [], approvals = [], history = [] }, { guestIsolated = false } = {}) {
  const out = [];
  if (!ssids.length || !scans.length) return out;
  const approved = new Set(approvals.map((a) => a.bssid));
  const firstSeen = new Map();
  for (const h of history) if (!firstSeen.has(h.bssid) || h.firstSeenAt < firstSeen.get(h.bssid)) firstSeen.set(h.bssid, h.firstSeenAt);
  const firstScanAt = history.reduce((m, h) => (m === null || h.firstSeenAt < m ? h.firstSeenAt : m), null);
  const scope = 'Se basa en el último escaneo de cada punto de medición, hecho desde este equipo.';

  for (const own of ssids) {
    // Un BSSID por registro (si se vio desde varios puntos, el escaneo más reciente).
    const byBssid = new Map();
    for (const scan of scans) {
      for (const b of scan.bss) {
        if (b.hidden || b.ssid !== own.ssid) continue;
        const k = b.bssid ?? `${scan.id}|${b.channel}`;
        const prev = byBssid.get(k);
        if (!prev || prev.scan.startedAt < scan.startedAt) byBssid.set(k, { ...b, scan });
      }
    }
    const seen = [...byBssid.values()];
    if (!seen.length) continue;
    const name = `«${own.ssid}»`;
    const p = (b) => b.security?.protocol ?? null;
    const tkip = (b) => (b.security?.ciphers ?? []).includes('TKIP');

    const open = seen.filter((b) => p(b) === 'open');
    if (open.length) {
      const lowered = own.guest && guestIsolated;
      out.push(
        finding({
          rule: 'wifi-open',
          fingerprint: `wifi-open:${own.ssid}`,
          title: `La red Wi-Fi ${name} no tiene cifrado`,
          description: `${open.length} punto(s) de acceso emiten ${name} abierta: el tráfico entre los equipos y el punto de acceso viaja sin cifrar y cualquiera en el alcance puede conectarse.`,
          evidence: [...wifiEvidence(open), ...(own.guest ? [`El SSID está marcado como de invitados.${lowered ? ' Hay una verificación de aislamiento confirmada desde un origen no confiable, sin destinos alcanzados.' : ' No hay una verificación de aislamiento confirmada desde un origen no confiable.'}`] : [])],
          severity: lowered ? 'medium' : 'high',
          certainty: 'confirmed',
          impact: lowered ? 'Los invitados conectados pueden ver el tráfico sin cifrar de los demás, aunque el segmento esté aislado del resto de la red.' : 'Cualquiera en el alcance de la señal entra a la red y puede ver el tráfico sin cifrar.',
          recommendation: own.guest ? 'Usar WPA3 o WPA2 con una contraseña de invitados, u OWE (Enhanced Open) si los equipos lo admiten; mantener el segmento de invitados aislado.' : 'Configurar WPA3-Personal (o WPA2/WPA3 de transición si hay equipos antiguos) con una contraseña larga, o WPA2/WPA3-Enterprise.',
          limitations: `${scope}${lowered ? ' No se sabe si la verificación de aislamiento se hizo conectado a este SSID.' : ''} Un portal cautivo no cifra el tráfico inalámbrico.`,
          refs: {},
        }),
      );
    }

    const wep = seen.filter((b) => p(b) === 'wep');
    if (wep.length) {
      out.push(
        finding({
          rule: 'wifi-wep',
          fingerprint: `wifi-wep:${own.ssid}`,
          title: `La red Wi-Fi ${name} usa WEP`,
          description: `${wep.length} punto(s) de acceso emiten ${name} con WEP, un cifrado que se rompe en minutos con herramientas públicas.`,
          evidence: wifiEvidence(wep),
          severity: 'critical',
          certainty: 'confirmed',
          impact: 'Cualquiera en el alcance obtiene la clave, entra a la red y descifra el tráfico.',
          recommendation: 'Pasar a WPA3-Personal o WPA2/WPA3 con una contraseña nueva. Los equipos que solo admiten WEP deben reemplazarse o llevarse a una red aislada.',
          limitations: `${scope} Se reconoce por el bit de privacidad sin RSN ni WPA (o por el texto del sistema).`,
          refs: {},
        }),
      );
    }

    const legacy = seen.filter((b) => p(b) === 'wpa' || (p(b) !== 'wep' && tkip(b)));
    if (legacy.length) {
      out.push(
        finding({
          rule: 'wifi-legacy-wpa',
          fingerprint: `wifi-legacy-wpa:${own.ssid}`,
          title: `La red Wi-Fi ${name} admite WPA o TKIP`,
          description: `${legacy.length} punto(s) de acceso emiten ${name} con WPA (la primera versión) o con el cifrado TKIP, ambos obsoletos.`,
          evidence: wifiEvidence(legacy),
          severity: 'high',
          certainty: 'confirmed',
          impact: 'TKIP tiene ataques conocidos; además, admitirlo obliga a los equipos a velocidades de 802.11g.',
          recommendation: 'Configurar WPA2 con AES (CCMP) solamente, o WPA3. Reemplazar los equipos que solo admiten WPA o TKIP.',
          limitations: `${scope} nmcli no informa el cifrado: en Linux, TKIP no se detecta.`,
          refs: {},
        }),
      );
    }

    const noWpa3 = seen.filter((b) => p(b) === 'wpa2' && b.security?.auth === 'personal' && !tkip(b));
    if (noWpa3.length) {
      out.push(
        finding({
          rule: 'wifi-no-wpa3',
          fingerprint: `wifi-no-wpa3:${own.ssid}`,
          title: `La red Wi-Fi ${name} usa WPA2-Personal sin WPA3`,
          description: `${noWpa3.length} punto(s) de acceso emiten ${name} solo con WPA2-Personal.`,
          evidence: wifiEvidence(noWpa3),
          severity: 'low',
          certainty: 'confirmed',
          impact: 'Con WPA2-Personal, quien capture la conexión de un equipo puede probar contraseñas sin límite fuera de línea; WPA3 (SAE) lo impide.',
          recommendation: 'Activar WPA2/WPA3 de transición si los puntos de acceso lo admiten, y usar una contraseña larga mientras tanto.',
          limitations: `${scope} Es informativo: WPA2 con AES y una contraseña larga sigue siendo razonable.`,
          refs: {},
        }),
      );
    }

    // BSSID que no estaba en los escaneos anteriores de la red y que el usuario no aprobó. El
    // primer escaneo de la red hace de línea base: lo que se vio ahí no se marca.
    for (const b of seen) {
      if (!b.bssid || approved.has(b.bssid)) continue;
      const first = firstSeen.get(b.bssid);
      if (!first || firstScanAt === null || first <= firstScanAt) continue;
      out.push(
        finding({
          rule: 'wifi-unknown-bssid-own-ssid',
          fingerprint: `wifi-unknown-bssid-own-ssid:${b.bssid}`,
          title: `Punto de acceso nuevo con el SSID ${name} (${b.bssid})`,
          description: `El BSSID ${b.bssid} emite ${name}, pero no estaba en los escaneos anteriores de la red (el primero es del ${dateOf(firstScanAt)}).`,
          evidence: [...wifiEvidence([b]), `Visto por primera vez en el escaneo del ${dateOf(first)}.`],
          severity: 'medium',
          certainty: 'possible',
          impact: 'Un punto de acceso falso con el mismo nombre puede atraer a los equipos de la red y capturar su tráfico o sus credenciales.',
          recommendation: 'Confirmar si se instaló un punto de acceso nuevo. Si es legítimo, aprobarlo en la vista Wi-Fi; si no, ubicarlo (por la señal en cada punto) y retirarlo.',
          limitations: 'Puede ser un punto de acceso nuevo legítimo, otra radio del mismo equipo o uno que antes no llegaba a los puntos medidos (por ejemplo, desde un punto de medición nuevo).',
          refs: {},
        }),
      );
    }
  }
  return out;
}

/* ---------- Propuesta ---------- */

const ADMIN_SERVICES = new Set(['any', 'ssh', 'https', 'http', 'rdp', 'snmp', 'smb', 'ldap']);
const INSECURE_ADMIN = new Set(['http', 'snmp']);
const svcNames = (list) => list.map((k) => SERVICES[k]?.label ?? k).join(', ');

/**
 * Hallazgos de una versión de propuesta.
 * @param {object} doc  documento de la propuesta (PROPOSAL_DOCUMENT)
 * @param {{ devices?: object[], profiles?: object[], validation: object }} ctx  validation: validateProposal(doc)
 */
export function analyzeProposalSecurity(doc, { devices = [], profiles = [], validation }) {
  const out = [];
  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const segByKey = new Map(doc.segments.map((s) => [s.key, s]));
  const trustOf = (s) => profileByKey.get(s?.profileKey)?.defaults.trust ?? null;
  const name = (s) => `«${s.name || s.key}»`;
  const endName = (k) => (k === 'internet' ? 'Internet' : k === 'gateway' ? 'el gateway del segmento' : name(segByKey.get(k) ?? { key: k }));
  const isCrit = (d) => criticalityOf(d)?.value === 'critical';
  const ruleEv = (r) => `Regla ${endName(r.from)} → ${endName(r.to)}: ${svcNames(r.services)}. Justificación: «${r.justification || 'sin justificación'}».`;
  const designed = 'Es lo que dice la propuesta: si se cumple en la red se sabrá al implementarla (y se confirma con la verificación de aislamiento).';

  for (const r of doc.rules) {
    const from = segByKey.get(r.from);
    const to = segByKey.get(r.to);
    const fromTrust = r.from === 'internet' ? 'internet' : trustOf(from);
    const toTrust = trustOf(to);
    const adminSvcs = r.services.filter((s) => ADMIN_SERVICES.has(s));
    const untrustedish = fromTrust === 'internet' || fromTrust === 'untrusted' || fromTrust === 'restricted';

    // Administración desde redes no confiables: hacia un segmento de gestión o hacia el gateway con servicios de administración.
    if (untrustedish && ((to && toTrust === 'management') || (r.to === 'gateway' && adminSvcs.length))) {
      out.push(
        finding({
          rule: 'management-from-untrusted',
          fingerprint: `management-from-untrusted:${r.key}`,
          title: `${endName(r.to)} accesible desde ${endName(r.from)}`,
          description: `Una red ${fromTrust === 'internet' ? 'externa' : fromTrust === 'untrusted' ? 'no confiable' : 'de confianza restringida'} puede llegar a la administración${r.to === 'gateway' ? ' del router' : ''}${adminSvcs.length ? ` con ${svcNames(adminSvcs)}` : ''}.`,
          evidence: [ruleEv(r)],
          severity: fromTrust === 'internet' ? 'critical' : fromTrust === 'untrusted' ? 'high' : 'medium',
          certainty: 'confirmed',
          impact: 'Quien controle un equipo de esa red puede intentar acceder a la gestión de la infraestructura.',
          recommendation: 'Permitir la administración solo desde el segmento de administración. Si hace falta acceso remoto, usar una VPN que termine en ese segmento.',
          limitations: designed,
          refs: { rules: [r.key] },
        }),
      );
      continue;
    }
    // Invitados hacia redes internas.
    if (fromTrust === 'untrusted' && to) {
      out.push(
        finding({
          rule: 'guest-internal-access',
          fingerprint: `guest-internal-access:${r.key}`,
          title: `${endName(r.from)} con acceso a ${endName(r.to)}`,
          description: `Un segmento no confiable tiene permitido ${svcNames(r.services)} hacia un segmento interno.`,
          evidence: [ruleEv(r)],
          severity: 'high',
          certainty: 'confirmed',
          impact: 'Los invitados (o cualquier equipo no administrado) llegan a equipos internos.',
          recommendation: 'Quitar la regla. Si un servicio interno debe ser accesible para invitados (por ejemplo, una impresora), publicarlo de forma controlada y documentarlo.',
          limitations: designed,
          refs: { rules: [r.key] },
        }),
      );
      continue;
    }
    // Desde Internet hacia adentro.
    if (r.from === 'internet' && (to || r.to === 'gateway')) {
      const dmz = toTrust === 'restricted' && !r.services.includes('any');
      out.push(
        finding({
          rule: 'permissive-rule',
          fingerprint: `permissive-rule:inbound:${r.key}`,
          title: `Acceso desde Internet a ${endName(r.to)}`,
          description: `La regla publica ${svcNames(r.services)} hacia Internet.`,
          evidence: [ruleEv(r)],
          severity: dmz ? 'medium' : 'high',
          certainty: 'confirmed',
          impact: 'Todo lo publicado recibe intentos de acceso desde Internet de forma permanente.',
          recommendation: dmz ? 'Mantener solo los servicios publicados imprescindibles, actualizados y con registro de accesos.' : 'Publicar servicios solo desde una DMZ, nunca hacia segmentos internos.',
          limitations: designed,
          refs: { rules: [r.key] },
        }),
      );
      continue;
    }
    // "Todo el tráfico" entre segmentos.
    if (r.services.includes('any') && (to || r.to === 'gateway')) {
      out.push(
        finding({
          rule: 'permissive-rule',
          fingerprint: `permissive-rule:any:${r.key}`,
          title: `Todo el tráfico permitido de ${endName(r.from)} a ${endName(r.to)}`,
          description: 'La regla no limita los servicios: entre estos dos puntos la separación no existe en la práctica.',
          evidence: [ruleEv(r)],
          severity: toTrust === 'management' || toTrust === 'critical' ? 'high' : 'medium',
          certainty: 'confirmed',
          impact: 'Cualquier servicio del destino, incluidos los de administración, queda accesible desde el origen.',
          recommendation: 'Reemplazar «Todo el tráfico» por los servicios que realmente se usan.',
          limitations: designed,
          refs: { rules: [r.key] },
        }),
      );
    }
    // Administración sin cifrar.
    const insecure = r.services.filter((s) => INSECURE_ADMIN.has(s));
    if (insecure.length && (r.to === 'gateway' || toTrust === 'management')) {
      out.push(
        finding({
          rule: 'insecure-admin',
          fingerprint: `insecure-admin:${r.key}`,
          title: `${svcNames(insecure)} hacia ${endName(r.to)}`,
          description: 'Protocolos sin cifrar hacia la administración: las credenciales y los datos de gestión viajan en claro.',
          evidence: [ruleEv(r)],
          severity: 'low',
          certainty: 'confirmed',
          impact: 'Quien capture el tráfico obtiene las credenciales de gestión.',
          recommendation: 'Usar HTTPS y SSH; para el monitoreo, SNMPv3 con autenticación y cifrado.',
          limitations: `${designed} SNMP puede ser la versión 3 (cifrada): la propuesta no distingue la versión.`,
          refs: { rules: [r.key] },
        }),
      );
    }
  }

  // Reglas repetidas o superpuestas (en una matriz de solo permisos no hay contradicciones directas).
  const groups = new Map();
  for (const r of doc.rules) groups.set(`${r.from}>${r.to}`, [...(groups.get(`${r.from}>${r.to}`) ?? []), r]);
  for (const [k, list] of groups) {
    const all = list.flatMap((r) => r.services);
    const repeated = all.length !== new Set(all).size;
    const anyPlus = all.includes('any') && new Set(all).size > 1;
    if (list.length < 2 && !anyPlus) continue;
    if (!repeated && !anyPlus) continue;
    out.push(
      finding({
        rule: 'rule-conflict',
        fingerprint: `rule-conflict:${k}`,
        title: `Reglas superpuestas de ${endName(list[0].from)} a ${endName(list[0].to)}`,
        description: anyPlus ? '«Todo el tráfico» ya incluye los demás servicios: la lista no refleja lo que realmente se permite.' : 'Varias reglas permiten los mismos servicios: al quitar una, el permiso sigue vigente por la otra.',
        evidence: list.map(ruleEv),
        severity: 'low',
        certainty: 'confirmed',
        impact: 'Las reglas superpuestas hacen difícil saber qué está permitido y por qué.',
        recommendation: 'Unificarlas en una sola regla con su justificación.',
        limitations: 'La matriz solo tiene permisos (todo lo demás se deniega), así que no puede haber dos reglas que se contradigan; sí repetidas.',
        refs: { rules: list.map((r) => r.key) },
      }),
    );
  }

  // Segmentos.
  const assigned = new Set();
  for (const s of doc.segments) {
    const trust = trustOf(s);
    for (const id of s.deviceIds) assigned.add(id);
    if (trust === 'untrusted' && !s.clientIsolation) {
      out.push(
        finding({
          rule: 'no-client-isolation',
          fingerprint: `no-client-isolation:${s.key}`,
          title: `${name(s)} sin aislamiento entre clientes`,
          description: 'En un segmento no confiable, los equipos pueden comunicarse entre sí.',
          evidence: [`Perfil: ${profileByKey.get(s.profileKey)?.name ?? s.profileKey}. Aislamiento entre clientes: no.`],
          severity: 'medium',
          certainty: 'confirmed',
          impact: 'Un invitado puede atacar o espiar a otro invitado.',
          recommendation: 'Activar el aislamiento entre clientes en los puntos de acceso (y en el switch, si tiene puertos cableados).',
          limitations: designed,
          refs: { segments: [s.key] },
        }),
      );
    }
    if ((trust === 'management' || trust === 'critical') && !s.logAccess) {
      out.push(
        finding({
          rule: 'no-access-log',
          fingerprint: `no-access-log:${s.key}`,
          title: `${name(s)} sin registro de accesos`,
          description: 'Un segmento de gestión o crítico sin registro de accesos no deja rastro de quién entró.',
          evidence: [`Perfil: ${profileByKey.get(s.profileKey)?.name ?? s.profileKey}. Registro de accesos: no.`],
          severity: 'low',
          certainty: 'confirmed',
          impact: 'Ante un incidente no se puede reconstruir qué pasó.',
          recommendation: 'Registrar los accesos en el firewall entre segmentos y en los equipos críticos.',
          limitations: designed,
          refs: { segments: [s.key] },
        }),
      );
    }
    const crit = s.deviceIds.map((id) => devices.find((d) => d.id === id)).filter((d) => d && isCrit(d));
    if (crit.length && trust && !['critical', 'management'].includes(trust)) {
      out.push(
        finding({
          rule: 'critical-in-user-segment',
          fingerprint: `critical-in-user-segment:${s.key}`,
          title: `Equipos críticos en ${name(s)}`,
          description: `${crit.length} equipo(s) crítico(s) asignados a un segmento de confianza «${trust}».`,
          evidence: crit.map((d) => `${deviceLabel(d)}: ${criticalityOf(d).origin === 'user' ? 'crítico según el usuario' : 'servidor, posiblemente crítico'}.`),
          severity: trust === 'untrusted' ? 'high' : 'medium',
          certainty: crit.some((d) => criticalityOf(d).origin === 'user') ? 'confirmed' : 'possible',
          impact: 'Los equipos críticos comparten la red con equipos menos controlados.',
          recommendation: 'Asignarlos a un segmento de servidores críticos o de gestión.',
          limitations: designed,
          refs: { segments: [s.key], devices: crit.map((d) => d.id) },
        }),
      );
    }
  }
  const unassignedCrit = devices.filter((d) => isCrit(d) && !assigned.has(d.id) && !isSelfDevice(d));
  if (unassignedCrit.length) {
    out.push(
      finding({
        rule: 'critical-no-segment',
        fingerprint: 'critical-no-segment:proposal',
        title: `${unassignedCrit.length} equipo(s) crítico(s) sin asignar en la propuesta`,
        description: 'La propuesta no dice en qué segmento quedan.',
        evidence: unassignedCrit.map((d) => `${deviceLabel(d)}: ${criticalityOf(d).origin === 'user' ? 'crítico según el usuario' : 'servidor, posiblemente crítico'}.`),
        severity: 'medium',
        certainty: unassignedCrit.some((d) => criticalityOf(d).origin === 'user') ? 'confirmed' : 'possible',
        impact: 'Al implementar la propuesta, estos equipos pueden quedar en un segmento cualquiera.',
        recommendation: 'Asignarlos en el Planificador.',
        limitations: 'La criticidad la indica el usuario; los servidores se toman como posiblemente críticos.',
        refs: { devices: unassignedCrit.map((d) => d.id) },
      }),
    );
  }

  // Direccionamiento conflictivo (de la validación del plan).
  const ADDRESSING = new Set(['overlap', 'vlan-duplicate', 'gateway-invalid', 'reserved-range', 'size-too-small', 'device-twice']);
  for (const e of validation.errors.filter((x) => ADDRESSING.has(x.code))) {
    out.push(finding({ rule: 'addressing-conflict', fingerprint: `addressing-conflict:${e.code}:${e.ref ?? ''}:${e.message}`, title: e.message, description: 'Error de la validación del plan.', evidence: [e.message], severity: 'high', certainty: 'confirmed', impact: 'El plan no se puede implementar así: habría equipos sin conexión o tráfico mal enrutado.', recommendation: 'Corregirlo en el Planificador.', limitations: designed, refs: { segments: e.ref ? [e.ref] : [] } }));
  }
  for (const w of validation.warnings.filter((x) => x.code === 'overlaps-current')) {
    out.push(finding({ rule: 'addressing-conflict', fingerprint: `addressing-conflict:${w.code}:${w.ref ?? ''}:${w.message}`, title: w.message, description: 'Aviso de la validación del plan.', evidence: [w.message], severity: 'medium', certainty: 'confirmed', impact: 'Durante la migración pueden convivir dos subredes que se solapan.', recommendation: 'Elegir un rango que no se solape con la red actual, o planificar el corte.', limitations: designed, refs: { segments: w.ref ? [w.ref] : [] } }));
  }

  return sortFindings(out);
}

export function summarize(findings) {
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) bySeverity[f.severity]++;
  return { total: findings.length, bySeverity };
}

/* ---------- Verificación de aislamiento ---------- */

export const ISOLATION_LIMITS = Object.freeze({ maxTargets: 32, maxPortsPerTarget: 16, maxProbes: 256, concurrency: 4, spacingMs: 50, tcpTimeoutMs: 2000, icmpTimeoutMs: 1000 });

/** Puertos que se proponen por defecto: administración y servicios internos habituales. */
export const ISOLATION_DEFAULT_PORTS = Object.freeze([22, 53, 80, 443, 445, 3389, 8080, 8443]);

/**
 * Valida los destinos de una verificación: direcciones privadas (o de enlace local), sin repetir,
 * con límites de cantidad. Devuelve { ok, errors, targets } con las IP canónicas.
 */
export function validateIsolationTargets(targets, { allowLoopback = false } = {}) {
  const errors = [];
  const seen = new Set();
  const clean = [];
  if (!targets.length) errors.push('Indique al menos un destino.');
  if (targets.length > ISOLATION_LIMITS.maxTargets) errors.push(`Como máximo ${ISOLATION_LIMITS.maxTargets} destinos.`);
  let probes = 0;
  for (const t of targets) {
    const ip = parseIp(t.ip);
    if (!ip) {
      errors.push(`«${t.ip}» no es una dirección IP.`);
      continue;
    }
    const block = parseCidr(`${t.ip}/${ip.family === 4 ? 32 : 128}`);
    const kinds = specialRangesOf(block).map((s) => s.kind);
    if (kinds.includes('link-local')) {
      errors.push(`${block.text.split('/')[0]} es de enlace local: indique una dirección privada del destino.`);
      continue;
    }
    if (!(isPrivateScope(block) || (allowLoopback && kinds.includes('loopback')))) {
      errors.push(`${block.text.split('/')[0]} no es una dirección privada: la verificación solo se hace hacia destinos internos.`);
      continue;
    }
    const canon = block.text.split('/')[0];
    if (seen.has(canon)) {
      errors.push(`${canon} está repetido.`);
      continue;
    }
    seen.add(canon);
    const ports = [...new Set(t.ports)];
    if (ports.length > ISOLATION_LIMITS.maxPortsPerTarget) errors.push(`${canon}: como máximo ${ISOLATION_LIMITS.maxPortsPerTarget} puertos.`);
    probes += ports.length + 1;
    clean.push({ ip: canon, label: t.label?.trim() || null, ports: ports.sort((a, b) => a - b) });
  }
  if (probes > ISOLATION_LIMITS.maxProbes) errors.push(`Demasiadas pruebas (${probes}); el máximo es ${ISOLATION_LIMITS.maxProbes}.`);
  return { ok: errors.length === 0, errors, targets: clean };
}

/**
 * Ejecuta la verificación: un ping y una conexión TCP (sin enviar datos) por destino y puerto,
 * con concurrencia y ritmo limitados. Al cancelar devuelve lo probado hasta ese momento.
 * @param {{ targets: { ip: string, label: string|null, ports: number[] }[], icmp: boolean }} input
 * @param {{ tcpProbe: Function, pingOnce: Function, signal?: AbortSignal, progress?: Function, limits?: object }} deps
 */
export async function runIsolation({ targets, icmp = true }, { tcpProbe, pingOnce, signal, progress = () => {}, limits = ISOLATION_LIMITS }) {
  const results = targets.map((t) => ({ ip: t.ip, label: t.label, ping: null, tcp: [] }));
  const jobs = [];
  targets.forEach((t, i) => {
    if (icmp) jobs.push({ i, kind: 'icmp' });
    for (const port of t.ports) jobs.push({ i, kind: 'tcp', port });
  });
  let done = 0;
  progress({ done, total: jobs.length });
  await mapLimit(
    jobs,
    limits.concurrency,
    async (j) => {
      const t = targets[j.i];
      if (j.kind === 'icmp') {
        const r = await pingOnce(t.ip, { signal, timeoutMs: limits.icmpTimeoutMs }).catch((err) => ({ reply: false, error: err?.message ?? 'error' }));
        results[j.i].ping = { reply: Boolean(r.reply), timeMs: r.timeMs ?? null, ...(r.error ? { error: r.error } : {}) };
      } else {
        const r = await tcpProbe({ host: t.ip, port: j.port }, { timeoutMs: limits.tcpTimeoutMs }).catch(() => ({ outcome: 'error', timeMs: null }));
        results[j.i].tcp.push({ port: j.port, outcome: r.outcome, timeMs: r.timeMs ?? null });
      }
      done++;
      progress({ done, total: jobs.length });
    },
    { signal, spacingMs: limits.spacingMs },
  );
  for (const r of results) r.tcp.sort((a, b) => a.port - b.port);
  return { results, probes: done, total: jobs.length };
}
