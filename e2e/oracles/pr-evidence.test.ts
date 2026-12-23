import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import {
  changedPaths,
  issueNumber,
  verifyCodeReview,
  verifyReview,
  verifyChecks,
  mergeRisk,
  validateEvidence,
  verifyIssue,
} from '../../scripts/helpers/pr-evidence.ts';

const sha = 'a'.repeat(40);
const issue = '## 验收标准\n\n- [ ] A1 请求成功\n- [ ] A2 关闭后不外发\n\n## 风险与回退\n\n回退';
const pull = [
  'Closes #17',
  '验证提交 `' + sha + '`',
  '## 变更',
  '按服务和能力开关决定请求。',
  '## 验收证据',
  '- [x] A1 启用时观察到一次请求。',
  '- [x] A2 关闭后观察到零次请求。',
  '## 验证',
  '- `pnpm check` 退出 0',
  '- `pnpm e2e` 退出 0',
  '## 未测范围',
  '没有调用真实账户。',
  '## 风险与回退',
  '回退该提交，恢复原设置。',
].join('\n\n');
const noImage = () => {
  throw new Error('unexpected image');
};
const validate = (body = pull, spec = issue, paths = ['docs/GUIDE.md']) => validateEvidence(body, spec, sha, paths, noImage);

test('a PR includes both rename paths and deletions but excludes changes confined to the base', () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-paths-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'empty');
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_TEMPLATE_DIR: hooks,
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'core.hooksPath=' + hooks, ...args], {
      cwd,
      env,
      encoding: 'utf8',
    }).trim();
  try {
    mkdirSync(cwd);
    mkdirSync(hooks);
    git('init', '-q', '--object-format=sha1', '-b', 'main');
    writeFileSync(join(cwd, 'old.ts'), 'original');
    writeFileSync(join(cwd, 'delete.ts'), 'removed');
    git('add', '.');
    git('commit', '-qm', 'base');
    const fork = git('rev-parse', 'HEAD');
    writeFileSync(join(cwd, 'main.ts'), 'unrelated');
    git('add', '.');
    git('commit', '-qm', 'main');
    const base = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach', fork);
    git('mv', 'old.ts', 'new name.ts');
    git('rm', '-q', 'delete.ts');
    git('commit', '-qm', 'candidate');
    expect(changedPaths(base, git('rev-parse', 'HEAD'), cwd)).toEqual(['delete.ts', 'new name.ts', 'old.ts']);
    const image = new PNG({ width: 1920, height: 1200 });
    image.data.fill(255);
    mkdirSync(join(cwd, 'assets', 'acceptance'), { recursive: true });
    const deletedPath = join(cwd, 'assets', 'acceptance', '17-deleted.png');
    writeFileSync(deletedPath, PNG.sync.write(image));
    git('add', '.');
    git('commit', '-qm', 'previous screenshot');
    const previous = git('rev-parse', 'HEAD');
    rmSync(deletedPath);
    writeFileSync(join(cwd, 'assets', 'acceptance', '17-empty.png'), '');
    mkdirSync(join(cwd, 'src', 'client'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'client', 'style.ts'), 'export {};');
    const labels = ['变更前', '变更后'];
    for (const [index] of labels.entries()) {
      image.data[0] = index;
      const bytes = PNG.sync.write(image, { deflateLevel: 0 });
      expect(bytes.length).toBeGreaterThan(8 * 1024 * 1024);
      if (index === 0) writeFileSync(join(cwd, 'assets', 'acceptance', '17-same.png'), PNG.sync.write(image));
      writeFileSync(join(cwd, 'assets', 'acceptance', '17-' + index + '.png'), bytes);
    }
    git('add', '.');
    git('commit', '-qm', 'large desktop evidence');
    const head = git('rev-parse', 'HEAD');
    const body = [
      pull.replace(sha, head),
      ...labels.map(
        (label, index) =>
          '![' + label + '](https://raw.githubusercontent.com/qikairo7/dsh-reach/' + head + '/assets/acceptance/17-' + index + '.png)',
      ),
    ].join('\n\n');
    const helper = new URL('../../scripts/helpers/pr-evidence.ts', import.meta.url).href;
    const inspect = (evidence: string) => {
      const script =
        'import {checkPull} from ' +
        JSON.stringify(helper) +
        '; console.log(checkPull(' +
        JSON.stringify({ body: evidence, base: { ref: 'main', sha: previous }, head: { sha: head } }) +
        ',()=>(' +
        JSON.stringify({ number: 17, state: 'open', body: issue }) +
        ')));';
      return spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
    };
    const valid = inspect(body);
    expect(valid.status).toBe(0);
    expect(valid.stdout).toContain('medium');
    const duplicate = inspect(body.replace('17-1.png', '17-same.png'));
    expect(duplicate.status).toBe(1);
    expect(duplicate.stderr).toContain('变更前后截图内容相同');
    expect(changedPaths(previous, head, cwd)).toContain('assets/acceptance/17-deleted.png');
    const missing = inspect(body.replace('17-1.png', '17-deleted.png'));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('截图须为可从仓库读取的 Git 文件');
    expect(missing.stderr).toContain('assets/acceptance/17-deleted.png');
    expect(missing.stderr).not.toContain('fatal:');
    const empty = inspect(body.replace('17-0.png', '17-empty.png'));
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('截图文件为空');
    expect(empty.stderr).toContain('assets/acceptance/17-empty.png');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('one open same-repository issue and all of its criteria are required', () => {
  expect(issueNumber(pull)).toBe(17);
  expect(verifyIssue({ number: 17, state: 'open', body: issue }, 17)).toBe(issue);
  expect(() => validate()).not.toThrow();
  for (const wrong of [
    { number: 18, state: 'open', body: issue },
    { number: 17, state: 'closed', body: issue },
    { number: 17, state: 'open', body: issue, pull_request: {} },
    { number: 17, state: 'open', body: null },
  ])
    expect(() => verifyIssue(wrong, 17)).toThrow();
  for (const wrong of [
    pull.replace('Closes #17', ''),
    pull + '\nFixes #18',
    pull + '\n<!-- Fixes #18 -->',
    pull + '\nResolves: https://github.com/qikairo7/dsh-reach/issues/22',
    pull.replace('#17', 'other/repo#17'),
    pull.replace('#17', '#0'),
    pull + '\nCloses #17',
    pull + '\nCloses other/repo#19',
  ])
    expect(() => issueNumber(wrong)).toThrow();
  expect(() => issueNumber(pull, 'feat(设置): 保存偏好\n\nFixes #18')).toThrow();
  expect(() => issueNumber(pull, 'feat(设置): 保存偏好\n\nRef #18')).not.toThrow();
  for (const wrong of [
    issue.replace('A2', 'A1'),
    issue.replace('A2', 'A3'),
    '',
    issue + '\n- [ ] A4 unrelated'.replace('unrelated', '') + '\n## 验收标准\n- [ ] A1 不同',
  ])
    expect(() => validate(pull, wrong)).toThrow();
});

test('visible type arguments and links are allowed without accepting hidden evidence', () => {
  const details = (value: string) => pull.replace('启用时观察到一次请求。', value);
  for (const value of [
    '`Array<string>` 有 2 项。',
    '上游 <https://example.org> 返回 200。',
    '详情见 [3 个报错](logs/app.log "运行日志")，已全部消失。',
    '页面已显示 [校验结果](https://example.org "报告")。',
    '`<!--` 被当成 1 个文本片段。',
  ])
    expect(() => validate(details(value))).not.toThrow();
  for (const value of [
    '<span hidden>观察到 2 项。</span>',
    '结果 <!-- 抓取了 2 次 -->',
    '结果 <!-- 抓取了 2 次',
    '上游 [页面](https://example.org "<!-- 2 次 -->") 返回 200。',
    '详情见 [运行日志](logs/app.log "3 个报错")，已全部消失。',
    '正文 [文档](https://example.org "3 项请求成功")。',
  ])
    expect(() => validate(details(value))).toThrow();
});

test('evidence is bound to the head and records completion, checks, omissions and rollback', () => {
  for (const wrong of [
    pull.replace(sha, 'b'.repeat(40)),
    pull.replace('A2', 'A1'),
    pull.replace('[x] A1', '[ ] A1'),
    pull.replace('A2 关闭后观察到零次请求。', 'A2 '),
    pull.replace('A2', 'A3'),
    ...[
      '运行正常。',
      '符合预期。',
      '验证已通过',
      '全部已完成',
      '验收完成',
      '已完成',
      '已通过',
      '待验证',
      'N/A',
      '待填写',
      '替换为对应该编号的实际观察',
      '...',
      '✅✅✅',
      '   ',
      '**通过**',
    ].map((value) => pull.replace('启用时观察到一次请求。', value)),
    ...['div hidden', 'template', 'details'].map((tag) => '<' + tag + '>\n\n' + pull + '\n\n</' + tag.split(' ')[0] + '>'),
    pull.replace('回退该提交，恢复原设置。', '待确认'),
    pull.replace('没有调用真实账户。', 'TBD'),
    pull.replace('退出 0', '退出 1'),
    pull.replace('退出 0', '退出 01'),
    pull.replace('pnpm e2e', 'pnpm e2e:live'),
    pull.replace('## 风险与回退', '## 省略'),
    pull.replace('没有调用真实账户。', ''),
    pull.replace('## 验收证据', '<!--\n## 验收证据').replace('## 验证', '-->\n## 验证'),
    pull.replace('## 验收证据', '```\n## 验收证据').replace('## 验证', '```\n## 验证'),
  ])
    expect(() => validate(wrong), wrong).toThrow();
});

test('UI screenshots come from distinct desktop PNGs in the same revision', () => {
  const files = ['src/client/page.ts', 'assets/acceptance/17-0.png', 'assets/acceptance/17-1.png'];
  const images = ['变更前', '变更后']
    .map(
      (title, index) =>
        '![' + title + '](https://raw.githubusercontent.com/qikairo7/dsh-reach/' + sha + '/assets/acceptance/17-' + index + '.png)',
    )
    .join('\n');
  const body = pull + '\n\n' + images;
  const shot = readFileSync('assets/settings-overview.png');
  const picture = PNG.sync.read(shot);
  const same = PNG.sync.write(picture, { deflateLevel: 1 });
  picture.data.fill(80, 0, 4096);
  const second = PNG.sync.write(picture);
  const read = (path: string) => (path.endsWith('1.png') ? second : shot);
  expect(() => validate(pull, issue, files)).toThrow();
  expect(() => validateEvidence(body, issue, sha, files, read)).not.toThrow();
  expect(() => validateEvidence(body, issue, sha, files, () => shot)).toThrow();
  const forged = Buffer.concat([shot.subarray(0, 32), Buffer.alloc(8)]);
  const broken = Buffer.from(second);
  broken[broken.length - 16] ^= 1;
  for (const invalid of [same, forged, broken, Buffer.concat([second, Buffer.alloc(1)])]) {
    expect(() => validateEvidence(body, issue, sha, files, (p) => (p.endsWith('1.png') ? invalid : shot))).toThrow();
  }
  expect(() => validateEvidence(body, issue, sha, ['src/client/page.ts'], read)).toThrow();
  expect(() => validate(pull, issue, ['assets/icon.png'])).toThrow();
  for (const wrong of [
    body.replace('变更后', '变更前'),
    body.replace('raw.githubusercontent.com', 'example.com'),
    body.replace('17-0', '../0'),
    body.replace('17-0', '17-1'),
    body.replaceAll('/' + sha + '/', '/main/'),
  ])
    expect(() => validateEvidence(wrong, issue, sha, files, read)).toThrow();
  expect(() => validateEvidence(body, issue, sha, files, () => Buffer.from('not a PNG'))).toThrow();
  expect(() => validateEvidence(body, issue, sha, files, () => readFileSync('assets/icon.png'))).toThrow();
});

test('high and unknown risks never enter the automatic merge path', () => {
  expect(mergeRisk(['docs/GUIDE.md'])).toBe('low');
  expect(mergeRisk(['src/client/style.ts', 'README.md'])).toBe('medium');
  for (const path of [
    '.github/workflows/check.yml',
    '.githooks/pre-push',
    'db/migrations/001.sql',
    'scripts/verify-published.ts',
    'src/credentials.ts',
    'src/quota.ts',
    'src/client/migrations/test.ts',
    'arbitrary.sh',
    'AGENTS.md',
    'package.json',
  ])
    expect(mergeRisk(['README.md', path])).toBe('high');
  expect(mergeRisk([])).toBe('high');
});

test('merge requires success and an independent decision for this exact run', () => {
  const identity = { repository: 'qikairo7/dsh-reach', number: 17, headSha: sha, baseSha: 'b'.repeat(40), runId: 123, attempt: 2 };
  const review = { ...identity, reviewer: 'independent-review', decision: 'pass' };
  expect(() => verifyReview(review, identity)).not.toThrow();
  for (const diff of [
    { number: 1 },
    { reviewer: '' },
    { attempt: 1 },
    { runId: 124 },
    { decision: 'skip' },
    { headSha: 'c'.repeat(40) },
    { baseSha: sha },
    { repository: 'another/repo' },
  ]) {
    expect(() => verifyReview({ ...review, ...diff }, identity)).toThrow();
  }
  expect(() => verifyChecks([{ name: 'check', state: 'SUCCESS' }])).not.toThrow();
  for (const checks of [
    [],
    [{ name: 'other', state: 'SUCCESS' }],
    ...['SKIPPED', 'FAILURE', 'PENDING', 'NEUTRAL', 'CANCELLED'].map((state) => [{ name: 'check', state }]),
    [
      { name: 'check', state: 'SUCCESS' },
      { name: 'extra', state: 'SKIPPED' },
    ],
  ]) {
    expect(() => verifyChecks(checks)).toThrow();
  }
});

test('merge requires an independent subagent code review for every changed path', () => {
  const identity = { repository: 'qikairo7/dsh-reach', number: 17, headSha: sha, baseSha: 'b'.repeat(40), runId: 123, attempt: 2 };
  const paths = ['src/routes.ts', 'e2e/oracles/guard.test.ts'];
  const review = {
    schema: 'dsh-reach.code-review/v1',
    ...identity,
    reviewer: { kind: 'subagent', independent: true, id: 'reviewer-1' },
    decision: 'pass',
    reviewedAt: '2026-12-23T04:00:00.000Z',
    files: paths.map((path) => ({ path, status: 'reviewed' })),
    findings: [],
    unreviewed: [],
    commands: [
      { command: 'pnpm check', exitCode: 0 },
      { command: 'pnpm e2e', exitCode: 0 },
    ],
    limitations: [],
  };
  expect(() => verifyCodeReview(review, identity, paths)).not.toThrow();
  for (const wrong of [
    { ...review, schema: 'other' },
    { ...review, decision: 'fail' },
    { ...review, reviewer: { kind: 'human', independent: true, id: 'reviewer-1' } },
    { ...review, reviewer: { kind: 'subagent', independent: false, id: 'reviewer-1' } },
    { ...review, reviewer: { kind: 'subagent', independent: true, id: '' } },
    { ...review, reviewedAt: 'not-a-date' },
    { ...review, files: review.files.slice(0, 1) },
    { ...review, files: [...review.files, { ...review.files[0] }] },
    { ...review, files: [{ ...review.files[0], status: 'skipped' }, review.files[1]] },
    { ...review, findings: [{ path: paths[0], message: 'still broken', status: 'open', resolution: '' }] },
    { ...review, unreviewed: ['src/routes.ts'] },
    { ...review, commands: [{ command: 'pnpm check', exitCode: 0 }] },
    {
      ...review,
      commands: [
        { command: 'pnpm check', exitCode: 1 },
        { command: 'pnpm e2e', exitCode: 0 },
      ],
    },
    { ...review, limitations: [123] },
    { ...review, headSha: 'c'.repeat(40) },
    { ...review, attempt: 1 },
  ]) {
    expect(() => verifyCodeReview(wrong, identity, paths)).toThrow();
  }
});
