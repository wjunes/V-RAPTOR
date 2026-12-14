/**
 * Cliente SNMP de solo lectura (fase 12, bloque 11; especificación §8).
 *
 * Único módulo de la app que importa `net-snmp`. Solo expone lectura: get, getNext,
 * getBulk y walk (por GETBULK). No hay set, traps, informes, agentes ni receptores:
 * una prueba (tests/unit/snmp-client.test.js) verifica que ningún archivo de src/ los use.
 *
 * - Versiones: SNMPv2c y SNMPv3 (sin SNMPv1, S-D2).
 * - Destinos: solo direcciones IP literales locales (privadas, enlace local, loopback o ULA).
 * - Ritmo: una consulta a la vez por cliente, con una pausa entre consultas.
 * - Límite de valores por cliente (un cliente = un equipo consultado).
 * - Cancelable con un AbortSignal.
 * - Contexto SNMPv3 por consulta (fase 15, bloque 15.3): `{ context }` en get, getNext, getBulk y
 *   walk. Usa la misma sesión, así que comparte el ritmo y el límite de valores del equipo. Solo
 *   con SNMPv3.
 * - Comunidad indexada de SNMPv2c (bloque 15.5): `{ communityIndex }` envía la consulta con la
 *   comunidad `comunidad@<índice>` (en Cisco, el índice es la VLAN). Solo con v2c, índice de 1 a
 *   4094, en la misma sesión y restablecida al terminar cada consulta.
 * - Los errores nunca incluyen el mensaje de net-snmp (puede contener la comunidad):
 *   se convierten en VRaptorError con un motivo estable en `reason`.
 *
 * Corre solo en el proceso principal; el renderer no lo importa.
 */
import { getCiphers } from 'node:crypto';
import net from 'node:net';
import snmp from 'net-snmp';
import { ErrorCode, VRaptorError } from '../../core/errors.js';
import { classifyIp } from '../../core/net-address.js';
import { SNMP_AUTH_PROTOCOLS as AUTH_PROTOCOLS, SNMP_LEVELS as LEVELS, SNMP_PRIV_PROTOCOLS as PRIV_PROTOCOLS } from '../../core/topology-model.js';

/** Valores permitidos: src/core/topology-model.js (los mismos que exige la base). */
export { SNMP_AUTH_PROTOCOLS as AUTH_PROTOCOLS, SNMP_PRIV_PROTOCOLS as PRIV_PROTOCOLS, SNMP_LEVELS as LEVELS } from '../../core/topology-model.js';

const PRIV_MAP = Object.freeze({ des: 'des', aes128: 'aes', aes256b: 'aes256b', aes256r: 'aes256r' });
/** Algoritmo de `crypto` que usa net-snmp para cada protocolo de privacidad. */
const PRIV_CIPHERS = Object.freeze({ des: 'des-cbc', aes128: 'aes-128-cfb', aes256b: 'aes-256-cfb', aes256r: 'aes-256-cfb' });

/**
 * ¿Tiene el motor criptográfico el cifrado de este protocolo? En Electron (BoringSSL) están
 * todos; en Node 24 (OpenSSL 3) DES requiere el proveedor heredado y no está.
 */
export const privAvailable = (protocol) => getCiphers().includes(PRIV_CIPHERS[protocol]);

export const LIMITS = Object.freeze({
  timeoutMs: { min: 500, max: 10_000, default: 2000 },
  retries: { min: 0, max: 3, default: 1 },
  pauseMs: { min: 0, max: 1000, default: 20 },
  maxRepetitions: { min: 1, max: 50, default: 20 },
  maxValues: { min: 1, max: 50_000, default: 50_000 },
  oidsPerRequest: 32,
});

/** Motivos de error estables (`err.reason`). */
export const Reason = Object.freeze({
  INVALID: 'invalid',
  TIMEOUT: 'timeout',
  AUTH: 'auth',
  AGENT: 'agent-error',
  PROTOCOL: 'protocol',
  SOCKET: 'socket',
  ABORTED: 'aborted',
  CLOSED: 'closed',
});

