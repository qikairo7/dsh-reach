import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { render } from '../contracts/helpers/legacy-pr-artifacts.mjs';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const LIMIT = 450 * 1024;

function file(overrides = {}) {
  return {
    filename: 'src/app.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1,2 +1,2 @@\n-old value\n+new value\n unchanged',
    ...overrides,
  };
}

function fixture(overrides = {}) {
  return {
    repo: 'acme/dsh-reach',
    number: 42,
    sha: SHA,
    base: BASE,
    files: [file()],
    total: 1,
    runId: 9001,
    attempt: 2,
    ...overrides,
  };
}

function extractData(html, id = 'render-data') {
  const pattern = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)<\\/script>`, 'u');
  const match = pattern.exec(html);
  assert.ok(match, `missing ${id} JSON`);
  return JSON.parse(match[1]);
}

function decodePatch(item) {
  return Buffer.from(item.patchEncoded, 'base64').toString('utf8');
}

test('exports only render and emits self-contained, bounded Notion pages', async () => {
  const source = await readFile(new URL('../contracts/helpers/legacy-pr-artifacts.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\b/mu);
  assert.doesNotMatch(source, /\bexport\s+default\b/u);
  const exports = [...source.matchAll(/\bexport\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)/gu)].map(
    (entry) => entry[1],
  );
  assert.deepEqual(exports, ['render']);

  const { demo, tour } = render(fixture());
  for (const html of [demo, tour]) {
    assert.equal(typeof html, 'string');
    assert.match(html, /^<!doctype html>/u);
    assert.match(html, /<html lang="zh-CN">/u);
    assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/u);
    assert.match(html, /connect-src 'none'/u);
    assert.doesNotMatch(html, /<script[^>]+\bsrc=/iu);
    assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"/iu);
    assert.doesNotMatch(html, /<img[^>]+src="https?:/iu);
    assert.doesNotMatch(html, /\b(?:fetch|XMLHttpRequest)\s*\(/u);
    assert.doesNotMatch(html, /\b(?:localStorage|sessionStorage)\b/u);
    assert.doesNotMatch(html, /\b(?:document\.write|eval|new Function|innerHTML|outerHTML|insertAdjacentHTML)\b/u);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/iu);
    assert.doesNotMatch(html, /linear-gradient|box-shadow/iu);
    assert.match(html, /#ffffff/u);
    assert.match(html, /#f6f5f4/u);
    assert.match(html, /#191918/u);
    assert.match(html, /<meta name="dsh-run" content="9001:2">/u);
    assert.match(html, /<meta name="dsh-change-summary" content="[^"]+">/u);
    assert.match(html, /data-change-summary/u);
    assert.match(html, /prefers-reduced-motion/u);
    assert.match(html, /:focus-visible/u);
    assert.match(html, /overflow-x:\s*auto/u);
    assert.match(html, /@media\s*\(max-width:\s*720px\)/u);
    assert.match(html, /min-height:\s*44px/u);
    assert.match(html, /class="skip-link"/u);
    assert.ok(Buffer.byteLength(html, 'utf8') < LIMIT);
  }
  assert.match(demo, /data-demo-page/u);
  assert.match(tour, /data-tour-page/u);
  assert.match(demo, /role="tablist"/u);
  assert.match(demo, /aria-selected=/u);
  assert.match(demo, /data-diff-mode="before"/u);
  assert.match(demo, /data-diff-mode="after"/u);
  assert.match(demo, /data-diff-mode="split"/u);
});

test('local preview zero identifiers omit PR and run links while keeping source links', () => {
  const { demo, tour } = render(fixture({ number: 0, runId: 0, attempt: 0 }));
  const demoData = extractData(demo);
  const tourData = extractData(tour);
  assert.equal(demoData.meta.localPreview, true);
  assert.equal(tourData.meta.localPreview, true);
  assert.match(demo, /<meta name="dsh-run" content="0:0">/u);
  assert.match(tour, /<meta name="dsh-run" content="0:0">/u);
  assert.doesNotMatch(demo, /<dt>运行<\/dt><dd><code>0:0<\/code>/u);
  assert.doesNotMatch(tour, /<dt>运行<\/dt><dd><code>0:0<\/code>/u);
  assert.match(demo, /本地预览/u);
  assert.match(tour, /本地预览/u);
  assert.doesNotMatch(demo, /\/pull\/0\b/u);
  assert.doesNotMatch(demo, /\/actions\/runs\/0\b/u);
  assert.doesNotMatch(tour, /\/pull\/0\b/u);
  assert.doesNotMatch(tour, /\/actions\/runs\/0\b/u);
  assert.match(tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${SHA}/src/app\\.ts`, 'u'));

  const linked = render(fixture());
  assert.match(linked.demo, /https:\/\/github\.com\/acme\/dsh-reach\/pull\/42/u);
  assert.match(linked.demo, /https:\/\/github\.com\/acme\/dsh-reach\/actions\/runs\/9001/u);
  assert.match(linked.tour, /https:\/\/github\.com\/acme\/dsh-reach\/pull\/42/u);
  assert.match(linked.tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${BASE}/src/app\\.ts`, 'u'));
});

test('network simulator is derived strictly from added modes and services in code diff', () => {
  const files = [
    file({
      filename: 'src/settings.ts',
      additions: 2,
      deletions: 2,
      patch: [
        '@@ -10,7 +10,7 @@',
        ' export const DEFAULT_SETTINGS = {',
        '   alpha: Object.freeze({',
        "-    mode: 'auto',",
        "+    networkMode: 'direct',",
        '   }),',
        ' };',
        '@@ -40,2 +40,2 @@',
        "-const NETWORK_MODES = ['auto', 'host'];",
        "+const NETWORK_MODES = ['direct'];",
      ].join('\n'),
    }),
    file({
      filename: 'src/providers/beta.ts',
      additions: 1,
      deletions: 1,
      patch: ['@@ -1,2 +1,2 @@', "-const selected = 'host';", "+const networkMode = 'direct';", ' export { selected };'].join('\n'),
    }),
  ];
  const { demo } = render(fixture({ files, total: 2 }));
  const data = extractData(demo);
  assert.ok(data.network);
  assert.deepEqual(
    data.network.services.map((service) => service.id),
    ['alpha', 'beta'],
  );
  assert.deepEqual(data.network.addedModes, ['direct']);
  assert.deepEqual(data.network.removedModes, ['auto', 'host']);
  assert.deepEqual(Object.keys(data.network.rules), ['direct']);
  assert.equal(data.network.rules.host, undefined);
  assert.equal(data.network.rules.auto, undefined);
  assert.ok(data.network.evidence.length >= 2);
  assert.match(demo, /data-network-lab/u);
  assert.match(demo, /data-service="alpha"/u);
  assert.match(demo, /data-service="beta"/u);
  assert.match(demo, /data-net-mode="direct"/u);
  assert.doesNotMatch(demo, /data-net-mode="host"/u);
  assert.doesNotMatch(demo, /data-net-mode="auto"/u);

  const docsOnly = render(
    fixture({
      files: [
        file({
          filename: 'docs/GUIDE.md',
          additions: 1,
          deletions: 0,
          patch: '@@ -1,0 +1,1 @@\n+networkMode 可取 auto、direct 或 host。',
        }),
      ],
    }),
  );
  assert.equal(extractData(docsOnly.demo).network, null);
  assert.doesNotMatch(docsOnly.demo, /data-network-lab/u);
  assert.match(docsOnly.demo, /data-generic-lab/u);
});

test('network simulator reads all modes and defaults only when present in real-like diff', () => {
  const files = [
    file({
      filename: 'src/settings.ts',
      additions: 5,
      deletions: 0,
      patch: [
        '@@ -80,10 +80,15 @@',
        ' export const DEFAULT_SETTINGS = {',
        '   alpha: Object.freeze({',
        '     enabled: true,',
        "+    networkMode: 'auto',",
        '   }),',
        '   beta: Object.freeze({',
        "+    networkMode: 'auto',",
        '   }),',
        ' };',
        "+const NETWORK_MODES = ['auto', 'direct', 'host'];",
      ].join('\n'),
    }),
  ];
  const { demo } = render(fixture({ files }));
  const network = extractData(demo).network;
  assert.deepEqual(network.addedModes, ['auto', 'direct', 'host']);
  assert.deepEqual(network.removedModes, []);
  assert.deepEqual(Object.keys(network.rules), ['auto', 'direct', 'host']);
  assert.equal(network.defaults.alpha, 'auto');
  assert.equal(network.defaults.beta, 'auto');
  assert.match(demo, /data-net-mode="auto"/u);
  assert.match(demo, /data-net-mode="direct"/u);
  assert.match(demo, /data-net-mode="host"/u);
});

test('generic demo provides module trials and decodable per-file before/after patches', () => {
  const files = [
    file({
      filename: 'src/core.ts',
      additions: 2,
      deletions: 1,
      patch: '@@ -4,2 +4,3 @@\n const value = 1;\n-return value;\n+return value + 1;\n+export { value };',
    }),
    file({ filename: 'docs/NOTES.md', status: 'added', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+# Notes\n+Details.' }),
  ];
  const { demo } = render(fixture({ files, total: 2 }));
  const data = extractData(demo);
  assert.equal(data.network, null);
  assert.ok(data.modules.length >= 2);
  assert.ok(data.modules.some((module) => module.id === 'core'));
  assert.ok(data.modules.some((module) => module.id === 'docs'));
  assert.equal(data.items.length, 2);
  assert.equal(decodePatch(data.items[0]), files[0].patch);
  assert.equal(decodePatch(data.items[1]), files[1].patch);
  assert.match(data.meta.summaryText, /已纳入 2\/2 个文件/u);
  assert.match(data.meta.summaryText, /\+4\/-1/u);
  assert.match(demo, /data-change-summary[^>]*>实际变动：/u);
  assert.match(demo, /data-generic-lab/u);
  assert.match(demo, /按模块试用/u);
  assert.doesNotMatch(demo, /从改动开始试用/u);
  assert.match(demo, /data-module-choice="core"/u);
  assert.match(demo, /data-module-choice="docs"/u);
  assert.equal((demo.match(/data-diff-item/gu) ?? []).length, 2);
  assert.match(demo, /data-diff-mode="before"/u);
  assert.match(demo, /data-diff-mode="after"/u);
  assert.match(demo, /data-diff-mode="split"/u);
});

test('tour maps modules, deterministic risk clues, source links, filters, and review progress', () => {
  const files = [
    file({ filename: 'src/http.ts', additions: 40, deletions: 12, patch: '@@ -1 +1 @@\n-fetch(old)\n+fetchPinned(next)' }),
    file({ filename: 'src/settings.ts', additions: 10, deletions: 2, patch: '@@ -1 +1 @@\n-const a = 1;\n+const networkMode = 1;' }),
    file({ filename: '.github/workflows/check.yml', additions: 5, deletions: 1, patch: '@@ -1 +1 @@\n-run: old\n+run: new' }),
    file({
      filename: 'e2e/contracts/check-x.ts',
      status: 'added',
      additions: 120,
      deletions: 0,
      patch: '@@ -0,0 +1,2 @@\n+test();\n+done();',
    }),
    file({ filename: 'docs/GUIDE.md', additions: 4, deletions: 0, patch: '@@ -1 +1 @@\n-old\n+guide' }),
    file({
      filename: 'src/new.ts',
      previous_filename: 'src/legacy.ts',
      status: 'renamed',
      additions: 0,
      deletions: 0,
      patch: '',
    }),
    file({ filename: 'src/removed.ts', status: 'removed', additions: 0, deletions: 3, patch: undefined }),
    file({ filename: 'assets/logo.png', status: 'added', additions: 0, deletions: 0, patch: undefined }),
  ];
  const { tour } = render(fixture({ files, total: 8 }));
  const data = extractData(tour);
  assert.equal(data.items.length, 8);
  const byName = new Map(data.items.map((item) => [item.filename, item]));
  assert.equal(byName.get('src/http.ts').module, 'network');
  assert.equal(byName.get('src/http.ts').primaryRisk, 'network');
  assert.equal(byName.get('src/settings.ts').module, 'settings');
  assert.equal(byName.get('src/settings.ts').primaryRisk, 'config');
  assert.equal(byName.get('.github/workflows/check.yml').module, 'ci');
  assert.equal(byName.get('.github/workflows/check.yml').primaryRisk, 'release');
  assert.equal(byName.get('e2e/contracts/check-x.ts').module, 'tests');
  assert.equal(byName.get('e2e/contracts/check-x.ts').primaryRisk, 'tests');
  assert.equal(byName.get('docs/GUIDE.md').module, 'docs');
  assert.equal(byName.get('docs/GUIDE.md').primaryRisk, 'docs');
  assert.equal(byName.get('src/new.ts').primaryRisk, 'gap');
  assert.equal(byName.get('assets/logo.png').patchMissing, true);
  assert.ok(byName.get('src/http.ts').risks.some((risk) => risk.id === 'network'));
  assert.ok(byName.get('src/settings.ts').risks.some((risk) => risk.id === 'config'));
  assert.ok(byName.get('e2e/contracts/check-x.ts').risks.some((risk) => risk.id === 'tests'));
  assert.ok(byName.get('src/removed.ts').risks.some((risk) => risk.id === 'gap'));

  assert.match(tour, /data-tour-item/u);
  assert.match(tour, /data-reviewed/u);
  assert.match(tour, /data-group-by="module"/u);
  assert.match(tour, /data-group-by="risk"/u);
  assert.match(tour, /data-filter-module/u);
  assert.match(tour, /data-filter-risk/u);
  assert.match(tour, /data-search/u);
  assert.match(tour, /data-reset-progress/u);
  assert.match(tour, /aria-valuemax="8"/u);
  assert.match(tour, /01\. Checks/u);
  assert.match(tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${SHA}/src/http\\.ts`, 'u'));
  assert.match(tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${BASE}/src/http\\.ts`, 'u'));
  assert.match(tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${SHA}/src/new\\.ts`, 'u'));
  assert.match(tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${BASE}/src/legacy\\.ts`, 'u'));
  assert.match(tour, new RegExp(`https://github\\.com/acme/dsh-reach/blob/${BASE}/src/removed\\.ts`, 'u'));
  assert.doesNotMatch(tour, new RegExp(`blob/${SHA}/src/removed\\.ts`, 'u'));
  assert.doesNotMatch(tour, new RegExp(`blob/${BASE}/assets/logo\\.png`, 'u'));
});

