#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModule, walk } from './module-syntax.mjs';
import { gateFilesUnder, gateLoadSources, lineOf, rootOf, runChecks } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT = 'src/client/page.ts';
const REGISTRATIONS = new Set(['subscribe', 'addEventListener', 'setInterval', 'setTimeout', 'requestAnimationFrame', 'observe']);

const VOID_EXEMPTIONS = [
  {
    file: 'src/client/page.ts',
    callee: 'readCredentials',
    reason: 'readCredentialStatus 用 safeCall 把失败折成 credentialsError，设置页的提示行观察它',
  },
  { file: 'src/client/page.ts', callee: 'verify', reason: '函数体内 try/catch/finally 把失败写进 note 消息并复位 busy' },
  { file: 'src/client/page.ts', callee: 'readQuota', reason: '函数体内 try/catch/finally 把失败写进 note 消息并复位 busy' },
  { file: 'src/client/page.ts', callee: 'savePage', reason: 'draft.save 的返回值与 noteKey 覆盖失败分支，事件回调不需要再挂 catch' },
];

const CATCH_EXEMPTIONS = [
  { file: 'src/credentials.ts', enclosing: 'resolveOne', reason: '凭据服务解析失败时回落到 process.env 同名变量，调用方拿到回落值' },
  { file: 'src/enrich.ts', enclosing: 'isTechnicalSource', reason: 'URL 解析失败时回落到标题与网址的文本判定，返回值仍然确定' },
  { file: 'src/providerRunner.ts', enclosing: 'ready', reason: 'ready 抛错的 provider 按不可用跳过，由候选循环的返回值观察' },
  {
    file: 'src/index.ts',
    enclosing: 'guardedCall',
    reason: 'guard 清理失败被隔离，原始 provider 错误随后原样重抛并继续由路由观察',
  },
];

const EFFECT_HOOK_NAMES = new Set(['useEffect', 'useLayoutEffect']);
const CALLBACK_TYPES = new Set(['ArrowFunctionExpression', 'FunctionExpression']);
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

function calleeName(callee) {
  if (callee?.type === 'Identifier') return callee.name;
  if (callee?.type === 'MemberExpression' && callee.computed === false && callee.property?.type === 'Identifier')
    return callee.property.name;
  if (callee?.type === 'MemberExpression' && callee.computed === true && callee.property?.type === 'Literal')
    return String(callee.property.value);
  return '';
}

function isCleanupValue(node) {
  if (node === null || node === undefined) return false;
  if (node.type === 'Identifier') return true;
  if (node.type === 'MemberExpression') return true;
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') return true;
  return node.type === 'CallExpression' && calleeName(node.callee) === 'subscribe';
}

export function effectProblems(sources) {
  const problems = [];
  const observed = [];
  for (const { file, text } of sources) {
    const { parsed, starts } = parseModule(text, file);
    walk(parsed.program, (node) => {
      if (node.type !== 'CallExpression' || !EFFECT_HOOK_NAMES.has(calleeName(node.callee))) return;
      const callback = node.arguments[0];
      const where = `${file}:${lineOf(starts, node.start)}`;
      if (callback === undefined || !CALLBACK_TYPES.has(callback.type)) {
        problems.push(`${where} ${calleeName(node.callee)} callback is not an inline function, so the scan cannot see its cleanup`);
        return;
      }
      const registered = [];
      const cleanupAt = [];
      const expressionCleanup =
        callback.type === 'ArrowFunctionExpression' && callback.body.type !== 'BlockStatement' && isCleanupValue(callback.body);
      if (expressionCleanup) cleanupAt.push(callback.body.start);
      else {
        const helpers = new Map();
        const directCalls = [];
        walk(callback.body, (entry, ancestors) => {
          const nestedFunction = ancestors.some((ancestor) => FUNCTION_TYPES.has(ancestor.type));
          if (nestedFunction) return;
          if (entry.type === 'CallExpression') {
            const name = calleeName(entry.callee);
            directCalls.push(name);
            if (REGISTRATIONS.has(name)) registered.push(name);
          }
          if (entry.type === 'FunctionDeclaration' && entry.id?.type === 'Identifier') helpers.set(entry.id.name, entry);
          if (CALLBACK_TYPES.has(entry.type)) {
            const parent = ancestors.at(-1);
            if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') helpers.set(parent.id.name, entry);
          }
        });
        const visited = new Set();
        const pending = [...directCalls];
        while (pending.length > 0) {
          const name = pending.pop();
          if (visited.has(name) || !helpers.has(name)) continue;
          visited.add(name);
          walk(helpers.get(name).body, (entry, ancestors) => {
            if (ancestors.some((ancestor) => FUNCTION_TYPES.has(ancestor.type))) return;
            if (entry.type !== 'CallExpression') return;
            const called = calleeName(entry.callee);
            if (REGISTRATIONS.has(called)) registered.push(called);
            pending.push(called);
          });
        }
        const statements = callback.body.body.filter((statement) => statement.type !== 'EmptyStatement');
        const last = statements.at(-1);
        if (last?.type === 'ReturnStatement' && isCleanupValue(last.argument)) cleanupAt.push(last.start);
      }
      if (cleanupAt.length > 0) {
        observed.push(`${where} returns a cleanup at line ${lineOf(starts, cleanupAt[0])}`);
        return;
      }
      if (registered.length === 0) {
        observed.push(`${where} registers no subscription, timer or listener, so it needs no cleanup`);
        return;
      }
      problems.push(`${where} registers ${registered.map((name) => `${name}()`).join(', ')} but never returns a cleanup function`);
    });
  }
  return { problems, observed };
}

