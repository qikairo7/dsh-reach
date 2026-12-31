import { spawnSync, type ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { expect } from 'e2e';

export const sourceRoot = resolve(import.meta.dirname, '../..');
export const wrapper = join(sourceRoot, 'scripts/e2e-run.ts');
export const scheduleScript = join(sourceRoot, 'scripts/e2e-schedule.ts');
export const verificationScript = join(sourceRoot, 'scripts/verification.ts');
const workspaceScript = join(sourceRoot, 'scripts/workspace-state.ts');
const cliPackage = resolve(sourceRoot, 'node_modules/e2e/package.json');
const cliBin = JSON.parse(readFileSync(cliPackage, 'utf8')) as { bin: { e2e: string } };
export const e2eCli = resolve(sourceRoot, 'node_modules/e2e', cliBin.bin.e2e);

export type Selection = {
  kind?: string;
  file?: string;
  titlePath?: string[];
  target?: string;
  disposition?: string;
  serialId?: string;
};

export type ShardPlan = {
  schema: 'dsh-shard-plan-v1';
  id: string;
  shards: { pairs: Selection[]; estimatedMs: number }[];
};

export type RunMetadata = {
  schema?: unknown;
  id?: unknown;
  coverage?: unknown;
  coverageGate?: unknown;
  startedAt?: unknown;
  inputDigest?: unknown;
  finishedAt?: unknown;
  inputAfter?: unknown;
  unchanged?: unknown;
  exitCode?: unknown;
  reportId?: unknown;
  coverageDigest?: unknown;
};

export type ReportRow = Selection & {
  serialGroupId?: string;
  selected?: boolean;
  status?: string;
  attempts?: Array<{ durationMs?: number }>;
  skip?: Record<string, unknown>;
};

export type RunReport = {
  run: {
    id?: string;
    status?: string;
    shard?: { index: number; total: number };
    results?: ReportRow[];
    summary?: { selected?: number; executed?: number; passed?: number; failed?: number; skipped?: number };
  };
};

export type CliResult = { code: number | null; stdout: string; stderr: string; error?: Error };

export function cleanEnvironment(env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const allowed = new Set([
    'PATH',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'SYSTEMDRIVE',
    'LANG',
    'LC_ALL',
    'TERM',
    'NO_COLOR',
    'FORCE_COLOR',
    'CI',
    'GITHUB_ACTIONS',
    'DSH_LOCAL_E2E',
  ]);
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([key, value]) => value !== undefined && allowed.has(key.toUpperCase())),
  );
  return { ...base, ...env };
}

export function runCli(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, timeoutMs = 30_000): CliResult {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    env: cleanEnvironment(env),
  });
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}

export function runNode(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, timeoutMs = 30_000): CliResult {
  return runCli(process.execPath, [script, ...args], cwd, env, timeoutMs);
}

