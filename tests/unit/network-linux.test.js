/**
 * Información de red en Linux. Fixture real anonimizada: tests/fixtures/network/linux-wifi-nm.json
 * (Ubuntu 24.04, NetworkManager 1.46, Wi-Fi). Ver tests/fixtures/network/README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bandFromMHz,
  buildLinuxSnapshot,
  collectLinuxRaw,
  linuxAdapterStatus,
  linuxConnectionType,
  parseNmcliDeviceShow,
  parseNmcliWifiList,
  parseResolvConf,
  parseResolvectlDns,
  splitTerse,
} from '../../src/services/network-info/linux.js';
import { createNetworkInfoService } from '../../src/services/network-info/index.js';

const REAL = JSON.parse(readFileSync(new URL('../fixtures/network/linux-wifi-nm.json', import.meta.url), 'utf8'));
const META = { collectedAt: '2026-11-27T17:00:00.000Z' };
const clone = () => structuredClone(REAL);

test('Linux real: Wi-Fi con NetworkManager y systemd-resolved', () => {
  const s = buildLinuxSnapshot(REAL, META);
  assert.equal(s.adapters.length, 1, 'loopback no se informa');
  assert.equal(s.primaryIndex, 2);
  const a = s.adapters[0];
  assert.equal(a.name, 'wlp2s0');
  assert.equal(a.type, 'wifi');
  assert.equal(a.status, 'up');
  assert.equal(a.virtual, false);
  assert.equal(a.mac, '02:00:00:00:00:01');
  assert.equal(a.description, 'Realtek Semiconductor Co., Ltd. RTL8822CE 802.11ac PCIe Wireless Network Adapter');
  assert.deepEqual(a.linkSpeed, { receiveBps: 866e6, transmitBps: 866e6 }, 'CAPABILITIES.SPEED, no el RATE del punto de acceso');
  assert.equal(a.dhcpV4, true);
  assert.deepEqual(a.ipv4, [{ address: '192.168.0.6', prefixLength: 24, mask: '255.255.255.0', origin: 'dhcp', state: 'preferred', apipa: false }]);
  assert.deepEqual(a.ipv6, [{ address: 'fe80::1234:5678:9abc:def0', prefixLength: 64, scope: 'link-local', origin: 'well-known', state: 'preferred' }]);
  assert.deepEqual(a.gateways, { ipv4: ['192.168.0.1'], ipv6: [] });
  assert.deepEqual(a.dns, { ipv4: ['192.168.0.1'], ipv6: [] });
  assert.deepEqual(a.profile, { name: 'red-ejemplo-5G', category: null, ipv4Connectivity: 'internet', ipv6Connectivity: 'local-network' });
  assert.deepEqual(a.wifi, { mac: '02:00:00:00:00:01', ssid: 'red-ejemplo-5G', bssid: '02:00:00:00:AA:01', signalPercent: 90, rssiDbm: null, radioType: null, bandGHz: 5, channel: 153, connected: true });
  assert.equal(s.osConnectivity, 'internet');
  assert.deepEqual(s.notes, { wifiUnavailable: null, collectionErrors: [] });
});

test('Linux sin nmcli ni resolvectl (derivada de la real): DNS de resolv.conf y avisos', () => {
  const raw = { ...clone(), nmDevices: null, nmWifi: null, nmWifiError: 'nmcli no está instalado', resolvectl: null, resolvConf: 'nameserver 127.0.0.53\noptions edns0 trust-ad\nsearch .\n', errors: ['nmcli no está instalado'] };
  const s = buildLinuxSnapshot(raw, META);
  const a = s.adapters[0];
  assert.equal(a.description, null);
  assert.equal(a.linkSpeed, null, 'sin nmcli no hay velocidad Wi-Fi');
  assert.equal(a.profile, null);
  assert.equal(a.wifi, null);
  assert.deepEqual(a.dns.ipv4, ['127.0.0.53']);
  assert.equal(s.osConnectivity, null, 'no se inventa la conectividad según el sistema');
  assert.equal(s.notes.wifiUnavailable, 'nmcli no está instalado');
  assert.equal(s.notes.collectionErrors.length, 2);
  assert.match(s.notes.collectionErrors[1], /resolvedor local de systemd/);
});

test('Linux con NetworkManager y sin resolvectl: DNS por interfaz de nmcli', () => {
  const s = buildLinuxSnapshot({ ...clone(), resolvectl: null, resolvConf: 'nameserver 127.0.0.53\n' }, META);
  assert.deepEqual(s.adapters[0].dns.ipv4, ['192.168.0.1']);
  assert.deepEqual(s.notes.collectionErrors, []);
});

test('Linux sintético: Ethernet activa, Wi-Fi desconectada y bridge virtual; elige por métrica', () => {
  const link = (ifindex, ifname, flags, operstate, address, link_type = 'ether') => ({ ifindex, ifname, flags, operstate, address, link_type, mtu: 1500 });
  const raw = {
    links: [
      link(1, 'lo', ['LOOPBACK', 'UP', 'LOWER_UP'], 'UNKNOWN', '00:00:00:00:00:00', 'loopback'),
      link(2, 'enp3s0', ['BROADCAST', 'MULTICAST', 'UP', 'LOWER_UP'], 'UP', '02:00:00:00:00:10'),
      link(3, 'wlp2s0', ['BROADCAST', 'MULTICAST', 'UP'], 'DOWN', '02:00:00:00:00:11'),
      link(4, 'docker0', ['NO-CARRIER', 'BROADCAST', 'MULTICAST', 'UP'], 'DOWN', '02:00:00:00:00:12'),
      link(5, 'eth1', ['BROADCAST', 'MULTICAST'], 'DOWN', '02:00:00:00:00:13'),
    ],
    addrs: [
      { ifindex: 2, addr_info: [
        { family: 'inet', local: '10.0.0.5', prefixlen: 24, dynamic: true, preferred_life_time: 3000 },
        { family: 'inet6', local: '2001:db8::5', prefixlen: 64, dynamic: true, preferred_life_time: 3000 },
        { family: 'inet6', local: '2001:db8::99', prefixlen: 128, dynamic: true, preferred_life_time: 3000 },
        { family: 'inet6', local: '2001:db8::7', prefixlen: 64, preferred_life_time: 0 },
      ] },
      { ifindex: 4, addr_info: [{ family: 'inet', local: '172.17.0.1', prefixlen: 16 }] },
    ],
    routes4: [{ dst: 'default', gateway: '10.0.0.1', dev: 'enp3s0', metric: 100 }],
    routes6: [{ dst: 'default', gateway: 'fe80::1', dev: 'enp3s0', metric: 1024 }],
    sys: {
      enp3s0: { wireless: false, devtype: null, virtual: false, speedMbps: 1000 },
      wlp2s0: { wireless: true, devtype: 'wlan', virtual: false, speedMbps: null },
      docker0: { wireless: false, devtype: 'bridge', virtual: true, speedMbps: null },
      eth1: { wireless: false, devtype: null, virtual: false, speedMbps: -1 },
    },
    resolvectl: 'Global: 1.1.1.1#cloudflare-dns.com\nLink 2 (enp3s0): 10.0.0.1 2001:db8::1\nLink 3 (wlp2s0):\nLink 4 (docker0):\n',
    resolvConf: null,
    nmDevices: null,
    nmWifi: null,
    errors: [],
  };
  const s = buildLinuxSnapshot(raw, META);
  assert.equal(s.primaryIndex, 2);
  assert.deepEqual(s.adapters.map((a) => [a.name, a.type, a.status]), [
    ['enp3s0', 'ethernet', 'up'],
    ['eth1', 'ethernet', 'disabled'],
    ['wlp2s0', 'wifi', 'disconnected'],
    ['docker0', 'virtual', 'disconnected'],
  ]);
  const e = s.adapters[0];
  assert.deepEqual(e.linkSpeed, { receiveBps: 1e9, transmitBps: 1e9 }, 'Ethernet: /sys/class/net/<if>/speed');
  assert.deepEqual(e.ipv6.map((x) => [x.origin, x.state]), [['router-advertisement', 'preferred'], ['dhcp', 'preferred'], ['manual', 'deprecated']]);
  assert.deepEqual(e.dns, { ipv4: ['10.0.0.1', '1.1.1.1'], ipv6: ['2001:db8::1'] }, 'servidores de la interfaz y globales, sin #nombre');
  assert.deepEqual(e.gateways.ipv6, ['fe80::1']);
  assert.deepEqual(s.adapters[3].dns, { ipv4: [], ipv6: [] }, 'los globales solo en interfaces conectadas');
  assert.equal(s.adapters[3].dhcpV4, false);
  assert.equal(s.adapters[2].wifi, null);
  assert.equal(s.notes.wifiUnavailable, null, 'una Wi-Fi desconectada no genera aviso');
});

test('Linux: sin ruta por defecto no hay interfaz activa', () => {
  const s = buildLinuxSnapshot({ ...clone(), routes4: [], routes6: [] }, META);
  assert.equal(s.primaryIndex, null);
  assert.deepEqual(s.adapters[0].gateways.ipv4, []);
});

test('Linux: intérpretes de nmcli, resolvectl y resolv.conf', () => {
  assert.deepEqual(splitTerse('*:E4\\:F4\\:C6\\:0A\\:61\\:A6:mi\\\\red\\:x:153'), ['*', 'E4:F4:C6:0A:61:A6', 'mi\\red:x', '153']);
  const wifi = parseNmcliWifiList(' :02\\:00\\:00\\:00\\:00\\:99:vecino:6:2437 MHz:40:wlp2s0\n*:02\\:00\\:00\\:00\\:00\\:98:mía:1:2412 MHz:70:wlp2s0\n');
  assert.deepEqual([...wifi.keys()], ['wlp2s0']);
  assert.deepEqual(wifi.get('wlp2s0'), { ssid: 'mía', bssid: '02:00:00:00:00:98', channel: 1, bandGHz: 2.4, signalPercent: 70 }, 'las redes vecinas no se conservan');
  assert.deepEqual([bandFromMHz(2412), bandFromMHz(5765), bandFromMHz(5975), bandFromMHz(NaN)], [2.4, 5, 6, null]);
  const r = parseResolvectlDns('Global: 9.9.9.9#dns.quad9.net\nLink 2 (wlp2s0): 192.168.0.1 fe80::1%2\nLink 3 (tun0):\n');
  assert.deepEqual(r.global, ['9.9.9.9']);
  assert.deepEqual(r.links.get(2), ['192.168.0.1', 'fe80::1']);
  assert.deepEqual(r.links.get(3), []);
  assert.deepEqual(parseResolvConf('# x\nnameserver 192.168.0.1\nnameserver  ::1\nsearch .\n'), ['192.168.0.1', '::1']);
  const nm = parseNmcliDeviceShow(REAL.nmDevices);
  assert.equal(nm.get('lo').ipv4Connectivity, null, '0 (unknown) → sin dato');
  assert.equal(nm.get('lo').speedBps, null);
});

test('Linux: tipo y estado del adaptador', () => {
  const l = (flags, operstate, link_type = 'ether') => ({ flags, operstate, link_type });
  assert.equal(linuxAdapterStatus(l(['UP', 'LOWER_UP'], 'UP')), 'up');
  assert.equal(linuxAdapterStatus(l(['UP', 'LOWER_UP'], 'UNKNOWN')), 'up', 'p. ej. túneles');
  assert.equal(linuxAdapterStatus(l(['UP'], 'DORMANT')), 'disconnected');
  assert.equal(linuxAdapterStatus(l(['BROADCAST'], 'DOWN')), 'disabled');
  assert.equal(linuxConnectionType(l([], ''), { devtype: 'wwan' }), 'mobile');
  assert.equal(linuxConnectionType(l([], '', 'none'), {}), 'other');
});

function fakeExec(tools, outputs) {
  const calls = [];
  return {
    calls,
    hasTool: (t) => tools.includes(t),
    run: async (tool, args, opts) => {
      calls.push({ tool, args: args.join(' '), opts });
      const out = outputs[`${tool} ${args.join(' ')}`];
      if (out instanceof Error) throw out;
      return { exitCode: 0, stdout: '', stderr: '', durationMs: 1, ...out };
    },
  };
}

const IP_OUTPUTS = {
  'ip -j link show': { stdout: JSON.stringify(REAL.links) },
  'ip -j addr show': { stdout: JSON.stringify(REAL.addrs) },
  'ip -j route show default': { stdout: JSON.stringify(REAL.routes4) },
  'ip -j -6 route show default': { stdout: JSON.stringify(REAL.routes6) },
};

test('Linux: el recolector ejecuta solo herramientas de la allowlist, con timeout, y lee /sys', async () => {
  const exec = fakeExec(['ip', 'nmcli', 'resolvectl'], {
    ...IP_OUTPUTS,
    'resolvectl dns': { stdout: REAL.resolvectl },
    'nmcli -t -f GENERAL,CAPABILITIES,IP4,IP6 device show': { stdout: REAL.nmDevices },
    'nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE device wifi list --rescan no': { stdout: REAL.nmWifi },
  });
  const sysCalls = [];
  const raw = await collectLinuxRaw({ exec, readSys: (n) => (sysCalls.push(n), REAL.sys[n]), readResolvConf: () => assert.fail('con resolvectl no se lee resolv.conf') });
  assert.deepEqual(sysCalls, ['wlp2s0']);
  assert.equal(exec.calls.length, 7);
  assert.ok(exec.calls.every((c) => c.opts.timeoutMs > 0));
  assert.ok(!exec.calls.some((c) => /--rescan yes|rescan$/.test(c.args)), 'no fuerza un escaneo Wi-Fi');
  const svc = createNetworkInfoService({ exec, platform: 'linux', now: () => new Date(META.collectedAt), linuxDeps: { readSys: (n) => REAL.sys[n] } });
  assert.deepEqual(await svc.getSnapshot(), buildLinuxSnapshot(REAL, META));
});

test('Linux: sin nmcli ni resolvectl se usa resolv.conf y se informa lo que falta', async () => {
  const exec = fakeExec(['ip'], IP_OUTPUTS);
  const raw = await collectLinuxRaw({ exec, readSys: (n) => REAL.sys[n], readResolvConf: () => 'nameserver 192.168.0.1\n' });
  assert.equal(exec.calls.length, 4);
  assert.equal(raw.nmDevices, null);
  assert.match(raw.errors[0], /network-manager/);
  const s = buildLinuxSnapshot(raw, META);
  assert.deepEqual(s.adapters[0].dns.ipv4, ['192.168.0.1']);
  assert.match(s.notes.wifiUnavailable, /nmcli no está instalado/);
});

test('Linux: fallas de herramientas', async () => {
  await assert.rejects(collectLinuxRaw({ exec: fakeExec([], {}) }), (e) => e.code === 'E_PROCESS_FAILED' && /iproute2/.test(e.message));
  await assert.rejects(collectLinuxRaw({ exec: fakeExec(['ip'], { ...IP_OUTPUTS, 'ip -j addr show': { exitCode: 1, stderr: 'boom' } }) }), (e) => /ip -j addr show: boom/.test(e.detail));
  await assert.rejects(collectLinuxRaw({ exec: fakeExec(['ip'], { ...IP_OUTPUTS, 'ip -j link show': { stdout: 'no es json' } }) }), (e) => /JSON inválido/.test(e.detail));
  // nmcli presente pero NetworkManager detenido: se sigue con lo demás y se informa.
  const exec = fakeExec(['ip', 'nmcli', 'resolvectl'], {
    ...IP_OUTPUTS,
    'resolvectl dns': { exitCode: 1, stderr: 'Failed to get global data: Unit dbus-org.freedesktop.resolve1.service not found.' },
    'nmcli -t -f GENERAL,CAPABILITIES,IP4,IP6 device show': { exitCode: 8, stderr: 'Error: NetworkManager is not running.' },
    'nmcli -t -f IN-USE,BSSID,SSID,CHAN,FREQ,SIGNAL,DEVICE device wifi list --rescan no': { exitCode: 8, stderr: 'Error: NetworkManager is not running.' },
  });
  const raw = await collectLinuxRaw({ exec, readSys: (n) => REAL.sys[n], readResolvConf: () => 'nameserver 192.168.0.1\n' });
  assert.match(raw.errors.join(' '), /NetworkManager is not running/);
  const s = buildLinuxSnapshot(raw, META);
  assert.deepEqual(s.adapters[0].dns.ipv4, ['192.168.0.1']);
  assert.match(s.notes.wifiUnavailable, /NetworkManager is not running/);
});
