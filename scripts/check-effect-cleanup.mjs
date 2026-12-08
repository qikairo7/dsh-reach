#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { closingOf, lineOf, lineStarts, rootOf, tokenize } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT = 'src/client/index.ts';
const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect']);
const REGISTRATIONS = new Set(['subscribe', 'addEventListener', 'setInterval', 'setTimeout', 'requestAnimationFrame', 'observe']);

const VOID_EXEMPTIONS = [
  {
    file: 'src/client/index.ts',
    callee: 'readCredentials',
    reason: 'readCredentialStatus 用 safeCall 把失败折成 credentialsError，设置页的提示行观察它',
  },
  { file: 'src/client/index.ts', callee: 'verify', reason: '函数体内 try/catch/finally 把失败写进 note 消息并复位 busy' },
  { file: 'src/client/index.ts', callee: 'readQuota', reason: '函数体内 try/catch/finally 把失败写进 note 消息并复位 busy' },
  { file: 'src/client/index.ts', callee: 'loadModels', reason: '函数体内 try/catch/finally 把失败写进 modelMessage 并复位 busy' },
  { file: 'src/client/index.ts', callee: 'savePage', reason: 'draft.save 的返回值与 noteKey 覆盖失败分支，事件回调不需要再挂 catch' },
  {
    file: 'src/providers/anysearchClient.ts',
    callee: 'operation.then',
    reason: 'then 的第二个参数是拒绝处理器，监听器在成功与失败两侧都移除',
  },
];

const CATCH_EXEMPTIONS = [
  { file: 'src/credentials.ts', enclosing: 'resolveOne', reason: '凭据服务解析失败时回落到 process.env 同名变量，调用方拿到回落值' },
  { file: 'src/enrich.ts', enclosing: 'isTechnicalSource', reason: 'URL 解析失败时回落到标题与网址的文本判定，返回值仍然确定' },
  { file: 'src/providerRunner.ts', enclosing: 'ready', reason: 'ready 抛错的 provider 按不可用跳过，由候选循环的返回值观察' },
];

function callbackBodyOf(tokens, start) {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const { kind } = tokens[index];
    if (depth === 0 && kind === SyntaxKind.EqualsGreaterThanToken) {
      const body = tokens[index + 1];
      if (body === undefined) return null;
      if (body.kind === SyntaxKind.OpenBraceToken) {
        const close = closingOf(tokens, index + 1);
        return close < 0 ? null : { start: index + 1, end: close, expression: false };
      }
      return { start: index + 1, end: index + 1, expression: true };
    }
    if (depth === 0 && kind === SyntaxKind.OpenBraceToken) {
      const close = closingOf(tokens, index);
      return close < 0 ? null : { start: index, end: close, expression: false };
    }
    if (depth === 0 && kind === SyntaxKind.SemicolonToken) return null;
    if (kind === SyntaxKind.OpenParenToken || kind === SyntaxKind.OpenBracketToken) depth += 1;
    else if (kind === SyntaxKind.CloseParenToken || kind === SyntaxKind.CloseBracketToken) depth -= 1;
  }
  return null;
}

function statementsOf(tokens, body) {
  const ranges = [];
  let start = body.start + 1;
  const inner = tokens[body.start].depth + 1;
  for (let index = body.start + 1; index < body.end; index += 1) {
    if (tokens[index].depth !== inner || tokens[index].kind !== SyntaxKind.SemicolonToken) continue;
    if (index > start) ranges.push({ start, end: index });
    start = index + 1;
  }
  if (body.end > start) ranges.push({ start, end: body.end });
  return ranges;
}

function cleanupOf(tokens, body) {
  if (body.expression) return null;
  const ranges = statementsOf(tokens, body);
  const last = ranges[ranges.length - 1];
  if (last === undefined) return null;
  const keyword = tokens[last.start];
  if (keyword.kind !== SyntaxKind.ReturnKeyword) return null;
  const value = tokens[last.start + 1];
  if (value === undefined) return null;
  if (value.kind === SyntaxKind.FunctionKeyword) return last.start;
  const arrow = tokens.slice(last.start + 1, last.end + 1).some((entry) => entry.kind === SyntaxKind.EqualsGreaterThanToken);
  if (arrow) return last.start;
  if (value.kind === SyntaxKind.Identifier && tokens[last.start + 2]?.kind !== SyntaxKind.DotToken) return last.start;
  return null;
}

