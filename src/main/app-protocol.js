/**
 * Protocolo privado app://vraptor/ para servir la interfaz.
 *
 * Se usa en lugar de file:// para que el renderer tenga un origen propio y acotado,
 * para poder enviar la CSP como cabecera HTTP y para impedir el acceso a cualquier
 * archivo fuera de src/renderer (protección contra path traversal).
 *
 * No importa 'electron': protocol se recibe por inyección.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';

export const APP_SCHEME = 'app';
export const APP_HOST = 'vraptor';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
});

export function isTrustedOrigin(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST;
  } catch {
    return false;
  }
}

/**
 * Traduce una URL app://vraptor/... a una ruta absoluta dentro de rootDir.
 * `mounts` sirve carpetas adicionales bajo un prefijo (p. ej. { img: 'src/img' } → /img/...),
 * con las mismas reglas: sin salir de la carpeta y solo tipos permitidos.
 * Devuelve null si la URL no pertenece a la app, sale de la carpeta o el tipo no está permitido.
 */
export function resolveAppUrl(rootDir, urlString, mounts = {}) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST) return null;

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  // La barra invertida es separador en Windows y un carácter válido de nombre en POSIX:
  // se rechaza siempre para que la regla no dependa de la plataforma.
  if (pathname.includes('\\')) return null;
  if (pathname === '/' || pathname === '') pathname = '/index.html';

  let root = path.resolve(rootDir);
  const mount = /^\/([a-z]+)\//.exec(pathname);
  if (mount && Object.hasOwn(mounts, mount[1])) {
    root = path.resolve(mounts[mount[1]]);
    pathname = pathname.slice(mount[0].length - 1);
  }
  const filePath = path.resolve(root, `.${pathname}`);
  if (!filePath.startsWith(root + path.sep)) return null;

  const mime = MIME_TYPES[path.extname(filePath).toLowerCase()];
  if (!mime) return null;
  return { filePath, mime };
}

/** Debe llamarse antes de app.whenReady(). */
export function registerAppSchemePrivileges(protocol) {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true } },
  ]);
}

/** Debe llamarse después de app.whenReady(). */
export function handleAppProtocol(protocol, rootDir, mounts = {}) {
  protocol.handle(APP_SCHEME, async (request) => {
    const resolved = resolveAppUrl(rootDir, request.url, mounts);
    if (!resolved) return new Response('Not found', { status: 404 });
    try {
      const body = await readFile(resolved.filePath);
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': resolved.mime,
          'content-security-policy': CONTENT_SECURITY_POLICY,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}
