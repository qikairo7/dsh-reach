import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';
import { assertSha } from './collect.ts';

const MAX_LINES = 180;
const MAX_FILES = 80;
const CODE_RE = /\.(?:[cm]?[jt]sx?)$/iu;
const PROCESS_CALLS = new Set(['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork']);
const RISK_TAGS = new Set(['shell: true 子进程配置', '动态代码执行', '子进程调用', 'HTML 注入汇点']);
const GUARD_TAGS = new Set(['条件守卫分支', 'throw 拒绝分支']);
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
interface Guard {
  line: number;
  tag: string;
}
interface Parsed {
  path: string;
  fns: Fn[];
  calls: Call[];
  guards: Guard[];
  secrets: number[];
  parseFailed: boolean;
}
interface Change {
  status: string;
  path: string;
  oldPath?: string;
}
export interface EvidencePosition {
  path: string;
  line: number;
  tag: string;
}
export interface EvidenceFileScope {
  path: string;
  oldPath?: string;
  status: string;
  state: 'reviewed' | 'skipped';
  why: string;
}
export interface EvidenceScope {
  baseTip: string;
  head: string;
  mergeBase: string;
  safety: 'unverified';
  complete: boolean;
  truncated: boolean;
  totalChangedFiles: number;
  reviewedFiles: number;
  skippedFiles: number;
  addedRisks: EvidencePosition[];
  removedGuards: EvidencePosition[];
  files: EvidenceFileScope[];
}
export interface ReviewEvidenceResult {
  mergeBase: string;
  lines: string[];
  scope: EvidenceScope;
}

