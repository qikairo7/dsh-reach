import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { inspect } from './cloud-model.ts';
import { required, output } from './cloud-identity.ts';
import { ghJson, runGh, assertSha } from './transport.ts';
import { gitText } from './independent.ts';

const repo = 'qikairo7/dsh-reach';
const api = 'repos/' + repo + '/';
const file = '.github/workflows/compatibility.yml';
const document = 'docs/compatibility.md';

interface Run {
  id: number;
  run_attempt: number;
  path: string;
  head_sha: string;
  event: string;
  head_repository: { full_name: string };
  head_branch: string;
  conclusion: string;
  status: string;
}
interface Job {
  id: number;
  run_id: number;
  run_attempt: number;
  head_sha: string;
  name: string;
  labels: string[];
  conclusion: string;
  steps: { name: string; conclusion: string }[];
}

function verifiedRun(id: number, path: string, event: string[], conclusion: string, attempt?: number) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid evidence run');
  if (attempt !== undefined && (!Number.isSafeInteger(attempt) || attempt < 1)) throw new Error('Invalid evidence attempt');
  const run = ghJson<Run>(api + 'actions/runs/' + id + (attempt === undefined ? '' : '/attempts/' + attempt));
  if (
    run.id !== id ||
    (attempt !== undefined && run.run_attempt !== attempt) ||
    run.path !== path ||
    !event.includes(run.event) ||
    run.head_repository.full_name !== repo ||
    run.status !== 'completed' ||
    run.conclusion !== conclusion ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt < 1
  )
    throw new Error('Incomplete or unrelated run');
  assertSha(run.head_sha, 'run head');
  return run;
}

function jobLog(run: Run, name: string, attempt?: number) {
  const endpoint = api + 'actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100';
  const jobs = ghJson<{ jobs: Job[] }>(endpoint).jobs.filter((j) => j.name === name);
  const job = jobs[0];
  if (
    jobs.length !== 1 ||
    !job ||
    !Number.isSafeInteger(job.id) ||
    job.id < 1 ||
    job.run_id !== run.id ||
    job.run_attempt !== run.run_attempt ||
    job.head_sha !== run.head_sha ||
    job.conclusion !== run.conclusion
  )
    throw new Error('Mismatched evidence job');
  const args = ['api', api + 'actions/jobs/' + job.id + '/logs'];
  let result = runGh([...args, '--allow-escape-sequences']);
  if (!result.ok && /unknown flag: --allow-escape-sequences/iu.test(result.stderr)) result = runGh(args);
  if (!result.ok || !result.body.length || result.body.length > 16 * 1024 * 1024) throw new Error('Unavailable job evidence');
  const latest = verifiedRun(run.id, run.path, [run.event], run.conclusion, attempt);
  if (latest.run_attempt !== run.run_attempt || latest.head_sha !== run.head_sha) throw new Error('Stale run evidence');
  const log = stripVTControlCharacters(result.body.toString('utf8')).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gmu, '');
  return { log, job };
}

function compatibility(id: number, source: string, base: string) {
  const run = verifiedRun(id, file, ['pull_request'], 'success');
  const head = run.head_sha;
  const references = [...source.matchAll(/https:\/\/github\.com\/qikairo7\/dsh-reach\/pull\/([1-9]\d*)\)/gu)];
  if (references.length > 5 || !source.includes('https://github.com/' + repo + '/commit/' + head + ')'))
    throw new Error('Missing commit link');
  const pr = references
    .map(([, number]) =>
      ghJson<{
        number: number;
        merged: boolean;
        merge_commit_sha: string;
        base: { ref: string };
        head: { repo: { full_name: string }; sha: string };
      }>(api + 'pulls/' + number),
    )
    .find((p) => p.merged && p.head.sha === head && p.head.repo.full_name === repo && p.base.ref === 'main');
  if (!pr) throw new Error('Missing merged source PR');
  gitText('merge-base', '--is-ancestor', assertSha(pr.merge_commit_sha, 'merged commit'), base);
  const workflow = gitText('show', pr.merge_commit_sha + ':' + file);
  const original = ghJson<{ sha: string; type: string }>(api + 'contents/' + file + '?ref=' + head);
  if (
    original.type !== 'file' ||
    original.sha !== gitText('rev-parse', base + ':' + file).trim() ||
    gitText('show', base + ':' + file) !== workflow
  )
    throw new Error('Different compatibility workflow');
  const { log, job } = jobLog(run, 'host-compatibility');
  if (
    !job.labels.includes('windows-latest') ||
    !job.steps.some((s) => s.name === 'Verify tools and settings across the host compatibility matrix' && s.conclusion === 'success')
  )
    throw new Error('No Windows compatibility step');
  const versions = [...log.matchAll(/^Expected DSH ([0-9a-z.-]+), got \1\r?$/gmu)];
  if (
    !versions.length ||
    versions.length !== [...log.matchAll(/^Expected DSH /gmu)].length ||
    new Set(versions.map((v) => v[1])).size !== versions.length
  )
    throw new Error('Missing host identity');
  const results = versions.map((version, i) => {
    const segment = log.slice(version.index, versions[i + 1]?.index);
    const counts = [...segment.matchAll(/^\s*"passed": (\d+),\s*"failed": 0,\s*"interrupted": 0,\s*"flaky": 0,\s*"skipped": 0\s*\}/gmu)];
    if (counts.length !== 2 || !counts.every((m) => Number(m[1]) > 0)) throw new Error('Incomplete preset counts');
    return { version: version[1], standardPassed: Number(counts[0][1]), ptcPassed: Number(counts[1][1]), failed: 0, skipped: 0 };
  });
  return {
    id,
    attempt: run.run_attempt,
    head,
    pr: pr.number,
    merge: pr.merge_commit_sha,
    job: job.id,
    platform: job.labels,
    file,
    workflow,
    results,
  };
}

