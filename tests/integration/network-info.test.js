/**
 * Validación de la información de red contra fuentes independientes del sistema:
 *  - os.networkInterfaces() de Node (API IP Helper vía libuv): IPv4 y MAC.
 *  - System.Net.NetworkInformation de .NET (otra API de Windows): gateway, DNS y velocidad.
 * Requiere Windows. No modifica nada ni genera tráfico de red.
 * En Linux: os.networkInterfaces() (getifaddrs) para IPv4, IPv6 y MAC, /sys/class/net para
 * la lista de interfaces y /proc/net/route para el gateway IPv4 (fase 11).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createSafeExec, linuxSystemTools, windowsSystemTools } from '../../src/platform/safe-exec.js';
import { createNetworkInfoService } from '../../src/services/network-info/index.js';

const isWindows = process.platform === 'win32';

const DOTNET_SCRIPT = `
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
@([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | ForEach-Object {
  $p = $_.GetIPProperties()
  $v4 = $null
  try { $v4 = $p.GetIPv4Properties() } catch {}
  [ordered]@{
    name     = $_.Name
    index    = if ($v4) { [int]$v4.Index } else { -1 }
    status   = [string]$_.OperationalStatus
    speed    = [double]$_.Speed
    gateways = @($p.GatewayAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } | ForEach-Object { [string]$_.Address })
    dns      = @($p.DnsAddresses | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { [string]$_ })
  }
}) | ConvertTo-Json -Depth 4 -Compress
`;

function dotnetInterfaces() {
  const exe = path.win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = execFileSync(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(DOTNET_SCRIPT, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const parsed = JSON.parse(out.replace(/^﻿/, ''));
  return Array.isArray(parsed) ? parsed : [parsed];
}

test('información de red coincide con fuentes independientes del sistema', { skip: !isWindows, timeout: 60000 }, async () => {
  const service = createNetworkInfoService({ exec: createSafeExec({ tools: windowsSystemTools() }) });
  const started = Date.now();
  const snapshot = await service.getSnapshot();
  const elapsed = Date.now() - started;

  assert.ok(snapshot.adapters.length > 0, 'hay al menos un adaptador');
  assert.ok(elapsed < 15000, `la consulta tardó ${elapsed} ms`);

  // 1) IPv4 y MAC contra os.networkInterfaces()
  const nodeIfs = os.networkInterfaces();
  let compared = 0;
  for (const a of snapshot.adapters.filter((x) => x.status === 'up')) {
    const entries = nodeIfs[a.name];
    if (!entries) continue;
    const nodeV4 = entries.filter((e) => e.family === 'IPv4').map((e) => e.address).sort();
    const ourV4 = a.ipv4.filter((x) => x.state === 'preferred').map((x) => x.address).sort();
    assert.deepEqual(ourV4, nodeV4, `IPv4 de ${a.name}`);
    assert.equal(a.mac, entries[0].mac.toUpperCase(), `MAC de ${a.name}`);
    compared++;
  }
  assert.ok(compared > 0, 'se comparó al menos un adaptador con os.networkInterfaces()');

  // 2) Gateway, DNS y velocidad de la interfaz activa contra .NET
  if (snapshot.primaryIndex !== null) {
    const primary = snapshot.adapters.find((a) => a.index === snapshot.primaryIndex);
    const net = dotnetInterfaces().find((n) => n.index === primary.index);
    assert.ok(net, '.NET informa la interfaz activa');
    assert.deepEqual(primary.gateways.ipv4.slice().sort(), net.gateways.slice().sort(), 'gateway IPv4');
    assert.deepEqual(primary.dns.ipv4.slice().sort(), net.dns.slice().sort(), 'DNS IPv4');
    assert.ok([primary.linkSpeed.receiveBps, primary.linkSpeed.transmitBps].includes(net.speed), `velocidad de enlace (.NET: ${net.speed})`);
  }
});

/** Gateways IPv4 por defecto de /proc/net/route (hexadecimal little-endian), por interfaz. */
function procDefaultGateways() {
  const out = {};
  for (const line of readFileSync('/proc/net/route', 'utf8').trim().split('\n').slice(1)) {
    const [iface, dest, gw] = line.trim().split(/\s+/);
    if (dest !== '00000000') continue;
    const ip = gw.match(/../g).reverse().map((h) => Number.parseInt(h, 16)).join('.');
    (out[iface] ??= []).push(ip);
  }
  return out;
}

test('Linux: información de red coincide con fuentes independientes del sistema', { skip: process.platform !== 'linux', timeout: 30000 }, async () => {
  const snap = await createNetworkInfoService({ exec: createSafeExec({ tools: linuxSystemTools() }), platform: 'linux' }).getSnapshot();
  const sysNames = readdirSync('/sys/class/net').filter((n) => n !== 'lo').sort();
  assert.deepEqual(snap.adapters.map((a) => a.name).sort(), sysNames, 'una entrada por interfaz de /sys/class/net, sin loopback');

  const nodeIfs = os.networkInterfaces();
  const gws = procDefaultGateways();
  for (const a of snap.adapters) {
    const n = nodeIfs[a.name] ?? [];
    assert.deepEqual(a.ipv4.map((x) => `${x.address}/${x.prefixLength}`).sort(), n.filter((x) => x.family === 'IPv4').map((x) => x.cidr).sort(), `${a.name}: IPv4`);
    assert.deepEqual(a.ipv6.map((x) => x.address).sort(), n.filter((x) => x.family === 'IPv6').map((x) => x.address).sort(), `${a.name}: IPv6`);
    if (n.length) assert.equal(a.mac, n[0].mac.toUpperCase(), `${a.name}: MAC`);
    assert.deepEqual(a.gateways.ipv4.sort(), (gws[a.name] ?? []).sort(), `${a.name}: gateway IPv4`);
  }
  if (Object.keys(gws).length > 0) assert.notEqual(snap.primaryIndex, null, 'con ruta por defecto hay interfaz activa');
});
