import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import {
  assertMetadata,
  cleanEnvironment,
  coverageFiles,
  expectFailure,
  formalEvidence,
  makeFixture,
  readReport,
  readVerification,
  runWrapper,
  runNode,
  selectedRows,
  stopFixtureChild,
  wrapper,
  wrapperArgs,
  writeProbeTest,
  type CliResult,
} from './support/e2e-fixture.ts';

const environmentProbe =
  'const values = {\n' +
  '  nodeCoverage: process.env.NODE_V8_COVERAGE ?? null,\n' +
  '  serverCoverage: process.env.DSH_E2E_COV_DIR ?? null,\n' +
  '  clientCoverage: process.env.DSH_E2E_CLIENT_COV_DIR ?? null,\n' +
  '  coverageCollection: process.env.DSH_E2E_COVERAGE ?? null,\n' +
  "  nodeOptions: process.env.NODE_OPTIONS ?? '',\n" +
  "  hostOptions: process.env.DSH_E2E_HOST_NODE_OPTIONS ?? '',\n" +
  '};\n' +
  "const { appendFile } = await import('node:fs/promises');\n" +
  "await appendFile('.e2e/environment.jsonl', JSON.stringify(values) + '\\n');\n";

function successful(result: CliResult): void {
  expect(result.code, result.stderr).toBe(0);
  expect(result.error).toBeUndefined();
}

function writeDriftProbe(root: string): void {
  writeProbeTest(
    root,
    'drift',
    "const { appendFile } = await import('node:fs/promises');\n" +
      "await appendFile('during-run.txt', 'changed\\n');\n" +
      'expect(true).toBe(true);',
  );
}

async function waitForFile(path: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for fixture signal: ' + path);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
}

function waitForExit(
  child: ReturnType<typeof spawn>,
  timeoutMs = 30_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveExit, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      stopFixtureChild(child);
    }, timeoutMs);
    timer.unref();
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('Timed out waiting for lock holder: ' + stderr));
      else resolveExit({ code, stdout, stderr });
    });
  });
}

