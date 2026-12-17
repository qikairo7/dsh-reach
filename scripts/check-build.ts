#!/usr/bin/env node

import { readFile, readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { isRetiredAdapterPath } from './gates-lib.ts';
import { loadClientDefinition } from './helpers/client-fixture.ts';

const CLIENT_ARTIFACT = 'dist/client.js';
const ENTRY_ARTIFACT = 'dist/index.js';
const SIZE_BUDGET = Object.freeze({
  clientGzip: 100_000,
  moduleRaw: 250_000,
  totalRaw: 2_000_000,
});

interface ArtifactSize {
  raw: number;
  gzip: number;
}

export async function collectFiles(dir: string, extensions?: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (extensions === undefined || extensions.some((extension) => entry.name.endsWith(extension))) {
        found.push(full.slice(dir.length + 1).replaceAll('\\', '/'));
      }
    }
  };
  await walk(dir);
  return found.sort();
}

export async function checkEntry(file = 'dist/index.js'): Promise<string[]> {
  let entry: Record<string, unknown>;
  try {
    entry = await import(`../${file}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`${file} 导入失败：${message}；产物缺失或过期，先跑 pnpm build`];
  }
  const problems: string[] = [];
  if (typeof entry.name !== 'string' || entry.name === '') problems.push(`${file} 没有导出插件名 name`);
  if (typeof entry.apply !== 'function') problems.push(`${file} 没有导出插件入口 apply`);
  if (entry.inject === undefined) problems.push(`${file} 没有导出 inject`);
  return problems;
}

export function removedAdapterPaths(files: readonly string[]): string[] {
  return files.filter(isRetiredAdapterPath);
}

export function compareTrees({ sources, outputs }: { sources: readonly string[]; outputs: readonly string[] }): string[] {
  const problems: string[] = [];
  if (sources.length === 0) {
    problems.push('src 里一个 .ts 都没有：没有输入，构建门不能算通过');
    return problems;
  }
  if (outputs.length === 0) problems.push('dist 里一个 .js 都没有：产物缺失，先跑 pnpm build');
  const built = new Set<string>(outputs.map((file) => file.replace(/\.js$/u, '.ts')));
  const sourceSet = new Set<string>(sources);
  for (const source of sources) {
    if (!built.has(source)) problems.push(`src/${source} 没有产物：产物缺失或过期，先跑 pnpm build`);
  }
  for (const output of [...built].sort()) {
    if (!sourceSet.has(output)) problems.push(`dist/${output.replace(/\.ts$/u, '.js')} 在 src 里没有对应源码：产物多余，先跑 pnpm build`);
  }
  return problems;
}

export async function checkBrowserArtifact(): Promise<string[]> {
  let definition;
  try {
    definition = loadClientDefinition();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`client.js 载入失败：${message}；产物缺失或过期，先跑 pnpm build`];
  }
  if (definition === undefined) return ['client.js 没有调到 window.__ModuleLoader__.load：产物缺失或过期，先跑 pnpm build'];
  const problems: string[] = [];
  if (typeof definition.id !== 'string' || definition.id === '') problems.push('client.js 注册的模块没有 id');
  if (typeof definition.factory !== 'function') problems.push('client.js 注册的模块没有 factory');
  return problems;
}

export function artifactProblems(sizes: ReadonlyMap<string, ArtifactSize>, budget = SIZE_BUDGET): { problems: string[]; totalRaw: number } {
  const problems: string[] = [];
  for (const file of [CLIENT_ARTIFACT, ENTRY_ARTIFACT]) {
    if (!sizes.has(file)) problems.push(`${file} is missing`);
  }
  const client = sizes.get(CLIENT_ARTIFACT);
  if (client !== undefined && client.gzip > budget.clientGzip) {
    problems.push(`${CLIENT_ARTIFACT} gzip is ${client.gzip} bytes, above the ${budget.clientGzip}-byte client budget`);
  }
  for (const [file, size] of sizes) {
    if (size.raw > budget.moduleRaw) {
      problems.push(`${file} is ${size.raw} bytes, above the ${budget.moduleRaw}-byte module budget`);
    }
  }
  const totalRaw = [...sizes.values()].reduce((total, size) => total + size.raw, 0);
  if (totalRaw > budget.totalRaw) {
    problems.push(`dist total is ${totalRaw} bytes, above the ${budget.totalRaw}-byte output budget`);
  }
  return { problems, totalRaw };
}

async function measureDistSizes(): Promise<Map<string, ArtifactSize>> {
  const sizes = new Map<string, ArtifactSize>();
  let entries: Dirent[];
  try {
    entries = await readdir('dist', { withFileTypes: true, recursive: true });
  } catch {
    return sizes;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name).replaceAll('\\', '/');
    const bytes = await readFile(join(entry.parentPath, entry.name));
    sizes.set(path, { raw: bytes.byteLength, gzip: gzipSync(bytes, { level: 9 }).byteLength });
  }
  return sizes;
}

async function auditDistSizes() {
  const sizes = await measureDistSizes();
  return { sizes, ...artifactProblems(sizes) };
}

export function sizeBudgetProbeProblems(): string[] {
  const problems: string[] = [];
  const within = artifactProblems(
    new Map([
      [CLIENT_ARTIFACT, { raw: 150_000, gzip: 40_000 }],
      [ENTRY_ARTIFACT, { raw: 20_000, gzip: 5_000 }],
    ]),
  );
  if (within.problems.length > 0) problems.push(`a build inside the budgets must pass: ${within.problems.join(' | ')}`);
  const heavyClient = artifactProblems(
    new Map([
      [CLIENT_ARTIFACT, { raw: 200_000, gzip: 120_000 }],
      [ENTRY_ARTIFACT, { raw: 20_000, gzip: 5_000 }],
    ]),
  );
  if (!heavyClient.problems.some((problem) => problem.includes('client budget'))) {
    problems.push('a client bundle above its gzip budget must be reported');
  }
  const heavyModule = artifactProblems(
    new Map([
      [CLIENT_ARTIFACT, { raw: 150_000, gzip: 40_000 }],
      [ENTRY_ARTIFACT, { raw: 20_000, gzip: 5_000 }],
      ['dist/providers/heavy.js', { raw: 260_000, gzip: 80_000 }],
    ]),
  );
  if (!heavyModule.problems.some((problem) => problem.includes('module budget'))) {
    problems.push('a single server module above its raw budget must be reported');
  }
  const heavyTotal = artifactProblems(
    new Map([
      [CLIENT_ARTIFACT, { raw: 150_000, gzip: 40_000 }],
      [ENTRY_ARTIFACT, { raw: 20_000, gzip: 5_000 }],
      ['dist/a.js', { raw: 1_000_000, gzip: 300_000 }],
      ['dist/b.js', { raw: 1_000_000, gzip: 300_000 }],
    ]),
  );
  if (!heavyTotal.problems.some((problem) => problem.includes('output budget'))) {
    problems.push('a dist tree above its total budget must be reported');
  }
  return problems;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const sourceFiles = await collectFiles('src');
  const sources = sourceFiles.filter((file) => file.endsWith('.ts') && !file.startsWith('client/'));
  const present = await collectFiles('dist');
  const outputs = present.filter((file) => file.endsWith('.js') && file !== 'client.js');
  const removedSources = removedAdapterPaths(sourceFiles);
  const removedOutputs = removedAdapterPaths(present);
  const adapterProbe: ReadonlyArray<readonly [string, boolean]> = [
    ['providers/x.ts', true],
    ['providers/xhs.ts', true],
    ['providers/x.js', true],
    ['tools/x/static/graphql.json', true],
    ['tools/xhs/vm.ts', true],
    ['dist/tools/xhs/vm.ts', true],
    ['dist/providers/x.js', true],
    ['SRC/Providers/X.TS', true],
    ['providers/bilibili.ts', false],
    ['providers/xlsx.ts', false],
    ['providers/xhsExtra.ts', false],
    ['tools/xhsExtra/vm.ts', false],
    ['tools/bilibili/vm.ts', false],
    ['dist/index.js', false],
  ];
  const probeMisses = adapterProbe.filter(([file, expected]) => isRetiredAdapterPath(file) !== expected).map(([file]) => file);
  const sizeAudit = await auditDistSizes();
  const problems = [
    ...compareTrees({ sources, outputs }),
    ...removedSources.map((file) => `src/${file} 仍在工作树里`),
    ...removedOutputs.map((file) => `dist/${file} 仍被打进产物`),
    ...(probeMisses.length > 0 ? [`退役适配器路径判定失败：${probeMisses.join(', ')}`] : []),
    ...(await checkEntry()),
    ...(await checkBrowserArtifact()),
    ...sizeBudgetProbeProblems().map((problem) => `size budget probe: ${problem}`),
    ...sizeAudit.problems,
  ];
  if (problems.length > 0) {
    console.error(`build artifacts failed: ${problems.length} problem(s)`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(
      `build artifacts ok: ${sources.length} modules, entry imports, client script, removed adapters absent, size budgets within limits (dist total ${sizeAudit.totalRaw} bytes)`,
    );
  }
}
