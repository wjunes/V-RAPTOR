/**
 * Políticas de seguridad globales de Electron.
 *
 * - Bloquea navegación, ventanas nuevas y <webview> en todos los webContents.
 * - Deniega todas las solicitudes de permisos (cámara, micrófono, geolocalización...).
 * - Cancela cualquier solicitud de red del renderer que no sea al origen de la app:
 *   las operaciones de red las realiza el proceso principal, nunca la interfaz.
 *
 * No importa 'electron': app y session se reciben por inyección.
 */
import { APP_SCHEME, isTrustedOrigin } from './app-protocol.js';

// Nota: este filtro aplica a la sesión de Chromium. Las mediciones usan la pila de red
// de Node (node:net, node:dns, fetch de Node), que no pasa por webRequest.
const ALLOWED_REQUEST_SCHEMES = new Set([`${APP_SCHEME}:`, 'devtools:']);

export function isAllowedRendererRequest(url) {
  try {
    return ALLOWED_REQUEST_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function applyWebContentsPolicies(app) {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedOrigin(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedOrigin(url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

export function applySessionPolicies(session) {
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler?.(() => false);
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedRendererRequest(details.url) });
  });
}
