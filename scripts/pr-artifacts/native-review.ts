import assert from 'node:assert/strict';
import { completeSnapshot } from './native-files.ts';
import type { ChangedFile, ReadApi, Snapshot } from './native-model.ts';
import { budget, minimumPageBytes, names, pageSizes, type PageKey } from './native-volumes.ts';
import { render } from './native.ts';

type Current = Omit<Snapshot, 'checks' | 'conclusion' | 'files' | 'local'> & { repositoryId: number };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function list(value: unknown) {
  assert(Array.isArray(value), 'GitHub 记录不是列表');
  return value.map((item: unknown) => {
    assert(record(item), 'GitHub 记录格式无效');
    return item;
  });
}

function page(value: unknown, key: string) {
  assert(record(value), '证据响应不完整');
  const result = list(value[key]);
  assert(result.length === value.total_count, '证据分页不完整');
  return result;
}

function file(raw: Record<string, unknown>): ChangedFile {
  const { filename, status, additions, deletions, previous_filename, patch } = raw;
  assert(
    typeof filename === 'string' &&
      filename &&
      typeof status === 'string' &&
      typeof additions === 'number' &&
      typeof deletions === 'number',
    '缺少文件证据',
  );
  assert(
    (previous_filename === undefined || typeof previous_filename === 'string') && (patch === undefined || typeof patch === 'string'),
    '改名或补丁格式无效',
  );
  return { filename, status, additions, deletions, previous_filename, patch };
}

function latestSmoke(info: Current, read: ReadApi) {
  const candidates = page(
    read('actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=' + info.sha + '&per_page=100'),
    'workflow_runs',
  );
  const runs = candidates
    .filter((run) => {
      if (
        run.head_sha !== info.sha ||
        run.path !== '.github/workflows/ui-smoke.yml' ||
        run.event !== 'pull_request' ||
        !Array.isArray(run.pull_requests) ||
        run.pull_requests.length !== 1
      )
        return false;
      const link: unknown = run.pull_requests[0];
      return (
        record(run.repository) &&
        run.repository.full_name === info.repo &&
        run.repository.id === info.repositoryId &&
        record(run.head_repository) &&
        run.head_repository.full_name === info.repo &&
        run.head_repository.id === info.repositoryId &&
        record(link) &&
        link.number === info.number &&
        record(link.head) &&
        link.head.sha === info.sha &&
        record(link.head.repo) &&
        link.head.repo.id === info.repositoryId &&
        record(link.base) &&
        link.base.sha === info.base &&
        record(link.base.repo) &&
        link.base.repo.id === info.repositoryId
      );
    })
    .sort((a, b) => Number(b.id) - Number(a.id) || Number(b.run_attempt) - Number(a.run_attempt));
  const labels: Record<string, string> = {
    failure: '失败',
    skipped: '跳过',
    timed_out: '超时',
    cancelled: '取消',
  };
  const run = runs[0];
  const fallbackLink = 'https://github.com/' + info.repo + '/commit/' + info.sha + '/checks';
  if (!run) return { label: '待定（尚未创建）', link: fallbackLink };
  const validIds =
    Number.isSafeInteger(run.id) && Number(run.id) > 0 && Number.isSafeInteger(run.run_attempt) && Number(run.run_attempt) > 0;
  const link = validIds
    ? 'https://github.com/' + info.repo + '/actions/runs/' + String(run.id) + '/attempts/' + String(run.run_attempt)
    : fallbackLink;
  if (!validIds) return { label: '未知', link };
  if (run.status !== 'completed') {
    const status = typeof run.status === 'string' ? run.status : '';
    const label =
      status === 'in_progress'
        ? '待定（进行中）'
        : ['queued', 'requested', 'waiting', 'pending'].includes(status)
          ? '待定（排队中）'
          : '待定';
    return { label, link };
  }
  const conclusion = typeof run.conclusion === 'string' ? run.conclusion : '';
  return { label: conclusion === 'success' ? '通过' : (labels[conclusion] ?? '未知'), link };
}

const steps = [
  'Check commit messages and PR title',
  'Check AEL contracts',
  'Vet AEL specification',
  'Check Lean proof',
  'Run pnpm check',
  'Run pnpm e2e',
  'Audit contracts',
  'Preview the release plan',
  'Generate the release preview',
];

