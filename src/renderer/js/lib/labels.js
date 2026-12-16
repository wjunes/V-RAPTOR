/**
 * Textos y tonos para los valores normalizados de la información de red. Sin DOM.
 */
export const CONNECTION_TYPE = Object.freeze({
  wifi: 'Wi-Fi',
  ethernet: 'Ethernet',
  bluetooth: 'Bluetooth',
  mobile: 'Banda ancha móvil',
  virtual: 'Virtual',
  other: 'Otro',
});

/** [texto, tono] */
export const ADAPTER_STATUS = Object.freeze({
  up: ['Conectado', 'ok'],
  disconnected: ['Desconectado', 'neutral'],
  disabled: ['Deshabilitado', 'neutral'],
  'not-present': ['No presente', 'neutral'],
  down: ['Inactivo', 'warn'],
});

/** Conectividad según el sistema (Windows: NCSI; Linux: NetworkManager). [texto, tono] */
export const OS_CONNECTIVITY = Object.freeze({
  internet: ['Internet', 'ok'],
  portal: ['Portal cautivo', 'warn'], // solo NetworkManager
  'local-network': ['Solo red local', 'warn'],
  subnet: ['Solo subred', 'warn'],
  'no-traffic': ['Sin tráfico', 'danger'],
  disconnected: ['Desconectado', 'danger'],
});

/** Comprobación medida por V-RAPTOR. [texto, tono] */
export const INTERNET_STATUS = Object.freeze({
  online: ['Conectado', 'ok'],
  'dns-failure': ['Falla DNS', 'warn'],
  restricted: ['Restringido', 'warn'],
  offline: ['Sin conexión', 'danger'],
});

export const ADDRESS_ORIGIN = Object.freeze({
  dhcp: 'DHCP',
  manual: 'Manual',
  'router-advertisement': 'Autoconfiguración (RA)',
  'well-known': 'Automática',
  other: 'Otro',
});

export const NETWORK_CATEGORY = Object.freeze({ public: 'Pública', private: 'Privada', domain: 'Dominio' });

export const TCP_OUTCOME = Object.freeze({
  connected: 'conectado',
  refused: 'rechazado',
  timeout: 'sin respuesta',
  unreachable: 'inalcanzable',
  error: 'error',
});

/** Estado de una prueba de Internet. [texto, tono] */
export const TEST_STATUS = Object.freeze({
  completed: ['Completa', 'ok'],
  partial: ['Parcial', 'warn'],
  failed: ['Fallida', 'danger'],
  cancelled: ['Cancelada', 'neutral'],
  timeout: ['Tiempo agotado', 'danger'],
});

export const LAN_DIRECTION = Object.freeze({
  upload: 'Este equipo envía',
  download: 'Este equipo recibe (-R)',
});

export const LAN_ROLE = Object.freeze({ client: 'Cliente', server: 'Servidor' });

export const TEST_PHASES = Object.freeze([
  ['locate', 'Localizar servidor'],
  ['latency', 'Latencia en reposo'],
  ['download', 'Descarga'],
  ['upload', 'Subida'],
]);

/* ---------- Topología y segmentación (fase 12) ---------- */

export const DEVICE_TYPE = Object.freeze({
  router: 'Router',
  switch: 'Switch',
  firewall: 'Firewall',
  'access-point': 'Punto de acceso',
  server: 'Servidor',
  workstation: 'Estación de trabajo',
  printer: 'Impresora',
  'ip-camera': 'Cámara IP',
  'voip-phone': 'Teléfono IP',
  iot: 'Dispositivo IoT',
  unknown: 'Desconocido',
});

/** Certeza de una clasificación o hallazgo. [texto, tono] */
export const CERTAINTY = Object.freeze({
  confirmed: ['Confirmado', 'ok'],
  probable: ['Probable', 'ok'],
  possible: ['Posible', 'warn'],
  unverifiable: ['No verificable', 'neutral'],
  inferred: ['Inferido', 'warn'],
});

/** Tipos de enlace del mapa (fase 12, §3.3). */
export const LINK_KIND = Object.freeze({
  physical: 'Físico confirmado',
  'physical-probable': 'Físico probable',
  logical: 'Lógico confirmado',
  inferred: 'Inferido',
  unknown: 'Desconocido',
  proposed: 'Propuesto',
});

export const DISCOVERY_STAGE = Object.freeze({
  passive: 'Lectura pasiva: interfaces, rutas y tabla de vecinos',
  icmp: 'Ping (ICMP), un eco por dirección',
  neighbors: 'Segunda lectura de la tabla de vecinos',
  tcp: 'Conexión TCP a puertos conocidos',
  dns: 'Nombres por DNS inverso',
});

