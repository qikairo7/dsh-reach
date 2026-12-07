#!/usr/bin/env node

import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { computeLineStarts, createScanner } from 'typescript/unstable/ast/scanner';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['scripts', 'src', 'internal/gates', 'internal/publish', '.github', 'e2e'];
const YAML_FILE = /\.ya?ml$/u;
const SCANNED_FILE = /\.(?:mjs|ts|ya?ml)$/u;
const LIST_FLAG = '--list';
const YAML_EXEMPT = /^\.i18n\//u;
const COMMENT_KINDS = new Set([SyntaxKind.SingleLineCommentTrivia, SyntaxKind.MultiLineCommentTrivia]);
const TRIVIA_KINDS = new Set([
  SyntaxKind.SingleLineCommentTrivia,
  SyntaxKind.MultiLineCommentTrivia,
  SyntaxKind.NewLineTrivia,
  SyntaxKind.WhitespaceTrivia,
  SyntaxKind.ConflictMarkerTrivia,
]);

const REGEX_ALLOWED_AFTER = new Set([
  SyntaxKind.OpenParenToken,
  SyntaxKind.OpenBracketToken,
  SyntaxKind.OpenBraceToken,
  SyntaxKind.CommaToken,
  SyntaxKind.SemicolonToken,
  SyntaxKind.ColonToken,
  SyntaxKind.QuestionToken,
  SyntaxKind.EqualsToken,
  SyntaxKind.ExclamationToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.PlusToken,
  SyntaxKind.MinusToken,
  SyntaxKind.AsteriskToken,
  SyntaxKind.PercentToken,
  SyntaxKind.CaretToken,
  SyntaxKind.TildeToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.SlashToken,
  SyntaxKind.EqualsGreaterThanToken,
  SyntaxKind.ReturnKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.OfKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.CaseKeyword,
  SyntaxKind.DoKeyword,
  SyntaxKind.ElseKeyword,
  SyntaxKind.YieldKeyword,
  SyntaxKind.AwaitKeyword,
]);

function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

export function scanText(text, _file = '') {
  const starts = computeLineStarts(text);
  const hits = new Set();
  const scanner = createScanner(false, LanguageVariant.Standard, text, 0, text.length);
  let shebangEnd = 0;
  if (text.startsWith('#!')) {
    const lineEnd = text.indexOf('\n');
    shebangEnd = lineEnd < 0 ? text.length : lineEnd;
  }
  let previous = null;
  let lastEnd = -1;
  let templateDepth = 0;
  for (;;) {
    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) break;
    if (kind === SyntaxKind.CloseBraceToken && templateDepth > 0) {
      kind = scanner.reScanTemplateToken();
    }
    if (kind === SyntaxKind.SlashToken && (previous === null || REGEX_ALLOWED_AFTER.has(previous))) {
      kind = scanner.reScanSlashToken();
    }
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    if (end <= lastEnd) break;
    lastEnd = Math.max(lastEnd, end);
    if (kind === SyntaxKind.TemplateHead) templateDepth += 1;
    else if (kind === SyntaxKind.TemplateTail && templateDepth > 0) templateDepth -= 1;
    if (COMMENT_KINDS.has(kind)) {
      if (start >= shebangEnd) {
        const first = lineOf(starts, start);
        const last = lineOf(starts, Math.max(start, end - 1));
        for (let line = first; line <= last; line += 1) hits.add(line);
      }
      continue;
    }
    if (TRIVIA_KINDS.has(kind)) continue;
    previous = kind;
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