const MESSAGES = Object.freeze({
  [Reason.INVALID]: [ErrorCode.INVALID_ARG, 'Los parámetros de la consulta SNMP no son válidos.'],
  [Reason.TIMEOUT]: [ErrorCode.TIMEOUT, 'El equipo no respondió por SNMP: no está accesible, no tiene SNMP habilitado o la comunidad o las claves no son correctas (muchos equipos no responden en esos casos).'],
  [Reason.AUTH]: [ErrorCode.PERMISSION, 'El equipo rechazó la credencial SNMP.'],
  [Reason.AGENT]: [ErrorCode.PROCESS_FAILED, 'El equipo respondió con un error SNMP.'],
  [Reason.PROTOCOL]: [ErrorCode.PROCESS_FAILED, 'La respuesta SNMP del equipo no es válida.'],
  [Reason.SOCKET]: [ErrorCode.TCP_UNREACHABLE, 'No se pudo enviar la consulta SNMP.'],
  [Reason.ABORTED]: [ErrorCode.CANCELLED, 'La consulta SNMP fue cancelada.'],
  [Reason.CLOSED]: [ErrorCode.CANCELLED, 'La sesión SNMP ya está cerrada.'],
});

/** Error de SNMP sin datos sensibles: solo el motivo y, si corresponde, un código estable. */
export function snmpError(reason, detail) {
  const [code, message] = MESSAGES[reason] ?? MESSAGES[Reason.PROTOCOL];
  const err = new VRaptorError(code, { message, detail: detail ? `${reason}: ${detail}` : reason });
  err.reason = reason;
  return err;
}

const invalid = (detail) => snmpError(Reason.INVALID, detail);

const PRINTABLE = /^[\x20-\x7e]+$/;

function text(value, name, min, max) {
  if (typeof value !== 'string' || value.length < min || value.length > max || !PRINTABLE.test(value)) throw invalid(name);
  return value;
}

/**
 * Valida una credencial y la convierte al formato de net-snmp. Esquema cerrado.
 * v2c: { version: '2c', community }
 * v3:  { version: '3', user, level, authProtocol?, authKey?, privProtocol?, privKey? }
 */
export function normalizeCredential(c) {
  if (!c || typeof c !== 'object') throw invalid('credential');
  if (c.version === '2c') {
    const extra = Object.keys(c).filter((k) => !['version', 'community'].includes(k));
    if (extra.length) throw invalid('credential');
    return { version: '2c', community: text(c.community, 'community', 1, 255) };
  }
  if (c.version !== '3') throw invalid('version');
  const allowed = ['version', 'user', 'level', 'authProtocol', 'authKey', 'privProtocol', 'privKey'];
  if (Object.keys(c).some((k) => !allowed.includes(k))) throw invalid('credential');
  if (!LEVELS.includes(c.level)) throw invalid('level');
  const user = { name: text(c.user, 'user', 1, 32), level: snmp.SecurityLevel[c.level] };
  const needsAuth = c.level !== 'noAuthNoPriv';
  const needsPriv = c.level === 'authPriv';
  if (needsAuth) {
    if (!AUTH_PROTOCOLS.includes(c.authProtocol)) throw invalid('authProtocol');
    user.authProtocol = snmp.AuthProtocols[c.authProtocol];
    user.authKey = text(c.authKey, 'authKey', 8, 255);
  } else if (c.authProtocol !== undefined || c.authKey !== undefined) throw invalid('authProtocol');
  if (needsPriv) {
    if (!PRIV_PROTOCOLS.includes(c.privProtocol)) throw invalid('privProtocol');
    if (!privAvailable(c.privProtocol)) throw invalid('privProtocol-unavailable');
    user.privProtocol = snmp.PrivProtocols[PRIV_MAP[c.privProtocol]];
    user.privKey = text(c.privKey, 'privKey', 8, 255);
  } else if (c.privProtocol !== undefined || c.privKey !== undefined) throw invalid('privProtocol');
  return { version: '3', user };
}

