import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../..');
export const OCR_SCRIPT = join(ROOT, 'scripts/pr-review/ocr-manifest.ts');
export const PR_BODY_SCRIPT = join(ROOT, 'scripts/pr-review/pr-body.ts');
export const MERGE_GATE_SCRIPT = join(ROOT, 'scripts/pr-review/merge-gate.ts');

export interface RepoFixture {
  readonly repo: string;
  readonly shas: readonly string[];
}

export interface FailedCoverage {
  readonly path: string;
  readonly classification: string;
  readonly reason?: string;
}

export interface ManifestFixtureOptions {
  readonly base: string;
  readonly head: string;
  readonly mergeBase: string;
  readonly completed: readonly string[];
  readonly failed?: readonly FailedCoverage[];
  readonly excluded?: readonly string[];
  readonly terminalState?: string;
  readonly comments?: readonly Record<string, unknown>[];
  readonly retryReport?: Record<string, unknown>;
  readonly warnings?: readonly Record<string, unknown>[];
  readonly runFailure?: Record<string, unknown>;
  readonly requestedFrom?: string;
  readonly requestedHead?: string;
  readonly resolvedBase?: string;
  readonly resolvedHead?: string;
  readonly status?: string;
}

export function git(repo: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
    windowsHide: true,
  }).trim();
}

export function makeRepo(commits: readonly Record<string, string | null>[]): RepoFixture {
  const repo = join(
    resolve(process.env.TEMP ?? process.env.TMP ?? '.'),
    `dsh-review-repo-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'review@example.test']);
  git(repo, ['config', 'user.name', 'Review Fixture']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  const shas: string[] = [];
  for (const [index, files] of commits.entries()) {
    for (const [path, content] of Object.entries(files)) {
      const target = join(repo, path);
      if (content === null) rmSync(target, { force: true });
      else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
      }
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', `fixture-${index + 1}`]);
    shas.push(git(repo, ['rev-parse', 'HEAD']));
  }
  return { repo, shas };
}

export function runNode(
  script: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, ...options.env },
  });
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

export function manifestPayload(options: ManifestFixtureOptions): Record<string, unknown> {
  const failed = options.failed ?? [];
  const selectedPaths = [...options.completed, ...failed.map((item) => item.path)];
  const coverageItem = (path: string) => ({ item_id: path, path });
  const manifest: Record<string, unknown> = {
    schema_version: 'ocr.run-manifest/v1',
    run_id: 'fixture-run',
    operation: 'review',
    terminal_state: options.terminalState ?? 'complete',
    repository: { identity_sha256: 'fixture-repository' },
    input: {
      mode: 'range',
      requested_from: options.requestedFrom ?? options.base,
      requested_head: options.requestedHead ?? options.head,
      resolved_base: options.resolvedBase ?? options.mergeBase,
      resolved_head: options.resolvedHead ?? options.head,
      exact_range: `${options.mergeBase}..${options.head}`,
    },
    execution: { ocr_version: '1.15.7', provider: 'fixture', model: 'fixture' },
    coverage: {
      selected: selectedPaths.map(coverageItem),
      completed: options.completed.map(coverageItem),
      reused: [],
      failed: failed.map((item) => ({
        item_id: item.path,
        path: item.path,
        classification: item.classification,
        ...(item.reason === undefined ? {} : { reason: item.reason }),
      })),
      waived: [],
      excluded: (options.excluded ?? []).map((path) => ({ item_id: path, path, exclude_reason: 'unsupported_ext' })),
    },
    elapsed_ms: 1,
    ...(options.runFailure === undefined ? {} : { run_failure: options.runFailure }),
  };
  return {
    schema_version: '',
    status: options.status ?? options.terminalState ?? 'complete',
    comments: options.comments ?? [],
    warnings: options.warnings ?? [],
    ...(options.retryReport === undefined ? {} : { retry_report: options.retryReport }),
    manifest,
  };
}
