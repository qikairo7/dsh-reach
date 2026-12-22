import test from 'node:test';
import assert from 'node:assert/strict';
import { collisionPage, collisionPages, findOverlaps, tourPage, tourVolumes } from '../../scripts/pr-artifacts/native-tour.ts';

const REPO = 'octo/dsh-reach';
const SHA = 'a'.repeat(40);
const PEER_SHA = 'c'.repeat(40);
const BASE = 'b'.repeat(40);

function file(filename, patch, previous) {
  return {
    filename,
    previous_filename: previous,
    status: previous ? 'renamed' : 'modified',
    additions: 1,
    deletions: 1,
    patch,
  };
}

function snapshot(overrides = {}) {
  return {
    repo: REPO,
    number: 24,
    sha: SHA,
    base: BASE,
    runId: 9001,
    attempt: 2,
    files: [],
    total: 0,
    title: '让并行改动可核对',
    body: '',
    target: 'main',
    checks: '[]',
    conclusion: 'success',
    ...overrides,
  };
}

function pull(number, headSha, overrides = {}) {
  return {
    number,
    state: 'open',
    head: { sha: headSha, repo: { full_name: REPO } },
    base: { sha: BASE, ref: 'main', repo: { full_name: REPO } },
    ...overrides,
  };
}

function apiFile(value, overrides = {}) {
  return {
    filename: value.filename,
    previous_filename: value.previous_filename,
    status: value.status,
    patch: value.patch,
    additions: value.additions,
    deletions: value.deletions,
    ...overrides,
  };
}

function manyFiles(count, prefix) {
  return Array.from({ length: count }, (_, index) => file(`${prefix}-${index}.ts`));
}

function api(files, peers = [], options = {}) {
  const normalize = (value, valueFiles) => ({ changed_files: valueFiles.length, ...value });
  const self = normalize(pull(24, SHA, options.self ?? {}), files);
  const list = [self, ...peers.map((peer) => normalize(peer, peer.files ?? []))];
  const calls = [];
  const read = (path) => {
    calls.push(path);
    if (path === 'pulls/24') return self;
    if (path.startsWith('pulls?')) return options.onList ? options.onList(list, calls) : list;
    const filesMatch = /^pulls\/(\d+)\/files\?per_page=100&page=(\d+)$/u.exec(path);
    if (filesMatch) {
      const number = Number(filesMatch[1]);
      const page = Number(filesMatch[2]);
      const selected = options.files?.[number] ?? (number === 24 ? files : (peers.find((peer) => peer.number === number)?.files ?? []));
      const pageValues = options.filePages?.[number]?.[page - 1];
      if (pageValues !== undefined) return pageValues;
      const offset = (page - 1) * 100;
      return selected.slice(offset, offset + 100).map((value) => apiFile(value, options.fileOverrides?.[number]));
    }
    const detailMatch = /^pulls\/(\d+)$/u.exec(path);
    if (detailMatch) {
      const number = Number(detailMatch[1]);
      return options.onDetail
        ? options.onDetail(
            number,
            list.find((peer) => peer.number === number),
          )
        : list.find((peer) => peer.number === number);
    }
    throw new Error(`Unexpected API path ${path}`);
  };
  return { read, calls };
}

function hrefs(html) {
  return [...html.matchAll(/\bhref="([^"]*)"/gu)].map((match) => match[1]);
}

function paths(html) {
  return [...html.matchAll(/\bdata-path="([^"]*)"/gu)].map((match) => match[1]);
}

