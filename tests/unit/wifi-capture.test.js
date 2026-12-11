import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bssLoadFrom, CAP_PRIVACY, channelWidthFrom, securityFrom, splitElements, standardFrom } from '../../src/services/wifi/ie.js';
import { bandOf, channelOf, decodeSsid, frequencyOf, NMCLI_FIELDS, NMCLI_FIELDS_NO_BANDWIDTH, nmcliSecurity, parseNetshNetworks, parseNmcliScan, parseWlanApiScan, securityFromText, wlanErrorText } from '../../src/services/wifi/capture.js';
import { createWifiCapture } from '../../src/services/wifi/index.js';
import { encodeScript } from '../../src/services/network-info/index.js';

const text = (name, dir = 'wifi') => readFileSync(new URL(`../fixtures/${dir}/${name}`, import.meta.url), 'utf8');
const realScan = () => JSON.parse(text('win-wlanapi-es.json'));

/* Elementos armados según IEEE 802.11-2020 §9.4.2 (sintéticos, para cubrir los casos que la muestra real no tiene). */
const el = (id, ...body) => [id, body.length, ...body];
const ext = (extId, ...body) => el(255, extId, ...body);
const parse = (...parts) => splitElements(Uint8Array.from(parts.flat()));
const RSN_OUI = [0x00, 0x0f, 0xac];
const rsn = ({ group = 4, pairwise = [4], akm = [2] } = {}) => el(48, 1, 0, ...RSN_OUI, group, pairwise.length, 0, ...pairwise.flatMap((t) => [...RSN_OUI, t]), akm.length, 0, ...akm.flatMap((t) => [...RSN_OUI, t]), 0, 0);
const WPA_OUI = [0x00, 0x50, 0xf2];
const wpa1 = (cipher = 2) => el(221, ...WPA_OUI, 1, 1, 0, ...WPA_OUI, cipher, 1, 0, ...WPA_OUI, cipher, 1, 0, ...WPA_OUI, 2);

/* ---------- Canales y bandas ---------- */

test('canal, banda y frecuencia (IEEE 802.11-2020, anexo E)', () => {
  assert.deepEqual([2412, 2437, 2472, 2484].map(channelOf), [1, 6, 13, 14]);
  assert.deepEqual([5180, 5320, 5765, 5885].map(channelOf), [36, 64, 153, 177]);
  assert.deepEqual([5955, 6115, 7115, 5935].map(channelOf), [1, 33, 233, 2]);
  assert.equal(channelOf(null), null);
  assert.deepEqual([2437, 5500, 6115, 900].map(bandOf), ['2.4', '5', '6', null]);
  assert.equal(frequencyOf('2.4', 6), 2437);
  assert.equal(frequencyOf('2.4', 14), 2484);
  assert.equal(frequencyOf('5', 153), 5765);
  assert.equal(frequencyOf('6', 33), 6115);
  assert.equal(frequencyOf(null, 6), null);
});

test('SSID: texto UTF-8, oculto (vacío o ceros) y bytes no UTF-8 en hexadecimal', () => {
  assert.deepEqual(decodeSsid(Buffer.from('Café', 'utf8')), { ssid: 'Café', hidden: false });
  assert.deepEqual(decodeSsid(new Uint8Array(0)), { ssid: null, hidden: true });
  assert.deepEqual(decodeSsid(new Uint8Array([0, 0, 0])), { ssid: null, hidden: true });
  assert.deepEqual(decodeSsid(new Uint8Array([0xff, 0x41])), { ssid: '0xff41', hidden: false });
});

/* ---------- Elementos de información ---------- */

test('splitElements separa extendidos y corta un elemento truncado', () => {
  const els = splitElements(Uint8Array.from([0, 2, 0x41, 0x42, 255, 2, 35, 9, 3, 5, 1]));
  assert.deepEqual(els.map((e) => [e.id, e.ext, [...e.data]]), [[0, null, [0x41, 0x42]], [255, 35, [9]]]);
});

