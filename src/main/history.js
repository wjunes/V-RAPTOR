/**
 * Servicio de historial: consulta, eliminación y exportación.
 *
 * La ruta del archivo exportado la elige el usuario en el diálogo nativo de Windows
 * (inyectado); la interfaz nunca envía rutas. El PDF se genera con printToPDF de Electron
 * (inyectado como renderPdf).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ErrorCode, VRaptorError } from '../core/errors.js';
import { renderReportHtml, suggestedFileName, toCsv, toJson } from '../reports/export.js';

const MAX_EXPORT = 10000;

export function createHistoryService({ repo, chooseSavePath, renderPdf, appVersion, logoDataUri = null, now = () => new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }) {
  function records(kind, { ids, filter }) {
    const list = ids?.length ? repo.getMany(kind, ids) : repo.all(kind, filter ?? {});
    if (list.length > MAX_EXPORT) throw new VRaptorError(ErrorCode.INVALID_ARG, { message: `Demasiados registros para exportar (${list.length}). Acote el período.` });
    return list;
  }

  return {
    list: (kind, filter) => repo.list(kind, filter),
    getMany: (kind, ids) => repo.getMany(kind, ids),
    delete: (kind, ids) => ({ deleted: repo.deleteMany(kind, ids) }),

    /**
     * @param {{ kind: string, format: 'csv'|'csv-es'|'json'|'pdf', ids?: number[]|null, filter?: object|null }} req
     * @returns {Promise<{ saved: boolean, fileName?: string, count?: number }>}
     */
    async export({ kind, format, ids = null, filter = null }) {
      const list = records(kind, { ids, filter });
      const exportedAt = now().toISOString();
      const meta = { appVersion, exportedAt, filter: ids?.length ? { ids } : filter, timeZone, logoDataUri };

      const target = await chooseSavePath({ defaultName: suggestedFileName(kind, format, now()), format });
      if (!target) return { saved: false };

      let data;
      if (format === 'json') data = toJson(kind, list, meta);
      else if (format === 'pdf') data = await renderPdf(renderReportHtml(kind, list, meta));
      else data = toCsv(kind, list, { variant: format, timeZone });

      try {
        await writeFile(target, data);
      } catch (err) {
        throw new VRaptorError(ErrorCode.PERMISSION, { message: 'No se pudo guardar el archivo en la ubicación elegida.', detail: err?.code, cause: err });
      }
      return { saved: true, fileName: path.basename(target), count: list.length };
    },
  };
}
