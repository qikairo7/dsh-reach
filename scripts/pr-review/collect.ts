import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type {
  CheckRunItem,
  CollisionData,
  CollisionItem,
  CoverageData,
  CoverageMetric,
  E2eSnapshot,
  EvidenceItem,
  FileChange,
  PullRequestInfo,
  TestResultItem,
} from './model.ts';

const SHA_RE = /^[0-9a-f]{40}$/u;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export function assertSha(value: string, label: string): string {
  if (!SHA_RE.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}

export function assertRepo(value: string): string {
  if (!REPO_RE.test(value) || value.split('/').some((part) => part === '.' || part === '..')) throw new Error('Invalid repository');
  return value;
}

function childEnv(): NodeJS.ProcessEnv {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function git(args: readonly string[]): string {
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

function ensureCommit(sha: string, repo: string): void {
  if (!SHA_RE.test(sha) || hasCommit(sha)) return;
  execFileSync('git', ['fetch', '--no-tags', `https://github.com/${assertRepo(repo)}.git`, sha], {
    stdio: 'ignore',
    timeout: 90_000,
  });
}

export function parsePullRequest(raw: unknown): PullRequestInfo {
  const r = asRecord(raw);
  const head = asRecord(r.head);
  const base = asRecord(r.base);
  const headRepo = asRecord(head.repo);
  const user = asRecord(r.user);
  return {
    number: asNumber(r.number),
    title: asString(r.title),
    body: asString(r.body),
    headSha: assertSha(asString(head.sha), 'PR head sha'),
    baseSha: assertSha(asString(base.sha), 'PR base sha'),
    baseRef: asString(base.ref),
    headRef: asString(head.ref),
    headRepo: asString(headRepo.full_name),
    author: asString(user.login),
    state: asString(r.state),
    mergeableState: asString(r.mergeable_state) || 'unknown',
    additions: asNumber(r.additions),
    deletions: asNumber(r.deletions),
  };
}

export function fetchPullRequest(repo: string, prNumber: number): PullRequestInfo {
  return parsePullRequest(ghJson<unknown>(`repos/${assertRepo(repo)}/pulls/${prNumber}`));
}

export function resolvePullRequestNumber(repo: string, explicit: string | undefined, headSha: string | undefined): number {
  const fromEnv = Number.parseInt((explicit ?? '').trim(), 10);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  if (headSha && SHA_RE.test(headSha)) {
    const list = ghJson<unknown[]>(`repos/${repo}/commits/${headSha}/pulls?per_page=100`);
    const candidates = asArray(list)
      .map(asRecord)
      .filter(
        (item) =>
          (asString(item.state) === 'open' || asString(item.state) === 'closed') &&
          asString(asRecord(item.head).sha) === headSha &&
          asString(asRecord(item.base).ref) === 'main' &&
          asString(asRecord(asRecord(item.head).repo).full_name) === repo,
      )
      .sort((a, b) => asNumber(b.number) - asNumber(a.number));
    const first = candidates.find((item) => asString(item.state) === 'open') ?? candidates[0];
    if (first && asNumber(first.number) > 0) return asNumber(first.number);
  }
  throw new Error('Unable to resolve target PR number');
}

export function fetchPullFiles(repo: string, prNumber: number, maxPages = 20): FileChange[] {
  const out: FileChange[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = asArray(ghJson<unknown>(`repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`)).map(asRecord);
    for (const item of batch) {
      const previous = asString(item.previous_filename);
      out.push({
        filename: asString(item.filename),
        ...(previous ? { previousFilename: previous } : {}),
        status: asString(item.status),
        additions: asNumber(item.additions),
        deletions: asNumber(item.deletions),
        patch: asString(item.patch),
      });
    }
    if (batch.length < 100) break;
  }
  return out;
}

export function collectCommitsAndPatches(
  pr: PullRequestInfo,
  files: FileChange[],
  repo: string,
): { commits: string[]; files: FileChange[] } {
  try {
    ensureCommit(pr.baseSha, repo);
    ensureCommit(pr.headSha, repo);
  } catch (error) {
    console.warn(`git fetch for compare failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const commits = git(['log', '--format=%s', `${pr.baseSha}..${pr.headSha}`])
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const enriched = files.map((file) => {
    if (file.patch || (file.additions === 0 && file.deletions === 0)) return file;
    const patch = git(['diff', `${pr.baseSha}...${pr.headSha}`, '--', file.filename]);
    return patch ? { ...file, patch } : file;
  });
  return { commits, files: enriched };
}

interface ActionRun {
  readonly id: number;
  readonly headSha: string;
  readonly createdAt: string;
  readonly status: string;
  readonly conclusion: string;
  readonly htmlUrl: string;
  readonly runAttempt: number;
}

interface ArtifactInfo {
  readonly id: number;
  readonly name: string;
  readonly expired: boolean;
  readonly sizeInBytes: number;
}

function listRuns(repo: string, query: string): ActionRun[] {
  try {
    const res = asRecord(ghJson<unknown>(`repos/${repo}/actions/workflows/e2e-agent.yml/runs?${query}`));
    return asArray(res.workflow_runs)
      .map(asRecord)
      .map((r) => ({
        id: asNumber(r.id),
        headSha: asString(r.head_sha),
        createdAt: asString(r.created_at),
        status: asString(r.status),
        conclusion: asString(r.conclusion),
        htmlUrl: asString(r.html_url),
        runAttempt: asNumber(r.run_attempt) || 1,
      }));
  } catch {
    return [];
  }
}

function findAgentArtifact(repo: string, runId: number): ArtifactInfo | null {
  try {
    const res = asRecord(ghJson<unknown>(`repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`));
    const found = asArray(res.artifacts)
      .map(asRecord)
      .filter((a) => asString(a.name).startsWith('agent-e2e-') && a.expired !== true)
      .map((a) => ({ id: asNumber(a.id), name: asString(a.name), expired: Boolean(a.expired), sizeInBytes: asNumber(a.size_in_bytes) }))
      .sort((a, b) => b.id - a.id)[0];
    return found ?? null;
  } catch {
    return null;
  }
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

export function runGhFast(args: readonly string[], timeoutMs = 25_000): GhResult {
  try {
    const out = execFileSync('gh', [...args], {
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    return { ok: true, status: 200, body: Buffer.from(out), stderr: '' };
  } catch (error) {
    const err = error as { status?: number; message?: string };
    return { ok: false, status: err.status ?? 0, body: Buffer.alloc(0), stderr: String(err.message ?? 'download timed out') };
  }
}
function extractZip(zipPath: string, outDir: string): boolean {
  mkdirSync(outDir, { recursive: true });
  if (process.platform !== 'win32') {
    try {
      execFileSync('unzip', ['-q', '-o', zipPath, '-d', outDir], { stdio: 'ignore', timeout: 60_000 });
      return true;
    } catch {}
  }
  try {
    execFileSync('tar', ['-xf', zipPath, '-C', outDir], { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
}

function parseCoverageMetric(raw: unknown): CoverageMetric | null {
  const r = asRecord(raw);
  if (typeof r.pct !== 'number') return null;
  return { pct: r.pct, covered: asNumber(r.covered), total: asNumber(r.total) };
}

function parseCoverage(raw: unknown): CoverageData | null {
  const total = asRecord(asRecord(raw).total);
  const lines = parseCoverageMetric(total.lines);
  const branches = parseCoverageMetric(total.branches);
  const functions = parseCoverageMetric(total.functions);
  return lines && branches && functions ? { lines, branches, functions } : null;
}

function parseEvidence(items: string[], dir: string, networkHosts: readonly string[]): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  for (const file of items) {
    try {
      const raw = asRecord(JSON.parse(readFileSync(file, 'utf8')));
      const req = Array.isArray(raw.requests) ? raw.requests : null;
      const isModelReq = req !== null && req.length > 0 && req.every((r) => isRecord(r) && ('model' in r || 'tools' in r || 'roles' in r));
      const hosts: string[] = [];
      for (const r of req ?? []) {
        const u = isRecord(r) ? asString(r.url) : '';
        if (!u) continue;
        try {
          const parsed = new URL(u);
          if (parsed.hostname && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') hosts.push(parsed.hostname);
        } catch {}
      }
      const stem = basename(file, '.json');
      out.push({
        name: stem,
        title: asString(raw.title),
        screenshot: asString(raw.screenshot),
        requestCount: isModelReq
          ? null
          : req
            ? req.length
            : networkHosts.length > 0 && stem.includes('network')
              ? networkHosts.length
              : null,
        modelRequestCount: isModelReq ? (req as unknown[]).length : null,
        hosts: [...new Set(hosts.length > 0 ? hosts : stem.includes('network') ? networkHosts : [])].slice(0, 8),
      });
    } catch {}
  }
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 24);
}

function readNetworkHosts(dir: string): string[] {
  const hosts: string[] = [];
  for (const file of walkFiles(dir)) {
    if (!/^network[^/\\]*\.jsonl$/u.test(file.split(/[\\/]/u).pop() ?? '')) continue;
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/u)) {
        if (!line.trim()) continue;
        const row = asRecord(JSON.parse(line));
        const rawUrl = asString(row.url) || asString(asRecord(row.request).url);
        if (!rawUrl) continue;
        try {
          const u = new URL(rawUrl);
          if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') hosts.push(u.hostname);
        } catch {}
      }
    } catch {}
  }
  return [...new Set(hosts)];
}

function buildSnapshot(label: string, run: ActionRun | null, repo: string, dir: string, note: string): E2eSnapshot {
  mkdirSync(dir, { recursive: true });
  const empty: E2eSnapshot = {
    label,
    runId: run ? run.id : null,
    runAttempt: run ? run.runAttempt : 1,
    runUrl: run ? run.htmlUrl : '',
    headSha: run ? run.headSha : '',
    createdAt: run ? run.createdAt : '',
    note,
    summary: null,
    results: [],
    coverage: null,
    evidence: [],
    imagesDir: dir,
  };
  if (!run) return empty;
  const artifact = findAgentArtifact(repo, run.id);
  if (!artifact) return { ...empty, note: note || '该运行未找到可用的 agent-e2e 产物（可能已过期）' };
  if (artifact.sizeInBytes !== undefined && artifact.sizeInBytes > 25 * 1024 * 1024) {
    return { ...empty, note: `产物包体积较大（${Math.round(artifact.sizeInBytes / 1048576)} MB），已跳过下载并展示当前可用快照` };
  }
  const zipRes = runGhFast(['api', `repos/${repo}/actions/artifacts/${artifact.id}/zip`]);
  if (!zipRes.ok || zipRes.body.length < 4 || zipRes.body.subarray(0, 2).toString('utf8') !== 'PK') {
    return { ...empty, note: `产物 zip 下载失败或超时（HTTP ${zipRes.status}），展示当前可用快照` };
  }
  const zipPath = join(dir, `${label.replace(/\W+/gu, '-')}.zip`);
  const extractDir = join(dir, `${label.replace(/\W+/gu, '-')}-unpacked`);
  try {
    writeFileSync(zipPath, zipRes.body);
  } catch (error) {
    return { ...empty, note: `写入临时产物失败：${error instanceof Error ? error.message : String(error)}` };
  }
  if (!extractZip(zipPath, extractDir)) return { ...empty, note: '解压 E2E 产物失败' };
  const allFiles = walkFiles(extractDir);
  const reportFile = allFiles.find((f) => basename(f) === 'report.json' && f.includes('run'));
  const reportFallback = allFiles.find((f) => basename(f) === 'report.json');
  let summary: E2eSnapshot['summary'] = null;
  let results: TestResultItem[] = [];
  if (reportFile || reportFallback) {
    try {
      const parsed = asRecord(JSON.parse(readFileSync((reportFile ?? reportFallback) as string, 'utf8')));
      const runNode = asRecord(parsed.run);
      const s = asRecord(runNode.summary);
      if (typeof s.executed === 'number' && typeof s.passed === 'number') {
        summary = {
          selected: asNumber(s.selected),
          executed: asNumber(s.executed),
          passed: asNumber(s.passed),
          failed: asNumber(s.failed),
          skipped: asNumber(s.skipped),
        };
      }
      results = asArray(runNode.results)
        .map(asRecord)
        .map((r) => {
          const titlePath = asArray(r.titlePath).map(asString).filter(Boolean);
          const attempts = asArray(r.attempts).map(asRecord);
          const durationMs = attempts.reduce((acc, a) => acc + asNumber(a.durationMs), 0);
          const target = asString(r.targetId) || asString(r.target) || 'logic';
          const status = asString(r.status) || 'unknown';
          return {
            titlePath,
            key: titlePath.join(' › '),
            status,
            target,
            selected: r.selected !== false,
            durationMs,
          };
        });
    } catch {}
  }
  const covFile = allFiles.find((f) => basename(f) === 'coverage-summary.json');
  let coverage: CoverageData | null = null;
  if (covFile) {
    try {
      coverage = parseCoverage(JSON.parse(readFileSync(covFile, 'utf8')));
    } catch {}
  }
  const evidenceFiles = allFiles.filter((f) => /[\\/]evidence[\\/][^\\/]+\.json$/u.test(f));
  const evidence = parseEvidence(evidenceFiles, extractDir, readNetworkHosts(extractDir));
  return { ...empty, summary, results, coverage, evidence, imagesDir: extractDir };
}

export function collectE2eSnapshots(repo: string, pr: PullRequestInfo): { head: E2eSnapshot; main: E2eSnapshot } {
  const workRoot = join(process.env.RUNNER_TEMP || tmpdir(), `dsh-pr-review-e2e-${pr.number}-${Date.now()}`);
  mkdirSync(workRoot, { recursive: true });
  const headRuns = listRuns(repo, `head_sha=${pr.headSha}&per_page=10`);
  const exactCompleted = headRuns.find((r) => r.status === 'completed');
  let headNote = '';
  if (!exactCompleted) {
    headNote = `当前提交 ${pr.headSha.slice(0, 7)} 的 E2E 尚未完成或尚未触发，展示该 PR 分支最近一次可用的完成运行`;
  }
  let fallback: ActionRun | null = exactCompleted ?? null;
  if (!fallback && pr.headRef) {
    const branchRuns = listRuns(repo, `branch=${encodeURIComponent(pr.headRef)}&per_page=15`);
    const branchCompleted = branchRuns.find((r) => r.status === 'completed' && r.headSha === pr.headSha);
    fallback = branchCompleted ?? null;
    if (!fallback) {
      fallback = branchRuns.find((r) => r.status === 'completed') ?? null;
    }
    if (fallback) {
      headNote = `当前提交 ${pr.headSha.slice(0, 7)} 的 E2E 尚未完成，以下展示本分支最近一次已完成提交 ${fallback ? fallback.headSha.slice(0, 7) : ''} 的快照`;
    }
  }
  if (!fallback && pr.baseSha) {
    const baseRuns = listRuns(repo, `head_sha=${pr.baseSha}&per_page=10`);
    fallback = baseRuns.find((r) => r.status === 'completed') ?? null;
    if (fallback) {
      headNote = `当前提交 ${pr.headSha.slice(0, 7)} 的 E2E 尚未完成，以下暂展示基线提交 ${pr.baseSha.slice(0, 7)} 的快照`;
    }
  }
  const head = buildSnapshot('head', fallback, repo, join(workRoot, 'head'), fallback ? headNote : '未找到当前 PR 可用的已完成 E2E 运行');
  const mainRuns = listRuns(repo, 'branch=main&status=success&per_page=5');
  let main: E2eSnapshot = {
    label: 'main',
    runId: null,
    runAttempt: 1,
    runUrl: '',
    headSha: '',
    createdAt: '',
    note: 'main 基线产物不可用，展示当前行为快照',
    summary: null,
    results: [],
    coverage: null,
    evidence: [],
    imagesDir: join(workRoot, 'main'),
  };
  for (const run of mainRuns.filter((r) => r.status === 'completed').slice(0, 3)) {
    const candidate = buildSnapshot('main', run, repo, join(workRoot, 'main'), '');
    if (candidate.summary || candidate.results.length > 0 || candidate.coverage) {
      main = candidate;
      break;
    }
  }
  return { head, main };
}

const HOT_EXACT = new Set(['package.json', 'pnpm-lock.yaml', 'scripts/check-standards.ts', 'config/coverage.ts', 'scripts/green-zone.ts']);
const HOT_PREFIXES = ['.github/workflows/', 'config/', '.ael/'];

export function isHotspotPath(file: string): boolean {
  return HOT_EXACT.has(file) || HOT_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function fetchOtherPullFiles(repo: string, number: number): { files: string[]; mergeableState: string } {
  const names = new Set<string>();
  try {
    for (let page = 1; page <= 3; page += 1) {
      const rows = asArray(ghJson<unknown>(`repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`)).map(asRecord);
      for (const r of rows) {
        const fn = asString(r.filename);
        if (fn) names.add(fn);
        const prev = asString(r.previous_filename);
        if (prev) names.add(prev);
      }
      if (rows.length < 100) break;
    }
  } catch {}
  return { files: [...names], mergeableState: '' };
}

export function collectCollision(repo: string, currentPr: PullRequestInfo, currentFiles: readonly FileChange[]): CollisionData {
  const myPaths = new Set<string>();
  for (const f of currentFiles) {
    myPaths.add(f.filename);
    if (f.previousFilename) myPaths.add(f.previousFilename);
  }
  let openPrs: Record<string, unknown>[] = [];
  try {
    openPrs = asArray(ghJson<unknown>(`repos/${repo}/pulls?state=open&per_page=100`)).map(asRecord);
  } catch {}
  const others = openPrs.filter((r) => asNumber(r.number) !== currentPr.number);
  const toCheck = others.slice(0, 30);
  const items: CollisionItem[] = [];
  for (const item of toCheck) {
    const n = asNumber(item.number);
    if (!n) continue;
    const { files: otherFiles, mergeableState } = fetchOtherPullFiles(repo, n);
    const overlap = otherFiles.filter((f) => myPaths.has(f)).sort();
    if (overlap.length === 0) continue;
    let state = mergeableState || asString(item.mergeable_state);
    if (!state) {
      try {
        state = asString(asRecord(ghJson<unknown>(`repos/${repo}/pulls/${n}`)).mergeable_state);
      } catch {}
    }
    items.push({
      number: n,
      title: asString(item.title),
      author: asString(asRecord(item.user).login),
      url: asString(item.html_url) || `https://github.com/${repo}/pull/${n}`,
      mergeableState: state || 'unknown',
      overlapFiles: overlap,
      hotFiles: overlap.filter(isHotspotPath),
    });
  }
  return {
    totalOpenPrs: others.length,
    checkedCount: toCheck.length,
    truncated: others.length > 30,
    items: items.sort((a, b) => b.overlapFiles.length - a.overlapFiles.length || b.number - a.number),
  };
}

export function collectCheckRuns(repo: string, headSha: string): CheckRunItem[] {
  try {
    const res = asRecord(ghJson<unknown>(`repos/${repo}/commits/${assertSha(headSha, 'head sha')}/check-runs?per_page=100`));
    return asArray(res.check_runs)
      .map(asRecord)
      .map((c) => ({
        name: asString(c.name),
        status: asString(c.status),
        conclusion: asString(c.conclusion),
        url: asString(c.html_url),
      }));
  } catch {
    return [];
  }
}
