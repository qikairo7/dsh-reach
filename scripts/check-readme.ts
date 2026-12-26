#!/usr/bin/env node

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { PROVIDER_CATALOG } from '../src/catalog.ts';
import { MAX_KEY_REFS } from '../src/settings.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PACKAGE_LINK = 'https://github.com/qikairo7/dsh-reach/blob/main/package.json';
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

type Manifest = { name?: unknown; engines?: { node?: unknown; dsh?: unknown } };

function readManifest(root: string): Manifest {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest;
}

function code(value: string): string {
  return String.fromCharCode(96) + value.replaceAll('|', '\\|') + String.fromCharCode(96);
}

function badge(label: 'Node' | 'DSH', value: string, href: string): string {
  const encoded = encodeURIComponent(value.length > 42 ? 'compatibility' : value).replaceAll('-', '--');
  return (
    '[![' +
    label +
    '](https://img.shields.io/badge/' +
    label +
    '-' +
    encoded +
    '-2563EB?style=flat-square&labelColor=0F172A)](' +
    href +
    ')'
  );
}

function badgeLine(markdown: string, label: 'Node' | 'DSH', value: string): string {
  const current = markdown.split('\n').find((line) => line.startsWith('[![' + label + ']('));
  const href = current?.match(/\]\(([^)]+)\)$/)?.[1] ?? PACKAGE_LINK;
  return badge(label, value, href);
}

function rowValue(line: string | undefined): string | undefined {
  return line?.split(/(?<!\\)\|/u)[2]?.trim();
}

export function readmeConsistencyProblems(root = ROOT): string[] {
  const manifest = readManifest(root);
  const nodeRange = typeof manifest.engines?.node === 'string' ? manifest.engines.node : undefined;
  const dshRange = typeof manifest.engines?.dsh === 'string' ? manifest.engines.dsh : undefined;
  const problems: string[] = [];
  if (typeof manifest.name !== 'string' || manifest.name === '') problems.push('package.json 缺少 name');
  if (nodeRange === undefined || dshRange === undefined) {
    problems.push('package.json 缺少 engines.node 或 engines.dsh');
  }
  for (const [file, label, keyPattern] of [
    ['README.md', '当前版本', new RegExp('同一服务最多配置 ' + MAX_KEY_REFS + ' 个 Key 槽位', 'u')],
    ['README.en.md', 'Current version', new RegExp('up to ' + MAX_KEY_REFS + ' credential slots per provider', 'u')],
  ] as const) {
    const markdown = readFileSync(join(root, file), 'utf8');
    const lines = markdown.split('\n');
    if (new RegExp(label + '[:：]\\s*v?\\d+\\.\\d+\\.\\d+', 'u').test(markdown)) problems.push(file + ' 不应声明仓库开发版本');
    if (!markdown.includes('https://img.shields.io/npm/v/' + encodeURIComponent(String(manifest.name)))) {
      problems.push(file + ' 缺少与 package.json 一致的 npm 版本徽章');
    }
    if (!markdown.includes(String(manifest.name))) problems.push(file + ' 缺少完整包名');
    if (!markdown.includes('dsh plugin --profile web add ' + manifest.name)) problems.push(file + ' 缺少有效安装命令');
    if (!markdown.includes('@deepseek-ai/dsh-tool-web')) problems.push(file + ' 缺少宿主网页工具包要求');
    if (!markdown.includes('| ---')) problems.push(file + ' 缺少安装要求表格');
    if (nodeRange !== undefined) {
      if (rowValue(lines.find((line) => line.startsWith('| Node.js'))) !== code(nodeRange))
        problems.push(file + ' Node.js 要求与 engines.node 不一致');
      if (!lines.includes(badgeLine(markdown, 'Node', nodeRange))) problems.push(file + ' Node 徽章与 engines.node 不一致');
    }
    if (dshRange !== undefined) {
      if (rowValue(lines.find((line) => line.startsWith('| DeepSeek Harness'))) !== code(dshRange))
        problems.push(file + ' DSH 要求与 engines.dsh 不一致');
      if (!lines.includes(badgeLine(markdown, 'DSH', dshRange))) problems.push(file + ' DSH 徽章与 engines.dsh 不一致');
      for (const [version] of dshRange.matchAll(/\d+\.\d+\.\d+(?:-[\w.-]+)?/gu)) {
        if (!markdown.includes(version)) problems.push(file + ' 缺少 DSH 要求 ' + version);
      }
    }
    if (!markdown.includes('./assets/social-preview.png')) problems.push(file + ' 缺少社交预览横幅');
    for (const provider of PROVIDER_CATALOG) {
      const name = PROVIDER_NAMES[provider.id];
      const names = typeof name === 'string' ? [name] : name;
      if (names !== undefined && !names.some((candidate) => markdown.includes(candidate)))
        problems.push(file + ' 缺少来源：' + provider.id);
    }
    if (!keyPattern.test(markdown)) problems.push(file + ' 缺少 Key 槽位上限 ' + MAX_KEY_REFS);
    const asset = resolve(root, 'assets/social-preview.png');
    if (!existsSync(asset) || statSync(asset).size === 0) problems.push(file + ' 横幅 assets/social-preview.png 不存在或为空');
  }
  return problems;
}

export async function writeReadmes(root = process.cwd()): Promise<void> {
  const manifest = readManifest(root);
  const node = manifest.engines?.node;
  const dsh = manifest.engines?.dsh;
  if (typeof node !== 'string' || typeof dsh !== 'string') throw new Error('package.json 缺少 engines.node 或 engines.dsh');
  const config = await resolveConfig(join(root, 'package.json'));
  for (const chinese of [true, false]) {
    const file = join(root, chinese ? 'README.md' : 'README.en.md');
    const next = readFileSync(file, 'utf8')
      .split('\n')
      .map((line) => {
        if (line.startsWith('[![Node](')) return badgeLine(line, 'Node', node);
        if (line.startsWith('[![DSH](')) return badgeLine(line, 'DSH', dsh);
        if (line.startsWith('| DeepSeek Harness')) return '| DeepSeek Harness | ' + code(dsh) + ' |';
        if (line.startsWith('| Node.js')) return '| Node.js | ' + code(node) + ' |';
        return line;
      })
      .join('\n')
      .replace(/同一服务最多配置 \d+ 个 Key 槽位/u, '同一服务最多配置 ' + MAX_KEY_REFS + ' 个 Key 槽位')
      .replace(/up to \d+ credential slots per provider/u, 'up to ' + MAX_KEY_REFS + ' credential slots per provider');
    writeFileSync(file, await format(next, { ...config, parser: 'markdown' }));
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mode = process.argv[2];
  const root = process.cwd();
  if (mode !== undefined && mode !== '--write' && mode !== '--check') {
    console.error('用法：node scripts/check-readme.ts [--write|--check]');
    process.exitCode = 1;
  } else {
    if (mode === '--write') await writeReadmes(root);
    const problems = readmeConsistencyProblems(root);
    if (problems.length > 0) {
      console.error('check-readme failed:\n' + problems.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('check-readme: passed');
    }
  }
}
