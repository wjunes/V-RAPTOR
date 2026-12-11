# Limitaciones conocidas

> Versión 1.2.0 (Windows y Linux; la topología solo se validó en Windows). El detalle técnico de cada medición está en [metodologia-medicion.md](metodologia-medicion.md).

## Mediciones

| Área | Limitación |
| --- | --- |
| Internet | Depende de la plataforma M-Lab: no hay servidores en todos los países (en Uruguay, ninguno; se usan Buenos Aires o el sur de Brasil). Los resultados se publican con la IP pública. Máximo 40 pruebas cada 24 h. |
| Internet | No mide la pérdida de paquetes (NDT7 usa TCP). Las retransmisiones TCP se informan aparte y no equivalen a pérdida. |
| Internet | El jitter se calcula sobre 10 conexiones TCP en reposo; no es el jitter bajo carga. |
| Internet | En redes con proxy obligatorio, la prueba puede no funcionar. |
| LAN | Requiere iperf3 (en Windows, `iperf3.exe` provisto por el usuario; en Linux, el paquete `iperf3`) y un segundo equipo con iperf3 en modo servidor. El progreso en vivo requiere iperf3 3.17 o posterior: Ubuntu 24.04 trae 3.16. |
| LAN | La comparación con la velocidad de enlace usa el adaptador de **este** equipo; el otro extremo o los equipos intermedios pueden tener un enlace menor. |
| Diagnóstico | Windows: ping y traceroute tienen resolución de 1 ms ("<1 ms" se registra como 1 ms). Linux: la espera por eco o sonda se redondea a segundos enteros. Que un destino no responda a ICMP no significa que esté fuera de servicio. |
| Información de red | Windows: los datos Wi-Fi pueden requerir los servicios de ubicación (Windows 11); no se informa el canal Wi-Fi. |
| Información de red | Linux: sin NetworkManager no hay datos Wi-Fi, nombre de red, velocidad Wi-Fi ni conectividad según el sistema. No se informan la señal en dBm, el estándar 802.11 en uso ni la categoría de red. |
| Topología | El relevamiento ve lo que responde desde este equipo: un equipo que bloquea el ping y las conexiones y está en otra subred no aparece. Las MAC solo se conocen en las subredes conectadas. No se ven las VLAN, los switches no administrables ni la topología física. En Segmentación, las VLAN son las que indica el usuario (no se verifican) y las detecciones no prueban si hay filtrado entre equipos del mismo segmento. En Seguridad, un puerto abierto o una subred compartida son condiciones de riesgo, no vulnerabilidades confirmadas (no se identifica el software), y la verificación de aislamiento solo vale para los destinos y puertos probados, en ese momento: un destino apagado tampoco responde. En el Planificador, la validación revisa la coherencia del plan (direcciones, VLAN, reglas), no si los equipos de la red pueden aplicarlo; la sugerencia de asignación depende del tipo estimado de cada equipo. La simulación no conoce las reglas que aplica hoy la red, qué equipos usan DHCP ni quién usa cada servicio: las dependencias y los cambios de dirección fija son posibles, no confirmados, y usa el inventario del momento. El plan de implementación es genérico y neutral respecto del fabricante: no trae comandos, no sabe qué modelos de equipos hay ni si admiten VLAN, y los pasos de migración suponen que la red actual puede seguir funcionando mientras se crean los segmentos nuevos. La exportación anonimizada no revisa el texto libre (nombres y descripciones de propuestas y segmentos) más allá de los nombres de equipos, de la red, del cliente y de la ubicación. El tipo y el sistema de cada equipo son estimaciones con su certeza; el fabricante no se identifica. Los datos de cada equipo (tipo, puertos, ping) son los del último relevamiento que completó la conexión TCP; los posteriores sin TCP solo actualizan cuándo se vio. Se omiten los adaptadores virtuales internos de este equipo (Hyper-V, WSL, Docker) sin gateway. La aceptación se hizo en una sola red (una /24 con Wi-Fi, sin VLAN). El relevamiento en Linux no se validó todavía en un equipo real. |
| Plataformas | Windows 10/11 x64 y Linux x64 (`.deb`). Verificado en Ubuntu 24.04; Ubuntu 22.04 y Debian 12 sin probar todavía. En Linux, la medición LAN entre dos equipos y la información de una Ethernet física no se probaron en un equipo real (sí con pruebas automáticas). Sin versión para macOS, ARM64, RPM, Flatpak ni Snap. |

## Aplicación

| Área | Limitación |
| --- | --- |
| Distribución | Las versiones no están firmadas digitalmente (uso personal, ver [compilacion.md](compilacion.md#ámbito-de-uso-y-requisitos-decisión-del-2026-11-26)): SmartScreen advierte al instalar. El `.deb` tampoco está firmado ni en un repositorio apt: las versiones nuevas se instalan a mano. |
| Actualizaciones | No hay actualizaciones automáticas; se instala la nueva versión encima. |
| Procesos | Si V-RAPTOR se cierra de forma abrupta (por ejemplo, desde el Administrador de tareas o con `kill -9`) durante un ping, traceroute o prueba LAN, el sistema puede dejar ese proceso hijo en ejecución. |
| Idioma | La interfaz está en español. |
| Datos | El historial, el inventario de redes relevadas, la configuración y el registro no están cifrados; no contienen credenciales. |
