/**
 * Fase 14, bloque 14.3: análisis Wi-Fi derivado (ocupación, superposición, cobertura, sugerencia de
 * canal, propios en el mismo canal) y reglas de Seguridad Wi-Fi.
 *
 * La primera prueba usa la muestra real anonimizada de Windows (tests/fixtures/wifi). El resto usa
 * registros sintéticos declarados aquí, rotulados como tales, para cubrir casos que la muestra no tiene.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeWifi, channelSpan, classifySignal, isDfsChannel, SIGNAL_LEVELS } from '../../src/services/wifi/analysis.js';
import { parseWlanApiScan } from '../../src/services/wifi/capture.js';
import { analyzeCurrentSecurity, SECURITY_RULES, wifiFindings } from '../../src/services/topology/security.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { anonymize } from '../../src/services/topology/plan.js';

const REAL = JSON.parse(readFileSync(new URL('../fixtures/wifi/win-wlanapi-es.json', import.meta.url), 'utf8'));
const realScan = (o = {}) => ({ id: 1, location: 'Recepción', startedAt: '2026-12-11T10:00:00.000Z', status: 'completed', ...parseWlanApiScan(structuredClone(REAL)), ...o });

/* Registros sintéticos (no son mediciones). */
const SEC = { wpa2: { protocol: 'wpa2', auth: 'personal', ciphers: ['CCMP'] } };
let mac = 0x10;
const bss = (o) => ({ interface: null, ssid: 'Sintética', hidden: false, bssid: `02:00:00:00:01:${(mac++).toString(16).toUpperCase().padStart(2, '0')}`, rssiDbm: null, signalPercent: null, frequencyMHz: null, band: '2.4', channel: 1, widthMHz: null, centerChannel: null, security: SEC.wpa2, standard: null, stations: null, utilizationPercent: null, connected: false, ...o });
const scan = (id, location, list, o = {}) => ({ id, location, startedAt: `2026-12-1${id}T10:00:00.000Z`, status: 'completed', source: 'wlanapi', fresh: true, bss: list, ...o });

/* ---------- Señal y canales ---------- */

test('clasificación de la señal: solo con dBm, umbrales de la referencia de diseño', () => {
  assert.deepEqual([-40, -67, -68, -70, -71, -80, -81].map(classifySignal), ['good', 'good', 'fair', 'fair', 'weak', 'weak', 'very-weak']);
  assert.equal(classifySignal(null), null, 'con solo % no se clasifica');
  assert.equal(SIGNAL_LEVELS.length, 4);
  assert.deepEqual([50, 52, 100, 144, 149].map(isDfsChannel), [false, true, true, true, false]);
});

test('rango de cada red: 2,4 GHz en unidades de canal; 5 GHz, canales de 20 MHz cubiertos', () => {
  assert.deepEqual(channelSpan({ band: '2.4', channel: 6, widthMHz: 20, centerChannel: 6 }), { band: '2.4', primary: 6, widthMHz: 20, widthKnown: true, lo: 4, hi: 8 });
  assert.deepEqual(channelSpan({ band: '2.4', channel: 4, widthMHz: 40, centerChannel: 6 }), { band: '2.4', primary: 4, widthMHz: 40, widthKnown: true, lo: 2, hi: 10 });
  assert.deepEqual(channelSpan({ band: '2.4', channel: 11, widthMHz: null, centerChannel: null }), { band: '2.4', primary: 11, widthMHz: 20, widthKnown: false, lo: 9, hi: 13 }, 'sin ancho se asume 20 MHz');
  assert.deepEqual(channelSpan({ band: '5', channel: 36, widthMHz: 80, centerChannel: 42 }).covered, [36, 40, 44, 48]);
  assert.deepEqual(channelSpan({ band: '5', channel: 52, widthMHz: 160, centerChannel: 50 }).covered, [36, 40, 44, 48, 52, 56, 60, 64]);
  assert.deepEqual(channelSpan({ band: '6', channel: 5, widthMHz: 40, centerChannel: 7 }).covered, [5, 9]);
  const odd = channelSpan({ band: '5', channel: 100, widthMHz: 80, centerChannel: 42 });
  assert.deepEqual([odd.covered, odd.widthKnown], [[100], false], 'un centro que no contiene al principal no se usa');
  assert.equal(channelSpan({ band: '5', channel: null }), null);
});

/* ---------- Muestra real ---------- */

