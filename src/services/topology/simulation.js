/**
 * Simulación de una propuesta (fase 12, bloque 8, §3.7). Funciones puras.
 *
 * Compara la red actual (segmentación del bloque 5 e inventario) con un documento de propuesta
 * (bloque 6) y devuelve:
 *   - diferencias: segmentos nuevos, que se conservan, que cambian o que dejan de usarse; equipos
 *     que cambian de segmento o de dirección; reglas;
 *   - verificaciones previas a la aceptación (VLAN, solapamientos, gateways, segmentos sin salida,
 *     reglas, críticos sin asignar, dependencias de servicios). Los errores de la validación del
 *     plan completo impiden aceptar; el resto son avisos que el usuario debe reconocer;
 *   - advertencias de impacto (DHCP, DNS y Active Directory, VoIP, cámaras y NVR, sistemas de
 *     control, administración remota, cambio de direccionamiento) y, con lecturas SNMP (bloque
 *     11.6), los puertos de switch: dónde está cada equipo que se mueve y los puertos con equipos
 *     que van a segmentos distintos (una sola VLAN sin etiquetar por puerto de acceso).
 *
 * **No escribe nunca en los datos observados**: recibe copias y no guarda nada. Lo que no se puede
 * ver desde un solo equipo (las reglas que hoy aplica la red, qué equipos usan DHCP, quién usa
 * cada servicio) se indica como tal; esas conclusiones son *posibles*, no confirmadas.
 */
import { parseCidr, parseIp, relation } from '../../core/cidr.js';
import { containerLabel, criticalityOf, deviceLabel, effectiveType, inBlock, isSelfDevice } from './segmentation.js';
import { SERVICES } from './planner.js';
import { TYPE_LABEL } from './map.js';
import { localDay } from '../../core/dates.js';

/** Servicio de la matriz que corresponde a cada puerto del relevamiento. */
export const PORT_SERVICE = Object.freeze({ 22: 'ssh', 53: 'dns', 80: 'http', 443: 'https', 445: 'smb', 3389: 'rdp', 631: 'printing', 9100: 'printing', 554: 'rtsp', 5060: 'sip', 8080: 'http', 8443: 'https' });

/** Servicios que otros equipos usan de un proveedor (para las dependencias). La administración remota va aparte. */
const DEPENDENCY_SERVICES = new Set(['dns', 'smb', 'printing', 'rtsp', 'sip']);
const WEB_SERVICES = new Set(['http', 'https']);
const ADMIN_SERVICES = new Set(['ssh', 'https', 'http', 'rdp']);

/** Tipos de equipo que suelen tener la dirección configurada a mano (no por DHCP). */
const STATIC_LIKELY = new Set(['router', 'switch', 'firewall', 'access-point', 'server', 'printer', 'ip-camera']);
const INFRA = new Set(['router', 'switch', 'firewall', 'access-point']);

export const SIMULATION_AREAS = Object.freeze({
  vlan: 'Conflictos de VLAN',
  overlap: 'Solapamientos',
  gateway: 'Gateways',
  'no-exit': 'Segmentos sin salida',
  rules: 'Reglas',
  'critical-unassigned': 'Equipos críticos sin asignar',
  dependencies: 'Dependencias de servicios',
  addressing: 'Direccionamiento',
  other: 'Otros errores del plan',
  dhcp: 'DHCP',
  'dns-ad': 'DNS y Active Directory',
  voip: 'VoIP',
  cctv: 'Cámaras y NVR',
  control: 'Sistemas de control',
  'remote-admin': 'Administración remota',
  'switch-ports': 'Puertos de switch',
});

/**
 * Mejor ubicación conocida de un equipo (SNMP): la probable antes que la inferida. Una ubicación
 * histórica (lectura más vieja que el umbral, N-D7) no se usa para el plan.
 */
export function bestLocation(d) {
  const list = (d?.snmp?.locations ?? []).filter((x) => !x.historical);
  const l = list.find((x) => x.certainty === 'probable') ?? list[0];
  return l ? { switchIp: l.switchIp, switchName: l.switchName ?? null, port: l.port, vlan: l.vlan ?? null, certainty: l.certainty, alone: l.alone, observedAt: l.observedAt ?? null } : null;
}