export const NEIGHBOR_STATE = Object.freeze({
  reachable: 'Alcanzable',
  stale: 'Sin confirmar recientemente',
  delay: 'Verificando',
  probe: 'Verificando',
  permanent: 'Estática',
});

/**
 * Puertos abiertos de un equipo. Si la corrida de origen no completó la etapa TCP, una lista
 * vacía no significa "sin puertos abiertos" (fase 12, bloque 10). Devuelve null si no hay nada que mostrar.
 */
export function portsText(items, tcpProbed) {
  if (tcpProbed === false) return items.length ? `${items.join(', ')} (prueba incompleta)` : 'No probados';
  return items.length ? items.join(', ') : null;
}

export function labelOf(table, key) {
  const v = table[key];
  return Array.isArray(v) ? v[0] : (v ?? String(key));
}

export function toneOf(table, key) {
  const v = table[key];
  return Array.isArray(v) ? v[1] : 'neutral';
}

/** Interfaz principal del snapshot, o null. */
export function primaryAdapter(snapshot) {
  return snapshot?.adapters?.find((a) => a.index === snapshot.primaryIndex) ?? null;
}

/** Criticidad de un equipo (la indica el usuario). [texto, tono] */
export const CRITICALITY = Object.freeze({
  critical: ['Crítico', 'danger'],
  normal: ['Normal', 'neutral'],
  low: ['Baja', 'neutral'],
});

/** Origen de un segmento (fase 12, §3.4). */
export const SEGMENT_ORIGIN = Object.freeze({
  observed: 'Observado',
  user: 'Declarado por el usuario',
});


/** Nivel de confianza de un perfil de segmento (fase 12, §3.5). */
export const TRUST_LEVEL = Object.freeze({
  untrusted: 'No confiable',
  restricted: 'Restringido',
  internal: 'Interno',
  critical: 'Crítico',
  management: 'Gestión',
});

/** Severidad de un hallazgo de seguridad (fase 12, §3.6). [texto, tono] */
export const SEVERITY = Object.freeze({
  critical: ['Crítica', 'danger'],
  high: ['Alta', 'danger'],
  medium: ['Media', 'warn'],
  low: ['Baja', 'neutral'],
  info: ['Informativa', 'neutral'],
});

/** Estado que el usuario asigna a un hallazgo. */
export const FINDING_STATUS = Object.freeze({
  open: 'Abierto',
  accepted: 'Riesgo aceptado',
  resolved: 'Resuelto',
  'false-positive': 'Falso positivo',
});

/** Confianza del segmento desde el que se verifica el aislamiento. */
export const ISOLATION_TRUST = Object.freeze({
  untrusted: 'No confiable (invitados)',
  restricted: 'Restringido (IoT, cámaras)',
  internal: 'Interno (usuarios)',
});

/** Áreas de las verificaciones y del impacto de una simulación (fase 12, §3.7). Igual que SIMULATION_AREAS en services/topology/simulation.js. */
export const SIMULATION_AREA = Object.freeze({
  vlan: 'Conflictos de VLAN',
  overlap: 'Solapamientos',
  gateway: 'Gateways',
  'no-exit': 'Segmentos sin salida',
  rules: 'Reglas',
  'critical-unassigned': 'Equipos críticos sin asignar',
  dependencies: 'Dependencias de servicios',
  addressing: 'Direccionamiento',
  other: 'Otros errores del plan',
  dhcp: 'DHCP',
  'dns-ad': 'DNS y Active Directory',
  voip: 'VoIP',
  cctv: 'Cámaras y NVR',
  control: 'Sistemas de control',
  'remote-admin': 'Administración remota',
  'switch-ports': 'Puertos de switch',
});

/** Resultado de una conexión TCP de la verificación de aislamiento. [texto, tono] */
export const ISOLATION_OUTCOME = Object.freeze({
  connected: ['Abierto', 'danger'],
  refused: ['Cerrado (respondió)', 'warn'],
  timeout: ['Sin respuesta', 'ok'],
  unreachable: ['Inalcanzable', 'ok'],
  error: ['Error', 'neutral'],
});

/* ---------- SNMP (fase 12, bloque 11) ---------- */

export const SNMP_VERSION = Object.freeze({ '2c': 'SNMPv2c', 3: 'SNMPv3' });

