import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startIsolatedHost } from './e2e-host.ts';
import { resolvePnpm } from './verify-live/shared.ts';
import { collectCoverageSummary, coverageThresholdProblems } from './check-coverage.ts';

function requestedTargets(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--target' && typeof argv[i + 1] === 'string') out.push(argv[i + 1] ?? '');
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

const userArgs = process.argv.slice(2).filter((arg) => arg !== '--no-coverage-gate');
const targets = requestedTargets(userArgs);
const logicOnly = targets.length > 0 && targets.every((target) => target === 'logic');
const covDir = resolve('.e2e/coverage');
const wantCoverage = shouldCollectCoverage(userArgs);
const enforceCoverageGate = shouldEnforceCoverageGate(userArgs);

if (wantCoverage && existsSync(covDir)) rmSync(covDir, { recursive: true, force: true });
mkdirSync(covDir, { recursive: true });

if (process.env.CI === 'true' || process.env.DSH_E2E_NETWORK_FIXTURE === '1' || logicOnly) {
  process.env.DSH_E2E_NETWORK_FIXTURE = '1';
  const fixtureUrl = pathToFileURL(resolve('tests/support/network-fixture.mjs')).href;
  const probeUrl = pathToFileURL(resolve('scripts/coverage-probe.mjs')).href;
  process.env.DSH_E2E_HOST_NODE_OPTIONS = `--import ${fixtureUrl} --import ${probeUrl}`;
  mkdirSync('.e2e', { recursive: true });
  process.env.DSH_E2E_NETWORK_LOG = resolve('.e2e/network.jsonl');
  if (!logicOnly) writeFileSync(process.env.DSH_E2E_NETWORK_LOG, '');
}
process.env.DSH_E2E_COV_DIR = covDir;
process.env.DSH_E2E_REPO_ROOT = process.cwd();
process.env.NODE_V8_COVERAGE = covDir;

let exitCode = 0;
if (logicOnly) {
  const pnpm = await resolvePnpm();
  if (pnpm === undefined) throw new Error('pnpm is required to run e2e');
  exitCode = await new Promise<number>((resolveExit, reject) => {
    const workerArgs = !process.env.E2E_WORKERS && !userArgs.includes('--workers') ? ['--workers', '1'] : [];
    const child = spawn(pnpm.command, [...pnpm.prefix, 'exec', 'e2e', 'run', ...workerArgs, ...userArgs], {
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('close', (code) => resolveExit(code ?? 1));
  });
} else {
  const host = await startIsolatedHost();
  try {
    const pnpm = await resolvePnpm();
    if (pnpm === undefined) throw new Error('pnpm is required to run e2e');
    const child = spawn(pnpm.command, [...pnpm.prefix, 'exec', 'e2e', 'run', ...userArgs], {
      env: { ...process.env, DSH_E2E_ORIGIN: host.origin },
      stdio: 'inherit',
      windowsHide: true,
    });
    exitCode = await new Promise<number>((resolveExit, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolveExit(code ?? 1));
    });
  } finally {
    await host.stop();
  }
}

if (wantCoverage) {
  const result = await collectCoverageSummary(process.cwd(), covDir);
  mkdirSync(covDir, { recursive: true });
  writeFileSync(resolve(covDir, 'summary.json'), JSON.stringify({ total: result.total, files: result.summary }, null, 2), 'utf8');
  console.log(
    `Coverage tracked src files: ${Object.keys(result.summary).length} | Lines ${result.total.lines.pct}% | Branches ${result.total.branches.pct}%`,
  );
  const problems = enforceCoverageGate ? coverageThresholdProblems(result.summary, result.total) : [];
  if (exitCode === 0 && problems.length > 0) {
    console.error(`Coverage gate failed:\n${problems.join('\n')}`);
    exitCode = 1;
  }
}

process.exitCode = exitCode;
