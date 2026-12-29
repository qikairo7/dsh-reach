import { createHash } from 'node:crypto';
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';
const PROCESS_CALLS = new Set(['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork']);
const GUARD_RE = /isPrivate|allow|deny|block|auth|token|permission|host|protocol|redirect|quota|limit|guard|policy/iu;
const SECRET_RE =
  /(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY|(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"]{8,}['"])/giu;

interface Param {
  name: string;
  def: string | null;
}
interface Fn {
  name: string;
  line: number;
  exported: boolean;
  params: Param[];
}
interface Call {
  path: string;
  fn: string;
  line: number;
  args: string[];
  test: boolean;
}
export interface Guard {
  line: number;
  tag: string;
}
export interface Parsed {
  path: string;
  fns: Fn[];
  calls: Call[];
  guards: Guard[];
  secrets: number[];
  parseFailed: boolean;
}
function lineOf(offsets: number[], pos: number): number {
  let lo = 0,
    hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((offsets[mid] ?? 0) <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function valueKey(node: ESTree.Node | null | undefined, source: string): string {
  if (!node) return '(无默认值)';
  if (node.type === 'Literal' && (typeof node.value === 'number' || typeof node.value === 'boolean' || node.value === null))
    return String(node.value);
  return `expr#${createHash('sha256').update(source.slice(node.start, node.end)).digest('hex')}`;
}

function calleeName(node: ESTree.Expression): string | null {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') return node.property.name;
  return null;
}

export function parseSource(path: string, source: string): Parsed {
  const result = parseSync(path, source);
  const processFunctions = new Set<string>();
  const processModules = new Set<string>();
  for (const item of result.program.body) {
    if (item.type !== 'ImportDeclaration' || item.importKind === 'type' || !/^(?:node:)?child_process$/u.test(item.source.value)) continue;
    for (const spec of item.specifiers) {
      if (spec.type !== 'ImportSpecifier') processModules.add(spec.local.name);
      else if (spec.importKind !== 'type' && spec.imported.type === 'Identifier' && PROCESS_CALLS.has(spec.imported.name))
        processFunctions.add(spec.local.name);
    }
  }
  const offsets = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === '\n') offsets.push(i + 1);
  const fns: Fn[] = [],
    calls: Call[] = [],
    guards: Guard[] = [],
    secrets: number[] = [];
  const test = /(?:^|\/)tests?\//u.test(path) || /\.e2e\.[cm]?ts$/u.test(path);
  const line = (pos: number) => lineOf(offsets, pos);
  const onFn = (fn: ESTree.Function | ESTree.ArrowFunctionExpression, nameHint?: string) => {
    const id = ('id' in fn && fn.id ? fn.id.name : undefined) ?? nameHint;
    if (!id) return;
    const exported = /\bexport\s+(?:default\s+)?(?:const\s+[\w$]+\s*=\s*)?$/u.test(source.slice(Math.max(0, fn.start - 120), fn.start));
    const params = fn.params.map((p): Param =>
      p.type === 'AssignmentPattern'
        ? { name: p.left.type === 'Identifier' ? p.left.name : '(解构)', def: valueKey(p.right, source) }
        : { name: p.type === 'Identifier' ? p.name : '(解构)', def: null },
    );
    fns.push({ name: id, line: line(fn.start), exported, params });
  };
  new Visitor({
    FunctionDeclaration(node) {
      onFn(node);
    },
    VariableDeclarator(node) {
      if (
        node.id.type === 'Identifier' &&
        node.init &&
        (node.init.type === 'ArrowFunctionExpression' || node.init.type === 'FunctionExpression')
      )
        onFn(node.init, node.id.name);
    },
    CallExpression(node) {
      const name = calleeName(node.callee);
      if (!name) return;
      calls.push({ path, fn: name, line: line(node.start), args: node.arguments.map((a) => valueKey(a, source)), test });
      if (name === 'eval') guards.push({ line: line(node.start), tag: '动态代码执行' });
      if (
        (node.callee.type === 'Identifier' && processFunctions.has(name)) ||
        (node.callee.type === 'MemberExpression' &&
          node.callee.object.type === 'Identifier' &&
          processModules.has(node.callee.object.name) &&
          PROCESS_CALLS.has(name))
      )
        guards.push({ line: line(node.start), tag: '子进程调用' });
    },
    Property(node) {
      if (node.key.type === 'Identifier' && node.key.name === 'shell' && node.value.type === 'Literal' && node.value.value === true)
        guards.push({ line: line(node.start), tag: 'shell: true 子进程配置' });
    },
    IfStatement(node) {
      if (GUARD_RE.test(source.slice(node.test.start, node.test.end))) guards.push({ line: line(node.start), tag: '条件守卫分支' });
    },
    ThrowStatement(node) {
      guards.push({ line: line(node.start), tag: 'throw 拒绝分支' });
    },
    AssignmentExpression(node) {
      if (
        node.left.type === 'MemberExpression' &&
        node.left.property.type === 'Identifier' &&
        /innerHTML|outerHTML/u.test(node.left.property.name)
      )
        guards.push({ line: line(node.start), tag: 'HTML 注入汇点' });
    },
  }).visit(result.program);
  for (const m of source.matchAll(SECRET_RE)) secrets.push(line(m.index ?? 0));
  return {
    path,
    fns: [...new Map(fns.map((f) => [`${f.name}:${f.line}`, f])).values()],
    calls,
    guards,
    secrets: [...new Set(secrets)],
    parseFailed: result.errors.length > 0,
  };
}