export function expectFailure(result: CliResult, text: string): void {
  expect(result.code, result.stderr).not.toBe(0);
  expect(result.error).toBeUndefined();
  expect(result.stderr + result.stdout).toContain(text);
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function readWorkspaceDigest(root: string, excludedOutputs: string[] = []): string {
  const result = runNode(workspaceScript, ['digest', ...excludedOutputs.flatMap((output) => ['--exclude-output', output])], root);
  expect(result.code, result.stderr).toBe(0);
  const digest = result.stdout.trim();
  expect(digest).toMatch(/^[a-f0-9]{64}$/u);
  return digest;
}

export function stopFixtureChild(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 10_000,
      stdio: 'ignore',
      env: cleanEnvironment(),
    });
    if (result.error || result.status !== 0) child.kill();
  } else {
    const snapshot = spawnSync('ps', ['-eo', 'pid=,ppid='], {
      encoding: 'utf8',
      timeout: 5_000,
      env: cleanEnvironment(),
    });
    if (snapshot.error || snapshot.status !== 0) throw new Error('Unable to inspect fixture descendants before cleanup');
    const pairs = snapshot.stdout
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/u).map(Number))
      .filter((pair): pair is [number, number] => pair.length === 2 && pair.every((pid) => Number.isSafeInteger(pid) && pid > 0));
    const descendants = new Set([child.pid]);
    for (;;) {
      const previousSize = descendants.size;
      for (const [pid, parent] of pairs) if (descendants.has(parent)) descendants.add(pid);
      if (descendants.size === previousSize) break;
    }
    for (const pid of [...descendants].reverse()) {
      if (pid === child.pid) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

export function identity(pair: Pick<Selection, 'file' | 'titlePath'>): string {
  return JSON.stringify([pair.file, pair.titlePath]);
}

export function pairFixture(file: string, title: string, extra: Partial<Selection> = {}): Selection {
  return { kind: 'test', file, titlePath: [title], target: 'logic', disposition: 'run', ...extra };
}

export function planPairs(pairs: Selection[], workers: number, history: Array<{ pair: Selection; duration: number }> = []): CliResult {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-schedule-input-'));
  try {
    const input = join(directory, 'selection.json');
    const historyPath = join(directory, 'history.json');
    writeFileSync(input, JSON.stringify({ pairs }));
    writeFileSync(
      historyPath,
      JSON.stringify({
        run: {
          results: history.map(({ pair, duration }) => ({
            ...pairFixture(pair.file ?? '', pair.titlePath?.[0] ?? ''),
            ...pair,
            selected: true,
            attempts: [{ durationMs: duration }],
          })),
        },
      }),
    );
    return runNode(scheduleScript, ['plan', input, historyPath, String(workers)], directory);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
}

export function planFromResult(result: CliResult): ShardPlan {
  expect(result.code, result.stderr).toBe(0);
  const plan = JSON.parse(result.stdout) as ShardPlan;
  expect(plan.schema).toBe('dsh-shard-plan-v1');
  return plan;
}

export function cleanFixture(parent: string): void {
  const resolved = realpathSync.native(parent);
  expect(dirname(resolved)).toBe(realpathSync.native(tmpdir()));
  expect(basename(resolved)).toMatch(/^dsh-cli-e2e-/u);
  const link = join(resolved, 'workspace', 'node_modules');
  if (existsSync(link)) expect(lstatSync(link).isSymbolicLink()).toBe(true);
  const status = runCli('git', ['rev-parse', '--show-toplevel'], join(resolved, 'workspace'));
  expect(status.code, status.stderr).toBe(0);
  expect(realpathSync.native(resolve(status.stdout.trim()))).toBe(realpathSync.native(join(resolved, 'workspace')));
  rmSync(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
}

export function makeFixture(): { root: string; reportRoot: string; revision: string; dispose: () => void } {
  const parent = mkdtempSync(join(tmpdir(), 'dsh-cli-e2e-'));
  const root = join(parent, 'workspace');
  const reportRoot = join(root, '.e2e/reports');
  mkdirSync(join(root, 'tests/support'), { recursive: true });
  mkdirSync(reportRoot, { recursive: true });
  cpSync(join(sourceRoot, 'scripts'), join(root, 'scripts'), { recursive: true });
  cpSync(join(sourceRoot, 'config'), join(root, 'config'), { recursive: true });
  for (const file of ['package.json', '.node-version', 'tsconfig.server.json', 'tsconfig.client.json'])
    copyFileSync(join(sourceRoot, file), join(root, file));
  copyFileSync(join(sourceRoot, 'tests/support/network-fixture.ts'), join(root, 'tests/support/network-fixture.ts'));
  symlinkSync(join(sourceRoot, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n.e2e/\ndist/\n');
  const git = (args: string[]) => {
    const result = runCli('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], root);
    expect(result.code, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  git(['init', '-q']);
  git(['add', '-A']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--no-verify', '-m', 'fixture']);
  const revision = git(['rev-parse', 'HEAD']);
  writeFileSync(
    join(root, 'e2e.config.ts'),
    "import { defineConfig } from 'e2e';\nexport default defineConfig({\n" +
      "  tests: 'tests/**/*.e2e.ts',\n" +
      "  targets: [{ name: 'logic', engine: { name: 'logic', version: '1.0.0', platform: 'node', appIdentity: () => 'logic' } }],\n" +
      "  cache: { dir: '.e2e/cache', mode: 'read-only', strict: true },\n" +
      "  reporters: ['json'], retries: 0, timeout: 30000, cleanupTimeout: 10000,\n" +
      "  output: '.e2e/run', workers: 1,\n});\n",
  );
  return { root, reportRoot, revision, dispose: () => cleanFixture(parent) };
}

export function writeProbeTest(root: string, name: string, body: string): void {
  mkdirSync(join(root, 'tests'), { recursive: true });
  writeFileSync(
    join(root, 'tests', name + '.e2e.ts'),
    "import { test, expect } from 'e2e';\n" +
      "test.describe('CLI fixture', { platforms: ['node'], tags: ['smoke'] }, () => {\n" +
      `  test('${name}', async () => {\n${body}\n  });\n});\n`,
  );
}

export function wrapperArgs(args: string[], output: string): string[] {
  return ['--target', 'logic', '--workers', '1', '--reporter', 'json', '--output', output, ...args];
}

export function runWrapper(root: string, output: string, args: string[] = [], env: NodeJS.ProcessEnv = {}, timeoutMs = 120_000): CliResult {
  return runNode(wrapper, wrapperArgs(args, output), root, env, timeoutMs);
}

export function readVerification(output: string): RunMetadata {
  return readJson<RunMetadata>(join(output, 'verification.json'));
}

export function readReport(output: string): RunReport {
  return readJson<RunReport>(join(output, 'report.json'));
}

export function selectedRows(report: RunReport): ReportRow[] {
  return (report.run.results ?? []).filter((row) => row.kind === 'test' && row.selected);
}

export function coverageFiles(root: string): string[] {
  return ['.e2e/coverage', '.e2e/coverage-client'].flatMap((name) => {
    const directory = join(root, name);
    return existsSync(directory)
      ? readdirSync(directory)
          .filter((entry) => entry.endsWith('.json'))
          .map((entry) => join(directory, entry))
      : [];
  });
}

export function assertMetadata(root: string, output: string, coverage: boolean): RunMetadata {
  const metadata = readVerification(output);
  expect(metadata.schema).toBe('dsh-e2e-run-v1');
  expect(typeof metadata.id).toBe('string');
  expect(metadata.id).not.toBe('');
  expect(metadata.coverage).toBe(coverage);
  expect(metadata.unchanged).toBe(true);
  expect(metadata.exitCode).toBe(0);
  expect(Number.isFinite(Date.parse(String(metadata.startedAt)))).toBe(true);
  expect(Number.isFinite(Date.parse(String(metadata.finishedAt)))).toBe(true);
  expect(Date.parse(String(metadata.finishedAt))).toBeGreaterThanOrEqual(Date.parse(String(metadata.startedAt)));
  expect(metadata.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
  expect(metadata.inputAfter).toBe(metadata.inputDigest);
  expect(metadata.inputAfter).toBe(readWorkspaceDigest(root, [output]));
  return metadata;
}

export function runRecord(output: string, planPath: string, index: number): CliResult {
  return runNode(scheduleScript, ['record', output, planPath, String(index)], sourceRoot);
}

export function formalEvidence(root: string, plan: string, revision: string): CliResult {
  return runNode(verificationScript, ['report'], root, {
    GITHUB_JOB: 'agent-e2e',
    PLAN: plan,
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: 'fixture/repository',
    GITHUB_WORKFLOW_SHA: 'b'.repeat(40),
    SUBJECT_SHA: revision,
    CHECK_RESULTS: 'e2e=success',
  });
}
