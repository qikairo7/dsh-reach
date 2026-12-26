import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('审查置信度', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('高均分但判断分散时保留代码，归档否决并以同一口径统计误报', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-confidence-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      const commit = () => {
        git('add', '.');
        git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'stage');
        return git('rev-parse', 'HEAD');
      };
      mkdirSync(join(cwd, 'config'));
      writeFileSync(join(cwd, 'config/review-history.json'), '[]');
      const base = commit();
      mkdirSync(join(cwd, 'src'));
      const source = join(cwd, 'src/worker.ts');
      const code = 'export function run() {\n  send();\n  return;\n}\n';
      writeFileSync(source, code);
      const head = commit();
      writeFileSync(
        join(cwd, '.git/fake.mjs'),
        `
        globalThis.fetch = async (_,opts) => {
          const {model}=JSON.parse(opts.body);
          return Response.json({model,answers:{quality:{type:'score',score:1.6,confidence:0.4,probabilities:{0:0.1,1:0.2,2:0.7}},remove:{type:'noul',noul:1}}});
        };
      `,
      );
      const run = (script: string, ...args: string[]) =>
        spawnSync(
          process.execPath,
          ['--import', './.git/fake.mjs', resolve(import.meta.dirname, '../scripts/pr-review/' + script + '.ts'), ...args],
          {
            cwd,
            encoding: 'utf8',
            timeout: 16000,
            env: { ...process.env, TYPESAFE_AI_API_KEY: 'offline' },
          },
        );
      const gate = run('quality', 'gate', base, head, '.git/fix.patch', '.git/result.json', '1', '2', '1');
      expect(gate.status).toBe(1);
      expect(JSON.parse(readFileSync(join(cwd, '.git/result.json'), 'utf8'))).toMatchObject({ score: 1.6, confidence: 0.4, patch: null });
      expect(run('quality', 'clean', base, head).status).toBe(1);
      expect(readFileSync(source, 'utf8')).toBe(code);
      writeFileSync(join(cwd, '.git/review.json'), JSON.stringify({ head, evidence: 'review:2', regression: false }));
      const result = run('feedback', 'record', '.git/result.json', '.git/review.json');
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ falsePositives: 1, missedRegressions: 0 });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
