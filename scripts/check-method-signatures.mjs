#!/usr/bin/env node

import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LanguageVariant, SyntaxKind } from 'typescript/unstable/ast';
import { createScanner } from 'typescript/unstable/ast/scanner';

const ROOT = 'src';

const MODIFIERS = new Set([
  SyntaxKind.PublicKeyword,
  SyntaxKind.PrivateKeyword,
  SyntaxKind.ProtectedKeyword,
  SyntaxKind.StaticKeyword,
  SyntaxKind.AsyncKeyword,
  SyntaxKind.ReadonlyKeyword,
  SyntaxKind.AbstractKeyword,
  SyntaxKind.OverrideKeyword,
  SyntaxKind.DeclareKeyword,
]);

const ACCESSOR_KEYWORDS = new Set([SyntaxKind.GetKeyword, SyntaxKind.SetKeyword]);

const TRIVIA = new Set([
  SyntaxKind.NewLineTrivia,
  SyntaxKind.WhitespaceTrivia,
  SyntaxKind.SingleLineCommentTrivia,
  SyntaxKind.MultiLineCommentTrivia,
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

const OPENERS = new Set([SyntaxKind.OpenParenToken, SyntaxKind.OpenBracketToken, SyntaxKind.OpenBraceToken]);

const CLOSERS = new Set([SyntaxKind.CloseParenToken, SyntaxKind.CloseBracketToken, SyntaxKind.CloseBraceToken]);

function label(file) {
  const local = relative(process.cwd(), file).split('\\').join('/');
  return local.startsWith('..') ? file.split('\\').join('/') : local;
}

export async function collect(roots = [ROOT]) {
  const found = [];
  const walk = async (current) => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) found.push(resolve(full));
    }
  };
  for (const root of roots) {
    const info = await stat(root);
    if (info.isDirectory()) await walk(root);
    else if (root.endsWith('.ts')) found.push(resolve(root));
  }
  return [...new Set(found)].sort();
}

function tokenize(source) {
  const tokens = [];
  const scanner = createScanner(false, LanguageVariant.Standard, source, 0, source.length);
  let templateDepth = 0;
  let previous = null;
  let lastEnd = -1;
  for (;;) {
    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) break;
    if (kind === SyntaxKind.CloseBraceToken && templateDepth > 0) kind = scanner.reScanTemplateToken();
    if (kind === SyntaxKind.SlashToken && REGEX_ALLOWED_AFTER.has(previous)) kind = scanner.reScanSlashToken();
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    if (end <= lastEnd) break;
    lastEnd = end;
    if (kind === SyntaxKind.TemplateHead) templateDepth += 1;
    else if (kind === SyntaxKind.TemplateTail && templateDepth > 0) templateDepth -= 1;
    tokens.push({ kind, start, end });
    if (!TRIVIA.has(kind)) previous = kind;
  }
  return tokens;
}

function normalize(text) {
  return text.replace(/\s+/gu, ' ').trim();
}

function isTrivia(kind) {
  return kind === SyntaxKind.NewLineTrivia || kind === SyntaxKind.WhitespaceTrivia;
}

function significant(tokens, from) {
  let index = from;
  while (index < tokens.length && isTrivia(tokens[index].kind)) index += 1;
  return index;
}

