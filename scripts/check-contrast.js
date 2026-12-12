#!/usr/bin/env node
// WCAG 2.1 AA contrast check for Issue #32 (RC-09). No dependencies: run from the repo root.
//
//   node scripts/check-contrast.js [path/to/index.css]
//
// Reads the theme tokens from client/src/index.css (light, and dark from the theme toggle), and checks every
// text/background pair the stylesheet uses at 4.5:1, and borders and the focus ring at 3:1 (WCAG 1.4.3, 1.4.11).
// Also checks the system-dark block defines the same colours as the toggle's dark block. Exits 1 on any failure.
const fs = require('fs');

const css = fs.readFileSync(process.argv[2] || 'client/src/index.css', 'utf8'); // optional path, used by the tests
const block = (start) => {
  const i = css.indexOf(start);
  if (i < 0) throw new Error(`index.css has no block starting ${start}`);
  const body = css.slice(css.indexOf('{', i + start.length - 1) + 1, css.indexOf('}', i));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
};
const light = block(':root {');
const dark = { ...light, ...block(":root[data-theme='dark'] {") };
const systemDark = { ...light, ...block(":root:not([data-theme='light']) {") };

// Every pair the stylesheet draws, with where it is used. Text pairs need 4.5:1 (all text here is under 18.66px
// bold / 24px); `ui` pairs are borders and focus rings, which need 3:1 against what is next to them.
const TEXT = [
  ['text', 'bg', 'body text on the page'],
  ['text', 'surface', 'text in cards, inputs, chips, secondary buttons, disclosure'],
  ['text', 'bar', 'text in the top bar and sidebar, and the inline add-item labels (.add-strip, A7/A8, SDD 6.3)'],
  ['muted', 'bg', 'hints and meta text on the page'],
  ['muted', 'surface', 'hints, meta text and placeholders in cards and inputs'],
  ['muted', 'bar', 'meta text in the top bar and sidebar'],
  // --brand is used only by `.topbar-title .eyebrow`, inside `.topbar` (background --bar). It is never drawn on
  // --bg (4.30:1 in light) or --surface: if it ever is, add that pair here and fix the colour.
  ['brand', 'bar', 'top-bar eyebrow (11px)'],
  ['accent-text', 'accent', 'primary buttons and the current sidebar item'],
  ['surface', 'text', 'skill chips (strengths)'],
  ['error-text', 'error-bg', 'error alerts'],
  ['text', 'error-bg', 'unread reminders in the notifications panel (title, body, "Open task")'],
  ['error-text', 'surface', 'error text in a card'],
  ['surface', 'error-text', 'unread notification count'],
];
const UI = [
  ['input-border', 'surface', 'input and select borders on a card'],
  ['input-border', 'bg', 'input borders on the page'],
  ['input-border', 'bar', 'input borders in the top bar'],
  ['focus', 'bg', 'focus ring on the page'],
  ['focus', 'surface', 'focus ring in a card'],
  ['focus', 'bar', 'focus ring in the top bar and sidebar'],
  ['text', 'surface', 'chip and status-tag outlines'],
  ['accent-border', 'bar', 'current sidebar item: the inset bar beside the sidebar background (a cue besides the fill)'],
  ['surface', 'text', 'focus ring (currentColor) on the remove button inside a strength chip'],
];

// Colour parsing: #rgb / #rrggbb, and oklch(L C h) as used by the error and focus tokens.
function linear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function toLinearRgb(value) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((x) => x + x).join('') : hex[1];
    return [0, 2, 4].map((i) => linear(parseInt(h.slice(i, i + 2), 16) / 255));
  }
  const ok = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/i.exec(value);
  if (ok) {
    const [L, C, h] = ok.slice(1).map(Number);
    const a = C * Math.cos((h * Math.PI) / 180);
    const b = C * Math.sin((h * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    return rgb.map((x) => Math.min(1, Math.max(0, x))); // clip to the sRGB gamut, as browsers do
  }
  throw new Error(`Can't read colour ${value}`);
}
const luminance = (v) => toLinearRgb(v).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
function ratio(fg, bg) {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

let failures = 0;
for (const [name, theme] of [['light', light], ['dark', dark]]) {
  console.log(`\n${name} theme`);
  for (const [pairs, min] of [[TEXT, 4.5], [UI, 3]]) {
    for (const [fg, bg, where] of pairs) {
      if (!theme[fg] || !theme[bg]) throw new Error(`Missing token --${theme[fg] ? bg : fg}`);
      const r = ratio(theme[fg], theme[bg]);
      const ok = r >= min;
      if (!ok) failures++;
      console.log(`  ${ok ? 'pass' : 'FAIL'}  ${r.toFixed(2).padStart(5)}:1 (needs ${min})  --${fg} on --${bg}: ${where}`);
    }
  }
}
const differ = Object.keys(dark).filter((k) => dark[k] !== systemDark[k]);
if (differ.length) {
  failures++;
  console.log(`\nFAIL  the system-dark block and the toggle's dark block differ: ${differ.map((k) => `--${k}`).join(', ')}`);
}
console.log(failures ? `\n${failures} failure(s).` : '\nAll pairs meet WCAG 2.1 AA in both themes.');
process.exit(failures ? 1 : 0);