/** Área de la verificación previa según el código de la validación del plan. */
const VALIDATION_AREA = {
  'vlan-duplicate': 'vlan', 'vlan-1': 'vlan', 'vlan-reserved': 'vlan', 'vlan-missing': 'vlan',
  overlap: 'overlap', 'overlaps-current': 'overlap',
  'gateway-missing': 'gateway', 'gateway-invalid': 'gateway',
  'rule-duplicate-key': 'rules', 'rule-endpoint': 'rules', 'rule-from-gateway': 'rules', 'rule-same': 'rules', 'rule-justification': 'rules', 'rule-repeated': 'rules', 'rule-any-plus': 'rules', 'rule-inbound': 'rules',
  'critical-unassigned': 'critical-unassigned',
  'ipv4-missing': 'addressing', 'ipv4-invalid': 'addressing', 'ipv4-host-bits': 'addressing', 'ipv4-prefix': 'addressing', 'ipv6-invalid': 'addressing', 'ipv6-host-bits': 'addressing', 'ipv6-prefix': 'addressing', 'reserved-range': 'addressing', 'special-range': 'addressing', 'public-range': 'addressing', 'size-too-small': 'addressing', 'size-tight': 'addressing', 'device-twice': 'addressing', 'device-unknown': 'addressing',
};

const serviceNames = (list) => list.map((s) => SERVICES[s]?.label ?? s).join(', ');

/**
 * @param {object} doc  documento validado con PROPOSAL_DOCUMENT
 * @param {object} ctx
 * @param {object[]} ctx.devices       inventario (repo.listDevices)
 * @param {object} ctx.segmentation    analyzeSegmentation(...) de la red actual
 * @param {object[]} ctx.profiles      perfiles
 * @param {object} ctx.validation      validateProposal(doc, ...) con el inventario de hoy
 * @param {{ id: number, startedAt: string }|null} [ctx.basedOnRun]  último relevamiento
 */
