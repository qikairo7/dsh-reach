import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const cli = resolve(import.meta.dirname, '../scripts/pr-review/quality.ts');

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'review-quality-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(cwd, 'src'));
  const file = join(cwd, 'src', 'example.ts');
  const old = 'export const legacy = object!.id;\n';
  writeFileSync(file, old);
  function commit() {
    git('add', 'src');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'snapshot');
    return git('rev-parse', 'HEAD');
  }
  const base = commit();
  const mock = join(cwd, '.git', 'decision.mjs');
  writeFileSync(
    mock,
    [
      'globalThis.fetch = async (url, options) => {',
      'if(!process.env.TYPESAFE_AI_API_KEY)process.exit(79);',
      'const body = JSON.parse(options.body);',
      "if (!String(url).startsWith('https://api.typesafe.ai/') || body.model !== 'jev-1.16.0' || /example|PRIVATE|\\.ts|object|legacy|src\\//u.test(options.body)) throw Error('unexpected outbound data');",
      'const value = Number(process.env.GRADE);',
      "const quality = {type:'score', score:value, probabilities:{0:Number(value===0),1:Number(value===1),2:Number(value===2)}};",
      "if(process.env.MOVE) process.getBuiltinModule('node:fs').appendFileSync(process.env.MOVE, 'user-edit');",
      "return Response.json({model:body.model,answers: {quality, remove:{type:'noul',noul: Number(process.env.REMOVE)}}});",
      '};',
    ].join('\n'),
  );
  function run(mode: string, head: string, grade = 2, remove = 1, move = '') {
    return spawnSync(process.execPath, ['--import', './.git/decision.mjs', cli, mode, base, head, join(cwd, '.git', 'cleanup.patch')], {
      cwd,
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, TYPESAFE_AI_API_KEY: grade < 0 ? '' : 'fake', GRADE: String(grade), REMOVE: String(remove), MOVE: move },
    });
  }
  return {
    file,
    old,
    commit,
    run,
    git,
    cwd,
    [Symbol.dispose]() {
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

test.describe('增量质量审查', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('更名保留的历史问题不阻断，新增断言和空转异常处理阻断', () => {
    using repo = fixture();
    repo.git('mv', 'src/example.ts', 'src/renamed.ts');
    const moved = repo.commit();
    const check = repo.run('check', moved, -1);
    expect(check.status, check.stderr).toBe(0);
    writeFileSync(
      join(repo.cwd, 'src', 'renamed.ts'),
      repo.old + 'export const current = value!.key;\ntry { probe(); } catch (error) { throw error; }\n',
    );
    const failed = repo.run('check', repo.commit(), -1);
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('src/renamed.ts:2');
    expect(failed.stdout).toContain('src/renamed.ts:3');
    expect(failed.stdout).toContain('禁止 ! 断言');
    expect(failed.stdout).toContain('删除仅原样重抛');
    mkdirSync(join(repo.cwd, 'tests'));
    writeFileSync(join(repo.cwd, 'tests', 'sample.e2e.ts'), 'expect(true).toBe(true);\n');
    repo.git('add', 'tests');
    const result = repo.run('check', repo.commit(), -1);
    expect(result.stdout).toContain('tests/sample.e2e.ts:1');
    expect(JSON.parse(result.stdout.split('\n')[0]).signals.testsAdded).toBe(1);
  });

  test('大量问题只输出单行摘要并把完整明细写入临时文件', () => {
    using repo = fixture();
    const tempRoot = mkdtempSync(join(tmpdir(), 'review-quality-detail-'));
    const previous = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
    process.env.TEMP = tempRoot;
    process.env.TMP = tempRoot;
    process.env.TMPDIR = tempRoot;
    try {
      const lines = Array.from({ length: 12 }, (_, index) => `export const value${index} = object!.id;`);
      writeFileSync(join(repo.cwd, 'src', 'many.ts'), lines.join('\n') + '\n');
      const result = repo.run('check', repo.commit(), -1);
      expect(result.status).toBe(1);
      const output = result.stdout.trim().split('\n');
      expect(output).toHaveLength(2);
      expect(output[1]).toContain('src/many.ts:12 non-null assertion');
      const detail = output[1]?.match(/其余 4 项见 (.+)：/u)?.[1];
      expect(detail).toBeTruthy();
      const details = readFileSync(detail ?? '', 'utf8')
        .trim()
        .split('\n');
      expect(details).toHaveLength(12);
      expect(details[0]).toContain('src/many.ts:1 non-null assertion');
      expect(details[11]).toContain('src/many.ts:12 non-null assertion');
      expect(details[11]).toContain('禁止 ! 断言');
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('Jev 低分、非法响应、缺凭据及红线旧路径均不能自动合并', () => {
    using repo = fixture();
    writeFileSync(repo.file, repo.old + "export const PRIVATE = 'not-for-export';\n");
    const head = repo.commit();
    const allowed = repo.run('gate', head);
    expect(allowed.status, allowed.stderr).toBe(0);
    const rejected = repo.run('review', head, -1);
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('Missing Jev credentials');
    for (const grade of [0, 9, -1]) expect(repo.run('gate', head, grade).status).toBe(1);
    repo.git('mv', 'src/example.ts', 'src/http.ts');
    const red = repo.commit();
    expect(repo.run('gate', red).status).toBe(1);
    repo.git('mv', 'src/http.ts', 'src/renamed.ts');
    const renamed = spawnSync(process.execPath, ['--import', './.git/decision.mjs', cli, 'gate', red, repo.commit()], {
      cwd: repo.cwd,
      encoding: 'utf8',
      env: { ...process.env, TYPESAFE_AI_API_KEY: 'fake', GRADE: '2', REMOVE: '1' },
    });
    expect(renamed.status).toBe(1);
    for (const file of ['quality', 'jev', 'merge-policy', 'collect']) {
      const path = 'scripts/pr-review/' + file + '.ts';
      const result = spawnSync(process.execPath, [resolve(import.meta.dirname, '../scripts/green-zone.ts')], {
        encoding: 'utf8',
        env: { ...process.env, PR_FILES_JSON: JSON.stringify([path]) },
      });
      expect(JSON.parse(result.stdout), path).toMatchObject({ eligible: false });
    }
  });

  test('只删获准的函数末尾空返回，保留条件返回、非空返回和用户并发修改', () => {
    using repo = fixture();
    const before =
      repo.old +
      'export function go(skip: boolean) {\n  if (skip) return;\n  send();\n  return;\n}\nexport function read() { return 3; }\n';
    writeFileSync(repo.file, before);
    const head = repo.commit();
    expect(repo.run('gate', head).status).toBe(1);
    const proposed = readFileSync(join(repo.cwd, '.git', 'cleanup.patch'), 'utf8');
    expect(proposed).toContain('-  return;');
    expect(proposed).not.toContain('send()');
    expect(readFileSync(repo.file, 'utf8')).toBe(before);
    const keep = repo.run('clean', head, 2, 0);
    expect(keep.status, keep.stderr).toBe(0);
    expect(readFileSync(repo.file, 'utf8')).toBe(before);
    const applied = repo.run('clean', head);
    expect(applied.status, applied.stderr).toBe(0);
    expect(readFileSync(repo.file, 'utf8')).toBe(before.replace('  return;\n', ''));
    expect(repo.git('diff', '--cached', '--name-only')).toBe('');
    writeFileSync(repo.file, before);
    expect(repo.run('clean', head, 2, 1, repo.file).status).toBe(1);
    expect(readFileSync(repo.file, 'utf8')).toBe(before + 'user-edit');
    expect(repo.run('clean', head).status).toBe(1);
  });
});