test('seguridad: WPA2, WPA3, transición, OWE, Enterprise, WPA, WEP y abierta', () => {
  assert.deepEqual(securityFrom(parse(rsn()), CAP_PRIVACY), { protocol: 'wpa2', auth: 'personal', ciphers: ['CCMP'] });
  assert.deepEqual(securityFrom(parse(rsn({ akm: [8] })), CAP_PRIVACY), { protocol: 'wpa3', auth: 'personal', ciphers: ['CCMP'] });
  assert.equal(securityFrom(parse(rsn({ akm: [2, 8] })), CAP_PRIVACY).protocol, 'wpa2/wpa3');
  assert.deepEqual(securityFrom(parse(rsn({ akm: [18] })), CAP_PRIVACY), { protocol: 'owe', auth: null, ciphers: ['CCMP'] });
  assert.deepEqual(securityFrom(parse(rsn({ akm: [1] })), CAP_PRIVACY), { protocol: 'wpa2', auth: 'enterprise', ciphers: ['CCMP'] });
  assert.deepEqual(securityFrom(parse(rsn({ group: 2, pairwise: [4, 2] })), CAP_PRIVACY).ciphers, ['CCMP', 'TKIP']);
  assert.deepEqual(securityFrom(parse(wpa1()), CAP_PRIVACY), { protocol: 'wpa', auth: 'personal', ciphers: ['TKIP'] });
  assert.equal(securityFrom(parse(rsn(), wpa1()), CAP_PRIVACY).protocol, 'wpa2', 'con RSN manda RSN');
  assert.deepEqual(securityFrom(parse(rsn(), wpa1()), CAP_PRIVACY).ciphers, ['CCMP', 'TKIP']);
  assert.deepEqual(securityFrom([], CAP_PRIVACY), { protocol: 'wep', auth: null, ciphers: ['WEP'] });
  assert.deepEqual(securityFrom([], 0x0001), { protocol: 'open', auth: null, ciphers: [] });
});

test('ancho de canal: HT 20/40, VHT 80/160, HE en 6 GHz y EHT 320', () => {
  assert.deepEqual(channelWidthFrom([], 1), { widthMHz: 20, centerChannel: 1 });
  assert.deepEqual(channelWidthFrom(parse(el(61, 6, 0x00, ...Array(20).fill(0))), 6), { widthMHz: 20, centerChannel: 6 });
  assert.deepEqual(channelWidthFrom(parse(el(61, 9, 0x07, ...Array(20).fill(0))), 9), { widthMHz: 40, centerChannel: 7 });
  assert.deepEqual(channelWidthFrom(parse(el(61, 1, 0x05, ...Array(20).fill(0))), 1), { widthMHz: 40, centerChannel: 3 });
  const ht40 = el(61, 36, 0x05, ...Array(20).fill(0));
  assert.deepEqual(channelWidthFrom(parse(ht40, el(192, 1, 42, 0, 0, 0)), 36), { widthMHz: 80, centerChannel: 42 });
  assert.deepEqual(channelWidthFrom(parse(ht40, el(192, 1, 42, 50, 0, 0)), 36), { widthMHz: 160, centerChannel: 50 });
  assert.deepEqual(channelWidthFrom(parse(ht40, el(192, 0, 0, 0, 0, 0)), 36), { widthMHz: 40, centerChannel: 38 });
  // HE Operation con «6 GHz Operation Information Present» (bit 17): 80 MHz, CCFS0 = 39.
  assert.deepEqual(channelWidthFrom(parse(ext(36, 0x00, 0x00, 0x02, 0, 0xfc, 0xff, 37, 0x02, 39, 0, 0)), 37), { widthMHz: 80, centerChannel: 39 });
  // EHT Operation con información presente: 320 MHz, CCFS1 = 31.
  assert.deepEqual(channelWidthFrom(parse(ext(106, 0x01, 0, 0, 0, 0, 0x04, 15, 31)), 1), { widthMHz: 320, centerChannel: 31 });
});

test('estándar anunciado y carga del BSS', () => {
  assert.equal(standardFrom(parse(el(45, 0), el(191, 0), ext(35, 0))), '802.11ax');
  assert.equal(standardFrom(parse(ext(108, 0))), '802.11be');
  assert.equal(standardFrom(parse(el(45, 0))), '802.11n');
  assert.equal(standardFrom([]), null);
  assert.deepEqual(bssLoadFrom(parse(el(11, 3, 0, 51, 0, 0))), { stations: 3, utilizationPercent: 20 });
  assert.equal(bssLoadFrom([]), null);
});

/* ---------- Windows: API nativa (muestra real) ---------- */

