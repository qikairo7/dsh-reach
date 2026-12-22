import { expect, test } from 'vitest';
import { inspectReview, reviewFiles, runReview } from '../../scripts/helpers/ocr-review.ts';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const a = { item_id: 'file-a', path: 'src/routes.ts', fingerprint: 'patch-a' };
const b = { item_id: 'file-b', path: 'e2e/oracles/guard.test.ts', fingerprint: 'patch-b' };
const expected = [a.path, b.path];
const session = 'b558fc5d-a71e-4224-b8cd-969163829206';
const complete = { selected: [a, b], completed: [b], reused: [a], failed: [], waived: [] };
const partial = { ...complete, completed: [a], reused: [], failed: [{ ...b, classification: 'timeout' }] };
function report(coverage: unknown = complete, status = 'complete') {
  return {
    status,
    session_id: session,
    tool_calls: { failure_by_tool: {} },
    manifest: {
      schema_version: 'ocr.run-manifest/v1',
      operation: 'review',
      terminal_state: status,
      input: { mode: 'range', resolved_base: base, resolved_head: head },
      coverage,
    },
  };
}
const inspect = (input: unknown) => inspectReview(input, base, head, expected);

test('OCR uses the previewed source paths and reports non-code exclusions separately', () => {
  const files = expected.map((path) => ({ path, will_review: true, status: 'modified' }));
  const excluded = { path: 'assets/settings-overview.png', will_review: false, status: 'modified', exclude_reason: 'binary' };
  expect(reviewFiles({ files: [...files, excluded] })).toEqual(expected);
  expect(() => reviewFiles({ files: [...files, { ...excluded, path: 'src/settings.ts', exclude_reason: 'user_exclude' }] })).toThrow();
  expect(() => reviewFiles({ files: [...files, files[0]] })).toThrow();
  expect(() => reviewFiles({ files: [] })).toThrow();
});

test('completion requires the exact range, each patch once and no lost review comment', () => {
  expect(inspect(report()).missing).toEqual([]);
  for (const wrong of [
    {},
    report({ ...complete, completed: [] }),
    report({ ...complete, reused: [b] }),
    report({ ...complete, selected: [b], reused: [] }),
    report({ ...complete, completed: [{ ...b, fingerprint: 'old' }] }),
    report({ ...complete, failed: [b] }),
    report({ ...complete, waived: [a] }),
    report(complete, 'skipped'),
    { ...report(), tool_calls: { failure_by_tool: { code_comment: 1 } } },
    { ...report(), manifest: { ...report().manifest, operation: 'scan' } },
    { ...report(), manifest: { ...report().manifest, input: { mode: 'range', resolved_base: head, resolved_head: base } } },
    { ...report(), manifest: { ...report().manifest, terminal_state: 'failed' } },
  ])
    expect(() => inspect(wrong)).toThrow();
  expect(inspect({ ...report(), tool_calls: { failure_by_tool: { code_search: 1 } } }).missing).toEqual([]);
});

test('resume only the failed subset once, even when an incomplete run exited zero', () => {
  const calls: (string | undefined)[] = [];
  const run = (resume?: string) => {
    calls.push(resume);
    return { status: resume ? 0 : 1, report: resume ? report() : report(partial, 'partial') };
  };
  expect(runReview(base, head, expected, run).completed).toBe(1);
  expect(calls).toEqual([undefined, session]);
  let attempts = 0;
  expect(() =>
    runReview(base, head, expected, () => {
      attempts++;
      return { status: 0, report: report(partial, 'partial') };
    }),
  ).toThrow(b.path);
  expect(attempts).toBe(2);
  expect(() => runReview(base, head, expected, () => ({ status: 1, report: report() }))).toThrow();
  expect(() => runReview(base, head, expected, () => ({ status: 0, report: report({ ...complete, completed: [] }) }))).toThrow();
});

test('a failed file cannot become reused and a changed patch cannot pass for the original', () => {
  const changed = { ...b, fingerprint: 'other' };
  const retry = (last: unknown) =>
    runReview(base, head, expected, (resume) => ({
      status: 0,
      report: resume ? last : report(partial, 'partial'),
    }));
  expect(() => retry(report())).not.toThrow();
  for (const wrong of [
    report({ ...complete, completed: [a], reused: [b] }),
    report({ ...complete, selected: [a, changed], completed: [changed] }),
    report({ ...complete, completed: [a, b], reused: [] }),
  ])
    expect(() => retry(wrong)).toThrow();
});
