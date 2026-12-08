#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { closingOf, lineOf, lineStarts, rootOf, tokenize } from './gates-lib.mjs';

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
const EXEMPTIONS = [
  {
    file: 'src/client/index.ts',
    callee: 'fetch',
    target: "'/dsh-reach/health'",
    reason: '同源宿主管理路由，目标写死成相对路径不出网，生命周期跟页面事件走',
  },
  {
    file: 'src/client/index.ts',
    callee: 'fetch',
    target: "'/dsh-reach/quotas'",
    reason: '同源宿主管理路由，目标写死成相对路径不出网，生命周期跟页面事件走',
  },
  {
    file: 'src/client/index.ts',
    callee: 'fetch',
    target: "'/dsh-reach/models'",
    reason: '同源宿主管理路由，目标写死成相对路径不出网，生命周期跟页面事件走',
  },
];

function isDeclaration(tokens, index, close) {
  const previous = tokens[index - 1];
  if (previous?.kind === SyntaxKind.AsyncKeyword || previous?.kind === SyntaxKind.FunctionKeyword) return true;
  const after = tokens[close + 1];
  return after?.kind === SyntaxKind.OpenBraceToken || after?.kind === SyntaxKind.ColonToken;
}

function carriesSignal(text, tokens, open, close) {
  for (let index = open + 1; index < close; index += 1) {
    const word = text.slice(tokens[index].start, tokens[index].end);
    if (SIGNAL_NAME.test(word)) return true;
  }
  return false;
}

function firstLiteral(text, tokens, open) {
  const token = tokens[open + 1];
  if (token === undefined) return '';
  if (token.kind === SyntaxKind.StringLiteral || token.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
    return text.slice(token.start, token.end);
  }
  return '';
}

function receiverOf(text, tokens, index) {
  const previous = tokens[index - 1];
  if (previous?.kind !== SyntaxKind.DotToken) return null;
  const head = tokens[index - 2];
  return head === undefined ? null : text.slice(head.start, head.end);
}

function egressName(text, tokens, index) {
  const token = tokens[index];
  if (token.kind !== SyntaxKind.Identifier) return null;
  const name = text.slice(token.start, token.end);
  const receiver = receiverOf(text, tokens, index);
  if (receiver === WREQ_RECEIVER) return WREQ_EGRESS.has(name) ? name : null;
  if (receiver === null) return RAW_EGRESS.has(name) || SHARED_EGRESS.has(name) ? name : null;
  return RAW_EGRESS.has(name) ? name : null;
}

export function deadlineProblems(sources, exemptions = EXEMPTIONS) {
  const permitted = new Map(exemptions.map((entry) => [`${entry.file}|${entry.callee}|${entry.target}`, entry]));
  const matched = new Set();
  const problems = [];
  for (const { file, text } of sources) {
    const tokens = tokenize(text);
    const starts = lineStarts(text);
    for (let index = 0; index < tokens.length; index += 1) {
      const name = egressName(text, tokens, index);
      if (name === null) continue;
      const open = tokens[index + 1];
      if (open?.kind !== SyntaxKind.OpenParenToken) continue;
      const close = closingOf(tokens, index + 1);
      if (close < 0 || isDeclaration(tokens, index, close)) continue;
      if (SHARED_EGRESS.has(name) && receiverOf(text, tokens, index) === null) continue;
      if (carriesSignal(text, tokens, index + 1, close)) continue;
      const key = `${file}|${name}|${firstLiteral(text, tokens, index + 1)}`;
      if (permitted.has(key)) {
        matched.add(key);
        continue;
      }
      const receiver = receiverOf(text, tokens, index);
      problems.push(
        `${file}:${lineOf(starts, tokens[index].start)} ${receiver === null ? '' : `${receiver}.`}${name}() has no AbortSignal in its arguments and does not go through src/http.ts`,
      );
    }
  }
  const stale = [...permitted.entries()]
    .filter(([key]) => !matched.has(key))
    .map(([, entry]) => `${entry.file} ${entry.callee}(${entry.target})`);
  return { problems, stale };
}

function accessorAt(text, tokens, index) {
  const parts = [text.slice(tokens[index].start, tokens[index].end)];
  let cursor = index + 1;
  while (tokens[cursor]?.kind === SyntaxKind.DotToken && tokens[cursor + 1]?.kind === SyntaxKind.Identifier) {
    parts.push(text.slice(tokens[cursor + 1].start, tokens[cursor + 1].end));
    cursor += 2;
  }
  return { name: parts.join('.'), next: cursor };
}

export function timerProblems(sources) {
  const problems = [];
  for (const { file, text } of sources) {
    const tokens = tokenize(text);
    const starts = lineStarts(text);
    const cleared = new Set();
    for (let index = 0; index < tokens.length; index += 1) {
      const word = text.slice(tokens[index].start, tokens[index].end);
      for (const clear of TIMERS.values()) {
        if (word !== clear) continue;
        if (tokens[index + 1]?.kind !== SyntaxKind.OpenParenToken) continue;
        if (tokens[index + 2]?.kind !== SyntaxKind.Identifier) continue;
        cleared.add(accessorAt(text, tokens, index + 2).name);
      }
    }
    for (let index = 0; index < tokens.length; index += 1) {
      const word = text.slice(tokens[index].start, tokens[index].end);
      if (!TIMERS.has(word) || tokens[index].kind !== SyntaxKind.Identifier) continue;
      if (tokens[index + 1]?.kind !== SyntaxKind.OpenParenToken) continue;
      const where = `${file}:${lineOf(starts, tokens[index].start)}`;
      const target =
        tokens[index - 1]?.kind === SyntaxKind.EqualsToken && tokens[index - 2]?.kind === SyntaxKind.Identifier
          ? accessorNameBefore(text, tokens, index - 2)
          : null;
      if (target === null) {
        problems.push(`${where} ${word}() drops its handle, so no ${TIMERS.get(word)}() can run`);
        continue;
      }
      if (!cleared.has(target)) problems.push(`${where} ${word}() handle "${target}" is never passed to ${TIMERS.get(word)}() in ${file}`);
    }
  }
  return problems;
}

function accessorNameBefore(text, tokens, index) {
  const parts = [text.slice(tokens[index].start, tokens[index].end)];
  let cursor = index - 1;
  while (tokens[cursor]?.kind === SyntaxKind.DotToken && tokens[cursor - 1]?.kind === SyntaxKind.Identifier) {
    parts.unshift(text.slice(tokens[cursor - 1].start, tokens[cursor - 1].end));
    cursor -= 2;
  }
  return parts.join('.');
}

async function sourcesUnder(root) {
  const entries = await readdir(join(root, 'src'), { withFileTypes: true, recursive: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
  return Promise.all(files.map(async (file) => ({ file, text: await readFile(join(root, file), 'utf8') })));
}

const sample = (file, text) => ({ file, text });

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

const CASES = [
  [
    'C160',
    async () => {
      const sources = await sourcesUnder(root);
      const { problems } = deadlineProblems(sources, exemptions);
      if (problems.length > 0) throw new Error(`${problems.length} unguarded outbound call site(s): ${problems.join(' | ')}`);
      const timers = timerProblems(sources);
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
      const { stale } = deadlineProblems(await sourcesUnder(root), exemptions);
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
