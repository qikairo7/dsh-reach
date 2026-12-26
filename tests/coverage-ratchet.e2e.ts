import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const scriptPath = resolve(import.meta.dirname, '../scripts/check-coverage.ts');

const BASELINE = {
  global: { lines: 46, branches: 23, functions: 54 },
  critical: {
    'src/cloudPolicy.ts': { lines: 83, branches: 67 },
    'src/settings.ts': { lines: 92, branches: 46 },
  },
};

function runCompare(work: string, current: unknown, base: unknown = BASELINE, passCurrent = true) {
  const baseFile = join(work, 'base.ts');
  writeFileSync(baseFile, `export const COVERAGE_THRESHOLDS = ${JSON.stringify(base)} as const;\n`, 'utf8');
  const currentFile = join(work, 'config', 'coverage.ts');
  mkdirSync(join(work, 'config'), { recursive: true });
  writeFileSync(currentFile, `export const COVERAGE_THRESHOLDS = ${JSON.stringify(current)} as const;\n`, 'utf8');
  const args = passCurrent ? ['--compare-thresholds', baseFile, currentFile] : ['--compare-thresholds', baseFile];
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: work,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
  return { status: result.status, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

function inWorkspace(run: (work: string) => void): void {
  const work = mkdtempSync(join(tmpdir(), 'dsh-coverage-ratchet-'));
  try {
    run(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test.describe('覆盖率棘轮对比门禁', { platforms: ['node'], tags: ['coverage', 'smoke'] }, () => {
  test('允许保持或提升既有门槛、增加关键模块与额外指标', () => {
    inWorkspace((work) => {
      expect(runCompare(work, structuredClone(BASELINE)).status).toBe(0);
      const raised = structuredClone(BASELINE);
      raised.global.lines = 48;
      raised.critical['src/cloudPolicy.ts'].branches = 70;
      Object.assign(raised.critical, { 'src/searchResults.ts': { lines: 68, branches: 44 } });
      expect(runCompare(work, raised).status).toBe(0);
      expect(runCompare(work, raised, BASELINE, false).status).toBe(0);
    });
  });

  test('拒绝降低全局或关键模块门槛、删除既有模块或指标', () => {
    inWorkspace((work) => {
      const mutations: Array<() => unknown> = [
        () => ({ ...structuredClone(BASELINE), global: { ...BASELINE.global, lines: 45 } }),
        () => ({ ...structuredClone(BASELINE), global: { ...BASELINE.global, branches: 22 } }),
        () => ({ ...structuredClone(BASELINE), global: { ...BASELINE.global, functions: 53 } }),
        () => {
          const value = structuredClone(BASELINE);
          value.critical['src/settings.ts'].lines = 91;
          return value;
        },
        () => {
          const value = structuredClone(BASELINE) as { critical: Record<string, unknown> };
          delete value.critical['src/settings.ts'];
          return value;
        },
        () => {
          const value = structuredClone(BASELINE) as { global: Record<string, unknown> };
          delete value.global.branches;
          return value;
        },
        () => ({ global: structuredClone(BASELINE.global), critical: {} }),
        () => ({ critical: structuredClone(BASELINE.critical) }),
      ];
      for (const mutate of mutations) {
        const result = runCompare(work, mutate());
        expect(result.status).toBe(1);
        expect(result.output).toContain('Coverage ratchet failed');
      }
      const loweredCurrent = runCompare(work, { ...structuredClone(BASELINE), global: { ...BASELINE.global, lines: 1 } }, BASELINE, false);
      expect(loweredCurrent.status).toBe(1);
    });
  });

  test('拒绝缺失、非有限数值或非数值门槛', () => {
    inWorkspace((work) => {
      for (const entry of [{ lines: -1, branches: 5 }, { lines: 101, branches: 5 }, { lines: 80 }]) {
        const result = runCompare(work, { ...BASELINE, critical: { ...BASELINE.critical, 'src/new.ts': entry } });
        expect(result.status).toBe(1);
        expect(result.output).toContain('src/new.ts');
      }
      for (const bad of [undefined, null, '50', -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const current = { ...structuredClone(BASELINE), global: { ...BASELINE.global, lines: bad } };
        expect(runCompare(work, current).status).toBe(1);
      }
      const baseFile = join(work, 'raw-base.ts');
      const currentFile = join(work, 'raw-current.ts');
      writeFileSync(baseFile, `export const COVERAGE_THRESHOLDS = ${JSON.stringify(BASELINE)};\n`, 'utf8');
      for (const expr of ['NaN', 'Infinity', '-Infinity']) {
        writeFileSync(
          currentFile,
          `export const COVERAGE_THRESHOLDS = { ...${JSON.stringify(BASELINE)}, global: { lines: ${expr}, branches: 23, functions: 54 } };\n`,
          'utf8',
        );
        expect(spawnSync(process.execPath, [scriptPath, '--compare-thresholds', baseFile, currentFile], { cwd: work }).status).toBe(1);
      }
    });
  });

  test('基线或当前配置读取失败与参数缺失时不放行', () => {
    inWorkspace((work) => {
      const currentFile = join(work, 'config', 'coverage.ts');
      mkdirSync(join(work, 'config'), { recursive: true });
      writeFileSync(currentFile, `export const COVERAGE_THRESHOLDS = ${JSON.stringify(BASELINE)};\n`, 'utf8');
      const missingBase = spawnSync(process.execPath, [scriptPath, '--compare-thresholds', join(work, 'missing.ts'), currentFile], {
        cwd: work,
        encoding: 'utf8',
      });
      expect(missingBase.status).toBe(1);
      const brokenBase = join(work, 'broken.ts');
      writeFileSync(brokenBase, 'export const = ;\n', 'utf8');
      expect(spawnSync(process.execPath, [scriptPath, '--compare-thresholds', brokenBase, currentFile], { cwd: work }).status).toBe(1);
      expect(spawnSync(process.execPath, [scriptPath, '--compare-thresholds'], { cwd: work }).status).toBe(1);
    });
  });
});
