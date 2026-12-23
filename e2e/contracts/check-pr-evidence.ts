#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';
import {
  changedPaths,
  issueNumber,
  mergeRisk,
  validateEvidence,
  verifyChecks,
  verifyIssue,
  verifyReview,
} from '../../scripts/helpers/pr-evidence.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EVIDENCE_ENTRY = join(ROOT, 'scripts', 'helpers', 'pr-evidence.ts');
const TSX = import.meta.resolve('tsx');
const SHA = 'a'.repeat(40);
const ISSUE = '## 验收标准\n\n- [ ] A1 请求成功\n- [ ] A2 关闭后不外发\n\n## 风险与回退\n\n回退该提交';
const PULL = [
  'Closes #17',
  '验证提交 `' + SHA + '`',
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

function noImage(): Buffer {
  throw new Error('unexpected image read');
}

function validate(body = PULL, spec = ISSUE, paths: readonly string[] = ['docs/GUIDE.md']): void {
  validateEvidence(body, spec, SHA, paths, noImage);
}

function rejects(run: () => void): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof Error, 'rejection must surface an Error');
    return error.message;
  }
  assert.fail('invalid evidence must be rejected');
}

function cleanGitEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_')) env[name] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
  env.GIT_TEMPLATE_DIR = join(root, 'empty');
  return env;
}

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'core.hooksPath=' + env.GIT_TEMPLATE_DIR, ...args],
    {
      cwd,
      env,
      encoding: 'utf8',
    },
  ).trim();
}

