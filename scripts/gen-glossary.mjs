#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { format } from 'prettier';

import { PROVIDER_IDS } from '../src/catalog.ts';
import { SETTINGS_SPEC } from '../src/settings.ts';
import { exportsOf } from './gen-code-map.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOC_FILE = 'docs/requirements/GLOSSARY.md';
const REGION = 'terms';
const START_MARKER = `<!-- gen:${REGION} start -->`;
const END_MARKER = `<!-- gen:${REGION} end -->`;
const BASELINE_FILE = 'scripts/invariant-ids-baseline.json';
const SCRIPTS_DIR = 'scripts';
const ID_PATTERN = /\b[A-Z]\d{1,3}[A-Z]?\b/gu;
const ANCHOR_PATTERN = /^([\w./-]+)\s+·\s+(.+)$/u;
const SYMBOL_SEPARATOR = '、';
const GROUP_SEPARATOR = /[；;]/u;
const COLUMNS = 6;
const WARNING_SAMPLE = 8;
const PROBLEM_SAMPLE = 12;

function readText(file) {
  return readFileSync(join(ROOT, file), 'utf8');
}

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

function cellsOf(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  return trimmed
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
}

export function rowsOf(text) {
  const body = text.split(START_MARKER)[0];
  const rows = [];
  for (const [index, line] of body.split(/\r?\n/u).entries()) {
    const cells = cellsOf(line);
    if (cells === null || !/^\d+$/u.test(cells[0] ?? '')) continue;
    if (cells.length !== COLUMNS) throw new Error(`术语清单第 ${index + 1} 行有 ${cells.length} 列，应是 ${COLUMNS} 列`);
    rows.push({ name: cells[1].split(' / ')[0].trim(), cells });
  }
  return rows;
}

export function anchorsOf(cell) {
  return cell
    .split(GROUP_SEPARATOR)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const match = ANCHOR_PATTERN.exec(entry);
      if (match === null) throw new Error(`代码落点要写成“文件 · 符号”：${entry}`);
      return {
        file: match[1],
        symbols: match[2]
          .split(SYMBOL_SEPARATOR)
          .map((symbol) => symbol.trim())
          .filter((symbol) => symbol !== ''),
      };
    });
}

export function anchorProblems(rows, tracked, read) {
  const problems = [];
  const known = new Map();
  for (const row of rows) {
    const anchors = anchorsOf(row.cells[3]);
    if (anchors.length === 0) problems.push(`${row.name}: 代码落点一列是空的`);
    for (const anchor of anchors) {
      if (!tracked.has(anchor.file)) {
        problems.push(`${row.name}: ${anchor.file} 不在仓库里`);
        continue;
      }
      if (!known.has(anchor.file)) known.set(anchor.file, { exports: new Set(exportsOf(read(anchor.file))), text: read(anchor.file) });
      const entry = known.get(anchor.file);
      for (const symbol of anchor.symbols) {
        const [head, member] = symbol.split('.');
        if (!entry.exports.has(head)) {
          problems.push(`${row.name}: ${anchor.file} 没有导出 ${head}`);
          continue;
        }
        if (member !== undefined && !new RegExp(`\\b${member}\\b`, 'u').test(entry.text)) {
          problems.push(`${row.name}: ${anchor.file} 里找不到成员 ${member}`);
        }
      }
    }
  }
  return problems;
}

export function knownIds(baseline, scripts) {
  const ids = new Set();
  for (const list of Object.values(baseline)) for (const id of list) ids.add(id);
  for (const text of scripts) for (const match of text.matchAll(ID_PATTERN)) ids.add(match[0]);
  return ids;
}

export function idProblems(text, known) {
  const body = text.split(START_MARKER)[0];
  const problems = [];
  for (const match of body.matchAll(ID_PATTERN)) {
    if (!known.has(match[0])) problems.push(`约束编号 ${match[0]} 不在 ${BASELINE_FILE} 与 ${SCRIPTS_DIR}/ 的检查脚本里`);
  }
  return [...new Set(problems)];
}

export function relatedProblems(rows) {
  const names = new Set();
  const problems = [];
  for (const row of rows) {
    if (names.has(row.name)) problems.push(`术语 ${row.name} 在同一份表里出现了两次`);
    names.add(row.name);
  }
  for (const row of rows) {
    for (const name of row.cells[4].split(SYMBOL_SEPARATOR).map((entry) => entry.trim())) {
      if (name === '' || names.has(name)) continue;
      problems.push(`${row.name}: 相关术语 ${name} 不是表里的术语`);
    }
  }
  return problems;
}

