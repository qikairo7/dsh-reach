import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = resolve(ROOT, 'scripts/pr-review/cloud-review.ts');
const CONFIG: { model: string; version: string } = JSON.parse(readFileSync(join(ROOT, 'config/cloud-review.json'), 'utf8'));
const REPOSITORY = 'qikairo7/dsh-reach';

const FETCH_PRELOAD = String.raw`
import { appendFileSync } from 'node:fs';
const log = process.env.FAKE_FETCH_LOG;
const behavior = JSON.parse(process.env.FAKE_FETCH_BEHAVIOR || '{}');
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  appendFileSync(log, JSON.stringify(body) + '\n');
  const system = body.messages[0].content;
  const packet = JSON.parse(body.messages[1].content);
  const evidence = packet.lines.flatMap(({ path, spans }) => spans.map(([start]) => path + ':' + start + ' fixture evidence'));
  let content;
  if (packet.candidates && system.includes('逐项尝试用现有防护推翻候选问题')) {
    content = JSON.stringify({
      answers: packet.candidates.map((candidate, index) => {
        const line = packet.lines.find(({ path }) => path === candidate.path);
        return { index, evidence: candidate.path + ':' + line.spans[0][0] + ' counterevidence' };
      }),
    });
  } else if (packet.candidates && system.includes('独立裁决每个候选')) {
    content = JSON.stringify({
      answers: packet.candidates.map((candidate, index) => {
        const line = packet.lines.find(({ path }) => path === candidate.path);
        return { index, decision: 'dismiss', evidence: candidate.path + ':' + line.spans[0][0] + ' dismissed' };
      }),
    });
  } else if (system.includes('仅核对第')) {
    content = JSON.stringify({ status: 'PASS', evidence: behavior.batchEvidence === 'first-hunk' ? evidence.slice(0, packet.lines.length) : evidence, missing: [], findings: [], suggestions: [], unread: [] });
  } else {
    content = JSON.stringify({ status: 'PASS', evidence, missing: [], findings: [], suggestions: [], unread: [] });
  }
  return Response.json({
    choices: [{ finish_reason: 'stop', message: { content } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, cost_usd: 0.001 },
  });
};
`;