test('muestra real de Windows: ocupación, superposición, cobertura y sugerencia', () => {
  const a = analyzeWifi({ scans: [realScan()], ssids: [{ ssid: 'RedEjemplo' }, { ssid: 'RedEjemplo-5G' }] });
  assert.deepEqual(a.totals, { networks: 14, own: 2, neighbors: 12 });
  const b24 = a.bands['2.4'];
  assert.equal(b24.networks, 7);
  assert.equal(b24.widthAssumed, 0);
  assert.deepEqual(b24.channels.map((c) => c.channel), [1, 3, 4, 6, 8, 9, 11]);
  assert.deepEqual(b24.channels.find((c) => c.channel === 9), { channel: 9, networks: 3, own: 0, neighbors: 3, overlapping: 2 });
  // RedEjemplo en el canal 3 (20 MHz): se superpone con las del 1, el 4 (40 MHz) y el 9 (40 MHz, centro 7).
  const [own] = b24.own;
  assert.equal(own.ssid, 'RedEjemplo');
  assert.equal(own.sameChannel.length, 0);
  assert.deepEqual(own.overlapping.map((n) => n.bssid).sort(), ['02:00:00:00:00:08', '02:00:00:00:00:0C', '02:00:00:00:00:0E']);

  const b5 = a.bands['5'];
  assert.equal(b5.networks, 7);
  assert.deepEqual(b5.own[0].covered, [149, 153, 157, 161]);
  assert.equal(b5.own[0].dfs, false);
  assert.equal(b5.own[0].sharing.length, 0);
  assert.ok(b5.channels.filter((c) => c.channel >= 52 && c.channel <= 64).every((c) => c.dfs && c.covering === 6));

  assert.deepEqual(a.coverage.map((c) => [c.ssid, c.points[0].rssiDbm, c.points[0].level]), [['RedEjemplo', -19, 'good'], ['RedEjemplo-5G', -27, 'good']]);

  // 2,4 GHz: canal 1 = 1,00 (canal 4, 40 MHz) + 0,15 (canal 1); 6 y 11 = 2,43.
  assert.deepEqual(a.suggestions['2.4'].candidates, [{ channel: 1, score: 1.15, networks: 2 }, { channel: 6, score: 2.43, networks: 5 }, { channel: 11, score: 2.43, networks: 5 }]);
  assert.equal(a.suggestions['2.4'].channel, 1);
  assert.deepEqual(a.suggestions['2.4'].current, [3]);
  // 5 GHz: ningún canal sin DFS tiene redes vecinas; a igualdad, el más bajo.
  assert.equal(a.suggestions['5'].channel, 36);
  assert.deepEqual(a.suggestions['5'].current, [153]);
  assert.ok(a.suggestionLimits.some((l) => /no lo que ven los clientes/.test(l)));
  assert.deepEqual(a.ownSameChannel, []);
  assert.deepEqual(a.notes, []);
});

/* ---------- Casos sintéticos ---------- */

test('sintético: sin ancho ni dBm (netsh), mismo canal aparte de la superposición y una red vista desde dos puntos', () => {
  const shared = bss({ ssid: 'Vecina', channel: 6, signalPercent: 80 });
  const scans = [
    scan(1, 'Recepción', [bss({ ssid: 'Propia', channel: 6, signalPercent: 90 }), shared, bss({ ssid: 'Otra', channel: 8, signalPercent: 40 })], { source: 'netsh', fresh: false }),
    scan(2, 'Depósito', [{ ...shared, signalPercent: 30 }, bss({ ssid: 'Propia', channel: 6, signalPercent: 20, bssid: '02:00:00:00:02:01' })], { source: 'netsh', fresh: false }),
  ];
  const a = analyzeWifi({ scans, ssids: [{ ssid: 'Propia', guest: false }] });
  assert.equal(a.totals.networks, 4, 'la vecina vista desde dos puntos cuenta una vez');
  const own = a.bands['2.4'].own.find((n) => n.signalPercent === 90);
  assert.deepEqual(own.sameChannel.map((n) => [n.ssid, n.signalPercent, n.locations]), [['Vecina', 80, ['Recepción', 'Depósito']]]);
  assert.deepEqual(own.overlapping.map((n) => n.ssid), ['Otra']);
  // Cobertura sin dBm: se muestra el % y no se clasifica.
  assert.deepEqual(a.coverage[0].points.map((p) => [p.location, p.signalPercent, p.level]), [['Recepción', 90, null], ['Depósito', 20, null]]);
  assert.ok(a.notes.some((n) => /se asume 20 MHz/.test(n)));
  assert.ok(a.notes.some((n) => /solo con señal en %/.test(n)));
  assert.ok(a.notes.some((n) => /resultados guardados por el sistema/.test(n)));
  // La vecina pesa en los dos puntos (0,8 + 0,3) y la del 8 en el 6 (0,4); en el 11, solo la del 8.
  assert.deepEqual(a.suggestions['2.4'].candidates.map((c) => [c.channel, c.score]), [[1, 0], [6, 1.5], [11, 0.4]]);
  assert.equal(a.suggestions['2.4'].channel, 1);
});

