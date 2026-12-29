import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { e2eCli, packPluginOnce, runChild, runLogicOnlySet } from './e2e-cli.ts';
import { coverageChildEnv, finalizeCoverage } from './e2e-coverage.ts';
import { flushRemainingCoverage, reserveModelPort, startIsolatedHost } from './e2e-host.ts';
import { combineLogicAndRender, printMergedSummary } from './e2e-report.ts';
import { runSharded } from './e2e-sharded.ts';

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
    if (arg === '--target' && typeof argv[i + 1] === 'string') out.push(argv[i + 1] ?? '');
    else if (arg !== undefined && arg.startsWith('--target=')) out.push(arg.slice('--target='.length));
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

const rawUserArgs = process.argv.slice(2);
const userArgs = rawUserArgs.filter((arg) => arg !== '--no-coverage-gate');
const targets = requestedTargets(userArgs);
const logicOnly = targets.length > 0 && targets.every((target) => target === 'logic');
const includeDesktop = targets.length === 0 || targets.includes('desktop');
const covDir = resolve('.e2e/coverage');
const clientCovDir = resolve('.e2e/coverage-client');
const wantCoverage = shouldCollectCoverage(userArgs);
const enforceCoverageGate = shouldEnforceCoverageGate(userArgs);
const explicitWorkers = optionValue(userArgs, '--workers');
const hasWorkersFlag = explicitWorkers !== undefined || userArgs.some((arg) => arg.startsWith('--workers='));
const shardWorkers = positiveInteger(explicitWorkers ?? process.env.DSH_E2E_WORKERS, 3, 'workers');
const logicWorkerArgs =
  !hasWorkersFlag && process.env.DSH_E2E_WORKERS === undefined ? ['--workers', '1'] : ['--workers', String(shardWorkers)];
const isPassthrough =
  userArgs.includes('--last-failed') ||
  userArgs.includes('--watch') ||
  userArgs.includes('-w') ||
  userArgs.includes('--step') ||
  userArgs.includes('--help') ||
  userArgs.includes('-h') ||
  userArgs.includes('--version');

if (wantCoverage && existsSync(covDir)) rmSync(covDir, { recursive: true, force: true });
if (wantCoverage && existsSync(clientCovDir)) rmSync(clientCovDir, { recursive: true, force: true });
mkdirSync(covDir, { recursive: true });
mkdirSync('.e2e', { recursive: true });

if (process.platform === 'win32' && process.env.SystemRoot) {
  const system = join(process.env.SystemRoot, 'System32');
  if (existsSync(join(system, 'tar.exe'))) process.env.PATH = system + delimiter + process.env.PATH;
}
process.env.DSH_E2E_NETWORK_FIXTURE = '1';
const fixtureUrl = pathToFileURL(resolve('tests/support/network-fixture.ts')).href;
const probeUrl = pathToFileURL(resolve('scripts/coverage-probe.ts')).href;
process.env.DSH_E2E_HOST_NODE_OPTIONS = `--import ${fixtureUrl} --import ${probeUrl}`;
for (const name of readdirSync('.e2e')) {
  if (/^network\.jsonl$|^network-w\d+\.jsonl$|^network-logic\.jsonl$/u.test(name)) {
    rmSync(resolve('.e2e', name), { force: true });
  }
}
const logicNetworkLogPath = resolve('.e2e/network-logic.jsonl');
writeFileSync(logicNetworkLogPath, '', 'utf8');
const defaultDesktopNetworkLogPath = resolve('.e2e/network.jsonl');
writeFileSync(defaultDesktopNetworkLogPath, '', 'utf8');
process.env.DSH_E2E_COV_DIR = covDir;
process.env.DSH_E2E_CLIENT_COV_DIR = clientCovDir;
process.env.DSH_E2E_REPO_ROOT = process.cwd();
process.env.NODE_V8_COVERAGE = covDir;
process.env.DSH_E2E_NETWORK_LOG = defaultDesktopNetworkLogPath;
const childEnv = coverageChildEnv(process.env);

let exitCode = 0;

try {
  if (logicOnly || isPassthrough) {
    const env = logicOnly ? { ...process.env, DSH_E2E_NETWORK_LOG: logicNetworkLogPath } : childEnv;
    exitCode = await runChild(process.execPath, [e2eCli, 'run', ...logicWorkerArgs, ...userArgs], env);
  } else if (shardWorkers === 1) {
    const tarball = await packPluginOnce();
    const modelPort = await reserveModelPort();
    const host = await startIsolatedHost({
      slot: 1,
      packagePath: tarball,
      networkLogPath: defaultDesktopNetworkLogPath,
      publicSessionPath: resolve('.e2e/dsh-session.json'),
      modelPort,
    });
    let logicPromise: Promise<number> | undefined;
    try {
      if (targets.length === 0 || targets.includes('logic')) {
        logicPromise = runLogicOnlySet(userArgs, shardWorkers, resolve('.e2e/logic-output'), process.env);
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
        ],
        {
          ...childEnv,
          DSH_E2E_ORIGIN: host.origin,
          DSH_E2E_SESSION_FILE: host.publicSessionPath,
          DSH_E2E_NETWORK_LOG: defaultDesktopNetworkLogPath,
          MOCK_MODEL_PORT: String(modelPort),
        },
      );
    } finally {
      await host.dumpCoverage();
      try {
        await host.stop();
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        if (exitCode === 0) exitCode = 1;
      }
      await flushRemainingCoverage(covDir);
    }
    if (logicPromise !== undefined) {
      const logicCode = await logicPromise;
      if (logicCode !== 0 && exitCode === 0) exitCode = logicCode;
      const runDir = resolve('.e2e/run');
      const junitEnabled = (optionValue(userArgs, '--reporter') ?? '').split(',').includes('junit');
      await combineLogicAndRender(runDir, resolve('.e2e/logic-output'), true, junitEnabled);
      printMergedSummary(runDir);
    }
  } else {
    exitCode = await runSharded(
      userArgs,
      shardWorkers,
      covDir,
      targets.length === 0 || targets.includes('logic'),
      includeDesktop,
      splitSelectionArgs,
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
  const problems = await finalizeCoverage(covDir, clientCovDir, enforceCoverageGate);
  if (exitCode === 0 && problems.length > 0) {
    console.error(`Coverage gate failed:\n${problems.join('\n')}`);
    exitCode = 1;
  }
}

process.exitCode = exitCode;
