/**
 * Agente SNMP de prueba (solo pruebas; la app nunca crea agentes).
 *
 * Usa el agente que trae net-snmp, escuchando en 127.0.0.1 y en un puerto UDP alto libre.
 * Nada sale de este equipo. Datos de muestra mínimos, inventados para la prueba y
 * marcados como tales en sysDescr.
 */
import dgram from 'node:dgram';
import snmp from 'net-snmp';

export const COMMUNITY = 'vraptor-prueba-2c';
/**
 * Comunidad que el agente acepta solo con índice (`comunidad@20`, bloque 15.5): sin el índice, el
 * agente no responde. Comprueba que el cliente envía de verdad la comunidad indexada.
 */
export const INDEXED = Object.freeze({ community: 'vraptor-solo-indexada', vlan: 20 });

/** Usuarios SNMPv3 de prueba: uno por combinación que interesa verificar. */
export const USERS = Object.freeze({
  noauth: { user: 'u-noauth', level: 'noAuthNoPriv' },
  sha256aes128: { user: 'u-sha256-aes128', level: 'authPriv', authProtocol: 'sha256', authKey: 'clave-auth-prueba', privProtocol: 'aes128', privKey: 'clave-priv-prueba' },
  md5des: { user: 'u-md5-des', level: 'authPriv', authProtocol: 'md5', authKey: 'clave-auth-prueba', privProtocol: 'des', privKey: 'clave-priv-prueba' },
  sha1auth: { user: 'u-sha1', level: 'authNoPriv', authProtocol: 'sha', authKey: 'clave-auth-prueba' },
  sha512aes256b: { user: 'u-sha512-aes256b', level: 'authPriv', authProtocol: 'sha512', authKey: 'clave-auth-prueba', privProtocol: 'aes256b', privKey: 'clave-priv-prueba' },
  sha384aes256r: { user: 'u-sha384-aes256r', level: 'authPriv', authProtocol: 'sha384', authKey: 'clave-auth-prueba', privProtocol: 'aes256r', privKey: 'clave-priv-prueba' },
  sha224aes128: { user: 'u-sha224-aes128', level: 'authPriv', authProtocol: 'sha224', authKey: 'clave-auth-prueba', privProtocol: 'aes128', privKey: 'clave-priv-prueba' },
});

const PRIV = { des: 'des', aes128: 'aes', aes256b: 'aes256b', aes256r: 'aes256r' };

export const SYS_DESCR = 'Agente de prueba de V-RAPTOR (datos de muestra)';
export const IF_ROWS = 60;
/** Columnas de ifTable que tiene el agente (bloque 15.4: tipo, MTU, estados, contadores, errores). */
export const IF_COLUMNS = 18;
/** Counter64 de muestra, en un OID de la empresa de prueba (no en ifXTable, que el agente no tiene). */
export const COUNTER64_OID = '1.3.6.1.4.1.99999.2.0';

/**
 * Interfaces 1 a 4 (bloque 15.4, inventadas): velocidad, dúplex y contadores de 32 bits.
 * - 1: 1 Gb/s, dúplex completo, sin errores;
 * - 2: 100 Mb/s en dúplex medio (hallazgo);
 * - 3: 1 Gb/s con 3 % de errores de entrada (hallazgo); es troncal y no tiene vecino (hallazgo);
 * - 4: troncal hacia el router, con vecino LLDP.
 * Las 5 a 60: sin velocidad, apagadas y con contadores en cero.
 */
export const PORTS = Object.freeze({
  1: { speed: 1e9, duplex: 3, inUcast: 200000, inNUcast: 1000, inErrors: 0, outUcast: 150000, outNUcast: 500, outErrors: 0 },
  2: { speed: 1e8, duplex: 2, inUcast: 50000, inNUcast: 100, inErrors: 0, outUcast: 40000, outNUcast: 100, outErrors: 0 },
  3: { speed: 1e9, duplex: 3, inUcast: 95000, inNUcast: 5000, inErrors: 3000, outUcast: 80000, outNUcast: 0, outErrors: 0 },
  4: { speed: 1e9, duplex: 3, inUcast: 900000, inNUcast: 2000, inErrors: 2, outUcast: 800000, outNUcast: 1000, outErrors: 0 },
});

/**
 * Rutas de muestra (bloque 15.4, inventadas): la red conectada, la ruta por omisión estática y una
 * red aprendida por OSPF, las dos por 10.0.0.1 (el router de prueba).
 */
