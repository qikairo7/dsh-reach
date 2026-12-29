import { stripVTControlCharacters } from 'node:util';
import { ghJson, runGh, assertRepo } from './collect.ts';

interface RunInfo {
  id: number;
  workflowId: number;
  name: string;
  event: string;
  branch: string;
  headSha: string;
  attempt: number;
  status: string;
  conclusion: string;
}

interface StepInfo {
  name: string;
  conclusion: string;
  start: number;
  end: number;
}

interface JobInfo {
  id: number;
  name: string;
  conclusion: string;
  steps: StepInfo[];
}

interface Evidence {
  category: string;
  code: string;
  file: string;
  line: number;
  logLine: number;
  stepIndex: number;
}

interface DiagnosisItem {
  job: JobInfo;
  evidence: Evidence | null;
}

const BAD_CONCLUSIONS = new Set(['failure', 'timed_out']);
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_PRIOR_RUNS = 5;
const MAX_ITEMS = 8;
const ESCAPE_SEQUENCE_FLAG = '--allow-escape-sequences';
const ESCAPE_SEQUENCE_REJECTION = /escape sequences|--allow-escape-sequences/iu;
const QUALITY_VIOLATION =
  /([A-Za-z0-9_.@/-\\]+\.[A-Za-z0-9]{1,8}):(\d+)\s+(non-null assertion|redundant catch and rethrow|tautological assertion)\b/u;

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function posInt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function toRun(value: unknown): RunInfo | null {
  const r = record(value);
  const id = posInt(r.id);
  const attempt = posInt(r.run_attempt);
  const headSha = str(r.head_sha);
  const workflowId = posInt(r.workflow_id);
  if (!id || !attempt || !workflowId || !/^[0-9a-f]{40}$/u.test(headSha)) return null;
  return {
    id,
    workflowId,
    name: str(r.name),
    event: str(r.event),
    branch: str(r.head_branch),
    headSha,
    attempt,
    status: str(r.status),
    conclusion: str(r.conclusion),
  };
}

function sameRunVersion(a: RunInfo, b: RunInfo | null): boolean {
  return b !== null && b.status === 'completed' && a.id === b.id && a.attempt === b.attempt && a.headSha === b.headSha;
}

function fetchRun(repo: string, runId: number): RunInfo | null {
  const run = toRun(ghJson(`/repos/${repo}/actions/runs/${runId}`));
  return run?.id === runId ? run : null;
}