test('unknown code files keep a core risk instead of being mislabeled as docs', () => {
  const { tour } = render(
    fixture({
      files: [file({ filename: 'src/f0.ts' })],
    }),
  );
  const data = extractData(tour);
  const item = data.items[0];
  assert.equal(item.module, 'core');
  assert.equal(item.primaryRisk, 'core');
  assert.deepEqual(
    item.risks.map((risk) => risk.id),
    ['core'],
  );
  assert.doesNotMatch(tour, /data-risks="docs"/u);
});

test('preserves GitHub unchanged status and labels it as unchanged', () => {
  const { demo, tour } = render(
    fixture({
      files: [
        file({
          filename: 'src/stable.ts',
          status: 'unchanged',
          additions: 0,
          deletions: 0,
          patch: undefined,
        }),
      ],
    }),
  );
  const demoItem = extractData(demo).items[0];
  const tourItem = extractData(tour).items[0];
  assert.equal(demoItem.status, 'unchanged');
  assert.equal(demoItem.statusLabel, '未变化');
  assert.equal(tourItem.status, 'unchanged');
  assert.equal(tourItem.statusLabel, '未变化');
  assert.match(tour, /<span class="tag">未变化<\/span>/u);
  assert.doesNotMatch(tour, /<span class="tag">修改<\/span>/u);
});

