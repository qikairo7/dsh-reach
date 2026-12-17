#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { parseModule, walk, type ParsedModule, type SyntaxNode } from './module-syntax.ts';
import { gateFilesUnder, gateLoadSources, lineOf, rootOf, runChecks, type GateSource } from './gates-lib.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHARED_EGRESS = new Set(['requestJSON', 'requestText']);
const RAW_EGRESS = new Set(['fetch', 'fetchPinned', 'fetchImpl']);
const WREQ_EGRESS = new Set(['fetch', 'request', 'get', 'post']);
const WREQ_RECEIVER = 'wreq';
const SIGNAL_NAME = /^(?:signal|[A-Za-z_$]*[sS]ignal)$/u;
const TIMERS = new Map([
  ['setTimeout', 'clearTimeout'],
  ['setInterval', 'clearInterval'],
]);
const CLEAR_TO_SET = new Map([...TIMERS].map(([set, clear]) => [clear, set]));
interface Exemption {
  file: string;
  callee: string;
  target: string;
  reason: string;
}
type CallExpressionNode = Extract<SyntaxNode, { type: 'CallExpression' }>;
type ParsedSource = ParsedModule & { file: string };
interface Binding {
  name: string;
  scope: SyntaxNode;
}
type BindingMap = Map<SyntaxNode, Map<string, Binding>>;

const EXEMPTIONS: Exemption[] = [];

function calleeParts(callee: SyntaxNode | null | undefined): { name: string; receiver: string | null } {
  if (callee?.type === 'Identifier') return { name: callee.name, receiver: null };
  if (callee?.type !== 'MemberExpression') return { name: '', receiver: null };
  const property =
    callee.computed === false && callee.property?.type === 'Identifier'
      ? callee.property.name
      : callee.computed === true && callee.property?.type === 'Literal'
        ? String(callee.property.value)
        : '';
  const receiver = callee.object?.type === 'Identifier' ? callee.object.name : null;
  return { name: property, receiver };
}

function egressName(callee: SyntaxNode | null | undefined): string | null {
  const { name, receiver } = calleeParts(callee);
  if (receiver === WREQ_RECEIVER) return WREQ_EGRESS.has(name) ? name : null;
  if (receiver === null) return RAW_EGRESS.has(name) || SHARED_EGRESS.has(name) ? name : null;
  return RAW_EGRESS.has(name) ? name : null;
}

function staticValue(node: SyntaxNode | null | undefined): string {
  return node?.type === 'Literal' && typeof node.value === 'string' ? node.value : '';
}

function callHasSignal(call: CallExpressionNode): boolean {
  for (const argument of call.arguments) {
    if (argument.type === 'Identifier' && SIGNAL_NAME.test(argument.name)) return true;
    if (argument.type === 'ObjectExpression') {
      for (const property of argument.properties) {
        if (property.type !== 'Property' || property.key.type !== 'Identifier' || property.key.name !== 'signal') continue;
        const value = property.value;
        if (value.type === 'Identifier' && (value.name === 'undefined' || value.name === 'false' || value.name === 'null')) continue;
        if (value.type === 'Literal' && (value.value === null || value.value === false)) continue;
        if (value.type === 'Identifier' && SIGNAL_NAME.test(value.name)) return true;
        if (value.type === 'CallExpression' || value.type === 'MemberExpression') return true;
      }
    }
  }
  return false;
}

export function deadlineProblems(
  sources: readonly GateSource[],
  exemptions: readonly Exemption[] = EXEMPTIONS,
  parsedSources: readonly ParsedSource[] = sources.map(({ file, text }) => ({ file, ...parseModule(text, file) })),
): { problems: string[]; stale: string[] } {
  const permitted = new Map(exemptions.map((entry) => [`${entry.file}|${entry.callee}|${entry.target}`, entry]));
  const matched = new Set<string>();
  const problems: string[] = [];
  for (const { file, parsed, starts } of parsedSources) {
    walk(parsed.program, (node) => {
      if (node.type !== 'CallExpression') return;
      const name = egressName(node.callee);
      if (name === null) return;
      if (SHARED_EGRESS.has(name) && calleeParts(node.callee).receiver === null) return;
      if (callHasSignal(node)) return;
      const target = staticValue(node.arguments[0]);
      const key = `${file}|${name}|${target === '' ? '' : `'${target}'`}`;
      if (permitted.has(key)) {
        matched.add(key);
        return;
      }
      const receiver = calleeParts(node.callee).receiver;
      problems.push(
        `${file}:${lineOf(starts, node.start)} ${receiver === null ? '' : `${receiver}.`}${name}() has no AbortSignal in its arguments and does not go through src/http.ts`,
      );
    });
  }
  const stale = [...permitted.entries()]
    .filter(([key]) => !matched.has(key))
    .map(([, entry]) => `${entry.file} ${entry.callee}(${entry.target})`);
  return { problems, stale };
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const LEXICAL_TYPES = new Set(['Program', 'BlockStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement']);

function bindingNames(pattern: SyntaxNode | null | undefined, names: string[] = []): string[] {
  if (pattern === null || pattern === undefined) return names;
  if (pattern.type === 'Identifier') {
    names.push(pattern.name);
    return names;
  }
  if (pattern.type === 'AssignmentPattern') return bindingNames(pattern.left, names);
  if (pattern.type === 'RestElement') return bindingNames(pattern.argument, names);
  if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties) {
      if (property.type === 'RestElement') bindingNames(property.argument, names);
      else bindingNames(property.value, names);
    }
    return names;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) bindingNames(element, names);
  }
  return names;
}

