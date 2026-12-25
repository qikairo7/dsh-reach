export const CSP_CONTENT =
  "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; font-src 'none'; frame-ancestors 'none'; img-src data:; object-src 'none'; script-src 'none'; style-src 'unsafe-inline'";

const BASE_CSS = `
:root {
  color-scheme: light dark;
  --fg: #1f2328;
  --muted: #59636e;
  --bg: #ffffff;
  --page: #f6f8fa;
  --subtle: #f6f8fa;
  --inset: #eef2f6;
  --line: #d1d9e0;
  --accent: #0969da;
  --accent-soft: #ddf4ff;
  --success: #1a7f37;
  --success-soft: #dafbe1;
  --danger: #d1242f;
  --danger-soft: #ffebe9;
  --warning: #9a6700;
  --warning-soft: #fff8c5;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --fg: #f0f6fc;
    --muted: #9198a1;
    --bg: #0d1117;
    --page: #010409;
    --subtle: #151b23;
    --inset: #1b222c;
    --line: #3d444d;
    --accent: #58a6ff;
    --accent-soft: #121d2f;
    --success: #3fb950;
    --success-soft: #12261e;
    --danger: #f85149;
    --danger-soft: #2d1517;
    --warning: #d29922;
    --warning-soft: #2b2412;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 14px;
  background: var(--page);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
main { max-width: 1120px; margin: 0 auto; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: 20px; font-weight: 650; line-height: 1.3; letter-spacing: -0.01em; }
h2 { font-size: 16px; font-weight: 650; line-height: 1.35; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, .mono {
  font-family: var(--font-mono);
  font-size: 12px;
}
code {
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--inset);
}
.stack { display: flex; flex-direction: column; gap: 12px; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.between { justify-content: space-between; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.kicker { color: var(--muted); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.card {
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 14px 16px;
}
.card-ok { border-color: var(--success); background: var(--success-soft); }
.card-warn { border-color: var(--warning); background: var(--warning-soft); }
.card-danger { border-color: var(--danger); background: var(--danger-soft); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
.metric { display: flex; flex-direction: column; gap: 4px; }
.metric-value { font-size: 20px; font-weight: 650; }
.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--subtle);
  color: var(--fg);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.6;
  white-space: nowrap;
}
.pill-ok { background: var(--success-soft); color: var(--success); border-color: transparent; }
.pill-danger { background: var(--danger-soft); color: var(--danger); border-color: transparent; }
.pill-warn { background: var(--warning-soft); color: var(--warning); border-color: transparent; }
.pill-accent { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.pill.green { background: var(--success-soft); color: var(--success); border-color: transparent; }
.pill.red { background: var(--danger-soft); color: var(--danger); border-color: transparent; }
.pill.amber { background: var(--warning-soft); color: var(--warning); border-color: transparent; }
.up { color: var(--success); font-weight: 600; }
.down { color: var(--danger); font-weight: 600; }
.ok { color: var(--success); font-weight: 600; }
ul.clean { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; }
details.stop { border: 1px solid var(--line); border-radius: 8px; background: var(--bg); overflow: hidden; }
details.stop > summary.stop-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; font-weight: 500; }
.pad { padding: 4px 12px 12px; border-top: 1px solid var(--line); }
.wrap { flex-wrap: wrap; }
code.hot-file { border: 1px solid var(--danger); background: var(--danger-soft); color: var(--danger); font-weight: 600; }
.diagram { overflow-x: auto; }
details.card { padding: 0; }
details.card > summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  cursor: pointer;
  list-style: none;
}
details.card > summary::-webkit-details-marker { display: none; }
details.card > summary::before { content: "›"; color: var(--muted); font-weight: 700; transition: transform .12s ease; }
details.card[open] > summary::before { transform: rotate(90deg); }
details.card[open] > summary { border-bottom: 1px solid var(--line); }
details > summary { cursor: pointer; font-weight: 600; }
.details-body { padding: 10px 14px 14px; }
.patch {
  margin: 10px 0 0;
  padding: 0;
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
}
.patch div { padding: 0 10px; white-space: pre; min-height: 18px; }
.patch .add { background: var(--success-soft); color: var(--fg); }
.patch .del { background: var(--danger-soft); color: var(--fg); }
.patch .hunk { background: var(--accent-soft); color: var(--muted); }
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { padding: 7px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
tr:last-child td { border-bottom: 0; }
th { background: var(--subtle); color: var(--muted); font-weight: 600; white-space: nowrap; }
.shot-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; }
.shot-box { display: flex; flex-direction: column; gap: 8px; }
.shot-compare { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.shot-compare img { width: 100%; border: 1px solid var(--line); border-radius: 8px; background: var(--subtle); }
svg text { fill: var(--fg); font-family: var(--font-sans); font-size: 11px; }
@media (max-width: 640px) {
  body { padding: 10px; }
  .shot-compare { grid-template-columns: 1fr; }
}
`;

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function safeHref(raw: string): string {
  if (/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:[/?#][^\s"'<>]*)?$/u.test(raw)) return raw;
  if (/^https:\/\/[A-Za-z0-9.-]+(?:\/[^\s"'<>]*)?$/u.test(raw)) return raw;
  return 'https://github.com';
}

export function externalLink(href: string, label: string): string {
  return `<a href="${escapeHtml(safeHref(href))}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
}

export function pageDocument(
  kind: string,
  title: string,
  headSha: string,
  baseSha: string,
  repo: string,
  prNumber: number,
  body: string,
): string {
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP_CONTENT}">`,
    `<meta name="dsh-head" content="${escapeHtml(headSha)}">`,
    `<meta name="dsh-base" content="${escapeHtml(baseSha)}">`,
    `<meta name="dsh-pr" content="${String(prNumber)}">`,
    `<meta name="dsh-kind" content="${escapeHtml(kind)}">`,
    `<meta name="dsh-repo" content="${escapeHtml(repo)}">`,
    `<title>${escapeHtml(kind)} · ${escapeHtml(title)}</title>`,
    `<style>${BASE_CSS}</style>`,
    '</head>',
    '<body>',
    `<main class="stack">${body}</main>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

export function cardHeader(kind: string, heading: string, subtitle: string, metaPills: string): string {
  return `<header class="card stack"><div class="row between"><span class="kicker">${escapeHtml(kind)}</span><div class="row">${metaPills}</div></div><h1>${escapeHtml(heading)}</h1><p class="muted">${escapeHtml(subtitle)}</p></header>`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function deltaText(delta: number, digits = 2, suffix = ''): string {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.000001) return `<span class="muted">±0${suffix}</span>`;
  const cls = delta > 0 ? 'up' : 'down';
  const sign = delta > 0 ? '+' : '';
  return `<span class="${cls}">${sign}${delta.toFixed(digits)}${suffix}</span>`;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
