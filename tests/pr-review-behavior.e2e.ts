import { expect, test } from 'e2e';
import { renderBehavior } from '../scripts/pr-review/render.ts';
import type { RenderContext } from '../scripts/pr-review/model.ts';

function context(): RenderContext {
  const result = (key: string, durationMs: number) => ({
    titlePath: [key],
    key,
    status: 'passed',
    target: 'logic',
    selected: true,
    durationMs,
  });
  const snapshot = {
    label: 'head',
    runId: 1,
    runAttempt: 1,
    runUrl: '',
    headSha: 'a'.repeat(40),
    createdAt: '',
    note: '',
    summary: { selected: 1, executed: 1, passed: 1, failed: 0, skipped: 0 },
    coverage: null,
    evidence: [],
    imagesDir: '',
  };
  return {
    repo: 'qikairo7/dsh-reach',
    pr: {
      number: 1,
      title: 'test',
      body: '',
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      baseRef: 'main',
      headRef: 'test',
      headRepo: 'qikairo7/dsh-reach',
      author: 'test',
      state: 'open',
      mergeableState: 'clean',
      additions: 1,
      deletions: 0,
    },
    files: [
      {
        filename: 'src/host.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: '+export function publicContract() {}\n-export function removedContract() {}\n+function internalChange() {}\n',
      },
    ],
    commits: [],
    isRedLinePath: () => true,
    head: { ...snapshot, results: [result('shared behavior', 300)] },
    main: { ...snapshot, label: 'main', results: [result('shared behavior', 100)] },
    collision: { totalOpenPrs: 0, checkedCount: 0, truncated: false, items: [] },
    checks: [],
    runUrl: '',
  };
}

test.describe('PR Behavior Diff 审查提示', { platforms: ['node'], tags: ['docs'] }, () => {
  test('展示公共契约影响、测试缺口和性能耗时提示', () => {
    const html = renderBehavior(context());
    expect(html).toContain('API 与公共契约影响');
    expect(html).toContain('src/host.ts');
    expect(html).toContain('publicContract');
    expect(html).toContain('removedContract');
    expect(html).not.toContain('internalChange');
    expect(html).toContain('测试覆盖提示');
    expect(html).toContain('性能耗时对比');
    expect(html).toContain('shared behavior');
    expect(html).toContain('+200 ms');
    expect(html).toContain('不替代性能基准测试');
  });

  test('没有运行时改动时不宣称存在测试覆盖', () => {
    const ctx = { ...context(), files: [{ filename: 'README.md', status: 'modified', additions: 1, deletions: 0, patch: '+text' }] };
    const html = renderBehavior(ctx);
    expect(html).toContain('本 PR 没有运行时源码改动');
    expect(html).not.toContain('运行时改动均有同名测试文件变更');
  });
});
