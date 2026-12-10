/**
 * Valores permitidos del modelo de topología y segmentación (fase 12).
 *
 * Son los mismos que exigen las restricciones CHECK de la migración v4
 * (src/persistence/migrations.js). tests/unit/topology-schema.test.js verifica
 * que coincidan: si se agrega un valor aquí, hace falta una migración nueva.
 */

/** Origen de un dato (se muestra como etiqueta en la interfaz). */
export const ORIGINS = Object.freeze(['observed', 'inferred', 'user', 'proposed']);

/** Tipos de equipo. La clasificación siempre va acompañada de su confianza y evidencias. */
export const DEVICE_TYPES = Object.freeze(['router', 'switch', 'firewall', 'access-point', 'server', 'workstation', 'printer', 'ip-camera', 'voip-phone', 'iot', 'unknown']);

/** Certeza de una clasificación o de un hallazgo. */
export const CERTAINTY = Object.freeze(['confirmed', 'probable', 'possible', 'unverifiable']);

/** Criticidad que el usuario asigna a un equipo. */
export const CRITICALITY = Object.freeze(['critical', 'normal', 'low']);

/** Tipos de enlace entre equipos. Los propuestos viven en las propuestas, no en `links`. */
export const LINK_KINDS = Object.freeze(['physical', 'logical', 'inferred', 'unknown']);

/** Corridas: relevamiento o verificación de aislamiento (§3.6). */
export const RUN_KINDS = Object.freeze(['discovery', 'isolation']);
export const RUN_STATUS = Object.freeze(['completed', 'partial', 'failed', 'cancelled', 'timeout']);

/** Métodos de observación (de menor a mayor impacto). */
export const OBSERVATION_METHODS = Object.freeze(['interface', 'route', 'neighbor', 'icmp', 'tcp', 'dns']);

export const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low', 'info']);
export const FINDING_SCOPES = Object.freeze(['current', 'proposal']);
export const FINDING_STATUS = Object.freeze(['open', 'accepted', 'resolved', 'false-positive']);

export const ACTIVITY_ACTIONS = Object.freeze([
  'network-created',
  'network-updated',
  'network-deleted',
  'run-authorized',
  'run-finished',
  'proposal-version-created',
  'proposal-accepted',
  'plan-generated',
  'export',
]);

/** Perfiles de segmento iniciales (§3.5). Se cargan desde el código; el usuario puede editarlos. */
export const BUILTIN_PROFILE_KEYS = Object.freeze(['management', 'critical-servers', 'guests', 'users', 'infrastructure', 'iot', 'cctv', 'voip', 'lab', 'dmz']);

/** Límites del alcance del relevamiento (T-D4). */
export const SCOPE_LIMITS = Object.freeze({ warnAbove: 256, maxAddresses: 1024 });
