# V-RAPTOR: instrucciones para Claude Code

Aplicación Electron para medir y diagnosticar redes e Internet. Autor: Algoritmos-uy. Licencia MIT.

## Reglas de trabajo

- Comunicación y documentación en **español**.
- Trabajo **por fases**: cada fase empieza con una especificación en `docs/` y no se escribe código hasta que el usuario la aprueba explícitamente.
- **Sin datos inventados ni simulados** en la app ni en la documentación. Si un resultado no se midió, se dice.
- **Ninguna dependencia nueva** sin aprobación del usuario. Hoy: `ws` y `net-snmp` (producción); `electron`, `electron-builder`, `chart.js` (desarrollo).
- Seguridad de Electron estricta: ver `docs/auditoria-seguridad.md`. No desactivar sandbox, aislamiento ni fuses.
- Procesos externos solo a través de `src/platform/safe-exec.js`: allowlist por ruta absoluta, sin shell.
- La documentación refleja el código real. Validar (`npm test`) antes de dar algo por terminado.
- Commit y push solo cuando el usuario lo pide.

## Ámbito

- Uso **exclusivamente personal** del autor en sus trabajos de TI (2026-11-26): sin firma de código ni política de privacidad publicada. Ver `docs/compilacion.md`.
- La prueba de Internet usa M-Lab, que **publica la IP pública** de la red medida. En redes de clientes, avisar. Alternativas futuras (servidor ndt propio, Cloudflare) solo si hay versión comercial.

## Estado

- **1.0.0** publicada para Windows (2026-11-27).
- **1.1.0** (2026-11-27): Linux (fase 11), paquete `.deb` validado en Ubuntu 24.04. Instalador de Windows 1.1.0 validado (2026-12-10: `npm test`, `test:package`, `test:installer`). Pendientes de Linux: L2 (LAN entre dos equipos) y Ethernet en L3. Ver `docs/fase-11-linux-especificacion.md` y `docs/validacion.md`.
- **1.2.0** (2026-12-10): Topología y segmentación (fase 12, sin SNMP), cerrada en Windows con la aceptación en la red propia del usuario (bloque 10). Especificación: `docs/fase-12-topologia-especificacion.md`. Falta validar el relevamiento en Linux: pasos en §11 de esa especificación.
- **1.3.0, bloque 11** (SNMP de solo lectura), especificación aprobada (2026-12-11): `docs/fase-12-bloque-11-snmp-especificacion.md`. Sub-bloques 11.1 a 11.7 hechos. **1.3.0** (2026-12-11) cerrada en Windows: `npm test`, `test:package` y `test:installer` aprobadas; validada solo con el agente SNMP de prueba local. **Pendientes:** aceptación con un equipo SNMP real (S-D8, pasos en `docs/validacion.md` §8), revisión visual de las pantallas SNMP y SNMP en Linux.