export function simulateProposal(doc, { devices = [], segmentation, profiles = [], validation, basedOnRun = null }) {
  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const trustOf = (s) => profileByKey.get(s?.profileKey)?.defaults.trust ?? null;
  const segByKey = new Map(doc.segments.map((s) => [s.key, s]));
  const name = (s) => `«${s.name || s.key}»`;
  const blockOf = (s) => {
    const c = s?.ipv4 ? parseCidr(s.ipv4) : null;
    return c && c.family === 4 && !c.hostBitsSet ? c : null;
  };

  // Red actual: contenedores (segmentos y grupos) y a cuál pertenece cada equipo.
  const containers = new Map();
  for (const s of segmentation.segments) containers.set(s.id, { ...s, kind: 'segment', label: containerLabel({ ...s, kind: 'segment' }) });
  for (const g of segmentation.groups) containers.set(g.id, { ...g, label: g.label ?? containerLabel(g) });
  const currentOf = (id) => containers.get(segmentation.assignment[id]) ?? null;
  const currentV4 = segmentation.segments.filter((s) => s.family === 4).map((s) => ({ s, c: parseCidr(s.cidr) })).filter((x) => x.c);

  // Propuesta: a qué segmento va cada equipo.
  const proposedOf = new Map();
  for (const s of doc.segments) for (const id of s.deviceIds) if (!proposedOf.has(id)) proposedOf.set(id, s);

  /* ---------- Diferencias ---------- */

  const segments = doc.segments.map((s) => {
    const c = blockOf(s);
    const matches = c ? currentV4.map(({ s: cur, c: cc }) => ({ cur, rel: relation(c, cc) })).filter((m) => m.rel !== 'disjoint') : [];
    const equal = matches.find((m) => m.rel === 'equal');
    const status = !c ? 'no-address' : equal ? 'kept' : matches.length ? 'changed' : 'new';
    const from = new Map();
    for (const id of s.deviceIds) {
      const cur = currentOf(id);
      const key = cur?.label ?? 'Fuera del inventario';
      from.set(key, (from.get(key) ?? 0) + 1);
    }
    const changes = [];
    if (equal) {
      const cur = equal.cur;
      const curGw = cur.gateways[0] ?? cur.userGateway ?? null;
      if (s.gateway && curGw && s.gateway !== curGw) changes.push(`Gateway: hoy ${curGw}${cur.gateways.length ? ' (observado)' : ' (indicado por el usuario)'}, propuesto ${s.gateway}.`);
      if (s.vlanId && cur.vlan?.id && s.vlanId !== cur.vlan.id) changes.push(`VLAN: hoy ${cur.vlan.id} (configurada por el usuario), propuesta ${s.vlanId}.`);
      if (s.vlanId && !cur.vlan) changes.push(`VLAN ${s.vlanId}: hoy no hay VLAN indicada para esta subred.`);
    }
    return {
      key: s.key,
      name: s.name || s.key,
      profile: profileByKey.get(s.profileKey)?.name ?? null,
      trust: trustOf(s),
      ipv4: s.ipv4,
      gateway: s.gateway,
      vlanId: s.vlanId,
      status,
      current: matches.map((m) => ({ cidr: m.cur.cidr, name: m.cur.name, relation: m.rel })),
      devices: s.deviceIds.length,
      devicesFrom: [...from].map(([label, count]) => ({ label, count })),
      changes,
    };
  });

  const proposedBlocks = doc.segments.map((s) => ({ s, c: blockOf(s) })).filter((x) => x.c);
  const retired = currentV4
    .map(({ s, c }) => {
      const overlaps = proposedBlocks.filter((p) => relation(p.c, c) !== 'disjoint');
      if (overlaps.some((p) => relation(p.c, c) === 'equal')) return null;
      return { cidr: s.cidr, name: s.name, devices: s.deviceIds.length, status: overlaps.length ? 'replaced' : 'removed', replacedBy: overlaps.map((p) => p.s.name || p.s.key) };
    })
    .filter(Boolean);

  const moves = [];
  let stays = 0;
  for (const d of devices) {
    const to = proposedOf.get(d.id) ?? null;
    const cur = currentOf(d.id);
    const c = blockOf(to);
    const type = effectiveType(d);
    const entry = { deviceId: d.id, label: deviceLabel(d), type, criticality: criticalityOf(d)?.value ?? null, from: cur?.label ?? null, to: to ? to.name || to.key : null, toKey: to?.key ?? null, staticLikely: STATIC_LIKELY.has(type), self: isSelfDevice(d), location: bestLocation(d) };
    if (!to) {
      moves.push({ ...entry, readdress: null });
      continue;
    }
    if (!c) {
      // Segmento sin subred todavía: no se sabe si el equipo cambia de dirección.
      moves.push({ ...entry, readdress: null });
      continue;
    }
    if (cur?.cidr === c.text) {
      stays++;
      continue;
    }
    // Otra subred (o una que contiene a la actual): cambia de segmento; de dirección si queda fuera.
    moves.push({ ...entry, readdress: Boolean(d.ip && parseIp(d.ip)?.family === 4 && !inBlock(c, d.ip)) });
  }

  const rules = {
    total: doc.rules.length,
    toInternet: doc.rules.filter((r) => r.to === 'internet').length,
    fromInternet: doc.rules.filter((r) => r.from === 'internet').length,
    toGateway: doc.rules.filter((r) => r.to === 'gateway').length,
    between: doc.rules.filter((r) => segByKey.has(r.from) && segByKey.has(r.to)).length,
    current: 'unknown',
  };

  /* ---------- Matriz ---------- */

  const allowed = (from, to, svc) => doc.rules.some((r) => r.from === from && r.to === to && (r.services.includes('any') || r.services.includes(svc)));
  const allowedAny = (from, to, list) => list.some((svc) => allowed(from, to, svc));

  /* ---------- Verificaciones previas ---------- */

  const checks = [];
  const push = (list, item) => list.push({ certainty: 'confirmed', evidence: [], refs: [], ...item });

  // Errores y avisos de la validación del plan completo.
  for (const [level, items] of [['blocker', validation.errors], ['warning', validation.warnings], ['info', validation.infos]]) {
    for (const v of items) {
      if (level === 'info' && !['rule-any-plus', 'reuses-current'].includes(v.code)) continue;
      push(checks, { id: `validation:${v.code}:${v.ref ?? ''}:${checks.length}`, code: v.code, level, area: VALIDATION_AREA[v.code] ?? 'other', title: v.message, refs: v.ref ? [v.ref] : [] });
    }
  }

  // VLAN: una VLAN propuesta que hoy está configurada en otra subred.
  for (const s of doc.segments) {
    if (!s.vlanId) continue;
    const c = blockOf(s);
    for (const cur of segmentation.segments) {
      if (cur.vlan?.id !== s.vlanId || (c && cur.cidr === c.text)) continue;
      push(checks, { id: `vlan-current:${s.key}:${cur.cidr}`, code: 'vlan-in-use', level: 'warning', area: 'vlan', title: `${name(s)} usa la VLAN ${s.vlanId}, que hoy está indicada en ${cur.cidr}${cur.name ? ` (${cur.name})` : ''}.`, detail: 'Si esa subred sigue en uso durante la migración, los dos segmentos compartirían la VLAN.', certainty: 'probable', evidence: ['La VLAN actual es la que indicó el usuario (configurada); V-RAPTOR no la verifica sin SNMP.'], refs: [s.key] });
    }
  }

  // Gateway propuesto que hoy usa otro equipo.
  const deviceByIp = new Map(devices.filter((d) => d.ip).map((d) => [d.ip, d]));
  const currentGateways = new Set(segmentation.segments.flatMap((s) => s.gateways));
  for (const s of doc.segments) {
    const d = s.gateway && deviceByIp.get(s.gateway);
    if (!d || currentGateways.has(s.gateway) || INFRA.has(effectiveType(d))) continue;
    push(checks, { id: `gateway-in-use:${s.key}`, code: 'gateway-in-use', level: 'warning', area: 'gateway', title: `${name(s)}: el gateway propuesto ${s.gateway} hoy lo usa ${deviceLabel(d)}.`, detail: 'Si ese equipo conserva la dirección, habrá un conflicto con el router del segmento.', evidence: [`Visto en el relevamiento del ${localDay(d.lastSeenAt ?? '') ?? '¿?'}.`], refs: [s.key] });
  }

  // Segmentos sin salida.
  for (const s of doc.segments) {
    const out = doc.rules.filter((r) => r.from === s.key);
    if (!out.length) {
      push(checks, { id: `no-exit:${s.key}`, code: 'no-exit', level: 'warning', area: 'no-exit', title: `${name(s)} no tiene ninguna regla de salida.`, detail: `Con denegación por defecto, ${s.deviceIds.length ? `sus ${s.deviceIds.length} equipo(s)` : 'sus equipos'} no llegarían a Internet, al gateway ni a otro segmento.`, refs: [s.key] });
      continue;
    }
    if (profileByKey.get(s.profileKey)?.defaults.internet && !out.some((r) => r.to === 'internet')) {
      push(checks, { id: `no-internet:${s.key}`, code: 'no-internet', level: 'warning', area: 'no-exit', title: `${name(s)} no tiene salida a Internet y su perfil la sugiere.`, detail: 'Revise si es intencional.', refs: [s.key] });
    }
  }

  // Equipos críticos inferidos sin asignar (los indicados por el usuario ya los avisa la validación).
  for (const d of devices) {
    const crit = criticalityOf(d);
    if (proposedOf.has(d.id) || crit?.value !== 'critical' || crit.origin !== 'inferred') continue;
    push(checks, { id: `critical-unassigned:${d.id}`, code: 'critical-unassigned-inferred', level: 'warning', area: 'critical-unassigned', title: `${deviceLabel(d)} podría ser crítico (servidor) y no está asignado a ningún segmento.`, certainty: 'possible', evidence: [`Tipo «${TYPE_LABEL[effectiveType(d)] ?? effectiveType(d)}» inferido; la criticidad también es una inferencia.`] });
  }

  // Dependencias de servicios: equipos que hoy comparten segmento con un proveedor y en la propuesta no llegan a él.
  for (const p of devices) {
    const to = proposedOf.get(p.id);
    if (!to || currentGateways.has(p.ip)) continue;
    const provided = [...new Set((p.openPorts ?? []).map((port) => PORT_SERVICE[port]).filter((svc) => svc && (DEPENDENCY_SERVICES.has(svc) || (WEB_SERVICES.has(svc) && effectiveType(p) === 'server'))))];
    if (!provided.length) continue;
    const cur = segmentation.assignment[p.id];
    const neighbours = devices.filter((d) => d.id !== p.id && segmentation.assignment[d.id] === cur && proposedOf.has(d.id));
    const bySeg = new Map();
    for (const d of neighbours) {
      const seg = proposedOf.get(d.id);
      const list = bySeg.get(seg.key) ?? [];
      list.push(d);
      bySeg.set(seg.key, list);
    }
    for (const [key, list] of bySeg) {
      const seg = segByKey.get(key);
      const blocked = key === to.key ? (to.clientIsolation ? provided : []) : provided.filter((svc) => !allowed(key, to.key, svc));
      if (!blocked.length) continue;
      const why = key === to.key ? `${name(to)} tiene aislamiento entre clientes` : `ninguna regla permite ${serviceNames(blocked)} de ${name(seg)} a ${name(to)}`;
      push(checks, {
        id: `dependency:${p.id}:${key}`,
        code: 'service-dependency',
        level: 'warning',
        area: 'dependencies',
        title: `${deviceLabel(p)} ofrece ${serviceNames(blocked)}; ${list.length} equipo(s) que hoy comparten su segmento quedarían sin acceso.`,
        detail: `Hoy están en el mismo segmento; en la propuesta ${why}.`,
        certainty: 'possible',
        evidence: [`Puertos abiertos en el último relevamiento: ${(p.openPorts ?? []).join(', ')}.`, `Equipos afectados: ${list.slice(0, 5).map(deviceLabel).join(', ')}${list.length > 5 ? ` y ${list.length - 5} más` : ''}.`],
        refs: [key, to.key],
      });
    }
  }

  /* ---------- Impacto ---------- */

  const impacts = [];
  const withDevices = doc.segments.filter((s) => s.deviceIds.length);
  const byType = (t) => devices.filter((d) => effectiveType(d) === t);

  // DHCP.
  const newWithDevices = withDevices.filter((s) => segments.find((x) => x.key === s.key)?.status !== 'kept');
  if (newWithDevices.length) {
    push(impacts, { id: 'dhcp:new-segments', area: 'dhcp', level: 'warning', certainty: 'probable', title: `${newWithDevices.length} segmento(s) nuevos o redimensionados con equipos necesitan DHCP.`, detail: 'Cada segmento necesita su ámbito DHCP: en el router del segmento o en un servidor central con relay (ip helper) en la interfaz del segmento. Las reservas DHCP existentes hay que recrearlas con las direcciones nuevas.', evidence: newWithDevices.map((s) => `${name(s)}: ${s.ipv4 ?? 'sin subred'}.`), refs: newWithDevices.map((s) => s.key) });
  }
  for (const s of withDevices) {
    if (allowed(s.key, 'gateway', 'dhcp')) continue;
    push(impacts, { id: `dhcp:no-rule:${s.key}`, area: 'dhcp', level: 'warning', title: `${name(s)}: ninguna regla permite DHCP hacia el gateway.`, detail: 'Con denegación por defecto, los equipos que usan DHCP no obtendrían dirección (el relay también recibe las solicitudes en el gateway).', refs: [s.key] });
  }

  // DNS y Active Directory.
  const dnsServers = devices.filter((d) => (d.openPorts ?? []).includes(53) && !currentGateways.has(d.ip));
  for (const s of withDevices) {
    const viaGateway = allowed(s.key, 'gateway', 'dns');
    const viaInternet = allowed(s.key, 'internet', 'dns');
    const viaServer = dnsServers.some((d) => {
      const seg = proposedOf.get(d.id);
      return seg && (seg.key === s.key || allowed(s.key, seg.key, 'dns'));
    });
    if (!viaGateway && !viaInternet && !viaServer) push(impacts, { id: `dns:none:${s.key}`, area: 'dns-ad', level: 'warning', title: `${name(s)}: ninguna regla permite DNS.`, detail: 'Sin resolución de nombres, la mayoría de las aplicaciones fallan aunque tengan conectividad.', refs: [s.key] });
  }
  for (const d of dnsServers) {
    const ad = (d.openPorts ?? []).includes(445);
    push(impacts, {
      id: `dns:server:${d.id}`,
      area: 'dns-ad',
      level: 'info',
      certainty: 'possible',
      title: ad ? `${deviceLabel(d)} podría ser un controlador de dominio (Active Directory).` : `${deviceLabel(d)} responde en el puerto de DNS: podría ser un servidor DNS interno.`,
      detail: ad
        ? 'Si lo es, los equipos del dominio necesitan además Kerberos (88), LDAP (389/636), RPC y SMB hacia él; la matriz solo modela DNS, LDAP y SMB. Si cambia de dirección, actualice los registros DNS, los sitios y subredes de AD y la configuración DNS de los clientes.'
        : 'Si cambia de dirección, actualice la configuración DNS de los clientes y de los ámbitos DHCP.',
      evidence: [`Puertos abiertos: ${(d.openPorts ?? []).join(', ')}. Un puerto abierto no identifica el servicio.`],
    });
  }

  // VoIP.
  const phones = byType('voip-phone');
  const voipSegs = doc.segments.filter((s) => s.profileKey === 'voip');
  if (phones.length || voipSegs.length) {
    push(impacts, { id: 'voip', area: 'voip', level: 'info', certainty: phones.length ? 'probable' : 'possible', title: 'VoIP: VLAN de voz en los switches.', detail: 'Los teléfonos con un equipo conectado detrás necesitan la VLAN de voz en el mismo puerto (etiquetada) y LLDP-MED o la opción DHCP correspondiente para aprenderla. Conviene priorizar el tráfico de voz (QoS) y revisar el acceso a la central (SIP) y a los servidores de aprovisionamiento.', evidence: [phones.length ? `${phones.length} teléfono(s) IP en el inventario.` : '', voipSegs.length ? `Segmentos con perfil VoIP: ${voipSegs.map(name).join(', ')}.` : ''].filter(Boolean), refs: voipSegs.map((s) => s.key) });
  }

  // Cámaras y NVR.
  const cameras = byType('ip-camera');
  if (cameras.length) {
    const camSegs = [...new Set(cameras.map((d) => proposedOf.get(d.id)).filter(Boolean))];
    const unreachable = camSegs.filter((s) => !doc.segments.some((o) => o.key !== s.key && allowed(o.key, s.key, 'rtsp')));
    const moving = cameras.filter((d) => moves.some((m) => m.deviceId === d.id && m.readdress));
    push(impacts, {
      id: 'cctv',
      area: 'cctv',
      level: unreachable.length || moving.length ? 'warning' : 'info',
      certainty: 'probable',
      title: `${cameras.length} cámara(s) IP en el inventario.`,
      detail: [
        moving.length ? `${moving.length} cambia(n) de subred: suelen tener la dirección fija y el grabador (NVR) las busca por dirección; hay que reconfigurar las dos cosas.` : '',
        unreachable.length ? `Ninguna regla permite RTSP desde otro segmento hacia ${unreachable.map(name).join(', ')}: si el grabador o los puestos de visualización quedan en otro segmento, no verán las cámaras.` : '',
        'Las cámaras no deberían tener salida a Internet salvo que el fabricante lo requiera.',
      ].filter(Boolean).join(' '),
      evidence: cameras.slice(0, 5).map(deviceLabel),
      refs: camSegs.map((s) => s.key),
    });
  }

  // Sistemas de control.
  // IoT, o críticos de tipo desconocido (un crítico de tipo conocido, como una impresora o un servidor, ya tiene su propio aviso).
  const control = moves.filter((m) => m.readdress && (m.type === 'iot' || (m.criticality === 'critical' && m.type === 'unknown')));
  if (control.length) {
    push(impacts, { id: 'control', area: 'control', level: 'warning', certainty: 'possible', title: `${control.length} equipo(s) IoT o críticos de tipo desconocido cambian de subred: podrían ser sistemas de control.`, detail: 'Automatización, accesos, climatización o alarmas suelen tener direcciones fijas en su configuración y en la de sus controladores, y protocolos que la matriz no modela. Coordine el cambio con el responsable en una ventana de mantenimiento.', evidence: control.slice(0, 5).map((m) => m.label) });
  }

  // Administración remota.
  const self = moves.find((m) => m.self);
  if (self?.toKey) {
    const seg = segByKey.get(self.toKey);
    if (!allowedAny(self.toKey, 'gateway', ['https', 'ssh', 'http']) && trustOf(seg) !== 'management') {
      push(impacts, { id: 'remote-admin:self', area: 'remote-admin', level: 'warning', title: `Este equipo (${self.label}) quedaría en ${name(seg)}, sin acceso de administración al gateway.`, detail: 'Si hace los cambios desde este equipo, podría perder el acceso a mitad de la migración. Hágalos desde un segmento de gestión o agregue una regla temporal.', refs: [self.toKey] });
    }
  }
  const mgmtSegs = doc.segments.filter((s) => trustOf(s) === 'management');
  const infraSegs = [...new Set(devices.filter((d) => INFRA.has(effectiveType(d)) && !currentGateways.has(d.ip)).map((d) => proposedOf.get(d.id)).filter(Boolean))];
  for (const s of infraSegs) {
    if (trustOf(s) === 'management' || mgmtSegs.some((m) => allowedAny(m.key, s.key, [...ADMIN_SERVICES]))) continue;
    push(impacts, { id: `remote-admin:infra:${s.key}`, area: 'remote-admin', level: 'warning', title: `Ningún segmento de administración llega a los equipos de infraestructura de ${name(s)}.`, detail: mgmtSegs.length ? `Agregue una regla de ${mgmtSegs.map(name).join(' o ')} con SSH o HTTPS.` : 'La propuesta no tiene un segmento de administración (ningún perfil con confianza de administración).', refs: [s.key] });
  }
  const remoteMoving = moves.filter((m) => m.readdress && devices.find((d) => d.id === m.deviceId)?.openPorts?.some((p) => p === 22 || p === 3389));
  if (remoteMoving.length) {
    push(impacts, { id: 'remote-admin:moving', area: 'remote-admin', level: 'info', title: `${remoteMoving.length} equipo(s) con SSH o escritorio remoto cambian de dirección.`, detail: 'Actualice los accesos guardados, las herramientas de soporte remoto y las reglas que hoy los nombran por dirección.', evidence: remoteMoving.slice(0, 5).map((m) => m.label) });
  }

  // Cambio de direccionamiento.
  const readdress = moves.filter((m) => m.readdress);
  if (readdress.length) {
    const fixed = readdress.filter((m) => m.staticLikely);
    push(impacts, { id: 'addressing', area: 'addressing', level: 'info', certainty: fixed.length ? 'possible' : 'probable', title: `${readdress.length} equipo(s) cambian de subred.`, detail: `Los que usan DHCP toman la dirección nueva al renovar (o al reconectarse). ${fixed.length ? `De ellos, ${fixed.length === 1 ? '1 es de un tipo que suele' : `${fixed.length} son de tipos que suelen`} tener la dirección fija (servidores, impresoras, infraestructura, cámaras): hay que cambiarla a mano y actualizar quien los usa por dirección.` : ''}`.trim(), evidence: fixed.slice(0, 8).map((m) => `${m.label}: ${(TYPE_LABEL[m.type] ?? m.type).toLowerCase()}.`) });
  }

  // Puertos de switch (lecturas SNMP): un puerto de acceso lleva una sola VLAN sin etiquetar.
  const byPort = new Map();
  for (const d of devices) {
    for (const l of d.snmp?.locations ?? []) {
      if (l.historical) continue;
      const k = `${l.switchIp}|${l.port}`;
      byPort.set(k, [...(byPort.get(k) ?? []), { d, l }]);
    }
  }
  for (const [k, list] of byPort) {
    const segs = [...new Set(list.map((x) => proposedOf.get(x.d.id)).filter(Boolean))];
    if (segs.length < 2) continue;
    const { l } = list[0];
    push(impacts, {
      id: `switch-ports:shared:${k}`,
      area: 'switch-ports',
      level: 'warning',
      certainty: 'probable',
      title: `${l.switchName ?? l.switchIp}, ${l.port}: ${list.length} equipos que van a ${segs.length} segmentos distintos.`,
      detail: 'Un puerto de acceso lleva una sola VLAN sin etiquetar. Detrás de este puerto se vieron varios equipos (posible switch no administrable o AP): para separarlos hay que reemplazar ese equipo por uno administrable, usar un AP con una red (SSID) por VLAN o recablear.',
      evidence: list.slice(0, 8).map((x) => `${deviceLabel(x.d)} → ${proposedOf.get(x.d.id) ? name(proposedOf.get(x.d.id)) : 'sin asignar'}.`),
      refs: segs.map((x) => x.key),
    });
  }
  const assigned = moves.filter((m) => m.to);
  const located = assigned.filter((m) => m.location);
  const onlyHistorical = assigned.filter((m) => !m.location && (devices.find((d) => d.id === m.deviceId)?.snmp?.locations ?? []).some((l) => l.historical));
  if (onlyHistorical.length) {
    push(impacts, { id: 'switch-ports:historical', area: 'switch-ports', level: 'info', certainty: 'confirmed', title: `${onlyHistorical.length} equipo(s) que cambian de segmento tienen solo una ubicación histórica.`, detail: 'La tabla de reenvío que los ubicó es de una lectura más vieja que el umbral de días de la Configuración: el equipo pudo cambiar de puerto, así que el plan no usa esa ubicación. Vuelva a leer el switch por SNMP para ubicarlos.', evidence: onlyHistorical.slice(0, 8).map((m) => `${m.label}.`) });
  }
  if (located.length) {
    push(impacts, { id: 'switch-ports:known', area: 'switch-ports', level: 'info', certainty: 'probable', title: `Se conoce el puerto de switch de ${located.length} de ${assigned.length} equipo(s) que cambian de segmento.`, detail: 'Sale de la tabla de reenvío de los switches leídos por SNMP: el plan lista qué puertos pasar a cada VLAN. Los demás se ubican en el lugar (o leyendo más switches).', evidence: located.slice(0, 8).map((m) => `${m.label}: ${m.location.switchName ?? m.location.switchIp}, ${m.location.port}.`) });
  }

  const order = { blocker: 0, warning: 1, info: 2 };
  checks.sort((a, b) => order[a.level] - order[b.level]);
  impacts.sort((a, b) => order[a.level] - order[b.level]);
  const blockers = checks.filter((c) => c.level === 'blocker').length;
  const warnings = checks.filter((c) => c.level === 'warning').length + impacts.filter((c) => c.level === 'warning').length;

  return {
    basis: { runId: basedOnRun?.id ?? null, runAt: basedOnRun?.startedAt ?? null, devices: devices.length, currentSegments: segmentation.segments.length },
    segments,
    retired,
    devices: { total: devices.length, stays, moves: moves.filter((m) => m.to), unassigned: moves.filter((m) => !m.to) },
    rules,
    checks,
    impacts,
    summary: { blockers, warnings, canAccept: blockers === 0 },
    limitations: [
      'Las reglas que hoy aplica la red no se ven desde un solo equipo: la comparación de reglas es contra «sin datos». La verificación de aislamiento (pestaña Seguridad) prueba algunas.',
      'No se sabe qué equipos usan DHCP ni quién usa cada servicio: las dependencias y los cambios de dirección fija son posibles, no confirmados.',
      'La simulación usa el inventario y la segmentación de hoy. No modifica los datos observados ni la red.',
    ],
  };
}
