import { expect, test } from 'e2e';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const intercept = `
  import cp from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  const spawn = cp.spawn;
  cp.spawn = (command, args, options) => {
    if (command !== process.execPath || !['list','run'].includes(args[1])) throw Error('Unexpected child command');
    return spawn(command,['runner.mjs', ...args.slice(1)],options);
  };
  syncBuiltinESMExports();
`;

const runner = `
  import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
  const [action,...args]=process.argv.slice(2);
  const pairs=JSON.parse(readFileSync('cases.json','utf8'));
  if(action==='list') {
    process.stdout.write(JSON.stringify({pairs}));
  } else {
    const path=args[args.indexOf('--output')+1];
    mkdirSync(path,{recursive:true});
    mkdirSync('.e2e',{recursive:true});
    mkdirSync('.e2e/calls',{recursive:true});
    writeFileSync('.e2e/calls/'+process.pid+'-'+Date.now()+Math.random()+'.json',JSON.stringify({output:path,args}));
    const now=new Date().toISOString();
    writeFileSync(path+'/report.json',JSON.stringify({ run: { id:crypto.randomUUID(), startedAt:now, finishedAt:now, results:(process.env.DROP_RESULT==='1'?pairs.slice(1):pairs).map(pair=>({...pair,selected:true,status:'passed'})), summary: {selected:pairs.length, passed:pairs.length} } }));
  }
`;

