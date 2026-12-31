import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { e2eCli, logicNetworkLogPath, packPluginOnce, runChild, runLogicOnlySet } from './e2e-cli.ts';
import { coverageChildEnv, finalizeCoverage } from './e2e-coverage.ts';
import { flushRemainingCoverage, reserveModelPort, startIsolatedHost, type IsolatedHost } from './e2e-host.ts';
import { combineLogicAndRender, printMergedSummary } from './e2e-report.ts';
import { runSharded } from './e2e-sharded.ts';
import { acquireRun, beginRun, completeRun, validateRunOutput } from './e2e-run-state.ts';
import { createRunCancellation } from './process-cancellation.ts';

function enforceLocalFullE2eGate(argv: readonly string[]) {
  if (process.env.DSH_LOCAL_E2E === '1') return;
  if (process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true') return;
  if (argv.some((arg) => ['--help', '-h', '--version', '--last-failed', '--watch', '-w', '--step'].includes(arg))) return;
  if (argv.some((arg) => /^--(?:grep|grep-invert|tag|exclude-tag|changed-since)(?:=|$)/u.test(arg))) return;
  const files = argv.filter((arg) => !arg.startsWith('-') && /(?:^|[/\\])tests[/\\].+\.e2e\.ts(?::\d+)?$/u.test(arg));
  if (files.length > 0) return;
  console.error(
    'LOCAL_FULL_E2E_BLOCKED (e2e-run)：按仓库规则，本机只跑指定测试文件或带筛选条件的局部测试，不跑全量 E2E；全量 E2E 仅在发版前由 publish.yml 在 GitHub Actions 远端执行。请传入具体测试文件路径（如 tests/<场景>.e2e.ts）或 --grep/--tag 筛选，主人明确要求本机跑全量时可显式设置 DSH_LOCAL_E2E=1。',
  );
  process.exit(78);
}

const LIST_VALUE_FLAGS = new Set([
  '--config',
  '--target',
  '--tag',
  '--tag-mode',
  '--exclude-tag',
  '--grep',
  '--grep-invert',
  '--changed-since',
  '--shard',
]);
const RUN_VALUE_FLAGS = new Set([
  '--config',
  '--workers',
  '--retries',
  '--device',
  '--agent',
  '--action-timeout',
  '--assertion-timeout',
  '--max-failures',
  '--max-duration',
  '--repeat-each',
  '--cache-dir',
  '--timings',
  '--trace',
  '--video',
]);
const VALUE_FLAGS = new Set([...LIST_VALUE_FLAGS, ...RUN_VALUE_FLAGS, '--reporter', '--output']);
const LIST_BOOLEAN_FLAGS = new Set(['--last-failed', '--pass-with-no-tests']);
const RUN_BOOLEAN_FLAGS = new Set(['--headed', '--fully-parallel', '--no-cache', '--strict-cache', '-u', '--update-snapshots']);

function splitSelectionArgs(argv: readonly string[]): { listArgs: string[]; runExtraArgs: string[] } {
  const listArgs: string[] = [];
  const runExtraArgs: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (!token.startsWith('-')) {
      listArgs.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    const name = eq > 0 ? token.slice(0, eq) : token;
    if (VALUE_FLAGS.has(name)) {
      const inlineValue = eq > 0 ? token.slice(eq + 1) : undefined;
      const value = inlineValue ?? argv[i + 1];
      if (value === undefined) throw new Error(`选项 ${name} 缺少参数`);
      if (inlineValue === undefined) i += 1;
      if (LIST_VALUE_FLAGS.has(name)) listArgs.push(name, value);
      else if (RUN_VALUE_FLAGS.has(name)) runExtraArgs.push(name, value);
      continue;
    }
    if (LIST_BOOLEAN_FLAGS.has(name)) {
      listArgs.push(name);
      continue;
    }
    if (RUN_BOOLEAN_FLAGS.has(name)) {
      runExtraArgs.push(name);
      continue;
    }
    throw new Error(`未知命令行选项：${name}`);
  }
  return { listArgs, runExtraArgs };
}

function requestedTargets(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target' && typeof argv[i + 1] === 'string') out.push(...(argv[i + 1] ?? '').split(','));
    else if (arg !== undefined && arg.startsWith('--target=')) out.push(...arg.slice('--target='.length).split(','));
  }
  return out;
}