test('escaneo real con wlanapi (Windows 11 en español, anonimizado)', () => {
  const r = parseWlanApiScan(realScan());
  assert.equal(r.source, 'wlanapi');
  assert.equal(r.fresh, true);
  assert.equal(r.message, null);
  assert.equal(r.interfaces.length, 1);
  assert.equal(r.bss.length, 14);
  assert.equal(r.bss.filter((b) => b.hidden).length, 3);
  assert.deepEqual(new Set(r.bss.map((b) => b.band)), new Set(['2.4', '5']));

  const own = r.bss.find((b) => b.ssid === 'RedEjemplo-5G');
  assert.deepEqual(
    { bssid: own.bssid, rssiDbm: own.rssiDbm, band: own.band, channel: own.channel, frequencyMHz: own.frequencyMHz, widthMHz: own.widthMHz, centerChannel: own.centerChannel, standard: own.standard, connected: own.connected },
    { bssid: '02:00:00:00:00:01', rssiDbm: -27, band: '5', channel: 153, frequencyMHz: 5765, widthMHz: 80, centerChannel: 155, standard: '802.11ac', connected: true },
  );
  assert.deepEqual(own.security, { protocol: 'wpa2', auth: 'personal', ciphers: ['CCMP'] });
  assert.equal(r.bss.filter((b) => b.connected).length, 1);

  const own24 = r.bss.find((b) => b.ssid === 'RedEjemplo');
  assert.deepEqual([own24.channel, own24.widthMHz, own24.standard, own24.stations], [3, 20, '802.11n', 3]);
  // Una vecina de 2,4 GHz a 40 MHz con el secundario abajo, y una con TKIP como cifrado de grupo.
  assert.ok(r.bss.some((b) => b.band === '2.4' && b.channel === 9 && b.widthMHz === 40 && b.centerChannel === 7));
  assert.ok(r.bss.some((b) => b.security.ciphers.includes('TKIP') && b.security.protocol === 'wpa2'));
  for (const b of r.bss) {
    assert.ok(b.rssiDbm < 0 && b.signalPercent >= 0 && b.signalPercent <= 100);
    assert.ok(Number.isInteger(b.channel));
  }
});

test('wlanapi: acceso denegado, placa no lista, escaneo rechazado y sin placas', () => {
  const base = realScan();
  const iface = base.interfaces[0];

  const denied = parseWlanApiScan({ ...base, interfaces: [{ ...iface, ListCode: 5, Entries: [] }] });
  assert.equal(denied.bss.length, 0);
  assert.match(denied.message, /permiso de ubicación/);

  const off = parseWlanApiScan({ ...base, interfaces: [{ ...iface, State: 0, ScanCode: -1, ListCode: 21, Entries: [] }] });
  assert.match(off.message, /no está lista/);
  assert.equal(off.fresh, false);

  const cached = parseWlanApiScan({ ...base, interfaces: [{ ...iface, ScanCode: 5 }] });
  assert.equal(cached.fresh, false);
  assert.equal(cached.message, null);
  assert.equal(cached.bss.length, 14);
  assert.match(cached.interfaces[0].error, /últimos resultados/);

  assert.match(parseWlanApiScan({ ...base, interfaces: [] }).message, /ninguna placa/);
  assert.match(parseWlanApiScan({ ...base, interfaces: [], errors: ['wlanapi: x'] }).message, /no pudo/);
  assert.match(wlanErrorText(1062), /Configuración automática de WLAN/);
  assert.throws(() => parseWlanApiScan({ schema: 2 }), TypeError);
});

/* ---------- Windows: netsh (respaldo) ---------- */

test('netsh en español (salida real anonimizada): señal, banda, canal, seguridad y carga', () => {
  const raw = realScan();
  const r = parseNetshNetworks(text('netsh-networks-es.txt'), { interfacesText: raw.interfacesText });
  assert.equal(r.source, 'netsh');
  assert.equal(r.fresh, false);
  assert.equal(r.message, null);
  assert.equal(r.bss.length, 1);
  const [b] = r.bss;
  assert.deepEqual(
    { ssid: b.ssid, bssid: b.bssid, signalPercent: b.signalPercent, rssiDbm: b.rssiDbm, standard: b.standard, band: b.band, channel: b.channel, frequencyMHz: b.frequencyMHz, widthMHz: b.widthMHz, stations: b.stations, utilizationPercent: b.utilizationPercent, connected: b.connected },
    { ssid: 'RedEjemplo-5G', bssid: '02:00:00:00:00:01', signalPercent: 100, rssiDbm: null, standard: '802.11ac', band: '5', channel: 153, frequencyMHz: 5765, widthMHz: null, stations: 1, utilizationPercent: 2, connected: true },
  );
  assert.deepEqual(b.security, { protocol: 'wpa2', auth: 'personal', ciphers: ['CCMP'] });
});

