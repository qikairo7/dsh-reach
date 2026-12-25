#!/usr/bin/env node

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDER_CATALOG } from '../src/catalog.ts';
import { MAX_KEY_REFS } from '../src/settings.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PROVIDER_NAMES = Object.freeze({
  anysearch: 'AnySearch',
  keenable: 'Keenable',
  exa: 'Exa',
  tavily: 'Tavily',
  firecrawl: 'Firecrawl',
  tinyfish: 'TinyFish',
  crawl4ai: 'Crawl4AI',
  zhihu: ['知乎', 'Zhihu'],
  'zhihu-site': ['知乎', 'Zhihu'],
  http: 'HTTP',
});

export function readmeConsistencyProblems(root = ROOT): string[] {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name?: unknown;
    engines?: { node?: unknown; dsh?: unknown };
  };
  const problems: string[] = [];
  if (typeof manifest.name !== 'string' || manifest.name === '') problems.push('package.json 缺少 name');
  if (typeof manifest.engines?.node !== 'string' || typeof manifest.engines?.dsh !== 'string') {
    problems.push('package.json 缺少 engines.node 或 engines.dsh');
  }
  for (const [file, label] of [
    ['README.md', '当前版本'],
    ['README.en.md', 'Current version'],
  ] as const) {
    const markdown = readFileSync(join(root, file), 'utf8');
    if (new RegExp(`${label}[:：]\\s*v?\\d+\\.\\d+\\.\\d+`, 'u').test(markdown)) problems.push(`${file} 不应声明仓库开发版本`);
    if (!markdown.includes(`https://img.shields.io/npm/v/${encodeURIComponent(String(manifest.name))}`)) {
      problems.push(`${file} 缺少与 package.json 一致的 npm 版本徽章`);
    }
    if (!markdown.includes(String(manifest.name))) problems.push(`${file} 缺少完整包名`);
    if (!markdown.includes(`dsh plugin --profile web add ${manifest.name}`)) problems.push(`${file} 缺少有效安装命令`);
    if (!markdown.includes('@deepseek-ai/dsh-tool-web')) problems.push(`${file} 缺少宿主网页工具包要求`);
    if (!markdown.includes('| ---')) problems.push(`${file} 缺少安装要求表格`);
    if (typeof manifest.engines?.node === 'string') {
      const normalized = markdown.replaceAll('\\|', '|');
      if (!normalized.includes(`\`${manifest.engines.node}\``)) problems.push(`${file} Node.js 要求与 engines.node 不一致`);
    }
    if (typeof manifest.engines?.dsh === 'string') {
      for (const version of ['0.2.2-rc.5', '0.3.x', '0.4.0-alpha.1', '0.5.0']) {
        if (manifest.engines.dsh.includes(version) && !markdown.includes(version)) problems.push(`${file} 缺少 DSH 要求 ${version}`);
      }
    }
    if (!markdown.includes('./assets/social-preview.png')) problems.push(`${file} 缺少社交预览横幅`);
    for (const provider of PROVIDER_CATALOG) {
      const name = PROVIDER_NAMES[provider.id];
      const names = typeof name === 'string' ? [name] : name;
      if (names !== undefined && !names.some((candidate) => markdown.includes(candidate)))
        problems.push(`${file} 缺少来源：${provider.id}`);
    }
    if (!markdown.includes(String(MAX_KEY_REFS))) problems.push(`${file} 缺少 Key 槽位上限 ${MAX_KEY_REFS}`);
    const asset = resolve(root, 'assets/social-preview.png');
    if (!existsSync(asset) || statSync(asset).size === 0) problems.push(`${file} 横幅 assets/social-preview.png 不存在或为空`);
  }
  return problems;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = readmeConsistencyProblems();
  if (problems.length > 0) {
    console.error(`check-readme failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('check-readme: passed');
  }
}
