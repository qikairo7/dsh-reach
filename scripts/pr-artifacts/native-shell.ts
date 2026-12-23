import type { Images, PageName, Snapshot } from './native-model.ts';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const THEME_CSS = `
:root {
  color-scheme: light dark;
  --fg: #1f2328;
  --muted: #59636e;
  --bg: #ffffff;
  --page: #f6f8fa;
  --card: #ffffff;
  --subtle: #f6f8fa;
  --inset: #eef2f6;
  --line: #d1d9e0;
  --line-subtle: #d1d9e0a6;
  --divider: #d1d9e0b3;
  --accent: #0969da;
  --success: #1a7f37;
  --danger: #d1242f;
  --link: var(--accent);
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --fg: #f0f6fc;
    --muted: #9198a1;
    --bg: #0d1117;
    --page: #010409;
    --card: #0d1117;
    --subtle: #151b23;
    --inset: #1b222c;
    --line: #3d444d;
    --line-subtle: #3d444d99;
    --divider: #3d444db3;
    --accent: #58a6ff;
    --success: #3fb950;
    --danger: #f85149;
  }
}
* {
  box-sizing: border-box;
}
html {
  background: var(--page);
}
body {
  min-width: 280px;
  margin: 0;
  padding: 10px 12px;
  background: var(--page);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
@media (forced-colors: active) {
  :root {
    --fg: CanvasText;
    --muted: CanvasText;
    --bg: Canvas;
    --page: Canvas;
    --card: Canvas;
    --subtle: Canvas;
    --inset: Canvas;
    --line: CanvasText;
    --line-subtle: CanvasText;
    --divider: CanvasText;
    --accent: Highlight;
    --success: CanvasText;
    --danger: CanvasText;
  }
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    scroll-behavior: auto !important;
    animation: none !important;
    transition: none !important;
  }
}
`;

const COMMON_CSS =
  THEME_CSS +
  `h1,
h2,
h3,
p,
dl,
dd,
figure {
  margin: 0;
}
h1 {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.24;
  letter-spacing: -0.02em;
}
h2,
h3 {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}
a {
  color: var(--link);
  text-underline-offset: 0.15em;
}
button {
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--card);
  color: var(--fg);
  font: inherit;
  cursor: pointer;
}
button:hover {
  border-color: var(--accent);
  color: var(--accent);
}
input,
select,
textarea {
  font: inherit;
}
code,
kbd,
samp {
  padding: 1px 4px;
  border: 1px solid var(--line-subtle);
  border-radius: 4px;
  background: var(--subtle);
  font-family: var(--font-mono);
  font-size: 14px;
  overflow-wrap: anywhere;
}
pre {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--subtle);
  font-family: var(--font-mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
pre code {
  padding: 0;
  border: 0;
  background: transparent;
}
img {
  max-width: 100%;
}
summary {
  min-height: 44px;
  font-weight: 600;
  cursor: pointer;
}
details {
  border: 1px solid var(--line-subtle);
  border-radius: 8px;
  background: var(--card);
}
details[open] > summary {
  margin-bottom: 8px;
  border-bottom: 1px solid var(--line-subtle);
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
th,
td {
  padding: 7px 9px;
  border-bottom: 1px solid var(--line-subtle);
  vertical-align: top;
  overflow-wrap: anywhere;
}
th {
  background: var(--subtle);
  color: var(--muted);
  font-weight: 600;
}
tr:last-child td {
  border-bottom: 0;
}
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.muted {
  color: var(--muted);
}
.table-wrap {
  max-width: 100%;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.meta-details {
  margin-top: 8px;
}
.meta-details > summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 10px 14px;
}
.meta-details .table-wrap {
  margin-top: 8px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.skip-link {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.skip-link:focus {
  z-index: 100;
  width: auto;
  height: auto;
  margin: 8px;
  padding: 12px;
  overflow: visible;
  clip: auto;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--card);
}
.tour {
  max-width: 980px;
  margin: 0 auto;
  display: grid;
  gap: 14px;
}
.report {
  max-width: 960px;
  margin: 0 auto;
  padding: 15px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--card);
  display: grid;
  gap: 16px;
}
.page-main {
  min-width: 0;
}
@media (max-width: 640px) {
  body {
    padding: 8px;
  }
  .report {
    padding: 12px;
  }
}
`;

export const BASE_CSS =
  COMMON_CSS +
  `
.panel,
.card {
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--card);
}
.panel {
  padding: 14px 18px;
}
.hero {
  padding: 19px 22px 18px;
}
.kicker {
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.pill,
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--subtle);
  color: var(--fg);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.25;
  overflow-wrap: anywhere;
}
.chip--blue {
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, var(--card));
  color: var(--accent);
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.stack {
  display: grid;
  gap: 10px;
}
.meta,
.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
}
.title-line {
  min-width: 0;
  overflow-wrap: anywhere;
}
.page-header {
  gap: 8px;
}
`;

