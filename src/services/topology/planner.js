/**
 * Planificador de segmentación (fase 12, bloque 6, §3.5). Funciones puras.
 *
 * Una propuesta es un documento JSON con esquema cerrado (PROPOSAL_DOCUMENT): segmentos
 * propuestos y reglas de comunicación. La matriz es de **denegación por defecto**: entre dos
 * puntos solo se permite lo que una regla permite de forma explícita, y cada regla exige una
 * justificación escrita.
 *
 * Nada de esto modifica la red ni los datos observados: las versiones de una propuesta son
 * inmutables y viven en `proposal_versions`. Las sugerencias (direccionamiento, asignación de
 * equipos) devuelven un documento nuevo que el usuario revisa y confirma.
 *
 * Validación (validateProposal): errores (el plan no se puede aceptar) y avisos.
 */
import { arrayOf, boolean, integer, nullable, object, oneOf, string } from '../../core/validation.js';
import { BUILTIN_PROFILE_KEYS, DEVICE_TYPES } from '../../core/topology-model.js';
import { checkGateway, formatIp, isPrivateScope, parseCidr, relation, specialRangesOf, usableHosts } from '../../core/cidr.js';

/* ---------- Servicios y extremos de la matriz ---------- */

/** Servicios que puede permitir una regla. Neutros respecto del fabricante. */
export const SERVICES = Object.freeze({
  any: { label: 'Todo el tráfico', ports: 'todos' },
  icmp: { label: 'ICMP (ping)', ports: 'ICMP' },
  dns: { label: 'DNS', ports: 'UDP/TCP 53' },
  dhcp: { label: 'DHCP', ports: 'UDP 67–68' },
  ntp: { label: 'NTP', ports: 'UDP 123' },
  http: { label: 'HTTP', ports: 'TCP 80' },
  https: { label: 'HTTPS', ports: 'TCP 443' },
  ssh: { label: 'SSH', ports: 'TCP 22' },
  rdp: { label: 'Escritorio remoto (RDP)', ports: 'TCP 3389' },
  smb: { label: 'Archivos (SMB)', ports: 'TCP 445' },
  printing: { label: 'Impresión', ports: 'TCP 631, 9100' },
  sip: { label: 'VoIP (SIP)', ports: 'UDP/TCP 5060' },
  rtsp: { label: 'Video (RTSP)', ports: 'TCP 554' },
  snmp: { label: 'SNMP', ports: 'UDP 161' },
  ldap: { label: 'Directorio (LDAP/LDAPS)', ports: 'TCP 389, 636' },
});
export const SERVICE_KEYS = Object.freeze(Object.keys(SERVICES));

/** Protocolos de administración aceptables hacia equipos de gestión o críticos (cifrados). */
export const SECURE_ADMIN_SERVICES = Object.freeze(['ssh', 'https', 'rdp']);

/** Extremos especiales: Internet y el gateway del propio segmento (servicios del router, como DHCP y DNS). */
export const ENDPOINTS = Object.freeze({ internet: 'Internet', gateway: 'Gateway del segmento' });

/* ---------- Perfiles ---------- */

/**
 * Perfiles iniciales (§3.5). `defaults`: valores que se proponen al crear un segmento con el perfil.
 *   trust: untrusted | restricted | internal | critical | management
 *   prefix: prefijo IPv4 sugerido · vlan: VLAN sugerida · clientIsolation · logAccess
 *   internet: si se sugiere salida a Internet · deviceTypes: tipos de equipo que se sugieren para el perfil
 */
