import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const CLOUD_REVIEW = join(ROOT, 'scripts/pr-review/cloud-review.ts');
const CONFIG: { model: string; version: string } = JSON.parse(readFileSync(join(ROOT, 'config/cloud-review.json'), 'utf8'));

function write(root: string, path: string, content: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makePreload() {
  return String.raw`
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body);
  appendFileSync(process.env.FAKE_FETCH_LOG, JSON.stringify(body) + '\n');
  const system = body.messages[0].content;
  const packet = JSON.parse(body.messages[1].content);
  const evidence = packet.lines.flatMap(({ path, spans }) => spans.map(([start]) => path + ':' + start + ' fixture evidence'));
  const failOnce = process.env.FAKE_503_ONCE === '1';
  if (failOnce && packet.candidates && system.includes('逐项尝试用现有防护推翻候选问题') && !process.env.FAKE_503_TRIGGERED) {
    process.env.FAKE_503_TRIGGERED = '1';
    return new Response('upstream busy', { status: 503 });
  }
  let content;
  if (packet.candidates && system.includes('逐项尝试用现有防护推翻候选问题')) {
    const badFormat =
      (process.env.FAKE_RANGE_EVIDENCE === '1' && !packet.previousAnswers) ||
      (process.env.FAKE_MISSING_LINE === '1' && !packet.previousAnswers);
    content = JSON.stringify({
      answers: packet.candidates.map((candidate, index) => {
        const line = packet.lines.find(({ path }) => path === candidate.path);
        const wide = line.spans.find(([, size]) => size >= 2) || line.spans[0];
        const start = wide[0];
        const evidence = process.env.FAKE_MISSING_LINE === '1' && !packet.previousAnswers
          ? '没有行号的描述'
          : badFormat
            ? candidate.path + ':' + start + '-' + (start + Math.min(1, wide[1] - 1)) + ' 区间内证据反证'
            : candidate.path + ':' + start + ' counterevidence';
        return { index, evidence };
      }),
    });
  } else if (packet.candidates && system.includes('独立裁决每个候选')) {
    const badRange = process.env.FAKE_BAD_JUDGE === '1';
    const line = packet.lines.find(({ path }) => path === packet.candidates[0].path);
    const wide = line.spans.find(([, size]) => size >= 2) || line.spans[0];
    const start = wide[0];
    content = JSON.stringify({
      answers: packet.candidates.map((candidate, index) => ({
        index,
        decision: process.env.FAKE_JUDGE_DECISION || 'dismiss',
        evidence: badRange
          ? candidate.path + ':' + (start + 500) + ' 超出变更范围的行号'
          : candidate.path + ':' + start + '-' + (start + Math.min(1, wide[1] - 1)) + ' 驳回依据',
      })),
    });
  } else {
    content = JSON.stringify({ status: 'PASS', evidence, missing: [], findings: [], suggestions: [], unread: [] });
  }
  return Response.json({
    choices: [{ finish_reason: 'stop', message: { content } }],
    usage: { prompt_tokens: 120, completion_tokens: 30, cost_usd: 0.002 },
  });
};
`;
}

type Fixture = { root: string; repo: string; base: string; head: string; preload: string; fetchLog: string; output: string };

function createFixture(comments: Record<string, unknown>[]): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'review-resilience-'));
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
  write(repo, 'REVIEW.md', '# REVIEW policy\n');
  write(repo, 'src/target.ts', 'export const target = (value: string) => value.length;\n');
  write(repo, 'docs/guide.md', 'guide base\n');
  const base = commit();
  write(repo, 'src/target.ts', 'export const target = (value: string) => value.trim().length + 0;\n');
  write(repo, 'docs/guide.md', 'guide changed line\n');
  const head = commit();
  const preload = join(root, 'fake-fetch.mjs');
  writeFileSync(preload, makePreload());

  write(
    root,
    'official/ocr-result.json',
    JSON.stringify({
      status: 'complete',
      summary: { files_reviewed: 2, comments: comments.length, input_tokens: 400, output_tokens: 40 },
      comments,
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
          exact_range: `${base}..${head}`,
        },
        execution: { model: CONFIG.model, ocr_version: `v${CONFIG.version}` },
        coverage: {
          selected: ['src/target.ts', 'docs/guide.md'].map((path) => ({ path })),
          completed: ['src/target.ts', 'docs/guide.md'].map((path) => ({ path })),
          failed: [],
          waived: [],
          reused: [],
          excluded: [],
        },
      },
    }),
  );
  write(root, 'linked-evidence.json', JSON.stringify([{ kind: 'compatibility', head }]));
  return {
    root,
    repo,
    base,
    head,
    preload,
    fetchLog: join(root, 'fetch.jsonl'),
    output: join(root, 'outputs'),
  };
}

