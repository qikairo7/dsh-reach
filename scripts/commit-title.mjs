#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TITLE_PATTERN = /^(feat|fix|perf|refactor|docs|chore)(?:\([a-z0-9-]+\))?: \S.{3,}$/u;
export const PUBLIC_TITLE_PATTERN = /^(feat|fix|perf|refactor|docs)(?:\([a-z0-9-]+\))?: \S.{3,}$/u;

const SHAPE = /^([a-z]+)(?:\(([a-z0-9-]+)\))?: (.+)$/u;
const USAGE = 'usage: node scripts/commit-title.mjs --check <标题或文件路径> [--public]';

export function parseTitle(title, options = {}) {
  const pattern = options.publicRepo === true ? PUBLIC_TITLE_PATTERN : TITLE_PATTERN;
  const text = String(title ?? '');
  if (!pattern.test(text)) return null;
  const match = SHAPE.exec(text);
  if (match === null) return null;
  return { type: match[1], scope: match[2] ?? null, subject: match[3].trim() };
}

function expectation(publicRepo) {
  const types = publicRepo ? 'feat|fix|perf|refactor|docs' : 'feat|fix|perf|refactor|docs|chore';
  return `期望格式：type(scope): 摘要，type 取 ${types}，摘要至少 4 个非空白字符`;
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