export const ROUTES = Object.freeze([
  { dest: '10.0.0.0', prefix: 24, nextHop: null, ifIndex: 1, type: 3, proto: 2, metric: 0 },
  { dest: '0.0.0.0', prefix: 0, nextHop: '10.0.0.1', ifIndex: 4, type: 4, proto: 3, metric: 1 },
  { dest: '192.168.50.0', prefix: 24, nextHop: '10.0.0.1', ifIndex: 4, type: 4, proto: 13, metric: 20 },
]);

/** Puerto UDP libre en 127.0.0.1 (el agente no acepta 0: lo convierte en 161). */
export async function freeUdpPort() {
  const s = dgram.createSocket('udp4');
  await new Promise((resolve) => s.bind(0, '127.0.0.1', resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

/**
 * Datos de muestra de un switch de capa 3, inventados para la prueba (MAC administradas
 * localmente 02:00:…, red 10.0.0.0/24). Cuatro puertos de bridge (ifIndex 1–4):
 * - puerto 1: un equipo (VLAN 1); puerto 2: dos equipos (VLAN 1); puerto 3: una cámara (VLAN 20);
 * - puerto 4: enlace hacia "router-prueba", informado por LLDP.
 */
export const SWITCH = Object.freeze({
  bridgeMac: '02:00:00:00:00:FE',
  routerMac: '02:00:00:00:04:01',
  hosts: Object.freeze([
    { mac: '02:00:00:00:01:01', port: 1, vlan: 1, ip: '10.0.0.10' },
    { mac: '02:00:00:00:02:01', port: 2, vlan: 1, ip: null },
    { mac: '02:00:00:00:02:02', port: 2, vlan: 1, ip: null },
    { mac: '02:00:00:00:03:01', port: 3, vlan: 20, ip: null },
    { mac: '02:00:00:00:04:01', port: 4, vlan: 1, ip: '10.0.0.1' },
  ]),
  // ENTITY-MIB (bloque 15.3): chasis, módulo, un puerto (no se guarda) y una fuente. Inventado.
  entities: Object.freeze([
    { index: 1, descr: 'Switch de prueba (datos de muestra)', containedIn: 0, class: 3, name: 'Chasis', hw: 'rev-A', fw: 'fw-0.9', sw: '1.2.3', serial: 'PRUEBA-0001', mfg: 'Agente de prueba', model: 'VR-PRUEBA-24' },
    { index: 2, descr: 'Módulo de puertos', containedIn: 1, class: 9, name: 'Módulo 0', hw: '', fw: '', sw: '', serial: 'PRUEBA-M-01', mfg: 'Agente de prueba', model: 'VR-MOD-4' },
    { index: 3, descr: 'Puerto 1', containedIn: 2, class: 10, name: 'puerto-1', hw: '', fw: '', sw: '', serial: '', mfg: '', model: '' },
    { index: 4, descr: 'Fuente', containedIn: 1, class: 6, name: 'Fuente 0', hw: '', fw: '', sw: '', serial: '', mfg: '', model: '' },
  ]),
});

const mac = (text) => Buffer.from(text.replace(/:/g, ''), 'hex');

function addSwitchTables(agent) {
  const ro = snmp.MaxAccess['read-only'];
  const na = snmp.MaxAccess['not-accessible'];
  const T = snmp.ObjectType;
  const scalar = (name, oid, scalarType) => agent.registerProvider({ name, type: snmp.MibProviderType.Scalar, oid, scalarType, maxAccess: ro });
  const table = (name, oid, columns, index) =>
    agent.registerProvider({
      name,
      type: snmp.MibProviderType.Table,
      oid,
      maxAccess: na,
      tableColumns: columns.map(([number, colName, type, access = ro]) => ({ number, name: colName, type, maxAccess: access })),
      tableIndex: index,
    });
  scalar('ipForwarding', '1.3.6.1.2.1.4.1', T.Integer);
  scalar('dot1dBaseBridgeAddress', '1.3.6.1.2.1.17.1.1', T.OctetString);
  scalar('dot1dBaseNumPorts', '1.3.6.1.2.1.17.1.2', T.Integer);
  scalar('lldpLocChassisIdSubtype', '1.0.8802.1.1.2.1.3.1', T.Integer);
  scalar('lldpLocChassisId', '1.0.8802.1.1.2.1.3.2', T.OctetString);
  scalar('lldpLocSysName', '1.0.8802.1.1.2.1.3.3', T.OctetString);
  table('dot1dBasePortTable', '1.3.6.1.2.1.17.1.4.1', [[1, 'dot1dBasePort', T.Integer], [2, 'dot1dBasePortIfIndex', T.Integer]], [{ columnName: 'dot1dBasePort' }]);
  table('dot1qVlanStaticTable', '1.3.6.1.2.1.17.7.1.4.3.1', [[1, 'dot1qVlanStaticName', T.OctetString], [2, 'dot1qVlanStaticEgressPorts', T.OctetString], [4, 'dot1qVlanStaticUntaggedPorts', T.OctetString], [99, 'dot1qVlanIndex', T.Integer, na]], [{ columnName: 'dot1qVlanIndex' }]);
  table('dot1qVlanCurrentTable', '1.3.6.1.2.1.17.7.1.4.2.1', [
    [1, 'dot1qVlanTimeMark', T.TimeTicks, na], [2, 'dot1qVlanIndexC', T.Integer, na], [3, 'dot1qVlanFdbId', T.Gauge],
    [4, 'dot1qVlanCurrentEgressPorts', T.OctetString], [5, 'dot1qVlanCurrentUntaggedPorts', T.OctetString], [6, 'dot1qVlanStatus', T.Integer],
  ], [{ columnName: 'dot1qVlanTimeMark' }, { columnName: 'dot1qVlanIndexC' }]);
  table('dot3StatsTable', '1.3.6.1.2.1.10.7.2.1', [[1, 'dot3StatsIndex', T.Integer, na], [19, 'dot3StatsDuplexStatus', T.Integer]], [{ columnName: 'dot3StatsIndex' }]);
  scalar('inetCidrRouteNumber', '1.3.6.1.2.1.4.24.6', T.Gauge);
  table('inetCidrRouteTable', '1.3.6.1.2.1.4.24.7.1', [
    [1, 'inetCidrRouteDestType', T.Integer, na], [2, 'inetCidrRouteDest', T.OctetString, na], [3, 'inetCidrRoutePfxLen', T.Gauge, na],
    [4, 'inetCidrRoutePolicy', T.OID, na], [5, 'inetCidrRouteNextHopType', T.Integer, na], [6, 'inetCidrRouteNextHop', T.OctetString, na],
    [7, 'inetCidrRouteIfIndex', T.Integer], [8, 'inetCidrRouteType', T.Integer], [9, 'inetCidrRouteProto', T.Integer], [12, 'inetCidrRouteMetric1', T.Integer],
  ], ['inetCidrRouteDestType', 'inetCidrRouteDest', 'inetCidrRoutePfxLen', 'inetCidrRoutePolicy', 'inetCidrRouteNextHopType', 'inetCidrRouteNextHop'].map((columnName) => ({ columnName })));
  table('dot1qPortVlanTable', '1.3.6.1.2.1.17.7.1.4.5.1', [[1, 'dot1qPvid', T.Gauge], [99, 'dot1qPortIdx', T.Integer, na]], [{ columnName: 'dot1qPortIdx' }]);
  table('dot1qTpFdbTable', '1.3.6.1.2.1.17.7.1.2.2.1', [[1, 'dot1qTpFdbAddress', T.OctetString, na], [2, 'dot1qTpFdbPort', T.Integer], [3, 'dot1qTpFdbStatus', T.Integer], [99, 'dot1qFdbId', T.Gauge, na]], [{ columnName: 'dot1qFdbId' }, { columnName: 'dot1qTpFdbAddress', length: 6 }]);
  table('lldpLocPortTable', '1.0.8802.1.1.2.1.3.7.1', [[1, 'lldpLocPortNum', T.Integer, na], [2, 'lldpLocPortIdSubtype', T.Integer], [3, 'lldpLocPortId', T.OctetString], [4, 'lldpLocPortDesc', T.OctetString]], [{ columnName: 'lldpLocPortNum' }]);
  table('lldpRemTable', '1.0.8802.1.1.2.1.4.1.1', [
    [1, 'lldpRemTimeMark', T.TimeTicks, na], [2, 'lldpRemLocalPortNum', T.Integer, na], [3, 'lldpRemIndex', T.Integer, na],
    [4, 'lldpRemChassisIdSubtype', T.Integer], [5, 'lldpRemChassisId', T.OctetString], [6, 'lldpRemPortIdSubtype', T.Integer], [7, 'lldpRemPortId', T.OctetString],
    [8, 'lldpRemPortDesc', T.OctetString], [9, 'lldpRemSysName', T.OctetString], [10, 'lldpRemSysDesc', T.OctetString], [11, 'lldpRemSysCapSupported', T.OctetString], [12, 'lldpRemSysCapEnabled', T.OctetString],
  ], [{ columnName: 'lldpRemTimeMark' }, { columnName: 'lldpRemLocalPortNum' }, { columnName: 'lldpRemIndex' }]);
  table('lldpRemManAddrTable', '1.0.8802.1.1.2.1.4.2.1', [
    [1, 'lldpRemManAddrSubtype', T.Integer, na], [2, 'lldpRemManAddr', T.OctetString, na], [3, 'lldpRemManAddrIfSubtype', T.Integer],
    [91, 'mTimeMark', T.TimeTicks, na], [92, 'mLocalPort', T.Integer, na], [93, 'mRemIndex', T.Integer, na],
  ], [{ columnName: 'mTimeMark' }, { columnName: 'mLocalPort' }, { columnName: 'mRemIndex' }, { columnName: 'lldpRemManAddrSubtype' }, { columnName: 'lldpRemManAddr' }]);
  table('ipAddressTable', '1.3.6.1.2.1.4.34.1', [[1, 'ipAddressAddrType', T.Integer, na], [2, 'ipAddressAddr', T.OctetString, na], [3, 'ipAddressIfIndex', T.Integer], [4, 'ipAddressType', T.Integer], [5, 'ipAddressPrefix', T.OID]], [{ columnName: 'ipAddressAddrType' }, { columnName: 'ipAddressAddr' }]);
  table('lldpPortConfigTable', '1.0.8802.1.1.2.1.1.6.1', [[1, 'lldpPortConfigPortNum', T.Integer, na], [2, 'lldpPortConfigAdminStatus', T.Integer]], [{ columnName: 'lldpPortConfigPortNum' }]);
  table('entPhysicalTable', '1.3.6.1.2.1.47.1.1.1.1', [
    [1, 'entPhysicalIndex', T.Integer, na], [2, 'entPhysicalDescr', T.OctetString], [4, 'entPhysicalContainedIn', T.Integer], [5, 'entPhysicalClass', T.Integer],
    [7, 'entPhysicalName', T.OctetString], [8, 'entPhysicalHardwareRev', T.OctetString], [9, 'entPhysicalFirmwareRev', T.OctetString], [10, 'entPhysicalSoftwareRev', T.OctetString],
    [11, 'entPhysicalSerialNum', T.OctetString], [12, 'entPhysicalMfgName', T.OctetString], [13, 'entPhysicalModelName', T.OctetString],
  ], [{ columnName: 'entPhysicalIndex' }]);
  table('ipNetToPhysicalTable', '1.3.6.1.2.1.4.35.1', [[1, 'ipNetToPhysicalIfIndex', T.Integer, na], [2, 'ipNetToPhysicalNetAddressType', T.Integer, na], [3, 'ipNetToPhysicalNetAddress', T.OctetString, na], [4, 'ipNetToPhysicalPhysAddress', T.OctetString], [6, 'ipNetToPhysicalType', T.Integer]], [{ columnName: 'ipNetToPhysicalIfIndex' }, { columnName: 'ipNetToPhysicalNetAddressType' }, { columnName: 'ipNetToPhysicalNetAddress' }]);

  const mib = agent.getMib();
  mib.setScalarValue('ipForwarding', 1);
  mib.setScalarValue('dot1dBaseBridgeAddress', mac(SWITCH.bridgeMac));
  mib.setScalarValue('dot1dBaseNumPorts', 4);
  mib.setScalarValue('lldpLocChassisIdSubtype', 4);
  mib.setScalarValue('lldpLocChassisId', mac(SWITCH.bridgeMac));
  mib.setScalarValue('lldpLocSysName', 'agente-prueba');
  for (let p = 1; p <= 4; p++) {
    mib.addTableRow('dot1dBasePortTable', [p, p]);
    mib.addTableRow('dot1qPortVlanTable', [p === 3 ? 20 : 1, p]);
    mib.addTableRow('lldpLocPortTable', [p, 5, `puerto-${p}`, `Puerto ${p}`]);
  }
  mib.addTableRow('dot1qVlanStaticTable', ['default', Buffer.from([0xf0]), Buffer.from([0xc0]), 1]);
  mib.addTableRow('dot1qVlanStaticTable', ['camaras', Buffer.from([0x30]), Buffer.from([0x20]), 20]);
  // VLAN activas, con los mismos puertos que las configuradas (permanent = 2).
  mib.addTableRow('dot1qVlanCurrentTable', [0, 1, 1, Buffer.from([0xf0]), Buffer.from([0xc0]), 2]);
  mib.addTableRow('dot1qVlanCurrentTable', [0, 20, 20, Buffer.from([0x30]), Buffer.from([0x20]), 2]);
  for (const [p, x] of Object.entries(PORTS)) mib.addTableRow('dot3StatsTable', [Number(p), x.duplex]);
  mib.setScalarValue('inetCidrRouteNumber', ROUTES.length);
  for (const r of ROUTES) {
    const ip = (t) => Buffer.from(t.split('.').map(Number));
    mib.addTableRow('inetCidrRouteTable', [1, ip(r.dest), r.prefix, '0.0', r.nextHop ? 1 : 0, r.nextHop ? ip(r.nextHop) : Buffer.alloc(0), r.ifIndex, r.type, r.proto, r.metric]);
  }
  for (const h of SWITCH.hosts) mib.addTableRow('dot1qTpFdbTable', [mac(h.mac), h.port, 3, h.vlan]);
  mib.addTableRow('lldpRemTable', [0, 4, 1, 4, mac(SWITCH.routerMac), 5, 'ge-0/0/1', 'enlace al switch', 'router-prueba', 'Router de prueba (datos de muestra)', Buffer.from([0x28, 0]), Buffer.from([0x08, 0])]);
  mib.addTableRow('lldpRemManAddrTable', [1, Buffer.from([10, 0, 0, 1]), 2, 0, 4, 1]);
  for (let p = 1; p <= 4; p++) mib.addTableRow('lldpPortConfigTable', [p, 3]);
  for (const e of SWITCH.entities) mib.addTableRow('entPhysicalTable', [e.index, e.descr, e.containedIn, e.class, e.name, e.hw, e.fw, e.sw, e.serial, e.mfg, e.model]);
  mib.addTableRow('ipAddressTable', [1, Buffer.from([10, 0, 0, 2]), 1, 1, '1.3.6.1.2.1.4.32.1.5.1.1.4.10.0.0.0.24']);
  for (const h of SWITCH.hosts.filter((x) => x.ip)) mib.addTableRow('ipNetToPhysicalTable', [1, 1, Buffer.from(h.ip.split('.').map(Number)), mac(h.mac), 3]);
}

/** Contexto SNMPv3 de prueba y el nombre que responde el agente detrás de él (bloque 15.3). */
export const CONTEXT = Object.freeze({ name: 'vlan-20', sysName: 'agente-contexto-vlan20', proxyUser: 'u-proxy' });

/**
 * Agente secundario para probar contextos SNMPv3: el agente principal lo atiende como proxy para
 * el contexto `CONTEXT.name` (el agente de net-snmp solo admite contextos por reenvío).
 */
async function startContextTarget() {
  const port = await freeUdpPort();
  const agent = snmp.createAgent({ port, address: '127.0.0.1', transport: 'udp4' }, () => {});
  agent.getAuthorizer().addUser({ name: CONTEXT.proxyUser, level: snmp.SecurityLevel.noAuthNoPriv });
  const ro = snmp.MaxAccess['read-only'];
  agent.registerProvider({ name: 'sysName', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.1.5', scalarType: snmp.ObjectType.OctetString, maxAccess: ro });
  agent.getMib().setScalarValue('sysName', CONTEXT.sysName);
  return { port, agent };
}

/**
 * @param {{ withContext?: boolean, objectId?: string }} [o] con `withContext`, el agente atiende además el
 *   contexto de prueba; `objectId`, el sysObjectID que responde (15.5: uno sintético bajo la empresa
 *   de un fabricante, para elegir su adaptador)
 */
export async function startAgent({ withContext = false, objectId = '1.3.6.1.4.1.99999.1' } = {}) {
  const port = await freeUdpPort();
  const agent = snmp.createAgent({ port, address: '127.0.0.1', transport: 'udp4' }, () => {});
  const auth = agent.getAuthorizer();
  auth.addCommunity(COMMUNITY);
  auth.addCommunity(`${INDEXED.community}@${INDEXED.vlan}`);
  for (const u of Object.values(USERS)) {
    const user = { name: u.user, level: snmp.SecurityLevel[u.level] };
    if (u.authProtocol) Object.assign(user, { authProtocol: snmp.AuthProtocols[u.authProtocol], authKey: u.authKey });
    if (u.privProtocol) Object.assign(user, { privProtocol: snmp.PrivProtocols[PRIV[u.privProtocol]], privKey: u.privKey });
    auth.addUser(user);
  }
  const ro = snmp.MaxAccess['read-only'];
  agent.registerProvider({ name: 'sysDescr', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.1.1', scalarType: snmp.ObjectType.OctetString, maxAccess: ro });
  agent.registerProvider({ name: 'sysObjectID', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.1.2', scalarType: snmp.ObjectType.OID, maxAccess: ro });
  agent.registerProvider({ name: 'sysUpTime', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.1.3', scalarType: snmp.ObjectType.TimeTicks, maxAccess: ro });
  agent.registerProvider({ name: 'sysName', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.1.5', scalarType: snmp.ObjectType.OctetString, maxAccess: ro });
  agent.registerProvider({
    name: 'ifTable',
    type: snmp.MibProviderType.Table,
    oid: '1.3.6.1.2.1.2.2.1',
    maxAccess: snmp.MaxAccess['not-accessible'],
    tableColumns: [
      [1, 'ifIndex', snmp.ObjectType.Integer], [2, 'ifDescr', snmp.ObjectType.OctetString], [3, 'ifType', snmp.ObjectType.Integer], [4, 'ifMtu', snmp.ObjectType.Integer],
      [5, 'ifSpeed', snmp.ObjectType.Gauge], [6, 'ifPhysAddress', snmp.ObjectType.OctetString], [7, 'ifAdminStatus', snmp.ObjectType.Integer], [8, 'ifOperStatus', snmp.ObjectType.Integer],
      [10, 'ifInOctets', snmp.ObjectType.Counter], [11, 'ifInUcastPkts', snmp.ObjectType.Counter], [12, 'ifInNUcastPkts', snmp.ObjectType.Counter], [13, 'ifInDiscards', snmp.ObjectType.Counter],
      [14, 'ifInErrors', snmp.ObjectType.Counter], [16, 'ifOutOctets', snmp.ObjectType.Counter], [17, 'ifOutUcastPkts', snmp.ObjectType.Counter], [18, 'ifOutNUcastPkts', snmp.ObjectType.Counter],
      [19, 'ifOutDiscards', snmp.ObjectType.Counter], [20, 'ifOutErrors', snmp.ObjectType.Counter],
    ].map(([number, name, type]) => ({ number, name, type, maxAccess: ro })),
    tableIndex: [{ columnName: 'ifIndex' }],
  });
  agent.registerProvider({ name: 'counter64Muestra', type: snmp.MibProviderType.Scalar, oid: COUNTER64_OID.replace(/\.0$/, ''), scalarType: snmp.ObjectType.Counter64, maxAccess: ro });
  const mib = agent.getMib();
  mib.setScalarValue('sysDescr', SYS_DESCR);
  mib.setScalarValue('sysObjectID', objectId);
  mib.setScalarValue('sysUpTime', 123456);
  mib.setScalarValue('sysName', 'agente-prueba');
  mib.setScalarValue('counter64Muestra', Buffer.from('0100000000000000', 'hex'));
  for (let i = 1; i <= IF_ROWS; i++) {
    const p = PORTS[i] ?? { speed: 0, inUcast: 0, inNUcast: 0, inErrors: 0, outUcast: 0, outNUcast: 0, outErrors: 0 };
    const up = PORTS[i] ? 1 : 2;
    mib.addTableRow('ifTable', [i, `puerto-${i}`, 6, 1500, p.speed, Buffer.from([0x02, 0, 0, 0, 0, i]), 1, up, i * 10, p.inUcast, p.inNUcast, 0, p.inErrors, i * 20, p.outUcast, p.outNUcast, 0, p.outErrors]);
  }
  addSwitchTables(agent);
  let target = null;
  if (withContext) {
    target = await startContextTarget();
    agent.getForwarder().addProxy({ context: CONTEXT.name, target: '127.0.0.1', port: target.port, transport: 'udp4', user: { name: CONTEXT.proxyUser, level: snmp.SecurityLevel.noAuthNoPriv } });
  }
  return {
    port,
    close: () => new Promise((resolve) => {
      if (target) agent.getForwarder().deleteProxy(CONTEXT.name);
      agent.close();
      target?.agent.close();
      setTimeout(resolve, 20);
    }),
  };
}
