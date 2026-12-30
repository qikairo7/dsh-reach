import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('CI 依赖缓存', { platforms: ['node'], tags: ['smoke'] }, () => {
  const root = resolve(import.meta.dirname, '..');
  const action = 'pnpm/setup@' + 'a'.repeat(40);
  const step = (condition?: string) =>
    `      - uses: ${action}\n${condition === undefined ? '' : `        if: ${condition}\n`}        with:\n          cache: true\n`;

  function makeCopy() {
    mkdirSync(join(root, 'tmp'), { recursive: true });
    const copy = mkdtempSync(join(root, 'tmp', 'ci-cache-'));
    for (const entry of ['src', 'config', '.github/workflows', 'scripts/topology.ts', 'package.json']) {
      cpSync(join(root, entry), join(copy, entry), { recursive: true });
    }
    return copy;
  }

  function check(copy: string) {
    return spawnSync(process.execPath, ['scripts/topology.ts', '--check'], {
      cwd: copy,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    });
  }

  function workflows(copy: string, files: Record<string, string>) {
    const directory = join(copy, '.github/workflows');
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    for (const [file, jobs] of Object.entries(files))
      writeFileSync(join(directory, file), `name: fixture\non: push\njobs:\n${jobs}`, 'utf8');
  }

  test('拓扑检查拒绝两个 Windows 工作流同时写入同一份 pnpm 缓存', () => {
    const copy = makeCopy();
    try {
      expect(check(copy).status).toBe(0);
      const directory = join(copy, '.github/workflows');
      cpSync(join(directory, 'check.yml'), join(directory, 'second-check.yml'));
      const conflict = check(copy);
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain(
        'pnpm-cache-conflict windows: .github/workflows/check.yml check, .github/workflows/second-check.yml check',
      );
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('拓扑检查拒绝同平台并行矩阵和重复平台实例', () => {
    const copy = makeCopy();
    try {
      const cases = [
        {
          file: 'matrix.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}`,
        },
        {
          file: 'parallel.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      max-parallel: 2\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}`,
        },
        {
          file: 'fail-fast-enabled.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      fail-fast: true\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}`,
        },
        {
          file: 'fail-fast-disabled.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      fail-fast: false\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}`,
        },
        {
          file: 'duplicate.yml',
          jobs: `  cache:\n    runs-on: \${{ matrix.os }}\n    strategy:\n      matrix:\n        os: [ubuntu-latest, ubuntu-latest]\n    steps:\n${step()}`,
        },
      ];
      workflows(copy, Object.fromEntries(cases.map(({ file, jobs }) => [file, jobs])));
      const result = check(copy);
      expect(result.status, result.stderr).toBe(1);
      const diagnostics = result.stderr.split(/\r?\n/u);
      for (const item of cases) {
        expect(diagnostics, item.file).toContain(`pnpm-cache-conflict ubuntu: .github/workflows/${item.file} cache[2]`);
      }
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('拓扑检查允许单一实例、矩阵内串行、依赖顺序和不同系统', () => {
    const copy = makeCopy();
    try {
      const cases = [
        {
          file: 'single.yml',
          jobs: `  single:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [24]\n    steps:\n${step()}`,
        },
        {
          file: 'serial.yml',
          jobs: `  serial:\n    runs-on: ubuntu-latest\n    strategy:\n      max-parallel: 1\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}`,
        },
        {
          file: 'dependencies.yml',
          jobs: `  first:\n    runs-on: ubuntu-latest\n    steps:\n${step()}
  second:\n    needs: first\n    runs-on: ubuntu-latest\n    steps:\n${step()}`,
        },
        {
          file: 'platforms.yml',
          jobs: `  linux:\n    runs-on: ubuntu-latest\n    steps:\n${step()}
  windows:\n    runs-on: windows-latest\n    steps:\n${step()}`,
        },
        {
          file: 'matrix-platforms.yml',
          jobs: `  cache:\n    runs-on: \${{ matrix.os }}\n    strategy:\n      matrix:\n        os: [ubuntu-latest, windows-latest]\n    steps:\n${step()}`,
        },
      ];
      for (const item of cases) {
        workflows(copy, { [item.file]: item.jobs });
        const result = check(copy);
        expect(result.status, `${item.file}\n${result.stderr}`).toBe(0);
        expect(result.stderr).toBe('');
      }
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('拓扑检查拒绝 max-parallel: 1 与无依赖兄弟作业', () => {
    const copy = makeCopy();
    try {
      workflows(copy, {
        'independent.yml': `  serial:\n    runs-on: ubuntu-latest\n    strategy:\n      max-parallel: 1\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}
  peer:\n    runs-on: ubuntu-latest\n    steps:\n${step()}`,
      });
      const conflict = check(copy);
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain(
        'pnpm-cache-conflict ubuntu: .github/workflows/independent.yml serial, .github/workflows/independent.yml peer',
      );
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('拓扑检查只跳过明确静态禁用的作业和步骤', () => {
    const copy = makeCopy();
    try {
      workflows(copy, {
        'disabled.yml': `  disabled-job:\n    if: false\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}
  disabled-step-boolean:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    steps:\n${step('false')}
  disabled-step-expression:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    steps:\n${step('${{ false }}')}`,
      });
      const disabled = check(copy);
      expect(disabled.status, disabled.stderr).toBe(0);
      workflows(copy, {
        'enabled.yml': `  enabled-job:\n    if: true\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}
  enabled-step:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n    steps:\n${step('${{ true }}')}`,
      });
      const enabled = check(copy);
      expect(enabled.status).toBe(1);
      expect(enabled.stderr).toContain('pnpm-cache-conflict ubuntu: .github/workflows/enabled.yml enabled-job[2]');
      expect(enabled.stderr).toContain('pnpm-cache-conflict ubuntu: .github/workflows/enabled.yml enabled-step[2]');
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('拓扑检查明确拒绝未知矩阵、平台和并发上限', () => {
    const copy = makeCopy();
    try {
      const cases = [
        {
          file: 'include.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n        include:\n          - node: 26\n    steps:\n${step()}`,
          reason: 'matrix',
        },
        {
          file: 'exclude.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node: [22, 24]\n        exclude:\n          - node: 22\n    steps:\n${step()}`,
          reason: 'matrix',
        },
        {
          file: 'runner.yml',
          jobs: `  cache:\n    runs-on: \${{ inputs.runner }}\n    steps:\n${step()}`,
          reason: 'platform',
        },
        {
          file: 'parallel.yml',
          jobs: `  cache:\n    runs-on: ubuntu-latest\n    strategy:\n      max-parallel: \${{ inputs.parallel }}\n      matrix:\n        node: [22, 24]\n    steps:\n${step()}`,
          reason: 'concurrency',
        },
      ];
      workflows(copy, Object.fromEntries(cases.map(({ file, jobs }) => [file, jobs])));
      const result = check(copy);
      expect(result.status, result.stderr).toBe(1);
      const diagnostics = result.stderr.split(/\r?\n/u);
      for (const item of cases) {
        expect(diagnostics, item.file).toContain(`pnpm-cache-unknown-${item.reason} .github/workflows/${item.file} cache`);
      }
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
