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
- **1.1.0** (2026-11-27): Linux (fase 11), paquete `.deb` validado en Ubuntu 24.04. El instalador de Windows 1.1.0 está pendiente: hay que correr `npm test`, `test:package` y `test:installer` en Windows, porque la fase 11 tocó código compartido. Pendientes de Linux: L2 (LAN entre dos equipos) y Ethernet en L3. Ver `docs/fase-11-linux-especificacion.md` y `docs/validacion.md`.
- **Fase 12 aprobada (2026-12-10): Topología y segmentación.** Especificación y plan por bloques: `docs/fase-12-topologia-especificacion.md`. 1.2.0 sin SNMP, 1.3.0 con SNMP. No avanzar de bloque sin validar el anterior. Bloques 1–3 hechos en Windows; el bloque 3 (relevamiento) falta validarlo en Linux: pasos en §11 de esa especificación.
- **Pendiente pedido por el usuario:** en "Acerca de" y en el encabezado (del lado opuesto al logo de V-RAPTOR), el logo del autor con el texto "Desarrollado por". El usuario va a dejar el archivo en `src/img/`.

## Comandos

- `npm test`: unitarias, integración y autoverificación de Electron.
- Windows: `npm run dist` (instalador NSIS), `npm run test:installer`.
- Linux: `npm run package:linux` (app sin instalador), `npm run dist:linux` (`.deb` en `out/`).
- `npm run test:package`: app empaquetada en la plataforma actual; en Linux, también el `.deb` si existe.
