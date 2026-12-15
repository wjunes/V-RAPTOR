/**
 * Huellas TLS de los equipos (fase 15, bloque 15.8.2; N-D5 y E-D1 de la especificación).
 *
 * - `probe`: lee el certificado del equipo con solo el saludo TLS (sin petición ni credencial) y
 *   lo compara con la huella aceptada: nueva, la misma o distinta.
 * - `accept`: guarda la huella que el usuario comparó con la del equipo. Antes vuelve a leer el
 *   certificado y exige que sea esa misma huella: no se fija una huella que el equipo no presenta.
 * - Destinos: IP literal privada o de enlace local, como SNMP; el bucle local solo en la
 *   autoverificación (`allowLoopback`).
 */
import { canonicalIp, isPrivateScope, parseCidr } from '../core/cidr.js';
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { classifyIp } from '../core/net-address.js';
import { probeCertificate } from '../services/api/client.js';

export const DEFAULT_API_PORT = 443;

/** IP canónica de un destino de API, o error con un motivo legible (sin repetir lo recibido más que la IP). */
export function apiTarget(ipText, { allowLoopback = false } = {}) {
  const ip = canonicalIp(ipText);
  if (!ip) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique la dirección IP del equipo.', detail: 'ip' });
  const block = parseCidr(`${ip}/${ip.includes(':') ? 128 : 32}`);
  const loopback = classifyIp(ip).kind === 'loopback';
  if (!(block && isPrivateScope(block)) && !(allowLoopback && loopback)) {
    throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `${ip} no es una dirección privada: la API solo se consulta en redes privadas autorizadas.`, detail: 'ip-not-private' });
  }
  return ip;
}

export function createTlsPinService({ repo, probe = probeCertificate, allowLoopback = false }) {
  const status = (pinned, sha256) => (!pinned ? 'new' : pinned.sha256 === sha256 ? 'same' : 'changed');

  return Object.freeze({
    list({ networkId }) {
      return repo.list(networkId);
    },

    /**
     * Lee el certificado del equipo para que el usuario compare la huella.
     * @returns {Promise<{ ip, port, certificate: { sha256, subject, issuer, validFrom, validTo, selfSigned }, pinned: object|null, status: 'new'|'same'|'changed' }>}
     */
    async probe({ networkId, ip, port = DEFAULT_API_PORT }) {
      const target = apiTarget(ip, { allowLoopback });
      const certificate = await probe({ ip: target, port });
      const pinned = repo.get(networkId, target, port);
      return { ip: target, port, certificate, pinned, status: status(pinned, certificate.sha256) };
    },

    /**
     * Acepta la huella que el usuario comparó. El equipo tiene que seguir presentando ese mismo
     * certificado.
     */
    async accept({ networkId, ip, port = DEFAULT_API_PORT, sha256, note = null }) {
      const target = apiTarget(ip, { allowLoopback });
      const certificate = await probe({ ip: target, port });
      if (certificate.sha256 !== sha256) {
        throw new VRaptorError(ErrorCode.FORBIDDEN, { message: 'El equipo presenta ahora un certificado distinto del que se mostró. Lea la huella otra vez y compárela antes de aceptarla.', detail: 'tls-pin-mismatch' });
      }
      return repo.accept(networkId, { ip: target, port, sha256, note });
    },

    /** Solo proceso principal: la huella aceptada para un equipo, o null. */
    pinFor({ networkId, ip, port = DEFAULT_API_PORT }) {
      return repo.get(networkId, ip, port)?.sha256 ?? null;
    },
  });
}
