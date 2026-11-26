/**
 * Cliente de la Locate API v2 de M-Lab (https://www.measurementlab.net/develop/locate-v2/).
 *
 * - Devuelve hasta 4 servidores ndt7 cercanos con URLs que incluyen un token de acceso
 *   válido ~60 s, por lo que se consulta inmediatamente antes de cada prueba.
 * - Los parámetros client_name / client_version identifican a V-RAPTOR; Locate los
 *   reenvía a las URLs de medición.
 * - Solo se aceptan URLs wss:// de hosts *.measurement-lab.org.
 */
import { ErrorCode, VRaptorError } from '../../../core/errors.js';

export const LOCATE_URL = 'https://locate.measurementlab.net/v2/nearest/ndt/ndt7';
const DOWNLOAD_KEY = 'wss:///ndt/v7/download';
const UPLOAD_KEY = 'wss:///ndt/v7/upload';
const TIMEOUT_MS = 10000;

/** Sitio M-Lab (p. ej. "eze01") a partir del nombre de la máquina; null para servidores "autojoin". */
export function siteOf(machine) {
  const m = /^(?:ndt-)?mlab\d+-([a-z]{3}\d{2})\./.exec(String(machine ?? ''));
  return m ? m[1] : null;
}

function isAllowedMeasurementUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'wss:' && (u.hostname === 'measurement-lab.org' || u.hostname.endsWith('.measurement-lab.org'));
  } catch {
    return false;
  }
}

/** Interpreta la respuesta JSON de Locate (función pura). */
export function parseLocateResponse(json) {
  const results = Array.isArray(json?.results) ? json.results : [];
  return results
    .map((r) => {
      const urls = r?.urls ?? {};
      const downloadUrl = urls[DOWNLOAD_KEY];
      const uploadUrl = urls[UPLOAD_KEY];
      if (typeof r?.machine !== 'string' || !isAllowedMeasurementUrl(downloadUrl) || !isAllowedMeasurementUrl(uploadUrl)) return null;
      return {
        machine: r.machine,
        site: siteOf(r.machine),
        city: typeof r.location?.city === 'string' ? r.location.city : null,
        country: typeof r.location?.country === 'string' ? r.location.country : null,
        downloadUrl,
        uploadUrl,
      };
    })
    .filter(Boolean);
}

/**
 * @param {object} o
 * @param {string} o.clientName
 * @param {string} o.clientVersion
 * @param {string} o.userAgent
 * @param {string} [o.site]       limitar a un sitio M-Lab
 * @param {AbortSignal} [o.signal]
 * @param {typeof fetch} [o.fetchImpl]
 */
export async function locateServers({ clientName, clientVersion, userAgent, site, signal, fetchImpl = fetch }) {
  const url = new URL(LOCATE_URL);
  url.searchParams.set('client_name', clientName);
  url.searchParams.set('client_version', clientVersion);
  if (site) url.searchParams.set('site', site);

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': userAgent }, signal: combined });
  } catch (err) {
    if (signal?.aborted) throw new VRaptorError(ErrorCode.CANCELLED);
    if (timeout.aborted) throw new VRaptorError(ErrorCode.TIMEOUT, { message: 'El servicio de localización de M-Lab no respondió a tiempo.' });
    throw new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'No se pudo contactar al servicio de localización de M-Lab.', detail: err?.cause?.code ?? err?.message, cause: err });
  }
  if (res.status !== 200) {
    throw new VRaptorError(ErrorCode.SERVER_UNREACHABLE, {
      message: res.status === 429 ? 'M-Lab limitó temporalmente las solicitudes. Intente más tarde.' : 'El servicio de localización de M-Lab no está disponible.',
      detail: `HTTP ${res.status}`,
    });
  }
  let json;
  try {
    json = await res.json();
  } catch {
    throw new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'Respuesta inválida del servicio de localización de M-Lab.', detail: 'JSON inválido' });
  }
  const servers = parseLocateResponse(json);
  if (servers.length === 0) {
    throw new VRaptorError(ErrorCode.SERVER_UNREACHABLE, { message: 'M-Lab no ofreció servidores de medición disponibles en este momento.', detail: 'sin resultados' });
  }
  return servers;
}