test('tourPage 覆盖所有变更文件，沿功能链路分站，并把测试贴回相关站点', () => {
  const files = [
    file('src/settings.ts', '@@ -1 +1 @@\n-old\n+new'),
    file('src/routing.ts'),
    file('src/providers/firecrawl.ts'),
    file('src/clean.ts'),
    file('src/tools/wire.ts'),
    file('e2e/settings.test.ts'),
    file('e2e/routing.test.ts'),
    file('README.md'),
    file('.github/workflows/check.yml'),
    file('AGENTS.md'),
    file('misc.bin'),
  ];
  const html = tourPage(snapshot({ files, total: files.length, checks: 'check=success' }));
  const ids = ['settings', 'policy', 'provider', 'content', 'delivery', 'release', 'docs', 'other'];
  const positions = ids.map((id) => html.indexOf(`id="tour-station-${id}"`));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(
    positions,
    [...positions].sort((left, right) => left - right),
  );
  assert.deepEqual(paths(html).sort(), files.map((value) => value.filename).sort(), '每个文件只有一个 data-path');
  assert.equal(html.match(/<input type="checkbox" data-tour-check>/gu)?.length, files.length);
  const settings = html.slice(html.indexOf('id="tour-station-settings"'), html.indexOf('id="tour-station-policy"'));
  assert.match(settings, /相关测试：<a href="#tour-stop-\d+">e2e\/settings\.test\.ts/u);
  assert.doesNotMatch(settings, /data-path="e2e\/settings\.test\.ts"/u);
  assert.match(html, /id="tour-station-tests"[\s\S]*id="tour-stop-\d+" data-path="e2e\/settings\.test\.ts"/u);
  assert.match(html, /class="chip progress"/u);
  assert.match(html, new RegExp(`/ ${files.length} 已核对`), 'u');
  assert.match(html, /勾选只记录阅读进度，不表示审查通过/u);
  assert.doesNotMatch(html, /按项目数据流分站阅读/u);
  assert.match(html, /应核实：/u);
  assert.match(html, /class="flow"/u);
  assert.doesNotMatch(html, /<\/a><span class="arrow"/u, '箭头不能孤立在节点之后的行尾');
  assert.equal(html.match(/<span class="arrow"/gu)?.length, 8);
  assert.match(html, /<nav class="nav row"/u);
  assert.match(html, /^input#tour-filter-all:focus-visible~\.nav/mu);
  assert.doesNotMatch(html, /<script\b/u);
});

test('tourPage 关联多站的测试只计一次，各站只放链接', () => {
  const files = [
    file('src/settings.ts'),
    file('src/routing.ts'),
    file('e2e/both.test.ts', "@@ -1 +1 @@\n+import '../../src/settings.ts'\n+import '../../src/routing.ts'"),
  ];
  const html = tourPage(snapshot({ files, total: files.length }));
  assert.deepEqual(paths(html), ['src/settings.ts', 'src/routing.ts', 'e2e/both.test.ts']);
  assert.equal(html.match(/<input type="checkbox" data-tour-check>/gu)?.length, 3);
  for (const [from, to] of [
    ['settings', 'policy'],
    ['policy', 'tests'],
  ]) {
    const section = html.slice(html.indexOf('id="tour-station-' + from + '"'), html.indexOf('id="tour-station-' + to + '"'));
    assert.match(section, /相关测试：<a href="#tour-stop-3">e2e\/both\.test\.ts/u);
  }
  assert.match(
    html,
    /id="tour-stop-3"[\s\S]*?关联站点：<a href="#tour-station-settings">第 1 站<\/a>（patch 提到 src\/settings\.ts）、<a href="#tour-station-policy">第 2 站<\/a>/u,
  );
});

test('tourPage 把长路径、双引号、恶意文本当数据转义，并生成安全的源码链接', () => {
  const malicious = 'src/<img src=x onerror=alert(1)>"' + 'a'.repeat(300) + '.ts';
  const html = tourPage(
    snapshot({
      title: '</title><script>alert(1)</script>',
      files: [file(malicious, '@@ -1 +1 @@\n-old\n+<svg onload=alert(1)>')],
      total: 1,
    }),
  );
  assert.equal(paths(html).length, 1);
  assert.ok(paths(html)[0].includes('&lt;img'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&quot;' + 'a'.repeat(300) + '.ts'), '超长路径尾部必须完整可见');
  assert.doesNotMatch(html, /<img src=x|<svg onload=alert\(1\)>|<script>alert\(1\)<\/script>/u);
  assert.match(html, /overflow-wrap:anywhere/u);
  assert.match(html, /data-path="src\/&lt;img src=x onerror=alert\(1\)&gt;&quot;/u);
  assert.match(html, /connect-src 'none'/u);
  for (const href of hrefs(html)) {
    assert.ok(href.startsWith('#') || href.startsWith(`https://github.com/${REPO}/`), href);
  }
});

test('tourPage 快照不完整或记录无效时拒绝，不生成部分目录', () => {
  const files = [file('src/a.ts'), file('src/b.ts')];
  assert.throws(() => tourPage(snapshot({ files, total: 4 })), /快照文件清单不完整/u);
  assert.throws(() => tourPage(snapshot({ files: [{ ...file('') }], total: 1 })), /缺少路径/u);
  assert.throws(() => tourPage(snapshot({ files: [{ ...file('src/a.ts'), additions: -1 }], total: 1 })), /行数无效/u);
});

test('tourPage 为缺 patch 的文件保留完整 diff 定位', () => {
  const html = tourPage(snapshot({ files: [file('src/no-patch.ts')], total: 1 }));
  assert.ok(hrefs(html).includes(`https://github.com/${REPO}/pull/24/files`));
  assert.match(html, /未提供 patch/u);
  assert.doesNotMatch(html, /<pre class="diff"/u);
  assert.doesNotMatch(html, /上游提供的 patch 为空/u);
  assert.match(html, /watch/u);
});

test('tourPage 在文件 details 内完整显示安全转义的 patch 与增删底色', () => {
  const patch = [
    '@@ -1,2 +1,3 @@',
    ' context',
    '-<script>alert(1)</script>',
    '+中文😀 <img src=x onerror=alert(1)>',
    '+tail-完整尾部',
  ].join('\n');
  const s = snapshot({ files: [file('src/patch.ts', patch)], total: 1 });
  const html = tourPage(s);
  const start = html.indexOf('<details class="stop');
  const stop = html.slice(start, html.indexOf('</details>', start));
  assert.match(stop, /<pre class="diff" data-patch="full"><code>/u);
  assert.ok(stop.includes('@@ -1,2 +1,3 @@'));
  assert.ok(stop.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(stop.includes('+中文😀 &lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(stop.includes('+tail-完整尾部'));
  assert.equal((stop.match(/class="diff-line diff-add"/gu) ?? []).length, 2);
  assert.equal((stop.match(/class="diff-line diff-del"/gu) ?? []).length, 1);
  assert.match(stop, /class="diff-line diff-hunk"/u);
  assert.equal(paths(html).length, 1);
  assert.equal(html.match(/<input type="checkbox" data-tour-check>/gu)?.length, 1);
  assert.doesNotMatch(html, /<script\b|<img src=x/u);
  assert.match(html, /\.diff\{[^}]*font-family:var\(--font-mono\)/u);
  assert.match(html, /overflow-wrap:anywhere/u);
  assert.deepEqual(tourVolumes(s), [{ body: html }]);
});

test('tourVolumes 按关联测试分卷，每个测试链接只出现一次并指向完整文件', () => {
  const folder = ('&'.repeat(240) + '/').repeat(4);
  const tests = Array.from({ length: 460 }, (_, i) => file('e2e/' + folder + 'settings-' + i + '.test.ts', '+ok'));
  const files = [file('src/settings.ts', '+edit'), ...tests];
  const pages = tourVolumes(snapshot({ local: true, files, total: files.length }));
  const targets = [];
  for (const { body } of pages) {
    assert.ok(Buffer.byteLength(body) <= 2 * 1024 * 1024, '分卷必须给目录和导航留出空间');
    for (const match of body.matchAll(/href="(?:\.\/code-tour(?:-(\d+))?\.html)?#tour-stop-(\d+)">[^<]+settings-(\d+)\.test\.ts<\/a>/gu)) {
      const destination = match[0].includes('.html#') ? pages[Number(match[1] ?? 1) - 1].body : body;
      assert.ok(destination.includes('id="tour-stop-' + match[2] + '" data-path="'));
      assert.equal(Number(match[2]), Number(match[3]) + 2);
      targets.push(Number(match[3]));
    }
  }
  assert.deepEqual(
    targets,
    tests.map((_, i) => i),
  );
  assert.deepEqual(
    pages.flatMap(({ body }) => paths(body)),
    files.map(({ filename }) => filename.replaceAll('&', '&amp;')),
  );
});

test('tourVolumes 和 collisionPages 在小容量下仍保留深层路径、重命名与行范围', () => {
  const pageBytes = 31_744;
  const directory = 'src/' + '示例目录1234/'.repeat(150);
  const path = directory + 'new.ts';
  const previous = directory + 'old.ts';
  const text = '@@ -1 +1 @@\n-旧正文\n+' + '龘'.repeat(23_000) + '末尾';
  for (const patch of [text, undefined]) {
    const input = snapshot({ pageBytes, files: [file(path, patch, previous)], total: 1 });
    const parts = tourVolumes(input);
    const html = parts.map((part) => part.body).join('');
    assert.ok(parts.every((part) => Buffer.byteLength(part.body) <= pageBytes && part.body.isWellFormed()));
    assert.ok(html.includes(path) && html.includes(previous));
    assert.ok(html.includes('重命名'));
    if (patch) {
      const lines = Array.from(html.matchAll(/<span class="diff-line diff-[a-z]+">([\s\S]*?)<\/span>/gu), (m) => m[1]);
      assert.ok(lines.join('') === patch);
    } else assert.ok(html.includes('未提供 patch'));
    for (const lines of [[], [path + ':L7-13×L9-15']]) {
      const overlaps = [{ number: 25, sha: PEER_SHA, paths: [path], domains: ['routing'], lines }];
      const reports = collisionPages(input, overlaps);
      const result = reports.map(({ body }) => body).join('');
      assert.ok(reports.length && reports.every(({ body }) => Buffer.byteLength(body) <= pageBytes && body.isWellFormed()));
      assert.ok(result.includes(path) && result.includes(PEER_SHA));
      assert.ok(result.includes('#25'));
      if (lines.length) assert.ok(result.includes('L7-13') && result.includes('L9-15'));
    }
  }
});

test('tourVolumes 按自然行连续分卷，长补丁首尾和每卷唯一路径完整', () => {
  const lines = Array.from({ length: 4000 }, (_, index) => `+第${index}行-${'甲'.repeat(180)}-尾${index}`);
  const patch = ['@@ -0,0 +1,4000 @@', ...lines].join('\n');
  const volumes = tourVolumes(snapshot({ files: [file('src/patch.ts', patch)], total: 1 }));
  assert.ok(volumes.length >= 2);
  const all = volumes.map((volume) => volume.body).join('\n');
  for (const volume of volumes) {
    assert.ok(Buffer.byteLength(volume.body) <= 1_900_000);
    assert.deepEqual(paths(volume.body), ['src/patch.ts'], '续卷仍对应同一路径且同卷不重复');
  }
  assert.equal((all.match(/\+第\d+行-/gu) ?? []).length, 4000);
  assert.equal((all.match(/class="diff-line diff-add"/gu) ?? []).length, 4000);
  assert.ok(all.includes('+第0行-'));
  assert.ok(all.includes('+第1999行-'));
  assert.ok(volumes.at(-1).body.includes('-尾3999'));
  assert.equal((all.match(/data-path="/gu) ?? []).length, volumes.length);
});

test('tourVolumes 对超长单行按 Unicode 连续拆分，脚本与非 ASCII 不丢', () => {
  const patch = `+<script>alert(1)</script>${'汉😀'.repeat(500_000)}尾部完整`;
  const volumes = tourVolumes(snapshot({ files: [file('src/huge.ts', patch)], total: 1 }));
  assert.ok(volumes.length >= 2);
  const all = volumes.map((volume) => volume.body).join('\n');
  for (const volume of volumes) {
    assert.ok(Buffer.byteLength(volume.body) <= 1_900_000);
    assert.deepEqual(paths(volume.body), ['src/huge.ts']);
    assert.equal(volume.body.match(/data-path="/gu)?.length, 1);
    assert.match(volume.body, /class="diff-line diff-add"/u);
  }
  assert.equal((all.match(/汉/gu) ?? []).length, 500_000);
  assert.equal((all.match(/😀/gu) ?? []).length, 500_000);
  assert.equal((all.match(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/gu) ?? []).length, 1);
  assert.ok(volumes.at(-1).body.includes('尾部完整'));
  assert.doesNotMatch(all, /<script\b/u);
});

test('tourVolumes 覆盖 3000 个中文长路径文件，本卷计数与跨卷链接可达', () => {
  const files = Array.from({ length: 3000 }, (_, index) =>
    file(`src/中文目录/第${index}站/${'很长路径用于核对换行与完整性'.repeat(4)}-${index}.ts`, `@@ -1 +1 @@\n-old\n+new-${index}`),
  );
  for (let index = 1; index < 1500; index += 1) {
    files[index] = file(
      `src/client/第${index}站/${'很长路径用于核对换行与完整性'.repeat(4)}-${index}.ts`,
      `@@ -1 +1 @@\n-old\n+new-${index}`,
    );
  }
  files[0] = file('src/settings.ts');
  files[2998] = file(files[2998].filename);
  files[2999] = file('e2e/both.test.ts', "@@ -1 +1 @@\n-old\n+import '../../src/settings.ts' // new-2999");
  const s = snapshot({ files, total: files.length });
  const volumes = tourVolumes(s);
  assert.ok(volumes.length >= 2);
  const all = volumes.map((volume) => volume.body).join('\n');
  for (const volume of volumes) {
    assert.ok(Buffer.byteLength(volume.body) <= 1_900_000);
    const watch = volume.body.match(/需注意 <span>(\d+)<\/span>/u)?.[1];
    assert.equal(watch, String(volume.body.match(/class="stop watch"/gu)?.length ?? 0), '需注意使用本卷实际数');
    const ids = new Set([...volume.body.matchAll(/\bid="([^"]+)"/gu)].map((match) => match[1]));
    for (const match of volume.body.matchAll(/\bhref="#(tour-(?:stop|station)-[^"]+)"/gu)) {
      assert.ok(ids.has(match[1]), `同卷锚点 #${match[1]} 必须存在`);
    }
  }
  assert.equal(paths(all).length, 3000);
  assert.equal(new Set(paths(all)).size, 3000);
  assert.equal((all.match(/<input type="checkbox" data-tour-check>/gu) ?? []).length, 3000);
  assert.ok(volumes[0].body.includes('src/settings.ts'));
  const testVolume = volumes.find((volume) => paths(volume.body).includes('e2e/both.test.ts'));
  assert.ok(testVolume);
  assert.notEqual(testVolume, volumes[0]);
  assert.ok(testVolume.body.includes('new-2999'));
  assert.ok(volumes.at(-1).body.includes(files[2998].filename));
  assert.match(all, /见第 \d+ 卷/u);

  const localVolumes = tourVolumes({ ...s, local: true });
  assert.ok(localVolumes.length === volumes.length);
  for (const [index, volume] of localVolumes.entries()) {
    for (const match of volume.body.matchAll(/\bhref="(\.\/code-tour(?:-\d+)?\.html)#(tour-[^"]+)"/gu)) {
      const volumeNumber = /code-tour-(\d+)\.html/u.exec(match[1])?.[1] ?? '1';
      const target = localVolumes[Number(volumeNumber) - 1];
      assert.ok(target, `第 ${index + 1} 卷链接到不存在的 ${match[1]}`);
      const targetIds = new Set([...target.body.matchAll(/\bid="([^"]+)"/gu)].map((item) => item[1]));
      assert.ok(targetIds.has(match[2]), `跨卷锚点 ${match[1]}#${match[2]} 必须存在`);
    }
  }
  assert.match(localVolumes.map((volume) => volume.body).join('\n'), /href="\.\/code-tour(?:-\d+)?\.html#tour-/u);
});

test('tourPage 对 Git tree 还原且行数未知的文件不写 +0/-0', () => {
  const restored = { ...file('src/tree-only.ts'), additions: 0, deletions: 0, countsKnown: false };
  const html = tourPage(snapshot({ files: [restored], total: 1 }));
  assert.doesNotMatch(html, /\+0 −0/u);
  assert.ok(hrefs(html).includes(`https://github.com/${REPO}/pull/24/files`));
  assert.equal(paths(html).length, 1);
});

test('tourPage 与 collisionPage 的样式没有行首井号选择器，避免被 YAML 当注释', () => {
  const files = [file('src/routing.ts', '@@ -1,2 +1,2 @@\n-old\n+new')];
  const pages = [
    tourPage(snapshot({ files, total: 1 })),
    collisionPage(snapshot({ files, total: 1 }), [{ number: 25, sha: PEER_SHA, paths: ['src/routing.ts'], domains: [], lines: [] }]),
  ];
  for (const html of pages) {
    const style = /<style>([\s\S]*?)<\/style>/u.exec(html)?.[1] ?? '';
    assert.doesNotMatch(style, /^#.*filter/mu);
    assert.match(style, /^input#tour-filter-all:checked/mu);
    assert.match(style, /^input#collision-filter-textual:checked/mu);
    assert.match(style, /\.tour>\.tour\{width:100%;min-width:0;margin:0\}/u);
    assert.match(style, /\.tour-table\{[^}]*table-layout:fixed/u);
  }
});

test('findOverlaps 在查询参数里严格编码目标分支，保留分支名原文', () => {
  const target = "release/(v1)!'中";
  const mine = pull(24, SHA, { changed_files: 0, base: { sha: BASE, ref: target, repo: { full_name: REPO } } });
  const paths = [];
  const result = findOverlaps(snapshot({ target }), (path) => {
    if (path === 'pulls/24') return mine;
    if (path.startsWith('pulls/24/files?')) return [];
    paths.push(path);
    return [mine];
  });
  const expected = 'pulls?state=open&base=release%2F%28v1%29%21%27%E4%B8%AD&per_page=100&page=1';
  assert.deepEqual(paths, [expected, expected]);
  assert.deepEqual(result, []);
});

test('findOverlaps 比较同仓同目标分支，排除自己与 fork，读取两遍列表和一次 PR 详情', () => {
  const files = [file('src/routing.ts', '@@ -1,3 +1,3 @@\n-old\n+new')];
  const peers = [
    { ...pull(25, PEER_SHA), files: [file('src/routing.ts', '@@ -2,3 +2,3 @@\n-old\n+new')] },
    { ...pull(26, 'd'.repeat(40)), head: { sha: 'd'.repeat(40), repo: { full_name: 'fork/dsh-reach' } }, files: [file('src/routing.ts')] },
    { ...pull(27, 'e'.repeat(40)), base: { sha: BASE, ref: 'release', repo: { full_name: REPO } }, files: [file('src/routing.ts')] },
  ];
  const { read, calls } = api(files, peers, { onList: (list) => list.filter((peer) => peer.base.ref === 'main') });
  const overlaps = findOverlaps(snapshot({ files, total: 1 }), read);
  assert.deepEqual(overlaps, [{ number: 25, sha: PEER_SHA, paths: ['src/routing.ts'], domains: [], lines: ['src/routing.ts:L1-3×L2-4'] }]);
  assert.equal(calls.filter((path) => path.startsWith('pulls?')).length, 2);
  assert.ok(calls.includes('pulls/25'));
  assert.ok(calls.includes('pulls/25/files?per_page=100&page=1'));
  assert.ok(!calls.includes('pulls/26/files?per_page=100&page=1'));
  for (const path of calls) {
    assert.match(path, /^pulls(?:[?/]|$)/u);
    assert.ok(!path.startsWith('https:'));
  }
});

test('findOverlaps 兼顾旧名与新名，并分别记录共有路径与可靠基线行范围', () => {
  const files = [file('src/new.ts', '@@ -1,2 +1,2 @@\n-old\n+new', 'src/old.ts')];
  const peers = [{ ...pull(25, PEER_SHA), files: [file('src/old.ts', '@@ -1,2 +1,2 @@\n-old\n+new')] }];
  const overlaps = findOverlaps(snapshot({ files, total: 1 }), api(files, peers).read);
  assert.equal(overlaps.length, 1);
  assert.deepEqual(overlaps[0].paths, ['src/new.ts', 'src/old.ts']);
  assert.deepEqual(overlaps[0].lines, ['src/old.ts:L1-2×L1-2']);
});

test('findOverlaps 推断功能域依赖，纯文档与泛目录不算语义风险', () => {
  const files = [file('src/routingPolicy.ts'), file('src/credentials.ts'), file('src/clean.ts'), file('.github/workflows/check.yml')];
  const peers = [
    {
      ...pull(25, PEER_SHA),
      files: [file('src/routing.ts'), file('src/keyring.ts'), file('src/summarize.ts'), file('.github/workflows/publish.yml')],
    },
    { ...pull(26, 'd'.repeat(40)), files: [file('README.md'), file('misc.bin')] },
  ];
  const overlaps = findOverlaps(snapshot({ files, total: files.length }), api(files, peers).read);
  assert.equal(overlaps.length, 1);
  assert.deepEqual(overlaps[0].paths, []);
  assert.deepEqual(overlaps[0].domains, ['settings', 'policy', 'content', 'release']);
});

test('Issue 模板归入文档，不会和工作流产生功能域重合', () => {
  const files = [file('.github/workflows/check.yml'), file('src/routing.ts')];
  const template = [file('.github/ISSUE_TEMPLATE/bug.yml')];
  const other = [{ ...pull(25, PEER_SHA), files: template }];
  assert.deepEqual(findOverlaps(snapshot({ files, total: 2 }), api(files, other).read), []);
  const html = tourPage(snapshot({ files: template, total: 1 }));
  assert.match(html, /id="tour-station-docs"/u);
  assert.doesNotMatch(html, /id="tour-station-release"/u);
});

test('仅文档与泛目录改动不产生语义误报', () => {
  const files = [
    file('docs/GUIDE.md'),
    file('README.md'),
    file('.github/PULL_REQUEST_TEMPLATE.md'),
    file('e2e/fixtures/case.json'),
    file('assets/acceptance/17-before.png'),
    file('misc.bin'),
    file('notes.txt'),
  ];
  const peers = [
    {
      ...pull(25, PEER_SHA),
      files: [
        file('docs/CONFIGURATION.md'),
        file('.github/ISSUE_TEMPLATE/bug.yml'),
        file('e2e/fixtures/other.json'),
        file('assets/acceptance/17-after.png'),
        file('LICENSE'),
      ],
    },
    { ...pull(26, 'd'.repeat(40)), files: [file('docs/requirements/SAFETY.md')] },
  ];
  assert.deepEqual(findOverlaps(snapshot({ files, total: files.length }), api(files, peers).read), []);
});

test('findOverlaps 对无 patch、无 hunk 和不同基线显式标为未比较', () => {
  const files = [file('src/routing.ts'), file('src/clean.ts', '@@ -1 +1 @@\n-old\n+new')];
  const peers = [
    {
      ...pull(25, PEER_SHA),
      files: [file('src/routing.ts', '@@ -1 +1 @@\n-old\n+new'), file('src/clean.ts', 'no hunk')],
    },
    {
      ...pull(26, 'd'.repeat(40)),
      base: { sha: 'f'.repeat(40), ref: 'main', repo: { full_name: REPO } },
      files: [file('src/clean.ts', '@@ -1 +1 @@\n-old\n+new')],
    },
  ];
  const overlaps = findOverlaps(snapshot({ files, total: files.length }), api(files, peers).read);
  assert.equal(overlaps.length, 2);
  assert.ok(overlaps[0].lines.includes('src/routing.ts:未比较（缺少 patch）'));
  assert.ok(overlaps[0].lines.includes('src/clean.ts:未比较（patch 无 hunk）'));
  assert.ok(overlaps[1].lines.includes('src/clean.ts:未比较（基线不同）'));
});

test('findOverlaps 在身份、文件、快照或列表漂移时拒绝', () => {
  const files = [file('src/routing.ts')];
  assert.throws(() => findOverlaps(snapshot({ files, total: 1 }), api(files, [], { self: { state: 'closed' } }).read), /身份与快照不一致/u);
  assert.throws(
    () =>
      findOverlaps(
        snapshot({ files, total: 1 }),
        api(files, [], { self: { base: { sha: BASE, ref: 'dev', repo: { full_name: REPO } } } }).read,
      ),
    /身份与快照不一致/u,
  );
  assert.throws(
    () =>
      findOverlaps(
        snapshot({ files, total: 1 }),
        api(files, [], {
          onList: (list, calls) => (calls.filter((path) => path.startsWith('pulls?')).length === 2 ? [] : list),
        }).read,
      ),
    /发生变化/u,
  );
  assert.throws(
    () =>
      findOverlaps(
        snapshot({ files, total: 1 }),
        api(files, [{ ...pull(25, PEER_SHA), files: [] }], { onDetail: (number) => pull(number, number === 24 ? SHA : 'e'.repeat(40)) })
          .read,
      ),
    /发生变化/u,
  );
  assert.throws(
    () => findOverlaps(snapshot({ files, total: 1 }), api(files, [], { fileOverrides: { 24: { filename: 'src/other.ts' } } }).read),
    /快照不一致/u,
  );
  assert.throws(() => findOverlaps(snapshot({ files, total: 2 }), api(files).read), /快照文件清单不完整/u);
  assert.throws(() => findOverlaps(snapshot({ files, total: 1, sha: 'bad' }), api(files).read), /提交/u);
});

test('findOverlaps 拒绝快照生成后已前进的目标提交', () => {
  const files = [file('src/routing.ts')];
  const current = snapshot({ files, total: 1 });
  const updated = { sha: 'e'.repeat(40), ref: 'main', repo: { full_name: REPO } };
  assert.throws(() => findOverlaps(current, api(files, [], { self: { base: updated } }).read), /身份与快照不一致/u);
  assert.throws(() => findOverlaps(current, api(files, [], { onList: ([self]) => [{ ...self, base: updated }] }).read), /发生变化/u);
});

test('findOverlaps 不把第二页缺少的文件视为没有交集', () => {
  const files = [file('src/routing.ts')];
  const other = [...manyFiles(100, 'src/example'), ...files];
  const peer = [{ ...pull(25, PEER_SHA), files: other }];
  const first = other.slice(0, 100).map((item) => apiFile(item));
  const fetch = (last) => api(files, peer, { filePages: { 25: [first, last] } }).read;
  const current = snapshot({ files, total: 1 });
  assert.deepEqual(findOverlaps(current, fetch([apiFile(files[0])]))[0].paths, ['src/routing.ts']);
  assert.throws(() => findOverlaps(current, fetch([])), /文件数量/u);
  assert.throws(() => findOverlaps(current, fetch([first[0]])), /重复/u);
});

test('findOverlaps 在 100、300、3000 整页边界按 changed_files 收口且不取多余页', () => {
  for (const size of [100, 300, 3000]) {
    const files = manyFiles(size, 'src/file');
    const peers = [{ ...pull(25, PEER_SHA), files: manyFiles(size, 'src/peer') }];
    const { read, calls } = api(files, peers);
    assert.deepEqual(findOverlaps(snapshot({ files, total: size }), read), []);
    const maxPage = size / 100;
    assert.ok(calls.includes(`pulls/24/files?per_page=100&page=${maxPage}`));
    assert.ok(!calls.includes(`pulls/24/files?per_page=100&page=${maxPage + 1}`));
    assert.ok(!calls.includes(`pulls/25/files?per_page=100&page=${maxPage + 1}`));
  }
  const files = manyFiles(3000, 'src/file');
  const peers = [{ ...pull(25, PEER_SHA, { changed_files: 3001 }), files: manyFiles(3000, 'src/peer') }];
  assert.throws(() => findOverlaps(snapshot({ files, total: 3000 }), api(files, peers).read), /超过 3000 个/u);
});

test('findOverlaps 不限制并行 PR 数量，但列表分页重复时拒绝', () => {
  const files = [file('src/routing.ts')];
  const flood = Array.from({ length: 100 }, (_, index) => pull(1000 + index, PEER_SHA));
  assert.throws(() => findOverlaps(snapshot({ files, total: 1 }), api(files, [], { onList: () => flood }).read), /页重复/u);

  const many = Array.from({ length: 60 }, (_, index) => ({ ...pull(30 + index, PEER_SHA), files: [file(`src/peer-${index}.ts`)] }));
  const { read, calls } = api(files, many);
  assert.deepEqual(findOverlaps(snapshot({ files, total: 1 }), read), []);
  assert.equal(calls.filter((path) => /^pulls\/\d+$/u.test(path)).length, 61);
});

test('findOverlaps 对超过 3000 文件的 PR 使用 Git tree 还原清单', () => {
  const selfFiles = [...manyFiles(3000, 'src/self'), file('src/shared.ts', '@@ -1,2 +1,2 @@\n-old\n+new')];
  const peerFiles = [
    ...manyFiles(3000, 'src/peer'),
    file('src/shared.ts', '@@ -1,2 +1,2 @@\n-old\n+new'),
    file('src/extra.ts'),
    file('src/more.ts'),
    file('src/last.ts'),
    file('src/final.ts'),
  ];
  const peers = [{ ...pull(25, PEER_SHA, { changed_files: 3005 }), files: [] }];
  const { read, calls } = api(selfFiles, peers);
  const largeFiles = (number, base, head) => {
    assert.equal(number, 25);
    assert.equal(base, BASE);
    assert.equal(head, PEER_SHA);
    return peerFiles;
  };
  const overlaps = findOverlaps(snapshot({ files: selfFiles, total: selfFiles.length }), read, largeFiles);
  assert.equal(overlaps.length, 1);
  assert.deepEqual(overlaps[0].paths, ['src/shared.ts']);
  assert.deepEqual(overlaps[0].lines, ['src/shared.ts:L1-2×L1-2']);
  assert.ok(!calls.some((path) => path.startsWith('pulls/24/files?')), '本 PR 超过 3000 文件时不再读普通 API');
  assert.ok(!calls.some((path) => path.startsWith('pulls/25/files?')), '关联 PR 超过 3000 文件时不再读普通 API');

  assert.throws(() => findOverlaps(snapshot({ files: selfFiles, total: selfFiles.length }), read), /未提供 Git tree 还原/u);
  assert.throws(
    () => findOverlaps(snapshot({ files: selfFiles, total: selfFiles.length }), read, () => peerFiles.slice(0, 3004)),
    /还原的文件数量 3004 与 changed_files 3005 不一致/u,
  );
});

test('跨过文件列表边界的重命名按旧新路径完整核对，既保留交集又拒绝无法解释的偏差', () => {
  const prefix = manyFiles(3000, 'docs/note');
  const moved = [
    { ...file('src/old.ts'), status: 'removed', countsKnown: false },
    { ...file('src/new.ts'), status: 'added', countsKnown: false },
  ];
  const restored = [...prefix, ...moved];
  const small = [file('src/new.ts'), file('src/old.ts')];
  const peer = (files, changed_files) => ({ ...pull(25, PEER_SHA, { changed_files }), files });
  const self = (files) => snapshot({ files, total: files.length });
  const own = api(restored, [peer(small, 2)], { self: { changed_files: 3001 } });
  const other = api(small, [peer([], 3001)]);
  for (const matches of [findOverlaps(self(restored), own.read), findOverlaps(self(small), other.read, () => restored)]) {
    assert.deepEqual(
      matches.map((item) => item.paths),
      [['src/new.ts', 'src/old.ts']],
    );
  }
  for (const invalid of [
    prefix,
    [...prefix, moved[0], moved[0]],
    [...prefix, moved[0], file('src/other.ts')],
    [...restored, file('src/extra.ts')],
  ]) {
    assert.throws(() => findOverlaps(self(small), other.read, () => invalid), /还原的文件/u);
  }
});

test('collisionPage 区分事实、推断、建议与限制，并提供证据链接', () => {
  const files = [file('src/routing.ts', '@@ -1,3 +1,3 @@\n-old\n+new')];
  const html = collisionPage(snapshot({ files, total: 1 }), [
    { number: 25, sha: PEER_SHA, paths: ['src/routing.ts'], domains: ['policy'], lines: ['src/routing.ts:L1-3×L2-4'] },
  ]);
  assert.match(html, /共有路径（事实）/u);
  assert.match(html, /功能域（推断）/u);
  assert.match(html, /行范围相交/u);
  assert.match(html, /先对齐两处意图/u);
  assert.match(html, /不等于 Git 一定冲突/u);
  assert.match(html, /本页不执行任何 PR 代码/u);
  assert.match(html, /快照局限/u);
  assert.match(html, /class="graph-node subject"/u);
  assert.match(html, /href="#pair-25"/u);
  assert.match(html, /data-kinds="textual semantic shared"/u);
  assert.ok(hrefs(html).includes(`https://github.com/${REPO}/pull/25`));
  assert.ok(hrefs(html).includes(`https://github.com/${REPO}/blob/${BASE}/src/routing.ts#L1-L3`));
  assert.ok(hrefs(html).includes(`https://github.com/${REPO}/commit/${PEER_SHA}`));
  assert.match(html, new RegExp(`title="${PEER_SHA}" aria-label="提交 ${PEER_SHA}"`, 'u'));
  assert.ok(html.includes(`>${PEER_SHA.slice(0, 7)}</code></a>`));
  assert.doesNotMatch(html, new RegExp(`<code>${PEER_SHA}</code>`, 'u'));
  assert.match(html, /class="table-wrap" tabindex="0" role="region" aria-label="重合总表，可横向滚动"/u);
  assert.match(
    html,
    /<colgroup><col class="col-pr"><col class="col-status"><col class="col-path"><col class="col-lines"><col class="col-domains"><col class="col-advice"><\/colgroup>/u,
  );
  assert.match(html, /data-path="src\/routing.ts"/u);
});

test('collisionPage 为纯文档、未比较和空快照给出不同建议', () => {
  const docs = collisionPage(snapshot(), [{ number: 25, sha: PEER_SHA, paths: ['README.md'], domains: [], lines: ['README.md:无相交'] }]);
  assert.match(docs, /只有文档路径重合/u);
  assert.match(docs, /共有文件/u);

  const missing = collisionPage(snapshot(), [
    { number: 26, sha: PEER_SHA, paths: ['src/routing.ts'], domains: [], lines: ['src/routing.ts:未比较（缺少 patch）'] },
  ]);
  assert.match(missing, /没有可比的行范围/u);
  assert.match(missing, /共有路径（事实）/u);
  assert.ok(hrefs(missing).includes(`https://github.com/${REPO}/pull/26/files`));

  const empty = collisionPage(snapshot(), []);
  assert.match(empty, /没有发现/u);
  assert.match(empty, /没有并行 PR/u);
  assert.doesNotMatch(empty, /class="tour-table"/u);
});

test('collisionPage 列出全部相交且尾部完整，不截断恶意输入', () => {
  const html = collisionPage(snapshot(), [
    {
      number: 25,
      sha: PEER_SHA,
      paths: ['src/routing.ts'],
      domains: [],
      lines: ['src/routing.ts:L1-2×L2-3', 'src/routing.ts:L10-11×L12-13', 'src/routing.ts:L20-21×L22-23'],
    },
  ]);
  assert.equal(html.match(/本 PR L\d+-\d+，对方 L\d+-\d+/gu)?.length, 3);
  assert.ok(html.includes('本 PR L20-21，对方 L22-23'));

  const malicious = 'src/<img src=x onerror=alert(1)>"&\'-' + 'z'.repeat(400) + '.ts';
  const hostile = collisionPage(snapshot({ title: '</title><script>alert(1)</script>' }), [
    {
      number: 25,
      sha: PEER_SHA,
      paths: [malicious],
      domains: ['<svg onload=alert(1)>'],
      lines: [`${malicious}:L1×L1`, `${malicious}:未比较（<script>alert(1)</script>）`],
    },
  ]);
  assert.doesNotMatch(hostile, /<img src=x|<svg onload=alert\(1\)>|<script>alert\(1\)<\/script>/u);
  assert.ok(
    hostile.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&amp;&#39;-' + 'z'.repeat(400) + '.ts'),
    '恶意路径尾部必须完整转义出现',
  );
  assert.ok(hostile.includes('&lt;svg onload=alert(1)&gt;'));
  assert.ok(hostile.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.doesNotMatch(hostile, /<script\b/u);
  for (const href of hrefs(hostile)) {
    assert.ok(href.startsWith('#') || href.startsWith(`https://github.com/${REPO}/`), href);
  }
});

test('collisionPage 拒绝无效重合记录，不生成部分报告', () => {
  assert.throws(() => collisionPage(snapshot(), [{ number: 0, sha: PEER_SHA, paths: [], domains: [], lines: [] }]), /重合记录无效/u);
});

const BUDGET = 1_900_000;

test('collisionPages 按并行 PR 与路径分卷，3000 项中文长路径每页不超预算且尾条完整', () => {
  const files = Array.from({ length: 3000 }, (_, index) => ({
    filename: `src/中文目录/第${index}站-配置与凭据/${'很长的文件名用于核对换行与完整性'.repeat(3)}-${index}.ts`,
    status: 'modified',
    additions: 1,
    deletions: 1,
  }));
  const pathList = files.map((file) => file.filename);
  const lines = pathList.map((path) => `${path}:L1-2×L3-4`);
  const peer = { number: 25, sha: PEER_SHA, paths: pathList, domains: ['settings'], lines };
  const volumes = collisionPages(snapshot({ files, total: files.length }), [peer]);
  assert.ok(volumes.length >= 2);
  const all = volumes.map((volume) => volume.body).join('\n');
  for (const volume of volumes) {
    assert.ok(Buffer.byteLength(volume.body) <= BUDGET, `第 ${volumes.indexOf(volume) + 1} 卷超过预算`);
    assert.ok(volume.body.includes('PR #25'));
  }
  assert.equal(pathList.length, 3000);
  assert.equal((all.match(/data-path="/gu) ?? []).length, 3000, '每个路径只出现一次');
  assert.equal(new Set(paths(all)).size, 3000);
  assert.equal((all.match(/本 PR L1-2，对方 L3-4/gu) ?? []).length, 3000, '每条行交集只出现一次');
  assert.ok(volumes[0].body.includes('src/中文目录/第0站-配置与凭据/'));
  assert.ok(volumes.at(-1).body.includes('-2999.ts'));
  assert.ok(volumes.at(-1).body.includes('本卷只列 PR #25 的'), '分卷页说明本卷范围');
});

test('collisionPages 对单路径海量行交集继续按行分卷，首尾与总数不丢', () => {
  const path = 'src/pnpm-lock.yaml';
  const lines = Array.from({ length: 30_000 }, (_, index) => `${path}:L${index + 1}-${index + 2}×L${index + 3}-${index + 4}`);
  const volumes = collisionPages(snapshot(), [{ number: 25, sha: PEER_SHA, paths: [path], domains: [], lines }]);
  assert.ok(volumes.length >= 2);
  const all = volumes.map((volume) => volume.body).join('\n');
  for (const volume of volumes) assert.ok(Buffer.byteLength(volume.body) <= BUDGET);
  for (const index of [0, 1, 14_999, 29_998, 29_999]) {
    assert.ok(all.includes(`本 PR L${index + 1}-${index + 2}，对方 L${index + 3}-${index + 4}`), `第 ${index + 1} 条丢失`);
  }
  assert.equal((all.match(/本 PR L\d+-\d+，对方 L\d+-\d+/gu) ?? []).length, 30_000);
  assert.equal((all.match(/data-path="src\/pnpm-lock\.yaml"/gu) ?? []).length, volumes.length, '每卷只列本路径一次');
});

test('collisionPages 对超长单条记录按 Unicode 拆分，不抛错不丢字符', () => {
  const path = 'src/huge.ts';
  const line = `${path}:未比较（${'汉'.repeat(2_000_000)}）`;
  const volumes = collisionPages(snapshot(), [{ number: 25, sha: PEER_SHA, paths: [path], domains: [], lines: [line] }]);
  assert.ok(volumes.length >= 2);
  const all = volumes.map((volume) => volume.body).join('\n');
  for (const volume of volumes) assert.ok(Buffer.byteLength(volume.body) <= BUDGET);
  assert.equal((all.match(/汉/gu) ?? []).length, 2_000_000, '拆分后的字符总数与原文一致');
  assert.ok(volumes[0].body.includes('按 Unicode 拆分'));
});
