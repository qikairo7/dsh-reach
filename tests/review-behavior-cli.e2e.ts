import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const classifier = join(root, 'scripts/green-zone.ts');
const review = join(root, 'scripts/pr-review/run.ts');
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' };

test.describe('绿区分类命令', { platforms: ['node'], tags: ['standards', 'green-zone'] }, () => {
  test('工具配置、脱敏规则与凭据界面单独改动或混入绿区时均需独立安全审查', { tags: ['good'] }, () => {
    const red = [
      '.oxlintrc.json',
      'knip.json',
      'scripts/redaction-rules.ts',
      'src/client/page.ts',
      'src/client/host.ts',
      'src/client/draft.ts',
    ];
    const green = ['src/searchResults.ts', 'tests/safety.e2e.ts', 'README.md'];
    function classify(paths: string[]) {
      const output = execFileSync(process.execPath, [classifier], {
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...env, PR_FILES_JSON: JSON.stringify(paths) },
      });
      return JSON.parse(output);
    }
    for (const file of red) expect(classify([file])).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: [file] });
    expect(classify(green)).toMatchObject({ eligible: true, redLinePaths: [] });
    expect(classify([...green, ...red])).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: red.toSorted() });
  });

  test('分类任务只读，红线 PR 输出独立安全审查原因并成功退出', { tags: ['good'] }, () => {
    const source = readFileSync(join(root, '.github/workflows/green-zone.yml'), 'utf8').replaceAll('\r\n', '\n');
    const job = source.match(/^  green-zone:\n([\s\S]*?)(?=^  auto-merge:)/mu)?.[1] ?? '';
    expect(job).toContain('    permissions:\n      contents: read\n      pull-requests: read\n');
    expect(job).not.toContain(': write');
    expect(job).toContain('node scripts/green-zone.ts /tmp/pr-files.json --explain');
    expect(job).not.toContain('eligible');
    const merge = source.split('\n  auto-merge:')[1]?.split('\n  main-gate:')[0] ?? '';
    expect(merge).toContain("jq -e '.eligible == true and .redLinePaths == []' /tmp/decision.json >/dev/null");
    expect(merge.indexOf('node scripts/main-gate.ts guard')).toBeGreaterThan(0);
    expect(merge.indexOf('gh api -X PUT')).toBeGreaterThan(merge.indexOf('node scripts/main-gate.ts guard'));
    const cwd = mkdtempSync(join(tmpdir(), 'pr-classify-'));
    try {
      writeFileSync(join(cwd, 'pr-files.json'), JSON.stringify(['src/client/page.ts']));
      const output = execFileSync(process.execPath, [classifier, 'pr-files.json', '--explain', 'a'.repeat(40), 'b'.repeat(40)], {
        cwd,
        encoding: 'utf8',
        timeout: 10_000,
        env,
      });
      expect(output).toContain('独立安全审查');
      expect(output).toContain('禁止自动合并');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

const github = String.raw`
  import cp from 'node:child_process';
  import { appendFileSync, readFileSync } from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const exec = cp.execFileSync;
  const { BASE, HEAD_SHA, FILE, FAILURES } = process.env;
  const runs = [
    { id: 11, run_attempt: 1, head_sha: BASE, status: 'completed' },
    { id: 12, run_attempt: 1, head_sha: HEAD_SHA, status: 'completed' },
  ];
  const json = value => Buffer.from(JSON.stringify(value));
  const cards = new Map([['变更概览',42], ['行为对比',43], ['代码导览',44], ['冲突检测',45], ['审查摘要',46]]);
  let attempts = 0;
  cp.execFileSync = (cmd, args, options) => {
    if ((cmd === 'git' && !args.includes('fetch')) || cmd === 'tar' || cmd === 'unzip') return exec(cmd, args, options);
    if (cmd !== 'gh' || args[0] !== 'api') process.exit(77);
    const endpoint = args.find(arg => arg.startsWith('repos/owner/repo/'));
    if (!endpoint) process.exit(78);
    const path = endpoint.slice('repos/owner/repo/'.length);
    if (args.includes('--method')) {
      const method = args[args.indexOf('--method') + 1];
      const payload = JSON.parse(options.input);
      appendFileSync('writes.jsonl', JSON.stringify({method, path, payload}) + '\n');
      if (method === 'POST' && path === 'issues/1/comments') return json({id: 50});
      for (const [name, number] of cards) {
        if (method !== 'PUT' || path !== 'pulls/1/artifacts/' + encodeURIComponent(name)) continue;
        if (name === '审查摘要' && ++attempts <= Number(FAILURES)) throw new Error('HTTP 503');
        return json({number});
      }
      process.exit(79);
    }
    if (path === 'pulls/1') return json({number:1, state:'open', changed_files:1, base:{sha:BASE,ref:'main'},head:{sha:HEAD_SHA,ref:'topic',repo:{full_name:'owner/repo'}}});
    if (path.startsWith('pulls/1/files?')) return json([{filename:FILE, status:'modified', additions:FILE === 'README.md' ? 1 : 2, deletions:1}]);
    if (path.startsWith('pulls?') || path.startsWith('issues/1/comments?')) return json([]);
    if (path.startsWith('commits/' + HEAD_SHA + '/check-runs?')) return json({check_runs:[]});
    if (path.startsWith('actions/workflows/e2e-agent.yml/runs?')) return json({workflow_runs:runs.filter(r => path.includes('head_sha=' + r.head_sha))});
    for (const run of runs) {
      const route = 'actions/runs/' + run.id;
      if (path === route) return json(run);
      if (path.startsWith(route + '/artifacts?')) return json({artifacts:[{id:run.id, name:'agent-e2e-' + run.id + '-1'}]});
      if (path === 'actions/artifacts/' + run.id + '/zip') return readFileSync(run.id + '.zip');
    }
    process.exit(80);
  };
  syncBuiltinESMExports();
`;

interface WriteRequest {
  method: string;
  path: string;
  payload: { body: string };
}

function runReview(scenario: 'preview' | 'screens' | 'recover' | 'failure') {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-behavior-'));
  try {
    const preview = scenario === 'preview';
    const screens = scenario === 'screens';
    const file = screens ? 'src/client/page.ts' : preview ? 'README.md' : 'src/host.ts';
    const local = { ...env, HOME: cwd, GIT_CONFIG_GLOBAL: join(cwd, 'gitconfig'), RUNNER_TEMP: cwd, OUT_DIR: join(cwd, 'out') };
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env: local, encoding: 'utf8', timeout: 10_000 }).trim();
    git('init', '-q', '--template=');
    mkdirSync(join(cwd, 'src', 'client'), { recursive: true });
    mkdirSync(join(cwd, 'evidence'));
    writeFileSync(join(cwd, 'evidence', 'unrelated.json'), JSON.stringify({ title: '无关设置截图', screenshot: 'settings.png' }));
    writeFileSync(
      join(cwd, 'settings.png'),
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    );
    function snapshot(source: string, id: number, durationMs: number) {
      writeFileSync(join(cwd, file), source);
      git('add', '--', file);
      git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'snapshot');
      const run = {
        summary: { selected: 1, executed: 1, passed: 1, failed: 0, skipped: 0 },
        results: [{ titlePath: ['shared behavior'], targetId: 'logic', status: 'passed', attempts: [{ durationMs }] }],
      };
      writeFileSync(join(cwd, 'report.json'), JSON.stringify({ run }));
      const side = id === 11 ? 'old' : 'new';
      writeFileSync(join(cwd, 'evidence', side + '.json'), JSON.stringify({ title: side, screenshot: 'view/settings.png' }));
      git(
        'archive',
        '--format=zip',
        '--add-file=report.json',
        '--add-file=settings.png',
        '--prefix=view/',
        '--add-file=settings.png',
        '--prefix=evidence/',
        '--add-file=evidence/' + side + '.json',
        '--add-file=evidence/unrelated.json',
        '--output=' + id + '.zip',
        'HEAD',
      );
      return git('rev-parse', 'HEAD');
    }
    const base = snapshot(preview ? 'base\n' : 'export function removedContract() {}\n', 11, 100);
    const head = snapshot(preview ? 'updated\n' : 'export function publicContract() {}\nfunction internalChange() {}\n', 12, 300);
    writeFileSync(join(cwd, 'github.mjs'), github);
    writeFileSync(join(cwd, 'writes.jsonl'), '');
    const result = spawnSync(process.execPath, ['--import', './github.mjs', review], {
      cwd,
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
      env: {
        ...local,
        REPO: 'owner/repo',
        PR_NUMBER: '1',
        GH_TOKEN: 'fake',
        FILE: file,
        BASE: base,
        HEAD_SHA: head,
        DRY_RUN: preview || screens ? '1' : '0',
        FAILURES: scenario === 'failure' ? '4' : '3',
      },
    });
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(scenario === 'failure' ? 1 : 0);
    const writes: WriteRequest[] = readFileSync(join(cwd, 'writes.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const read = (name: string) => readFileSync(join(local.OUT_DIR, name), 'utf8');
    return {
      head,
      writes,
      visual: read('visual-diff.html'),
      stderr: result.stderr,
      behavior: read('behavior-diff.html'),
      summary: read('review-summary.md'),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const artifacts = 'https://github.com/owner/repo/pull/1/artifacts/';

test.describe('PR 审查卡片离线发布', { platforms: ['node'], tags: ['docs', 'standards', 'green-zone'] }, () => {
  test('界面预览按相对路径区分同名图片，分别标明新增与移除场景缺少的一侧', () => {
    const { writes, visual } = runReview('screens');
    expect(writes).toEqual([]);
    expect(visual.match(/<img /gu)).toHaveLength(2);
    expect(visual).toContain('alt="old 修改前"');
    expect(visual).toContain('alt="new 修改后"');
    expect(visual).toContain('基线无对应截图');
    expect(visual).toContain('当前提交无对应截图');
  });

  test('纯文档预览不声称运行时变更已覆盖，也不上传或评论', () => {
    const { behavior, summary, writes, visual } = runReview('preview');
    expect(visual).toContain('README.md');
    expect(visual).toContain('+updated');
    expect(visual).not.toContain('<img');
    expect(visual).not.toContain('无关设置截图');
    expect(visual).not.toContain('<svg');
    expect(writes).toEqual([]);
    expect(summary).toContain('[变更概览](' + artifacts + 'preview)');
    expect(behavior).toContain('本 PR 没有运行时源码改动');
    expect(behavior).not.toContain('运行时改动均有同名测试文件变更');
  });

  test('展示公共契约、测试缺口和耗时变化，摘要第 4 次上传成功后发布卡片链接', () => {
    const { head, behavior, summary, writes } = runReview('recover');
    expect(behavior).toContain('API 与公共契约影响');
    expect(behavior).toContain('src/host.ts');
    expect(behavior).toContain('+ publicContract');
    expect(behavior).toContain('− removedContract');
    expect(behavior).not.toContain('internalChange');
    expect(behavior).toContain('测试覆盖提示');
    expect(behavior).toContain('以下运行时文件没有同名的测试文件改动');
    expect(behavior).toContain('性能耗时对比');
    expect(behavior).toContain('shared behavior');
    expect(behavior).toContain('+200 ms');
    expect(behavior).toContain('不替代性能基准测试');
    const upload = writes.find((request) => request.path === 'pulls/1/artifacts/' + encodeURIComponent('行为对比'));
    expect(upload).toMatchObject({ method: 'PUT', payload: { type: 'embedded_html', commit_oid: head, body: behavior } });
    expect(summary).toContain('[变更概览](' + artifacts + '42)');
    expect(writes.length).toBe(9);
    for (const request of writes.slice(4, 8)) {
      expect(request).toMatchObject({
        method: 'PUT',
        path: 'pulls/1/artifacts/' + encodeURIComponent('审查摘要'),
        payload: { type: 'generic', commit_oid: head },
      });
    }
    expect(writes[7].payload.body).toBe(summary);
    expect(writes[8]).toMatchObject({ method: 'POST', path: 'issues/1/comments' });
    expect(writes[8].payload.body).toContain('[审查摘要](' + artifacts + '46)');
    expect(writes[8].payload.body).toContain('[变更概览](' + artifacts + '42)');
  });

  test('摘要连续 4 次上传失败后命令报错退出，不发布成功评论', { tags: ['good'] }, () => {
    const { writes, stderr } = runReview('failure');
    expect(stderr).toContain('审查摘要 upload failed after 4 attempts');
    expect(writes.filter((request) => request.path === 'pulls/1/artifacts/' + encodeURIComponent('审查摘要')).length).toBe(4);
    expect(writes.length).toBe(8);
    expect(writes.every((request) => request.method === 'PUT')).toBe(true);
  });
});
