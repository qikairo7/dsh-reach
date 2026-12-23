import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Script } from 'node:vm';
import { PNG } from 'pngjs';
import { compileRenderer, compilePrArtifacts } from '../../config/build-pr-artifacts.ts';

const repo = { id: 1495172634, full_name: 'qikairo7/dsh-reach' };
const sha = 'a'.repeat(40);
const base = 'b'.repeat(40);
const bot = { login: 'github-actions[bot]' };
const root = 'https://github.com/' + repo.full_name;
const path = 'pulls/42';
const runs = 'actions/workflows/check.yml/runs?event=pull_request&head_sha=' + sha + '&per_page=100';
const ui = runs.replace('check.yml', 'ui-smoke.yml');
const jobs = 'actions/runs/420/attempts/2/jobs?per_page=100';
const checks = 'commits/' + sha + '/check-runs?per_page=100';
const detail = (number) => path + '/artifacts/' + number + '?per_page=1';
const versions = path + '/artifacts?per_page=4&page=';
const testUrl = new URL('../../scripts/pr-artifacts/native-review.ts', import.meta.url);
const reviewSource = await readFile(new URL('../../scripts/pr-artifacts/review.mjs', import.meta.url), 'utf8');
const workflowSource = await readFile(new URL('../../config/pr-artifacts.ts', import.meta.url), 'utf8');
const script = new Script(await compilePrArtifacts(workflowSource));
const bundle = await compileRenderer();

function check(name, id, run) {
  const codeql = name === 'CodeQL';
  const app = codeql ? { id: 57789, slug: 'github-advanced-security' } : { id: 15368, slug: 'github-actions' };
  const details_url = codeql ? root + '/runs/' + id : root + '/actions/runs/' + run + '/job/' + id;
  return { name, id, details_url, app, head_sha: sha, status: 'completed', conclusion: 'success' };
}

function fixture(files = ['src/routes.ts'], withImages = false, withPeer = false) {
  const link = { number: 42, head: { repo, sha }, base: { repo, sha: base, ref: 'main' } };
  const title = '更新接口 <script>throw 1</script>';
  const images = ['assets/acceptance/before.png', 'assets/acceptance/after.png'];
  const all = withImages ? [...files, ...images] : files;
  const changed = all.map((filename) => ({
    filename,
    status: 'modified',
    additions: 1,
    deletions: 2,
    patch: '@@ -12,2 +12 @@\n-a\n-b\n+c',
  }));
  const data = {};
  let body =
    'Closes #24\n## 变更\n完整显示 & 核对。\n## 验收证据\n- [x] A1 两次检查的结果为 12 条\n## 行为对照\n- [离线测试] 读取 | 旧 | 新 | e2e/test.ts\n';
  if (withImages)
    for (const [i, name] of images.entries()) {
      const png = new PNG({ width: 1024, height: 600 });
      png.data.fill(255);
      png.data[0] = i;
      const bytes = PNG.sync.write(png);
      data['contents/' + name + '?ref=' + sha] = {
        type: 'file',
        path: name,
        size: bytes.length,
        content: bytes.toString('base64'),
        encoding: 'base64',
      };
      body += '![' + (i ? '变更后' : '变更前') + '](https://raw.githubusercontent.com/' + repo.full_name + '/' + sha + '/' + name + ')\n';
    }
  const pull = { ...link, state: 'open', title, body, changed_files: all.length };
  const event = {
    event: 'pull_request',
    repository: repo,
    head_repository: repo,
    head_sha: sha,
    pull_requests: [link],
    status: 'completed',
    conclusion: 'success',
    id: 420,
    run_attempt: 2,
    path: '.github/workflows/check.yml',
  };
  const steps = [
    'Check commit messages and PR title',
    'Check AEL contracts',
    'Vet AEL specification',
    'Check Lean proof',
    'Run pnpm check',
    'Run pnpm e2e',
    'E2E summary 30/30/30',
    'Audit contracts',
    'Preview the release plan',
    'Generate the release preview',
  ].map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-12-21T10:01:02Z',
    completed_at: '2026-12-21T10:01:06Z',
  }));
  const job = { id: 701, head_sha: sha, run_id: 420, run_attempt: 2, status: 'completed', conclusion: 'success', name: 'check', steps };
  const verification = [
    check('check', 701, 420),
    check('Analyze (actions)', 702, 421),
    check('Analyze (javascript-typescript)', 703, 421),
    check('CodeQL', 704),
    check('agent-e2e', 706, 423),
  ];
  if (withImages) verification.push(check('ui-smoke', 705, 422));
  data[checks] = { total_count: verification.length, check_runs: verification };
  data[path] = pull;
  data[runs] = { total_count: 1, workflow_runs: [event] };
  data[ui] = withImages
    ? { total_count: 1, workflow_runs: [{ ...event, id: 422, path: '.github/workflows/ui-smoke.yml' }] }
    : { total_count: 0, workflow_runs: [] };
  data[jobs] = { total_count: 1, jobs: [job] };
  for (let i = 0; i < all.length; i += 100) data[path + '/files?per_page=100&page=' + (1 + i / 100)] = changed.slice(i, i + 100);
  const open = [pull];
  if (withPeer) {
    const other = { ...pull, number: 71, head: { repo, sha: 'c'.repeat(40) }, changed_files: 1 };
    data['pulls/71'] = other;
    data['pulls/71/files?per_page=100&page=1'] = [changed[0]];
    open.push(other);
  }
  data['pulls?state=open&base=main&per_page=100&page=1'] = open;
  return data;
}
function publish(data, beforePut, delay = () => {}, backup = new Map()) {
  const writes = [];
  const seen = [];
  const realRequire = createRequire(import.meta.url);
  const event = (data[runs + '&page=2'] ?? data[runs]).workflow_runs[0];
  const module = { exports: {} };
  const load = new Script('(function(require,module,exports){' + bundle + '\n})').runInThisContext();
  load(realRequire, module, module.exports);
  const env = {
    GITHUB_EVENT_PATH: 'event',
    GITHUB_REPOSITORY: repo.full_name,
    GITHUB_SERVER_URL: 'https://github.com',
    RUNNER_TEMP: '/tmp',
    GITHUB_OUTPUT: '/tmp/output',
    GITHUB_STEP_SUMMARY: '/tmp/summary',
    PR_ARTIFACTS_RENDERER: bundle,
    PR_ARTIFACTS_RENDERER_2: '',
  };
  script.runInNewContext(
    {
      process: {
        env,
        pid: 123,
        exit() {
          throw new Error('unexpected skip');
        },
      },
      require(name) {
        if (name === 'node:fs')
          return {
            readFileSync(file) {
              assert.equal(file, 'event');
              return JSON.stringify({ repository: repo, workflow_run: event });
            },
            mkdirSync(file) {
              assert.equal(file, '/tmp/pr-artifacts');
              assert.equal(backup.size, 0);
            },
            appendFileSync(file, value) {
              assert.ok(file === '/tmp/output' || file === '/tmp/summary');
              backup.set(file, value);
            },
            writeFileSync(file, code, options) {
              if (file.startsWith('/tmp/pr-artifacts/')) {
                assert.match(file, /^\/tmp\/pr-artifacts\/[a-z-]+(?:-\d+)?\.(?:html|md)$/u);
                assert.equal(options.flag, 'wx');
                assert.ok(!backup.has(file));
                backup.set(file, code);
                return;
              }
              assert.equal(file, '/tmp/pr-artifacts-renderer-123.cjs');
              assert.equal(code, bundle);
            },
          };
        if (name === '/tmp/pr-artifacts-renderer-123.cjs')
          return {
            ...module.exports,
            render: (input, read, wait, peers, smoke) => module.exports.render(input, read, () => false, peers, smoke, delay),
          };
        assert.equal(name, 'node:child_process');
        return {
          execFileSync(command, args, options) {
            assert.equal(command, 'gh');
            const prefix = 'repos/' + repo.full_name + '/';
            assert.ok(args[3].startsWith(prefix));
            const endpoint = args[3].slice(prefix.length);
            if (options.input === undefined) {
              seen.push(endpoint);
              assert.ok(Object.hasOwn(data, endpoint), 'unexpected read ' + endpoint);
              return JSON.stringify(data[endpoint]);
            }
            assert.deepEqual(Array.from(args).slice(4), ['--method', 'PUT', '--input', '-', '--include']);
            assert.ok(endpoint.startsWith(path + '/artifacts/'));
            const name = decodeURIComponent(endpoint.split('/').at(-1));
            const prior = writes.findIndex((item) => item.name === name);
            const number = prior < 0 ? writes.length + 15 : writes[prior].number;
            const item = {
              ...JSON.parse(options.input),
              number,
              name,
              creator: bot,
              updated_by_actor: bot,
            };
            assert.ok(Buffer.byteLength(item.body) <= 2 * 1024 * 1024, item.name);
            if (beforePut) beforePut(item, options.input);
            else assert.equal(prior, -1);
            if (prior < 0) writes.push(item);
            else writes[prior] = item;
            const version = {
              version: 3,
              name: item.name,
              body: item.body,
              commit_oid: sha,
              actor: bot,
              created_at: '2026-12-21T10:06:00Z',
            };
            data[detail(number)] = { artifact: structuredClone(item), has_next_page: true, versions: [version] };
            return 'HTTP/2.0 201 Created\nContent-Type: application/json\r\n\r\n' + JSON.stringify(item);
          },
        };
      },
    },
    { timeout: 20000 },
  );
  for (let i = 0; i <= writes.length; i += 4) data[versions + (i / 4 + 1)] = writes.slice(i, i + 4);
  return { writes, seen };
}

