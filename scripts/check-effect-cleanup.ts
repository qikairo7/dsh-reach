#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModule, walk } from './module-syntax.ts';
import type { ParsedModule, SyntaxNode } from './module-syntax.ts';
import { gateFilesUnder, lineOf, rootOf, runChecks, type GateSource } from './gates-lib.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLIENT = 'src/client/page.ts';
const RESOURCE_CLEANUPS = new Map([
  ['subscribe', 'subscription'],
  ['addEventListener', 'listener'],
  ['setInterval', 'interval'],
  ['setTimeout', 'timeout'],
  ['requestAnimationFrame', 'frame'],
  ['observe', 'observer'],
]);
const CLEANUP_KINDS = new Map([
  ['removeEventListener', 'listener'],
  ['clearInterval', 'interval'],
  ['clearTimeout', 'timeout'],
  ['cancelAnimationFrame', 'frame'],
  ['disconnect', 'observer'],
]);

interface VoidExemption {
  file: string;
  callee: string;
  reason: string;
}
interface CatchExemption {
  file: string;
  enclosing: string;
  reason: string;
}
interface EffectResource {
  kind: string;
  key: string | null;
}
interface ParsedSource extends ParsedModule {
  file: string;
}
type SourceInput = GateSource | ParsedSource;
type CallExpressionNode = Extract<SyntaxNode, { type: 'CallExpression' }>;
type CatchClauseNode = Extract<SyntaxNode, { type: 'CatchClause' }>;
type HelperNode = Extract<SyntaxNode, { async: boolean; generator: boolean; body: SyntaxNode | null }>;

const VOID_EXEMPTIONS: VoidExemption[] = [
  {
    file: 'src/client/page.ts',
    callee: 'readCredentials',
    reason: 'readCredentialStatus 用 safeCall 把失败折成 credentialsError，设置页的提示行观察它',
  },
  { file: 'src/client/page.ts', callee: 'verify', reason: '函数体内 try/catch/finally 把失败写进 note 消息并复位 busy' },
  { file: 'src/client/page.ts', callee: 'readQuota', reason: '函数体内 try/catch/finally 把失败写进 note 消息并复位 busy' },
  { file: 'src/client/page.ts', callee: 'savePage', reason: 'draft.save 的返回值与 noteKey 覆盖失败分支，事件回调不需要再挂 catch' },
];

