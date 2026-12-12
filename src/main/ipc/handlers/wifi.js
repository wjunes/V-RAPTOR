/**
 * Canales Wi-Fi (fase 14). Solo lectura de la radio: nada de esto cambia un punto de acceso.
 *  wifi:getState       escaneo en curso y últimos escaneos
 *  wifi:scan           { networkId|null, location|null } → { jobId }
 *  wifi:cancel         { jobId }
 *  wifi:listScans      { networkId?: number|null, limit? } (sin networkId: todos; null: los sin red)
 *  wifi:getScan        { scanId } → escaneo y lo visto
 *  wifi:deleteScan     { scanId }
 *  wifi:listLocations  { networkId } → puntos de medición usados
 *  wifi:listSsids · wifi:addSsid { networkId, ssid, guest, note } · wifi:updateSsid { ssidId, guest?, note? } · wifi:removeSsid { ssidId }
 *  wifi:listApprovals · wifi:approveBssid { networkId, bssid, ssid, note } · wifi:removeApproval { approvalId }
 *  wifi:analysis       { networkId|null, scanId|null } → análisis derivado (14.3; uno de los dos)
 *  wifi:exportScan     { scanId, format, anonymize } · wifi:exportCoverage { networkId, format, anonymize }
 *                      (14.4; la ruta la elige el proceso principal con el diálogo)
 * Eventos: 'wifi:event' (ver preload).
 */
import { ErrorCode, VRaptorError } from '../../../core/errors.js';
import { boolean, integer, none, nullable, object, oneOf, optional, string } from '../../../core/validation.js';

const id = integer({ min: 1 });
const jobId = string({ minLength: 36, maxLength: 36, pattern: /^[0-9a-f-]{36}$/ });
const note = nullable(string({ maxLength: 500 }));
export const EXPORT_FORMATS = Object.freeze(['csv', 'csv-es', 'json', 'pdf', 'markdown']);

/** Punto de medición: texto libre de 1 a 80 caracteres, sin espacios a los lados. */
function location(value, path) {
  const v = string({ maxLength: 80 })(value, path).trim();
  if (v === '') throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique un nombre para el punto de medición o déjelo vacío.', detail: path });
  return v;
}

/** SSID: de 1 a 32 bytes en UTF-8 (IEEE 802.11), sin caracteres de control. */
function ssid(value, path) {
  const v = string({ minLength: 1, maxLength: 32 })(value, path);
  if (Buffer.byteLength(v, 'utf8') > 32 || /[\u0000-\u001f\u007f]/.test(v)) {
    throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Un SSID tiene como máximo 32 bytes y no lleva caracteres de control.', detail: path });
  }
  return v;
}

/** BSSID en el formato que guarda la app: AA:BB:CC:DD:EE:FF (se aceptan minúsculas y guiones). */
function bssid(value, path) {
  const v = string({ minLength: 17, maxLength: 17 })(value, path).toUpperCase().replace(/-/g, ':');
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(v)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El BSSID no tiene un formato válido.', detail: path });
  return v;
}

export const VALIDATORS = Object.freeze({
  scan: object({ networkId: nullable(id), location: nullable(location) }),
  listScans: (v, p) => object({ networkId: optional(nullable(id)), limit: optional(integer({ min: 1, max: 500 })) })(v ?? {}, p),
  addSsid: object({ networkId: id, ssid, guest: boolean(), note }),
  updateSsid: object({ ssidId: id, guest: optional(boolean()), note: optional(note) }),
  approveBssid: object({ networkId: id, bssid, ssid: nullable(ssid), note }),
  analysis: (v, p) => {
    const r = object({ networkId: nullable(id), scanId: nullable(id) })(v, p);
    if ((r.networkId === null) === (r.scanId === null)) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'Indique una red o un escaneo, no los dos.', detail: p });
    return r;
  },
  exportScan: object({ scanId: id, format: oneOf(EXPORT_FORMATS), anonymize: boolean() }),
  exportCoverage: object({ networkId: id, format: oneOf(EXPORT_FORMATS), anonymize: boolean() }),
});

export function registerWifiHandlers(router, service) {
  router.register('wifi:getState', { validate: none(), handler: () => service.getState() });
  router.register('wifi:scan', { validate: VALIDATORS.scan, handler: (input) => service.scan(input) });
  router.register('wifi:cancel', { validate: object({ jobId }), handler: (input) => service.cancel(input.jobId) });
  router.register('wifi:listScans', { validate: VALIDATORS.listScans, handler: (input) => service.listScans(input) });
  router.register('wifi:getScan', { validate: object({ scanId: id }), handler: (input) => service.getScan(input) });
  router.register('wifi:deleteScan', { validate: object({ scanId: id }), handler: (input) => service.deleteScan(input) });
  router.register('wifi:listLocations', { validate: object({ networkId: id }), handler: (input) => service.listLocations(input) });
  router.register('wifi:listSsids', { validate: object({ networkId: id }), handler: (input) => service.listSsids(input) });
  router.register('wifi:addSsid', { validate: VALIDATORS.addSsid, handler: (input) => service.addSsid(input) });
  router.register('wifi:updateSsid', { validate: VALIDATORS.updateSsid, handler: (input) => service.updateSsid(input) });
  router.register('wifi:removeSsid', { validate: object({ ssidId: id }), handler: (input) => service.removeSsid(input) });
  router.register('wifi:listApprovals', { validate: object({ networkId: id }), handler: (input) => service.listApprovals(input) });
  router.register('wifi:approveBssid', { validate: VALIDATORS.approveBssid, handler: (input) => service.approveBssid(input) });
  router.register('wifi:removeApproval', { validate: object({ approvalId: id }), handler: (input) => service.removeApproval(input) });
  router.register('wifi:analysis', { validate: VALIDATORS.analysis, handler: (input) => service.analysis(input) });
  router.register('wifi:exportScan', { validate: VALIDATORS.exportScan, handler: (input) => service.exportScan(input) });
  router.register('wifi:exportCoverage', { validate: VALIDATORS.exportCoverage, handler: (input) => service.exportCoverage(input) });
}
