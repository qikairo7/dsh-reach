#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decodedMappings, TraceMap } from '@jridgewell/trace-mapping';
import { COVERAGE_THRESHOLDS } from '../config/coverage.ts';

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

interface SourceSpan {
  readonly gs: number;
  readonly ge: number;
  readonly origLine: number;
  readonly origOffset: number;
}

export interface MetricSummary {
  readonly pct: number;
  readonly covered: number;
  readonly total: number;
}

export interface FileSummary {
  readonly lines: MetricSummary;
  readonly functions: MetricSummary;
  readonly branches: MetricSummary;
}

const requireModule = createRequire(import.meta.url);
const e2eTsFile = join(dirname(requireModule.resolve('e2e')), 'config', 'typescript.js');
const e2eTypeScriptModule = (await import(pathToFileURL(e2eTsFile).href)) as {
  compileTypeScript: (
    file: string,
    source: string,
    kind: { lang: string; format: string },
    compilerOptions: Record<string, unknown>,
  ) => string;
};

const tsconfig = JSON.parse(readFileSync(new URL('../tsconfig.json', import.meta.url), 'utf8')) as {
  compilerOptions?: Record<string, unknown>;
};
const compilerOptions = tsconfig.compilerOptions ?? {};

function lineOffsets(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

function metricFromCounts(counts: readonly number[]): MetricSummary {
  const covered = counts.filter((count) => count > 0).length;
  const total = counts.length;
  return { pct: total === 0 ? 100 : Number(((covered / total) * 100).toFixed(2)), covered, total };
}

function isSkippableSourceLine(raw: string): boolean {
  const t = raw.trim();
  return !t || /^(?:import|export\s+type|type|interface)\b/u.test(t) || /^[{});,]*$/u.test(t) || t.startsWith('//');
}

export function isCoverageTrackedSource(relPath: string): boolean {
  const p = relPath.replaceAll('\\', '/');
  return p.startsWith('src/') && p.endsWith('.ts') && !p.includes('/client/') && p !== 'src/index.ts';
}

function buildSourceSpans(compiledCode: string, mapJson: object, srcText: string): SourceSpan[] {
  const gOff = lineOffsets(compiledCode);
  const sOff = lineOffsets(srcText);
  const srcLines = srcText.split(/\r?\n/u);
  const decoded = decodedMappings(new TraceMap(mapJson as ConstructorParameters<typeof TraceMap>[0]));
  const segs: Array<{ genStart: number; origStart: number; origLine: number }> = [];
  for (let line = 0; line < decoded.length; line += 1) {
    for (const seg of decoded[line] ?? []) {
      if (seg.length < 4 || seg[1] !== 0) continue;
      const origLine = seg[2] ?? 0;
      if (origLine >= srcLines.length) continue;
      segs.push({
        genStart: (gOff[line] ?? 0) + (seg[0] ?? 0),
        origStart: (sOff[origLine] ?? 0) + (seg[3] ?? 0),
        origLine,
      });
    }
  }
  segs.sort((a, b) => a.genStart - b.genStart);
  const spans: SourceSpan[] = [];
  for (let i = 0; i < segs.length; i += 1) {
    const cur = segs[i];
    const next = segs[i + 1];
    if (!cur) continue;
    const gEnd = next ? next.genStart : compiledCode.length;
    if (gEnd <= cur.genStart) continue;
    spans.push({ gs: cur.genStart, ge: gEnd, origLine: cur.origLine, origOffset: cur.origStart });
  }
  return spans;
}

function sourceOffsetAt(spans: readonly SourceSpan[], genOffset: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sp = spans[mid];
    if (sp === undefined) break;
    if (sp.gs <= genOffset) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const sp = best >= 0 ? spans[best] : undefined;
  return sp === undefined || genOffset >= sp.ge ? -1 : sp.origOffset;
}

const tsCache = new Map<string, { spans: SourceSpan[]; rawLines: string[]; compiledLength: number }>();

