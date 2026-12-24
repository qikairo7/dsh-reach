#!/usr/bin/env node

import { readFile, readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const CLIENT_ARTIFACT = 'dist/client.js';
const ENTRY_ARTIFACT = 'dist/index.js';
export const SIZE_BUDGET = Object.freeze({
  clientGzip: 100_000,
  moduleRaw: 250_000,
  totalRaw: 2_000_000,
});

interface ArtifactSize {
  readonly raw: number;
  readonly gzip: number;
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

export async function checkEntry(root = process.cwd()): Promise<string[]> {
  let entry: Record<string, unknown>;
  try {
    entry = await import(pathToFileURL(join(root, 'dist/index.js')).href);
  } catch (error) {
    void root;
    return [`dist/index.js 导入失败：${error instanceof Error ? error.message : String(error)}`];
  }
  const problems: string[] = [];
  if (typeof entry.name !== 'string' || entry.name === '') problems.push('dist/index.js 没有导出插件名 name');
  if (typeof entry.apply !== 'function') problems.push('dist/index.js 没有导出插件入口 apply');
  if (entry.inject === undefined) problems.push('dist/index.js 没有导出 inject');
  return problems;
}

export function compareTrees({ sources, outputs }: { sources: readonly string[]; outputs: readonly string[] }): string[] {
  const problems: string[] = [];
  if (sources.length === 0) problems.push('src 里一个非 client .ts 都没有');
  if (outputs.length === 0) problems.push('dist 里一个非 client.js 的 .js 都没有');
  const built = new Set(outputs.map((file) => file.replace(/\.js$/u, '.ts')));
  const sourceSet = new Set(sources);
  for (const source of sources) if (!built.has(source)) problems.push(`src/${source} 缺少对应 dist 产物`);
  for (const output of [...built].sort())
    if (!sourceSet.has(output)) problems.push(`dist/${output.replace(/\.ts$/u, '.js')} 没有对应 src 源码`);
  return problems;
}

export function browserArtifactProblems(source: string): string[] {
  const problems: string[] = [];
  if (!source.includes('__ModuleLoader__')) problems.push('client.js 没有调到 window.__ModuleLoader__.load');
  if (!/\.load\s*\(/u.test(source)) problems.push('client.js 没有执行 .load(...)');
  return problems;
}

export function artifactProblems(sizes: ReadonlyMap<string, ArtifactSize>, budget = SIZE_BUDGET): { problems: string[]; totalRaw: number } {
  const problems: string[] = [];
  for (const file of [CLIENT_ARTIFACT, ENTRY_ARTIFACT]) if (!sizes.has(file)) problems.push(`${file} is missing`);
  const client = sizes.get(CLIENT_ARTIFACT);
  if (client !== undefined && client.gzip > budget.clientGzip)
    problems.push(`${CLIENT_ARTIFACT} gzip is ${client.gzip} bytes, above the ${budget.clientGzip}-byte client budget`);
  for (const [file, size] of sizes)
    if (size.raw > budget.moduleRaw) problems.push(`${file} is ${size.raw} bytes, above the ${budget.moduleRaw}-byte module budget`);
  const totalRaw = [...sizes.values()].reduce((total, size) => total + size.raw, 0);
  if (totalRaw > budget.totalRaw) problems.push(`dist total is ${totalRaw} bytes, above the ${budget.totalRaw}-byte output budget`);
  return { problems, totalRaw };
}

async function measureDistSizes(root: string): Promise<Map<string, ArtifactSize>> {
  const sizes = new Map<string, ArtifactSize>();
  let entries: Dirent[] = [];
  try {
    entries = await readdir(join(root, 'dist'), { withFileTypes: true, recursive: true });
  } catch {
    return sizes;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const rel = join(entry.parentPath, entry.name)
      .slice(root.length + 1)
      .replaceAll('\\', '/');
    const bytes = await readFile(join(entry.parentPath, entry.name));
    sizes.set(rel, { raw: bytes.byteLength, gzip: gzipSync(bytes, { level: 9 }).byteLength });
  }
  return sizes;
}

export async function collectBuildProblems(root = process.cwd()): Promise<string[]> {
  const sourceFiles = await collectFiles(join(root, 'src'));
  const sources = sourceFiles.filter((file) => file.endsWith('.ts') && !file.startsWith('client/'));
  const present = await collectFiles(join(root, 'dist'));
  const outputs = present.filter((file) => file.endsWith('.js') && file !== 'client.js');
  const sizes = await measureDistSizes(root);
  let clientSource = '';
  try {
    clientSource = await readFile(join(root, CLIENT_ARTIFACT), 'utf8');
  } catch {}
  return [
    ...(await checkEntry(root)),
    ...compareTrees({ sources, outputs }),
    ...browserArtifactProblems(clientSource),
    ...artifactProblems(sizes).problems,
  ];
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = await collectBuildProblems();
  if (problems.length > 0) {
    console.error(`check-build failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('check-build: passed');
  }
}
