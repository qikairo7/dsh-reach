import { expect, test } from 'vitest';
import { verifyCodeReview } from '../../scripts/helpers/pr-evidence.ts';

const identity = {
  repository: 'qikairo7/dsh-reach',
  number: 26,
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  runId: 123,
  attempt: 1,
};

test('the protected review oracle rejects legacy OCR manifests', () => {
  const legacy = {
    ...identity,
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
  expect(() => verifyCodeReview(legacy, identity, ['src/routes.ts'])).toThrow(/独立子代理代码审查记录/u);
});

test('the protected review oracle accepts the independent subagent schema', () => {
  const review = {
    ...identity,
    schema: 'dsh-reach.code-review/v1',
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
  expect(() => verifyCodeReview(review, identity, ['src/routes.ts'])).not.toThrow();
});
