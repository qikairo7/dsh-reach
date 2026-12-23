import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { PNG } from 'pngjs';
import { embeddedTagBlocks } from '../contracts/helpers/artifact-markup.mjs';
import { escapeHtml, page, visualPage } from '../../scripts/pr-artifacts/native-shell.ts';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

function snapshot(overrides = {}) {
  return {
    repo: 'octo/dsh-reach',
    number: 24,
    sha: SHA,
    base: BASE,
    runId: 9001,
    attempt: 2,
    files: [],
    total: 0,
    title: '让设置页更清楚',
    body: '',
    target: 'main',
    checks: '[]',
    conclusion: 'success',
    local: true,
    ...overrides,
  };
}

function pngBase64(width, height, red, green, blue) {
  const image = new PNG({ width, height });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = red;
    image.data[index + 1] = green;
    image.data[index + 2] = blue;
    image.data[index + 3] = 255;
  }
  return PNG.sync.write(image, { deflateLevel: 1 }).toString('base64');
}

function images() {
  return {
    before: pngBase64(4, 3, 20, 40, 60),
    after: pngBase64(4, 3, 200, 120, 80),
    width: 4,
    height: 3,
  };
}

function attributeValues(html, name) {
  return [...html.matchAll(new RegExp(`\\b${name}="([^"]*)"`, 'gu'))].map((match) => match[1]);
}

test('escapeHtml 转义全部 HTML 敏感字符并保留空串', () => {
  assert.equal(escapeHtml('<>&"\''), '&lt;&gt;&amp;&quot;&#39;');
  assert.equal(escapeHtml(''), '');
  assert.equal(escapeHtml('DSH-Reach #24'), 'DSH-Reach #24');
});

test('Code Tour 使用官方 hero 版式并完整显示标题、修订和证据', () => {
  const html = page(snapshot({ local: false }), 'Code Tour', '代码导览', '沿功能链路查看改动。', '<p class="stack">已转义内容</p>');

  assert.match(html, /^<!doctype html>\n<html lang="zh-CN">/u);
  assert.match(html, /<main[^>]*class="tour page-main"/u);
  assert.match(html, /<header class="card hero">/u);
  assert.match(html, /class="kicker">Code Tour · octo\/dsh-reach</u);
  assert.match(html, /<h1>代码导览<\/h1>/u);
  assert.match(html, /class="chip title-line">让设置页更清楚<\/span>/u);
  assert.match(html, /class="stack">已转义内容<\/p>/u);
  assert.ok(
    attributeValues(html, 'href').includes(
      'https://github.com/octo/dsh-reach/compare/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb...aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ),
  );
  assert.match(html, />bbbbbbb\.\.aaaaaaa<\/a>/u);
  assert.match(html, /<details class="meta-details">/u);
  assert.ok(html.includes(`>${BASE}</a>`));
  assert.ok(html.includes(`>${SHA}</a>`));
  assert.match(html, /GitHub Actions #9001/u);
  assert.match(html, /第 2 次检查/u);
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/u);
});

test('PR Collision Detector 使用官方 report 版式并保留一个业务标题', () => {
  const html = page(
    snapshot({ local: false }),
    'PR Collision Detector',
    '并行改动',
    '查看相关 PR。',
    '<section class="panel">内容</section>',
  );

  assert.match(html, /<main[^>]*class="report page-main"/u);
  assert.match(html, /<header class="page-header stack">/u);
  assert.match(html, /class="kicker">PR Collision Detector · octo\/dsh-reach</u);
  assert.match(html, /<h1>并行改动<\/h1>/u);
  assert.match(html, /class="muted title-line">让设置页更清楚<\/p>/u);
  assert.equal(html.match(/<h1\b/gu)?.length, 1);
});

test('page 把长标题、长介绍、长路径、长仓库名和恶意文本完整转义', () => {
  const longTitle = '标题'.repeat(300);
  const longHeading = `<img src=x onerror=alert(1)>${'docs/very-long-path/'.repeat(60)}README.md`;
  const longIntro = '正文'.repeat(300);
  const longRepo = `bad/${'a'.repeat(1200)}`;
  const html = page(
    snapshot({ local: false, title: longTitle, repo: longRepo }),
    'PR Collision Detector',
    longHeading,
    longIntro,
    '<p>完整内容</p>',
  );
  const escapedHeading = escapeHtml(longHeading);

  assert.ok(html.includes(escapeHtml(longTitle)));
  assert.ok(html.includes(escapedHeading));
  assert.ok(html.includes(escapeHtml(longIntro)));
  assert.ok(html.includes(escapeHtml(longRepo)));
  assert.ok(html.includes('<p>完整内容</p>'));
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/u);
  assert.doesNotMatch(html, /text-overflow|line-clamp|\stitle="/iu);
});

test('page 只生成本地片段和 github.com 用户主动链接', () => {
  const html = page(snapshot({ local: false }), 'PR Collision Detector', '并行改动', '查看相关 PR。', '<p>内容</p>');
  const hrefs = attributeValues(html, 'href');
  const repository = 'https://github.com/octo/dsh-reach';
  const pull = `${repository}/pull/24`;
  const compare = `${repository}/compare/${BASE}...${SHA}`;
  const actions = `${repository}/actions/runs/9001/attempts/2`;

  assert.deepEqual(hrefs, [
    '#main-content',
    pull,
    compare,
    actions,
    pull,
    `${repository}/commit/${BASE}`,
    `${repository}/commit/${SHA}`,
    compare,
    actions,
  ]);
  assert.equal(attributeValues(html, 'src').length, 0);
});

test('page 不生成内联事件、外部脚本或外部样式', () => {
  const html = page(snapshot(), 'Review Summary', '审查摘要', '先看结论。', '<details><summary>展开</summary><p>内容</p></details>');

  assert.doesNotMatch(html, /\s(?:onclick|onerror|onload|oninput|onchange|onsubmit|onmouseover)\s*=/iu);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=/iu);
  assert.match(html, /script-src 'none'/u);
  assert.match(html, /<style>/u);
});

