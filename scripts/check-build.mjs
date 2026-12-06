#!/usr/bin/env node

import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadClientDefinition } from './helpers/client-fixture.mjs';

export const STATIC_FILES = [
  'tools/x/static/graphql.json',
  'tools/x/static/transaction_l1.json',
  'tools/xhs/static/xhs_core/js/sign.js',
  'tools/xhs/static/xhs_core/js/mns.js',
  'tools/xhs/static/xhs_core/js/b1.js',
  'tools/xhs/static/xhs_core/js/xs_common.js',
  'tools/xhs/static/xhs_core/js/mns_keystreams.json',
  'tools/xhs/static/xhs_core/js/mns_0101_keystream.json',
];

export async function collectFiles(dir, extensions) {
  const found = [];
  const walk = async (current) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (extensions.some((extension) => entry.name.endsWith(extension))) {
        found.push(full.slice(dir.length + 1).replaceAll('\\', '/'));
      }
    }
  };
  await walk(dir);
  return found.sort();
}

export async function checkEntry(file = 'dist/index.js') {
  let entry;
  try {
    entry = await import(`../${file}`);
  } catch (error) {
    return [`${file} 导入失败：${error.message}；产物缺失或过期，先跑 pnpm build`];
  }
  const problems = [];
  if (typeof entry.name !== 'string' || entry.name === '') problems.push(`${file} 没有导出插件名 name`);
  if (typeof entry.apply !== 'function') problems.push(`${file} 没有导出插件入口 apply`);
  if (entry.inject === undefined) problems.push(`${file} 没有导出 inject`);
  return problems;
}

export function compareTrees({ sources, outputs, copies = [], present = [] }) {
  const problems = [];
  if (sources.length === 0) {
    problems.push('src 里一个 .ts 都没有：没有输入，构建门不能算通过');
    return problems;
  }
  if (outputs.length === 0) problems.push('dist 里一个 .js 都没有：产物缺失，先跑 pnpm build');
  const built = new Set(outputs.map((file) => file.replace(/\.js$/u, '.ts')));
  const sourceSet = new Set(sources);
  for (const source of sources) {
    if (!built.has(source)) problems.push(`src/${source} 没有产物：产物缺失或过期，先跑 pnpm build`);
  }
  for (const output of [...built].sort()) {
    if (!sourceSet.has(output)) problems.push(`dist/${output.replace(/\.ts$/u, '.js')} 在 src 里没有对应源码：产物多余，先跑 pnpm build`);
  }
  for (const file of copies) {
    if (!present.includes(file)) problems.push(`dist/${file} 没有被复制到产物里：静态数据缺失，先跑 pnpm build`);
  }
  return problems;
}

export async function checkBrowserArtifact() {
  let definition;
  try {
    definition = loadClientDefinition();
  } catch (error) {
    return [`client.js 载入失败：${error.message}；产物缺失或过期，先跑 pnpm build`];
  }
  if (definition === undefined) return ['client.js 没有调到 window.__ModuleLoader__.load：产物缺失或过期，先跑 pnpm build'];
  const problems = [];
  if (typeof definition.id !== 'string' || definition.id === '') problems.push('client.js 注册的模块没有 id');
  if (typeof definition.factory !== 'function') problems.push('client.js 注册的模块没有 factory');
  return problems;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const sources = (await collectFiles('src', ['.ts'])).filter((file) => !file.startsWith('client/'));
  const outputs = (await collectFiles('dist', ['.js'])).filter((file) => file !== 'client.js' && !file.startsWith('tools/xhs/static/'));
  const present = await collectFiles('dist', ['.json', '.js']);
  const problems = [
    ...compareTrees({ sources, outputs, copies: STATIC_FILES, present }),
    ...(await checkEntry()),
    ...(await checkBrowserArtifact()),
  ];
  if (problems.length > 0) {
    console.error(`build artifacts failed: ${problems.length} problem(s)`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(`build artifacts ok: ${sources.length} modules, ${STATIC_FILES.length} static files, entry imports, client script`);
  }
}