function bindingScope(kind: string, ancestors: readonly SyntaxNode[]): SyntaxNode | null {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index];
    if (kind === 'var') {
      if (ancestor.type === 'Program' || FUNCTION_TYPES.has(ancestor.type)) return ancestor;
    } else if (LEXICAL_TYPES.has(ancestor.type)) {
      return ancestor;
    }
  }
  return null;
}

function addBinding(bindings: BindingMap, scope: SyntaxNode | null, name: string): Binding | null {
  if (scope === null) return null;
  let names = bindings.get(scope);
  if (names === undefined) {
    names = new Map();
    bindings.set(scope, names);
  }
  let binding = names.get(name);
  if (binding === undefined) {
    binding = { name, scope };
    names.set(name, binding);
  }
  return binding;
}

function resolveBinding(bindings: BindingMap, name: string, ancestors: readonly SyntaxNode[]): Binding | null {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const binding = bindings.get(ancestors[index])?.get(name);
    if (binding !== undefined) return binding;
  }
  return null;
}

export function timerProblems(
  sources: readonly GateSource[],
  parsedSources: readonly ParsedSource[] = sources.map(({ file, text }) => ({ file, ...parseModule(text, file) })),
): string[] {
  const problems: string[] = [];
  for (const { file, parsed, starts } of parsedSources) {
    const calls: Array<{ node: CallExpressionNode; ancestors: SyntaxNode[]; target: string }> = [];
    const bindings: BindingMap = new Map();
    walk(parsed.program, (node, ancestors) => {
      if (node.type === 'VariableDeclarator') {
        const declaration = ancestors.at(-1);
        const kind = declaration?.type === 'VariableDeclaration' ? declaration.kind : 'let';
        const scope = bindingScope(kind, ancestors);
        for (const name of bindingNames(node.id)) addBinding(bindings, scope, name);
        return;
      }
      if (node.type === 'FunctionDeclaration' && node.id?.type === 'Identifier') {
        addBinding(bindings, bindingScope('let', ancestors), node.id.name);
      }
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
        for (const parameter of node.params) {
          for (const name of bindingNames(parameter)) addBinding(bindings, node, name);
        }
      } else if (node.type === 'CatchClause' && node.param !== null && node.param !== undefined) {
        for (const name of bindingNames(node.param)) addBinding(bindings, node, name);
      }
      if (node.type !== 'CallExpression') return;
      const { name } = calleeParts(node.callee);
      if (!TIMERS.has(name) && !CLEAR_TO_SET.has(name)) return;
      const parent = ancestors.at(-1);
      let target = '';
      if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier' && parent.init === node) {
        target = parent.id.name;
      } else if (parent?.type === 'AssignmentExpression' && parent.left?.type === 'Identifier' && parent.right === node) {
        target = parent.left.name;
      }
      calls.push({ node, ancestors: [...ancestors], target });
    });
    for (const call of calls) {
      const name = calleeParts(call.node.callee).name;
      if (!TIMERS.has(name)) continue;
      const where = `${file}:${lineOf(starts, call.node.start)}`;
      const target = call.target;
      if (target === '') {
        problems.push(`${where} ${name}() drops its handle, so no ${TIMERS.get(name)}() can run`);
        continue;
      }
      let binding = resolveBinding(bindings, target, call.ancestors);
      if (binding === null) binding = addBinding(bindings, bindingScope('var', call.ancestors), target);
      const clearName = TIMERS.get(name);
      const cleared = calls.some((other) => {
        const otherName = calleeParts(other.node.callee).name;
        if (otherName !== clearName) return false;
        const argument = other.node.arguments[0];
        if (argument?.type !== 'Identifier' || argument.name !== target) return false;
        return resolveBinding(bindings, argument.name, other.ancestors) === binding;
      });
      if (!cleared) problems.push(`${where} ${name}() handle "${target}" is never passed to ${clearName}() in ${file}`);
    }
  }
  return problems;
}

const sample = (file: string, text: string): GateSource => ({ file, text });

const UNGUARDED = [
  sample('bad-fetch.ts', "export async function probe(url: string) {\n  return fetch(url, { method: 'GET' });\n}\n"),
  sample('bad-wreq.ts', "export async function probe(url: string) {\n  return wreq.fetch(url, { method: 'GET' });\n}\n"),
];

