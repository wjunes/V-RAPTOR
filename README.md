# V-RAPTOR

Aplicación de escritorio para medición y diagnóstico de redes e Internet (Windows 10/11).

> **Estado: Fase 8 (historial y reportes).** Medición de Internet (M-Lab NDT7), medición LAN (iperf3 provisto por el usuario), diagnóstico, información de red, e historial con filtros, comparación, eliminación y exportación a CSV, JSON y PDF.
> Pendiente: auditoría final de seguridad y rendimiento (Fase 9) y empaquetado e instalador (Fase 10).

## Requisitos

- Windows 10 u 11 (x64).
- Node.js ≥ 22.5 (solo para desarrollo; la app usa el Node integrado en Electron).

## Instalación para desarrollo

```sh
npm install
```

`postinstall` descarga el binario de Electron y verifica su checksum. Hace falta porque npm 12
no ejecuta los scripts de instalación de las dependencias.

## Uso

| Comando | Qué hace |
| --- | --- |
| `npm start` | Abre la aplicación |
| `npm test` | Pruebas unitarias e integración (incluye la autoverificación de seguridad en Electron) |
| `npm run test:unit` | Solo pruebas unitarias (no requiere entorno gráfico) |
| `npm run test:electron` | Solo la autoverificación de seguridad de la app real |

`npm start` usa [scripts/electron.js](scripts/electron.js), que quita `ELECTRON_RUN_AS_NODE` del
entorno. Algunos hosts (p. ej. extensiones de VS Code) definen esa variable y con ella la app no arranca.

## Documentación

- [Especificación (Fase 1)](docs/fase-1-especificacion.md)
- [Arquitectura implementada](docs/arquitectura.md)
- [Metodología y origen de los datos](docs/metodologia-medicion.md)
- [Base de datos](docs/base-de-datos.md)
- [Dependencias](docs/dependencias.md)

## Licencia

[MIT](LICENSE)
