/**
 * Copia las bibliotecas de la interfaz desde node_modules a src/renderer/vendor/
 * (la interfaz solo puede cargar archivos del protocolo app://, no de node_modules).
 * Se ejecuta en postinstall. La carpeta vendor/ no se versiona.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const files = [
  ['node_modules/chart.js/dist/chart.umd.min.js', 'src/renderer/vendor/chart/chart.umd.min.js'],
  ['node_modules/chart.js/LICENSE.md', 'src/renderer/vendor/chart/LICENSE.md'],
];

for (const [from, to] of files) {
  mkdirSync(path.dirname(path.join(root, to)), { recursive: true });
  copyFileSync(path.join(root, from), path.join(root, to));
  console.log(`vendor: ${to}`);
}
