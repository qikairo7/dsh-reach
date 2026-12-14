import { LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { computeLineStarts, createScanner } from 'typescript/unstable/ast/scanner';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

export { SyntaxKind };

export const COMMENT_KINDS = new Set([SyntaxKind.SingleLineCommentTrivia, SyntaxKind.MultiLineCommentTrivia]);

export const TRIVIA_KINDS = new Set([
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

export function scanTokens(text) {
  const tokens = [];
  const scanner = createScanner(false, LanguageVariant.Standard, text, 0, text.length);
  let previous = null;
  let templateDepth = 0;
  let lastEnd = -1;
  for (;;) {
    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) break;
    if (kind === SyntaxKind.CloseBraceToken && templateDepth > 0) kind = scanner.reScanTemplateToken();
    if (kind === SyntaxKind.SlashToken && (previous === null || REGEX_ALLOWED_AFTER.has(previous))) {
      kind = scanner.reScanSlashToken();
    }
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    if (end <= lastEnd) break;
    lastEnd = end;
    if (kind === SyntaxKind.TemplateHead) templateDepth += 1;
    else if (kind === SyntaxKind.TemplateTail && templateDepth > 0) templateDepth -= 1;
    tokens.push({ kind, start, end });
    if (!TRIVIA_KINDS.has(kind)) previous = kind;
  }
  return tokens;
}

export function lineStarts(text) {
  return computeLineStarts(text);
}

export function yamlCommentLines(text) {
  const hits = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (/^\s*#(?!!)/u.test(line)) hits.push(index + 1);
  }
  return hits;
}

export function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

const OPENERS = new Set([SyntaxKind.OpenParenToken, SyntaxKind.OpenBracketToken, SyntaxKind.OpenBraceToken]);
const CLOSERS = new Set([SyntaxKind.CloseParenToken, SyntaxKind.CloseBracketToken, SyntaxKind.CloseBraceToken]);

export function tokenize(text) {
  const tokens = [];
  let depth = 0;
  for (const token of scanTokens(text)) {
    if (TRIVIA_KINDS.has(token.kind)) continue;
    const closer = CLOSERS.has(token.kind);
    if (closer) depth -= 1;
    tokens.push({ kind: token.kind, start: token.start, end: token.end, depth, word: text.slice(token.start, token.end) });
    if (OPENERS.has(token.kind)) depth += 1;
  }
  return tokens;
}

export function closingOf(tokens, open) {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const { kind } = tokens[index];
    if (OPENERS.has(kind)) depth += 1;
    else if (CLOSERS.has(kind)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function dottedNameAt(tokens, index) {
  const parts = [tokens[index].word];
  let next = index + 1;
  while (tokens[next]?.kind === SyntaxKind.DotToken && tokens[next + 1]?.kind === SyntaxKind.Identifier) {
    parts.push(tokens[next + 1].word);
    next += 2;
  }
  return { name: parts.join('.'), next };
}

export function dottedNameBefore(tokens, index) {
  const parts = [tokens[index].word];
  let cursor = index - 1;
  while (tokens[cursor]?.kind === SyntaxKind.DotToken && tokens[cursor - 1]?.kind === SyntaxKind.Identifier) {
    parts.unshift(tokens[cursor - 1].word);
    cursor -= 2;
  }
  return parts.join('.');
}

export async function gateFilesUnder(root, dir, suffix) {
  const found = [];
  const entries = await readdir(join(root, dir), { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
    found.push(relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  }
  return found.sort();
}

export async function gateLoadSources(root, files) {
  return Promise.all(files.map(async (file) => ({ file, text: await readFile(join(root, file), 'utf8') })));
}

export function rootOf(defaultRoot, argv) {
  const index = argv.indexOf('--root');
  if (index < 0) return defaultRoot;
  const value = argv[index + 1];
  if (value === undefined || value === '') {
    console.error('--root requires a directory argument');
    process.exit(2);
  }
  return resolve(value);
}

export const JSON_BODY = JSON.stringify({
  code: 0,
  message: 'ok',
  results: [],
  items: [],
  success: true,
  data: { results: [], web: [], news: [] },
  Code: 0,
  Message: 'success',
  Data: { Items: [] },
});

export class Skipped extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Skipped';
  }
}

export function ok(condition, message) {
  if (condition !== true) throw new Error(message);
}

export function same(actual, expected, message) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`${message}: expected ${right}, got ${left}`);
}

export function equal(actual, expected, message) {
  if (Object.is(actual, expected) !== true) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
}

export const OFFLINE_FETCH_STUB = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

export function createInvariantRegistry() {
  const checks = [];
  return {
    checks,
    invariant(id, body) {
      checks.push({ id, body });
    },
    asEntries() {
      return checks.map(({ id, body }) => [id, body]);
    },
  };
}

export async function withRecordingFetch(fn, { responder } = {}) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    });
    if (responder !== undefined) return responder(url, init, calls.length - 1);
    return new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const value = await fn(calls);
    return { calls, value };
  } finally {
    globalThis.fetch = original;
  }
}

function firstLine(error) {
  return String(error?.message ?? error).split('\n')[0];
}

function propertyDetails(error) {
  const message = String(error?.message ?? error);
  const details = message
    .split('\n')
    .filter((line) => line.startsWith('Property failed') || line.startsWith('Counterexample:'))
    .join(' | ');
  return details.length > 0 ? details : message;
}

export async function runChecks(entries, options = {}) {
  const { note = 'none', failure = 'first', skip = false, failStream = 'log' } = options;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const [id, run] of entries) {
    try {
      const detail = await run();
      passed += 1;
      if (note === 'paren') console.log(`${id} ok${detail === undefined ? '' : ` (${detail})`}`);
      else if (note === 'colon') console.log(`${id} ok: ${detail}`);
      else console.log(`${id} ok`);
    } catch (error) {
      if (skip && error instanceof Skipped) {
        skipped += 1;
        console.log(`${id} SKIP: ${error.message}`);
        continue;
      }
      failed += 1;
      const message =
        failure === 'full' ? String(error?.message ?? error) : failure === 'property' ? propertyDetails(error) : firstLine(error);
      const line = `${id} FAIL: ${message}`;
      if (failStream === 'error') console.error(line);
      else console.log(line);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
  if (failed > 0) process.exitCode = 1;
}