export function effectProblems(sources) {
  const problems = [];
  const observed = [];
  for (const { file, text } of sources) {
    const tokens = tokenize(text);
    const starts = lineStarts(text);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.kind !== SyntaxKind.Identifier || !EFFECT_HOOKS.has(token.word)) continue;
      if (tokens[index + 1]?.kind !== SyntaxKind.OpenParenToken) continue;
      const hookClose = closingOf(tokens, index + 1);
      if (hookClose < 0 || tokens[hookClose + 1]?.kind === SyntaxKind.ColonToken) continue;
      const where = `${file}:${lineOf(starts, token.start)}`;
      const body = callbackBodyOf(tokens, index + 2);
      if (body === null) {
        problems.push(`${where} ${token.word} callback is not an inline function, so the scan cannot see its cleanup`);
        continue;
      }
      const registered = [];
      for (let cursor = body.start; cursor <= body.end; cursor += 1) {
        const entry = tokens[cursor];
        if (
          entry.kind === SyntaxKind.Identifier &&
          REGISTRATIONS.has(entry.word) &&
          tokens[cursor + 1]?.kind === SyntaxKind.OpenParenToken
        ) {
          registered.push(entry.word);
        }
      }
      const cleanup = cleanupOf(tokens, body);
      if (cleanup !== null) {
        observed.push(`${where} returns a cleanup at line ${lineOf(starts, tokens[cleanup].start)}`);
        continue;
      }
      if (registered.length === 0) {
        observed.push(`${where} registers no subscription, timer or listener, so it needs no cleanup`);
        continue;
      }
      problems.push(`${where} registers ${registered.map((name) => `${name}()`).join(', ')} but never returns a cleanup function`);
    }
  }
  return { problems, observed };
}

const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'try', 'else', 'do', 'with']);
const DECLARATION_KEYWORDS = new Set(['const', 'let', 'var', 'async', 'function']);

