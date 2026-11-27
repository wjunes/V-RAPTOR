# Registro de cambios

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versionado [semántico](https://semver.org/lang/es/).

## [1.0.0] - 2026-11-27

Primera versión estable. Mismas funciones que 1.0.0-rc.1, con estos cambios:

### Cambiado

- **Internet:** el consentimiento y el manual advierten que, si se mide la red de un cliente, M-Lab publica la IP pública de esa red.
- **Documentación:** ámbito de uso personal (sin distribución a terceros), con sus consecuencias sobre la firma de código, la política de privacidad y M-Lab.

### Validación

- Pruebas de aceptación manuales A1 a A5 aprobadas (ver [docs/validacion.md](docs/validacion.md)).

## [1.0.0-rc.1] - 2026-11-26

Primera versión candidata. Pasa a 1.0.0 cuando se completen las pruebas de aceptación manuales ([docs/pruebas.md](docs/pruebas.md)).

### Agregado

- **Panel:** estado de la conexión (según Windows y comprobación propia), interfaz activa, velocidad de enlace, IP, gateway y DNS, última medición y velocidad contratada. Cada dato indica su origen (SO / Medido / Usuario).
- **Internet:** prueba de download, upload, latencia y jitter con M-Lab NDT7. Selección automática o manual del servidor, progreso en vivo, cancelación, consentimiento previo y límite de 40 pruebas cada 24 horas.
- **Red local:** medición de throughput con iperf3 (provisto por el usuario), como cliente (TCP/UDP, normal o inverso, flujos paralelos) o servidor de una prueba. Solo destinos de red local.
- **Diagnóstico:** diagnóstico guiado (adaptador → gateway → DNS → Internet → web, con detección de portal cautivo), ping, traceroute, DNS, conexión TCP y HTTP(S) con tiempos por fase.
- **Adaptadores:** información completa de los adaptadores según Windows, incluidos los datos Wi-Fi.
- **Historial:** filtros por fecha y estado, gráfico de evolución, comparación de 2 a 5 pruebas, eliminación y exportación a CSV (estándar y Excel en español), JSON y PDF, con método y limitaciones de la medición.
- **Configuración:** tema (sistema, claro u oscuro) y velocidad contratada.
- **Instalador de Windows:** por usuario, sin privilegios de administrador, en español, con licencias de terceros.
- **Registro técnico** de errores en `%APPDATA%\V-RAPTOR\logs`.

### Seguridad

- **Configuración de Electron:** cumple los 20 puntos de la lista de verificación oficial: aislamiento, sandbox, CSP, protocolo propio, IPC validado y sin navegación ni ventanas externas.
- **Ejecutable endurecido** con fuses: sin `RunAsNode`, integridad del ASAR, carga solo desde el ASAR y DevTools deshabilitadas.
- **Procesos externos:** solo los de una lista de herramientas, por ruta absoluta y sin shell. Consultas SQL parametrizadas. Exportaciones protegidas contra inyección de fórmulas.

### Limitaciones conocidas

Ver [docs/limitaciones.md](docs/limitaciones.md).
