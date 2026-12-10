#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { format } from 'prettier';

import { TRIVIA_KINDS, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAP_FILE = 'CODE-MAP.md';
const LAYERS = ['宿主接线与共享层', '检索管线', '站点工具', '设置页', '门禁脚本', '行为验证'];
const LAYER_PREFIXES = [
  ['src/client/', '设置页'],
  ['src/tools/', '站点工具'],
  ['src/providers/', '检索管线'],
  ['scripts/', '门禁脚本'],
  ['e2e/', '行为验证'],
  ['config/', '宿主接线与共享层'],
];
const PIPELINE_ROOT_FILES = new Set([
  'src/catalog.ts',
  'src/deadline.ts',
  'src/embeddings.ts',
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
const DECLARATION_WORDS = new Set(['const', 'let', 'var', 'class', 'function', 'interface', 'type', 'enum', 'namespace']);
const MODIFIER_WORDS = new Set(['async', 'abstract', 'declare']);

export function layerOf(file) {
  for (const [prefix, layer] of LAYER_PREFIXES) {
    if (file.startsWith(prefix)) return layer;
  }
  if (file.startsWith('src/') && !file.slice(4).includes('/')) {
    return PIPELINE_ROOT_FILES.has(file) ? '检索管线' : '宿主接线与共享层';
  }
  throw new Error(`no layer mapped for ${file}; add it to the layer table in scripts/gen-code-map.mjs`);
}

function tokensOf(text) {
  return scanTokens(text)
    .filter((token) => !TRIVIA_KINDS.has(token.kind))
    .map((token) => ({ kind: token.kind, word: text.slice(token.start, token.end) }));
}

function stringValue(token) {
  return token.word.slice(1, -1);
}

function parseExportList(tokens, openIndex, names) {
  let index = openIndex + 1;
  let entry = [];
  const flush = () => {
    const words = entry.filter((word) => word !== '');
    const rest = words[0] === 'type' && words.length > 1 ? words.slice(1) : words;
    const aliasIndex = rest.indexOf('as');
    const publicName = aliasIndex >= 0 ? rest[aliasIndex + 1] : rest[0];
    if (publicName !== undefined) names.push(publicName);
    entry = [];
  };
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.word === '}') {
      flush();
      return index;
    }
    if (token.word === ',') flush();
    else entry.push(token.word);
    index += 1;
  }
  return index;
}

export function exportsOf(text) {
  const tokens = tokensOf(text);
  const names = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].word !== 'export') continue;
    let cursor = index + 1;
    if (tokens[cursor]?.word === 'default') {
      names.push('default');
      continue;
    }
    if (tokens[cursor]?.word === 'type' && tokens[cursor + 1]?.word === '{') cursor += 1;
    if (tokens[cursor]?.word === '{') {
      parseExportList(tokens, cursor, names);
      continue;
    }
    if (tokens[cursor]?.word === '*') {
      names.push('*');
      continue;
    }
    while (MODIFIER_WORDS.has(tokens[cursor]?.word)) cursor += 1;
    if (DECLARATION_WORDS.has(tokens[cursor]?.word)) {
      const name = tokens[cursor + 1]?.word;
      if (name !== undefined && name !== '(') names.push(name);
    }
  }
  return [...new Set(names)];
}

function specAfterFrom(tokens, start, allowBareString) {
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.word === ';') return null;
    const nextWord = tokens[index + 1]?.word ?? '';
    if (token.word === 'from' && (nextWord.startsWith("'") || nextWord.startsWith('"'))) {
      return stringValue(tokens[index + 1]);
    }
    if (allowBareString && (token.word.startsWith("'") || token.word.startsWith('"'))) return stringValue(token);
    if (token.word === 'export' || token.word === 'import') return null;
  }
  return null;
}