function write(root: string, path: string, content: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

interface Fixture {
  root: string;
  repo: string;
  base: string;
  head: string;
  preload: string;
  fetchLog: string;
  output: string;
}

type EvidenceRow = {
  kind: string;
  head: string;
  batch: { index: number; total: number };
  verifiers: { path: string; sha: string; bytes: number; source: string; redacted: boolean }[];
  runs: { workflow: string }[];
};

function createFixture(options: { largeVerifiers?: number } = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'cloud-review-budget-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
    }).trim();
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'snapshot');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '--template=');
  write(repo, '.ael/ael.pins', '{"entities":{}}\n');
  write(repo, 'REVIEW.md', '# REVIEW policy\n\n基准规则标记：TRUSTED-BASE-POLICY\n');
  write(repo, 'src/target.ts', 'export const target = (value: string) => value.length;\n');
  const largeVerifiers = options.largeVerifiers ?? 0;
  const priorSources = largeVerifiers
    ? Array.from(
        { length: largeVerifiers },
        (_, index) =>
          `export const padding${index} = "${'x'.repeat(80_000)}";\n${Array.from({ length: 8 }, (__, line) => `export const unchanged${index}_${line} = true;\n`).join('')}export const value${index} = 1;\n`,
      )
    : ["test('demo', () => {});\n\nexport const middle = true;\n\ntest('demo hunk two', () => {});\n", "test('second', () => {});\n"];
  const headSources = largeVerifiers
    ? Array.from({ length: largeVerifiers }, (_, index) => priorSources[index]?.replace(`value${index} = 1`, `value${index} = 2`) ?? '')
    : [
        "test('demo changed', () => {});\n\nexport const middle = true;\n\ntest('demo hunk changed', () => {});\n",
        "test('second changed', () => {});\n",
      ];
  const verifierPaths = priorSources.map((_, index) =>
    largeVerifiers ? `tests/large-${index}.e2e.ts` : index === 0 ? 'tests/demo.e2e.ts' : 'tests/second.e2e.ts',
  );
  const pin = (path: string, source: string) => ({
    verifier_files: { [path]: { content_hash: createHash('sha256').update(source).digest('hex') } },
  });
  write(
    repo,
    '.ael/ael.pins',
    JSON.stringify({
      entities: Object.fromEntries(verifierPaths.map((path, index) => [`verifier${index}`, pin(path, priorSources[index] ?? '')])),
    }),
  );
  for (const [index, path] of verifierPaths.entries()) write(repo, path, priorSources[index] ?? '');
  const base = commit();
  write(
    repo,
    '.ael/ael.pins',
    JSON.stringify({
      entities: Object.fromEntries(verifierPaths.map((path, index) => [`verifier${index}`, pin(path, headSources[index] ?? '')])),
    }),
  );
  write(repo, 'src/target.ts', 'export const target = (value: string) => value.trim().length;\n');
  for (const [index, path] of verifierPaths.entries()) write(repo, path, headSources[index] ?? '');
  const head = commit();
  const preload = join(root, 'fake-fetch.mjs');
  writeFileSync(preload, FETCH_PRELOAD);
  const official = join(root, 'official');
  mkdirSync(official);
  const paths = ['.ael/ael.pins', 'src/target.ts', ...verifierPaths];
  const runs = [
    {
      id: 101,
      attempt: 1,
      job: 1001,
      workflow: 'check.yml',
      head,
      contracts: 'ael check: 30 entities | 0 active changes | 0 errors, 0 warnings',
      vet: true,
    },
    {
      id: 202,
      attempt: 1,
      job: 2002,
      workflow: 'e2e-agent.yml',
      head,
      summary: 'Merged E2E: 492 selected, 492 passed, 0 failed, 0 skipped in 123 ms',
      matchedTestTitles: [],
    },
  ];
  const report = {
    status: 'complete',
    summary: { files_reviewed: paths.length, comments: 1, input_tokens: 500, output_tokens: 50 },
    comments: [{ path: verifierPaths[0] ?? 'tests/demo.e2e.ts', content: 'candidate fixture' }],
    tool_calls: {},
    manifest: {
      schema_version: 'ocr.run-manifest/v1',
      operation: 'review',
      terminal_state: 'complete',
      input: {
        mode: 'range',
        resolved_base: base,
        resolved_head: head,
        requested_from: base,
        requested_head: head,
        exact_range: base + '..' + head,
      },
      execution: { model: CONFIG.model, ocr_version: 'v' + CONFIG.version },
      coverage: {
        selected: paths.map((path) => ({ path })),
        completed: paths.map((path) => ({ path })),
        failed: [],
        waived: [],
        reused: [],
        excluded: [],
      },
    },
  };
  write(root, 'official/ocr-result.json', JSON.stringify(report));
  const records = [
    { kind: 'compatibility', head },
    ...verifierPaths.map((path, index) => ({
      kind: 'verifier-change',
      head,
      batch: { index, total: verifierPaths.length },
      verifiers: [
        {
          path,
          sha: head,
          bytes: Buffer.byteLength(headSources[index] ?? ''),
          source: headSources[index] ?? '',
          redacted: false,
        },
      ],
      runs,
    })),
  ];
  write(root, 'linked-evidence.json', JSON.stringify(records));
  return { root, repo, base, head, preload, fetchLog: join(root, 'fetch.jsonl'), output: join(root, 'outputs') };
}

function run(fixture: Fixture, behavior: Record<string, unknown> = {}) {
  rmSync(fixture.fetchLog, { force: true });
  rmSync(fixture.output, { force: true });
  const official = JSON.parse(readFileSync(join(fixture.root, 'official/ocr-result.json'), 'utf8'));
  return spawnSync(process.execPath, ['--import', pathToFileURL(fixture.preload).href, CLI], {
    cwd: fixture.repo,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    env: {
      ...process.env,
      FAKE_FETCH_LOG: fixture.fetchLog,
      FAKE_FETCH_BEHAVIOR: JSON.stringify(behavior),
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_SHA: fixture.base,
      HEAD_SHA: fixture.head,
      PR_NUMBER: '1',
      GITHUB_RUN_ID: '9001',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_OUTPUT: fixture.output,
      RUNNER_TEMP: fixture.root,
      MODEL_KEY: 'offline-fixture',
      OCR_JOB: 'success',
      PUBLISHED_COUNT: String(official.summary.comments),
      EVIDENCE_STATUS: 'success',
    },
  });
}