export const BUILTIN_PROFILES = Object.freeze([
  { key: 'management', name: 'Administración', description: 'Gestión de la red y de los sistemas. Solo personal autorizado, con protocolos seguros.', defaults: { trust: 'management', prefix: 26, vlan: 10, clientIsolation: false, logAccess: true, internet: false, deviceTypes: [] } },
  { key: 'critical-servers', name: 'Servidores críticos', description: 'Servidores y servicios de los que depende la operación. Acceso restringido, reglas explícitas y registro de accesos.', defaults: { trust: 'critical', prefix: 26, vlan: 20, clientIsolation: false, logAccess: true, internet: false, deviceTypes: ['server'] } },
  { key: 'infrastructure', name: 'Gestión de infraestructura', description: 'Interfaces de gestión de switches, routers, firewalls y puntos de acceso.', defaults: { trust: 'management', prefix: 27, vlan: 30, clientIsolation: false, logAccess: true, internet: false, deviceTypes: ['router', 'switch', 'firewall', 'access-point'] } },
  { key: 'users', name: 'Usuarios', description: 'Estaciones de trabajo de la organización.', defaults: { trust: 'internal', prefix: 24, vlan: 40, clientIsolation: false, logAccess: false, internet: true, deviceTypes: ['workstation', 'printer'] } },
  { key: 'voip', name: 'VoIP', description: 'Teléfonos IP. Suele requerir una VLAN de voz y LLDP-MED en los switches.', defaults: { trust: 'restricted', prefix: 25, vlan: 50, clientIsolation: false, logAccess: false, internet: false, deviceTypes: ['voip-phone'] } },
  { key: 'cctv', name: 'CCTV', description: 'Cámaras IP y grabadores (NVR).', defaults: { trust: 'restricted', prefix: 25, vlan: 60, clientIsolation: false, logAccess: false, internet: false, deviceTypes: ['ip-camera'] } },
  { key: 'iot', name: 'IoT', description: 'Dispositivos IoT y de automatización, sin acceso a las redes internas.', defaults: { trust: 'restricted', prefix: 25, vlan: 70, clientIsolation: true, logAccess: false, internet: true, deviceTypes: ['iot'] } },
  { key: 'guests', name: 'Invitados', description: 'Solo Internet, DHCP y DNS; portal cautivo si existe; aislamiento entre clientes; sin acceso a redes internas ni de gestión.', defaults: { trust: 'untrusted', prefix: 23, vlan: 80, clientIsolation: true, logAccess: false, internet: true, deviceTypes: [] } },
  { key: 'lab', name: 'Laboratorio', description: 'Pruebas y equipos no confiables, separados de la producción.', defaults: { trust: 'restricted', prefix: 24, vlan: 90, clientIsolation: false, logAccess: false, internet: true, deviceTypes: [] } },
  { key: 'dmz', name: 'DMZ', description: 'Servicios publicados hacia Internet, separados de la red interna.', defaults: { trust: 'restricted', prefix: 27, vlan: 100, clientIsolation: false, logAccess: true, internet: true, deviceTypes: [] } },
]);
if (BUILTIN_PROFILES.map((p) => p.key).sort().join() !== [...BUILTIN_PROFILE_KEYS].sort().join()) throw new Error('BUILTIN_PROFILES no coincide con BUILTIN_PROFILE_KEYS');

export const TRUST_LEVELS = Object.freeze(['untrusted', 'restricted', 'internal', 'critical', 'management']);

/** Esquema de los valores por defecto de un perfil (lo que el usuario puede editar). */
export const PROFILE_DEFAULTS = object({
  trust: oneOf(TRUST_LEVELS),
  prefix: integer({ min: 16, max: 30 }),
  vlan: nullable(integer({ min: 1, max: 4094 })),
  clientIsolation: boolean(),
  logAccess: boolean(),
  internet: boolean(),
  deviceTypes: arrayOf(oneOf(DEVICE_TYPES), { maxLength: DEVICE_TYPES.length }),
});

/* ---------- Esquema del documento ---------- */

