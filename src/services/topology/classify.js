/**
 * Clasificación de equipos por evidencia (fase 12, §3.2). Funciones puras.
 *
 * - Cada conclusión lleva sus evidencias y una certeza: confirmed, probable, possible o unverifiable.
 * - Nunca se clasifica por el fabricante ni por la forma de la IP (por ejemplo, ".1" = router).
 * - Ante la duda, 'unknown' con certeza 'unverifiable': es preferible a una conclusión falsa.
 */

/** Puertos que comprueba el relevamiento: solo se abre la conexión TCP, sin enviar datos. */
export const DISCOVERY_PORTS = Object.freeze([
  { port: 22, service: 'SSH' },
  { port: 53, service: 'DNS' },
  { port: 80, service: 'HTTP' },
  { port: 443, service: 'HTTPS' },
  { port: 445, service: 'SMB (recursos compartidos de Windows)' },
  { port: 554, service: 'RTSP (video en streaming)' },
  { port: 631, service: 'IPP (impresión)' },
  { port: 3389, service: 'Escritorio remoto (RDP)' },
  { port: 5060, service: 'SIP (telefonía IP)' },
  { port: 8080, service: 'HTTP alternativo' },
  { port: 8443, service: 'HTTPS alternativo' },
  { port: 9100, service: 'Impresión directa (RAW/JetDirect)' },
]);

const RANK = { confirmed: 3, probable: 2, possible: 1, unverifiable: 0 };
const TYPE_PRIORITY = ['router', 'workstation', 'printer', 'ip-camera', 'voip-phone', 'server'];

const ev = (kind, detail, supports, certainty) => ({ kind, detail, supports, certainty });

/**
 * @param {object} f
 * @param {boolean} [f.isSelf]           es este equipo
 * @param {string}  [f.selfOs]           sistema de este equipo ('Windows' | 'Linux')
 * @param {string[]} [f.gatewayOf]       interfaces de las que es gateway predeterminado
 * @param {boolean} [f.sameSubnet]       está en una subred conectada (el TTL llega sin decrementar)
 * @param {{ ttl: number|null }|null} [f.icmp]
 * @param {number[]} [f.openPorts]
 * @param {boolean} [f.macRandom]
 * @returns {{ type: string, typeCertainty: string, os: string|null, osCertainty: string|null, evidence: object[] }}
 */
export function classifyDevice(f) {
  const evidence = [];
  const ports = new Set(f.openPorts ?? []);

  if (f.isSelf) {
    evidence.push(ev('self', 'Es el equipo donde se ejecuta V-RAPTOR.', 'workstation', 'probable'));
    if (f.selfOs) evidence.push(ev('self-os', `Sistema operativo informado por este equipo: ${f.selfOs}.`, `os:${f.selfOs}`, 'confirmed'));
  }
  if (f.gatewayOf?.length) {
    evidence.push(ev('default-gateway', `Es el gateway predeterminado de ${f.gatewayOf.join(', ')} según la tabla de rutas: cumple la función de router (puede ser también firewall).`, 'router', 'confirmed'));
  }

  if (ports.has(9100) && (ports.has(631) || ports.has(515))) evidence.push(ev('ports', 'Puertos de impresión abiertos: 9100 (RAW) e IPP/LPD.', 'printer', 'probable'));
  else if (ports.has(9100)) evidence.push(ev('ports', 'Puerto 9100 (impresión directa) abierto.', 'printer', 'possible'));
  else if (ports.has(631)) evidence.push(ev('ports', 'Puerto 631 (IPP) abierto: impresora o servidor de impresión.', 'printer', 'possible'));
  if (ports.has(554)) evidence.push(ev('ports', 'Puerto 554 (RTSP) abierto: suele ser una cámara IP o un grabador de video.', 'ip-camera', 'possible'));
  if (ports.has(5060)) evidence.push(ev('ports', 'Puerto 5060 (SIP) abierto: teléfono IP, central telefónica o gateway de voz.', 'voip-phone', 'possible'));
  if (ports.has(53) && !f.gatewayOf?.length) evidence.push(ev('ports', 'Puerto 53 (DNS) abierto en un equipo que no es el gateway: posible servidor DNS.', 'server', 'possible'));

  const windowsPorts = [445, 3389].filter((p) => ports.has(p));
  if (windowsPorts.length) evidence.push(ev('ports', `Servicios habituales de Windows abiertos: ${windowsPorts.join(', ')}.`, 'os:Windows', 'possible'));

  const ttl = f.icmp?.ttl;
  if (f.sameSubnet && Number.isInteger(ttl) && !f.isSelf) {
    if (ttl === 128) evidence.push(ev('ttl', 'TTL inicial 128 en la respuesta ICMP: valor por defecto de Windows.', 'os:Windows', 'possible'));
    else if (ttl === 64) evidence.push(ev('ttl', 'TTL inicial 64 en la respuesta ICMP: valor por defecto de Linux, macOS, Android e iOS.', 'os:Linux/Unix', 'possible'));
    else if (ttl === 255) evidence.push(ev('ttl', 'TTL inicial 255 en la respuesta ICMP: habitual en equipos de red y algunos Unix.', null, 'possible'));
  }
  if (f.macRandom) {
    evidence.push(ev('mac-random', 'MAC administrada localmente (aleatoria): suele ser un teléfono o portátil con la privacidad de MAC activada. No se puede identificar el fabricante.', null, 'possible'));
  }

  // Tipo: la evidencia de mayor certeza; a igual certeza, el orden de TYPE_PRIORITY.
  let type = 'unknown';
  let typeCertainty = 'unverifiable';
  for (const e of evidence) {
    if (!e.supports || e.supports.startsWith('os:')) continue;
    const better = RANK[e.certainty] > RANK[typeCertainty] || (RANK[e.certainty] === RANK[typeCertainty] && TYPE_PRIORITY.indexOf(e.supports) < TYPE_PRIORITY.indexOf(type));
    if (type === 'unknown' || better) {
      type = e.supports;
      typeCertainty = e.certainty;
    }
  }
  if (type === 'unknown') typeCertainty = 'unverifiable';

  // Sistema operativo: confirmado si lo informa este equipo; probable si coinciden dos evidencias independientes.
  let os = null;
  let osCertainty = null;
  const osEvidence = evidence.filter((e) => e.supports?.startsWith('os:'));
  const confirmed = osEvidence.find((e) => e.certainty === 'confirmed');
  if (confirmed) {
    os = confirmed.supports.slice(3);
    osCertainty = 'confirmed';
  } else if (osEvidence.length) {
    const byOs = new Map();
    for (const e of osEvidence) byOs.set(e.supports.slice(3), (byOs.get(e.supports.slice(3)) ?? new Set()).add(e.kind));
    if (byOs.size === 1) {
      const [[name, kinds]] = [...byOs];
      os = name;
      osCertainty = kinds.size >= 2 ? 'probable' : 'possible';
    }
    // Evidencias contradictorias: no se concluye nada.
  }

  return { type, typeCertainty, os, osCertainty, evidence };
}
