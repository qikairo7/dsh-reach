import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { jevModel } from '../config/jev.ts';

test.describe('审查阈值校准', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('校准集改善但留出集证据不足或表现退化时保留现有门槛', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-holdout-'));
    try {
      const cli = resolve(import.meta.dirname, '../scripts/pr-review/calibrate.ts');
      const model = jevModel.modelId;
      const ids = Array.from({ length: 61 }, (_, i) => i.toString(16).padStart(40, '0'));
      const labels = ids.slice(1).map((sha, i) => ({ sha, regression: i % 2 === 0, evidence: 'fixture-' + i }));
      function report(holdout: 'missing-label' | 'degraded' | 'improved') {
        const rows = labels.map(({ sha, regression }, i) => {
          let score = regression ? 1.65 : 2;
          if (i >= 40 && holdout === 'degraded') score = regression ? 1 : 1.65;
          const trial = { model, score, probability: 0, remove: false, ms: 1 };
          return { pr: i + 1, sha, base: ids[i], signals: { trailingBareReturns: 0 }, trials: [trial, trial, trial] };
        });
        writeFileSync(join(cwd, 'scores.json'), JSON.stringify({ revision: ids.at(-1), model, errors: 0, rows }));
        writeFileSync(join(cwd, 'feedback.json'), JSON.stringify(holdout === 'missing-label' ? labels.slice(0, -1) : labels));
        return JSON.parse(
          execFileSync(process.execPath, [cli, 'report', 'scores.json', 'feedback.json'], {
            cwd,
            encoding: 'utf8',
            timeout: 15000,
            env: { ...process.env, TYPESAFE_AI_API_KEY: '' },
          }),
        );
      }
      expect(report('missing-label')).toMatchObject({ unknown: 1, decision: { sufficientEvidence: false, recommendedThreshold: 75 } });
      expect(report('degraded').decision).toEqual({ sufficientEvidence: true, recommendedThreshold: 75 });
      expect(report('improved').decision).toEqual({ sufficientEvidence: true, recommendedThreshold: 90 });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
