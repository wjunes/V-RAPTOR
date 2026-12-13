/**
 * Adaptador SNMP genérico (fase 15, bloque 15.1): MIB estándar, para cualquier fabricante.
 *
 * Es la lectura de 1.3.0 (services/snmp/mibs.js) sin cambios: los escalares y las tablas
 * estándar las lee el núcleo para todos los equipos, y este adaptador las interpreta. Aplica
 * siempre, con el puntaje más bajo, y es el respaldo cuando el adaptador de un fabricante falla.
 */
import { interpret } from '../../snmp/mibs.js';

export const genericSnmp = Object.freeze({
  id: 'generic-snmp',
  vendor: 'Cualquiera',
  name: 'SNMP genérico (MIB estándar)',
  version: 1,
  match: () => ({ score: 0, reason: 'MIB estándar: aplica a cualquier equipo con SNMP.' }),
  // Las estándar las lee el núcleo (SCALARS y TABLES de mibs.js); el genérico no suma nada.
  snmp: Object.freeze({ scalars: Object.freeze({}), tables: Object.freeze([]) }),
  normalize: (raw) => interpret(raw),
});
