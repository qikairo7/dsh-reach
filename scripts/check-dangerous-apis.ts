#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { gateFilesUnder, gateLoadSources, lineOf, runChecks } from './gates-lib.ts';
import { memberTail, parseModule, walk, type SyntaxNode } from './module-syntax.ts';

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
const HTML_ALLOWLIST = new Map([['src/client/page.ts', /^\s*dangerouslySetInnerHTML:\s*\{\s*__html:\s*backend\.logo\s*\}/u]]);

type CallLikeNode = Extract<SyntaxNode, { type: 'CallExpression' | 'NewExpression' }>;

function stringBodyOf(node: CallLikeNode): boolean {
  if (node.arguments.length === 0) return false;
  const argument = node.arguments[0];
  return (argument.type === 'Literal' && typeof argument.value === 'string') || argument.type === 'TemplateLiteral';
}

function isDocumentWriteTarget(member: SyntaxNode | null | undefined): boolean {
  if (member?.type !== 'MemberExpression') return false;
  if (memberTail(member) !== 'write') return false;
  const object = member.object;
  if (object.type === 'Identifier') return object.name === 'document';
  return (
    object.type === 'MemberExpression' && !object.computed && object.property.type === 'Identifier' && object.property.name === 'document'
  );
}

export function dangerousIn(file: string, text: string): string[] {
  const found: string[] = [];
  const { parsed, starts } = parseModule(text, file);
  walk(parsed.program, (node, ancestors) => {
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const callee = node.callee;
      const directName = callee.type === 'Identifier' ? callee.name : undefined;
      const memberName = callee.type === 'MemberExpression' ? memberTail(callee) : undefined;
      if (node.type === 'CallExpression' && (directName === 'eval' || memberName === 'eval')) {
        found.push(`${file}:${lineOf(starts, node.start)} eval()`);
      }
      if (node.type === 'NewExpression' && directName === 'Function') {
        found.push(`${file}:${lineOf(starts, node.start)} new Function`);
      }
      if (node.type === 'CallExpression' && callee.type === 'MemberExpression' && isDocumentWriteTarget(callee)) {
        found.push(`${file}:${lineOf(starts, node.start)} document.write`);
      }
      const timerName = directName ?? memberName;
      if ((timerName === 'setTimeout' || timerName === 'setInterval') && stringBodyOf(node)) {
        found.push(`${file}:${lineOf(starts, node.start)} ${timerName} with a string body`);
      }
      return;
    }
    if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
      const parent = ancestors.at(-1);
      if (parent !== undefined && parent.type === 'AssignmentExpression' && parent.left === node) {
        if (node.property.name === 'innerHTML') {
          found.push(`${file}:${lineOf(starts, node.start)} innerHTML assignment`);
          return;
        }
        const object = node.object;
        if (
          node.property.name === 'prototype' &&
          object.type === 'MemberExpression' &&
          !object.computed &&
          object.property?.type === 'Identifier' &&
          BUILTINS.has(object.property.name)
        ) {
          found.push(`${file}:${lineOf(starts, node.start)} assignment to ${object.property.name}.prototype`);
          return;
        }
        if (
          object.type === 'MemberExpression' &&
          !object.computed &&
          object.property.type === 'Identifier' &&
          object.property.name === 'prototype'
        ) {
          const root = object.object;
          if (root.type === 'Identifier' && BUILTINS.has(root.name)) {
            found.push(`${file}:${lineOf(starts, node.start)} assignment to ${root.name}.prototype`);
          }
        }
        return;
      }
      if (node.property.name === 'write' && isDocumentWriteTarget(node) && parent?.type !== 'CallExpression') {
        found.push(`${file}:${lineOf(starts, node.start)} document.write`);
      }
      return;
    }
    if (node.type === 'Identifier' && node.name === 'dangerouslySetInnerHTML') {
      const local = text.slice(node.start, node.start + 120);
      const allowed = HTML_ALLOWLIST.get(file);
      if (allowed !== undefined && allowed.test(local)) return;
      found.push(`${file}:${lineOf(starts, node.start)} dangerouslySetInnerHTML outside the allowlist`);
    }
  });
  return found;
}

export async function dangerousProblems(): Promise<string[]> {
  const problems: string[] = [];
  for (const { file, text } of await gateLoadSources(ROOT, await gateFilesUnder(ROOT, 'src', '.ts'))) {
    problems.push(...dangerousIn(file, text));
  }
  return problems;
}

const CORPUS: Array<readonly [string, string, number]> = [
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
  ['a member eval call', 'obj.eval(code);\n', 1],
  ['a nested document.write', 'a.document.write(markup);\n', 1],
  ['a member timer body', 'window.setTimeout(`poll()`, 10);\n', 1],
  ['a bare document.write member', 'document.write;\n', 1],
  ['a prototype call with a property', 'Object.prototype.Y(map);\n', 0],
];

let sourceAudit: Promise<string[]> | undefined;
const audit = () => (sourceAudit ??= dangerousProblems());

const CASES = [
  [
    'C146',
    async () => {
      const problems = (await audit()).filter((problem) => !problem.includes('dangerouslySetInnerHTML'));
      if (problems.length > 0) throw new Error(`dangerous APIs in src: ${problems.join(' | ')}`);
      return 'no eval, Function constructor, string timers, document.write, prototype writes or innerHTML writes';
    },
  ],
  [
    'C147',
    async () => {
      const problems = (await audit()).filter((problem) => problem.includes('dangerouslySetInnerHTML'));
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
      const allowed = dangerousIn('src/client/page.ts', 'const value = { dangerouslySetInnerHTML: { __html: backend.logo }, };\n');
      if (allowed.length !== 0) throw new Error(`the LOGOS allowlist entry must pass, got ${allowed.join(' | ')}`);
      const outside = dangerousIn('src/client/page.ts', 'const value = { dangerouslySetInnerHTML: { __html: reply.html }, };\n');
      if (outside.length !== 1 || !outside[0].includes('outside the allowlist'))
        throw new Error(`dangerouslySetInnerHTML fed external data must be reported, got ${outside.join(' | ')}`);
      return 'string literals, comments and reads are distinguished from the real shapes; the LOGOS entry passes and anything else is caught';
    },
  ],
];

await runChecks(CASES, { note: 'colon' });
