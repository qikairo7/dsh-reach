import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { record, revision } from './pr-evidence.ts';

function object(value: unknown): Record<string, unknown> {
  assert(record(value), 'OCR 报告缺少对象');
  return value;
}

function list(value: unknown): unknown[] {
  assert(Array.isArray(value), 'OCR 缺少文件清单');
  return value;
}

export function reviewFiles(preview: unknown) {
  const selected = new Set<string>();
  for (const item of list(object(preview).files)) {
    const { path, will_review, status, exclude_reason } = object(item);
    assert(typeof path === 'string' && path && typeof will_review === 'boolean', 'OCR 预览不完整');
    if (!will_review) {
      assert(
        (status === 'deleted' && exclude_reason === 'deleted') ||
          (exclude_reason === 'gitignore' && /^docs\/.+\.md$/u.test(path)) ||
          (exclude_reason === 'binary' && /^assets\/.+\.png$/u.test(path)) ||
          (exclude_reason === 'default_path' && path === 'pnpm-lock.yaml') ||
          (exclude_reason === 'user_exclude' && path === 'docs/CODE-MAP.md'),
        'OCR 未选中改动文件 ' + path + ' (' + String(exclude_reason) + ')',
      );
      continue;
    }
    assert(!selected.has(path), 'OCR 预览重复 ' + path);
    selected.add(path);
  }
  assert(selected.size, 'OCR 没有可审查的文件');
  return [...selected];
}

export function inspectReview(value: unknown, base: string, head: string, expected: string[]) {
  const result = object(value);
  const manifest = object(result.manifest);
  const input = object(manifest.input);
  assert(
    manifest.schema_version === 'ocr.run-manifest/v1' &&
      manifest.operation === 'review' &&
      input.mode === 'range' &&
      input.resolved_base === base &&
      input.resolved_head === head,
    'OCR 审查范围与候选提交不一致',
  );
  const session = result.session_id;
  const parent = manifest.parent_run_id;
  assert(typeof session === 'string' && /^[a-z0-9-]+$/iu.test(session) && manifest.run_id === session, 'OCR 缺少有效的运行标识');
  if (parent || result.resume) {
    assert(
      typeof parent === 'string' && parent && parent !== session && object(result.resume).resumed_from === parent,
      'OCR 续审来源不匹配',
    );
  }
  const status = result.status;
  assert(
    manifest.terminal_state === status && (status === 'complete' || status === 'partial' || status === 'failed'),
    'OCR 状态不一致或已跳过',
  );
  const failures = object(object(result.tool_calls).failure_by_tool);
  assert(failures.code_comment === undefined || failures.code_comment === 0, 'OCR 存在未成功提交的审查意见');
  const coverage = object(manifest.coverage);
  assert(!list(coverage.waived).length, 'OCR 仍有豁免项');
  const selected = new Map<string, Record<string, unknown>>();
  const ids = new Set<string>();
  for (const entry of list(coverage.selected)) {
    const item = object(entry);
    assert(
      typeof item.path === 'string' &&
        !selected.has(item.path) &&
        typeof item.item_id === 'string' &&
        item.item_id &&
        !ids.has(item.item_id) &&
        typeof item.fingerprint === 'string' &&
        item.fingerprint,
      'OCR 选中文件重复或缺少标识',
    );
    ids.add(item.item_id);
    selected.set(item.path, item);
  }
  assert(expected.length && selected.size === expected.length && expected.every((path) => selected.has(path)), 'OCR 清单与预览不一致');
  const completed = list(coverage.completed);
  const reused = list(coverage.reused);
  const failed = list(coverage.failed);
  function account(entry: unknown) {
    const { path, item_id, fingerprint } = object(entry);
    assert(typeof path === 'string');
    const item = selected.get(path);
    assert(item && item.item_id === item_id && item.fingerprint === fingerprint, 'OCR 文件重复或补丁不一致 ' + path);
    selected.delete(path);
    return path;
  }
  completed.forEach(account);
  reused.forEach(account);
  const missing = failed.map(account);
  assert(!selected.size && (status === 'complete') === (missing.length === 0), 'OCR 终态与文件清单不符');
  const signature = (entry: unknown) => {
    const { path, item_id, fingerprint } = object(entry);
    return JSON.stringify([path, item_id, fingerprint]);
  };
  return {
    completed: completed.length,
    reused: reused.length,
    missing,
    session,
    parent,
    patches: list(coverage.selected).map(signature).sort(),
    finished: completed.map(signature).sort(),
    cached: reused.map(signature).sort(),
  };
}