function getTsSpans(absTs: string): { spans: SourceSpan[]; rawLines: string[]; compiledLength: number } {
  const key = resolve(absTs);
  const cached = tsCache.get(key);
  if (cached) return cached;
  const src = readFileSync(key, 'utf8');
  const withInline = e2eTypeScriptModule.compileTypeScript(key, src, { lang: 'ts', format: 'module' }, compilerOptions);
  const marker = '\n//# sourceMappingURL=data:application/json;base64,';
  const idx = withInline.lastIndexOf(marker);
  if (idx < 0) throw new Error(`missing inline source map for ${key}`);
  const code = withInline.slice(0, idx);
  const map = JSON.parse(Buffer.from(withInline.slice(idx + marker.length).trim(), 'base64').toString('utf8')) as object;
  const value = { spans: buildSourceSpans(code, map, src), rawLines: src.split(/\r?\n/u), compiledLength: code.length };
  tsCache.set(key, value);
  return value;
}

const distSpanCache = new Map<string, { spans: SourceSpan[]; rawLines: string[] }>();

function getDistSpans(relJs: string): { absJs: string; absSrc: string; spans: SourceSpan[]; rawLines: string[] } | undefined {
  const absJs = resolve(relJs);
  const mapPath = `${absJs}.map`;
  if (!existsSync(absJs) || !existsSync(mapPath)) return undefined;
  const cached = distSpanCache.get(absJs);
  const map = JSON.parse(readFileSync(mapPath, 'utf8')) as { sources?: string[] };
  const sourceRel = map.sources?.[0];
  if (!sourceRel) return undefined;
  const absSrc = resolve(dirname(absJs), sourceRel);
  const rel = relative(process.cwd(), absSrc).replaceAll('\\', '/');
  if (!isCoverageTrackedSource(rel) || !existsSync(absSrc)) return undefined;
  if (cached) return { absJs, absSrc, ...cached };
  const rawLines = readFileSync(absSrc, 'utf8').split(/\r?\n/u);
  const spans = buildSourceSpans(readFileSync(absJs, 'utf8'), map, rawLines.join('\n'));
  distSpanCache.set(absJs, { spans, rawLines });
  return { absJs, absSrc, spans, rawLines };
}

