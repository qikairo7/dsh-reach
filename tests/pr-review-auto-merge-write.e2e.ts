import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import {
  MAIN_AFTER,
  MERGE_BODY,
  MERGE_SHA,
  MERGE_SUBJECT,
  PR,
  REPO,
  createHarness,
  createScenario,
  invoke,
  isWrite,
  review,
  runScenario,
} from './pr-review-auto-harness.e2e.ts';
import type { Harness, Scenario } from './pr-review-auto-harness.e2e.ts';

test.describe('本机自动合并 CLI 写入闭环', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  let harness: Harness;

  test.beforeAll(() => {
    harness = createHarness();
  });

  test.afterAll(() => {
    harness.dispose();
  });

  test('R0 预写状态变化会阻断写入', () => {
    const { fixture, shim } = harness;
    const state = createScenario(fixture, 'R0');
    state.reviews = [review('bob', 3003, fixture.head, 'COMMENTED')];
    state.changeReviewsAt = 2;
    const result = runScenario(fixture, shim, state, true);
    expect(result.process.status, result.process.stderr).toBe(1);
    expect(result.report?.decision).toBe('BLOCKED');
    expect(result.report?.blockers).toContain('changes-requested');
    expect(result.report?.execution_outcome).toBe('BLOCKED');
    expect(result.report?.write_result).toBe('pre-write-recheck-failed');
    expect(result.report?.merge_written).toBe(false);
    expect(result.calls.some(isWrite)).toBe(false);
  });

  test('R0 固定参数合并成功后重复执行幂等，写后不明与 CLI 非零已合并均保持零重试', () => {
    const { fixture, shim } = harness;
    const directory = mkdtempSync(join(tmpdir(), 'dsh-auto-merge-write-'));
    try {
      const state = createScenario(fixture, 'R0');
      const successful: Scenario = {
        ...state,
        write: { mode: 'success', mergeCommitSha: MERGE_SHA, mainAfter: MAIN_AFTER },
      };
      const statePath = join(directory, 'success.json');
      const logPath = join(directory, 'success.jsonl');
      writeFileSync(statePath, JSON.stringify(successful), 'utf8');

      const first = invoke(fixture, shim, statePath, logPath, join(directory, 'first.json'), true);
      expect(first.process.status, first.process.stderr).toBe(0);
      expect(first.report?.decision).toBe('APPROVED');
      expect(first.report?.merge_written).toBe(true);
      expect(first.report?.execution_outcome).toBe('APPROVED');
      expect(first.report?.write_result).toBe('merged');
      expect(first.report?.merge_commit).toBe(MERGE_SHA);
      expect(first.report?.main_after).toBe(MAIN_AFTER);
      expect(first.report?.retry_allowed).toBe(false);
      expect(first.calls.filter(isWrite)).toEqual([
        [
          'pr',
          'merge',
          String(PR),
          '--repo',
          REPO,
          '--squash',
          '--match-head-commit',
          fixture.head,
          '--subject',
          MERGE_SUBJECT,
          '--body',
          MERGE_BODY,
          '--delete-branch=false',
        ],
      ]);

      const second = invoke(fixture, shim, statePath, logPath, join(directory, 'second.json'), true);
      expect(second.process.status, second.process.stderr).toBe(0);
      expect(second.report?.decision).toBe('BLOCKED');
      expect(second.report?.execution_outcome).toBe('BLOCKED');
      expect(second.report?.write_result).toBe('already-merged');
      expect(second.report?.merge_written).toBe(false);
      expect(second.report?.retry_allowed).toBe(false);
      expect(second.report?.blockers).toContain('pr-already-merged');
      expect(second.calls.filter(isWrite)).toHaveLength(1);

      const uncertain = runScenario(fixture, shim, { ...state, write: { mode: 'unknown' } }, true);
      expect(uncertain.process.status, uncertain.process.stderr).toBe(2);
      expect(uncertain.report?.decision).toBe('BLOCKED');
      expect(uncertain.report?.execution_outcome).toBe('WRITE_UNCERTAIN');
      expect(uncertain.report?.write_result).toBe('unknown');
      expect(uncertain.report?.merge_written).toBe(false);
      expect(uncertain.report?.retry_allowed).toBe(false);
      expect(uncertain.report?.blockers).toContain('merge-outcome-unknown');
      expect(uncertain.calls.filter(isWrite)).toHaveLength(1);

      const failedMerged = runScenario(
        fixture,
        shim,
        { ...state, write: { mode: 'failed-merged', mergeCommitSha: MERGE_SHA, mainAfter: MAIN_AFTER } },
        true,
      );
      expect(failedMerged.process.status, failedMerged.process.stderr).toBe(2);
      expect(failedMerged.report?.decision).toBe('BLOCKED');
      expect(failedMerged.report?.tier).toBe('R0');
      expect(failedMerged.report?.execution_outcome).toBe('WRITE_UNCERTAIN');
      expect(failedMerged.report?.write_result).toBe('unknown');
      expect(failedMerged.report?.merge_written).toBe(false);
      expect(failedMerged.report?.retry_allowed).toBe(false);
      expect(failedMerged.report?.blockers).toContain('merge-outcome-unknown');
      expect(failedMerged.calls.filter(isWrite)).toHaveLength(1);
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });
});
