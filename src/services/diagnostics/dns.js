/**
 * Consultas DNS.
 *  - 'system': resolución del sistema operativo (getaddrinfo), igual que las aplicaciones:
 *    incluye el archivo hosts y la caché del sistema.
 *  - Tipos A, AAAA, CNAME, MX, TXT, NS: consulta DNS directa (c-ares) a los servidores
 *    configurados en el sistema o a uno indicado.
 */
import dns from 'node:dns';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { osTexts } from '../../renderer/js/lib/platform.js';

const OS = osTexts(process.platform);

export const RECORD_TYPES = Object.freeze(['system', 'A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS']);

const elapsed = (t0) => Math.round((Number(process.hrtime.bigint() - t0) / 1e6) * 10) / 10;

const DNS_ERRORS = {
  ENOTFOUND: 'El nombre no existe (NXDOMAIN) o el servidor no lo conoce.',
  ENODATA: 'El nombre existe pero no tiene registros de ese tipo.',
  ESERVFAIL: 'El servidor DNS no pudo resolver el nombre (SERVFAIL).',
  EREFUSED: 'El servidor DNS rechazó la consulta.',
  ETIMEOUT: 'El servidor DNS no respondió a tiempo.',
  ECONNREFUSED: 'No se pudo contactar al servidor DNS (conexión rechazada).',
  EBADNAME: 'El nombre no es válido.',
  EAI_AGAIN: 'Falla temporal de resolución: el servidor DNS no respondió.',
};

export function describeDnsError(code) {
  return DNS_ERRORS[code] ?? `Error de resolución (${code ?? 'desconocido'}).`;
}

/** Normaliza los registros a texto legible. */
export function formatRecords(type, records) {
  switch (type) {
    case 'MX':
      return records.sort((a, b) => a.priority - b.priority).map((r) => `${r.priority} ${r.exchange}`);
    case 'TXT':
      return records.map((r) => (Array.isArray(r) ? r.join('') : String(r)));
    default:
      return records.map(String);
  }
}

/**
 * @param {object} o
 * @param {string} o.name
 * @param {string} o.type      uno de RECORD_TYPES
 * @param {string|null} o.server  IP del servidor DNS; null = los del sistema
 * @param {object} [deps]      lookup / Resolver inyectables
 */
export async function runDnsQuery({ name, type, server }, { lookup = dns.promises.lookup, Resolver = dns.promises.Resolver } = {}) {
  const t0 = process.hrtime.bigint();
  if (type === 'system') {
    if (server) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `La resolución del sistema usa los servidores ${OS.ofName}; no admite un servidor específico.` });
    try {
      const r = await lookup(name, { all: true });
      return { name, type, method: 'getaddrinfo', servers: dns.getServers(), timeMs: elapsed(t0), outcome: 'resolved', records: r.map((a) => a.address), error: null };
    } catch (err) {
      return { name, type, method: 'getaddrinfo', servers: dns.getServers(), timeMs: elapsed(t0), outcome: 'error', records: [], error: { code: err.code ?? null, message: describeDnsError(err.code) } };
    }
  }
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  if (server) resolver.setServers([server]);
  const servers = resolver.getServers();
  try {
    const records = await resolver.resolve(name, type);
    return { name, type, method: 'dns', servers, timeMs: elapsed(t0), outcome: 'resolved', records: formatRecords(type, records), error: null };
  } catch (err) {
    return { name, type, method: 'dns', servers, timeMs: elapsed(t0), outcome: 'error', records: [], error: { code: err.code ?? null, message: describeDnsError(err.code) } };
  }
}

export function interpretDns(r) {
  if (r.outcome === 'resolved') {
    return { status: 'ok', notes: [`${r.records.length} registro(s) en ${r.timeMs} ms.`] };
  }
  const notes = [r.error.message];
  if (r.error.code === 'ETIMEOUT' || r.error.code === 'ECONNREFUSED' || r.error.code === 'EAI_AGAIN') {
    notes.push('Pruebe con otro servidor DNS (por ejemplo 1.1.1.1) para saber si el problema es del servidor configurado.');
  }
  return { status: r.error.code === 'ENODATA' ? 'warn' : 'fail', notes };
}
