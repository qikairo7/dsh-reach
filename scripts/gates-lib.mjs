import { LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { computeLineStarts, createScanner } from 'typescript/unstable/ast/scanner';
import { resolve } from 'node:path';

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