export function linkedEvidence(base: string, head: string) {
  assertSha(base, 'baseline');
  assertSha(head, 'review head');
  const patch = gitText('diff', '--no-ext-diff', '--no-textconv', '-U0', base, head, '--', document);
  const changes = patch
    .split('\n')
    .filter((line) => line.startsWith('+'))
    .join('\n');
  const ids = [
    ...new Set([...changes.matchAll(/https:\/\/github\.com\/qikairo7\/dsh-reach\/actions\/runs\/([1-9]\d*)\)/gu)].map((m) => Number(m[1]))),
  ];
  if (ids.length > 3) throw new Error('Too many historical runs');
  return ids.map((id) => compatibility(id, gitText('show', head + ':' + document), base));
}

const lockfile = '.ael/ael.pins';
const tokenPattern = /(?:github_pat_|gh[pousr]_|sk-|AKIA|xox[baprs]-)[\w-]{12,}/gu;

function bindings(sha: string) {
  const pins: unknown = JSON.parse(gitText('show', sha + ':' + lockfile));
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

function verifierChanges(base: string, head: string) {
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
  let bytes = 0;
  return Array.from(paths.values(), ({ path, sha }) => {
    if (
      !/^(?:tests|scripts)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.ts$/u.test(path) ||
      /(?:^|\/)(?:secrets?|credentials|session)\./iu.test(path)
    )
      throw new Error('Unsupported verifier path');
    if (!gitText('ls-tree', sha, '--', path).startsWith('100644 blob ')) throw new Error('Expected regular verifier');
    bytes += Number(gitText('cat-file', '-s', sha + ':' + path));
    if (!Number.isSafeInteger(bytes) || bytes > 145000) throw new Error('Verifier evidence too large');
    const raw = gitText('show', sha + ':' + path);
    const source = raw.replace(tokenPattern, '[REDACTED]');
    inspect(source);
    return { path, sha, source, redacted: source !== raw };
  });
}

async function currentRun(head: string, workflow: string, deadline: number) {
  const list = api + 'actions/workflows/' + workflow + '/runs?event=pull_request&head_sha=' + head + '&per_page=1';
  for (;;) {
    const row = ghJson<{ workflow_runs: Run[] }>(list).workflow_runs[0];
    if (!row || row.head_sha !== head || !Number.isSafeInteger(row.run_attempt) || row.run_attempt < 1)
      throw new Error('Missing current workflow ' + workflow);
    if (row.status === 'completed') {
      const run = verifiedRun(row.id, '.github/workflows/' + workflow, ['pull_request'], 'success');
      if (run.run_attempt !== row.run_attempt || run.head_sha !== head) throw new Error('Stale verification run');
      return run;
    }
    if (!['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(row.status) || Date.now() >= deadline)
      throw new Error('Incomplete verification run ' + workflow);
    await delay(20_000);
  }
}

async function verifierEvidence(base: string, head: string) {
  if (!gitText('diff', '--no-ext-diff', '--no-textconv', '--name-only', base, head, '--', lockfile).trim()) return [];
  gitText('merge-base', '--is-ancestor', base, head);
  const deadline = Date.now() + 15 * 60_000;
  const verifiers = verifierChanges(base, head);
  const runs = [];
  for (const [workflow, name, step] of [
    ['e2e-agent.yml', 'agent-e2e', 'Full E2E verified'],
    ['check.yml', 'check', 'Check AEL contracts'],
  ] as const) {
    const path = '.github/workflows/' + workflow;
    if (gitText('rev-parse', base + ':' + path) !== gitText('rev-parse', head + ':' + path)) throw new Error('Changed evidence workflow');
    const run = await currentRun(head, workflow, deadline);
    const { job, log } = jobLog(run, name);
    const passed = (label: string) => job.steps.some((s) => s.name === label && s.conclusion === 'success');
    if (!job.labels.includes('windows-latest') || !passed(step)) throw new Error('Missing Windows verification step');
    const proof = { id: run.id, attempt: run.run_attempt, job: job.id, workflow, head };
    if (name === 'check') {
      const lines = log.split(/\r?\n/u).filter((line) => line.startsWith('ael check:'));
      if (
        !passed('Vet AEL specification') ||
        lines.length !== 1 ||
        !/^ael check: \d+ entities \| \d+ active changes \| 0 errors, 0 warnings$/u.test(lines[0] ?? '')
      )
        throw new Error('Missing clean AEL evidence');
      runs.push({ ...proof, contracts: lines[0], vet: true });
    } else {
      const lines = log.split(/\r?\n/u);
      const counts = lines.filter((line) => line.startsWith('Merged E2E:'));
      if (counts.length !== 1 || !/^Merged E2E: ([1-9]\d*) selected, \1 passed, 0 failed, 0 skipped in \d+ ms$/u.test(counts[0] ?? ''))
        throw new Error('Missing full E2E result');
      const titles = lines.flatMap((line) => {
        const title = /^PASS .+ › (.{1,180}) \(\d+ ms\)$/u.exec(line)?.[1];
        return title && verifiers.some((v) => v.sha === head && v.source.includes(title)) ? [title] : [];
      });
      runs.push({ ...proof, summary: counts[0], matchedTestTitles: titles });
    }
  }
  for (const proof of runs) {
    const latest = verifiedRun(proof.id, '.github/workflows/' + proof.workflow, ['pull_request'], 'success');
    if (latest.head_sha !== head || latest.run_attempt !== proof.attempt) throw new Error('Superseded verifier evidence');
  }
  const result = { kind: 'verifier-change', head, verifiers, runs };
  inspect(JSON.stringify(result));
  return [result];
}

function recover(id: number, base: string, attempt?: number) {
  const run = verifiedRun(id, '.github/workflows/cloud-review.yml', ['workflow_dispatch', 'workflow_run'], 'failure', attempt);
  if (run.head_branch !== 'main') throw new Error('Untrusted ledger source');
  gitText('merge-base', '--is-ancestor', run.head_sha, base);
  const { log } = jobLog(run, 'record', attempt);
  const field = (name: string) => {
    const matches = log
      .split(/\r?\n/u)
      .map((s) => s.trim())
      .filter((s) => s.startsWith(name + ': '));
    if (matches.length !== 1) throw new Error('Missing or ambiguous ledger source');
    return matches[0].slice(name.length + 2);
  };
  const head = assertSha(field('HEAD_SHA'), 'ledger head');
  const pr = field('PR_NUMBER');
  const meter = field('METER');
  if (!/^[1-9]\d*$/u.test(pr) || !/^[A-Za-z0-9_-]{1,95000}$/u.test(meter)) throw new Error('Malformed prior meter');
  const calls = JSON.parse(Buffer.from(meter, 'base64url').toString('utf8'));
  if (
    !Array.isArray(calls) ||
    !calls.length ||
    !calls.every((c, i) => c.pr === Number(pr) && c.head === head && c.id === id + '.' + run.run_attempt + '.' + (i + 1))
  )
    throw new Error('Inconsistent prior meter');
  output('pr', pr);
  output('head', head);
  output('meter', meter);
  output('run', String(run.id));
  output('attempt', String(run.run_attempt));
}

if (import.meta.main) {
  const base = assertSha(required('GITHUB_SHA'), 'base');
  if (
    required('GITHUB_REF') !== 'refs/heads/main' ||
    required('GITHUB_REPOSITORY') !== repo ||
    gitText('rev-parse', 'HEAD').trim() !== base
  )
    throw new Error('Untrusted evidence revision');
  if (process.env.RECOVER_RUN) {
    if (required('GITHUB_EVENT_NAME') !== 'workflow_dispatch' || !/^[1-9]\d*(?:\.[1-9]\d*)?$/u.test(process.env.RECOVER_RUN))
      throw new Error('Invalid recovery request');
    const [id, attempt] = process.env.RECOVER_RUN.split('.').map(Number);
    recover(id, base, attempt);
  } else {
    const head = required('HEAD_SHA');
    const records = [...linkedEvidence(base, head), ...(await verifierEvidence(base, head))];
    writeFileSync(join(required('RUNNER_TEMP'), 'linked-evidence.json'), JSON.stringify(records), { flag: 'wx' });
  }
}
