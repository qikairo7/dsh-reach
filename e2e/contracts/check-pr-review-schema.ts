#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MERGE_ENTRY = join(ROOT, 'scripts', 'helpers', 'merge-pr.ts');
const TSX = import.meta.resolve('tsx');
const REQUIRED_CHECK = /必过检查缺失、未通过或被跳过/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanGitEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_') && name !== 'NODE_OPTIONS') env[name] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
  env.GIT_TEMPLATE_DIR = join(root, 'empty-templates');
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

const PRELOAD_SOURCE = [
  "import childProcess from 'node:child_process';",
  "import { appendFileSync, readFileSync } from 'node:fs';",
  "import { syncBuiltinESMExports } from 'node:module';",
  'const original = childProcess.execFileSync;',
  'childProcess.execFileSync = (file, args, options) => {',
  '  const scenario = JSON.parse(readFileSync(process.env.DSH_FAKE_MERGE_SCENARIO, "utf8"));',
  '  if (file === "gh") {',
  '    appendFileSync(process.env.DSH_FAKE_MERGE_LOG, JSON.stringify(args) + "\\n");',
  '    if (args[0] === "api" && String(args[1]).includes("/pulls/")) return JSON.stringify(scenario.pull);',
  '    if (args[0] === "api" && String(args[1]).includes("/issues/")) return JSON.stringify(scenario.issue);',
  '    if (args[0] === "pr" && args[1] === "checks") return JSON.stringify(scenario.checks);',
  '    if (args[0] === "pr" && args[1] === "merge") return "merged\\n";',
  '    throw new Error("unexpected fake gh call: " + args.join(" "));',
  '  }',
  '  if (file === process.execPath && Array.isArray(args) && args.some((arg) => String(arg).endsWith("scripts/pr-artifacts/review.ts"))) {',
  '    return JSON.stringify(scenario.artifact);',
  '  }',
  '  return original(file, args, options);',
  '};',
  'syncBuiltinESMExports();',
].join('\n');

interface MergeFixture {
  readonly work: string;
  readonly repo: string;
  readonly env: NodeJS.ProcessEnv;
  readonly baseSha: string;
  readonly headSha: string;
  readonly scenarioPath: string;
  readonly logPath: string;
  readonly reviewPath: string;
  readonly reportPath: string;
}

