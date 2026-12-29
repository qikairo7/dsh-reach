import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodedMappings, TraceMap } from '@jridgewell/trace-mapping';
import { parseSync } from 'rolldown/utils';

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

export interface SourceSpan {
  readonly gs: number;
  readonly ge: number;
  readonly origLine: number;
  readonly origOffset: number;
}

export type CoverageScope = 'server' | 'entry' | 'client';

export interface CompiledSource {
  readonly spans: SourceSpan[];
  readonly rawLines: string[];
  readonly compiledLength: number;
  readonly code: string;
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

const tsconfig = JSON.parse(readFileSync(new URL('../tsconfig.server.json', import.meta.url), 'utf8')) as {
  compilerOptions?: Record<string, unknown>;
};
const compilerOptions = tsconfig.compilerOptions ?? {};

export function lineOffsets(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

export function metricFromCounts(counts: readonly number[]): MetricSummary {
  const covered = counts.filter((count) => count > 0).length;
  const total = counts.length;
  return { pct: total === 0 ? 0 : Number(((covered / total) * 100).toFixed(2)), covered, total };
}

export function isSkippableSourceLine(raw: string): boolean {
  const t = raw.trim();
  return !t || /^(?:import|export\s+type|type|interface)\b/u.test(t) || /^[{});,]*$/u.test(t) || t.startsWith('//');
}

export function coverageScopeOf(relPath: string): CoverageScope | undefined {
  const p = relPath.replaceAll('\\', '/');
  if (!p.startsWith('src/') || !p.endsWith('.ts')) return undefined;
  if (p === 'src/index.ts') return 'entry';
  if (p.startsWith('src/client/')) return 'client';
  return 'server';
}

export function buildSourceSpans(compiledCode: string, mapJson: object, srcText: string, sourceIndex = 0): SourceSpan[] {
  const gOff = lineOffsets(compiledCode);
  const sOff = lineOffsets(srcText);
  const srcLines = srcText.split(/\r?\n/u);
  const decoded = decodedMappings(new TraceMap(mapJson as ConstructorParameters<typeof TraceMap>[0]));
  const segs: Array<{ genStart: number; origStart: number; origLine: number }> = [];
  for (let line = 0; line < decoded.length; line += 1) {
    for (const seg of decoded[line] ?? []) {
      if (seg.length < 4 || seg[1] !== sourceIndex) {
        if (segs.length && segs.at(-1)?.origLine !== -1) segs.push({ genStart: (gOff[line] ?? 0) + seg[0], origStart: 0, origLine: -1 });
        continue;
      }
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
    if (!cur || cur.origLine < 0) continue;
    const gEnd = next ? next.genStart : compiledCode.length;
    if (gEnd <= cur.genStart) continue;
    spans.push({ gs: cur.genStart, ge: gEnd, origLine: cur.origLine, origOffset: cur.origStart });
  }
  return spans;
}

export interface ArtifactSource {
  readonly rel: string;
  readonly abs: string;
  readonly spans: SourceSpan[];
  readonly rawLines: string[];
  readonly compiledLength: number;
}

export function getArtifactSources(root: string, absJs: string): ArtifactSource[] {
  const mapPath = `${absJs}.map`;
  if (!existsSync(absJs) || !existsSync(mapPath)) return [];
  const map = JSON.parse(readFileSync(mapPath, 'utf8')) as { sources?: string[] };
  const code = readFileSync(absJs, 'utf8');
  const out: ArtifactSource[] = [];
  for (const [index, sourceRel] of (map.sources ?? []).entries()) {
    if (!sourceRel) continue;
    const absSrc = resolve(dirname(absJs), sourceRel);
    const rel = relative(root, absSrc).replaceAll('\\', '/');
    if (coverageScopeOf(rel) === undefined || !existsSync(absSrc)) continue;
    const src = readFileSync(absSrc, 'utf8');
    out.push({
      rel,
      abs: absSrc,
      spans: buildSourceSpans(code, map, src, index),
      rawLines: src.split(/\r?\n/u),
      compiledLength: code.length,
    });
  }
  return out;
}

export function sourceSpanAt(spans: readonly SourceSpan[], genOffset: number): SourceSpan | undefined {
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
  return sp === undefined || genOffset >= sp.ge ? undefined : sp;
}

const tsCache = new Map<string, CompiledSource>();

export function getCompiledSource(absTs: string): CompiledSource {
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
  const value = {
    spans: buildSourceSpans(code, map, src),
    rawLines: src.split(/\r?\n/u),
    compiledLength: code.length,
    code,
  };
  tsCache.set(key, value);
  return value;
}

interface AstNode {
  readonly type?: string;
  readonly start?: number;
  readonly id?: { readonly name?: string };
  readonly key?: { readonly name?: string; readonly value?: unknown };
  readonly [key: string]: unknown;
}

function walkAst(node: unknown, visit: (node: AstNode, parent: AstNode | undefined) => void, parent?: AstNode): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit, parent);
    return;
  }
  const record = node as AstNode;
  if (typeof record.type === 'string') visit(record, parent);
  for (const [key, value] of Object.entries(record)) {
    if (key === 'loc' || key === 'range') continue;
    walkAst(value, visit, record);
  }
}

