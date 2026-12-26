import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { expect, test } from 'e2e';

const cli = resolve(import.meta.dirname, '../scripts/pr-review/calibrate.ts');

test.describe('审查校准', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('历史回放隔离红线与未来信息，未标注和不完整样本不进入误报率', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'calibration-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      const commit = (file: string, number: number) => {
        writeFileSync(join(cwd, file), 'change ' + number);
        git('add', file);
        git(
          '-c',
          'user.name=fixture',
          '-c',
          'user.email=fixture@example.invalid',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'private text (#' + number + ')',
        );
        return git('rev-parse', 'HEAD');
      };
      commit('README.md', 1);
      const bad = commit('README.md', 2);
      commit('AGENTS.md', 3);
      const good = commit('README.md', 4);
      const tip = commit('README.md', 5);
      writeFileSync(
        join(cwd, 'fake.mjs'),
        [
          'let i=0;',
          'globalThis.fetch=async (url,opts)=>{',
          'const body=JSON.parse(opts.body);if(body.model!=="jev-1.16.0"||/private text|README|AGENTS|change [0-9]/.test(opts.body)||Object.values(body.state).some(x=>typeof x!=="number"))process.exit(73);',
          'const score=[0,2,2,2,2,0,2,0,2][i++];',
          'return Response.json({model:body.model,answers:{quality:{type:"score",score,probabilities:{0:Number(score===0),1:0,2:Number(score===2)}},remove:{type:"noul",noul:0}}});};',
        ].join('\n'),
      );
      function run(...args: string[]) {
        const r = spawnSync(process.execPath, ['--import', './fake.mjs', cli, ...args], {
          cwd,
          encoding: 'utf8',
          env: { ...process.env, TYPESAFE_AI_API_KEY: 'offline' },
        });
        expect(r.status, r.stderr).toBe(0);
        return JSON.parse(r.stdout);
      }
      const replay = run('replay', tip);
      expect(replay.rows.map((r: { pr: number }) => r.pr)).toEqual([2, 4, 5]);
      expect(replay.rows[0].trials).toHaveLength(3);
      replay.rows[2].trials.pop();
      writeFileSync(join(cwd, 'sample.json'), JSON.stringify(replay));
      const bare = run('report', 'sample.json');
      expect(bare.metrics.find((m: { threshold: number }) => m.threshold === 75).falsePositiveRate).toBeNull();
      expect(bare.incomplete).toBe(1);
      expect(bare).toMatchObject({ decision: { sufficientEvidence: false, recommendedThreshold: 75 }, usage: { calls: 8 } });
      writeFileSync(
        join(cwd, 'labels.json'),
        JSON.stringify([
          { sha: bad, regression: true, evidence: 'case 2 repro', minutes: 3 },
          { sha: good, regression: false, evidence: 'case 4 counterexample', minutes: 1 },
        ]),
      );
      const report = run('report', 'sample.json', 'labels.json');
      expect(report.reviewMinutes).toBe(4);
      expect(report.decision.sufficientEvidence).toBe(false);
      expect(report.metrics.find((m: { threshold: number }) => m.threshold === 75)).toMatchObject({
        recall: 1,
        falsePositiveRate: 0,
        precision: 1,
      });
      replay.rows[0].trials[0].model = 'unexpected';
      writeFileSync(join(cwd, 'mixed.json'), JSON.stringify(replay));
      expect(spawnSync(process.execPath, [cli, 'report', 'mixed.json'], { cwd }).status).toBe(1);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