function selection(
  count: number,
  filters: string[],
  options: { decision?: boolean; keyOnly?: boolean; drop?: boolean; manyFiles?: boolean; long?: boolean } = {},
) {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-selection-'));
  try {
    const pairs = Array.from({ length: count }, (_, index) => ({
      kind: 'test',
      file: 'tests/example-' + (options.manyFiles ? index : index % 20) + '.e2e.ts',
      source: { file: 'tests/example-' + (options.manyFiles ? index : index % 20) + '.e2e.ts', line: index * 2 + 5 },
      titlePath: ['历史失败回归', String(index) + ' [a+b] ' + '长'.repeat(options.long ? 360 : 8)],
      target: 'logic',
      disposition: 'run',
    }));
    writeFileSync(join(cwd, 'cases.json'), JSON.stringify(pairs));
    writeFileSync(join(cwd, 'intercept.mjs'), intercept);
    writeFileSync(join(cwd, 'runner.mjs'), runner);
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        './intercept.mjs',
        join(import.meta.dirname, '../scripts/e2e-run.ts'),
        '--workers',
        '2',
        '--no-coverage-gate',
        ...filters,
      ],
      {
        cwd,
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 32 * 1024 * 1024,
        encoding: 'utf8',
        env: {
          ...process.env,
          DROP_RESULT: options.drop ? '1' : '0',
          DSH_JEV_REPLAY: options.decision ? '1' : '0',
          TYPESAFE_AI_API_KEY: options.decision || options.keyOnly ? 'fixture' : '',
        },
      },
    );
    if (result.error) throw result.error;
    const callsDir = join(cwd, '.e2e/calls');
    const calls: Array<{ output: string; args: string[] }> = existsSync(callsDir)
      ? readdirSync(callsDir)
          .sort()
          .map((name) => JSON.parse(readFileSync(join(callsDir, name), 'utf8')))
      : [];
    const logicCall = calls.find((call) => call.output.includes('logic-output'));
    const args: string[] = logicCall?.args ?? [];
    return { pairs, args, allArgs: calls.map((call) => call.args), status: result.status, error: result.stderr };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test.describe('E2E 分片命令行', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('全量运行按文件去重，不把长标题交给子进程', { tags: ['good'] }, () => {
    const { args, status, error } = selection(99, [], { long: true });
    expect(status, error).toBe(0);
    expect(args.filter((value) => value.startsWith('tests/')).length).toBe(20);
    expect(args.join(' ').length).toBeLessThan(1000);
    expect(args.includes('--grep')).toBe(false);
  });
  test('按标题、标签、路径、变更或决策缩小范围时按声明行与标题交集执行且不串扰', { tags: ['good'] }, () => {
    for (const filter of [['--grep', 'keep'], ['--tag', 'smoke'], ['--changed-since', 'origin/main'], ['tests/example-0.e2e.ts'], []]) {
      const { args, pairs, status, error } = selection(2, filter, { decision: filter.length === 0 });
      expect(status, error).toBe(0);
      const positionals = args.filter((value) => value.startsWith('tests/'));
      const expected = pairs.map((pair) => `${pair.file}:${pair.source?.line}`).sort();
      expect([...positionals].sort()).toEqual(expected);
      const pattern = new RegExp(args[args.indexOf('--grep') + 1] ?? '');
      for (const pair of pairs) {
        expect(pattern.test(pair.titlePath.join(' '))).toBe(true);
        expect(pattern.test(pair.titlePath.join(' ') + ' extra')).toBe(false);
      }
    }
  });
  test('循环声明在同一行的未选中测试不会被精确选择误拉起', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-loop-line-'));
    try {
      mkdirSync(join(cwd, 'tests'), { recursive: true });
      writeFileSync(
        join(cwd, 'tests/loop.e2e.ts'),
        "import { test, expect } from 'e2e';\n" +
          "for (const tag of ['smoke', 'other']) { test('循环项 ' + tag, { tags: [tag] }, () => { expect(tag).toBe('smoke'); }); }\n",
      );
      writeFileSync(
        join(cwd, 'e2e.config.ts'),
        "import { defineConfig } from 'e2e';\nexport default defineConfig({ tests: 'tests/**/*.e2e.ts', targets: [{ name: 'logic', engine: { name: 'logic', version: '1.0.0', platform: 'node', appIdentity: () => 'logic' } }], reporters: ['json'], output: '.e2e/run' });\n",
      );
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'loop-line-fixture', type: 'module' }));
      symlinkSync(
        join(import.meta.dirname, '../node_modules'),
        join(cwd, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const result = spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, '../scripts/e2e-run.ts'),
          '--tag',
          'smoke',
          '--fast',
          '--workers',
          '2',
          '--output',
          join(cwd, '.e2e/run'),
        ],
        { cwd, encoding: 'utf8', timeout: 60_000, windowsHide: true },
      );
      expect(result.status, result.stderr + result.stdout).toBe(0);
      const report = JSON.parse(readFileSync(join(cwd, '.e2e/run/report.json'), 'utf8')) as {
        run: { results: Array<{ file: string; titlePath: string[]; selected: boolean; status: string }> };
      };
      expect(report.run.results.filter((row) => row.selected).map((row) => [row.file, row.titlePath.join(' ')])).toEqual([
        ['tests/loop.e2e.ts', '循环项 smoke'],
      ]);
    } finally {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });
  test('增量按声明行选择且超预算时退回原生增量基线并核对每项结果', { tags: ['good'] }, () => {
    const base = 'a'.repeat(40);
    const small = selection(42, ['--changed-since', base], { long: true });
    expect(small.status, small.error).toBe(0);
    expect(small.args.includes('--grep')).toBe(false);
    expect(small.args.filter((value) => value.startsWith('tests/')).sort()).toEqual(
      small.pairs.map((pair) => `${pair.file}:${pair.source?.line}`).sort(),
    );
    const { args, status, error } = selection(260, ['--changed-since', base], { long: true });
    expect(status, error).toBe(0);
    if (process.platform === 'win32') {
      expect(args[args.indexOf('--changed-since') + 1]).toBe(base);
      expect(args.includes('--grep')).toBe(false);
      const missing = selection(260, ['--changed-since', base], { long: true, drop: true });
      expect(missing.status).toBe(1);
      expect(missing.error).toContain('differs from preflight');
    } else {
      expect(args.includes('--grep')).toBe(false);
      expect(args.filter((value) => value.startsWith('tests/')).sort()).toEqual(
        small.pairs.map((pair) => `${pair.file}:${pair.source?.line}`).sort(),
      );
    }
  });
  test('仅有 Jev 凭据且未显式启用回放时保持确定性文件选择', () => {
    const { args, status, error } = selection(2, [], { keyOnly: true });
    expect(status, error).toBe(0);
    expect(args.includes('--grep')).toBe(false);
    expect(args.filter((value) => value.startsWith('tests/'))).toHaveLength(2);
  });
  test('全量未收窄选择超预算时退回原生目标选择，收窄选择超限时明确报错', { tags: ['good'] }, () => {
    for (const manyFiles of [true, false]) {
      const { args, status, error } = selection(manyFiles ? 4000 : 40, [], { decision: !manyFiles, manyFiles, long: true });
      expect(status, error).toBe(0);
      if (manyFiles) {
        expect(args.filter((value) => value.startsWith('tests/'))).toEqual([]);
      } else {
        expect(args).toContain('tests/example-19.e2e.ts:83');
      }
    }
    if (process.platform === 'win32') {
      const decisionOverflow = selection(4000, ['--tag', 'smoke'], { decision: true, long: true });
      expect(decisionOverflow.status).toBe(1);
      expect(decisionOverflow.error).toContain('too long for a Windows child process');
      const tagOverflow = selection(4000, ['--tag', 'smoke'], { long: true });
      expect(tagOverflow.status).toBe(1);
      expect(tagOverflow.error).toContain('too long for a Windows child process');
    }
  });
});