function matchBracket(tokens, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const kind = tokens[index].kind;
    if (OPENERS.has(kind)) depth += 1;
    else if (CLOSERS.has(kind)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function splitParams(source, tokens, openIndex, closeIndex) {
  const inner = tokens.slice(openIndex + 1, closeIndex);
  if (inner.length === 0) return '';
  const parts = [];
  let depth = 0;
  let current = [];
  for (const token of inner) {
    if (OPENERS.has(token.kind)) depth += 1;
    else if (CLOSERS.has(token.kind)) depth -= 1;
    if (token.kind === SyntaxKind.CommaToken && depth === 0) {
      if (current.length > 0) parts.push(current);
      current = [];
      continue;
    }
    if (isTrivia(token.kind)) continue;
    current.push(token);
  }
  if (current.length > 0) parts.push(current);
  return parts
    .map((part) => normalize(source.slice(part[0].start, part[part.length - 1].end)))
    .filter((text) => text !== '')
    .join(', ');
}

function returnTypeOf(source, tokens, from) {
  const start = significant(tokens, from);
  if (start >= tokens.length || tokens[start].kind !== SyntaxKind.ColonToken) return null;
  const typeStart = significant(tokens, start + 1);
  if (typeStart >= tokens.length) return null;
  const TYPE_PRECEDERS = new Set([
    SyntaxKind.ColonToken,
    SyntaxKind.BarToken,
    SyntaxKind.AmpersandToken,
    SyntaxKind.EqualsToken,
    SyntaxKind.OpenParenToken,
    SyntaxKind.CommaToken,
    SyntaxKind.LessThanToken,
    SyntaxKind.OpenBracketToken,
  ]);
  let depth = 0;
  let angle = 0;
  let previous = SyntaxKind.ColonToken;
  for (let index = typeStart; index < tokens.length; index += 1) {
    const kind = tokens[index].kind;
    if (kind === SyntaxKind.OpenBraceToken && depth === 0 && angle === 0 && !TYPE_PRECEDERS.has(previous)) {
      const text = normalize(source.slice(tokens[typeStart].start, tokens[index - 1].end));
      return text === '' ? null : text;
    }
    if (kind === SyntaxKind.LessThanToken && depth === 0) {
      angle += 1;
      previous = kind;
      continue;
    }
    if (kind === SyntaxKind.GreaterThanToken && depth === 0 && angle > 0) {
      angle -= 1;
      previous = kind;
      continue;
    }
    if (OPENERS.has(kind)) depth += 1;
    else if (CLOSERS.has(kind)) {
      if (depth === 0) {
        const text = normalize(source.slice(tokens[typeStart].start, tokens[index - 1].end));
        return text === '' ? null : text;
      }
      depth -= 1;
    } else if (depth === 0 && angle === 0 && kind === SyntaxKind.SemicolonToken) {
      const text = normalize(source.slice(tokens[typeStart].start, tokens[index - 1].end));
      return text === '' ? null : text;
    }
    previous = kind;
  }
  return null;
}

function classBodies(tokens) {
  const bodies = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].kind !== SyntaxKind.ClassKeyword) continue;
    const nameIndex = significant(tokens, index + 1);
    if (nameIndex >= tokens.length || tokens[nameIndex].kind !== SyntaxKind.Identifier) continue;
    let cursor = nameIndex + 1;
    while (cursor < tokens.length && tokens[cursor].kind !== SyntaxKind.OpenBraceToken) cursor += 1;
    if (cursor >= tokens.length) continue;
    const closeIndex = matchBracket(tokens, cursor);
    if (closeIndex < 0) continue;
    bodies.push({ name: tokens[nameIndex], open: cursor, close: closeIndex });
    index = closeIndex;
  }
  return bodies;
}

function methodsOf(source, tokens, body) {
  const methods = new Map();
  let index = body.open + 1;
  let expectMember = true;
  while (index < body.close) {
    const token = tokens[index];
    if (isTrivia(token.kind) || token.kind === SyntaxKind.SemicolonToken) {
      if (token.kind === SyntaxKind.SemicolonToken) expectMember = true;
      index += 1;
      continue;
    }
    if (!expectMember) {
      if (OPENERS.has(token.kind)) {
        const close = matchBracket(tokens, index);
        index = close < 0 ? body.close : close + 1;
        if (tokens[index - 1]?.kind === SyntaxKind.CloseBraceToken) expectMember = true;
        continue;
      }
      index += 1;
      if (token.kind === SyntaxKind.CloseBraceToken) expectMember = true;
      continue;
    }
    if (MODIFIERS.has(token.kind)) {
      index += 1;
      continue;
    }
    if (ACCESSOR_KEYWORDS.has(token.kind)) {
      const nameIndex = significant(tokens, index + 1);
      const parenIndex = significant(tokens, nameIndex + 1);
      if (
        nameIndex < tokens.length &&
        tokens[nameIndex].kind === SyntaxKind.Identifier &&
        parenIndex < tokens.length &&
        tokens[parenIndex].kind === SyntaxKind.OpenParenToken
      ) {
        const closeIndex = matchBracket(tokens, parenIndex);
        if (closeIndex < 0) break;
        let cursor = closeIndex + 1;
        while (
          cursor < tokens.length &&
          tokens[cursor].kind !== SyntaxKind.OpenBraceToken &&
          tokens[cursor].kind !== SyntaxKind.SemicolonToken
        ) {
          if (tokens[cursor].kind === SyntaxKind.ColonToken) cursor += 1;
          cursor += 1;
        }
        const bodyClose = tokens[cursor]?.kind === SyntaxKind.OpenBraceToken ? matchBracket(tokens, cursor) : cursor;
        index = bodyClose < 0 ? body.close : bodyClose + 1;
        expectMember = true;
        continue;
      }
      const nextOfKeyword = significant(tokens, index + 1);
      if (nextOfKeyword < tokens.length && tokens[nextOfKeyword].kind === SyntaxKind.OpenParenToken) {
        const closeIndex = matchBracket(tokens, nextOfKeyword);
        if (closeIndex < 0) break;
        const params = splitParams(source, tokens, nextOfKeyword, closeIndex);
        const returnType = returnTypeOf(source, tokens, closeIndex + 1);
        methods.set(source.slice(token.start, token.end), { params, returnType });
        index = closeIndex + 1;
        expectMember = false;
        continue;
      }
      index += 1;
      continue;
    }
    const next = significant(tokens, index + 1);
    if (token.kind === SyntaxKind.Identifier && next < tokens.length && tokens[next].kind === SyntaxKind.OpenParenToken) {
      const closeIndex = matchBracket(tokens, next);
      if (closeIndex < 0) break;
      const params = splitParams(source, tokens, next, closeIndex);
      const returnType = returnTypeOf(source, tokens, closeIndex + 1);
      methods.set(source.slice(token.start, token.end), { params, returnType });
      const afterType = significant(tokens, closeIndex + 1);
      let bodyOpen = afterType;
      if (returnType !== null) {
        while (
          bodyOpen < tokens.length &&
          tokens[bodyOpen].kind !== SyntaxKind.OpenBraceToken &&
          tokens[bodyOpen].kind !== SyntaxKind.SemicolonToken
        )
          bodyOpen += 1;
      }
      if (tokens[bodyOpen]?.kind === SyntaxKind.OpenBraceToken) {
        const bodyClose = matchBracket(tokens, bodyOpen);
        index = bodyClose < 0 ? body.close : bodyClose + 1;
        expectMember = true;
        continue;
      }
      index = bodyOpen + 1;
      expectMember = true;
      continue;
    }
    if (OPENERS.has(token.kind)) {
      const close = matchBracket(tokens, index);
      index = close < 0 ? body.close : close + 1;
      continue;
    }
    index += 1;
  }
  return methods;
}