const segKey = string({ minLength: 5, maxLength: 16, pattern: /^seg-[a-z0-9]{1,12}$/ });
const endpoint = string({ minLength: 5, maxLength: 16, pattern: /^(seg-[a-z0-9]{1,12}|internet|gateway)$/ });
const cidrText = string({ minLength: 3, maxLength: 50, pattern: /^[0-9A-Fa-f.:]+\/\d{1,3}$/ });
const ipText = string({ minLength: 2, maxLength: 45, pattern: /^[0-9A-Fa-f.:]+$/ });
const profileKey = string({ minLength: 1, maxLength: 40, pattern: /^[a-z][a-z0-9-]*$/ });

export const PROPOSAL_DOCUMENT = object({
  schemaVersion: oneOf([1]),
  segments: arrayOf(
    object({
      key: segKey,
      name: string({ minLength: 0, maxLength: 60 }),
      profileKey: nullable(profileKey),
      vlanId: nullable(integer({ min: 1, max: 4094 })),
      ipv4: nullable(cidrText),
      ipv6: nullable(cidrText),
      gateway: nullable(ipText),
      description: nullable(string({ maxLength: 500 })),
      clientIsolation: boolean(),
      logAccess: boolean(),
      deviceIds: arrayOf(integer({ min: 1 }), { maxLength: 1024 }),
    }),
    { maxLength: 64 },
  ),
  rules: arrayOf(
    object({
      key: string({ minLength: 6, maxLength: 17, pattern: /^rule-[a-z0-9]{1,12}$/ }),
      from: endpoint,
      to: endpoint,
      services: arrayOf(oneOf(SERVICE_KEYS), { minLength: 1, maxLength: SERVICE_KEYS.length }),
      justification: string({ maxLength: 500 }),
    }),
    { maxLength: 500 },
  ),
  notes: nullable(string({ maxLength: 2000 })),
});

export const emptyDocument = () => ({ schemaVersion: 1, segments: [], rules: [], notes: null });

/** Claves nuevas que no chocan con las existentes ("seg-1", "seg-2"…; "rule-1"…). */
export function nextKey(prefix, used) {
  const taken = new Set(used);
  for (let i = 1; ; i++) if (!taken.has(`${prefix}-${i}`)) return `${prefix}-${i}`;
}

/** Segmento nuevo con los valores por defecto del perfil (sin direccionamiento: lo confirma el usuario). */
export function newSegment(doc, profile) {
  const d = profile?.defaults ?? {};
  return {
    key: nextKey('seg', doc.segments.map((s) => s.key)),
    name: profile?.name ?? '',
    profileKey: profile?.key ?? null,
    vlanId: null,
    ipv4: null,
    ipv6: null,
    gateway: null,
    description: profile?.description ?? null,
    clientIsolation: Boolean(d.clientIsolation),
    logAccess: Boolean(d.logAccess),
    deviceIds: [],
  };
}

/* ---------- Plantillas ---------- */

const TEMPLATE_NOTE = 'Regla de la plantilla: revise si corresponde a esta red y ajuste los servicios.';

/**
 * Plantilla del caso prioritario (§3.5): invitados separados del tráfico crítico.
 * Segmentos Administración, Servidores críticos, Usuarios e Invitados, sin direccionamiento, y
 * reglas mínimas, cada una con una justificación que el usuario debe revisar.
 */