function escaped(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function coverageGaps(rows, providerIds, settingKeys) {
  const haystack = rows.map((row) => `${row.name} ${row.cells[2]} ${row.cells[4]}`).join('\n');
  const missing = (values) => values.filter((value) => !new RegExp(`(?<![\\w-])${escaped(value)}(?![\\w-])`, 'u').test(haystack));
  return { providers: missing(providerIds), settings: missing(settingKeys) };
}

export function renderRegion(rows) {
  const byFile = new Map();
  for (const row of rows) {
    for (const anchor of anchorsOf(row.cells[3])) {
      if (!byFile.has(anchor.file)) byFile.set(anchor.file, []);
      const names = byFile.get(anchor.file);
      if (!names.includes(row.name)) names.push(row.name);
    }
  }
  const files = [...byFile.keys()].sort();
  const lines = [
    `共 ${rows.length} 条术语，落在 ${files.length} 个代码文件上。`,
    '',
    '| 代码文件 | 术语 |',
    '| --- | --- |',
    ...files.map((file) => `| ${file} | ${byFile.get(file).join(SYMBOL_SEPARATOR)} |`),
  ];
  return lines.join('\n');
}

export function replaceRegion(source, body) {
  const startAt = source.indexOf(START_MARKER);
  const endAt = source.indexOf(END_MARKER);
  if (startAt < 0 || endAt < 0) throw new Error(`${DOC_FILE} 缺生成区标记 ${START_MARKER} 与 ${END_MARKER}`);
  const bodyStart = source.indexOf('\n', startAt) + 1;
  const endLineStart = source.lastIndexOf('\n', endAt) + 1;
  return `${source.slice(0, bodyStart)}${body}\n${source.slice(endLineStart)}`;
}

async function formatted(text) {
  return format(text, { filepath: join(ROOT, DOC_FILE) });
}

async function generated(source) {
  return formatted(replaceRegion(source, renderRegion(rowsOf(source))));
}

function checkProblems(source) {
  const rows = rowsOf(source);
  const tracked = new Set(trackedFiles());
  const cache = new Map();
  const read = (file) => {
    if (!cache.has(file)) cache.set(file, readText(file));
    return cache.get(file);
  };
  const scripts = readdirSync(join(ROOT, SCRIPTS_DIR))
    .filter((name) => name.endsWith('.mjs'))
    .sort()
    .map((name) => readText(`${SCRIPTS_DIR}/${name}`));
  const known = knownIds(JSON.parse(readText(BASELINE_FILE)), scripts);
  const gaps = coverageGaps(
    rows,
    PROVIDER_IDS,
    SETTINGS_SPEC.map((spec) => spec.key),
  );
  if (gaps.providers.length > 0) {
    console.warn(
      `glossary: 覆盖度缺口：后端清单里 ${gaps.providers.length} 个 id 没在任何术语行出现（例：${gaps.providers.slice(0, WARNING_SAMPLE).join('、')}）`,
    );
  }
  if (gaps.settings.length > 0) {
    console.warn(
      `glossary: 覆盖度缺口：设置规格里 ${gaps.settings.length} 个 key 没在任何术语行出现（例：${gaps.settings.slice(0, WARNING_SAMPLE).join('、')}）`,
    );
  }
  return [...anchorProblems(rows, tracked, read), ...idProblems(source, known), ...relatedProblems(rows)];
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--write') && !args.includes('--check')) {
    console.error('用法：node scripts/gen-glossary.mjs --write | --check');
    process.exitCode = 2;
    return;
  }
  if (!existsSync(join(ROOT, DOC_FILE))) {
    console.error(`glossary: 找不到 ${DOC_FILE}`);
    process.exitCode = 1;
    return;
  }
  const source = readText(DOC_FILE);
  if (args.includes('--write')) {
    const text = await generated(source);
    writeFileSync(join(ROOT, DOC_FILE), text);
    console.log(`glossary: 已写入 ${DOC_FILE}（${rowsOf(text).length} 条术语）`);
    return;
  }
  const problems = checkProblems(source);
  for (const problem of problems.slice(0, PROBLEM_SAMPLE)) console.error(`glossary: ${problem}`);
  if (problems.length > 0) {
    if (problems.length > PROBLEM_SAMPLE) console.error(`glossary: 另有 ${problems.length - PROBLEM_SAMPLE} 条问题没打印`);
    process.exitCode = 1;
    return;
  }
  const expected = await generated(source);
  const current = await formatted(source);
  if (current !== expected) {
    const currentLines = current.split(/\r?\n/u);
    const expectedLines = expected.split(/\r?\n/u);
    const at = currentLines.findIndex((line, index) => line !== expectedLines[index]);
    console.error(
      `glossary: ${DOC_FILE} 的生成区与代码不一致${at >= 0 ? `（首处不同在第 ${at + 1} 行）` : ''}，先跑 pnpm docs:gen 重新生成`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`glossary: ${DOC_FILE} 的 ${rowsOf(source).length} 条术语落点与编号都对得上，生成区也是最新的`);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await main();
  } catch (error) {
    console.error(`glossary: ${String(error.message).split('\n')[0]}`);
    process.exitCode = 1;
  }
}
