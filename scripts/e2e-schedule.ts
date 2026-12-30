import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exactSelectionArgs, selectionCommandBytes, type ListedPair } from './e2e-selection.ts';

type TimedRow = ListedPair & { targetId?: string; selected?: boolean; attempts?: { durationMs?: number }[] };
export type ShardPlan = { schema: 'dsh-shard-plan-v1'; id: string; shards: { pairs: ListedPair[]; estimatedMs: number }[] };

export function pairIdentity(pair: ListedPair) {
  return JSON.stringify([pair.file, pair.titlePath]);
}

function isPair(value: unknown): value is ListedPair {
  if (!value || typeof value !== 'object') return false;
  const pair = value as Record<string, unknown>;
  return (
    typeof pair.file === 'string' &&
    pair.file.length > 0 &&
    Array.isArray(pair.titlePath) &&
    pair.titlePath.length > 0 &&
    pair.titlePath.every((part) => typeof part === 'string' && part.length > 0) &&
    (pair.serialId === undefined || (typeof pair.serialId === 'string' && pair.serialId.length > 0))
  );
}

export function readDurationHistory(paths: readonly string[]) {
  const history = new Map<string, number>();
  for (const path of paths) {
    try {
      if (statSync(path).size > 32 * 1024 * 1024) continue;
      const document: { run?: { results?: TimedRow[] } } = JSON.parse(readFileSync(path, 'utf8'));
      if (!Array.isArray(document.run?.results)) continue;
      for (const row of document.run.results) {
        if (!isPair(row) || !row.selected || row.kind !== 'test' || !Array.isArray(row.attempts)) continue;
        if (
          row.attempts.some(
            (attempt) =>
              !attempt || typeof attempt.durationMs !== 'number' || !Number.isFinite(attempt.durationMs) || attempt.durationMs < 0,
          )
        )
          continue;
        const duration = row.attempts.reduce((sum, attempt) => sum + (attempt.durationMs ?? 0), 0);
        if (Number.isFinite(duration) && duration > 0) history.set(pairIdentity(row), duration);
      }
    } catch {}
  }
  return history;
}

export function scheduleShards(pairs: readonly ListedPair[], workers: number, history: ReadonlyMap<string, number>): ShardPlan {
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > 64) throw new Error('Invalid shard worker count');
  const identities = new Set<string>();
  for (const pair of pairs) {
    if (!isPair(pair)) throw new Error('Incomplete shard selection identity');
    const key = pairIdentity(pair);
    if (identities.has(key)) throw new Error('Duplicate shard selection identity');
    identities.add(key);
  }
  const groups: { pairs: ListedPair[]; keys: Set<string>; estimatedMs: number }[] = [];
  const known = [...history.values()].filter((value) => Number.isFinite(value) && value > 0).toSorted((left, right) => left - right);
  const fallback = known[Math.floor(known.length / 2)] ?? 1_000;
  for (const pair of pairs) {
    const keys = new Set(['title:' + pair.titlePath?.join(' '), ...(pair.serialId ? ['serial:' + pair.serialId] : [])]);
    const matching = groups.filter((group) => [...keys].some((key) => group.keys.has(key)));
    const group = matching.shift() ?? { pairs: [], keys: new Set<string>(), estimatedMs: 0 };
    if (!groups.includes(group)) groups.push(group);
    for (const other of matching) {
      group.pairs.push(...other.pairs);
      for (const key of other.keys) group.keys.add(key);
      group.estimatedMs += other.estimatedMs;
      groups.splice(groups.indexOf(other), 1);
    }
    group.pairs.push(pair);
    for (const key of keys) group.keys.add(key);
    group.estimatedMs += history.get(pairIdentity(pair)) ?? fallback;
  }
  const shards: ShardPlan['shards'] = Array.from({ length: Math.min(workers, groups.length) }, () => ({ pairs: [], estimatedMs: 0 }));
  for (const group of groups.toSorted(
    (left, right) => right.estimatedMs - left.estimatedMs || pairIdentity(left.pairs[0]).localeCompare(pairIdentity(right.pairs[0])),
  )) {
    const shard = shards.reduce((best, item) => (item.estimatedMs < best.estimatedMs ? item : best));
    shard.pairs.push(...group.pairs);
    shard.estimatedMs += group.estimatedMs;
  }
  const assignment = shards.map((shard) => shard.pairs.map(pairIdentity));
  const id = createHash('sha256').update(JSON.stringify(assignment)).digest('hex');
  return { schema: 'dsh-shard-plan-v1', id, shards };
}

