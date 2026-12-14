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
  table('dot1qVlanCurrentTable', '1.3.6.1.2.1.17.7.1.4.2.1', [[1, 'dot1qVlanTimeMark', T.TimeTicks, na], [2, 'dot1qVlanIndexC', T.Integer, na], [4, 'dot1qVlanFdbId', T.Gauge]], [{ columnName: 'dot1qVlanTimeMark' }, { columnName: 'dot1qVlanIndexC' }]);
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
  mib.addTableRow('dot1qVlanCurrentTable', [0, 1, 1]);
  mib.addTableRow('dot1qVlanCurrentTable', [0, 20, 20]);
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

/** @param {{ withContext?: boolean }} [o] con `withContext`, el agente atiende además el contexto de prueba */
export async function startAgent({ withContext = false } = {}) {
  const port = await freeUdpPort();
  const agent = snmp.createAgent({ port, address: '127.0.0.1', transport: 'udp4' }, () => {});
  const auth = agent.getAuthorizer();
  auth.addCommunity(COMMUNITY);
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
      { number: 1, name: 'ifIndex', type: snmp.ObjectType.Integer, maxAccess: ro },
      { number: 2, name: 'ifDescr', type: snmp.ObjectType.OctetString, maxAccess: ro },
      { number: 6, name: 'ifPhysAddress', type: snmp.ObjectType.OctetString, maxAccess: ro },
      { number: 10, name: 'ifInOctets', type: snmp.ObjectType.Counter, maxAccess: ro },
    ],
    tableIndex: [{ columnName: 'ifIndex' }],
  });
  agent.registerProvider({ name: 'ifHCInOctets', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.31.1.1.1.6.1', scalarType: snmp.ObjectType.Counter64, maxAccess: ro });
  const mib = agent.getMib();
  mib.setScalarValue('sysDescr', SYS_DESCR);
  mib.setScalarValue('sysObjectID', '1.3.6.1.4.1.99999.1');
  mib.setScalarValue('sysUpTime', 123456);
  mib.setScalarValue('sysName', 'agente-prueba');
  mib.setScalarValue('ifHCInOctets', Buffer.from('0100000000000000', 'hex'));
  for (let i = 1; i <= IF_ROWS; i++) {
    mib.addTableRow('ifTable', [i, `puerto-${i}`, Buffer.from([0x02, 0, 0, 0, 0, i]), i * 10]);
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
