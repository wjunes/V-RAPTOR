/**
 * Punto de entrada de Electron para la autoverificación automatizada.
 *
 * Carga src/main/main.js capturando cualquier error de carga. Sin esto, Electron muestra
 * un diálogo modal ("App threw an error during load") y el proceso queda esperando a que
 * alguien lo cierre, lo que cuelga las pruebas.
 */
import { writeFileSync } from 'node:fs';
import { app } from 'electron';

const outArg = process.argv.find((a) => a.startsWith('--self-test='));
const out = outArg?.slice('--self-test='.length);

try {
  await import('../../src/main/main.js');
} catch (err) {
  if (out) {
    writeFileSync(out, JSON.stringify({ passed: false, checks: [{ name: 'carga del proceso principal', pass: false, detail: String(err?.stack ?? err) }] }, null, 2));
  }
  app.exit(1);
}
