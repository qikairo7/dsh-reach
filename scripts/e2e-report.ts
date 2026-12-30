import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export type MergedReport = {
  run?: {
    status?: string;
    exitCode?: number;
    durationMs?: number;
    startedAt?: string;
    finishedAt?: string;
    usage?: Record<string, number>;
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

export function mergeEvidence(runDir: string, shardDirs: readonly string[]): void {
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

export function printMergedSummary(runDir: string): void {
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

function mergeUsage(usage: Record<string, number> | undefined, incoming: Record<string, number> | undefined) {
  if (!usage || !incoming) throw new Error('Missing E2E usage');
  for (const [key, value] of Object.entries(incoming)) {
    if (!Object.hasOwn(usage, key)) {
      if (key !== 'modelCachedTokens' && key !== 'estimatedCostUsd') throw new Error('Unknown E2E usage field');
      usage[key] = value;
    } else if (key !== 'discoveredResults') {
      const total = key.startsWith('max') ? Math.max(usage[key], value) : usage[key] + value;
      if (!Number.isFinite(total)) throw new Error('Invalid E2E usage total');
      usage[key] = total;
    }
  }
}

function reconcileDiscovery(run: NonNullable<MergedReport['run']>) {
  if (!run.results || !run.summary || !run.usage) throw new Error('Missing E2E discovery data');
  const seen = new Set(run.results.filter((row) => row.selected).map((row) => row.testId));
  run.results = run.results.filter((row) => {
    if (row.selected) return true;
    if (seen.has(row.testId)) return false;
    seen.add(row.testId);
    return true;
  });
  run.summary.discovered = run.results.length;
  run.usage.discoveredResults = run.results.length;
}

export async function combineLogicAndRender(
  runDir: string,
  logic: string | readonly string[],
  includeLogic: boolean,
  junitEnabled: boolean,
  partNumbers?: readonly number[],
): Promise<void> {
  const reportPath = join(runDir, 'report.json');
  if (!existsSync(reportPath)) return;
  const document = JSON.parse(readFileSync(reportPath, 'utf8')) as Record<string, unknown> & {
    run: NonNullable<MergedReport['run']>;
  };
  const directories = typeof logic === 'string' ? [logic] : logic;
  if (
    partNumbers !== undefined &&
    (partNumbers.length !== directories.length || partNumbers.some((value) => !Number.isSafeInteger(value) || value < 1))
  )
    throw new Error('Invalid E2E partition numbers');
  for (const [index, logicDir] of directories.entries()) {
    if (!includeLogic || !existsSync(join(logicDir, 'report.json'))) continue;
    const folder = typeof logic === 'string' ? 'logic' : 'part-' + (partNumbers?.[index] ?? index + 2);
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
                ...(artifact.path === undefined ? {} : { path: `${folder}/${artifact.path}` }),
              })),
            };
          })
        : attempts;
    for (const row of logicResults) {
      const attempts = rewriteAttemptPaths(row.attempts);
      document.run.results?.push(attempts === undefined ? row : { ...row, attempts });
    }
    if (existsSync(join(logicDir, 'results'))) {
      cpSync(join(logicDir, 'results'), join(runDir, 'results', folder), { recursive: true });
    }
    if (typeof logic !== 'string') {
      const evidence = join(logicDir, 'evidence');
      if (existsSync(evidence)) {
        mkdirSync(join(runDir, 'evidence'), { recursive: true });
        for (const name of readdirSync(evidence).filter((value) => value.endsWith('.json'))) {
          const entry = JSON.parse(readFileSync(join(evidence, name), 'utf8'));
          if (typeof entry.screenshot === 'string')
            entry.screenshot = 'results/' + folder + '/' + entry.screenshot.replace(/^results\//u, '');
          writeFileSync(join(runDir, 'evidence', folder + '-' + name), JSON.stringify(entry));
        }
      }
      mergeUsage(document.run.usage, logicDocument.run.usage);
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
    const logicStartedAt = Date.parse(logicDocument.run.startedAt ?? '');
    if (logicStartedAt < Date.parse(document.run.startedAt ?? '')) document.run.startedAt = logicDocument.run.startedAt;
    const logicFinishedAt = Date.parse(logicDocument.run.finishedAt ?? '');
    const mergedFinishedAt = Date.parse(document.run.finishedAt ?? '');
    if (Number.isFinite(logicFinishedAt) && (!Number.isFinite(mergedFinishedAt) || logicFinishedAt > mergedFinishedAt)) {
      document.run.finishedAt = logicDocument.run.finishedAt;
    }
    document.run.durationMs = Date.parse(document.run.finishedAt ?? '') - Date.parse(document.run.startedAt ?? '');
    if ((logicDocument.run.exitCode ?? 0) !== 0 && (document.run.exitCode ?? 0) === 0) {
      document.run.exitCode = logicDocument.run.exitCode;
      document.run.status = logicDocument.run.status;
    }
  }
  if (typeof logic !== 'string') reconcileDiscovery(document.run);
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
