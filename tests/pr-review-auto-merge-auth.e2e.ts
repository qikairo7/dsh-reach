import { expect, test } from 'e2e';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO, commitEntry, createHarness, createScenario, invoke, isWrite, review, runScenario } from './pr-review-auto-harness.e2e.ts';
import type { ChangedFile, Harness, Report, Scenario } from './pr-review-auto-harness.e2e.ts';

test.describe('本机自动合并 CLI 分级准入', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  let harness: Harness;

  test.beforeAll(() => {
    harness = createHarness();
  });

  test.afterAll(() => {
    harness.dispose();
  });

  test('R0 生成物证明与确定性证据全部满足时通过', () => {
    const { fixture, shim } = harness;
    const approved = runScenario(fixture, shim, createScenario(fixture, 'R0'), false);
    expect(approved.process.status, approved.process.stderr).toBe(0);
    expect(approved.report?.decision).toBe('APPROVED');
    expect(approved.report?.tier).toBe('R0');
    expect(approved.report?.automatic_merge_enabled).toBe(false);
    expect(approved.report?.merge_written).toBe(false);
    expect(approved.report?.blockers).toEqual([]);
    expect(approved.report?.execution_outcome).toBe('APPROVED');
    expect(approved.report?.write_result).toBe('read-only');
    expect(approved.report?.retry_allowed).toBe(true);
    expect(approved.report?.checks).toHaveLength(4);
    expect(approved.report?.checks.every((item) => item.state === 'success')).toBe(true);
    expect(approved.calls.some(isWrite)).toBe(false);
    expect(approved.calls.some((args) => args[0] === 'api' && args.includes('--method'))).toBe(true);

    const tampered = createScenario(fixture, 'R0');
    tampered.contents['docs/configuration.md'] = 'not generated\n';
    const rejected = runScenario(fixture, shim, tampered, true);
    expect(rejected.process.status, rejected.process.stderr).toBe(1);
    expect(rejected.report?.decision).toBe('BLOCKED');
    expect(rejected.report?.blockers).toContain('generated-output-mismatch-docs/configuration.md');
    expect(rejected.calls.some(isWrite)).toBe(false);
  });

  test('R1 仅接受真实、独立、具写权限的人类对当前 SHA 的审批，且显式 apply 保持只读阻断', () => {
    const { fixture, shim } = harness;
    const approved = runScenario(fixture, shim, createScenario(fixture), false);
    expect(approved.process.status, approved.process.stderr).toBe(0);
    expect(approved.report?.decision).toBe('APPROVED');
    expect(approved.report?.tier).toBe('R1');
    expect(approved.report?.qualified_reviewers).toEqual(['alice']);
    expect(approved.report?.blockers).toEqual(['r1-server-approval-required']);
    expect(approved.report?.merge_written).toBe(false);
    expect(approved.calls.some(isWrite)).toBe(false);
    const readRequired = runScenario(fixture, shim, createScenario(fixture), true);
    expect(readRequired.process.status, readRequired.process.stderr).toBe(1);
    expect(readRequired.report?.decision).toBe('BLOCKED');
    expect(readRequired.report?.tier).toBe('R1');
    expect(readRequired.report?.qualified_reviewers).toEqual(['alice']);
    expect(readRequired.report?.blockers).toEqual(['r1-server-approval-required']);
    expect(readRequired.report?.merge_written).toBe(false);
    expect(readRequired.report?.retry_allowed).toBe(false);
    expect(readRequired.calls.some(isWrite)).toBe(false);

    const cases: { name: string; mutate: (state: Scenario) => void; blockers: string[] }[] = [
      {
        name: 'missing approval',
        mutate: (state) => {
          state.reviews = [];
          state.permissions = { author: 'write' };
        },
        blockers: ['independent-current-head-approval-required'],
      },
      {
        name: 'read permission',
        mutate: (state) => {
          state.permissions.alice = 'read';
        },
        blockers: ['reviewer-lacks-write', 'independent-current-head-approval-required'],
      },
      {
        name: 'account identity mismatch',
        mutate: (state) => {
          state.accounts.alice = { id: 9999, login: 'alice', type: 'User' };
        },
        blockers: ['reviewer-lacks-write', 'independent-current-head-approval-required'],
      },
      {
        name: 'author approval',
        mutate: (state) => {
          state.reviews = [review('author', 1001, fixture.head)];
        },
        blockers: ['reviewer-not-independent', 'independent-current-head-approval-required'],
      },
      {
        name: 'co-author approval',
        mutate: (state) => {
          state.commits = [
            commitEntry(fixture.head, `docs: update\n\nCo-authored-by: Reviewer <${['alice', 'example.test'].join('@')}>\n`),
          ];
        },
        blockers: ['commit-identity-incomplete', 'independent-current-head-approval-required'],
      },
      {
        name: 'stale approval',
        mutate: (state) => {
          state.reviews = [review('alice', 2002, fixture.base)];
        },
        blockers: ['independent-current-head-approval-required'],
      },
      {
        name: 'bot approval',
        mutate: (state) => {
          state.reviews = [review('alice', 2002, fixture.head, 'APPROVED', 'Bot')];
        },
        blockers: ['independent-current-head-approval-required'],
      },
    ];
    for (const item of cases) {
      const state = createScenario(fixture);
      item.mutate(state);
      const result = runScenario(fixture, shim, state, false);
      expect(result.process.status, item.name).toBe(1);
      expect(result.report?.decision, item.name).toBe('BLOCKED');
      expect(result.report?.qualified_reviewers, item.name).toEqual([]);
      expect(result.report?.merge_written, item.name).toBe(false);
      for (const blocker of item.blockers) expect(result.report?.blockers, item.name).toContain(blocker);
      expect(result.calls.some(isWrite), item.name).toBe(false);
    }
  });

  test('非绿区 PR 正文服从 decisionProblems 的三字段及数量约束', () => {
    const { fixture, shim } = harness;
    const cases: { name: string; body: string; problem: string }[] = [
      {
        name: 'missing key decisions',
        body: createScenario(fixture).pull.body.split('\n').slice(0, 3).join('\n'),
        problem: 'key-decisions-missing',
      },
      {
        name: 'more than five decisions',
        body: `${createScenario(fixture).pull.body}\n${Array.from({ length: 5 }, (_, index) => `- 决策${index + 2}｜备选${index + 2}｜双向门：可逆回退`).join('\n')}`,
        problem: 'key-decisions-exceed-five',
      },
      {
        name: 'invalid decision fields',
        body: createScenario(fixture).pull.body.replace(
          '保持人工合并｜暂不开放自动写入｜双向门：由独立提交回退',
          '保持人工合并｜暂不开放自动写入',
        ),
        problem: 'key-decision-malformed',
      },
    ];
    for (const item of cases) {
      const state = createScenario(fixture);
      state.pull = { ...state.pull, body: item.body };
      const result = runScenario(fixture, shim, state, false);
      expect(result.process.status, item.name).toBe(1);
      expect(result.report?.decision, item.name).toBe('BLOCKED');
      expect(result.report?.blockers, item.name).toContain(item.problem);
      expect(result.calls.some(isWrite), item.name).toBe(false);
    }
  });

  test('删除、非法路径、混合分级与 R3 都保持阻断且不写入', () => {
    const { fixture, shim } = harness;
    const cases: { name: string; files: ChangedFile[]; tier: Report['tier']; blockers: string[] }[] = [
      {
        name: 'deleted',
        files: [{ filename: 'README.md', status: 'removed' }],
        tier: 'R2',
        blockers: ['deleted-file'],
      },
      {
        name: 'illegal path',
        files: [{ filename: 'docs/../README.md', status: 'modified' }],
        tier: 'R2',
        blockers: ['invalid-or-unnormalized-path'],
      },
      {
        name: 'mixed tiers',
        files: [
          { filename: 'docs/configuration.md', status: 'modified' },
          { filename: 'README.md', status: 'modified' },
        ],
        tier: 'R2',
        blockers: ['mixed-risk-tiers'],
      },
      {
        name: 'R3 workflow',
        files: [{ filename: '.github/workflows/auto-merge.yml', status: 'modified' }],
        tier: 'R3',
        blockers: ['risk-r3-manual-authorization', 'r3-manual-authorization-required'],
      },
    ];
    for (const item of cases) {
      const state = createScenario(fixture);
      state.files = item.files;
      state.pull = { ...state.pull, changed_files: item.files.length };
      const result = runScenario(fixture, shim, state, false);
      expect(result.process.status, item.name).toBe(1);
      expect(result.report?.decision, item.name).toBe('BLOCKED');
      expect(result.report?.tier, item.name).toBe(item.tier);
      for (const blocker of item.blockers) expect(result.report?.blockers, item.name).toContain(blocker);
      expect(result.calls.some(isWrite), item.name).toBe(false);
    }
  });

  test('严格核对精确 SHA、真实 GitHub Actions 检查与 strict 分支保护', () => {
    const { fixture, shim } = harness;
    const cases: { name: string; mutate: (state: Scenario) => void; blockers: string[] }[] = [
      {
        name: 'stale check SHA',
        mutate: (state) => {
          state.checks = state.checks.map((item) => (item.name === 'check' ? { ...item, head_sha: fixture.base } : item));
        },
        blockers: ['check-head-mismatch-check'],
      },
      {
        name: 'wrong workflow for check run',
        mutate: (state) => {
          state.checks = state.checks.map((item) =>
            item.name === 'check' ? { ...item, details_url: `https://github.com/${REPO}/actions/runs/402/job/1402` } : item,
          );
        },
        blockers: ['required-check-check-unverified-workflow'],
      },
      {
        name: 'untrusted check app',
        mutate: (state) => {
          state.checks = state.checks.map((item) => (item.name === 'check' ? { ...item, app: { id: 999, slug: 'untrusted' } } : item));
        },
        blockers: ['required-check-check-trusted-app-required'],
      },
      {
        name: 'non-strict protection',
        mutate: (state) => {
          state.protection = {
            ...state.protection,
            required_status_checks: { ...state.protection.required_status_checks, strict: false },
          };
        },
        blockers: ['branch-protection-strict-required'],
      },
    ];
    for (const item of cases) {
      const state = createScenario(fixture);
      item.mutate(state);
      const result = runScenario(fixture, shim, state, false);
      expect(result.process.status, item.name).toBe(1);
      expect(result.report?.decision, item.name).toBe('BLOCKED');
      for (const blocker of item.blockers) expect(result.report?.blockers, item.name).toContain(blocker);
      expect(result.calls.some(isWrite), item.name).toBe(false);
    }
  });

  test('相对输出路径按调用方原 cwd 解析而非可信检出', () => {
    const { fixture, shim } = harness;
    const directory = mkdtempSync(join(tmpdir(), 'dsh-auto-merge-cwd-'));
    try {
      const statePath = join(directory, 'state.json');
      const logPath = join(directory, 'calls.jsonl');
      writeFileSync(statePath, JSON.stringify(createScenario(fixture, 'R0')), 'utf8');
      const result = invoke(fixture, shim, statePath, logPath, 'reports/result.json', false, directory);
      expect(result.process.status, result.process.stderr).toBe(0);
      expect(result.report?.decision).toBe('APPROVED');
      expect(result.report?.tier).toBe('R0');
      expect(result.calls.some(isWrite)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
