import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const metricsCli = join(root, 'scripts/pr-review/metrics.ts');
const ledgerCli = join(root, 'scripts/pr-review/ledger.ts');
const baseEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };

function runMetrics(cwd: string, payload: unknown) {
  writeFileSync(join(cwd, 'metrics-input.json'), JSON.stringify(payload));
  return spawnSync(process.execPath, [metricsCli, 'metrics-input.json'], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: baseEnv,
  });
}

test.describe('PR 审查长期统计', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('聚合合并事件、确认判定与调用成本且不回显输入内容', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-metrics-'));
    try {
      const headOne = 'a'.repeat(40);
      const headTwo = 'b'.repeat(40);
      const headThree = 'c'.repeat(40);
      const headFour = 'd'.repeat(40);
      const headFive = 'e'.repeat(40);
      const payload = {
        merged: [
          { pr: 1, labels: ['delivery:observed', 'delivery:incident', 'merged-secret-marker'] },
          { pr: 1, labels: ['merged-secret-marker', 'delivery:incident', 'delivery:observed'] },
          { pr: 2, labels: [] },
          { pr: 3, labels: ['delivery:rollback', 'delivery:observed'] },
        ],
        calls: [
          { id: '100.1.1', pr: 1, head: headOne, role: 'ocr-secret-marker', input: 100, output: 20, usd: 0.1 },
          { id: '100.1.1', pr: 1, head: headOne, role: 'ocr-secret-marker', input: 100, output: 20, usd: 0.1 },
          { id: '100.1.2', pr: 1, head: headOne, role: 'judge', input: 50, output: 10, usd: 0.2 },
          { id: '100.1.3', pr: 3, head: headThree, role: 'security', input: 200, output: 30, usd: 0.3 },
        ],
        labels: [
          { pr: 1, head: headOne, result: 'TP', evidence: 'evidence-secret-marker' },
          { pr: 1, head: headOne, result: 'TP', evidence: 'evidence-secret-marker' },
          { pr: 2, head: headTwo, result: 'FP', evidence: 'confirmed-fp' },
          { pr: 3, head: headThree, result: 'FN', evidence: 'confirmed-fn' },
          { pr: 4, head: headFour, result: 'TN', evidence: 'confirmed-tn' },
          { pr: 5, head: headFive, result: 'FP', evidence: '' },
        ],
      };
      const result = runMetrics(cwd, payload);
      expect(result.status, result.stderr).toBe(0);
      const output = result.stdout;
      expect(output).toContain('## PR 审查长期统计');
      expect(output).toContain('- 当前比例仅描述已积累样本，不代表可信的长期比例。');
      expect(output).toContain('- 达到观察门槛只解除样本不足提示，不证明比例稳定或可外推。');
      expect(output).toContain('- 有效交付样本：2；长期样本门槛：30。');
      expect(output).toContain('- 有效审查样本：4；长期样本门槛：30。');
      expect(output).toContain('当前仅 2 个有效样本，未达到 30 个样本的观察门槛。');
      expect(output).toContain('当前仅 4 个有效样本，未达到 30 个样本的观察门槛。');
      expect(output).toContain('- 已合并 PR：3');
      expect(output).toContain('- delivery:observed：2');
      expect(output).toContain('- delivery:rollback：1');
      expect(output).toContain('- delivery:incident：1');
      expect(output).toContain('- 回滚率（当前样本）：50.00%');
      expect(output).toContain('- 事故率（当前样本）：50.00%');
      expect(output).toContain('- 长期回滚率：样本不足（2/30）');
      expect(output).toContain('- 长期事故率：样本不足（2/30）');
      expect(output).toContain('- 缺证未知：1');
      expect(output).toContain('- 确认样本：4');
      expect(output).toContain('- TP：1');
      expect(output).toContain('- FP：1');
      expect(output).toContain('- TN：1');
      expect(output).toContain('- FN：1');
      expect(output).toContain('- 精确率（当前样本）：50.00%');
      expect(output).toContain('- 召回率（当前样本）：50.00%');
      expect(output).toContain('- 误报率（当前样本）：50.00%');
      expect(output).toContain('- 误发现比例（当前样本）：50.00%');
      expect(output).toContain('- 长期精确率：样本不足（4/30）');
      expect(output).toContain('- 长期召回率：样本不足（4/30）');
      expect(output).toContain('- 长期误报率：样本不足（4/30）');
      expect(output).toContain('- 长期误发现比例：样本不足（4/30）');
      expect(output).toContain('- 调用数：3');
      expect(output).toContain('- 输入 Token：350');
      expect(output).toContain('- 输出 Token：60');
      expect(output).toContain('- 合计 Token：410');
      expect(output).toContain('- 费用（USD）：0.600000');
      for (const marker of ['merged-secret-marker', 'ocr-secret-marker', 'evidence-secret-marker', '100.1.1', headOne]) {
        expect(output).not.toContain(marker);
      }
      expect(result.stderr).toBe('');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('缺失用量与零分母保留未知', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-metrics-unknown-'));
    try {
      const head = 'f'.repeat(40);
      const partial = runMetrics(cwd, {
        merged: [],
        calls: [{ id: '7.1.1', pr: 1, head, role: 'ocr', input: 10, output: null, usd: null }],
        labels: [],
      });
      expect(partial.status, partial.stderr).toBe(0);
      expect(partial.stdout).toContain('- 输入 Token：10');
      expect(partial.stdout).toContain('- 输出 Token：未知');
      expect(partial.stdout).toContain('- 合计 Token：未知');
      expect(partial.stdout).toContain('- 费用（USD）：未知');
      expect(partial.stdout).toContain('- 精确率（当前样本）：未知');
      expect(partial.stdout).toContain('- 召回率（当前样本）：未知');
      expect(partial.stdout).toContain('- 误报率（当前样本）：未知');
      expect(partial.stdout).toContain('- 误发现比例（当前样本）：未知');
      expect(partial.stdout).toContain('- 回滚率（当前样本）：未知');
      expect(partial.stdout).toContain('- 事故率（当前样本）：未知');
      expect(partial.stdout).toContain('- 长期回滚率：未知');
      expect(partial.stdout).toContain('- 长期事故率：未知');
      expect(partial.stdout).toContain('- 长期精确率：未知');
      expect(partial.stdout).toContain('- 长期召回率：未知');
      expect(partial.stdout).toContain('- 长期误报率：未知');
      expect(partial.stdout).toContain('- 长期误发现比例：未知');
      const empty = runMetrics(cwd, { merged: [], calls: [], labels: [] });
      expect(empty.status, empty.stderr).toBe(0);
      expect(empty.stdout).toContain('- 调用数：0');
      expect(empty.stdout).toContain('- 输入 Token：0');
      expect(empty.stdout).toContain('- 输出 Token：0');
      expect(empty.stdout).toContain('- 合计 Token：0');
      expect(empty.stdout).toContain('- 费用（USD）：0.000000');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('拒绝重复 ID 冲突、错误版次与非法字段', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-metrics-reject-'));
    try {
      const headOne = '1'.repeat(40);
      const headTwo = '2'.repeat(40);
      const base = {
        merged: [{ pr: 1, labels: ['delivery:observed'] }],
        calls: [{ id: '8.1.1', pr: 1, head: headOne, role: 'ocr', input: 10, output: 5, usd: 0.1 }],
        labels: [{ pr: 1, head: headOne, result: 'TP', evidence: 'repro' }],
      };
      const call = base.calls[0];
      const label = base.labels[0];
      const cases: unknown[] = [
        { ...base, calls: [...base.calls, { ...call, input: 11 }] },
        { ...base, merged: [...base.merged, { pr: 1, labels: ['delivery:rollback'] }] },
        { ...base, labels: [...base.labels, { ...label, result: 'FP' }] },
        { ...base, labels: [{ ...label, head: headTwo }] },
        { ...base, calls: [{ ...call, extra: 'extra-secret-marker' }] },
      ];
      for (const payload of cases) {
        const result = runMetrics(cwd, payload);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).not.toContain('extra-secret-marker');
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

const fakeGh = [
  "import cp from 'node:child_process';",
  "import { readFileSync, writeFileSync } from 'node:fs';",
  "import { syncBuiltinESMExports } from 'node:module';",
  'const statePath = process.env.FAKE_GH_STATE;',
  'cp.execFileSync = (cmd, args, options) => {',
  "  if (cmd !== 'gh') throw new Error('unexpected command');",
  "  const endpoint = args.find((arg) => arg.startsWith('repos/')) ?? '';",
  "  const methodAt = args.indexOf('--method');",
  "  const method = methodAt >= 0 ? args[methodAt + 1] : 'GET';",
  "  const payload = typeof options?.input === 'string' && options.input ? JSON.parse(options.input) : null;",
  "  const state = JSON.parse(readFileSync(statePath, 'utf8'));",
  '  let response;',
  "  if (method === 'GET' && endpoint === 'repos/qikairo7/dsh-reach/pulls/42') {",
  '    response = state.pull;',
  "  } else if (method === 'GET' && /^repos\\/qikairo7\\/dsh-reach\\/issues\\/\\d+\\/comments\\?per_page=100(?:&page=\\d+)?$/.test(endpoint)) {",
  '    const pr = Number(/issues\\/(\\d+)\\/comments/.exec(endpoint)[1]);',
  "    const page = /[?&]page=(\\d+)/.exec(endpoint)?.[1] ?? '1';",
  "    response = page === '1' ? (state.comments[String(pr)] ?? []) : [];",
  "  } else if (method === 'GET' && /^repos\\/qikairo7\\/dsh-reach\\/pulls\\/\\d+\\/reviews\\?per_page=100(?:&page=\\d+)?$/.test(endpoint)) {",
  '    const pr = Number(/pulls\\/(\\d+)\\/reviews/.exec(endpoint)[1]);',
  "    const page = /[?&]page=(\\d+)/.exec(endpoint)?.[1] ?? '1';",
  "    response = page === '1' ? (state.reviews[String(pr)] ?? []) : [];",
  "  } else if (method === 'GET' && endpoint.startsWith('repos/qikairo7/dsh-reach/pulls?')) {",
  "    const page = /[?&]page=(\\d+)/.exec(endpoint)?.[1] ?? '1';",
  "    response = page === '1' ? state.pulls : [];",
  "  } else if (method === 'POST' && /^repos\\/qikairo7\\/dsh-reach\\/issues\\/\\d+\\/comments$/.test(endpoint)) {",
  '    const pr = Number(/issues\\/(\\d+)\\/comments/.exec(endpoint)[1]);',
  "    const comment = { id: state.nextId++, body: payload.body, user: { login: 'github-actions[bot]', type: 'Bot' } };",
  '    state.comments[String(pr)] ??= [];',
  '    state.comments[String(pr)].push(comment);',
  '    state.writes.push({ method, endpoint });',
  '    response = comment;',
  "  } else if (method === 'PATCH' && /^repos\\/qikairo7\\/dsh-reach\\/issues\\/comments\\/\\d+$/.test(endpoint)) {",
  '    const id = Number(/comments\\/(\\d+)$/.exec(endpoint)[1]);',
  '    let found = null;',
  '    for (const rows of Object.values(state.comments)) {',
  '      const comment = rows.find((row) => row.id === id);',
  '      if (comment) { comment.body = payload.body; found = comment; break; }',
  '    }',
  "    if (!found) throw new Error('comment not found');",
  '    state.writes.push({ method, endpoint });',
  '    response = found;',
  '  } else {',
  "    throw new Error('unexpected gh request');",
  '  }',
  '  writeFileSync(statePath, JSON.stringify(state));',
  '  return JSON.stringify(response);',
  '};',
  'syncBuiltinESMExports();',
].join('\n');

interface LedgerComment {
  id: number;
  body: string;
  user: { login: string; type?: string };
}

interface LedgerState {
  nextId: number;
  pull: { number: number; head: { sha: string } };
  pulls: unknown[];
  comments: Record<string, LedgerComment[]>;
  reviews: Record<string, unknown[]>;
  writes: Array<{ method: string; endpoint: string }>;
}

function review(id: number, userId: number, association: string, state: string, commitId: string, body: string) {
  return { id, user: { id: userId, type: 'User' }, author_association: association, state, commit_id: commitId, body };
}

function writeState(cwd: string, state: LedgerState): void {
  writeFileSync(join(cwd, 'state.json'), JSON.stringify(state));
}

function readState(cwd: string): LedgerState {
  return JSON.parse(readFileSync(join(cwd, 'state.json'), 'utf8')) as LedgerState;
}

function runLedger(cwd: string, args: string[], extraEnv: Record<string, string>) {
  return spawnSync(process.execPath, ['--import', './fake-gh.mjs', ledgerCli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: {
      ...baseEnv,
      GH_TOKEN: 'offline',
      FAKE_GH_STATE: join(cwd, 'state.json'),
      ...extraEnv,
    },
  });
}

test.describe('PR 审查账本评论', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('仅维护机器人统计评论，汇总时忽略伪造与未合并记录', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-ledger-'));
    try {
      const head = 'a'.repeat(40);
      const headTwo = 'b'.repeat(40);
      const headThree = 'c'.repeat(40);
      const oldHead = 'd'.repeat(40);
      writeFileSync(join(cwd, 'fake-gh.mjs'), fakeGh);
      const spoofBody = [
        '<!-- dsh-reach-review-ledger-data:v1',
        JSON.stringify([{ id: '999.1.1', pr: 42, head, role: 'ocr', input: 999999, output: 999999, usd: 999 }]),
        '-->',
        '<!-- dsh-reach-review-ledger -->',
        'spoof-marker',
      ].join('\n');
      const state: LedgerState = {
        nextId: 10,
        pull: { number: 42, head: { sha: head } },
        pulls: [
          {
            number: 41,
            merged_at: '2026-12-28T00:00:00Z',
            head: { sha: oldHead },
            user: { id: 9 },
            labels: [{ name: 'delivery:rollback' }],
          },
          {
            number: 42,
            merged_at: '2026-12-29T15:00:00Z',
            head: { sha: head },
            user: { id: 1 },
            labels: [{ name: 'delivery:observed' }, { name: 'untrusted-merged-marker' }],
          },
          {
            number: 43,
            merged_at: '2026-12-29T16:00:00Z',
            head: { sha: headTwo },
            user: { id: 4 },
            labels: [{ name: 'delivery:incident' }],
          },
          { number: 44, merged_at: null, labels: [{ name: 'delivery:rollback' }] },
          { number: 45, merged_at: '2026-12-30T00:00:00Z', head: { sha: headThree }, user: { id: 6 }, labels: [] },
        ],
        comments: {
          '42': [
            { id: 1, body: spoofBody, user: { login: 'mallory', type: 'User' } },
            { id: 2, body: 'other bot comment', user: { login: 'github-actions[bot]', type: 'Bot' } },
          ],
        },
        reviews: {
          '41': [review(1, 8, 'MEMBER', 'COMMENTED', oldHead, 'DSH-Reach: FN\nPre-cutoff sample must be ignored.')],
          '42': [
            review(20, 2, 'MEMBER', 'COMMENTED', head, 'DSH-Reach: TP\nReproduced failure with fixture input.'),
            review(21, 1, 'OWNER', 'COMMENTED', head, 'DSH-Reach: FP\nPR self report must be ignored.'),
            review(22, 3, 'MEMBER', 'COMMENTED', oldHead, 'DSH-Reach: FN\nStale revision must be ignored.'),
          ],
          '43': [review(30, 5, 'COLLABORATOR', 'APPROVED', headTwo, 'DSH-Reach: TN\nChecked normal delivery behavior.')],
          '45': [review(40, 6, 'OWNER', 'COMMENTED', headThree, 'DSH-Reach: FP\nSelf report must be ignored.')],
        },
        writes: [],
      };
      writeState(cwd, state);
      const firstMeter = [
        { id: '9001.2.1', pr: 42, head, role: 'ocr', input: 100, output: 20, usd: 0.1 },
        { id: '9001.2.2', pr: 42, head, role: 'judge', input: 50, output: 10, usd: 0.2 },
      ];
      const ledgerEnv = {
        PR_NUMBER: '42',
        HEAD_SHA: head,
        GITHUB_RUN_ID: '9001',
        GITHUB_RUN_ATTEMPT: '2',
        GITHUB_REPOSITORY: 'qikairo7/dsh-reach',
      };
      writeFileSync(join(cwd, 'meter.json'), JSON.stringify(firstMeter));
      const created = runLedger(cwd, ['record', 'meter.json'], ledgerEnv);
      expect(created.status, created.stderr).toBe(0);
      let current = readState(cwd);
      expect(current.comments['42']).toHaveLength(3);
      expect(current.comments['42'][0].body).toBe(spoofBody);
      expect(current.comments['42'][1].body).toBe('other bot comment');
      expect(current.writes).toHaveLength(1);
      expect(current.writes[0].method).toBe('POST');
      const botComment = current.comments['42'].find(
        (comment) => comment.user.login === 'github-actions[bot]' && comment.body.includes('dsh-reach-review-ledger'),
      );
      if (!botComment) throw new Error('Missing bot comment');
      expect(botComment.body).toContain('### PR 审查调用统计');
      expect(botComment.body).toContain('- 调用数：2');
      expect(botComment.body).toContain('- 输入 Token：150');
      const unchanged = runLedger(cwd, ['record', 'meter.json'], ledgerEnv);
      expect(unchanged.status, unchanged.stderr).toBe(0);
      current = readState(cwd);
      expect(current.writes).toHaveLength(1);
      const replay = {
        ...ledgerEnv,
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_RUN_ID: '9050',
        GITHUB_RUN_ATTEMPT: '1',
        RECOVERED_RUN: '9001',
        RECOVERED_ATTEMPT: '2',
      };
      expect(runLedger(cwd, ['record', 'meter.json'], replay).status).toBe(0);
      for (const invalid of [
        { GITHUB_REF: 'refs/heads/review' },
        { GITHUB_EVENT_NAME: 'push' },
        { RECOVERED_ATTEMPT: '1' },
        { RECOVERED_RUN: '9002' },
      ]) {
        expect(runLedger(cwd, ['record', 'meter.json'], { ...replay, ...invalid }).status).toBe(1);
      }
      expect(readState(cwd).writes).toHaveLength(1);
      const extendedMeter = [...firstMeter, { id: '9001.2.3', pr: 42, head, role: 'security', input: 300, output: 30, usd: 0.3 }];
      writeFileSync(join(cwd, 'meter.json'), JSON.stringify(extendedMeter));
      const updated = runLedger(cwd, ['record', 'meter.json'], ledgerEnv);
      expect(updated.status, updated.stderr).toBe(0);
      current = readState(cwd);
      expect(current.comments['42']).toHaveLength(3);
      expect(current.writes).toHaveLength(2);
      expect(current.writes[1].method).toBe('PATCH');
      expect(current.writes[1].endpoint).toBe('repos/qikairo7/dsh-reach/issues/comments/10');
      const updatedBot = current.comments['42'].find((comment) => comment.id === 10);
      if (!updatedBot) throw new Error('Missing updated bot comment');
      const updatedBody = updatedBot.body;
      expect(updatedBody).toContain('- 调用数：3');
      expect(updatedBody).toContain('- 输入 Token：450');
      expect(updatedBody).toContain('- 输出 Token：60');
      expect(updatedBody).toContain('- 合计 Token：510');
      expect(updatedBody).toContain('- 费用（USD）：0.600000');
      const conflictingMeter = extendedMeter.map((call) => (call.id === '9001.2.3' ? { ...call, input: 999 } : call));
      writeFileSync(join(cwd, 'meter.json'), JSON.stringify(conflictingMeter));
      const rejected = runLedger(cwd, ['record', 'meter.json'], ledgerEnv);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('Conflicting ledger record');
      expect(readState(cwd).comments['42'][2].body).toBe(updatedBody);
      const summary = runLedger(cwd, ['summary'], { GITHUB_REPOSITORY: 'qikairo7/dsh-reach' });
      expect(summary.status, summary.stderr).toBe(0);
      const output = summary.stdout;
      expect(output).toContain('- 已合并 PR：3');
      expect(output).toContain('- delivery:observed：1');
      expect(output).toContain('- delivery:rollback：0');
      expect(output).toContain('- delivery:incident：1');
      expect(output).toContain('- 回滚率（当前样本）：0.00%');
      expect(output).toContain('- 事故率（当前样本）：50.00%');
      expect(output).toContain('- 缺证未知：1');
      expect(output).toContain('- 确认样本：2');
      expect(output).toContain('- TP：1');
      expect(output).toContain('- FP：0');
      expect(output).toContain('- TN：1');
      expect(output).toContain('- FN：0');
      expect(output).toContain('- 精确率（当前样本）：100.00%');
      expect(output).toContain('- 召回率（当前样本）：100.00%');
      expect(output).toContain('- 误报率（当前样本）：0.00%');
      expect(output).toContain('- 误发现比例（当前样本）：0.00%');
      expect(output).toContain('- 调用数：3');
      expect(output).toContain('- 输入 Token：450');
      expect(output).toContain('- 输出 Token：60');
      expect(output).toContain('- 合计 Token：510');
      expect(output).toContain('- 费用（USD）：0.600000');
      expect(output).not.toContain('spoof-marker');
      expect(output).not.toContain('untrusted-merged-marker');
      expect(output).not.toContain('999999');
      expect(readState(cwd).writes).toHaveLength(2);
      const duplicate = readState(cwd);
      duplicate.comments['42'].push({
        id: 99,
        body: updatedBody,
        user: { login: 'github-actions[bot]', type: 'Bot' },
      });
      writeState(cwd, duplicate);
      const ambiguous = runLedger(cwd, ['summary'], { GITHUB_REPOSITORY: 'qikairo7/dsh-reach' });
      expect(ambiguous.status).toBe(1);
      expect(ambiguous.stderr).toContain('Conflicting ledger record');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('拒绝非法角色、额外字段、错序 ID 与错误版次', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'review-ledger-reject-'));
    try {
      const head = 'b'.repeat(40);
      writeFileSync(join(cwd, 'fake-gh.mjs'), fakeGh);
      const state: LedgerState = {
        nextId: 1,
        pull: { number: 42, head: { sha: head } },
        pulls: [],
        comments: {},
        reviews: {},
        writes: [],
      };
      writeState(cwd, state);
      const ledgerEnv = {
        PR_NUMBER: '42',
        HEAD_SHA: head,
        GITHUB_RUN_ID: '9001',
        GITHUB_RUN_ATTEMPT: '2',
        GITHUB_REPOSITORY: 'qikairo7/dsh-reach',
      };
      const valid = { id: '9001.2.1', pr: 42, head, role: 'ocr', input: 1, output: 1, usd: 0.1 };
      const cases: unknown[] = [
        [{ ...valid, role: 'other' }],
        [{ ...valid, extra: 'unexpected-secret' }],
        [{ ...valid, id: '9001.2.2' }],
        [{ ...valid, head: 'c'.repeat(40) }],
        [{ ...valid, id: '9002.2.1' }],
      ];
      for (const calls of cases) {
        writeFileSync(join(cwd, 'meter.json'), JSON.stringify(calls));
        const result = runLedger(cwd, ['record', 'meter.json'], ledgerEnv);
        expect(result.status).toBe(1);
        expect(result.stderr).not.toContain('unexpected-secret');
      }
      expect(readState(cwd).writes).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
