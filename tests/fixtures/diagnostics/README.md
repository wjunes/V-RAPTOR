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