const VISUAL_STATES = `
input#vd-mode-curtain:checked ~ .vd-toolbar label[for="vd-mode-curtain"],
input#vd-mode-split:checked ~ .vd-toolbar label[for="vd-mode-split"],
input#vd-mode-onion:checked ~ .vd-toolbar label[for="vd-mode-onion"],
input#vd-size-fit:checked ~ .vd-toolbar label[for="vd-size-fit"],
input#vd-size-original:checked ~ .vd-toolbar label[for="vd-size-original"] {
  background: var(--card);
  color: var(--fg);
  box-shadow: 0 1px 2px rgba(31, 35, 40, 0.09);
}
input#vd-mode-curtain:focus-visible ~ .vd-toolbar label[for="vd-mode-curtain"],
input#vd-mode-split:focus-visible ~ .vd-toolbar label[for="vd-mode-split"],
input#vd-mode-onion:focus-visible ~ .vd-toolbar label[for="vd-mode-onion"],
input#vd-size-fit:focus-visible ~ .vd-toolbar label[for="vd-size-fit"],
input#vd-size-original:focus-visible ~ .vd-toolbar label[for="vd-size-original"] {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
`;

const VISUAL_PANES = `
.vd-canvas {
  position: relative;
  width: 100%;
  aspect-ratio: var(--image-ratio);
  background: var(--inset);
  overflow: hidden;
  line-height: 0;
}
.vd-pane {
  position: absolute;
  inset: 0;
}
.vd-pane img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top left;
  user-select: none;
  -webkit-user-drag: none;
}
.vd-pane-head {
  z-index: 1;
}
.vd-pane-base {
  z-index: 2;
}
input#vd-mode-curtain:checked ~ .vd-stage .vd-pane-base {
  clip-path: inset(0 calc(100% - var(--split, 50%)) 0 0);
}
`;

const VISUAL_MODES = `
input#vd-mode-split:checked ~ .vd-stage .vd-canvas {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  height: auto;
  aspect-ratio: calc(2 * var(--image-ratio));
  background: var(--card);
  overflow: visible;
}
input#vd-mode-split:checked ~ .vd-stage .vd-pane {
  position: relative;
  inset: auto;
  box-shadow: inset 0 0 0 1px var(--line);
  border-radius: 8px;
  overflow: hidden;
}
input#vd-mode-split:checked ~ .vd-stage .vd-pane-base {
  order: -1;
}
input#vd-mode-split:checked ~ .vd-stage .vd-pane img {
  object-fit: contain;
}
input#vd-mode-split:checked ~ .vd-stage .vd-curtain-divider {
  display: none;
}
input#vd-mode-split:checked ~ .vd-stage .vd-slider-bar {
  display: none;
}
input#vd-mode-onion:checked ~ .vd-stage .vd-curtain-divider {
  display: none;
}
input#vd-mode-onion:checked ~ .vd-stage .vd-pane-head {
  z-index: 3;
  opacity: var(--onion, 0.5);
}
input#vd-size-original:checked ~ .vd-stage .vd-canvas {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  height: var(--image-height);
  aspect-ratio: auto;
  grid-template-columns: repeat(2, var(--image-width));
  overflow: auto;
}
input#vd-size-original:checked ~ .vd-stage .vd-pane {
  inset: 0 auto auto 0;
  width: var(--image-width);
  height: var(--image-height);
}
input#vd-size-original:checked ~ .vd-stage .vd-pane img {
  width: var(--image-width);
  height: var(--image-height);
  max-width: none;
  object-fit: fill;
}
input#vd-size-original:checked ~ .vd-stage .vd-curtain-divider {
  left: calc(var(--image-width) * var(--split-ratio, 0.5));
}
`;