test('sintético: SSID propio que no se ve en un punto; sin SSID propios, todo es vecino', () => {
  const scans = [scan(1, 'A', [bss({ ssid: 'Propia', rssiDbm: -72 })]), scan(2, 'B', [bss({ ssid: 'Vecina', rssiDbm: -50 })])];
  const a = analyzeWifi({ scans, ssids: [{ ssid: 'Propia' }] });
  assert.deepEqual(a.coverage[0].points.map((p) => [p.location, p.seen, p.level]), [['A', true, 'weak'], ['B', false, null]]);
  const none = analyzeWifi({ scans, ssids: [] });
  assert.equal(none.totals.own, 0);
  assert.ok(none.notes.some((n) => /no tiene SSID propios/.test(n)));
  assert.deepEqual(analyzeWifi({ scans: [{ ...scans[0], status: 'failed' }] }).notes, ['No hay escaneos completos para analizar.', 'La red no tiene SSID propios marcados: todas las redes se tratan como vecinas.']);
});

test('sintético: 5 GHz con DFS y sugerencia del canal sin DFS con menos redes vecinas', () => {
  const list = [
    bss({ ssid: 'Propia', band: '5', channel: 100, widthMHz: 40, centerChannel: 102, rssiDbm: -60, signalPercent: 80 }),
    bss({ ssid: 'V1', band: '5', channel: 36, widthMHz: 80, centerChannel: 42, signalPercent: 50 }),
    bss({ ssid: 'V2', band: '5', channel: 149, widthMHz: 20, centerChannel: 149, signalPercent: 10 }),
    bss({ ssid: 'V3', band: '5', channel: 157, widthMHz: 80, centerChannel: 155, signalPercent: 10 }),
    bss({ ssid: 'V4', band: '5', channel: 165, widthMHz: 20, centerChannel: 165, signalPercent: 5 }),
  ];
  const a = analyzeWifi({ scans: [scan(1, null, list)], ssids: [{ ssid: 'Propia' }] });
  assert.deepEqual([a.bands['5'].own[0].covered, a.bands['5'].own[0].dfs], [[100, 104], true]);
  assert.ok(a.bands['5'].channels.find((c) => c.channel === 104).dfs);
  // 36 a 48: V1; 149: V2 y V3; 153 a 161: V3; 165: V4. Los de una red: 36-48 (0,5), 153-161 (0,1), 165 (0,05).
  assert.equal(a.suggestions['5'].channel, 165);
  assert.deepEqual(a.suggestions['5'].current, [100]);
});

test('sintético: dos puntos de acceso propios en el mismo canal con buena señal en un punto (probable)', () => {
  const list = [
    bss({ ssid: 'Propia', bssid: '02:00:00:00:03:01', channel: 11, rssiDbm: -50 }),
    bss({ ssid: 'Propia', bssid: '02:00:00:00:04:01', channel: 11, rssiDbm: -60 }),
    bss({ ssid: 'Propia', bssid: '02:00:00:00:05:01', channel: 1, rssiDbm: -75 }),
  ];
  const [x] = analyzeWifi({ scans: [scan(1, 'Sala', list)], ssids: [{ ssid: 'Propia' }] }).ownSameChannel;
  assert.deepEqual([x.location, x.band, x.channel, x.certainty, x.possiblySameAp, x.bss.length], ['Sala', '2.4', 11, 'probable', false, 2]);
  // Dos SSID propios del mismo equipo (BSSID que difieren en el último byte): se marca como posible mismo equipo.
  const multi = [bss({ ssid: 'Propia', bssid: '02:00:00:00:06:01', channel: 6, rssiDbm: -50 }), bss({ ssid: 'Invitados', bssid: '02:00:00:00:06:02', channel: 6, rssiDbm: -50 })];
  const b = analyzeWifi({ scans: [scan(1, 'Sala', multi)], ssids: [{ ssid: 'Propia' }, { ssid: 'Invitados', guest: true }] });
  assert.equal(b.ownSameChannel[0].possiblySameAp, true);
  assert.ok(b.notes.some((n) => /mismo punto de acceso con varios SSID/.test(n)));
});

