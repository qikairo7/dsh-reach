import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ARTIFACT_ROOT = join(tmpdir(), 'dsh-reach-verify');
export const BUILD_TIMEOUT_MS = 600_000;
export const VERDICT_CODES = Object.freeze({ VERIFIED: 0, 'NOT VERIFIED': 1, INCONCLUSIVE: 2 });
export type Verdict = keyof typeof VERDICT_CODES;
export const TAIL_LINES = 20;
export const TAIL_BYTES = 64 * 1024;
export const EVIDENCE_BYTES = 32 * 1024;

export interface RunResult {
  code: number;
  out: string;
  err: string;
  ms: number;
  timedOut: boolean;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface RunLoggedResult extends RunResult {
  logPath: string;
}

export interface ResolvedDsh {
  command: string | undefined;
  prefix: string[];
  source: string;
  reason?: string;
}

export interface ResolvedPnpm {
  command: string;
  prefix: string[];
  source: string;
}

export interface NpmHostLayout {
  entry: string;
  packageRoot: string;
  packageJson: string;
  libDir: string;
}

export interface ShadowCandidate {
  packageDir: string;
  manifestPath: string;
  name: string;
  version: string;
}

export interface HostShadowReport {
  status: 'clean' | 'conflict' | 'unverified';
  candidates: ShadowCandidate[];
  reason?: string;
}

export interface PreparedDshHost {
  command: string;
  prefix: string[];
  source: string;
  isolated: boolean;
  anchor: 'verified-clean' | 'isolated' | 'unverified';
  tempRoot?: string;
}

export type PrepareDshHostResult =
  { ok: true; host: PreparedDshHost; evidence: string[] } | { ok: false; message: string; shadow?: HostShadowReport };

export type PluginCandidateResult =
  { ok: true; name: string; version: string; manifestPath: string } | { ok: false; message: string; manifestPath: string };
