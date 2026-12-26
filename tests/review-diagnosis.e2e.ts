import { expect, test } from 'e2e';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCRIPT = join(process.cwd(), 'scripts', 'pr-review', 'diagnose.ts');
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

interface JobSpec {
  id: number;
  name: string;
  conclusion: string;
  steps?: { name: string; conclusion: string }[];
}

function run(id: number, attempt: number, sha: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workflow_id: 77,
    name: 'CI',
    event: 'pull_request',
    head_branch: 'feature',
    head_sha: sha,
    run_attempt: attempt,
    status: 'completed',
    conclusion: 'failure',
    ...overrides,
  };
}

function job(id: number, name: string, conclusion: string, stepConclusion = conclusion): JobSpec {
  return { id, name, conclusion, steps: [{ name: 'Run checks', conclusion: stepConclusion }] };
}

function runCli(
  responses: Record<string, unknown>,
  runId = 10,
  expectedHead?: string,
): { status: number | null; stdout: string; stderr: string; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'review-diagnosis-'));
  try {
    const queue: Record<string, unknown[]> = {};
    for (const [endpoint, value] of Object.entries(responses)) {
      queue[endpoint] = Array.isArray(value) ? (endpoint.endsWith('/logs') ? [value.join('\n')] : value) : [value];
    }
    const state = { queue };
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
    writeFileSync(
      join(dir, 'hook.mjs'),
      [
        "import childProcess from 'node:child_process';",
        "import { syncBuiltinESMExports } from 'node:module';",
        "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        'const dir = process.env.MOCK_GH_DIR;',
        'const original = childProcess.execFileSync;',
        'childProcess.execFileSync = (cmd, args, opts) => {',
        "  if (cmd !== 'gh') return original(cmd, args, opts);",
        "  const statePath = join(dir, 'state.json');",
        "  const state = JSON.parse(readFileSync(statePath, 'utf8'));",
        "  const endpoint = args[args.indexOf('api') + 1] || '';",
        "  appendFileSync(join(dir, 'calls.txt'), endpoint + '\\n');",
        '  const list = state.queue[endpoint] || [];',
        "  if (!list.length) throw Object.assign(new Error('gh failed'), { status: 1, stderr: Buffer.from('HTTP 404') });",
        '  const value = list.length > 1 ? list.shift() : list[0];',
        '  writeFileSync(statePath, JSON.stringify(state));',
        "  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));",
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
    );
    const nodeOptions = `${process.env.NODE_OPTIONS || ''} --import ${pathToFileURL(join(dir, 'hook.mjs')).href}`.trim();
    const result = spawnSync(process.execPath, [SCRIPT, 'owner/repo', String(runId), ...(expectedHead ? [expectedHead] : [])], {
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptions,
        MOCK_GH_DIR: dir,
        GH_TOKEN: 'offline',
      },
    });
    const callsFile = join(dir, 'calls.txt');
    const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split(/\r?\n/u).filter(Boolean) : [];
    return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const runEndpoint = '/repos/owner/repo/actions/runs/10';
const jobsEndpoint = (id: number, attempt: number) => `/repos/owner/repo/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`;
const logsEndpoint = (jobId: number) => `/repos/owner/repo/actions/jobs/${jobId}/logs`;

test.describe('只读 CI 诊断', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('diagnosis matches same prior error with file location and skips non-passing steps', () => {
    const priorJobs = [job(201, 'logic', 'failure'), job(202, 'skipped-job', 'success', 'skipped')];
    const priorJobsOk = [job(211, 'logic', 'success'), job(212, 'skipped-job', 'success', 'skipped')];
    const r = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
      [jobsEndpoint(10, 1)]: [
        { jobs: [job(101, 'logic', 'failure'), job(102, 'skipped-job', 'success', 'skipped')] },
        { jobs: [job(101, 'logic', 'failure'), job(102, 'skipped-job', 'success', 'skipped')] },
      ],
      [logsEndpoint(101)]: [
        '2026-12-25T00:00:00Z ##[group]Run pnpm check',
        '2026-12-25T00:00:01Z src/foo.ts(12,5): error TS2322: Type secret is not assignable',
        '2026-12-25T00:00:02Z ##[error]Process completed with exit code 2.',
      ],
      '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20': {
        workflow_runs: [run(9, 1, SHA_B), run(8, 1, SHA_B)],
      },
      '/repos/owner/repo/actions/runs/9': [run(9, 1, SHA_B), run(9, 1, SHA_B)],
      '/repos/owner/repo/actions/runs/8': [run(8, 1, SHA_B), run(8, 1, SHA_B)],
      [jobsEndpoint(9, 1)]: { jobs: priorJobs },
      [jobsEndpoint(8, 1)]: { jobs: priorJobsOk },
      [logsEndpoint(201)]: 'src/foo.ts:12 error TS2322: old message',
      [logsEndpoint(202)]: 'should never fetch skipped job logs',
      [logsEndpoint(212)]: 'should never fetch skipped job logs',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('类型检查');
    expect(r.stdout).toContain('src/foo.ts');
    expect(r.stdout).toContain('12');
    expect(r.stdout).not.toContain('Type secret is not assignable');
    expect(r.stdout).not.toMatch(/flaky|偶发通过/u);
    expect(r.stdout).toContain('先前运行 #9');
  });

  test('diagnosis distinguishes other workflow or other job and never asserts flaky from one retry success', () => {
    const r = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
      [jobsEndpoint(10, 1)]: [{ jobs: [job(101, 'logic', 'failure')] }, { jobs: [job(101, 'logic', 'failure')] }],
      [logsEndpoint(101)]: '##[error]AssertionError: expected 1 to be 2',
      '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20': {
        workflow_runs: [run(9, 1, SHA_B, { workflow_id: 99 }), run(8, 1, SHA_B)],
      },
      '/repos/owner/repo/actions/runs/9': [run(9, 1, SHA_B, { workflow_id: 99 })],
      '/repos/owner/repo/actions/runs/8': [run(8, 1, SHA_B), run(8, 1, SHA_B)],
      [jobsEndpoint(8, 1)]: [{ jobs: [job(301, 'other-job', 'success')] }, { jobs: [job(301, 'other-job', 'success')] }],
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/先前.*通过|此前.*通过/u);
    expect(r.stdout).toContain('证据不足');
    expect(r.stdout).not.toContain('AssertionError: expected');
  });

  test('diagnosis refuses in-progress runs and stale rerun attempt or head sha', () => {
    const inProgress = runCli({
      [runEndpoint]: run(10, 1, SHA_A, { status: 'in_progress', conclusion: null }),
    });
    expect(inProgress.status).toBe(0);
    expect(inProgress.stdout).toContain('未完成');
    expect(inProgress.calls.some((c) => c.includes('/jobs'))).toBe(false);

    const rerun = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 2, SHA_B)],
      [jobsEndpoint(10, 1)]: { jobs: [job(101, 'logic', 'failure')] },
      [logsEndpoint(101)]: 'src/a.ts:3:1 error TS1005: syntax',
      '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20': { workflow_runs: [] },
    });
    expect(rerun.status).toBe(0);
    expect(rerun.stdout).toContain('已变化');
    expect(rerun.stdout).not.toContain('src/a.ts');
  });

  test('diagnosis redacts tokens and rejects mismatched expectedHead', () => {
    const r = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
      [jobsEndpoint(10, 1)]: [{ jobs: [job(101, 'logic', 'timed_out')] }, { jobs: [job(101, 'logic', 'timed_out')] }],
      [logsEndpoint(101)]: 'Error: token ghp_placeholder with Authorization: Bearer secretvalue',
      '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20': { workflow_runs: [] },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('ghp_');
    expect(r.stdout).not.toContain('secretvalue');
    expect(r.stdout).toContain('超时');

    const mismatch = runCli({ [runEndpoint]: run(10, 1, SHA_B) }, 10, SHA_A);
    expect(mismatch.status).toBe(0);
    expect(mismatch.stdout).toContain('不一致');
    expect(mismatch.calls.some((c) => c.includes('/jobs'))).toBe(false);
  });

  test('diagnosis rejects different file location, different failed step and missing run_attempt', () => {
    const differentFile = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
      [jobsEndpoint(10, 1)]: [{ jobs: [job(101, 'logic', 'failure')] }, { jobs: [job(101, 'logic', 'failure')] }],
      [logsEndpoint(101)]: 'src/a.ts(3,1): error TS2322: current',
      '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20': {
        workflow_runs: [run(9, 1, SHA_B)],
      },
      '/repos/owner/repo/actions/runs/9': [run(9, 1, SHA_B), run(9, 1, SHA_B), run(9, 1, SHA_B)],
      [jobsEndpoint(9, 1)]: { jobs: [job(201, 'logic', 'failure')] },
      [logsEndpoint(201)]: 'src/b.ts(99,1): error TS2322: old',
    });
    expect(differentFile.status, differentFile.stderr).toBe(0);
    expect(differentFile.stdout).toContain('src/a.ts:3');
    expect(differentFile.stdout).not.toContain('先前运行 #9');
    expect(differentFile.stdout).toContain('证据不足');

    const otherWorkflowJob = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
      [jobsEndpoint(10, 1)]: [{ jobs: [job(101, 'logic', 'failure')] }, { jobs: [job(101, 'logic', 'failure')] }],
      [logsEndpoint(101)]: 'src/a.ts(3,1): error TS2322: current',
      '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20': {
        workflow_runs: [run(9, 1, SHA_B)],
      },
      '/repos/owner/repo/actions/runs/9': [run(9, 1, SHA_B), run(9, 1, SHA_B)],
      [jobsEndpoint(9, 1)]: {
        jobs: [{ id: 201, name: 'logic', conclusion: 'failure', steps: [{ name: 'Other step', conclusion: 'failure' }] }],
      },
    });
    expect(otherWorkflowJob.status, otherWorkflowJob.stderr).toBe(0);
    expect(otherWorkflowJob.stdout).not.toContain('先前运行 #9');

    const missingAttempt = runCli({
      [runEndpoint]: { id: 10, workflow_id: 77, head_sha: SHA_A, status: 'completed', conclusion: 'failure' },
    });
    expect(missingAttempt.status).toBe(0);
    expect(missingAttempt.stdout).toContain('run_attempt');
    expect(missingAttempt.calls.some((c) => c.includes('/jobs') || c.includes('/logs'))).toBe(false);
  });
  test('只比较失败步骤时间范围内最早的错误', () => {
    const failed = {
      ...job(101, 'logic', 'failure'),
      steps: [
        { name: 'install', conclusion: 'success' },
        { name: 'test', conclusion: 'failure', started_at: '2026-12-25T00:00:10Z', completed_at: '2026-12-25T00:00:20Z' },
      ],
    };
    const result = runCli({
      [runEndpoint]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
      [jobsEndpoint(10, 1)]: { jobs: [failed] },
      [logsEndpoint(101)]: [
        '2026-12-25T00:00:02Z HTTP 403',
        '2026-12-25T00:00:11Z src/first.ts(8,1): error TS2322',
        '2026-12-25T00:00:12Z src/second.ts(2,1): error TS2304',
      ],
    });
    expect(result.stdout).toContain('src/first.ts:8');
    expect(result.stdout).not.toContain('src/second');
    expect(result.stdout).not.toContain('权限或限额');
  });
});