test.describe('快速模式与运行证据 CLI', { platforms: ['node'], tags: ['smoke', 'e2e-cli'] }, () => {
  test('fast 完全关闭覆盖率采集和 gate，普通 no-gate 仍采集，custom output 元数据有效', () => {
    test.setTimeout(180_000);
    const fixture = makeFixture();
    try {
      writeProbeTest(fixture.root, 'coverage-environment', environmentProbe);
      const fastOutput = join(fixture.reportRoot, 'fast-output');
      const fast = runWrapper(fixture.root, fastOutput, ['--fast']);
      successful(fast);
      expect(existsSync(join(fixture.root, '.e2e/coverage'))).toBe(false);
      expect(existsSync(join(fixture.root, '.e2e/coverage-client'))).toBe(false);
      expect(coverageFiles(fixture.root)).toEqual([]);
      expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
      const fastMetadata = assertMetadata(fixture.root, fastOutput, false);
      expect(fast.stderr + fast.stdout).not.toContain('Coverage samples:');
      const environments = readFileSync(join(fixture.root, '.e2e/environment.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(environments).toHaveLength(1);
      expect(environments[0]).toEqual({
        nodeCoverage: null,
        serverCoverage: null,
        clientCoverage: null,
        coverageCollection: '0',
        nodeOptions: '',
        hostOptions: expect.stringContaining('network-fixture.ts'),
      });
      expect(environments[0].hostOptions).not.toContain('coverage-probe.ts');
      expect(environments[0].hostOptions).not.toContain('client-coverage-hook.ts');
      expect(environments[0].nodeOptions).not.toContain('coverage');

      rmSync(join(fixture.root, '.e2e/environment.jsonl'), { force: true });
      const coverageOutput = join(fixture.reportRoot, 'coverage-output');
      const coverage = runWrapper(fixture.root, coverageOutput, ['--no-coverage-gate']);
      successful(coverage);
      expect(coverage.stderr + coverage.stdout).toContain('Coverage samples:');
      expect(coverage.stderr + coverage.stdout).not.toContain('Coverage gate failed:');
      expect(existsSync(join(fixture.root, '.e2e/coverage/summary.json'))).toBe(true);
      expect(existsSync(join(fixture.root, '.e2e/coverage-client'))).toBe(false);
      expect(coverageFiles(fixture.root).length).toBeGreaterThan(0);
      expect(assertMetadata(fixture.root, coverageOutput, true).id).not.toBe(fastMetadata.id);
      const collected = readFileSync(join(fixture.root, '.e2e/environment.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(collected).toHaveLength(1);
      expect(collected[0].nodeCoverage).toBe(join(fixture.root, '.e2e/coverage'));
      expect(collected[0].serverCoverage).toBe(join(fixture.root, '.e2e/coverage'));
      expect(collected[0].clientCoverage).toBe(join(fixture.root, '.e2e/coverage-client'));
      expect(collected[0].coverageCollection).toBe('1');
      expect(collected[0].hostOptions).toContain('coverage-probe.ts');
      expect(collected[0].nodeOptions).not.toContain('client-coverage-hook.ts');
    } finally {
      fixture.dispose();
    }
  });

  test('fast 宿主预加载保留 network fixture，外部请求被拒绝并令真实 CLI 失败', () => {
    const fixture = makeFixture();
    try {
      writeProbeTest(
        fixture.root,
        'external-fetch',
        "const { spawnSync } = await import('node:child_process');\n" +
          'const probe = spawnSync(process.execPath, ["-e", ' +
          JSON.stringify(
            "fetch('https://example.invalid/outside-fixture').then(() => { process.exitCode = 2; }).catch(error => { console.log(error.message); process.exitCode = error.message.includes('blocked external request') ? 0 : 1; });",
          ) +
          '], { encoding: "utf8", timeout: 10000, windowsHide: true, env: { ...process.env, NODE_OPTIONS: process.env.DSH_E2E_HOST_NODE_OPTIONS } });\n' +
          'expect(probe.status, probe.stderr).toBe(0);\n' +
          'expect(probe.stdout).toContain("blocked external request");',
      );
      const output = join(fixture.reportRoot, 'external-output');
      const result = runWrapper(fixture.root, output, ['--fast']);
      expectFailure(result, 'Network fixture recorded');
      const metadata = readVerification(output);
      expect(metadata).toMatchObject({ schema: 'dsh-e2e-run-v1', coverage: false, unchanged: true, exitCode: 1 });
      expect(metadata.inputAfter).toBe(metadata.inputDigest);
      expect(selectedRows(readReport(output)).map((row) => row.status)).toEqual(['passed']);
      const log = readFileSync(join(fixture.root, '.e2e/network-logic.jsonl'), 'utf8');
      expect(log).toContain('"kind":"external"');
      expect(log).toContain('example.invalid/outside-fixture');
      expect(existsSync(join(fixture.root, '.e2e/coverage'))).toBe(false);
      expect(existsSync(join(fixture.root, '.e2e/coverage-client'))).toBe(false);
    } finally {
      fixture.dispose();
    }
  });

  test('第二次并行运行被 runner lock 拒绝，保留第一个锁，首个运行 finally 释放', async () => {
    const fixture = makeFixture();
    let releaseFirst = () => {};
    let child: ReturnType<typeof spawn> | undefined;
    let completion: ReturnType<typeof waitForExit> | undefined;
    try {
      const control = join(fixture.root, '.e2e/lock-control');
      const startPath = join(control, 'started');
      const releasePath = join(control, 'release');
      mkdirSync(control, { recursive: true });
      releaseFirst = () => writeFileSync(releasePath, 'release');
      writeProbeTest(
        fixture.root,
        'lock-holder',
        "const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');\n" +
          "const { dirname } = await import('node:path');\n" +
          'const start = process.env.DSH_FIXTURE_LOCK_START;\n' +
          'const release = process.env.DSH_FIXTURE_LOCK_RELEASE;\n' +
          "if (!start || !release) throw new Error('Missing fixture lock paths');\n" +
          'mkdirSync(dirname(start), { recursive: true });\n' +
          "writeFileSync(start, 'ready');\n" +
          'for (let attempt = 0; attempt < 800; attempt += 1) {\n' +
          '  if (existsSync(release)) return;\n' +
          '  await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));\n' +
          '}\n' +
          "throw new Error('Fixture lock release timed out');",
      );
      const firstOutput = join(fixture.reportRoot, 'lock-first');
      const secondOutput = join(fixture.reportRoot, 'lock-second');
      const lockPath = join(fixture.root, '.e2e/runner.lock');
      const lockEnv = cleanEnvironment({
        DSH_FIXTURE_LOCK_START: startPath,
        DSH_FIXTURE_LOCK_RELEASE: releasePath,
      });
      child = spawn(process.execPath, [wrapper, ...wrapperArgs(['--fast'], firstOutput)], {
        cwd: fixture.root,
        env: lockEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      completion = waitForExit(child);
      void completion.catch(() => {});
      await waitForFile(startPath);
      expect(existsSync(lockPath)).toBe(true);
      const owner = readFileSync(lockPath, 'utf8');
      expect(JSON.parse(owner)).toMatchObject({ pid: child.pid });
      const second = runWrapper(fixture.root, secondOutput, ['--fast']);
      expectFailure(second, 'Another E2E run owns this worktree');
      expect(readFileSync(lockPath, 'utf8')).toBe(owner);
      expect(existsSync(join(secondOutput, 'verification.json'))).toBe(false);
      releaseFirst();
      const completed = await completion;
      expect(completed.code, completed.stderr).toBe(0);
      expect(completed.stderr + completed.stdout).not.toContain('Another E2E run');
      expect(existsSync(lockPath)).toBe(false);
      expect(assertMetadata(fixture.root, firstOutput, false).exitCode).toBe(0);
      expect(existsSync(join(fixture.root, '.e2e/coverage'))).toBe(false);
      expect(existsSync(join(fixture.root, '.e2e/coverage-client'))).toBe(false);
    } finally {
      try {
        releaseFirst();
        if (completion !== undefined) await completion;
      } finally {
        if (child !== undefined && child.exitCode === null) stopFixtureChild(child);
        fixture.dispose();
      }
    }
  });

  test('运行期间输入变化令 unchanged=false 且退出码为 1', () => {
    const fixture = makeFixture();
    try {
      writeDriftProbe(fixture.root);
      const output = join(fixture.reportRoot, 'drift-output');
      const result = runWrapper(fixture.root, output, ['--fast']);
      expect(result.code, result.stderr).toBe(1);
      expect(result.error).toBeUndefined();
      expect(result.stderr).toContain('E2E inputs changed during execution');
      const metadata = readVerification(output);
      expect(metadata).toMatchObject({ schema: 'dsh-e2e-run-v1', coverage: false, unchanged: false, exitCode: 1 });
      expect(metadata.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(metadata.inputAfter).toMatch(/^[a-f0-9]{64}$/u);
      expect(metadata.inputAfter).not.toBe(metadata.inputDigest);
      expect(readFileSync(join(fixture.root, 'during-run.txt'), 'utf8')).toBe('changed\n');
      expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
    } finally {
      fixture.dispose();
    }
  });

  test('危险或未归属的 output 在执行前被拒绝，原有输入保持不变', () => {
    const fixture = makeFixture();
    try {
      writeProbeTest(fixture.root, 'output-safety', 'expect(true).toBe(true);');
      const manifest = readFileSync(join(fixture.root, 'package.json'), 'utf8');
      if (process.platform === 'win32') {
        for (const relative of ['.e2e/COVERAGE', '.e2e/Logs', '.e2e/PACK-CACHE', '.e2e/Network.JSONL', '.e2e/Dsh-Session.JSON']) {
          const output = join(fixture.root, relative);
          expectFailure(runWrapper(fixture.root, output, ['--fast']), 'Unsafe E2E output path');
          expect(existsSync(output)).toBe(false);
          expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
        }
      }
      for (const output of ['.', 'tests', '.e2e/coverage', '../outside'].map((path) => join(fixture.root, path))) {
        expectFailure(runWrapper(fixture.root, output, ['--fast']), 'Unsafe E2E output path');
        expect(readFileSync(join(fixture.root, 'package.json'), 'utf8')).toBe(manifest);
        expect(existsSync(join(fixture.root, 'tests/output-safety.e2e.ts'))).toBe(true);
        expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
      }
      for (const relative of ['.e2e/logs', '.e2e/pack-cache']) {
        const output = join(fixture.root, relative);
        mkdirSync(output, { recursive: true });
        writeFileSync(join(output, 'keep.txt'), 'existing data');
        expectFailure(runWrapper(fixture.root, output, ['--fast']), 'Unsafe E2E output path');
        expect(readFileSync(join(output, 'keep.txt'), 'utf8')).toBe('existing data');
        expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
      }
      for (const relative of [
        '.e2e/runner.lock',
        '.e2e/pack-cache.lock',
        '.e2e/network.jsonl',
        '.e2e/dsh-session.json',
        '.e2e/environment.jsonl',
      ]) {
        const output = join(fixture.root, relative);
        expectFailure(runWrapper(fixture.root, output, ['--fast']), 'Unsafe E2E output path');
        expect(existsSync(output)).toBe(false);
        expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
      }
      const unknown = join(fixture.root, '.e2e/custom');
      mkdirSync(unknown, { recursive: true });
      writeFileSync(join(unknown, 'keep.txt'), 'existing data');
      expectFailure(runWrapper(fixture.root, unknown, ['--fast']), 'not owned by this wrapper');
      expect(readFileSync(join(unknown, 'keep.txt'), 'utf8')).toBe('existing data');
      const owned = join(fixture.reportRoot, 'owned-unknown');
      mkdirSync(owned);
      writeFileSync(join(owned, 'verification.json'), JSON.stringify({ schema: 'dsh-e2e-run-v1' }));
      writeFileSync(join(owned, 'keep.txt'), 'existing data');
      expectFailure(runWrapper(fixture.root, owned, ['--fast']), 'not owned by this wrapper');
      expect(readFileSync(join(owned, 'keep.txt'), 'utf8')).toBe('existing data');
      const output = join(fixture.reportRoot, 'unowned');
      mkdirSync(output);
      writeFileSync(join(output, 'keep.txt'), 'existing data');
      expectFailure(runWrapper(fixture.root, output, ['--fast']), 'not owned by this wrapper');
      expect(readFileSync(join(output, 'keep.txt'), 'utf8')).toBe('existing data');
    } finally {
      fixture.dispose();
    }
  });

  test('工作区内旧 native 报告目录可作为迁移所有权证据', () => {
    const fixture = makeFixture();
    try {
      writeProbeTest(fixture.root, 'legacy-report', 'expect(true).toBe(true);');
      const output = join(fixture.root, '.e2e/run');
      mkdirSync(join(output, 'results'), { recursive: true });
      mkdirSync(join(output, 'evidence'), { recursive: true });
      writeFileSync(join(output, 'junit.xml'), '<testsuites/>');
      writeFileSync(join(output, 'report.html'), '<html/>');
      writeFileSync(join(output, 'timings.json'), '{}');
      writeFileSync(join(output, 'report.json'), JSON.stringify({ schemaVersion: 'report-1', run: { id: 'legacy', results: [] } }));
      const result = runWrapper(fixture.root, output, ['--fast']);
      successful(result);
      expect(readReport(output).run.id).not.toBe('legacy');
      expect(readVerification(output).reportId).toBe(readReport(output).run.id);
      const external = join(fixture.root, '..', 'legacy-external');
      mkdirSync(join(external, 'results'), { recursive: true });
      writeFileSync(join(external, 'report.json'), JSON.stringify({ schemaVersion: 'report-1', run: { id: 'external', results: [] } }));
      expectFailure(runWrapper(fixture.root, external, ['--fast']), 'workspace .e2e');
      expect(readFileSync(join(external, 'report.json'), 'utf8')).toContain('external');
      const unknown = join(fixture.root, '.e2e/legacy-unknown');
      mkdirSync(unknown, { recursive: true });
      writeFileSync(join(unknown, 'report.json'), JSON.stringify({ schemaVersion: 'report-1', run: { id: 'unknown', results: [] } }));
      writeFileSync(join(unknown, 'keep.txt'), 'existing data');
      expectFailure(runWrapper(fixture.root, unknown, ['--fast']), 'not owned by this wrapper');
      expect(readFileSync(join(unknown, 'keep.txt'), 'utf8')).toBe('existing data');
    } finally {
      fixture.dispose();
    }
  });

  test('空分片运行保留旧报告供参考，但不能把旧结果重新绑定为本次证据', () => {
    test.setTimeout(60_000);
    const fixture = makeFixture();
    try {
      writeProbeTest(fixture.root, 'previous-report', 'expect(true).toBe(true);');
      const output = join(fixture.root, '.e2e/run');
      successful(runWrapper(fixture.root, output, ['--fast']));
      const previous = readReport(output);
      expect(readVerification(output).reportId).toBe(previous.run.id);
      const empty = runNode(
        wrapper,
        ['--fast', '--workers', '2', '--pass-with-no-tests', '--grep', '^never-matches$', '--output', output],
        fixture.root,
      );
      successful(empty);
      expect(empty.stdout).toContain('0 runnable tests');
      expect(readReport(output).run.id).toBe(previous.run.id);
      expect(readVerification(output).reportId).toBeUndefined();
      expectFailure(formalEvidence(fixture.root, 'logic', fixture.revision), 'belongs to another report');
      expect(existsSync(join(fixture.root, '.e2e/runner.lock'))).toBe(false);
    } finally {
      fixture.dispose();
    }
  });

  test('运行开始即失效旧成功证据，hard-kill 后旧结果仍不能通过正式证据', async () => {
    test.setTimeout(60_000);
    const fixture = makeFixture();
    let child: ReturnType<typeof spawn> | undefined;
    let completion: ReturnType<typeof waitForExit> | undefined;
    let releaseProbe = () => {};
    try {
      const startPath = join(fixture.root, '.e2e/run-start');
      const releasePath = join(fixture.root, '.e2e/run-release');
      releaseProbe = () => writeFileSync(releasePath, 'release');
      writeProbeTest(
        fixture.root,
        'running-state',
        "const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');\n" +
          "const { dirname } = await import('node:path');\n" +
          'const start = process.env.DSH_FIXTURE_START;\n' +
          'const release = process.env.DSH_FIXTURE_RELEASE;\n' +
          'if (!start || !release) return;\n' +
          'mkdirSync(dirname(start), { recursive: true });\n' +
          "writeFileSync(start, 'ready');\n" +
          'for (let attempt = 0; attempt < 800; attempt += 1) {\n' +
          '  if (existsSync(release)) return;\n' +
          '  await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));\n' +
          '}\n' +
          "throw new Error('Fixture release timed out');",
      );
      const output = join(fixture.root, '.e2e/run');
      successful(runWrapper(fixture.root, output, ['--fast']));
      const previous = readReport(output);
      expect(readVerification(output).reportId).toBe(previous.run.id);
      const env = cleanEnvironment({
        DSH_FIXTURE_START: startPath,
        DSH_FIXTURE_RELEASE: releasePath,
      });
      child = spawn(process.execPath, [wrapper, ...wrapperArgs(['--fast'], output)], {
        cwd: fixture.root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      completion = waitForExit(child);
      void completion.catch(() => {});
      await waitForFile(startPath);
      const running = readVerification(output);
      expect(running).toMatchObject({ schema: 'dsh-e2e-run-v1', unchanged: false });
      expect((running as { state?: unknown }).state).toBe('running');
      expect(running.exitCode).not.toBe(0);
      expect(running.reportId).toBeUndefined();
      expectFailure(
        formalEvidence(fixture.root, 'logic', fixture.revision),
        'E2E evidence is fast, interrupted, or stale for this worktree',
      );
      stopFixtureChild(child);
      await completion.catch(() => undefined);
      const killed = readVerification(output);
      expect(killed).toMatchObject({ schema: 'dsh-e2e-run-v1', unchanged: false });
      expect((killed as { state?: unknown }).state).toBe('running');
      expect(killed.reportId).toBeUndefined();
      expectFailure(
        formalEvidence(fixture.root, 'logic', fixture.revision),
        'E2E evidence is fast, interrupted, or stale for this worktree',
      );
    } finally {
      try {
        releaseProbe();
        if (completion !== undefined) await completion.catch(() => undefined);
      } finally {
        if (child !== undefined && child.exitCode === null) stopFixtureChild(child);
        fixture.dispose();
      }
    }
  });

  test('正式证据拒绝 fast 报告、覆盖率摘要漂移和报告身份替换', () => {
    test.setTimeout(180_000);
    const fixture = makeFixture();
    try {
      writeProbeTest(fixture.root, 'formal-fast', 'expect(true).toBe(true);');
      const output = join(fixture.root, '.e2e/run');
      successful(runWrapper(fixture.root, output, ['--fast']));
      const metadata = assertMetadata(fixture.root, output, false);
      const fastEvidence = formalEvidence(fixture.root, 'full', fixture.revision);
      expectFailure(fastEvidence, 'E2E evidence is fast, interrupted, or stale for this worktree');
      expect(fastEvidence.stdout).toBe('');
      rmSync(join(fixture.root, 'tests/formal-fast.e2e.ts'), { force: true });
      writeProbeTest(fixture.root, 'formal-covered', 'expect(true).toBe(true);');
      successful(runWrapper(fixture.root, output, ['--no-coverage-gate']));
      const covered = assertMetadata(fixture.root, output, true);
      expect(covered.coverageGate).toBe(false);
      expectFailure(
        formalEvidence(fixture.root, 'full', fixture.revision),
        'E2E evidence is fast, interrupted, or stale for this worktree',
      );
      const accepted = formalEvidence(fixture.root, 'incremental', fixture.revision);
      successful(accepted);
      expect(accepted.stdout).toContain('"plan":"incremental"');
      expect(accepted.stdout).toContain('tests/formal-covered.e2e.ts');
      const summaryPath = join(fixture.root, '.e2e/coverage/summary.json');
      writeFileSync(summaryPath, readFileSync(summaryPath, 'utf8') + ' ');
      expectFailure(formalEvidence(fixture.root, 'incremental', fixture.revision), 'coverage summary belongs to another run');
      const reportPath = join(output, 'report.json');
      const changedReport = readReport(output);
      changedReport.run.id = 'another-run';
      writeFileSync(reportPath, JSON.stringify(changedReport));
      expectFailure(formalEvidence(fixture.root, 'incremental', fixture.revision), 'belongs to another report');
      expect(metadata.coverage).toBe(false);
      expect(covered.coverage).toBe(true);
    } finally {
      fixture.dispose();
    }
  });
});
