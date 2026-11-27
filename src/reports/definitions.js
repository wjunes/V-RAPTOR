/**
 * Definición de los informes: columnas por tipo de prueba y limitaciones de cada medición.
 * Las limitaciones se incluyen en los informes JSON y PDF (especificación §5.8).
 */
import { osTexts } from '../renderer/js/lib/platform.js';

const OS = osTexts(process.platform);

export const KIND_TITLE = Object.freeze({
  internet: 'Pruebas de Internet',
  lan: 'Pruebas de red local (iperf3)',
  diag: 'Diagnósticos de conectividad',
});

const STATUS = { completed: 'Completa', partial: 'Parcial', failed: 'Fallida', cancelled: 'Cancelada', timeout: 'Tiempo agotado' };
const OUTCOME = { ok: 'Correcto', warn: 'Advertencia', fail: 'Falla' };
const TOOL = { guided: 'Diagnóstico guiado', ping: 'Ping', traceroute: 'Traceroute', dns: 'DNS', tcp: 'Conexión TCP', http: 'HTTP(S)' };
const DIRECTION = { upload: 'Este equipo envía', download: 'Este equipo recibe' };
const ROLE = { client: 'Cliente', server: 'Servidor' };

/**
 * Columna: [encabezado, función que obtiene el valor, tipo].
 * Tipos: 'date' (ISO 8601), 'num' (número o null), 'text'.
 */
export const COLUMNS = Object.freeze({
  internet: [
    ['Fecha', (r) => r.startedAt, 'date'],
    ['Estado', (r) => STATUS[r.status] ?? r.status, 'text'],
    ['Servidor', (r) => r.serverMachine, 'text'],
    ['Ciudad', (r) => r.serverCity, 'text'],
    ['País', (r) => r.serverCountry, 'text'],
    ['Download (Mbps)', (r) => r.downloadMbps, 'num'],
    ['Upload (Mbps)', (r) => r.uploadMbps, 'num'],
    ['Latencia (ms)', (r) => r.latencyMs, 'num'],
    ['Jitter (ms)', (r) => r.jitterMs, 'num'],
    ['MinRTT servidor (ms)', (r) => r.minRttMs, 'num'],
    ['Retransmisiones TCP (%)', (r) => r.downloadRetransPct, 'num'],
    ['Pérdida de paquetes', () => 'No medida', 'text'],
    ['Interfaz', (r) => r.interfaceName, 'text'],
    ['Duración (s)', (r) => (r.durationMs == null ? null : r.durationMs / 1000), 'num'],
    ['Error', (r) => r.errorMessage, 'text'],
  ],
  lan: [
    ['Fecha', (r) => r.startedAt, 'date'],
    ['Estado', (r) => STATUS[r.status] ?? r.status, 'text'],
    ['Rol', (r) => ROLE[r.role] ?? r.role, 'text'],
    ['Otro equipo', (r) => r.remoteHost, 'text'],
    ['Puerto', (r) => r.port, 'num'],
    ['Protocolo', (r) => r.protocol?.toUpperCase() ?? null, 'text'],
    ['Sentido', (r) => DIRECTION[r.direction] ?? r.direction, 'text'],
    ['Duración de la prueba (s)', (r) => r.durationS, 'num'],
    ['Flujos', (r) => r.streams, 'num'],
    ['Tasa UDP solicitada (Mbps)', (r) => r.udpTargetMbps, 'num'],
    ['Throughput recibido (Mbps)', (r) => r.receivedMbps, 'num'],
    ['Enviado (Mbps)', (r) => r.sentMbps, 'num'],
    ['Retransmisiones TCP', (r) => r.retransmits, 'num'],
    ['Jitter UDP (ms)', (r) => r.jitterMs, 'num'],
    ['Pérdida UDP (%)', (r) => r.lostPercent, 'num'],
    ['Interfaz', (r) => r.interfaceName, 'text'],
    ['Enlace local (Mbps)', (r) => r.linkSpeedMbps, 'num'],
    ['iperf3', (r) => r.iperfVersion, 'text'],
    ['Error', (r) => r.errorMessage, 'text'],
  ],
  diag: [
    ['Fecha', (r) => r.startedAt, 'date'],
    ['Herramienta', (r) => TOOL[r.tool] ?? r.tool, 'text'],
    ['Destino', (r) => r.target, 'text'],
    ['Estado', (r) => STATUS[r.status] ?? r.status, 'text'],
    ['Resultado', (r) => OUTCOME[r.outcome] ?? null, 'text'],
    ['Resumen', (r) => r.summary, 'text'],
    ['Duración (s)', (r) => (r.durationMs == null ? null : r.durationMs / 1000), 'num'],
    ['Error', (r) => r.errorMessage, 'text'],
  ],
});

/** Observaciones de un registro (interpretación, advertencias, errores por fase). */
export function observationsOf(kind, r) {
  const d = r.details ?? {};
  if (kind === 'internet') return [...(d.errors?.download ? [`Descarga: ${d.errors.download.message}`] : []), ...(d.errors?.upload ? [`Subida: ${d.errors.upload.message}`] : []), ...(d.warnings ?? [])];
  if (kind === 'lan') return d.notes ?? [];
  return d.result?.notes ?? [];
}

export const LIMITATIONS = Object.freeze({
  internet: [
    'Medición con la plataforma M-Lab (protocolo NDT7) contra el servidor indicado. M-Lab no tiene servidores en todos los países: el resultado incluye el tramo hasta ese servidor, también el enlace internacional.',
    'Download: bytes de aplicación recibidos por el cliente. Upload: bytes recibidos según el servidor (TCPInfo). Mbps = 10^6 bit/s.',
    'Latencia: mediana de 10 conexiones TCP en reposo al servidor. Jitter: media de |RTTᵢ − RTTᵢ₋₁| entre esas muestras.',
    'La pérdida de paquetes no se mide: NDT7 funciona sobre TCP. Las retransmisiones TCP no equivalen a pérdida de paquetes.',
    'El resultado depende del servidor, la hora, la carga de la red local y del equipo. En Wi-Fi la variación entre pruebas es mayor.',
    'M-Lab publica los resultados de cada prueba como datos abiertos, incluida la dirección IP pública.',
  ],
  lan: [
    'Throughput medido con iperf3 entre este equipo y el otro extremo indicado; refleja el camino completo entre ambos (cables, switches, Wi-Fi y capacidad de los equipos).',
    'Throughput: lo recibido en el extremo receptor. Jitter y pérdida UDP: calculados por iperf3 en el receptor.',
    `La velocidad de enlace es la que ${OS.name} informa para el adaptador de este equipo en la subred del otro extremo; no se compara cuando no hay adaptador en esa subred o el destino es este mismo equipo.`,
    'La interpretación es orientativa.',
  ],
  diag: [
    'Que un destino no responda al ping no significa que esté fuera de servicio: muchos equipos y firewalls bloquean ICMP.',
    'Los saltos de traceroute que no responden (*) son habituales y no indican necesariamente un problema.',
    OS.isWindows
      ? 'Ping y traceroute usan las herramientas de Windows, con resolución de 1 ms ("<1 ms" se registra como 1 ms).'
      : 'Ping y traceroute usan las herramientas del sistema (ping de iputils y traceroute con sondas UDP), con tiempos en fracciones de milisegundo. La espera por eco o sonda se redondea a segundos enteros.',
    'Cada diagnóstico refleja el estado de la red en el momento de la prueba, desde este equipo.',
  ],
});
