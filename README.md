validado
# V-RAPTOR

Aplicación de escritorio para **medir y diagnosticar redes e Internet** en Windows 10 y 11 y en Linux, pensada para técnicos, administradores de red y soporte IT.

Linux se agrega en la versión 1.1.0 (fase 11): verificado en Ubuntu 24.04; Ubuntu 22.04 y Debian 12 son objetivo pero todavía no se probaron.

**Versión 1.7.0** (Windows): agrega la lectura por **API REST de Juniper (Junos) y Fortinet (FortiOS)**, solo con consultas GET y con la huella del certificado aceptada por el usuario, el **análisis de las políticas de firewall** y el **aislamiento de invitados** con su verificación, y los suma al plan, la comparación, el informe y las exportaciones. **Ningún equipo real se probó todavía.** La 1.6.0 agregó **Network Intelligence Multi-Vendor** a la lectura SNMP: identificación del fabricante, modelo, firmware y número de serie, perfil de capacidades, interfaces, VLAN, rutas, adaptadores de Juniper, Fortinet, Cisco y MikroTik, correlación entre equipos con su evidencia y discrepancias entre fuentes. **Ningún equipo real se probó todavía:** ver la [matriz de compatibilidad](docs/compatibilidad.md). La 1.5.0 agregó el **análisis Wi-Fi** (redes propias y vecinas, ocupación de canales, cobertura por punto, sugerencia de canal y reglas de seguridad Wi-Fi) y el **informe para el cliente** de cada red (PDF, Markdown o JSON). La 1.4.0 agregó el **monitoreo de la red** a Topología: comparación entre relevamientos, línea base, avisos de cambios, relevamientos programados (con la app abierta) y notificación del sistema. La 1.3.0 agregó la **lectura de switches y routers por SNMP** (solo lectura). En Linux, la versión validada es 1.1.0; la topología y el Wi-Fi en Linux faltan probarlos en un equipo real. SNMP se validó con un agente de prueba local; la prueba con un equipo real está pendiente. Ver el [registro de cambios](CHANGELOG.md).

## Qué hace

| Sección | Función |
| --- | --- |
| **Panel** | Estado de la conexión, interfaz activa, velocidad de enlace, IP, gateway, DNS y última medición |
| **Internet** | Velocidad efectiva de descarga y subida, latencia y jitter con la plataforma abierta M-Lab (NDT7) |
| **Red local** | Throughput real entre dos equipos con iperf3 (cliente o servidor, TCP o UDP) |
| **Diagnóstico** | Diagnóstico guiado, ping, traceroute, DNS, conexión TCP y HTTP(S) |
| **Adaptadores** | Información completa de los adaptadores de red según el sistema |
| **Wi-Fi** | Escaneo de las redes Wi-Fi propias y vecinas (canal, banda, señal en dBm, ancho y seguridad), cobertura por punto de medición, ocupación de canales, sugerencia de canal y exportaciones anonimizables. No cambia la configuración de ningún punto de acceso |
| **Historial** | Filtros, comparación, eliminación y exportación a CSV, JSON y PDF |
| **Topología** | Relevamiento de redes autorizadas, lectura de switches y routers por SNMP (solo lectura: VLAN, puertos, vecinos LLDP/CDP, rutas, identificación y capacidades de cada equipo, con adaptadores por fabricante), lectura de firewalls Juniper y Fortinet por su API REST (solo GET: zonas, políticas y SSID, con análisis de firewall y del aislamiento de invitados), monitoreo de cambios entre relevamientos (línea base, avisos y relevamientos programados), mapa, segmentación, hallazgos de seguridad y verificación de aislamiento, planificador de segmentación con simulación, plan de implementación neutral respecto del fabricante e informe para el cliente. No modifica ningún equipo de la red |

Cada dato indica su origen: lo que **informa el sistema** (Windows o Linux), lo que **mide V-RAPTOR** y lo que **declara el usuario**. La velocidad de enlace, la contratada y la medida nunca se mezclan.

## Instalación

- **Windows:** ejecute `V-RAPTOR-Setup-<versión>.exe`. No requiere permisos de administrador.
- **Linux (Debian/Ubuntu):** `sudo apt install ./v-raptor_<versión>_amd64.deb`. La app se usa sin privilegios; `sudo` solo es para instalar.

Detalles, instalación desatendida y ubicación de los datos en [docs/instalacion.md](docs/instalacion.md).

## Documentación

### Para usuarios

- [Manual de usuario](docs/manual-usuario.md)
- [Instalación y configuración](docs/instalacion.md)
- [Limitaciones conocidas](docs/limitaciones.md)
- [Política de privacidad (borrador)](docs/privacidad.md)

### Técnica

- [Metodología de medición y origen de los datos](docs/metodologia-medicion.md)
- [Arquitectura](docs/arquitectura.md)
- [Base de datos](docs/base-de-datos.md)
- [Dependencias y licencias](docs/dependencias.md)
- [Auditoría de seguridad](docs/auditoria-seguridad.md)
- [Validación y criterios de aceptación](docs/validacion.md)
- [Especificación original (Fase 1)](docs/fase-1-especificacion.md)
- [Adaptación a Linux (Fase 11)](docs/fase-11-linux-especificacion.md)
- [Topología y segmentación (Fase 12)](docs/fase-12-topologia-especificacion.md)

### Desarrollo

- [Compilación y publicación](docs/compilacion.md)
- [Procedimiento de pruebas](docs/pruebas.md)

## Desarrollo rápido

Requiere Windows 10/11 x64 o Linux x64 (Ubuntu/Debian), y Node.js ≥ 22.5.

```sh
npm install         # descarga Electron (verificando el checksum) y prepara las bibliotecas de la interfaz
npm start           # ejecuta la app
npm test            # pruebas unitarias, de integración y autoverificación de la app real
npm run dist        # Windows: genera el instalador en out/
npm run dist:linux  # Linux: genera el .deb en out/
```

## Licencia

[MIT](LICENSE) © 2026 Algoritmos-uy. Los componentes de terceros y sus licencias se listan en `THIRD-PARTY-NOTICES.txt`, en la carpeta de instalación (`/opt/V-RAPTOR` en Linux).
