import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { behaviorPages } from '../../scripts/pr-artifacts/native-behavior.ts';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const WORKFLOW_MARKER = String.fromCharCode(36, 123, 123);

function snapshot(overrides = {}) {
  return {
    repo: 'octo/dsh-reach',
    number: 24,
    sha: SHA,
    base: BASE,
    runId: 9001,
    attempt: 2,
    files: [
      { filename: 'src/cloud-policy.ts', status: 'modified', additions: 3, deletions: 1 },
      { filename: 'e2e/cloud-policy.test.ts', status: 'modified', additions: 8, deletions: 2 },
    ],
    total: 2,
    title: '收紧云端抓取开关',
    body: '',
    target: 'main',
    checks: '[]',
    conclusion: 'success',
    local: true,
    ...overrides,
  };
}

function behaviorPage(input) {
  const pages = behaviorPages(input);
  assert.equal(pages.length, 1);
  return pages[0].body;
}

function hrefs(html) {
  return [...html.matchAll(/\bhref="([^"]*)"/gu)].map((match) => match[1]);
}

function scenarioRows(count) {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return `- [真实观察] 场景 ${number} | 前-${number} | 后-${number} | A${number} 依据尾部END${number}`;
  });
}

test('behaviorPage 用原生 details 分步展示左右对照', () => {
  const html = behaviorPage(
    snapshot({
      body: [
        '## 行为对照',
        '- [真实观察] 关闭云端抓取后请求公开页面 | 直连读取成功，云端抓取状态不明确 | 直连读取成功且没有云端请求 | A1 与 src/cloud-policy.ts；pnpm e2e',
        '- [离线测试] 开启云端抓取后请求公开页面 | 只走直连 | 先走云端并保留直连后备 | A2 与 e2e/cloud-policy.test.ts',
      ].join('\n'),
    }),
  );

  assert.match(html, /<h1>行为对照<\/h1>/u);
  assert.equal(html.match(/<details class="panel behavior-case"/gu)?.length, 2);
  assert.match(html, /<details class="panel behavior-case" data-behavior-case="0" open>/u);
  assert.match(html, /<details class="panel behavior-case" data-behavior-case="1">/u);
  assert.match(html, /id="behavior-title-0"/u);
  assert.match(html, /id="behavior-title-1"/u);
  assert.match(html, /behavior-summary-title">关闭云端抓取后请求公开页面</u);
  assert.match(html, />修改前<[\s\S]*直连读取成功，云端抓取状态不明确<[\s\S]*>修改后<[\s\S]*直连读取成功且没有云端请求/u);
  assert.match(html, /behavior-side-before/u);
  assert.match(html, /behavior-side-after/u);
  assert.match(html, /status-observed">真实观察/u);
  assert.match(html, /status-test">离线测试/u);
  assert.ok(
    html.includes(`A1 与 <a href="https://github.com/octo/dsh-reach/blob/${SHA}/src/cloud-policy.ts">src/cloud-policy.ts</a>；pnpm e2e`),
  );
  assert.equal(html.match(/<a href="[^"]*src\/cloud-policy\.ts">src\/cloud-policy\.ts<\/a>/gu)?.length, 1);
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/src/cloud-policy.ts"`));
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/e2e/cloud-policy.test.ts"`));
  assert.doesNotMatch(html, /behavior-operation|behavior-sources/u);
  assert.equal(html.match(/来源：PR 正文/gu)?.length, 1);
});

test('behaviorPage 无 JavaScript 时仍能展开阅读全部内容', () => {
  const html = behaviorPage(
    snapshot({
      body: '## 行为对照\n- [真实观察] 甲 | 前 | 后 | A1\n- [未验证] 乙 | 前 | 后 | A2',
    }),
  );

  assert.equal(html.match(/<details class="panel behavior-case"/gu)?.length, 2);
  assert.match(html, /<summary id="behavior-title-0">[\s\S]*>甲<[\s\S]*<\/summary>/u);
  assert.match(html, /<summary id="behavior-title-1">[\s\S]*>乙<[\s\S]*<\/summary>/u);
  assert.doesNotMatch(html, /<script\b/iu);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/iu);
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/u);
  assert.doesNotMatch(html, /behavior-operation/u);
});

test('behaviorPage 显著标出未验证并注明 PR 自报', () => {
  const html = behaviorPage(
    snapshot({
      body: '## 行为对照\n- [未验证] 恶意输入被拒绝 | 可能继续请求 | 请求被拒绝 | A9 与 e2e/cloud-policy.test.ts',
    }),
  );

  assert.match(html, /status-unverified">未验证/u);
  assert.match(html, /PR 自报/u);
  assert.match(html, /不代表 CI 通过/u);
  assert.match(html, /role="note"/u);
});

test('behaviorPage 缺少结构化条目时只从验收证据提取观察', () => {
  const html = behaviorPage(
    snapshot({
      body: [
        '## 行为对照',
        '- [未知来源] 格式错误 | 前 | 后 | A1',
        '## 验收证据',
        '- [x] A1 关闭服务后出网次数为零，命令 `pnpm e2e`。',
      ].join('\n'),
    }),
  );

  assert.match(html, /验收项 A1/u);
  assert.match(html, /未知（PR 正文未提供修改前观察）/u);
  assert.match(html, /关闭服务后出网次数为零，命令 <code>pnpm e2e<\/code>/u);
  assert.match(html, /未验证/u);
  assert.doesNotMatch(html, />格式错误</u);
});

test('behaviorPage 没有正文时明确证据不足且列出全部真实改动入口', () => {
  const html = behaviorPage(snapshot({ body: '' }));

  assert.match(html, /证据不足/u);
  assert.match(html, /不推断修改前后效果/u);
  assert.match(html, /可核对的测试入口/u);
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/src/cloud-policy.ts"`));
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/e2e/cloud-policy.test.ts"`));
  assert.doesNotMatch(html, />修改前<\/h3>/u);
});

test('behaviorPage 完整保留超长恶意文本和文件名且保持安全', () => {
  const longName = `e2e/${'a'.repeat(500)}.test.ts`;
  const longEvidence = `${'x'.repeat(800)}尾部依据END`;
  const html = behaviorPage(
    snapshot({
      body: `## 行为对照\n- [真实观察] <img src=x onerror=alert(1)> ${WORKFLOW_MARKER} env.SECRET }} | <script>alert(1)</script> | 安全结果尾部END | A1 与 ${longName}；${longEvidence}`,
      files: [
        {
          filename: longName,
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '<script>alert(1)</script>',
        },
      ],
      total: 1,
    }),
  );

  assert.doesNotMatch(html, /<img src=x|<script>alert\(1\)<\/script>|\$\{\{/u);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/u);
  assert.match(html, /&#36;\{\{ env\.SECRET \}\}/u);
  assert.ok(html.includes('x'.repeat(800)));
  assert.ok(html.includes('尾部依据END'));
  assert.ok(html.includes(longName));
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/${longName}"`));
  assert.doesNotMatch(html, /已截断|仅展示前|…（已截断）/u);
  assert.doesNotMatch(html, /line-clamp|text-overflow:\s*ellipsis|\stitle=/iu);
  for (const href of hrefs(html)) {
    assert.ok(href.startsWith('#') || href.startsWith('https://github.com/octo/dsh-reach/'), href);
  }
});

test('behaviorPage 不采用正文里的外部链接和原始 patch', () => {
  const html = behaviorPage(
    snapshot({
      body: '## 行为对照\n- [真实观察] 外部链接 | [坏链接](https://evil.example/pwn) | 后 | A1 与 https://evil.example/pwn\n```diff\n+<svg onload=alert(1)>\n```',
      files: [
        {
          filename: 'src/cloud-policy.ts',
          status: 'modified',
          additions: 1,
          deletions: 0,
          patch: '+<svg onload=alert(1)>',
        },
      ],
      total: 1,
    }),
  );

  assert.doesNotMatch(html, /evil\.example\/pwn"|<svg onload=alert\(1\)>/u);
  assert.doesNotMatch(html, /\+<svg onload/u);
  for (const href of hrefs(html)) {
    assert.ok(href.startsWith('#') || href.startsWith('https://github.com/octo/dsh-reach/'), href);
  }
});

test('behaviorPage 对照铺满内容宽度并让标题状态同排', () => {
  const html = behaviorPage(snapshot({ body: '## 行为对照\n- [真实观察] 场景 | 前 | 后 | A1' }));

  assert.match(html, /\.behavior-page\{width:100%;/u);
  assert.doesNotMatch(html, /max-width:\s*600px/u);
  assert.match(html, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/u);
  assert.match(html, /\.behavior-case>summary\{display:flex;align-items:center;flex-wrap:wrap/u);
  assert.match(html, /\.behavior-summary-title\{flex:1 1 240px/u);
  assert.match(html, /\.behavior-summary-meta\{display:flex;align-items:center;gap:8px;flex:0 0 auto;margin-left:auto\}/u);
  assert.match(html, /\.behavior-file-list a\{flex:0 1 auto;overflow-wrap:anywhere\}/u);
  assert.match(html, /@media \(max-width:\s*520px\)/u);
  assert.match(html, /@media \(forced-colors:\s*active\)/u);
  assert.match(html, /@media \(prefers-reduced-motion:\s*reduce\)/u);
  assert.match(html, /font-size:\s*14px/u);
  assert.match(html, /behavior-side-before[\s\S]*border-top:\s*3px solid var\(--accent\)/u);
  assert.match(html, /behavior-side-after[\s\S]*border-top:\s*3px solid var\(--success\)/u);
  assert.doesNotMatch(html, /line-clamp|text-overflow:\s*ellipsis|\stitle=/iu);
});

test('behaviorPage 跳过 PR 模板的空场景，保留验收证据和真实填写的未验证项', () => {
  const template = readFileSync(new URL('../../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8').replaceAll('\r', '');
  const example = template.match(/^- \[未验证\] .+$/mu)?.[0];
  assert.ok(example);
  const spaced = template.replace(example, example.replaceAll(' | ', '  |  '));
  assert.doesNotMatch(behaviorPage(snapshot({ body: spaced })), /data-behavior-case=/u);
  const empty = behaviorPage(snapshot({ body: template }));
  assert.match(empty, /证据不足/u);
  assert.doesNotMatch(empty, /data-behavior-case=/u);
  const filled = template.replace(/^- \[ \] A1 .+$/mu, '- [x] A1 记录了 3 次请求');
  assert.match(behaviorPage(snapshot({ body: filled })), /验收项 A1/u);
  const item = '- [未验证] 场景 | 修改前 | 修改后 | 依据待补';
  const mixed = behaviorPage(snapshot({ body: filled.replace(example, example + '\n' + item) }));
  assert.match(mixed, /依据待补/u);
  assert.match(mixed, /场景 1 \/ 1/u);
  assert.doesNotMatch(mixed, /验收项 A1/u);
});

test('behaviorPage 缺少依据时不把场景当成有效证据', () => {
  const html = behaviorPage(snapshot({ body: '## 行为对照\n- [真实观察] 没有依据 | 前 | 后 |' }));

  assert.match(html, /证据不足/u);
  assert.doesNotMatch(html, />没有依据</u);
});

test('behaviorPage 无效仓库和非完整提交不生成可点击的源码链接', () => {
  const body = '## 行为对照\n- [真实观察] 源码 | 前 | 后 | A1 与 `src/cloud-policy.ts`';
  const invalidRepo = behaviorPage(snapshot({ repo: 'bad/repo"><svg>', body }));
  const invalidSha = behaviorPage(snapshot({ sha: 'abc', body }));

  for (const html of [invalidRepo, invalidSha]) {
    assert.doesNotMatch(html, /<a[^>]*href="[^"]*\/blob\//u);
    assert.match(html, /A1 与 <code>src\/cloud-policy\.ts<\/code>/u);
    assert.doesNotMatch(html, /behavior-sources/u);
  }
});

test('behaviorPage 完整保留第 21、25 条和全部依据', () => {
  const html = behaviorPage(snapshot({ body: ['## 行为对照', ...scenarioRows(25)].join('\n') }));

  assert.equal(html.match(/data-behavior-case="/gu)?.length, 25);
  assert.ok(html.includes('场景 21'));
  assert.ok(html.includes('前-21'));
  assert.ok(html.includes('后-21'));
  assert.ok(html.includes('A21 依据尾部END21'));
  assert.ok(html.includes('场景 25'));
  assert.ok(html.includes('前-25'));
  assert.ok(html.includes('后-25'));
  assert.ok(html.includes('A25 依据尾部END25'));
  for (let index = 1; index <= 25; index += 1) {
    assert.ok(html.includes(`A${index} 依据尾部END${index}`));
  }
  assert.doesNotMatch(html, /已截断|仅展示前|…（已截断）/u);
});

test('behaviorPage 完整列出全部文件入口', () => {
  const files = Array.from({ length: 25 }, (_, index) => ({
    filename: `src/file-${index + 1}.ts`,
    status: 'modified',
    additions: 1,
    deletions: 0,
  }));
  const html = behaviorPage(snapshot({ files, total: files.length }));

  assert.equal(new Set(html.match(/src\/file-\d+\.ts/gu)).size, 25);
  assert.ok(html.includes('src/file-25.ts'));
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/src/file-25.ts"`));
  assert.doesNotMatch(html, /已截断|仅展示前|…（已截断）/u);
});

test('behaviorPage 只有源码改动时不误报没有文件或测试已覆盖', () => {
  const html = behaviorPage(
    snapshot({
      files: [{ filename: 'src/cloud-policy.ts', status: 'modified', additions: 1, deletions: 0 }],
      total: 1,
    }),
  );

  assert.match(html, /真实改动入口[\s\S]*src\/cloud-policy\.ts/u);
  assert.match(html, /本次改动未包含可识别的测试文件/u);
  assert.doesNotMatch(html, /没有可展示的文件改动/u);
});

test('behaviorPage 不给超长正文设置模块内上限', () => {
  const filler = '填充'.repeat(120_000);
  const html = behaviorPage(
    snapshot({
      body: `## 行为对照\n- [真实观察] 开场场景 | ${filler}开场前END | 开场后观察 | A998 开场依据END\n- [真实观察] 尾部场景 | 尾部前观察 | 尾部后观察 | A999 尾部依据END`,
    }),
  );

  assert.ok(html.includes(filler));
  assert.ok(html.includes('尾部场景'));
  assert.ok(html.includes('尾部前观察'));
  assert.ok(html.includes('尾部后观察'));
  assert.ok(html.includes('A999 尾部依据END'));
  assert.doesNotMatch(html, /正文过长|已截断|仅展示前|…（已截断）/u);
});

test('behaviorPages 空“行为对照”标题仍回落验收记录', () => {
  const volumes = behaviorPages(
    snapshot({
      body: '## 行为对照\n\n## 验收证据\n- [x] A1 关闭服务后出网次数为零。',
    }),
  );

  assert.equal(volumes.length, 1);
  assert.match(volumes[0].body, /验收项 A1/u);
  assert.match(volumes[0].body, /未验证/u);
  assert.doesNotMatch(volumes[0].body, /证据不足/u);
});

test('behaviorPages 普通正文返回单卷且保留全部场景', () => {
  const volumes = behaviorPages(snapshot({ body: ['## 行为对照', ...scenarioRows(25)].join('\n') }));

  assert.equal(volumes.length, 1);
  assert.equal(volumes[0].body.match(/data-behavior-case="/gu)?.length, 25);
  assert.ok(volumes[0].body.includes('A25 依据尾部END25'));
});

test('behaviorPages 无有效场景时走 filePages 且 countsKnown=false 不写 +0 -0', () => {
  const volumes = behaviorPages(
    snapshot({
      body: '',
      files: [{ filename: 'src/cloud-policy.ts', status: 'modified', additions: 0, deletions: 0, countsKnown: false }],
      total: 1,
    }),
  );

  assert.equal(volumes.length, 1);
  assert.match(volumes[0].body, /证据不足/u);
  assert.ok(volumes[0].body.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/src/cloud-policy.ts"`));
  assert.doesNotMatch(volumes[0].body, /\+0 -0/u);
});

test('behaviorPages 分卷保留原编号、总数、依据和链接', () => {
  const rows = Array.from({ length: 3 }, (_, index) => {
    const number = index + 1;
    const filler = '分'.repeat(200_000);
    return `- [真实观察] 场景 ${number} | ${filler}前-${number} | ${filler}后-${number} | A${number} 与 src/cloud-policy.ts`;
  });
  const volumes = behaviorPages(snapshot({ body: ['## 行为对照', ...rows].join('\n') }));
  const html = volumes.map((volume) => volume.body).join('\n');

  assert.ok(volumes.length > 1);
  for (const volume of volumes) {
    assert.ok(Buffer.byteLength(volume.body) <= 1_900_000);
    assert.match(volume.body, /<!doctype html>/u);
    assert.match(volume.body, /status-observed">真实观察/u);
    assert.match(volume.body, /<details class="panel behavior-case"[^>]* open>/u);
  }
  for (let index = 1; index <= 3; index += 1) {
    assert.ok(html.includes(`场景 ${index} / 3`));
    assert.ok(html.includes(`前-${index}`));
    assert.ok(html.includes(`后-${index}`));
    assert.ok(html.includes(`A${index} 与`));
  }
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/src/cloud-policy.ts"`));
});

test('behaviorPages 在小容量下保留深层文件路径和可以打开的完整地址', () => {
  const path = 'src/' + '示例目录1234/'.repeat(220) + 'raw#%.ts';
  const capacity = 15_360;
  const pages = behaviorPages(
    snapshot({
      pageBytes: capacity,
      local: false,
      files: [{ filename: path, status: 'modified', additions: 1, deletions: 0 }],
      total: 1,
      body: '## 行为对照\n- [真实观察] 验收 | 前 | 后 | A1 `' + path + '`',
    }),
  );
  assert.ok(pages.every(({ body }) => Buffer.byteLength(body) <= capacity));
  const evidence = pages.filter(({ body }) => body.includes('data-behavior-field="evidence"'));
  const html = evidence.map(({ body }) => body).join('');
  const paths = Array.from(html.matchAll(/<code>(?:<a href="[^"]+">)?([^<]*)(?:<\/a>)?<\/code>/gu), (m) => m[1]);
  assert.equal(paths.join(''), path);
  const links = hrefs(html).filter((link) => link.includes('/blob/'));
  assert.ok(links.length > 0);
  const expected = 'https://github.com/octo/dsh-reach/blob/' + SHA + '/' + path.split('/').map(encodeURIComponent).join('/');
  for (const link of links) assert.equal(new URL(link).href, expected);
});

test('behaviorPages 超长证据路径只保留一个完整可点击的源码入口', () => {
  const path = 'src/' + ('#'.repeat(190) + '/').repeat(18) + 'test.ts';
  const pages = behaviorPages(
    snapshot({
      pageBytes: 15_360,
      local: false,
      files: [{ filename: path, status: 'modified', additions: 1, deletions: 0 }],
      total: 1,
      body: '## 行为对照\n- [真实观察] 验收 | 前 | 后 | A1 `' + path + '`',
    }),
  );
  const html = pages.map(({ body }) => body).join('');
  assert.deepEqual(
    hrefs(html).filter((link) => link.includes('/blob/')),
    ['https://github.com/octo/dsh-reach/blob/' + SHA + '/' + path.replaceAll('#', '%23')],
  );
  assert.ok(html.includes('<code>' + path + '</code>'));
  assert.ok(pages.every(({ body }) => Buffer.byteLength(JSON.stringify(body)) - 2 <= 15_360));
});

test('behaviorPages 在单条链接也放不下时按序保留整个文件名和源码网址', () => {
  const path = 'src/' + ('#'.repeat(190) + '/').repeat(19) + 'test.ts';
  const pages = behaviorPages(
    snapshot({
      pageBytes: 15_360,
      local: false,
      files: [{ filename: path, status: 'modified', additions: 1, deletions: 0 }],
      total: 1,
      body: '## 行为对照\n- [真实观察] 验收 | 前 | 后 | A1 `' + path + '`',
    }),
  );
  const source = pages.map((page) => page.body).join('');
  const urls = Array.from(source.matchAll(/<code data-source-url>([^<]+)<\/code>/gu), (m) => m[1]);
  const text = Array.from(source.matchAll(/<code>([#\w/.]+)<\/code>/gu), (m) => m[1]);
  assert.equal(urls.join(''), 'https://github.com/octo/dsh-reach/blob/' + SHA + '/' + path.replaceAll('#', '%23'));
  assert.equal(text.join(''), path);
  assert.ok(pages.every(({ body }) => Buffer.byteLength(body) <= 15_360));
});

test('behaviorPages 跨卷保留场景标题、行内代码与完整的源码链接', () => {
  const file = 'src/cloud-policy.ts';
  const filler = '甲'.repeat(8_000);
  const before = '`' + '龘'.repeat(12_000) + '` 已结束';
  const evidence = filler + ' `' + file + '` ' + filler;
  const pages = behaviorPages(
    snapshot({ pageBytes: 32_768, body: '## 行为对照\n- [真实观察] 提取正文 <脚本> | ' + before + ' | 新正文 | ' + evidence }),
  );
  const fields = (name) => pages.filter(({ body }) => body.includes('data-behavior-field="' + name + '"'));
  const beforePages = fields('before');
  const evidencePages = fields('evidence');
  assert.ok(beforePages.length > 1 && evidencePages.length > 1);
  const code = beforePages.flatMap(({ body }) => Array.from(body.matchAll(/<code>(龘+)<\/code>/gu), (match) => match[1]));
  assert.ok(code.join('') === '龘'.repeat(12_000));
  assert.equal(
    beforePages
      .map(({ body }) => body)
      .join('')
      .split('已结束').length - 1,
    1,
  );
  const links = evidencePages.flatMap(({ body }) => hrefs(body)).filter((href) => href.endsWith(file));
  assert.deepEqual(links, ['https://github.com/octo/dsh-reach/blob/' + SHA + '/' + file]);
  const html = evidencePages.map(({ body }) => body).join('');
  assert.ok(html.includes('>' + file + '</a></code>'));
  assert.equal(html.split('甲').length - 1, 16_000);
  for (const { body } of [...beforePages, ...fields('after'), ...evidencePages]) {
    assert.ok(Buffer.byteLength(body) <= 32_768);
    assert.ok(body.includes('提取正文 &lt;脚本&gt;'));
    assert.ok(!body.includes('<脚本>'));
  }
});

test('behaviorPages 场景名自身超长时仍可阅读后续各字段', () => {
  const scene = '🌃'.repeat(9_800);
  const pages = behaviorPages(snapshot({ pageBytes: 32_768, body: '## 行为对照\n- [真实观察] ' + scene + ' | 前 | 后 | 依据' }));
  const all = pages.map(({ body }) => body).join('');
  assert.equal(all.split('🌃').length - 1, 9_800);
  for (const { body } of pages) {
    assert.ok(Buffer.byteLength(body) <= 32_768);
    assert.ok(body.includes('场景 1 / 1'));
  }
  assert.ok(all.includes('依据'));
});

test('behaviorPages 单个 2MB 场景按字段拆分且开头末尾完整', () => {
  const huge = `开头标记${'甲'.repeat(700_000)}末尾标记`;
  const volumes = behaviorPages(
    snapshot({
      body: `## 行为对照\n- [真实观察] 超长场景 | ${huge} | 修改后结果 | A1 与 e2e/cloud-policy.test.ts`,
    }),
  );
  const html = volumes.map((volume) => volume.body).join('\n');

  assert.ok(volumes.length > 1);
  for (const volume of volumes) {
    assert.ok(Buffer.byteLength(volume.body) <= 1_900_000);
    assert.match(volume.body, /status-observed">真实观察/u);
  }
  assert.equal(html.split('甲').length - 1, 700_000);
  assert.equal(volumes.filter((volume) => volume.body.includes('开头标记')).length, 1);
  assert.equal(volumes.filter((volume) => volume.body.includes('末尾标记')).length, 1);
  assert.ok(html.includes('修改后结果'));
  assert.ok(html.includes('A1 与'));
  assert.ok(html.includes(`href="https://github.com/octo/dsh-reach/blob/${SHA}/e2e/cloud-policy.test.ts"`));
});
