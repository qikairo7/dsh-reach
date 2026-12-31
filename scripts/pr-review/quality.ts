import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { allowCleanup, allowReviewedMerge, confident } from './merge-policy.ts';
import { historyPath, reviewPolicy, validateDecision } from './feedback.ts';
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';
import { classifyPullPaths } from '../green-zone.ts';
import { assertSha } from './collect.ts';

function git(...args: string[]) {
  return execFileSync('git', ['--literal-pathspecs', ...args], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function changes(base: string, head: string, staged = false) {
  const fields = git(
    'diff',
    ...(staged ? ['--cached'] : []),
    '--name-status',
    '-z',
    '--find-renames',
    base,
    ...(head ? [head] : []),
    '--',
  ).split('\0');
  const files = [];
  for (let i = 0; fields[i];) {
    const status = fields[i++];
    const previous = fields[i++];
    const path = status.startsWith('R') ? fields[i++] : previous;
    files.push({ status, path, previous });
  }
  if (!head && !staged)
    for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
      files.push({ status: 'A', path, previous: path });
    }
  return files;
}

export function inspect(base: string, head: string, staged = false) {
  const files = changes(base, head, staged);
  const zone = classifyPullPaths(
    files.flatMap((f) => [f.path, f.previous]),
    base,
    staged ? '' : head,
  );
  const signals = {
    files: files.length,
    sourceAdded: 0,
    sourceDeleted: 0,
    testsAdded: 0,
    testsDeleted: 0,
    functions: 0,
    forwarders: 0,
    emptyCatches: 0,
    trailingBareReturns: 0,
  };
  const problems: string[] = [];
  const violations: Array<{ location: string; rule: string; fix: string }> = [];
  const report = (location: string, rule: string, fix: string) => {
    violations.push({ location, rule, fix });
    problems.push(`${location} ${rule}；${fix}`);
  };
  const patches: string[] = [];
  for (const { path, previous, status } of files) {
    if (!['src/', 'tests/', 'scripts/', 'config/'].some((prefix) => path.startsWith(prefix)) || !/\.tsx?$/u.test(path)) continue;
    if (!/^[\w./-]+$/u.test(path)) throw new Error('Unsupported TypeScript path. Manual review required.');
    const removed = status === 'D';
    const source = removed ? '' : head ? git('show', `${head}:${path}`) : staged ? git('show', `:${path}`) : readFileSync(path, 'utf8');
    const lines = source.split('\n');
    const added = new Set<number>();
    let deleted = 0;
    if (status === 'A') {
      const lineCount = lines.at(-1) === '' ? lines.length - 1 : lines.length;
      for (let n = 1; n <= lineCount; n++) added.add(n);
    } else {
      const diff = git(
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        ...(staged ? ['--cached'] : []),
        '--unified=0',
        base,
        ...(head ? [head] : []),
        '--',
        ...[...new Set([previous, path])],
      );
      for (const m of diff.matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gmu)) {
        deleted += Number(m[1] ?? 1);
        for (let n = 0; n < Number(m[3] ?? 1); n++) added.add(Number(m[2]) + n);
      }
    }
    if (path.startsWith('tests/')) {
      signals.testsAdded += added.size;
      signals.testsDeleted += deleted;
    } else {
      signals.sourceAdded += added.size;
      signals.sourceDeleted += deleted;
    }
    if (!added.size) continue;
    const parsed = parseSync(path, source);
    if (parsed.errors.length) throw new Error(`${path} cannot be parsed`);
    const offsets = lines.map(() => 0);
    for (let i = 1; i < lines.length; i++) offsets[i] = offsets[i - 1] + lines[i - 1].length + 1;
    function lineAt(offset: number) {
      return offsets.findLastIndex((start) => start <= offset) + 1;
    }
    const drop: number[] = [];
    function inspectFunction(fn: ESTree.Function | ESTree.ArrowFunctionExpression) {
      const body = fn.body;
      if (!body) return;
      const last = body.type === 'BlockStatement' ? body.body.at(-1) : body;
      if (added.has(lineAt(fn.start))) {
        signals.functions++;
        const value = last?.type === 'ReturnStatement' ? last.argument : last;
        if (
          value?.type === 'CallExpression' &&
          (body.type !== 'BlockStatement' || body.body.length === 1) &&
          fn.params.length === value.arguments.length &&
          fn.params.every(
            (p, i) => p.type === 'Identifier' && value.arguments[i].type === 'Identifier' && p.name === value.arguments[i].name,
          )
        )
          signals.forwarders++;
      }
      if (!zone.eligible || fn.async || fn.generator || last?.type !== 'ReturnStatement' || last.argument || !/^src\/\w+\.ts$/u.test(path))
        return;
      const n = lineAt(last.start);
      if (added.has(n) && lines[n - 1].trim() === 'return;' && source.slice(last.start, last.end) === 'return;') drop.push(n);
    }
    new Visitor({
      FunctionDeclaration: inspectFunction,
      FunctionExpression: inspectFunction,
      ArrowFunctionExpression: inspectFunction,
      TSNonNullExpression(node) {
        const n = lineAt(node.end - 1);
        if (added.has(n)) report(`${path}:${n}`, 'non-null assertion', '改用判空、类型守卫或提前返回，禁止 ! 断言');
      },
      CatchClause(node) {
        const n = lineAt(node.start);
        const [first] = node.body.body;
        if (!first && added.has(n)) signals.emptyCatches++;
        if (
          node.body.body.length === 1 &&
          first.type === 'ThrowStatement' &&
          first.argument.type === 'Identifier' &&
          node.param?.type === 'Identifier' &&
          first.argument.name === node.param.name &&
          added.has(lineAt(first.start))
        )
          report(`${path}:${lineAt(first.start)}`, 'redundant catch and rethrow', '删除仅原样重抛的 try/catch，让异常直接向上抛出');
      },
      CallExpression(node) {
        if (!path.startsWith('tests/') || node.callee.type !== 'MemberExpression') return;
        const { object, property } = node.callee;
        if (
          property.type !== 'Identifier' ||
          property.name !== 'toBe' ||
          object.type !== 'CallExpression' ||
          object.callee.type !== 'Identifier' ||
          object.callee.name !== 'expect'
        )
          return;
        const [actual] = object.arguments;
        const [expected] = node.arguments;
        const n = lineAt(node.start);
        if (added.has(n) && actual?.type === 'Literal' && expected?.type === 'Literal' && actual.value === expected.value)
          report(`${path}:${n}`, 'tautological assertion', '改为断言公开入口的真实返回值、状态或错误');
      },
    }).visit(parsed.program);
    if (!drop.length) continue;
    drop.sort((a, b) => a - b);
    signals.trailingBareReturns += drop.length;
    const after = lines.filter((_, i) => !drop.includes(i + 1)).join('\n');
    if (parseSync(path, after).errors.length) throw new Error('Cleanup failed syntax validation');
    patches.push(`--- a/${path}\n+++ b/${path}\n` + drop.map((n, i) => `@@ -${n},1 +${n - i - 1},0 @@\n-${lines[n - 1]}\n`).join(''));
  }
  return { zone, signals, problems, violations, patch: patches.join('') };
}