function verifyReceipt(info: Current, read: ReadApi, summary: string) {
  const key = '## 01. Checks';
  const body = summary.slice(summary.indexOf(key)).split('\n\n## 分卷目录\n')[0];
  const run = 'actions/runs/' + info.runId + '/attempts/' + info.attempt;
  const jobs = page(read(run + '/jobs?per_page=100'), 'jobs').filter((job) => job.name === 'check');
  const job = jobs[0];
  assert(
    jobs.length === 1 &&
      job.run_id === info.runId &&
      job.run_attempt === info.attempt &&
      job.head_sha === info.sha &&
      job.status === 'completed' &&
      job.conclusion === 'success',
    '检查任务与提交不符',
  );
  const jobUrl = 'https://github.com/' + info.repo + '/actions/runs/' + info.runId + '/job/' + String(job.id);
  assert(Number.isSafeInteger(job.id) && summary.includes('| [check](' + jobUrl + ') | 通过 |'), '检查任务链接与实际记录不符');
  const actual = list(job.steps);
  const lines = body.split('\n');
  assert(
    lines[1] === '' &&
      lines[3] === '' &&
      lines[5] === '' &&
      lines[6] === '| 检查步骤 | 结果 | 耗时 |' &&
      lines[7] === '| --- | --- | --- |' &&
      lines.at(-2) === '' &&
      lines.at(-1) === '报告仅记录本次检查结果，不授予合并或发布权限。',
    '检查记录格式或说明不符',
  );
  assert.equal(lines[0], key);
  assert.equal(
    lines[2],
    '[查看第 ' + info.attempt + ' 次运行](https://github.com/' + info.repo + '/' + run + ') · 通过',
    '检查链接与批次不符',
  );
  const replay = actual.findIndex((item) => item.name === 'Run pnpm e2e');
  const total = actual[replay + 1];
  assert(
    replay >= 0 &&
      actual.filter((item) => typeof item.name === 'string' && item.name.startsWith('E2E summary')).length === 1 &&
      total?.status === 'completed' &&
      total.conclusion === 'success' &&
      typeof total.name === 'string',
    '缺少实际回放记录',
  );
  const counts = /^E2E summary ([1-9]\d*)\/\1\/\1$/u.exec(total.name);
  assert(counts && Number(counts[1]) <= 10000, '回放数量不完整');
  assert.equal(lines[4], '离线测试（PR 自报） · 通过 ' + counts[1] + ' 项，执行 ' + counts[1] + ' 项，选中 ' + counts[1] + ' 项');
  for (const [index, name] of steps.entries()) {
    const matched = actual.filter((step) => step.name === name);
    assert(matched.length === 1 && matched[0].status === 'completed' && matched[0].conclusion === 'success', '缺少通过的检查步骤 ' + name);
    const elapsed = Date.parse(String(matched[0].completed_at)) - Date.parse(String(matched[0].started_at));
    assert.equal(
      lines[8 + index],
      '| ' + name + ' | 通过 | ' + (elapsed >= 0 ? elapsed / 1000 + ' 秒' : '—') + ' |',
      '检查记录与实际步骤不符',
    );
  }
  assert.equal(lines.length, steps.length + 10);
  return body;
}

export function expectedArtifacts(info: Current, read: ReadApi, summary: string, numbers: ReadonlyMap<string, number>) {
  assert(
    typeof info.body === 'string' && typeof info.title === 'string' && typeof info.target === 'string' && Number.isSafeInteger(info.total),
    'PR 字段不完整',
  );
  assert(summary.startsWith('# Review Summary\n\n## 检查通过\n'), '当前摘要缺失或检查未完整通过');
  const files: ChangedFile[] = [];
  for (let i = 1; i <= 30 && files.length < info.total; i++) {
    const response = list(read('pulls/' + info.number + '/files?per_page=100&page=' + i));
    assert(response.length === Math.min(100, info.total - files.length), '变更文件分页不完整');
    files.push(...response.map(file));
  }
  const checks = verifyReceipt(info, read, summary);
  const keys: PageKey[] = ['visual', 'behavior', 'tour', 'collision'];
  const htmlLimits: Snapshot['htmlLimits'] = {};
  let pageBytes: number | undefined;
  for (const [, name, value] of summary.matchAll(/^\[dsh-([\w-]+)-bytes\]: #(.*)$/gmu)) {
    const size = Number(value);
    assert(String(size) === value && size < budget && pageSizes.includes(size), '无法核对分卷容量');
    if (name === 'page') {
      assert(pageBytes === undefined, '无法核对分卷容量');
      pageBytes = size;
      continue;
    }
    const key = keys.find((kind) => kind === name);
    assert(key && htmlLimits[key] === undefined && size >= minimumPageBytes(key), '无法核对分卷容量');
    htmlLimits[key] = size;
  }
  const s = completeSnapshot({ ...info, files, checks, conclusion: 'success', pageBytes, htmlLimits }, read);
  const result = render(
    s,
    read,
    () => false,
    [],
    () => latestSmoke(info, read),
  );
  for (const key of keys) {
    if (result[key] === undefined) {
      assert(htmlLimits[key] === undefined, '无法核对分卷容量');
      continue;
    }
    const id = numbers.get(names[key]);
    assert(id !== undefined, names[key] + ' 必须恰好一份');
    result.bindVolume(key, 1, id);
  }
  for (const part of result.parts) result.bindVolume(part.key, part.index, numbers.get(names[part.key] + ' ' + part.index) ?? 0);
  const expected = new Map<string, string>([['Review Summary', summary]]);
  for (const part of result.supplements) {
    const name = 'Review Summary ' + part.index;
    result.bindSummary(part.index, numbers.get(name) ?? 0);
    expected.set(name, part.body);
  }
  assert(result.summary === summary, 'PR 说明、检查状态或分卷目录与最新记录不符');
  for (const key of keys) {
    const body = result[key];
    if (body !== undefined) expected.set(names[key], body);
  }
  for (const part of result.parts) expected.set(names[part.key] + ' ' + part.index, part.body);
  return { expected, files: s.files.map((item) => item.filename) };
}