test('page 使用内联脚本策略且不生成脚本哈希', () => {
  const html = page(snapshot(), 'Review Summary', '审查摘要', '先看结论。', '<p>内容</p>', '', 'window.__fixed = true;');

  assert.match(html, /script-src 'unsafe-inline'/u);
  assert.doesNotMatch(html, /script-src 'sha256-/u);
  assert.match(html, /<script>window\.__fixed = true;<\/script>/u);
});

test('page 输出标准元数据并把 dsh-local 写成 false', () => {
  const html = page(snapshot({ local: false }), 'Behavior Diff', '行为对照', '比较行为。', '<p>内容</p>');

  assert.match(html, /<meta name="color-scheme" content="light dark">/u);
  assert.match(html, /<meta name="dsh-run" content="9001:2">/u);
  assert.ok(html.includes(`<meta name="dsh-head" content="${SHA}">`));
  assert.ok(html.includes(`<meta name="dsh-base" content="${BASE}">`));
  assert.match(html, /<meta name="dsh-pr" content="24">/u);
  assert.match(html, /<meta name="dsh-kind" content="Behavior Diff">/u);
  assert.match(html, /<meta name="dsh-repo" content="octo\/dsh-reach">/u);
  assert.match(html, /<meta name="dsh-local" content="false">/u);
});

test('page 拒绝非数字运行、次数和 PR 编号', () => {
  assert.throws(() => page(snapshot({ local: false, runId: 1.5 }), 'Visual Diff', '标题', '介绍', ''), /运行|dsh-run/u);
  assert.throws(() => page(snapshot({ local: false, attempt: -1 }), 'Visual Diff', '标题', '介绍', ''), /次数|dsh-run/u);
  assert.throws(() => page(snapshot({ local: false, number: 0 }), 'Visual Diff', '标题', '介绍', ''), /PR|dsh-pr/u);
});

test('本地预览接受零身份并只展示真实 Git 对照', () => {
  const input = images();
  const local = snapshot({ number: 0, runId: 0, attempt: 0 });
  const html = visualPage(local, input);
  const hrefs = attributeValues(html, 'href');

  assert.match(html, /<meta name="dsh-pr" content="0">/u);
  assert.match(html, /<meta name="dsh-run" content="0:0">/u);
  assert.match(html, /<meta name="dsh-local" content="true">/u);
  assert.match(html, /本地预览/u);
  assert.equal(html.split('<body>')[1].split('本地预览').length - 1, 1);
  assert.doesNotMatch(html, /本地变更预览|本地 Git 无线上检查记录/u);
  assert.doesNotMatch(html, /PR #0|Actions #0|>#0</u);
  assert.doesNotMatch(html, /\/pull\/0|\/runs\/0/u);
  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/compare/${BASE}...${SHA}`));
  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/commit/${BASE}`));
  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/commit/${SHA}`));
  assert.ok(visualPage(local, input));

  assert.throws(
    () => page(snapshot({ local: false, number: 0, runId: 0, attempt: 0 }), 'Visual Diff', '标题', '介绍', ''),
    /PR|运行|次数/u,
  );
  assert.throws(() => page(snapshot({ local: false, number: 24, runId: 0 }), 'Visual Diff', '标题', '介绍', ''), /运行/u);
  assert.throws(() => page(snapshot({ local: false, number: 24, runId: 1, attempt: 0 }), 'Visual Diff', '标题', '介绍', ''), /次数/u);
});

test('本地 Code Tour 和 Visual Diff 不重复本地标题与证据', () => {
  const tour = page(snapshot(), 'Code Tour', '代码导览', '沿功能链路查看改动。', '<p>内容</p>');
  const visual = visualPage(snapshot(), images());

  for (const html of [tour, visual]) {
    const body = html.split('<body>')[1] ?? '';
    assert.equal(body.split('本地预览').length - 1, 1);
    assert.doesNotMatch(body, /本地变更预览|本地 Git 无线上检查记录/u);
    assert.doesNotMatch(body, /本地 Git/u);
  }
});

test('visualPage 使用官方 vd 结构、完整修订、单标题和两张图各嵌入一次', () => {
  const input = images();
  const html = visualPage(snapshot({ local: false }), input);
  assert.match(html, /<div class="table-wrap">\s*<table>/u);

  assert.equal(html.split(input.before).length - 1, 1);
  assert.equal(html.split(input.after).length - 1, 1);
  assert.equal(html.match(/<img\b/gu)?.length, 2);
  assert.equal(html.match(/<h1\b/gu)?.length, 1);
  assert.match(html, /<main[^>]*class="vd-shell page-main"/u);
  assert.match(html, /<article class="vd-root" style="--image-ratio:/u);
  assert.match(html, /<header class="vd-header">/u);
  assert.match(html, /<div class="vd-kicker">/u);
  assert.match(html, /<div class="vd-revs">/u);
  assert.ok(html.includes('<span class="vd-rev-base">bbbbbbb</span>'));
  assert.ok(html.includes('<span class="vd-rev-head">aaaaaaa</span>'));
  assert.match(html, /<div class="vd-metrics">/u);
  assert.match(html, /<div class="vd-toolbar"[^>]*role="toolbar"/u);
  assert.match(html, /<section id="vd-stage" class="vd-stage"/u);
  assert.match(html, /<details class="vd-drawer">/u);
  assert.match(html, /<strong>4 × 3<\/strong> 分辨率 · 同一视口/u);
  assert.match(html, /同一视口/u);
  assert.doesNotMatch(html, /PNG 字节/u);
  assert.ok(html.includes(`>${BASE}</a>`));
  assert.ok(html.includes(`>${SHA}</a>`));
  assert.match(html, /GitHub Actions #9001/u);
});

test('visualPage 的分割、并排和叠加没有 JavaScript 也能切换', () => {
  const html = visualPage(snapshot(), images());

  assert.match(html, /<input[^>]*type="radio"[^>]*name="vd-mode"[^>]*id="vd-mode-curtain"[^>]*checked/u);
  assert.match(html, /<input[^>]*type="radio"[^>]*name="vd-mode"[^>]*id="vd-mode-split"/u);
  assert.match(html, /<input[^>]*type="radio"[^>]*name="vd-mode"[^>]*id="vd-mode-onion"/u);
  assert.match(html, /<label[^>]*for="vd-mode-curtain"[^>]*>分割<\/label>/u);
  assert.match(html, /<label[^>]*for="vd-mode-split"[^>]*>并排<\/label>/u);
  assert.match(html, /<label[^>]*for="vd-mode-onion"[^>]*>叠加<\/label>/u);
  assert.match(html, /<input[^>]*type="radio"[^>]*name="vd-size"[^>]*id="vd-size-fit"[^>]*checked/u);
  assert.match(html, /<input[^>]*type="radio"[^>]*name="vd-size"[^>]*id="vd-size-original"/u);
  assert.match(html, /<label[^>]*for="vd-size-fit"[^>]*>自适应<\/label>/u);
  assert.match(html, /<label[^>]*for="vd-size-original"[^>]*>原尺寸<\/label>/u);
  assert.match(html, /input#vd-mode-split:checked\s*~\s*\.vd-stage\s+\.vd-canvas/u);
  assert.match(html, /input#vd-mode-onion:checked\s*~\s*\.vd-stage\s+\.vd-pane-head/u);
  assert.match(html, /input#vd-size-original:checked\s*~\s*\.vd-stage\s+\.vd-canvas/u);
  assert.match(html, /clip-path:\s*inset\(0 calc\(100% - var\(--split,\s*50%\)\) 0 0\)/u);
  assert.doesNotMatch(html, /<img[^>]*\bhidden\b/u);
  assert.match(html, /<input[^>]*id="vd-range"[^>]*disabled/u);
  assert.match(html, /range\.disabled\s*=\s*false/u);
});

test('visualPage 的脚本不写入 HTML、不联网、不执行不可信内容', () => {
  const html = visualPage(snapshot({ local: false, title: '<script>alert(1)</script>' }), images());

  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/u);
  assert.doesNotMatch(html, /fetch\s*\(|XMLHttpRequest|WebSocket|EventSource/u);
  assert.doesNotMatch(html, /\s(?:onclick|onerror|onload|oninput|onchange|onsubmit|onmouseover)\s*=/iu);
  assert.doesNotMatch(html, /<(?:iframe|object|embed)\b|<script[^>]+src=|<link\b/iu);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/u);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  for (const source of attributeValues(html, 'src')) {
    assert.match(source, /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u);
  }
});

test('visualPage 提供浅深色、强制色彩、减少动效、可见焦点、触控目标和完整换行', () => {
  const html = visualPage(snapshot(), images());

  assert.match(html, /--fg:\s*#1f2328/u);
  assert.match(html, /--page:\s*#f6f8fa/u);
  assert.match(html, /--accent:\s*#0969da/u);
  assert.match(html, /@media \(prefers-color-scheme:\s*dark\)/u);
  assert.match(html, /@media \(forced-colors:\s*active\)/u);
  assert.match(html, /@media \(prefers-reduced-motion:\s*reduce\)/u);
  assert.match(html, /input#vd-mode-split:focus-visible\s*~\s*\.vd-toolbar label\[for="vd-mode-split"\]/u);
  assert.match(html, /\.vd-seg-btn\s*\{[^}]*min-height:\s*44px/u);
  assert.match(html, /\.vd-seg-btn\s*\{[^}]*min-width:\s*44px/u);
  assert.match(html, /\.vd-range\s*\{[^}]*min-height:\s*44px/u);
  assert.match(html, /--font-sans:\s*-apple-system/u);
  assert.match(html, /overflow-wrap:\s*anywhere/u);
  assert.match(html, /white-space:\s*pre-wrap/u);
  assert.match(html, /\.vd-revs\s*\{[^}]*overflow-wrap:\s*anywhere/u);
  assert.match(html, /\.meta-details > summary\s*\{[^}]*padding:\s*10px 14px/u);
  assert.doesNotMatch(html, /text-overflow|line-clamp|\stitle="/iu);
});

test('小容量图像与文本续卷保留系统色和减少动效规则', () => {
  const compact = snapshot({ pageBytes: 7168, continuation: true });
  const pages = [
    visualPage(snapshot({ pageBytes: 15360 }), images()),
    ...['Behavior Diff', 'Code Tour', 'PR Collision Detector'].map((kind) => page(compact, kind, '标题', '依据', '<p>末行</p>')),
  ];
  for (const html of pages) {
    assert.match(html, /@media\s*\(forced-colors:\s*active\)\s*\{\s*:root\s*\{[^}]*--fg:\s*CanvasText[^}]*--accent:\s*Highlight/u);
    assert.match(html, /@media\s*\(prefers-reduced-motion:\s*reduce\)[^}]+animation:\s*none !important[^}]+transition:\s*none !important/u);
  }
});

function readVisualScript(html) {
  const scripts = embeddedTagBlocks(html, 'script');
  assert.equal(scripts.length, 1);
  const [{ content: script, attributes }] = scripts;
  assert.equal(attributes.trim(), '');
  assert.ok(script);
  return script;
}

test('视觉对照从混合大小写标签读取唯一的交互脚本', () => {
  const html = visualPage(snapshot({ pageBytes: 15360 }), images());
  const mixed = 'İ<scripture>无关</scripture>' + html.replace('<script>', '<ScRiPt >').replace('</script>', '</sCrIpT >');
  assert.ok(mixed.includes('<ScRiPt >') && mixed.includes('</sCrIpT >'));
  assert.equal(readVisualScript(mixed), readVisualScript(html));
});

test('视觉对照缺少任一联动控件时仍可使用静态页面', () => {
  const html = visualPage(snapshot({ pageBytes: 15360 }), images());
  const script = readVisualScript(html);
  for (const missing of [undefined, 'form', 'stage', 'range', 'split-value', 'split-rest', 'onion-value']) {
    const range = { disabled: true, valueAsNumber: 32, addEventListener() {}, setAttribute() {} };
    const fields = {
      form: { addEventListener() {} },
      stage: { style: { setProperty() {} } },
      range,
      'split-value': {},
      'split-rest': {},
      'onion-value': {},
    };
    const document = { getElementById: (id) => (id === 'vd-' + missing ? null : fields[id.slice(3)]) };
    runInNewContext(script, { document });
    assert.equal(range.disabled, missing !== undefined);
    if (missing === undefined) assert.equal(fields['split-rest'].textContent, '68%');
    else assert.ok(html.includes('id="vd-' + missing + '"'));
  }
});

test('visualPage 仅在分割时裁剪旧图，并排时旧图在左，叠加时新图在上', () => {
  for (const pageBytes of [undefined, 15360]) {
    const html = visualPage(snapshot({ pageBytes }), images());
    const style = /<style>([\s\S]*?)<\/style>/u.exec(html)?.[1] ?? '';
    assert.match(style, /input#vd-mode-curtain:checked\s*~\s*\.vd-stage\s+\.vd-pane-base\s*\{[^}]*clip-path:\s*inset/u);
    assert.doesNotMatch(style, /\}\s*\.vd-pane-base\s*\{[^}]*clip-path:/u);
    assert.match(style, /input#vd-mode-split:checked\s*~\s*\.vd-stage\s+\.vd-pane-base\s*\{[^}]*order:\s*-1/u);
    const base = /\}\s*\.vd-pane-base\s*\{[^}]*z-index:\s*(\d+)/u.exec(style);
    const top = /input#vd-mode-onion:checked\s*~\s*\.vd-stage\s+\.vd-pane-head\s*\{([^}]*)\}/u.exec(style)?.[1] ?? '';
    assert.ok(base && Number(/z-index:\s*(\d+)/u.exec(top)?.[1]) > Number(base[1]));
    assert.match(top, /opacity:\s*var\(--onion/u);
    if (pageBytes) assert.ok(Buffer.byteLength(JSON.stringify(html)) < pageBytes);
  }
});

test('visualPage 提供原尺寸查看并保留自适应回切', () => {
  const html = visualPage(snapshot(), images());
  const style = /<style>([\s\S]*?)<\/style>/u.exec(html)?.[1] ?? '';
  const splitIndex = style.indexOf('input#vd-mode-split:checked ~ .vd-stage .vd-canvas');
  const onionIndex = style.indexOf('input#vd-mode-onion:checked ~ .vd-stage .vd-pane-head');
  const originalIndex = style.indexOf('input#vd-size-original:checked ~ .vd-stage .vd-canvas');

  assert.match(html, /--image-width:\s*4px/u);
  assert.match(html, /--image-height:\s*3px/u);
  assert.ok(originalIndex > splitIndex && originalIndex > onionIndex);
  assert.match(
    html,
    /input#vd-size-original:checked\s*~\s*\.vd-stage\s+\.vd-canvas\s*\{[^}]*width:\s*100%[^}]*height:\s*var\(--image-height\)[^}]*overflow:\s*auto/u,
  );
  assert.match(
    html,
    /input#vd-size-original:checked\s*~\s*\.vd-stage\s+\.vd-pane\s*\{[^}]*inset:\s*0 auto auto 0[^}]*width:\s*var\(--image-width\)/u,
  );
  assert.match(
    html,
    /input#vd-size-original:checked\s*~\s*\.vd-stage\s+\.vd-pane img\s*\{[^}]*width:\s*var\(--image-width\)[^}]*max-width:\s*none/u,
  );
  assert.match(
    html,
    /input#vd-size-original:checked\s*~\s*\.vd-stage\s+\.vd-curtain-divider\s*\{[^}]*left:\s*calc\(var\(--image-width\) \* var\(--split-ratio,\s*0\.5\)\)/u,
  );
  assert.match(html, /setProperty\('--split-ratio'/u);
  assert.match(html, /input#vd-size-fit:checked\s*~\s*\.vd-toolbar label\[for="vd-size-fit"\]/u);
});

test('visualPage 补两个已审核原图链接且分片不冒充整视口', () => {
  const input = {
    ...images(),
    beforePath: 'assets/acceptance/before.png',
    afterPath: 'assets/settings-overview.png',
    tile: true,
  };
  const html = visualPage(snapshot({ local: false }), input);
  const hrefs = attributeValues(html, 'href');

  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/blob/${SHA}/assets/acceptance/before.png`));
  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/blob/${SHA}/assets/settings-overview.png`));
  assert.match(html, /assets\/acceptance\/before\.png/u);
  assert.match(html, /assets\/settings-overview\.png/u);
  assert.match(html, /<strong>4 × 3<\/strong> 分片尺寸/u);
  assert.match(html, /分片对照/u);
  assert.doesNotMatch(html, /分辨率 · 同一视口|原图对照/u);
  assert.equal(html.split('4 × 3').length - 1, 1);
});

test('visualPage 的变更前原图不会误链 base 或旧提交', () => {
  const input = {
    ...images(),
    beforePath: 'assets/acceptance/before.png',
    afterPath: 'assets/acceptance/after.png',
  };
  const html = visualPage(snapshot({ local: false, base: 'c'.repeat(40) }), input);
  const hrefs = attributeValues(html, 'href');

  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/blob/${SHA}/assets/acceptance/before.png`));
  assert.ok(hrefs.includes(`https://github.com/octo/dsh-reach/blob/${SHA}/assets/acceptance/after.png`));
  assert.equal(hrefs.filter((href) => href.includes('/blob/')).length, 2);
  assert.ok(hrefs.every((href) => !href.includes(`/blob/${'c'.repeat(40)}/`)));

  const missingBefore = visualPage(snapshot({ local: false, base: 'c'.repeat(40) }), {
    ...images(),
    afterPath: 'assets/acceptance/after.png',
  });
  const missingHrefs = attributeValues(missingBefore, 'href').filter((href) => href.includes('/blob/'));
  assert.equal(missingHrefs.length, 1);
  assert.ok(missingHrefs[0].includes(`/blob/${SHA}/assets/acceptance/after.png`));
  assert.ok(missingHrefs.every((href) => !href.endsWith('/before.png')));
});