function makeMergeFixture(): MergeFixture {
  const work = mkdtempSync(join(tmpdir(), 'dsh-pr-review-merge-'));
  const repo = join(work, 'repo');
  const hooks = join(work, 'empty-templates');
  mkdirSync(repo, { recursive: true });
  mkdirSync(hooks, { recursive: true });
  const env = cleanGitEnv(work);
  git(repo, env, 'init', '-q', '--object-format=sha1', '-b', 'main');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'GUIDE.md'), 'base guide\n');
  git(repo, env, 'add', '.');
  git(repo, env, 'commit', '-qm', 'base');
  const baseSha = git(repo, env, 'rev-parse', 'HEAD');
  git(repo, env, 'checkout', '-q', '-b', 'feature');
  writeFileSync(join(repo, 'docs', 'GUIDE.md'), 'updated guide\n');
  git(repo, env, 'add', '.');
  git(repo, env, 'commit', '-qm', 'docs: update guide');
  const headSha = git(repo, env, 'rev-parse', 'HEAD');
  git(repo, env, 'checkout', '-q', 'main');
  const issueBody = '## 验收标准\n\n- [ ] A1 请求成功\n\n## 风险与回退\n\n回退该提交\n';
  const pullBody = [
    'Closes #17',
    '',
    '验证提交 `' + headSha + '`',
    '',
    '## 变更',
    '',
    '更新操作指南。',
    '',
    '## 验收证据',
    '',
    '- [x] A1 启用时观察到一次请求。',
    '',
    '## 验证',
    '',
    '- `pnpm check` 退出 0',
    '- `pnpm e2e` 退出 0',
    '',
    '## 未测范围',
    '',
    '没有调用真实账户。',
    '',
    '## 风险与回退',
    '',
    '回退该提交，恢复原设置。',
  ].join('\n');
  const identity = {
    repository: 'qikairo7/dsh-reach',
    number: 17,
    state: 'open',
    title: 'docs(指南): 更新操作指南',
    headSha,
    baseSha,
    runId: 123,
    attempt: 2,
  };
  const scenario = {
    pull: {
      number: 17,
      state: 'open',
      draft: false,
      mergeable_state: 'clean',
      title: identity.title,
      body: pullBody,
      head: { repo: { full_name: 'qikairo7/dsh-reach' }, sha: headSha },
      base: { ref: 'main', sha: baseSha, repo: { full_name: 'qikairo7/dsh-reach' } },
    },
    issue: { number: 17, state: 'open', body: issueBody },
    checks: [
      { name: 'check', state: 'SUCCESS' },
      { name: 'agent-e2e', state: 'SUCCESS' },
    ],
    artifact: { identity },
  };
  const scenarioPath = join(work, 'scenario.json');
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  const logPath = join(work, 'gh-calls.log');
  writeFileSync(logPath, '');
  const reviewPath = join(work, 'independent-review.json');
  writeFileSync(reviewPath, JSON.stringify({ ...identity, reviewer: 'independent-review', decision: 'pass' }));
  const reportPath = join(work, 'code-review.json');
  const report = {
    schema: 'dsh-reach.code-review/v1',
    ...identity,
    reviewer: { kind: 'subagent', independent: true, id: 'reviewer-1' },
    decision: 'pass',
    reviewedAt: '2026-12-23T04:00:00.000Z',
    files: [{ path: 'docs/GUIDE.md', status: 'reviewed' }],
    findings: [],
    unreviewed: [],
    commands: [
      { command: 'pnpm check', exitCode: 0 },
      { command: 'pnpm e2e', exitCode: 0 },
    ],
    limitations: [],
  };
  writeFileSync(reportPath, JSON.stringify(report));
  return { work, repo, env, baseSha, headSha, scenarioPath, logPath, reviewPath, reportPath };
}

interface MergeRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly ghCalls: readonly (readonly string[])[];
}

function runMergePr(fixture: MergeFixture, args: readonly string[]): MergeRun {
  const preloadPath = join(fixture.work, 'preload.mjs');
  writeFileSync(preloadPath, PRELOAD_SOURCE);
  const env: NodeJS.ProcessEnv = {
    ...fixture.env,
    DSH_FAKE_MERGE_SCENARIO: fixture.scenarioPath,
    DSH_FAKE_MERGE_LOG: fixture.logPath,
  };
  writeFileSync(fixture.logPath, '');
  const result = spawnSync(
    process.execPath,
    ['--import', TSX, '--import', new URL('file:///' + preloadPath.replaceAll('\\', '/')).href, MERGE_ENTRY, ...args],
    { cwd: fixture.repo, env, encoding: 'utf8' },
  );
  const ghCalls = readFileSync(fixture.logPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line): readonly string[] => {
      const parsed: unknown = JSON.parse(line);
      assert.ok(Array.isArray(parsed), 'logged gh call must be an argument array');
      return parsed.map((arg) => String(arg));
    });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, ghCalls };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value));
}

function mergeAttempt(run: MergeRun): boolean {
  return run.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'merge');
}

function withFixture(body: (fixture: MergeFixture) => string): string {
  const fixture = makeMergeFixture();
  try {
    return body(fixture);
  } finally {
    rmSync(fixture.work, { recursive: true, force: true });
  }
}

interface Case {
  readonly label: string;
  readonly pattern: RegExp;
  readonly report?: Readonly<Record<string, unknown>>;
  readonly review?: Readonly<Record<string, unknown>>;
  readonly checks?: readonly unknown[];
  readonly artifact?: Readonly<Record<string, unknown>>;
}