const VISUAL_CSS = `
.vd-shell {
  max-width: 960px;
  margin: 0 auto;
}
.vd-root {
  --split-ratio: 0.5;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--card);
  box-shadow: 0 1px 2px rgba(31, 35, 40, 0.05);
}
.vd-state {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.vd-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--divider);
}
.vd-title-wrap {
  min-width: 0;
  flex: 1 1 320px;
}
.vd-kicker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}
.vd-title {
  font-size: 20px;
}
.vd-summary {
  margin-top: 4px;
  color: var(--muted);
  font-size: 14px;
}
.vd-revs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 4px 10px;
  border: 1px solid var(--line-subtle);
  border-radius: 999px;
  background: var(--subtle);
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.vd-rev-base {
  color: var(--accent);
}
.vd-rev-head {
  color: var(--success);
}
.vd-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.vd-pill-accent {
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, var(--card));
  color: var(--accent);
}
.vd-pill-neutral {
  border-color: var(--line-subtle);
  background: color-mix(in srgb, var(--muted) 10%, var(--card));
  color: var(--muted);
}
.vd-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.vd-metric {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: 1px solid var(--line-subtle);
  border-radius: 7px;
  background: var(--subtle);
  color: var(--muted);
  font-size: 14px;
}
.vd-metric strong {
  color: var(--fg);
  font-weight: 600;
}
.vd-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding: 6px 8px;
  border: 1px solid var(--line-subtle);
  border-radius: 9px;
  background: var(--subtle);
}
.vd-toolbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.vd-seg {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--line-subtle);
  border-radius: 8px;
  background: var(--inset);
}
.vd-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  padding: 5px 11px;
  border-radius: 6px;
  color: var(--muted);
  font-weight: 600;
  cursor: pointer;
  user-select: none;
}
${VISUAL_STATES}
.vd-stage {
  margin-top: 10px;
}
.vd-frame-shell {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--subtle);
  overflow: hidden;
}
.vd-caption-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--line-subtle);
  background: var(--subtle);
  font-size: 14px;
  font-weight: 600;
}
.vd-cap-side {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.vd-cap-base {
  color: var(--accent);
}
.vd-cap-head {
  color: var(--success);
}
.vd-cap-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
}
.vd-cap-mid {
  min-width: 0;
  color: var(--muted);
  font-family: var(--font-mono);
  font-weight: 500;
}
${VISUAL_PANES}
.vd-curtain-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  left: var(--split, 50%);
  z-index: 3;
  width: 2px;
  background: var(--accent);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.75);
  pointer-events: none;
  transform: translateX(-1px);
}
.vd-curtain-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 30px;
  height: 30px;
  border: 2px solid var(--accent);
  border-radius: 999px;
  background: var(--card);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  transform: translate(-50%, -50%);
}
.vd-slider-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-top: 1px solid var(--line-subtle);
  background: var(--subtle);
  color: var(--muted);
  font-size: 14px;
}
.vd-slider-label {
  min-width: 0;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.vd-slider-label strong {
  color: var(--fg);
}
.vd-range {
  flex: 1 1 180px;
  min-width: 120px;
  min-height: 44px;
  margin: 0;
  accent-color: var(--accent);
  cursor: ew-resize;
}
${VISUAL_MODES}
.vd-section {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--divider);
}
.vd-drawer {
  overflow: hidden;
}
.vd-drawer > summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  list-style: none;
  user-select: none;
}
.vd-drawer > summary::-webkit-details-marker {
  display: none;
}
.vd-drawer-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.vd-caret {
  display: inline-block;
  color: var(--muted);
}
.vd-drawer[open] .vd-caret {
  transform: rotate(90deg);
}
.vd-drawer-body {
  padding: 12px 14px;
  border-top: 1px solid var(--line-subtle);
  background: var(--card);
}
@media (max-width: 640px) {
  .vd-root {
    padding: 12px;
  }
  input#vd-mode-split:checked ~ .vd-stage .vd-canvas {
    grid-template-columns: 1fr;
    aspect-ratio: var(--image-ratio);
  }
}
@media (forced-colors: active) {
  .vd-pane img,
  .vd-seg-btn,
  .vd-curtain-knob {
    forced-color-adjust: none;
  }
  .vd-range {
    accent-color: Highlight;
  }
}
`;

const VISUAL_STYLES = (COMMON_CSS + VISUAL_CSS).replace(/\n[ \t]*/gu, ' ');

function compactStyles(css: string): string {
  return css
    .replace(/\s*([{};,])\s*/gu, '$1')
    .replace(/: +/gu, ':')
    .replace(/;\}/gu, '}')
    .replace(/\n[ \t]*/gu, ' ')
    .trim();
}

function tileStyles(css: string): string {
  const used = css.replace(/(--[a-z-]+):[^;{}]+;/gu, (declaration: string, name: string) =>
    css.includes('var(' + name) ? declaration : '',
  );
  return compactStyles(used);
}

const TILE_STYLES = tileStyles(
  THEME_CSS +
    `
.vd-shell{max-width:960px;margin:auto}
.vd-root{border:1px solid var(--line);border-radius:8px;background:var(--card);padding:12px}
.vd-state{position:absolute;width:1px;height:1px;opacity:0}
.vd-title{font-size:20px;margin:4px 0}
.skip-link:not(:focus){position:absolute;clip-path:inset(100%)}
.vd-kicker,.vd-revs,.vd-drawer-left{display:inline-flex;gap:8px;align-items:center}
.vd-revs,.vd-pill-neutral,.vd-summary{color:var(--muted)}
.vd-revs{font-family:var(--font-mono)}
a,.vd-pill-accent{color:var(--link)}
.vd-toolbar,.vd-toolbar-group,.vd-caption-bar,.vd-slider-bar,.vd-header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between}
.vd-toolbar,.vd-caption-bar,.vd-slider-bar,summary{padding:6px 0}
.vd-seg,button{background:var(--inset);border:1px solid var(--line);border-radius:6px;color:inherit}
.vd-seg-btn,button,summary{display:inline-block;padding:10px;min-height:44px;cursor:pointer}
.vd-curtain-divider{position:absolute;left:var(--split,50%);top:0;bottom:0;z-index:3;background:var(--accent);width:2px;color:transparent}
.vd-range{flex:1;accent-color:var(--accent);min-height:44px}
table{width:100%;table-layout:fixed;text-align:left}
th{width:110px}
@media(forced-colors:active){.vd-seg-btn,.vd-pane img{forced-color-adjust:none}.vd-range{accent-color:Highlight}}
` +
    VISUAL_STATES +
    VISUAL_PANES +
    VISUAL_MODES,
);

