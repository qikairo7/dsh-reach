import { expect, test } from 'e2e';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCRIPT = join(process.cwd(), 'scripts', 'pr-review', 'diagnose.ts');
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const RUN_ENDPOINT = '/repos/owner/repo/actions/runs/10';
const WORKFLOW_RUNS = '/repos/owner/repo/actions/workflows/77/runs?event=pull_request&branch=feature&status=completed&per_page=20';
const jobsEndpoint = (id: number, attempt: number) => `/repos/owner/repo/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`;
const logsEndpoint = (jobId: number) => `/repos/owner/repo/actions/jobs/${jobId}/logs`;

interface MockOptions {
  runId?: number;
  args?: string[];
  requireEscapeFlag?: string[];
  rejectEscapeFlag?: boolean;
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

function qualityJob(id: number, conclusion: string) {
  return {
    id,
    name: 'check',
    conclusion,
    steps: [
      {
        name: 'Set up job',
        conclusion: 'success',
        started_at: '2026-12-29T05:14:00Z',
        completed_at: '2026-12-29T05:14:01Z',
      },
      {
        name: 'Check only new quality violations against the merge base',
        conclusion,
        started_at: '2026-12-29T05:14:24Z',
        completed_at: '2026-12-29T05:14:26Z',
      },
    ],
  };
}

function typeJob(id: number, conclusion: string) {
  return { id, name: 'logic', conclusion, steps: [{ name: 'Run checks', conclusion }] };
}

const ANSI_LOG = [
  '2026-12-29T05:14:24.4033407Z \u001b[36;1m$ node scripts/pr-review/quality.ts check\u001b[0m',
  '2026-12-29T05:14:25.1928377Z \u001b[31mtests/anysearch.e2e.ts\u001b[0m:\u001b[33m83\u001b[0m \u001b[31mnon-null assertion\u001b[0m token=ghp_placeholder',
  '2026-12-29T05:14:25.1928868Z \u001b[31mtests/network-security.e2e.ts:273 non-null assertion\u001b[0m',
  '2026-12-29T05:14:25.1932660Z Incremental quality checks failed.',
  '2026-12-29T05:14:25.2050755Z ##[error]Process completed with exit code 1.',
].join('\n');

function runCli(
  responses: Record<string, unknown>,
  options: MockOptions = {},
): { status: number | null; stdout: string; stderr: string; calls: string[][] } {
  const dir = mkdtempSync(join(tmpdir(), 'ci-diagnostic-'));
  try {
    const queue: Record<string, unknown[]> = {};
    for (const [endpoint, value] of Object.entries(responses)) {
      queue[endpoint] = Array.isArray(value) ? value : [value];
    }
    const state = {
      queue,
      requireEscapeFlag: Object.fromEntries((options.requireEscapeFlag ?? []).map((endpoint) => [endpoint, true])),
      rejectEscapeFlag: options.rejectEscapeFlag === true,
    };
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
        "  appendFileSync(join(dir, 'calls.txt'), JSON.stringify(args) + '\\n');",
        "  if (state.rejectEscapeFlag && args.includes('--allow-escape-sequences')) {",
        "    throw Object.assign(new Error('unknown flag'), { status: 1, stderr: Buffer.from('unknown flag: --allow-escape-sequences') });",
        '  }',
        "  if (state.requireEscapeFlag[endpoint] && !args.includes('--allow-escape-sequences')) {",
        "    throw Object.assign(new Error('escape rejected'), {",
        '      status: 1,',
        "      stderr: Buffer.from('the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway\\n'),",
        '    });',
        '  }',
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
    const args = options.args ?? ['owner/repo', String(options.runId ?? 10)];
    const result = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, NODE_OPTIONS: nodeOptions, MOCK_GH_DIR: dir, GH_TOKEN: 'offline' },
    });
    const callsFile = join(dir, 'calls.txt');
    const calls = existsSync(callsFile)
      ? readFileSync(callsFile, 'utf8')
          .trim()
          .split(/\r?\n/u)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];
    return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.describe('CI 诊断真实日志与运行版本校验', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('识别含 ANSI 的增量质量错误，必要时使用可信参数重取日志并脱敏', () => {
    const r = runCli(
      {
        [RUN_ENDPOINT]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
        [jobsEndpoint(10, 1)]: { jobs: [qualityJob(101, 'failure')] },
        [logsEndpoint(101)]: ANSI_LOG,
        [WORKFLOW_RUNS]: { workflow_runs: [run(9, 1, SHA_B)] },
        '/repos/owner/repo/actions/runs/9': [run(9, 1, SHA_B), run(9, 1, SHA_B)],
        [jobsEndpoint(9, 1)]: { jobs: [qualityJob(201, 'failure')] },
        [logsEndpoint(201)]: ANSI_LOG,
      },
      { requireEscapeFlag: [logsEndpoint(101), logsEndpoint(201)] },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('tests/anysearch.e2e.ts:83');
    expect(r.stdout).toContain('non-null assertion');
    expect(r.stdout).toContain('先前运行 #9');
    expect(r.stdout).not.toContain('network-security');
    expect(r.stdout).not.toContain('ghp_');
    expect(r.stdout).not.toContain('\u001b');
    const currentLogCalls = r.calls.filter((args) => args.includes(logsEndpoint(101)));
    expect(currentLogCalls).toHaveLength(2);
    expect(currentLogCalls[0]).not.toContain('--allow-escape-sequences');
    expect(currentLogCalls[1]).toContain('--allow-escape-sequences');
    expect(r.calls.filter((args) => args.includes(logsEndpoint(201)))).toHaveLength(2);
  });

  test('旧版 gh 不传新参数也可完成诊断，旧 fixture 路径保持兼容', () => {
    const r = runCli(
      {
        [RUN_ENDPOINT]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
        [jobsEndpoint(10, 1)]: { jobs: [qualityJob(101, 'failure')] },
        [logsEndpoint(101)]: ANSI_LOG,
        [WORKFLOW_RUNS]: { workflow_runs: [] },
      },
      { rejectEscapeFlag: true },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('tests/anysearch.e2e.ts:83');
    expect(r.calls.filter((args) => args.includes(logsEndpoint(101)))).toHaveLength(1);
    expect(r.calls.some((args) => args.includes('--allow-escape-sequences'))).toBe(false);
  });

  test('校验预期 run_attempt 与 head_sha，拒绝旧运行证据', () => {
    const matched = runCli(
      {
        [RUN_ENDPOINT]: [run(10, 1, SHA_A), run(10, 1, SHA_A)],
        [jobsEndpoint(10, 1)]: { jobs: [typeJob(101, 'failure')] },
        [logsEndpoint(101)]: '2026-12-25T00:00:01Z src/foo.ts(12,5): error TS2322: Type secret is not assignable',
        [WORKFLOW_RUNS]: { workflow_runs: [] },
      },
      { args: ['owner/repo', '10', SHA_A, '1'] },
    );
    expect(matched.status, matched.stderr).toBe(0);
    expect(matched.stdout).toContain('src/foo.ts:12');
    expect(matched.stdout).not.toContain('Type secret is not assignable');

    const wrongAttempt = runCli({ [RUN_ENDPOINT]: run(10, 1, SHA_A) }, { args: ['owner/repo', '10', SHA_A, '2'] });
    expect(wrongAttempt.status).toBe(0);
    expect(wrongAttempt.stdout).toContain('run_attempt');
    expect(wrongAttempt.stdout).toContain('不一致');
    expect(wrongAttempt.calls.some((args) => args.some((arg) => arg.includes('/jobs') || arg.includes('/logs')))).toBe(false);

    const wrongSha = runCli({ [RUN_ENDPOINT]: run(10, 1, SHA_A) }, { args: ['owner/repo', '10', SHA_B, '1'] });
    expect(wrongSha.status).toBe(0);
    expect(wrongSha.stdout).toContain('不一致');
    expect(wrongSha.calls.some((args) => args.some((arg) => arg.includes('/jobs') || arg.includes('/logs')))).toBe(false);

    const invalidAttempt = runCli({ [RUN_ENDPOINT]: run(10, 1, SHA_A) }, { args: ['owner/repo', '10', SHA_A, 'abc'] });
    expect(invalidAttempt.status).toBe(0);
    expect(invalidAttempt.stdout).toContain('run_attempt');
    expect(invalidAttempt.calls).toHaveLength(0);
  });

  test('诊断期间 run_attempt 变化时不发表旧证据', () => {
    const r = runCli(
      {
        [RUN_ENDPOINT]: [run(10, 1, SHA_A), run(10, 2, SHA_A)],
        [jobsEndpoint(10, 1)]: { jobs: [qualityJob(101, 'failure')] },
        [logsEndpoint(101)]: ANSI_LOG,
        [WORKFLOW_RUNS]: { workflow_runs: [] },
      },
      { args: ['owner/repo', '10', SHA_A, '1'] },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('已变化');
    expect(r.stdout).not.toContain('tests/anysearch.e2e.ts');
  });
});