export function priorityTemplate(profiles) {
  const byKey = new Map(profiles.map((p) => [p.key, p]));
  const doc = emptyDocument();
  const add = (key) => {
    const s = newSegment(doc, byKey.get(key));
    doc.segments.push(s);
    return s.key;
  };
  const admin = add('management');
  const critical = add('critical-servers');
  const users = add('users');
  const guests = add('guests');
  const rule = (from, to, services, justification) => doc.rules.push({ key: nextKey('rule', doc.rules.map((r) => r.key)), from, to, services, justification: `${justification} ${TEMPLATE_NOTE}` });
  rule(guests, 'internet', ['any'], 'Invitados: solo salida a Internet.');
  rule(guests, 'gateway', ['dhcp', 'dns'], 'Invitados: dirección (DHCP) y nombres (DNS) del router.');
  rule(users, 'internet', ['any'], 'Usuarios: salida a Internet.');
  rule(users, 'gateway', ['dhcp', 'dns'], 'Usuarios: DHCP y DNS del router.');
  rule(users, critical, ['https', 'smb'], 'Usuarios: aplicaciones y archivos de los servidores.');
  rule(admin, critical, ['ssh', 'https', 'rdp'], 'Administración de servidores con protocolos seguros.');
  rule(admin, users, ['ssh', 'rdp'], 'Soporte remoto a estaciones de trabajo.');
  rule(admin, 'gateway', ['dns', 'https', 'ssh'], 'Administración del router y DNS.');
  rule(critical, 'internet', ['https', 'dns', 'ntp'], 'Servidores: actualizaciones, resolución de nombres y hora.');
  doc.notes = 'Plantilla: invitados separados del tráfico crítico. Asigne el direccionamiento y los equipos, y revise cada regla.';
  return doc;
}

/**
 * Propuesta inicial a partir de los segmentos actuales (los de la pestaña Segmentación): mismas
 * subredes, nombres, VLAN y equipos. Sin reglas: con denegación por defecto, todo queda bloqueado
 * hasta que el usuario agregue los permisos.
 */
export function documentFromCurrent(current) {
  const doc = emptyDocument();
  for (const c of current.segments.filter((s) => s.family === 4)) {
    // Sin VLAN indicada, la observada por SNMP si todos los equipos con VLAN conocida están en una sola.
    const observed = !c.vlan && c.observedVlans?.list.length === 1 ? c.observedVlans.list[0].vlan : null;
    doc.segments.push({
      key: nextKey('seg', doc.segments.map((s) => s.key)),
      name: c.name ?? c.cidr,
      profileKey: c.profileKey ?? null,
      vlanId: c.vlan?.id ?? observed,
      ipv4: c.cidr,
      ipv6: null,
      gateway: c.gateways[0] ?? c.userGateway ?? null,
      description: `${c.observed ? 'Segmento actual (observado).' : 'Segmento actual (declarado por el usuario).'}${observed ? ` VLAN ${observed} observada por SNMP (relación inferida).` : ''}`,
      clientIsolation: false,
      logAccess: false,
      deviceIds: [...c.deviceIds],
    });
  }
  doc.notes = 'Copia de la segmentación actual. Sin reglas: con denegación por defecto, agregue los permisos necesarios.';
  return doc;
}

/* ---------- Matriz de comunicación ---------- */

/**
 * Matriz derivada de las reglas: para cada par (desde, hacia), los servicios permitidos y las reglas
 * que los permiten. Lo que no figura está denegado.
 */
export function communicationMatrix(doc) {
  const cells = new Map();
  for (const r of doc.rules) {
    const id = `${r.from}>${r.to}`;
    const c = cells.get(id) ?? { from: r.from, to: r.to, services: new Set(), rules: [] };
    for (const s of r.services) c.services.add(s);
    c.rules.push(r.key);
    cells.set(id, c);
  }
  return [...cells.values()].map((c) => ({ from: c.from, to: c.to, services: c.services.has('any') ? ['any'] : SERVICE_KEYS.filter((k) => c.services.has(k)), rules: c.rules }));
}

/* ---------- Validación ---------- */

const MIN_JUSTIFICATION = 10;

/**
 * @param {object} doc  documento ya validado con PROPOSAL_DOCUMENT
 * @param {{ current?: { cidr: string, name?: string|null }[], devices?: object[], profiles?: object[] }} ctx
 *   current: segmentos actuales (observados y declarados) · devices: inventario · profiles: perfiles
 * @returns {{ ok: boolean, errors: object[], warnings: object[], infos: object[], summary: object }}
 */