export function importSpecsOf(text) {
  const tokens = tokensOf(text);
  const specs = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.word === 'import') {
      const next = tokens[index + 1];
      if (next?.word === '.') continue;
      if (next?.word === '(') {
        const arg = tokens[index + 2];
        if (arg?.word.startsWith("'") || arg?.word.startsWith('"')) specs.push(stringValue(arg));
        continue;
      }
      if (next?.word.startsWith("'") || next?.word.startsWith('"')) {
        specs.push(stringValue(next));
        continue;
      }
      const spec = specAfterFrom(tokens, index + 1, true);
      if (spec !== null) specs.push(spec);
    } else if (token.word === 'export') {
      const spec = specAfterFrom(tokens, index + 1, false);
      if (spec !== null) specs.push(spec);
    } else if (token.word === 'require' && tokens[index + 1]?.word === '(') {
      const arg = tokens[index + 2];
      if (arg?.word.startsWith("'") || arg?.word.startsWith('"')) specs.push(stringValue(arg));
    }
  }
  return [...new Set(specs)];
}

function resolveSpec(fromFile, spec, fileSet) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  const candidates = [base, `${base}.ts`, `${base}.mjs`];
  if (base.endsWith('.js')) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.mjs`);
  }
  if (base.endsWith('.mjs')) candidates.push(`${base.slice(0, -4)}.ts`);
  candidates.push(`${base}/index.ts`, `${base}/index.mjs`);
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function sourceFiles() {
  const stdout = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return stdout
    .split('\0')
    .filter(Boolean)
    .filter((file) => /^(?:src|scripts|e2e|config)\//u.test(file))
    .filter((file) => /\.(?:ts|tsx|mjs)$/u.test(file))
    .filter((file) => !file.includes('/static/'))
    .sort();
}

export function buildMap(files, readText) {
  const fileSet = new Set(files);
  const rows = files.map((file) => {
    const text = readText(file);
    const dependencies = importSpecsOf(text)
      .map((spec) => resolveSpec(file, spec, fileSet))
      .filter((target) => target !== null && target !== file)
      .sort();
    return { file, layer: layerOf(file), exports: exportsOf(text), dependencies: [...new Set(dependencies)] };
  });
  return rows;
}

function cellOf(values) {
  return values.length === 0 ? '（无）' : values.join('、');
}

export function renderMap(rows) {
  const lines = [
    '# 代码地图',
    '',
    '由 `scripts/gen-code-map.mjs` 按 import 关系生成，不要手改。改完代码后跑 `pnpm code:map` 重新生成。',
    '',
    '业务含义与术语落点见[领域术语表](docs/requirements/GLOSSARY.md)。',
    '',
    '要查一个用例编号说的是什么，见[命题清单](PROPOSITIONS.md)。',
    '',
    '校验命令是 `pnpm docs:check`，它会跑生成脚本的 `--check` 模式。',
    '',
  ];
  for (const layer of LAYERS) {
    lines.push(`## ${layer}`, '');
    lines.push('| 文件 | 公开导出 | 依赖（本仓库） |');
    lines.push('| --- | --- | --- |');
    for (const row of rows.filter((entry) => entry.layer === layer)) {
      lines.push(`| ${row.file} | ${cellOf(row.exports)} | ${cellOf(row.dependencies)} |`);
    }
    lines.push('');
  }
  const edges = [];
  for (const row of rows) {
    for (const target of row.dependencies) edges.push([row.file, target]);
  }
  edges.sort((one, other) => (one[0] === other[0] ? (one[1] < other[1] ? -1 : 1) : one[0] < other[0] ? -1 : 1));
  lines.push('## 谁依赖谁', '');
  lines.push('| 模块 | 依赖 |');
  lines.push('| --- | --- |');
  for (const [from, to] of edges) lines.push(`| ${from} | ${to} |`);
  lines.push('');
  return lines.join('\n');
}

async function generatedText() {
  const rows = buildMap(sourceFiles(), (file) => readFileSync(join(ROOT, file), 'utf8'));
  return { text: await format(renderMap(rows), { filepath: join(ROOT, MAP_FILE) }), rows };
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
    console.error('用法：node scripts/gen-code-map.mjs --write | --check');
    process.exitCode = 2;
  }
}
