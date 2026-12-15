# Certificados de prueba (fase 15, bloque 15.8.1)

**Solo para las pruebas.** Son certificados autofirmados con su clave privada. No pertenecen a ningún equipo real y no protegen nada: las claves están publicadas a propósito. No entran en el paquete de la app (la prueba del ASAR rechaza `tests/`).

| Archivo | Uso |
| --- | --- |
| `equipo-a.crt`, `equipo-a.key` | El certificado del «equipo» del servidor HTTPS de prueba (`tests/helpers/https-server.js`) |
| `equipo-b.crt`, `equipo-b.key` | Otro certificado, para probar el cambio de huella |

Generados el 2026-12-15 con OpenSSL 3.2.4 (el de Git para Windows), con una clave EC P-256 y 100 años de validez:

```sh
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout equipo-a.key -out equipo-a.crt -days 36500 \
  -subj "/O=V-RAPTOR pruebas/CN=equipo-prueba-a" \
  -addext "basicConstraints=critical,CA:FALSE"
```

Un certificado vencido o todavía no válido se prueba con el reloj que recibe el cliente, sin un certificado aparte.
