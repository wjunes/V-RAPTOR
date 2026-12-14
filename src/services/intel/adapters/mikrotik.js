/**
 * Adaptador de MikroTik RouterOS por SNMP (fase 15, bloque 15.5).
 *
 * SIN PROBAR CON EQUIPO REAL (N-D8): validado solo con muestras sintéticas.
 *
 * Además de lo estándar, lee de MIKROTIK-MIB (revisión 2026-07-07) la versión de RouterOS
 * (`mtxrLicVersion`), el número de serie y la versión del firmware de la placa, y la tabla de
 * vecinos de RouterOS (`mtxrNeighborTable`), que reúne lo descubierto por MNDP, CDP y LLDP. La
 * interfaz local de cada vecino (`mtxrNeighborInterfaceID`) es un índice propio de RouterOS que no
 * está verificado que coincida con `ifIndex`: el vecino queda sin interfaz local.
 */
import { interpret, snmpValues, octetsToMac } from '../../snmp/mibs.js';
import { hint, scalarText, withHints } from './common.js';

const ENTERPRISE = 14988;
const SOURCE = 'snmp:MIKROTIK-MIB';
const NEIGHBOR_ENTRY = '1.3.6.1.4.1.14988.1.1.11.1.1';

/** «RouterOS RB4011iGS+» → «RB4011iGS+». */
export const routerOsModel = (descr) => (typeof descr === 'string' ? (/^RouterOS\s+(\S.{0,63})$/.exec(descr.trim())?.[1].trim() ?? null) : null);

const NEIGHBOR_TABLE = Object.freeze({
  key: 'mikrotikNeighborTable',
  mib: 'MIKROTIK-MIB',
  columns: Object.freeze({
    ipAddress: `${NEIGHBOR_ENTRY}.2`,
    macAddress: `${NEIGHBOR_ENTRY}.3`,
    version: `${NEIGHBOR_ENTRY}.4`,
    platform: `${NEIGHBOR_ENTRY}.5`,
    identity: `${NEIGHBOR_ENTRY}.6`,
  }),
});

export const mikrotik = Object.freeze({
  id: 'mikrotik',
  vendor: 'MikroTik',
  name: 'MikroTik RouterOS (SNMP)',
  version: 1,
  match(identity) {
    if (identity?.enterprise === ENTERPRISE) return { score: 80, reason: 'sysObjectID de MikroTik (empresa 14988 de IANA).' };
    if (/^RouterOS\b/.test(identity?.descr ?? '')) return { score: 40, reason: 'sysDescr empieza con RouterOS.' };
    return null;
  },
  snmp: Object.freeze({
    scalars: Object.freeze({
      mtxrLicVersion: '1.3.6.1.4.1.14988.1.1.4.4.0',
      mtxrSerialNumber: '1.3.6.1.4.1.14988.1.1.7.3.0',
      mtxrFirmwareVersion: '1.3.6.1.4.1.14988.1.1.7.4.0',
    }),
    tables: Object.freeze([NEIGHBOR_TABLE]),
  }),
  normalize(raw) {
    const s = mikrotik.snmp.scalars;
    const { rowsOf, textOrHex } = snmpValues;
    const base = interpret(raw);
    const version = scalarText(raw, s.mtxrLicVersion);
    const data = withHints(base, [
      hint('os', version ? `RouterOS ${version}` : null, SOURCE, 'confirmed'),
      hint('serial', scalarText(raw, s.mtxrSerialNumber), SOURCE, 'confirmed'),
      hint('firmware', scalarText(raw, s.mtxrFirmwareVersion), SOURCE, 'confirmed'),
      hint('model', routerOsModel(base.system?.descr), 'snmp:sysDescr'),
    ]);
    const text = (v) => (v?.type === 'octets' ? (textOrHex(v.value) || null) : null);
    const vendorNeighbors = rowsOf(NEIGHBOR_TABLE, raw.walks ?? {}).map((r) => {
      const ip = r.ipAddress?.type === 'ip' && r.ipAddress.value !== '0.0.0.0' ? r.ipAddress.value : null;
      const platform = text(r.platform);
      const version = text(r.version);
      return {
        protocol: 'mikrotik',
        remoteChassisId: r.macAddress?.type === 'octets' ? octetsToMac(r.macAddress.value) : null,
        remoteName: text(r.identity),
        platform,
        remoteDescr: [platform, version].filter(Boolean).join(' ') || null,
        managementAddresses: ip ? [ip] : [],
      };
    }).filter((n) => n.remoteChassisId || n.remoteName || n.managementAddresses.length);
    return { ...data, vendorNeighbors, sources: { neighbors: [NEIGHBOR_TABLE.key] } };
  },
});