const VISUAL_SCRIPT = `
(() => {
  const [form, stage, range, split, rest, onion] =
    ['form', 'stage', 'range', 'split-value', 'split-rest', 'onion-value'].map(id => document.getElementById('vd-' + id));
  if (!form || !stage || !range || !split || !rest || !onion) return;
  const style = stage.style;
  const paint = () => {
    const value = range.valueAsNumber, percent = value + '%';
    style.setProperty('--split', percent);
    style.setProperty('--split-ratio', value / 100);
    style.setProperty('--onion', value / 100);
    range.setAttribute('aria-valuetext', percent);
    split.textContent = percent;
    rest.textContent = (100 - value) + '%';
    onion.textContent = percent;
  };
  range.disabled = false;
  range.addEventListener('input', paint);
  form.addEventListener('reset', () => requestAnimationFrame(paint));
  paint();
})();
`
  .trim()
  .replace(/\n[ \t]*/gu, ' ');

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function integer(value: number, minimum: number, label: string): string {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${label}必须是${minimum === 0 ? '非负整数' : '正整数'}`);
  }
  return String(value);
}

function repositoryPath(repo: string): string | undefined {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(repo);
  if (!match || match[1] === '.' || match[1] === '..' || match[2] === '.' || match[2] === '..') return undefined;
  return `${match[1]}/${match[2]}`;
}

function reviewedImagePath(path: unknown): string | undefined {
  return typeof path === 'string' && /^assets\/(?:acceptance\/[\w-]+|settings-overview)\.png$/u.test(path) ? path : undefined;
}

function revision(value: string): { value: string; full: string | undefined } {
  const full = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(value) ? value.toLowerCase() : undefined;
  return { value, full };
}

function activeLink(label: string, href: string | undefined): string {
  const text = escapeHtml(label);
  if (href === undefined) return `<span>${text}</span>`;
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
}

function linksFor(s: Snapshot) {
  const repository = repositoryPath(s.repo);
  const local = s.local === true;
  const runId = integer(s.runId, local ? 0 : 1, '运行编号');
  const attempt = integer(s.attempt, local ? 0 : 1, '检查次数');
  const number = integer(s.number, local ? 0 : 1, 'PR 编号');
  const run = local || repository === undefined ? undefined : `https://github.com/${repository}/actions/runs/${runId}/attempts/${attempt}`;
  return {
    attempt,
    attemptText: `第 ${attempt} 次检查`,
    base: revision(s.base),
    head: revision(s.sha),
    pull: local || repository === undefined ? undefined : `https://github.com/${repository}/pull/${number}`,
    run,
    runId,
  };
}

function evidenceMarkup(s: Snapshot, links: ReturnType<typeof linksFor>): string {
  if (s.local === true) return '';
  const source = activeLink(`GitHub Actions #${s.runId}`, links.run);
  return `${source}<span class="muted">${links.attemptText}</span>`;
}

