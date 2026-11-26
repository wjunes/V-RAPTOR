/**
 * Pruebas con procesos reales. Usa el propio ejecutable de Node como "herramienta"
 * para no depender de utilidades del sistema ni de red.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSafeExec, windowsSystemTools } from '../../src/platform/safe-exec.js';

const exec = createSafeExec({ tools: { node: process.execPath } });

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!isAlive(pid)) return true;
    await sleep(50);
  }
  return !isAlive(pid);
}

test('ejecuta una herramienta permitida y devuelve salida, código y duración', async () => {
  const r = await exec.run('node', ['-e', 'process.stdout.write("hola"); process.exit(3)'], { timeoutMs: 10000 });
  assert.equal(r.stdout, 'hola');
  assert.equal(r.exitCode, 3);
  assert.ok(r.durationMs > 0);
  assert.equal(exec.runningCount(), 0);
});

test('los argumentos no pasan por un shell', async () => {
  const payload = 'a & echo INYECTADO | b; $(x) `y` "z"';
  const r = await exec.run('node', ['-e', 'process.stdout.write(process.argv[1])', payload], { timeoutMs: 10000 });
  assert.equal(r.stdout, payload);
});

test('rechaza herramientas fuera de la allowlist', async () => {
  await assert.rejects(exec.run('cmd', ['/c', 'echo x'], { timeoutMs: 1000 }), (e) => e.code === 'E_FORBIDDEN');
});

test('rechaza argumentos y timeouts inválidos', async () => {
  await assert.rejects(exec.run('node', 'no-array', { timeoutMs: 1000 }), (e) => e.code === 'E_INVALID_ARG');
  await assert.rejects(exec.run('node', ['a\0b'], { timeoutMs: 1000 }), (e) => e.code === 'E_INVALID_ARG');
  await assert.rejects(exec.run('node', [1], { timeoutMs: 1000 }), (e) => e.code === 'E_INVALID_ARG');
  await assert.rejects(exec.run('node', ['x'.repeat(16385)], { timeoutMs: 1000 }), (e) => e.code === 'E_INVALID_ARG');
  await assert.rejects(exec.run('node', ['x'.repeat(16000), 'y'.repeat(16000)], { timeoutMs: 1000 }), (e) => e.code === 'E_INVALID_ARG' && /larga/.test(e.detail));
  await assert.rejects(exec.run('node', [], {}), (e) => e.code === 'E_INVALID_ARG');
  await assert.rejects(exec.run('node', [], { timeoutMs: 0 }), (e) => e.code === 'E_INVALID_ARG');
});

test('exige rutas absolutas en la allowlist', () => {
  assert.throws(() => createSafeExec({ tools: { ping: 'ping.exe' } }), TypeError);
});

test('timeout termina el proceso', async () => {
  let pid;
  const p = exec.run('node', ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'], {
    timeoutMs: 1500,
    onStdout: (s) => (pid ??= Number.parseInt(s, 10)),
  });
  await assert.rejects(p, (e) => e.code === 'E_TIMEOUT');
  assert.ok(pid > 0);
  assert.ok(await waitDead(pid), 'el proceso sigue vivo tras el timeout');
});

test('la cancelación termina el árbol completo (sin huérfanos)', async () => {
  const script = `
    const { spawn } = require('node:child_process');
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    console.log(process.pid + ' ' + g.pid);
    setInterval(() => {}, 1000);
  `;
  const controller = new AbortController();
  let pids;
  const p = exec.run('node', ['-e', script], {
    timeoutMs: 20000,
    signal: controller.signal,
    onStdout: (s) => {
      pids ??= s.trim().split(' ').map(Number);
      controller.abort();
    },
  });
  await assert.rejects(p, (e) => e.code === 'E_CANCELLED');
  const [parent, grandchild] = pids;
  assert.ok(await waitDead(parent), 'el proceso hijo sigue vivo');
  assert.ok(await waitDead(grandchild), 'el proceso nieto quedó huérfano');
});

test('una señal ya abortada no inicia el proceso', async () => {
  await assert.rejects(exec.run('node', ['-e', '1'], { timeoutMs: 1000, signal: AbortSignal.abort() }), (e) => e.code === 'E_CANCELLED');
});

test('limita el tamaño de la salida', async () => {
  const p = exec.run('node', ['-e', 'setInterval(() => process.stdout.write("x".repeat(65536)), 1)'], {
    timeoutMs: 10000,
    maxOutputBytes: 200000,
  });
  await assert.rejects(p, (e) => e.code === 'E_PROCESS_FAILED' && /límite/.test(e.detail));
});

test('killAll termina todos los procesos en curso', async () => {
  const pids = [];
  const runs = [1, 2].map(() =>
    exec.run('node', ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'], {
      timeoutMs: 20000,
      onStdout: (s) => pids.push(Number.parseInt(s, 10)),
    }),
  );
  while (pids.length < 2) await sleep(20);
  exec.killAll();
  await Promise.allSettled(runs);
  for (const pid of pids) assert.ok(await waitDead(pid));
  assert.equal(exec.runningCount(), 0);
});

test('un ejecutable inexistente produce E_PROCESS_FAILED', async () => {
  const bad = createSafeExec({ tools: { nada: process.platform === 'win32' ? 'C:\\no\\existe.exe' : '/no/existe' } });
  await assert.rejects(bad.run('nada', [], { timeoutMs: 1000 }), (e) => e.code === 'E_PROCESS_FAILED');
});

test('las herramientas de Windows se resuelven en System32', { skip: process.platform !== 'win32' }, () => {
  const tools = windowsSystemTools('C:\\Windows');
  assert.equal(tools.ping, 'C:\\Windows\\System32\\PING.EXE');
  assert.equal(tools.powershell, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});
