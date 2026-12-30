#!/usr/bin/env node

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COVERAGE_THRESHOLDS } from '../config/coverage.ts';
import {
  coverageScopeOf,
  discoverScopeFiles,
  getArtifactSources,
  getCompiledSource,
  isSkippableSourceLine,
  metricFromCounts,
  sourceSpanAt,
  staticFileSummary,
} from './coverage-source.ts';
import type { ArtifactSource, CoverageScope, FileSummary, MetricSummary } from './coverage-source.ts';
import { compareThresholds } from './coverage-ratchet.ts';
import { acceptsCoverage, mergedHit } from './e2e-ci-policy.ts';

export type { FileSummary, MetricSummary } from './coverage-source.ts';

interface CoverageRange {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly count: number;
}

interface FunctionCoverage {
  readonly functionName: string;
  readonly ranges: ReadonlyArray<CoverageRange>;
}

interface ScriptCoverage {
  readonly url: string;
  readonly functions: ReadonlyArray<FunctionCoverage>;
}

interface Acc {
  execLines: Set<number>;
  lineHits: Map<number, number>;
  fnHits: Map<string, number>;
  brHits: Map<string, number>;
  tsBranchKeys: Set<string>;
}

export interface CoverageResult {
  readonly summary: Record<string, FileSummary>;
  readonly total: FileSummary;
  readonly filesFound: number;
  readonly allSummary: Record<string, FileSummary>;
}

function emptyAcc(): Acc {
  return { execLines: new Set(), lineHits: new Map(), fnHits: new Map(), brHits: new Map(), tsBranchKeys: new Set() };
}

function summarizeAcc(rec: Acc): FileSummary {
  if (rec.tsBranchKeys.size > 0) {
    for (const key of [...rec.brHits.keys()]) if (!rec.tsBranchKeys.has(key)) rec.brHits.delete(key);
  }
  return {
    lines: metricFromCounts([...rec.execLines].sort((a, b) => a - b).map((line) => rec.lineHits.get(line) ?? 0)),
    functions: metricFromCounts([...rec.fnHits.values()]),
    branches: metricFromCounts([...rec.brHits.values()]),
  };
}

function innermostCount(ranges: readonly CoverageRange[], offset: number): number | null {
  let bestSpan = Number.POSITIVE_INFINITY;
  let count: number | null = null;
  for (const r of ranges) {
    if (r.startOffset <= offset && offset < r.endOffset) {
      const span = r.endOffset - r.startOffset;
      if (span < bestSpan) {
        bestSpan = span;
        count = r.count;
      }
    }
  }
  return count;
}

function* readCoverageDir(coverageDir: string): Generator<ScriptCoverage[]> {
  const covFiles = existsSync(coverageDir)
    ? readdirSync(coverageDir)
        .filter((name) => name.endsWith('.json') && name !== 'summary.json')
        .sort()
    : [];

  for (const name of covFiles) {
    const parsed = JSON.parse(readFileSync(join(coverageDir, name), 'utf8')) as { result?: ScriptCoverage[] };
    if (!Array.isArray(parsed.result)) throw new Error('Invalid V8 coverage file ' + name);
    yield parsed.result;
  }
}

function localPath(url: string, root: string, prefix: string, suffix: string): { abs: string; rel: string } | undefined {
  if (!url.startsWith('file://')) return undefined;
  try {
    const abs = resolve(fileURLToPath(url));
    const rel = relative(root, abs).replaceAll('\\', '/');
    if (!rel.startsWith(prefix) || !rel.endsWith(suffix)) return undefined;
    return { abs, rel };
  } catch {
    return undefined;
  }
}