type ReviewResult = { status: number | null; report: unknown };

function verifyResume(first: ReturnType<typeof inspectReview>, last: ReturnType<typeof inspectReview>) {
  assert(!first.parent && !first.reused && first.missing.length, 'OCR 缺少首轮记录');
  assert.equal(last.parent, first.session, 'OCR 续审未关联首轮记录');
  assert.deepEqual(last.patches, first.patches, 'OCR 续审改变了补丁');
  assert.deepEqual(last.cached, first.finished, 'OCR 续审的复用项与首轮完成文件不符');
}

export function runReview(base: string, head: string, paths: string[], run: (resume?: string) => ReviewResult) {
  let result = run();
  let coverage = inspectReview(result.report, base, head, paths);
  assert(!coverage.parent && !coverage.reused, '首轮结果不可含未核验的复用项');
  if (coverage.missing.length) {
    const { session } = coverage;
    const initial = coverage;
    result = run(session);
    coverage = inspectReview(result.report, base, head, paths);
    assert(!coverage.missing.length, 'OCR 仍未完成 ' + coverage.missing.join(', '));
    verifyResume(initial, coverage);
  }
  assert.equal(result.status, 0, 'OCR 进程失败');
  return coverage;
}

function invoke(base: string, head: string, args: string[]) {
  const pnpm = process.env.npm_execpath;
  assert(pnpm && [base, head].every((sha) => revision.test(sha)) && base !== head, '需要通过 pnpm 提供两个不同的完整提交 SHA');
  const child = spawnSync(
    process.execPath,
    [pnpm, '--silent', 'run', 'review', '--from', base, '--to', head, '--format', 'json', '--audience', 'agent', ...args],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  if (child.error) throw child.error;
  assert(child.stdout.trim().startsWith('{'), 'OCR 未生成 JSON 报告');
  const report: unknown = JSON.parse(child.stdout);
  return { status: child.status, report };
}

function preview(base: string, head: string) {
  const result = invoke(base, head, ['--preview']);
  assert.equal(result.status, 0, 'OCR 预览失败');
  return reviewFiles(result.report);
}

export function checkReviewFile(base: string, head: string, filename: string) {
  const paths = preview(base, head);
  const report: unknown = JSON.parse(readFileSync(filename, 'utf8'));
  const coverage = inspectReview(report, base, head, paths);
  const previous = filename + '.initial.json';
  if (coverage.parent || coverage.reused || existsSync(previous)) {
    assert(existsSync(previous), 'OCR 续审需要同名报告的 .initial.json 首轮记录');
    const original: unknown = JSON.parse(readFileSync(previous, 'utf8'));
    verifyResume(inspectReview(original, base, head, paths), coverage);
  }
  assert(!coverage.missing.length, 'OCR 缺少审查证据 ' + coverage.missing.join(', '));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [base, head, file, effort = 'medium', ...extra] = process.argv.slice(2);
  assert(
    file && file.endsWith('.json') && ['low', 'medium', 'high'].includes(effort) && !extra.length,
    '用法 pnpm review:pr <base SHA> <head SHA> <仓库外的新报告.json> [low|medium|high]',
  );
  assert(existsSync(dirname(file)), '请先创建报告目录');
  const output = join(realpathSync(dirname(file)), basename(file));
  const path = relative(realpathSync('.'), output);
  assert(isAbsolute(path) || path.startsWith('..' + sep), '原始评审报告须在仓库外保存');
  const first = output + '.initial.json';
  const failed = output + '.failed.json';
  assert(!existsSync(output) && !existsSync(first) && !existsSync(failed), '请选择新的报告文件名');
  const expected = preview(base, head);
  console.log('OCR 选中 ' + expected.length + ' 个文件');
  const result = runReview(base, head, expected, (resume) => {
    const run = invoke(base, head, ['--effort', effort, ...(resume ? ['--resume', resume] : [])]);
    const complete = object(run.report).status === 'complete';
    let path = output;
    if (complete && run.status !== 0) path = failed;
    else if (!resume && !complete) path = first;
    writeFileSync(path, JSON.stringify(run.report), { flag: 'wx', mode: 0o600 });
    if (!resume && !complete) console.log('OCR 首轮未完成，核对清单后仅续审缺项');
    return run;
  });
  console.log('OCR 已完成 ' + result.completed + ' 个文件，复用 ' + result.reused + ' 个文件。请核实报告中的审查意见。');
}