/** Destino válido: IP literal de red local (privada, enlace local, loopback o ULA). */
export function checkTarget(target) {
  if (typeof target !== 'string' || net.isIP(target) === 0 || target.includes('%')) throw invalid('target');
  if (!classifyIp(target).local) throw invalid('target-not-private');
  return net.isIP(target) === 6 ? 'udp6' : 'udp4';
}

function bounded(value, name) {
  const { min, max, default: def } = LIMITS[name];
  if (value === undefined) return def;
  if (!Number.isInteger(value) || value < min || value > max) throw invalid(name);
  return value;
}

const OID_RE = /^[0-2](\.(0|[1-9]\d{0,9})){1,127}$/;
export function checkOid(oid) {
  if (typeof oid !== 'string' || !OID_RE.test(oid)) throw invalid('oid');
  return oid;
}

/** Nombre de contexto SNMPv3 (SnmpAdminString, hasta 32 octetos); '' es el contexto por defecto. */
const CONTEXT_RE = /^[\x21-\x7e]{1,32}$/;
/** Índice de comunidad de v2c (`comunidad@<índice>`): un número de VLAN, de 1 a 4094. */
function checkCommunityIndex(index, version) {
  if (index === undefined || index === null || index === '') return null;
  if (version !== '2c') throw invalid('community-index-v3');
  const text = String(index);
  if (!/^\d{1,4}$/.test(text) || Number(text) < 1 || Number(text) > 4094) throw invalid('community-index');
  return String(Number(text));
}

function checkContext(context, version) {
  if (context === undefined || context === '') return '';
  if (version !== '3') throw invalid('context-v2c');
  if (typeof context !== 'string' || !CONTEXT_RE.test(context)) throw invalid('context');
  return context;
}

function checkOids(oids) {
  if (!Array.isArray(oids) || oids.length === 0 || oids.length > LIMITS.oidsPerRequest) throw invalid('oids');
  return oids.map(checkOid);
}

/** Compara dos OID numéricamente. */
export function compareOid(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}

/** ¿`oid` está estrictamente debajo de `base`? */
export const inSubtree = (base, oid) => oid.startsWith(`${base}.`);

const TYPE_NAMES = Object.freeze({
  1: 'boolean', 2: 'integer', 3: 'bits', 4: 'octets', 5: 'null', 6: 'oid', 64: 'ip', 65: 'counter',
  66: 'gauge', 67: 'timeticks', 68: 'opaque', 70: 'counter64', 128: 'noSuchObject', 129: 'noSuchInstance',
  130: 'endOfMibView',
});

/**
 * Convierte un varbind de net-snmp en un objeto plano y serializable:
 * { oid, type, value }. OCTET STRING, BITS y Opaque van en hexadecimal; Counter64 como
 * texto decimal; noSuchObject, noSuchInstance y endOfMibView con value null.
 */
export function toValue(vb) {
  const type = TYPE_NAMES[vb.type] ?? 'unknown';
  let value = vb.value ?? null;
  if (type === 'octets' || type === 'opaque' || type === 'bits') value = Buffer.isBuffer(value) ? value.toString('hex') : Buffer.from(String(value ?? '')).toString('hex');
  else if (type === 'counter64') value = Buffer.isBuffer(value) ? (value.length ? BigInt(`0x${value.toString('hex')}`).toString() : '0') : String(value);
  else if (type === 'noSuchObject' || type === 'noSuchInstance' || type === 'endOfMibView' || type === 'null' || type === 'unknown') value = null;
  return { oid: vb.oid, type, value };
}

export const isException = (v) => v.type === 'noSuchObject' || v.type === 'noSuchInstance' || v.type === 'endOfMibView';

