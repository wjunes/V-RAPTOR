/**
 * Valores permitidos del modelo de topología y segmentación (fase 12).
 *
 * Son los mismos que exigen las restricciones CHECK de las migraciones v4 y v5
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

/**
 * Corridas: relevamiento, verificación de aislamiento (§3.6), consulta SNMP (bloque 11, migración v5)
 * o consulta por API de los equipos (fase 15, bloque 15.9.1, migración v9).
 */
export const RUN_KINDS = Object.freeze(['discovery', 'isolation', 'snmp', 'api']);
export const RUN_STATUS = Object.freeze(['completed', 'partial', 'failed', 'cancelled', 'timeout']);

/** Métodos de observación (de menor a mayor impacto). */
/** `api` desde la migración v8 (fase 15): lecturas por la API de solo lectura de un fabricante. */
export const OBSERVATION_METHODS = Object.freeze(['interface', 'route', 'neighbor', 'icmp', 'tcp', 'dns', 'snmp', 'api']);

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
  'credential-created',
  'credential-updated',
  'credential-deleted',
  'baseline-approved',
  'baseline-removed',
  'schedule-created',
  'schedule-updated',
  'schedule-deleted',
  'run-skipped',
  // Fase 15 (migración v8): credenciales de API y huellas TLS aceptadas.
  'api-credential-created',
  'api-credential-updated',
  'api-credential-deleted',
  'tls-pin-accepted',
  'tls-pin-changed',
]);

/**
 * APIs de los equipos (fase 15, bloque 15.8.2): adaptadores que pueden tener credencial de API, los
 * de 1.7.0 (§7.2 y §7.3 de la especificación). Los tipos de autenticación están en API_AUTH_KINDS.
 */
export const API_ADAPTERS = Object.freeze(['juniper', 'fortinet']);

/**
 * Monitoreo (fase 13, migración v6). Tipos de cambio entre dos relevamientos (§3.1), estado de un
 * evento (§6) y de una programación (§5.2).
 */
export const CHANGE_KINDS = Object.freeze([
  'new',
  'returned',
  'missing',
  'ip-changed',
  'mac-changed',
  'name-changed',
  'ports-opened',
  'ports-closed',
  'type-changed',
  'snmp-name-changed',
  'snmp-location-changed',
  'snmp-vlan-changed',
  'snmp-link-added',
  'snmp-link-removed',
]);
/**
 * Tipos de cambio que solo muestra la comparación (fase 15, 15.6.4): salen de las lecturas SNMP de
 * los dos momentos y nunca se marcan para revisar, así que no generan avisos (`monitor_events` no
 * los admite). Se comparan al leer; no se guardan.
 */
export const SNMP_DETAIL_CHANGE_KINDS = Object.freeze(['snmp-identity-changed', 'snmp-interface-changed', 'snmp-trunk-vlans-changed', 'snmp-routes-changed']);
/** Todos los tipos de cambio de una comparación, en el orden en que se muestran. */
/** Igual, de las consultas por API de los dos momentos (fase 15, 15.10.3): las políticas de firewall. */
export const API_DETAIL_CHANGE_KINDS = Object.freeze(['api-policies-changed']);
export const COMPARISON_KINDS = Object.freeze([...CHANGE_KINDS, ...SNMP_DETAIL_CHANGE_KINDS, ...API_DETAIL_CHANGE_KINDS]);
export const EVENT_STATUS = Object.freeze(['new', 'reviewed', 'expected']);
export const SCHEDULE_STATUS = Object.freeze(['active', 'paused', 'expired']);
/** Límites de una programación (M-D3): intervalo mínimo y máximo en minutos y vigencia máxima en días. */
export const SCHEDULE_LIMITS = Object.freeze({ minIntervalMinutes: 60, maxIntervalMinutes: 7 * 24 * 60, maxValidityDays: 90 });

/**
 * Credenciales SNMP (bloque 11, migración v5). Sin SNMPv1 (S-D2). AES-192 no existe en el
 * motor criptográfico de Electron (BoringSSL). AES-256 en sus dos variantes de extensión de la
 * clave: Blumenthal (aes256b) y Reeder (aes256r).
 */
export const SNMP_VERSIONS = Object.freeze(['2c', '3']);
export const SNMP_LEVELS = Object.freeze(['noAuthNoPriv', 'authNoPriv', 'authPriv']);
export const SNMP_AUTH_PROTOCOLS = Object.freeze(['md5', 'sha', 'sha224', 'sha256', 'sha384', 'sha512']);
export const SNMP_PRIV_PROTOCOLS = Object.freeze(['des', 'aes128', 'aes256b', 'aes256r']);

/** Perfiles de segmento iniciales (§3.5). Se cargan desde el código; el usuario puede editarlos. */
export const BUILTIN_PROFILE_KEYS = Object.freeze(['management', 'critical-servers', 'guests', 'users', 'infrastructure', 'iot', 'cctv', 'voip', 'lab', 'dmz']);

/** Límites del alcance del relevamiento (T-D4). */
export const SCOPE_LIMITS = Object.freeze({ warnAbove: 256, maxAddresses: 1024 });

/**
 * Network Intelligence (fase 15, migración v8). Tipo de credencial de API (solo lectura) y estado
 * que el usuario da a una discrepancia entre fuentes (§8.3).
 */
export const API_AUTH_KINDS = Object.freeze(['token', 'basic']);
export const DISCREPANCY_STATUS = Object.freeze(['open', 'reviewed', 'expected', 'false-positive']);
