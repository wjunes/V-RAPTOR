/**
 * Verifica el contraste WCAG 2.x de los pares de color usados en la interfaz,
 * leyendo los valores reales de tokens.css para ambos temas.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../src/renderer/styles/tokens.css', import.meta.url), 'utf8');

function parseVars(block) {
  return Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1], m[2]]));
}

const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const light = parseVars(css.slice(0, darkStart));
const dark = { ...light, ...parseVars(css.slice(darkStart)) };

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

// [primer plano, fondo] — texto normal: mínimo 4.5:1
const TEXT_PAIRS = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-2'],
  ['text-muted', 'bg'],
  ['text-muted', 'surface'],
  ['text-muted', 'surface-2'],
  ['accent', 'surface'],
  ['accent', 'bg'],
  ['accent', 'accent-soft'],
  ['on-accent', 'accent'],
  ['on-accent', 'accent-hover'],
  ['ok', 'surface'],
  ['ok', 'ok-soft'],
  ['warn', 'surface'],
  ['warn', 'warn-soft'],
  ['danger', 'surface'],
  ['danger', 'danger-soft'],
  ['text', 'danger-soft'],
  ['user', 'user-soft'],
  ['user', 'surface'],
  ['surface', 'danger'], // botón "Eliminar"
];

// Indicadores no textuales (bordes de campos, foco): mínimo 3:1
const UI_PAIRS = [
  ['border-strong', 'surface'],
  ['focus', 'bg'],
  ['focus', 'surface'],
];

for (const [name, theme] of [['claro', light], ['oscuro', dark]]) {
  test(`tema ${name}: contraste de texto ≥ 4.5:1`, () => {
    for (const [fg, bg] of TEXT_PAIRS) {
      assert.ok(theme[fg] && theme[bg], `falta --${fg} o --${bg}`);
      const ratio = contrast(theme[fg], theme[bg]);
      assert.ok(ratio >= 4.5, `--${fg} sobre --${bg}: ${ratio.toFixed(2)}:1`);
    }
  });

  test(`tema ${name}: contraste de indicadores ≥ 3:1`, () => {
    for (const [fg, bg] of UI_PAIRS) {
      const ratio = contrast(theme[fg], theme[bg]);
      assert.ok(ratio >= 3, `--${fg} sobre --${bg}: ${ratio.toFixed(2)}:1`);
    }
  });
}
