/**
 * Lectura de la API REST de Junos (fase 15, bloque 15.9.1; §17 de la especificación, «15.9: plan y
 * decisiones»). Funciones puras: no abren conexiones. Las consultas las hace el núcleo con el cliente
 * de solo lectura (services/api/client.js).
 *
 * SIN PROBAR CON EQUIPO REAL (N-D8): las formas de las respuestas salen de la guía de la API REST de
 * Juniper y de los nombres de las etiquetas XML de cada RPC. Se validan con muestras sintéticas.
 *
 * - Cada RPC de consulta se pide por GET (`/rpc/<rpc>`), sin parámetros, con `Accept: application/json`.
 * - El JSON de Junos envuelve cada valor en una lista de objetos con `data`:
 *   `{"software-information":[{"host-name":[{"data":"srx"}]}]}`. `text`, `list` y `first` lo leen.
 * - Si una respuesta no tiene la forma esperada, su bloque queda en null con una nota
 *   `unrecognized`: nunca se supone un dato.
 */
import { canonicalIp } from '../../../core/cidr.js';
import { normalizeMac } from '../../network-info/parse.js';

/** Rutas de la API de Junos, en el orden en que se leen. La primera da la versión. */
export const JUNOS_ROUTES = Object.freeze({
  software: '/rpc/get-software-information',
  chassis: '/rpc/get-chassis-inventory',
  interfaces: '/rpc/get-interface-information',
  lldp: '/rpc/get-lldp-neighbors-information',
  routes: '/rpc/get-route-information',
  arp: '/rpc/get-arp-table-information',
  fdb: '/rpc/get-ethernet-switching-table-information',
  vlans: '/rpc/get-vlan-information',
  zones: '/rpc/get-zones-information',
  policies: '/rpc/get-firewall-policies',
});

/** Bloque de la lectura que da cada RPC (15.9.3.1). */
const JUNOS_BLOCKS = Object.freeze({ software: 'system', chassis: 'system', interfaces: 'interfaces', lldp: 'neighbors', routes: 'routes', arp: 'arp', fdb: 'fdb', vlans: 'vlans', zones: 'zones', policies: 'policies' });

/** Puerto HTTPS de la API REST de Junos por omisión (`set system services rest https port`). */
export const JUNOS_API_PORT = 3443;

/** Máximo de rutas que se guardan, como en SNMP (MAX_ROUTES de services/snmp). */
export const JUNOS_MAX_ROUTES = 2000;
/** Máximo de filas por bloque (ARP, reenvío, interfaces, políticas…); el resto se descarta con una nota. */
export const JUNOS_MAX_ROWS = 10000;

/* ---------- JSON de Junos ---------- */

export const list = (node, key) => (node && typeof node === 'object' && Array.isArray(node[key]) ? node[key] : []);
export const first = (node, key) => list(node, key)[0] ?? null;
/** Texto de `{ key: [{ data }] }`, sin espacios a los lados; null si falta o está vacío. */
export function text(node, key) {
  const d = first(node, key)?.data;
  if (typeof d === 'number' && Number.isFinite(d)) return String(d);
  if (typeof d !== 'string') return null;
  const t = d.trim();
  return t ? t.slice(0, 256) : null;
}
const integer = (node, key) => {
  const t = text(node, key);
  return t !== null && /^\d{1,15}$/.test(t) ? Number(t) : null;
};
/** Contador como texto decimal (como los de SNMP: un Counter64 no entra exacto en un número). */
const counter = (node, key) => {
  const t = text(node, key);
  return t !== null && /^\d{1,20}$/.test(t) ? t : null;
};
/** Todos los `data` de una lista (`{ key: [{ data }, { data }] }`). */
const texts = (node, key) => list(node, key).map((x) => (typeof x?.data === 'string' ? x.data.trim() : null)).filter(Boolean);
/** Objeto con la etiqueta presente, aunque esté vacía (`"log":[null]` o `"log":[{}]`). */
const present = (node, key) => Array.isArray(node?.[key]) && node[key].length > 0;

const capped = (rows, block, notes) => {
  if (rows.length <= JUNOS_MAX_ROWS) return rows;
  notes.push({ block, reason: 'truncated', count: rows.length });
  return rows.slice(0, JUNOS_MAX_ROWS);
};

/* ---------- Nombres de interfaz ---------- */

/**
 * Clase de una interfaz por su nombre de Junos; undefined si el nombre no lo dice. La usa también
 * la lectura SNMP (adapters/juniper.js).
 */
