/**
 * Autoverificación de la app real (solo en desarrollo: `npm run test:electron`).
 *
 * Inspecciona la ventana ya cargada: webPreferences efectivas, lo que el renderer puede
 * ver y hacer, navegación por todas las secciones, tema y configuración.
 * Usa un perfil temporal (ver main.js). No genera tráfico externo: las URL de prueba
 * se bloquean antes de salir (CSP + webRequest).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, openDatabase, currentSchemaVersion } from '../persistence/db.js';
import { isTrustedOrigin } from './app-protocol.js';
import { parseWlanApiScan } from '../services/wifi/capture.js';

/**
 * Destinos locales para la autoverificación: conectividad (TCP) y medición (servidor ndt7 de pruebas).
 * El servidor ndt7 se importa de forma dinámica porque vive en tests/ y no se empaqueta.
 */
export async function createSelfTestTargets() {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const { startFakeNdt7Server } = await import('../../tests/helpers/fake-ndt7-server.js');
  const ndt7 = await startFakeNdt7Server({ durationMs: 1200 });
  // Agente SNMP de prueba (net-snmp) en 127.0.0.1: vive en tests/ y no se empaqueta; la app no crea agentes.
  const { startAgent, USERS } = await import('../../tests/helpers/snmp-agent.js');
  const snmpAgent = await startAgent();
  // Equipo con API (fase 15, bloques 15.8.2 y 15.9.3.2): servidor HTTPS de prueba en 127.0.0.1 con
  // un certificado de prueba que sirve las muestras sintéticas de FortiOS; vive en tests/ y no se
  // empaqueta.
  const { startHttpsServer, fixtureFingerprint, TOKEN } = await import('../../tests/helpers/https-server.js');
  const { FORTIOS_ROUTES } = await import('../services/intel/adapters/fortios-api.js');
  const FORTI_FILES = { status: 'status', interfaceConfig: 'interface-config', interfaceState: 'interface-state', zones: 'zones', policies: 'policies', routes: 'routes', lldp: 'lldp', arp: 'arp', ssids: 'ssids' };
  const fortiRoutes = Object.fromEntries(Object.entries(FORTIOS_ROUTES).map(([k, p]) => [p, JSON.parse(readFileSync(fileURLToPath(new URL(`../../tests/fixtures/api/fortios/${FORTI_FILES[k]}.json`, import.meta.url)), 'utf8'))]));
  // 15.10.1: una política más, también sintética, que acepta de invitados a la LAN sin registrar.
  const policies = fortiRoutes[FORTIOS_ROUTES.policies];
  fortiRoutes[FORTIOS_ROUTES.policies] = { ...policies, results: [{ policyid: 99, name: 'invitados-a-lan-permitido', status: 'enable', srcintf: [{ name: 'zona-invitados' }], dstintf: [{ name: 'lan' }], srcaddr: [{ name: 'all' }], dstaddr: [{ name: 'all' }], service: [{ name: 'ALL' }], action: 'accept', logtraffic: 'disable', nat: 'disable', schedule: 'always' }, ...policies.results] };
  const apiServer = await startHttpsServer({ routes: fortiRoutes });
  return {
    targets: { tcp: [{ host: '127.0.0.1', port, label: 'Local (autoverificación)' }], dnsName: 'localhost' },
    ndt7: { baseUrl: ndt7.baseUrl },
    ndt7ClientOptions: { uploadDurationMs: 1200, uploadCloseGraceMs: 1500, downloadMaxMs: 4000 },
    servers: [{ machine: 'local-selftest', site: null, city: 'Local', country: null }],
    exportDir: mkdtempSync(path.join(tmpdir(), 'vraptor-selftest-export-')),
    // Topología: relevamiento de 127.0.0.1 (solo aquí se admite loopback); sin tabla de vecinos ni DNS reales.
    topology: { allowLoopback: true, readNeighbors: async () => ({ entries: [], errors: [] }), reverseLookup: async () => [], limits: { spacingMs: 0 }, isolationLimits: { spacingMs: 0 }, snmpPort: snmpAgent.port, snmpLimits: { pauseMs: 0 } },
    // Credencial del agente: SNMPv3 con MD5 y DES, para usar el cifrado de Electron (BoringSSL) en la app real.
    snmp: { credential: { version: '3', ...USERS.md5des } },
    // iperf3 simulado, ejecutado con el propio binario de Electron en modo Node.
    // Wi-Fi (fase 14): captura de prueba con la muestra real anonimizada de Windows (sin usar la radio).
    wifiCapture: { capture: async () => parseWlanApiScan(JSON.parse(readFileSync(fileURLToPath(new URL('../../tests/fixtures/wifi/win-wlanapi-es.json', import.meta.url)), 'utf8'))) },
    iperf3: {
      path: process.execPath,
      prefixArgs: [fileURLToPath(new URL('../../tests/helpers/fake-iperf3.js', import.meta.url))],
      env: { ELECTRON_RUN_AS_NODE: '1', FAKE_IPERF_SECOND_MS: '40' },
    },
    // El token es el que acepta el servidor de prueba; `requests` (solo en el proceso principal) da lo que recibió.
    api: { port: apiServer.port, sha256: fixtureFingerprint('equipo-a'), token: TOKEN, routes: Object.values(FORTIOS_ROUTES), requests: () => apiServer.requests.map((x) => ({ ...x })) },
    close: () => {
      apiServer.close();
      server.close();
      ndt7.close();
      snmpAgent.close();
    },
  };
}

