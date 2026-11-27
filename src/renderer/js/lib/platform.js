/**
 * Textos que dependen del sistema operativo (fase 11, §3.5).
 *
 * Módulo puro: lo usan el main (con process.platform) y el renderer (con la plataforma
 * que informa app:getInfo). En Windows los textos son los mismos de 1.0.0; en el resto
 * de las plataformas se habla de "el sistema".
 */

/** @param {string | null | undefined} platform  valor de process.platform */
export function osTexts(platform) {
  const win = platform === 'win32';
  return Object.freeze({
    isWindows: win,
    /** "según Windows" / "según el sistema" */
    name: win ? 'Windows' : 'el sistema',
    /** inicio de oración */
    Name: win ? 'Windows' : 'El sistema',
    /** "Consultando a Windows" / "Consultando al sistema" */
    toName: win ? 'a Windows' : 'al sistema',
    /** "la información de Windows" / "la información del sistema" */
    ofName: win ? 'de Windows' : 'del sistema',
  });
}

// En el renderer: hasta conocer la plataforma se usa el texto neutro, que también es correcto en Windows.
let current = osTexts(null);

/** Lo llama el renderer al arrancar, con la plataforma de app:getInfo. */
export function setPlatform(platform) {
  current = osTexts(platform);
}

/** Textos de la plataforma actual del renderer. */
export function os() {
  return current;
}
