/**
 * Modelo SNMP (fase 12, bloque 11.4): tipo del equipo consultado, MAC por ARP, enlaces físicos
 * e inferidos, VLAN observadas, relación subred–VLAN, discrepancias, hallazgos nuevos y mapa.
 * Las lecturas son datos de prueba con la forma de interpret() (no de un equipo real).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySnmp, snmpType } from '../../src/services/snmp/model.js';
import { analyzeSegmentation } from '../../src/services/topology/segmentation.js';
import { analyzeCurrentSecurity } from '../../src/services/topology/security.js';
import { buildTopologyModel, layoutTopology, renderTopologySvg } from '../../src/services/topology/map.js';

const M = (n) => `02:00:00:00:${n}`;
const dev = (id, ip, o = {}) => ({ id, identity: `ip:${ip}`, ip, mac: null, macRandom: false, hostname: null, userName: null, userType: null, userCriticality: null, inferredType: 'unknown', inferredTypeCertainty: 'unverifiable', lastRunId: 1, lastSeenAt: '2026-12-11T10:00:00.000Z', evidence: [], openPorts: [], ...o });
const run = { id: 1, kind: 'discovery', startedAt: '2026-12-11T10:00:00.000Z', status: 'completed', methods: ['passive', 'icmp', 'tcp'], scope: [{ kind: 'subnet', text: '192.168.0.0/24', connected: true, interfaceName: 'Ethernet', family: 4 }], details: { subnets: [{ interfaceName: 'Ethernet', type: 'ethernet', ipv4: ['192.168.0.5/24'], gateways: ['192.168.0.1'] }] } };

function devices() {
  return [
    dev(1, '192.168.0.2', { mac: M('00:FE') }),
    dev(2, '192.168.0.1', { mac: M('04:01'), inferredType: 'router', inferredTypeCertainty: 'confirmed' }),
    dev(3, '192.168.0.10', { mac: M('01:01'), inferredType: 'workstation', inferredTypeCertainty: 'probable' }),
    dev(4, '192.168.0.11', { mac: M('02:01'), inferredType: 'workstation', inferredTypeCertainty: 'probable' }),
    dev(5, '192.168.0.12', { mac: M('02:02') }),
    dev(6, '192.168.0.20', { mac: M('03:01'), userType: 'server', userCriticality: 'critical' }),
    dev(7, '192.168.0.30', { inferredType: 'workstation', inferredTypeCertainty: 'possible' }),
    dev(8, '192.168.0.5', { mac: M('00:05'), evidence: [{ kind: 'self', detail: 'este equipo', supports: null, certainty: 'confirmed' }] }),
  ];
}

const fdb = (mac, port, vlan) => ({ mac, port, status: 'learned', fdbId: vlan, vlan });
function switchData(o = {}) {
  return {
    status: 'ok',
    truncated: false,
    tables: { dot1qTpFdbTable: { status: 'ok' }, dot1dTpFdbTable: { status: 'skipped' } },
    system: { name: 'sw-core', descr: 'Switch de prueba', enterprise: 99999, location: 'rack' },
    ipForwarding: true,
    interfaces: [1, 2, 3, 4, 5, 6].map((i) => ({ index: i, name: `ge${i}`, mac: i === 1 ? M('00:FE') : null })),
    addresses: [{ ip: '192.168.0.2', prefix: 24, ifIndex: 1 }],
    arp: [
      { ip: '192.168.0.30', mac: M('05:01'), type: 'dynamic' },
      { ip: '192.168.0.10', mac: M('01:01'), type: 'dynamic' },
    ],
    bridge: { address: M('00:FE'), numPorts: 6, ports: [1, 2, 3, 4, 5, 6].map((p) => ({ port: p, ifIndex: p })) },
    vlans: [
      { id: 1, name: 'default', egressPorts: [1, 2, 3, 4, 6], untaggedPorts: [1, 2, 3, 6] },
      { id: 20, name: 'camaras', egressPorts: [4, 5], untaggedPorts: [5] },
    ],
    pvids: [],
    fdb: [fdb(M('01:01'), 1, 1), fdb(M('02:01'), 2, 1), fdb(M('02:02'), 2, 1), fdb(M('03:01'), 3, 1), fdb(M('04:01'), 4, 1), fdb(M('09:09'), 4, 1), fdb(M('05:01'), 5, 20), fdb(M('03:01'), 3, 1), { mac: M('00:FE'), port: 1, status: 'self', fdbId: 1, vlan: 1 }],
    lldp: {
      local: { chassisIdSubtype: 'macAddress', chassisId: M('00:FE'), sysName: 'sw-core' },
      ports: [],
      neighbors: [
        { localPort: 4, remIndex: 1, chassisIdSubtype: 'macAddress', chassisId: M('04:01'), portIdSubtype: 'interfaceName', portId: 'eth0', portDesc: 'LAN', sysName: 'router', sysDesc: null, capsSupported: ['router'], capsEnabled: ['router'], managementAddresses: ['192.168.0.1'] },
        { localPort: 6, remIndex: 2, chassisIdSubtype: 'macAddress', chassisId: M('0A:0A'), portIdSubtype: 'interfaceName', portId: 'uplink', portDesc: null, sysName: 'ap-oficina', sysDesc: 'AP', capsSupported: ['wlanAccessPoint'], capsEnabled: ['wlanAccessPoint'], managementAddresses: ['192.168.0.99'] },
      ],
    },
    cdp: [],
    ...o,
  };
}
const reading = (o = {}, credential = { name: 'sw', version: '2c', level: null, defaultCommunity: 'public' }) => ({ ip: '192.168.0.2', runId: 5, observedAt: '2026-12-11T11:00:00.000Z', credential, data: switchData(o) });

test('tipo según lo leído: bridge, enrutamiento o los dos', () => {
  assert.equal(snmpType({ bridge: { numPorts: 8, ports: [] }, ipForwarding: false }).value, 'switch');
  assert.equal(snmpType({ bridge: null, ipForwarding: true }).value, 'router');
  const l3 = snmpType({ bridge: { numPorts: 8, ports: [] }, ipForwarding: true });
  assert.ok(l3.value === 'switch' && l3.layer3 && /capa 3/.test(l3.evidence));
  assert.equal(snmpType({ bridge: null, ipForwarding: null }), null);
});

test('sin lecturas SNMP, el inventario queda igual', () => {
  const list = devices();
  const r = applySnmp({ devices: list, readings: [] });
  assert.equal(r.devices, list);
  assert.equal(r.model.available, false);
});

test('equipo consultado: tipo probable, sin pisar el del usuario ni uno confirmado', () => {
  const { devices: out, model } = applySnmp({ devices: devices(), readings: [reading()] });
  const sw = out.find((d) => d.id === 1);
  assert.equal(sw.inferredType, 'switch');
  assert.equal(sw.inferredTypeCertainty, 'probable');
  assert.ok(sw.evidence.some((e) => e.kind === 'snmp' && /capa 3/.test(e.detail)));
  assert.equal(sw.snmp.reading.system.name, 'sw-core');
  assert.equal(model.queried[0].deviceId, 1);

  const user = devices().map((d) => (d.id === 1 ? { ...d, userType: 'firewall' } : d));
  const u = applySnmp({ devices: user, readings: [reading()] }).devices.find((d) => d.id === 1);
  assert.equal(u.userType, 'firewall');
  assert.equal(u.inferredType, 'unknown');

  const conf = devices().map((d) => (d.id === 1 ? { ...d, inferredType: 'access-point', inferredTypeCertainty: 'confirmed' } : d));
  assert.equal(applySnmp({ devices: conf, readings: [reading()] }).devices.find((d) => d.id === 1).inferredType, 'access-point');
  // El original no cambia: se deriva al leer.
  assert.equal(devices()[0].inferredType, 'unknown');
});

test('ARP: agrega la MAC solo a equipos sin MAC y solo si las lecturas coinciden', () => {
  const { devices: out, model } = applySnmp({ devices: devices(), readings: [reading()] });
  const d7 = out.find((d) => d.id === 7);
  assert.equal(d7.mac, M('05:01'));
  assert.equal(d7.snmp.macOrigin, 'snmp-arp');
  assert.deepEqual(model.arpMacs, [{ deviceId: 7, ip: '192.168.0.30', mac: M('05:01') }]);
  assert.equal(out.find((d) => d.id === 3).snmp.macOrigin, 'discovery');

  const other = { ...reading({ arp: [{ ip: '192.168.0.30', mac: M('0B:0B'), type: 'dynamic' }] }), ip: '192.168.0.3' };
  const r2 = applySnmp({ devices: devices(), readings: [reading(), other] });
  assert.equal(r2.devices.find((d) => d.id === 7).mac, null);
});

test('enlaces: LLDP confirmado, única MAC probable, varias MAC inferido, troncal sin ubicar equipos', () => {
  const { devices: out, model } = applySnmp({ devices: devices(), readings: [reading()] });
  const to = (id) => model.links.filter((l) => l.to.deviceId === id);
  const lldp = to(2);
  assert.equal(lldp.length, 1);
  assert.deepEqual([lldp[0].kind, lldp[0].certainty, lldp[0].source], ['physical', 'confirmed', 'lldp']);
  assert.match(lldp[0].from.port, /puerto 4 \(ge4\)/);
  assert.equal(lldp[0].to.port, 'LAN');

  assert.deepEqual([to(3)[0].kind, to(3)[0].certainty], ['physical', 'probable']);
  assert.deepEqual(to(6).map((l) => l.certainty), ['probable']); // la MAC repetida en el mismo puerto cuenta una vez
  for (const id of [4, 5]) {
    assert.equal(to(id)[0].kind, 'inferred');
    assert.match(to(id)[0].basis, /2 equipos.*no administrable o AP/);
  }
  // El equipo de ARP (MAC agregada) también se ubica: puerto 5, VLAN 20.
  assert.equal(to(7)[0].certainty, 'probable');
  assert.deepEqual(out.find((d) => d.id === 7).snmp.locations.map((l) => [l.port, l.vlan]), [['puerto 5 (ge5)', 20]]);
  // Puerto 4 (troncal): las MAC no ubican equipos; la MAC propia (self) no cuenta.
  assert.equal(out.find((d) => d.id === 2).snmp.locations.length, 0);
  assert.ok(model.ports.find((p) => p.port.startsWith('puerto 4')).trunk);
  assert.equal(out.find((d) => d.id === 1).snmp.locations.length, 0);

  assert.equal(model.unsurveyed.length, 1);
  assert.equal(model.unsurveyed[0].name, 'ap-oficina');
  assert.match(model.unsurveyed[0].basis, /no relevado/);
});

test('tabla de reenvío incompleta: la única MAC de un puerto deja de ser probable', () => {
  const { model } = applySnmp({ devices: devices(), readings: [reading({ tables: { dot1qTpFdbTable: { status: 'truncated' } } })] });
  const l = model.links.find((x) => x.to.deviceId === 3);
  assert.deepEqual([l.kind, l.certainty], ['inferred', 'inferred']);
  assert.match(l.basis, /incompleta/);
});

test('LLDP informado por los dos extremos: un solo enlace con los dos puertos', () => {
  const routerReading = {
    ip: '192.168.0.1',
    runId: 5,
    observedAt: '2026-12-11T11:00:00.000Z',
    credential: { name: 'r', version: '3', level: 'authPriv', defaultCommunity: null },
    data: { status: 'ok', tables: {}, system: { name: 'router' }, ipForwarding: true, interfaces: [{ index: 1, name: 'eth0', mac: M('04:01') }], addresses: [], arp: [], bridge: null, vlans: [], fdb: [], lldp: { local: null, ports: [], neighbors: [{ localPort: 1, remIndex: 1, chassisIdSubtype: 'macAddress', chassisId: M('00:FE'), portIdSubtype: 'interfaceName', portId: 'ge4', portDesc: null, sysName: 'sw-core', managementAddresses: [] }] }, cdp: [] },
  };
  const { model } = applySnmp({ devices: devices(), readings: [reading(), routerReading] });
  const between = model.links.filter((l) => [l.from.deviceId, l.to.deviceId].sort().join() === '1,2');
  assert.equal(between.length, 1);
  assert.ok(between[0].from.port && between[0].to.port);
});

test('segmentación: VLAN observadas, subred inferida, discrepancia y críticos confirmados por VLAN', () => {
  const { devices: out, model } = applySnmp({ devices: devices(), readings: [reading()] });
  const stored = [{ id: 1, cidr: '192.168.0.0/24', origin: 'observed', name: 'Oficina', vlanId: 30, vlanOrigin: 'user', profileKey: 'users', notes: null, gateway: null }];
  const seg = analyzeSegmentation({ devices: out, runs: [run], stored, snmp: model });
  const v1 = seg.observedVlans.find((v) => v.id === 1);
  assert.equal(v1.name, 'default');
  assert.equal(v1.origin, 'observed');
  assert.deepEqual(v1.subnets.map((x) => x.cidr), ['192.168.0.0/24']);
  assert.equal(v1.unknownMacs, 1);
  const s = seg.segments.find((x) => x.cidr === '192.168.0.0/24');
  assert.deepEqual(s.observedVlans.list.map((x) => x.vlan), [1, 20]);
  assert.equal(s.profileKey, 'users');
  const mismatch = seg.issues.find((i) => i.rule === 'vlan-mismatch');
  assert.ok(mismatch && mismatch.certainty === 'probable' && /indicada: 30/.test(mismatch.evidence[0]));
  const crit = seg.issues.find((i) => i.rule === 'critical-in-general');
  assert.equal(crit.certainty, 'confirmed');
  assert.ok(crit.evidence.some((e) => /VLAN 1 \(SNMP\)/.test(e)));
  assert.ok(seg.notes.some((n) => /inferida/.test(n)));

  // Sin SNMP, la misma detección queda como en 1.2.0.
  const plain = analyzeSegmentation({ devices: devices(), runs: [run], stored });
  assert.equal(plain.issues.find((i) => i.rule === 'critical-in-general').certainty, 'probable');
  assert.equal(plain.issues.some((i) => i.rule === 'vlan-mismatch'), false);
  assert.deepEqual(plain.observedVlans, []);
});

test('seguridad: v2c, comunidad por defecto, gestión con equipos de usuarios y VLAN 1', () => {
  const { devices: out, model } = applySnmp({ devices: devices(), readings: [reading()] });
  const stored = [{ id: 2, cidr: '192.168.20.0/24', origin: 'user', name: 'Gestión', vlanId: 20, vlanOrigin: 'user', profileKey: 'management', notes: null, gateway: null }];
  const segmentation = analyzeSegmentation({ devices: out, runs: [run], stored, snmp: model });
  const f = analyzeCurrentSecurity({ devices: out, segmentation, runs: [run], snmp: model });
  const one = (rule) => f.filter((x) => x.rule === rule);
  assert.deepEqual(one('snmp-default-community').map((x) => [x.severity, x.certainty]), [['high', 'confirmed']]);
  assert.match(one('snmp-default-community')[0].limitations, /no prueba comunidades/);
  assert.deepEqual(one('snmp-v2c').map((x) => x.severity), ['medium']);
  const mgmt = one('untrusted-in-management-vlan');
  assert.equal(mgmt.length, 1);
  assert.deepEqual(mgmt[0].refs.devices, [7]);
  const v1 = one('vlan1-endpoints');
  assert.equal(v1[0].severity, 'low');
  assert.deepEqual(v1[0].refs.devices.sort(), [3, 4, 5, 6]);
  assert.equal(one('critical-in-user-segment')[0].severity, 'high');
  for (const x of f) assert.doesNotMatch(JSON.stringify(x), /secret|authKey|privKey/i);

  // SNMPv3: sin hallazgos de credencial.
  const v3 = applySnmp({ devices: devices(), readings: [reading({}, { name: 'v3', version: '3', level: 'authPriv', defaultCommunity: null })] });
  const f3 = analyzeCurrentSecurity({ devices: v3.devices, segmentation: analyzeSegmentation({ devices: v3.devices, runs: [run], snmp: v3.model }), runs: [run], snmp: v3.model });
  assert.equal(f3.some((x) => x.rule.startsWith('snmp-')), false);
});

test('mapa: enlaces físicos con puertos, leyenda y nota; sin SNMP, la nota de antes', () => {
  const { devices: out, model: snmp } = applySnmp({ devices: devices(), readings: [reading()] });
  const m = buildTopologyModel({ devices: out, runs: [run], segments: [], snmp });
  const phys = m.links.filter((l) => l.source);
  assert.ok(phys.some((l) => l.kind === 'physical' && l.from === 'd:1' && l.to === 'd:2' && l.fromPort));
  assert.ok(phys.some((l) => l.kind === 'physical-probable' && l.to === 'd:3'));
  assert.ok(phys.some((l) => l.kind === 'inferred' && l.to === 'd:4'));
  assert.match(m.notes[0], /Enlaces físicos de las lecturas SNMP/);
  assert.equal(m.snmp.unsurveyed.length, 1);
  const svg = renderTopologySvg(m, layoutTopology(m), { title: 'x' });
  assert.match(svg, /Físico probable/);

  const plain = buildTopologyModel({ devices: devices(), runs: [run], segments: [] });
  assert.match(plain.notes[0], /No hay enlaces físicos/);
  assert.equal(plain.snmp, null);
  // Un filtro que oculta un extremo oculta el enlace.
  const filtered = buildTopologyModel({ devices: out, runs: [run], segments: [], snmp }, { types: ['switch'] });
  assert.equal(filtered.links.some((l) => l.to === 'd:3'), false);
});
