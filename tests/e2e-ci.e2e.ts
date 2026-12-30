import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const cli = resolve(import.meta.dirname, '../scripts/e2e-ci.ts');

test.describe('Windows 分片验收', { platforms: ['node'] }, () => {
  test('同名场景按文件核对，拒绝遗漏、错轮和越界请求后能恢复汇总', () => {
    const root = mkdtempSync(resolve('.e2e/ci-example-'));
    const output = join(root, '.e2e');
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 15000 }).trim();
    const command = (mode: 'run' | 'merge', part = '') =>
      spawnSync(process.execPath, [cli, mode], {
        cwd: root,
        encoding: 'utf8',
        timeout: 45000,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          HOME: process.env.HOME,
          CI: 'true',
          GITHUB_RUN_ID: '123',
          GITHUB_RUN_ATTEMPT: '1',
          TARGET_SHA: revision,
          PART_COUNT: '2',
          PART: part,
          PLAN: 'logic',
        },
      });
    function rejected(expected: string) {
      const result = command('merge');
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(expected);
      expect(existsSync(join(output, 'run/report.json'))).toBe(false);
    }
    try {
      mkdirSync(join(root, 'tests'));
      writeFileSync(
        join(root, 'e2e.config.ts'),
        "export default { tests: 'tests/**/*.e2e.ts', targets: [{ name: 'logic', platform: 'node' }], output: '.e2e/run' };",
      );
      for (const file of ['first', 'second']) {
        writeFileSync(
          join(root, 'tests', file + '.e2e.ts'),
          [
            "import { execFileSync } from 'node:child_process';",
            "import { test, expect } from 'e2e';",
            "test('核对当前提交', { platforms: ['node'] }, () => {",
            "  expect(execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()).toBe(process.env.TARGET_SHA);",
            '});',
          ].join('\n'),
        );
      }
      for (const part of ['2', '1']) {
        const result = command('run', part);
        expect(result.status, result.stderr).toBe(0);
        renameSync(output, join(root, 'part-123-1-' + part));
      }
      const incoming = join(output, 'incoming');
      mkdirSync(incoming, { recursive: true });
      const first = join(incoming, 'part-123-1-1');
      const second = join(incoming, 'part-123-1-2');
      renameSync(join(root, 'part-123-1-1'), first);
      rejected('Missing or extra E2E partition');
      renameSync(join(root, 'part-123-1-2'), second);
      const manifest = join(second, 'part.json');
      const saved = readFileSync(manifest, 'utf8');
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(saved), digest: 'stale' }));
      rejected('Stale E2E partition');
      writeFileSync(manifest, saved);
      const coverage = join(second, 'coverage-part.json');
      const original = readFileSync(coverage, 'utf8');
      writeFileSync(coverage, readFileSync(join(first, 'coverage-part.json')));
      rejected('Mismatched coverage snapshot');
      for (const change of [{ head: '0'.repeat(40) }, { digest: '0'.repeat(64) }, { number: undefined }]) {
        writeFileSync(coverage, JSON.stringify({ ...JSON.parse(original), ...change }));
        rejected('Mismatched coverage snapshot');
      }
      writeFileSync(coverage, original);
      const report = join(second, 'run/report.json');
      const valid = readFileSync(report, 'utf8');
      writeFileSync(report, readFileSync(join(first, 'run/report.json')));
      rejected('E2E report differs from the planned tests');
      writeFileSync(report, valid);
      const log = join(second, 'network-logic.jsonl');
      writeFileSync(log, JSON.stringify({ kind: 'external' }));
      rejected('Forbidden external request');
      writeFileSync(log, '');
      const later = JSON.parse(valid);
      later.run.usage.estimatedCostUsd = -1;
      writeFileSync(report, JSON.stringify(later));
      rejected('Invalid E2E usage');
      later.run.usage.estimatedCostUsd = 0.03;
      later.run.usage.modelCachedTokens = 23;
      later.run.summary.discovered++;
      writeFileSync(report, JSON.stringify(later));
      rejected('Inconsistent E2E discovery counts');
      later.run.usage.discoveredResults++;
      const unselected = {
        ...later.run.results[0],
        id: 'other-logic',
        testId: 'other',
        file: 'tests/other.e2e.ts',
        titlePath: ['其他场景'],
        selected: false,
        status: 'passed',
        attempts: [],
      };
      later.run.results.push(unselected);
      writeFileSync(report, JSON.stringify(later));
      rejected('Unexpected unselected E2E result');
      unselected.status = 'skipped';
      writeFileSync(report, JSON.stringify(later));
      const result = command('merge');
      expect(result.status, result.stderr).toBe(0);
      const { run } = JSON.parse(readFileSync(join(output, 'run/report.json'), 'utf8'));
      expect(run.summary).toMatchObject({ discovered: 3, selected: 2, executed: 2, passed: 2, failed: 0, skipped: 0 });
      expect(run.usage).toMatchObject({ discoveredResults: 3, modelCachedTokens: 23, estimatedCostUsd: 0.03 });
      expect(run.results.map((row: { file: string }) => row.file).sort()).toEqual([
        'tests/first.e2e.ts',
        'tests/other.e2e.ts',
        'tests/second.e2e.ts',
      ]);
      for (const file of ['run/junit.xml', 'run/report.html', 'coverage/summary.json']) expect(existsSync(join(output, file))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