function localDistRel(url: string, root: string): string | undefined {
  if (!url.startsWith('file://') || !url.endsWith('.js')) return undefined;
  try {
    const norm = resolve(fileURLToPath(url)).replaceAll('\\', '/');
    const rootNorm = root.replaceAll('\\', '/');
    const marker = '/@qikairo7/dsh-reach/dist/';
    const pkgIdx = norm.lastIndexOf(marker);
    if (pkgIdx >= 0) return `dist/${norm.slice(pkgIdx + marker.length)}`;
    if (norm.startsWith(`${rootNorm}/dist/`)) return norm.slice(rootNorm.length + 1);
    return undefined;
  } catch {
    return undefined;
  }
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

export async function collectCoverageSummary(
  root: string,
  coverageDir: string,
): Promise<{ summary: Record<string, FileSummary>; total: FileSummary; filesFound: number }> {
  const covFiles = existsSync(coverageDir)
    ? readdirSync(coverageDir)
        .filter((name) => name.endsWith('.json') && name !== 'summary.json')
        .sort()
    : [];
  interface Acc {
    execLines: Set<number>;
    lineHits: Map<number, number>;
    fnHits: Map<string, number>;
    brHits: Map<string, number>;
    tsBranchKeys: Set<string>;
  }
  const acc = new Map<string, Acc>();

  for (const name of covFiles) {
    let parsed: { result?: ScriptCoverage[] };
    try {
      parsed = JSON.parse(readFileSync(join(coverageDir, name), 'utf8')) as { result?: ScriptCoverage[] };
    } catch {
      continue;
    }
    if (!Array.isArray(parsed.result)) continue;
    for (const script of parsed.result) {
      if (!script.url.startsWith('file://')) continue;
      let rel = '';
      let spans: SourceSpan[] = [];
      let rawLines: string[] = [];
      let compiledLength = 0;
      let isTsScript = false;
      try {
        const norm = resolve(fileURLToPath(script.url)).replaceAll('\\', '/');
        const rootNorm = root.replaceAll('\\', '/');
        isTsScript = norm.startsWith(`${rootNorm}/src/`) && norm.endsWith('.ts');
        if (isTsScript) {
          rel = relative(root, resolve(fileURLToPath(script.url))).replaceAll('\\', '/');
          if (!isCoverageTrackedSource(rel)) continue;
          const info = getTsSpans(resolve(fileURLToPath(script.url)));
          spans = info.spans;
          rawLines = info.rawLines;
          compiledLength = info.compiledLength;
        } else {
          const relJs = localDistRel(script.url, root);
          if (!relJs) continue;
          const dist = getDistSpans(relJs);
          if (!dist) continue;
          rel = relative(root, dist.absSrc).replaceAll('\\', '/');
          spans = dist.spans;
          rawLines = dist.rawLines;
          compiledLength = readFileSync(dist.absJs, 'utf8').length;
        }
      } catch {
        continue;
      }
      if (!acc.has(rel))
        acc.set(rel, { execLines: new Set(), lineHits: new Map(), fnHits: new Map(), brHits: new Map(), tsBranchKeys: new Set() });
      const rec = acc.get(rel);
      if (!rec) continue;

      const allRanges = script.functions.flatMap((fn) => fn.ranges);
      const lineCountGen = new Map<number, number>();
      for (const sp of spans) {
        const raw = rawLines[sp.origLine] ?? '';
        if (isSkippableSourceLine(raw)) continue;
        const genMid = Math.floor((sp.gs + sp.ge) / 2);
        if (genMid >= compiledLength) continue;
        const c = innermostCount(allRanges, genMid);
        if (c === null) continue;
        lineCountGen.set(sp.origLine, Math.max(lineCountGen.get(sp.origLine) ?? 0, c));
      }
      for (const [lineIdx, c] of lineCountGen) {
        const line = lineIdx + 1;
        rec.execLines.add(line);
        rec.lineHits.set(line, Math.max(rec.lineHits.get(line) ?? 0, c > 0 ? 1 : 0));
      }

      const origLineOfGen = (genOff: number): number => {
        for (const sp of spans) if (sp.gs <= genOff && genOff < sp.ge) return sp.origLine + 1;
        return 0;
      };
      for (const fn of script.functions) {
        const r0 = fn.ranges[0];
        if (!r0 || (fn.ranges.length === 1 && r0.startOffset === 0)) continue;
        const ln = origLineOfGen(r0.startOffset);
        if (!ln || isSkippableSourceLine(rawLines[ln - 1] ?? '')) continue;
        const fk = `${ln}:${fn.functionName || 'anonymous'}`;
        rec.fnHits.set(fk, Math.max(rec.fnHits.get(fk) ?? 0, r0.count > 0 ? 1 : 0));
        if (fn.ranges.length <= 1) continue;
        for (const r of fn.ranges.slice(1)) {
          if (r.endOffset - r.startOffset < 4) continue;
          const origStart = sourceOffsetAt(spans, r.startOffset);
          const bkey = origStart >= 0 ? `${origStart}` : `${ln}:0`;
          if (isTsScript) rec.tsBranchKeys.add(bkey);
          rec.brHits.set(bkey, Math.max(rec.brHits.get(bkey) ?? 0, r.count > 0 ? 1 : 0));
        }
      }
    }
  }

  for (const rec of acc.values()) {
    if (rec.tsBranchKeys.size === 0) continue;
    for (const bkey of [...rec.brHits.keys()]) {
      if (!rec.tsBranchKeys.has(bkey)) rec.brHits.delete(bkey);
    }
  }

  const summary: Record<string, FileSummary> = {};
  for (const [rel, rec] of [...acc.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const lineCounts = [...rec.execLines].sort((a, b) => a - b).map((ln) => rec.lineHits.get(ln) ?? 0);
    const lines = metricFromCounts(lineCounts);
    summary[rel] = {
      lines,
      functions: metricFromCounts([...rec.fnHits.values()]),
      branches: metricFromCounts([...rec.brHits.values()]),
    };
  }
  const combine = (pick: (f: FileSummary) => MetricSummary): MetricSummary => {
    const covered = Object.values(summary).reduce((s, item) => s + pick(item).covered, 0);
    const total = Object.values(summary).reduce((s, item) => s + pick(item).total, 0);
    return { pct: total === 0 ? 100 : Number(((covered / total) * 100).toFixed(2)), covered, total };
  };
  const total: FileSummary = {
    lines: combine((f) => f.lines),
    functions: combine((f) => f.functions),
    branches: combine((f) => f.branches),
  };
  return { summary, total, filesFound: covFiles.length };
}

export function coverageThresholdProblems(summary: Record<string, FileSummary>, total: FileSummary): string[] {
  const problems: string[] = [];
  const g = COVERAGE_THRESHOLDS.global;
  if (total.lines.pct < g.lines) problems.push(`全局行覆盖率 ${total.lines.pct}% 低于门槛 ${g.lines}%`);
  if (total.branches.pct < g.branches) problems.push(`全局分支覆盖率 ${total.branches.pct}% 低于门槛 ${g.branches}%`);
  if (total.functions.pct < g.functions) problems.push(`全局函数覆盖率 ${total.functions.pct}% 低于门槛 ${g.functions}%`);
  for (const [file, target] of Object.entries(COVERAGE_THRESHOLDS.critical)) {
    const entry = summary[file];
    if (!entry) {
      problems.push(`关键安全模块 ${file} 没有出现在覆盖率报告中`);
      continue;
    }
    if (entry.lines.pct < target.lines) problems.push(`${file} 行覆盖率 ${entry.lines.pct}% 低于门槛 ${target.lines}%`);
    if (entry.branches.pct < target.branches) problems.push(`${file} 分支覆盖率 ${entry.branches.pct}% 低于门槛 ${target.branches}%`);
  }
  return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function loadThresholds(file: string): Promise<Map<string, number>> {
  const { COVERAGE_THRESHOLDS: config } = (await import(pathToFileURL(resolve(file)).href)) as { COVERAGE_THRESHOLDS?: unknown };
  if (!isRecord(config) || !isRecord(config.critical)) throw new Error(`${file} 缺少覆盖率配置`);
  const values = new Map<string, number>();
  function collect(label: string, entry: unknown, metrics: string[]) {
    if (!isRecord(entry)) throw new Error(`${label} 门槛缺失或无效`);
    for (const key of new Set([...metrics, ...Object.keys(entry)])) {
      const value = entry[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
        throw new Error(`${label}.${key} 必须是 0 到 100 的百分比`);
      }
      values.set(`${label}.${key}`, value);
    }
  }
  collect('global', config.global, ['lines', 'branches', 'functions']);
  for (const [name, entry] of Object.entries(config.critical)) collect(`critical.${name}`, entry, ['lines', 'branches']);
  return values;
}

async function compareThresholds(baseFile: string, currentFile = 'config/coverage.ts'): Promise<void> {
  if (!baseFile) throw new Error('缺少基线配置文件');
  const base = await loadThresholds(baseFile);
  const current = await loadThresholds(currentFile);
  for (const [key, minimum] of base) {
    const value = current.get(key);
    if (value === undefined) throw new Error(`缺少原有门槛 ${key}`);
    if (value < minimum) throw new Error(`${key} 从 ${minimum} 下调到 ${value}`);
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
  const result = await collectCoverageSummary(process.cwd(), covDir);
  mkdirSync(covDir, { recursive: true });
  writeFileSync(join(covDir, 'summary.json'), JSON.stringify({ total: result.total, files: result.summary }, null, 2), 'utf8');
  console.log(
    `Coverage files ingested: ${result.filesFound}, tracked src files: ${Object.keys(result.summary).length}\n` +
      `Lines ${result.total.lines.pct}% | Branches ${result.total.branches.pct}% | Functions ${result.total.functions.pct}%`,
  );
  const problems = coverageThresholdProblems(result.summary, result.total);
  if (problems.length > 0) {
    console.error(`Coverage gate failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  }
}
