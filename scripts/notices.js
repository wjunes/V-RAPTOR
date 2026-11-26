/**
 * Genera build/THIRD-PARTY-NOTICES.txt con las licencias de los componentes de terceros
 * que se distribuyen con V-RAPTOR. Se ejecuta antes de empaquetar (npm run dist).
 *
 * Electron y Chromium incluyen sus propios archivos de licencia en la carpeta de instalación
 * (LICENSE.electron.txt y LICENSES.chromium.html); aquí se los referencia.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = (p) => JSON.parse(readFileSync(path.join(root, 'node_modules', p, 'package.json'), 'utf8'));
const read = (...p) => readFileSync(path.join(root, ...p), 'utf8').trim();

const components = [
  { name: 'ws', version: pkg('ws').version, license: 'MIT', url: 'https://github.com/websockets/ws', text: read('node_modules', 'ws', 'LICENSE') },
  { name: 'Chart.js', version: pkg('chart.js').version, license: 'MIT', url: 'https://www.chartjs.org/', text: read('node_modules', 'chart.js', 'LICENSE.md') },
];

const electron = pkg('electron').version;
const sep = '='.repeat(78);
const out = [
  'V-RAPTOR — Avisos de componentes de terceros',
  '',
  'V-RAPTOR se distribuye bajo la licencia MIT (ver LICENSE.txt).',
  'Incluye los siguientes componentes de terceros, cada uno bajo su propia licencia.',
  '',
  sep,
  `Electron ${electron} — MIT — https://www.electronjs.org/`,
  'Licencia: LICENSE.electron.txt (en esta carpeta).',
  'Chromium y sus componentes: LICENSES.chromium.html (en esta carpeta).',
  ...components.flatMap((c) => ['', sep, `${c.name} ${c.version} — ${c.license} — ${c.url}`, sep, c.text]),
  '',
  sep,
  'Servicios externos (no se distribuyen con la aplicación)',
  sep,
  'M-Lab (Measurement Lab): las pruebas de Internet usan su plataforma, sujeta a su',
  'Política de uso aceptable (https://www.measurementlab.net/aup/) y a su Política de',
  'privacidad (https://www.measurementlab.net/privacy/).',
  '',
  'iperf3 (BSD-3-Clause, ESnet): no se incluye; lo provee el usuario.',
  '',
].join('\r\n');

mkdirSync(path.join(root, 'build'), { recursive: true });
writeFileSync(path.join(root, 'build', 'THIRD-PARTY-NOTICES.txt'), out, 'utf8');
writeFileSync(path.join(root, 'build', 'LICENSE.txt'), read('LICENSE').replace(/\r?\n/g, '\r\n'), 'utf8');
console.log('build/THIRD-PARTY-NOTICES.txt y build/LICENSE.txt generados');