function optionValue(argv: readonly string[], name: string): string | undefined {
  for (let i = argv.length - 1; i >= 0; i -= 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === name && typeof argv[i + 1] === 'string') return argv[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function stripOptions(argv: readonly string[], names: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const matched = [...names].find((name) => arg === name || arg.startsWith(`${name}=`));
    if (matched === undefined) {
      out.push(arg);
      continue;
    }
    if (arg === matched && i + 1 < argv.length) i += 1;
  }
  return out;
}

function shouldCollectCoverage(argv: readonly string[]): boolean {
  return !argv.some((arg) => ['--help', '-h', '--version'].includes(arg));
}

function shouldEnforceCoverageGate(argv: readonly string[]): boolean {
  if (process.argv.includes('--no-coverage-gate')) return false;
  if (argv.includes('--changed-since') && process.env.CI === 'true' && process.env.GITHUB_EVENT_NAME === 'pull_request') {
    return false;
  }
  return true;
}

function positiveInteger(raw: string | undefined, fallback: number, label: string): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${label} 必须是正整数，收到 ${raw}`);
  return value;
}

async function finishHost(host: IsolatedHost, logic: Promise<number> | undefined, coverageDir: string | undefined): Promise<number> {
  let code = 0;
  for (const operation of [() => host.dumpCoverage(), () => host.stop(), () => flushRemainingCoverage(coverageDir)]) {
    try {
      await operation();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      code = 1;
    }
  }
  if (logic !== undefined) {
    try {
      const result = await logic;
      if (code === 0) code = result;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      code = 1;
    }
  }
  return code;
}

const rawUserArgs = process.argv.slice(2);
enforceLocalFullE2eGate(rawUserArgs);
const fast = rawUserArgs.includes('--fast');
const userArgs = rawUserArgs.filter((arg) => !['--no-coverage-gate', '--fast'].includes(arg));
if (userArgs.some((arg) => ['--help', '-h', '--version'].includes(arg))) {
  const code = await runChild(process.execPath, [e2eCli, 'run', ...userArgs], process.env);
  if (!userArgs.includes('--version'))
    console.log('\nDSH-Reach: --fast disables coverage collection and its gate; network isolation remains enabled.');
  process.exit(code);
}
const targets = requestedTargets(userArgs);
const logicOnly = targets.length > 0 && targets.every((target) => target === 'logic');
const includeDesktop = targets.length === 0 || targets.includes('desktop');
const covDir = resolve('.e2e/coverage');
const clientCovDir = resolve('.e2e/coverage-client');
const wantCoverage = !fast && shouldCollectCoverage(userArgs);
const enforceCoverageGate = !fast && shouldEnforceCoverageGate(userArgs);
const explicitWorkers = optionValue(userArgs, '--workers');
const hasWorkersFlag = explicitWorkers !== undefined || userArgs.some((arg) => arg.startsWith('--workers='));
const shardWorkers = positiveInteger(explicitWorkers ?? process.env.DSH_E2E_WORKERS, logicOnly ? 2 : 3, 'workers');
const logicWorkerArgs = !hasWorkersFlag ? ['--workers', String(shardWorkers)] : [];
const isPassthrough =
  userArgs.includes('--last-failed') ||
  userArgs.includes('--watch') ||
  userArgs.includes('-w') ||
  userArgs.includes('--step') ||
  userArgs.includes('--help') ||
  userArgs.includes('-h') ||
  userArgs.includes('--version');
const runOutput = validateRunOutput(optionValue(userArgs, '--output') ?? '.e2e/run');
const runOutputArg = relative(process.cwd(), resolve(optionValue(userArgs, '--output') ?? '.e2e/run')).replaceAll('\\', '/') || '.e2e/run';
const lease = acquireRun();
const cancellation = createRunCancellation();
const started = beginRun(lease.id, wantCoverage, runOutput, enforceCoverageGate);

if (wantCoverage && existsSync(covDir)) rmSync(covDir, { recursive: true, force: true });
if (wantCoverage && existsSync(clientCovDir)) rmSync(clientCovDir, { recursive: true, force: true });
if (wantCoverage) mkdirSync(covDir, { recursive: true });
mkdirSync('.e2e', { recursive: true });

if (process.platform === 'win32' && process.env.SystemRoot) {
  const system = join(process.env.SystemRoot, 'System32');
  if (existsSync(join(system, 'tar.exe'))) process.env.PATH = system + delimiter + process.env.PATH;
}
process.env.E2E_TELEMETRY_DISABLED = '1';
process.env.DSH_E2E_NETWORK_FIXTURE = '1';
const fixtureUrl = pathToFileURL(resolve('tests/support/network-fixture.ts')).href;
const probeUrl = pathToFileURL(resolve('scripts/coverage-probe.ts')).href;
process.env.DSH_E2E_HOST_NODE_OPTIONS = `--import ${fixtureUrl}${wantCoverage ? ` --import ${probeUrl}` : ''}`;
for (const name of readdirSync('.e2e')) {
  if (/^network\.jsonl$|^network-w\d+\.jsonl$|^network-logic\.jsonl$/u.test(name)) {
    rmSync(resolve('.e2e', name), { force: true });
  }
}
writeFileSync(logicNetworkLogPath, '', 'utf8');
const defaultDesktopNetworkLogPath = resolve('.e2e/network.jsonl');
writeFileSync(defaultDesktopNetworkLogPath, '', 'utf8');
process.env.DSH_E2E_COVERAGE = wantCoverage ? '1' : '0';
if (wantCoverage) {
  process.env.DSH_E2E_COV_DIR = covDir;
  process.env.DSH_E2E_CLIENT_COV_DIR = clientCovDir;
  process.env.NODE_V8_COVERAGE = covDir;
} else {
  delete process.env.DSH_E2E_COV_DIR;
  delete process.env.DSH_E2E_CLIENT_COV_DIR;
  delete process.env.NODE_V8_COVERAGE;
}
process.env.DSH_E2E_REPO_ROOT = process.cwd();
process.env.DSH_E2E_NETWORK_LOG = defaultDesktopNetworkLogPath;
const childEnv = coverageChildEnv(process.env);

let exitCode = 0;

try {
  cancellation.signal.throwIfAborted();
  if (logicOnly || isPassthrough) {
    const env = logicOnly ? { ...process.env, DSH_E2E_NETWORK_LOG: logicNetworkLogPath } : childEnv;
    const timingArgs = optionValue(userArgs, '--timings') === undefined ? ['--timings', resolve('.e2e/timings/logic.json')] : [];
    exitCode = await runChild(process.execPath, [e2eCli, 'run', ...logicWorkerArgs, ...timingArgs, ...userArgs], env, undefined, {
      signal: cancellation.signal,
    });
  } else if (shardWorkers === 1) {
    const tarball = await packPluginOnce(cancellation.signal);
    const modelPort = await reserveModelPort();
    const host = await startIsolatedHost({
      slot: 1,
      packagePath: tarball,
      networkLogPath: defaultDesktopNetworkLogPath,
      publicSessionPath: resolve('.e2e/dsh-session.json'),
      modelPort,
      signal: cancellation.signal,
    });
    let logicPromise: Promise<number> | undefined;
    try {
      if (targets.length === 0 || targets.includes('logic')) {
        logicPromise = runLogicOnlySet(userArgs, shardWorkers, resolve('.e2e/logic-output'), process.env, cancellation.signal).catch(
          (error: unknown) => {
            console.error(error instanceof Error ? error.message : String(error));
            return 1;
          },
        );
      }
      exitCode = await runChild(
        process.execPath,
        [
          e2eCli,
          'run',
          ...stripOptions(userArgs, new Set(['--workers', '--target', '--reporter', '--output'])),
          '--target',
          'desktop',
          '--workers',
          '1',
          '--reporter',
          'json',
          '--output',
          runOutputArg,
        ],
        {
          ...childEnv,
          DSH_E2E_ORIGIN: host.origin,
          DSH_E2E_SESSION_FILE: host.publicSessionPath,
          DSH_E2E_NETWORK_LOG: defaultDesktopNetworkLogPath,
          MOCK_MODEL_PORT: String(modelPort),
        },
        undefined,
        { signal: cancellation.signal },
      );
    } finally {
      const cleanupCode = await finishHost(host, logicPromise, wantCoverage ? covDir : undefined);
      if (exitCode === 0) exitCode = cleanupCode;
    }
    if (logicPromise !== undefined) {
      const runDir = runOutput;
      const requestedReporters = (optionValue(userArgs, '--reporter') ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      const junitEnabled = requestedReporters.includes('junit');
      await combineLogicAndRender(runDir, resolve('.e2e/logic-output'), true, junitEnabled);
      printMergedSummary(runDir);
      if (requestedReporters.includes('json')) process.stdout.write(`${readFileSync(join(runDir, 'report.json'), 'utf8')}\n`);
    }
  } else {
    exitCode = await runSharded(
      userArgs,
      shardWorkers,
      covDir,
      targets.length === 0 || targets.includes('logic'),
      includeDesktop,
      splitSelectionArgs,
      runOutput,
      cancellation.signal,
    );
  }
} catch (error) {
  if (error !== null && typeof error === 'object' && 'reported' in error && error.reported === true && 'exitCode' in error) {
    exitCode = typeof error.exitCode === 'number' ? error.exitCode : 2;
  } else {
    console.error(error instanceof Error ? error.message : String(error));
    exitCode = 1;
  }
}

if (!isPassthrough) {
  const networkLogs = existsSync(resolve('.e2e'))
    ? readdirSync(resolve('.e2e'))
        .filter((name) => /^network\.jsonl$|^network-w\d+\.jsonl$|^network-logic\.jsonl$/u.test(name))
        .map((name) => resolve('.e2e', name))
    : [];
  let externalHits = 0;
  for (const logPath of [...new Set(networkLogs)]) {
    if (!existsSync(logPath)) continue;
    for (const line of readFileSync(logPath, 'utf8').split(/\r?\n/u)) {
      if (line.includes('"kind":"external"')) externalHits += 1;
    }
  }
  if (externalHits > 0 && exitCode === 0) {
    console.error(`Network fixture recorded ${externalHits} external requests outside the allowlist`);
    exitCode = 1;
  }
}

if (wantCoverage) {
  try {
    const problems = await finalizeCoverage(covDir, clientCovDir, enforceCoverageGate);
    if (exitCode === 0 && problems.length > 0) {
      console.error(`Coverage gate failed:\n${problems.join('\n')}`);
      exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (exitCode === 0) exitCode = 1;
  }
}

try {
  process.exitCode = completeRun(started, runOutput, cancellation.exitCode || exitCode, wantCoverage ? covDir : undefined);
} finally {
  cancellation.dispose();
  const recordedCode = process.exitCode;
  try {
    lease.release();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  if (recordedCode === 0 && process.exitCode !== 0) completeRun(started, runOutput, 1, wantCoverage ? covDir : undefined);
}
