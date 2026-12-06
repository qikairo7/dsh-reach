#!/usr/bin/env node

import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['scripts', 'src', 'internal/gates', 'internal/publish', '.github'];
const YAML_FILE = /\.ya?ml$/u;
const SCANNED_FILE = /\.(?:mjs|ts|ya?ml)$/u;
const LIST_FLAG = '--list';
const YAML_EXEMPT = /^\.i18n\//u;

function literalSpans(file, text) {
  const scriptKind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind);
  const spans = [];
  const visit = (node) => {
    if (ts.isTemplateExpression(node) || ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node)) {
      spans.push([node.getStart(sourceFile), node.getEnd()]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return spans;
}

function blankRange(chars, start, end) {
  for (let index = start; index < end && index < chars.length; index += 1) {
    if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' ';
  }
}

function sanitizedText(file, text) {
  const chars = text.split('');
  if (text.startsWith('#!')) {
    const lineEnd = text.indexOf('\n');
    blankRange(chars, 0, lineEnd < 0 ? text.length : lineEnd);
  }
  for (const [start, end] of literalSpans(file, text)) blankRange(chars, start, end);
  return chars.join('');
}

function commentTokens(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const tokens = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.SlashToken) kind = scanner.reScanSlashToken();
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      tokens.push({
        start: scanner.getTokenPos(),
        end: scanner.getTextPos(),
        single: kind === ts.SyntaxKind.SingleLineCommentTrivia,
      });
    }
  }
  return tokens;
}

function lineStartsOf(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1);
  }
  return starts;
}

function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function scanText(text, file = '') {
  const sanitized = sanitizedText(file, text);
  const starts = lineStartsOf(sanitized);
  const hits = new Set();
  for (const token of commentTokens(sanitized)) {
    const first = lineOf(starts, token.start);
    const last = lineOf(starts, Math.max(token.start, token.end - 1));
    for (let line = first; line <= last; line += 1) hits.add(line + 1);
  }
  return [...hits].sort((left, right) => left - right);
}

export function scanYamlText(text, file = '') {
  if (YAML_EXEMPT.test(file)) return [];
  const hits = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (/^\s*#(?!!)/u.test(line)) hits.push(index + 1);
  }
  return hits;
}

const exists = (dir) =>
  access(dir).then(
    () => true,
    () => false,
  );

async function collect(dir) {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(full)));
    else if (SCANNED_FILE.test(entry.name)) files.push(full);
  }
  return files;
}

function label(full) {
  const local = relative(ROOT, full).replaceAll('\\', '/');
  return local.startsWith('..') ? full.replaceAll('\\', '/') : local;
}

function listTargets(argv) {
  return argv.includes(LIST_FLAG) ? argv.filter((argument) => !argument.startsWith('--')) : [];
}

async function collectTargets(targets) {
  const files = [];
  for (const target of targets) {
    const full = resolve(process.cwd(), target);
    const info = await stat(full);
    if (info.isDirectory()) files.push(...(await collect(full)));
    else files.push(full);
  }
  return files;
}

function scannerOf(file) {
  return YAML_FILE.test(file) ? scanYamlText : scanText;
}

async function main() {
  const listMode = process.argv.includes(LIST_FLAG);
  const targets = listTargets(process.argv.slice(2));
  const files = [];
  if (targets.length > 0) {
    try {
      files.push(...(await collectTargets(targets)));
    } catch (error) {
      console.error(`no-comments: ${error.message}`);
      process.exitCode = 2;
      return;
    }
  } else {
    for (const root of ROOTS) {
      try {
        files.push(...(await collect(resolve(ROOT, root))));
      } catch {
        continue;
      }
    }
  }
  const scanned = [...new Set(files)]
    .map((file) => ({ path: label(file), full: file }))
    .sort((left, right) => left.path.localeCompare(right.path));
  const lines = [];
  let totalLines = 0;
  let filesWithHits = 0;
  for (const file of scanned) {
    const found = scannerOf(file.full)(await readFile(file.full, 'utf8'), file.path);
    if (found.length === 0) continue;
    filesWithHits += 1;
    totalLines += found.length;
    for (const line of found) {
      lines.push(listMode ? `${file.path}:${line}` : `::error file=${file.path},line=${line}::comment not allowed`);
    }
  }
  for (const line of lines) console.log(line);
  if (listMode) return;
  console.log(`no-comments: ${totalLines} comment line(s) in ${filesWithHits} file(s)`);
  if (totalLines > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
