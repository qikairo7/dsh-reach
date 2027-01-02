import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { MERGE_GATE_SCRIPT, PR_BODY_SCRIPT, git, makeRepo, runNode, writeJson } from './support/pr-review-fixtures.ts';

interface Readiness {
  eligible_for_manual_confirmation: boolean;
  automatic_merge_enabled: boolean;
  manual_confirmation_required: boolean;
  trusted_green_zone: boolean;
  body_requires_manual_review: boolean;
  blockers: string[];
  checks: { name: string; state: string }[];
}

function runCheck(id: number, name: string, conclusion: string | null, status = 'completed') {
  return { id, name, status, conclusion, app: { id: 15368, slug: 'github-actions' } };
}

function requiredChecks(): Record<string, unknown>[] {
  return [
    runCheck(1, 'check', 'success'),
    runCheck(2, 'agent-e2e', 'success'),
    runCheck(3, 'host-compatibility', 'success'),
    runCheck(4, 'qa-security', 'success'),
    runCheck(5, 'lint', 'neutral'),
    runCheck(6, 'optional-docs', 'skipped'),
  ];
}

function evaluate(
  fixture: { repo: string; shas: readonly string[] },
  options: {
    body?: string;
    files?: Record<string, unknown>[];
    checks?: Record<string, unknown>[];
    expectedHead?: string;
    autoMerge?: Record<string, unknown> | null;
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-readiness-'));
  const base = fixture.shas[0]!;
  const head = fixture.shas.at(-1)!;
  const prPath = join(directory, 'pr.json');
  const filesPath = join(directory, 'files.json');
  const checksPath = join(directory, 'checks.json');
  const reportPath = join(directory, 'report.json');
  const outputPath = join(directory, 'readiness.json');
  writeJson(prPath, {
    number: 9,
    state: 'open',
    draft: false,
    body: options.body ?? '',
    head: { sha: head },
    base: { sha: base, ref: 'main' },
    auto_merge: options.autoMerge ?? null,
  });
  writeJson(filesPath, options.files ?? [{ filename: 'docs/guide.md', status: 'modified' }]);
  writeJson(checksPath, [{ total_count: (options.checks ?? requiredChecks()).length, check_runs: options.checks ?? requiredChecks() }]);
  const bodyResult = runNode(PR_BODY_SCRIPT, [
    '--repo',
    fixture.repo,
    '--trusted-base',
    base,
    '--pr-json',
    prPath,
    '--files-json',
    filesPath,
    '--output',
    reportPath,
  ]);
  const gateResult = runNode(MERGE_GATE_SCRIPT, [
    '--repo',
    fixture.repo,
    '--trusted-base',
    base,
    '--expected-head',
    options.expectedHead ?? head,
    '--pr-json',
    prPath,
    '--report',
    reportPath,
    '--checks-json',
    checksPath,
    '--output',
    outputPath,
  ]);
  const report = gateResult.status === 0 ? (JSON.parse(readFileSync(outputPath, 'utf8')) as Readiness) : undefined;
  rmSync(directory, { recursive: true, force: true });
  return { bodyResult, gateResult, report };
}

test.describe('合并资格只读评估', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  test('正文 PASS 不授权，正文缺失或自填 PASS 均不能越过确定性绿区与必过检查', () => {
    const fixture = makeRepo([{ 'docs/base.md': 'base\n' }, { 'docs/guide.md': 'guide\n' }]);
    const [base, head] = fixture.shas as [string, string];
    git(fixture.repo, ['checkout', '-q', '--detach', base]);
    try {
      const blank = evaluate(fixture);
      expect(blank.bodyResult.status, blank.bodyResult.stderr).toBe(0);
      expect(blank.gateResult.status, blank.gateResult.stderr).toBe(0);
      expect(blank.report?.eligible_for_manual_confirmation).toBe(true);
      expect(blank.report?.automatic_merge_enabled).toBe(false);
      expect(blank.report?.manual_confirmation_required).toBe(true);
      expect(blank.report?.trusted_green_zone).toBe(true);
      expect(blank.report?.body_requires_manual_review).toBe(false);

      const r3Pass = evaluate(fixture, {
        body: [`风险分类：绿区`, `审查头：${head}`, '审查决策：PASS'].join('\n'),
        files: [{ filename: '.github/workflows/auto-merge.yml', status: 'modified' }],
      });
      expect(r3Pass.report?.eligible_for_manual_confirmation).toBe(false);
      expect(r3Pass.report?.automatic_merge_enabled).toBe(false);
      expect(r3Pass.report?.blockers).toContain('trusted-green-policy-required');
      expect(r3Pass.report?.trusted_green_zone).toBe(false);

      const editedFail = evaluate(fixture, {
        body: [`风险分类：绿区`, `审查头：${head}`, '审查决策：FAIL'].join('\n'),
      });
      expect(editedFail.report?.eligible_for_manual_confirmation).toBe(false);
      expect(editedFail.report?.blockers).toContain('body-or-manual-review-blocked');
      expect(base).not.toBe(head);
    } finally {
      rmSync(fixture.repo, { recursive: true, force: true });
    }
  });

  test('仅精确 HEAD 的四个必过检查成功且其余状态明确非阻断时才具备人工确认资格', () => {
    const fixture = makeRepo([{ 'docs/base.md': 'base\n' }, { 'docs/guide.md': 'guide\n' }]);
    const [base] = fixture.shas as [string, string];
    git(fixture.repo, ['checkout', '-q', '--detach', base]);
    try {
      const required = requiredChecks();
      const pending = required.map((run) => (run.name === 'qa-security' ? { ...run, status: 'in_progress', conclusion: null } : run));
      const neutralRequired = required.map((run) => (run.name === 'check' ? { ...run, conclusion: 'neutral' } : run));
      const otherFailed = [...required, runCheck(7, 'advisory', 'failure')];
      const rerunFailed = [...required, runCheck(8, 'qa-security', 'failure')];
      const cases: Array<[string, Record<string, unknown>[], string]> = [
        ['pending', pending, 'required-check-qa-security-pending'],
        ['required-neutral', neutralRequired, 'required-check-check-neutral'],
        ['other-failed', otherFailed, 'other-check-failed'],
        ['latest-rerun-failed', rerunFailed, 'required-check-qa-security-failed'],
      ];
      for (const [label, checks, blocker] of cases) {
        const result = evaluate(fixture, { checks });
        expect(result.report?.eligible_for_manual_confirmation, label).toBe(false);
        expect(result.report?.blockers, label).toContain(blocker);
      }
      const staleEvent = evaluate(fixture, { expectedHead: base });
      expect(staleEvent.report?.eligible_for_manual_confirmation).toBe(false);
      expect(staleEvent.report?.blockers).toContain('event-head-not-current');
      const legacyPending = evaluate(fixture, { autoMerge: { enabledBy: { login: 'legacy' } } });
      expect(legacyPending.report?.eligible_for_manual_confirmation).toBe(false);
      expect(legacyPending.report?.blockers).toContain('native-auto-merge-present');
    } finally {
      rmSync(fixture.repo, { recursive: true, force: true });
    }
  });
});