function exercise(fixture: MergeFixture, cases: readonly Case[]): string {
  const report: unknown = JSON.parse(readFileSync(fixture.reportPath, 'utf8'));
  const review: unknown = JSON.parse(readFileSync(fixture.reviewPath, 'utf8'));
  const scenario: unknown = JSON.parse(readFileSync(fixture.scenarioPath, 'utf8'));
  assert.ok(isRecord(report) && isRecord(review) && isRecord(scenario), 'fixture records must be objects');
  const artifact = isRecord(scenario.artifact) && isRecord(scenario.artifact.identity) ? scenario.artifact.identity : {};
  for (const item of cases) {
    writeJson(fixture.reportPath, { ...report, ...item.report });
    writeJson(fixture.reviewPath, { ...review, ...item.review });
    writeJson(fixture.scenarioPath, {
      ...scenario,
      checks: item.checks ?? scenario.checks,
      artifact: { identity: { ...artifact, ...item.artifact } },
    });
    const run = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, fixture.reportPath]);
    assert.notEqual(run.status, 0, `${item.label} must not merge: ${run.stdout}`);
    assert.match(run.stderr, item.pattern, `${item.label} must explain the rejection: ${run.stderr}`);
    assert.equal(mergeAttempt(run), false, `${item.label} must not attempt a merge`);
  }
  return cases.map((item) => item.label).join(', ');
}

function mergePrAcceptsSubagentReview(): string {
  return withFixture((fixture) => {
    const run = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, fixture.reportPath]);
    assert.equal(run.status, 0, `valid subagent review must merge: ${run.stderr}`);
    assert.match(run.stdout, /merged/u);
    const mergeCall = run.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'merge');
    assert.ok(mergeCall !== undefined, 'valid review must reach gh pr merge');
    assert.ok(mergeCall.includes('--match-head-commit'), 'merge must pin the reviewed head');
    assert.equal(mergeCall[mergeCall.indexOf('--match-head-commit') + 1], fixture.headSha);
    return mergeCall.join(' ');
  });
}

function mergePrRejectsLegacyOcrManifest(): string {
  return withFixture((fixture) =>
    exercise(fixture, [
      { label: 'legacy OCR manifest', report: { schema: 'ocr.run-manifest/v1' }, pattern: /需要独立子代理代码审查记录/u },
    ]),
  );
}

function mergePrRejectsWrongBinding(): string {
  return withFixture((fixture) =>
    exercise(fixture, [
      { label: 'report headSha', report: { headSha: 'c'.repeat(40) }, pattern: /代码审查记录不匹配 headSha/u },
      { label: 'report baseSha', report: { baseSha: 'd'.repeat(40) }, pattern: /代码审查记录不匹配 baseSha/u },
      { label: 'report runId', report: { runId: 124 }, pattern: /代码审查记录不匹配 runId/u },
      { label: 'report attempt', report: { attempt: 1 }, pattern: /代码审查记录不匹配 attempt/u },
      { label: 'report repository', report: { repository: 'another/repo' }, pattern: /代码审查记录不匹配 repository/u },
      { label: 'report number', report: { number: 18 }, pattern: /代码审查记录不匹配 number/u },
      { label: 'review headSha', review: { headSha: 'c'.repeat(40) }, pattern: /独立复核记录不匹配 headSha/u },
      { label: 'review baseSha', review: { baseSha: 'd'.repeat(40) }, pattern: /独立复核记录不匹配 baseSha/u },
      { label: 'review runId', review: { runId: 124 }, pattern: /独立复核记录不匹配 runId/u },
      { label: 'review attempt', review: { attempt: 9 }, pattern: /独立复核记录不匹配 attempt/u },
      { label: 'review repository', review: { repository: 'another/repo' }, pattern: /独立复核记录不匹配 repository/u },
      { label: 'review number', review: { number: 18 }, pattern: /独立复核记录不匹配 number/u },
      { label: 'review decision', review: { decision: 'skip' }, pattern: /需要独立复核通过的记录/u },
      { label: 'review reviewer', review: { reviewer: ' ' }, pattern: /需要独立复核通过的记录/u },
      { label: 'artifact headSha', artifact: { headSha: 'c'.repeat(40) }, pattern: /工件与独立复核的修订不一致/u },
      { label: 'artifact baseSha', artifact: { baseSha: 'd'.repeat(40) }, pattern: /工件与独立复核的修订不一致/u },
    ]),
  );
}

