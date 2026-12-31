import { isDeepStrictEqual } from 'node:util';
import { inspectReview, reviewRequest } from './cloud-model.ts';
import { diffText, gitText, locationsBetween, reviewInstruction, type Revision } from './independent.ts';

export const VERIFIER_LOCKFILE = '.ael/ael.pins';
const tokenPattern = /(?:github_pat_|gh[pousr]_|sk-|AKIA|xox[baprs]-)[\w-]{12,}/gu;
export const MAX_VERIFIER_BYTES = 145_000;

type Verifier = { path: string; sha: string; bytes: number; source: string; redacted: boolean };
export type VerifierRun = {
  id: number;
  attempt: number;
  job: number;
  workflow: string;
  head: string;
  summary?: string;
  contracts?: string;
  vet?: boolean;
  matchedTestTitles?: string[];
};
export type VerifierBatch = {
  kind: 'verifier-change';
  head: string;
  batch: { index: number; total: number };
  verifiers: Verifier[];
  runs: VerifierRun[];
};

function bindings(sha: string) {
  const pins: unknown = JSON.parse(gitText('show', sha + ':' + VERIFIER_LOCKFILE));
  if (
    !pins ||
    typeof pins !== 'object' ||
    !('entities' in pins) ||
    !pins.entities ||
    typeof pins.entities !== 'object' ||
    Array.isArray(pins.entities)
  )
    throw new Error('Invalid pin document');
  const rows = new Map<string, { path: string; hash: string }>();
  for (const [id, entity] of Object.entries(pins.entities)) {
    if (!entity || typeof entity !== 'object') throw new Error('Invalid pin entity');
    if (!('verifier_files' in entity)) continue;
    const files = entity.verifier_files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('Invalid verifier list');
    for (const [path, entry] of Object.entries(files)) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        !('content_hash' in entry) ||
        typeof entry.content_hash !== 'string' ||
        !/^[0-9a-f]{64}$/u.test(entry.content_hash)
      )
        throw new Error('Invalid verifier hash');
      rows.set(JSON.stringify([id, path]), { path, hash: entry.content_hash });
    }
  }
  return rows;
}

export function verifierChanges(base: string, head: string): Verifier[] {
  const prior = bindings(base);
  const current = bindings(head);
  const paths = new Map<string, { path: string; sha: string }>();
  for (const [key, item] of current) {
    if (prior.get(key)?.hash !== item.hash) paths.set(head + ':' + item.path, { path: item.path, sha: head });
  }
  for (const [key, item] of prior) {
    if (!current.has(key)) paths.set(base + ':' + item.path, { path: item.path, sha: base });
  }
  if (paths.size > 20) throw new Error('Too many changed verifiers for automated review');
  return Array.from(paths.values(), ({ path, sha }) => {
    if (
      !/^(?:tests|scripts)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.ts$/u.test(path) ||
      /(?:^|\/)(?:secrets?|credentials|session)\./iu.test(path)
    )
      throw new Error('Unsupported verifier path');
    if (!gitText('ls-tree', sha, '--', path).startsWith('100644 blob ')) throw new Error('Expected regular verifier');
    const bytes = Number(gitText('cat-file', '-s', sha + ':' + path));
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_VERIFIER_BYTES) throw new Error('Verifier evidence too large');
    const raw = gitText('show', sha + ':' + path);
    const source = raw.replace(tokenPattern, '[REDACTED]');
    inspectReview(source);
    return { path, sha, bytes, source, redacted: source !== raw };
  });
}

export function verifierPacket(rev: Revision, batch: VerifierBatch) {
  const paths = [...new Set([...batch.verifiers.map((item) => item.path), VERIFIER_LOCKFILE])];
  const diff = diffText(rev.mergeBase, rev.head, paths).replace(tokenPattern, '[REDACTED]');
  const lines = locationsBetween(rev.mergeBase, rev.head, paths).filter((item) => item.spans.length);
  if (!lines.length) throw new Error('Invalid verifier batch');
  return { diff, lines };
}

export function verifierInstruction(index: number, total: number, base: string) {
  return (
    reviewInstruction('security', base) +
    `仅核对第 ${index + 1}/${total} 批验证器源码、diff 与对应 Windows 验收记录。只评价本批 verifiers，按 lines 中每个 hunk 的 spans 定位；不要重复评价其他文件。`
  );
}

function record(head: string, verifiers: Verifier[], runs: VerifierRun[], index: number, total: number): VerifierBatch {
  return { kind: 'verifier-change', head, batch: { index, total }, verifiers, runs };
}

