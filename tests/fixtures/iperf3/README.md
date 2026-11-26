# Salidas reales de iperf3

Generadas el 2026-11-26 con **iperf 3.20** (paquete oficial de Alpine Linux), entre dos contenedores Docker:

| Archivo | Comando |
| --- | --- |
| `version.txt` | `iperf3 --version` |
| `tcp.json` | `iperf3 -c <srv> -t 3 -J` |
| `tcp-reverse.json` | `iperf3 -c <srv> -t 3 -R -J` |
| `tcp-p2.json` | `iperf3 -c <srv> -t 3 -P 2 -J` |
| `udp.json` | `iperf3 -c <srv> -t 3 -u -b 50M -J` |
| `tcp-stream.jsonl` | `iperf3 -c <srv> -t 3 --json-stream --forceflush` |
| `udp-reverse-stream.jsonl` | `iperf3 -c <srv> -t 3 -u -b 50M -R --json-stream --forceflush` |
| `error-refused.json` | `iperf3 -c <srv> -p 5999 -t 2 -J` (sin servidor; código de salida 1) |
| `error-refused-stream.jsonl` | `iperf3 -c <srv> -p 5999 -t 2 --json-stream` (código de salida 1) |
| `server-oneoff.json` | `iperf3 -s -1 -p 5202 -J` (lado servidor de una prueba TCP normal) |

El formato JSON es el mismo en todas las plataformas. Solo contienen direcciones de la red interna de Docker.
