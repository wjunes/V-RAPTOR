/**
 * Números de empresa de IANA de los fabricantes con adaptador o con identificación en la fase 15
 * (bloque 15.3; especificación §5.1 y N-D9).
 *
 * Copiados del registro de IANA («Private Enterprise Numbers»,
 * https://www.iana.org/assignments/enterprise-numbers.txt) en su versión del **2026-12-12**,
 * consultada el 2026-12-13. No es un archivo completo de fabricantes: para el resto, el número de
 * empresa se sigue mostrando como número (T-D2).
 *
 * - `iana`: el nombre tal como figura en el registro.
 * - `vendor`: el nombre que muestra la app.
 * - `pattern`: cómo reconocer al mismo fabricante en un texto del equipo (entPhysicalMfgName),
 *   para no informar como distinto «Juniper Networks» frente a «Juniper Networks, Inc.».
 *
 * Algunos equipos informan el número de empresa del fabricante del chip y no el de la marca (por
 * ejemplo, Broadcom, 4413, en switches de varias marcas). Por eso Broadcom no está: atribuirle el
 * equipo sería un error. Esos equipos los reconoce el adaptador por otras fuentes (15.5).
 */

export const ENTERPRISES_REGISTRY_DATE = '2026-12-12';

export const ENTERPRISES = Object.freeze({
  9: Object.freeze({ iana: 'ciscoSystems', vendor: 'Cisco', pattern: /cisco/i }),
  11: Object.freeze({ iana: 'Hewlett-Packard', vendor: 'HP', pattern: /hewlett|\bhpe?\b|aruba|procurve/i }),
  2636: Object.freeze({ iana: 'Juniper Networks, Inc.', vendor: 'Juniper Networks', pattern: /juniper/i }),
  11863: Object.freeze({ iana: 'TP-Link Systems Inc.', vendor: 'TP-Link', pattern: /tp-?link|omada/i }),
  12356: Object.freeze({ iana: 'Fortinet, Inc.', vendor: 'Fortinet', pattern: /fortinet/i }),
  14823: Object.freeze({ iana: 'Aruba, a Hewlett Packard Enterprise company', vendor: 'Aruba (HPE)', pattern: /aruba|hewlett|\bhpe\b/i }),
  14988: Object.freeze({ iana: 'MikroTik', vendor: 'MikroTik', pattern: /mikrotik|routerboard/i }),
  41112: Object.freeze({ iana: 'Ubiquiti Networks, Inc.', vendor: 'Ubiquiti', pattern: /ubiquiti|\bubnt\b/i }),
  47196: Object.freeze({ iana: 'Hewlett Packard Enterprise', vendor: 'Hewlett Packard Enterprise', pattern: /hewlett|\bhpe\b|aruba/i }),
});

/** Fabricante de un número de empresa, o null si no está en la tabla. */
export const vendorByEnterprise = (n) => (Number.isInteger(n) ? (ENTERPRISES[n] ?? null) : null);