function pageHeader(s: Snapshot, kind: PageName, heading: string, intro: string): string {
  const links = linksFor(s);
  const repository = repositoryPath(s.repo);
  const baseHref =
    repository === undefined || links.base.full === undefined ? undefined : `https://github.com/${repository}/commit/${links.base.full}`;
  const headHref =
    repository === undefined || links.head.full === undefined ? undefined : `https://github.com/${repository}/commit/${links.head.full}`;
  const evidence = evidenceMarkup(s, links);
  const title = s.local === true ? '' : `<span class="chip title-line">${escapeHtml(s.title)}</span>`;
  const compareHref =
    repository === undefined || links.base.full === undefined || links.head.full === undefined
      ? undefined
      : `https://github.com/${repository}/compare/${links.base.full}...${links.head.full}`;
  const shortRange = `${links.base.value.slice(0, 7)}..${links.head.value.slice(0, 7)}`;
  const revision = `<span class="chip">${activeLink(shortRange, compareHref)}</span>`;
  const evidenceChip = evidence === '' ? '' : `<span class="chip">${evidence}</span>`;
  const localPill = s.local === true ? '<span class="pill">本地预览</span>' : '';
  const metaDetails = `<details class="meta-details">
  <summary>完整修订与来源</summary>
  <div class="table-wrap">
    <table>
      <tbody>
        <tr><th scope="row">仓库</th><td>${escapeHtml(s.repo)}</td></tr>
        ${s.local === true ? '' : `<tr><th scope="row">PR</th><td>${activeLink(`#${s.number}`, links.pull)}</td></tr>`}
        <tr><th scope="row">变更前</th><td>${activeLink(links.base.value, baseHref)}</td></tr>
        <tr><th scope="row">变更后</th><td>${activeLink(links.head.value, headHref)}</td></tr>
        <tr><th scope="row">Git 对照</th><td>${activeLink(`${links.base.value}..${links.head.value}`, compareHref)}</td></tr>
        ${evidence === '' ? '' : `<tr><th scope="row">证据出处</th><td>${evidence}</td></tr>`}
      </tbody>
    </table>
  </div>
</details>`;
  if (kind === 'Code Tour') {
    return `<header class="card hero">
  <div class="row"><span class="kicker">${escapeHtml(kind)} · ${escapeHtml(s.repo)}</span>${localPill}${s.local === true ? '' : activeLink(`打开 PR #${s.number}`, links.pull)}</div>
  <h1>${escapeHtml(heading)}</h1>
  <p class="muted">${escapeHtml(intro)}</p>
  <div class="meta">${title}${revision}${evidenceChip}</div>
  ${metaDetails}
</header>`;
  }
  const prChip = s.local === true ? '' : `<span class="chip chip--blue">${activeLink(`PR #${s.number}`, links.pull)}</span>`;
  const titleLine = s.local === true ? '' : `<p class="muted title-line">${escapeHtml(s.title)}</p>`;
  return `<header class="page-header stack">
  <div class="row">
    <span class="kicker">${escapeHtml(kind)} · ${escapeHtml(s.repo)}</span>
    <div class="chips">${localPill}${prChip}${revision}</div>
  </div>
  <h1>${escapeHtml(heading)}</h1>
  ${titleLine}
  <p>${escapeHtml(intro)}</p>
  <div class="chips">${evidenceChip}</div>
  ${metaDetails}
</header>`;
}

const SMALL_TEXT_BYTES = 7_168;
const SMALL_VISUAL_BYTES = 15_360;
const SMALL_STYLES = compactStyles(`
:root{color-scheme:light dark;--fg:#1f2328;--accent:#0969da}
@media(prefers-color-scheme:dark){:root{--fg:#f0f6fc;--accent:#58a6ff}}
@media(forced-colors:active){:root{--fg:CanvasText;--accent:Highlight}}
@media(prefers-reduced-motion:reduce){*{animation:none !important;transition:none !important}}
body{max-width:960px;margin:auto;padding:12px;color:var(--fg);font:14px/1.5 system-ui;overflow-wrap:anywhere}
h1{font-size:20px;font-weight:600}h2{font-size:16px}a{color:var(--accent)}pre,.behavior-field-value{white-space:pre-wrap}
.skip-link:not(:focus){position:absolute;clip-path:inset(100%)}
`);
const SMALL_TILE_STYLES = compactStyles(
  SMALL_STYLES +
    `
:root{--card:Canvas;--inset:Canvas;--line:GrayText}
input,button,label,summary{accent-color:var(--accent);cursor:pointer}
input[type=radio]{position:absolute;clip-path:inset(100%)}
input+label,button{display:inline-block;line-height:40px;margin:0 4px 8px 0;padding:0 12px;border:1px solid color-mix(in srgb,currentColor 25%,Canvas);border-radius:6px;background:Canvas;color:inherit;font-family:inherit}
input:checked+label{border-color:var(--accent);color:var(--accent);font-weight:600}
input:focus-visible+label{outline:2px solid var(--accent)}
.vd-canvas{max-width:max(360px,calc(2 * var(--image-width)));margin:8px auto}
.vd-curtain-divider{position:absolute;left:var(--split,50%);inset-block:0;z-index:3;background:var(--accent);width:2px;color:transparent;overflow:hidden}
.vd-slider-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.vd-range{flex:1;min-height:44px}
` +
    VISUAL_PANES +
    VISUAL_MODES,
);

const COMPACT_CONTINUATION_BYTES = 32_768;
const COMPACT_VISUAL_BYTES = 24_576;
const CONTINUATION_CSS = compactStyles(
  THEME_CSS +
    `
.page-main{max-width:1200px;margin:auto}
header,.panel{padding:12px;margin:0 0 12px;border:1px solid var(--line);border-radius:8px;background:var(--card)}
h1,h2,p{margin:4px 0}h1{font-size:20px;font-weight:600}
h2{font-size:16px}a{color:var(--link)}.muted,.source,details{color:var(--muted)}
.row{display:flex;gap:8px;flex-wrap:wrap}
summary{cursor:pointer}pre,code,.revision{font-family:var(--font-mono)}
.skip-link:not(:focus){position:absolute;clip-path:inset(100%)}
`,
);

export function page(
  s: Snapshot & { continuation?: boolean },
  kind: PageName,
  heading: string,
  intro: string,
  content: string,
  css = '',
  script = '',
): string {
  const links = linksFor(s);
  const shells: Partial<Record<PageName, string>> = { 'Code Tour': 'tour', 'Visual Diff': 'vd-shell' };
  const shell = shells[kind] ?? 'report';
  const compact = s.continuation && s.pageBytes !== undefined && s.pageBytes < COMPACT_CONTINUATION_BYTES;
  let header = '';
  const smallText = compact && s.pageBytes !== undefined && s.pageBytes < SMALL_TEXT_BYTES;
  if (smallText) {
    header = `<header><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(intro)}</p>${evidenceMarkup(s, links)}</header>`;
  } else if (compact) {
    const origin = s.local ? '本地预览' : activeLink(`PR #${s.number}`, links.pull);
    header = `<header><div class="row">${escapeHtml(kind)} · ${origin}</div><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(intro)}</p><details><summary>完整修订与来源</summary><span class="revision">${escapeHtml(links.base.value)} → ${escapeHtml(links.head.value)}</span><div class="row">${evidenceMarkup(s, links)}</div></details></header>`;
  } else if (kind !== 'Visual Diff') header = pageHeader(s, kind, heading, intro);
  const local = s.local === true ? 'true' : 'false';
  let styles = kind === 'Visual Diff' ? VISUAL_STYLES : BASE_CSS;
  if (compact) styles = CONTINUATION_CSS;
  const tile = kind === 'Visual Diff' && s.pageBytes !== undefined && s.pageBytes < COMPACT_VISUAL_BYTES;
  if (tile) styles = s.pageBytes !== undefined && s.pageBytes < SMALL_VISUAL_BYTES ? SMALL_TILE_STYLES : TILE_STYLES;
  const pageTitle = s.local === true || tile || compact ? kind : `${kind} · PR #${s.number} · ${s.title}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; font-src 'none'; frame-ancestors 'none'; img-src data:; object-src 'none'; script-src '${script === '' ? 'none' : 'unsafe-inline'}'; style-src 'unsafe-inline'">
  <meta name="dsh-run" content="${links.runId}:${links.attempt}">
  <meta name="dsh-head" content="${escapeHtml(s.sha)}">
  <meta name="dsh-base" content="${escapeHtml(s.base)}">
  <meta name="dsh-pr" content="${s.number}">
  <meta name="dsh-kind" content="${escapeHtml(kind)}">
  <meta name="dsh-repo" content="${escapeHtml(s.repo)}">
  <meta name="dsh-local" content="${local}">
  <title>${escapeHtml(pageTitle)}</title>
  <style>${smallText ? SMALL_STYLES : styles + css}</style>
</head>
<body>
  <a class="skip-link" href="#main-content">跳到主要内容</a>
  <main id="main-content" class="${shell} page-main" tabindex="-1">${header}${tile ? content.replace(/>\n\s*</gu, '><') : content}</main>
  ${script === '' ? '' : `<script>${script}</script>`}
</body>
</html>`;
}

function decodePng(base64: string, label: string): { base64: string; width: number; height: number } {
  if (
    typeof base64 !== 'string' ||
    base64.length === 0 ||
    base64.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
  ) {
    throw new Error(`${label}必须是规范 PNG base64`);
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64 || bytes.length < 45) {
    throw new Error(`${label}必须是规范 PNG base64`);
  }
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`${label}必须是 PNG 图片`);
  }
  if (bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(8) !== 13) {
    throw new Error(`${label} PNG 缺少有效文件头`);
  }
  if (bytes.readUInt32BE(bytes.length - 12) !== 0 || bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND') {
    throw new Error(`${label} PNG 结构不完整或存在尾随内容`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0) throw new Error(`${label} PNG 尺寸无效`);
  return { base64, width, height };
}

export function visualPage(s: Snapshot, images: Images): string {
  const before = decodePng(images.before, '变更前图片');
  const after = decodePng(images.after, '变更后图片');
  if (!Number.isSafeInteger(images.width) || !Number.isSafeInteger(images.height) || images.width <= 0 || images.height <= 0) {
    throw new Error('Visual Diff 声明尺寸必须是正整数');
  }
  if (before.width !== after.width || before.height !== after.height) {
    throw new Error('Visual Diff 前后图片尺寸不一致');
  }
  if (before.width !== images.width || before.height !== images.height) {
    throw new Error('Visual Diff 图片尺寸与声明不一致');
  }
  return visualDocument(s, images);
}

export function visualFrameBytes(s: Snapshot, images: Images): number {
  return Buffer.byteLength(JSON.stringify(visualDocument(s, { ...images, tile: true, before: '', after: '' })));
}

function visualDocument(s: Snapshot, images: Images): string {
  const links = linksFor(s);
  const evidence = evidenceMarkup(s, links);
  const ratio = (images.width / images.height).toFixed(4);
  const tile = 'tile' in images && images.tile === true;
  const repository = repositoryPath(s.repo);
  const beforePath = 'beforePath' in images ? reviewedImagePath(images.beforePath) : undefined;
  const afterPath = 'afterPath' in images ? reviewedImagePath(images.afterPath) : undefined;
  const headHref =
    repository === undefined || links.head.full === undefined ? undefined : `https://github.com/${repository}/commit/${links.head.full}`;
  const baseHref =
    repository === undefined || links.base.full === undefined ? undefined : `https://github.com/${repository}/commit/${links.base.full}`;
  const beforeImageUrl =
    beforePath === undefined || repository === undefined || links.head.full === undefined
      ? undefined
      : `https://github.com/${repository}/blob/${links.head.full}/${beforePath}`;
  const afterImageUrl =
    afterPath === undefined || repository === undefined || links.head.full === undefined
      ? undefined
      : `https://github.com/${repository}/blob/${links.head.full}/${afterPath}`;
  const compareHref =
    repository === undefined || links.base.full === undefined || links.head.full === undefined
      ? undefined
      : `https://github.com/${repository}/compare/${links.base.full}...${links.head.full}`;
  const canvas = `<div class="vd-canvas">
          <div class="vd-pane vd-pane-head">
            <img src="data:image/png;base64,${images.after}" width="${images.width}" height="${images.height}" alt="变更后界面" draggable="false">
          </div>
          <div class="vd-pane vd-pane-base">
            <img src="data:image/png;base64,${images.before}" width="${images.width}" height="${images.height}" alt="变更前界面" draggable="false">
          </div>
          <div class="vd-curtain-divider" aria-hidden="true"><div class="vd-curtain-knob">&lsaquo;&rsaquo;</div></div>
        </div>`;
  if (s.pageBytes !== undefined && s.pageBytes < SMALL_VISUAL_BYTES) {
    const choice = (name: string, value: string, label: string, checked = false) => {
      const id = 'vd-' + name + '-' + value;
      return `<input type="radio" id="${id}" name="${name}"${checked ? ' checked' : ''}><label for="${id}">${label}</label>`;
    };
    const compact = `<article style="--image-ratio:${ratio};--image-width:${images.width}px;--image-height:${images.height}px">
      <h1>${escapeHtml(s.local ? '界面变更对照' : s.title)}</h1>
      <form id="vd-form">
        ${choice('mode', 'curtain', '分割', true)}${choice('mode', 'split', '并排')}${choice('mode', 'onion', '叠加')}
        ${choice('size', 'fit', '自适应', true)}${choice('size', 'original', '原尺寸')} <button type="reset">复位</button>
        <section class="vd-stage" id="vd-stage" aria-label="视觉对照主图">
          <div>变更前 · 变更后 · ${images.width} × ${images.height}</div>
          ${canvas}
          <div class="vd-slider-bar">
            <label for="vd-range">分割位置</label>
            <input class="vd-range" id="vd-range" type="range" min="0" max="100" value="50" aria-valuetext="50%" disabled>
            <span id="vd-split-value">50%</span> / <span id="vd-split-rest">50%</span> · 叠加 <span id="vd-onion-value">50%</span>
          </div>
        </section>
        <noscript>可切换三种对照方式，启用 JavaScript 后可拖动滑杆。</noscript>
      </form>
      <details><summary>完整修订与来源</summary>
        ${activeLink(links.base.value, baseHref)} → ${activeLink(links.head.value, headHref)}
        ${activeLink('Git 对照', compareHref)} ${activeLink('变更前原图', beforeImageUrl)} ${activeLink('变更后原图', afterImageUrl)} ${evidence}
      </details></article>`;
    return page(s, 'Visual Diff', '界面变更对照', '', compact, '', VISUAL_SCRIPT);
  }
  const content = `<article class="vd-root" style="--image-ratio: ${ratio}; --image-width: ${images.width}px; --image-height: ${images.height}px">
  <form id="vd-form">
    <input class="vd-state" type="radio" name="vd-mode" id="vd-mode-curtain" value="curtain" checked>
    <input class="vd-state" type="radio" name="vd-mode" id="vd-mode-split" value="split">
    <input class="vd-state" type="radio" name="vd-mode" id="vd-mode-onion" value="onion">
    <input class="vd-state" type="radio" name="vd-size" id="vd-size-fit" value="fit" checked>
    <input class="vd-state" type="radio" name="vd-size" id="vd-size-original" value="original">
    <header class="vd-header">
      <div class="vd-title-wrap">
        <div class="vd-kicker">
          <span class="vd-pill vd-pill-accent">Visual Diff</span>
          ${s.local === true ? '' : `<span class="vd-pill vd-pill-neutral">PR #${s.number}</span>`}
          <span class="vd-pill vd-pill-neutral">${s.local === true ? '本地预览' : '线上产物'}</span>
        </div>
        <h1 class="vd-title">${escapeHtml(s.local === true ? '界面变更对照' : s.title)}</h1>
        <p class="vd-summary">在同一视口对照变更前后的截图与证据来源。</p>
      </div>
      <div class="vd-revs">
        <span class="vd-rev-base">${escapeHtml(links.base.value.slice(0, 7))}</span>
        <span>&rarr;</span>
        <span class="vd-rev-head">${escapeHtml(links.head.value.slice(0, 7))}</span>
      </div>
    </header>
    <div class="vd-metrics">
      <span class="vd-metric"><strong>${images.width} × ${images.height}</strong> ${tile ? '分片尺寸' : '分辨率 · 同一视口'}</span>
    </div>
    <div class="vd-toolbar" role="toolbar" aria-label="视觉对照控制">
      <div class="vd-toolbar-group">
        <div class="vd-seg" role="group" aria-label="对照方式">
          <label class="vd-seg-btn" for="vd-mode-curtain">分割</label>
          <label class="vd-seg-btn" for="vd-mode-split">并排</label>
          <label class="vd-seg-btn" for="vd-mode-onion">叠加</label>
        </div>
        <div class="vd-seg" role="group" aria-label="显示尺寸">
          <label class="vd-seg-btn" for="vd-size-fit">自适应</label>
          <label class="vd-seg-btn" for="vd-size-original">原尺寸</label>
        </div>
      </div>
      <button type="reset">复位</button>
    </div>
    <section id="vd-stage" class="vd-stage" aria-label="视觉对照主图">
      <div class="vd-frame-shell">
        <div class="vd-caption-bar">
          <span class="vd-cap-side vd-cap-base"><span class="vd-cap-dot"></span>变更前</span>
          <span class="vd-cap-mid">${tile ? '分片对照' : '原图对照'}</span>
          <span class="vd-cap-side vd-cap-head">变更后<span class="vd-cap-dot"></span></span>
        </div>
        ${canvas}
        <div class="vd-slider-bar">
          <label class="vd-slider-label" for="vd-range">分割位置</label>
          <input class="vd-range" id="vd-range" type="range" min="0" max="100" step="1" value="50" aria-valuetext="50%" disabled>
          <span class="vd-slider-label">变更前 <strong id="vd-split-value">50%</strong> · 变更后 <strong id="vd-split-rest">50%</strong> · 叠加 <strong id="vd-onion-value">50%</strong></span>
        </div>
      </div>
    </section>
    <noscript><p class="muted">可切换分割、并排和叠加模式。启用 JavaScript 后可拖动滑杆。</p></noscript>
    <section class="vd-section" aria-label="证据详情">
      <details class="vd-drawer">
        <summary><span class="vd-drawer-left"><span class="vd-caret">&#9654;</span>完整修订与来源</span></summary>
        <div class="vd-drawer-body">
          <div class="table-wrap">
            <table>
              <tbody>
                <tr><th scope="row">仓库</th><td>${escapeHtml(s.repo)}</td></tr>
                ${s.local === true ? '' : `<tr><th scope="row">PR</th><td>${activeLink(`#${s.number}`, links.pull)}</td></tr>`}
                <tr><th scope="row">变更前</th><td>${activeLink(links.base.value, baseHref)}</td></tr>
                <tr><th scope="row">变更后</th><td>${activeLink(links.head.value, headHref)}</td></tr>
                <tr><th scope="row">Git 对照</th><td>${activeLink(`${links.base.value}..${links.head.value}`, compareHref)}</td></tr>
                ${
                  beforeImageUrl === undefined
                    ? ''
                    : `<tr><th scope="row">变更前原图</th><td>${activeLink(beforePath ?? '变更前原图', beforeImageUrl)}</td></tr>`
                }
                ${
                  afterImageUrl === undefined
                    ? ''
                    : `<tr><th scope="row">变更后原图</th><td>${activeLink(afterPath ?? '变更后原图', afterImageUrl)}</td></tr>`
                }
                ${evidence === '' ? '' : `<tr><th scope="row">证据出处</th><td>${evidence}</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </section>
  </form>
</article>`;
  return page(s, 'Visual Diff', '界面变更对照', '在同一视口对照变更前后的截图与证据来源。', content, '', VISUAL_SCRIPT);
}
