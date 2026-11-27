# V-RAPTOR: instrucciones para Claude Code

Aplicación Electron para medir y diagnosticar redes e Internet. Autor: Algoritmos-uy. Licencia MIT.

## Reglas de trabajo

- Comunicación y documentación en **español**.
- Trabajo **por fases**: cada fase empieza con una especificación en `docs/` y no se escribe código hasta que el usuario la aprueba explícitamente.
- **Sin datos inventados ni simulados** en la app ni en la documentación. Si un resultado no se midió, se dice.
- **Ninguna dependencia nueva** sin aprobación del usuario. Hoy: `ws` (producción); `electron`, `electron-builder`, `chart.js` (desarrollo).
- Seguridad de Electron estricta: ver `docs/auditoria-seguridad.md`. No desactivar sandbox, aislamiento ni fuses.
- Procesos externos solo a través de `src/platform/safe-exec.js`: allowlist por ruta absoluta, sin shell.
- La documentación refleja el código real. Validar (`npm test`) antes de dar algo por terminado.
- Commit y push solo cuando el usuario lo pide.

## Ámbito

- Uso **exclusivamente personal** del autor en sus trabajos de TI (2026-11-26): sin firma de código ni política de privacidad publicada. Ver `docs/compilacion.md`.
- La prueba de Internet usa M-Lab, que **publica la IP pública** de la red medida. En redes de clientes, avisar. Alternativas futuras (servidor ndt propio, Cloudflare) solo si hay versión comercial.

## Estado

- **1.0.0** publicada para Windows (2026-11-27).
- **Fase 11 en curso: adaptación a Linux**, aprobada. Especificación y plan: `docs/fase-11-linux-especificacion.md`. Se trabaja directamente en un equipo Linux real.

## Comandos

- `npm test`: unitarias, integración y autoverificación de Electron.
- Windows: `npm run dist` (instalador NSIS), `npm run test:installer`.
- Linux: `npm run package:linux` (app sin instalador), `npm run dist:linux` (`.deb` en `out/`).
- `npm run test:package`: app empaquetada en la plataforma actual; en Linux, también el `.deb` si existe.
