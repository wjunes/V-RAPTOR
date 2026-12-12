/**
 * Canales del informe para el cliente (fase 14, bloque 14.5):
 *  report:getContext      { networkId } → borrador u opciones por defecto, «Elaborado por», pruebas candidatas e informes generados
 *  report:listCandidates  { period } → pruebas de Internet, LAN y diagnósticos del período, para elegir
 *  report:saveDraft       { networkId, options, conclusions }
 *  report:preview         { networkId, options, conclusions } → bloques del informe (los mismos que el PDF)
 *  report:generate        { networkId, options, conclusions, format } → { saved, fileName, sha256 } (la ruta la elige el diálogo)
 *  report:listGenerated   { networkId }
 */
import { ErrorCode, VRaptorError } from '../../../core/errors.js';
import { arrayOf, boolean, integer, nullable, object, oneOf, string } from '../../../core/validation.js';
import { SECTION_KEYS } from '../../../services/report/client-report.js';

const id = integer({ min: 1 });
const ids = arrayOf(id, { maxLength: 500 });

/** Día 'AAAA-MM-DD' válido. */
function day(value, path) {
  const v = string({ minLength: 10, maxLength: 10, pattern: /^\d{4}-\d{2}-\d{2}$/ })(value, path);
  const d = new Date(`${v}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'La fecha no es válida.', detail: path });
  return v;
}

const period = (v, p) => {
  const r = object({ from: nullable(day), to: nullable(day) })(v, p);
  if (r.from && r.to && r.from > r.to) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: 'El comienzo del período es posterior al final.', detail: p });
  return r;
};

export const OPTIONS = object({
  sections: object(Object.fromEntries(SECTION_KEYS.map((k) => [k, boolean()]))),
  period,
  tests: object({ internet: ids, lan: ids, diag: ids }),
  anonymize: boolean(),
});
const conclusions = (v, p) => {
  const s = nullable(string({ maxLength: 10000 }))(v, p);
  return s === null || s.trim() === '' ? null : s;
};

export const VALIDATORS = Object.freeze({
  draft: object({ networkId: id, options: OPTIONS, conclusions }),
  generate: object({ networkId: id, options: OPTIONS, conclusions, format: oneOf(['pdf', 'markdown', 'json']) }),
  candidates: object({ period }),
});

export function registerReportHandlers(router, service) {
  router.register('report:getContext', { validate: object({ networkId: id }), handler: (input) => service.getContext(input) });
  router.register('report:listCandidates', { validate: VALIDATORS.candidates, handler: (input) => service.listCandidates(input) });
  router.register('report:saveDraft', { validate: VALIDATORS.draft, handler: (input) => service.saveDraft(input) });
  router.register('report:preview', { validate: VALIDATORS.draft, handler: (input) => service.preview(input) });
  router.register('report:generate', { validate: VALIDATORS.generate, handler: (input) => service.generate(input) });
  router.register('report:listGenerated', { validate: object({ networkId: id }), handler: (input) => service.listGenerated(input) });
}