/* ---------- Reglas de Seguridad Wi-Fi ---------- */

const H = (bssid, ssid, firstSeenAt) => ({ bssid, ssid, firstSeenAt, lastSeenAt: firstSeenAt, scans: 1 });

test('seguridad Wi-Fi: abierta, WEP, WPA o TKIP y WPA2 sin WPA3, solo sobre SSID propios', () => {
  const list = [
    bss({ ssid: 'Abierta', security: { protocol: 'open', auth: null, ciphers: [] } }),
    bss({ ssid: 'Vieja', security: { protocol: 'wep', auth: null, ciphers: ['WEP'] } }),
    bss({ ssid: 'Mixta', security: { protocol: 'wpa2', auth: 'personal', ciphers: ['CCMP', 'TKIP'] } }),
    bss({ ssid: 'Wpa1', security: { protocol: 'wpa', auth: 'personal', ciphers: ['TKIP'] } }),
    bss({ ssid: 'Wpa2', security: { protocol: 'wpa2', auth: 'personal', ciphers: ['CCMP'] } }),
    bss({ ssid: 'Transicion', security: { protocol: 'wpa2/wpa3', auth: 'personal', ciphers: ['CCMP'] } }),
    bss({ ssid: 'Empresa', security: { protocol: 'wpa2', auth: 'enterprise', ciphers: ['CCMP'] } }),
    bss({ ssid: 'VecinaAbierta', security: { protocol: 'open', auth: null, ciphers: [] } }),
  ];
  const ssids = ['Abierta', 'Vieja', 'Mixta', 'Wpa1', 'Wpa2', 'Transicion', 'Empresa'].map((ssid) => ({ ssid, guest: false }));
  const out = wifiFindings({ ssids, scans: [scan(1, 'Recepción', list)], approvals: [], history: [] });
  const got = out.map((f) => [f.rule, f.fingerprint, f.severity, f.certainty]);
  assert.deepEqual(got, [
    ['wifi-open', 'wifi-open:Abierta', 'high', 'confirmed'],
    ['wifi-wep', 'wifi-wep:Vieja', 'critical', 'confirmed'],
    ['wifi-legacy-wpa', 'wifi-legacy-wpa:Mixta', 'high', 'confirmed'],
    ['wifi-legacy-wpa', 'wifi-legacy-wpa:Wpa1', 'high', 'confirmed'],
    ['wifi-no-wpa3', 'wifi-no-wpa3:Wpa2', 'low', 'confirmed'],
  ]);
  assert.match(out[0].evidence[0], /BSSID 02:00:00:00:01:[0-9A-F]{2} en «Recepción» \(2\.4 GHz, canal 1\): abierta, sin cifrado\. Escaneo del 2026-12-11/);
  assert.match(out[2].evidence[0], /WPA2 Personal, cifrado CCMP, TKIP/);
  assert.equal(SECURITY_RULES['wifi-unknown-bssid-own-ssid'], 'Punto de acceso desconocido con un SSID propio');
  assert.deepEqual(wifiFindings({ ssids: [], scans: [scan(1, null, list)] }), [], 'sin SSID propios no hay hallazgos');
});