const CATCH_EXEMPTIONS: CatchExemption[] = [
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
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
type CallbackNode = Extract<SyntaxNode, { type: 'ArrowFunctionExpression' | 'FunctionExpression' }>;

function isCallbackNode(node: SyntaxNode | null | undefined): node is CallbackNode {
  return node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';
}

function calleeName(callee: SyntaxNode | null | undefined): string {
  if (callee?.type === 'Identifier') return callee.name;
  if (callee?.type === 'MemberExpression' && callee.computed === false && callee.property?.type === 'Identifier')
    return callee.property.name;
  if (callee?.type === 'MemberExpression' && callee.computed === true && callee.property?.type === 'Literal')
    return String(callee.property.value);
  return '';
}

function unwrap(node: SyntaxNode | null | undefined): SyntaxNode | null | undefined {
  while (node !== null && node !== undefined) {
    if (
      node.type === 'ChainExpression' ||
      node.type === 'ParenthesizedExpression' ||
      node.type === 'TSAsExpression' ||
      node.type === 'TSNonNullExpression' ||
      node.type === 'TSSatisfiesExpression'
    ) {
      node = node.expression;
      continue;
    }
    break;
  }
  return node;
}

function effectHelpers(callback: CallbackNode): { helpers: Map<string, HelperNode>; cleanupBindings: Set<string> } {
  const helpers = new Map<string, HelperNode>();
  const cleanupBindings = new Set<string>();
  walk(callback.body, (node, ancestors) => {
    if (ancestors.some((ancestor) => FUNCTION_TYPES.has(ancestor.type))) return;
    if (node.type === 'FunctionDeclaration' && node.id?.type === 'Identifier') helpers.set(node.id.name, node);
    if (node.type !== 'VariableDeclarator' || node.id?.type !== 'Identifier') return;
    if (isCallbackNode(node.init)) helpers.set(node.id.name, node.init);
    const init = unwrap(node.init);
    if (init?.type === 'CallExpression' && calleeName(init.callee) === 'subscribe') cleanupBindings.add(node.id.name);
  });
  return { helpers, cleanupBindings };
}

function reachableCalls(
  body: SyntaxNode | null | undefined,
  helpers: ReadonlyMap<string, HelperNode>,
): Array<{ node: CallExpressionNode; ancestors: SyntaxNode[] }> {
  const calls: Array<{ node: CallExpressionNode; ancestors: SyntaxNode[] }> = [];
  const pending: Array<SyntaxNode | null | undefined> = [body];
  const visited = new Set<SyntaxNode>();
  while (pending.length > 0) {
    const root = pending.pop();
    if (root === null || root === undefined || visited.has(root)) continue;
    visited.add(root);
    walk(root, (node, ancestors) => {
      if (ancestors.some((ancestor) => FUNCTION_TYPES.has(ancestor.type))) return;
      if (node.type !== 'CallExpression') return;
      calls.push({ node, ancestors: [...ancestors] });
      const helper = helpers.get(calleeName(node.callee));
      if (helper !== undefined) pending.push(helper.body);
    });
  }
  return calls;
}

function staticReference(raw: SyntaxNode | null | undefined): string | null {
  const node = unwrap(raw);
  if (node?.type === 'Identifier') return `id:${node.name}`;
  if (node?.type === 'Literal' && ['number', 'string'].includes(typeof node.value)) return `literal:${String(node.value)}`;
  if (node?.type === 'MemberExpression' && node.computed === false && node.property?.type === 'Identifier') {
    const object = staticReference(node.object);
    return object === null ? null : `${object}.${node.property.name}`;
  }
  return null;
}

function listenerKey(call: CallExpressionNode): string | null {
  const event = unwrap(call.arguments[0]);
  const handler = staticReference(call.arguments[1]);
  return event?.type !== 'Literal' || typeof event.value !== 'string' || handler === null ? null : `${event.value}\u0000${handler}`;
}

function resourceKey(kind: string, call: CallExpressionNode, ancestors: readonly SyntaxNode[]): string | null {
  if (kind === 'interval' || kind === 'timeout') {
    for (let index = ancestors.length - 1; index >= 0; index -= 1) {
      const ancestor = ancestors[index];
      if (ancestor.type === 'VariableDeclarator' && unwrap(ancestor.init) === call && ancestor.id?.type === 'Identifier') {
        return `id:${ancestor.id.name}`;
      }
    }
    return null;
  }
  return kind === 'listener' ? listenerKey(call) : null;
}

function cleanupKey(kind: string, call: CallExpressionNode): string | null {
  if (kind === 'interval' || kind === 'timeout') return staticReference(call.arguments[0]);
  return kind === 'listener' ? listenerKey(call) : null;
}

function cleanupKindsOf(
  value: SyntaxNode | null | undefined,
  helpers: ReadonlyMap<string, HelperNode>,
  cleanupBindings: ReadonlySet<string>,
  seen: Set<HelperNode> = new Set(),
): EffectResource[] {
  const node = unwrap(value);
  if (node === null || node === undefined) return [];
  if (node.type === 'Identifier') {
    if (cleanupBindings.has(node.name)) return [{ kind: 'subscription', key: null }];
    const helper = helpers.get(node.name);
    if (helper === undefined || seen.has(helper)) return [];
    seen.add(helper);
    return cleanupKindsOf(helper, helpers, cleanupBindings, seen);
  }
  if (node.type !== 'FunctionDeclaration' && node.type !== 'FunctionExpression' && node.type !== 'ArrowFunctionExpression') {
    return node.type === 'CallExpression' && calleeName(node.callee) === 'subscribe' ? [{ kind: 'subscription', key: null }] : [];
  }
  const kinds: EffectResource[] = [];
  for (const { node: call } of reachableCalls(node.body, helpers)) {
    const name = calleeName(call.callee);
    const kind = CLEANUP_KINDS.get(name);
    if (kind !== undefined) kinds.push({ kind, key: cleanupKey(kind, call) });
    if (cleanupBindings.has(name)) kinds.push({ kind: 'subscription', key: null });
  }
  return kinds;
}

function parseSource({ file, text }: GateSource): ParsedSource {
  return { file, ...parseModule(text, file) };
}

function parsedSourceOf(source: SourceInput): ParsedSource {
  return 'parsed' in source ? source : parseSource(source);
}

export function effectProblems(sources: readonly SourceInput[]): { problems: string[]; observed: string[] } {
  const problems: string[] = [];
  const observed: string[] = [];
  for (const source of sources) {
    const { file, parsed, starts } = parsedSourceOf(source);
    walk(parsed.program, (node) => {
      if (node.type !== 'CallExpression' || !EFFECT_HOOK_NAMES.has(calleeName(node.callee))) return;
      const callback = node.arguments[0];
      const where = `${file}:${lineOf(starts, node.start)}`;
      if (callback === undefined || !isCallbackNode(callback)) {
        problems.push(`${where} ${calleeName(node.callee)} callback is not an inline function, so the scan cannot see its cleanup`);
        return;
      }
      const { helpers, cleanupBindings } = effectHelpers(callback);
      const registered: EffectResource[] = [];
      for (const { node: call, ancestors } of reachableCalls(callback.body, helpers)) {
        const kind = RESOURCE_CLEANUPS.get(calleeName(call.callee));
        if (kind !== undefined) registered.push({ kind, key: resourceKey(kind, call, ancestors) });
      }
      if (registered.length === 0) {
        observed.push(`${where} registers no subscription, timer or listener, so it needs no cleanup`);
        return;
      }
      const statements =
        callback.body.type === 'BlockStatement' ? callback.body.body.filter((statement) => statement.type !== 'EmptyStatement') : [];
      const last = statements.at(-1);
      const returned = callback.body.type === 'BlockStatement' ? (last?.type === 'ReturnStatement' ? last.argument : null) : callback.body;
      const cleanupKinds = cleanupKindsOf(returned, helpers, cleanupBindings);
      const missing = registered.filter(
        (resource) =>
          !cleanupKinds.some(
            (cleanup) => cleanup.kind === resource.kind && (resource.key === null || cleanup.key === null || cleanup.key === resource.key),
          ),
      );
      const registeredKinds = [...new Set(registered.map(({ kind }) => kind))];
      if (missing.length === 0) {
        assert.ok(returned !== null && returned !== undefined);
        observed.push(`${where} cleans up ${registeredKinds.join(', ')} at line ${lineOf(starts, returned.start)}`);
        return;
      }
      const missingKinds = [...new Set(missing.map(({ kind }) => kind))];
      problems.push(`${where} registers ${registeredKinds.join(', ')} but its cleanup does not release ${missingKinds.join(', ')}`);
    });
  }
  return { problems, observed };
}

function bindingName(node: SyntaxNode | null | undefined): string {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression' && node.computed === false) return node.property.name;
  return '';
}

function callName(node: SyntaxNode | null | undefined): string {
  if (node?.type !== 'CallExpression') return '';
  return calleeName(node.callee);
}

function emptyCatch(catchNode: CatchClauseNode): boolean {
  return catchNode.body.body.length === 0 || (catchNode.body.body.length === 1 && catchNode.body.body[0].type === 'EmptyStatement');
}

function enclosingFunction(ancestors: readonly SyntaxNode[]): string {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index];
    if (node.type === 'FunctionDeclaration') return node.id?.name ?? '';
    if (node.type === 'MethodDefinition') return bindingName(node.key);
    if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      const parent = ancestors[index - 1];
      if (parent?.type === 'VariableDeclarator') return bindingName(parent.id);
      if (parent?.type === 'Property') return bindingName(parent.key);
      continue;
    }
  }
  return '';
}

