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

export async function startAgent() {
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
  return {
    port,
    close: () => new Promise((resolve) => { agent.close(); setTimeout(resolve, 20); }),
  };
}