export function parseClasses(source, _fileName) {
  const tokens = tokenize(source);
  const classes = [];
  for (const body of classBodies(tokens)) {
    classes.push({ name: source.slice(body.name.start, body.name.end), methods: methodsOf(source, tokens, body) });
  }
  return classes;
}

function differences(file, method, left, right) {
  const found = [];
  const a = left.signature;
  const b = right.signature;
  if (a.params !== b.params) {
    found.push(`${file}: ${method}() takes (${a.params}) in ${left.className} but (${b.params}) in ${right.className}; make them match`);
  }
  if (a.returnType === b.returnType) return found;
  if (a.returnType === null) {
    found.push(
      `${file}: ${method}() in ${left.className} has no return type but ${right.className} writes ${b.returnType}; make them match, do not split a token count`,
    );
  } else if (b.returnType === null) {
    found.push(
      `${file}: ${method}() in ${right.className} has no return type but ${left.className} writes ${a.returnType}; make them match, do not split a token count`,
    );
  } else {
    found.push(
      `${file}: ${method}() in ${left.className} returns ${a.returnType} but ${right.className} returns ${b.returnType}; make them match`,
    );
  }
  return found;
}

export function compareFileSignatures(file, classes) {
  const byName = new Map();
  for (const cls of classes) {
    for (const [method, signature] of cls.methods) {
      if (!byName.has(method)) byName.set(method, []);
      byName.get(method).push({ className: cls.name, signature });
    }
  }
  const problems = [];
  for (const [method, entries] of byName) {
    if (entries.length < 2) continue;
    for (let index = 1; index < entries.length; index += 1) {
      problems.push(...differences(file, method, entries[0], entries[index]));
    }
  }
  return problems;
}

export async function checkMethodSignatures(roots = [ROOT]) {
  const files = await collect(roots);
  if (files.length === 0) throw new Error(`扫描不到任何 .ts：${roots.join(', ')} 里没有源码，签名一致性不能算通过`);
  const problems = [];
  let methods = 0;
  let groups = 0;
  for (const file of files) {
    const classes = parseClasses(await readFile(file, 'utf8'), file);
    const counts = new Map();
    for (const cls of classes) {
      methods += cls.methods.size;
      for (const method of cls.methods.keys()) counts.set(method, (counts.get(method) ?? 0) + 1);
    }
    for (const count of counts.values()) if (count >= 2) groups += 1;
    problems.push(...compareFileSignatures(label(file), classes));
  }
  if (methods === 0) throw new Error('一个方法都没解析到：扫描到的 .ts 里没有类方法，签名一致性不能算通过');
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return `${groups} same-name group(s) over ${files.length} file(s), ${methods} method(s)`;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const roots = process.argv.slice(2);
  const CHECKS = [['S1', () => checkMethodSignatures(roots.length > 0 ? roots : [ROOT])]];
  let passed = 0;
  let failed = 0;
  for (const [id, run] of CHECKS) {
    try {
      const detail = await run();
      passed += 1;
      console.log(`${id} ok: ${detail}`);
    } catch (error) {
      failed += 1;
      console.error(`${id} FAIL: ${error.message}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