/** APIs de los equipos (fase 15, bloque 15.8.2). Valores de src/core/topology-model.js. */
export const API_ADAPTER = Object.freeze({ juniper: 'Juniper Junos (API REST)', fortinet: 'Fortinet FortiOS (API REST)' });
export const API_AUTH_KIND = Object.freeze({ token: 'Token', basic: 'Usuario y contraseña' });
/** Puerto HTTPS de la API por omisión de cada adaptador (copia de `api.defaultPort`; lo verifica una prueba). */
export const API_DEFAULT_PORT = Object.freeze({ juniper: 3443, fortinet: 443 });
/** Estado de cada ruta de una consulta por API (15.9.1, `routeStatus`). */
export const API_ROUTE_STATUS = Object.freeze({
  ok: ['Leída', 'ok'],
  error: ['Error', 'danger'],
  unrecognized: ['Respuesta no reconocida', 'warn'],
  'unsupported-version': ['No soportada en esta versión', 'neutral'],
  'not-read': ['No se pidió', 'neutral'],
});
/** Motivos de la consulta por API (los del cliente HTTPS y los de la corrida, en el proceso principal). */
export const API_REASON = Object.freeze({
  invalid: 'Datos no válidos',
  'route-not-declared': 'Ruta no declarada por el adaptador',
  'tls-not-pinned': 'Sin huella aceptada: no se envió nada',
  'tls-pin-mismatch': 'El certificado no es el aceptado: no se envió nada',
  'tls-expired': 'Certificado vencido: no se envió nada',
  'tls-error': 'Error de TLS',
  connection: 'No se pudo conectar',
  timeout: 'Sin respuesta (tiempo de espera)',
  unauthorized: 'Credencial rechazada',
  forbidden: 'Sin permiso para esa ruta',
  'not-found': 'No soportada (404)',
  redirect: 'Redirección (no se sigue)',
  'http-status': 'Código HTTP inesperado',
  'too-large': 'Respuesta demasiado grande',
  'not-json': 'La respuesta no es JSON',
  cancelled: 'Cancelado',
  aborted: 'Cancelado',
  closed: 'El equipo cerró la conexión',
  'normalize-failed': 'El adaptador no pudo interpretar lo leído',
  'some-routes-failed': 'Algunas rutas no se leyeron',
  internal: 'Error interno',
});
/** Pasos del progreso de una consulta por API. */
export const API_STEP = Object.freeze({ start: 'conectando', route: 'leyendo' });
/** Comparación del certificado leído con la huella aceptada. */
export const TLS_PIN_STATUS = Object.freeze({ new: 'Sin huella aceptada', same: 'Coincide con la aceptada', changed: 'Distinta de la aceptada' });
export const SNMP_LEVEL = Object.freeze({ noAuthNoPriv: 'Sin autenticación ni cifrado', authNoPriv: 'Autenticación, sin cifrado', authPriv: 'Autenticación y cifrado' });
export const SNMP_AUTH = Object.freeze({ md5: 'MD5', sha: 'SHA-1', sha224: 'SHA-224', sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' });
export const SNMP_PRIV = Object.freeze({ des: 'DES', aes128: 'AES-128', aes256b: 'AES-256 (Blumenthal)', aes256r: 'AES-256 (Reeder)' });

/** Estado de un equipo leído y de cada tabla. */
export const SNMP_STATUS = Object.freeze({
  ok: ['Leído', 'ok'],
  partial: ['Parcial', 'warn'],
  failed: ['Falló', 'danger'],
  cancelled: ['Cancelado', 'neutral'],
  unavailable: ['No disponible', 'neutral'],
  truncated: ['Incompleta (límite)', 'warn'],
  error: ['Error', 'danger'],
  skipped: ['No leída', 'neutral'],
});

export const SNMP_REASON = Object.freeze({
  invalid: 'Datos no válidos',
  timeout: 'Sin respuesta (tiempo de espera)',
  auth: 'Credencial rechazada',
  'agent-error': 'Error del agente',
  protocol: 'Respuesta no válida',
  socket: 'Error de red',
  aborted: 'Cancelado',
  closed: 'Sesión cerrada',
  limit: 'Límite de valores',
  unresponsive: 'Dejó de responder',
  'not-needed': 'No hacía falta',
  'too-large': 'Demasiadas filas: no se lee',
  'contexts-failed': 'El adaptador no pudo planificar las lecturas por VLAN',
  internal: 'Error interno',
});

/** Pasos de la lectura: las claves de las tablas que se leen (las mismas del proceso principal). */
export const SNMP_STEP = Object.freeze({
  start: 'Conectando',
  system: 'Sistema (SNMPv2-MIB)',
  ifTable: 'Interfaces',
  ifXTable: 'Interfaces (nombres y velocidad)',
  ifHCCounters: 'Contadores de 64 bits',
  ifCounters: 'Contadores de 32 bits',
  ifStackTable: 'Interfaces lógicas y físicas',
  dot3StatsTable: 'Dúplex (EtherLike-MIB)',
  ipAddressTable: 'Direcciones IP',
  ipAddrTable: 'Direcciones IP (tabla antigua)',
  ipNetToPhysicalTable: 'Tabla ARP',
  ipNetToMediaTable: 'Tabla ARP (tabla antigua)',
  dot1dBasePortTable: 'Puertos de bridge',
  dot1qVlanStaticTable: 'VLAN',
  dot1qVlanCurrentTable: 'VLAN en uso',
  dot1qPortVlanTable: 'VLAN nativa de cada puerto',
  dot1qTpFdbTable: 'Tabla de reenvío (Q-BRIDGE)',
  dot1dTpFdbTable: 'Tabla de reenvío (BRIDGE)',
  lldpLocPortTable: 'Puertos LLDP',
  lldpPortConfigTable: 'Configuración LLDP de los puertos',
  lldpRemTable: 'Vecinos LLDP',
  lldpRemManAddrTable: 'Direcciones de los vecinos LLDP',
  cdpCacheTable: 'Vecinos CDP',
  entPhysicalTable: 'Modelo y número de serie (ENTITY-MIB)',
  inetCidrRouteTable: 'Rutas',
  ipCidrRouteTable: 'Rutas (tabla antigua)',
  // Tablas de los adaptadores de fabricante (15.5).
  vlanContexts: 'Tablas por VLAN (contextos)',
  ciscoVtpVlanTable: 'VLAN (CISCO-VTP-MIB)',
  ciscoVlanTrunkPortTable: 'Troncales (CISCO-VTP-MIB)',
  ciscoVmMembershipTable: 'VLAN de acceso (CISCO-VLAN-MEMBERSHIP-MIB)',
  mikrotikNeighborTable: 'Vecinos (MIKROTIK-MIB)',
});

/** Monitoreo (fase 13): tipo de cambio entre dos relevamientos y estado de un evento. */
export const CHANGE_KIND = Object.freeze({
  new: 'Equipo nuevo',
  returned: 'Volvió a aparecer',
  missing: 'No respondió',
  'ip-changed': 'Cambió de IP',
  'mac-changed': 'Otra MAC en la IP',
  'name-changed': 'Otro nombre DNS',
  'ports-opened': 'Puertos abiertos nuevos',
  'ports-closed': 'Puertos que se cerraron',
  'type-changed': 'Otro tipo estimado',
  'snmp-name-changed': 'Otro nombre de sistema (SNMP)',
  'snmp-location-changed': 'Otro puerto de switch (SNMP)',
  'snmp-vlan-changed': 'Otra VLAN (SNMP)',
  'snmp-link-added': 'Enlace LLDP/CDP nuevo',
  'snmp-link-removed': 'Enlace LLDP/CDP que ya no se informa',
  'snmp-identity-changed': 'Otro modelo, firmware o sistema (SNMP)',
  'snmp-interface-changed': 'Interfaces con otro estado o modo (SNMP)',
  'snmp-trunk-vlans-changed': 'Otras VLAN en un troncal (SNMP)',
  'snmp-routes-changed': 'Rutas distintas (SNMP)',
  'api-policies-changed': 'Políticas de firewall distintas (API)',
});
export const EVENT_STATUS = Object.freeze({
  new: ['Nuevo', 'warn'],
  reviewed: ['Revisado', 'neutral'],
  expected: ['Esperado', 'ok'],
});

/** Estado de una programación de relevamientos (fase 13.4). */
export const SCHEDULE_STATUS = Object.freeze({
  active: ['Activa', 'ok'],
  paused: ['Pausada', 'neutral'],
  expired: ['Vencida', 'warn'],
});

/* ---------- Network Intelligence (fase 15, bloque 15.6) ---------- */

/** Clase de evidencia de un enlace (§8.1). */
export const EVIDENCE_CLASS = Object.freeze({
  corroborated: ['Corroborado', 'ok'],
  confirmed: ['Confirmado', 'ok'],
  inferred: ['Inferido', 'warn'],
  unknown: ['Desconocido', 'neutral'],
});

/** Tipo de enlace (§8.2). */
export const LINK_TYPE = Object.freeze({
  'switch-switch': 'Entre switches',
  router: 'De router',
  firewall: 'De firewall',
  'access-point': 'De punto de acceso',
  'end-device': 'Hacia un equipo final',
  other: 'Otro',
});

/** Capacidades del perfil (services/intel/capabilities.js). */
export const CAPABILITY = Object.freeze({
  snmp: 'SNMP',
  lldp: 'LLDP',
  cdp: 'CDP',
  api: 'API del fabricante',
  interfaces: 'Interfaces',
  vlans: 'VLAN',
  fdb: 'Tablas MAC',
  arp: 'ARP',
  routes: 'Rutas',
  firewall: 'Zonas y políticas de firewall',
});

export const CAPABILITY_STATE = Object.freeze({
  verified: ['Disponible y verificada', 'ok'],
  unverified: ['Disponible, no verificada', 'neutral'],
  unsupported: ['No soportada', 'neutral'],
  disabled: ['No habilitada', 'warn'],
  'no-credentials': ['Sin credenciales', 'neutral'],
  unreachable: ['No accesible', 'warn'],
  unknown: ['Desconocida', 'neutral'],
});

/** Clase de una interfaz (services/intel/interfaces.js). */
export const INTERFACE_CLASS = Object.freeze({
  physical: 'Física',
  logical: 'Lógica',
  loopback: 'Loopback',
  virtual: 'Virtual',
  vlan: 'VLAN',
  aggregate: 'Agregado',
  tunnel: 'Túnel',
  bridge: 'Bridge',
  other: 'Otra',
});

/** Modo de una interfaz (services/intel/vlans.js). */
export const PORT_MODE = Object.freeze({ access: 'Acceso', trunk: 'Troncal', routed: 'Enrutada', unknown: 'Desconocido' });

/** Campos de identificación (services/intel/identify.js). */
export const IDENTITY_FIELD = Object.freeze({ vendor: 'Fabricante', model: 'Modelo', firmware: 'Firmware', os: 'Sistema', serial: 'Número de serie' });

/** Acción de una política de firewall (services/intel/firewall.js, 15.10.1). [texto, tono] */
export const FW_ACTION = Object.freeze({ permit: ['Acepta', 'warn'], deny: ['Deniega', 'ok'] });

/** Evaluación de una política (F-D2). [texto, tono] */
export const FW_EVALUATION = Object.freeze({ evaluated: ['Evaluada', 'ok'], manual: ['Revisar a mano', 'warn'] });

/** Aspectos de una política que quedan sin evaluar (UNEVALUATED de services/intel/firewall.js). */
export const FW_UNEVALUATED = Object.freeze({
  sources: 'objetos de dirección de origen',
  destinations: 'objetos de dirección de destino',
  services: 'objetos de servicio',
  nat: 'NAT',
  action: 'acción que no es aceptar ni denegar',
  zones: 'zonas sin segmento conocido',
});

/** Resultado del aislamiento de invitados (GUEST_RESULTS de services/topology/guest-isolation.js, F-D5). [texto, tono] */
export const GUEST_RESULT = Object.freeze({
  'not-isolated': ['No aislado (verificado)', 'danger'],
  mismatch: ['La configuración y la prueba no coinciden', 'warn'],
  'config-allows': ['La configuración permite acceso interno, sin prueba', 'danger'],
  'config-compatible': ['Configuración compatible con aislamiento, sin prueba', 'warn'],
  isolated: ['Aislado para lo probado (verificado)', 'ok'],
  'no-data': ['Sin datos', 'neutral'],
});

/** Tipos de discrepancia (§8.3). */
export const DISCREPANCY_KIND = Object.freeze({
  'neighbor-port-mismatch': 'Vecino y tabla de reenvío en puertos distintos',
  'identity-mismatch': 'Identificación distinta entre fuentes',
  'link-speed-mismatch': 'Velocidad distinta en las dos puntas',
  'native-vlan-mismatch': 'VLAN nativa distinta en las dos puntas',
  'allowed-vlans-mismatch': 'VLAN permitidas distintas en las dos puntas',
  'neighbor-name-mismatch': 'Nombre del vecino distinto del inventario',
});

/** Estado que el usuario da a una discrepancia. */
export const DISCREPANCY_STATUS = Object.freeze({
  open: ['Abierta', 'warn'],
  reviewed: ['Revisada', 'neutral'],
  expected: ['Esperada', 'ok'],
  'false-positive': ['Falsa', 'neutral'],
});

/** Fuente de una evidencia de enlace. */
export const EVIDENCE_SOURCE = Object.freeze({ lldp: 'LLDP', cdp: 'CDP', fdb: 'Tabla de reenvío', arp: 'ARP', api: 'API', route: 'Rutas', user: 'Usuario', discovery: 'Relevamiento' });
