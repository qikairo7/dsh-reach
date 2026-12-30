import { expect, test } from 'e2e';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const intercept = `
  import cp from 'node:child_process';
  import { EventEmitter } from 'node:events';
  import { readFileSync } from 'node:fs';
  import { Readable } from 'node:stream';
  import { syncBuiltinESMExports } from 'node:module';
  const spawn = cp.spawn;
  cp.spawn = (command, args, options) => {
    if (command !== process.execPath || !['list','run'].includes(args[1])) throw Error('Unexpected child command');
    if (args[1] === 'run') return spawn(command, ['runner.mjs', ...args.slice(2)], options);
    const pairs = JSON.parse(readFileSync('cases.json', 'utf8'));
    const stdout = Readable.from([JSON.stringify({ pairs })]);
    const child = Object.assign(new EventEmitter(), { stdout });
    stdout.once('end', () => child.emit('close', 0));
    return child;
  };
  syncBuiltinESMExports();
`;

const runner = `
  import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
  const args = process.argv.slice(2);
  const pairs = JSON.parse(readFileSync('cases.json','utf8'));
  const path = args[args.indexOf('--output') + 1];
  mkdirSync(path, {recursive: true});
  writeFileSync('selection.json', JSON.stringify(args));
  const selected = process.env.DROP_RESULT === '1' ? pairs.slice(1) : pairs;
  const repeatAt = args.indexOf('--repeat-each');
  const repeat = repeatAt < 0 ? 1 : Number(args[repeatAt + 1]);
  const results = Array.from({length: repeat}, () => selected.map(pair => ({...pair, selected: true, status: 'passed'}))).flat();
  const summary = {selected: pairs.length, passed: pairs.length};
  writeFileSync(path + '/report.json', JSON.stringify({run: {results, summary}}));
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
    const path = join(cwd, 'selection.json');
    const args: string[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
    return { pairs, args, status: result.status, error: result.stderr };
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
    expect(args).toContain('--timings');
    expect(args[args.indexOf('--timings') + 1]).toBe('.e2e/logic-timings.json');
    expect(args.includes('--grep')).toBe(false);
  });
  test('按标题、标签、路径、变更或决策缩小范围时只执行精确的标题', { tags: ['good'] }, () => {
    for (const filter of [['--grep', 'keep'], ['--tag', 'smoke'], ['--changed-since', 'origin/main'], ['tests/example-0.e2e.ts'], []]) {
      const { args, pairs, status, error } = selection(2, filter, { decision: filter.length === 0 });
      expect(status, error).toBe(0);
      expect(args).toContain('--grep');
      const pattern = new RegExp(args[args.indexOf('--grep') + 1] ?? '');
      for (const pair of pairs) {
        expect(pattern.test(pair.titlePath.join(' '))).toBe(true);
        expect(pattern.test(pair.titlePath.join(' ') + ' extra')).toBe(false);
      }
    }
  });
  test('增量标题超长时保留精确的基线并核对每项执行结果', { tags: ['good'] }, () => {
    for (const [flag, value] of [
      ['--changed-since', 'a'.repeat(40)],
      ['--tag', 'good'],
      ['--exclude-tag', 'good'],
    ] as const) {
      const filters = [flag, value];
      const { args, status, error } = selection(42, filters, { long: true });
      expect(status, error).toBe(0);
      if (process.platform === 'win32') {
        expect(args[args.indexOf(flag) + 1]).toBe(value);
        expect(args.includes('--grep')).toBe(false);
        const missing = selection(42, filters, { long: true, drop: true });
        expect(missing.status).toBe(1);
        expect(missing.error).toContain('differs from preflight');
        const repeated = selection(42, [...filters, '--repeat-each', '2'], { long: true });
        expect(repeated.status, repeated.error).toBe(0);
        expect(repeated.args[repeated.args.indexOf('--repeat-each') + 1]).toBe('2');
        const missingRepeated = selection(42, [...filters, '--repeat-each', '2'], { long: true, drop: true });
        expect(missingRepeated.status).toBe(1);
        expect(missingRepeated.error).toContain('differs from preflight');
      } else expect(args).toContain('--grep');
    }
  });
  test('仅有 Jev 凭据且未显式启用回放时保持确定性文件选择', () => {
    const { args, status, error } = selection(2, ['--timings=custom.json'], { keyOnly: true });
    expect(args.filter((arg) => arg === '--timings')).toHaveLength(1);
    expect(args[args.indexOf('--timings') + 1]).toBe('custom.json');
    expect(status, error).toBe(0);
    expect(args.includes('--grep')).toBe(false);
    expect(args.filter((value) => value.startsWith('tests/'))).toHaveLength(2);
  });
  test('平台命令长度超限时明确报错且不启动执行阶段，其他平台继续运行', { tags: ['good'] }, () => {
    if (process.platform === 'win32') {
      for (const [value, decision] of [
        ['good', true],
        ['x'.repeat(6_000), false],
      ] as const) {
        const result = selection(42, ['--tag', value], { long: true, decision });
        expect(result.status).toBe(1);
        expect(result.error).toContain('too long for a Windows child process');
        expect(result.args).toEqual([]);
      }
    }
    for (const manyFiles of [true, false]) {
      const { args, status, error } = selection(manyFiles ? 4000 : 40, [], { decision: !manyFiles, manyFiles, long: true });
      if (process.platform === 'win32') {
        expect(status).toBe(1);
        expect(error).toContain('too long for a Windows child process');
        expect(args).toEqual([]);
      } else {
        expect(status, error).toBe(0);
        expect(args).toContain(manyFiles ? 'tests/example-3999.e2e.ts' : '--grep');
      }
    }
  });
});
