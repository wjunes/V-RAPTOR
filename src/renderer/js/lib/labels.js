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
