import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { e2eCli } from './e2e-cli.ts';

export interface CollectionPair {
  readonly file?: unknown;
  readonly titlePath?: unknown;
  readonly target?: unknown;
}

export function collectionProblems(pairs: readonly CollectionPair[]): string[] {
  if (!Array.isArray(pairs) || pairs.length === 0) return ['E2E 收集结果为空'];
  const problems: string[] = [];
  const seen = new Map<string, number>();
  const targets = new Map<string, Set<string>>();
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
    if (!file || titlePath.length === 0 || !target) {
      problems.push('E2E 收集项缺少 file、titlePath 或 target');
      continue;
    }
    const key = `${file}\0${titlePath.join('\0')}\0${target}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    const identity = `${file}\0${titlePath.join('\0')}`;
    const set = targets.get(identity) ?? new Set<string>();
    set.add(target);
    targets.set(identity, set);
  }
  for (const [key, count] of seen) {
    if (count <= 1) continue;
    const [file, ...rest] = key.split('\0');
    const target = rest.pop() ?? '';
    problems.push(`重复收集测试：${file ?? ''} :: ${rest.join(' > ')} [${target}]，共 ${count} 项`);
  }
  for (const [key, set] of targets) {
    if (!set.has('logic') || !set.has('desktop')) continue;
    const [file, ...rest] = key.split('\0');
    problems.push(`测试同时进入 logic 与 desktop，请声明 platforms：${file ?? ''} :: ${rest.join(' > ')}`);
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
