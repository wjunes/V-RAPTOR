/**
 * Canales del historial.
 *  history:list     { kind, filter: { from, to, status }, limit, offset } → { items, total }
 *  history:get      { kind, ids } → registros (para comparar)
 *  history:delete   { kind, ids } → { deleted }
 *  history:export   { kind, format, ids | null, filter | null } → { saved, fileName, count }
 * Fechas del filtro: instantes ISO 8601 UTC; `to` es exclusivo.
 */
import { arrayOf, integer, nullable, object, oneOf, optional, string } from '../../../core/validation.js';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const kind = oneOf(['internet', 'lan', 'diag']);
const status = oneOf(['completed', 'partial', 'failed', 'cancelled', 'timeout']);
const ids = arrayOf(integer({ min: 1, max: 2 ** 31 }), { minLength: 1, maxLength: 500 });
const filter = object({
  from: optional(nullable(string({ maxLength: 30, pattern: ISO }))),
  to: optional(nullable(string({ maxLength: 30, pattern: ISO }))),
  status: optional(nullable(status)),
});

export const VALIDATORS = Object.freeze({
  list: object({ kind, filter, limit: integer({ min: 1, max: 500 }), offset: integer({ min: 0, max: 10_000_000 }) }),
  get: object({ kind, ids: arrayOf(integer({ min: 1, max: 2 ** 31 }), { minLength: 1, maxLength: 5 }) }),
  delete: object({ kind, ids }),
  export: object({ kind, format: oneOf(['csv', 'csv-es', 'json', 'pdf']), ids: nullable(ids), filter: nullable(filter) }),
});

export function registerHistoryHandlers(router, service) {
  router.register('history:list', { validate: VALIDATORS.list, handler: ({ kind: k, filter: f, limit, offset }) => service.list(k, { ...f, limit, offset }) });
  router.register('history:get', { validate: VALIDATORS.get, handler: ({ kind: k, ids: i }) => service.getMany(k, i) });
  router.register('history:delete', { validate: VALIDATORS.delete, handler: ({ kind: k, ids: i }) => service.delete(k, i) });
  router.register('history:export', { validate: VALIDATORS.export, handler: (req) => service.export(req) });
}