test('reports the actual page patch budget when cumulative truncation occurs', () => {
  const patchOfLength = (length) => {
    const prefix = '@@ -1 +1 @@\n+';
    return `${prefix}${'x'.repeat(length - prefix.length)}`;
  };
  const lengths = [3000, 3000, 3000, 3000, 3000, 2500, 2600];
  const files = lengths.map((length, index) =>
    file({
      filename: `src/budget-${index}.ts`,
      additions: 1,
      deletions: 0,
      patch: patchOfLength(length),
    }),
  );
  const { demo } = render(fixture({ files, total: files.length }));
  const data = extractData(demo);
  assert.equal(data.items.at(-1).aggregateTruncated, true);
  assert.equal(
    data.items.reduce((sum, item) => sum + decodePatch(item).length, 0),
    18000,
  );
  assert.ok(data.warnings.some((warning) => warning.includes('因累计 18000 字符上限被截断')));
  assert.equal(
    data.warnings.some((warning) => warning.includes('60000')),
    false,
  );
});

test('visible truncation covers file count, patch limits, total mismatch, missing patches, and long fields', () => {
  const files = [];
  files.push(
    file({
      filename: 'src/long.ts',
      additions: 3100,
      deletions: 0,
      patch: `@@ -1 +1 @@\n+${'x'.repeat(1600)}MIDDLE_OMITTED_SENTINEL${'x'.repeat(1700)}TAIL_SENTINEL`,
    }),
  );
  for (let index = 1; index < 24; index += 1) {
    files.push(
      file({
        filename: `src/f${index}.ts`,
        additions: 3000,
        deletions: 0,
        patch: `@@ -1 +1 @@\n+${'<'.repeat(2990)}`,
      }),
    );
  }
  files.push(
    file({
      filename: `src/${'<'.repeat(420)}.ts`,
      additions: 0,
      deletions: 0,
      patch: undefined,
    }),
  );
  const produced = render(fixture({ files, total: 130 }));
  const demoData = extractData(produced.demo);
  const tourData = extractData(produced.tour);
  assert.equal(demoData.items.length, 25);
  assert.equal(demoData.items[0].patchTruncated, true);
  const longPatch = decodePatch(demoData.items[0]);
  assert.equal(demoData.items[0].patchChars, 3000);
  assert.equal(longPatch.length, 3000);
  assert.match(longPatch, /^@@ -1 \+1 @@\n\+x{32}/u);
  assert.match(longPatch, /TAIL_SENTINEL/u);
  assert.doesNotMatch(longPatch, /MIDDLE_OMITTED_SENTINEL/u);
  assert.match(longPatch, /\[截断：省略部分差异\]/u);
  assert.ok(demoData.items.some((item) => item.aggregateTruncated || item.aggregateOmitted));
  const decodedTotal = demoData.items.reduce((sum, item) => sum + decodePatch(item).length, 0);
  assert.ok(decodedTotal <= 60000);
  assert.ok(demoData.warnings.some((warning) => warning.includes('3000')));
  assert.ok(demoData.warnings.some((warning) => warning.includes('60000')));
  assert.ok(demoData.warnings.some((warning) => warning.includes('130')));
  assert.ok(demoData.warnings.some((warning) => warning.includes('patch')));
  assert.ok(demoData.warnings.some((warning) => warning.includes('路径')));
  assert.match(produced.demo, /data-truncation/u);
  assert.match(produced.demo, /<details class="warning" data-truncation[^>]*><summary>读取边界 · \d+ 项提示<\/summary>/u);
  assert.match(produced.demo, /已截断/u);
  assert.match(produced.demo, /未提供 patch/u);
  assert.match(produced.demo, /data-patch-missing/u);
  assert.match(produced.tour, /data-truncation/u);
  assert.ok(tourData.items.some((item) => item.patchMissing));

  const manyFiles = Array.from({ length: 105 }, (_, index) =>
    file({ filename: `src/m${String(index).padStart(3, '0')}.ts`, patch: '@@ -1 +1 @@\n-a\n+b' }),
  );
  const clipped = render(fixture({ files: manyFiles, total: 120 }));
  const clippedData = extractData(clipped.demo);
  assert.equal(clippedData.items.length, 100);
  assert.ok(clippedData.warnings.some((warning) => warning.includes('5')));
  assert.ok(clippedData.warnings.some((warning) => warning.includes('20')));
  assert.match(clipped.demo, /105/u);
});