function recordScript(acc: Map<string, Acc>, script: ScriptCoverage, source: ArtifactSource, compiledLength: number, isTs: boolean): void {
  const rec = acc.get(source.rel) ?? emptyAcc();
  acc.set(source.rel, rec);
  const allRanges = script.functions.flatMap((fn) => fn.ranges);
  const lineCounts = new Map<number, number>();
  for (const sp of source.spans) {
    const raw = source.rawLines[sp.origLine] ?? '';
    if (isSkippableSourceLine(raw)) continue;
    const genMid = Math.floor((sp.gs + sp.ge) / 2);
    if (genMid >= compiledLength) continue;
    const count = innermostCount(allRanges, genMid);
    if (count === null) continue;
    lineCounts.set(sp.origLine, Math.max(lineCounts.get(sp.origLine) ?? 0, count));
  }
  for (const [lineIndex, count] of lineCounts) {
    const line = lineIndex + 1;
    rec.execLines.add(line);
    rec.lineHits.set(line, Math.max(rec.lineHits.get(line) ?? 0, count > 0 ? 1 : 0));
  }
  for (const fn of script.functions) {
    const r0 = fn.ranges[0];
    if (!r0 || (fn.ranges.length === 1 && r0.startOffset === 0)) continue;
    const sp = sourceSpanAt(source.spans, r0.startOffset);
    const line = sp === undefined ? 0 : sp.origLine + 1;
    if (!line || isSkippableSourceLine(source.rawLines[line - 1] ?? '')) continue;
    const key = `${line}:${fn.functionName || 'anonymous'}`;
    rec.fnHits.set(key, Math.max(rec.fnHits.get(key) ?? 0, r0.count > 0 ? 1 : 0));
    if (fn.ranges.length <= 1) continue;
    for (const range of fn.ranges.slice(1)) {
      if (range.endOffset - range.startOffset < 4) continue;
      const branchSpan = sourceSpanAt(source.spans, range.startOffset);
      const branchKey = branchSpan === undefined ? `${line}:0` : `${branchSpan.origOffset}`;
      if (isTs) rec.tsBranchKeys.add(branchKey);
      rec.brHits.set(branchKey, Math.max(rec.brHits.get(branchKey) ?? 0, range.count > 0 ? 1 : 0));
    }
  }
}

function combineSummary(files: Record<string, FileSummary>): FileSummary {
  const values = Object.values(files);
  const combine = (pick: (file: FileSummary) => MetricSummary): MetricSummary => {
    const covered = values.reduce((sum, file) => sum + pick(file).covered, 0);
    const total = values.reduce((sum, file) => sum + pick(file).total, 0);
    return { pct: total === 0 ? 0 : Number(((covered / total) * 100).toFixed(2)), covered, total };
  };
  return {
    lines: combine((file) => file.lines),
    functions: combine((file) => file.functions),
    branches: combine((file) => file.branches),
  };
}

export type CoverageSnapshot = { path: string; head: string; digest: string; number: number };

export async function collectCoverageSummary(
  root: string,
  coverageDir: string,
  extraDirs: readonly string[] = [],
  snapshot?: CoverageSnapshot,
): Promise<CoverageResult> {
  const acc = new Map<string, Acc>();
  const dirs = [coverageDir, ...extraDirs];
  const artifacts = new Map<string, ArtifactSource[]>();
  let filesFound = 0;
  for (const dir of dirs)
    for (const scripts of readCoverageDir(dir)) {
      filesFound++;
      for (const script of scripts) {
        const sourcePath = localPath(script.url, root, 'src/', '.ts');
        if (sourcePath && coverageScopeOf(sourcePath.rel) !== undefined && existsSync(sourcePath.abs)) {
          const source = getCompiledSource(sourcePath.abs);
          recordScript(acc, script, { ...source, rel: sourcePath.rel, abs: sourcePath.abs }, source.compiledLength, true);
          continue;
        }
        const artifact = localPath(script.url, root, 'dist/', '.js');
        if (!artifact) continue;
        const sources = artifacts.get(artifact.abs) ?? getArtifactSources(root, artifact.abs);
        artifacts.set(artifact.abs, sources);
        for (const source of sources) {
          if (artifact.rel === 'dist/client.js' && coverageScopeOf(source.rel) !== 'client') continue;
          recordScript(acc, script, source, source.compiledLength, false);
        }
      }
    }
  if (snapshot) {
    const sources = [...acc].map(([file, hits]) => ({
      file,
      lines: [...hits.lineHits],
      functions: [...hits.fnHits],
      branches: [...hits.brHits],
      tsBranches: [...hits.tsBranchKeys],
    }));
    const { path, head, digest, number } = snapshot;
    writeFileSync(path, JSON.stringify({ head, digest, number, filesFound, sources }));
  }
  return summarizeCoverage(root, acc, filesFound);
}

