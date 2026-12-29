import { execFileSync } from 'node:child_process';
export const SHA_RE = /^[0-9a-f]{40}$/u;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export function assertSha(value: string, label: string): string {
  if (!SHA_RE.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}

export function assertRepo(value: string): string {
  if (!REPO_RE.test(value) || value.split('/').some((part) => part === '.' || part === '..')) throw new Error('Invalid repository');
  return value;
}

export function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (env.GH_TOKEN) return env;
  if (env.GITHUB_TOKEN) {
    env.GH_TOKEN = env.GITHUB_TOKEN;
    return env;
  }
  try {
    const token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (token) env.GH_TOKEN = token;
  } catch {}
  return env;
}

export interface GhResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: Buffer;
  readonly stderr: string;
}

export function runGh(args: readonly string[], input?: string): GhResult {
  try {
    const out = execFileSync('gh', [...args], {
      input,
      env: childEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024,
      timeout: 120_000,
    });
    return { ok: true, status: 200, body: Buffer.from(out), stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
    const stderr = Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : String(err.stderr ?? err.message ?? '');
    const stdout = Buffer.isBuffer(err.stdout) ? err.stdout : Buffer.from(String(err.stdout ?? ''));
    const match = /HTTP\s+(\d{3})/u.exec(stderr);
    const status = match ? Number(match[1]) : (err.status ?? 0);
    return { ok: false, status, body: stdout, stderr };
  }
}

export function ghJson<T>(endpoint: string, options: { method?: string; input?: unknown; version?: boolean } = {}): T {
  const args = ['api'];
  if (options.version) args.push('-H', 'X-GitHub-Api-Version: 2026-03-10');
  if (options.method) args.push('--method', options.method);
  args.push(endpoint);
  let rawInput: string | undefined;
  if (options.input !== undefined) {
    args.push('--input', '-');
    rawInput = JSON.stringify(options.input);
  }
  const res = runGh(args, rawInput);
  if (!res.ok) {
    const err = new Error(`gh api ${options.method ?? 'GET'} ${endpoint} failed (${res.status}): ${res.stderr.slice(0, 600)}`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  const text = res.body.toString('utf8').trim();
  return (text ? JSON.parse(text) : {}) as T;
}

export function git(args: readonly string[]): string {
  try {
    return execFileSync('git', [...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    });
  } catch {
    return '';
  }
}

function hasCommit(sha: string): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore', timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

export function ensureCommit(sha: string, repo: string): void {
  if (!SHA_RE.test(sha) || hasCommit(sha)) return;
  execFileSync('git', ['fetch', '--no-tags', `https://github.com/${assertRepo(repo)}.git`, sha], {
    stdio: 'ignore',
    timeout: 90_000,
  });
}
