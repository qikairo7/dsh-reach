import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { flushRemainingCoverage, startIsolatedHost } from './e2e-host.ts';
import type { IsolatedHost } from './e2e-host.ts';
import { resolvePnpm } from './verify-live/shared.ts';
import { collectCoverageSummary, coverageThresholdProblems } from './check-coverage.ts';

type ResolvedPnpm = NonNullable<Awaited<ReturnType<typeof resolvePnpm>>>;

type ListedPair = {
  kind?: string;
  file?: string;
  titlePath?: string[];
  target?: string;
  disposition?: string;
};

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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function exactTitlesGrep(pairs: readonly ListedPair[]): string[] {
  const titles = pairs
    .map((pair) => (pair.titlePath ?? []).join(' '))
    .filter((title) => title.length > 0)
    .map(escapeRegExp);
  return titles.length > 0 ? ['--grep', `^(?:${titles.join('|')})$`] : [];
}

type MergedReport = {
  run?: {
    status?: string;
    exitCode?: number;
    durationMs?: number;
    startedAt?: string;
    finishedAt?: string;
    serialGroups?: Array<Record<string, unknown>>;
    errors?: Array<unknown>;
    summary?: {
      selected?: number;
      executed?: number;
      passed?: number;
      failed?: number;
      interrupted?: number;
      flaky?: number;
      skipped?: number;
      discovered?: number;
    };
    results?: Array<
      Record<string, unknown> & {
        selected?: boolean;
        status?: string;
        testId?: string;
        titlePath?: string[];
        attempts?: Array<{ durationMs?: number }>;
      }
    >;
  };
};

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

function runChild(command: string, args: string[], env: NodeJS.ProcessEnv, tag?: string): Promise<number> {
  return new Promise<number>((resolveExit, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: ['ignore', tag === undefined ? 'inherit' : 'pipe', tag === undefined ? 'inherit' : 'pipe'],
      windowsHide: true,
    });
    const outTail = { value: '' };
    const errTail = { value: '' };
    const forward = (stream: NodeJS.ReadableStream | null, target: NodeJS.WriteStream, tail: { value: string }) => {
      stream?.on('data', (chunk: Buffer | string) => {
        const lines = (tail.value + String(chunk)).split(/(?<=\n)/u);
        tail.value = lines.pop() ?? '';
        for (const line of lines) target.write(`[${tag}] ${line}`);
      });
    };
    if (tag !== undefined) {
      forward(child.stdout, process.stdout, outTail);
      forward(child.stderr, process.stderr, errTail);
    }
    const flushTails = () => {
      if (tag === undefined) return;
      if (outTail.value) process.stdout.write(`[${tag}] ${outTail.value}\n`);
      if (errTail.value) process.stderr.write(`[${tag}] ${errTail.value}\n`);
    };
    child.once('error', (error) => {
      flushTails();
      reject(error);
    });
    child.once('close', (code) => {
      flushTails();
      resolveExit(code ?? 1);
    });
  });
}

function captureChild(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string }> {
  return new Promise<{ code: number; stdout: string }>((resolveResult, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.once('error', reject);
    child.once('close', (code) => resolveResult({ code: code ?? 1, stdout }));
  });
}

async function packPluginOnce(pnpm: ResolvedPnpm): Promise<string> {
  const packDir = resolve('.e2e/pack');
  rmSync(packDir, { recursive: true, force: true });
  mkdirSync(packDir, { recursive: true });
  const code = await runChild(pnpm.command, [...pnpm.prefix, 'pack', '--pack-destination', packDir], process.env);
  const tarball = readdirSync(packDir).find((name) => name.endsWith('.tgz'));
  if (code !== 0 || tarball === undefined) throw new Error(`pnpm pack failed with exit code ${code}`);
  return join(packDir, tarball);
}

function reserveModelPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('failed to reserve mock model port'));
        return;
      }
      server.close((error) => (error === undefined ? resolvePort(address.port) : reject(error)));
    });
  });
}