function mergeHits<K extends number | string>(target: Map<K, number>, entries: unknown, valid: (key: unknown) => key is K) {
  if (!Array.isArray(entries)) throw new Error('Missing coverage hits');
  for (const pair of entries) {
    if (!Array.isArray(pair) || pair.length !== 2 || !valid(pair[0]) || (pair[1] !== 0 && pair[1] !== 1))
      throw new Error('Invalid coverage hit');
    target.set(pair[0], mergedHit(target.get(pair[0]) ?? 0, pair[1]));
  }
}

export function mergeCoverageSnapshots(root: string, snapshots: readonly CoverageSnapshot[]): CoverageResult {
  const allowed = new Set(Object.values(discoverScopeFiles(root)).flat());
  const acc = new Map<string, Acc>();
  const line = (key: unknown): key is number => typeof key === 'number' && Number.isSafeInteger(key) && key > 0;
  const symbol = (key: unknown): key is string => typeof key === 'string' && key.length > 0;
  let filesFound = 0;
  for (const snapshot of snapshots) {
    const part = JSON.parse(readFileSync(snapshot.path, 'utf8'));
    if (!acceptsCoverage(part.head === snapshot.head, part.digest === snapshot.digest, part.number === snapshot.number))
      throw new Error('Mismatched coverage snapshot');
    if (!line(part.filesFound) || !Array.isArray(part.sources)) throw new Error('Invalid coverage snapshot');
    filesFound += part.filesFound;
    for (const row of part.sources) {
      if (!allowed.has(row.file) || !Array.isArray(row.tsBranches)) throw new Error('Invalid coverage source');
      const record = acc.get(row.file) ?? emptyAcc();
      mergeHits(record.lineHits, row.lines, line);
      mergeHits(record.fnHits, row.functions, symbol);
      mergeHits(record.brHits, row.branches, symbol);
      for (const index of record.lineHits.keys()) record.execLines.add(index);
      for (const key of row.tsBranches) {
        if (!symbol(key) || !record.brHits.has(key)) throw new Error('Unknown TypeScript branch');
        record.tsBranchKeys.add(key);
      }
      acc.set(row.file, record);
    }
  }
  if (!filesFound) throw new Error('Missing coverage snapshots');
  return summarizeCoverage(root, acc, filesFound);
}

