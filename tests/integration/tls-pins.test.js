/**
 * Huellas TLS y credenciales de API de punta a punta (fase 15, bloque 15.8.2), contra el servidor
 * HTTPS local de prueba (127.0.0.1, certificados de prueba). Nada sale del equipo; las respuestas
 * son muestras sintéticas.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/persistence/db.js';
import { createTopologyRepository } from '../../src/persistence/topology.js';
import { createApiCredentialRepository, createTlsPinRepository } from '../../src/persistence/api-credentials.js';
import { createSecretVault } from '../../src/main/secret-vault.js';
import { createApiCredentialService } from '../../src/main/api-credentials.js';
import { createTlsPinService } from '../../src/main/tls-pins.js';
import { createApiClient } from '../../src/services/api/client.js';
import { fixtureFingerprint, startHttpsServer, TOKEN } from '../helpers/https-server.js';

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.concat([Buffer.from('v10'), Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)]),
  decryptString: (b) => Buffer.from(b.subarray(3)).map((x) => x ^ 0x5a).toString('utf8'),
};

test('leer la huella, aceptarla, consultar con la credencial guardada y detectar el cambio de certificado', async () => {
  const srv = await startHttpsServer();
  try {
    const db = openDatabase(':memory:');
    const networkId = createTopologyRepository(db).createNetwork({ name: 'Prueba' }).id;
    const pins = createTlsPinService({ repo: createTlsPinRepository(db), allowLoopback: true });
    const creds = createApiCredentialService({ repo: createApiCredentialRepository(db), vault: createSecretVault({ safeStorage: fakeSafeStorage, platform: 'win32' }) });
    const port = srv.port;

    const first = await pins.probe({ networkId, ip: '127.0.0.1', port });
    assert.equal(first.status, 'new');
    assert.equal(first.certificate.sha256, fixtureFingerprint('equipo-a'));
    assert.equal(srv.requests.length, 0, 'leer la huella no envía ninguna petición');

    const { change } = await pins.accept({ networkId, ip: '127.0.0.1', port, sha256: first.certificate.sha256, note: 'comparada en la prueba' });
    assert.equal(change, 'accepted');
    assert.equal((await pins.probe({ networkId, ip: '127.0.0.1', port })).status, 'same');

    // De punta a punta: credencial guardada (descifrada solo aquí) + huella aceptada → consulta.
    const saved = creds.create({ networkId, name: 'Equipo de prueba', port, credential: { adapter: 'fortinet', kind: 'token', secret: TOKEN } });
    const { auth } = creds.resolve(saved.id);
    const client = createApiClient({ ip: '127.0.0.1', port, routes: [{ method: 'GET', path: '/api/estado', query: ['vdom'] }], auth, pin: pins.pinFor({ networkId, ip: '127.0.0.1', port }), pauseMs: 0 });
    const r = await client.get('/api/estado', { query: { vdom: 'root' } });
    assert.equal(r.data.version, '7.4.3');
    assert.equal(srv.requests.length, 1);

    // El equipo cambia de certificado: se ve como distinto y la consulta no envía nada.
    srv.useCertificate('equipo-b');
    const changed = await pins.probe({ networkId, ip: '127.0.0.1', port });
    assert.equal(changed.status, 'changed');
    assert.equal(changed.pinned.sha256, first.certificate.sha256);
    await assert.rejects(client.get('/api/estado'), (e) => e.reason === 'tls-pin-mismatch');
    assert.equal(srv.requests.length, 1, 'con el certificado cambiado no llegó nada');
    await assert.rejects(pins.accept({ networkId, ip: '127.0.0.1', port, sha256: first.certificate.sha256 }), (e) => e.code === 'E_FORBIDDEN', 'no se vuelve a fijar la vieja');
    assert.equal((await pins.accept({ networkId, ip: '127.0.0.1', port, sha256: changed.certificate.sha256 })).change, 'changed');
    const actions = db.prepare("SELECT action FROM activity_log WHERE action LIKE 'tls-pin-%' ORDER BY id").all().map((x) => x.action);
    assert.deepEqual(actions, ['tls-pin-accepted', 'tls-pin-changed']);
  } finally {
    await srv.close();
  }
});
