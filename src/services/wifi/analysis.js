/**
 * Análisis Wi-Fi derivado (fase 14, §3.3). Funciones puras: se calcula al leer, no se guarda.
 *
 * Entrada: escaneos completos con lo visto (normalmente el último de cada punto de medición de una
 * red, `latestScansByLocation`) y los SSID propios de la red. Lo que no es propio es vecino.
 *
 * - Ocupación por banda y canal, contando cada BSSID una sola vez aunque se vea desde varios puntos.
 * - 2,4 GHz: superposición = rangos de frecuencia que se cruzan con canal principal distinto (a 1, 2
 *   o 3 canales con 20 MHz); mismo canal = comparten el tiempo de aire, se informa aparte. Sin el
 *   ancho (netsh, nmcli sin BANDWIDTH) se asume 20 MHz y se dice.
 * - 5 GHz: qué canales de 20 MHz cubre cada red según su ancho; DFS (52 a 144) informativo.
 * - 6 GHz: solo la lista, sin análisis de superposición.
 * - Cobertura: mejor señal de cada SSID propio en cada punto; se clasifica solo con dBm (W-D2).
 * - Sugerencia de canal: solo sugerencia, con su cálculo y su límite.
 * - Puntos de acceso propios en el mismo canal con buena señal en un mismo punto: probable competencia.
 */

/** Referencia habitual de diseño para la señal (no es una norma). De mejor a peor; minDbm inclusive. */
export const SIGNAL_LEVELS = Object.freeze([
  Object.freeze({ key: 'good', label: 'Buena (voz y video)', minDbm: -67 }),
  Object.freeze({ key: 'fair', label: 'Aceptable (datos)', minDbm: -70 }),
  Object.freeze({ key: 'weak', label: 'Débil', minDbm: -80 }),
  Object.freeze({ key: 'very-weak', label: 'Muy débil', minDbm: -Infinity }),
]);

export const SIGNAL_REFERENCE = 'Umbrales de la referencia habitual de diseño de redes Wi-Fi (≥ −67 dBm buena para voz y video; −67 a −70 aceptable para datos; −70 a −80 débil; < −80 muy débil). No son una norma.';

/** Nivel de una señal en dBm; null si no hay dBm (con solo % no se clasifica). */
export function classifySignal(dbm) {
  if (!Number.isFinite(dbm)) return null;
  return SIGNAL_LEVELS.find((l) => dbm >= l.minDbm).key;
}

/** Canal de 5 GHz sujeto a DFS (puede tener que dejarse por un radar). */
export const isDfsChannel = (ch) => Number.isInteger(ch) && ch >= 52 && ch <= 144;

/** Canales de 5 GHz sin DFS candidatos para la sugerencia (UNII-1 y UNII-3). */
export const NON_DFS_5GHZ = Object.freeze([36, 40, 44, 48, 149, 153, 157, 161, 165]);

/** Canales de 2,4 GHz que no se superponen entre sí con 20 MHz. */
export const CLEAN_24GHZ = Object.freeze([1, 6, 11]);

/** Posición en unidades de 5 MHz del canal de 2,4 GHz (el 14 está a 12 MHz del 13). */
const pos24 = (ch) => (ch === 14 ? 15.4 : ch);

/**
 * Lo que ocupa una red en frecuencia.
 * - 2,4 GHz: { lo, hi } en unidades de canal (5 MHz); 20 MHz ocupa ±2 canales alrededor del centro.
 * - 5 y 6 GHz: `covered`, los canales de 20 MHz que cubre.
 * @returns {null | { band, primary, widthMHz, widthKnown: boolean, lo?: number, hi?: number, covered?: number[] }}
 */
export function channelSpan(b) {
  const primary = b?.channel;
  if (!Number.isInteger(primary) || !['2.4', '5', '6'].includes(b.band)) return null;
  const widthKnown = Number.isInteger(b.widthMHz) && b.widthMHz >= 20 && Number.isInteger(b.centerChannel);
  const width = widthKnown ? b.widthMHz : 20;
  const center = widthKnown ? b.centerChannel : primary;
  if (b.band === '2.4') {
    const c = primary === center ? pos24(primary) : center;
    return { band: b.band, primary, widthMHz: width, widthKnown, lo: c - width / 10, hi: c + width / 10 };
  }
  const covered = [];
  for (let ch = center - width / 10 + 2; ch <= center + width / 10 - 2; ch += 4) covered.push(ch);
  if (!covered.includes(primary)) return { band: b.band, primary, widthMHz: 20, widthKnown: false, covered: [primary] };
  return { band: b.band, primary, widthMHz: width, widthKnown, covered };
}

