#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';
import { verifyCodeReview, verifyReview } from '../../scripts/helpers/pr-evidence.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MERGE_ENTRY = join(ROOT, 'scripts', 'helpers', 'merge-pr.ts');
const TSX = import.meta.resolve('tsx');
const IDENTITY = {
  repository: 'qikairo7/dsh-reach',
  number: 26,
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  runId: 123,
  attempt: 1,
};
const REVIEW_PATHS = ['src/routes.ts'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSubagentReview(): Record<string, unknown> {
  return {
    schema: 'dsh-reach.code-review/v1',
    ...IDENTITY,
    reviewer: { kind: 'subagent', independent: true, id: 'reviewer-1' },
    decision: 'pass',
    reviewedAt: '2026-12-23T04:00:00.000Z',
    files: [{ path: 'src/routes.ts', status: 'reviewed' }],
    findings: [],
    unreviewed: [],
    commands: [
      { command: 'pnpm check', exitCode: 0 },
      { command: 'pnpm e2e', exitCode: 0 },
    ],
    limitations: [],
  };
}

function legacyOcrManifest(): Record<string, unknown> {
  return {
    ...IDENTITY,
    schema: 'ocr.run-manifest/v1',
    reviewer: { kind: 'subagent', independent: true, id: 'legacy' },
    decision: 'pass',
    reviewedAt: '2026-12-23T04:00:00.000Z',
    files: [{ path: 'src/routes.ts', status: 'reviewed' }],
    findings: [],
    unreviewed: [],
    commands: [
      { command: 'pnpm check', exitCode: 0 },
      { command: 'pnpm e2e', exitCode: 0 },
    ],
    limitations: [],
  };
}

function rejectsReview(review: unknown, paths: readonly string[] = REVIEW_PATHS): string {
  try {
    verifyCodeReview(review, IDENTITY, paths);
  } catch (error) {
    assert.ok(error instanceof Error, 'rejection must surface an Error');
    return error.message;
  }
  assert.fail('review record should have been rejected');
}

function reviewSchemaAcceptsIndependentSubagent(): string {
  const review = validSubagentReview();
  verifyCodeReview(review, IDENTITY, REVIEW_PATHS);
  const reviewed = verifyReview({ ...IDENTITY, reviewer: 'independent-review', decision: 'pass' }, IDENTITY);
  assert.equal(reviewed, undefined);
  return 'subagent schema accepted for the exact head/base/run/attempt';
}

function reviewSchemaRejectsLegacyOcrManifest(): string {
  const message = rejectsReview(legacyOcrManifest());
  assert.match(message, /独立子代理代码审查记录/u);
  return message;
}

function reviewSchemaRejectsInvalidVariants(): string {
  const base = validSubagentReview();
  const files = base.files;
  assert.ok(Array.isArray(files) && isRecord(files[0]), 'fixture files must be present');
  const firstFile = files[0];
  const variants: readonly [string, Record<string, unknown>][] = [
    ['other schema', { ...base, schema: 'other' }],
    ['failed decision', { ...base, decision: 'fail' }],
    ['human reviewer', { ...base, reviewer: { kind: 'human', independent: true, id: 'reviewer-1' } }],
    ['dependent reviewer', { ...base, reviewer: { kind: 'subagent', independent: false, id: 'reviewer-1' } }],
    ['empty reviewer id', { ...base, reviewer: { kind: 'subagent', independent: true, id: '' } }],
    ['invalid reviewedAt', { ...base, reviewedAt: 'not-a-date' }],
    ['missing changed file', { ...base, files: files.slice(0, 0) }],
    ['duplicate file entry', { ...base, files: [...files, firstFile] }],
    ['skipped file status', { ...base, files: [{ ...firstFile, status: 'skipped' }] }],
    ['open finding', { ...base, findings: [{ path: 'src/routes.ts', message: 'still broken', status: 'open', resolution: '' }] }],
    ['non-empty unreviewed', { ...base, unreviewed: ['src/routes.ts'] }],
    ['missing e2e command', { ...base, commands: [{ command: 'pnpm check', exitCode: 0 }] }],
    [
      'failed check command',
      {
        ...base,
        commands: [
          { command: 'pnpm check', exitCode: 1 },
          { command: 'pnpm e2e', exitCode: 0 },
        ],
      },
    ],
    ['non-string limitation', { ...base, limitations: [123] }],
    ['head mismatch', { ...base, headSha: 'c'.repeat(40) }],
    ['base mismatch', { ...base, baseSha: 'd'.repeat(40) }],
    ['run mismatch', { ...base, runId: 124 }],
    ['attempt mismatch', { ...base, attempt: 2 }],
    ['repository mismatch', { ...base, repository: 'another/repo' }],
    ['number mismatch', { ...base, number: 27 }],
    ['missing schema', { ...base, schema: undefined }],
    ['missing reviewer', { ...base, reviewer: undefined }],
    ['missing commands', { ...base, commands: undefined }],
  ];
  const messages: string[] = [];
  for (const [label, variant] of variants) {
    messages.push(`${label}: ${rejectsReview(variant)}`);
  }
  const extraPath = rejectsReview(base, ['src/routes.ts', 'src/extra.ts']);
  assert.match(extraPath, /未覆盖全部改动文件/u);
  return messages.join(' | ');
}

interface MergeFixture {
  readonly work: string;
  readonly repo: string;
  readonly env: NodeJS.ProcessEnv;
  readonly baseSha: string;
  readonly headSha: string;
  readonly scenarioPath: string;
  readonly logPath: string;
  readonly issuePath: string;
  readonly reviewPath: string;
  readonly reportPath: string;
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
    checks: [{ name: 'check', state: 'SUCCESS' }],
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
  const issuePath = join(work, 'issue.json');
  writeFileSync(issuePath, JSON.stringify(scenario.issue));
  return { work, repo, env, baseSha, headSha, scenarioPath, logPath, issuePath, reviewPath, reportPath };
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

function mergePrAcceptsSubagentReview(): string {
  const fixture = makeMergeFixture();
  try {
    const run = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, fixture.reportPath]);
    assert.equal(run.status, 0, `valid subagent review must merge: ${run.stderr}`);
    assert.match(run.stdout, /merged/u);
    const mergeCall = run.ghCalls.find((args) => args[0] === 'pr' && args[1] === 'merge');
    assert.ok(mergeCall !== undefined, 'valid review must reach gh pr merge');
    assert.ok(mergeCall.includes('--match-head-commit'), 'merge must pin the reviewed head');
    assert.equal(mergeCall[mergeCall.indexOf('--match-head-commit') + 1], fixture.headSha);
    return mergeCall.join(' ');
  } finally {
    rmSync(fixture.work, { recursive: true, force: true });
  }
}

