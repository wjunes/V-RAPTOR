/**
 * Estadísticas de muestras de tiempo (funciones puras).
 */

/**
 * Latencia y jitter a partir de muestras de RTT (ms).
 * - Latencia: mediana (robusta ante valores atípicos).
 * - Jitter: media del valor absoluto de la diferencia entre muestras consecutivas,
 *   J = Σ|RTTᵢ − RTTᵢ₋₁| / (n − 1). Requiere al menos 2 muestras.
 */
export function latencyStats(samplesMs) {
  const s = (samplesMs ?? []).filter((x) => Number.isFinite(x) && x >= 0);
  if (s.length === 0) return null;
  const sorted = [...s].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  let jitter = null;
  if (s.length >= 2) {
    let acc = 0;
    for (let i = 1; i < s.length; i++) acc += Math.abs(s[i] - s[i - 1]);
    jitter = acc / (s.length - 1);
  }
  return {
    count: s.length,
    minMs: sorted[0],
    maxMs: sorted.at(-1),
    medianMs: median,
    meanMs: s.reduce((a, b) => a + b, 0) / s.length,
    jitterMs: jitter,
  };
}
