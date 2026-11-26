# Registro de dependencias

| Paquete | Versión | Tipo | Licencia | Motivo | Alternativa nativa evaluada | Incorporado |
|---|---|---|---|---|---|---|
| `electron` | 45.5.0 (exacta) | dev | MIT | Runtime de la aplicación | — | Fase 2 |

## Módulos integrados utilizados (sin dependencia externa)

| Módulo | Uso |
|---|---|
| `node:sqlite` | Persistencia local. Reemplaza a `better-sqlite3` (decisión D5, verificado en Electron 45.5.0) |
| `node:test` | Pruebas unitarias e integración |
| `node:child_process` | Solo desde `src/platform/safe-exec.js` |

## Previstas (todavía no incorporadas)

- `chart.js`: se pospuso de la Fase 3 a la Fase 5. En la Fase 3 no hay datos reales que graficar y no se incorporan gráficos con datos de ejemplo.
- Empaquetador (`electron-builder`) y `@electron/fuses`: Fases 9–10.
