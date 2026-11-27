# Limitaciones conocidas

> Versión 1.0.0. El detalle técnico de cada medición está en [metodologia-medicion.md](metodologia-medicion.md).

## Mediciones

| Área | Limitación |
| --- | --- |
| Internet | Depende de la plataforma M-Lab: no hay servidores en todos los países (en Uruguay, ninguno; se usan Buenos Aires o el sur de Brasil). Los resultados se publican con la IP pública. Máximo 40 pruebas cada 24 h. |
| Internet | No mide la pérdida de paquetes (NDT7 usa TCP). Las retransmisiones TCP se informan aparte y no equivalen a pérdida. |
| Internet | El jitter se calcula sobre 10 conexiones TCP en reposo; no es el jitter bajo carga. |
| Internet | En redes con proxy obligatorio, la prueba puede no funcionar. |
| LAN | Requiere `iperf3.exe` provisto por el usuario y un segundo equipo con iperf3 en modo servidor. El progreso en vivo requiere iperf3 3.17 o posterior. |
| LAN | La comparación con la velocidad de enlace usa el adaptador de **este** equipo; el otro extremo o los equipos intermedios pueden tener un enlace menor. |
| Diagnóstico | Ping y traceroute tienen resolución de 1 ms ("<1 ms" se registra como 1 ms). Que un destino no responda a ICMP no significa que esté fuera de servicio. |
| Información de red | Datos Wi-Fi: en Windows 11 pueden requerir los servicios de ubicación. No se informa el canal Wi-Fi. |
| Información de red | Solo Windows; no hay versión para Linux ni macOS. |

## Aplicación

| Área | Limitación |
| --- | --- |
| Distribución | 1.0.0 no está firmada digitalmente (uso personal, ver [compilacion.md](compilacion.md#ámbito-de-uso-y-requisitos-decisión-del-2026-11-26)): SmartScreen advierte al instalar. |
| Actualizaciones | No hay actualizaciones automáticas; se instala la nueva versión encima. |
| Procesos | Si V-RAPTOR se cierra de forma abrupta (por ejemplo, desde el Administrador de tareas) durante un ping, traceroute o prueba LAN, Windows puede dejar ese proceso hijo en ejecución. |
| Idioma | La interfaz está en español. |
| Datos | El historial, la configuración y el registro no están cifrados; no contienen credenciales. |