async function review(data, error, extra = []) {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-reach-artifacts-'));
  try {
    const program = join(folder, 'review.mjs');
    const source = reviewSource
      .replace(
        'const RUN_GH = ghGet;',
        `import {readFileSync} from 'node:fs';
    const responses=JSON.parse(readFileSync(new URL('./data.json',import.meta.url),'utf8'));
    const RUN_GH = path => {
     if(!Object.hasOwn(responses,path))throw new Error('unexpected path '+path);
     const item=responses[path];
     return JSON.stringify(item?.replies?item.replies.shift():item);
    };`,
      )
      .replace(/import\(['"]\.\/native-review\.ts['"]\)/u, 'import(' + JSON.stringify(testUrl.href) + ')');
    assert.ok(source.includes(testUrl.href) && !source.includes('const RUN_GH = ghGet'));
    await writeFile(program, source);
    await writeFile(join(folder, 'data.json'), JSON.stringify(data));
    const result = promisify(execFile)(process.execPath, [program, '42', ...extra], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (error) {
      await assert.rejects(result, (e) => {
        assert.equal(e.code, 1);
        assert.equal(e.stdout, '');
        assert.match(e.stderr, /拒审/u);
        assert.match(e.stderr, error);
        return true;
      });
      return;
    }
    return JSON.parse((await result).stdout);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test('branding assets trigger a desktop comparison and cannot serve as screenshots', async () => {
  for (const file of ['assets/icon.png', 'assets/wordmark.png', 'assets/wordmark-light.png']) {
    assert.throws(() => publish(fixture([file])), /截图/u);
    const data = fixture([file], true);
    const { writes, seen } = publish(data);
    assert.deepEqual(
      writes.map((item) => item.name),
      ['Visual Diff', 'Review Summary'],
    );
    assert.deepEqual(seen.filter((entry) => entry.startsWith('contents/')).sort(), [
      'contents/assets/acceptance/after.png?ref=' + sha,
      'contents/assets/acceptance/before.png?ref=' + sha,
    ]);
    assert.equal((await review(data)).artifacts.length, 2);
  }
});

test('same-name artifacts are rejected before binding links to the wrong number', async () => {
  for (const name of ['Review Summary', 'Code Tour']) {
    const data = fixture();
    const { writes } = publish(data);
    const original = writes.find((item) => item.name === name);
    assert.ok(original);
    const duplicate = { ...original, number: 999, body: 'stale first page' };
    const items = name === 'Review Summary' ? [duplicate, ...writes] : [...writes, duplicate];
    data[versions + 1] = items;
    data[versions + 2] = [];
    await review(data, new RegExp(name + ' Artifact 必须恰好一份', 'u'));
  }
});

test('trusted workflow and reader agree on all five types, without executing PR text', async () => {
  const data = fixture(['src/client/page.ts'], true, true);
  const { writes } = publish(data);
  assert.deepEqual(
    writes.map((item) => item.name),
    ['Visual Diff', 'Behavior Diff', 'Code Tour', 'PR Collision Detector', 'Review Summary'],
  );
  assert.ok(writes.every((item) => !item.body.includes('<script>throw 1</script>')));
  const summary = writes.at(-1);
  for (const item of writes.slice(0, -1)) {
    assert.ok(summary.body.includes('[' + item.name + '](' + root + '/pull/42/artifacts/' + item.number + ')'), item.name);
  }
  const report = await review(data);
  assert.equal(report.grantsAuthority, false);
  assert.equal(report.untrusted, true);
  assert.equal(report.artifacts.length, 5);
  assert.equal(report.identity.attempt, 2);
  assert.equal(report.files.length, 3);
  assert.match(report.report, /检查通过/u);
  assert.match(report.report, /UI Smoke \| \[通过\]/u);
});

test('a documentation-only change needs just a verified summary', async () => {
  const data = fixture(['README.md']);
  const { writes } = publish(data);
  assert.deepEqual(
    writes.map((item) => item.name),
    ['Review Summary'],
  );
  const report = await review(data);
  assert.deepEqual(report.files, ['README.md']);
  assert.doesNotMatch(report.report, /\/pull\/42\/artifacts\//u);
});

test('reading across 100 checks and jobs keeps the same attempt and rejects duplicate pages', async () => {
  const data = fixture(['src/client/page.ts'], true);
  for (const [url, key] of [
    [jobs, 'jobs'],
    [ui, 'workflow_runs'],
    [runs, 'workflow_runs'],
    [checks, 'check_runs'],
  ]) {
    const rows = data[url][key];
    const filler = Array.from({ length: 100 }, (_, i) => ({ ...rows[0], id: i + 1, name: 'other-' + i }));
    data[url] = { total_count: 100 + rows.length, [key]: filler };
    data[url + '&page=2'] = { total_count: 100 + rows.length, [key]: rows };
  }
  const { seen } = publish(data);
  for (const url of [runs, ui, checks, jobs]) assert.ok(seen.includes(url + '&page=2'));
  assert.equal((await review(data)).identity.attempt, 2);
  for (const [url, key] of [
    [jobs, 'jobs'],
    [ui, 'workflow_runs'],
    [runs, 'workflow_runs'],
  ]) {
    const second = data[url + '&page=2'];
    second.total_count += 1;
    await review(data, /检查记录分页不完整/u);
    assert.throws(() => publish(data), /Incomplete GitHub page/u);
    second.total_count -= 1;
    const first = data[url][key][0];
    const original = first.id;
    first.id = second[key][0].id;
    await review(data, /检查记录分页重复/u);
    assert.throws(() => publish(data), /repeated/u);
    first.id = original;
  }
  for (const duplicate of [false, true]) {
    const changed = structuredClone(data);
    const second = changed[checks + '&page=2'];
    if (duplicate) changed[checks].check_runs[0].id = second.check_runs[0].id;
    else second.total_count++;
    await review(changed, /与最新记录不符/u);
    const { writes } = publish(changed);
    assert.match(writes.at(-1).body, /^# Review Summary\n\n## 检查不完整\n/u);
    await review(changed, /检查未完整通过/u);
  }
});

test('long review summaries publish every Markdown volume and reject a missing or modified volume', async () => {
  const data = fixture(['README.md']);
  data[path].body += '\n## 风险与回退\n起始' + '中文🌐&<>'.repeat(150001) + '结尾';
  const { writes } = publish(data);
  const summary = writes.at(-1);
  const pages = writes.slice(0, -1);
  assert.equal(summary.name, 'Review Summary');
  assert.ok(summary.body.includes('## 01. Checks'));
  assert.ok(pages.length >= 2);
  for (const [i, item] of pages.entries()) {
    assert.equal(item.name, 'Review Summary ' + (i + 2));
    assert.equal(item.type, 'generic');
    assert.equal(item.commit_oid, sha);
    assert.ok(item.body.isWellFormed() && item.body.includes(sha));
    assert.ok(item.body.includes('](' + root + '/actions/runs/420/attempts/2)'));
    assert.ok(item.body.includes('🌐'), 'the long paragraph should share each volume with its surrounding headings');
    assert.ok(summary.body.includes('[' + item.name + '](' + root + '/pull/42/artifacts/' + item.number + ')'));
  }
  const text = pages.map((page) => page.body).join('');
  assert.equal(text.split('&#60;').length - 1, 150001);
  assert.equal(text.split('🌐').length - 1, 150001);
  assert.ok(text.includes('起始') && text.includes('结尾'));
  const report = await review(data);
  assert.equal(report.artifacts.length, writes.length);
  const list = data[versions + '1'];
  const first = list.shift();
  await review(data, /分卷编号无效|必须恰好一份|未收到 Review Summary/u);
  list.unshift(first);
  for (const body of [first.body + 'x', first.body.replace('/attempts/2)', '/attempts/1)')]) {
    first.body = body;
    data[detail(first.number)].artifact.body = body;
    data[detail(first.number)].versions[0].body = body;
    await review(data, /内容有缺失/u);
  }
});

function sizeLimit(limit, attempts, status = 413) {
  return (item) => {
    attempts.push(item.name);
    if (Buffer.byteLength(item.body) <= limit) return;
    throw Object.assign(new Error('upload rejected'), {
      stderr: 'gh: Request rejected (HTTP ' + status + ')\n',
    });
  };
}

test('a smaller server limit repaginates the complete source and keeps the accepted first report', async () => {
  const data = fixture();
  const file = data[path + '/files?per_page=100&page=1'][0];
  const patch = '开始' + '🌕超长'.repeat(121001) + '末尾';
  file.patch = '@@ -12,2 +12 @@\n-a\n-b\n+' + patch;
  const attempts = [];
  const { writes } = publish(data, sizeLimit(510000, attempts));
  assert.equal(attempts.filter((name) => name === 'Behavior Diff').length, 1);
  assert.ok(attempts.filter((name) => name === 'Code Tour').length > 1);
  assert.equal(writes.at(-1).name, 'Review Summary');
  const pages = writes.filter((item) => item.name.startsWith('Code Tour'));
  assert.ok(pages.length >= 3);
  const all = pages.map((item) => item.body).join('');
  assert.equal(all.split('🌕').length - 1, 121001);
  assert.ok(all.includes('开始') && all.includes('末尾') && all.isWellFormed());
  const report = await review(data);
  assert.deepEqual(report.files, ['src/routes.ts']);
  assert.equal(report.artifacts.length, writes.length);
  const changed = pages.at(-1);
  changed.body = changed.body.replace('末尾', '替换');
  data[detail(changed.number)].artifact.body = changed.body;
  data[detail(changed.number)].versions[0].body = changed.body;
  await review(data, /内容有缺失/u);
});

test('a tight server budget also covers the HTML navigation added to each volume', async () => {
  const data = fixture();
  const file = data[path + '/files?per_page=100&page=1'][0];
  file.patch = '@@ -12,2 +12 @@\n-a\n-b\n+开始' + '龘'.repeat(9_485) + '末尾';
  const attempts = [];
  const limit = 32_768;
  const { writes } = publish(data, sizeLimit(limit, attempts));
  const pages = writes.filter((item) => item.name.startsWith('Code Tour'));
  assert.ok(pages.length > 2);
  assert.ok(writes.every((item) => Buffer.byteLength(item.body) <= limit));
  const html = pages.map((page) => page.body).join('');
  assert.ok(html.includes('开始') && html.includes('末尾'));
  assert.equal(html.split('龘').length - 1, 9_485);
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a Markdown-only report can shrink below the HTML template size and still be verified', async () => {
  const data = fixture(['README.md']);
  data[path].body += '\n## 未测范围\n开头' + '测🌒'.repeat(9_250) + '末尾';
  const limit = 9_000;
  const { writes } = publish(data, sizeLimit(limit, []));
  assert.ok(writes.length > 4);
  assert.ok(writes.every((item) => item.type === 'generic' && Buffer.byteLength(item.body) <= limit));
  const text = writes.map((page) => page.body).join('');
  assert.equal(text.split('🌒').length - 1, 9_250);
  assert.ok(text.includes('开头') && text.includes('末尾'));
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a text report can use a smaller frame than the side-by-side image controls', async () => {
  const data = fixture();
  const file = data[path + '/files?per_page=100&page=1'][0];
  file.patch = '@@ -12,2 +12 @@\n-a\n-b\n+开始' + '雪'.repeat(9_485) + '末尾';
  const attempts = [];
  const limit = 17_000;
  const { writes } = publish(data, sizeLimit(limit, attempts));
  assert.ok(writes.every((item) => Buffer.byteLength(item.body) <= limit));
  const pages = writes.filter(({ name }) => name.startsWith('Code Tour'));
  const body = pages.map((page) => page.body).join('');
  assert.ok(pages.length > 2 && body.includes('开始') && body.includes('末尾'));
  assert.equal(body.split('雪').length - 1, 9_485);
  assert.ok(attempts.length > writes.length);
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('HTTP 413 accounts for JSON escaping and metadata on the wire', async () => {
  for (const [kind, name] of [
    ['patch', 'Code Tour'],
    ['behavior', 'Behavior Diff'],
    ['boundary', 'Behavior Diff'],
    ['image', 'Visual Diff'],
  ]) {
    const image = kind === 'image';
    const data = image ? fixture(['src/client/view.ts'], true) : fixture();
    const text = '\\'.repeat(kind === 'boundary' ? 2_100 : 53_000);
    if (kind === 'patch') data[path + '/files?per_page=100&page=1'][0].patch = '@@ -12,2 +12 @@\n-a\n-b\n+START' + text + 'END';
    if (kind === 'behavior' || kind === 'boundary')
      data[path].body += '- [真实观察] 完整传入 | START' + text + 'END | 正文 | e2e/test.ts\n';
    const limit = image ? 25_000 : 17_000;
    let rejected = 0;
    const { writes } = publish(data, (_item, input) => {
      if (Buffer.byteLength(input) <= limit) return;
      rejected++;
      throw Object.assign(new Error('request too large'), { stderr: 'gh: HTTP 413\n' });
    });
    assert.ok(rejected > 0);
    const pages = writes.filter((item) => item.name.startsWith(name));
    assert.ok(pages.length > 1);
    if (image) {
      for (const page of pages) assert.equal(page.body.match(/src="data:image\/png;base64,/gu)?.length, 2);
    } else {
      const content = pages.map((page) => page.body).join('');
      assert.ok(content.includes('START') && content.includes('END'));
      assert.equal(content.split('\\').length - 1, text.length);
    }
    assert.equal((await review(data)).artifacts.length, writes.length);
  }
});

test('a tighter image budget accounts for the actual comparison controls and page navigation', async () => {
  const data = fixture(['src/client/view.ts'], true);
  const attempts = [];
  const limit = 25_000;
  const { writes } = publish(data, sizeLimit(limit, attempts));
  assert.match(writes.at(-1).body, /^\[dsh-visual-bytes\]: #20480$/mu);
  const pages = writes.filter(({ name }) => name.startsWith('Visual Diff'));
  assert.ok(attempts.length > writes.length);
  assert.ok(pages.length > 1);
  assert.ok(writes.every(({ body }) => Buffer.byteLength(body) <= limit));
  for (const { body } of pages) {
    assert.ok(body.includes('vd-mode-curtain') && body.includes('vd-mode-split') && body.includes('vd-mode-onion'));
    assert.equal(body.match(/src="data:image\/png;base64,/gu)?.length, 2);
  }
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a 17 KB upload limit preserves the desktop controls and both image layers', async () => {
  const data = fixture(['src/client/view.ts'], true);
  let rejected = 0;
  const { writes } = publish(data, (_item, input) => {
    if (Buffer.byteLength(input) <= 17_000) return;
    rejected++;
    throw Object.assign(new Error('request too large'), { stderr: 'gh: HTTP 413\n' });
  });
  const images = writes.filter((item) => item.name.startsWith('Visual Diff'));
  assert.ok(rejected && images.length > 1);
  for (const { body } of images) {
    assert.equal(body.match(/src="data:image\/png;base64,/gu)?.length, 2);
    for (const control of ['vd-mode-curtain', 'vd-mode-split', 'vd-mode-onion', 'vd-size-original', 'vd-range']) {
      assert.ok(body.includes('id="' + control + '"'));
    }
  }
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('an oversized summary is retried in order, with every record bound to the same run', async () => {
  const data = fixture(['README.md']);
  data[path].body += '\n## 未测范围\n第一条' + '完整&'.repeat(58000) + '最后一条';
  const attempts = [];
  const { writes } = publish(data, sizeLimit(280000, attempts));
  assert.ok(attempts.length > writes.length);
  assert.ok(writes.length > 2);
  assert.equal(writes.at(-1).name, 'Review Summary');
  assert.ok(writes.every((item) => item.body.includes('/actions/runs/420/attempts/2)')));
  const all = writes.map((item) => item.body).join('');
  assert.equal(all.split('&#38;').length - 1, 58001);
  assert.ok(all.includes('第一条') && all.includes('最后一条'));
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('server capacity is recognized in plain gh errors and explicit body length errors only', async () => {
  const limit = 48000;
  const cases = [
    ['gh: HTTP 413\n', ''],
    ['gh: HTTP 413\n', 'Request Entity Too Large'],
    ['gh: HTTP 413\n', '<html>Request Entity Too Large</html>'],
    ['gh: Validation Failed (HTTP 422)\n', JSON.stringify({ errors: [{ field: 'body', code: 'too_long' }] })],
    [
      'gh: HTTP 422\n',
      'HTTP/1.1 422 Validation Failed\nContent-Type: application/json\r\n\r\n' +
        JSON.stringify({ errors: [{ field: 'body', code: 'too_long' }] }),
    ],
    [
      'gh: Validation Failed (HTTP 422)\n',
      JSON.stringify({ errors: [{ field: 'body', code: 'custom', message: 'Body is too long (maximum is 48000 characters)' }] }),
    ],
  ];
  for (const [stderr, stdout] of cases) {
    const data = fixture(['README.md']);
    data[path].body += '\n## 未测范围\n' + '记录🌗'.repeat(12000) + '最后一项';
    const { writes } = publish(data, (item) => {
      if (Buffer.byteLength(item.body) > limit) throw Object.assign(new Error('capacity'), { stderr, stdout });
    });
    assert.ok(writes.length > 2);
    const complete = writes.map((item) => item.body).join('');
    assert.equal(complete.split('🌗').length - 1, 12000);
    assert.ok(complete.includes('最后一项'));
    const report = await review(data);
    assert.equal(report.artifacts.length, writes.length);
  }
});

test('small text volumes retain all fields and code even below the visual comparison frame', async () => {
  const data = fixture();
  data[path].body += '- [离线测试] 按字段展开 | ' + '雪'.repeat(12500) + ' | 末项 | e2e/verify.ts\n';
  const row = data[path + '/files?per_page=100&page=1'][0];
  row.patch = '@@ -1,2 +1 @@\n-a\n-b\n+' + '甲'.repeat(17000);
  const { writes } = publish(data, (_item, input) => {
    if (Buffer.byteLength(input) > 9000) throw Object.assign(new Error('too large'), { stderr: 'gh: HTTP 413\n' });
  });
  const contents = (name) =>
    writes
      .filter((item) => item.name.startsWith(name))
      .map(({ body }) => body)
      .join('');
  const behavior = contents('Behavior Diff');
  assert.equal(behavior.split('雪').length - 1, 12500);
  assert.ok(behavior.includes('末项') && behavior.includes('e2e/verify.ts'));
  assert.equal(contents('Code Tour').split('甲').length - 1, 17000);
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a Markdown rejection preserves accepted HTML and its links without new writes', async () => {
  const data = fixture();
  data[path].body += '\n## 未测范围\n' + '🌗'.repeat(2200) + '末尾';
  data[path + '/files?per_page=100&page=1'][0].patch = '@@ -1,2 +1 @@\n-a\n-b\n+' + '雪'.repeat(15000);
  const html = [];
  const { writes } = publish(data, (item, input) => {
    if (item.type === 'embedded_html') html.push(item.name);
    else if (Buffer.byteLength(input) > 9000) throw Object.assign(new Error('too large'), { stderr: 'gh: HTTP 413\n' });
  });
  assert.deepEqual(html, ['Behavior Diff', 'Code Tour']);
  assert.ok(writes.length > 3);
  assert.ok(writes.at(-1).body.includes('[Code Tour]('));
  assert.equal(
    writes
      .map((item) => item.body)
      .join('')
      .split('🌗').length - 1,
    2200,
  );
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a smaller Code Tour does not split a summary that the server accepts', async () => {
  for (const limit of [undefined, 40_000]) {
    const data = fixture();
    data[path].body += '\n## 未测范围\n' + '🌔'.repeat(18_000) + '最后一项';
    data[path + '/files?per_page=100&page=1'][0].patch = '@@ -1,2 +1 @@\n-a\n-b\n+' + '雪'.repeat(12_000);
    const { writes } = publish(data, (item, input) => {
      const max = item.name.startsWith('Code Tour') ? 9_216 : item.type === 'generic' ? limit : undefined;
      if (max !== undefined && Buffer.byteLength(input) > max) throw Object.assign(new Error('too large'), { stderr: 'gh: HTTP 413\n' });
    });
    const summary = writes.filter((item) => item.type === 'generic');
    const tour = writes.filter((item) => item.name.startsWith('Code Tour'));
    assert.ok(tour.length > 1);
    assert.equal(
      tour
        .map((item) => item.body)
        .join('')
        .split('雪').length - 1,
      12_000,
    );
    assert.equal(
      summary
        .map((item) => item.body)
        .join('')
        .split('🌔').length - 1,
      18_000,
    );
    const main = writes.at(-1);
    assert.match(main.body, /^\[dsh-tour-bytes\]: #\d+$/mu);
    if (limit === undefined) {
      assert.equal(summary.length, 1);
      assert.doesNotMatch(main.body, /^\[dsh-page-bytes\]/mu);
    } else {
      assert.ok(summary.length > 1 && summary.length < 6);
      assert.match(main.body, /^\[dsh-page-bytes\]: #59375$/mu);
      assert.ok(summary.every(({ body, type }) => Buffer.byteLength(JSON.stringify({ type, body, commit_oid: sha })) <= limit));
    }
    assert.equal((await review(data)).artifacts.length, writes.length);
    const changed = main.body.replace(/\[dsh-tour-bytes\]: #\d+/u, '[dsh-tour-bytes]: #1');
    assert.notEqual(changed, main.body);
    main.body = changed;
    data[detail(main.number)].artifact.body = changed;
    data[detail(main.number)].versions[0].body = changed;
    await review(data, /无法核对分卷容量/u);
  }
});

test('a 5000 byte JSON request keeps every field, source and patch in order', async () => {
  const data = fixture();
  data[path].body += '- [离线测试] 超长场景 | 开始' + '雪'.repeat(2350) + ' | 末项 | e2e/verify.ts\n';
  data[path + '/files?per_page=100&page=1'][0].patch = '@@ -1,2 +1 @@\n-a\n-b\n+' + '甲'.repeat(5000);
  const { writes } = publish(data, (_item, input) => {
    if (Buffer.byteLength(input) > 5000) throw Object.assign(new Error('upload rejected'), { stderr: 'gh: HTTP 413\n' });
  });
  const sections = (name) =>
    writes
      .filter((r) => r.name.startsWith(name))
      .map((r) => r.body)
      .join('');
  const text = sections('Behavior Diff');
  assert.equal(text.split('雪').length - 1, 2350);
  assert.ok(text.includes('开始') && text.indexOf('开始') < text.indexOf('末项') && text.includes('e2e/verify.ts'));
  assert.ok(text.includes('/actions/runs/420/attempts/2'));
  assert.equal(sections('Code Tour').split('甲').length - 1, 5000);
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a 12000 byte JSON request preserves both desktop layers and original links', async () => {
  const data = fixture(['src/client/view.ts'], true);
  const { writes } = publish(data, (_item, input) => {
    if (Buffer.byteLength(input) > 12000)
      throw Object.assign(new Error('upload rejected'), {
        stderr: 'gh: Validation Failed (HTTP 422)',
        stdout: JSON.stringify({ errors: [{ field: 'body', code: 'too_long' }] }),
      });
  });
  const tiles = writes.filter((r) => r.name.startsWith('Visual Diff'));
  assert.ok(tiles.length > 1);
  let pixels = 0;
  for (const { body } of tiles) {
    const images = [...body.matchAll(/src="data:image\/png;base64,([^"]+)"/gu)].map(([, image]) =>
      PNG.sync.read(Buffer.from(image, 'base64')),
    );
    assert.equal(images.length, 2);
    assert.equal(images[0].width, images[1].width);
    assert.equal(images[0].height, images[1].height);
    pixels += images[0].width * images[0].height;
    for (const control of ['vd-mode-curtain', 'vd-mode-split', 'vd-mode-onion', 'vd-size-original', 'vd-range']) {
      assert.ok(body.includes('id="' + control + '"'));
    }
    for (const side of ['before', 'after']) assert.ok(body.includes('/blob/' + sha + '/assets/acceptance/' + side + '.png'));
  }
  assert.equal(pixels, 1024 * 600);
  assert.equal((await review(data)).artifacts.length, writes.length);
});

test('a server that refuses every size cannot produce an incomplete success', () => {
  const data = fixture(['README.md']);
  data[path].body += '\n## 未测范围\n' + '超长'.repeat(90000);
  const attempts = [];
  const backup = new Map();
  assert.throws(() => publish(data, sizeLimit(1, attempts), undefined, backup), /upload rejected/u);
  assert.ok(attempts.length > 1 && attempts.length < 10);
  assert.equal(backup.get('/tmp/output'), 'archive=true\n');
  assert.match(backup.get('/tmp/summary'), /pr-artifacts/u);
  assert.equal(backup.get('/tmp/pr-artifacts/review-summary.md').split('超长').length - 1, 90000);
});

test('a missing upload number keeps its specific cause without producing an offline copy', () => {
  const backup = new Map();
  assert.throws(
    () =>
      publish(
        fixture(),
        (item) => {
          delete item.number;
        },
        undefined,
        backup,
      ),
    /Missing artifact number/u,
  );
  assert.equal(backup.size, 0);
});

test('an offline copy renders local pages with reachable cross-volume anchors', () => {
  const data = fixture(['src/settings.ts', 'e2e/both.test.ts']);
  const rows = data[path + '/files?per_page=100&page=1'];
  rows[0].patch = '@@ -1,2 +1 @@\n-a\n-b\n+' + '雪'.repeat(680_000);
  rows[1].patch = "@@ -1,2 +1 @@\n-a\n-b\n+import '../../src/settings.ts'";
  const backup = new Map();
  assert.throws(() => publish(data, sizeLimit(1, []), undefined, backup), /upload rejected/u);
  const tour = [...backup.entries()].filter(([name]) => name.startsWith('/tmp/pr-artifacts/code-tour'));
  assert.ok(tour.length > 1);
  let links = 0;
  for (const [, body] of tour) {
    assert.ok(body.includes('<meta name="dsh-local" content="true">'));
    assert.ok(body.includes('href="./review-summary.md"'));
    for (const [, file, id] of body.matchAll(/href="\.\/(code-tour(?:-\d+)?\.html)#([^"]+)"/gu)) {
      assert.ok(backup.get('/tmp/pr-artifacts/' + file)?.includes('id="' + id + '"'));
      links += 1;
    }
  }
  assert.ok(links > 0);
  assert.equal(
    tour
      .map(([, body]) => body)
      .join('')
      .split('雪').length - 1,
    680_000,
  );
});

test('a rejected image stores a complete linked offline review without leaking the failing request', () => {
  const data = fixture(['src/client/view.ts'], true, true);
  const backup = new Map();
  assert.throws(() => publish(data, sizeLimit(1, []), undefined, backup), /upload rejected/u);
  const summary = backup.get('/tmp/pr-artifacts/review-summary.md');
  assert.ok(summary.includes(sha) && summary.includes(base) && summary.includes('/actions/runs/420/attempts/2'));
  for (const name of ['visual-diff', 'code-tour', 'behavior-diff', 'pr-collision-detector']) {
    const file = name + '.html';
    const body = backup.get('/tmp/pr-artifacts/' + file);
    assert.ok(summary.includes('](' + file + ')'));
    assert.ok(body.includes('content="' + sha + '"') && body.includes('content="' + base + '"'));
    assert.ok(body.includes('<meta name="dsh-local" content="true">'));
  }
  assert.equal(
    [...backup.values()].some((value) => value.includes('Request rejected (HTTP 413)')),
    false,
  );
  for (const status of [403, 422, 429, 500]) {
    const forbidden = new Map();
    assert.throws(() => publish(fixture(), sizeLimit(1, [], status), undefined, forbidden), /upload rejected/u);
    assert.equal(forbidden.size, 0);
  }
});

test('a slow upload leaves time to save the complete review before the job times out', (t) => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const attempts = [];
  const backup = new Map();
  assert.throws(
    () =>
      publish(
        fixture(),
        (item) => {
          attempts.push(item.name);
          now += 14 * 60_000;
        },
        undefined,
        backup,
      ),
    /upload rejected/u,
  );
  assert.deepEqual(attempts, ['Behavior Diff']);
  assert.equal(backup.get('/tmp/output'), 'archive=true\n');
  for (const file of ['review-summary.md', 'behavior-diff.html', 'code-tour.html']) {
    assert.ok(backup.get('/tmp/pr-artifacts/' + file).includes(sha));
  }
});

test('a changed PR cannot publish a stale offline copy after a capacity rejection', () => {
  const data = fixture(['README.md']);
  const backup = new Map();
  assert.throws(
    () =>
      publish(
        data,
        () => {
          data[path].body += 'new decision';
          throw Object.assign(new Error('upload rejected'), { stderr: 'gh: HTTP 413\n' });
        },
        undefined,
        backup,
      ),
    /unexpected skip/u,
  );
  assert.equal(backup.size, 0);
});

test('an offline copy of multiple volumes links every local file and preserves the last character', () => {
  const data = fixture(['README.md']);
  data[path].body += '\n## 未测范围\n' + '雪'.repeat(660000) + '结尾';
  const backup = new Map();
  assert.throws(() => publish(data, sizeLimit(1, []), undefined, backup), /upload rejected/u);
  const root = '/tmp/pr-artifacts/';
  const directory = backup.get(root + 'review-summary.md');
  const links = [...directory.matchAll(/\]\((review-summary-\d+\.md)\)/gu)].map(([, file]) => file);
  assert.ok(links.length > 1);
  const pages = links.map((link) => backup.get(root + link));
  assert.ok(pages.every((page) => page.includes('](review-summary.md)')));
  assert.equal(pages.join('').split('雪').length - 1, 660000);
  assert.ok(pages.at(-1).includes('结尾'));
});

test('rejects a forged volume size even if the list and detail agree', async () => {
  const data = fixture(['README.md']);
  data[path].body += '\n## 未测范围\n' + '证据'.repeat(45000);
  const { writes } = publish(data, sizeLimit(155000, []));
  const item = writes.at(-1);
  const original = item.body;
  const marker = /\[dsh-page-bytes\]: #\d+/u;
  for (const replacement of ['[dsh-page-bytes]: #1', '$&\n$&', '$&\n[dsh-unknown-bytes]: #950000']) {
    const changed = original.replace(marker, replacement);
    assert.notEqual(original, changed);
    item.body = changed;
    data[detail(item.number)].artifact.body = changed;
    data[detail(item.number)].versions[0].body = changed;
    await review(data, /无法核对分卷容量/u);
  }
});

test('validation of a different field or multiple errors never triggers a retry', () => {
  const sizeError = { field: 'body', code: 'too_long' };
  for (const errors of [[{ field: 'name', code: 'too_long' }], [sizeError, { field: 'body', code: 'invalid' }], []]) {
    const data = fixture(['README.md']);
    data[path].body += '\n## 未测范围\n' + '未测'.repeat(64000);
    let attempts = 0;
    assert.throws(
      () =>
        publish(data, () => {
          attempts++;
          throw Object.assign(new Error('validation'), { stderr: 'gh: Validation Failed (HTTP 422)', stdout: JSON.stringify({ errors }) });
        }),
      /validation/u,
    );
    assert.equal(attempts, 1);
  }
});

function throttled(headers = 'Retry-After: 3', status = 429) {
  return Object.assign(new Error('write refused'), {
    stderr: 'gh: Write refused (HTTP ' + status + ')\n',
    stdout: 'HTTP/2.0 ' + status + ' Write refused\n' + headers + '\r\n\r\n{"message":"wait"}',
  });
}

test('paced uploads honor a server delay and retry only the refused volume', async () => {
  const data = fixture();
  const writesAndDelays = [];
  let rejected;
  const { writes } = publish(
    data,
    (item, input) => {
      writesAndDelays.push(item.name);
      if (item.name !== 'Code Tour') return;
      if (rejected) assert.equal(input, rejected);
      else {
        rejected = input;
        throw throttled();
      }
    },
    (ms) => writesAndDelays.push(ms),
  );
  assert.deepEqual(writesAndDelays, ['Behavior Diff', 1000, 'Code Tour', 3000, 'Code Tour', 1000, 'Review Summary']);
  assert.equal(writes.length, 3);
  assert.equal((await review(data)).artifacts.length, 3);
});

test('a changed pull while throttled prevents the next write', () => {
  const data = fixture();
  const attempts = [];
  assert.throws(
    () =>
      publish(
        data,
        (item) => {
          attempts.push(item.name);
          throw throttled();
        },
        (ms) => {
          assert.equal(ms, 3000);
          data[path].title = 'changed while waiting';
        },
      ),
    /unexpected skip/u,
  );
  assert.deepEqual(attempts, ['Behavior Diff']);
});

test('a rate limit beyond the write budget saves every report and never retries early', (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const backup = new Map();
  const attempts = [];
  const waits = [];
  assert.throws(
    () =>
      publish(
        fixture(),
        (item) => {
          attempts.push(item.name);
          if (item.name === 'Behavior Diff') now += 710_000;
          else throw throttled('Retry-After: 30');
        },
        (ms) => {
          waits.push(ms);
          now += ms;
        },
        backup,
      ),
    /write refused/u,
  );
  assert.deepEqual(attempts, ['Behavior Diff', 'Code Tour']);
  assert.deepEqual(waits, [1000]);
  assert.equal(backup.get('/tmp/output'), 'archive=true\n');
  const summary = backup.get('/tmp/pr-artifacts/review-summary.md');
  for (const file of ['behavior-diff.html', 'code-tour.html']) {
    assert.ok(summary.includes('](' + file + ')'));
    assert.ok(backup.get('/tmp/pr-artifacts/' + file).includes(sha));
  }
});

test('a late or repeated 429 must leave time for the report job to finish', (t) => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  for (const [elapsed, headers, expected] of [
    [0, 'Retry-After: 500', [500_000]],
    [820_000, 'Retry-After: 45', []],
    [0, 'Retry-After: 1\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: ' + Math.ceil(start / 1000 + 880), []],
  ]) {
    now = start;
    const waits = [];
    let attempts = 0;
    assert.throws(
      () =>
        publish(
          fixture(),
          () => {
            if (attempts++ === 0) now += elapsed;
            throw throttled(headers);
          },
          (ms) => {
            waits.push(ms);
            now += ms;
          },
        ),
      /write refused/u,
    );
    assert.deepEqual(waits, expected);
    assert.equal(attempts, expected.length + 1);
  }
});

test('only a bounded delay from a 429 response header authorizes another upload attempt', () => {
  for (const [error, expected] of [
    [throttled('Retry-After: 1'), 3],
    [throttled('Retry-After: -1'), 1],
    [throttled('Retry-After: 6000000000'), 1],
    [throttled('Retry-After: 3', 403), 1],
    [throttled('Content-Type: text/plain\r\n\r\nRetry-After: 1'), 1],
  ]) {
    let attempts = 0;
    assert.throws(
      () =>
        publish(fixture(), () => {
          attempts++;
          throw error;
        }),
      /write refused/u,
    );
    assert.equal(attempts, expected);
  }
});

test('upload authorization and unrelated validation errors are never size retries', () => {
  for (const status of [403, 422, 429, 500]) {
    const attempts = [];
    assert.throws(() => publish(fixture(), sizeLimit(1, attempts, status)), /upload rejected/u);
    assert.equal(attempts.length, 1);
  }
});

test('a pull change during a size retry prevents all subsequent writes', () => {
  const data = fixture();
  const attempts = [];
  data[path + '/files?per_page=100&page=1'][0].patch += '内容'.repeat(80000);
  const reject = sizeLimit(200000, attempts);
  assert.throws(
    () =>
      publish(data, (item) => {
        if (item.name === 'Code Tour') data[path].title = 'changed during upload';
        reject(item);
      }),
    /unexpected skip/u,
  );
  assert.deepEqual(attempts, ['Behavior Diff', 'Code Tour']);
});

test('reconstruction binds the last volume, exact public links and every file', async () => {
  const files = Array.from({ length: 1400 }, (_, i) => 'src/large/' + '测'.repeat(43) + '-' + i + '.ts');
  const data = fixture(files);
  const { writes } = publish(data);
  const pages = writes.filter((item) => item.name.startsWith('Code Tour'));
  assert.ok(pages.length >= 2);
  const summary = writes.at(-1);
  const url = (item) => root + '/pull/42/artifacts/' + item.number;
  for (const [index, item] of pages.entries()) {
    assert.equal(summary.body.split('[' + item.name + '](' + url(item) + ')').length, 2, item.name);
    if (index) assert.ok(item.body.includes(url(pages[index - 1]) + '">上一卷'));
  }
  assert.ok(pages.at(-1).body.includes(files.at(-1)));
  const report = await review(data);
  assert.deepEqual(report.files, files);
  assert.equal(report.artifacts.length, writes.length);
  assert.deepEqual(await review(data, undefined, ['--identity']), { identity: report.identity });
  const last = pages.at(-1);
  const id = writes.findIndex((item) => item === last);
  const list = data[versions + (Math.floor(id / 4) + 1)];
  list.splice(id % 4, 1);
  await review(data, /分卷编号无效|必须恰好一份|未收到 Review Summary/u);
  list.splice(id % 4, 0, last);
  const modified = last.body.replaceAll(files.at(-1), 'missing.ts');
  last.body = modified;
  data[detail(last.number)].artifact.body = modified;
  data[detail(last.number)].versions[0].body = modified;
  await review(data, /内容有缺失/u);
  await review(data, /内容有缺失/u, ['--identity']);
});

test('reader refuses excluded, stale, mixed, incomplete and untrusted evidence', async () => {
  const data = fixture(['src/client/page.ts'], true);
  publish(data);
  const list = versions + 1;
  const bad = [
    [
      (d) => {
        d[ui].workflow_runs[0].id = 499;
      },
      /最新记录不符/u,
    ],
    [
      (d) => {
        d[checks].check_runs.find((item) => item.name === 'check').details_url = root + '/actions/runs/499/job/705';
      },
      /最新记录不符/u,
    ],
    [
      (d) => {
        d[jobs].jobs[0].id = 707;
      },
      /检查任务链接与实际记录不符/u,
    ],
    [
      (d) => {
        d[list][0].creator.login = 'other';
      },
      /身份/u,
    ],
    [
      (d) => {
        d[list][0].number = 999;
      },
      /最新记录不符/u,
    ],
    [
      (d) => {
        d[list][0].commit_oid = base;
      },
      /身份/u,
    ],
    [
      (d) => {
        d[detail(15)].versions[0].body = 'outdated';
      },
      /当前版本/u,
    ],
    [
      (d) => {
        d[detail(15)].artifact.number = 999;
      },
      /详情编号/u,
    ],
    [
      (d) => {
        d[list].push(d[list][0]);
      },
      /产物分页/u,
    ],
    [
      (d) => {
        d[list].splice(1, 1);
      },
      /Behavior Diff 必须恰好一份/u,
    ],
    [
      (d) => {
        d[versions + 2] = [{ ...d[list][0], number: 999, name: 'Visual Diff 2' }];
      },
      /额外或旧分卷/u,
    ],
    [
      (d) => {
        d[runs].workflow_runs[0].run_attempt = 3;
        d[jobs.replace('/2/', '/3/')] = d[jobs];
      },
      /检查任务与提交不符/u,
    ],
    [
      (d) => {
        d[jobs].jobs[0].steps[5].conclusion = 'skipped';
      },
      /检查步骤/u,
    ],
    [
      (d) => {
        d[jobs].jobs[0].steps[6].name = 'E2E summary 29/30/30';
      },
      /回放数量/u,
    ],
    [
      (d) => {
        d[jobs].jobs[0].steps[5].completed_at = '2026-12-21T10:01:26Z';
      },
      /实际步骤/u,
    ],
    [
      (d) => {
        d[checks].check_runs.find((item) => item.name === 'CodeQL').conclusion = 'failure';
      },
      /最新记录不符/u,
    ],
    [
      (d) => {
        d[ui].workflow_runs[0].repository = { ...repo, id: 5 };
      },
      /最新记录不符/u,
    ],
    [
      (d) => {
        d[ui].workflow_runs[0].conclusion = 'failure';
      },
      /界面检查/u,
    ],
    [
      (d) => {
        d[checks].check_runs.find((item) => item.name === 'Analyze (actions)').app.id = 7;
      },
      /最新记录不符/u,
    ],
    [
      (d) => {
        d[path] = { replies: [d[path], d[path], { ...d[path], body: 'changed' }] };
      },
      /发生变化/u,
    ],
    [
      (d) => {
        d[runs] = { replies: [d[runs], { ...d[runs], workflow_runs: [{ ...d[runs].workflow_runs[0], id: 888 }] }] };
      },
      /发生变化/u,
    ],
  ];
  for (const [mutate, expected] of bad) {
    const copy = structuredClone(data);
    mutate(copy);
    await review(copy, expected);
  }
});

test('missing or incomplete patches are rebuilt from both committed files, with the same evidence on readback', async () => {
  for (const partial of [undefined, '@@ -1 +1 @@\n-old\n+new']) {
    const data = fixture(['routes.ts']);
    const target = data[path + '/files?per_page=100&page=1'][0];
    target.patch = partial;
    const common = 'd'.repeat(40);
    data['compare/' + base + '...' + sha + '?per_page=1'] = { merge_base_commit: { sha: common } };
    for (const [revision, digit, content] of [
      [common, 'e', 'one\nold\ntwo\n'],
      [sha, 'f', 'one\nnew <script> & 末尾'],
    ]) {
      const oid = digit.repeat(40);
      data['git/trees/' + revision] = {
        sha: revision,
        truncated: false,
        tree: [{ path: 'routes.ts', sha: oid, type: 'blob', mode: '100644' }],
      };
      data['git/blobs/' + oid] = {
        sha: oid,
        size: Buffer.byteLength(content),
        encoding: 'base64',
        content: Buffer.from(content).toString('base64'),
      };
    }
    const { writes } = publish(data);
    const html = writes.find((x) => x.name === 'Code Tour').body;
    assert.ok(
      html.includes('共同基线') && html.includes('-old') && html.includes('-two') && html.includes('+new &lt;script&gt; &amp; 末尾'),
    );
    assert.ok(html.includes('No newline at end of file'));
    assert.ok(!html.includes('>上游提供的 patch，完整列出。'));
    assert.deepEqual((await review(data)).files, ['routes.ts']);
    const blob = data['git/blobs/' + 'f'.repeat(40)];
    blob.sha = 'd'.repeat(40);
    await review(data, /文件内容/u);
    assert.throws(() => publish(data), /文件内容/u);
  }
});