- **Fase 13** (monitoreo de la red), especificación aprobada (2026-12-11): `docs/fase-13-monitoreo-especificacion.md`. **1.4.0** (2026-12-11) cerrada en Windows con la validación automática (`npm test`, `test:package`, `test:installer`); **pendiente:** aceptación en la red del usuario (pasos en `docs/validacion.md` §9) y el monitoreo en Linux. Bloques: 13.1 (comparación entre relevamientos, derivada al leer), 13.2 (migración v6, línea base y eventos; sin retención automática, M-D7) 13.3 (interfaz: pestaña Cambios, inventario, mapa y Panel), 13.4 (relevamientos programados con la app abierta y notificación del sistema) y 13.5 (reglas de Seguridad y exportaciones del monitoreo) hechos. No avanzar sin validar el anterior.
- **Fase 14** (análisis Wi-Fi e informe para el cliente), especificación aprobada (2026-12-11), decisiones W-D1 a W-D4 y R-D1 a R-D3: `docs/fase-14-wifi-informe-especificacion.md`. **1.5.0** (2026-12-12) cerrada en Windows con la validación automática (`npm test`, `test:package`, `test:installer`) y el escaneo real con la radio de este equipo; **pendientes:** revisión visual de la vista Wi-Fi y del informe, aceptación en la red del usuario (pasos en `docs/validacion.md` §10) y Linux. Bloques 14.1 (captura: `wifi-scan.ps1` con wlanapi y respaldo netsh, IE, nmcli), 14.2 (migración v7, persistencia, servicio y canales `wifi:*`) 14.3 (análisis derivado y reglas de Seguridad Wi-Fi), 14.4 (vista Wi-Fi, SSID propios, canal en Adaptadores y exportaciones) 14.5 (informe para el cliente: pestaña Informe de Topología, PDF, Markdown y JSON, borrador y registro con SHA-256) y 14.6 (validación final, documentación y versión 1.5.0) hechos. **Linux** (salida real de nmcli, escaneo, informe y `.deb`) se hace al terminar Windows, directamente en Ubuntu 24.04 con Claude Code: pasos en §11 de la especificación de la fase 14.
- **Fase 15** (Network Intelligence Multi-Vendor), especificación aprobada (2026-12-13), decisiones N-D1 a N-D9: `docs/fase-15-network-intelligence-especificacion.md`. Versiones 1.6.0 (núcleo y adaptadores por SNMP, bloques 15.1 a 15.7) y 1.7.0 (APIs de solo lectura de Juniper y Fortinet, firewall y aislamiento de invitados, 15.8 a 15.11). **No hay equipos reales** (SRX345, FortiGate, TP-Link): cada adaptador se valida con muestras sintéticas y queda «sin probar con equipo real» en la matriz de compatibilidad. Bloques 15.1 (núcleo y contrato de adaptadores, `docs/adaptadores.md`) 15.2 (modelo unificado calculado al leer, migración v8) 15.3 (identificación con ENTITY-MIB y tabla de empresas de IANA, perfil de capacidades, contexto SNMPv3 en el cliente) y 15.4 (analizadores de interfaces, VLAN, tabla de reenvío con antigüedad y rutas; corrección de la columna de `dot1qVlanFdbId`) y 15.5 (adaptadores SNMP de Juniper, Fortinet, Cisco y MikroTik, lecturas por contexto de VLAN con contexto v3 o comunidad indexada v2c) hechos. 15.6 va en cuatro sub-bloques (§17 de la especificación): 15.6.1 (motor de correlación `intel/correlate.js` y estado de las discrepancias), 15.6.2 (inventario y mapa: evidencia de los enlaces, discrepancias, filtros por capa y VLAN observada) y 15.6.3 (Seguridad: hallazgos de 15.4, velocidades distintas y lista de discrepancias con su estado; antigüedad de la tabla de reenvío en pantalla y en el plan, umbral `fdbStaleDays` en Configuración) y 15.6.4 (comparación de identificación, interfaces, troncales y rutas, informativa y sin avisos; tablas de capacidades, interfaces y discrepancias; anonimización de números de serie y descripciones de interfaz) hechos. 15.7 hecho: matriz de compatibilidad (`docs/compatibilidad.md`, ningún equipo real probado) y **1.6.0** (2026-12-15) cerrada en Windows; **pendientes:** aceptación con equipos reales (`docs/validacion.md` §11), revisión visual de las pantallas de 15.6 y Linux. Sigue 1.7.0 (15.8 a 15.11): 15.8 va en dos sub-bloques (§17), 15.8.1 (cliente HTTPS de solo lectura `services/api/client.js` con la huella fijada en lugar de la cadena, E-D1; servidor de prueba y certificados de prueba, E-D2) y 15.8.2 (credenciales de API cifradas, huellas TLS aceptadas con la comparación del usuario, canales `intel:*` y panel «API de los equipos» en Relevamiento; todavía sin consultas) hechos; sigue 15.9 (API REST de Junos y FortiOS). No avanzar sin validar el bloque anterior.

## Comandos

- `npm test`: unitarias, integración y autoverificación de Electron.
- Windows: `npm run dist` (instalador NSIS), `npm run test:installer`.
- Linux: `npm run package:linux` (app sin instalador), `npm run dist:linux` (`.deb` en `out/`).
- `npm run test:package`: app empaquetada en la plataforma actual; en Linux, también el `.deb` si existe.