function requireClean(head: string) {
  if (git('rev-parse', 'HEAD').trim() !== head || git('status', '--porcelain', '--untracked-files=normal'))
    throw new Error('Expected a clean checkout of the reviewed head.');
}

async function main() {
  const [mode, baseTip, revision, output, record, pr, run, attempt] = process.argv.slice(2);
  if (!['check', 'gate', 'clean', 'review'].includes(mode)) throw new Error('Use check, gate, clean or review.');
  const head = revision ? assertSha(revision, 'head') : mode === 'check' ? '' : git('rev-parse', 'HEAD').trim();
  const stagedEnv = process.env.DSH_QUALITY_STAGED === '1';
  const base =
    process.env.DSH_QUALITY_BASE?.trim() && /^[0-9a-f]{40}$/u.test(process.env.DSH_QUALITY_BASE.trim())
      ? process.env.DSH_QUALITY_BASE.trim()
      : baseTip
        ? git('merge-base', assertSha(baseTip, 'base'), head || 'HEAD').trim()
        : git('rev-parse', 'HEAD').trim();
  if (mode !== 'check' && !baseTip) throw new Error('Specify a full base SHA.');
  if (mode === 'clean') requireClean(head);
  const { zone, signals, problems, violations, patch } = inspect(base, head, mode === 'check' && stagedEnv);
  console.log(JSON.stringify({ base, head, signals }));
  if (problems.length) {
    const shown = violations.slice(0, 8);
    const remaining = violations.slice(shown.length);
    let suffix = '';
    if (remaining.length > 0) {
      const directory = mkdtempSync(join(tmpdir(), 'dsh-quality-'));
      const detail = join(directory, 'problems.log');
      writeFileSync(detail, problems.join('\n') + '\n');
      suffix = `；其余 ${remaining.length} 项见 ${detail}：${remaining.map(({ location, rule }) => `${location} ${rule}`).join('；')}`;
    }
    console.log(shown.map(({ location, rule, fix }) => `${location} ${rule}；${fix}`).join('；') + suffix);
    throw new Error('Incremental quality checks failed.');
  }
  const hasHistory = Boolean(git('ls-tree', base, '--', historyPath));
  const history = hasHistory ? JSON.parse(git('show', base + ':' + historyPath)) : [];
  if (mode === 'check') {
    if (hasHistory || git('ls-files', '--', historyPath) || git('ls-files', '--others', '--exclude-standard', '--', historyPath)) {
      const current = JSON.parse(head ? git('show', head + ':' + historyPath) : readFileSync(historyPath, 'utf8'));
      reviewPolicy(current);
      if (!isDeepStrictEqual(history, current.slice(0, history.length))) throw new Error('Review history must be append-only.');
    }
    return;
  }
  if (!zone.eligible) throw new Error(zone.reason);
  if (mode === 'clean' && !patch) return;
  const { threshold, autoCleanup } = reviewPolicy(history);
  console.log(JSON.stringify({ threshold, autoCleanup }));
  const { judge } = await import('./jev.ts');
  const decision = await judge(signals, threshold);
  console.log(JSON.stringify(decision));
  if (mode === 'review') return;
  if (mode === 'gate') {
    const pending = Boolean(patch) && decision.remove && confident(decision.confidence * 100);
    if (record) {
      const observation = validateDecision({
        pr: Number(pr),
        run: Number(run),
        attempt: Number(attempt),
        base,
        head,
        model: decision.model,
        score: decision.score,
        confidence: decision.confidence,
        threshold,
        patch: pending ? createHash('sha256').update(patch).digest('hex') : null,
      });
      writeFileSync(record, JSON.stringify(observation) + '\n', { flag: 'wx' });
    }
    if (pending && output && base === baseTip) writeFileSync(output, patch, { flag: 'wx' });
    if (!allowReviewedMerge(base === baseTip, decision.score * 50, pending, threshold, decision.confidence * 100))
      throw new Error('Jev veto or outdated base. Review the PR before merging.');
    return;
  }
  if (!decision.remove) return;
  if (!allowCleanup(base === baseTip, autoCleanup, Boolean(patch), decision.remove, decision.confidence * 100))
    throw new Error('Automatic cleanup suspended or base is stale. Review the patch manually.');
  requireClean(head);
  for (const flag of ['--check', '--apply']) {
    execFileSync('git', ['apply', '--unidiff-zero', flag, '-'], { input: patch, timeout: 10000, stdio: 'pipe' });
  }
  console.log('Local cleanup applied. Review git diff and rerun checks.');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Quality review failed.');
    process.exitCode = 1;
  });