export function scheduleFitsCommand(plan: ShardPlan, platform = process.platform) {
  return platform !== 'win32' || plan.shards.every((shard) => selectionCommandBytes(exactSelectionArgs(shard.pairs)) <= 6_000);
}

export function recordShardAssignment(output: string, plan: ShardPlan, index: number) {
  if (
    !plan ||
    typeof plan !== 'object' ||
    plan.schema !== 'dsh-shard-plan-v1' ||
    !Array.isArray(plan.shards) ||
    plan.shards.length === 0 ||
    plan.shards.length > 64 ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= plan.shards.length ||
    plan.shards.some(
      (item) =>
        !item ||
        typeof item !== 'object' ||
        !Array.isArray(item.pairs) ||
        item.pairs.length === 0 ||
        !item.pairs.every(isPair) ||
        typeof item.estimatedMs !== 'number' ||
        !Number.isFinite(item.estimatedMs) ||
        item.estimatedMs < 0,
    )
  )
    throw new Error('Invalid shard assignment');
  const shard = plan.shards[index];
  const identities = plan.shards.flatMap((item) => item.pairs.map(pairIdentity));
  if (
    new Set(identities).size !== identities.length ||
    plan.id !==
      createHash('sha256')
        .update(JSON.stringify(plan.shards.map((item) => item.pairs.map(pairIdentity))))
        .digest('hex')
  )
    throw new Error('Invalid shard plan identity');
  const path = join(output, 'report.json');
  const raw = readFileSync(path, 'utf8');
  const document = JSON.parse(raw) as { run: { shard?: unknown; results: Array<TimedRow & { skip?: Record<string, unknown> }> } };
  if (document.run.shard !== undefined || !Array.isArray(document.run.results)) throw new Error('Unexpected raw shard report');
  const expected = new Set(shard.pairs.map(pairIdentity));
  const actual = document.run.results.filter((row) => row.kind === 'test' && row.selected).map(pairIdentity);
  if (new Set(actual).size !== actual.length || actual.length !== expected.size || actual.some((key) => !expected.has(key)))
    throw new Error(
      'Duration-scheduled shard differs from preflight selection: missing=' +
        JSON.stringify([...expected].filter((k) => !new Set(actual).has(k))) +
        ' extra=' +
        JSON.stringify([...new Set(actual)].filter((k) => !expected.has(k))),
    );
  const assigned = new Set(plan.shards.flatMap((item) => item.pairs.map(pairIdentity)));
  for (const row of document.run.results) {
    if (row.kind !== 'test' || !assigned.has(pairIdentity(row)) || expected.has(pairIdentity(row))) continue;
    if (row.selected || row.attempts?.length) throw new Error('A scheduled test ran on more than one shard');
    row.skip = { cause: 'filtered', reason: 'assigned to another duration-scheduled shard', otherShard: true };
  }
  writeFileSync(join(output, 'report.raw.json'), raw, { flag: 'wx' });
  document.run.shard = { index: index + 1, total: plan.shards.length };
  writeFileSync(join(output, 'schedule.json'), JSON.stringify({ ...plan, index: index + 1 }, null, 2) + '\n');
  writeFileSync(path, JSON.stringify(document, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'plan' && args.length === 3) {
    const [input, historyPath, count] = args;
    if (!input || !historyPath || !count || !/^\d+$/u.test(count))
      throw new Error('Usage: e2e-schedule.ts plan selection.json previous-report.json workers');
    const document = JSON.parse(readFileSync(input, 'utf8')) as { pairs?: ListedPair[] };
    if (!Array.isArray(document.pairs)) throw new Error('Selection document must contain pairs');
    console.log(
      JSON.stringify(
        scheduleShards(document.pairs, Number(count), readDurationHistory(existsSync(historyPath) ? [historyPath] : [])),
        null,
        2,
      ),
    );
  } else if (command === 'record' && args.length === 3) {
    const [output, planPath, index] = args;
    if (!output || !planPath || !index || !/^\d+$/u.test(index)) throw new Error('Usage: e2e-schedule.ts record output plan.json index');
    const plan: unknown = JSON.parse(readFileSync(planPath, 'utf8'));
    recordShardAssignment(resolve(output), plan as ShardPlan, Number(index));
  } else {
    throw new Error('Usage: e2e-schedule.ts plan selection.json previous-report.json workers | record output plan.json index');
  }
}