/* Se ejecuta en el renderer: debe ser autocontenida. */
async function rendererProbe(args = {}) {
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const waitFor = async (fn, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(25);
    }
    return fn();
  };
  const main = document.getElementById('main');
  const r = {};

  r.typeofRequire = typeof require;
  r.typeofProcess = typeof process;
  r.typeofModule = typeof module;
  r.typeofBuffer = typeof Buffer;
  r.typeofIpcRenderer = typeof ipcRenderer;
  r.vraptorKeys = Object.keys(window.vraptor || {});
  r.vraptorSettingsKeys = Object.keys(window.vraptor?.settings || {});
  r.vraptorFrozen = Object.isFrozen(window.vraptor) && Object.isFrozen(window.vraptor.settings);
  r.origin = location.origin;
  r.info = await window.vraptor.app.getInfo();
  r.invalidArg = await window.vraptor.app.getInfo({ x: 1 });
  r.fetchBlocked = await fetch('https://example.invalid/').then(() => false, () => true);
  r.windowOpenBlocked = window.open('https://example.invalid/') === null;

  // Navegación por todas las secciones.
  const links = [...document.querySelectorAll('#nav-list a[data-route]')];
  r.routes = [];
  for (const a of links) {
    const path = a.dataset.route;
    location.hash = `#/${path}`;
    const ok = await waitFor(() => main.dataset.route === path && !main.querySelector('.state-loading') && main.querySelector('h1'), 15000);
    r.routes.push({
      path,
      rendered: Boolean(ok),
      h1: main.querySelector('h1')?.textContent,
      current: a.getAttribute('aria-current') === 'page',
      error: Boolean(main.querySelector('.alert-error')),
    });
  }

  // Fluidez: pausa más larga del hilo de la interfaz durante la prueba de Internet.
  let lastTick = performance.now();
  let maxLag = 0;
  const lagTimer = setInterval(() => {
    const now = performance.now();
    maxLag = Math.max(maxLag, now - lastTick - 50);
    lastTick = now;
  }, 50);

  // Prueba de Internet de punta a punta contra el servidor ndt7 local.
  const button = (text) => [...main.querySelectorAll('button')].find((b) => b.textContent === text || b.textContent.startsWith(text));
  location.hash = '#/internet';
  r.consentShown = Boolean(await waitFor(() => main.dataset.route === 'internet' && main.querySelector('#consent-title'), 5000));
  r.startBeforeConsent = await window.vraptor.internet.start({ selection: { mode: 'auto' } });
  button('Acepto')?.click();
  const start = await waitFor(() => button('Iniciar prueba'), 5000);
  start?.click();
  r.internetResult = await waitFor(() => {
    const badge = main.querySelector('#result-title')?.parentElement?.querySelector('.badge');
    const rows = main.querySelectorAll('.data-table tbody tr').length;
    return badge && rows === 1 ? { status: badge.textContent, download: main.querySelector('[aria-label="Download"]')?.dataset.state, jitter: main.querySelector('[aria-label="Jitter"]')?.dataset.state, loss: main.querySelector('[aria-label="Pérdida de paquetes"] .card-value')?.textContent } : null;
  }, 40000);
  clearInterval(lagTimer);
  r.maxLagMs = Math.round(maxLag);
  const canvas = main.querySelector('.chart-box canvas');
  r.chartDrawn = Boolean(canvas && canvas.width > 0 && canvas.height > 0);
  start?.click();
  await waitFor(() => main.querySelector('.phase-list li[data-state="active"][data-phase="download"]'), 15000);
  button('Cancelar prueba')?.click();
  r.cancelResult = await waitFor(() => (main.querySelectorAll('.data-table tbody tr').length === 2 ? main.querySelector('.data-table tbody tr .badge')?.textContent : null), 20000);
  r.internetState = await window.vraptor.internet.getState();
  r.badSelection = await window.vraptor.internet.start({ selection: { mode: 'manual', machine: 'x; rm -rf /', site: null } });
  r.badExternal = await window.vraptor.app.openExternal({ url: 'https://evil.example/' });

  // Medición LAN con el iperf3 simulado.
  location.hash = '#/lan';
  r.lanReady = Boolean(await waitFor(() => main.dataset.route === 'lan' && main.querySelector('#lan-host'), 10000));
  const lanHost = main.querySelector('#lan-host');
  if (lanHost) lanHost.value = '127.0.0.1';
  [...main.querySelectorAll('button')].find((b) => b.textContent === 'Iniciar')?.click();
  r.lanResult = await waitFor(() => {
    const badge = main.querySelector('#lan-result-title')?.parentElement?.querySelector('.badge');
    return badge ? { status: badge.textContent, throughput: main.querySelector('[aria-label="Throughput"]')?.dataset.state, link: main.querySelector('[aria-label="Velocidad de enlace local"]')?.dataset.state, rows: main.querySelectorAll('.data-table tbody tr').length } : null;
  }, 20000);
  r.lanPublic = await window.vraptor.lan.startClient({ host: '8.8.8.8', port: 5201, protocol: 'tcp', direction: 'upload', durationS: 3, streams: 1, udpMbps: null });
  r.lanBadPort = await window.vraptor.lan.startClient({ host: '127.0.0.1', port: 70000, protocol: 'tcp', direction: 'upload', durationS: 3, streams: 1, udpMbps: null });
  r.lanServer = await window.vraptor.lan.startServer({ port: 5202 });
  r.lanState = null;
  for (let i = 0; i < 100; i++) {
    const st = await window.vraptor.lan.getState();
    if (st.ok && st.data.recent.length >= 2 && !st.data.running) { r.lanState = st; break; }
    await sleep(100);
  }

  // Diagnóstico: ping real a 127.0.0.1 desde la interfaz y prueba TCP al servidor local.
  location.hash = '#/diagnostico';
  await waitFor(() => main.dataset.route === 'diagnostico' && main.querySelector('input[name="diag-tool"]'), 10000);
  main.querySelector('input[name="diag-tool"][value="ping"]')?.click();
  const pingHost = await waitFor(() => main.querySelector('#d-ping-host'), 3000);
  if (pingHost) pingHost.value = '127.0.0.1';
  const pingCount = main.querySelector('#d-ping-count');
  if (pingCount) pingCount.value = '2';
  [...main.querySelectorAll('button')].find((b) => b.textContent === 'Ejecutar')?.click();
  r.diagPing = await waitFor(() => {
    const title = main.querySelector('#diag-result-title');
    if (!title || !/Ping/.test(title.textContent)) return null;
    return { badge: title.parentElement.querySelector('.badge')?.textContent, replies: main.querySelector('[aria-label="Respuestas"] .card-value')?.textContent };
  }, 20000);
  r.diagTcp = await window.vraptor.diag.run({ tool: 'tcp', params: { host: '127.0.0.1', port: 1, attempts: 1, timeoutMs: 1000 } });
  for (let i = 0; i < 100; i++) {
    const st = await window.vraptor.diag.getState();
    if (st.ok && !st.data.running && st.data.recent.length >= 2) {
      r.diagState = st;
      break;
    }
    await sleep(100);
  }
  r.diagBad = await window.vraptor.diag.run({ tool: 'ping', params: { host: '8.8.8.8 & calc', count: 1, timeoutMs: 1000 } });

  // Topología: registrar una red, revisar el alcance y relevar 127.0.0.1 desde la interfaz.
  location.hash = '#/topologia';
  r.topoReady = Boolean(await waitFor(() => main.dataset.route === 'topologia' && main.querySelector('#topo-scope'), 10000));
  const topoBtn = (text) => [...main.querySelectorAll('button')].find((b) => b.textContent === text && !b.hidden);
  topoBtn('Nueva red')?.click();
  main.querySelector('#topo-n-name').value = 'Autoverificación';
  topoBtn('Guardar red')?.click();
  r.topoNetwork = await waitFor(() => main.querySelector('#topo-network option')?.textContent === 'Autoverificación', 5000);
  main.querySelector('#topo-scope').value = '127.0.0.1';
  topoBtn('Revisar alcance')?.click();
  r.topoPreview = await waitFor(() => main.querySelector('#topo-scope')?.closest('.panel')?.querySelector('.alert')?.textContent ?? null, 5000);
  main.querySelector('#topo-auth-by').value = 'Autoverificación';
  main.querySelector('#topo-auth-ok').click();
  topoBtn('Iniciar relevamiento')?.click();
  r.topoResult = await waitFor(() => {
    const badge = main.querySelector('#topo-result-title')?.parentElement?.querySelector('.badge');
    const rows = main.querySelectorAll('#topo-inventory tbody tr');
    return badge && rows.length ? { status: badge.textContent, rows: rows.length, ip: rows[0].querySelector('td .mono')?.textContent } : null;
  }, 30000);
  const topoNets = await window.vraptor.topo.listNetworks();
  const topoNetId = topoNets.data?.[0]?.id ?? 1;
  r.topoRuns = await window.vraptor.topo.listRuns({ networkId: topoNetId });
  const topoStart = (over) => window.vraptor.topo.start({ networkId: topoNetId, scope: ['127.0.0.1'], methods: { icmp: false, tcp: false, dns: false }, authorization: { by: 'x', note: null, confirmed: true }, confirmRouted: false, ...over });
  r.topoPublic = await topoStart({ scope: ['8.8.8.0/24'] });
  r.topoNoAuth = await topoStart({ authorization: { by: 'x', note: null, confirmed: false } });
  r.topoTooBig = await topoStart({ scope: ['10.0.0.0/16'] });
  r.topoInjection = await window.vraptor.topo.previewScope({ scope: ['127.0.0.1; calc'] });

  // Monitoreo (fase 13.3): «Repetir» desde la pestaña Cambios, comparación al terminar, línea base e inventario.
  main.querySelector('#topo-tab-cambios')?.click();
  const repeatBtn = await waitFor(() => [...main.querySelectorAll('#topo-runs-table button')].find((b) => b.textContent === 'Repetir'), 10000);
  repeatBtn?.click();
  r.monRepeatForm = await waitFor(() => (!main.querySelector('#topo-panel-relevamiento')?.hidden && main.querySelector('#topo-scope')?.value === '127.0.0.1' ? main.querySelector('#topo-scope').value : null), 5000);
  main.querySelector('#topo-auth-by').value = 'Autoverificación (repetido)';
  main.querySelector('#topo-auth-ok').checked = true;
  topoBtn('Iniciar relevamiento')?.click();
  const showChanges = await waitFor(() => main.querySelector('#topo-show-changes'), 30000);
  r.monResultText = showChanges?.closest('section')?.textContent ?? null;
  showChanges?.click();
  r.monCompare = await waitFor(() => main.querySelector('#topo-compare-summary')?.textContent ?? null, 10000);
  r.monCompareRuns = [main.querySelector('#topo-compare-before')?.value, main.querySelector('#topo-compare-after')?.value];
  main.querySelector('#topo-baseline-all')?.click();
  (await waitFor(() => [...main.querySelectorAll('#topo-monitor button')].find((b) => b.textContent === 'Aprobar todos'), 3000))?.click();
  r.monBaseline = await waitFor(() => main.querySelector('#topo-baseline-list li[data-identity]')?.dataset.identity ?? null, 5000);
  main.querySelector('#topo-tab-relevamiento')?.click();
  r.monInventory = await waitFor(() => (/Aprobado/.test(main.querySelector('#topo-inventory tbody tr')?.textContent ?? '') ? main.querySelector('#topo-inventory tbody tr').textContent : null), 5000);
  r.monRuns = await window.vraptor.topo.listRuns({ networkId: topoNetId });
  r.monApi = await window.vraptor.topo.compareRuns({ networkId: topoNetId, beforeRunId: null, afterRunId: null });
  r.monSummary = await window.vraptor.topo.getMonitorSummary();
  r.monBadStatus = await window.vraptor.topo.setEventStatus({ eventId: 1, status: 'open', note: null });
  r.monBadIdentity = await window.vraptor.topo.removeBaseline({ networkId: topoNetId, identities: ['127.0.0.1'] });
  r.monBadApprove = await window.vraptor.topo.approveBaseline({ networkId: topoNetId, deviceIds: null, runId: null, all: false, note: null });
  // Programación (fase 13.4): crear desde la pestaña Cambios, pausar y reanudar. La corrida la
  // dispara después el proceso principal con el programador (sin esperar el intervalo).
  main.querySelector('#topo-tab-cambios')?.click();
  await waitFor(() => main.querySelector('#topo-schedule-form') || main.querySelector('#topo-schedule-current'), 10000);
  if (main.querySelector('#topo-schedule-form')) {
    main.querySelector('#topo-schedule-by').value = 'Autoverificación (programada)';
    main.querySelector('#topo-schedule-ok').checked = true;
    main.querySelector('#topo-schedule-create').click();
  }
  r.schedActive = await waitFor(() => (main.querySelector('#topo-schedule-current')?.dataset.status === 'active' ? main.querySelector('#topo-schedule-current').textContent : null), 10000);
  main.querySelector('#topo-schedule-toggle')?.click();
  r.schedPaused = await waitFor(() => main.querySelector('#topo-schedule-current')?.dataset.status === 'paused', 5000);
  main.querySelector('#topo-schedule-toggle')?.click();
  r.schedResumed = await waitFor(() => main.querySelector('#topo-schedule-current')?.dataset.status === 'active', 5000);
  r.schedList = await window.vraptor.topo.listSchedules({ networkId: topoNetId });
  // Exportaciones del monitoreo (13.5): la comparación desde la pestaña y la línea base por IPC.
  main.querySelector('#topo-compare-format').value = 'markdown';
  main.querySelector('#topo-compare-export')?.click();
  r.monExportMsg = await waitFor(() => (/Archivo guardado|No se pudo/.test(main.querySelector('#topo-compare-export')?.parentElement?.nextElementSibling?.textContent ?? '') ? main.querySelector('#topo-compare-export').parentElement.nextElementSibling.textContent : null), 10000);
  r.monExportBaseline = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'baseline', proposalId: null, version: null, format: 'json', anonymize: true });
  r.monExportBad = await window.vraptor.topo.exportComparison({ networkId: topoNetId, beforeRunId: null, afterRunId: null, format: 'html', anonymize: false });
  r.schedBadInterval = await window.vraptor.topo.createSchedule({ networkId: topoNetId, referenceRunId: r.monRuns?.data?.[0]?.id ?? 1, intervalMinutes: 30, validUntil: new Date(Date.now() + 86400000).toISOString(), authorization: { by: 'x', note: null, confirmed: true } });
  r.schedBadStatus = await window.vraptor.topo.updateSchedule({ scheduleId: r.schedList.data?.[0]?.id ?? 1, status: 'expired', intervalMinutes: null });
  r.schedDuplicate = await window.vraptor.topo.createSchedule({ networkId: topoNetId, referenceRunId: r.monRuns?.data?.[0]?.id ?? 1, intervalMinutes: 60, validUntil: new Date(Date.now() + 86400000).toISOString(), authorization: { by: 'x', note: null, confirmed: true } });

  location.hash = '#/';
  r.monDashboard = await waitFor(() => main.querySelector('#dash-monitor-grid .card')?.textContent ?? null, 10000);
  location.hash = '#/topologia';
  await waitFor(() => main.dataset.route === 'topologia' && main.querySelector('#topo-scope'), 10000);

  // SNMP (bloque 11.2): credenciales con el safeStorage real; el secreto nunca vuelve a la interfaz.
  const snmpSecrets = ['Aut0verif-auth-7731', 'Aut0verif-priv-7731', 'Aut0verif-com-7731'];
  r.snmpStorage = await window.vraptor.snmp.getStorage();
  r.snmpCreated = await window.vraptor.snmp.createCredential({ networkId: topoNetId, name: 'Autoverificación v3', credential: { version: '3', user: 'monitor', level: 'authPriv', authProtocol: 'sha256', authKey: snmpSecrets[0], privProtocol: 'des', privKey: snmpSecrets[1] } });
  r.snmpCreated2c = await window.vraptor.snmp.createCredential({ networkId: topoNetId, name: 'Autoverificación v2c', credential: { version: '2c', community: snmpSecrets[2] } });
  r.snmpRenamed = await window.vraptor.snmp.updateCredential({ id: r.snmpCreated2c.data?.id ?? 0, name: 'Autoverificación comunidad' });
  r.snmpList = await window.vraptor.snmp.listCredentials({ networkId: topoNetId });
  r.snmpBad = await window.vraptor.snmp.createCredential({ networkId: topoNetId, name: 'Mal', credential: { version: '3', user: 'x', level: 'authPriv', authProtocol: 'sha', authKey: 'corta' } });
  r.snmpLeak = snmpSecrets.filter((s) => JSON.stringify([r.snmpCreated, r.snmpCreated2c, r.snmpRenamed, r.snmpList, r.snmpBad]).includes(s));
  r.snmpIds = { v3: r.snmpCreated.data?.id ?? null, v2c: r.snmpCreated2c.data?.id ?? null };

  // SNMP (bloque 11.3): consulta de solo lectura al agente de prueba con una credencial guardada.
  if (args.snmpCredential) {
    const agentCred = await window.vraptor.snmp.createCredential({ networkId: topoNetId, name: 'Agente de prueba', credential: args.snmpCredential });
    const snmpAuth = { by: 'Autoverificación', note: null, confirmed: true };
    r.snmpNoAuth = await window.vraptor.topo.startSnmp({ networkId: topoNetId, targets: [{ ip: '127.0.0.1', credentialId: agentCred.data?.id ?? 0 }], credential: null, authorization: { ...snmpAuth, confirmed: false } });
    r.snmpPublic = await window.vraptor.topo.startSnmp({ networkId: topoNetId, targets: [{ ip: '8.8.8.8', credentialId: agentCred.data?.id ?? 0 }], credential: null, authorization: snmpAuth });
    r.snmpStart = await window.vraptor.topo.startSnmp({ networkId: topoNetId, targets: [{ ip: '127.0.0.1', credentialId: agentCred.data?.id ?? 0 }], credential: null, authorization: snmpAuth });
    r.snmpRuns = null;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const runs = await window.vraptor.topo.listSnmpRuns({ networkId: topoNetId });
      if (runs.data?.length) {
        r.snmpRuns = runs;
        break;
      }
      await sleep(100);
    }
    const runId = r.snmpRuns?.data?.[0]?.id;
    r.snmpRun = runId ? await window.vraptor.topo.getSnmpRun({ runId }) : null;
    r.snmpRunLeak = JSON.stringify([r.snmpRuns, r.snmpRun]).includes(args.snmpCredential.authKey) || JSON.stringify([r.snmpRuns, r.snmpRun]).includes(args.snmpCredential.privKey);
    // Bloque 11.4: lo leído entra en el inventario (tipo) y en la segmentación (VLAN observadas).
    const devs = await window.vraptor.topo.listDevices({ networkId: topoNetId });
    const seg = await window.vraptor.topo.getSegmentation({ networkId: topoNetId });
    const sw = devs.data?.find((d) => d.ip === '127.0.0.1');
    r.snmpModel = { type: sw?.inferredType ?? null, certainty: sw?.inferredTypeCertainty ?? null, reading: sw?.snmp?.reading?.system?.name ?? null, vlans: seg.data?.observedVlans?.map((v) => v.id) ?? null };

    // Bloque 11.5: el panel SNMP y el inventario en la interfaz; una consulta iniciada desde el panel.
    r.snmpPanel = await waitFor(() => {
      const creds = [...main.querySelectorAll('#topo-snmp-creds li')].map((li) => li.querySelector('strong')?.textContent);
      const runs = main.querySelectorAll('#topo-snmp-runs details').length;
      const row = [...main.querySelectorAll('#topo-inventory tbody tr')].find((tr) => tr.textContent.includes('Consultado por SNMP'));
      return creds.includes('Agente de prueba') && runs >= 1 && row ? { creds, runs, row: row.textContent.slice(0, 300), leak: snmpSecrets.some((x) => main.textContent.includes(x)) } : null;
    }, 10000);
    const credOpt = [...(main.querySelector('#topo-snmp-cred')?.options ?? [])].find((o) => o.textContent.startsWith('Agente de prueba'));
    if (credOpt) main.querySelector('#topo-snmp-cred').value = credOpt.value;
    main.querySelector('#topo-snmp-targets').value = '127.0.0.1 # agente de prueba';
    main.querySelector('#topo-snmp-auth-by').value = 'Autoverificación (panel)';
    main.querySelector('#topo-snmp-auth-ok').click();
    main.querySelector('#topo-snmp-start')?.click();
    r.snmpPanelRun = await waitFor(() => (main.querySelectorAll('#topo-snmp-runs details').length >= 2 && !main.querySelector('#topo-snmp-start').hidden ? main.querySelector('#topo-snmp-runs details summary')?.textContent : null), 20000);
    // Fase 15 (15.1): cada consulta muestra el adaptador que interpretó la lectura.
    r.snmpAdapterUi = main.querySelector('#topo-snmp-runs details [data-adapter]')?.textContent ?? null;
    [...main.querySelectorAll('#topo-inventory button')].find((b) => b.textContent === 'Ver lo leído')?.click();
    r.snmpReading = await waitFor(() => {
      const sec = main.querySelector('#topo-snmp-reading section');
      return sec && sec.textContent.includes('camaras') ? { title: sec.querySelector('h2')?.textContent, neighbors: sec.textContent.includes('router-prueba') } : null;
    }, 5000);
  }

  // Fase 15, bloque 15.8.2: panel de API. Credencial desde la interfaz, huella leída, comparada y aceptada.
  if (args.api) {
    const apiSecret = args.api.token;
    main.querySelector('#topo-api-new-cred')?.click();
    const setValue = (sel, v) => {
      const c = main.querySelector(sel);
      if (c) {
        c.value = v;
        c.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    setValue('#topo-api-c-name', 'Equipo API de prueba');
    setValue('#topo-api-c-adapter', 'fortinet');
    setValue('#topo-api-c-kind', 'token');
    setValue('#topo-api-c-secret', apiSecret);
    setValue('#topo-api-c-port', String(args.api.port));
    main.querySelector('#topo-api-cred-form .btn-primary')?.click();
    r.apiCredUi = await waitFor(() => [...main.querySelectorAll('#topo-api-creds li')].map((li) => li.textContent).find((t) => t.includes('Equipo API de prueba')) ?? null, 5000);
    r.apiCredLeak = main.textContent.includes(apiSecret) || main.querySelector('#topo-api-c-secret')?.value === apiSecret;
    const apiList = await window.vraptor.intel.listApiCredentials({ networkId: topoNetId });
    r.apiCredListLeak = JSON.stringify(apiList).includes(apiSecret);
    r.apiCredId = apiList.data?.find((c) => c.name === 'Equipo API de prueba')?.id ?? null;
    r.apiSecret = apiSecret;
    setValue('#topo-api-ip', '127.0.0.1');
    setValue('#topo-api-port', String(args.api.port));
    main.querySelector('#topo-api-probe')?.click();
    r.apiProbe = await waitFor(() => {
      const box = main.querySelector('#topo-api-cert [data-sha256]');
      return box ? { sha256: box.dataset.sha256, status: box.dataset.status, shown: box.querySelector('.fingerprint')?.textContent ?? null, acceptDisabled: main.querySelector('#topo-api-accept')?.disabled ?? null } : null;
    }, 10000);
    main.querySelector('#topo-api-confirm')?.click();
    main.querySelector('#topo-api-accept')?.click();
    r.apiPinRow = await waitFor(() => main.querySelector('#topo-api-pins tr[data-ip="127.0.0.1"]')?.textContent ?? null, 10000);
    main.querySelector('#topo-api-probe')?.click();
    r.apiProbeSame = await waitFor(() => (main.querySelector('#topo-api-cert [data-status="same"]') ? true : null), 10000);
    r.apiPublic = await window.vraptor.intel.probeCertificate({ networkId: topoNetId, ip: '8.8.8.8', port: 443 });

    // 15.9.3.2: consulta por API desde el panel (equipo, autorización, progreso) contra el servidor local.
    r.apiNoAuth = await window.vraptor.topo.startApi({ networkId: topoNetId, targets: [{ ip: '127.0.0.1', credentialId: r.apiCredId ?? 0 }], authorization: { by: 'x', note: null, confirmed: false } });
    r.apiPublicRun = await window.vraptor.topo.startApi({ networkId: topoNetId, targets: [{ ip: '8.8.8.8', credentialId: r.apiCredId ?? 0 }], authorization: { by: 'x', note: null, confirmed: true } });
    setValue('#topo-api-q-ip', '127.0.0.1');
    main.querySelector('#topo-api-q-add')?.click();
    r.apiTarget = await waitFor(() => {
      const li = main.querySelector('#topo-api-q-targets li[data-ip="127.0.0.1"]');
      return li ? { pinned: li.dataset.pinned, text: li.textContent } : null;
    }, 5000);
    setValue('#topo-api-auth-by', 'Autoverificación (API)');
    main.querySelector('#topo-api-auth-ok')?.click();
    main.querySelector('#topo-api-start')?.click();
    r.apiRun = await waitFor(() => {
      const d = main.querySelector('#topo-api-runs details');
      return d && !main.querySelector('#topo-api-start').hidden ? { summary: d.querySelector('summary')?.textContent ?? null, routes: [...d.querySelectorAll('li[data-path]')].map((li) => li.dataset.status), adapter: d.querySelector('[data-adapter]')?.dataset.adapter ?? null } : null;
    }, 30000);
    const apiRuns = await window.vraptor.topo.listApiRuns({ networkId: topoNetId });
    const apiRunId = apiRuns.data?.[0]?.id;
    r.apiRunData = apiRunId ? await window.vraptor.topo.getApiRun({ runId: apiRunId }) : null;
    r.apiRunLeak = JSON.stringify([apiRuns, r.apiRunData]).includes(apiSecret) || main.textContent.includes(apiSecret);
    // En el modelo unificado: 127.0.0.1 tiene lectura SNMP (agente de prueba) y por API (FortiGate de muestra).
    const intel = await window.vraptor.topo.getIntel({ networkId: topoNetId });
    const dev = intel.data?.devices?.find((x) => x.ip === '127.0.0.1');
    r.apiIntel = dev ? { snmp: Boolean(dev.readings?.snmp), api: dev.readings?.api?.version ?? null, policies: dev.firewall?.policies?.length ?? null, zone: dev.interfaces?.find((i) => i.name === 'invitados')?.zone ?? null, firewallCap: dev.capabilities?.find((c) => c.id === 'firewall')?.state ?? null } : null;
    // 15.10.1: zonas y políticas con su evaluación en lo leído del equipo (todavía sin segmentos con su uso).
    r.fwTables = await waitFor(() => {
      const b = [...main.querySelectorAll('#topo-inventory button')].find((x) => x.textContent === 'Ver lo leído');
      if (b && !main.querySelector('#topo-fw-policies')) b.click();
      const rows = [...main.querySelectorAll('#topo-fw-policies tbody tr')];
      return rows.length ? { policies: rows.map((tr) => [tr.dataset.policy, tr.dataset.evaluation]), zones: [...main.querySelectorAll('#topo-fw-zones tbody th')].map((th) => th.textContent), text: main.querySelector('#topo-fw-policies').textContent } : null;
    }, 10000);
  }

  // Topología: mapa, selección, tabla equivalente y exportación.
  main.querySelector('#topo-tab-topologia')?.click();
  r.topoMap = await waitFor(() => {
    const g = main.querySelector('.topo-map-box svg [data-node-id^="d:"]');
    return g ? { label: g.getAttribute('aria-label'), panelHidden: main.querySelector('#topo-panel-relevamiento').hidden } : null;
  }, 10000);
  main.querySelector('.topo-map-box svg [data-node-id^="d:"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  r.topoProps = await waitFor(() => main.querySelector('.topo-map-props h3')?.textContent ?? null, 3000);
  topoBtn('Tabla')?.click();
  r.topoTable = await waitFor(() => (main.querySelector('#topo-map-table') && !main.querySelector('#topo-map-table').closest('[hidden]') ? [...main.querySelectorAll('#topo-map-table tbody tr')].map((tr) => tr.firstElementChild.textContent) : null), 3000);
  r.snmpUnsurveyed = args.snmpCredential ? await waitFor(() => main.querySelector('#topo-map-unsurveyed')?.textContent ?? null, 3000) : null;
  r.topoExportSvg = await window.vraptor.topo.exportMap({ networkId: topoNetId, filter: { types: null, segments: null }, format: 'svg' });
  r.topoExportPng = await window.vraptor.topo.exportMap({ networkId: topoNetId, filter: { types: null, segments: null }, format: 'png' });
  r.topoBadFilter = await window.vraptor.topo.getMap({ networkId: topoNetId, filter: { types: ['<script>'], segments: null } });

  // Segmentación: declarar un segmento con VLAN desde la interfaz, filtro por VLAN del mapa, rechazos.
  main.querySelector('#topo-tab-segmentacion')?.click();
  r.topoSegReady = await waitFor(() => (main.querySelector('#topo-seg-gaps, #topo-seg-issues') && !main.querySelector('#topo-panel-segmentacion').hidden ? true : null), 5000);
  r.snmpSegVlans = args.snmpCredential ? await waitFor(() => main.querySelector('#topo-seg-vlans tr[data-vlan="20"]')?.textContent ?? null, 3000) : null;
  topoBtn('Declarar segmento')?.click();
  main.querySelector('#topo-seg-cidr').value = '127.0.0.0/8';
  main.querySelector('#topo-seg-name').value = 'Bucle local';
  main.querySelector('#topo-seg-vlan').value = '10';
  main.querySelector('#topo-seg-form .btn-primary')?.click();
  r.topoSegRow = await waitFor(() => main.querySelector('#topo-seg-table tbody tr[data-segment-id="s:127.0.0.0/8"]')?.textContent ?? null, 5000);
  r.topoSegBadVlan = await window.vraptor.topo.saveSegment({ networkId: topoNetId, cidr: '127.0.0.0/8', name: null, gateway: null, vlanId: 5000, notes: null });
  r.topoSegHostBits = await window.vraptor.topo.saveSegment({ networkId: topoNetId, cidr: '127.0.0.1/8', name: null, gateway: null, vlanId: null, notes: null });
  r.topoMapVlan10 = await window.vraptor.topo.getMap({ networkId: topoNetId, filter: { types: null, segments: null, vlans: [10] } });
  r.topoMapVlan20 = await window.vraptor.topo.getMap({ networkId: topoNetId, filter: { types: null, segments: null, vlans: [20] } });

  // Inventario: datos del usuario de un equipo (criticidad) y su segmento.
  main.querySelector('#topo-tab-relevamiento')?.click();
  await waitFor(() => main.querySelector('#topo-inventory tbody tr td:nth-child(6)')?.textContent.includes('Bucle local') || null, 5000);
  main.querySelector('#topo-inventory tbody tr .cell-actions button')?.click();
  main.querySelector('#topo-d-crit').value = 'critical';
  main.querySelector('#topo-device-form .btn-primary')?.click();
  r.topoDeviceRow = await waitFor(() => {
    const tr = main.querySelector('#topo-inventory tbody tr');
    return tr && tr.textContent.includes('Crítico') && main.querySelector('#topo-device-form').hidden ? tr.textContent : null;
  }, 5000);
  r.topoDeviceBad = await window.vraptor.topo.updateDevice({ id: 1, ip: '10.0.0.1' });

  // Planificador: propuesta desde la plantilla, sugerencia de direccionamiento confirmada, regla nueva, versión 2.
  main.querySelector('#topo-tab-planificador')?.click();
  r.topoPlanReady = await waitFor(() => (topoBtn('Nueva propuesta') && !main.querySelector('#topo-panel-planificador').hidden ? true : null), 5000);
  topoBtn('Nueva propuesta')?.click();
  main.querySelector('#topo-plan-name').value = 'Separar invitados';
  main.querySelector('#topo-plan-start-template').checked = true;
  topoBtn('Crear propuesta')?.click();
  r.topoPlanSegs = await waitFor(() => {
    const rows = main.querySelectorAll('#topo-plan-segments tbody tr');
    return rows.length && main.querySelector('#topo-plan-matrix') ? rows.length : null;
  }, 5000);
  topoBtn('Sugerir direccionamiento')?.click();
  await waitFor(() => topoBtn('Aplicar sugerencia') || null, 5000);
  topoBtn('Aplicar sugerencia')?.click();
  r.topoPlanAddressed = await waitFor(() => {
    const cells = [...main.querySelectorAll('#topo-plan-segments tbody tr td:nth-child(3)')].map((td) => td.textContent);
    return cells.length && cells.every((t) => /^10\.20\./.test(t)) ? cells : null;
  }, 5000);
  const planKeys = [...main.querySelectorAll('#topo-plan-segments tbody tr')].map((tr) => tr.dataset.segKey);
  main.querySelector('#topo-plan-r-from').value = planKeys[0];
  main.querySelector('#topo-plan-r-to').value = planKeys[1];
  main.querySelector('#topo-plan-svc-ssh').checked = true;
  main.querySelector('#topo-plan-r-just').value = 'Administración remota de los servidores';
  const rulesBefore = main.querySelectorAll('#topo-plan-rules > li').length;
  [...main.querySelectorAll('button')].find((b) => b.textContent === 'Agregar regla' && b.classList.contains('btn-primary'))?.click();
  r.topoPlanRuleAdded = await waitFor(() => (main.querySelectorAll('#topo-plan-rules > li').length === rulesBefore + 1 ? true : null), 3000);
  r.topoPlanDirtyLock = main.querySelector('#topo-network').disabled && main.querySelector('#topo-plan-select').disabled;
  main.querySelector('#topo-plan-save')?.click();
  r.topoPlanSaved = await waitFor(() => (main.querySelectorAll('#topo-plan-version option').length === 2 && !main.querySelector('#topo-network').disabled ? main.querySelector('#topo-plan-version').value : null), 5000);
  r.topoPlanMatrixAllow = main.querySelectorAll('#topo-plan-matrix td.matrix-allow').length;
  const planList = await window.vraptor.topo.listProposals({ networkId: topoNetId });
  const planId = planList.data?.[0]?.id;
  r.topoPlanV2 = await window.vraptor.topo.getProposal({ proposalId: planId, version: 2 });
  r.topoPlanV1 = await window.vraptor.topo.getProposal({ proposalId: planId, version: 1 });
  r.topoPlanBadStart = await window.vraptor.topo.createProposal({ networkId: topoNetId, name: 'x', description: null, start: 'copiar-todo' });
  r.topoPlanBadDoc = await window.vraptor.topo.saveProposalVersion({ proposalId: planId, document: { ...r.topoPlanV2.data?.version.document, extra: 1 }, note: null });
  const noJust = structuredClone(r.topoPlanV2.data?.version.document ?? {});
  if (noJust.rules?.length) noJust.rules[0].justification = '';
  r.topoPlanNoJust = await window.vraptor.topo.validateProposal({ networkId: topoNetId, document: noJust });

  // Seguridad: hallazgos, verificación de aislamiento contra 127.0.0.1 (ping y un puerto cerrado), estado de un hallazgo.
  main.querySelector('#topo-tab-seguridad')?.click();
  r.topoSecReady = await waitFor(() => (main.querySelector('#topo-sec-summary') && !main.querySelector('#topo-panel-seguridad').hidden ? true : null), 5000);
  // 15.10.2: la sección de aislamiento de invitados (todavía sin segmentos con uso no confiable).
  r.guestSection = await waitFor(() => (main.querySelector('#topo-sec-guest-empty, #topo-sec-guest-list') ? { empty: Boolean(main.querySelector('#topo-sec-guest-empty')), title: main.querySelector('#topo-sec-guest-title')?.textContent ?? null } : null), 5000);
  main.querySelector('#topo-iso-origin').value = 'Prueba local';
  main.querySelector('#topo-iso-trust').value = 'untrusted';
  main.querySelector('#topo-iso-targets').value = '127.0.0.1 9 # bucle local';
  main.querySelector('#topo-iso-auth-by').value = 'Autoverificación';
  main.querySelector('#topo-iso-auth-ok').checked = true;
  main.querySelector('#topo-iso-start')?.click();
  r.topoIsoRun = await waitFor(() => main.querySelector('#topo-iso-runs details[data-run-id] tbody tr')?.textContent ?? null, 15000);
  r.topoIsoBreach = await waitFor(() => main.querySelector('#topo-sec-current li[data-rule="isolation-breach"]')?.dataset.fingerprint ?? null, 5000);
  const breachLi = main.querySelector('#topo-sec-current li[data-rule="isolation-breach"]');
  if (breachLi) {
    breachLi.querySelector('select').value = 'accepted';
    breachLi.querySelector('input[type="text"]').value = 'Prueba de la autoverificación';
    [...breachLi.querySelectorAll('button')].find((b) => b.textContent === 'Guardar estado')?.click();
  }
  r.topoIsoAccepted = await waitFor(() => {
    const li = main.querySelector(`#topo-sec-current li[data-fingerprint="${r.topoIsoBreach}"]`);
    return li && li.textContent.includes('Riesgo aceptado') ? true : null;
  }, 5000);
  r.topoSecApi = await window.vraptor.topo.getSecurity({ networkId: topoNetId });
  r.topoSecProp = await window.vraptor.topo.getProposalSecurity({ proposalId: planId, version: null });
  r.topoSecPropUi = await waitFor(() => (main.querySelector('#topo-sec-prop-list, #topo-sec-prop-empty') ? true : null), 5000);
  const iso = (o) => window.vraptor.topo.startIsolation({ networkId: topoNetId, origin: { label: 'X', trust: 'untrusted' }, targets: [{ ip: '127.0.0.1', label: null, ports: [9] }], icmp: false, authorization: { by: 'A', note: null, confirmed: true }, ...o });
  r.topoIsoPublic = await iso({ targets: [{ ip: '8.8.8.8', label: null, ports: [53] }] });
  r.topoIsoTrust = await iso({ origin: { label: 'X', trust: 'management' } });
  r.topoIsoNoAuth = await iso({ authorization: { by: 'A', note: null, confirmed: false } });
  r.topoSecFalsePos = await window.vraptor.topo.setFindingStatus({ findingId: r.topoSecApi.data?.findings[0]?.id ?? 1, status: 'false-positive', note: null });

  // Simulación y aceptación (bloque 8): simula la versión 2 desde el Planificador y la acepta; lo observado no cambia.
  main.querySelector('#topo-tab-planificador')?.click();
  await waitFor(() => (!main.querySelector('#topo-panel-planificador').hidden && main.querySelector('#topo-sim-run') ? true : null), 5000);
  const observedNow = async () => JSON.stringify([(await window.vraptor.topo.listDevices({ networkId: topoNetId })).data, (await window.vraptor.topo.listRuns({ networkId: topoNetId })).data]);
  const observedBefore = await observedNow();
  main.querySelector('#topo-sim-run')?.click();
  r.topoSimResult = await waitFor(() => (main.querySelector('#topo-sim-summary') ? { title: main.querySelector('#topo-sim-summary h3')?.textContent, segs: main.querySelectorAll('#topo-sim-segments tbody tr').length, checks: Boolean(main.querySelector('#topo-sim-checks, #topo-sim-checks-empty')), impacts: Boolean(main.querySelector('#topo-sim-impacts, #topo-sim-impacts-empty')), devices: main.querySelector('#topo-sim-devices-summary')?.textContent } : null), 5000);
  const simAck = main.querySelector('#topo-sim-ack');
  if (simAck && !simAck.disabled) {
    simAck.checked = true;
    simAck.dispatchEvent(new Event('change'));
  }
  r.topoSimAcceptEnabled = main.querySelector('#topo-sim-accept')?.disabled === false;
  main.querySelector('#topo-sim-accept')?.click();
  r.topoSimAccepted = await waitFor(() => (main.querySelector('#topo-sim-accepted')?.textContent === 'Versión aceptada: 2.' ? true : null), 5000);
  r.topoSimList = (await window.vraptor.topo.listProposals({ networkId: topoNetId })).data?.find((p) => p.id === planId)?.acceptedVersion ?? null;
  r.topoSimObservedSame = (await observedNow()) === observedBefore;
  r.topoSimBadAccept = await window.vraptor.topo.acceptProposal({ proposalId: planId, version: 1, acknowledgeWarnings: true });
  r.topoSimBadSchema = await window.vraptor.topo.simulate({ proposalId: planId, version: 0, document: null });
  r.topoSimBadAck = await window.vraptor.topo.acceptProposal({ proposalId: planId, version: 2, acknowledgeWarnings: 'sí' });

  // Plan de implementación (bloque 9): generarlo desde la interfaz, verlo y exportarlo; exportar tablas.
  main.querySelector('#topo-tab-plan')?.click();
  await waitFor(() => (!main.querySelector('#topo-panel-plan').hidden && main.querySelector('#topo-impl-generate')?.disabled === false ? true : null), 5000);
  main.querySelector('#topo-impl-generate')?.click();
  r.topoImplView = await waitFor(() => {
    const v = main.querySelector('#topo-impl-view');
    return v?.querySelector('.plan-notice') && v.querySelector('h2') ? { title: v.querySelector('h2').textContent, notice: v.querySelector('.plan-notice').textContent, tables: v.querySelectorAll('table').length, steps: [...v.querySelectorAll('h4')].length } : null;
  }, 8000);
  main.querySelector('#topo-impl-plan-format').value = 'markdown';
  main.querySelector('#topo-impl-plan-anon').checked = true;
  main.querySelector('#topo-impl-plan-export')?.click();
  r.topoImplExportUi = await waitFor(() => main.querySelector('#topo-impl-plan-export')?.closest('section')?.querySelector('.alert')?.textContent ?? null, 8000);
  const implPlans = await window.vraptor.topo.listPlans({ networkId: topoNetId });
  const implPlanId = implPlans.data?.[0]?.id;
  r.topoImplPdf = await window.vraptor.topo.exportPlan({ planId: implPlanId, format: 'pdf', anonymize: false });
  const expKind = main.querySelector('#topo-exp-kind');
  expKind.value = 'inventory';
  expKind.dispatchEvent(new Event('change'));
  main.querySelector('#topo-exp-format').value = 'csv-es';
  main.querySelector('#topo-exp-run')?.click();
  r.topoExpUi = await waitFor(() => main.querySelector('#topo-exp-run')?.closest('section')?.querySelector('.alert')?.textContent ?? null, 8000);
  r.topoExpVlans = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'vlans', proposalId: planId, version: null, format: 'json', anonymize: false });
  if (args.snmpCredential) {
    r.snmpExpVlans = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'snmp-vlans', proposalId: null, version: null, format: 'csv', anonymize: false });
    r.snmpExpLinks = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'snmp-links', proposalId: null, version: null, format: 'json', anonymize: true });
  }
  r.topoImplBadFormat = await window.vraptor.topo.exportPlan({ planId: implPlanId ?? 1, format: 'docx', anonymize: false });
  r.topoImplNoProposal = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'matrix', proposalId: null, version: null, format: 'csv', anonymize: false });
  r.topoImplPath = await window.vraptor.topo.exportPlan({ planId: implPlanId ?? 1, format: 'pdf', anonymize: false, path: 'C:/Windows/x.pdf' });

  // Historial: tabla, gráfico, comparación, exportación y eliminación.
  location.hash = '#/historial';
  r.histRows = await waitFor(() => main.dataset.route === 'historial' && main.querySelectorAll('.data-table tbody tr').length, 10000);
  r.histChart = await waitFor(() => {
    const c = main.querySelector('.chart-box canvas');
    return c && c.width > 0 ? true : null;
  }, 5000);
  for (const box of [...main.querySelectorAll('.data-table tbody input[type="checkbox"]')].slice(0, 2)) box.click();
  [...main.querySelectorAll('button')].find((b) => b.textContent === 'Comparar')?.click();
  r.histCompare = await waitFor(() => main.querySelectorAll('.compare-table tbody tr').length, 5000);
  r.histExports = [];
  for (const format of ['pdf', 'json', 'csv-es']) r.histExports.push(await window.vraptor.history.export({ kind: 'internet', format, ids: null, filter: null }));
  const listed = await window.vraptor.history.list({ kind: 'internet', filter: { status: 'cancelled' }, limit: 10, offset: 0 });
  r.histDelete = await window.vraptor.history.delete({ kind: 'internet', ids: listed.data.items.map((x) => x.id) });
  r.histAfter = await window.vraptor.history.list({ kind: 'internet', filter: {}, limit: 10, offset: 0 });
  r.histBadKind = await window.vraptor.history.list({ kind: 'sqlite_master', filter: {}, limit: 10, offset: 0 });

  // Wi-Fi (fase 14, 14.4): vista, escaneo con la captura de prueba, SSID propio desde la tabla, análisis y exportaciones.
  location.hash = '#/wifi';
  await waitFor(() => main.dataset.route === 'wifi' && main.querySelector('#wifi-scan'), 10000);
  const wifiNet = main.querySelector('#wifi-network');
  wifiNet.value = String(topoNetId);
  wifiNet.dispatchEvent(new Event('change'));
  await waitFor(() => main.querySelector('#wifi-ssid-new'), 10000);
  main.querySelector('#wifi-location').value = 'Recepción';
  main.querySelector('#wifi-scan').click();
  r.wifiScanRows = await waitFor(() => /Escaneo terminado/.test(main.querySelector('#wifi-status')?.textContent ?? '') && main.querySelectorAll('#wifi-bss-table tbody tr').length, 30000);
  main.querySelector('button[aria-label="Marcar RedEjemplo como SSID propio"]')?.click();
  r.wifiCoverage = await waitFor(() => main.querySelector('#wifi-coverage tbody tr')?.textContent ?? null, 10000);
  r.wifiSuggest = await waitFor(() => main.querySelector('#wifi-suggestions')?.textContent ?? null, 5000);
  r.wifiChart = await waitFor(() => Boolean(main.querySelector('#wifi-chart')), 5000);
  r.wifiSsids = await window.vraptor.wifi.listSsids({ networkId: topoNetId });
  main.querySelector('#wifi-scan-format').value = 'json';
  main.querySelector('#wifi-scan-export')?.click();
  r.wifiExportMsg = await waitFor(() => (/Archivo guardado|No se pudo/.test(main.querySelector('#wifi-scan-export')?.parentElement?.nextElementSibling?.textContent ?? '') ? main.querySelector('#wifi-scan-export').parentElement.nextElementSibling.textContent : null), 10000);
  r.wifiCovExport = await window.vraptor.wifi.exportCoverage({ networkId: topoNetId, format: 'pdf', anonymize: true });
  r.wifiSecurity = await window.vraptor.topo.getSecurity({ networkId: topoNetId });
  r.wifiBadAnalysis = await window.vraptor.wifi.analysis({ networkId: topoNetId, scanId: 1 });
  r.wifiBadFormat = await window.vraptor.wifi.exportScan({ scanId: 1, format: 'html', anonymize: false });
  r.wifiBadSsid = await window.vraptor.wifi.addSsid({ networkId: topoNetId, ssid: 'x'.repeat(33), guest: false, note: null });

  // Informe para el cliente (fase 14, 14.5): pestaña Informe, vista previa con el Wi-Fi de la muestra, generación en PDF y registro del SHA-256.
  r.repAuthor = await window.vraptor.settings.update({ reportAuthor: 'Autoverificación técnica' });
  location.hash = '#/topologia';
  await waitFor(() => main.dataset.route === 'topologia' && main.querySelector('#topo-tab-informe'), 10000);
  const repNet = main.querySelector('#topo-network');
  if (repNet.value !== String(topoNetId)) {
    repNet.value = String(topoNetId);
    repNet.dispatchEvent(new Event('change'));
  }
  main.querySelector('#topo-tab-informe').click();
  r.repAuthorShown = await waitFor(() => (/Autoverificación técnica/.test(main.querySelector('#topo-rep-author')?.textContent ?? '') ? main.querySelector('#topo-rep-author').textContent : null), 10000);
  main.querySelector('#topo-rep-conclusions').value = 'Conclusión de la autoverificación.';
  main.querySelector('#topo-rep-preview').click();
  r.repPreview = await waitFor(() => {
    const t = main.querySelector('#topo-rep-preview-view')?.textContent ?? '';
    return /Índice/.test(t) ? t : null;
  }, 15000);
  main.querySelector('#topo-rep-format').value = 'pdf';
  main.querySelector('#topo-rep-generate').click();
  r.repGenerated = await waitFor(() => (/Informe guardado|No se pudo/.test(main.querySelector('#topo-rep-msg')?.textContent ?? '') ? main.querySelector('#topo-rep-msg').textContent : null), 20000);
  r.repGeneratedRows = await waitFor(() => main.querySelectorAll('#topo-rep-generated tbody tr').length || null, 5000);
  r.repList = await window.vraptor.report.listGenerated({ networkId: topoNetId });
  r.repDraft = await window.vraptor.report.getContext({ networkId: topoNetId });
  r.repBadPeriod = await window.vraptor.report.preview({ networkId: topoNetId, options: { ...r.repDraft.data.options, period: { from: '2026-12-10', to: '2026-12-01' } }, conclusions: null });
  r.repBadFormat = await window.vraptor.report.generate({ networkId: topoNetId, options: r.repDraft.data.options, conclusions: null, format: 'html' });

  // Información de red real (del sistema) y comprobación de conectividad (destino local).
  r.snapshot = await window.vraptor.network.getSnapshot();
  location.hash = '#/adaptadores';
  r.adapterPanels = await waitFor(() => main.dataset.route === 'adaptadores' && main.querySelectorAll('.adapter').length, 20000);
  r.adapterError = Boolean(main.querySelector('.alert-error'));
  location.hash = '#/panel';
  r.dashNetwork = await waitFor(() => {
    if (main.dataset.route !== 'panel') return null;
    const cards = [...main.querySelectorAll('#dash-connection-grid .card')];
    const inet = main.querySelector('[aria-label="Estado de Internet"]');
    if (cards.length === 0 || cards.some((c) => c.dataset.state === 'loading') || !inet || inet.dataset.state === 'loading') return null;
    return {
      lastDownload: main.querySelector('[aria-label="Download"]')?.dataset.state,
      internet: inet.querySelector('.card-value')?.textContent,
      iface: main.querySelector('[aria-label="Interfaz activa"] .card-value')?.textContent,
      banner: main.querySelector('.status-banner h2')?.textContent,
    };
  }, 20000);

  // Acerca de: datos reales del entorno.
  location.hash = '#/acerca';
  await waitFor(() => main.dataset.route === 'acerca' && main.querySelector('#env-info'));
  const dd = [...main.querySelectorAll('#env-info dd')];
  r.envRows = dd.length;
  r.envElectron = dd[1]?.textContent;

  // Tema: el proceso principal cambia nativeTheme y el CSS lo refleja.
  const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
  await window.vraptor.settings.update({ theme: 'dark' });
  r.themeDark = await waitFor(() => dark() && getComputedStyle(document.body).backgroundColor === 'rgb(14, 19, 24)');
  await window.vraptor.settings.update({ theme: 'light' });
  r.themeLight = await waitFor(() => !dark() && getComputedStyle(document.body).backgroundColor === 'rgb(244, 246, 249)');
  await window.vraptor.settings.update({ theme: 'system' });

  // Configuración: validación en el main y persistencia.
  r.badTheme = await window.vraptor.settings.update({ theme: 'rosa' });
  r.badSpeed = await window.vraptor.settings.update({ contractedDownloadMbps: -5 });
  r.extraKey = await window.vraptor.settings.update({ admin: true });
  r.saved = await window.vraptor.settings.update({ contractedDownloadMbps: 300, contractedUploadMbps: null });
  r.reloaded = await window.vraptor.settings.get();

  // El panel muestra el dato declarado por el usuario.
  location.hash = '#/panel';
  r.dashboardContracted = await waitFor(() => {
    if (main.dataset.route !== 'panel' || main.querySelector('.state-loading')) return null;
    const card = main.querySelector('[aria-label="Contratada · bajada"]');
    return card?.dataset.state === 'ready' ? card.querySelector('.card-value')?.textContent : null;
  });

  // Formulario de configuración: un valor inválido se marca y no se guarda.
  location.hash = '#/configuracion';
  await waitFor(() => main.dataset.route === 'configuracion' && main.querySelector('#contracted-down'));
  const input = main.querySelector('#contracted-down');
  input.value = 'abc';
  main.querySelector('form').requestSubmit();
  await sleep(50);
  r.formInvalidMarked = input.getAttribute('aria-invalid') === 'true';
  r.formNotSaved = (await window.vraptor.settings.get()).data.contractedDownloadMbps === 300;
  // Notificaciones del monitoreo (13.4): se desactivan y se vuelven a activar desde Configuración.
  const notif = main.querySelector('#monitor-notifications');
  r.notifDefault = notif?.checked === true;
  notif?.click();
  r.notifOff = false;
  for (let i = 0; i < 60 && !r.notifOff; i++) {
    await sleep(50);
    r.notifOff = (await window.vraptor.settings.get()).data.monitorNotifications === false;
  }
  notif?.click();
  await sleep(300);
  r.notifOn = (await window.vraptor.settings.get()).data.monitorNotifications === true;

  // «Elaborado por» del informe (14.5): se muestra lo guardado y se cambia desde Configuración.
  const author = main.querySelector('#report-author');
  r.authorShown = author?.value ?? null;
  if (author) author.value = '  Técnico de la autoverificación  ';
  main.querySelector('#report-author-save')?.click();
  r.authorSaved = null;
  for (let i = 0; i < 60 && !r.authorSaved; i++) {
    await sleep(50);
    const v = (await window.vraptor.settings.get()).data.reportAuthor;
    if (v === 'Técnico de la autoverificación') r.authorSaved = v;
  }
  r.authorTooLong = await window.vraptor.settings.update({ reportAuthor: 'x'.repeat(121) });

  // 15.10.1, al final para no cambiar la segmentación de las verificaciones anteriores: con la oficina
  // y los invitados declarados, la política sintética 99 del FortiGate de muestra da los hallazgos.
  if (args.api) {
    await window.vraptor.topo.saveSegment({ networkId: topoNetId, cidr: '192.168.10.0/24', name: 'Oficina', gateway: '192.168.10.1', vlanId: null, notes: null, profileKey: 'users' });
    await window.vraptor.topo.saveSegment({ networkId: topoNetId, cidr: '192.168.20.0/24', name: 'Invitados', gateway: '192.168.20.1', vlanId: null, notes: null, profileKey: 'guests' });
    const sec = await window.vraptor.topo.getSecurity({ networkId: topoNetId });
    r.fwFindings = (sec.data?.findings ?? []).filter((x) => x.rule.startsWith('fw-')).map((x) => [x.rule, x.certainty, x.fingerprint]);
    r.fwRuleNames = ['fw-guest-to-internal', 'fw-any-any', 'fw-no-log'].every((k) => typeof sec.data?.rules?.[k] === 'string');
    // 15.10.2: el segmento de invitados con sus cuatro capas. La verificación de aislamiento de arriba se
    // hizo desde la subred real de este equipo: si fuera 192.168.20.0/24, el resultado sería «no aislado».
    const gi = sec.data?.guestIsolation?.segments?.find((x) => x.segment.cidr === '192.168.20.0/24');
    r.guestIso = gi ? { state: gi.result.state, testDone: gi.layers.test.done, policy: gi.layers.observed.find((x) => x.topic === 'policy-internal')?.text ?? null, ssid: gi.layers.observed.find((x) => x.topic === 'client-isolation')?.text ?? null, layers: Object.keys(gi.layers) } : null;
    r.isoDns = sec.data?.isolationRuns?.[0]?.origin?.dnsServers;
    // 15.10.3: políticas anonimizadas y aislamiento de invitados exportados.
    r.fwExport = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'fw-policies', proposalId: null, version: null, format: 'json', anonymize: true });
    r.guestExport = await window.vraptor.topo.exportTable({ networkId: topoNetId, kind: 'guest-isolation', proposalId: null, version: null, format: 'json', anonymize: false });
  }

  r.globalAlertHidden = document.getElementById('global-alert').hidden;
  return r;
}

