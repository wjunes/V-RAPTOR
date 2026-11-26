/**
 * Cálculos de la prueba de Internet (funciones puras).
 *
 * Unidades:
 *  - Throughput en Mbps = bits / segundo / 10^6 (decimal).
 *  - TCPInfo de ndt7 informa tiempos en microsegundos (ElapsedTime, MinRTT, RTT).
 */

export function mbps(bytes, seconds) {
  if (!Number.isFinite(bytes) || !Number.isFinite(seconds) || seconds <= 0 || bytes < 0) return null;
  return (bytes * 8) / seconds / 1e6;
}

const num = (v) => (Number.isFinite(v) ? v : null);

/**
 * Interpreta un mensaje de medición JSON enviado por el servidor ndt7.
 * Todos los campos son opcionales según el protocolo; un mensaje inválido devuelve null.
 */
export function parseServerMeasurement(text) {
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (m === null || typeof m !== 'object') return null;
  const t = m.TCPInfo && typeof m.TCPInfo === 'object' ? m.TCPInfo : {};
  const c = m.ConnectionInfo && typeof m.ConnectionInfo === 'object' ? m.ConnectionInfo : {};
  return {
    elapsedUs: num(t.ElapsedTime) ?? num(m.AppInfo?.ElapsedTime),
    minRttUs: num(t.MinRTT),
    rttUs: num(t.RTT),
    rttVarUs: num(t.RTTVar),
    bytesAcked: num(t.BytesAcked),
    bytesReceived: num(t.BytesReceived),
    bytesSent: num(t.BytesSent),
    bytesRetrans: num(t.BytesRetrans),
    uuid: typeof c.UUID === 'string' ? c.UUID : null,
    client: typeof c.Client === 'string' ? c.Client : null,
    server: typeof c.Server === 'string' ? c.Server : null,
  };
}

/** Latencia y jitter: ver core/stats.js (compartido con el diagnóstico). */
export { latencyStats } from '../../../core/stats.js';

/** Porcentaje de bytes retransmitidos sobre enviados (indicador TCP; no equivale a pérdida de paquetes). */
export function retransmissionPct(m) {
  if (!m || !Number.isFinite(m.bytesRetrans) || !Number.isFinite(m.bytesSent) || m.bytesSent <= 0) return null;
  return (m.bytesRetrans / m.bytesSent) * 100;
}

/**
 * Resumen de la descarga.
 * Valor principal: bytes de aplicación recibidos por el cliente / tiempo del cliente
 * (desde que termina el handshake hasta el cierre), como el cliente de referencia.
 * Se guarda además el valor según el servidor (BytesAcked / ElapsedTime) como contraste.
 */
export function summarizeDownload({ numBytes, elapsedMs, lastServer }) {
  const serverMbps = lastServer && lastServer.bytesAcked !== null && lastServer.elapsedUs ? mbps(lastServer.bytesAcked, lastServer.elapsedUs / 1e6) : null;
  return {
    mbps: mbps(numBytes, elapsedMs / 1000),
    method: 'client-app-bytes',
    serverMbps,
    minRttMs: lastServer?.minRttUs !== null && lastServer?.minRttUs !== undefined ? lastServer.minRttUs / 1000 : null,
    retransPct: retransmissionPct(lastServer),
    numBytes,
    elapsedMs,
  };
}

/**
 * Resumen de la subida.
 * Valor principal: bytes recibidos según el servidor (TCPInfo.BytesReceived / ElapsedTime),
 * que es la fuente que el protocolo recomienda para la subida. Si el servidor no informó
 * TCPInfo, se usa el conteo del cliente (bytes enviados y ya drenados del búfer).
 */
export function summarizeUpload({ numBytes, elapsedMs, lastServer }) {
  const serverMbps = lastServer && lastServer.bytesReceived !== null && lastServer.elapsedUs ? mbps(lastServer.bytesReceived, lastServer.elapsedUs / 1e6) : null;
  const clientMbps = mbps(numBytes, elapsedMs / 1000);
  return {
    mbps: serverMbps ?? clientMbps,
    method: serverMbps !== null ? 'server-tcpinfo-bytes-received' : 'client-app-bytes',
    serverMbps,
    clientMbps,
    numBytes,
    elapsedMs,
  };
}

/** Tamaño del siguiente mensaje de subida (regla del protocolo ndt7: duplicar si ≤ total/16). */
export function nextUploadMessageSize(current, totalSent, max) {
  if (current >= max) return max;
  return current <= totalSent / 16 ? Math.min(current * 2, max) : current;
}
