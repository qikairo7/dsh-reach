import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { e2eCli } from './e2e-cli.ts';

export interface CollectionPair {
  readonly file?: unknown;
  readonly titlePath?: unknown;
  readonly target?: unknown;
  readonly agent?: unknown;
  readonly disposition?: unknown;
  readonly source?: unknown;
}

function sourceLine(pair: CollectionPair): number | undefined {
  if (!pair.source || typeof pair.source !== 'object') return undefined;
  const line = (pair.source as { line?: unknown }).line;
  return typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined;
}

function hasExplicitPlatforms(file: string, line: number | undefined): boolean {
  if (line === undefined) return false;
  try {
    const path = resolve(file);
    if (!existsSync(path)) return false;
    const lines = readFileSync(path, 'utf8').split(/\r?\n/u);
    const start = Math.max(0, line - 1);
    const declaration = lines.slice(start, Math.min(lines.length, start + 14)).join('\n');
    const head = declaration.split(/=>|\basync\b|\bfunction\b/u)[0] ?? declaration;
    if (/\bplatforms\s*:/u.test(head)) return true;
    const prefix = lines.slice(Math.max(0, start - 25), start + 2).join('\n');
    const lastDescribe = prefix.lastIndexOf('describe(');
    return lastDescribe >= 0 && /\bplatforms\s*:/u.test(prefix.slice(lastDescribe));
  } catch {
    return false;
  }
}

export function collectionProblems(pairs: readonly CollectionPair[]): string[] {
  if (!Array.isArray(pairs) || pairs.length === 0) return ['E2E 收集结果为空'];
  const problems: string[] = [];
  const seen = new Map<string, number>();
  const targets = new Map<string, { file: string; title: string; targets: Set<string> }>();
  for (const pair of pairs) {
    if (!pair || typeof pair !== 'object') {
      problems.push('E2E 收集项不是对象');
      continue;
    }
    const file = typeof pair.file === 'string' ? pair.file : '';
    const titlePath =
      Array.isArray(pair.titlePath) && pair.titlePath.every((item: unknown) => typeof item === 'string')
        ? (pair.titlePath as string[])
        : [];
    const target = typeof pair.target === 'string' ? pair.target : '';
    const agent = typeof pair.agent === 'string' ? pair.agent : '';
    if (!file || titlePath.length === 0 || !target) {
      problems.push('E2E 收集项缺少 file、titlePath 或 target');
      continue;
    }
    const key = `${file}\0${titlePath.join('\0')}\0${target}\0${agent}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (pair.disposition !== undefined && pair.disposition !== 'run') continue;
    if (hasExplicitPlatforms(file, sourceLine(pair))) continue;
    const identity = `${file}\0${titlePath.join('\0')}\0${agent}`;
    const entry = targets.get(identity) ?? { file, title: titlePath.join(' > '), targets: new Set<string>() };
    entry.targets.add(target);
    targets.set(identity, entry);
  }
  for (const [key, count] of seen) {
    if (count <= 1) continue;
    const [file, ...rest] = key.split('\0');
    const agent = rest.pop() ?? '';
    const target = rest.pop() ?? '';
    problems.push(`重复收集测试：${file ?? ''} :: ${rest.join(' > ')} [${target}${agent ? ` / ${agent}` : ''}]，共 ${count} 项`);
  }
  for (const entry of targets.values()) {
    if (entry.targets.size <= 1) continue;
    problems.push(`测试同时进入多个目标（${[...entry.targets].sort().join(', ')}），请声明 platforms：${entry.file} :: ${entry.title}`);
  }
  return [...new Set(problems)].sort();
}

export function listCollection(root = process.cwd()): CollectionPair[] {
  const result = spawnSync(process.execPath, [e2eCli, 'list', '--reporter', 'json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim().slice(0, 800);
    throw new Error(`e2e list 失败（退出码 ${result.status}）：${detail}`);
  }
  const parsed: unknown = JSON.parse(result.stdout);
  if (!parsed || typeof parsed !== 'object' || !('pairs' in parsed) || !Array.isArray((parsed as { pairs?: unknown }).pairs)) {
    throw new Error('e2e list 输出缺少 pairs 数组');
  }
  return (parsed as { pairs: CollectionPair[] }).pairs;
}

export function readCollection(path: string): CollectionPair[] {
  const parsed: unknown = JSON.parse(readFileSync(resolve(path), 'utf8'));
  if (!parsed || typeof parsed !== 'object' || !('pairs' in parsed) || !Array.isArray((parsed as { pairs?: unknown }).pairs)) {
    throw new Error('收集结果缺少 pairs 数组');
  }
  return (parsed as { pairs: CollectionPair[] }).pairs;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const { values } = parseArgs({ options: { input: { type: 'string' }, json: { type: 'boolean', default: false } } });
    const pairs = values.input ? readCollection(values.input) : listCollection();
    const problems = collectionProblems(pairs);
    if (problems.length > 0) {
      if (values.json) console.log(JSON.stringify({ ok: false, pairs: pairs.length, problems }, null, 2));
      else console.error(`check-e2e-collection failed:\n${problems.join('\n')}`);
      process.exitCode = 1;
    } else {
      console.log(
        values.json
          ? JSON.stringify({ ok: true, pairs: pairs.length, problems: [] })
          : `check-e2e-collection: passed (${pairs.length} collected)`,
      );
    }
  } catch (error) {
    console.error(`check-e2e-collection failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
