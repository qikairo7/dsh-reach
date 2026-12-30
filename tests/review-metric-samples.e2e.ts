import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const metricsCli = resolve(import.meta.dirname, '../scripts/pr-review/metrics.ts');

function runMetrics(cwd: string, payload: unknown) {
  writeFileSync(join(cwd, 'metrics-input.json'), JSON.stringify(payload));
  return spawnSync(process.execPath, [metricsCli, 'metrics-input.json'], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
}

test.describe('审查统计样本门槛', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('零分母保持未知，达到 30 个有效样本后才展示长期比例', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-metric-samples-'));
    try {
      const empty = runMetrics(cwd, { merged: [], calls: [], labels: [] });
      expect(empty.status, empty.stderr).toBe(0);
      expect(empty.stdout).toContain('- 当前比例仅描述已积累样本，不代表可信的长期比例。');
      expect(empty.stdout).toContain('- 达到观察门槛只解除样本不足提示，不证明比例稳定或可外推。');
      for (const metric of ['回滚率', '事故率', '精确率', '召回率', '误报率', '误发现比例']) {
        expect(empty.stdout).toContain('- ' + metric + '（当前样本）：未知');
        expect(empty.stdout).toContain('- 长期' + metric + '：未知');
      }
      expect(empty.stdout).toContain('当前仅 0 个有效样本，未达到 30 个样本的观察门槛。');
      const sufficient = runMetrics(cwd, {
        merged: Array.from({ length: 30 }, (_, index) => ({
          pr: index + 1,
          labels: index < 3 ? ['delivery:observed', 'delivery:rollback'] : ['delivery:observed'],
        })),
        calls: [],
        labels: Array.from({ length: 30 }, (_, index) => ({
          pr: index + 1,
          head: String(index + 1).padStart(40, '0'),
          result: index < 3 ? 'TP' : index < 6 ? 'FP' : index < 9 ? 'FN' : 'TN',
          evidence: 'confirmed',
        })),
      });
      expect(sufficient.status, sufficient.stderr).toBe(0);
      for (const metric of ['长期回滚率：10.00%', '长期事故率：0.00%', '长期精确率：50.00%', '长期召回率：50.00%', '长期误报率：12.50%'])
        expect(sufficient.stdout).toContain('- ' + metric);
      expect(sufficient.stdout).not.toContain('未达到 30 个样本的观察门槛');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
