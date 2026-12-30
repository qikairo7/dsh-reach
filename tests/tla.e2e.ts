import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const greenZoneCli = join(root, 'scripts/green-zone.ts');
const checkTlaCli = join(root, 'scripts/check-tla.ts');
const modelsCli = join(root, 'scripts/check-models.ts');

function copyModels(work: string) {
  cpSync(join(root, 'scripts/tla'), join(work, 'scripts/tla'), { recursive: true });
  for (const policy of [
    'src/attemptPolicy.ts',
    'src/keyRotation.ts',
    'src/quotaPolicy.ts',
    'src/turnPolicy.ts',
    'src/cooldownPolicy.ts',
    'scripts/release-recovery.ts',
    'scripts/pr-review/merge-policy.ts',
    'scripts/delivery-policy.ts',
    'scripts/e2e-ci-policy.ts',
  ]) {
    mkdirSync(dirname(join(work, policy)), { recursive: true });
    copyFileSync(join(root, policy), join(work, policy));
  }
}

function runModels(cwd: string, concurrency = '2', cli = modelsCli) {
  return spawnSync(process.execPath, [cli], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: { ...process.env, DSH_VERIFICATION_CONCURRENCY: concurrency },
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
    test('并发上限为 ' + concurrency + ' 时，总入口完成 10 个模型和 53 个反例且只输出一行摘要', () => {
      inTempDir('dsh-tla-all-', (work) => {
        copyModels(work);
        const run = runModels(work, concurrency);

        expect(run.status, run.stdout + run.stderr).toBe(0);
        expect(run.stderr).toBe('');
        expect(run.stdout.trim()).toMatch(/^TLA-ts PASS models=10 counterexamples=53 elapsedMs=\d+$/u);
        expect(run.stdout.trim().split('\n')).toHaveLength(1);
      });
    });
  }

  test('首组超时且另一组异常退出时，仅两项失败，其余八项完成真实策略验证', () => {
    inTempDir('dsh-tla-recovery-', (work) => {
      copyModels(work);
      const preload = join(work, 'recovery.mjs');
      writeFileSync(
        preload,
        `import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { isMainThread, workerData } from 'node:worker_threads';
if (isMainThread) {
  os.availableParallelism = () => 4;
  process.availableMemory = () => 4 * 1024 ** 3;
  syncBuiltinESMExports();
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (callback, duration, ...args) => {
    if (duration !== 300_000) return schedule(callback, duration, ...args);
    globalThis.setTimeout = schedule;
    return schedule(callback, 0, ...args);
  };
} else if (workerData[0] === 'scripts/tla/turn.tla.ts') {
  process.exit(7);
}`,
      );
      const run = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, modelsCli], {
        cwd: work,
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true,
        env: { ...process.env, DSH_VERIFICATION_CONCURRENCY: '2' },
      });
      expect(run.status, run.stdout + run.stderr).toBe(1);
      expect(run.stderr).toBe('');
      expect(run.stdout.trim().split('\n')).toHaveLength(1);
      expect(run.stdout).toContain('TLA-ts FAIL failed=2/10 ');
      expect(run.stdout).toContain('scripts/tla/attempts.tla.ts: Model timed out after 300 seconds');
      expect(run.stdout).toContain('scripts/tla/turn.tla.ts: Worker failed with exit 7');
    });
  });

  test('新增未登记或缺失的模型文件都不能通过总入口', () => {
    inTempDir('dsh-tla-inventory-', (work) => {
      copyModels(work);
      copyFileSync(join(work, 'scripts/tla/turn.tla.ts'), join(work, 'scripts/tla/extra.tla.ts'));
      const alias = join(work, 'alias');
      symlinkSync(join(root, 'scripts'), alias, 'junction');
      const extra = runModels(work, '1', join(alias, 'check-models.ts'));
      expect(extra.status).toBe(1);
      expect(extra.stdout.trim()).toBe('TLA-ts FAIL Register scripts/tla/extra.tla.ts in check-models.ts');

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
        const run = runModels(work);
        expect(run.status, run.stderr).toBe(1);
        expect(run.stdout.trim().split('\n')).toHaveLength(1);
        expect(run.stdout).toContain('TLA-ts FAIL failed=' + faults.length + '/10 ');
        for (const fault of faults) expect(run.stdout).toContain('scripts/tla/' + fault[3] + '.tla.ts: Fault injection did not change');
        expect(run.stdout).not.toContain('PASS');
      });
    });
  }

  test('没有回退来源却允许快速搜索两次时，check-tla 退出并报告反例', () => {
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
      expect(run.status, run.stderr).toBe(1);
      expect(run.stdout).toContain('configuredLimit');
      expect(run.stdout).toContain('startSearch(0)');
    });
  });
});