function mapError(err) {
  if (err instanceof VRaptorError) return err;
  const name = err?.name ?? '';
  if (name === 'RequestTimedOutError') return snmpError(Reason.TIMEOUT);
  if (name === 'ResponseInvalidError') {
    if (err.code === snmp.ResponseInvalidCode.EAuthFailure) return snmpError(Reason.AUTH, usmReason(err));
    return snmpError(Reason.PROTOCOL, snmp.ResponseInvalidCode[err.code] ?? 'invalid-response');
  }
  if (name === 'RequestFailedError') {
    const status = snmp.ErrorStatus[err.status] ?? 'GeneralError';
    if (['AuthorizationError', 'NoAccess'].includes(status)) return snmpError(Reason.AUTH, status);
    return snmpError(Reason.AGENT, status);
  }
  if (typeof err?.code === 'string' && /^E[A-Z]+$/.test(err.code)) return snmpError(Reason.SOCKET, err.code);
  return snmpError(Reason.PROTOCOL);
}

/** Motivo USM (RFC 3414) como identificador fijo, nunca el texto del error. */
const USM_REASONS = Object.freeze({
  'Unsupported Security Level': 'unsupportedSecLevel',
  'Not In Time Window': 'notInTimeWindow',
  'Unknown User Name': 'unknownUserName',
  'Unknown Engine ID': 'unknownEngineID',
  'Wrong Digest (incorrect password, community or key)': 'wrongDigest',
  'Decryption Error': 'decryptionError',
});
const usmReason = (err) => USM_REASONS[err.message] ?? 'usm';

/**
 * Crea un cliente para un equipo.
 * @param {object} o
 * @param {string} o.target   IP literal de red local.
 * @param {number} [o.port]   Puerto UDP (161 por defecto; las pruebas usan uno alto).
 * @param {object} o.credential Ver normalizeCredential.
 * @param {AbortSignal} [o.signal]
 * @param {number} [o.timeoutMs] [o.retries] [o.pauseMs] [o.maxRepetitions] [o.maxValues]
 */