/** Rangos de 2,4 GHz que se cruzan (tocarse en el borde no cuenta). */
const overlaps24 = (a, b) => a.lo < b.hi && b.lo < a.hi;

/** Peso de una red en la ocupación ponderada: su señal en % (0 a 1); sin % pesa 1. */
const weightOf = (b) => (Number.isFinite(b.signalPercent) ? Math.max(0, Math.min(100, b.signalPercent)) / 100 : 1);

/** ¿Es mejor la señal a que la b? Con dBm en las dos, por dBm; si no, por %. */
function betterSignal(a, b) {
  if (!b) return true;
  if (Number.isFinite(a.rssiDbm) && Number.isFinite(b.rssiDbm)) return a.rssiDbm > b.rssiDbm;
  return (a.signalPercent ?? -1) > (b.signalPercent ?? -1);
}

/** Primeros cinco bytes del BSSID sin el bit de dirección local: indicio de un mismo equipo. */
const bssidStem = (bssid) => {
  if (!bssid) return null;
  const parts = bssid.split(':');
  parts[0] = (parseInt(parts[0], 16) & 0xfd).toString(16).padStart(2, '0').toUpperCase();
  return parts.slice(0, 5).join(':');
};

const brief = (n) => ({ ssid: n.ssid, hidden: n.hidden, bssid: n.bssid, band: n.band, channel: n.channel, widthMHz: n.span.widthMHz, widthKnown: n.span.widthKnown, rssiDbm: n.rssiDbm, signalPercent: n.signalPercent, locations: n.locations });

/**
 * @param {{ scans: Array<{ id, location, startedAt, source, fresh, status?, bss: object[] }>, ssids?: Array<{ ssid: string, guest?: boolean }> }} input
 */
