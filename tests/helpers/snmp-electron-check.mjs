/**
 * Se ejecuta con el Node de Electron (ELECTRON_RUN_AS_NODE=1), es decir, con su motor
 * criptográfico BoringSSL, el mismo que usa la app. Consulta el agente de prueba en
 * 127.0.0.1 con todas las combinaciones de SNMPv3 que ofrece la app e imprime el resultado
 * como JSON en la salida estándar.
 */
import { createClient, privAvailable, PRIV_PROTOCOLS } from '../../src/services/snmp/client.js';
import { startAgent, USERS, COMMUNITY, SYS_DESCR, IF_ROWS, IF_COLUMNS } from './snmp-agent.js';

const agent = await startAgent();
const results = { electron: process.versions.electron ?? null, privAvailable: Object.fromEntries(PRIV_PROTOCOLS.map((p) => [p, privAvailable(p)])), runs: [] };
const creds = { v2c: { version: '2c', community: COMMUNITY }, ...Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { version: '3', ...u }])) };
for (const [name, credential] of Object.entries(creds)) {
  const c = createClient({ target: '127.0.0.1', port: agent.port, credential });
  try {
    const [descr] = await c.get(['1.3.6.1.2.1.1.1.0']);
    const walk = await c.walk('1.3.6.1.2.1.2.2.1');
    results.runs.push({ name, ok: Buffer.from(descr.value, 'hex').toString('utf8') === SYS_DESCR && walk.values.length === IF_ROWS * IF_COLUMNS });
  } catch (err) {
    results.runs.push({ name, ok: false, error: `${err.code} ${err.detail ?? ''}` });
  } finally {
    c.close();
  }
}
await agent.close();
process.stdout.write(JSON.stringify(results));