function mergePrRejectsMissingOrFailedCommands(): string {
  return withFixture((fixture) =>
    exercise(fixture, [
      {
        label: 'missing pnpm check',
        report: { commands: [{ command: 'pnpm e2e', exitCode: 0 }] },
        pattern: /代码审查缺少通过记录 pnpm check/u,
      },
      {
        label: 'missing pnpm e2e',
        report: { commands: [{ command: 'pnpm check', exitCode: 0 }] },
        pattern: /代码审查缺少通过记录 pnpm e2e/u,
      },
      {
        label: 'failed pnpm check',
        report: {
          commands: [
            { command: 'pnpm check', exitCode: 1 },
            { command: 'pnpm e2e', exitCode: 0 },
          ],
        },
        pattern: /代码审查缺少通过记录 pnpm check/u,
      },
      {
        label: 'failed pnpm e2e',
        report: {
          commands: [
            { command: 'pnpm check', exitCode: 0 },
            { command: 'pnpm e2e', exitCode: 1 },
          ],
        },
        pattern: /代码审查缺少通过记录 pnpm e2e/u,
      },
      { label: 'no commands', report: { commands: [] }, pattern: /代码审查缺少通过记录 pnpm check/u },
      { label: 'commands not a list', report: { commands: 'pnpm check' }, pattern: /代码审查缺少命令记录/u },
      { label: 'missing commands', report: { commands: undefined }, pattern: /代码审查缺少命令记录/u },
    ]),
  );
}

function mergePrRejectsUnreviewedScope(): string {
  const reviewed = { path: 'docs/GUIDE.md', status: 'reviewed' };
  return withFixture((fixture) =>
    exercise(fixture, [
      { label: 'no files', report: { files: [] }, pattern: /代码审查未覆盖全部改动文件/u },
      {
        label: 'extra file',
        report: { files: [reviewed, { path: 'src/other.ts', status: 'reviewed' }] },
        pattern: /代码审查未覆盖全部改动文件/u,
      },
      { label: 'missing files', report: { files: undefined }, pattern: /代码审查缺少文件清单/u },
      { label: 'skipped file', report: { files: [{ path: 'docs/GUIDE.md', status: 'skipped' }] }, pattern: /代码审查文件记录无效或重复/u },
      { label: 'duplicate file', report: { files: [reviewed, reviewed] }, pattern: /代码审查文件记录无效或重复/u },
      { label: 'unreviewed listed', report: { unreviewed: ['src/other.ts'] }, pattern: /代码审查仍有未审范围/u },
      { label: 'unreviewed missing', report: { unreviewed: undefined }, pattern: /代码审查仍有未审范围/u },
    ]),
  );
}

function mergePrRejectsInvalidVariants(): string {
  return withFixture((fixture) =>
    exercise(fixture, [
      { label: 'other schema', report: { schema: 'other' }, pattern: /需要独立子代理代码审查记录/u },
      { label: 'missing schema', report: { schema: undefined }, pattern: /需要独立子代理代码审查记录/u },
      { label: 'failed decision', report: { decision: 'fail' }, pattern: /代码审查未通过/u },
      {
        label: 'human reviewer',
        report: { reviewer: { kind: 'human', independent: true, id: 'reviewer-1' } },
        pattern: /代码审查必须由独立子代理完成/u,
      },
      {
        label: 'dependent reviewer',
        report: { reviewer: { kind: 'subagent', independent: false, id: 'reviewer-1' } },
        pattern: /代码审查必须由独立子代理完成/u,
      },
      {
        label: 'empty reviewer id',
        report: { reviewer: { kind: 'subagent', independent: true, id: ' ' } },
        pattern: /代码审查必须由独立子代理完成/u,
      },
      { label: 'missing reviewer', report: { reviewer: undefined }, pattern: /代码审查必须由独立子代理完成/u },
      { label: 'invalid reviewedAt', report: { reviewedAt: 'not-a-date' }, pattern: /代码审查缺少有效时间/u },
      {
        label: 'open finding',
        report: { findings: [{ path: 'docs/GUIDE.md', message: 'still broken', status: 'open', resolution: '' }] },
        pattern: /代码审查仍有未解决意见/u,
      },
      { label: 'findings not a list', report: { findings: {} }, pattern: /代码审查缺少意见清单/u },
      { label: 'non-string limitation', report: { limitations: [123] }, pattern: /代码审查限制记录无效/u },
      { label: 'limitations not a list', report: { limitations: 'none' }, pattern: /代码审查限制记录无效/u },
    ]),
  );
}

