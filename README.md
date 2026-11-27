# V-RAPTOR

Aplicación de escritorio para **medir y diagnosticar redes e Internet** en Windows 10 y 11 y en Linux, pensada para técnicos, administradores de red y soporte IT.

Linux se agrega en la versión 1.1.0 (fase 11): verificado en Ubuntu 24.04; Ubuntu 22.04 y Debian 12 son objetivo pero todavía no se probaron.

**Versión 1.1.0** (Linux). En Windows, la versión validada es 1.0.0; el instalador 1.1.0 se publicará cuando pase las pruebas en Windows. Ver el [registro de cambios](CHANGELOG.md).

## Qué hace

| Sección | Función |
| --- | --- |
| **Panel** | Estado de la conexión, interfaz activa, velocidad de enlace, IP, gateway, DNS y última medición |
| **Internet** | Velocidad efectiva de descarga y subida, latencia y jitter con la plataforma abierta M-Lab (NDT7) |
| **Red local** | Throughput real entre dos equipos con iperf3 (cliente o servidor, TCP o UDP) |
| **Diagnóstico** | Diagnóstico guiado, ping, traceroute, DNS, conexión TCP y HTTP(S) |
| **Adaptadores** | Información completa de los adaptadores de red según el sistema |
| **Historial** | Filtros, comparación, eliminación y exportación a CSV, JSON y PDF |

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