export function createClient(o = {}) {
  const transport = checkTarget(o.target);
  const port = o.port === undefined ? 161 : o.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid('port');
  const cred = normalizeCredential(o.credential);
  const timeoutMs = bounded(o.timeoutMs, 'timeoutMs');
  const retries = bounded(o.retries, 'retries');
  const pauseMs = bounded(o.pauseMs, 'pauseMs');
  const maxRepetitions = bounded(o.maxRepetitions, 'maxRepetitions');
  const maxValues = bounded(o.maxValues, 'maxValues');
  const signal = o.signal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw invalid('signal');

  const options = { port, transport, timeout: timeoutMs, retries, backoff: 1, idBitsSize: 32 };
  const session = cred.version === '2c'
    ? snmp.createSession(o.target, cred.community, { ...options, version: snmp.Version2c })
    : snmp.createV3Session(o.target, cred.user, { ...options, version: snmp.Version3 });
  // Un paquete malformado hace que net-snmp emita 'error': sin oyente, terminaría el proceso.
  session.on('error', () => {});

  let closed = false;
  let busy = false;
  let lastEnd = 0;
  let requests = 0;
  let values = 0;

  const close = () => {
    if (closed) return;
    closed = true;
    try { session.close(); } catch { /* ya cerrada */ }
  };
  const onAbort = () => {
    session.cancelRequests(snmpError(Reason.ABORTED));
    close();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const wait = (ms) => new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(t); reject(snmpError(Reason.ABORTED)); };
    signal?.addEventListener('abort', stop, { once: true });
  });

  /**
   * Ejecuta una consulta respetando cancelación, cierre, ritmo y una consulta a la vez. El
   * contexto se fija en la sesión solo durante la consulta (net-snmp lo lee de la sesión al armar
   * cada pedido, también al reenviarlo tras el descubrimiento del motor) y se restablece al final.
   */
  async function request(call, context = '', communityIndex = null) {
    if (signal?.aborted) throw snmpError(Reason.ABORTED);
    if (closed) throw snmpError(Reason.CLOSED);
    if (busy) throw invalid('concurrent');
    busy = true;
    try {
      await wait(lastEnd ? pauseMs - (Date.now() - lastEnd) : 0);
      if (closed) throw snmpError(signal?.aborted ? Reason.ABORTED : Reason.CLOSED);
      requests++;
      session.context = context;
      if (communityIndex !== null) session.community = `${cred.community}@${communityIndex}`;
      return await new Promise((resolve, reject) => {
        try {
          call((err, result) => (err ? reject(mapError(signal?.aborted ? snmpError(Reason.ABORTED) : err)) : resolve(result)));
        } catch (err) {
          reject(mapError(err));
        }
      });
    } finally {
      session.context = '';
      if (cred.version === '2c') session.community = cred.community;
      lastEnd = Date.now();
      busy = false;
    }
  }

  const count = (list) => { values += list.length; return list; };

  return Object.freeze({
    /** GET de hasta 32 OID. Devuelve [{ oid, type, value }] en el mismo orden. */
    async get(oids, { context, communityIndex } = {}) {
      const list = checkOids(oids);
      const ctx = checkContext(context, cred.version);
      const ci = checkCommunityIndex(communityIndex, cred.version);
      return count((await request((cb) => session.get(list, cb), ctx, ci)).map(toValue));
    },
    /** GETNEXT de hasta 32 OID. */
    async getNext(oids, { context, communityIndex } = {}) {
      const list = checkOids(oids);
      const ctx = checkContext(context, cred.version);
      const ci = checkCommunityIndex(communityIndex, cred.version);
      return count((await request((cb) => session.getNext(list, cb), ctx, ci)).map(toValue));
    },
    /**
     * GETBULK. Devuelve { scalars: [...], columns: [[...], ...] } (net-snmp agrupa las repeticiones por OID).
     */
    async getBulk(oids, nonRepeaters = 0, repetitions = maxRepetitions, { context, communityIndex } = {}) {
      const list = checkOids(oids);
      const ctx = checkContext(context, cred.version);
      const ci = checkCommunityIndex(communityIndex, cred.version);
      if (!Number.isInteger(nonRepeaters) || nonRepeaters < 0 || nonRepeaters > list.length) throw invalid('nonRepeaters');
      if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > LIMITS.maxRepetitions.max) throw invalid('repetitions');
      const raw = await request((cb) => session.getBulk(list, nonRepeaters, repetitions, cb), ctx, ci);
      const scalars = raw.slice(0, nonRepeaters).map(toValue);
      const columns = raw.slice(nonRepeaters).map((col) => col.map(toValue));
      count(scalars);
      columns.forEach(count);
      return { scalars, columns };
    },
    /**
     * Recorre el subárbol de `base` con GETBULK. Se detiene al salir del subárbol, en
     * endOfMibView o al alcanzar el límite de valores del cliente.
     * @returns {Promise<{ values: Array<{oid,type,value}>, truncated: boolean }>}
     *   `values` vacío si el equipo no tiene el objeto.
     */
    async walk(base, { context, communityIndex } = {}) {
      checkOid(base);
      const ctx = checkContext(context, cred.version);
      const ci = checkCommunityIndex(communityIndex, cred.version);
      const out = [];
      let cursor = base;
      for (;;) {
        if (values >= maxValues) return { values: out, truncated: true };
        const reps = Math.min(maxRepetitions, maxValues - values);
        const raw = await request((cb) => session.getBulk([cursor], 0, reps, cb), ctx, ci);
        const col = (raw[0] ?? []).map(toValue);
        if (col.length === 0) return { values: out, truncated: false };
        for (const v of col) {
          if (v.type === 'endOfMibView' || !inSubtree(base, v.oid)) return { values: out, truncated: false };
          if (compareOid(v.oid, cursor) <= 0) throw snmpError(Reason.PROTOCOL, 'oid-not-increasing');
          if (values >= maxValues) return { values: out, truncated: true };
          out.push(v);
          values++;
          cursor = v.oid;
        }
      }
    },
    /** Versión de la credencial: '2c' o '3' (para elegir contexto o comunidad indexada). */
    version: cred.version,
    /** Consultas enviadas y valores recibidos hasta ahora. */
    stats: () => ({ requests, values, maxValues }),
    close() {
      signal?.removeEventListener('abort', onAbort);
      close();
    },
  });
}