function summarizeCoverage(root: string, acc: Map<string, Acc>, filesFound: number): CoverageResult {
  for (const files of Object.values(discoverScopeFiles(root))) {
    for (const rel of files) if (!acc.has(rel)) acc.set(rel, emptyAcc());
  }
  const allSummary: Record<string, FileSummary> = {};
  for (const [rel, rec] of [...acc.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const observed = summarizeAcc(rec);
    if (observed.lines.total > 0 || observed.functions.total > 0 || observed.branches.total > 0) {
      allSummary[rel] = observed;
      continue;
    }
    allSummary[rel] = staticFileSummary(resolve(root, rel));
  }
  const summary = Object.fromEntries(Object.entries(allSummary).filter(([rel]) => coverageScopeOf(rel) === 'server'));
  return { summary, total: combineSummary(summary), filesFound, allSummary };
}

function scopeTotal(summary: Record<string, FileSummary>, scope: CoverageScope): FileSummary {
  return combineSummary(Object.fromEntries(Object.entries(summary).filter(([rel]) => coverageScopeOf(rel) === scope)));
}

function thresholdProblems(label: string, total: FileSummary, target: { lines: number; branches: number; functions?: number }): string[] {
  const problems: string[] = [];
  if (total.lines.total === 0) problems.push(`${label}没有可统计的覆盖率样本`);
  if (total.lines.pct < target.lines) problems.push(`${label}行覆盖率 ${total.lines.pct}% 低于门槛 ${target.lines}%`);
  if (total.branches.pct < target.branches) problems.push(`${label}分支覆盖率 ${total.branches.pct}% 低于门槛 ${target.branches}%`);
  if (target.functions !== undefined && total.functions.pct < target.functions) {
    problems.push(`${label}函数覆盖率 ${total.functions.pct}% 低于门槛 ${target.functions}%`);
  }
  return problems;
}

export function coverageThresholdProblems(
  summary: Record<string, FileSummary>,
  total: FileSummary,
  allSummary: Record<string, FileSummary> = summary,
): string[] {
  const problems = thresholdProblems('全局', total, COVERAGE_THRESHOLDS.global);
  for (const [file, target] of Object.entries(COVERAGE_THRESHOLDS.critical)) {
    const entry = summary[file];
    if (!entry) {
      problems.push(`关键安全模块 ${file} 没有出现在覆盖率报告中`);
      continue;
    }
    if (entry.lines.pct < target.lines) problems.push(`${file} 行覆盖率 ${entry.lines.pct}% 低于门槛 ${target.lines}%`);
    if (entry.branches.pct < target.branches) problems.push(`${file} 分支覆盖率 ${entry.branches.pct}% 低于门槛 ${target.branches}%`);
  }
  const entryTarget = (COVERAGE_THRESHOLDS as { entry?: { lines: number; branches: number; functions?: number } }).entry;
  const clientTarget = (COVERAGE_THRESHOLDS as { client?: { lines: number; branches: number; functions?: number } }).client;
  if (entryTarget !== undefined) problems.push(...thresholdProblems('入口', scopeTotal(allSummary, 'entry'), entryTarget));
  if (clientTarget !== undefined) problems.push(...thresholdProblems('客户端', scopeTotal(allSummary, 'client'), clientTarget));
  return problems;
}

export function writeCoverageReports(coverageDir: string, result: CoverageResult): void {
  const scopeFiles = (scope: CoverageScope) =>
    Object.fromEntries(Object.entries(result.allSummary).filter(([rel]) => coverageScopeOf(rel) === scope));
  const scopes = {
    server: { total: result.total, files: scopeFiles('server') },
    entry: { total: combineSummary(scopeFiles('entry')), files: scopeFiles('entry') },
    client: { total: combineSummary(scopeFiles('client')), files: scopeFiles('client') },
  };
  mkdirSync(coverageDir, { recursive: true });
  mkdirSync(join(coverageDir, 'reports'), { recursive: true });
  writeFileSync(join(coverageDir, 'summary.json'), JSON.stringify({ total: result.total, files: result.summary, scopes }, null, 2), 'utf8');
  for (const [name, report] of Object.entries(scopes)) {
    const values = Object.entries(report.total).map(([label, metric]) => label + ' ' + (metric.total ? metric.pct + '%' : 'N/A'));
    console.log(name + ' | ' + values.join(' | '));
    writeFileSync(join(coverageDir, 'reports', `${name}.json`), JSON.stringify(report, null, 2), 'utf8');
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain && process.argv[2] === '--compare-thresholds') {
  try {
    await compareThresholds(process.argv[3], process.argv[4]);
    console.log('Coverage ratchet passed');
  } catch (error) {
    console.error(`Coverage ratchet failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
} else if (isMain) {
  const covDir = resolve('.e2e/coverage');
  const result = await collectCoverageSummary(process.cwd(), covDir, [resolve('.e2e/coverage-client')]);
  writeCoverageReports(covDir, result);
  console.log(
    `Coverage files ingested: ${result.filesFound}, tracked src files: ${Object.keys(result.summary).length}\n` +
      `Lines ${result.total.lines.pct}% | Branches ${result.total.branches.pct}% | Functions ${result.total.functions.pct}%`,
  );
  const problems = coverageThresholdProblems(result.summary, result.total, result.allSummary);
  if (problems.length > 0) {
    console.error(`Coverage gate failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  }
}