export async function runSelfTest(win, outPath, { consoleErrors = [], exportDir = null, startupMs = null, getMetrics = () => [], logFile = null, snmpCredentials = null, apiCredentials = null, monitorScheduler = null, selfTestNotifications = [], forceSchedulesDue = null, probeArgs = null } = {}) {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), ...(pass ? {} : { detail }) });

  try {
    const prefs = win.webContents.getLastWebPreferences();
    check('contextIsolation habilitado', prefs.contextIsolation === true);
    check('nodeIntegration deshabilitado', prefs.nodeIntegration === false);
    check('sandbox habilitado', prefs.sandbox === true);
    check('webSecurity habilitado', prefs.webSecurity === true);
    check('webviewTag deshabilitado', prefs.webviewTag === false);

    const r = await win.webContents.executeJavaScript(`(${rendererProbe.toString()})(${JSON.stringify(probeArgs ?? {})})`, true);
    check('renderer sin require', r.typeofRequire === 'undefined');
    check('renderer sin process', r.typeofProcess === 'undefined');
    check('renderer sin module', r.typeofModule === 'undefined');
    check('renderer sin Buffer', r.typeofBuffer === 'undefined');
    check('renderer sin ipcRenderer', r.typeofIpcRenderer === 'undefined');
    check('API expuesta mínima', JSON.stringify(r.vraptorKeys) === '["app","diag","history","internet","lan","network","settings","topo","wifi","report","snmp","intel"]' && JSON.stringify(r.vraptorSettingsKeys) === '["get","update"]', r);
    check('API congelada', r.vraptorFrozen);
    check('origen app://vraptor', isTrustedOrigin(r.origin + '/'), r.origin);
    check('IPC app:getInfo responde datos reales', r.info?.ok === true && r.info.data.electron === process.versions.electron, r.info);
    check('IPC rechaza argumentos no válidos', r.invalidArg?.ok === false && r.invalidArg.error.code === 'E_INVALID_ARG', r.invalidArg);
    check('fetch externo bloqueado', r.fetchBlocked);
    check('window.open bloqueado', r.windowOpenBlocked);

    check('navegación: 10 secciones', r.routes.length === 10, r.routes);
    for (const route of r.routes) {
      check(`sección ${route.path} se muestra sin errores`, route.rendered && route.h1 && route.current && !route.error, route);
    }
    check('Historial: tabla con las pruebas de Internet', r.histRows === 2, r.histRows);
    check('Historial: gráfico de evolución dibujado', r.histChart === true);
    check('Historial: comparación de 2 pruebas desde la interfaz', r.histCompare >= 9, r.histCompare);
    check('Historial: exportación a PDF, JSON y CSV', r.histExports.every((e) => e.ok && e.data.saved && e.data.count === 2), r.histExports);
    if (exportDir) {
      const files = readdirSync(exportDir);
      // Solo los archivos del historial (en la misma carpeta quedan los de topología).
      const hist = files.filter((f) => /^v-raptor-(internet|lan|diag)-/.test(f));
      const pdf = hist.find((f) => f.endsWith('.pdf'));
      check('Historial: el PDF generado es un PDF válido', pdf && readFileSync(path.join(exportDir, pdf)).subarray(0, 5).toString('latin1') === '%PDF-', files);
      const json = hist.find((f) => f.endsWith('.json'));
      const parsed = json && JSON.parse(readFileSync(path.join(exportDir, json), 'utf8'));
      check('Historial: el JSON incluye limitaciones, registros y la versión de V-RAPTOR', parsed && parsed.limitations.length > 0 && parsed.generator.version === JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version, parsed?.generator);
    }
    check('Historial: eliminación', r.histDelete?.data?.deleted === 1 && r.histAfter?.data?.total === 1, { del: r.histDelete, after: r.histAfter?.data?.total });
    check('Historial: rechaza tipos desconocidos', r.histBadKind?.error?.code === 'E_INVALID_ARG', r.histBadKind);
    check('Diagnóstico: ping real a 127.0.0.1 desde la interfaz', r.diagPing?.badge === 'Correcto' && /^2 de 2$/.test(r.diagPing.replies ?? ''), r.diagPing);
    check('Diagnóstico: TCP a un puerto cerrado se interpreta como rechazo', r.diagState?.data?.recent?.[0]?.tool === 'tcp' && r.diagState.data.recent[0].outcome === 'fail' && /rechazó/.test(r.diagState.data.recent[0].summary), r.diagState?.data?.recent?.[0]);
    check('Diagnóstico: rechaza destinos con caracteres no permitidos', r.diagBad?.error?.code === 'E_INVALID_ARG', r.diagBad);
    check('Topología: red registrada desde la interfaz', r.topoReady && r.topoNetwork, r.topoNetwork);
    check('Topología: revisión del alcance sin tráfico', /1 dirección/.test(r.topoPreview ?? ''), r.topoPreview);
    check('Topología: relevamiento de punta a punta (127.0.0.1)', r.topoResult?.status === 'Completa' && r.topoResult.rows === 1 && r.topoResult.ip === '127.0.0.1', r.topoResult);
    check('Topología: la corrida guarda quién la autorizó', r.topoRuns?.data?.[0]?.authorizedBy === 'Autoverificación', r.topoRuns?.data?.[0]);
    check('Topología: rechaza alcances públicos', r.topoPublic?.error?.code === 'E_INVALID_ARG', r.topoPublic);
    check('Topología: rechaza relevar sin autorización', r.topoNoAuth?.error?.code === 'E_INVALID_ARG', r.topoNoAuth);
    check('Topología: rechaza alcances de más de 1024 direcciones', r.topoTooBig?.error?.code === 'E_INVALID_ARG', r.topoTooBig);
    check('SNMP: almacén seguro disponible (safeStorage)', r.snmpStorage?.data?.available === true, r.snmpStorage);
    check('SNMP: credenciales v3 y v2c guardadas y renombradas desde la interfaz', r.snmpCreated?.ok && r.snmpCreated2c?.ok && r.snmpRenamed?.data?.name === 'Autoverificación comunidad' && r.snmpList?.data?.length === 2, { created: r.snmpCreated, list: r.snmpList });
    check('SNMP: el secreto nunca vuelve a la interfaz', Array.isArray(r.snmpLeak) && r.snmpLeak.length === 0, r.snmpLeak);
    check('SNMP: rechaza una credencial incoherente', r.snmpBad?.error?.code === 'E_INVALID_ARG', r.snmpBad);
    if (snmpCredentials) {
      // El proceso principal descifra con el safeStorage real (DPAPI en Windows) y recupera los secretos.
      let resolved = null;
      try {
        resolved = { v3: snmpCredentials.resolve(r.snmpIds.v3).credential, v2c: snmpCredentials.resolve(r.snmpIds.v2c).credential };
      } catch (err) {
        resolved = { error: String(err?.detail ?? err?.message) };
      }
      check('SNMP: el proceso principal descifra las credenciales con safeStorage', resolved?.v3?.authKey === 'Aut0verif-auth-7731' && resolved.v3.privKey === 'Aut0verif-priv-7731' && resolved.v3.privProtocol === 'des' && resolved.v2c?.community === 'Aut0verif-com-7731', resolved?.error ?? 'secretos distintos');
    }
    if (probeArgs?.snmpCredential) {
      const run = r.snmpRun?.data?.run;
      const dev = r.snmpRun?.data?.devices?.[0];
      check('SNMP: rechaza consultar sin autorización y destinos públicos', r.snmpNoAuth?.error?.code === 'E_INVALID_ARG' && r.snmpPublic?.error?.code === 'E_INVALID_ARG', { noAuth: r.snmpNoAuth, pub: r.snmpPublic });
      check('SNMP: consulta de punta a punta al agente de prueba (SNMPv3 con DES, credencial guardada)', r.snmpStart?.ok && run?.status === 'completed' && run.kind === 'snmp' && run.authorizedBy === 'Autoverificación' && run.details.targets[0]?.credential?.name === 'Agente de prueba', run ?? r.snmpStart);
      check('SNMP: interpreta sistema, VLAN, tabla de reenvío y LLDP', dev?.system?.name === 'agente-prueba' && dev.vlans?.length === 2 && dev.fdb?.length === 5 && dev.lldp?.neighbors?.[0]?.sysName === 'router-prueba' && dev.lldp.neighbors[0].managementAddresses?.[0] === '10.0.0.1', dev && { system: dev.system, vlans: dev.vlans?.length, fdb: dev.fdb?.length, lldp: dev.lldp?.neighbors });
      check('SNMP: la corrida guardada no incluye secretos', r.snmpRunLeak === false, r.snmpRunLeak);
      check('Intel (15.1): la lectura pasa por el adaptador genérico y queda registrado en la corrida y en la pantalla', run?.details?.targets?.[0]?.adapter?.id === 'generic-snmp' && !run.details.targets[0].adapter.fallback && /SNMP genérico \(MIB estándar\)/.test(r.snmpAdapterUi ?? ''), { adapter: run?.details?.targets?.[0]?.adapter, ui: r.snmpAdapterUi });
      check('SNMP: panel con credenciales y consultas, e inventario con el equipo consultado, sin secretos en pantalla', r.snmpPanel?.leak === false, r.snmpPanel);
      check('SNMP: consulta iniciada desde el panel', /Completa/.test(r.snmpPanelRun ?? '') && /Autoverificación \(panel\)/.test(r.snmpPanelRun), r.snmpPanelRun);
      check('SNMP: detalle de lo leído (VLAN y vecinos) desde el inventario', r.snmpReading?.neighbors === true && /agente-prueba/.test(r.snmpReading.title ?? ''), r.snmpReading);
      check('SNMP: el mapa lista el vecino LLDP no relevado', /router-prueba/.test(r.snmpUnsurveyed ?? ''), r.snmpUnsurveyed);
      check('SNMP: la segmentación muestra las VLAN observadas', /camaras/.test(r.snmpSegVlans ?? '') && /Observada/.test(r.snmpSegVlans), r.snmpSegVlans);
      check('SNMP: el inventario y la segmentación usan lo leído (switch probable, VLAN observadas)', r.snmpModel?.type === 'switch' && r.snmpModel.certainty === 'probable' && r.snmpModel.reading === 'agente-prueba' && JSON.stringify(r.snmpModel.vlans) === '[1,20]', r.snmpModel);
    }
    if (probeArgs?.api) {
      const want = probeArgs.api.sha256;
      check('API (15.8.2): credencial creada desde el panel, sin el secreto en la interfaz ni en la lista', /Equipo API de prueba/.test(r.apiCredUi ?? '') && /Fortinet FortiOS/.test(r.apiCredUi) && r.apiCredLeak === false && r.apiCredListLeak === false, { ui: r.apiCredUi, leak: r.apiCredLeak, list: r.apiCredListLeak });
      check('API (15.8.2): huella leída con solo el saludo TLS, mostrada y aceptada después de confirmar la comparación', r.apiProbe?.sha256 === want && r.apiProbe.status === 'new' && r.apiProbe.acceptDisabled === true && r.apiProbe.shown === want.toUpperCase().match(/.{2}/g).join(':') && /127\.0\.0\.1/.test(r.apiPinRow ?? '') && r.apiProbeSame === true && probeArgs.api.requests().every((x) => probeArgs.api.routes.includes(x.path)), { probe: r.apiProbe, row: r.apiPinRow, same: r.apiProbeSame, requests: probeArgs.api.requests().length });
      check('API (15.8.2): rechaza leer el certificado de una dirección pública', r.apiPublic?.ok === false && r.apiPublic.error?.code === 'E_INVALID_ARG', r.apiPublic);
      const reqs = probeArgs.api.requests();
      const run = r.apiRunData?.data?.run;
      check('API (15.9.3.2): rechaza la consulta sin autorización y a una dirección pública, sin enviar nada', r.apiNoAuth?.ok === false && r.apiNoAuth.error?.code === 'E_INVALID_ARG' && r.apiPublicRun?.ok === false && r.apiPublicRun.error?.code === 'E_INVALID_ARG', { noAuth: r.apiNoAuth, publicRun: r.apiPublicRun });
      check('API (15.9.3.2): consulta desde el panel al servidor local: solo GET, las 9 rutas de FortiOS con ?vdom=root, autorización registrada', r.apiTarget?.pinned === 'true' && /Completa/.test(r.apiRun?.summary ?? '') && /Autoverificación \(API\)/.test(r.apiRun.summary) && r.apiRun.adapter === 'fortinet' && r.apiRun.routes.length === 9 && r.apiRun.routes.every((x) => x === 'ok') && reqs.length === 9 && reqs.every((x) => x.method === 'GET' && x.query === '?vdom=root' && x.authorization) && JSON.stringify(reqs.map((x) => x.path)) === JSON.stringify(probeArgs.api.routes) && run?.kind === 'api' && run.authorizedBy === 'Autoverificación (API)', { target: r.apiTarget, run: r.apiRun, requests: reqs.map((x) => `${x.method} ${x.path}${x.query}`) });
      check('API (15.9.3.2): lo guardado y la pantalla no tienen el token', r.apiRunLeak === false, r.apiRunLeak);
      check(
        'Firewall (15.10.1): zonas y políticas en su orden en lo leído del equipo, con su evaluación',
        JSON.stringify(r.fwTables?.zones) === JSON.stringify(['lan', 'zona-invitados']) &&
          JSON.stringify(r.fwTables.policies.map((p) => p[0])) === JSON.stringify(['id:99', 'id:3', 'id:7', 'id:2', 'id:9', 'id:10']) &&
          r.fwTables.policies.every((p) => p[1] === 'manual') &&
          /zonas sin segmento conocido/.test(r.fwTables.text) &&
          /Deshabilitada/.test(r.fwTables.text),
        r.fwTables && { zones: r.fwTables.zones, policies: r.fwTables.policies },
      );
      check(
        'Firewall (15.10.1): con los segmentos y su uso, la política que acepta de invitados a la LAN es un hallazgo en Seguridad',
        r.fwRuleNames === true && JSON.stringify(r.fwFindings) === JSON.stringify([['fw-guest-to-internal', 'confirmed', 'fw-guest-to-internal:127.0.0.1:id:99'], ['fw-no-log', 'confirmed', 'fw-no-log:127.0.0.1:id:99']]),
        { findings: r.fwFindings, rules: r.fwRuleNames },
      );
      check(
        'Invitados (15.10.2): cuatro capas, la política que acepta hacia la oficina, el SSID que aísla a los clientes y el DNS en la verificación',
        Boolean(r.guestIso) &&
          (r.guestIso.testDone ? r.guestIso.state === 'not-isolated' : r.guestIso.state === 'config-allows') &&
          /invitados-a-lan-permitido/.test(r.guestIso.policy ?? '') &&
          /aislamiento entre clientes activado/.test(r.guestIso.ssid ?? '') &&
          JSON.stringify(r.guestIso.layers) === JSON.stringify(['observed', 'inferred', 'recommended', 'test']) &&
          Array.isArray(r.isoDns),
        { guest: r.guestIso, dns: r.isoDns },
      );
      check('API (15.9.3.1): el equipo leído por SNMP y por API, con zona y firewall en el modelo unificado', r.apiIntel?.snmp === true && r.apiIntel.api === '7.4.3' && r.apiIntel.policies === 6 && r.apiIntel.zone === 'zona-invitados' && r.apiIntel.firewallCap === 'verified', r.apiIntel);
      if (apiCredentials) {
        let auth = null;
        try {
          auth = apiCredentials.resolve(r.apiCredId).auth;
        } catch (err) {
          auth = { error: String(err?.detail ?? err?.message) };
        }
        check('API (15.8.2): el proceso principal descifra el token con safeStorage', auth?.kind === 'token' && auth.token === r.apiSecret, auth?.error ?? 'token distinto');
      }
    }
    check('Monitoreo: «Repetir» carga el alcance y los métodos en Relevamiento', r.monRepeatForm === '127.0.0.1', r.monRepeatForm);
    check('Monitoreo: al terminar se ofrece la comparación con el relevamiento repetido', /respecto del relevamiento repetido/.test(r.monResultText ?? '') && /cambio\(s\) para revisar/.test(r.monResultText), r.monResultText);
    check('Monitoreo: comparación de los dos relevamientos desde la interfaz', /cambio\(s\)/.test(r.monCompare ?? '') && r.monRuns?.data?.length >= 2 && r.monCompareRuns[0] === String(r.monRuns.data[1].id) && r.monCompareRuns[1] === String(r.monRuns.data[0].id), { text: r.monCompare, sel: r.monCompareRuns });
    check('Monitoreo: comparación por IPC (mismo equipo en los dos, sin equipos nuevos)', r.monApi?.data?.available === true && !r.monApi.data.changes.some((c) => c.kind === 'new' || c.kind === 'missing'), r.monApi?.data?.changes ?? r.monApi);
    check('Monitoreo: línea base desde la interfaz y equipo aprobado en el inventario', r.monBaseline === 'ip:127.0.0.1' && /Aprobado/.test(r.monInventory ?? ''), { b: r.monBaseline, inv: r.monInventory });
    check('Monitoreo: el Panel muestra los cambios sin revisar', /Cambios sin revisar/.test(r.monDashboard ?? '') && r.monSummary?.ok === true, r.monDashboard);
    check('Monitoreo: IPC rechaza estados, identidades y aprobaciones fuera de esquema', [r.monBadStatus, r.monBadIdentity].every((x) => x?.error?.code === 'E_INVALID_ARG') && r.monBadApprove?.error?.code === 'E_INVALID_ARG', [r.monBadStatus, r.monBadIdentity, r.monBadApprove]);
    check('Programación: se crea desde la pestaña Cambios con la autorización, se pausa y se reanuda', /Activa/.test(r.schedActive ?? '') && /Autoverificación \(programada\)/.test(r.schedActive) && r.schedPaused && r.schedResumed, { text: r.schedActive, paused: r.schedPaused, resumed: r.schedResumed });
    check('Programación: IPC rechaza intervalos y estados fuera de esquema, y una segunda programación en la misma red', r.schedBadInterval?.error?.code === 'E_INVALID_ARG' && r.schedBadStatus?.error?.code === 'E_INVALID_ARG' && /ya tiene una programación/.test(r.schedDuplicate?.error?.message ?? ''), [r.schedBadInterval, r.schedBadStatus, r.schedDuplicate]);
    check('Notificaciones del monitoreo: activadas por defecto y desactivables en Configuración', r.notifDefault && r.notifOff && r.notifOn, { d: r.notifDefault, off: r.notifOff, on: r.notifOn });
    if (exportDir) {
      const files = readdirSync(exportDir);
      const md = files.find((f) => /^v-raptor-cambios-.*\.md$/.test(f));
      const base = files.find((f) => /^v-raptor-linea-base-.*\.json$/.test(f));
      const mdText = md ? readFileSync(path.join(exportDir, md), 'utf8') : '';
      let baseJson = null;
      try {
        baseJson = base ? JSON.parse(readFileSync(path.join(exportDir, base), 'utf8')) : null;
      } catch {
        baseJson = null;
      }
      check('Monitoreo: exportación de la comparación desde la pestaña Cambios (Markdown)', /Archivo guardado/.test(r.monExportMsg ?? '') && /# Cambios entre relevamientos/.test(mdText) && /## Comparabilidad/.test(mdText), { msg: r.monExportMsg, files });
      if (probeArgs?.api) {
        const read = (re) => {
          const name = files.find((x) => re.test(x));
          try {
            return name ? JSON.parse(readFileSync(path.join(exportDir, name), 'utf8')) : null;
          } catch {
            return null;
          }
        };
        const fw = read(/^v-raptor-politicas-firewall-.*\.json$/);
        const gi = read(/^v-raptor-aislamiento-invitados-.*\.json$/);
        const fwText = fw ? JSON.stringify(fw.rows) : '';
        check(
          'Firewall (15.10.3): políticas exportadas anonimizadas (nombres como «[política N]» y zonas como «[zona N]») y aislamiento de invitados con sus capas',
          r.fwExport?.data?.saved && fw?.kind === 'fw-policies' && fw.anonymized === true && fw.rows.length === 6 && fw.rows.every((x) => x['Política'] === null || /^\[política \d+\]$/.test(x['Política'])) && !/invitados-a-lan-permitido|zona-invitados/.test(fwText) && /\[zona \d+\]/.test(fwText) &&
            r.guestExport?.data?.saved && gi?.kind === 'guest-isolation' && gi.rows.some((x) => x.Subred === '192.168.20.0/24' && x['Configuración observada'] && x['Prueba activa']),
          { fw: fw?.rows?.map((x) => [x['Política'], x.Origen, x['Evaluación']]), gi: gi?.rows },
        );
      }
      check('Monitoreo: exportación de la línea base anonimizada y formato fuera de esquema rechazado', r.monExportBaseline?.data?.saved && baseJson?.kind === 'baseline' && baseJson.anonymized === true && baseJson.rows.length >= 1 && r.monExportBad?.error?.code === 'E_INVALID_ARG', { base: baseJson, bad: r.monExportBad });
    }
    if (monitorScheduler && forceSchedulesDue) {
      // El programador real, con la corrida adelantada (sin esperar el intervalo): verificación de red, relevamiento y comparación.
      let outcomes = [];
      for (let i = 0; i < 20; i++) {
        forceSchedulesDue();
        outcomes = await monitorScheduler.tick();
        if (!outcomes.some((o) => o.action === 'postponed')) break;
        await new Promise((res) => setTimeout(res, 500));
      }
      const ran = outcomes.find((o) => o.action === 'ran');
      const after = await win.webContents.executeJavaScript(`window.vraptor.topo.listRuns({ networkId: ${JSON.stringify(r.schedList?.data?.[0]?.networkId ?? 1)} })`, true);
      const schedRun = after?.data?.find((x) => x.id === ran?.runId);
      check('Programación: el programador hace la corrida, marcada como programada y con la autorización de la programación', ran?.status === 'completed' && schedRun?.scheduleId === r.schedList?.data?.[0]?.id && schedRun?.authorizedBy === 'Autoverificación (programada)', { outcomes, run: schedRun });
      check('Programación: sin cambios nuevos, no hay notificación (y nunca con datos de la red)', (ran?.monitor?.created ?? 0) > 0 ? selfTestNotifications.length > 0 : selfTestNotifications.length === 0, { monitor: ran?.monitor, notes: selfTestNotifications });
    }
    check('Topología: rechaza caracteres no permitidos en el alcance', r.topoInjection?.error?.code === 'E_INVALID_ARG', r.topoInjection);
    check('Topología: el mapa muestra el equipo relevado', /127\.0\.0\.1/.test(r.topoMap?.label ?? '') && r.topoMap.panelHidden, r.topoMap);
    check('Topología: panel de propiedades al seleccionar', r.topoProps === '127.0.0.1', r.topoProps);
    check('Topología: vista de tabla equivalente', r.topoTable?.some((t) => t.startsWith('127.0.0.1')), r.topoTable);
    check('Topología: rechaza filtros fuera de esquema', r.topoBadFilter?.error?.code === 'E_INVALID_ARG', r.topoBadFilter);
    check('Segmentación: pestaña con detecciones e información faltante', r.topoSegReady === true, r.topoSegReady);
    check('Segmentación: segmento declarado con nombre y VLAN desde la interfaz', /Bucle local/.test(r.topoSegRow ?? '') && /127\.0\.0\.0\/8/.test(r.topoSegRow) && /10\s*Configurada/.test(r.topoSegRow) && /Declarado por el usuario/.test(r.topoSegRow), r.topoSegRow);
    check('Segmentación: rechaza VLAN fuera de rango y subredes con bits de host', r.topoSegBadVlan?.error?.code === 'E_INVALID_ARG' && r.topoSegHostBits?.error?.code === 'E_INVALID_ARG', { vlan: r.topoSegBadVlan, bits: r.topoSegHostBits });
    check('Segmentación: filtro por VLAN del mapa', r.topoMapVlan10?.data?.model.containers.map((c) => c.id).join() === 's:127.0.0.0/8' && r.topoMapVlan10.data.model.counts.shown === 1 && r.topoMapVlan20?.data?.model.counts.shown === 0, { v10: r.topoMapVlan10?.data?.model.containers, v20: r.topoMapVlan20?.data?.model.counts });
    check('Inventario: criticidad indicada por el usuario y segmento del equipo', /Crítico/.test(r.topoDeviceRow ?? '') && /Bucle local · 127\.0\.0\.0\/8/.test(r.topoDeviceRow), r.topoDeviceRow);
    check('Inventario: la edición no acepta campos observados', r.topoDeviceBad?.error?.code === 'E_INVALID_ARG', r.topoDeviceBad);
    check('Planificador: propuesta creada desde la plantilla', r.topoPlanReady === true && r.topoPlanSegs >= 4, { ready: r.topoPlanReady, segs: r.topoPlanSegs });
    check('Planificador: sugerencia de direccionamiento confirmada', Array.isArray(r.topoPlanAddressed), r.topoPlanAddressed);
    check('Planificador: regla agregada y cambio de red bloqueado con cambios sin guardar', r.topoPlanRuleAdded === true && r.topoPlanDirtyLock === true && r.topoPlanMatrixAllow > 0, { added: r.topoPlanRuleAdded, lock: r.topoPlanDirtyLock, allow: r.topoPlanMatrixAllow });
    check('Planificador: versión 2 guardada y versión 1 sin cambios', r.topoPlanSaved === '2' && r.topoPlanV2?.data?.version.document.rules.length === (r.topoPlanV1?.data?.version.document.rules.length ?? -1) + 1 && r.topoPlanV1?.data?.version.document.segments.every((x) => !x.ipv4), { saved: r.topoPlanSaved, v1: r.topoPlanV1?.error, v2: r.topoPlanV2?.error });
    check('Planificador: rechaza un punto de partida desconocido y un documento con campos de más', r.topoPlanBadStart?.error?.code === 'E_INVALID_ARG' && r.topoPlanBadDoc?.error?.code === 'E_INVALID_ARG', { start: r.topoPlanBadStart, doc: r.topoPlanBadDoc });
    check('Planificador: una regla sin justificación es un error de validación', r.topoPlanNoJust?.data?.ok === false && r.topoPlanNoJust.data.errors.some((e) => e.code === 'rule-justification'), { errors: r.topoPlanNoJust?.data?.errors, error: r.topoPlanNoJust?.error });
    check('Seguridad: pestaña con el resumen de hallazgos', r.topoSecReady === true, r.topoSecReady);
    check('Seguridad (15.10.2): sección de aislamiento de invitados, que pide indicar el segmento de invitados', r.guestSection?.empty === true && r.guestSection.title === 'Aislamiento de invitados', r.guestSection);
    check('Seguridad: verificación de aislamiento desde la interfaz (127.0.0.1)', /127\.0\.0\.1/.test(r.topoIsoRun ?? '') && /9: /.test(r.topoIsoRun), r.topoIsoRun);
    check('Seguridad: el ping respondido es un hallazgo confirmado de aislamiento no efectivo', /^isolation-breach:untrusted:prueba local:127\.0\.0\.1$/.test(r.topoIsoBreach ?? '') && r.topoSecApi?.data?.findings.find((f) => f.fingerprint === r.topoIsoBreach)?.certainty === 'confirmed', r.topoIsoBreach);
    check('Seguridad: el estado asignado se conserva al repetir el análisis', r.topoIsoAccepted === true && r.topoSecApi?.data?.findings.find((f) => f.fingerprint === r.topoIsoBreach)?.status === 'accepted', r.topoIsoAccepted);
    check('Seguridad: hallazgos de la propuesta', Array.isArray(r.topoSecProp?.data?.findings) && r.topoSecPropUi === true, r.topoSecProp?.error);
    check('Seguridad: rechaza destinos públicos, confianza fuera de lista, sin autorización y falso positivo sin nota', [r.topoIsoPublic, r.topoIsoTrust, r.topoIsoNoAuth, r.topoSecFalsePos].every((x) => x?.error?.code === 'E_INVALID_ARG'), { pub: r.topoIsoPublic, trust: r.topoIsoTrust, auth: r.topoIsoNoAuth, fp: r.topoSecFalsePos });
    check('Simulación: resultado en el Planificador (segmentos, equipos, verificaciones e impacto)', r.topoSimResult?.title === 'Resultado (versión 2)' && r.topoSimResult.segs > 0 && r.topoSimResult.checks && r.topoSimResult.impacts && Boolean(r.topoSimResult.devices), r.topoSimResult);
    check('Simulación: versión 2 aceptada desde la interfaz sin cambiar lo observado', r.topoSimAcceptEnabled === true && r.topoSimAccepted === true && r.topoSimList === 2 && r.topoSimObservedSame === true, { enabled: r.topoSimAcceptEnabled, accepted: r.topoSimAccepted, list: r.topoSimList, same: r.topoSimObservedSame });
    check('Plan: generado desde la interfaz con el aviso de revisión técnica, pasos y tablas', /^Plan de implementación: Separar invitados \(versión 2\)$/.test(r.topoImplView?.title ?? '') && /requiere revisión técnica/.test(r.topoImplView.notice) && r.topoImplView.tables >= 5 && r.topoImplView.steps >= 5, r.topoImplView);
    check('Plan: IPC rechaza formatos desconocidos, rutas desde la interfaz y tablas de propuesta sin propuesta', [r.topoImplBadFormat, r.topoImplNoProposal, r.topoImplPath].every((x) => x?.error?.code === 'E_INVALID_ARG'), { fmt: r.topoImplBadFormat, prop: r.topoImplNoProposal, path: r.topoImplPath });
    check('Simulación: rechaza aceptar una versión con errores y argumentos fuera de esquema', [r.topoSimBadAccept, r.topoSimBadSchema, r.topoSimBadAck].every((x) => x?.error?.code === 'E_INVALID_ARG'), { accept: r.topoSimBadAccept, schema: r.topoSimBadSchema, ack: r.topoSimBadAck });
    if (exportDir) {
      const files = readdirSync(exportDir);
      const svgFile = files.find((f) => f.endsWith('.svg'));
      const svgText = svgFile ? readFileSync(path.join(exportDir, svgFile), 'utf8') : '';
      check('Topología: exportación SVG', r.topoExportSvg?.data?.saved && svgText.startsWith('<?xml') && svgText.includes('127.0.0.1') && !/<script/i.test(svgText), { res: r.topoExportSvg, files });
      const pngFile = files.find((f) => f.endsWith('.png'));
      const png = pngFile ? readFileSync(path.join(exportDir, pngFile)) : Buffer.alloc(0);
      check('Topología: exportación PNG', r.topoExportPng?.data?.saved && png.subarray(1, 4).toString('latin1') === 'PNG' && png.readUInt32BE(16) > 100, { res: r.topoExportPng, size: png.length });
      const md = files.find((f) => /^v-raptor-plan-.*\.md$/.test(f));
      const mdText = md ? readFileSync(path.join(exportDir, md), 'utf8') : '';
      check('Plan: exportación a Markdown anonimizada desde la interfaz', /Archivo guardado/.test(r.topoImplExportUi ?? '') && mdText.startsWith('# Plan de implementación') && mdText.includes('requiere revisión técnica') && !mdText.includes('Autoverificación'), { ui: r.topoImplExportUi, md });
      const planPdf = files.find((f) => /^v-raptor-plan-.*\.pdf$/.test(f));
      check('Plan: exportación a PDF', r.topoImplPdf?.data?.saved && planPdf && readFileSync(path.join(exportDir, planPdf)).subarray(0, 5).toString('latin1') === '%PDF-', { res: r.topoImplPdf, files });
      const inv = files.find((f) => /^v-raptor-inventario-.*\.csv$/.test(f));
      const vlanJson = files.find((f) => /^v-raptor-vlan-.*\.json$/.test(f));
      const vlanParsed = vlanJson ? JSON.parse(readFileSync(path.join(exportDir, vlanJson), 'utf8')) : null;
      check('Exportación: inventario en CSV desde la interfaz y tabla de VLAN en JSON', /Archivo guardado/.test(r.topoExpUi ?? '') && inv && readFileSync(path.join(exportDir, inv), 'utf8').startsWith('\uFEFFIP;MAC;') && vlanParsed?.kind === 'vlans' && vlanParsed.rows.length > 0, { ui: r.topoExpUi, inv, vlan: vlanParsed?.count });
      if (probeArgs?.snmpCredential) {
        const vCsv = files.find((f) => /^v-raptor-vlan-observadas-.*\.csv$/.test(f));
        const lJson = files.find((f) => /^v-raptor-enlaces-fisicos-.*\.json$/.test(f));
        const vText = vCsv ? readFileSync(path.join(exportDir, vCsv), 'utf8') : '';
        const lParsed = lJson ? JSON.parse(readFileSync(path.join(exportDir, lJson), 'utf8')) : null;
        check('SNMP: exporta las VLAN observadas (CSV) y los enlaces físicos (JSON anonimizado)', /camaras/.test(vText) && lParsed?.kind === 'snmp-links' && lParsed.anonymized === true && lParsed.rows.length > 0 && !JSON.stringify(lParsed).includes('router-prueba') && !JSON.stringify(lParsed).includes('agente-prueba'), { vCsv, rows: lParsed?.rows });
      }
    }
    check('LAN: iperf3 verificado y formulario disponible', r.lanReady);
    check('LAN: prueba de cliente de punta a punta (loopback: sin comparar con un enlace ajeno)', r.lanResult?.status === 'Completa' && r.lanResult.throughput === 'ready' && r.lanResult.link === 'unavailable', r.lanResult);
    check('LAN: rechaza destinos fuera de la red local', r.lanPublic?.error?.code === 'E_INVALID_ARG', r.lanPublic);
    check('LAN: rechaza parámetros inválidos', r.lanBadPort?.error?.code === 'E_INVALID_ARG', r.lanBadPort);
    check('LAN: modo servidor de punta a punta', r.lanServer?.ok && r.lanState?.data?.recent?.[0]?.role === 'server' && r.lanState.data.recent[0].status === 'completed', r.lanState?.data?.recent?.[0]);
    check('Internet: pide consentimiento antes de la primera prueba', r.consentShown && r.startBeforeConsent?.error?.code === 'E_CONSENT_REQUIRED', r.startBeforeConsent);
    check('Internet: prueba completa de punta a punta', r.internetResult?.status === 'Completa' && r.internetResult.download === 'ready' && r.internetResult.jitter === 'ready', r.internetResult);
    const completed = r.internetState?.data?.recent?.find((x) => x.status === 'completed');
    check(
      'Internet: la subida recibe mediciones del servidor durante toda la prueba (runtime de Electron)',
      completed?.details?.upload?.serverMessages >= 3 && completed.details.upload.method === 'server-tcpinfo-bytes-received',
      completed?.details?.upload && { serverMessages: completed.details.upload.serverMessages, method: completed.details.upload.method },
    );
    check('Internet: la pérdida de paquetes se informa como no medida', r.internetResult?.loss === 'No medida', r.internetResult);
    check('Internet: gráfico de throughput dibujado', r.chartDrawn);
    check(`Rendimiento: la interfaz sigue fluida durante la medición (pausa máxima ${r.maxLagMs} ms)`, r.maxLagMs < 300, r.maxLagMs);
    check('Internet: la cancelación se registra', r.cancelResult === 'Cancelada', r.cancelResult);
    check('Internet: ambas pruebas quedan guardadas', r.internetState?.data?.recent?.length === 2 && r.internetState.data.dailyCount === 2, r.internetState);
    check('Internet: rechaza selección de servidor inválida', r.badSelection?.error?.code === 'E_INVALID_ARG', r.badSelection);
    check('app:openExternal rechaza URL fuera de la lista', r.badExternal?.error?.code === 'E_INVALID_ARG', r.badExternal);
    check('panel muestra la última medición', r.dashNetwork?.lastDownload === 'ready', r.dashNetwork);
    check('IPC network:getSnapshot devuelve adaptadores reales', r.snapshot?.ok === true && r.snapshot.data.adapters.length > 0, r.snapshot?.error);
    check('Wi-Fi: escaneo desde la vista con la captura de prueba (muestra real anonimizada) y SSID propio marcado desde la tabla', r.wifiScanRows === 14 && r.wifiSsids?.data?.some((x) => x.ssid === 'RedEjemplo') && /RedEjemplo/.test(r.wifiCoverage ?? '') && /Buena/.test(r.wifiCoverage ?? ''), { rows: r.wifiScanRows, ssids: r.wifiSsids, coverage: r.wifiCoverage });
    check('Wi-Fi: sugerencia de canal y gráfico de ocupación', /2,4 GHz: canal 1/.test(r.wifiSuggest ?? '') && r.wifiChart, { suggest: r.wifiSuggest, chart: r.wifiChart });
    check('Wi-Fi: la regla de Seguridad usa el SSID propio (WPA2-Personal sin WPA3)', r.wifiSecurity?.data?.findings?.some((f) => f.fingerprint === 'wifi-no-wpa3:RedEjemplo'), r.wifiSecurity?.data?.findings?.map((f) => f.fingerprint));
    check('Wi-Fi: IPC rechaza análisis ambiguo, formato y SSID fuera de esquema', [r.wifiBadAnalysis, r.wifiBadFormat, r.wifiBadSsid].every((x) => x?.error?.code === 'E_INVALID_ARG'), [r.wifiBadAnalysis, r.wifiBadFormat, r.wifiBadSsid]);
    if (exportDir) {
      const files = readdirSync(exportDir);
      const scanFile = files.find((f) => /^v-raptor-wifi-escaneo-.*\.json$/.test(f));
      const covFile = files.find((f) => /^v-raptor-wifi-cobertura-.*\.pdf$/.test(f));
      const scanText = scanFile ? readFileSync(path.join(exportDir, scanFile), 'utf8') : '';
      let scanJson = null;
      try {
        scanJson = JSON.parse(scanText);
      } catch {
        scanJson = null;
      }
      check('Wi-Fi: escaneo exportado desde la vista, anonimizado (sin SSID, BSSID ni punto reales)', /Archivo guardado/.test(r.wifiExportMsg ?? '') && scanJson?.kind === 'wifi-scan' && scanJson.anonymized === true && scanJson.rows.length === 14 && /Red propia 1/.test(scanText) && /Punto 1/.test(scanText) && !/RedEjemplo|Vecina|02:00:00|Recepción/.test(scanText), { msg: r.wifiExportMsg, files });
      check('Wi-Fi: cobertura exportada en PDF válido', r.wifiCovExport?.data?.saved && covFile && readFileSync(path.join(exportDir, covFile)).subarray(0, 5).toString('latin1') === '%PDF-', { res: r.wifiCovExport, files });
      const repFile = files.find((f) => /^v-raptor-informe-.*\.pdf$/.test(f));
      const repBytes = repFile ? readFileSync(path.join(exportDir, repFile)) : Buffer.alloc(0);
      check('Informe: PDF válido y su SHA-256 registrado coincide con el archivo', repFile && repBytes.subarray(0, 5).toString('latin1') === '%PDF-' && r.repList?.data?.[0]?.sha256 === createHash('sha256').update(repBytes).digest('hex'), { file: repFile, list: r.repList });
      rmSync(exportDir, { recursive: true, force: true });
    }
    check('Informe: pestaña con «Elaborado por» de Configuración y vista previa con índice, Wi-Fi y conclusiones rotuladas', /Autoverificación técnica/.test(r.repAuthorShown ?? '') && /Wi-Fi/.test(r.repPreview ?? '') && /RedEjemplo/.test(r.repPreview ?? '') && /Texto escrito por el técnico/.test(r.repPreview ?? '') && /Metodología y limitaciones/.test(r.repPreview ?? ''), { author: r.repAuthorShown, preview: r.repPreview?.slice(0, 400) });
    check('Informe: generado desde la interfaz, listado en la tabla y borrador guardado', /Informe guardado/.test(r.repGenerated ?? '') && r.repGeneratedRows === 1 && r.repList?.data?.length === 1 && r.repDraft?.data?.conclusions === 'Conclusión de la autoverificación.', { msg: r.repGenerated, rows: r.repGeneratedRows, draft: r.repDraft?.data?.conclusions });
    check('Informe: IPC rechaza período invertido y formato fuera de esquema', [r.repBadPeriod, r.repBadFormat].every((x) => x?.error?.code === 'E_INVALID_ARG'), [r.repBadPeriod, r.repBadFormat]);
    check('Adaptadores muestra un panel por adaptador', r.adapterPanels === r.snapshot?.data?.adapters?.length && !r.adapterError, r.adapterPanels);
    const primary = r.snapshot?.data?.adapters?.find((a) => a.index === r.snapshot.data.primaryIndex);
    check('panel muestra la interfaz activa del sistema', primary ? r.dashNetwork?.iface === primary.name : r.dashNetwork?.iface === 'Sin interfaz activa', r.dashNetwork);
    check('panel muestra la comprobación de conectividad', r.dashNetwork?.internet === 'Conectado' && /conectado/.test(r.dashNetwork?.banner ?? ''), r.dashNetwork);
    check('Acerca de muestra el entorno real', r.envRows === 7 && r.envElectron === process.versions.electron, r);
    check('tema oscuro aplicado', r.themeDark);
    check('tema claro aplicado', r.themeLight);
    check('configuración rechaza tema inválido', r.badTheme?.error?.code === 'E_INVALID_ARG', r.badTheme);
    check('configuración rechaza velocidad negativa', r.badSpeed?.error?.code === 'E_INVALID_ARG', r.badSpeed);
    check('configuración rechaza claves desconocidas', r.extraKey?.error?.code === 'E_INVALID_ARG', r.extraKey);
    check('configuración se guarda y relee', r.saved?.ok && r.reloaded?.data?.contractedDownloadMbps === 300 && r.reloaded.data.contractedUploadMbps === null, r);
    check('panel muestra la velocidad contratada', /^300\s*Mbps$/.test(r.dashboardContracted ?? ''), r.dashboardContracted);
    check('formulario marca valores inválidos', r.formInvalidMarked);
    check('formulario no guarda valores inválidos', r.formNotSaved);
    check('Configuración: «Elaborado por» se muestra, se guarda sin espacios sobrantes y se valida el largo', r.authorShown === 'Autoverificación técnica' && r.authorSaved === 'Técnico de la autoverificación' && r.authorTooLong?.error?.code === 'E_INVALID_ARG', { shown: r.authorShown, saved: r.authorSaved, long: r.authorTooLong });
    check('sin errores globales en la interfaz', r.globalAlertHidden);

    const before = win.webContents.getURL();
    await win.webContents.executeJavaScript(`location.href = 'https://example.invalid/'; true`, true);
    await new Promise((res) => setTimeout(res, 500));
    check('navegación externa bloqueada', win.webContents.getURL() === before, win.webContents.getURL());

    // Errores esperados: los provocados a propósito por esta prueba (fetch/window.open/navegación bloqueados).
    const unexpected = consoleErrors.filter((m) => !m.includes('example.invalid'));
    check('consola sin errores (incluye violaciones de CSP)', unexpected.length === 0, unexpected);

    const db = openDatabase(':memory:');
    const sqliteVersion = db.prepare('SELECT sqlite_version() AS v').get().v;
    check('node:sqlite operativo en el main con el esquema actual', currentSchemaVersion(db) === MIGRATIONS.at(-1).version, sqliteVersion);
    db.close();
  } catch (err) {
    check('autoverificación sin excepciones', false, String(err?.stack ?? err));
  }

  // Rendimiento y registro técnico.
  const perf = { startupMs: startupMs === null ? null : Math.round(startupMs) };
  try {
    const metrics = getMetrics();
    perf.processes = metrics.length;
    perf.workingSetMb = Math.round(metrics.reduce((a, m) => a + (m.memory?.workingSetSize ?? 0), 0) / 1024);
    perf.mainHeapMb = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
  } catch {
    /* métricas no disponibles */
  }
  check(`Rendimiento: arranque hasta la interfaz cargada (${perf.startupMs} ms)`, perf.startupMs !== null && perf.startupMs < 8000, perf);
  check(`Rendimiento: memoria total de la app (${perf.workingSetMb} MB en ${perf.processes} procesos)`, perf.workingSetMb > 0 && perf.workingSetMb < 1500, perf);
  if (logFile) {
    let text = '';
    try {
      text = readFileSync(logFile, 'utf8');
    } catch {
      /* no existe */
    }
    check('Registro técnico: el archivo de log existe y registra el inicio', /INFO \[app\] V-RAPTOR .* iniciado/.test(text), text.slice(0, 300));
  }

  const result = {
    perf,
    passed: checks.every((c) => c.pass),
    versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome },
    checks,
  };
  const json = JSON.stringify(result, null, 2);
  if (outPath) writeFileSync(outPath, json);
  else console.log(json);
  return result.passed;
}