function matchingOpen(tokens, close, openKind, closeKind) {
  let depth = 0;
  for (let index = close; index >= 0; index -= 1) {
    if (tokens[index].kind === closeKind) depth += 1;
    else if (tokens[index].kind === openKind) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function parametersBefore(tokens, index) {
  let cursor = index - 1;
  if (tokens[cursor]?.kind === SyntaxKind.Identifier) {
    return tokens[cursor - 1]?.kind === SyntaxKind.AsyncKeyword ? cursor - 2 : cursor;
  }
  let angle = 0;
  while (cursor >= 0) {
    const { kind } = tokens[cursor];
    if (kind === SyntaxKind.GreaterThanToken) angle += 1;
    else if (kind === SyntaxKind.LessThanToken) angle -= 1;
    else if (angle === 0 && kind === SyntaxKind.CloseParenToken) break;
    else if (
      angle === 0 &&
      (kind === SyntaxKind.OpenBraceToken || kind === SyntaxKind.SemicolonToken || kind === SyntaxKind.ReturnKeyword)
    ) {
      return -1;
    }
    cursor -= 1;
  }
  if (cursor < 0) return -1;
  let depth = 0;
  for (let step = cursor; step >= 0; step -= 1) {
    const { kind } = tokens[step];
    if (kind === SyntaxKind.CloseParenToken) depth += 1;
    else if (kind === SyntaxKind.OpenParenToken) {
      depth -= 1;
      if (depth === 0) return step;
    }
  }
  return -1;
}

function nameBeforeParameters(tokens, open) {
  let cursor = open - 1;
  if (tokens[cursor]?.kind === SyntaxKind.GreaterThanToken)
    cursor = matchingOpen(tokens, cursor, SyntaxKind.LessThanToken, SyntaxKind.GreaterThanToken) - 1;
  const before = tokens[cursor];
  if (before?.kind === SyntaxKind.Identifier && !CONTROL.has(before.word) && !DECLARATION_KEYWORDS.has(before.word)) return before.word;
  if (before !== undefined && DECLARATION_KEYWORDS.has(before.word)) {
    for (let step = cursor - 1; step >= 0 && step >= cursor - 4; step -= 1) {
      const token = tokens[step];
      if (token.kind === SyntaxKind.Identifier && !CONTROL.has(token.word) && !DECLARATION_KEYWORDS.has(token.word)) return token.word;
      if (
        token.kind === SyntaxKind.SemicolonToken ||
        token.kind === SyntaxKind.OpenBraceToken ||
        token.kind === SyntaxKind.CloseBraceToken
      ) {
        return '';
      }
    }
  }
  if (before?.kind === SyntaxKind.EqualsToken) {
    const head = tokens[cursor - 1];
    if (head?.kind === SyntaxKind.Identifier) return head.word;
  }
  return '';
}

function functionBodyLabel(tokens, open) {
  let cursor = open - 1;
  if (tokens[cursor] === undefined) return '';
  if (tokens[cursor].kind === SyntaxKind.EqualsGreaterThanToken) {
    const parameters = parametersBefore(tokens, cursor);
    if (parameters < 0) return '';
    if (tokens[parameters].kind === SyntaxKind.Identifier) return tokens[parameters].word;
    return nameBeforeParameters(tokens, parameters);
  }
  let angle = 0;
  while (cursor >= 0) {
    const { kind } = tokens[cursor];
    if (kind === SyntaxKind.GreaterThanToken) angle += 1;
    else if (kind === SyntaxKind.LessThanToken) angle -= 1;
    else if (angle === 0) {
      if (kind === SyntaxKind.CloseParenToken) break;
      if (
        kind === SyntaxKind.OpenBraceToken ||
        kind === SyntaxKind.CloseBraceToken ||
        kind === SyntaxKind.SemicolonToken ||
        kind === SyntaxKind.EqualsToken ||
        kind === SyntaxKind.CommaToken
      ) {
        return '';
      }
    }
    cursor -= 1;
  }
  if (cursor < 0) return '';
  const parameters = matchingOpen(tokens, cursor, SyntaxKind.OpenParenToken, SyntaxKind.CloseParenToken);
  if (parameters < 0) return '';
  return nameBeforeParameters(tokens, parameters);
}

function enclosingName(tokens, index) {
  let best = '';
  let width = Number.POSITIVE_INFINITY;
  for (let cursor = 0; cursor < tokens.length; cursor += 1) {
    if (tokens[cursor].kind !== SyntaxKind.OpenBraceToken) continue;
    if (cursor >= index) break;
    const close = closingOf(tokens, cursor);
    if (close <= index) continue;
    if (close - cursor >= width) continue;
    const label = functionBodyLabel(tokens, cursor);
    if (label === '') continue;
    width = close - cursor;
    best = label;
  }
  return best;
}

function accessorOf(tokens, start) {
  const parts = [tokens[start].word];
  let index = start + 1;
  while (index < tokens.length && tokens[index].kind === SyntaxKind.DotToken && tokens[index + 1]?.kind === SyntaxKind.Identifier) {
    parts.push(tokens[index + 1].word);
    index += 2;
  }
  return tokens[index]?.kind === SyntaxKind.OpenParenToken ? parts.join('.') : null;
}

export function fireAndForgetProblems(sources, { voidExemptions = VOID_EXEMPTIONS, catchExemptions = CATCH_EXEMPTIONS } = {}) {
  const voidAllowed = new Map(voidExemptions.map((entry) => [`${entry.file}|${entry.callee}`, entry]));
  const catchAllowed = new Map(catchExemptions.map((entry) => [`${entry.file}|${entry.enclosing}`, entry]));
  const matchedVoid = new Set();
  const matchedCatch = new Set();
  const problems = [];
  const observed = [];
  for (const { file, text } of sources) {
    const tokens = tokenize(text);
    const starts = lineStarts(text);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      const where = `${file}:${lineOf(starts, token.start)}`;
      if (token.kind === SyntaxKind.VoidKeyword && tokens[index + 1]?.kind === SyntaxKind.Identifier) {
        const callee = accessorOf(tokens, index + 1);
        if (callee === null) continue;
        const key = `${file}|${callee}`;
        if (voidAllowed.has(key)) {
          matchedVoid.add(key);
          observed.push(`${where} void ${callee}() — ${voidAllowed.get(key).reason}`);
        } else {
          problems.push(`${where} void ${callee}(): nothing observes the rejection`);
        }
        continue;
      }
      if (token.kind !== SyntaxKind.CatchKeyword) continue;
      const open = tokens[index + 1];
      const close = tokens[index + 2];
      if (open?.kind !== SyntaxKind.OpenBraceToken || close?.kind !== SyntaxKind.CloseBraceToken) continue;
      const enclosing = enclosingName(tokens, index);
      const key = `${file}|${enclosing}`;
      if (catchAllowed.has(key)) {
        matchedCatch.add(key);
        observed.push(`${where} empty catch in ${enclosing}() — ${catchAllowed.get(key).reason}`);
      } else {
        problems.push(
          `${where} empty catch in ${enclosing === '' ? 'an anonymous scope' : `${enclosing}()`}: nothing observes the failure`,
        );
      }
    }
  }
  const staleVoid = voidExemptions.filter((entry) => !matchedVoid.has(`${entry.file}|${entry.callee}`));
  const staleCatch = catchExemptions.filter((entry) => !matchedCatch.has(`${entry.file}|${entry.enclosing}`));
  return { problems, observed, staleVoid, staleCatch };
}

async function sourceFiles(root, only) {
  if (only !== undefined) return [{ file: only, text: await readFile(join(root, only), 'utf8') }];
  const entries = await readdir(join(root, 'src'), { withFileTypes: true, recursive: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
  return Promise.all(files.map(async (file) => ({ file, text: await readFile(join(root, file), 'utf8') })));
}

const sample = (text) => [{ file: CLIENT, text }];

const CLEAN_EFFECTS = sample(
  [
    'const page = () => {',
    '  React.useEffect(() => {',
    '    const offDraft = draft.subscribe(bump);',
    '    return () => offDraft();',
    '  }, [draft]);',
    '  React.useEffect(() => {',
    "    if (draft.snapshot().status !== 'ready') return;",
    '    void readCredentials();',
    '  }, [signature]);',
    '};',
    '',
  ].join('\n'),
);

const LEAKING_EFFECT = sample(
  ['const page = () => {', '  React.useEffect(() => {', '    window.addEventListener("resize", bump);', '  }, [bump]);', '};', ''].join(
    '\n',
  ),
);

const OBSERVED_SITES = sample(
  [
    'const page = () => {',
    '  React.useEffect(() => {',
    '    const timer = setInterval(poll, 1_000);',
    '    return () => clearInterval(timer);',
    '  }, [poll]);',
    '};',
    '',
  ].join('\n'),
);

const SILENT_SITES = [
  ...sample(['const probe = async () => {', '  try {', '    await run();', '  } catch {}', '};', ''].join('\n')),
  ...sample(['const probe = () => {', '  void refresh();', '  return 1;', '};', ''].join('\n')),
];

const root = rootOf(ROOT, process.argv.slice(2));
const voidExemptions = root === ROOT ? VOID_EXEMPTIONS : [];
const catchExemptions = root === ROOT ? CATCH_EXEMPTIONS : [];

const CASES = [
  [
    'C164',
    async () => {
      const { problems, observed } = effectProblems(await sourceFiles(root, CLIENT));
      if (problems.length > 0) throw new Error(`${problems.length} effect(s) without cleanup: ${problems.join(' | ')}`);
      if (observed.length < 2) throw new Error(`only ${observed.length} effect(s) found in ${CLIENT}; the scan drifted`);
      return `${observed.length} effect(s): ${observed.join('; ')}`;
    },
  ],
  [
    'C165',
    () => {
      const leaking = effectProblems(LEAKING_EFFECT);
      if (leaking.problems.length !== 1 || !leaking.problems[0].startsWith(`${CLIENT}:2 `)) {
        throw new Error(`an effect that adds a listener without cleanup must be reported at line 2, got ${leaking.problems.join(' | ')}`);
      }
      const clean = effectProblems([...CLEAN_EFFECTS, ...OBSERVED_SITES]);
      if (clean.problems.length > 0)
        throw new Error(`a cleanup return and an effect with nothing to clean must pass, got ${clean.problems.join(' | ')}`);
      return 'a listener without cleanup is caught; a returned cleanup and an effect that needs none are allowed';
    },
  ],
  [
    'C166',
    async () => {
      const { problems } = fireAndForgetProblems(await sourceFiles(root), { voidExemptions, catchExemptions });
      if (problems.length > 0) throw new Error(`${problems.length} fire-and-forget site(s): ${problems.join(' | ')}`);
      return 'every void promise and empty catch either names an observer or carries an exemption that does';
    },
  ],
  [
    'C167',
    () => {
      const { problems } = fireAndForgetProblems(SILENT_SITES);
      const silent = problems.filter((problem) => problem.includes('nothing observes'));
      if (silent.length !== 2 || !silent[0].startsWith(`${CLIENT}:4 `) || !silent[1].startsWith(`${CLIENT}:2 `)) {
        throw new Error(`an empty catch and a bare void call must both be reported, got ${problems.join(' | ')}`);
      }
      const exempt = fireAndForgetProblems(SILENT_SITES, {
        voidExemptions: [{ file: CLIENT, callee: 'refresh', reason: 'the caller renders the returned flag' }],
        catchExemptions: [{ file: CLIENT, enclosing: 'probe', reason: 'the fallback value observes the failure' }],
      });
      if (exempt.problems.length > 0) throw new Error(`an exemption with a stated observer must pass, got ${exempt.problems.join(' | ')}`);
      return 'an empty catch and a bare void call are caught; exemptions that name their observer are allowed';
    },
  ],
  [
    'C168',
    async () => {
      const { staleVoid, staleCatch } = fireAndForgetProblems(await sourceFiles(root), { voidExemptions, catchExemptions });
      const stale = [
        ...staleVoid.map((entry) => `${entry.file} void ${entry.callee}()`),
        ...staleCatch.map((entry) => `${entry.file} ${entry.enclosing}()`),
      ];
      if (stale.length > 0) throw new Error(`exemptions no longer match a site, so they hide nothing: ${stale.join(' | ')}`);
      if ([...voidExemptions, ...catchExemptions].some((entry) => typeof entry.reason !== 'string' || entry.reason.length === 0)) {
        throw new Error('every exemption must state who observes the failure');
      }
      return `${voidExemptions.length} void site(s) and ${catchExemptions.length} empty catch(es) exempted, each matching a site with a stated observer`;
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
