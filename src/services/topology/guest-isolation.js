/**
 * Aislamiento de invitados con sus cuatro capas (fase 15, bloque 15.10.2; §9 de la especificación,
 * decisiones F-D4 a F-D6). Funciones puras.
 *
 * Para cada segmento con confianza «no confiable» (el perfil de invitados u otro del usuario), cuatro
 * capas que no se mezclan:
 * - **Configuración observada:** la VLAN del segmento, las zonas de los firewalls leídos que le
 *   corresponden (F-D1), las políticas leídas desde esas zonas y el aislamiento entre clientes de los
 *   SSID asociados, si la API lo informa (F-D4).
 * - **Configuración inferida:** lo que se deduce de lo leído, dicho como inferido. Por ejemplo, qué
 *   equipo leído tiene interfaces en las dos subredes (enruta entre ellas) o que no se conoce ninguno.
 * - **Política recomendada:** las reglas de la propuesta aceptada para ese segmento o, si no hay, el
 *   perfil del segmento (el de invitados: solo Internet, DHCP y DNS, aislamiento entre clientes).
 * - **Prueba activa:** la última verificación de aislamiento (T-D7) desde un origen no confiable en la
 *   subred del segmento, con el DNS que usaba ese equipo (F-D6).
 *
 * Resultado (F-D5): sin prueba activa nunca dice «aislado».
 */
import { parseCidr, parseIp } from '../../core/cidr.js';
import { localDay } from '../../core/dates.js';
import { INTERNAL_TRUST, isActivePermit } from '../intel/firewall.js';
import { interpretIsolationTarget } from './security.js';
import { BUILTIN_PROFILES, SERVICES } from './planner.js';

/** Resultados posibles de un segmento (F-D5), del más grave al menos informativo. */
export const GUEST_RESULTS = Object.freeze(['not-isolated', 'mismatch', 'config-allows', 'config-compatible', 'isolated', 'no-data']);

const dateOf = (iso) => (iso ? localDay(iso) ?? '¿?' : '¿?');
const blockOf = (cidr) => parseCidr(cidr ?? '');
function inBlock(block, ip) {
  const p = parseIp(String(ip ?? '').replace(/%.*$/, ''));
  return Boolean(p && block && p.family === block.family && p.value >= block.first && p.value <= block.last);
}
const segName = (s) => (s.name ? `${s.name} (${s.cidr})` : s.cidr);
const policyName = (p) => `${p.order ?? '¿?'} ${p.name ? `«${p.name}»` : '(sin nombre)'}`;
const list = (v) => (v.length ? v.join(', ') : '—');
const item = (topic, text, extra = {}) => ({ topic, text, ...extra });

/**
 * @param {{
 *   segments?: object[],        segmentation.segments (con cidr, name, profileKey y vlan)
 *   profiles?: object[],        perfiles con defaults.trust
 *   firewalls?: object[],       resultado de intel/firewall.js analyzeFirewalls
 *   intelDevices?: object[],    equipos de la correlación (direcciones, interfaces, SSID)
 *   isolationRuns?: object[],   corridas kind = 'isolation' (con details.origin y details.results)
 *   proposal?: { name: string, version: number, document: object } | null   propuesta aceptada
 * }} input
 */