function functionName(node: AstNode, parent: AstNode | undefined): string {
  if (typeof node.id?.name === 'string') return node.id.name;
  if (parent?.type === 'VariableDeclarator' && typeof parent.id?.name === 'string') return parent.id.name;
  if (parent?.type === 'Property' || parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') {
    if (typeof parent.key?.name === 'string') return parent.key.name;
    if (typeof parent.key?.value === 'string') return parent.key.value;
  }
  return '';
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const BRANCH_POINTS: Readonly<Record<string, number>> = {
  IfStatement: 2,
  ConditionalExpression: 2,
  LogicalExpression: 1,
  OptionalCallExpression: 1,
  OptionalMemberExpression: 1,
  ForStatement: 2,
  ForInStatement: 2,
  ForOfStatement: 2,
  WhileStatement: 2,
  DoWhileStatement: 2,
  SwitchCase: 1,
  CatchClause: 1,
  AssignmentPattern: 1,
};

export function staticFileSummary(absTs: string): FileSummary {
  const compiled = getCompiledSource(absTs);
  const lineCounts = new Map<number, number>();
  for (const sp of compiled.spans) {
    if (isSkippableSourceLine(compiled.rawLines[sp.origLine] ?? '')) continue;
    if (Math.floor((sp.gs + sp.ge) / 2) >= compiled.compiledLength) continue;
    lineCounts.set(sp.origLine + 1, 0);
  }
  const parsed = parseSync(absTs, compiled.code);
  const functions = new Set<string>();
  const branches: number[] = [];
  if (parsed.errors.length) throw new Error('Coverage parse failed for ' + absTs);
  {
    walkAst(parsed.program, (node, parent) => {
      if (FUNCTION_TYPES.has(node.type ?? '') && typeof node.start === 'number') {
        const sp = sourceSpanAt(compiled.spans, node.start);
        if (sp === undefined || isSkippableSourceLine(compiled.rawLines[sp.origLine] ?? '')) return;
        functions.add(`${sp.origLine + 1}:${functionName(node, parent) || 'anonymous'}`);
      }
      const points = BRANCH_POINTS[node.type ?? ''];
      if (points !== undefined && typeof node.start === 'number') {
        const sp = sourceSpanAt(compiled.spans, node.start);
        if (sp === undefined || isSkippableSourceLine(compiled.rawLines[sp.origLine] ?? '')) return;
        for (let i = 0; i < points; i += 1) branches.push(0);
      }
    });
  }
  return {
    lines: metricFromCounts([...lineCounts.values()]),
    functions: metricFromCounts([...functions].map(() => 0)),
    branches: metricFromCounts(branches),
  };
}

export function discoverScopeFiles(root: string): Record<CoverageScope, string[]> {
  const out: Record<CoverageScope, string[]> = { server: [], entry: [], client: [] };
  const srcDir = join(root, 'src');
  if (!existsSync(srcDir)) return out;
  for (const rel of readdirSync(srcDir, { recursive: true, encoding: 'utf8' })) {
    const normalized = `src/${rel.replaceAll('\\', '/')}`;
    const scope = coverageScopeOf(normalized);
    if (scope !== undefined) out[scope].push(normalized);
  }
  out.server.sort();
  out.entry.sort();
  out.client.sort();
  return out;
}
