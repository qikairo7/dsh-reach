import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const cli = resolve(import.meta.dirname, '../scripts/compatibility-ci.ts');

test.describe('Windows 宿主矩阵', { platforms: ['node'] }, () => {
  test('逆序汇总两个预设，拒绝缺组、重复、过期和不完整的结果', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-matrix-'));
    const incoming = join(root, 'incoming');
    const ptc = join(root, 'ptc');
    const head = 'a'.repeat(40);
    const env = {
      SystemRoot: process.env.SystemRoot,
      HOST_RESULTS: incoming,
      HOST_SLOTS: '2',
      EXPECTED_SHA: head,
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_STEP_SUMMARY: join(root, 'summary.md'),
    };
    const invoke = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        env: { ...env, ...extra },
        cwd: root,
        timeout: 15000,
        windowsHide: true,
      });
    const report = (cwd: string, files: string[]) => {
      const passed = files.length;
      const results = files.map((file) => ({ file: 'tests/' + file + '.e2e.ts', targetId: 'desktop', selected: true, status: 'passed' }));
      const summary = { discovered: 5, selected: passed, executed: passed, passed, failed: 0, interrupted: 0, flaky: 0, skipped: 0 };
      const run = { vcs: { commit: head }, status: 'passed', exitCode: 0, errors: [], results, summary };
      mkdirSync(join(cwd, '.e2e/run'), { recursive: true });
      writeFileSync(join(cwd, '.e2e/run/report.json'), JSON.stringify({ run }));
    };
    try {
      report(root, ['settings', 'web-preset', 'web-tools', 'web-readiness']);
      report(ptc, ['settings', 'web-tools', 'web-readiness']);
      const matrix = ['2', '1'].flatMap((slot) => {
        const plan = invoke(['plan'], { HOST_SLOT: slot });
        expect(plan.status, plan.stderr).toBe(0);
        return plan.stdout
          .split(/\r?\n/u)
          .filter(Boolean)
          .map((version) => ({ version, slot }));
      });
      expect(matrix.length).toBeGreaterThan(0);
      const { version, slot } = matrix[0];
      const group = join(incoming, slot);
      const record = ['record', version, version, ptc];
      expect(invoke(record, { HOST_RESULTS: group }).status).toBe(1);
      report(ptc, ['settings', 'web-preset']);
      expect(invoke(record, { HOST_RESULTS: group }).status).toBe(1);
      report(ptc, ['settings', 'web-preset', 'web-readiness']);
      expect(invoke(['record', version, '0.0.0', ptc], { HOST_RESULTS: group }).status).toBe(1);
      mkdirSync(incoming, { recursive: true });
      expect(invoke(['merge']).status).toBe(1);
      for (const item of matrix) {
        const result = invoke(['record', item.version, item.version, ptc], { HOST_RESULTS: join(incoming, item.slot) });
        expect(result.status, result.stderr).toBe(0);
      }
      expect(invoke(record, { HOST_RESULTS: group }).status).toBe(1);
      for (const extra of [{ EXPECTED_SHA: 'b'.repeat(40) }, { GITHUB_RUN_ID: '124' }, { GITHUB_RUN_ATTEMPT: '3' }]) {
        expect(invoke(['merge'], extra).status).toBe(1);
      }
      const path = join(group, version + '.json');
      const saved = readFileSync(path, 'utf8');
      const invalid = JSON.parse(saved);
      invalid.ptc.skipped = 1;
      writeFileSync(path, JSON.stringify(invalid));
      expect(invoke(['merge']).status).toBe(1);
      writeFileSync(path, saved);
      const result = invoke(['merge']);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.match(/^Expected DSH /gmu)).toHaveLength(matrix.length);
      expect(result.stdout.match(/"passed": 4,/gu)).toHaveLength(matrix.length);
      expect(result.stdout.match(/"passed": 3,/gu)).toHaveLength(matrix.length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('单目标平铺布局直接从结果根目录汇总', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-matrix-flat-'));
    const incoming = join(root, 'incoming');
    const ptc = join(root, 'ptc');
    const head = 'b'.repeat(40);
    const env = {
      SystemRoot: process.env.SystemRoot,
      HOST_RESULTS: incoming,
      EXPECTED_SHA: head,
      GITHUB_RUN_ID: '321',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_STEP_SUMMARY: join(root, 'summary.md'),
    };
    const invoke = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [cli, ...args], {
        encoding: 'utf8',
        env: { ...env, ...extra },
        cwd: root,
        timeout: 15000,
        windowsHide: true,
      });
    const report = (cwd: string, files: string[]) => {
      const passed = files.length;
      const results = files.map((file) => ({ file: 'tests/' + file + '.e2e.ts', targetId: 'desktop', selected: true, status: 'passed' }));
      const summary = { discovered: 5, selected: passed, executed: passed, passed, failed: 0, interrupted: 0, flaky: 0, skipped: 0 };
      const run = { vcs: { commit: head }, status: 'passed', exitCode: 0, errors: [], results, summary };
      mkdirSync(join(cwd, '.e2e/run'), { recursive: true });
      writeFileSync(join(cwd, '.e2e/run/report.json'), JSON.stringify({ run }));
    };
    try {
      report(root, ['settings', 'web-preset', 'web-tools', 'web-readiness']);
      report(ptc, ['settings', 'web-preset', 'web-readiness']);
      const plan = invoke(['plan'], { HOST_SLOT: '1', HOST_SLOTS: '2' });
      expect(plan.status, plan.stderr).toBe(0);
      const versions = plan.stdout.split(/\r?\n/u).filter(Boolean);
      expect(versions).toHaveLength(1);
      const recorded = invoke(['record', versions[0], versions[0], ptc], { HOST_RESULTS: incoming });
      expect(recorded.status, recorded.stderr).toBe(0);
      const result = invoke(['merge']);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Expected DSH ' + versions[0]);
      expect(result.stdout).toContain('"passed": 4,');
      expect(result.stdout).toContain('"passed": 3,');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
