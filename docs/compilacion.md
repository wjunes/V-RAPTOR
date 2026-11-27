# Compilación y publicación

## Entorno de desarrollo

| Herramienta | Versión |
| --- | --- |
| Windows | 10/11 x64 |
| Node.js | ≥ 22.5 (solo para desarrollo; la app usa el Node de Electron 45) |
| npm | ≥ 10 |
| Git | Cualquiera reciente |

```sh
git clone <repositorio>
cd V-RAPTOR
npm install        # postinstall: descarga Electron (con checksum) y copia Chart.js a src/renderer/vendor
npm start          # ejecuta la app en modo desarrollo
```

`npm start` quita `ELECTRON_RUN_AS_NODE` del entorno; algunos editores definen esa variable.

## Scripts

| Script | Qué hace |
| --- | --- |
| `npm start` | Ejecuta la app |
| `npm test` | Pruebas unitarias y de integración, incluida la autoverificación de la app real |
| `npm run test:unit` | Solo las unitarias |
| `npm run test:electron` | Solo la autoverificación |
| `npm run package:dir` | App empaquetada sin instalador, en `out/win-unpacked/` |
| `npm run test:package` | Empaqueta y verifica fuses, contenido del ASAR, prueba de humo y metadatos |
| `npm run dist` | Genera el instalador `out/V-RAPTOR-Setup-<versión>.exe` |
| `npm run test:installer` | Instala en silencio en una carpeta temporal, verifica, ejecuta la prueba de humo y desinstala (requiere `npm run dist` antes) |

## Configuración del empaquetado

Está en `package.json`, campo `build` (electron-builder 26):

- **Contenido:** `src/` (sin `.md` salvo licencias de terceros, sin source maps), `package.json`, `LICENSE` y la dependencia de producción `ws`, dentro de `app.asar`.
- **Archivos extra:** `LICENSE.txt` y `THIRD-PARTY-NOTICES.txt`, que genera `scripts/notices.js` en `build/`.
- **Fuses:** ver [auditoria-seguridad.md](auditoria-seguridad.md#3-endurecimiento-del-ejecutable-fuses).
- **Instalador:** NSIS, por usuario (`perMachine: false`, sin elevación), en español, con carpeta elegible, accesos directos y página de licencia. Conserva los datos al desinstalar.
- **Publicación:** `publish: null`, sin metadatos de actualización automática.
- **Electron:** se usa el de `node_modules/electron/dist` (`electronDist`), sin descargarlo de nuevo.

## Procedimiento de publicación

1. Actualizar `version` en `package.json` y agregar la entrada en `CHANGELOG.md`.
2. `npm ci`
3. `npm test`: todo en verde.
4. `npm run test:package`: todo en verde.
5. `npm run dist`, y después `npm run test:installer`: todo en verde.
6. Pruebas de aceptación manuales: [pruebas.md](pruebas.md#pruebas-de-aceptación-manuales).
7. **Firma de código** (cuando haya certificado): configurar `win.signtoolOptions` (o Azure Trusted Signing) en `build` y volver a generar. Verificar con `signtool verify /pa out\V-RAPTOR-Setup-<versión>.exe`.
8. Publicar el instalador junto con su SHA-256: `certutil -hashfile out\V-RAPTOR-Setup-<versión>.exe SHA256`.
9. Etiquetar la versión en git (`v<versión>`).

## Ámbito de uso y requisitos (decisión del 2026-11-26)

V-RAPTOR es una herramienta de **uso exclusivamente personal** de su autor, para sus trabajos profesionales de TI. No se vende ni se distribuye a terceros. En consecuencia:

| Requisito | Situación |
| --- | --- |
| Certificado de firma de código | **No necesario.** SmartScreen advierte la primera vez y se permite manualmente. |
| Política de privacidad publicada (exigida por M-Lab a clientes que se distribuyen) | **No aplica** mientras no se distribuya. [privacidad.md](privacidad.md) queda como documentación interna. |
| Aporte a M-Lab | La política de uso aceptable lo pide a integraciones en aplicaciones comerciales. Una herramienta personal, no vendida ni distribuida, no encaja en ese caso. Ante cualquier duda: hello@measurementlab.net. |
| Límite de 40 pruebas cada 24 h | **Aplica**; la app lo impone. |
| Pruebas de aceptación manuales | **Completadas** el 2026-11-27: ver [validacion.md](validacion.md#5-pruebas-de-aceptación-manuales). |

**Si en el futuro se distribuye a terceros** o se comercializa, hay que firmar el instalador, publicar la política de privacidad (completando el borrador) y consultar a M-Lab por el uso comercial.
