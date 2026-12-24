#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsers } from 'prettier/plugins/yaml';
import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';
import { verifyChecks } from '../../scripts/helpers/pr-evidence.ts';
import { needsUiSmoke, readChecks, type CheckSnapshot } from '../../scripts/pr-artifacts/native-collect.ts';
import {
  checksSatisfied,
  matchesUiPath,
  REQUIRED_CHECKS,
  requiresUiSmoke,
  UI_PATHS,
  UI_SMOKE_CHECK,
} from '../../scripts/pr-artifacts/native-gates.ts';
import { artifactPlan } from '../../scripts/pr-artifacts/native-plan.ts';
import { reviewSections } from '../../scripts/pr-artifacts/native-summary.ts';
import type { ReadApi, Snapshot } from '../../scripts/pr-artifacts/native-model.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
const REPO = 'qikairo7/dsh-reach';
const RUN_ID = 420;
const ATTEMPT = 2;
const UI_RUN_ID = 422;

type YamlNode = { type: string; value?: unknown; children?: YamlNode[] };
const yamlParser = parsers.yaml as unknown as { parse(text: string): YamlNode };

function yamlValue(node: YamlNode | undefined): unknown {
  if (!node) return null;
  if (node.type === 'mapping' || node.type === 'flowMapping') {
    const entries = (node.children ?? []).map((entry) => {
      const [key, value] = entry.children ?? [];
      return [String(yamlValue(key?.children?.[0])), yamlValue(value?.children?.[0])] as const;
    });
    return Object.fromEntries(entries);
  }
  if (node.type === 'sequence' || node.type === 'flowSequence') return (node.children ?? []).map((item) => yamlValue(item.children?.[0]));
  if (typeof node.value !== 'string' || node.type === 'alias') throw new Error('unsupported workflow value ' + node.type);
  return node.value;
}

function uiSmokeWorkflowPaths(): string[] {
  const text = readFileSync(join(ROOT, '.github/workflows/ui-smoke.yml'), 'utf8');
  const document = yamlParser.parse(text).children?.[0]?.children?.[1]?.children?.[0];
  const workflow = yamlValue(document);
  assert.ok(workflow && typeof workflow === 'object' && !Array.isArray(workflow), 'ui-smoke.yml must parse to a mapping');
  const on = (workflow as Record<string, unknown>).on;
  assert.ok(on && typeof on === 'object' && !Array.isArray(on), 'ui-smoke.yml must define on');
  const pullRequest = (on as Record<string, unknown>).pull_request;
  assert.ok(pullRequest && typeof pullRequest === 'object' && !Array.isArray(pullRequest), 'ui-smoke.yml must define pull_request');
  const paths = (pullRequest as Record<string, unknown>).paths;
  assert.ok(Array.isArray(paths) && paths.every((item) => typeof item === 'string'), 'ui-smoke.yml must define pull_request.paths');
  return paths as string[];
}