export function fireAndForgetProblems(
  sources: readonly SourceInput[],
  {
    voidExemptions = VOID_EXEMPTIONS,
    catchExemptions = CATCH_EXEMPTIONS,
  }: { voidExemptions?: readonly VoidExemption[]; catchExemptions?: readonly CatchExemption[] } = {},
): { problems: string[]; observed: string[]; staleVoid: VoidExemption[]; staleCatch: CatchExemption[] } {
  const voidAllowed = new Map(voidExemptions.map((entry) => [`${entry.file}|${entry.callee}`, entry]));
  const catchAllowed = new Map(catchExemptions.map((entry) => [`${entry.file}|${entry.enclosing}`, entry]));
  const matchedVoid = new Set<string>();
  const matchedCatch = new Set<string>();
  const problems: string[] = [];
  const observed: string[] = [];
  for (const source of sources) {
    const { file, parsed, starts } = parsedSourceOf(source);
    walk(parsed.program, (node, ancestors) => {
      const where = `${file}:${lineOf(starts, node.start)}`;
      if (node.type === 'UnaryExpression' && node.operator === 'void') {
        if (node.argument.type === 'AwaitExpression') return;
        let expression: SyntaxNode | null = node.argument;
        while (expression?.type === 'ParenthesizedExpression') expression = expression.expression;
        if (expression?.type !== 'CallExpression' && expression?.type !== 'ChainExpression') return;
        const callee =
          expression.type === 'CallExpression'
            ? callName(expression)
            : expression.expression?.type === 'CallExpression'
              ? calleeName(expression.expression.callee)
              : '';
        const key = `${file}|${callee}`;
        const exemption = voidAllowed.get(key);
        if (exemption !== undefined) {
          matchedVoid.add(key);
          observed.push(`${where} void ${callee}() — ${exemption.reason}`);
        } else {
          problems.push(`${where} void ${callee}(): nothing observes the rejection`);
        }
        return;
      }
      if (node.type !== 'CatchClause' || !emptyCatch(node)) return;
      const enclosing = enclosingFunction(ancestors);
      const key = `${file}|${enclosing}`;
      const exemption = catchAllowed.get(key);
      if (exemption !== undefined) {
        matchedCatch.add(key);
        observed.push(`${where} empty catch in ${enclosing}() — ${exemption.reason}`);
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

const sample = (text: string): GateSource[] => [{ file: CLIENT, text }];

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

const EFFECT_REGRESSIONS = [
  {
    name: 'no effects',
    sources: [],
    expected: 0,
  },
  {
    name: 'single effect without resources',
    sources: sample(['const page = () => {', '  React.useEffect(() => {', '    focus();', '  }, []);', '};', ''].join('\n')),
    expected: 0,
  },
  {
    name: 'undefined cleanup',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    window.addEventListener("resize", bump);',
        '    return undefined;',
        '  }, [bump]);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 1,
  },
  {
    name: 'empty cleanup',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    const timer = setTimeout(poll, 1_000);',
        '    void timer;',
        '    return () => {};',
        '  }, [poll]);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 1,
  },
  {
    name: 'partial helper cleanup',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    const bind = () => {',
        '      window.addEventListener("resize", bump);',
        '      return setInterval(poll, 1_000);',
        '    };',
        '    const timer = bind();',
        '    return () => clearInterval(timer);',
        '  }, [bump, poll]);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 1,
  },
  {
    name: 'one of two timers cleared',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    const fast = setInterval(pollFast, 100);',
        '    const slow = setInterval(pollSlow, 1_000);',
        '    return () => clearInterval(fast);',
        '  }, [pollFast, pollSlow]);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 1,
  },
  {
    name: 'listener removed with another handler',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    window.addEventListener("resize", onResize);',
        '    return () => window.removeEventListener("resize", onOther);',
        '  }, [onResize, onOther]);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 1,
  },
  {
    name: 'refactored cleanup',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    const bind = () => {',
        '      window.addEventListener("resize", bump);',
        '      return setInterval(poll, 1_000);',
        '    };',
        '    const timer = bind();',
        '    const unbind = () => {',
        '      window.removeEventListener("resize", bump);',
        '      clearInterval(timer);',
        '    };',
        '    return unbind;',
        '  }, [bump, poll]);',
        '  React.useLayoutEffect(async () => {',
        '    await refresh();',
        '  }, []);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 0,
  },
  {
    name: 'observer and animation frame cleanup',
    sources: sample(
      [
        'const page = () => {',
        '  React.useEffect(() => {',
        '    const observer = new ResizeObserver(render);',
        '    observer.observe(node);',
        '    const frame = requestAnimationFrame(render);',
        '    return () => {',
        '      observer.disconnect();',
        '      cancelAnimationFrame(frame);',
        '    };',
        '  }, [node, render]);',
        '};',
        '',
      ].join('\n'),
    ),
    expected: 0,
  },
];

const SILENT_SITES = [
  ...sample(['const probe = async () => {', '  try {', '    await run();', '  } catch {}', '};', ''].join('\n')),
  ...sample(['const probe = () => {', '  void refresh();', '  return 1;', '};', ''].join('\n')),
];

const root = rootOf(ROOT, process.argv.slice(2));
const voidExemptions = root === ROOT ? VOID_EXEMPTIONS : [];
const catchExemptions = root === ROOT ? CATCH_EXEMPTIONS : [];

async function readSource(file: string): Promise<GateSource> {
  return { file, text: await readFile(join(root, file), 'utf8') };
}

let sources: Promise<ParsedSource[]> | undefined;
const loadSources = () =>
  (sources ??= gateFilesUnder(root, 'src', '.ts').then((files) =>
    Promise.all(files.map(async (file) => parseSource(await readSource(file)))),
  ));

async function auditFireAndForget() {
  return fireAndForgetProblems(await loadSources(), { voidExemptions, catchExemptions });
}

let sourceAudit: Promise<ReturnType<typeof fireAndForgetProblems>> | undefined;
const audit = () => (sourceAudit ??= auditFireAndForget());

let effectAudit: Promise<ReturnType<typeof effectProblems>> | undefined;
const auditEffects = () =>
  (effectAudit ??= loadSources().then((loaded) => effectProblems(loaded.filter(({ file }) => file.startsWith('src/client/')))));

const CASES = [
  [
    'C164',
    async () => {
      const { problems, observed } = await auditEffects();
      if (problems.length > 0) throw new Error(`${problems.length} effect(s) without cleanup: ${problems.join(' | ')}`);
      return `${observed.length} effect(s): ${observed.join('; ')}`;
    },
  ],
  [
    'C165',
    () => {
      const rows: Array<readonly [string, readonly SourceInput[], number]> = [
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
    'C169',
    () => {
      for (const { name, sources, expected } of EFFECT_REGRESSIONS) {
        const { problems } = effectProblems(sources);
        if (problems.length !== expected)
          throw new Error(`${name}: expected ${expected} problem(s), got ${problems.join(' | ') || 'none'}`);
      }
      return 'fake cleanups and partial cleanup are caught; refactored cleanup and an async effect without resources are allowed';
    },
  ],
  [
    'C166',
    async () => {
      const { problems } = await audit();
      if (problems.length > 0) throw new Error(`${problems.length} fire-and-forget site(s): ${problems.join(' | ')}`);
      return 'every void promise and empty catch either names an observer or carries an exemption that does';
    },
  ],
  [
    'C167',
    () => {
      const sources = SILENT_SITES.map(parseSource);
      const { problems } = fireAndForgetProblems(sources);
      const silent = problems.filter((problem) => problem.includes('nothing observes'));
      if (silent.length !== 2 || !silent[0].startsWith(`${CLIENT}:4 `) || !silent[1].startsWith(`${CLIENT}:2 `)) {
        throw new Error(`an empty catch and a bare void call must both be reported, got ${problems.join(' | ')}`);
      }
      const exempt = fireAndForgetProblems(sources, {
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
      const { staleVoid, staleCatch } = await audit();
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