test('seguridad Wi-Fi: SSID de invitados abierto baja a media solo con aislamiento verificado desde un origen no confiable', () => {
  const list = [bss({ ssid: 'Invitados', security: { protocol: 'open', auth: null, ciphers: [] } })];
  const input = { ssids: [{ ssid: 'Invitados', guest: true }], scans: [scan(1, null, list)], approvals: [], history: [] };
  assert.equal(wifiFindings(input, { guestIsolated: false })[0].severity, 'high');
  const [f] = wifiFindings(input, { guestIsolated: true });
  assert.equal(f.severity, 'medium');
  assert.match(f.limitations, /No se sabe si la verificación de aislamiento se hizo conectado a este SSID/);

  // Integrado al análisis de la red actual: una verificación desde «invitados» sin destinos alcanzados.
  const iso = (results) => ({ id: 9, kind: 'isolation', status: 'completed', startedAt: '2026-12-11T09:00:00.000Z', authorizedBy: 'Prueba', details: { origin: { label: 'Invitados', trust: 'untrusted', subnets: ['192.168.50.10/24'], gateways: ['192.168.50.1'] }, results } });
  const target = (o) => ({ ip: '192.168.0.10', label: null, ping: { reply: false }, tcp: [{ port: 445, outcome: 'timeout' }], ...o });
  const other = { ...iso([]), id: 10, details: { origin: { label: 'Oficina', trust: 'internal', subnets: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }, results: [target({ ping: { reply: true }, tcp: [{ port: 445, outcome: 'connected' }] })] } };
  const segmentation = analyzeSegmentation({ devices: [], runs: [], stored: [] });
  const current = (runs) => analyzeCurrentSecurity({ devices: [], segmentation, isolationRuns: runs, runs: [], wifi: input }).find((x) => x.rule === 'wifi-open');
  const verified = analyzeCurrentSecurity({ devices: [], segmentation, isolationRuns: [iso([target()]), other], runs: [], wifi: input });
  assert.ok(verified.some((x) => x.rule === 'isolation-verified' && x.certainty === 'confirmed'), 'la verificación queda confirmada por el control desde Oficina');
  assert.equal(current([iso([target()]), other]).severity, 'medium');
  assert.equal(current([]).severity, 'high');
});

test('seguridad Wi-Fi: BSSID nuevo con un SSID propio (posible); el primer escaneo es la línea base y lo aprobado no se marca', () => {
  const known = bss({ ssid: 'Oficina', bssid: '02:00:00:00:07:01' });
  const fresh = bss({ ssid: 'Oficina', bssid: '02:00:00:00:08:01' });
  const neighbor = bss({ ssid: 'Vecina', bssid: '02:00:00:00:09:01' });
  const ssids = [{ ssid: 'Oficina', guest: false }];
  const scans = [scan(2, 'Sala', [known, fresh, neighbor])];
  const history = [H(known.bssid, 'Oficina', '2026-12-11T10:00:00.000Z'), H(fresh.bssid, 'Oficina', '2026-12-12T10:00:00.000Z'), H(neighbor.bssid, 'Vecina', '2026-12-12T10:00:00.000Z')];
  const rule = (list) => list.filter((f) => f.rule === 'wifi-unknown-bssid-own-ssid');
  const [f] = rule(wifiFindings({ ssids, scans, approvals: [], history }));
  assert.deepEqual([f.fingerprint, f.severity, f.certainty], ['wifi-unknown-bssid-own-ssid:02:00:00:00:08:01', 'medium', 'possible']);
  assert.match(f.description, /no estaba en los escaneos anteriores de la red \(el primero es del 2026-12-11\)/);
  assert.equal(rule(wifiFindings({ ssids, scans, approvals: [{ bssid: fresh.bssid }], history })).length, 0, 'aprobado');
  const firstOnly = history.map((h) => ({ ...h, firstSeenAt: '2026-12-11T10:00:00.000Z' }));
  assert.equal(rule(wifiFindings({ ssids, scans, approvals: [], history: firstOnly })).length, 0, 'todo visto en el primer escaneo');
});

/* ---------- Anonimización ---------- */

test('anonimización: los SSID propios pasan a «Red propia N»; uno de un carácter, solo entre comillas', () => {
  const rows = [{ title: 'La red Wi-Fi «Oficina-Invitados» no tiene cifrado', evidence: ['BSSID 02:00:00:00:00:01 emite «Oficina» y «a».'] }];
  const out = anonymize(rows, { aliases: [['Oficina', 'Red propia 1'], ['Oficina-Invitados', 'Red propia 2'], ['a', 'Red propia 3']] });
  assert.deepEqual(out, [{ title: 'La red Wi-Fi «Red propia 2» no tiene cifrado', evidence: ['BSSID [MAC] emite «Red propia 1» y «Red propia 3».'] }]);
  // Una sola pasada: un punto de medición llamado «Red» no se reemplaza dentro de «Red propia 1».
  assert.equal(anonymize('«Oficina» en «Red»', { aliases: [['Oficina', 'Red propia 1'], ['Red', 'Punto 1']] }), '«Red propia 1» en «Punto 1»');
});
