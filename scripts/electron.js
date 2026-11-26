/**
 * Lanzador de Electron para desarrollo.
 *
 * Quita ELECTRON_RUN_AS_NODE del entorno: algunos hosts (p. ej. extensiones de VS Code)
 * la definen, y con ella Electron se ejecuta como Node puro y la app no arranca.
 */
import { spawn } from 'node:child_process';
import electronPath from 'electron';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
