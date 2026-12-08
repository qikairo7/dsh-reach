#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, lineOf, lineStarts, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILTINS = new Set([
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Function',
  'Date',
  'RegExp',
  'Promise',
  'Map',
  'Set',
  'Error',
  'Symbol',
  'BigInt',
]);
const ASSIGNMENT = /^(?:=|\+=|-=|\*=|\/=|%=|\?\?=|&&=|\|\|=)$/u;
const HTML_ALLOWLIST = new Map([['src/client/index.ts', /^\s*dangerouslySetInnerHTML:\s*\{\s*__html:\s*backend\.logo\s*\}/u]]);

async function sourceFiles() {
  const found = [];
  const entries = await readdir(join(ROOT, 'src'), { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    found.push(relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  }
  return found.sort();
}

function tokensOf(text) {
  return scanTokens(text)
    .filter((token) => !TRIVIA_KINDS.has(token.kind))
    .map((token) => ({ token, word: text.slice(token.start, token.end) }));
}

const isAssignment = (entry) => entry !== undefined && ASSIGNMENT.test(entry.word);

function dangerousCalls(file, text, tokens, starts) {
  const found = [];
  const at = (entry) => `${file}:${lineOf(starts, entry.token.start)}`;
  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index];
    const next = tokens[index + 1];
    const afterNext = tokens[index + 2];
    if (entry.word === 'eval' && next?.token.kind === SyntaxKind.OpenParenToken) found.push(`${at(entry)} eval()`);
    if (entry.word === 'new' && next?.word === 'Function') found.push(`${at(entry)} new Function`);
    if (entry.word === 'document' && next?.token.kind === SyntaxKind.DotToken && afterNext?.word === 'write') {
      found.push(`${at(entry)} document.write`);
    }
    if ((entry.word === 'setTimeout' || entry.word === 'setInterval') && next?.token.kind === SyntaxKind.OpenParenToken) {
      const argument = tokens[index + 2];
      if (
        argument !== undefined &&
        (argument.token.kind === SyntaxKind.StringLiteral ||
          argument.token.kind === SyntaxKind.NoSubstitutionTemplateLiteral ||
          argument.token.kind === SyntaxKind.TemplateHead)
      ) {
        found.push(`${at(entry)} ${entry.word} with a string body`);
      }
    }
    if (
      BUILTINS.has(entry.word) &&
      next?.token.kind === SyntaxKind.DotToken &&
      afterNext?.word === 'prototype' &&
      tokens[index + 3]?.token.kind === SyntaxKind.DotToken &&
      isAssignment(tokens[index + 5])
    ) {
      found.push(`${at(entry)} assignment to ${entry.word}.prototype`);
    }
    if (entry.token.kind === SyntaxKind.DotToken && next?.word === 'innerHTML' && isAssignment(afterNext))
      found.push(`${at(entry)} innerHTML assignment`);
  }
  return found;
}

function dangerousHtml(file, text, tokens, starts) {
  const found = [];
  for (const entry of tokens) {
    if (entry.word !== 'dangerouslySetInnerHTML') continue;
    const allowed = HTML_ALLOWLIST.get(file);
    const local = text.slice(entry.token.start, entry.token.start + 120);
    if (allowed !== undefined && allowed.test(local)) continue;
    found.push(`${file}:${lineOf(starts, entry.token.start)} dangerouslySetInnerHTML outside the allowlist`);
  }
  return found;
}

export function dangerousIn(file, text) {
  const tokens = tokensOf(text);
  const starts = lineStarts(text);
  return [...dangerousCalls(file, text, tokens, starts), ...dangerousHtml(file, text, tokens, starts)];
}

export async function dangerousProblems() {
  const problems = [];
  for (const file of await sourceFiles()) {
    problems.push(...dangerousIn(file, await readFile(join(ROOT, file), 'utf8')));
  }
  return problems;
}

const CORPUS = [
  ['eval() in a string literal', 'const note = "eval(x)";\n', 0],
  ['eval() in a comment', '// eval(x)\n', 0],
  ['a real eval() call', 'eval(code);\n', 1],
  ['new Function in a template string', 'const note = `new Function`;\n', 0],
  ['a real new Function', 'const run = new Function("return 1");\n', 1],
  ['a numeric setTimeout delay', 'setTimeout(poll, 10);\n', 0],
  ['a string setTimeout body', 'setTimeout("poll()", 10);\n', 1],
  ['a template setTimeout body', 'setTimeout(`poll()`, 10);\n', 1],
  ['Object.prototype.hasOwnProperty.call', 'const own = Object.prototype.hasOwnProperty.call(map, key);\n', 0],
  ['a real prototype write', 'Array.prototype.each = function () {};\n', 1],
  ['reading innerHTML', 'const text = node.innerHTML;\n', 0],
  ['writing innerHTML', 'node.innerHTML = markup;\n', 1],
  ['document.write in a comment', '// document.write(markup)\n', 0],
  ['a real document.write', 'document.write(markup);\n', 1],
];

const CASES = [
  [
    'C146',
    async () => {
      const problems = (await dangerousProblems()).filter((problem) => !problem.includes('dangerouslySetInnerHTML'));
      if (problems.length > 0) throw new Error(`dangerous APIs in src: ${problems.join(' | ')}`);
      return 'no eval, Function constructor, string timers, document.write, prototype writes or innerHTML writes';
    },
  ],
  [
    'C147',
    async () => {
      const problems = (await dangerousProblems()).filter((problem) => problem.includes('dangerouslySetInnerHTML'));
      if (problems.length > 0) throw new Error(`dangerouslySetInnerHTML: ${problems.join(' | ')}`);
      return 'dangerouslySetInnerHTML stays on the LOGOS-backed allowlist';
    },
  ],
  [
    'C181',
    () => {
      for (const [label, text, expected] of CORPUS) {
        const hits = dangerousIn('src/corpus.ts', text).filter((problem) => !problem.includes('dangerouslySetInnerHTML'));
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length} (${hits.join(' | ')})`);
      }
      const allowed = dangerousIn('src/client/index.ts', 'dangerouslySetInnerHTML: { __html: backend.logo },\n');
      if (allowed.length !== 0) throw new Error(`the LOGOS allowlist entry must pass, got ${allowed.join(' | ')}`);
      const outside = dangerousIn('src/client/index.ts', 'dangerouslySetInnerHTML: { __html: reply.html },\n');
      if (outside.length !== 1 || !outside[0].includes('outside the allowlist'))
        throw new Error(`dangerouslySetInnerHTML fed external data must be reported, got ${outside.join(' | ')}`);
      return 'string literals, comments and reads are distinguished from the real shapes; the LOGOS entry passes and anything else is caught';
    },
  ],
];

let passed = 0;
let failed = 0;
for (const [id, body] of CASES) {
  try {
    const detail = await body();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
