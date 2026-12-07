#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TITLE_TYPES = ['修复', '功能', '优化', '重构', '文档', '维护', '验证'];
export const TYPE_ALIASES = new Map([
  ['feat', '功能'],
  ['fix', '修复'],
  ['perf', '优化'],
  ['refactor', '重构'],
  ['docs', '文档'],
  ['chore', '维护'],
  ['ci', '维护'],
  ['build', '维护'],
  ['test', '验证'],
]);
export const PUBLIC_TITLE_TYPES = ['功能', '修复', '优化', '重构', '文档'];

const CANONICAL = new Map(TITLE_TYPES.map((type) => [type, type]));
const SCOPE = '[\\p{Script=Han}a-z0-9-]+';
const TYPE_WORDS = [...TITLE_TYPES, ...TYPE_ALIASES.keys()];
const SHAPE = new RegExp(`^(${TYPE_WORDS.join('|')})\\((${SCOPE})\\): (\\S.{3,})$`, 'u');
const USAGE = 'usage: node scripts/commit-title.mjs --check <标题或文件路径> [--public]';

export function canonicalType(type) {
  const text = String(type ?? '');
  return CANONICAL.get(text) ?? TYPE_ALIASES.get(text);
}

export function parseTitle(title, options = {}) {
  const match = SHAPE.exec(String(title ?? ''));
  if (match === null) return null;
  const type = canonicalType(match[1]);
  if (type === undefined) return null;
  const allowed = options.publicRepo === true ? PUBLIC_TITLE_TYPES : TITLE_TYPES;
  if (!allowed.includes(type)) return null;
  return { type, scope: match[2], subject: match[3].trim() };
}

function expectation(publicRepo) {
  const types = publicRepo ? PUBLIC_TITLE_TYPES.join('、') : TITLE_TYPES.join('、');
  return `期望格式：类型(范围): 摘要，类型取 ${types}，范围用中文或小写英文，摘要至少 4 个非空白字符`;
}

function firstTitle(value) {
  if (!existsSync(value)) return value;
  const lines = readFileSync(value, 'utf8').split(/\r?\n/u);
  return lines.find((line) => line.trim() !== '') ?? '';
}

function parseArgs(argv) {
  const options = { check: null, publicRepo: false, mode: false };
  const values = [];
  for (const argument of argv) {
    if (argument === '--check') options.mode = true;
    else if (argument === '--public') options.publicRepo = true;
    else if (argument.startsWith('--')) return { error: `unexpected option: ${argument}` };
    else values.push(argument);
  }
  if (!options.mode) return { error: '--check is required' };
  if (values.length !== 1) return { error: `--check needs one title or file path, got ${values.length}` };
  options.check = values[0];
  return options;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  if ('error' in options) {
    console.error(`${options.error}\n${USAGE}`);
    process.exitCode = 2;
  } else {
    const title = firstTitle(options.check);
    const parsed = parseTitle(title, { publicRepo: options.publicRepo });
    if (parsed === null) {
      console.error(`标题不符合格式：${title}`);
      console.error(expectation(options.publicRepo));
      process.exitCode = 1;
    } else {
      console.log(`${parsed.type}: ${parsed.subject}`);
    }
  }
}
