import { execFileSync } from 'node:child_process';
import { expect, test } from 'e2e';

test.describe('绿区合并证据', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('等待本次提交的 CodeQL 汇总成功，不接受临时中性结果或单个分析任务', () => {
    const head = 'a'.repeat(40);
    const success = { status: 'completed', conclusion: 'success', head_sha: head };
    const actions = { ...success, app: { id: 15368 } };
    const checks = ['check', 'agent-e2e', 'green-zone', 'host-compatibility'].map((name, id) => ({ ...actions, name, id }));
    const analysis = { ...actions, name: 'Analyze (javascript-typescript)', id: 10 };
    const summary = { ...success, name: 'CodeQL', app: { id: 57789 }, id: 11 };
    function status(...extra: object[]) {
      return execFileSync(process.execPath, ['scripts/green-zone.ts', '--checks', head], {
        encoding: 'utf8',
        input: JSON.stringify([...checks, ...extra]),
        timeout: 10000,
      }).trim();
    }
    expect(status(analysis, { ...summary, conclusion: 'neutral' })).toBe('pending');
    expect(status(analysis)).toBe('pending');
    expect(status(summary, { ...actions, name: 'host-compatibility', id: 19, conclusion: 'failure' })).toBe('failed');
    expect(status(analysis, { ...summary, head_sha: 'b'.repeat(40) })).toBe('pending');
    expect(status(analysis, { ...summary, app: actions.app })).toBe('pending');
    expect(status(summary, { ...analysis, id: 12, status: 'in_progress', conclusion: null })).toBe('pending');
    expect(status({ ...summary, conclusion: 'failure' }, { ...analysis, id: 12 })).toBe('failed');
    expect(status(analysis, summary, { ...actions, name: 'check', id: 13, status: 'queued', conclusion: null })).toBe('pending');
    expect(status(summary, { ...analysis, id: 12 })).toBe('11');
  });
});