function safePath(p: string): boolean {
  return (
    p !== '' &&
    p.length <= 300 &&
    !/[-:/]/u.test(p[0] ?? '') &&
    !/^[a-zA-Z]:/u.test(p) &&
    !/[\0\n]/u.test(p) &&
    p.split('/').every((s) => s !== '..' && s !== '')
  );
}
function label(p: string): string {
  return p.replace(/[^\w./@ -]/gu, '_').slice(0, 140);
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

function describeDefault(value: string | null) {
  return value?.startsWith('expr#') ? '表达式（已隐藏）' : (value ?? '未设置');
}

function calleeName(node: ESTree.Expression): string | null {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') return node.property.name;
  return null;
}

function parseSource(path: string, source: string): Parsed {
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

interface DiffLineSets {
  added: Set<number>;
  removed: Set<number>;
  valid: boolean;
}

function diffLineSets(diff: string): DiffLineSets {
  const added = new Set<number>(),
    removed = new Set<number>();
  let oldLine = 0,
    newLine = 0,
    inHunk = false,
    valid = true;
  for (const raw of diff.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
      if (!m) {
        valid = false;
        inHunk = false;
        continue;
      }
      oldLine = Number(m[1]);
      newLine = Number(m[3]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+')) {
      added.add(newLine);
      newLine += 1;
    } else if (line.startsWith('-')) {
      removed.add(oldLine);
      oldLine += 1;
    } else if (line.startsWith(' ')) {
      oldLine += 1;
      newLine += 1;
    } else if (line !== '' && !line.startsWith('\\')) {
      valid = false;
    }
  }
  return { added, removed, valid };
}

function counts(items: readonly Guard[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const g of items) map.set(g.tag, (map.get(g.tag) ?? 0) + 1);
  return map;
}

function parseNameStatus(raw: string): Change[] {
  const tokens = raw.split('\0'),
    out: Change[] = [];
  for (let i = 0; i + 1 < tokens.length;) {
    const status = tokens[i++] ?? '';
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[i++] ?? '',
        path = tokens[i++] ?? '';
      out.push({ status: status[0] ?? 'R', path, oldPath });
    } else out.push({ status: status[0] ?? 'M', path: tokens[i++] ?? '' });
  }
  return out;
}

export function reviewEvidence(baseTip: string, head: string, allowedPaths: readonly string[]): ReviewEvidenceResult {
  const cwd = process.cwd();
  assertSha(baseTip, 'baseTip');
  assertSha(head, 'head');
  const run = (args: readonly string[], maxBuffer = 4 * 1024 * 1024): string =>
    execFileSync('git', ['--literal-pathspecs', ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    });
  const baseSha = run(['rev-parse', '--verify', `${baseTip}^{commit}`]).trim();
  const headSha = run(['rev-parse', '--verify', `${head}^{commit}`]).trim();
  const merges = run(['merge-base', '--all', baseSha, headSha]).trim().split(/\r?\n/u).filter(Boolean);
  const mergeBase = merges[0] ?? '';
  if (!mergeBase) throw new Error('未找到共同祖先 merge-base');
  const ahead = (sha: string) => run(['rev-list', '--count', `${mergeBase}..${sha}`]).trim();
  const rawAllowed = [...new Set(allowedPaths)];
  const allowed = rawAllowed.filter(safePath).slice(0, 120);
  const allowedSet = new Set(allowed);
  const chosen = (c: Change) => allowedSet.has(c.path) && (!c.oldPath || allowedSet.has(c.oldPath));
  const all = parseNameStatus(run(['diff', '--name-status', '-z', '-M', mergeBase, headSha, '--']));
  const inScopeAll = all.filter(chosen);
  const inScope = inScopeAll.slice(0, 120);
  const outScope = all.filter((c) => !chosen(c));
  const fileScopes: EvidenceFileScope[] = [];
  const addedRisks = new Map<string, EvidencePosition>();
  const removedGuards = new Map<string, EvidencePosition>();
  const addPosition = (map: Map<string, EvidencePosition>, item: EvidencePosition) => {
    map.set(`${item.path}:${item.line}:${item.tag}`, item);
  };
  let truncated = merges.length > 1 || rawAllowed.length > 120 || inScopeAll.length > 120;
  let complete = !truncated;
  const lines: string[] = [
    '审查性质：只读静态证据（未运行 PR 代码、未导入模块；静态推导不等于已验证行为）',
    `首尾 SHA：baseTip=${baseSha}，head=${headSha}，实际 merge-base=${mergeBase}（baseTip 领先 mergeBase ${ahead(baseSha)} 提交，head 领先 ${ahead(headSha)} 提交；差异基线取 merge-base）`,
    `允许路径限定：传入 ${rawAllowed.length} 项，合法纳入 ${allowed.length} 项；merge-base 范围内变更 ${inScopeAll.length} 个文件，范围外 ${outScope.length} 个（未展开分析）`,
  ];
  if (allowed.length === 0) lines.push('允许路径为空或全部非法：未读取允许范围外的差异正文。');
  if (outScope.length > 0)
    lines.push(
      `范围外未审示例：${outScope
        .slice(0, 5)
        .map((c) => label(c.path))
        .join(', ')}${outScope.length > 5 ? ' …' : ''}`,
    );
  for (const c of outScope) {
    let why = '不在允许路径 allowedPaths 内，未读取差异正文';
    if (c.oldPath && allowedSet.has(c.path)) {
      lines.push(`重命名未比较，merge-base 侧 ${label(c.oldPath)} 未授权。`);
      why = 'merge-base 侧旧路径未授权，重命名未比较';
    } else if (c.oldPath && allowedSet.has(c.oldPath)) {
      lines.push(`重命名未比较，head 侧 ${label(c.path)} 未授权。`);
      why = 'head 侧新路径未授权，重命名未比较';
    }
    fileScopes.push({ path: label(c.path), ...(c.oldPath ? { oldPath: label(c.oldPath) } : {}), status: c.status, state: 'skipped', why });
  }
  if (inScopeAll.length === 0) lines.push('无可用证据：未发现允许路径内的变更文件。');
  for (const c of inScopeAll.slice(120)) {
    fileScopes.push({
      path: label(c.path),
      ...(c.oldPath ? { oldPath: label(c.oldPath) } : {}),
      status: c.status,
      state: 'skipped',
      why: '文件数量超出审查预算未比较',
    });
  }
  const blob = (sha: string, path: string): string | null => {
    try {
      return run(['cat-file', 'blob', `${sha}:${path}`], 512 * 1024);
    } catch {
      return null;
    }
  };
  const headSrc = new Map<string, Parsed>();
  const baseSrc = new Map<string, Parsed>();
  const sourceCache = new Map<string, string | null>();
  const cachedBlob = (sha: string, path: string): string | null => {
    const key = `${sha}:${path}`;
    if (!sourceCache.has(key)) sourceCache.set(key, blob(sha, path));
    return sourceCache.get(key) ?? null;
  };
  const parsedAt = (side: Map<string, Parsed>, sha: string, path: string): Parsed | undefined => {
    const existing = side.get(path);
    if (existing) return existing;
    const raw = cachedBlob(sha, path);
    if (raw === null) return undefined;
    const parsed = parseSource(path, raw);
    side.set(path, parsed);
    return parsed;
  };
  for (const item of allowed.filter((x) => CODE_RE.test(x)).slice(0, MAX_FILES)) {
    parsedAt(headSrc, headSha, item);
    parsedAt(baseSrc, mergeBase, item);
  }
  if (allowed.filter((p) => CODE_RE.test(p)).length > MAX_FILES) {
    truncated = true;
    complete = false;
  }
  const allHeadCalls = [...headSrc.values()].flatMap((s) => s.calls);
  const allBaseCalls = [...baseSrc.values()].flatMap((s) => s.calls);
  for (const change of inScope) {
    const p = label(change.path);
    const basePath = change.oldPath ?? change.path;
    const rename = change.oldPath ? `（由 ${label(change.oldPath)} 重命名，previous_filename 已核对）` : '';
    if (!CODE_RE.test(change.path)) {
      lines.push(`无可用证据：未发现 ${p} 的代码安全或回归证据（非 JS/TS 文件）${rename}。`);
      fileScopes.push({
        path: p,
        ...(change.oldPath ? { oldPath: label(change.oldPath) } : {}),
        status: change.status,
        state: 'skipped',
        why: '非 JS/TS 文件，仅确认变更状态，未做代码安全分析',
      });
      continue;
    }
    const patch = diffLineSets(
      run([
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--unified=0',
        '-M',
        mergeBase,
        headSha,
        '--',
        basePath,
        ...(change.oldPath && change.oldPath !== change.path ? [change.path] : []),
      ]),
    );
    if (!patch.valid) {
      fileScopes.push({ path: p, status: change.status, state: 'skipped', why: '无法解析差异位置' });
      continue;
    }
    if (change.status === 'D') {
      lines.push(`主体移除：${p} 代码文件在 head 被删除，其导出与防护不再存在。`);
      const b = parsedAt(baseSrc, mergeBase, basePath);
      if (b && !b.parseFailed) {
        for (const g of b.guards)
          if (GUARD_TAGS.has(g.tag) && patch.removed.has(g.line)) addPosition(removedGuards, { path: p, line: g.line, tag: g.tag });
        const removedExported = b.fns.filter((f) => f.exported);
        if (removedExported.length)
          lines.push(
            `  删除文件移除导出：${removedExported
              .slice(0, 4)
              .map((f) => f.name)
              .join('、')}（未验证外部引用）`,
          );
        fileScopes.push({ path: p, status: 'D', state: 'reviewed', why: '已核对删除文件在 merge-base 的导出与 diff 旧侧删除行防护位置' });
      } else {
        complete = false;
        fileScopes.push({ path: p, status: 'D', state: 'skipped', why: '删除文件在 merge-base 的正文不可用，未核对防护' });
      }
      continue;
    }
    const h = headSrc.get(change.path),
      b = change.status === 'A' ? emptyParsed(change.path) : parsedAt(baseSrc, mergeBase, basePath);
    if (!h || !b || h.parseFailed || b.parseFailed) {
      complete = false;
      lines.push(`${p} 缺少可解析的文件内容，未比较该文件。`);
      fileScopes.push({
        path: p,
        ...(change.oldPath ? { oldPath: label(change.oldPath) } : {}),
        status: change.status,
        state: 'skipped',
        why: h?.parseFailed || b?.parseFailed ? 'AST 解析存在语法错误，证据不完整' : '文件内容不可用或超出读取预算',
      });
      continue;
    }
    const hc = counts(h.guards);
    const bc = counts(b.guards);
    for (const g of h.guards)
      if (RISK_TAGS.has(g.tag) && patch.added.has(g.line)) addPosition(addedRisks, { path: p, line: g.line, tag: g.tag });
    for (const g of b.guards)
      if (GUARD_TAGS.has(g.tag) && patch.removed.has(g.line))
        addPosition(removedGuards, { path: basePath === change.path ? p : label(basePath), line: g.line, tag: g.tag });
    lines.push(
      `文件 ${p} 状态=${change.status}${rename}：分析函数 ${h.fns.length} 个${h.parseFailed ? '（AST 存在语法错误，证据不完整）' : ''}`,
    );
    for (const f of h.fns.filter((fn) => fn.exported && !b.fns.some((bf) => bf.name === fn.name)).slice(0, 4))
      lines.push(`  新增能力：导出 ${f.name}（${p}:${f.line}，参数 ${f.params.length} 个），调用方见同名静态匹配`);
    for (const bf of b.fns.filter((fn) => fn.exported && !h.fns.some((f) => f.name === fn.name)).slice(0, 4))
      lines.push(`  移除主体：导出 ${bf.name}（merge-base:${bf.line}）在 head 同名声明中缺失`);
    const callers = allHeadCalls.filter((c) => !c.test && h.fns.some((f) => f.exported && f.name === c.fn));
    lines.push(
      `  访问主体线索（同名调用）：${
        callers
          .slice(0, 4)
          .map((c) => `${label(c.path)}:${c.line}`)
          .join('、') || '允许范围内未识别直接调用方'
      }。实际身份和权限需另行核实。`,
    );
    const localAdded = [...addedRisks.values()].filter((item) => item.path === p);
    const localRemoved = [...removedGuards.values()].filter((item) => item.path === (basePath === change.path ? p : label(basePath)));
    for (const tag of new Set([...localAdded, ...localRemoved].map((item) => item.tag))) {
      const addedAt = localAdded.filter((item) => item.tag === tag);
      const removedAt = localRemoved.filter((item) => item.tag === tag);
      if (addedAt.length)
        lines.push(
          `  防护/风险结构变化：${tag} 计数 ${bc.get(tag) ?? 0} → ${hc.get(tag) ?? 0}（head 位置 ${addedAt.map((item) => `${p}:${item.line}`).join(', ')}，diff 新侧新增行，未验证触发条件）`,
        );
      if (removedAt.length)
        lines.push(
          `  防护/风险结构变化：${tag} 计数 ${bc.get(tag) ?? 0} → ${hc.get(tag) ?? 0}（merge-base 位置 ${removedAt.map((item) => `${label(basePath)}:${item.line}`).join(', ')}，diff 旧侧删除行，未验证触发条件）`,
        );
      if (RISK_TAGS.has(tag) && (addedAt.length > 0 || (hc.get(tag) ?? 0) > (bc.get(tag) ?? 0)))
        lines.push(`  危险能力新增提示：${tag} 可能扩大执行面，未验证输入可控性`);
    }
    for (const f of h.fns.filter((fn) => fn.exported && !b.fns.some((bf) => bf.name === fn.name) && patch.added.has(fn.line)).slice(0, 2))
      addPosition(addedRisks, { path: p, line: f.line, tag: `新增导出 ${f.name}` });
    for (const bf of b.fns.filter((fn) => fn.exported && !h.fns.some((f) => f.name === fn.name) && patch.removed.has(fn.line)).slice(0, 2))
      addPosition(removedGuards, { path: label(basePath), line: bf.line, tag: `移除导出 ${bf.name}` });
    const survive = h.guards.filter((g) => GUARD_TAGS.has(g.tag) && !patch.added.has(g.line) && (bc.get(g.tag) ?? 0) > 0).slice(0, 2);
    if (survive.length)
      lines.push(
        `  仍适用的防护（静态存在，未验证覆盖所有分支）：${survive.map((g) => `${p}:${g.line}（${g.tag}，基线已有同类且该行未删除）`).join('；')}`,
      );
    const secrets = h.secrets.filter((l) => patch.added.has(l) || change.status === 'A');
    for (const line of secrets) addPosition(addedRisks, { path: p, line, tag: '疑似新增密钥/凭据字面量（值已隐藏）' });
    if (secrets.length)
      lines.push(
        `  安全提示：${secrets
          .slice(0, 4)
          .map((l) => `${p}:${l}`)
          .join(', ')} 疑似新增密钥/凭据字面量（值已隐藏）`,
      );
    for (const hf of h.fns) {
      const bf = b.fns.find((f) => f.name === hf.name);
      if (!bf) continue;
      hf.params.forEach((param, index) => {
        const prev = bf.params[index];
        if (!prev || prev.def === param.def) return;
        const omittedAfter = allHeadCalls.filter((c) => c.fn === hf.name && c.args.length <= index);
        const omittedBefore = allBaseCalls.filter((c) => c.fn === hf.name && c.args.length <= index);
        const shared = omittedAfter.filter((ac) =>
          omittedBefore.some(
            (bcCall) => bcCall.path === ac.path && bcCall.args.length === ac.args.length && bcCall.args.every((v, i) => v === ac.args[i]),
          ),
        );
        const callers = omittedAfter.filter((c) => !c.test),
          tests = omittedAfter.filter((c) => c.test);
        lines.push(
          `  默认值变更与同输入对比：${hf.name} 第 ${index + 1} 参数 ${param.name}（${p}:${hf.line}）默认值由 ${describeDefault(prev.def)} 变为 ${describeDefault(param.def)}`,
        );
        lines.push(
          `    可达省略参数调用方（AST 同名静态匹配）：${
            callers.length
              ? callers
                  .slice(0, 4)
                  .map((c) => `${label(c.path)}:${c.line}(省略，实参 ${c.args.length} 个)`)
                  .join('，')
              : '未找到省略该参数的调用方'
          }`,
        );
        lines.push(
          `    同一输入在两版本：${shared.length ? `${shared.length} 处调用的实参表达式相同，均省略第 ${index + 1} 项。运行时输入和结果未验证。` : '未匹配到相同实参的两版本调用样本'}`,
        );
        lines.push(
          `    现有测试线索：${
            tests.length
              ? `${tests
                  .slice(0, 4)
                  .map((c) => `${label(c.path)}:${c.line}`)
                  .join('，')}（存在同名测试调用，未确认断言覆盖该默认值）`
              : '未发现同名测试调用，测试覆盖无证据'
          }`,
        );
      });
    }
    fileScopes.push({
      path: p,
      ...(change.oldPath ? { oldPath: label(change.oldPath) } : {}),
      status: change.status,
      state: 'reviewed',
      why: `已按 diff ${change.status === 'A' ? '新侧新增行' : '旧/新侧改动行'}核对导出、防护、风险结构、凭据模式与默认参数静态证据（未验证运行时行为）`,
    });
  }
  if (lines.length >= MAX_LINES) {
    truncated = true;
    complete = false;
  }
  const files = fileScopes.sort((a, b) => a.path.localeCompare(b.path) || a.status.localeCompare(b.status));
  complete = complete && !truncated && files.length === all.length && files.every((file) => file.state === 'reviewed');
  const scope: EvidenceScope = {
    baseTip: baseSha,
    head: headSha,
    mergeBase,
    safety: 'unverified',
    complete,
    truncated,
    totalChangedFiles: all.length,
    reviewedFiles: files.filter((f) => f.state === 'reviewed').length,
    skippedFiles: files.filter((f) => f.state === 'skipped').length,
    addedRisks: [...addedRisks.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.tag.localeCompare(b.tag)),
    removedGuards: [...removedGuards.values()].sort(
      (a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.tag.localeCompare(b.tag),
    ),
    files,
  };
  lines.push(
    `已审代码文件 ${scope.reviewedFiles} 个，跳过或未完整审查 ${scope.skippedFiles} 个。完整覆盖=${scope.complete ? '是' : '否'}，截断=${scope.truncated ? '是' : '否'}。实际安全性未经验证。`,
  );
  const kept =
    lines.length > MAX_LINES
      ? [...lines.slice(0, MAX_LINES - 1), '已截断：部分文件、候选 merge-base 或证据条目超出预算未列出，证据不完整。']
      : lines.slice(0, MAX_LINES);
  return { mergeBase, lines: kept, scope };
}

function emptyParsed(path: string): Parsed {
  return { path, fns: [], calls: [], guards: [], secrets: [], parseFailed: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [baseArg = '', headArg = '', ...rest] = process.argv.slice(2);
  let allowed: string[] = rest;
  if (rest.length === 1 && rest[0]?.trim().startsWith('[')) {
    const parsed: unknown = JSON.parse(rest[0]);
    if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== 'string')) throw new Error('CLI 允许路径须为字符串数组');
    allowed = parsed;
  }
  process.stdout.write(`${JSON.stringify(reviewEvidence(baseArg, headArg, allowed), null, 2)}\n`);
}
