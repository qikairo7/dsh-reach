import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const greenZoneCli = join(root, 'scripts/green-zone.ts');
const checkTlaCli = join(root, 'scripts/check-tla.ts');
const modelsCli = join(root, 'scripts/check-models.ts');
const expectedModels = 12;
const expectedCounterexamples = 57;

function copyModels(work: string) {
  for (const directory of ['src', 'scripts']) {
    cpSync(join(root, directory), join(work, directory), {
      recursive: true,
      filter(path) {
        const item = lstatSync(path);
        return item.isDirectory() || (item.isFile() && path.endsWith('.ts'));
      },
    });
  }
}

const traceWorkers = `import os from 'node:os';
import threads from 'node:worker_threads';
import { appendFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
if (threads.isMainThread) {
  os.availableParallelism = () => 4;
  process.availableMemory = () => 4 * 1024 ** 3;
  const faults = process.env.RECOVERY === '1' ? ['timeout', 'exit'] : [];
  threads.Worker = class extends threads.Worker {
    constructor(url, options) {
      const fault = faults.shift();
      super(url, { ...options, env: { ...process.env, WORKER_FAULT: fault ?? '' } });
      const [first] = options.workerData;
      appendFileSync('lanes', JSON.stringify(options.workerData) + '\\n');
      if (!fault) return;
      writeFileSync(fault, first, { flag: 'wx' });
      if (fault === 'timeout') {
        const schedule = globalThis.setTimeout;
        globalThis.setTimeout = (callback, duration, ...args) => {
          globalThis.setTimeout = schedule;
          return schedule(callback, 0, ...args);
        };
      }
    }
  };
  syncBuiltinESMExports();
} else if (process.env.WORKER_FAULT === 'exit') process.exit(7);`;

function runModels(cwd: string, concurrency = '2', cli = modelsCli, scenario: 'normal' | 'trace' | 'recovery' = 'normal') {
  test.setTimeout(360_000);
  const args = [cli];
  if (scenario !== 'normal') {
    const preload = join(cwd, 'workers.mjs');
    writeFileSync(preload, traceWorkers);
    args.unshift('--import', pathToFileURL(preload).href);
  }
  const run = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    timeout: 330_000,
    windowsHide: true,
    env: {
      ...process.env,
      TMPDIR: cwd,
      TMP: cwd,
      TEMP: cwd,
      DSH_VERIFICATION_CONCURRENCY: concurrency,
      RECOVERY: scenario === 'recovery' ? '1' : '0',
    },
  });
  if (run.error) throw run.error;
  if (run.status === null) throw new Error('Model command stopped by ' + run.signal + ': ' + run.stdout + run.stderr);
  return run;
}

function modelLanes(work: string): string[][] {
  return readFileSync(join(work, 'lanes'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const names: unknown = JSON.parse(line);
      if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) throw new Error('Invalid Worker trace');
      return names;
    });
}