function changedPathsIncludeRenameDeleteButNotBaseOnly(): string {
  const root = mkdtempSync(join(tmpdir(), 'pr-paths-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'empty');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(hooks, { recursive: true });
  const env = cleanGitEnv(root);
  try {
    git(cwd, env, 'init', '-q', '--object-format=sha1', '-b', 'main');
    writeFileSync(join(cwd, 'old.ts'), 'original');
    writeFileSync(join(cwd, 'delete.ts'), 'removed');
    git(cwd, env, 'add', '.');
    git(cwd, env, 'commit', '-qm', 'base');
    const fork = git(cwd, env, 'rev-parse', 'HEAD');
    writeFileSync(join(cwd, 'main.ts'), 'unrelated');
    git(cwd, env, 'add', '.');
    git(cwd, env, 'commit', '-qm', 'main');
    const base = git(cwd, env, 'rev-parse', 'HEAD');
    git(cwd, env, 'checkout', '-q', '--detach', fork);
    git(cwd, env, 'mv', 'old.ts', 'new name.ts');
    git(cwd, env, 'rm', '-q', 'delete.ts');
    git(cwd, env, 'commit', '-qm', 'candidate');
    const head = git(cwd, env, 'rev-parse', 'HEAD');
    const paths = changedPaths(base, head, cwd);
    assert.deepEqual(paths, ['delete.ts', 'new name.ts', 'old.ts'], 'renames keep both paths and deletions stay listed');
    assert.equal(paths.includes('main.ts'), false, 'changes confined to the base must be excluded');
    return paths.join(', ');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function issueAndCriteriaAreRequired(): string {
  assert.equal(issueNumber(PULL), 17);
  assert.equal(verifyIssue({ number: 17, state: 'open', body: ISSUE }, 17), ISSUE);
  validate();
  for (const wrong of [
    { number: 18, state: 'open', body: ISSUE },
    { number: 17, state: 'closed', body: ISSUE },
    { number: 17, state: 'open', body: ISSUE, pull_request: {} },
    { number: 17, state: 'open', body: null },
  ]) {
    rejects(() => verifyIssue(wrong, 17));
  }
  for (const wrong of [
    PULL.replace('Closes #17', ''),
    PULL + '\nFixes #18',
    PULL + '\n<!-- Fixes #18 -->',
    PULL + '\nResolves: https://github.com/qikairo7/dsh-reach/issues/22',
    PULL.replace('#17', 'other/repo#17'),
    PULL.replace('#17', '#0'),
    PULL + '\nCloses #17',
    PULL + '\nCloses other/repo#19',
  ]) {
    rejects(() => issueNumber(wrong));
  }
  rejects(() => issueNumber(PULL, 'feat(设置): 保存偏好\n\nFixes #18'));
  assert.doesNotThrow(() => issueNumber(PULL, 'feat(设置): 保存偏好\n\nRef #18'));
  for (const wrong of [
    ISSUE.replace('A2', 'A1'),
    ISSUE.replace('A2', 'A3'),
    '',
    ISSUE + '\n- [ ] A4 unrelated'.replace('unrelated', '') + '\n## 验收标准\n- [ ] A1 不同',
  ]) {
    rejects(() => validate(PULL, wrong));
  }
  return 'issue number, open state, criteria parity and single close directive enforced';
}

function visibleTypeArgumentsAndLinksAllowedButHiddenEvidenceRejected(): string {
  const details = (value: string): string => PULL.replace('启用时观察到一次请求。', value);
  for (const value of [
    '`Array<string>` 有 2 项。',
    '上游 <https://example.org> 返回 200。',
    '详情见 [3 个报错](logs/app.log "运行日志")，已全部消失。',
    '页面已显示 [校验结果](https://example.org "报告")。',
    '`<!--` 被当成 1 个文本片段。',
  ]) {
    assert.doesNotThrow(() => validate(details(value)), value);
  }
  const hidden = [
    '<span hidden>观察到 2 项。</span>',
    '结果 <!-- 抓取了 2 次 -->',
    '结果 <!-- 抓取了 2 次',
    '上游 [页面](https://example.org "<!-- 2 次 -->") 返回 200。',
    '详情见 [运行日志](logs/app.log "3 个报错")，已全部消失。',
    '正文 [文档](https://example.org "3 项请求成功")。',
  ];
  for (const value of hidden) {
    rejects(() => validate(details(value)));
  }
  return `allowed=${String(5)} rejected=${String(hidden.length)}`;
}

function evidenceBoundToHeadAndRequiredSections(): string {
  const weak = [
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
  ];
  const wrongs: string[] = [
    PULL.replace(SHA, 'b'.repeat(40)),
    PULL.replace('A2', 'A1'),
    PULL.replace('[x] A1', '[ ] A1'),
    PULL.replace('A2 关闭后观察到零次请求。', 'A2 '),
    PULL.replace('A2', 'A3'),
    ...weak.map((value) => PULL.replace('启用时观察到一次请求。', value)),
    ...['div hidden', 'template', 'details'].map((tag) => '<' + tag + '>\n\n' + PULL + '\n\n</' + tag.split(' ')[0] + '>'),
    PULL.replace('回退该提交，恢复原设置。', '待确认'),
    PULL.replace('没有调用真实账户。', 'TBD'),
    PULL.replace('退出 0', '退出 1'),
    PULL.replace('退出 0', '退出 01'),
    PULL.replace('pnpm e2e', 'pnpm e2e:live'),
    PULL.replace('## 风险与回退', '## 省略'),
    PULL.replace('没有调用真实账户。', ''),
    PULL.replace('## 验收证据', '<!--\n## 验收证据').replace('## 验证', '-->\n## 验证'),
    PULL.replace('## 验收证据', '```\n## 验收证据').replace('## 验证', '```\n## 验证'),
  ];
  for (const wrong of wrongs) rejects(() => validate(wrong));
  return `weak=${String(weak.length)} rejected=${String(wrongs.length)}`;
}

function screenshotCases(): readonly { readonly label: string; readonly body: string }[] {
  const images = ['变更前', '变更后']
    .map(
      (title, index) =>
        '![' + title + '](https://raw.githubusercontent.com/qikairo7/dsh-reach/' + SHA + '/assets/acceptance/17-' + index + '.png)',
    )
    .join('\n');
  return [
    { label: 'duplicate label', body: PULL + '\n\n' + images.replace('变更后', '变更前') },
    { label: 'foreign host', body: PULL + '\n\n' + images.replace('raw.githubusercontent.com', 'example.com') },
    { label: 'path traversal', body: PULL + '\n\n' + images.replace('17-0', '../0') },
    { label: 'same image path', body: PULL + '\n\n' + images.replace('17-0', '17-1') },
    { label: 'moving ref', body: PULL + '\n\n' + images.replaceAll('/' + SHA + '/', '/main/') },
  ];
}

function screenshotsComeFromDistinctDesktopPngs(): string {
  const files = ['src/client/page.ts', 'assets/acceptance/17-0.png', 'assets/acceptance/17-1.png'];
  const images = ['变更前', '变更后']
    .map(
      (title, index) =>
        '![' + title + '](https://raw.githubusercontent.com/qikairo7/dsh-reach/' + SHA + '/assets/acceptance/17-' + index + '.png)',
    )
    .join('\n');
  const body = PULL + '\n\n' + images;
  const shot = readFileSync(join(ROOT, 'assets', 'settings-overview.png'));
  const picture = PNG.sync.read(shot);
  const samePixels = PNG.sync.write(picture, { deflateLevel: 1 });
  picture.data.fill(80, 0, 4096);
  const second = PNG.sync.write(picture);
  const read = (path: string): Buffer => (path.endsWith('1.png') ? second : shot);
  rejects(() => validate(PULL, ISSUE, files));
  assert.doesNotThrow(() => validateEvidence(body, ISSUE, SHA, files, read));
  rejects(() => validateEvidence(body, ISSUE, SHA, files, () => shot));
  const forged = Buffer.concat([shot.subarray(0, 32), Buffer.alloc(8)]);
  const broken = Buffer.from(second);
  broken[broken.length - 16] ^= 1;
  for (const invalid of [samePixels, forged, broken, Buffer.concat([second, Buffer.alloc(1)])]) {
    rejects(() => validateEvidence(body, ISSUE, SHA, files, (path) => (path.endsWith('1.png') ? invalid : shot)));
  }
  rejects(() => validateEvidence(body, ISSUE, SHA, ['src/client/page.ts'], read));
  rejects(() => validate(PULL, ISSUE, ['assets/icon.png']));
  for (const wrong of screenshotCases()) {
    rejects(() => validateEvidence(wrong.body, ISSUE, SHA, files, read));
  }
  rejects(() => validateEvidence(body, ISSUE, SHA, files, () => Buffer.from('not a PNG')));
  rejects(() => validateEvidence(body, ISSUE, SHA, files, () => readFileSync(join(ROOT, 'assets', 'icon.png'))));
  return 'pixel identity, PNG integrity, desktop viewport, revision binding and path shape enforced';
}

function highAndUnknownRisksNeverMerge(): string {
  assert.equal(mergeRisk(['docs/GUIDE.md']), 'low');
  assert.equal(mergeRisk(['src/client/style.ts', 'README.md']), 'medium');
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
  ]) {
    assert.equal(mergeRisk(['README.md', path]), 'high', `${path} must be high risk`);
  }
  assert.equal(mergeRisk([]), 'high', 'empty diff must not be low risk');
  return 'low/medium/high/unknown classified';
}

function mergeRequiresSuccessAndIndependentDecisionForExactRun(): string {
  const identity = { repository: 'qikairo7/dsh-reach', number: 17, headSha: SHA, baseSha: 'b'.repeat(40), runId: 123, attempt: 2 };
  const review = { ...identity, reviewer: 'independent-review', decision: 'pass' };
  assert.doesNotThrow(() => verifyReview(review, identity));
  for (const diff of [
    { number: 1 },
    { reviewer: '' },
    { attempt: 1 },
    { runId: 124 },
    { decision: 'skip' },
    { headSha: 'c'.repeat(40) },
    { baseSha: SHA },
    { repository: 'another/repo' },
  ]) {
    rejects(() => verifyReview({ ...review, ...diff }, identity));
  }
  assert.doesNotThrow(() => verifyChecks([{ name: 'check', state: 'SUCCESS' }]));
  for (const checks of [
    [],
    [{ name: 'other', state: 'SUCCESS' }],
    ...['SKIPPED', 'FAILURE', 'PENDING', 'NEUTRAL', 'CANCELLED'].map((state) => [{ name: 'check', state }]),
    [
      { name: 'check', state: 'SUCCESS' },
      { name: 'extra', state: 'SKIPPED' },
    ],
  ]) {
    rejects(() => verifyChecks(checks));
  }
  return 'run identity and required checks enforced';
}

interface EvidenceFixture {
  readonly root: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly previous: string;
  readonly head: string;
  readonly body: string;
  readonly issuePath: string;
}

function makeEvidenceFixture(): EvidenceFixture {
  const root = mkdtempSync(join(tmpdir(), 'pr-evidence-cli-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'empty');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(hooks, { recursive: true });
  const env = cleanGitEnv(root);
  git(cwd, env, 'init', '-q', '--object-format=sha1', '-b', 'main');
  writeFileSync(join(cwd, 'README.md'), 'base\n');
  git(cwd, env, 'add', '.');
  git(cwd, env, 'commit', '-qm', 'base');
  const image = new PNG({ width: 1920, height: 1200 });
  image.data.fill(255);
  mkdirSync(join(cwd, 'assets', 'acceptance'), { recursive: true });
  const deletedPath = join(cwd, 'assets', 'acceptance', '17-deleted.png');
  writeFileSync(deletedPath, PNG.sync.write(image));
  git(cwd, env, 'add', '.');
  git(cwd, env, 'commit', '-qm', 'previous screenshot');
  const previous = git(cwd, env, 'rev-parse', 'HEAD');
  rmSync(deletedPath);
  writeFileSync(join(cwd, 'assets', 'acceptance', '17-empty.png'), '');
  mkdirSync(join(cwd, 'src', 'client'), { recursive: true });
  writeFileSync(join(cwd, 'src', 'client', 'style.ts'), 'export {};');
  const labels = ['变更前', '变更后'];
  for (const [index] of labels.entries()) {
    image.data[0] = index;
    const bytes = PNG.sync.write(image, { deflateLevel: 0 });
    assert.ok(bytes.length > 8 * 1024 * 1024, 'fixture PNG must exceed the REST byte limit');
    if (index === 0) writeFileSync(join(cwd, 'assets', 'acceptance', '17-same.png'), PNG.sync.write(image));
    writeFileSync(join(cwd, 'assets', 'acceptance', '17-' + String(index) + '.png'), bytes);
  }
  git(cwd, env, 'add', '.');
  git(cwd, env, 'commit', '-qm', 'large desktop evidence');
  const head = git(cwd, env, 'rev-parse', 'HEAD');
  const body = [
    PULL.replace(SHA, head),
    ...labels.map(
      (label, index) =>
        '![' +
        label +
        '](https://raw.githubusercontent.com/qikairo7/dsh-reach/' +
        head +
        '/assets/acceptance/17-' +
        String(index) +
        '.png)',
    ),
  ].join('\n\n');
  const issuePath = join(root, 'issue.json');
  writeFileSync(issuePath, JSON.stringify({ number: 17, state: 'open', body: ISSUE }));
  return { root, cwd, env, previous, head, body, issuePath };
}

function runEvidenceCli(
  fixture: EvidenceFixture,
  body: string,
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const eventPath = join(fixture.root, 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify({
      repository: { full_name: 'qikairo7/dsh-reach' },
      pull_request: {
        number: 17,
        title: 'docs(指南): 更新操作指南',
        body,
        base: { ref: 'main', sha: fixture.previous },
        head: { sha: fixture.head },
      },
    }),
  );
  const result = spawnSync(process.execPath, ['--import', TSX, EVIDENCE_ENTRY, fixture.issuePath], {
    cwd: fixture.cwd,
    env: { ...fixture.env, GITHUB_EVENT_PATH: eventPath },
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function evidenceCliAcceptsValidAndRejectsTamperedScreenshots(): string {
  const fixture = makeEvidenceFixture();
  try {
    const valid = runEvidenceCli(fixture, fixture.body);
    assert.equal(valid.status, 0, `valid evidence must pass: ${valid.stderr}`);
    assert.match(valid.stdout, /medium/u);
    const duplicate = runEvidenceCli(fixture, fixture.body.replace('17-1.png', '17-same.png'));
    assert.equal(duplicate.status, 1, 'duplicate screenshots must fail');
    assert.match(duplicate.stderr, /变更前后截图内容相同/u);
    const missing = runEvidenceCli(fixture, fixture.body.replace('17-1.png', '17-deleted.png'));
    assert.equal(missing.status, 1, 'deleted screenshots must fail');
    assert.match(missing.stderr, /截图须为可从仓库读取的 Git 文件/u);
    assert.match(missing.stderr, /assets\/acceptance\/17-deleted\.png/u);
    assert.equal(missing.stderr.includes('fatal:'), false, 'git failures must not leak raw stderr');
    const empty = runEvidenceCli(fixture, fixture.body.replace('17-0.png', '17-empty.png'));
    assert.equal(empty.status, 1, 'empty screenshots must fail');
    assert.match(empty.stderr, /截图文件为空/u);
    assert.match(empty.stderr, /assets\/acceptance\/17-empty\.png/u);
    const wrongHead = runEvidenceCli(fixture, fixture.body.replace(fixture.head, 'e'.repeat(40)));
    assert.equal(wrongHead.status, 1, 'evidence bound to another head must fail');
    return `valid=${String(valid.status)} duplicate=${String(duplicate.status)} missing=${String(missing.status)} empty=${String(empty.status)} wrongHead=${String(wrongHead.status)}`;
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

const registry = createInvariantRegistry();

registry.invariant('pr-evidence-changed-paths-rename-delete-base-only', changedPathsIncludeRenameDeleteButNotBaseOnly);
registry.invariant('pr-evidence-issue-and-criteria', issueAndCriteriaAreRequired);
registry.invariant('pr-evidence-visible-only', visibleTypeArgumentsAndLinksAllowedButHiddenEvidenceRejected);
registry.invariant('pr-evidence-bound-to-head-and-sections', evidenceBoundToHeadAndRequiredSections);
registry.invariant('pr-evidence-screenshots-same-revision', screenshotsComeFromDistinctDesktopPngs);
registry.invariant('pr-evidence-merge-risk', highAndUnknownRisksNeverMerge);
registry.invariant('pr-evidence-review-and-checks-identity', mergeRequiresSuccessAndIndependentDecisionForExactRun);
registry.invariant('pr-evidence-cli', evidenceCliAcceptsValidAndRejectsTamperedScreenshots);

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