function runFixture(fixture: Fixture, extra: Record<string, string> = {}) {
  const official = JSON.parse(readFileSync(join(fixture.root, 'official/ocr-result.json'), 'utf8'));
  return spawnSync(process.execPath, ['--import', pathToFileURL(fixture.preload).href, CLOUD_REVIEW], {
    cwd: fixture.repo,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    env: {
      ...process.env,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      MODEL_RETRY_BASE_DELAY_MS: '1',
      FAKE_FETCH_LOG: fixture.fetchLog,
      GITHUB_REPOSITORY: 'qikairo7/dsh-reach',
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
      ...extra,
    },
  });
}

function requests(fixture: Fixture) {
  return existsSync(fixture.fetchLog)
    ? readFileSync(fixture.fetchLog, 'utf8')
        .trim()
        .split(/\r?\n/u)
        .map((line) => JSON.parse(line))
    : [];
}

function ocrItem(content: string, extra: Record<string, unknown> = {}) {
  return { path: 'src/target.ts', content, thinking: 't'.repeat(60_000), ...extra };
}

test.describe('独立审查候选与请求韧性', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('剥离 OCR 推理草稿但保留候选内容，超大推理草稿不触发 210000 上限', () => {
    const fixture = createFixture(
      Array.from({ length: 6 }, (_, index) => ocrItem(`第 ${index} 条可核实候选内容`, { start_line: 1, end_line: 1, severity: 'low' })),
    );
    try {
      const result = runFixture(fixture);
      expect(result.status, result.stderr).toBe(0);
      const challenge = requests(fixture).find((request) => request.messages[0].content.includes('逐项尝试'));
      const packet = JSON.parse(challenge.messages[1].content);
      expect(packet.candidates).toHaveLength(6);
      for (const candidate of packet.candidates) {
        expect(candidate.thinking).toBeUndefined();
        expect(candidate.content).toContain('可核实候选内容');
      }
      expect(packet.candidates[0].start_line).toBe(1);
      expect(readFileSync(fixture.output, 'utf8')).toContain('decision=');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('候选内容本身包含敏感凭据模式时仍拒绝发送', () => {
    const fixture = createFixture([ocrItem('误粘贴的密钥 ghp_' + 'x'.repeat(20))]);
    try {
      const result = runFixture(fixture);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Needs isolated inspection');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('低危纯风格类建议裁决未成立时不阻断签发，高危安全候选未驳回则阻断', () => {
    const lowFixture = createFixture([ocrItem('命名可以更清晰一点', { start_line: 1, end_line: 1, severity: 'low' })]);
    try {
      const low = runFixture(lowFixture, { FAKE_JUDGE_DECISION: 'uphold' });
      expect(low.status, low.stderr).toBe(0);
    } finally {
      rmSync(lowFixture.root, { recursive: true, force: true });
    }
    const highFixture = createFixture([ocrItem('绕过权限检查导致越权读取', { start_line: 1, end_line: 1, severity: 'high' })]);
    try {
      const high = runFixture(highFixture, { FAKE_JUDGE_DECISION: 'uphold' });
      expect(high.status).toBe(1);
      expect(high.stderr).toContain('Unresolved OCR findings');
    } finally {
      rmSync(highFixture.root, { recursive: true, force: true });
    }
  });

  test('行号区间证据被接受，越界证据在 judge 阶段拒绝且不做格式重试掩盖', () => {
    const rangeFixture = createFixture([ocrItem('候选 A'), ocrItem('候选 B')]);
    try {
      const accepted = runFixture(rangeFixture, { FAKE_RANGE_EVIDENCE: '1' });
      expect(accepted.status, accepted.stderr).toBe(0);
    } finally {
      rmSync(rangeFixture.root, { recursive: true, force: true });
    }

    const badFixture = createFixture([ocrItem('候选 A')]);
    try {
      const rejected = runFixture(badFixture, { FAKE_BAD_JUDGE: '1' });
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain('Invalid judge evidence');
      const judges = requests(badFixture).filter((request) => request.messages[0].content.includes('独立裁决每个候选'));
      expect(judges).toHaveLength(1);
    } finally {
      rmSync(badFixture.root, { recursive: true, force: true });
    }
  });
  test('challenge 首次缺少行号定位时仅做一次格式纠正重试并正常签发', () => {
    const fixture = createFixture([ocrItem('候选 A')]);
    try {
      const result = runFixture(fixture, { FAKE_MISSING_LINE: '1' });
      expect(result.status, result.stderr).toBe(0);
      const challenges = requests(fixture).filter((request) => request.messages[0].content.includes('逐项尝试用现有防护推翻候选问题'));
      expect(challenges).toHaveLength(2);
      expect(JSON.parse(challenges[1].messages[1].content).previousAnswers).toBeTruthy();
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