export function validateProposal(doc, { current = [], devices = [], profiles = [] } = {}) {
  const errors = [];
  const warnings = [];
  const infos = [];
  const push = (list, code, message, ref = null) => list.push({ code, message, ref });
  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const label = (s) => `«${s.name || s.key}»`;

  // Claves y nombres.
  const keys = new Set();
  const names = new Map();
  for (const s of doc.segments) {
    if (keys.has(s.key)) push(errors, 'duplicate-key', `Clave de segmento repetida: ${s.key}.`, s.key);
    keys.add(s.key);
    const n = s.name.trim().toLowerCase();
    if (!n) push(errors, 'name-missing', `El segmento ${s.key} no tiene nombre.`, s.key);
    else if (names.has(n)) push(errors, 'name-duplicate', `Hay dos segmentos llamados ${label(s)}.`, s.key);
    names.set(n, s.key);
    if (s.profileKey && !profileByKey.has(s.profileKey)) push(warnings, 'profile-unknown', `${label(s)}: el perfil «${s.profileKey}» no existe.`, s.key);
  }
  if (!doc.segments.length) push(errors, 'no-segments', 'La propuesta no tiene segmentos.');

  // VLAN.
  const vlans = new Map();
  for (const s of doc.segments) {
    if (!s.vlanId) {
      push(warnings, 'vlan-missing', `${label(s)} no tiene VLAN.`, s.key);
      continue;
    }
    if (vlans.has(s.vlanId)) push(errors, 'vlan-duplicate', `La VLAN ${s.vlanId} está en ${label(vlans.get(s.vlanId))} y en ${label(s)}.`, s.key);
    else vlans.set(s.vlanId, s);
    if (s.vlanId === 1) push(warnings, 'vlan-1', `${label(s)} usa la VLAN 1, la predeterminada en la mayoría de los switches: conviene no usarla para tráfico de usuarios.`, s.key);
    if (s.vlanId >= 1002 && s.vlanId <= 1005) push(warnings, 'vlan-reserved', `${label(s)} usa la VLAN ${s.vlanId}: algunos fabricantes reservan 1002–1005 (FDDI y Token Ring).`, s.key);
  }

  // Direccionamiento IPv4 e IPv6.
  const blocks = [];
  for (const s of doc.segments) {
    if (!s.ipv4) {
      push(errors, 'ipv4-missing', `${label(s)} no tiene subred IPv4.`, s.key);
    } else {
      const c = parseCidr(s.ipv4);
      if (!c || c.family !== 4) push(errors, 'ipv4-invalid', `${label(s)}: «${s.ipv4}» no es una subred IPv4.`, s.key);
      else if (c.hostBitsSet) push(errors, 'ipv4-host-bits', `${label(s)}: ${s.ipv4} tiene bits de host; la red es ${c.text}.`, s.key);
      else if (c.prefix < 16 || c.prefix > 30) push(errors, 'ipv4-prefix', `${label(s)}: el prefijo /${c.prefix} está fuera de /16–/30.`, s.key);
      else {
        blocks.push({ s, c, v: 4 });
        checkSpecial(s, c, label, push, errors, warnings);
        const hosts = Number(usableHosts(c).count);
        const n = s.deviceIds.length;
        if (n > hosts) push(errors, 'size-too-small', `${label(s)}: ${n} equipos asignados y ${hosts} direcciones asignables en ${c.text}.`, s.key);
        else if (n > 0 && n + 1 > hosts * 0.8) push(warnings, 'size-tight', `${label(s)}: ${n} equipos y el gateway ocupan más del 80 % de ${c.text}; sin margen para crecer.`, s.key);
        if (!s.gateway) push(errors, 'gateway-missing', `${label(s)} no tiene gateway.`, s.key);
        else {
          const g = checkGateway(c, s.gateway);
          const msg = { invalid: 'no es una dirección IP', family: 'no es IPv4', outside: `no está dentro de ${c.text}`, network: 'es la dirección de red', broadcast: 'es la dirección de broadcast' }[g];
          if (msg) push(errors, 'gateway-invalid', `${label(s)}: el gateway ${s.gateway} ${msg}.`, s.key);
        }
      }
    }
    if (s.ipv6) {
      const c = parseCidr(s.ipv6);
      if (!c || c.family !== 6) push(errors, 'ipv6-invalid', `${label(s)}: «${s.ipv6}» no es un prefijo IPv6.`, s.key);
      else if (c.hostBitsSet) push(errors, 'ipv6-host-bits', `${label(s)}: ${s.ipv6} tiene bits de host; el prefijo es ${c.text}.`, s.key);
      else if (c.prefix !== 64) push(errors, 'ipv6-prefix', `${label(s)}: un segmento IPv6 usa /64 (SLAAC y la mayoría de los equipos lo exigen); se indicó /${c.prefix}.`, s.key);
      else {
        blocks.push({ s, c, v: 6 });
        checkSpecial(s, c, label, push, errors, warnings);
      }
    }
  }

  // Solapamientos entre segmentos propuestos y con la red actual.
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      const a = blocks[i];
      const b = blocks[j];
      if (a.s === b.s || relation(a.c, b.c) === 'disjoint') continue;
      push(errors, 'overlap', `${label(a.s)} (${a.c.text}) y ${label(b.s)} (${b.c.text}) se solapan.`, b.s.key);
    }
  }
  for (const { s, c } of blocks) {
    for (const cur of current) {
      const cc = parseCidr(cur.cidr);
      if (!cc) continue;
      const rel = relation(c, cc);
      if (rel === 'disjoint') continue;
      if (rel === 'equal') push(infos, 'reuses-current', `${label(s)} reutiliza la subred actual ${cc.text}${cur.name ? ` (${cur.name})` : ''}.`, s.key);
      else push(warnings, 'overlaps-current', `${label(s)} (${c.text}) se solapa con la subred actual ${cc.text}${cur.name ? ` (${cur.name})` : ''}: durante la migración pueden convivir direcciones repetidas.`, s.key);
    }
  }

  // Equipos asignados.
  const assigned = new Map();
  for (const s of doc.segments) {
    for (const id of s.deviceIds) {
      if (assigned.has(id)) push(errors, 'device-twice', `El equipo ${deviceLabel(deviceById.get(id), id)} está en ${label(assigned.get(id))} y en ${label(s)}.`, s.key);
      else assigned.set(id, s);
      if (devices.length && !deviceById.has(id)) push(warnings, 'device-unknown', `${label(s)}: el equipo ${id} ya no está en el inventario.`, s.key);
    }
  }
  const unassigned = devices.filter((d) => !assigned.has(d.id));
  const criticalUnassigned = unassigned.filter((d) => d.userCriticality === 'critical');
  for (const d of criticalUnassigned) push(warnings, 'critical-unassigned', `El equipo crítico ${deviceLabel(d, d.id)} no está asignado a ningún segmento.`);
  if (unassigned.length > criticalUnassigned.length) push(infos, 'unassigned', `${unassigned.length - criticalUnassigned.length} equipo(s) del inventario sin asignar.`);

  // Reglas.
  const ruleKeys = new Set();
  const seen = new Map();
  const segByKey = new Map(doc.segments.map((s) => [s.key, s]));
  const endpointName = (e) => ENDPOINTS[e] ?? (segByKey.get(e) ? label(segByKey.get(e)) : e);
  for (const r of doc.rules) {
    const where = `Regla ${endpointName(r.from)} → ${endpointName(r.to)}`;
    if (ruleKeys.has(r.key)) push(errors, 'rule-duplicate-key', `Clave de regla repetida: ${r.key}.`, r.key);
    ruleKeys.add(r.key);
    for (const e of [r.from, r.to]) if (!ENDPOINTS[e] && !segByKey.has(e)) push(errors, 'rule-endpoint', `${where}: el segmento ${e} no existe.`, r.key);
    if (r.from === 'gateway') push(errors, 'rule-from-gateway', `${where}: el gateway solo puede ser destino.`, r.key);
    if (r.from === r.to) push(errors, 'rule-same', `${where}: para el tráfico dentro de un segmento use la opción de aislamiento entre clientes.`, r.key);
    if (r.justification.trim().length < MIN_JUSTIFICATION) push(errors, 'rule-justification', `${where}: cada permiso necesita una justificación escrita (al menos ${MIN_JUSTIFICATION} caracteres).`, r.key);
    if (r.from === 'internet') {
      const target = segByKey.get(r.to);
      if (target?.profileKey !== 'dmz') push(warnings, 'rule-inbound', `${where}: acceso desde Internet a un segmento que no es DMZ.`, r.key);
    }
    if (r.services.includes('any') && r.services.length > 1) push(infos, 'rule-any-plus', `${where}: incluye «Todo el tráfico» y otros servicios; alcanza con «Todo el tráfico».`, r.key);
    for (const svc of r.services) {
      const id = `${r.from}>${r.to}>${svc}`;
      if (seen.has(id)) push(warnings, 'rule-repeated', `${where}: ${SERVICES[svc].label} ya está permitido por otra regla.`, r.key);
      seen.set(id, r.key);
    }
  }

  const summary = {
    segments: doc.segments.length,
    rules: doc.rules.length,
    assignedDevices: assigned.size,
    unassignedDevices: unassigned.length,
    addresses: blocks.filter((b) => b.v === 4).reduce((a, b) => a + Number(usableHosts(b.c).count), 0),
  };
  return { ok: errors.length === 0, errors, warnings, infos, summary };
}