test('visualPage 拒绝未审核原图路径且不生成 blob 链接', () => {
  const input = {
    ...images(),
    beforePath: '../secret.png',
    afterPath: 'assets/acceptance/../../secret.png',
  };
  const html = visualPage(snapshot({ local: false }), input);

  assert.doesNotMatch(html, /\/blob\//u);
  assert.doesNotMatch(html, /\.\.\/secret\.png|acceptance\/\.\.\//u);
});

test('visualPage 的内联 CSS 不在行首使用井号 ID 选择器', () => {
  const html = visualPage(snapshot(), images());
  const style = /<style>([\s\S]*?)<\/style>/u.exec(html)?.[1] ?? '';

  assert.doesNotMatch(style, /^\s*#/mu);
  assert.match(style, /input#vd-mode-split:checked\s*~\s*\.vd-stage\s+\.vd-canvas/u);
  assert.match(style, /input#vd-mode-onion:checked\s*~\s*\.vd-stage\s+\.vd-pane-head/u);
});

test('visualPage 拒绝非 PNG、带前缀、非规范 base64 和尾随内容', () => {
  const input = images();
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const trailing = Buffer.concat([Buffer.from(input.before, 'base64'), Buffer.from('x')]).toString('base64');
  const corrupt = Buffer.from(input.before, 'base64');
  corrupt[0] ^= 0xff;
  const truncated = Buffer.from(input.before, 'base64').subarray(0, -8).toString('base64');

  assert.throws(() => visualPage(snapshot(), { ...input, before: svg }), /PNG/u);
  assert.throws(() => visualPage(snapshot(), { ...input, before: jpeg }), /PNG/u);
  assert.throws(() => visualPage(snapshot(), { ...input, before: `data:image/png;base64,${input.before}` }), /PNG|前缀/u);
  assert.throws(() => visualPage(snapshot(), { ...input, before: '!!!!' }), /PNG|base64/u);
  assert.throws(() => visualPage(snapshot(), { ...input, before: trailing }), /PNG|尾随/u);
  assert.throws(() => visualPage(snapshot(), { ...input, before: corrupt.toString('base64') }), /PNG/u);
  assert.throws(() => visualPage(snapshot(), { ...input, before: truncated }), /PNG|结构/u);
});

test('visualPage 拒绝两张图尺寸不一致或与声明不一致', () => {
  const input = images();
  const different = { ...input, after: pngBase64(5, 3, 200, 120, 80) };
  const declared = { ...input, width: 1710, height: 969 };

  assert.throws(() => visualPage(snapshot(), different), /尺寸|一致/u);
  assert.throws(() => visualPage(snapshot(), declared), /尺寸|一致/u);
  assert.throws(() => visualPage(snapshot(), { ...input, width: 0 }), /尺寸|一致/u);
});

test('visualPage 接受上游无损分区切出的剩余小尺寸', () => {
  const input = {
    before: pngBase64(1, 1, 0, 0, 0),
    after: pngBase64(1, 1, 255, 255, 255),
    width: 1,
    height: 1,
  };
  const html = visualPage(snapshot(), input);

  assert.equal(html.split(input.before).length - 1, 1);
  assert.equal(html.split(input.after).length - 1, 1);
  assert.match(html, /<strong>1 × 1<\/strong> 分辨率 · 同一视口/u);
});

test('visualPage 转义不可信标题、仓库和修订，并保持 GitHub 链接安全', () => {
  const html = visualPage(
    snapshot({
      title: '</title><script>alert(1)</script>',
      repo: 'octo/dsh-reach',
      sha: 'abc',
      base: 'def',
    }),
    images(),
  );

  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/u);
  assert.match(html, /<span class="vd-rev-base">def<\/span>/u);
  assert.match(html, /<span class="vd-rev-head">abc<\/span>/u);
  assert.doesNotMatch(html, /href="https:\/\/github\.com\/octo\/dsh-reach\/compare\/def\.\.\.abc">def\.\.abc<\/a>/u);
  for (const href of attributeValues(html, 'href')) {
    assert.ok(href.startsWith('#') || href.startsWith('https://github.com/octo/dsh-reach/'), href);
  }
});

test('visualPage 不显示字节比较并完整显示超长业务标题', () => {
  const input = images();
  const longTitle = '图'.repeat(400);
  const different = visualPage(snapshot(), input);
  const identical = visualPage(snapshot({ local: false, title: longTitle }), { ...input, after: input.before });

  assert.doesNotMatch(different, /PNG 字节/u);
  assert.doesNotMatch(identical, /PNG 字节/u);
  assert.ok(identical.includes(escapeHtml(longTitle)));
  assert.doesNotMatch(identical, /text-overflow|line-clamp|\stitle="/iu);
});

test('visualPage 接受 tile 输入且不显示字节比较', () => {
  const input = images();
  const identical = { ...input, after: input.before, tile: true };
  const different = { ...input, tile: true };

  assert.doesNotMatch(visualPage(snapshot(), identical), /PNG 字节/u);
  assert.doesNotMatch(visualPage(snapshot(), different), /PNG 字节/u);
});