function mergePrRejectsLegacyOcrManifest(): string {
  const fixture = makeMergeFixture();
  try {
    const report: unknown = JSON.parse(readFileSync(fixture.reportPath, 'utf8'));
    assert.ok(isRecord(report), 'fixture report must be an object');
    writeJson(fixture.reportPath, { ...report, schema: 'ocr.run-manifest/v1' });
    const run = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, fixture.reportPath]);
    assert.notEqual(run.status, 0, 'legacy OCR manifest must not merge');
    assert.match(run.stderr, /独立子代理代码审查记录/u);
    assert.equal(
      run.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'merge'),
      false,
      'merge must not be attempted',
    );
    return run.stderr.split('\n')[0];
  } finally {
    rmSync(fixture.work, { recursive: true, force: true });
  }
}

function mergePrRejectsWrongBindingOrMissingEvidence(): string {
  const fixture = makeMergeFixture();
  try {
    const review = JSON.parse(readFileSync(fixture.reviewPath, 'utf8'));
    const report = JSON.parse(readFileSync(fixture.reportPath, 'utf8'));
    assert.ok(isRecord(review) && isRecord(report), 'fixture records must be objects');
    const mismatches: readonly [string, Record<string, unknown>, string][] = [
      ['headSha', { ...report, headSha: 'c'.repeat(40) }, ''],
      ['baseSha', { ...report, baseSha: 'd'.repeat(40) }, ''],
      ['runId', { ...report, runId: 124 }, ''],
      ['attempt', { ...report, attempt: 1 }, ''],
      ['repository', { ...report, repository: 'another/repo' }, ''],
      ['missing schema', { ...report, schema: undefined }, ''],
      ['missing files', { ...report, files: undefined }, ''],
      ['missing commands', { ...report, commands: undefined }, ''],
      ['independent headSha', report, 'headSha'],
      ['independent attempt', report, 'attempt'],
      ['independent decision', report, 'decision'],
    ];
    const observed: string[] = [];
    for (const [label, record, target] of mismatches) {
      writeFileSync(fixture.reportPath, JSON.stringify(report));
      writeFileSync(fixture.reviewPath, JSON.stringify(review));
      if (target === '') {
        writeJson(fixture.reportPath, record);
      } else {
        writeJson(fixture.reviewPath, { ...review, [target]: target === 'decision' ? 'skip' : target === 'attempt' ? 9 : 'c'.repeat(40) });
      }
      const run = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, fixture.reportPath]);
      assert.notEqual(run.status, 0, `${label} mismatch must not merge`);
      assert.equal(
        run.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'merge'),
        false,
        `${label} mismatch must not attempt a merge`,
      );
      observed.push(`${label}=${run.stderr.split('\n')[0]}`);
    }
    writeFileSync(fixture.reportPath, JSON.stringify(report));
    writeFileSync(fixture.reviewPath, JSON.stringify(review));
    const missingReport = runMergePr(fixture, ['17', fixture.headSha, '--apply', fixture.reviewPath, join(fixture.work, 'absent.json')]);
    assert.notEqual(missingReport.status, 0, 'missing code review record must not merge');
    const missingReview = runMergePr(fixture, ['17', fixture.headSha, '--apply', join(fixture.work, 'absent.json'), fixture.reportPath]);
    assert.notEqual(missingReview.status, 0, 'missing independent review record must not merge');
    assert.equal(
      missingReview.ghCalls.some((args) => args[0] === 'pr' && args[1] === 'merge'),
      false,
    );
    return observed.join(' | ');
  } finally {
    rmSync(fixture.work, { recursive: true, force: true });
  }
}

const registry = createInvariantRegistry();

registry.invariant('review-schema-accepts-independent-subagent', reviewSchemaAcceptsIndependentSubagent);
registry.invariant('review-schema-rejects-legacy-ocr-manifest', reviewSchemaRejectsLegacyOcrManifest);
registry.invariant('review-schema-rejects-invalid-variants', reviewSchemaRejectsInvalidVariants);
registry.invariant('pr-merge-accepts-subagent-review', mergePrAcceptsSubagentReview);
registry.invariant('pr-merge-rejects-legacy-ocr-manifest', mergePrRejectsLegacyOcrManifest);
registry.invariant('pr-merge-rejects-wrong-binding-or-missing-evidence', mergePrRejectsWrongBindingOrMissingEvidence);

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