function snapshotOf(files: readonly { filename: string; previous_filename?: string }[], total = files.length): Snapshot {
  return {
    repo: REPO,
    number: 42,
    sha: SHA,
    base: BASE,
    runId: RUN_ID,
    attempt: ATTEMPT,
    files: files.map((file) => ({ ...file, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' })),
    total,
    title: '改进合并检查',
    body: 'Closes #36\n## 变更\n核对合并检查。\n## 未测范围\n无。\n## 风险与回退\n回退本提交。',
    target: 'main',
    checks: '## 01. Checks\n\n报告仅记录本次检查结果，不授予合并或发布权限。',
    conclusion: 'success',
  };
}

function checkRun(name: string, id: number, runId: number, overrides: Record<string, unknown> = {}) {
  const codeql = name === 'CodeQL';
  return {
    name,
    id,
    app: codeql ? { id: 57789, slug: 'github-advanced-security' } : { id: 15368, slug: 'github-actions' },
    details_url: codeql ? `https://github.com/${REPO}/runs/${id}` : `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function checkReader(runs: readonly unknown[]): ReadApi {
  return (path) => {
    if (path === `commits/${SHA}/check-runs?per_page=100`) {
      return { total_count: runs.length, check_runs: runs };
    }
    if (path === `commits/${SHA}/check-runs?per_page=100&page=2`) {
      return { total_count: runs.length, check_runs: [] };
    }
    throw new Error('unexpected read ' + path);
  };
}

function baseRuns(extra: readonly unknown[] = []) {
  return [
    checkRun('check', 701, RUN_ID),
    checkRun('agent-e2e', 706, 425),
    checkRun('Analyze (actions)', 702, 421),
    checkRun('Analyze (javascript-typescript)', 703, 421),
    checkRun('CodeQL', 704, 421),
    ...extra,
  ];
}

function reviewWith(
  files: readonly { filename: string; previous_filename?: string }[],
  runs: readonly unknown[],
  smoke: { label: string; link: string } = { label: '待定（尚未创建）', link: '' },
) {
  const snapshot = snapshotOf(files);
  const checks: CheckSnapshot = readChecks(snapshot, checkReader(runs), () => false);
  return reviewSections(snapshot, artifactPlan(snapshot, []), checks, smoke);
}

function sharedUiPathsMatchWorkflow(): string {
  const workflow = uiSmokeWorkflowPaths();
  assert.equal(new Set(UI_PATHS).size, UI_PATHS.length, 'UI_PATHS must not repeat');
  assert.equal(new Set(workflow).size, workflow.length, 'ui-smoke.yml paths must not repeat');
  assert.deepEqual([...UI_PATHS].sort(), [...workflow].sort(), 'UI_PATHS must equal ui-smoke.yml pull_request.paths');
  assert.deepEqual([...REQUIRED_CHECKS], ['check', 'agent-e2e']);
  assert.equal(UI_SMOKE_CHECK, 'ui-smoke');
  return `globs=${UI_PATHS.length}`;
}

function uiPathMatchingMatchesWorkflowSemantics(): string {
  for (const path of [
    'src/client/page.ts',
    'src/client/nested/style.ts',
    'src/settings.ts',
    'e2e/ui-settings.ts',
    'e2e/contracts/check-ui-contract.ts',
    'e2e/contracts/helpers/client.ts',
    'scripts/helpers/merge-pr.ts',
    'scripts/verify-live/features.ts',
    'scripts/verify-live.ts',
    'config/tsconfig.tools.json',
    'config/cordis.patch.yml',
    'package.json',
    'pnpm-lock.yaml',
    '.github/workflows/ui-smoke.yml',
  ]) {
    assert.equal(matchesUiPath(path), true, path + ' must trigger ui-smoke');
    assert.equal(requiresUiSmoke([path]), true, path + ' must require ui-smoke');
  }
  for (const path of [
    'tests/web-tools.e2e.ts',
    'tests/settings.e2e.ts',
    'e2e.config.ts',
    'scripts/e2e-host.ts',
    'scripts/e2e-run.ts',
    'e2e/ui-settings.mjs',
    'e2e/ui-nested/settings.ts',
    'src/client.ts',
    'README.md',
    'docs/GUIDE.md',
    'src/routes.ts',
  ]) {
    assert.equal(matchesUiPath(path), false, path + ' must not trigger ui-smoke');
    assert.equal(requiresUiSmoke([path]), false, path + ' must not require ui-smoke');
  }
  assert.equal(needsUiSmoke(snapshotOf([{ filename: 'tests/web-tools.e2e.ts' }])), false);
  assert.equal(needsUiSmoke(snapshotOf([{ filename: 'e2e.config.ts' }])), false);
  assert.equal(needsUiSmoke(snapshotOf([{ filename: 'src/client/page.ts' }])), true);
  assert.equal(needsUiSmoke(snapshotOf([{ filename: 'src/settings.ts' }])), true);
  assert.equal(needsUiSmoke(snapshotOf([{ filename: 'docs/moved.md', previous_filename: 'src/client/page.ts' }])), true);
  assert.equal(needsUiSmoke(snapshotOf([{ filename: 'tests/web-tools.e2e.ts' }], 2)), true);
  assert.equal(needsUiSmoke(snapshotOf([])), false);
  assert.equal(needsUiSmoke({ ...snapshotOf([{ filename: 'README.md' }]), total: 1, files: [] }), true);
  return '13 ui-smoke globs and non-UI exclusions verified';
}

function verifyChecksRequiresCoreAndConditionalUiSmoke(): string {
  const check = { name: 'check', state: 'SUCCESS' };
  const agent = { name: 'agent-e2e', state: 'SUCCESS' };
  const ui = { name: 'ui-smoke', state: 'SUCCESS' };
  assert.equal(checksSatisfied([check, agent]), true);
  verifyChecks([check, agent]);
  verifyChecks([check, agent, { name: 'CodeQL', state: 'SUCCESS' }]);
  verifyChecks([check, agent], { requireUiSmoke: false, headSha: SHA });
  verifyChecks(
    [
      { ...check, head_sha: SHA },
      { ...agent, headSha: SHA },
    ],
    { headSha: SHA },
  );
  verifyChecks([{ ...check, link: `https://github.com/${REPO}/commit/${SHA}/checks` }, agent], { headSha: SHA });
  verifyChecks([check, agent], ['tests/web-tools.e2e.ts', 'e2e.config.ts', 'README.md']);
  verifyChecks([check, agent, ui], ['src/client/page.ts']);
  const reject = (label: string, value: unknown, options?: Parameters<typeof verifyChecks>[1]) => {
    const settings = Array.isArray(options)
      ? { requireUiSmoke: requiresUiSmoke(options) }
      : (options as { requireUiSmoke?: boolean; headSha?: string } | undefined);
    assert.equal(checksSatisfied(value, settings), false, label);
    assert.throws(() => verifyChecks(value, options), /必过检查缺失、未通过或被跳过/u, label);
  };
  reject('not array', null);
  reject('empty', []);
  reject('null item', [null, check, agent]);
  reject('missing check', [agent]);
  reject('missing agent-e2e', [check]);
  reject('missing agent-e2e with ui', [check, ui]);
  for (const state of ['SKIPPED', 'FAILURE', 'PENDING', 'NEUTRAL', 'CANCELLED', 'IN_PROGRESS', 'QUEUED']) {
    reject('check ' + state, [{ ...check, state }, agent]);
    reject('agent-e2e ' + state, [check, { ...agent, state }]);
  }
  reject('extra skipped check', [check, agent, { name: 'extra', state: 'SKIPPED' }]);
  reject('check head_sha mismatch', [{ ...check, head_sha: OTHER }, agent], { headSha: SHA });
  reject('agent-e2e headSha mismatch', [check, { ...agent, headSha: OTHER }], { headSha: SHA });
  reject('check link head mismatch', [{ ...check, link: `https://github.com/${REPO}/commit/${OTHER}/checks` }, agent], { headSha: SHA });
  assert.equal(checksSatisfied([check, agent], { headSha: 'not-a-sha' }), false);
  assert.throws(() => verifyChecks([check, agent], { headSha: 'not-a-sha' }), /提交编号无效/u);
  reject('ui-smoke missing when required', [check, agent], { requireUiSmoke: true });
  reject('ui-smoke missing on ui path', [check, agent], ['src/client/page.ts']);
  reject('ui-smoke missing on settings path', [check, agent], ['src/settings.ts']);
  reject('ui-smoke missing on package path', [check, agent], ['package.json']);
  for (const state of ['SKIPPED', 'FAILURE', 'PENDING', 'CANCELLED']) {
    reject('ui-smoke ' + state, [check, agent, { ...ui, state }], ['src/client/page.ts']);
  }
  reject('ui-smoke head mismatch', [check, agent, { ...ui, head_sha: OTHER }], { requireUiSmoke: true, headSha: SHA });
  return 'core checks, head binding and conditional ui-smoke verified';
}

function reviewSummaryReflectsAgentE2eAndUiSmoke(): string {
  const nonUi = [{ filename: 'tests/web-tools.e2e.ts' }];
  const passed = reviewWith(nonUi, baseRuns());
  assert.ok(passed.full.startsWith('# Review Summary\n\n## 检查通过\n'), passed.full);
  assert.ok(passed.full.includes('| [agent-e2e](https://github.com/' + REPO + '/actions/runs/425/job/706) | 通过 |'));
  assert.ok(passed.full.includes('| UI Smoke | 未触发 |'));

  const failed = reviewWith(nonUi, baseRuns([checkRun('agent-e2e', 806, 426, { conclusion: 'failure' })]));
  assert.ok(failed.full.startsWith('# Review Summary\n\n## 检查失败\n'), failed.full);
  assert.ok(failed.full.includes('| [agent-e2e](https://github.com/' + REPO + '/actions/runs/426/job/806) | 失败 |'));

  const running = reviewWith(nonUi, baseRuns([checkRun('agent-e2e', 807, 427, { status: 'in_progress', conclusion: '' })]));
  assert.ok(running.full.startsWith('# Review Summary\n\n## 检查进行中\n'), running.full);

  const missing = reviewWith(
    nonUi,
    baseRuns().filter((row) => (row as { name: string }).name !== 'agent-e2e'),
  );
  assert.ok(missing.full.startsWith('# Review Summary\n\n## 检查不完整\n'), missing.full);
  assert.ok(missing.full.includes('| [agent-e2e](https://github.com/' + REPO + '/commit/' + SHA + '/checks) | 未找到记录 |'));

  const skipped = reviewWith(nonUi, baseRuns([checkRun('agent-e2e', 808, 428, { conclusion: 'skipped' })]));
  assert.ok(skipped.full.startsWith('# Review Summary\n\n## 检查不完整\n'), skipped.full);
  assert.ok(skipped.full.includes('| [agent-e2e](https://github.com/' + REPO + '/actions/runs/428/job/808) | 跳过 |'));

  const headMismatch = reviewWith(nonUi, baseRuns([checkRun('agent-e2e', 809, 429, { head_sha: OTHER })]));
  assert.ok(headMismatch.full.startsWith('# Review Summary\n\n## 检查不完整\n'), headMismatch.full);

  const replaceAgent = (overrides: Record<string, unknown>) =>
    baseRuns().map((row) => ((row as { name: string }).name === 'agent-e2e' ? checkRun('agent-e2e', 706, 425, overrides) : row));

  const wrongApp = reviewWith(nonUi, replaceAgent({ app: { id: 1, slug: 'other-app' } }));
  assert.ok(wrongApp.full.startsWith('# Review Summary\n\n## 检查不完整\n'), wrongApp.full);

  const wrongJob = reviewWith(nonUi, replaceAgent({ details_url: `https://github.com/${REPO}/actions/runs/425/job/999999` }));
  assert.ok(wrongJob.full.startsWith('# Review Summary\n\n## 检查不完整\n'), wrongJob.full);

  const uiFiles = [{ filename: 'src/client/page.ts' }];
  const uiMissing = reviewWith(uiFiles, baseRuns(), {
    label: '待定（尚未创建）',
    link: `https://github.com/${REPO}/commit/${SHA}/checks`,
  });
  assert.ok(!uiMissing.full.startsWith('# Review Summary\n\n## 检查通过\n'), uiMissing.full);
  assert.ok(uiMissing.full.includes('| UI Smoke | [待定（尚未创建）](https://github.com/' + REPO + '/commit/' + SHA + '/checks) |'));

  const uiSuccess = reviewWith(uiFiles, baseRuns([checkRun('ui-smoke', 705, UI_RUN_ID)]), {
    label: '通过',
    link: `https://github.com/${REPO}/actions/runs/${UI_RUN_ID}/attempts/1`,
  });
  assert.ok(uiSuccess.full.startsWith('# Review Summary\n\n## 检查通过\n'), uiSuccess.full);
  assert.ok(uiSuccess.full.includes('| UI Smoke | [通过](https://github.com/' + REPO + '/actions/runs/422/attempts/1) |'));

  const uiFailed = reviewWith(uiFiles, baseRuns([checkRun('ui-smoke', 705, UI_RUN_ID, { conclusion: 'failure' })]), {
    label: '失败',
    link: `https://github.com/${REPO}/actions/runs/${UI_RUN_ID}/attempts/1`,
  });
  assert.ok(uiFailed.full.startsWith('# Review Summary\n\n## 检查失败\n'), uiFailed.full);
  return 'agent-e2e four states and conditional ui-smoke verified';
}

const registry = createInvariantRegistry();
registry.invariant('merge-gates-ui-paths-match-workflow', sharedUiPathsMatchWorkflow);
registry.invariant('merge-gates-ui-path-matching', uiPathMatchingMatchesWorkflowSemantics);
registry.invariant('merge-gates-verify-checks', verifyChecksRequiresCoreAndConditionalUiSmoke);
registry.invariant('merge-gates-review-summary-status', reviewSummaryReflectsAgentE2eAndUiSmoke);

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
