import { existsSync, mkdirSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { e2eCli, packPluginOnce, runChild, runLogicOnlySet } from './e2e-cli.ts';
import { flushRemainingCoverage, reserveModelPort, startIsolatedHost } from './e2e-host.ts';
import { combineLogicAndRender, printMergedSummary } from './e2e-report.ts';
import { acquireRun, beginRun, completeRun, validateRunOutput } from './e2e-run-state.ts';
import { createRunCancellation } from './process-cancellation.ts';

const VALUE_FLAGS = new Set(['--config', '--workers', '--reporter', '--output', '--timings', '--grep', '--tag', '--shard']);

function enforceLocalFullE2eGate(argv: readonly string[]) {
  if (process.env.DSH_LOCAL_E2E === '1') return;
  if (process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true') return;
  if (argv.some((arg) => ['--help', '-h', '--version', '--last-failed'].includes(arg))) return;
  if (argv.some((arg) => /^--(?:grep|tag)(?:=|$)/u.test(arg))) return;
  const hasFiles = argv.some((arg) => !arg.startsWith('-') && /(?:^|[/\\])tests[/\\].+\.e2e\.ts(?::\d+)?$/u.test(arg));
  if (hasFiles) return;
  console.error(
    'LOCAL_FULL_E2E_BLOCKED：本机只运行指定测试文件的局部测试，全量 E2E 仅在发版前由 GitHub Actions 远端执行。如需主人明确要求本机全量，请设置 DSH_LOCAL_E2E=1。',
  );
  process.exit(78);
}

function optionValue(argv: readonly string[], name: string): string | undefined {
  for (let i = argv.length - 1; i >= 0; i -= 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === name && argv[i + 1] !== undefined) return argv[i + 1];
    if (arg.startsWith(name + '=')) return arg.slice(name.length + 1);
  }
  return undefined;
}

function stripFlags(argv: readonly string[], names: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (names.has(name)) {
      if (!arg.includes('=') && argv[i + 1] !== undefined) i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

const rawUserArgs = process.argv.slice(2);
enforceLocalFullE2eGate(rawUserArgs);
const userArgs = rawUserArgs
  .filter((arg) => arg !== '--no-coverage-gate' && !arg.startsWith('--no-coverage-gate=') && arg !== '--fast')
  .map((arg) => (arg === 'line' && rawUserArgs[rawUserArgs.indexOf(arg) - 1] === '--reporter' ? 'list' : arg));
if (userArgs.some((arg) => ['--help', '-h', '--version'].includes(arg))) {
  const code = await runChild(process.execPath, [e2eCli, 'run', ...userArgs], process.env);
  process.exit(code);
}

const hasDesktop = userArgs.includes('desktop') || (!userArgs.includes('--target') && rawUserArgs.includes('desktop'));
const explicitTarget = userArgs.includes('--target') || userArgs.some((arg) => arg.startsWith('--target='));
const targetValues: string[] = [];
for (let i = 0; i < userArgs.length; i++) {
  const arg = userArgs[i] ?? '';
  if (arg === '--target' && userArgs[i + 1]) targetValues.push(userArgs[i + 1]);
  else if (arg.startsWith('--target=')) targetValues.push(arg.slice('--target='.length));
}
const logicOnly = targetValues.length > 0 && targetValues.every((t) => t === 'logic');
const hasShard = userArgs.some((arg) => arg === '--shard' || arg.startsWith('--shard='));

const runOutput = validateRunOutput(optionValue(userArgs, '--output') ?? '.e2e/run');
const runOutputArg = relative(process.cwd(), resolve(optionValue(userArgs, '--output') ?? '.e2e/run')).replaceAll('\\', '/') || '.e2e/run';
const lease = acquireRun();
const cancellation = createRunCancellation();
const started = beginRun(lease.id, false, runOutput, false);

mkdirSync('.e2e', { recursive: true });
if (process.platform === 'win32' && process.env.SystemRoot) {
  const system = join(process.env.SystemRoot, 'System32');
  if (existsSync(join(system, 'tar.exe'))) process.env.PATH = system + delimiter + process.env.PATH;
}
process.env.E2E_TELEMETRY_DISABLED = '1';
process.env.DSH_E2E_NETWORK_FIXTURE = '1';
const fixtureUrl = pathToFileURL(resolve('tests/support/network-fixture.ts')).href;
process.env.DSH_E2E_HOST_NODE_OPTIONS = '--import ' + fixtureUrl;
process.env.DSH_E2E_COVERAGE = '0';
delete process.env.DSH_E2E_COV_DIR;
delete process.env.NODE_V8_COVERAGE;
process.env.DSH_E2E_REPO_ROOT = process.cwd();
const defaultDesktopNetworkLogPath = resolve('.e2e/network.jsonl');
process.env.DSH_E2E_NETWORK_LOG = defaultDesktopNetworkLogPath;
const logicNetworkLogPath = resolve('.e2e/network-logic.jsonl');

let exitCode = 0;
try {
  cancellation.signal.throwIfAborted();
  if (logicOnly || hasShard) {
    const env = logicOnly ? { ...process.env, DSH_E2E_NETWORK_LOG: logicNetworkLogPath } : process.env;
    exitCode = await runChild(process.execPath, [e2eCli, 'run', '--workers', '2', ...userArgs], env, undefined, {
      signal: cancellation.signal,
    });
  } else if (hasDesktop) {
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
      if (targetValues.length === 0 || targetValues.includes('logic')) {
        logicPromise = runLogicOnlySet(userArgs, 2, resolve('.e2e/logic-output'), process.env, cancellation.signal).catch(() => 1);
      }
      exitCode = await runChild(
        process.execPath,
        [
          e2eCli,
          'run',
          ...stripFlags(userArgs, new Set(['--workers', '--target', '--output'])),
          '--target',
          'desktop',
          '--workers',
          '1',
          '--output',
          runOutputArg,
        ],
        {
          ...process.env,
          DSH_E2E_ORIGIN: host.origin,
          DSH_E2E_SESSION_FILE: host.publicSessionPath,
          DSH_E2E_NETWORK_LOG: defaultDesktopNetworkLogPath,
          MOCK_MODEL_PORT: String(modelPort),
        },
        undefined,
        { signal: cancellation.signal },
      );
    } finally {
      await host.stop().catch(() => undefined);
      await flushRemainingCoverage(undefined).catch(() => undefined);
      if (logicPromise) {
        const logicCode = await logicPromise;
        await combineLogicAndRender(runDirOf(runOutput), resolve('.e2e/logic-output'), true, false).catch(() => undefined);
        printMergedSummary(runOutput);
        if (exitCode === 0 && logicCode !== 0) exitCode = logicCode;
      }
    }
  } else {
    exitCode = await runChild(process.execPath, [e2eCli, 'run', ...userArgs], process.env, undefined, {
      signal: cancellation.signal,
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
}

function runDirOf(output: string) {
  return output;
}

try {
  process.exitCode = completeRun(started, runOutput, cancellation.exitCode || exitCode, undefined);
} finally {
  cancellation.dispose();
  lease.release();
}