test('malicious fields and patches cannot break attributes or scripts', () => {
  const hostile = fixture({
    repo: 'evil/<script>alert(1)</script>',
    number: '"><img src=x onerror=alert(1)>',
    sha: '"><svg onload=alert(1)>',
    base: 'javascript:alert(1)',
    runId: '<script>alert(3)</script>',
    attempt: '"><img src=y onerror=alert(2)>',
    files: [
      file({
        filename: 'src/<img src=x onerror="alert(4)">.ts',
        previous_filename: 'old/</script><svg onload=alert(5)>.ts',
        patch: '@@ -1 +1 @@\n-</script><svg onload=alert(6)>\n+<script>globalThis.pwned=1</script>',
      }),
    ],
  });
  const { demo, tour } = render(hostile);
  for (const html of [demo, tour]) {
    assert.doesNotMatch(html, /<img src=x/iu);
    assert.doesNotMatch(html, /<svg onload/iu);
    assert.doesNotMatch(html, /<script>globalThis/iu);
    assert.doesNotMatch(html, /href="javascript:/iu);
    assert.doesNotMatch(html, /https:\/\/github\.com\/evil\//iu);
    assert.equal((html.match(/<script\b/giu) ?? []).length, 2);
    assert.equal((html.match(/<\/script>/giu) ?? []).length, 2);
    assert.match(html, /&lt;img src=x/u);
  }

  const safeRepoHostilePath = render(
    fixture({
      files: [file({ filename: 'src/<img src=x onerror=1>.ts', previous_filename: undefined })],
    }),
  );
  assert.match(safeRepoHostilePath.tour, /%3Cimg%20src%3Dx%20onerror%3D1%3E\.ts/u);
  assert.doesNotMatch(safeRepoHostilePath.tour, /href="[^"]*<img/u);
});

test('empty change sets render honest empty states without network assumptions', () => {
  const { demo, tour } = render(fixture({ files: [], total: 0 }));
  const demoData = extractData(demo);
  const tourData = extractData(tour);
  assert.equal(demoData.network, null);
  assert.equal(demoData.items.length, 0);
  assert.equal(tourData.items.length, 0);
  assert.match(demo, /没有可展示的文件/u);
  assert.match(tour, /没有可展示的文件/u);
  assert.doesNotMatch(demo, /data-network-lab/u);
  assert.match(tour, /aria-valuemax="0"/u);
});

test('worst-case capped patches and long paths remain below 450 KB per page', () => {
  const files = Array.from({ length: 100 }, (_, index) =>
    file({
      filename: `src/${String(index).padStart(3, '0')}-${'<'.repeat(120)}.ts`,
      additions: 600,
      deletions: 0,
      patch: `@@ -1 +1 @@\n+${'<'.repeat(600 - '@@ -1 +1 @@\n+'.length)}`,
    }),
  );
  const { demo, tour } = render(fixture({ files, total: 100 }));
  const demoData = extractData(demo);
  assert.equal(demoData.items.length, 100);
  assert.ok(Buffer.byteLength(demo, 'utf8') < LIMIT, `demo is ${Buffer.byteLength(demo, 'utf8')} bytes`);
  assert.ok(Buffer.byteLength(tour, 'utf8') < LIMIT, `tour is ${Buffer.byteLength(tour, 'utf8')} bytes`);
  assert.ok(demoData.items.reduce((sum, item) => sum + decodePatch(item).length, 0) <= 60000);
});

test('legacy-pr-artifacts.mjs uses compact shared components, bounded source, and explicit no-script copy', async () => {
  const source = await readFile(new URL('../contracts/helpers/legacy-pr-artifacts.mjs', import.meta.url), 'utf8');
  assert.ok(Buffer.byteLength(source, 'utf8') < 115 * 1024, `legacy-pr-artifacts.mjs is ${Buffer.byteLength(source, 'utf8')} bytes`);
  const { demo, tour } = render(fixture({ total: 2 }));
  for (const html of [demo, tour]) {
    assert.match(html, /class="topbar"/u);
    assert.match(html, /data-branch-mark/u);
    assert.match(html, /data-topbar-repo/u);
    assert.match(html, /data-topbar-revision/u);
    assert.match(html, /--paper:#fffef9/u);
    assert.match(html, /--ink:#191918/u);
    assert.match(html, /--accent:#1f4fff/u);
    assert.match(html, /1100px/u);
    assert.match(html, /<noscript>[\s\S]*启用 JavaScript[\s\S]*<\/noscript>/u);
    assert.match(html, /<details class="warning" data-truncation/u);
    assert.doesNotMatch(html, /transition:\s*all/u);
  }
});

test('network demo opens on left controls and interactive desktop/mobile circuit diagrams', () => {
  const files = [
    file({
      filename: 'src/settings.ts',
      additions: 4,
      deletions: 1,
      patch: [
        '@@ -10,6 +10,9 @@',
        ' export const DEFAULT_SETTINGS = {',
        '   alpha: Object.freeze({',
        "+    networkMode: 'auto',",
        '   }),',
        ' };',
        "+const NETWORK_MODES = ['auto', 'direct', 'host'];",
      ].join('\n'),
    }),
  ];
  const { demo } = render(fixture({ files }));
  assert.match(demo, /data-network-lab/u);
  assert.match(demo, /class="network-layout"/u);
  assert.match(demo, /data-network-diagram="desktop"/u);
  assert.match(demo, /data-network-diagram="mobile"/u);
  for (const mode of ['auto', 'direct', 'host']) {
    assert.match(demo, new RegExp(`data-route="${mode}"`, 'u'));
  }
  assert.match(demo, /class="route-flow"/u);
  assert.match(demo, /data-service="alpha"/u);
  assert.match(demo, /data-net-service-option/u);
  assert.match(demo, /data-network-result[^>]*aria-live="polite"/u);
  assert.match(demo, /data-impact-app/u);
  assert.match(demo, /data-impact-host/u);
  assert.match(demo, /本地模拟/u);
  assert.doesNotMatch(demo, /<select[^>]+data-net-service/u);
  assert.match(demo, /data-route[^)]*data-active/u);
});

test('generic demo selects modules and renders real before/after code on the first screen', () => {
  const files = [
    file({
      filename: 'src/core.ts',
      additions: 2,
      deletions: 1,
      patch: '@@ -4,2 +4,3 @@\n const value = 1;\n-return value;\n+return value + 1;\n+export { value };',
    }),
    file({ filename: 'docs/NOTES.md', status: 'added', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+# Notes\n+Details.' }),
  ];
  const { demo } = render(fixture({ files, total: 2 }));
  assert.match(demo, /data-generic-lab/u);
  assert.match(demo, /data-module-preview/u);
  assert.match(demo, /data-module-preview-before/u);
  assert.match(demo, /data-module-preview-after/u);
  assert.match(demo, /data-module-result[^>]*aria-live="polite"/u);
  assert.match(demo, /data-module-choice="core"/u);
  assert.match(demo, /data-module-choice="docs"/u);
  assert.match(demo, /return value \+ 1/u);
  assert.match(demo, /class="code-line code-add"/u);
  assert.match(demo, /class="code-line code-del"/u);
});

test('tour opens on file navigation and a readable diff workspace with next, previous, progress, and folded controls', () => {
  const files = [
    file({
      filename: 'src/http.ts',
      additions: 2,
      deletions: 1,
      patch: '@@ -1,2 +1,3 @@\n const old = true;\n-fetch(old)\n+fetchPinned(next)\n+return next;',
    }),
    file({ filename: 'src/settings.ts', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-const a = 1;\n+const networkMode = 1;' }),
    file({ filename: 'docs/GUIDE.md', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n-old\n+guide' }),
  ];
  const { tour } = render(fixture({ files, total: 3 }));
  assert.match(tour, /data-tour-workspace/u);
  assert.match(tour, /data-tour-nav/u);
  assert.match(tour, /data-tour-reader/u);
  assert.match(tour, /class="tour-toolbar"/u);
  assert.match(tour, /class="toolbar-progress"/u);
  assert.match(tour, /data-change-summary/u);
  assert.doesNotMatch(tour, /class="status-strip"/u);
  assert.match(tour, /data-tour-reader-title[^>]*>src\/http\.ts/u);
  assert.match(tour, /data-tour-prev/u);
  assert.match(tour, /data-tour-next/u);
  assert.match(tour, /data-tour-code/u);
  assert.match(tour, /class="code-line code-add"/u);
  assert.match(tour, /class="code-line code-del"/u);
  assert.match(tour, /data-tour-filters[^>]*><summary>/u);
  assert.doesNotMatch(tour, /<details[^>]*data-tour-filters[^>]*\sopen/u);
  assert.match(tour, /data-progress-track/u);
  assert.match(tour, /data-reset-progress/u);
  assert.match(tour, /data-tour-item/u);
  assert.match(tour, /data-reviewed/u);
});

test('shared motion tokens, mobile layout, reduced motion, and no-script fallback are present on both pages', () => {
  const { demo, tour } = render(fixture());
  for (const html of [demo, tour]) {
    assert.match(html, /200ms/u);
    assert.match(html, /cubic-bezier\(\.2,\.7,\.2,1\)/u);
    assert.match(html, /@media\(max-width:720px\)/u);
    assert.match(html, /@media\(prefers-reduced-motion:reduce\)/u);
    assert.match(html, /animation:none!important/u);
    assert.match(html, /transition:none!important/u);
    assert.match(html, /min-height:44px/u);
    assert.match(html, /appearance:none/u);
    assert.match(html, /<noscript>[\s\S]*启用 JavaScript[\s\S]*<\/noscript>/u);
  }
  assert.match(demo, /data-network-diagram="desktop"/u);
  assert.match(demo, /data-network-diagram="mobile"/u);
  assert.match(demo, /@media\(max-width:720px\)\{[\s\S]*data-network-diagram="mobile"/u);
});
