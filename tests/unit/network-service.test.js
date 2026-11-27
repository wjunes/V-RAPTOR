import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNetworkInfoService, encodeScript, readPowerShellError } from '../../src/services/network-info/index.js';

const raw = readFileSync(new URL('../fixtures/network/win-wifi-hyperv.json', import.meta.url), 'utf8');

function fakeExec(result) {
  const calls = [];
  return {
    calls,
    run: async (tool, args, opts) => {
      calls.push({ tool, args, opts });
      await new Promise((r) => setTimeout(r, 10));
      return { exitCode: 0, stdout: '', stderr: '', durationMs: 10, ...result };
    },
  };
}

test('encodeScript produce UTF-16LE base64 sin comentarios', () => {
  const decoded = Buffer.from(encodeScript('# comentario\n$a = 1\n\n  # otro\n$b = 2\n'), 'base64').toString('utf16le');
  assert.equal(decoded, '$a = 1\n$b = 2');
});

test('el script real cabe en la línea de comandos de Windows', () => {
  const src = readFileSync(new URL('../../src/platform/win32/network-info.ps1', import.meta.url), 'utf8');
  assert.ok(encodeScript(src).length < 30000);
});

test('readPowerShellError extrae el mensaje de CLIXML', () => {
  const clixml = '#< CLIXML\r\n<Objs><S S="Error">Get-CimInstance : Acceso denegado_x000D__x000A_</S><S S="Error">otra</S></Objs>';
  assert.equal(readPowerShellError(clixml), 'Get-CimInstance : Acceso denegado');
  assert.equal(readPowerShellError('texto plano'), 'texto plano');
});

test('ejecuta PowerShell sin perfil, no interactivo y con timeout', async () => {
  const exec = fakeExec({ stdout: `﻿${raw}` });
  const svc = createNetworkInfoService({ exec, platform: 'win32', now: () => new Date('2026-11-26T15:00:00Z') });
  const snap = await svc.getSnapshot();
  assert.equal(snap.primaryIndex, 21);
  assert.equal(snap.collectedAt, '2026-11-26T15:00:00.000Z');
  const { tool, args, opts } = exec.calls[0];
  assert.equal(tool, 'powershell');
  assert.deepEqual(args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand']);
  assert.ok(opts.timeoutMs > 0);
});

test('comparte la ejecución entre pedidos simultáneos', async () => {
  const exec = fakeExec({ stdout: raw });
  const svc = createNetworkInfoService({ exec, platform: 'win32' });
  const [a, b] = await Promise.all([svc.getSnapshot(), svc.getSnapshot()]);
  assert.equal(a, b);
  assert.equal(exec.calls.length, 1);
  await svc.getSnapshot();
  assert.equal(exec.calls.length, 2);
});

test('código de salida distinto de 0 → E_PROCESS_FAILED con el mensaje de Windows', async () => {
  const exec = fakeExec({ exitCode: 1, stderr: '#< CLIXML\r\n<Objs><S S="Error">Fallo CIM_x000D__x000A_</S></Objs>' });
  const svc = createNetworkInfoService({ exec, platform: 'win32' });
  await assert.rejects(svc.getSnapshot(), (e) => e.code === 'E_PROCESS_FAILED' && e.detail === 'Fallo CIM');
});

test('salida que no es JSON o con formato desconocido → E_PROCESS_FAILED', async () => {
  for (const stdout of ['no es json', '{"schema":99}']) {
    const svc = createNetworkInfoService({ exec: fakeExec({ stdout }), platform: 'win32' });
    await assert.rejects(svc.getSnapshot(), (e) => e.code === 'E_PROCESS_FAILED');
  }
});

test('otras plataformas: error explícito, sin ejecutar nada', async () => {
  const exec = fakeExec({});
  const svc = createNetworkInfoService({ exec, platform: 'darwin' });
  await assert.rejects(svc.getSnapshot(), (e) => e.code === 'E_PROCESS_FAILED' && /solo está implementada para Windows y Linux/.test(e.message));
  assert.equal(exec.calls.length, 0);
});