export function analyzeGuestIsolation({ segments = [], profiles = [], firewalls = [], intelDevices = [], isolationRuns = [], proposal = null } = {}) {
  const profileByKey = new Map(profiles.map((p) => [p.key, p]));
  const trustOf = (k) => (k ? (profileByKey.get(k)?.defaults?.trust ?? null) : null);
  const segs = segments.map((s) => ({ ...s, trust: trustOf(s.profileKey), block: blockOf(s.cidr) })).filter((s) => s.block);
  const guests = segs.filter((s) => s.trust === 'untrusted');
  const internal = segs.filter((s) => INTERNAL_TRUST.includes(s.trust));
  const segOfIp = (ip) => segs.find((s) => inBlock(s.block, ip)) ?? null;

  // Direcciones de cada equipo leído (las del modelo y las que dio la API con el firewall).
  const deviceAddrs = intelDevices.map((d) => ({ d, ips: [...new Set([...(d.addresses ?? []), ...(d.firewall?.addresses ?? [])].map((a) => a.ip).filter(Boolean))] }));
  const fwByIp = new Map(firewalls.map((f) => [f.ip, f]));
  const devName = (d) => d.name ?? d.ip;

  const runs = isolationRuns.filter((r) => (r.status === 'completed' || r.status === 'partial') && r.details?.origin?.trust === 'untrusted');

  const out = guests.map((g) => {
    const observed = [];
    const inferred = [];
    const recommended = [];

    /* ---------- Configuración observada ---------- */
    observed.push(item('vlan', g.vlan?.id ? `VLAN ${g.vlan.id}${g.vlan.origin === 'user' ? ' (indicada por usted)' : ''}.` : 'Sin VLAN indicada para este segmento.', { source: 'segmentación' }));

    const zones = [];
    const toInternal = [];
    const toOther = [];
    const denies = [];
    const services = new Set();
    for (const fw of firewalls) {
      const fwZones = fw.analysis.zones.filter((z) => z.segments.some((s) => s.id === g.id));
      for (const z of fwZones) zones.push({ fw, zone: z });
      if (!fwZones.length) continue;
      const names = new Set(fwZones.map((z) => z.name));
      const ifNames = new Set(fwZones.flatMap((z) => z.interfaces.map((i) => i.name)));
      const fromGuest = (p) => p.from.any || p.from.refs.some((r) => names.has(r.name) || ifNames.has(r.name)) || p.from.segments.some((s) => s.id === g.id);
      for (const p of fw.analysis.policies) {
        if (!fromGuest(p) || p.enabled === false || p.shadowedBy) continue;
        const targets = p.to.segments.filter((s) => INTERNAL_TRUST.includes(s.trust));
        if (p.action === 'deny') {
          if (targets.length) denies.push({ fw, p, targets });
          continue;
        }
        if (!isActivePermit(p)) continue;
        for (const s of p.services) services.add(s);
        if (targets.length) toInternal.push({ fw, p, targets });
        else toOther.push({ fw, p });
      }
    }
    const src = (fw) => `API de ${devName({ name: fw.name, ip: fw.ip })}, ${dateOf(fw.observedAt)}`;
    if (zones.length) {
      for (const { fw, zone } of zones) observed.push(item('zone', `Zona «${zone.name}» de ${fw.name ?? fw.ip}: ${zone.interfaces.map((i) => i.name).join(', ') || 'sin interfaces'}.`, { source: src(fw) }));
    } else {
      observed.push(item('zone', firewalls.length ? 'Ningún firewall leído tiene una zona con direcciones en esta subred.' : 'No hay firewalls leídos por API en esta red.', { source: null }));
    }
    for (const { fw, p, targets } of toInternal) {
      observed.push(item('policy-internal', `Política ${policyName(p)} de ${fw.name ?? fw.ip}: acepta hacia ${targets.map(segName).join(', ')} (servicios: ${list(p.services)}; origen ${list(p.sources)}, destino ${list(p.destinations)}).`, { source: src(fw), tone: 'warn', manual: p.unevaluated.filter((k) => k !== 'zones') }));
    }
    for (const { fw, p, targets } of denies) {
      observed.push(item('policy-deny', `Política ${policyName(p)} de ${fw.name ?? fw.ip}: deniega hacia ${targets.map(segName).join(', ')}.`, { source: src(fw), tone: 'ok' }));
    }
    for (const { fw, p } of toOther) {
      observed.push(item('policy-other', `Política ${policyName(p)} de ${fw.name ?? fw.ip}: acepta hacia ${p.to.any ? 'cualquier zona' : list(p.toZones.map((z) => `«${z}»`))} (servicios: ${list(p.services)}).`, { source: src(fw) }));
    }
    if (zones.length) {
      const anyService = [...services].some((s) => ['all', 'any'].includes(String(s).toLowerCase()));
      const dnsNamed = [...services].filter((s) => /dns/i.test(s));
      observed.push(
        item(
          'dns',
          anyService
            ? 'DNS: alguna política desde esta zona acepta cualquier servicio, así que el DNS hacia esos destinos está permitido.'
            : dnsNamed.length
              ? `DNS: posible por el nombre de los servicios ${dnsNamed.join(', ')} (no se leyó su definición).`
              : 'DNS: ninguna política leída desde esta zona lo nombra; puede darlo el propio firewall.',
          { source: null },
        ),
      );
      observed.push(item('dhcp', 'DHCP: lo da normalmente el gateway del segmento. Es tráfico hacia el propio equipo y no pasa por estas políticas: no se evalúa.', { source: null }));
    }

    // SSID asociados: por la VLAN del segmento, por una interfaz VLAN leída con dirección en la subred,
    // o por una interfaz con el nombre del SSID (en FortiOS, la interfaz del SSID) con dirección en ella.
    const vlans = new Set(g.vlan?.id ? [g.vlan.id] : []);
    const ifInSeg = new Set();
    for (const { d } of deviceAddrs) {
      const nameOf = new Map((d.interfaces ?? []).filter((i) => Number.isInteger(i.index)).map((i) => [i.index, i.name]));
      for (const a of [...(d.addresses ?? []), ...(d.firewall?.addresses ?? [])]) {
        if (!inBlock(g.block, a.ip)) continue;
        const name = a.interface ?? nameOf.get(a.ifIndex) ?? null;
        if (!name) continue;
        ifInSeg.add(`${d.ip}|${name}`);
        const i = (d.interfaces ?? []).find((x) => x.name === name);
        if (Number.isInteger(i?.vlan)) vlans.add(i.vlan);
      }
    }
    const ssids = [];
    for (const d of intelDevices) {
      for (const s of d.ssids ?? []) {
        const byVlan = s.vlan !== null && vlans.has(s.vlan);
        const byIf = ifInSeg.has(`${d.ip}|${s.name}`);
        if (byVlan || byIf) ssids.push({ d, s, by: byVlan ? `VLAN ${s.vlan}` : `interfaz ${s.name}` });
      }
    }
    for (const { d, s, by } of ssids) {
      const iso = s.clientIsolation === true ? 'aislamiento entre clientes activado' : s.clientIsolation === false ? 'aislamiento entre clientes desactivado' : 'aislamiento entre clientes no informado';
      observed.push(item('client-isolation', `SSID «${s.ssid ?? s.name}» (${s.name}) de ${devName(d)}, asociado por ${by}: ${iso}.`, { source: `API de ${devName(d)}`, tone: s.clientIsolation === true ? 'ok' : s.clientIsolation === false ? 'warn' : null }));
    }
    if (!ssids.length) observed.push(item('client-isolation', 'Aislamiento entre clientes en el AP: no se leyó ningún SSID asociado a este segmento (solo la API de FortiOS con AP administrados lo informa).', { source: null }));

    /* ---------- Configuración inferida ---------- */
    for (const t of internal) {
      const both = deviceAddrs.filter(({ ips }) => ips.some((ip) => inBlock(g.block, ip)) && ips.some((ip) => inBlock(t.block, ip)));
      if (both.length) {
        for (const { d } of both) {
          inferred.push(
            item('route', fwByIp.has(d.ip) ? `${devName(d)} tiene interfaces en ${segName(g)} y en ${segName(t)}: el tráfico entre los dos pasa por él y por sus políticas.` : `${devName(d)} tiene interfaces en ${segName(g)} y en ${segName(t)}: enruta entre los dos. No se leyeron sus políticas: no se sabe si filtra.`, { certainty: 'probable' }),
          );
        }
      } else {
        inferred.push(item('route', `No se conoce un equipo leído con interfaces en ${segName(g)} y en ${segName(t)}: no hay ruta conocida entre ellos. Puede haber un equipo que no se leyó.`, { certainty: 'possible' }));
      }
    }
    if (!internal.length) inferred.push(item('route', 'Ningún segmento tiene un uso interno, crítico o de gestión: indíquelo en Segmentación para evaluar el acceso de los invitados.', { certainty: null }));
    const configRead = zones.length > 0;
    const configAllows = toInternal.length > 0;
    if (configAllows) inferred.push(item('config', `La configuración leída permite tráfico de invitados hacia ${[...new Map(toInternal.flatMap((x) => x.targets).map((s) => [s.id, s])).values()].map(segName).join(', ')}.`, { certainty: 'confirmed' }));
    else if (configRead) inferred.push(item('config', 'Ninguna política leída, habilitada y con efecto, acepta de esta zona hacia segmentos internos, críticos o de gestión: configuración compatible con aislamiento. Puede haber otra vía (por ejemplo, un router que no se leyó).', { certainty: 'probable' }));

    /* ---------- Política recomendada ---------- */
    const pSeg = proposal?.document?.segments?.find((s) => s.ipv4 === g.cidr) ?? null;
    if (pSeg) {
      const rules = proposal.document.rules.filter((r) => r.from === pSeg.key);
      const segByKey = new Map(proposal.document.segments.map((s) => [s.key, s]));
      const dest = (k) => (k === 'internet' ? 'Internet' : k === 'gateway' ? 'el gateway del segmento' : (segByKey.get(k)?.name ?? k));
      recommended.push(item('proposal', `Propuesta «${proposal.name}», versión ${proposal.version} (aceptada): segmento «${pSeg.name}»${pSeg.clientIsolation ? ' con aislamiento entre clientes' : ' sin aislamiento entre clientes'}.`, { source: 'planificador' }));
      for (const r of rules) recommended.push(item('proposal-rule', `Permitir hacia ${dest(r.to)}: ${r.services.map((k) => SERVICES[k]?.label ?? k).join(', ')}.`, { source: 'planificador' }));
      if (!rules.length) recommended.push(item('proposal-rule', 'La propuesta no permite nada desde este segmento (denegación por defecto).', { source: 'planificador' }));
    } else {
      const prof = profileByKey.get(g.profileKey) ?? BUILTIN_PROFILES.find((p) => p.key === 'guests');
      recommended.push(item('profile', `Perfil «${prof.name}»: ${prof.description}`, { source: 'perfil del segmento' }));
      recommended.push(item('profile', `Aislamiento entre clientes: ${prof.defaults?.clientIsolation ? 'sí' : 'no'}. Salida a Internet: ${prof.defaults?.internet ? 'sí' : 'no'}. Sin acceso a segmentos internos, críticos ni de gestión.`, { source: 'perfil del segmento' }));
    }

    /* ---------- Prueba activa ---------- */
    const mine = runs.filter((r) => (r.details.origin.subnets ?? []).some((x) => inBlock(g.block, String(x).split('/')[0]))).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
    const last = mine[0] ?? null;
    let test = { done: false, text: 'Sin prueba: no hay una verificación de aislamiento desde esta subred con confianza «no confiable».' };
    if (last) {
      const o = last.details.origin;
      const res = (last.details.results ?? []).map((t) => interpretIsolationTarget(t, { originGateways: o.gateways ?? [] }));
      const reached = res.filter((t) => t.reached);
      const silent = res.filter((t) => !t.answered);
      const refused = res.filter((t) => !t.reached && t.answered);
      const internalHit = reached.filter((t) => internal.some((s) => inBlock(s.block, t.ip)));
      const dns = Array.isArray(o.dnsServers) ? o.dnsServers : null;
      const dnsInternal = (dns ?? []).filter((ip) => internal.some((s) => inBlock(s.block, ip)));
      const dnsOwn = (dns ?? []).filter((ip) => inBlock(g.block, ip));
      test = {
        done: true,
        runId: last.id,
        at: last.startedAt,
        label: o.label,
        authorizedBy: last.authorizedBy ?? null,
        targets: res.length,
        reached: reached.map((t) => ({ ip: t.ip, label: t.label, open: t.open, ping: t.pingReply, segment: segOfIp(t.ip) ? segName(segOfIp(t.ip)) : null })),
        internalReached: internalHit.map((t) => t.ip),
        silent: silent.map((t) => t.ip),
        refused: refused.map((t) => t.ip),
        dns: dns === null ? null : { servers: dns, internal: dnsInternal, own: dnsOwn },
        text: reached.length
          ? `Verificación del ${dateOf(last.startedAt)} desde «${o.label}»: ${reached.length} de ${res.length} destino(s) alcanzable(s): ${reached.map((t) => t.ip).join(', ')}.`
          : `Verificación del ${dateOf(last.startedAt)} desde «${o.label}»: ningún destino alcanzable (${silent.length} sin respuesta${refused.length ? `, ${refused.length} con puerto cerrado` : ''}).`,
      };
    }
    const dependencies = [];
    if (test.done) {
      if (test.dns === null) dependencies.push(item('dns-dependency', 'DNS de los invitados: no registrado (la verificación es anterior a 1.7.0).', { certainty: null }));
      else if (test.dns.internal.length) dependencies.push(item('dns-dependency', `Los invitados usan un DNS interno: ${test.dns.internal.join(', ')}. Para resolver nombres necesitan llegar a ese servidor.`, { certainty: 'confirmed', tone: 'warn' }));
      else if (test.dns.servers.length) dependencies.push(item('dns-dependency', `DNS de los invitados: ${test.dns.servers.join(', ')}${test.dns.own.length ? ' (en su propio segmento)' : ''}; ninguno está en un segmento interno, crítico o de gestión.`, { certainty: 'confirmed' }));
      else dependencies.push(item('dns-dependency', 'DNS de los invitados: el equipo no tenía servidores DNS al hacer la verificación.', { certainty: 'confirmed' }));
    }

    /* ---------- Resultado (F-D5) ---------- */
    let state;
    if (test.done && test.reached.length) state = 'not-isolated';
    else if (test.done) state = configAllows ? 'mismatch' : 'isolated';
    else if (configAllows) state = 'config-allows';
    else if (configRead) state = 'config-compatible';
    else state = 'no-data';
    const notes = [];
    if (state === 'not-isolated' && !configAllows && configRead) notes.push('La configuración leída no explica este acceso: puede haber otra vía o una política que no se pudo evaluar.');
    if (state === 'mismatch') notes.push('La configuración leída permite el acceso, pero la prueba no lo alcanzó: puede que los destinos o puertos probados no sean los que permite la política, o que otro equipo lo bloquee.');
    if (state === 'isolated') notes.push('Vale para los destinos y puertos probados, en ese momento.');
    if (!test.done) notes.push('Sin prueba activa no se afirma que el segmento esté aislado: tener VLAN o zonas distintas no lo prueba.');

    return {
      segment: { id: g.id, cidr: g.cidr, name: g.name ?? null, profileKey: g.profileKey ?? null, vlan: g.vlan ?? null },
      result: { state, notes },
      layers: { observed, inferred, recommended, test: { ...test, dependencies } },
    };
  });

  return {
    segments: out,
    limitations: [
      'Los segmentos de invitados son los que tienen un uso con confianza «no confiable» en Segmentación; los internos, los de uso interno, crítico o de gestión.',
      'La configuración observada sale de las lecturas por API de los firewalls (zonas y políticas) y de los SSID que informa la API de FortiOS. Los objetos de dirección y de servicio no se interpretan.',
      'Solo la verificación de aislamiento hecha desde el segmento prueba el aislamiento, y vale para los destinos y puertos probados.',
    ],
  };
}