function mergeEvidence(runDir: string, shardDirs: readonly string[]): void {
  const evidenceTarget = join(runDir, 'evidence');
  for (const [index, shardDir] of shardDirs.entries()) {
    const shardNumber = index + 1;
    const evidenceDir = join(shardDir, 'evidence');
    if (!existsSync(evidenceDir)) continue;
    mkdirSync(evidenceTarget, { recursive: true });
    for (const name of readdirSync(evidenceDir).filter((entry) => entry.endsWith('.json'))) {
      const raw = JSON.parse(readFileSync(join(evidenceDir, name), 'utf8')) as Record<string, unknown>;
      if (typeof raw.screenshot === 'string') {
        const relFromResults = raw.screenshot.replace(/^results\//u, '');
        const sourcePng = join(shardDir, 'results', relFromResults);
        const targetRel = `shard-${shardNumber}/${relFromResults}`;
        const targetPng = join(runDir, 'results', targetRel);
        if (existsSync(sourcePng)) {
          mkdirSync(dirname(targetPng), { recursive: true });
          cpSync(sourcePng, targetPng);
          raw.screenshot = `results/${targetRel}`;
        }
      }
      writeFileSync(join(evidenceTarget, name), JSON.stringify(raw, null, 2), 'utf8');
    }
  }
}

function printMergedSummary(runDir: string): void {
  const reportPath = join(runDir, 'report.json');
  if (!existsSync(reportPath)) return;
  const parsed = JSON.parse(readFileSync(reportPath, 'utf8')) as MergedReport;
  const run = parsed.run;
  if (run === undefined) return;
  const rows = (run.results ?? []).filter((row) => row.selected !== false && row.status !== undefined);
  for (const row of rows) {
    const label = (row.titlePath ?? [row.testId ?? 'unknown']).join(' › ');
    const mark = row.status === 'passed' ? 'PASS' : row.status === 'skipped' ? 'SKIP' : 'FAIL';
    const durationMs = (row.attempts ?? []).reduce((sum, attempt) => sum + (attempt.durationMs ?? 0), 0);
    console.log(`${mark} ${label} (${durationMs} ms)`);
  }
  const summary = run.summary ?? {};
  console.log(
    `Merged E2E: ${summary.selected ?? rows.length} selected, ${summary.passed ?? 0} passed, ${summary.failed ?? 0} failed, ${summary.skipped ?? 0} skipped in ${run.durationMs ?? 0} ms`,
  );
}

async function preflightSelection(pnpm: ResolvedPnpm, userArgs: string[]): Promise<ListedPair[]> {
  const allowEmpty = userArgs.includes('--changed-since');
  const { listArgs: selectionListArgs } = splitSelectionArgs(userArgs);
  const listArgs = [
    ...pnpm.prefix,
    'exec',
    'e2e',
    'list',
    ...selectionListArgs,
    ...(allowEmpty ? ['--pass-with-no-tests'] : []),
    '--reporter',
    'json',
  ];
  const listed = await captureChild(pnpm.command, listArgs, process.env);
  if (listed.code !== 0) throw Object.assign(new Error('selection preflight failed'), { exitCode: listed.code, reported: true });
  try {
    const parsed = JSON.parse(listed.stdout) as { pairs?: ListedPair[] };
    return parsed.pairs ?? [];
  } catch (error) {
    throw new Error(`无法解析 e2e list 输出：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function combineLogicAndRender(runDir: string, logicDir: string, includeLogic: boolean, junitEnabled: boolean): Promise<void> {
  const reportPath = join(runDir, 'report.json');
  if (!existsSync(reportPath)) return;
  const document = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<string, unknown> & {
    run: NonNullable<MergedReport['run']>;
  };
  if (includeLogic && existsSync(join(logicDir, 'report.json'))) {
    const logicDocument = JSON.parse(readFileSync(join(logicDir, 'report.json'), 'utf8')) as {
      run: NonNullable<MergedReport['run']>;
    };
    const logicResults = logicDocument.run.results ?? [];
    const rewriteAttemptPaths = (attempts: Array<{ durationMs?: number }> | undefined): Array<{ durationMs?: number }> | undefined =>
      Array.isArray(attempts)
        ? attempts.map((attempt) => {
            const row = attempt as { durationMs?: number; artifacts?: Array<{ path?: string }> };
            return {
              ...row,
              artifacts: (row.artifacts ?? []).map((artifact) => ({
                ...artifact,
                ...(artifact.path === undefined ? {} : { path: `logic/${artifact.path}` }),
              })),
            };
          })
        : attempts;
    for (const row of logicResults) {
      const attempts = rewriteAttemptPaths(row.attempts);
      document.run.results?.push(attempts === undefined ? row : { ...row, attempts });
    }
    if (existsSync(join(logicDir, 'results'))) {
      cpSync(join(logicDir, 'results'), join(runDir, 'results', 'logic'), { recursive: true });
    }
    document.run.serialGroups = [...(document.run.serialGroups ?? []), ...(logicDocument.run.serialGroups ?? [])];
    document.run.errors = [...(document.run.errors ?? []), ...(logicDocument.run.errors ?? [])];
    const lSummary = logicDocument.run.summary ?? {};
    const mSummary = document.run.summary ?? {};
    document.run.summary = {
      ...mSummary,
      ...(lSummary.selected === undefined ? {} : { selected: (mSummary.selected ?? 0) + lSummary.selected }),
      ...(lSummary.executed === undefined ? {} : { executed: (mSummary.executed ?? 0) + lSummary.executed }),
      ...(lSummary.passed === undefined ? {} : { passed: (mSummary.passed ?? 0) + lSummary.passed }),
      ...(lSummary.failed === undefined ? {} : { failed: (mSummary.failed ?? 0) + lSummary.failed }),
      ...(lSummary.interrupted === undefined ? {} : { interrupted: (mSummary.interrupted ?? 0) + lSummary.interrupted }),
      ...(lSummary.flaky === undefined ? {} : { flaky: (mSummary.flaky ?? 0) + lSummary.flaky }),
      ...(lSummary.skipped === undefined ? {} : { skipped: (mSummary.skipped ?? 0) + lSummary.skipped }),
    };
    const logicFinishedAt = Date.parse(logicDocument.run.finishedAt ?? '');
    const mergedFinishedAt = Date.parse(document.run.finishedAt ?? '');
    if (Number.isFinite(logicFinishedAt) && (!Number.isFinite(mergedFinishedAt) || logicFinishedAt > mergedFinishedAt)) {
      document.run.finishedAt = logicDocument.run.finishedAt;
      document.run.durationMs = logicFinishedAt - Date.parse(document.run.startedAt ?? '');
    }
    if ((logicDocument.run.exitCode ?? 0) !== 0 && (document.run.exitCode ?? 0) === 0) {
      document.run.exitCode = logicDocument.run.exitCode;
      document.run.status = logicDocument.run.status;
    }
  }
  writeFileSync(reportPath, JSON.stringify(document, null, 2), 'utf8');

  const projectRoot = process.cwd();
  const reporterRun = {
    projectRoot,
    outputDir: runDir,
    artifactsRoot: join(runDir, 'results'),
    reportPath,
    report: document,
    traces: new Map<string, string>(),
    redact: (value: string) => value,
    status: document.run.status ?? 'failed',
    exitCode: document.run.exitCode ?? 0,
  };
  const writeRendered = async (reporter: { name: string; reportFiles?: (run: typeof reporterRun, signal: AbortSignal) => unknown }) => {
    if (reporter.reportFiles === undefined) return;
    const files = await reporter.reportFiles(reporterRun, new AbortController().signal);
    if (!Array.isArray(files)) return;
    for (const file of files) {
      if (file !== null && typeof file === 'object' && 'path' in file && 'content' in file) {
        const target = resolve(projectRoot, String(file.path));
        mkdirSync(dirname(target), { recursive: true });
        const content = (file as { content: string | Uint8Array }).content;
        writeFileSync(target, content, typeof content === 'string' ? 'utf8' : undefined);
      }
    }
  };
  if (junitEnabled) {
    const { junit } = (await import('e2e/reporters')) as unknown as {
      junit: () => { name: string; reportFiles?: (run: typeof reporterRun, signal: AbortSignal) => unknown };
    };
    await writeRendered(junit());
  }
  const { htmlReporter } = (await import('@e2e-dev/html-reporter')) as unknown as {
    htmlReporter: () => { name: string; reportFiles?: (run: typeof reporterRun, signal: AbortSignal) => unknown };
  };
  await writeRendered(htmlReporter());
}

async function runLogicOnlySet(pnpm: ResolvedPnpm, args: string[], shardWorkers: number, outputDir: string): Promise<number> {
  rmSync(outputDir, { recursive: true, force: true });
  const logicArgs = [...args, '--target', 'logic', '--workers', String(shardWorkers), '--output', outputDir, '--reporter', 'junit'];
  return runChild(pnpm.command, [...pnpm.prefix, 'exec', 'e2e', 'run', ...logicArgs], process.env, 'logic');
}

async function runSharded(
  pnpm: ResolvedPnpm,
  userArgs: string[],
  shardWorkers: number,
  covDir: string,
  includeLogic: boolean,
  includeDesktop: boolean,
): Promise<number> {
  const pairs = await preflightSelection(pnpm, userArgs);
  const runnable = pairs.filter((pair) => pair.kind === 'test' && pair.disposition === 'run');
  const logicPairs = includeLogic ? runnable.filter((pair) => pair.target === 'logic') : [];
  const desktopPairs = includeDesktop ? runnable.filter((pair) => pair.target === 'desktop') : [];
  const logicTests = logicPairs.length;
  const desktopTests = desktopPairs.length;
  const shardCount = desktopTests > 0 ? Math.min(shardWorkers, desktopTests) : 0;

  const shardBaseDir = resolve('.e2e/shards');
  const mergedDir = resolve('.e2e/merged');
  const runDir = resolve('.e2e/run');
  const logicDir = resolve('.e2e/logic-output');
  rmSync(shardBaseDir, { recursive: true, force: true });
  rmSync(mergedDir, { recursive: true, force: true });
  rmSync(logicDir, { recursive: true, force: true });
  for (const name of readdirSync(resolve('.e2e')).filter((entry) => /^network-w\d+\.jsonl$/u.test(entry))) {
    rmSync(resolve('.e2e', name), { force: true });
  }

  const junitEnabled = (optionValue(userArgs, '--reporter') ?? '').split(',').includes('junit');
  const tarball = shardCount > 0 ? await packPluginOnce(pnpm) : undefined;
  console.log(`Running ${logicTests} logic tests (parallel) and ${desktopTests} desktop tests across ${shardCount} isolated hosts…`);
  const hosts: IsolatedHost[] = [];
  const modelPorts = await Promise.all(Array.from({ length: shardCount }, () => reserveModelPort()));
  if (tarball !== undefined) {
    const started = await Promise.allSettled(
      Array.from({ length: shardCount }, (_unused, index) =>
        startIsolatedHost({
          slot: index + 1,
          packagePath: tarball,
          networkLogPath: resolve(shardCount === 1 ? '.e2e/network.jsonl' : `.e2e/network-w${index + 1}.jsonl`),
          publicSessionPath: resolve(`.e2e/dsh-session-w${index + 1}.json`),
          modelPort: modelPorts[index],
        }),
      ),
    );
    const startErrors: string[] = [];
    for (const entry of started) {
      if (entry.status === 'fulfilled') hosts.push(entry.value);
      else startErrors.push(entry.reason instanceof Error ? entry.reason.message : String(entry.reason));
    }
    if (startErrors.length > 0) {
      await Promise.allSettled(hosts.map((host) => host.stop()));
      await flushRemainingCoverage(covDir);
      throw new Error(`部分隔离宿主启动失败：\n${startErrors.join('\n')}`);
    }
  }

  let exitCode = 0;
  const shardDirs = Array.from({ length: shardCount }, (_unused, index) => join(shardBaseDir, `s${index + 1}`));
  try {
    mkdirSync(shardBaseDir, { recursive: true });
    const tasks: Array<Promise<number>> = [];
    if (logicTests > 0) {
      tasks.push(
        runLogicOnlySet(pnpm, [...splitSelectionArgs(userArgs).runExtraArgs, ...exactTitlesGrep(logicPairs)], shardWorkers, logicDir),
      );
    }
    shardDirs.forEach((outputDir, index) => {
      const host = hosts[index];
      const networkLogPath = host?.networkLogPath ?? resolve(`.e2e/network-w${index + 1}.jsonl`);
      writeFileSync(networkLogPath, '', 'utf8');
      const shardArgs = [
        ...splitSelectionArgs(userArgs).runExtraArgs,
        ...exactTitlesGrep(desktopPairs),
        '--target',
        'desktop',
        '--shard',
        `${index + 1}/${shardCount}`,
        '--workers',
        '1',
        '--pass-with-no-tests',
        '--output',
        outputDir,
        '--reporter',
        junitEnabled ? 'junit' : 'json',
      ];
      tasks.push(
        runChild(
          pnpm.command,
          [...pnpm.prefix, 'exec', 'e2e', 'run', ...shardArgs],
          {
            ...process.env,
            ...(host === undefined ? {} : { DSH_E2E_ORIGIN: host.origin, DSH_E2E_SESSION_FILE: host.publicSessionPath }),
            DSH_E2E_NETWORK_LOG: networkLogPath,
            MOCK_MODEL_PORT: String(modelPorts[index]),
          },
          `w${index + 1}`,
        ),
      );
    });
    const codes = await Promise.all(tasks);
    const failed = codes.filter((code) => code !== 0);
    if (failed.length > 0) exitCode = failed[0] ?? 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    exitCode = exitCode === 0 ? 1 : exitCode;
  } finally {
    await Promise.allSettled(hosts.map((host) => host.dumpCoverage()));
    const stopped = await Promise.allSettled(hosts.map((host) => host.stop()));
    for (const entry of stopped) {
      if (entry.status === 'rejected') {
        console.error(entry.reason instanceof Error ? entry.reason.message : String(entry.reason));
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    }
    await flushRemainingCoverage(covDir);
  }

  if (shardCount === 0) {
    if (existsSync(join(logicDir, 'report.json'))) {
      rmSync(runDir, { recursive: true, force: true });
      renameSync(logicDir, runDir);
      printMergedSummary(runDir);
      return exitCode;
    }
    if (runnable.length === 0) {
      console.log('Preflight filters selected 0 runnable tests; nothing to execute.');
      return 0;
    }
    return exitCode === 0 ? 1 : exitCode;
  }

  if (shardDirs.every((dir) => existsSync(join(dir, 'report.json')))) {
    let targetMerged = mergedDir;
    if (shardDirs.length === 1) {
      targetMerged = shardDirs[0] ?? mergedDir;
    } else {
      let mergeCode = 1;
      for (let attempt = 0; attempt < (process.platform === 'win32' ? 3 : 1); attempt += 1) {
        mergeCode = await runChild(
          pnpm.command,
          [...pnpm.prefix, 'exec', 'e2e', 'merge-reports', ...shardDirs, '--output', mergedDir, '--reporter', 'junit'],
          process.env,
        );
        if (mergeCode === 0 || existsSync(join(mergedDir, 'report.json'))) break;
      }
      if (mergeCode === 2 || !existsSync(join(mergedDir, 'report.json'))) {
        console.error(`e2e merge-reports failed with exit code ${mergeCode}`);
        if (exitCode === 0) return mergeCode === 0 ? 1 : mergeCode;
        return exitCode;
      }
    }
    mergeEvidence(targetMerged, shardDirs);
    await combineLogicAndRender(targetMerged, logicDir, logicTests > 0, junitEnabled);
    rmSync(runDir, { recursive: true, force: true });
    renameSync(targetMerged, runDir);
    printMergedSummary(runDir);
  } else if (exitCode === 0) {
    exitCode = 1;
  }
  return exitCode;
}

const rawUserArgs = process.argv.slice(2);
const userArgs = rawUserArgs.filter((arg) => arg !== '--no-coverage-gate');
const targets = requestedTargets(userArgs);
const logicOnly = targets.length > 0 && targets.every((target) => target === 'logic');
const includeDesktop = targets.length === 0 || targets.includes('desktop');
const covDir = resolve('.e2e/coverage');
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
mkdirSync(covDir, { recursive: true });
mkdirSync('.e2e', { recursive: true });

if (process.env.CI === 'true' || process.env.DSH_E2E_NETWORK_FIXTURE === '1' || logicOnly) {
  process.env.DSH_E2E_NETWORK_FIXTURE = '1';
  const fixtureUrl = pathToFileURL(resolve('tests/support/network-fixture.mjs')).href;
  const probeUrl = pathToFileURL(resolve('scripts/coverage-probe.mjs')).href;
  process.env.DSH_E2E_HOST_NODE_OPTIONS = `--import ${fixtureUrl} --import ${probeUrl}`;
}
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
process.env.DSH_E2E_REPO_ROOT = process.cwd();
process.env.NODE_V8_COVERAGE = covDir;
process.env.DSH_E2E_NETWORK_LOG = defaultDesktopNetworkLogPath;

let exitCode = 0;
const pnpm = await resolvePnpm();
if (pnpm === undefined) throw new Error('pnpm is required to run e2e');

try {
  if (logicOnly || isPassthrough) {
    const env = logicOnly ? { ...process.env, DSH_E2E_NETWORK_LOG: logicNetworkLogPath } : process.env;
    exitCode = await runChild(pnpm.command, [...pnpm.prefix, 'exec', 'e2e', 'run', ...logicWorkerArgs, ...userArgs], env);
  } else if (shardWorkers === 1) {
    const tarball = await packPluginOnce(pnpm);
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
        logicPromise = runLogicOnlySet(pnpm, userArgs, shardWorkers, resolve('.e2e/logic-output'));
      }
      exitCode = await runChild(
        pnpm.command,
        [
          ...pnpm.prefix,
          'exec',
          'e2e',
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
          ...process.env,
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
    exitCode = await runSharded(pnpm, userArgs, shardWorkers, covDir, targets.length === 0 || targets.includes('logic'), includeDesktop);
  }
} catch (error) {
  if (error !== null && typeof error === 'object' && 'reported' in error && error.reported === true && 'exitCode' in error) {
    exitCode = typeof error.exitCode === 'number' ? error.exitCode : 2;
  } else {
    console.error(error instanceof Error ? error.message : String(error));
    exitCode = 1;
  }
}

if (!isPassthrough && process.env.DSH_E2E_NETWORK_FIXTURE === '1') {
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