function inTempDir(prefix: string, run: (work: string) => void): void {
  const work = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test.describe('TLA-ts 门禁', { platforms: ['node'], tags: ['tla', 'smoke'] }, () => {
  test('单独修改验证脚本、模型或请求策略时，green-zone 要求增强审查', () => {
    inTempDir('dsh-green-zone-tla-', (work) => {
      const files = join(work, 'files.json');
      for (const path of [
        'scripts/check-tla.ts',
        'scripts/check-models.ts',
        'scripts/tla-runner.ts',
        'scripts/tla/attempts.tla.ts',
        'src/attemptPolicy.ts',
      ]) {
        writeFileSync(files, JSON.stringify([path]));
        const run = spawnSync(process.execPath, [greenZoneCli, files], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
        expect(run.status, run.stderr).toBe(0);
        const decision = JSON.parse(run.stdout);
        expect(decision.eligible, path).toBe(false);
        expect(decision.redLinePaths).toEqual([path]);
      }
    });
  });

  for (const concurrency of ['1', '2']) {
    test('并发上限为 ' + concurrency + ' 时，总入口完成全部模型与反例且只输出一行摘要', () => {
      inTempDir('dsh-tla-all-', (work) => {
        copyModels(work);
        const run = runModels(work, concurrency, modelsCli, 'trace');

        expect(run.status, run.stdout + run.stderr).toBe(0);
        expect(run.stderr).toBe('');
        expect(modelLanes(work)).toHaveLength(Number(concurrency));
        const totals = 'TLA-ts PASS models=' + expectedModels + ' counterexamples=' + expectedCounterexamples;
        expect(run.stdout.trim()).toMatch(new RegExp('^' + totals + ' elapsedMs=[0-9]+$', 'u'));
        expect(run.stdout.trim().split('\n')).toHaveLength(1);
      });
    });
  }

  test('首组超时且另一组异常退出时，仅两项失败，其余模型完成真实策略验证', () => {
    inTempDir('dsh-tla-recovery-', (work) => {
      copyModels(work);
      const run = runModels(work, '2', modelsCli, 'recovery');
      const timedOut = readFileSync(join(work, 'timeout'), 'utf8');
      const crashed = readFileSync(join(work, 'exit'), 'utf8');
      expect(timedOut).not.toBe(crashed);
      expect(run.status, run.stdout + run.stderr).toBe(1);
      expect(run.stderr).toBe('');
      expect(run.stdout.trim().split('\n')).toHaveLength(1);
      expect(run.stdout).toContain('TLA-ts FAIL failed=2/' + expectedModels + ' ');
      expect(run.stdout).toContain(timedOut + ': Model timed out after 300 seconds');
      expect(run.stdout).toContain(crashed + ': Worker failed with exit 7');
    });
  });

  test('新增未登记或缺失的模型文件都不能通过总入口', () => {
    inTempDir('dsh-tla-inventory-', (work) => {
      copyModels(work);
      copyFileSync(join(work, 'scripts/tla/turn.tla.ts'), join(work, 'scripts/tla/extra.tla.ts'));
      const alias = join(work, 'alias');
      symlinkSync(join(work, 'scripts'), alias, 'junction');
      try {
        const extra = runModels(work, '1', join(alias, 'check-models.ts'));
        expect(extra.status, extra.stdout + extra.stderr).toBe(1);
        expect(extra.stdout.trim()).toBe('TLA-ts FAIL Register scripts/tla/extra.tla.ts in check-models.ts');
      } finally {
        unlinkSync(alias);
      }

      rmSync(join(work, 'scripts/tla/extra.tla.ts'));
      renameSync(join(work, 'scripts/tla/quota.tla.ts'), join(work, 'scripts/tla/quota.saved'));
      const missing = runModels(work, '1');
      expect(missing.status).toBe(1);
      expect(missing.stdout.trim()).toBe('TLA-ts FAIL Missing model: restore scripts/tla/quota.tla.ts');
    });
  });

  const turn = ['src/turnPolicy.ts', 'return active === ending;', 'return active  === ending;', 'turn'];
  const cooldown = [
    'src/cooldownPolicy.ts',
    'candidate > current ? candidate : current',
    'candidate > current ? current : candidate',
    'cooldown',
  ];
  for (const faults of [[turn], [cooldown], [turn, cooldown]]) {
    test('单组或跨组故障注入失效时，拒绝通过并完成其余模型：' + faults.map((fault) => fault[3]).join('、'), () => {
      inTempDir('dsh-tla-mutation-', (work) => {
        copyModels(work);
        for (const [file, from, to] of faults) {
          const policy = join(work, file);
          const source = readFileSync(policy, 'utf8');
          const changed = source.replace(from, to);
          expect(changed).not.toBe(source);
          writeFileSync(policy, changed);
        }
        const run = runModels(work, '2', modelsCli, faults.length > 1 ? 'trace' : 'normal');
        expect(run.status, run.stdout + run.stderr).toBe(1);
        if (faults.length > 1) {
          const lanes = modelLanes(work);
          expect(lanes).toHaveLength(2);
          for (const lane of lanes) expect(faults.filter((fault) => lane.includes('scripts/tla/' + fault[3] + '.tla.ts'))).toHaveLength(1);
        }
        expect(run.stdout.trim().split('\n')).toHaveLength(1);
        expect(run.stdout).toContain('TLA-ts FAIL failed=' + faults.length + '/' + expectedModels + ' ');
        for (const fault of faults) expect(run.stdout).toContain('scripts/tla/' + fault[3] + '.tla.ts: Fault injection did not change');
        expect(run.stdout).not.toContain('PASS');
      });
    });
  }

  test('没有回退来源却允许快速搜索两次时，check-tla 退出并报告反例', { tags: ['good'] }, () => {
    inTempDir('dsh-check-tla-', (work) => {
      const model = 'scripts/tla/attempts.tla.ts';
      mkdirSync(dirname(join(work, model)), { recursive: true });
      copyFileSync(join(root, model), join(work, model));
      mkdirSync(join(work, 'src'));
      const policy = readFileSync(join(root, 'src/attemptPolicy.ts'), 'utf8');
      const broken = policy.replace(/(export function fastSearchLimit[^{]+\{)[^}]+\}/u, '$1 return 2; }');
      expect(broken).not.toBe(policy);
      writeFileSync(join(work, 'src/attemptPolicy.ts'), broken);
      const run = spawnSync(process.execPath, [checkTlaCli], { cwd: work, encoding: 'utf8', timeout: 120_000, windowsHide: true });
      expect(run.status, run.stdout + run.stderr).toBe(1);
      expect(run.stdout).toContain('configuredLimit');
      expect(run.stdout).toContain('startSearch(0)');
    });
  });
});
