# Salidas de ping y tracert de Windows

| Archivo | Origen | Codificación |
| --- | --- | --- |
| `ping-es-gateway.txt` | **Real**, Windows 11 es-UY: `ping -n 3 -w 1000 <gateway>` | CP850 (tal como la entrega la consola) |
| `ping-es-public.txt` | **Real**: `ping -n 3 -w 1000 8.8.8.8` | CP850 |
| `ping-es-loopback.txt` | **Real**: `ping -n 2 -w 1000 127.0.0.1`. Windows en español escribe `tiempo<1m` (sin la "s") | CP850 |
| `ping-es-timeout.txt` | **Real**: `ping -n 2 -w 500 192.0.2.1` (sin respuesta) | CP850 |
| `tracert-es.txt` | **Real**: `tracert -d -h 6 -w 800 8.8.8.8`. Las IP públicas de los saltos se reemplazaron por direcciones de documentación (RFC 5737). | CP850 |
| `ping-en-mixed.txt` | Sintético, formato de Windows en inglés: `<1ms`, timeout y "Destination host unreachable" desde el router | ASCII |
| `ping-en-ipv6.txt` | Sintético: respuestas IPv6 (sin TTL) | ASCII |
| `tracert-en-unreachable.txt` | Sintético: saltos sin respuesta (`*`) y "Destination net unreachable" | ASCII |

Los archivos reales se leen como UTF-8 en las pruebas, igual que en la aplicación: las palabras con acentos llegan alteradas, y el intérprete no depende de ellas.

# Salidas de ping y traceroute de Linux (fase 11)

Tomadas en Ubuntu 24.04.5 (iputils 20240117, traceroute 2.1.5) con `LC_ALL=C`, igual que las ejecuta la app. Codificación ASCII.

| Archivo | Origen |
| --- | --- |
| `linux-ping-loopback.txt` | **Real**: `ping -n -O -c 3 -W 1 -4 127.0.0.1` |
| `linux-ping-ipv6-loopback.txt` | **Real**: `ping -n -O -c 3 -W 1 -6 ::1` |
| `linux-ping-gateway.txt` | **Real**: `ping -n -O -c 3 -W 1 -4 <gateway>` por Wi-Fi |
| `linux-ping-timeout.txt` | **Real**: `ping -n -O -c 3 -W 1 -4 192.0.2.1`: el último eco perdido no deja ninguna línea |
| `linux-ping-host-unreachable.txt` | **Real**: `ping -n -O -c 6 -W 1 -4 <IP libre de la LAN>`: el propio equipo informa "Destination Host Unreachable" (sin respuesta ARP), después de "no answer yet" |
| `linux-ping-no-route.{stdout,stderr}.txt` | **Real**: `ping ... -6 2001:db8::1` sin ruta IPv6: stdout vacío, motivo en stderr, código 2 |
| `linux-traceroute-loopback.txt` | **Real**: `traceroute -n -q 3 -w 1 -m 5 -4 127.0.0.1` |
| `linux-traceroute-silent.txt` | **Real**: `traceroute -n -q 3 -w 1 -m 6 -4 192.0.2.1`: tres saltos y luego `* * *`. IP públicas reemplazadas (RFC 5737). |
| `linux-traceroute-host-unreachable.txt` | **Real**: `traceroute -n -q 3 -w 1 -m 4 -4 <IP libre de la LAN>`, después de un ping fallido a esa IP: el propio equipo responde con `!H` |
| `linux-traceroute-public-1.txt`, `linux-traceroute-public-2.txt` | **Reales**: `traceroute -n -q 3 -w 2 -m 20 -4` a 1.1.1.1 y 8.8.8.8. Varias IPs por salto; en el primero el destino responde solo en la tercera sonda. Las IP públicas intermedias se reemplazaron por direcciones de documentación (RFC 5737). |
| `linux-traceroute-no-route.{stdout,stderr}.txt` | **Real**: `traceroute ... -6 2001:db8::1` sin ruta IPv6: código 1 |
| `linux-traceroute-annotated.txt` | **Sintético**, según el formato de traceroute(8): anotación `!N` (red inaccesible), de la que no hay muestra real. |