test('netsh sin permiso de ubicación (salida real en inglés) o sin texto', () => {
  const r = parseNetshNetworks(text('netsh-en-location-denied.txt', 'network'));
  assert.equal(r.bss.length, 0);
  assert.match(r.message, /location permission/);
  assert.match(parseNetshNetworks('').message, /no entregó/);
});

test('wifi-scan.ps1 en modo netsh se interpreta con el respaldo', () => {
  const raw = { schema: 1, source: 'netsh', interfaces: [], interfacesText: realScan().interfacesText, networksText: text('netsh-networks-es.txt'), errors: ['Add-Type: modo de lenguaje restringido'] };
  const r = parseWlanApiScan(raw);
  assert.equal(r.source, 'netsh');
  assert.equal(r.bss.length, 1);
  assert.deepEqual(r.errors, ['Add-Type: modo de lenguaje restringido']);
});

test('seguridad a partir del texto de netsh', () => {
  assert.deepEqual(securityFromText('WPA3-Personal', 'CCMP'), { protocol: 'wpa3', auth: 'personal', ciphers: ['CCMP'] });
  assert.deepEqual(securityFromText('WPA2-Enterprise', 'CCMP'), { protocol: 'wpa2', auth: 'enterprise', ciphers: ['CCMP'] });
  assert.deepEqual(securityFromText('WPA-Personal', 'TKIP'), { protocol: 'wpa', auth: 'personal', ciphers: ['TKIP'] });
  assert.deepEqual(securityFromText('Abierta', 'Ninguno'), { protocol: 'open', auth: null, ciphers: [] });
  assert.equal(securityFromText('Abierta', 'WEP').protocol, 'wep');
  assert.equal(securityFromText('Desconocida', 'CCMP').protocol, null, 'no se afirma un protocolo que no se reconoce');
});

/* ---------- Linux: nmcli ---------- */

// SINTÉTICO (rotulado así): formato de `nmcli -t` con ':' escapado; falta una salida real de Ubuntu 24.04 (fase 14, §9).
const NMCLI_SAMPLE = [
  '*:02\\:00\\:00\\:00\\:00\\:01:RedEjemplo:6:2437 MHz:20 MHz:84:WPA2:wlp2s0',
  ' :02\\:00\\:00\\:00\\:00\\:02:Vecina\\:1:36:5180 MHz:80 MHz:40:WPA1 WPA2:wlp2s0',
  ' :02\\:00\\:00\\:00\\:00\\:03::149:5745 MHz:80 MHz:20:WPA2 802.1X:wlp2s0',
  ' :02\\:00\\:00\\:00\\:00\\:04:Abierta:11:2462 MHz:20 MHz:55::wlp2s0',
].join('\n');

test('nmcli (sintético): campos, oculta, abierta, Enterprise y SSID con ":"', () => {
  const r = parseNmcliScan(NMCLI_SAMPLE, { fresh: true });
  assert.equal(r.source, 'nmcli');
  assert.equal(r.fresh, true);
  assert.deepEqual(r.interfaces, [{ id: 'wlp2s0', description: 'wlp2s0', scanned: true, error: null }]);
  assert.equal(r.bss.length, 4);
  const [a, b, c, d] = r.bss;
  assert.deepEqual([a.ssid, a.bssid, a.channel, a.band, a.frequencyMHz, a.widthMHz, a.signalPercent, a.rssiDbm, a.connected], ['RedEjemplo', '02:00:00:00:00:01', 6, '2.4', 2437, 20, 84, null, true]);
  assert.deepEqual(a.security, { protocol: 'wpa2', auth: 'personal', ciphers: null });
  assert.equal(b.ssid, 'Vecina:1');
  assert.equal(b.security.protocol, 'wpa2');
  assert.deepEqual([c.hidden, c.ssid, c.security.auth], [true, null, 'enterprise']);
  assert.deepEqual(d.security, { protocol: 'open', auth: null, ciphers: null });
});

test('nmcli sin la columna BANDWIDTH', () => {
  const line = '*:02\\:00\\:00\\:00\\:00\\:01:RedEjemplo:6:2437 MHz:84:WPA3:wlp2s0';
  const r = parseNmcliScan(line, { fields: NMCLI_FIELDS_NO_BANDWIDTH });
  assert.equal(r.bss[0].widthMHz, null);
  assert.equal(r.bss[0].security.protocol, 'wpa3');
  assert.equal(r.fresh, false);
  assert.equal(parseNmcliScan(line).bss.length, 0, 'una línea con otra cantidad de campos se ignora');
  assert.deepEqual(nmcliSecurity('WEP'), { protocol: 'wep', auth: null, ciphers: null });
  assert.equal(nmcliSecurity('OWE').protocol, 'owe');
});