export function analyzeWifi({ scans = [], ssids = [] }) {
  const done = scans.filter((s) => (s.status ?? 'completed') === 'completed');
  const ownNames = new Set(ssids.map((s) => s.ssid));
  const isOwn = (b) => !b.hidden && b.ssid !== null && b.ssid !== undefined && ownNames.has(b.ssid);
  const notes = [];

  // Cada BSSID una sola vez: con la mejor señal vista y los puntos donde se vio.
  const unique = new Map();
  let noChannel = 0;
  for (const s of done) {
    for (const b of s.bss) {
      const span = channelSpan(b);
      if (!span) {
        noChannel++;
        continue;
      }
      const key = b.bssid ?? `${b.ssid ?? ''}|${b.band}|${b.channel}|${s.id}`;
      const prev = unique.get(key);
      const locations = [...new Set([...(prev?.locations ?? []), s.location ?? null])];
      // Si algún punto dio el ancho, se usa ese (los demás pueden venir de netsh).
      const keepSpan = prev && prev.span.widthKnown && !span.widthKnown ? prev.span : span;
      if (!prev || betterSignal(b, prev)) unique.set(key, { ...b, span: keepSpan, own: isOwn(b), locations });
      else unique.set(key, { ...prev, span: keepSpan, locations });
    }
  }
  const nets = [...unique.values()];
  const inBand = (band) => nets.filter((n) => n.band === band);

  /* ---------- 2,4 GHz ---------- */
  const n24 = inBand('2.4');
  const channels24 = [...new Set([...CLEAN_24GHZ, ...n24.map((n) => n.channel)])].sort((a, b) => a - b);
  const range24 = (ch) => ({ lo: pos24(ch) - 2, hi: pos24(ch) + 2 });
  const band24 = {
    networks: n24.length,
    widthAssumed: n24.filter((n) => !n.span.widthKnown).length,
    channels: channels24.map((ch) => {
      const here = n24.filter((n) => n.channel === ch);
      return {
        channel: ch,
        networks: here.length,
        own: here.filter((n) => n.own).length,
        neighbors: here.filter((n) => !n.own).length,
        overlapping: n24.filter((n) => n.channel !== ch && overlaps24(n.span, range24(ch))).length,
      };
    }),
    own: n24
      .filter((n) => n.own)
      .map((n) => ({
        ...brief(n),
        sameChannel: n24.filter((o) => o !== n && !o.own && o.channel === n.channel).map(brief),
        overlapping: n24.filter((o) => o !== n && !o.own && o.channel !== n.channel && overlaps24(o.span, n.span)).map(brief),
      })),
  };

  /* ---------- 5 GHz ---------- */
  const n5 = inBand('5');
  const covered5 = [...new Set(n5.flatMap((n) => n.span.covered))].sort((a, b) => a - b);
  const band5 = {
    networks: n5.length,
    widthAssumed: n5.filter((n) => !n.span.widthKnown).length,
    channels: covered5.map((ch) => {
      const cov = n5.filter((n) => n.span.covered.includes(ch));
      return { channel: ch, dfs: isDfsChannel(ch), primary: n5.filter((n) => n.channel === ch).length, covering: cov.length, own: cov.filter((n) => n.own).length, neighbors: cov.filter((n) => !n.own).length };
    }),
    own: n5
      .filter((n) => n.own)
      .map((n) => ({
        ...brief(n),
        covered: n.span.covered,
        dfs: n.span.covered.some(isDfsChannel),
        sharing: n5.filter((o) => o !== n && !o.own && o.span.covered.some((c) => n.span.covered.includes(c))).map(brief),
      })),
  };

  /* ---------- 6 GHz ---------- */
  const n6 = inBand('6');
  const band6 = {
    networks: n6.length,
    channels: [...new Set(n6.map((n) => n.channel))].sort((a, b) => a - b).map((ch) => ({ channel: ch, networks: n6.filter((n) => n.channel === ch).length, own: n6.filter((n) => n.channel === ch && n.own).length })),
    list: n6.map((n) => ({ ...brief(n), own: n.own })),
  };

  /* ---------- Cobertura por punto ---------- */
  const coverage = ssids.map((s) => ({
    ssid: s.ssid,
    guest: Boolean(s.guest),
    points: done.map((sc) => {
      let best = null;
      for (const b of sc.bss) if (!b.hidden && b.ssid === s.ssid && betterSignal(b, best)) best = b;
      return {
        scanId: sc.id,
        location: sc.location ?? null,
        startedAt: sc.startedAt,
        seen: Boolean(best),
        bssid: best?.bssid ?? null,
        band: best?.band ?? null,
        channel: best?.channel ?? null,
        rssiDbm: best?.rssiDbm ?? null,
        signalPercent: best?.signalPercent ?? null,
        level: best ? classifySignal(best.rssiDbm) : null,
      };
    }),
  }));

  /* ---------- Sugerencia de canal ---------- */
  const suggestions = {};
  if (done.length) {
    // 2,4 GHz: entre 1, 6 y 11, la menor suma de señal (en %) de las redes vecinas que se cruzan con
    // ese canal, sumando cada punto medido (una red vista desde dos puntos pesa en los dos).
    const cand24 = CLEAN_24GHZ.map((ch) => {
      let score = 0;
      const seen = new Set();
      for (const sc of done) {
        for (const b of sc.bss) {
          if (b.band !== '2.4' || isOwn(b)) continue;
          const span = channelSpan(b);
          if (!span || !overlaps24(span, range24(ch))) continue;
          score += weightOf(b);
          seen.add(b.bssid ?? `${sc.id}|${b.ssid}|${b.channel}`);
        }
      }
      return { channel: ch, score: Math.round(score * 100) / 100, networks: seen.size };
    });
    const pick24 = [...cand24].sort((a, b) => a.score - b.score || a.networks - b.networks || a.channel - b.channel)[0];
    suggestions['2.4'] = {
      channel: pick24.channel,
      candidates: cand24,
      current: [...new Set(n24.filter((n) => n.own).map((n) => n.channel))].sort((a, b) => a - b),
      basis: 'Entre los canales 1, 6 y 11, el de menor ocupación: la suma de la señal (en %) de las redes vecinas que se superponen con cada canal o lo comparten, en todos los puntos medidos.',
    };
    // 5 GHz: el canal sin DFS cubierto por menos redes vecinas; a igual cantidad, menor suma de señal.
    const cand5 = NON_DFS_5GHZ.map((ch) => {
      const cov = n5.filter((n) => !n.own && n.span.covered.includes(ch));
      let score = 0;
      for (const sc of done) for (const b of sc.bss) if (b.band === '5' && !isOwn(b) && channelSpan(b)?.covered.includes(ch)) score += weightOf(b);
      return { channel: ch, networks: cov.length, score: Math.round(score * 100) / 100 };
    });
    const pick5 = [...cand5].sort((a, b) => a.networks - b.networks || a.score - b.score || a.channel - b.channel)[0];
    suggestions['5'] = {
      channel: pick5.channel,
      candidates: cand5,
      current: [...new Set(n5.filter((n) => n.own).map((n) => n.channel))].sort((a, b) => a - b),
      basis: 'Entre los canales sin DFS (36 a 48 y 149 a 165), el cubierto por menos redes vecinas; a igual cantidad, el de menor suma de señal (en %).',
    };
  }
  const suggestionLimits = [
    'Refleja lo que vio este equipo en estos puntos y en ese momento, no lo que ven los clientes ni el punto de acceso.',
    'No mide interferencias que no son Wi-Fi (microondas, cámaras inalámbricas, Bluetooth).',
    'En 5 GHz se sugiere un canal de 20 MHz; con 40 u 80 MHz hace falta un bloque libre más ancho. Los canales permitidos dependen del país.',
    'Es una sugerencia: V-RAPTOR no cambia la configuración de ningún equipo.',
  ];

  /* ---------- Propios en el mismo canal ---------- */
  const ownSameChannel = [];
  for (const sc of done) {
    const strong = new Map();
    for (const b of sc.bss) {
      if (!isOwn(b) || classifySignal(b.rssiDbm) !== 'good' || !Number.isInteger(b.channel)) continue;
      const k = `${b.band}|${b.channel}`;
      strong.set(k, [...(strong.get(k) ?? []), b]);
    }
    for (const [k, list] of strong) {
      const distinct = [...new Map(list.map((b) => [b.bssid ?? Symbol('sin-bssid'), b])).values()];
      if (distinct.length < 2) continue;
      const stems = new Set(distinct.map((b) => bssidStem(b.bssid)));
      const [band, channel] = k.split('|');
      ownSameChannel.push({
        scanId: sc.id,
        location: sc.location ?? null,
        band,
        channel: Number(channel),
        certainty: 'probable',
        possiblySameAp: stems.size === 1 && !stems.has(null),
        bss: distinct.map((b) => ({ ssid: b.ssid, bssid: b.bssid, rssiDbm: b.rssiDbm })),
      });
    }
  }

  /* ---------- Notas ---------- */
  if (!done.length) notes.push('No hay escaneos completos para analizar.');
  if (noChannel) notes.push(`${noChannel} registro(s) sin canal o banda reconocible: no entran en la ocupación.`);
  if (band24.widthAssumed || band5.widthAssumed) notes.push(`${band24.widthAssumed + band5.widthAssumed} red(es) sin ancho de canal conocido (netsh, o nmcli sin BANDWIDTH): se asume 20 MHz.`);
  const withoutDbm = done.filter((s) => s.bss.length && s.bss.every((b) => !Number.isFinite(b.rssiDbm)));
  if (withoutDbm.length) notes.push(`${withoutDbm.length} escaneo(s) solo con señal en %: la cobertura de esos puntos no se clasifica, porque la relación entre % y dBm de cada sistema no está documentada.`);
  const stale = done.filter((s) => !s.fresh);
  if (stale.length) notes.push(`${stale.length} escaneo(s) con los últimos resultados guardados por el sistema, no con un escaneo nuevo.`);
  if (!ssids.length) notes.push('La red no tiene SSID propios marcados: todas las redes se tratan como vecinas.');
  if (ownSameChannel.some((x) => x.possiblySameAp)) notes.push('Algunos BSSID propios en el mismo canal difieren solo en el último byte: posiblemente son el mismo punto de acceso con varios SSID, que no compiten entre sí.');

  return {
    scans: done.map((s) => ({ id: s.id, location: s.location ?? null, startedAt: s.startedAt, source: s.source, fresh: Boolean(s.fresh), bssCount: s.bss.length })),
    totals: { networks: nets.length, own: nets.filter((n) => n.own).length, neighbors: nets.filter((n) => !n.own).length },
    bands: { '2.4': band24, '5': band5, '6': band6 },
    coverage,
    signalReference: SIGNAL_REFERENCE,
    suggestions,
    suggestionLimits,
    ownSameChannel,
    notes,
  };
}