test.describe('云审查输入分批', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('基础审查与验证器批次分别送审，批次携带 diff 且候选携带全部验证器', () => {
    const fixture = createFixture();
    try {
      const result = run(fixture);
      expect(result.status, result.stderr).toBe(0);
      const requests = readFileSync(fixture.fetchLog, 'utf8')
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line));
      expect(requests).toHaveLength(7);
      expect(requests.every((request) => JSON.stringify(request).length <= 210_000)).toBe(true);
      const challenge = requests.find((request) => request.messages[0].content.includes('逐项尝试'));
      const packet = JSON.parse(challenge.messages[1].content);
      expect(packet.verifiedRuns.filter((item: { kind: string }) => item.kind === 'verifier-change')).toHaveLength(0);
      expect(packet.verifierReviews).toHaveLength(2);
      expect(packet.verifierReviews.map((item: { batch: number }) => item.batch)).toEqual([1, 2]);
      expect(packet.verifiedRuns.some((item: { verifiers?: unknown }) => item.verifiers !== undefined)).toBe(false);
      const batches = requests.slice(3, 5);
      for (const request of batches) {
        const batch = JSON.parse(request.messages[1].content);
        expect(batch.verifiedRuns).toHaveLength(1);
        expect(batch.diff).toContain('diff --git a/.ael/ael.pins');
        expect(batch.diff).toContain(batch.verifiedRuns[0].verifiers[0].path);
      }
      const outputs = readFileSync(fixture.output, 'utf8').trim().split(/\r?\n/u);
      const decision = outputs.find((line) => line.startsWith('decision='))?.slice('decision='.length);
      const meter = outputs.find((line) => line.startsWith('meter='))?.slice('meter='.length);
      expect(decision).toBeTruthy();
      expect(meter).toBeTruthy();
      const verdict = JSON.parse(Buffer.from(decision ?? '', 'base64url').toString('utf8')).verdict;
      expect(verdict.reports).toHaveLength(3);
      expect(verdict.reports.every((report: { status: string }) => report.status === 'PASS')).toBe(true);
      expect(verdict.reports.find((report: { role: string }) => report.role === 'security').evidence.join('\n')).toContain(
        'tests/demo.e2e.ts:',
      );
      expect(verdict.reports.find((report: { role: string }) => report.role === 'security').evidence.join('\n')).toContain(
        'tests/second.e2e.ts:',
      );
      const calls = JSON.parse(Buffer.from(meter ?? '', 'base64url').toString('utf8'));
      expect(calls).toHaveLength(8);
      expect(calls[0].role).toBe('ocr-total');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('重复验证器批次在模型调用前拒绝', () => {
    const fixture = createFixture();
    try {
      const records = JSON.parse(readFileSync(join(fixture.root, 'linked-evidence.json'), 'utf8'));
      records[2].verifiers = records[1].verifiers;
      write(fixture.root, 'linked-evidence.json', JSON.stringify(records));
      const result = run(fixture);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Duplicate verifier evidence');
      expect(existsSync(fixture.fetchLog)).toBe(false);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('编号重复、证据缺失、源码错配和空验收在模型调用前拒绝', () => {
    const mutations: [string, (records: EvidenceRow[], base: string) => void, string][] = [
      [
        '重复编号',
        (records) => {
          records[2].batch.index = 0;
        },
        'Invalid verifier batch numbering',
      ],
      ['缺失验证器', (records) => records.splice(2, 1), 'Invalid verifier batch'],
      [
        '源码错配',
        (records) => {
          records[1].verifiers[0].source = 'unexpected';
        },
        'Verifier source mismatch',
      ],
      [
        '提交错配',
        (records, base) => {
          records[1].verifiers[0].sha = base;
        },
        'Unexpected verifier evidence',
      ],
      [
        '空验收',
        (records) => {
          records[1].runs = [];
        },
        'Invalid verifier batch',
      ],
    ];
    for (const [name, mutate, message] of mutations) {
      const fixture = createFixture();
      try {
        const records = JSON.parse(readFileSync(join(fixture.root, 'linked-evidence.json'), 'utf8'));
        mutate(records, fixture.base);
        write(fixture.root, 'linked-evidence.json', JSON.stringify(records));
        const result = run(fixture);
        expect(result.status, name).not.toBe(0);
        expect(result.stderr, name).toContain(message);
        expect(existsSync(fixture.fetchLog), name).toBe(false);
      } finally {
        rmSync(fixture.root, { recursive: true, force: true });
      }
    }
  });

  test('验证器多 hunk 时只覆盖首个 hunk 不能签发', () => {
    const fixture = createFixture();
    try {
      const result = run(fixture, { batchEvidence: 'first-hunk' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Verifier specialist blocked');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('单批次使用 0/1 编号并正常签发', () => {
    const fixture = createFixture();
    try {
      const records = JSON.parse(readFileSync(join(fixture.root, 'linked-evidence.json'), 'utf8'));
      records[1].verifiers.push(...records[2].verifiers);
      records[1].batch = { index: 0, total: 1 };
      records.splice(2, 1);
      write(fixture.root, 'linked-evidence.json', JSON.stringify(records));
      const result = run(fixture);
      expect(result.status, result.stderr).toBe(0);
      const requests = readFileSync(fixture.fetchLog, 'utf8')
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line));
      expect(requests).toHaveLength(6);
      const batch = JSON.parse(requests[3].messages[1].content).verifiedRuns[0];
      expect(batch.batch).toEqual({ index: 0, total: 1 });
      expect(batch.verifiers).toHaveLength(2);
      const decision = readFileSync(fixture.output, 'utf8').match(/^decision=(.+)$/mu)?.[1];
      const verdict = JSON.parse(Buffer.from(decision ?? '', 'base64url').toString('utf8')).verdict;
      expect(verdict.reports.find((report: { role: string }) => report.role === 'security').evidence.join('\n')).toContain(
        'tests/demo.e2e.ts:',
      );
      expect(verdict.reports.find((report: { role: string }) => report.role === 'security').evidence.join('\n')).toContain(
        'tests/second.e2e.ts:',
      );
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('候选跨批次时复核请求携带全部相关验证器', () => {
    const fixture = createFixture();
    try {
      const reportPath = join(fixture.root, 'official/ocr-result.json');
      const report = JSON.parse(readFileSync(reportPath, 'utf8'));
      report.summary.comments = 2;
      report.comments.push({ path: 'tests/second.e2e.ts', content: 'second candidate fixture' });
      write(fixture.root, 'official/ocr-result.json', JSON.stringify(report));
      const result = run(fixture);
      expect(result.status, result.stderr).toBe(0);
      const requests = readFileSync(fixture.fetchLog, 'utf8')
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line));
      const challenge = requests.find((request) => request.messages[0].content.includes('逐项尝试'));
      const packet = JSON.parse(challenge.messages[1].content);
      expect(packet.verifierReviews).toHaveLength(2);
      expect(packet.verifiedRuns.filter((item: { kind: string }) => item.kind === 'verifier-change')).toHaveLength(0);
      expect(JSON.stringify(challenge).length).toBeLessThanOrEqual(210_000);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('大批次候选复核只携带独立审查结论，不重新合并验证器源码', () => {
    const fixture = createFixture({ largeVerifiers: 4 });
    try {
      const result = run(fixture);
      expect(result.status, result.stderr).toBe(0);
      const requests = readFileSync(fixture.fetchLog, 'utf8')
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line));
      expect(requests).toHaveLength(9);
      expect(requests.every((request) => JSON.stringify(request).length <= 210_000)).toBe(true);
      const challenge = requests.find((request) => request.messages[0].content.includes('逐项尝试'));
      const packet = JSON.parse(challenge.messages[1].content);
      expect(packet.verifierReviews).toHaveLength(4);
      expect(packet.verifiedRuns.filter((item: { kind: string }) => item.kind === 'verifier-change')).toHaveLength(0);
      expect(JSON.stringify(packet)).not.toContain('x'.repeat(1_000));
      expect(readFileSync(fixture.output, 'utf8')).toContain('decision=');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
