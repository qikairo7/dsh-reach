import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const script = resolve(root, 'scripts/main-gate.ts');

test.describe('主线宿主兼容性门禁', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('合并后四项复验缺一不可，兼容性失败与取消分别处理', () => {
    const sha = 'e'.repeat(40);
    const rows = ['check', 'e2e-agent', 'wiki', 'compatibility'].map((name, id) => ({
      path: '.github/workflows/' + name + '.yml',
      id: id + 10,
      run_attempt: 1,
      head_branch: 'main',
      head_sha: sha,
      event: 'push',
      status: 'completed',
      conclusion: 'success',
    }));
    const assess = (runs: object[]) =>
      JSON.parse(
        execFileSync(process.execPath, [script, 'assess-post-merge', sha], {
          input: JSON.stringify(runs),
          encoding: 'utf8',
        }),
      );
    const compatibility = rows[3];
    expect(assess(rows)).toMatchObject({ state: 'ready', missing: [] });
    const beforeMerge = JSON.parse(
      execFileSync(process.execPath, [script, 'assess', sha], {
        input: JSON.stringify(rows.slice(0, 3)),
        encoding: 'utf8',
      }),
    );
    expect(beforeMerge).toMatchObject({ state: 'ready', missing: [] });
    expect(assess(rows.slice(0, 3))).toMatchObject({ state: 'waiting', missing: ['compatibility.yml'] });
    expect(assess([...rows.slice(0, 3), { ...compatibility, id: 30, conclusion: 'failure' }])).toMatchObject({
      state: 'failed',
      missing: [],
    });
    expect(assess([...rows.slice(0, 3), { ...compatibility, id: 31, conclusion: 'cancelled' }])).toMatchObject({
      state: 'waiting',
      missing: ['compatibility.yml'],
    });
    expect(assess([...rows.slice(0, 3), { ...compatibility, head_sha: 'f'.repeat(40) }])).toMatchObject({
      state: 'waiting',
      missing: ['compatibility.yml'],
    });
  });
});
