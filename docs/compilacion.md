# Compilación y publicación

## Entorno de desarrollo

| Herramienta | Versión |
| --- | --- |
| Sistema | Windows 10/11 x64 para el instalador NSIS; Linux x64 (Ubuntu 24.04 verificado) para el `.deb`. Cada paquete se genera en su propia plataforma. |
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

**En Linux**, además: `sudo apt install iproute2 iputils-ping traceroute iperf3` (iperf3 solo para las pruebas LAN reales). El repositorio debe estar en un disco con sistema de archivos de Linux (no en una partición NTFS, que no conserva permisos).

## Scripts

| Script | Qué hace |
| --- | --- |
| `npm start` | Ejecuta la app |
| `npm test` | Pruebas unitarias y de integración, incluida la autoverificación de la app real |
| `npm run test:unit` | Solo las unitarias |
| `npm run test:electron` | Solo la autoverificación |
| `npm run package:dir` | Windows: app empaquetada sin instalador, en `out/win-unpacked/` |
| `npm run package:linux` | Linux: app empaquetada sin instalador, en `out/linux-unpacked/` |
| `npm run test:package` | Empaqueta para la plataforma actual y verifica fuses, contenido del ASAR, prueba de humo y metadatos. En Linux, si existe el `.deb` de la versión actual, verifica también sus metadatos, contenido, permisos, script de instalación, perfil de AppArmor y fuses. |
| `npm run dist` | Windows: genera el instalador `out/V-RAPTOR-Setup-<versión>.exe` |
| `npm run dist:linux` | Linux: genera `out/v-raptor_<versión>_amd64.deb` (~2 minutos; la primera vez electron-builder descarga `fpm` y `7zip`) |
| `npm run test:installer` | Instala en silencio en una carpeta temporal, verifica, ejecuta la prueba de humo y desinstala (requiere `npm run dist` antes) |

## Configuración del empaquetado

Está en `package.json`, campo `build` (electron-builder 26):

- **Contenido:** `src/` (sin `.md` salvo licencias de terceros, sin source maps), `package.json`, `LICENSE` y la dependencia de producción `ws`, dentro de `app.asar`.
- **Archivos extra:** `LICENSE.txt` y `THIRD-PARTY-NOTICES.txt`, que genera `scripts/notices.js` en `build/`.
- **Fuses:** ver [auditoria-seguridad.md](auditoria-seguridad.md#3-endurecimiento-del-ejecutable-fuses).
- **Instalador:** NSIS, por usuario (`perMachine: false`, sin elevación), en español, con carpeta elegible, accesos directos y página de licencia. Conserva los datos al desinstalar.
- **Paquete de Linux:** `.deb` x64 (`linux` y `deb` en `build`). Ícono `src/img/V-RAPTOR.png` (512×512), ejecutable `v-raptor`, categoría *Network*, `desktopName` para asociar la ventana con la entrada de menú. `Depends` agrega `iproute2`, `iputils-ping` y `traceroute` a las bibliotecas de Electron; `iperf3` y `network-manager` van en `Suggests`; `Recommends` vacío. El script de instalación de electron-builder ajusta `chrome-sandbox` e instala el perfil de AppArmor (ver [instalacion.md](instalacion.md#linux)).
- **Publicación:** `publish: null`, sin metadatos de actualización automática.
- **Electron:** se usa el de `node_modules/electron/dist` (`electronDist`), sin descargarlo de nuevo.

## Procedimiento de publicación

1. Actualizar `version` en `package.json` y agregar la entrada en `CHANGELOG.md`.
2. `npm ci`
3. `npm test`: todo en verde.
4. `npm run test:package`: todo en verde.
5. Windows: `npm run dist`, y después `npm run test:installer`: todo en verde.
   Linux: `npm run dist:linux`, y después `npm run test:package` (verifica también el `.deb`): todo en verde.
6. Pruebas de aceptación manuales: [pruebas.md](pruebas.md#pruebas-de-aceptación-manuales).
7. **Firma de código** (cuando haya certificado): configurar `win.signtoolOptions` (o Azure Trusted Signing) en `build` y volver a generar. Verificar con `signtool verify /pa out\V-RAPTOR-Setup-<versión>.exe`.
8. Publicar cada paquete junto con su SHA-256: `certutil -hashfile out\V-RAPTOR-Setup-<versión>.exe SHA256` (Windows) y `sha256sum out/v-raptor_<versión>_amd64.deb` (Linux).
9. Etiquetar la versión en git (`v<versión>`).

## Ámbito de uso y requisitos (decisión del 2026-11-26)

V-RAPTOR es una herramienta de **uso exclusivamente personal** de su autor, para sus trabajos profesionales de TI. No se vende ni se distribuye a terceros. En consecuencia:

| Requisito | Situación |
| --- | --- |
| Certificado de firma de código | **No necesario.** SmartScreen advierte la primera vez y se permite manualmente. El `.deb` tampoco se firma (no se publica en un repositorio apt). |
| Política de privacidad publicada (exigida por M-Lab a clientes que se distribuyen) | **No aplica** mientras no se distribuya. [privacidad.md](privacidad.md) queda como documentación interna. |
| Aporte a M-Lab | La política de uso aceptable lo pide a integraciones en aplicaciones comerciales. Una herramienta personal, no vendida ni distribuida, no encaja en ese caso. Ante cualquier duda: hello@measurementlab.net. |
| Límite de 40 pruebas cada 24 h | **Aplica**; la app lo impone. |
| Pruebas de aceptación manuales | **Completadas** el 2026-11-27: ver [validacion.md](validacion.md#5-pruebas-de-aceptación-manuales). |

**Si en el futuro se distribuye a terceros** o se comercializa, hay que firmar el instalador, publicar la política de privacidad (completando el borrador) y consultar a M-Lab por el uso comercial.