export function verifierRecords(rev: Revision, verifiers: Verifier[], runs: VerifierRun[]) {
  const groups: Verifier[][] = [];
  let current: Verifier[] = [];
  const fits = (items: Verifier[]) => {
    if (items.reduce((sum, item) => sum + item.bytes, 0) > MAX_VERIFIER_BYTES) return false;
    try {
      const batch = record(rev.head, items, runs, groups.length, 20);
      inspectReview(
        reviewRequest(verifierInstruction(groups.length, 20, rev.base), { rev, ...verifierPacket(rev, batch), verifiedRuns: [batch] }),
      );
      return true;
    } catch {
      return false;
    }
  };
  for (const verifier of verifiers) {
    if (current.length && !fits([...current, verifier])) {
      groups.push(current);
      current = [];
    }
    current.push(verifier);
  }
  if (current.length) groups.push(current);
  return groups.map((items, index) => {
    const batch = record(rev.head, items, runs, index, groups.length);
    inspectReview(
      reviewRequest(verifierInstruction(index, groups.length, rev.base), { rev, ...verifierPacket(rev, batch), verifiedRuns: [batch] }),
    );
    return batch;
  });
}

function validRun(run: VerifierRun, head: string) {
  if (
    !run ||
    !Number.isSafeInteger(run.id) ||
    run.id < 1 ||
    !Number.isSafeInteger(run.attempt) ||
    run.attempt < 1 ||
    !Number.isSafeInteger(run.job) ||
    run.job < 1 ||
    run.head !== head ||
    !['check.yml', 'e2e-agent.yml'].includes(run.workflow)
  )
    throw new Error('Invalid verifier run');
  if (run.workflow === 'check.yml') {
    if (run.vet !== true || !/^ael check: \d+ entities \| \d+ active changes \| 0 errors, 0 warnings$/u.test(run.contracts ?? ''))
      throw new Error('Invalid AEL evidence');
  } else if (!/^Merged E2E: (?<selected>[1-9]\d*) selected, \k<selected> passed, 0 failed, 0 skipped in \d+ ms$/u.test(run.summary ?? '')) {
    throw new Error('Invalid E2E evidence');
  }
}

export function validateVerifierBatches(evidence: unknown[], rev: Revision): VerifierBatch[] {
  const batches = evidence.filter(
    (item): item is VerifierBatch => typeof item === 'object' && item !== null && 'kind' in item && item.kind === 'verifier-change',
  );
  if (
    !isDeepStrictEqual(
      batches.map((item) => item.batch?.index),
      batches.map((_, index) => index),
    )
  )
    throw new Error('Invalid verifier batch numbering');
  const expected = verifierChanges(rev.base, rev.head);
  const seen = new Set<string>();
  for (const batch of batches) {
    if (
      batch.head !== rev.head ||
      batch.batch?.total !== batches.length ||
      !Array.isArray(batch.verifiers) ||
      !batch.verifiers.length ||
      !Array.isArray(batch.runs) ||
      batch.runs.length !== 2 ||
      new Set(batch.runs.map((run) => run?.workflow)).size !== 2
    )
      throw new Error('Invalid verifier batch');
    for (const run of batch.runs) validRun(run, rev.head);
    if (batches[0] && !isDeepStrictEqual(batch.runs, batches[0].runs)) throw new Error('Mismatched verifier runs');
    for (const verifier of batch.verifiers) {
      if (!verifier || typeof verifier.path !== 'string' || typeof verifier.source !== 'string' || typeof verifier.redacted !== 'boolean')
        throw new Error('Invalid verifier batch');
      const source = expected.find((item) => item.path === verifier.path && item.sha === verifier.sha);
      if (!source) throw new Error('Unexpected verifier evidence');
      const key = verifier.sha + ':' + verifier.path;
      if (seen.has(key)) throw new Error('Duplicate verifier evidence');
      seen.add(key);
      if (verifier.bytes !== source.bytes || verifier.source !== source.source || verifier.redacted !== source.redacted)
        throw new Error('Verifier source mismatch');
    }
    inspectReview(JSON.stringify(batch));
  }
  if (!isDeepStrictEqual([...seen].sort(), expected.map((item) => item.sha + ':' + item.path).sort()))
    throw new Error('Incomplete verifier evidence');
  return batches;
}

export function evidenceCovers(evidence: string[], lines: { path: string; spans: [number, number][] }[]) {
  const located = (item: string, path: string, spans: [number, number][]) => {
    if (!item.startsWith(path + ':')) return false;
    const match = /^([1-9]\d*)\s+\S/u.exec(item.slice(path.length + 1));
    const line = Number(match?.[1]);
    return spans.some(([start, size]) => line >= start && line < start + size);
  };
  return (
    evidence.length > 0 &&
    evidence.every((item) => lines.some(({ path, spans }) => located(item, path, spans))) &&
    lines.every(({ path, spans }) => spans.every((span) => evidence.some((item) => located(item, path, [span]))))
  );
}