function checkSpecial(s, c, label, push, errors, warnings) {
  for (const sp of specialRangesOf(c)) {
    if (sp.level === 'error') push(errors, 'reserved-range', `${label(s)}: ${c.text} usa el rango ${sp.block.text} (${sp.label}), que no se asigna a un segmento.`, s.key);
    else if (sp.level === 'warning') push(warnings, 'special-range', `${label(s)}: ${c.text} está en ${sp.block.text} (${sp.label}).`, s.key);
  }
  if (!isPrivateScope(c) && !specialRangesOf(c).some((sp) => sp.level)) {
    push(warnings, 'public-range', `${label(s)}: ${c.text} no es un rango privado. Úselo solo si la organización tiene asignadas esas direcciones.`, s.key);
  }
}

function deviceLabel(d, id) {
  if (!d) return String(id);
  const name = d.userName ?? d.hostname;
  return `${d.ip ?? d.mac ?? id}${name ? ` (${name})` : ''}`;
}

/* ---------- Sugerencias ---------- */

/** Prefijo IPv4 más grande (red más chica) con al menos `hosts` direcciones asignables. */
export function prefixForHosts(hosts) {
  for (let p = 30; p >= 16; p--) if (2 ** (32 - p) - 2 >= hosts) return p;
  return null;
}