function mergePrRejectsMissingEvidence(): string {
  return withFixture((fixture) => {
    const absent = join(fixture.work, 'absent.json');
    const missingReport = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, absent]);
    assert.notEqual(missingReport.status, 0, 'missing code review record must not merge');
    assert.equal(mergeAttempt(missingReport), false, 'missing code review record must not attempt a merge');
    const missingReview = runMergePr(fixture, ['17', fixture.headSha, '--apply', absent, fixture.reportPath]);
    assert.notEqual(missingReview.status, 0, 'missing independent review record must not merge');
    assert.equal(mergeAttempt(missingReview), false, 'missing independent review record must not attempt a merge');
    const malformed = join(fixture.work, 'malformed.json');
    writeFileSync(malformed, '{not json');
    const broken = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, malformed]);
    assert.notEqual(broken.status, 0, 'malformed code review record must not merge');
    assert.equal(mergeAttempt(broken), false, 'malformed code review record must not attempt a merge');
    return 'absent and malformed records never reach gh pr merge';
  });
}

function mergePrRejectsMissingOrFailedChecks(): string {
  const check = { name: 'check', state: 'SUCCESS' };
  const agent = { name: 'agent-e2e', state: 'SUCCESS' };
  const states = ['SKIPPED', 'FAILURE', 'PENDING', 'NEUTRAL', 'CANCELLED'];
  return withFixture((fixture) =>
    exercise(fixture, [
      { label: 'no checks', checks: [], pattern: REQUIRED_CHECK },
      { label: 'other check only', checks: [{ name: 'other', state: 'SUCCESS' }], pattern: REQUIRED_CHECK },
      { label: 'missing check', checks: [agent], pattern: REQUIRED_CHECK },
      { label: 'missing agent-e2e', checks: [check], pattern: REQUIRED_CHECK },
      ...states.map((state): Case => ({ label: state + ' check', checks: [{ ...check, state }, agent], pattern: REQUIRED_CHECK })),
      ...states.map((state): Case => ({
        label: state + ' agent-e2e',
        checks: [check, { ...agent, state }],
        pattern: REQUIRED_CHECK,
      })),
      {
        label: 'check head mismatch',
        checks: [{ ...check, head_sha: 'c'.repeat(40) }, agent],
        pattern: REQUIRED_CHECK,
      },
      {
        label: 'agent-e2e head mismatch',
        checks: [check, { ...agent, headSha: 'c'.repeat(40) }],
        pattern: REQUIRED_CHECK,
      },
      {
        label: 'extra skipped check',
        checks: [check, agent, { name: 'extra', state: 'SKIPPED' }],
        pattern: REQUIRED_CHECK,
      },
    ]),
  );
}

const registry = createInvariantRegistry();

registry.invariant('pr-merge-accepts-subagent-review', mergePrAcceptsSubagentReview);
registry.invariant('pr-merge-rejects-legacy-ocr-manifest', mergePrRejectsLegacyOcrManifest);
registry.invariant('pr-merge-rejects-wrong-binding', mergePrRejectsWrongBinding);
registry.invariant('pr-merge-rejects-missing-or-failed-commands', mergePrRejectsMissingOrFailedCommands);
registry.invariant('pr-merge-rejects-unreviewed-scope', mergePrRejectsUnreviewedScope);
registry.invariant('pr-merge-rejects-invalid-variants', mergePrRejectsInvalidVariants);
registry.invariant('pr-merge-rejects-missing-evidence', mergePrRejectsMissingEvidence);
registry.invariant('pr-merge-rejects-missing-or-failed-checks', mergePrRejectsMissingOrFailedChecks);

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