export function junosClass(name) {
  if (typeof name !== 'string') return undefined;
  const [base, unit] = name.split('.');
  if (/^(st\d+|gre|ipip|(gr|ip|lt)-\d+\/\d+\/\d+)$/.test(base)) return 'tunnel';
  if (base === 'irb' || base === 'vlan') return unit !== undefined ? 'vlan' : undefined;
  if (/^lo\d+$/.test(base)) return 'loopback';
  if (/^(ae|reth)\d+$/.test(base)) return unit !== undefined ? 'logical' : 'aggregate';
  if (/^(ge|xe|et|fe|mge|xle|fte)-\d+\/\d+\/\d+(:\d+)?$/.test(base)) return unit !== undefined ? 'logical' : 'physical';
  return undefined;
}

/* ---------- Cada RPC ---------- */

/**
 * `get-software-information` (`show version`): nombre, modelo y versión de Junos. Con dos motores de
 * ruteo o un clúster, la respuesta va dentro de `multi-routing-engine-results`: se toma el primero.
 */
export function junosSoftware(body) {
  let si = first(body, 'software-information');
  if (!si) si = first(first(first(body, 'multi-routing-engine-results'), 'multi-routing-engine-item'), 'software-information');
  if (!si) return null;
  const model = text(si, 'product-model') ?? text(si, 'product-name');
  let version = text(si, 'junos-version');
  if (!version) {
    // Versiones anteriores: «JUNOS Software Release [12.1X46-D10]» en el comentario de un paquete.
    for (const p of list(si, 'package-information')) {
      const m = /\[([0-9][\w.-]*)\]/.exec(text(p, 'comment') ?? '');
      if (m) {
        version = m[1];
        break;
      }
    }
  }
  return { name: text(si, 'host-name'), model: model ? model.toUpperCase() : null, version: version && /^[0-9][\w.-]*$/.test(version) ? version : null };
}

/** `get-chassis-inventory` (`show chassis hardware`): número de serie y descripción del chasis. */
export function junosChassis(body) {
  const chassis = first(first(body, 'chassis-inventory'), 'chassis');
  if (!chassis) return null;
  return { serial: text(chassis, 'serial-number'), description: text(chassis, 'description') };
}

const STATUS = (v) => (v === null ? null : /^up$/i.test(v) ? 'up' : /^down$/i.test(v) ? 'down' : null);