function fetchJobs(repo: string, runId: number, attempt: number): JobInfo[] {
  const data = record(ghJson(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`));
  const list = Array.isArray(data.jobs) ? data.jobs : [];
  return list
    .map((item) => {
      const j = record(item);
      const steps = (Array.isArray(j.steps) ? j.steps : []).map((s) => ({
        name: str(record(s).name),
        conclusion: str(record(s).conclusion),
        start: Date.parse(str(record(s).started_at)),
        end: Date.parse(str(record(s).completed_at)),
      }));
      return { id: posInt(j.id), name: str(j.name), conclusion: str(j.conclusion), steps };
    })
    .filter((j) => j.id > 0);
}

function safePath(value: string): string {
  const cleaned = value.replace(/\\/gu, '/').replace(/^\.+\//u, '');
  if (!cleaned || cleaned.length > 120 || cleaned.startsWith('/') || cleaned.includes('..')) return '';
  return /^[A-Za-z0-9_.@/-]+\.[A-Za-z0-9]{1,8}$/u.test(cleaned) ? cleaned : '';
}

function classifyLine(line: string): Pick<Evidence, 'category' | 'code' | 'file' | 'line'> | null {
  const ts = /\berror\s+(TS\d{4,5})\b/i.exec(line);
  if (ts) {
    const loc = /([A-Za-z0-9_.@/-\\]+\.[A-Za-z0-9]{1,8})[:(](\d+)/u.exec(line);
    return { category: '类型检查', code: ts[1].toUpperCase(), file: loc ? safePath(loc[1]) : '', line: loc ? Number(loc[2]) : 0 };
  }
  const lint = /\b(eslint|oxlint)\b.*\berror\b|prettier.*(code style|format)/iu.exec(line);
  if (lint) {
    const loc = /([A-Za-z0-9_.@/-\\]+\.[A-Za-z0-9]{1,8}):(\d+):(\d+)/u.exec(line);
    return { category: '静态检查', code: 'lint', file: loc ? safePath(loc[1]) : '', line: loc ? Number(loc[2]) : 0 };
  }
  const quality = QUALITY_VIOLATION.exec(line);
  if (quality) {
    return {
      category: '静态检查（增量质量）',
      code: quality[3],
      file: safePath(quality[1]),
      line: Number(quality[2]),
    };
  }
  if (/ASSERTION_FAILED|\bAssertionError\b/iu.test(line)) {
    const loc = /([A-Za-z0-9_.@/-\\]+\.e2e\.ts):(\d+)/u.exec(line);
    return { category: 'E2E 断言', code: 'assertion', file: loc ? safePath(loc[1]) : '', line: loc ? Number(loc[2]) : 0 };
  }
  if (/HTTP\s+403|rate limit|resource not accessible by integration|permission denied/i.test(line)) {
    return { category: '权限或限额', code: '', file: '', line: 0 };
  }
  if (/ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|network is unreachable|fetch failed/i.test(line)) {
    return { category: '网络连接', code: '', file: '', line: 0 };
  }
  if (/timed out|timeout expired/iu.test(line)) {
    return { category: '超时', code: '', file: '', line: 0 };
  }
  return null;
}

function failedStepIndex(job: JobInfo): number {
  return job.steps.findIndex((s) => BAD_CONCLUSIONS.has(s.conclusion));
}

function fetchJobLog(repo: string, jobId: number): string | null {
  const endpoint = `/repos/${repo}/actions/jobs/${jobId}/logs`;
  let res = runGh(['api', endpoint]);
  if (!res.ok && ESCAPE_SEQUENCE_REJECTION.test(res.stderr + '\n' + res.body.subarray(0, 1024).toString('utf8'))) {
    res = runGh(['api', endpoint, ESCAPE_SEQUENCE_FLAG]);
  }
  if (!res.ok || res.body.length === 0) return null;
  return stripVTControlCharacters(res.body.subarray(0, MAX_LOG_BYTES).toString('utf8'));
}

function jobEvidence(repo: string, job: JobInfo): Evidence | null {
  const log = fetchJobLog(repo, job.id);
  if (log === null) return null;
  const lines = log.split(/\r?\n/u);
  const stepIdx = failedStepIndex(job);
  const step = job.steps[stepIdx];
  for (const [i, line] of lines.entries()) {
    const found = classifyLine(line);
    if (!found) continue;
    if (step && Number.isFinite(step.start) && Number.isFinite(step.end)) {
      const time = Date.parse(line.split(' ', 1)[0]);
      if (!Number.isFinite(time) || time < step.start || time >= step.end + 1000) continue;
    } else if (job.steps.length !== 1) continue;
    return { ...found, logLine: i + 1, stepIndex: stepIdx };
  }
  return null;
}

function concreteKey(e: Evidence): string | null {
  if (!e.code || !e.file || e.line <= 0) return null;
  return [e.category, e.code, e.file, e.line].join('|');
}

function sameStepContext(a: JobInfo, b: JobInfo): boolean {
  if (a.name !== b.name) return false;
  const ai = failedStepIndex(a);
  const bi = failedStepIndex(b);
  return ai >= 0 && ai === bi && a.steps[ai].name !== '' && a.steps[ai].name === b.steps[bi].name;
}

function describeEvidence(e: Evidence | null, job: JobInfo): string {
  if (!e) {
    const stepIdx = failedStepIndex(job);
    const stepText = stepIdx >= 0 ? `失败步骤序号 ${stepIdx + 1}` : '未定位到失败步骤';
    return `类别=未确认（${stepText}），证据不足。`;
  }
  const loc = e.file ? `${e.file}:${e.line}` : '未解析到安全文件位置';
  const code = e.code ? ` ${e.code}` : '';
  return `类别=${e.category}${code}，出处=${loc}（失败步骤序号 ${e.stepIndex + 1}，日志行号 ${e.logLine}）。`;
}

export function diagnoseRun(repo: string, runId: number, expectedHead?: string, expectedAttempt?: number): string[] {
  assertRepo(repo);
  if (!posInt(runId)) return ['运行 ID 无效，未执行诊断。'];
  if (expectedHead !== undefined && !/^[0-9a-f]{40}$/u.test(expectedHead)) {
    return ['预期 head_sha 格式无效，未采集日志证据。'];
  }
  if (expectedAttempt !== undefined && !posInt(expectedAttempt)) {
    return ['预期 run_attempt 格式无效，未采集日志证据。'];
  }
  const initial = fetchRun(repo, runId);
  if (!initial) return [`运行 #${runId} 缺少有效 run_attempt、head_sha 或运行标识，证据不足。`];
  if (initial.status !== 'completed') return [`运行 #${runId} 未完成，暂不发表诊断证据。`];
  if (expectedHead && initial.headSha !== expectedHead) {
    return [`运行 #${runId} 的 head_sha 与预期不一致，未采集日志证据。`];
  }
  if (expectedAttempt !== undefined && initial.attempt !== expectedAttempt) {
    return [`运行 #${runId} 的 run_attempt 与预期不一致，未采集日志证据。`];
  }

  const currentJobs = fetchJobs(repo, initial.id, initial.attempt).filter((j) => BAD_CONCLUSIONS.has(j.conclusion));
  if (currentJobs.length === 0) {
    if (!sameRunVersion(initial, fetchRun(repo, initial.id))) {
      return [`运行 #${runId} 的 run_attempt 或 head_sha 已变化，未发表旧证据。`];
    }
    return [`运行 #${runId} 已完成，未发现失败或超时的 job。`];
  }
  const currentItems: DiagnosisItem[] = currentJobs.slice(0, MAX_ITEMS).map((job) => ({
    job,
    evidence: jobEvidence(repo, job),
  }));

  const priorRuns: { run: RunInfo; items: DiagnosisItem[] }[] = [];
  let priorLookupFailed = false;
  try {
    const query = new URLSearchParams({
      event: initial.event,
      branch: initial.branch,
      status: 'completed',
      per_page: '20',
    });
    const data = record(ghJson(`/repos/${repo}/actions/workflows/${initial.workflowId}/runs?${query.toString()}`));
    const rawRuns = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
    const candidates: RunInfo[] = [];
    for (const raw of rawRuns) {
      const r = toRun(raw);
      if (!r || r.id === initial.id || r.id > initial.id) continue;
      if (r.workflowId !== initial.workflowId || r.name !== initial.name || r.event !== initial.event || r.branch !== initial.branch)
        continue;
      if (r.status !== 'completed') continue;
      candidates.push(r);
      if (candidates.length >= MAX_PRIOR_RUNS) break;
    }
    let priorLogBudget = 12;
    for (const candidate of candidates) {
      const detail = fetchRun(repo, candidate.id);
      if (!sameRunVersion(candidate, detail) || detail === null) continue;
      const items: DiagnosisItem[] = [];
      const badJobs = fetchJobs(repo, detail.id, detail.attempt).filter((j) => BAD_CONCLUSIONS.has(j.conclusion));
      for (const job of badJobs.slice(0, MAX_ITEMS)) {
        const relevant = currentItems.some((c) => sameStepContext(c.job, job));
        const inspect = relevant && priorLogBudget > 0;
        if (inspect) priorLogBudget -= 1;
        const evidence = inspect ? jobEvidence(repo, job) : null;
        items.push({ job, evidence });
      }
      priorRuns.push({ run: detail, items });
    }
  } catch {
    priorLookupFailed = true;
  }

  if (!sameRunVersion(initial, fetchRun(repo, initial.id))) {
    return [`运行 #${runId} 的 run_attempt 或 head_sha 在诊断期间已变化，未发表旧证据。`];
  }

  const verifiedPriors = new Map<number, boolean>();
  const lines = [`运行 #${initial.id}（attempt ${initial.attempt}）共发现 ${currentJobs.length} 个失败或超时 job。`];
  for (const item of currentItems) {
    const kind = item.job.conclusion === 'timed_out' ? '超时' : '失败';
    const key = item.evidence ? concreteKey(item.evidence) : null;
    let citation = '';
    if (key) {
      for (const p of priorRuns) {
        const matchItem = p.items.find(
          (entry) => sameStepContext(item.job, entry.job) && entry.evidence !== null && concreteKey(entry.evidence) === key,
        );
        if (!matchItem) continue;
        if (!verifiedPriors.has(p.run.id)) {
          verifiedPriors.set(p.run.id, sameRunVersion(p.run, fetchRun(repo, p.run.id)));
        }
        if (verifiedPriors.get(p.run.id)) {
          citation = `先前运行 #${p.run.id} 的同名 job、同一失败步骤出现相同错误类别、代码与出处（已复核 attempt、head_sha 与 completed）。`;
          break;
        }
      }
    }
    const note =
      citation ||
      (priorLookupFailed
        ? '先前可比运行查询失败，证据不足，不能据此判定 flaky 或环境波动。'
        : '先前可比运行中未确认同一失败步骤的相同错误证据（跳过或重试成功均不作正面证据），证据不足，不能据此判定 flaky。');
    lines.push(`job #${item.job.id} ${kind}：${describeEvidence(item.evidence, item.job)}${note}`);
  }
  if (currentJobs.length > MAX_ITEMS) {
    lines.push(`其余 ${currentJobs.length - MAX_ITEMS} 个失败或超时 job 未展开日志，证据不足。`);
  }
  return lines;
}

if (import.meta.main) {
  const [repo, rawId, rawHead, rawAttempt] = process.argv.slice(2);
  try {
    if (!repo || !rawId || !/^\d+$/u.test(rawId)) throw new Error('Invalid arguments');
    const expectedHead = rawHead === '' && rawAttempt !== undefined ? undefined : rawHead;
    const expectedAttempt = rawAttempt === undefined ? undefined : /^\d+$/u.test(rawAttempt) ? Number(rawAttempt) : Number.NaN;
    for (const line of diagnoseRun(repo, Number(rawId), expectedHead, expectedAttempt)) process.stdout.write(line + '\n');
  } catch {
    process.stdout.write('诊断失败：只读查询或参数校验未通过，未输出诊断证据。\n');
    process.exitCode = 1;
  }
}
