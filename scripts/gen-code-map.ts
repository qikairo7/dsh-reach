#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { moduleSyntax } from './module-syntax.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAP_FILE = 'docs/CODE-MAP.md';
const LAYERS = ['宿主接线与共享层', '检索管线', '站点工具', '插件详情页的设置区', '门禁脚本', '行为验证'];
const LAYER_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['src/client/', '插件详情页的设置区'],
  ['src/tools/', '站点工具'],
  ['src/providers/', '检索管线'],
  ['scripts/', '门禁脚本'],
  ['e2e/', '行为验证'],
  ['config/', '宿主接线与共享层'],
];
const PIPELINE_ROOT_FILES = new Set([
  'src/catalog.ts',
  'src/deadline.ts',
  'src/searchResults.ts',
  'src/enrich.ts',
  'src/intent.ts',
  'src/news.ts',
  'src/officialDocs.ts',
  'src/providerRunner.ts',
  'src/quality.ts',
  'src/query.ts',
  'src/realtime.ts',
  'src/roles.ts',
  'src/routes.ts',
  'src/routing.ts',
  'src/summarize.ts',
  'src/technical.ts',
]);
export interface CodeMapRow {
  file: string;
  layer: string;
  exports: string[];
  dependencies: string[];
}

export function layerOf(file: string): string {
  for (const [prefix, layer] of LAYER_PREFIXES) {
    if (file.startsWith(prefix)) return layer;
  }
  if (file.startsWith('src/') && !file.slice(4).includes('/')) {
    return PIPELINE_ROOT_FILES.has(file) ? '检索管线' : '宿主接线与共享层';
  }
  throw new Error(`no layer mapped for ${file}; add it to the layer table in scripts/gen-code-map.ts`);
}

function resolveSpec(fromFile: string, spec: string, fileSet: ReadonlySet<string>): string | null {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`];
  if (base.endsWith('.js')) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`, `${base.slice(0, -3)}.mjs`);
  }
  if (base.endsWith('.mjs')) candidates.push(`${base.slice(0, -4)}.ts`, `${base.slice(0, -4)}.tsx`);
  candidates.push(`${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`, `${base}/index.mjs`);
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function sourceFiles(): string[] {
  return ['src', 'scripts', 'e2e', 'config']
    .flatMap((dir) => {
      const path = join(ROOT, dir);
      if (!existsSync(path)) return [];
      const entries = readdirSync(path, { recursive: true, encoding: 'utf8' })
        .map((entry) => entry.replaceAll('\\', '/'))
        .filter((entry) => !entry.includes('/static/'));
      const set = new Set(entries);
      return entries
        .filter((entry) => /\.(?:ts|tsx|mjs)$/u.test(entry) || (entry.endsWith('.js') && !set.has(`${entry.slice(0, -3)}.ts`)))
        .map((entry) => `${dir}/${entry}`);
    })
    .sort();
}

export function buildMap(files: readonly string[], readText: (file: string) => string): CodeMapRow[] {
  const fileSet = new Set(files);
  const rows = files.map((file) => {
    const text = readText(file);
    const syntax = moduleSyntax(text, file);
    const dependencies: string[] = [];
    for (const edge of syntax.edges) {
      const target = resolveSpec(file, edge.specifier, fileSet);
      if (target !== null && target !== file) dependencies.push(target);
    }
    dependencies.sort();
    return { file, layer: layerOf(file), exports: syntax.exportNames, dependencies: [...new Set(dependencies)] };
  });
  return rows;
}

function cellOf(values: readonly string[]): string {
  return values.length === 0 ? '（无）' : values.join('、');
}

export function renderMap(rows: readonly CodeMapRow[]): string {
  const lines = [
    '# 代码地图',
    '',
    '由 `scripts/gen-code-map.ts` 按 import 关系生成，不要手改。改完代码后跑 `pnpm code:map` 重新生成。',
    '',
    '配置与安全边界见 [CONFIGURATION.md](CONFIGURATION.md) 与 [SAFETY.md](requirements/SAFETY.md)。校验命令是 `pnpm docs:check`。',
    '',
  ];
  for (const layer of LAYERS) {
    lines.push(`## ${layer}`, '');
    lines.push('|文件|公开导出|依赖（本仓库）|');
    lines.push('|---|---|---|');
    for (const row of rows.filter((entry) => entry.layer === layer)) {
      lines.push(`|${row.file}|${cellOf(row.exports)}|${cellOf(row.dependencies)}|`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function generatedText() {
  const rows = buildMap(sourceFiles(), (file) => readFileSync(join(ROOT, file), 'utf8'));
  return { text: renderMap(rows), rows };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--write')) {
    const { text, rows } = await generatedText();
    writeFileSync(join(ROOT, MAP_FILE), text);
    const edgeCount = rows.reduce((total, row) => total + row.dependencies.length, 0);
    console.log(`code-map: wrote ${MAP_FILE} (${rows.length} file(s), ${edgeCount} edge(s))`);
  } else if (args.includes('--check')) {
    const { text } = await generatedText();
    const current = existsSync(join(ROOT, MAP_FILE)) ? readFileSync(join(ROOT, MAP_FILE), 'utf8') : '';
    if (current !== text) {
      const currentLines = current.split(/\r?\n/u);
      const generatedLines = text.split(/\r?\n/u);
      const at = currentLines.findIndex((line, index) => line !== generatedLines[index]);
      console.log(`code-map: ${MAP_FILE} 与生成结果不一致${at >= 0 ? `（首处不同在第 ${at + 1} 行）` : ''}，先跑 pnpm code:map 重新生成`);
      process.exitCode = 1;
    } else {
      console.log(`code-map: ${MAP_FILE} is up to date`);
    }
  } else {
    console.error('用法：node config/tools.ts run scripts/gen-code-map --write | --check');
    process.exitCode = 2;
  }
}
