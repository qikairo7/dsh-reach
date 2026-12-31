import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { expect, test } from 'e2e';

const policy = resolve('scripts/pr-review/feedback.ts');
const quality = resolve('scripts/pr-review/quality.ts');

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'review-policy-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(cwd, 'src'));
  mkdirSync(join(cwd, 'config'));
  const history = join(cwd, 'config/review-history.json');
  const file = join(cwd, 'src/foo.ts');
  const record = join(cwd, '.git/review.json');
  const answer = join(cwd, '.git/result.json');
  writeFileSync(file, 'export const x = 1;\n');
  writeFileSync(history, '[]');
  function commit() {
    git('add', 'src', 'config');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'snapshot');
    return git('rev-parse', 'HEAD');
  }
  const base = commit();
  writeFileSync(file, 'export function work() {\n  send();\n  return;\n}\n');
  const head = commit();
  writeFileSync(
    join(cwd, '.git/decision.mjs'),
    `
    globalThis.fetch=async (_,opts)=>Response.json({model:JSON.parse(opts.body).model,answers:{
      quality:{type:'score',score:1.7,probabilities:{0:0,1:0.3,2:0.7}},
      remove:{type:'noul',noul:Number(process.env.REMOVE)}
    }});
  `,
  );
  function run(cli: string, ...args: string[]) {
    return spawnSync(process.execPath, ['--import', './.git/decision.mjs', cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, TYPESAFE_AI_API_KEY: 'offline', REMOVE: args[0] === 'gate' && !args[4] ? '0' : '1' },
    });
  }
  const result = run(quality, 'gate', base, head, join(cwd, '.git/proposed.patch'), record, '61', '1061', '1');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Jev veto');
  const contents = readFileSync(record, 'utf8');
  for (const output of [contents, result.stdout, result.stderr]) expect(output).not.toMatch(/foo|send|return;|offline/u);
  const observed = JSON.parse(contents);
  const update = (outcome: object) => {
    writeFileSync(answer, JSON.stringify({ head, evidence: 'review:61', ...outcome }));
    return run(policy, 'record', record, answer);
  };
  function summary() {
    const res = run(policy, 'summary');
    expect(res.status, res.stderr).toBe(0);
    return JSON.parse(res.stdout);
  }
  const rows = Array.from({ length: 60 }, (_, i) => ({
    decision: { ...observed, pr: i + 1, run: 1001 + i, head: (i + 1).toString(16).padStart(40, '0'), score: i % 2 === 0 ? 1.65 : 2 },
    outcome: { head: (i + 1).toString(16).padStart(40, '0'), evidence: 'review:' + (i + 1), regression: i % 2 === 0, cleanup: 'accepted' },
  }));
  function seed(data: unknown) {
    writeFileSync(history, JSON.stringify(data));
  }
  function exercise(mode: string) {
    writeFileSync(file, 'export const before = 0;\n');
    const start = commit();
    writeFileSync(file, 'export function work() {\n  send();\n  return;\n}\n');
    return run(quality, mode, start, commit());
  }
  return {
    commit,
    summary,
    update,
    run,
    seed,
    rows,
    exercise,
    history,
    file,
    observed,
    [Symbol.dispose]() {
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

test.describe('自适应审查与清理权限', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('独立反馈决定实际合并阈值，受损留出集不能抬高门槛', () => {
    using r = fixture();
    expect(r.exercise('gate').status).toBe(0);
    r.seed(r.rows);
    expect(r.summary()).toMatchObject({ threshold: 90, autoCleanup: true });
    const blocked = r.exercise('gate');
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('Jev veto');
    for (const row of r.rows.slice(40)) row.decision.score = row.outcome.regression ? 1 : 1.65;
    r.seed(r.rows);
    expect(r.summary().threshold).toBe(75);
    expect(r.exercise('gate').status).toBe(0);
  });

  test('回退撤销自动清理，手工补丁可复核，后续确认可恢复权限', () => {
    using r = fixture();
    expect(r.update({ regression: false, minutes: 7, cleanup: 'accepted' }).status).toBe(0);
    expect(r.update({ regression: false, minutes: 7, cleanup: 'accepted' }).status).toBe(0);
    expect(r.summary()).toMatchObject({ count: 1, reviewMinutes: 7, autoCleanup: true });
    expect(r.update({ cleanup: 'reverted', evidence: 'issue:63' }).status).toBe(0);
    expect(r.summary()).toMatchObject({ count: 1, reviewMinutes: 7, autoCleanup: false });
    const proposed = r.exercise('clean');
    expect(proposed.status, proposed.stderr).toBe(1);
    expect(readFileSync(r.file, 'utf8')).toContain('return;');
    r.rows[0].outcome.cleanup = 'rejected';
    r.seed(r.rows.slice(0, 20));
    expect(r.summary().autoCleanup).toBe(false);
    r.seed(r.rows.slice(0, 21));
    expect(r.summary().autoCleanup).toBe(true);
    const applied = r.exercise('clean');
    expect(applied.status, applied.stderr).toBe(0);
    expect(readFileSync(r.file, 'utf8')).not.toContain('return;');
  });

  test('证据必须对应当前记录，禁止重复计数、泄露和异常输入', () => {
    using r = fixture();
    const original = readFileSync(r.history, 'utf8');
    for (const value of [
      { head: '0'.repeat(40), minutes: 1 },
      { minutes: -1 },
      { regression: 'yes' },
      { minutes: 1, raw: 'secret' },
      { evidence: 'free text', minutes: 1 },
      { cleanup: 'unknown' },
    ])
      expect(r.update(value).status).toBe(1);
    expect(readFileSync(r.history, 'utf8')).toBe(original);
    expect(r.update({ minutes: 5 }).status).toBe(0);
    expect(r.summary()).toMatchObject({ count: 1, labeled: 0, reviewMinutes: 5, falsePositives: 0 });
    const reviewed = r.commit();
    r.seed([]);
    const removed = r.run(quality, 'check', reviewed, r.commit());
    expect(removed.status).toBe(1);
    expect(removed.stderr).toContain('append-only');
    r.seed([...r.rows, r.rows[0]]);
    expect(r.run(policy, 'summary').status).toBe(1);
    r.seed([{ ...r.rows[0], decision: { ...r.observed, score: 7 } }]);
    expect(r.run(policy, 'summary').status).toBe(1);
  });
});