function bindingName(node) {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression' && node.computed === false) return node.property?.name ?? '';
  return '';
}

function callName(node) {
  if (node?.type !== 'CallExpression') return '';
  return calleeName(node.callee);
}

function emptyCatch(catchNode) {
  return catchNode.body.body.length === 0 || (catchNode.body.body.length === 1 && catchNode.body.body[0].type === 'EmptyStatement');
}

function enclosingFunction(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index];
    if (node.type === 'FunctionDeclaration') return node.id?.name ?? '';
    if (node.type === 'MethodDefinition') return bindingName(node.key);
    if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      const parent = ancestors[index - 1];
      if (parent?.type === 'VariableDeclarator') return bindingName(parent.id);
      if (parent?.type === 'Property' || parent?.type === 'ObjectProperty') return bindingName(parent.key);
      continue;
    }
  }
  return '';
}

export function fireAndForgetProblems(sources, { voidExemptions = VOID_EXEMPTIONS, catchExemptions = CATCH_EXEMPTIONS } = {}) {
  const voidAllowed = new Map(voidExemptions.map((entry) => [`${entry.file}|${entry.callee}`, entry]));
  const catchAllowed = new Map(catchExemptions.map((entry) => [`${entry.file}|${entry.enclosing}`, entry]));
  const matchedVoid = new Set();
  const matchedCatch = new Set();
  const problems = [];
  const observed = [];
  for (const { file, text } of sources) {
    const { parsed, starts } = parseModule(text, file);
    walk(parsed.program, (node, ancestors) => {
      const where = `${file}:${lineOf(starts, node.start)}`;
      if (node.type === 'UnaryExpression' && node.operator === 'void') {
        if (node.argument.type === 'AwaitExpression') return;
        let expression = node.argument;
        while (expression?.type === 'ParenthesizedExpression') expression = expression.expression;
        if (expression?.type !== 'CallExpression' && expression?.type !== 'ChainExpression') return;
        const callee = expression.type === 'CallExpression' ? callName(expression) : calleeName(expression.expression?.callee);
        const key = `${file}|${callee}`;
        if (voidAllowed.has(key)) {
          matchedVoid.add(key);
          observed.push(`${where} void ${callee}() — ${voidAllowed.get(key).reason}`);
        } else {
          problems.push(`${where} void ${callee}(): nothing observes the rejection`);
        }
        return;
      }
      if (node.type !== 'CatchClause' || !emptyCatch(node)) return;
      const enclosing = enclosingFunction(ancestors);
      const key = `${file}|${enclosing}`;
      if (catchAllowed.has(key)) {
        matchedCatch.add(key);
        observed.push(`${where} empty catch in ${enclosing}() — ${catchAllowed.get(key).reason}`);
      } else {
        problems.push(
          `${where} empty catch in ${enclosing === '' ? 'an anonymous scope' : `${enclosing}()`}: nothing observes the failure`,
        );
      }
    });
  }
  const staleVoid = voidExemptions.filter((entry) => !matchedVoid.has(`${entry.file}|${entry.callee}`));
  const staleCatch = catchExemptions.filter((entry) => !matchedCatch.has(`${entry.file}|${entry.enclosing}`));
  return { problems, observed, staleVoid, staleCatch };
}

async function sourceFiles(root, only) {
  if (only !== undefined) return [{ file: only, text: await readFile(join(root, only), 'utf8') }];
  return gateLoadSources(root, await gateFilesUnder(root, 'src', '.ts'));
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
      const rows = [
        ['leaking', LEAKING_EFFECT, 1],
        ['clean', [...CLEAN_EFFECTS, ...OBSERVED_SITES], 0],
      ];
      for (const [name, sources, expected] of rows) {
        const { problems } = effectProblems(sources);
        if (problems.length !== expected || (name === 'leaking' && !problems[0].startsWith(`${CLIENT}:2 `)))
          throw new Error(`${name} effect row: expected ${expected} problem(s) (leaking at line 2), got ${problems.join(' | ')}`);
      }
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

await runChecks(CASES, { note: 'colon' });