const GUARDED = [
  sample('good-signal.ts', 'export async function probe(url: string, signal: AbortSignal) {\n  return fetch(url, { signal });\n}\n'),
  sample(
    'good-any.ts',
    'export async function probe(url: string, signal: AbortSignal) {\n  return fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]) });\n}\n',
  ),
  sample('good-shared.ts', "export async function probe(url: string) {\n  return requestJSON(url, { method: 'GET' });\n}\n"),
  sample('ignored-declaration.ts', 'interface Probe {\n  fetch(request: string, signal?: AbortSignal): Promise<Response>;\n}\n'),
];

const UNCLEARED = [
  sample('bad-timer.ts', 'export function probe(run: () => void) {\n  const timer = setTimeout(run, 10);\n  return timer;\n}\n'),
  sample('bad-discard.ts', 'export function probe(run: () => void) {\n  setTimeout(run, 10);\n}\n'),
];

const CLEARED = [
  sample(
    'good-clear.ts',
    'export function probe(run: () => void) {\n  const timer = setTimeout(run, 10);\n  try {\n    run();\n  } finally {\n    clearTimeout(timer);\n  }\n}\n',
  ),
  sample('good-other.ts', 'export function probe(run: () => void) {\n  const timer = setTimeout(run, 10);\n  clearTimeout(timer);\n}\n'),
];

const root = rootOf(ROOT, process.argv.slice(2));
const exemptions = root === ROOT ? EXEMPTIONS : [];

async function auditSources() {
  const sources = await gateLoadSources(root, await gateFilesUnder(root, 'src', '.ts'));
  const parsedSources = sources.map(({ file, text }) => ({ file, ...parseModule(text, file) }));
  return { sources, parsedSources, ...deadlineProblems(sources, exemptions, parsedSources) };
}

let sourceAudit;
const audit = () => (sourceAudit ??= auditSources());

const CASES = [
  [
    'C160',
    async () => {
      const { sources, parsedSources, problems } = await audit();
      if (problems.length > 0) throw new Error(`${problems.length} unguarded outbound call site(s): ${problems.join(' | ')}`);
      const timers = timerProblems(sources, parsedSources);
      if (timers.length > 0) throw new Error(`${timers.length} timer site(s) without a clear: ${timers.join(' | ')}`);
      return `${sources.length} files under src/, every outbound call carries a signal or uses src/http.ts, every timer is cleared`;
    },
  ],
  [
    'C161',
    () => {
      const bad = deadlineProblems(UNGUARDED, []).problems;
      if (bad.length !== 2 || !bad[0].startsWith('bad-fetch.ts:2 ') || !bad[1].startsWith('bad-wreq.ts:2 ')) {
        throw new Error(`an unguarded fetch and an unguarded wreq.fetch must both be reported at line 2, got ${bad.join(' | ')}`);
      }
      const good = deadlineProblems(GUARDED, []).problems;
      if (good.length > 0)
        throw new Error(
          `a signal argument, AbortSignal.any, the shared requestJSON layer and declarations must pass, got ${good.join(' | ')}`,
        );
      return 'unguarded fetch and wreq.fetch are caught; signal, AbortSignal.any, the shared layer and declarations are allowed';
    },
  ],
  [
    'C162',
    () => {
      const bad = timerProblems(UNCLEARED);
      if (bad.length !== 2 || !bad[0].includes('bad-timer.ts:2') || !bad[1].includes('bad-discard.ts:2')) {
        throw new Error(`a timer without clearTimeout and a discarded timer handle must both be reported, got ${bad.join(' | ')}`);
      }
      const good = timerProblems(CLEARED);
      if (good.length > 0) throw new Error(`cleared timers must pass, got ${good.join(' | ')}`);
      return 'a timer without clearTimeout and a discarded handle are caught; cleared handles pass';
    },
  ],
  [
    'C163',
    async () => {
      const { stale } = await audit();
      if (stale.length > 0) throw new Error(`exemption(s) that no longer match a call site: ${stale.join(' | ')}`);
      if (exemptions.some((entry) => typeof entry.reason !== 'string' || entry.reason.length === 0)) {
        throw new Error('every exemption must state a reason');
      }
      const removed = deadlineProblems(
        [{ file: 'src/client/index.ts', text: "export async function probe() {\n  return fetch('/dsh-reach/health');\n}\n" }],
        [{ file: 'src/client/index.ts', callee: 'fetch', target: "'/dsh-reach/health'", reason: 'probe' }],
      );
      if (removed.stale.length > 0 || removed.problems.length > 0)
        throw new Error(
          `a matching exemption must settle the call, got stale ${removed.stale.join(' | ')} problems ${removed.problems.join(' | ')}`,
        );
      const gone = deadlineProblems([], exemptions);
      if (gone.stale.length !== exemptions.length)
        throw new Error(`every exemption must go stale when its call site is gone, got ${gone.stale.join(' | ') || 'none'}`);
      return `${exemptions.length} exemption(s), each still matching a call site and carrying a reason`;
    },
  ],
];

await runChecks(CASES, { note: 'colon' });