/**
 * Direccionamiento sugerido para los segmentos sin subred IPv4, dentro de un bloque base privado.
 * No se superpone con los segmentos propuestos ya direccionados ni con la red actual. Tamaño:
 * el prefijo del perfil, agrandado si los equipos asignados (por dos, para crecer) no entran.
 * Gateway: la primera dirección asignable. VLAN: la del perfil si está libre; si no, la siguiente
 * decena libre. Devuelve un documento nuevo y la lista de cambios; no guarda nada.
 *
 * @returns {{ ok: true, document: object, changes: object[] } | { ok: false, error: string }}
 */
export function suggestAddressing(doc, { base, current = [], profiles = [] }) {
  const b = parseCidr(base ?? '');
  if (!b || b.family !== 4 || !String(base).includes('/')) return { ok: false, error: 'Indique el bloque base en notación CIDR, por ejemplo 10.20.0.0/16.' };
  if (b.hostBitsSet) return { ok: false, error: `El bloque base tiene bits de host: la red es ${b.text}.` };
  if (!isPrivateScope(b) || specialRangesOf(b).some((s) => s.kind === 'link-local')) return { ok: false, error: 'El bloque base debe ser privado (10/8, 172.16/12 o 192.168/16).' };
  if (b.prefix > 24) return { ok: false, error: 'El bloque base es demasiado chico: use /24 o mayor.' };

  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const used = [];
  for (const s of doc.segments) {
    const c = s.ipv4 && parseCidr(s.ipv4);
    if (c && c.family === 4) used.push(c);
  }
  for (const cur of current) {
    const c = parseCidr(cur.cidr);
    if (c && c.family === 4) used.push(c);
  }
  const usedVlans = new Set(doc.segments.map((s) => s.vlanId).filter(Boolean));

  const next = structuredClone(doc);
  const changes = [];
  const pending = next.segments
    .filter((s) => !s.ipv4)
    .map((s) => {
      const d = profileByKey.get(s.profileKey)?.defaults;
      const byDevices = prefixForHosts(Math.max(1, s.deviceIds.length * 2 + 1));
      return { s, prefix: Math.max(b.prefix, Math.min(d?.prefix ?? 24, byDevices ?? 16)) };
    })
    .sort((x, y) => x.prefix - y.prefix);
  for (const { s, prefix } of pending) {
    const size = 1n << BigInt(32 - prefix);
    let found = null;
    for (let start = b.first; start + size - 1n <= b.last; start += size) {
      const cand = { family: 4, first: start, last: start + size - 1n };
      if (!used.some((u) => relation(u, cand) !== 'disjoint')) {
        found = cand;
        break;
      }
    }
    if (!found) return { ok: false, error: `No queda lugar en ${b.text} para ${s.name || s.key} (/${prefix}). Use un bloque base más grande.` };
    const c = parseCidr(`${formatIp(4, found.first)}/${prefix}`);
    used.push(c);
    s.ipv4 = c.text;
    s.gateway = formatIp(4, usableHosts(c).first);
    const change = { key: s.key, name: s.name, ipv4: s.ipv4, gateway: s.gateway, vlanId: null };
    if (!s.vlanId) {
      const want = profileByKey.get(s.profileKey)?.defaults?.vlan;
      let vlan = want && !usedVlans.has(want) ? want : null;
      for (let v = 10; !vlan && v <= 4090; v += 10) if (!usedVlans.has(v)) vlan = v;
      s.vlanId = vlan;
      usedVlans.add(vlan);
      change.vlanId = vlan;
    }
    changes.push(change);
  }
  return { ok: true, document: next, changes };
}

/**
 * Asignación sugerida de los equipos sin segmento, según su tipo y los tipos de cada perfil
 * (`defaults.deviceTypes`). Si hay varios segmentos con el mismo perfil, el primero. Los equipos
 * que no encajan quedan sin asignar. Devuelve un documento nuevo; no guarda nada.
 */
export function suggestAssignment(doc, { devices = [], profiles = [] }) {
  const next = structuredClone(doc);
  const assigned = new Set(next.segments.flatMap((s) => s.deviceIds));
  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const changes = [];
  for (const d of devices) {
    if (assigned.has(d.id)) continue;
    const type = d.userType ?? d.inferredType ?? 'unknown';
    const seg = next.segments.find((s) => profileByKey.get(s.profileKey)?.defaults?.deviceTypes?.includes(type));
    if (!seg) continue;
    seg.deviceIds.push(d.id);
    changes.push({ deviceId: d.id, ip: d.ip, type, typeOrigin: d.userType ? 'user' : 'inferred', certainty: d.userType ? null : d.inferredTypeCertainty ?? 'unverifiable', key: seg.key, name: seg.name });
  }
  return { document: next, changes };
}