/** «1000mbps», «1Gbps», «10Gbps», «100mbps» → Mb/s; «Auto», «Unlimited» o lo que no se reconoce → null. */
export function junosSpeed(v) {
  const m = /^(\d+(?:\.\d+)?)\s*([mg])bps$/i.exec(v ?? '');
  if (!m) return null;
  const n = Number(m[1]) * (m[2].toLowerCase() === 'g' ? 1000 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

const DUPLEX = (v) => (v === null ? null : /full/i.test(v) ? 'full' : /half/i.test(v) ? 'half' : null);

/** Direcciones IPv4 e IPv6 de una unidad lógica (`address-family` inet e inet6). */
function addressesOf(logical) {
  const out = [];
  for (const fam of list(logical, 'address-family')) {
    if (!/^inet6?$/.test(text(fam, 'address-family-name') ?? '')) continue;
    for (const a of list(fam, 'interface-address')) {
      const ip = canonicalIp((text(a, 'ifa-local') ?? '').split('/')[0]);
      if (!ip) continue;
      const m = /\/(\d{1,3})$/.exec(text(a, 'ifa-destination') ?? text(a, 'ifa-local') ?? '');
      const prefix = m ? Number(m[1]) : null;
      out.push({ ip, prefix: prefix !== null && prefix <= (ip.includes(':') ? 128 : 32) ? prefix : null });
    }
  }
  return out;
}

function countersOf(node) {
  const t = first(node, 'traffic-statistics');
  const inErr = first(node, 'input-error-list');
  const outErr = first(node, 'output-error-list');
  const c = {
    bits: null,
    inOctets: counter(t, 'input-bytes'),
    outOctets: counter(t, 'output-bytes'),
    inPackets: counter(t, 'input-packets'),
    outPackets: counter(t, 'output-packets'),
    inErrors: counter(inErr, 'input-errors'),
    outErrors: counter(outErr, 'output-errors'),
    inDiscards: counter(inErr, 'input-drops'),
    outDiscards: counter(outErr, 'output-drops'),
  };
  return Object.entries(c).some(([k, v]) => k !== 'bits' && v !== null) ? c : null;
}

/**
 * `get-interface-information` (`show interfaces`): interfaces físicas y sus unidades lógicas, con el
 * índice SNMP (para unirlas con `ifIndex`), la zona de seguridad de cada unidad y sus direcciones.
 */
export function junosInterfaces(body) {
  const info = first(body, 'interface-information');
  if (!info) return null;
  const out = [];
  for (const p of list(info, 'physical-interface')) {
    const name = text(p, 'name');
    if (!name) continue;
    const mtu = integer(p, 'mtu');
    out.push({
      name,
      snmpIndex: integer(p, 'snmp-index'),
      class: junosClass(name) ?? null,
      parent: null,
      vlan: null,
      members: [],
      descr: text(p, 'description'),
      adminStatus: STATUS(text(p, 'admin-status')),
      operStatus: STATUS(text(p, 'oper-status')),
      speedMbps: junosSpeed(text(p, 'speed')),
      duplex: DUPLEX(text(p, 'link-mode') ?? text(p, 'duplex')),
      mtu: mtu && mtu > 0 ? mtu : null,
      mac: normalizeMac(text(p, 'current-physical-address') ?? text(p, 'hardware-physical-address')),
      zone: null,
      addresses: [],
      counters: countersOf(p),
    });
    for (const l of list(p, 'logical-interface')) {
      const lname = text(l, 'name');
      if (!lname) continue;
      out.push({
        name: lname,
        snmpIndex: integer(l, 'snmp-index'),
        class: junosClass(lname) ?? 'logical',
        parent: name,
        vlan: null,
        members: [],
        descr: text(l, 'description'),
        adminStatus: STATUS(text(l, 'admin-status')),
        operStatus: STATUS(text(l, 'oper-status')),
        speedMbps: null,
        duplex: null,
        mtu: null,
        mac: null,
        zone: text(l, 'logical-interface-zone-name'),
        addresses: addressesOf(l),
        counters: countersOf(l),
      });
    }
  }
  return out;
}

const LLDP_SUBTYPE = Object.freeze({
  'mac address': 'macAddress',
  'network address': 'networkAddress',
  'interface name': 'interfaceName',
  'interface alias': 'interfaceAlias',
  'locally assigned': 'local',
  local: 'local',
  'chassis component': 'chassisComponent',
  'port component': 'portComponent',
  'agent circuit id': 'agentCircuitId',
});
const lldpSubtype = (v) => (v ? (LLDP_SUBTYPE[v.toLowerCase()] ?? null) : null);

/** `get-lldp-neighbors-information` (`show lldp neighbors`). */
export function junosLldp(body) {
  const info = first(body, 'lldp-neighbors-information');
  if (!info) return null;
  return list(info, 'lldp-neighbor-information').map((n) => {
    const chassisSubtype = lldpSubtype(text(n, 'lldp-remote-chassis-id-subtype'));
    const chassisRaw = text(n, 'lldp-remote-chassis-id');
    const portSubtype = lldpSubtype(text(n, 'lldp-remote-port-id-subtype'));
    const portRaw = text(n, 'lldp-remote-port-id');
    const mgmt = canonicalIp(text(n, 'lldp-remote-management-address') ?? '');
    return {
      protocol: 'lldp',
      // Versiones nuevas: lldp-local-port-id; anteriores: lldp-local-interface.
      localPortName: text(n, 'lldp-local-port-id') ?? text(n, 'lldp-local-interface'),
      remoteChassisIdSubtype: chassisSubtype,
      remoteChassisId: chassisSubtype === 'macAddress' ? (normalizeMac(chassisRaw) ?? chassisRaw) : chassisRaw,
      remotePortIdSubtype: portSubtype,
      remotePortId: portSubtype === 'macAddress' ? (normalizeMac(portRaw) ?? portRaw) : portRaw,
      remotePortDesc: text(n, 'lldp-remote-port-description'),
      remoteName: text(n, 'lldp-remote-system-name'),
      managementAddresses: mgmt ? [mgmt] : [],
    };
  });
}

/** Protocolo de una ruta de Junos con los nombres que usa la lectura SNMP. */
const ROUTE_PROTO = Object.freeze({ direct: 'connected', local: 'local', static: 'static', ospf: 'ospf', ospf3: 'ospf', bgp: 'bgp', rip: 'rip', ripng: 'rip', 'is-is': 'isis', isis: 'isis', aggregate: 'aggregate' });
const NH_TYPE = Object.freeze({ discard: 'blackhole', reject: 'reject' });

/**
 * `get-route-information` (`show route`): la ruta activa de cada destino, de todas las tablas.
 * Con más de JUNOS_MAX_ROUTES rutas no se guarda ninguna, como en SNMP.
 */
export function junosRoutes(body) {
  const info = first(body, 'route-information');
  if (!info) return null;
  const rts = list(info, 'route-table').flatMap((t) => list(t, 'rt').map((rt) => ({ table: text(t, 'table-name'), rt })));
  if (rts.length > JUNOS_MAX_ROUTES) return { routes: null, count: rts.length };
  const routes = [];
  for (const { table, rt } of rts) {
    const m = /^([^/]+)\/(\d{1,3})$/.exec(text(rt, 'rt-destination') ?? '');
    const dest = m ? canonicalIp(m[1]) : null;
    if (!dest) continue;
    const entries = list(rt, 'rt-entry');
    const entry = entries.find((e) => text(e, 'active-tag') === '*') ?? entries[0];
    if (!entry) continue;
    const hops = list(entry, 'nh');
    const nh = hops.find((h) => present(h, 'selected-next-hop')) ?? hops[0] ?? null;
    const proto = (text(entry, 'protocol-name') ?? '').toLowerCase();
    const nextHop = canonicalIp(text(nh, 'to') ?? '');
    routes.push({
      table,
      dest,
      prefix: Number(m[2]),
      nextHop: nextHop ?? null,
      interface: text(nh, 'via') ?? text(nh, 'nh-local-interface'),
      proto: ROUTE_PROTO[proto] ?? (proto ? 'other' : null),
      type: NH_TYPE[(text(entry, 'nh-type') ?? text(nh, 'nh-type') ?? '').toLowerCase()] ?? null,
      preference: integer(entry, 'preference'),
      metric: integer(entry, 'metric'),
    });
  }
  return { routes, count: rts.length };
}

/** `get-arp-table-information` (`show arp`). */
export function junosArp(body) {
  const info = first(body, 'arp-table-information');
  if (!info) return null;
  const out = [];
  for (const e of list(info, 'arp-table-entry')) {
    const ip = canonicalIp(text(e, 'ip-address') ?? '');
    const mac = normalizeMac(text(e, 'mac-address'));
    // En una interfaz de VLAN, Junos agrega el puerto físico entre corchetes: «irb.20 [ge-0/0/2.0]».
    const iface = text(e, 'interface-name')?.replace(/\s*\[[^\]]*\]$/, '') || null;
    if (ip && mac) out.push({ ip, mac, interface: iface });
  }
  return out;
}

const vlanId = (v) => (Number.isInteger(v) && v >= 1 && v <= 4094 ? v : null);
const fdbStatus = (flags) => {
  if (!flags) return null;
  if (/^(d|learn|dynamic)/i.test(flags)) return 'learned';
  if (/^(s|static)/i.test(flags)) return 'static';
  return 'other';
};

/**
 * `get-ethernet-switching-table-information` (`show ethernet-switching table`). Dos formas: la de
 * ELS (`l2ng-…`, Junos actual) y la anterior (`ethernet-switching-table-information`). Solo existe en
 * modo de switching.
 */
export function junosFdb(body) {
  const els = first(body, 'l2ng-l2ald-rtb-macdb');
  if (els) {
    const out = [];
    for (const v of list(els, 'l2ng-l2ald-mac-entry-vlan')) {
      const vlanName = text(v, 'l2ng-l2-mac-vlan-name');
      for (const e of list(v, 'l2ng-mac-entry')) {
        const mac = normalizeMac(text(e, 'l2ng-l2-mac-address'));
        if (!mac) continue;
        out.push({ mac, vlanName: text(e, 'l2ng-l2-mac-vlan-name') ?? vlanName, vlan: vlanId(integer(e, 'l2ng-l2-vlan-id')), interface: text(e, 'l2ng-l2-mac-logical-interface'), status: fdbStatus(text(e, 'l2ng-l2-mac-flags')) });
      }
    }
    return out;
  }
  const old = first(body, 'ethernet-switching-table-information');
  if (!old) return null;
  const out = [];
  for (const t of list(old, 'ethernet-switching-table')) {
    for (const e of list(t, 'mac-table-entry')) {
      const mac = normalizeMac(text(e, 'mac-address'));
      if (!mac) continue;
      const ifs = first(e, 'mac-interfaces-list');
      out.push({ mac, vlanName: text(e, 'mac-vlan'), vlan: null, interface: text(ifs, 'mac-interfaces') ?? text(e, 'mac-interfaces'), status: fdbStatus(text(e, 'mac-type')) });
    }
  }
  return out;
}

const tagged = (v) => (v === null ? null : /^tagged$/i.test(v) ? true : /^untagged$/i.test(v) ? false : null);
/** «ge-0/0/2.0*» (el asterisco marca la interfaz activa) → «ge-0/0/2.0». */
const memberName = (v) => (v ? v.replace(/\*$/, '').trim() || null : null);

/** `get-vlan-information` (`show vlans`), con la forma de ELS o la anterior. */
export function junosVlans(body) {
  const els = first(body, 'l2ng-l2ald-vlan-instance-information');
  if (els) {
    return list(els, 'l2ng-l2ald-vlan-instance-group').map((g) => ({
      id: vlanId(integer(g, 'l2ng-l2rtb-vlan-tag')),
      name: text(g, 'l2ng-l2rtb-vlan-name'),
      interfaces: list(g, 'l2ng-l2rtb-vlan-member').map((m) => ({ name: memberName(text(m, 'l2ng-l2rtb-vlan-member-interface')), tagged: tagged(text(m, 'l2ng-l2rtb-vlan-member-tagness')) })).filter((m) => m.name),
    }));
  }
  const old = first(body, 'vlan-information');
  if (!old) return null;
  return list(old, 'vlan').map((v) => ({
    id: vlanId(integer(v, 'vlan-tag')),
    name: text(v, 'vlan-name'),
    interfaces: list(first(v, 'vlan-member-list'), 'vlan-member').map((m) => ({ name: memberName(text(m, 'vlan-member-interface')), tagged: tagged(text(m, 'vlan-member-tagness')) })).filter((m) => m.name),
  }));
}

/** `get-zones-information` (`show security zones`): zonas con sus interfaces. */
export function junosZones(body) {
  const info = first(body, 'zones-information');
  if (!info) return null;
  return list(info, 'zones-security')
    .map((z) => ({ name: text(z, 'zones-security-zonename'), interfaces: list(z, 'zones-security-interfaces').flatMap((x) => texts(x, 'zones-security-interface-name')) }))
    .filter((z) => z.name);
}

const ACTION = (v) => (v && /^(permit|deny|reject)$/i.test(v) ? v.toLowerCase() : null);
const names = (node, outer, inner, field) => list(first(node, outer), inner).map((x) => text(x, field)).filter(Boolean);

/**
 * `get-firewall-policies` (`show security policies`): las políticas en su orden, sin reescribirlas
 * (§6.5). Las de cada par de zonas van en su contexto; las globales, sin zonas en el contexto.
 * `log` es true solo si la acción lo dice; si la salida no lo muestra queda en null (no se supone
 * «sin registro»).
 */
export function junosPolicies(body) {
  const info = first(body, 'security-policies');
  if (!info) return null;
  const out = [];
  for (const ctx of list(info, 'security-context')) {
    const ci = first(ctx, 'context-information');
    const from = text(ci, 'source-zone-name');
    const to = text(ci, 'destination-zone-name');
    for (const group of list(ctx, 'policies')) {
      for (const p of list(group, 'policy-information')) {
        const action = first(p, 'policy-action');
        const state = text(p, 'policy-state');
        out.push({
          order: out.length + 1,
          name: text(p, 'policy-name'),
          id: integer(p, 'policy-identifier'),
          global: !from && !to,
          fromZones: from ? [from] : texts(p, 'source-zone-name'),
          toZones: to ? [to] : texts(p, 'destination-zone-name'),
          sources: names(p, 'source-addresses', 'source-address', 'address-name'),
          destinations: names(p, 'destination-addresses', 'destination-address', 'address-name'),
          services: names(p, 'applications', 'application', 'application-name'),
          action: ACTION(text(action, 'action-type')),
          enabled: state === null ? null : /^enabled$/i.test(state),
          log: present(action, 'log') ? true : null,
          nat: null,
        });
      }
    }
  }
  return out;
}

/* ---------- Plan y lectura completa ---------- */

/** `api.plan` del adaptador: la versión de Junos y todas las demás rutas (sin tabla por versión). */
export function junosPlan(firstBody) {
  const sw = junosSoftware(firstBody);
  return { version: sw?.version ?? null, paths: Object.values(JUNOS_ROUTES).slice(1) };
}

const SOURCE = (path) => `api:${path}`;

/**
 * `api.normalize` del adaptador: la lectura de API (docs/adaptadores.md §12). Cada bloque queda en
 * null si su ruta no respondió o si la respuesta no tiene la forma esperada (nota `unrecognized`).
 */
export function junosNormalize({ responses = {}, version = null } = {}) {
  const R = JUNOS_ROUTES;
  const notes = [];
  const sources = {};
  const parse = (block, path, fn) => {
    if (!(path in responses)) return null;
    const v = fn(responses[path]);
    if (v === null || v === undefined) {
      notes.push({ block, path, reason: 'unrecognized' });
      return null;
    }
    sources[block] = SOURCE(path);
    return v;
  };

  const sw = parse('system', R.software, junosSoftware);
  const chassis = parse('chassis', R.chassis, junosChassis);
  const interfaces = parse('interfaces', R.interfaces, junosInterfaces);
  const neighbors = parse('neighbors', R.lldp, junosLldp);
  const routeResult = parse('routes', R.routes, junosRoutes);
  let routes = null;
  if (routeResult) {
    if (routeResult.routes === null) {
      notes.push({ block: 'routes', path: R.routes, reason: 'too-large', count: routeResult.count });
      delete sources.routes;
    } else routes = routeResult.routes;
  }
  const arp = parse('arp', R.arp, junosArp);
  const fdb = parse('fdb', R.fdb, junosFdb);
  const vlans = parse('vlans', R.vlans, junosVlans);
  const zones = parse('zones', R.zones, junosZones);
  const policies = parse('policies', R.policies, junosPolicies);

  // La zona de cada interfaz: la de `show security zones` manda; si no, la de `show interfaces`.
  const zoneOf = new Map();
  for (const z of zones ?? []) for (const i of z.interfaces) if (!zoneOf.has(i)) zoneOf.set(i, z.name);
  const ifs = interfaces?.map((i) => ({ ...i, zone: zoneOf.get(i.name) ?? i.zone }));
  // La tabla de reenvío de ELS da la VLAN por nombre: el número sale de `show vlans`, si es único.
  const idByName = new Map();
  for (const v of vlans ?? []) if (v.name && v.id !== null) idByName.set(v.name, idByName.has(v.name) ? null : v.id);
  const fdbRows = fdb?.map((e) => (e.vlan === null && e.vlanName && idByName.get(e.vlanName) ? { ...e, vlan: idByName.get(e.vlanName) } : e));

  const osVersion = sw?.version ?? version;
  const identityHints = [
    sw?.model ? { field: 'model', value: sw.model, source: SOURCE(R.software), certainty: 'confirmed' } : null,
    osVersion && sw ? { field: 'os', value: `Junos ${osVersion}`, source: SOURCE(R.software), certainty: 'confirmed' } : null,
    chassis?.serial ? { field: 'serial', value: chassis.serial, source: SOURCE(R.chassis), certainty: 'confirmed' } : null,
  ].filter(Boolean);

  return {
    schema: 1,
    system: { name: sw?.name ?? null, model: sw?.model ?? null, version: osVersion ?? null, serial: chassis?.serial ?? null, chassis: chassis?.description ?? null },
    identityHints,
    interfaces: ifs ? capped(ifs, 'interfaces', notes) : null,
    neighbors: neighbors ? capped(neighbors, 'neighbors', notes) : null,
    routes,
    arp: arp ? capped(arp, 'arp', notes) : null,
    fdb: fdbRows ? capped(fdbRows, 'fdb', notes) : null,
    vlans: vlans ? capped(vlans, 'vlans', notes) : null,
    zones: zones ? capped(zones, 'zones', notes) : null,
    policies: policies ? capped(policies, 'policies', notes) : null,
    // Sin AP administrados en el SRX (15.10.2): los SSID no se leen.
    ssids: null,
    sources,
    notes,
  };
}

/** Parte `api` del adaptador de Juniper (contrato, §3.1). */
export const junosApi = Object.freeze({
  defaultPort: JUNOS_API_PORT,
  routes: Object.freeze(Object.entries(JUNOS_ROUTES).map(([key, path]) => Object.freeze({ method: 'GET', path, blocks: Object.freeze([JUNOS_BLOCKS[key]]) }))),
  plan: junosPlan,
  normalize: junosNormalize,
});
