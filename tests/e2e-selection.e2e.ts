import { expect, test } from 'e2e';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  test('全量运行按文件去重，不把长标题交给子进程', () => {
    const { args, status, error } = selection(99, [], { long: true });
    expect(status, error).toBe(0);
    expect(args.filter((value) => value.startsWith('tests/')).length).toBe(20);
    expect(args.join(' ').length).toBeLessThan(1000);
    expect(args.includes('--grep')).toBe(false);
  });
  test('按标题、标签、路径、变更或决策缩小范围时只执行精确的标题', () => {
    for (const filter of [['--grep', 'keep'], ['--tag', 'smoke'], ['--changed-since', 'origin/main'], ['tests/example-0.e2e.ts'], []]) {
      const { args, pairs, status, error } = selection(2, filter, { decision: filter.length === 0 });
      expect(status, error).toBe(0);
      expect(args).not.toContain('--grep');
      const positionals = args.filter((value) => value.startsWith('tests/'));
      const expected = pairs.map((pair) => `${pair.file}:${pair.source?.line}`).sort();
      expect([...positionals].sort()).toEqual(expected);
    }
  });
  test('增量按声明行选择且超预算时退回原生增量基线并核对每项结果', () => {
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
  test('平台命令长度超限时明确报错且不启动执行阶段，其他平台继续运行', () => {
    for (const manyFiles of [true, false]) {
      const { args, status, error } = selection(manyFiles ? 4000 : 40, [], { decision: !manyFiles, manyFiles, long: true });
      if (process.platform === 'win32') {
        if (manyFiles) {
          expect(status).toBe(1);
          expect(error).toContain('too long for a Windows child process');
          expect(args).toEqual([]);
        } else {
          expect(status, error).toBe(0);
          expect(args).toContain('tests/example-19.e2e.ts:83');
        }
      } else {
        expect(status, error).toBe(0);
        expect(args).toContain(manyFiles ? 'tests/example-3999.e2e.ts' : 'tests/example-19.e2e.ts:83');
      }
    }
  });
});
