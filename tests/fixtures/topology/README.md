# Muestras de topología (fase 12)

Las usa `tests/unit/topology-discovery.test.js`.

| Archivo | Origen |
| --- | --- |
| `win-neighbors.json` | **Real**: salida de `src/platform/win32/neighbors.ps1` en el equipo de desarrollo (Windows 11 Pro, Wi-Fi doméstica), 2026-12-10. Tiene 107 entradas: 68 IPv6 (todas multicast) y 39 IPv4 (4 resueltas, otras inaccesibles con MAC en ceros, multicast y broadcast). **Anonimizado:** MAC universales → `00-00-5E-00-53-NN` (rango de documentación, RFC 7042); MAC administradas localmente → `02-00-5E-00-53-NN`, conservando el bit de administración local (la de 192.168.0.2 es aleatoria en el original). Las MAC de multicast y broadcast se conservan. Las IPv4 privadas (192.168.0.x) son las reales. Todas las IPv6 de la muestra son multicast; las de nodo solicitado (`ff02::1:ffXX:XXXX`, con MAC `33-33-FF-XX-XX-XX`) contienen los últimos 24 bits de direcciones reales y se reemplazaron por `ff02::1:ff00:N` / `33-33-FF-00-00-0N`. Estados reales: .1 y .2 alcanzables (5); .4 y .12 obsoletas (4). |
| `linux-wsl-neighbors.json` | **Real**: `ip -j neigh show` en WSL 2 (Ubuntu, iproute2 5.15) sobre este mismo equipo. Dos entradas: el gateway de la red virtual de WSL (REACHABLE) y una dirección FAILED. MAC anonimizada (`00:00:5e:00:53:a1`). **No representa una red física**: hay que reemplazarla o complementarla con una muestra de Ubuntu 24.04 en una red real (ver `docs/fase-12-topologia-especificacion.md`, «Pendientes en Linux»). |

Los demás casos de las pruebas (estados, multicast, NOARP, varios indicadores por entrada) se arman en la propia prueba y están rotulados como sintéticos.
