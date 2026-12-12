/**
 * Iconos de trazo simples (24×24), construidos como SVG en DOM.
 * Heredan el color del texto (currentColor) y son decorativos (aria-hidden).
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

const PATHS = Object.freeze({
  dashboard: ['M3 3h8v8H3z', 'M13 3h8v5h-8z', 'M13 10h8v11h-8z', 'M3 13h8v8H3z'],
  globe: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M3 12h18', 'M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9', 'M12 3c-2.5 2.7-3.8 5.7-3.8 9s1.3 6.3 3.8 9'],
  lan: ['M3 4h7v6H3z', 'M14 4h7v6h-7z', 'M6.5 10v4h11v-4', 'M12 14v6', 'M8 20h8'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  adapter: ['M4 7h16v10H4z', 'M8 17v3', 'M12 17v3', 'M16 17v3', 'M8 10h3v4H8z', 'M14 10h2'],
  history: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5', 'M12 7v5l3 3'],
  settings: ['M4 6h9', 'M17 6h3', 'M15 4v4', 'M4 12h3', 'M11 12h9', 'M9 10v4', 'M4 18h11', 'M19 18h1', 'M17 16v4'],
  info: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 11v6', 'M12 7.5v.5'],
  alert: ['M12 3.5l9 16H3z', 'M12 10v4', 'M12 17v.5'],
  clock: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 7v5l3 2'],
  wifi: ['M2.5 9a14 14 0 0 1 19 0', 'M5.5 12.5a9.5 9.5 0 0 1 13 0', 'M8.5 16a5 5 0 0 1 7 0', 'M12 19.5v.5'],
  topology: ['M10 3h4v4h-4z', 'M3 17h4v4H3z', 'M10 17h4v4h-4z', 'M17 17h4v4h-4z', 'M12 7v10', 'M5 17v-3h14v3'],
});

export function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('icon');
  for (const d of PATHS[name] ?? PATHS.info) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