/* ---------- Servicio ---------- */

function fakeExec(handler, tools = ['powershell', 'nmcli']) {
  const calls = [];
  return {
    calls,
    hasTool: (t) => tools.includes(t),
    run: async (tool, args, opts) => {
      calls.push({ tool, args, opts });
      return { exitCode: 0, stdout: '', stderr: '', ...handler(tool, args) };
    },
  };
}

test('el script de escaneo cabe en el límite de argumento de safe-exec', () => {
  const src = readFileSync(new URL('../../src/platform/win32/wifi-scan.ps1', import.meta.url), 'utf8');
  assert.ok(encodeScript(src).length <= 16384);
});

test('Windows: PowerShell sin perfil, con timeout y cancelación', async () => {
  const exec = fakeExec(() => ({ stdout: `﻿${text('win-wlanapi-es.json')}` }));
  const signal = new AbortController().signal;
  const r = await createWifiCapture({ exec, platform: 'win32' }).capture({ signal });
  assert.equal(r.bss.length, 14);
  const { tool, args, opts } = exec.calls[0];
  assert.equal(tool, 'powershell');
  assert.deepEqual(args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand']);
  assert.equal(opts.signal, signal);
  assert.ok(opts.timeoutMs >= 10000);
});

test('Windows: código de salida distinto de 0 o JSON inválido → E_PROCESS_FAILED', async () => {
  const fail = createWifiCapture({ exec: fakeExec(() => ({ exitCode: 1, stderr: 'boom' })), platform: 'win32' });
  await assert.rejects(fail.capture(), { code: 'E_PROCESS_FAILED' });
  const bad = createWifiCapture({ exec: fakeExec(() => ({ stdout: 'no json' })), platform: 'win32' });
  await assert.rejects(bad.capture(), { code: 'E_PROCESS_FAILED' });
});

test('Linux: escaneo nuevo con BANDWIDTH; si falla, guardado; si no existe la columna, sin ella', async () => {
  const ok = fakeExec(() => ({ stdout: NMCLI_SAMPLE }));
  const r1 = await createWifiCapture({ exec: ok, platform: 'linux' }).capture();
  assert.equal(r1.fresh, true);
  assert.deepEqual(ok.calls[0].args, ['-t', '-f', NMCLI_FIELDS.join(','), 'device', 'wifi', 'list', '--rescan', 'yes']);

  const noRescan = fakeExec((_, args) => (args.at(-1) === 'yes' ? { exitCode: 1, stderr: 'Error: Scanning not allowed' } : { stdout: NMCLI_SAMPLE }));
  const r2 = await createWifiCapture({ exec: noRescan, platform: 'linux' }).capture();
  assert.equal(r2.fresh, false);
  assert.equal(r2.bss.length, 4);
  assert.match(r2.errors[0], /Scanning not allowed/);

  const old = fakeExec((_, args) => (args[2].includes('BANDWIDTH') ? { exitCode: 2, stderr: "Error: invalid field 'BANDWIDTH'" } : { stdout: '*:02\\:00\\:00\\:00\\:00\\:01:RedEjemplo:6:2437 MHz:84:WPA2:wlp2s0' }));
  const r3 = await createWifiCapture({ exec: old, platform: 'linux' }).capture();
  assert.equal(r3.fresh, true);
  assert.equal(r3.bss[0].widthMHz, null);
  assert.equal(old.calls.length, 3);
});

test('Linux: sin nmcli o sin respuesta → resultado sin redes y con el motivo', async () => {
  const none = await createWifiCapture({ exec: fakeExec(() => ({}), []), platform: 'linux' }).capture();
  assert.match(none.message, /nmcli no está instalado/);
  const failing = await createWifiCapture({ exec: fakeExec(() => ({ exitCode: 8, stderr: 'NetworkManager is not running' })), platform: 'linux' }).capture();
  assert.equal(failing.bss.length, 0);
  assert.match(failing.message, /no entregó/);
  assert.equal(failing.errors.length, 4);
  await assert.rejects(createWifiCapture({ exec: fakeExec(() => ({})), platform: 'darwin' }).capture(), { code: 'E_PROCESS_FAILED' });
});
