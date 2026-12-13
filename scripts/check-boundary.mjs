#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PR_BASE = 'PR_BASE';
const REVIEW_EVAL = 'scripts/review-eval';
const AGENTS = '.agents';
const PUBLIC_SKILLS = new Set(['.agents/skills/dsh-reach-acceptance/SKILL.md', '.agents/skills/dsh-reach-development/SKILL.md']);
const ENV_PROBE = 'BOUNDARY_ENV_PROBE';
const SELF = fileURLToPath(import.meta.url);
const PROBE_ENV_STRIP = Object.freeze([
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_DIR',
  'GIT_INDEX_FILE',
  'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_WORK_TREE',
]);

function probeEnv(extra = {}) {
  const env = { ...process.env };
  for (const name of PROBE_ENV_STRIP) delete env[name];
  return { ...env, ...extra };
}

function gitEnvFor(cwd) {
  return resolve(cwd) === resolve(ROOT) ? undefined : probeEnv();
}

function isProbeChild() {
  return process.env[ENV_PROBE] === 'c562-only' && (process.env[PR_BASE] ?? '').trim() === '0'.repeat(40);
}

export const EXEMPT = Object.freeze([]);

export class EnvironmentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EnvironmentError';
  }
}

function gitRun(args, cwd) {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      env: gitEnvFor(cwd),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout, stderr: '' };
  } catch (error) {
    return { ok: false, stdout: '', stderr: String(error.stderr ?? '') };
  }
}

function git(args, cwd) {
  const result = gitRun(args, cwd);
  if (result.ok) return result.stdout;
  const stderr = result.stderr.trim().split(/\r?\n/u)[0];
  throw new EnvironmentError(`git ${args.join(' ')} 失败${stderr === '' ? '' : `：${stderr}`}`);
}

export function normalizePath(raw) {
  const collapsed = String(raw)
    .replaceAll('\\', '/')
    .replace(/\/{2,}/gu, '/');
  let path = collapsed;
  while (path.startsWith('./')) path = path.slice(2);
  return path;
}

export function isExempt(raw) {
  const path = normalizePath(raw);
  return EXEMPT.some((entry) => normalizePath(entry) === path);
}

export function isForbiddenPath(raw) {
  const path = normalizePath(raw);
  if (path === '') return false;
  if (isExempt(path)) return false;
  if (PUBLIC_SKILLS.has(path)) return false;
  const privateAgentPath = path === AGENTS || path.startsWith(`${AGENTS}/`);
  const privateLocalPath = path === '.local' || path.startsWith('.local/');
  return privateAgentPath || privateLocalPath || path === REVIEW_EVAL || path.startsWith(`${REVIEW_EVAL}/`);
}

export function parseNameStatus(text) {
  const tokens = String(text).split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') tokens.pop();
  const entries = [];
  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index];
    if (!/^[A-Z][A-Z0-9]*$/u.test(status)) throw new Error(`git diff --name-status 的状态读不懂：${JSON.stringify(status)}`);
    const width = status[0] === 'R' || status[0] === 'C' ? 2 : 1;
    const paths = tokens.slice(index + 1, index + 1 + width);
    if (paths.length !== width || paths.some((path) => path === '')) throw new Error(`条目 ${status} 缺路径，读不懂`);
    entries.push(width === 2 ? { status, from: paths[0], to: paths[1] } : { status, from: paths[0], to: paths[0] });
    index += 1 + width;
  }
  return entries;
}

export function pathHits(entries) {
  const hits = [];
  for (const entry of entries) {
    const seen = new Set();
    for (const path of [entry.from, entry.to]) {
      const normalized = normalizePath(path);
      if (seen.has(normalized) || !isForbiddenPath(normalized)) continue;
      seen.add(normalized);
      hits.push({ path: normalized, status: entry.status });
    }
  }
  return hits;
}

export function collectBoundary({ cwd = ROOT, mode, base = '' }) {
  const entries =
    mode === 'index'
      ? git(['ls-files', '--cached', '-z'], cwd)
          .split('\0')
          .filter(Boolean)
          .map((path) => ({ status: 'I', from: path, to: path }))
      : parseNameStatus(
          git(mode === 'pr' ? ['diff', '--name-status', '-z', base, 'HEAD'] : ['diff', '--cached', '--name-status', '-z'], cwd),
        );
  if (entries.length === 0) return { changed: 0, hits: [] };
  const hits = pathHits(entries);
  return { changed: entries.length, hits };
}

function validateBase(cwd, base) {
  const value = String(base).trim();
  if (value === '') throw new EnvironmentError(`${PR_BASE} 为空时不该走 PR diff 模式`);
  try {
    git(['rev-parse', '--verify', '--quiet', `${value}^{commit}`], cwd);
  } catch {
    throw new EnvironmentError(`${PR_BASE}=${value} 在本地取不到对应提交，先 fetch 基线再跑`);
  }
}

export function scan({ cwd = ROOT, mode, base = '' }) {
  if (mode === 'pr') validateBase(cwd, base);
  return collectBoundary({ cwd, mode, base: String(base).trim() });
}

function describeHit(hit) {
  return `${hit.path}（${hit.status}${hit.reason === undefined ? '' : `，${hit.reason}`}）`;
}

function writeFileAt(cwd, path, text) {
  const full = join(cwd, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

function commitAll(cwd, message) {
  git(['-c', `core.excludesFile=${devNull}`, 'add', '-A'], cwd);
  git(
    [
      '-c',
      'user.name=boundary-gate',
      '-c',
      'user.email=boundary-gate@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      `core.excludesFile=${devNull}`,
      'commit',
      '--quiet',
      '-m',
      message,
    ],
    cwd,
  );
}

function temporaryRepository(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'boundary-check-'));
  git(['init', '--quiet'], cwd);
  for (const [path, text] of Object.entries(files)) writeFileAt(cwd, path, text);
  commitAll(cwd, 'base');
  return cwd;
}

function c566GitBackedScanCoversBothModes() {
  const cwd = temporaryRepository({ 'README.md': '# 读我\n' });
  const clean = temporaryRepository({ 'README.md': '# 读我\n' });
  try {
    if (!isProbeChild()) {
      const probe = spawnSync(process.execPath, [SELF], {
        cwd: ROOT,
        env: probeEnv({ [PR_BASE]: '0'.repeat(40), [ENV_PROBE]: 'c562-only' }),
        encoding: 'utf8',
      });
      const caseLines = probe.stdout.split(/\r?\n/u).filter((line) => /^C56\d (?:ok|FAIL|ENV-ERROR)/u.test(line));
      assert.equal(probe.status, 1, `假 PR_BASE 应退码 1，实得 ${String(probe.status)}`);
      assert.ok(probe.stdout.includes('C562 ENV-ERROR'), `stdout 要点名 C562 ENV-ERROR，实得 ${JSON.stringify(caseLines.join(' | '))}`);
      assert.ok(!probe.stdout.includes('C562 FAIL'), '环境错误不许打印 C562 FAIL，否则会被观察项放过');
      assert.equal(caseLines.length, 1, `子进程只该跑确切 C562 一例，实得 ${caseLines.length} 行用例`);
      assert.equal(caseLines.filter((line) => line.startsWith('C562 ')).length, 1, '子进程的 C562 只该出现一次');
    }
    const empty = scan({ cwd, mode: 'staged' });
    assert.equal(empty.changed, 0, '暂存区干净时应报零条改动');
    assert.deepEqual(empty.hits, [], '暂存区干净时不应有命中');

    writeFileAt(cwd, 'scripts/review-eval/probe.json', '{}\n');
    git(['add', 'scripts/review-eval/probe.json'], cwd);
    const staged = scan({ cwd, mode: 'staged' });
    assert.ok(
      staged.hits.some((hit) => hit.path === 'scripts/review-eval/probe.json'),
      `暂存评估集文件应命中，实得 ${JSON.stringify(staged.hits)}`,
    );
    git(['reset', '--hard', '--quiet'], cwd);
    rmSync(join(cwd, 'scripts'), { recursive: true, force: true });

    writeFileAt(cwd, '.agents/workbench/probe.md', '# 探针\n');
    git(['add', '-f', '.agents/workbench/probe.md'], cwd);
    const agents = scan({ cwd, mode: 'staged' });
    assert.ok(
      agents.hits.some((hit) => hit.path === '.agents/workbench/probe.md'),
      `暂存工作台路径应命中，实得 ${JSON.stringify(agents.hits)}`,
    );
    git(['reset', '--hard', '--quiet'], cwd);
    rmSync(join(cwd, '.agents'), { recursive: true, force: true });

    const base = git(['rev-parse', 'HEAD'], cwd).trim();
    writeFileAt(cwd, '.agents/probe.md', '# 探针\n');
    git(['add', '-f', '.agents/probe.md'], cwd);
    commitAll(cwd, 'add probe');
    const pr = scan({ cwd, mode: 'pr', base });
    assert.ok(
      pr.hits.some((hit) => hit.path === '.agents/probe.md'),
      `PR diff 里的工作台路径应命中，实得 ${JSON.stringify(pr.hits)}`,
    );
    assert.throws(() => scan({ cwd, mode: 'pr', base: '0'.repeat(40) }), /PR_BASE/u, '取不到基线提交时必须报错');

    const cleanBase = git(['rev-parse', 'HEAD'], clean).trim();
    writeFileAt(clean, 'README.md', '# 读我\n\n新一行。\n');
    commitAll(clean, 'edit readme');
    const cleanPr = scan({ cwd: clean, mode: 'pr', base: cleanBase });
    assert.equal(cleanPr.changed, 1, '无越界改动的 PR diff 应读到一条改动');
    assert.deepEqual(cleanPr.hits, [], '无越界改动的 PR diff 不应命中');

    writeFileAt(clean, '.agents/skills/dsh-reach-development/SKILL.md', '# 项目技能\n');
    commitAll(clean, 'add public skill');
    assert.deepEqual(scan({ cwd: clean, mode: 'index' }).hits, [], 'the public project skill path stays allowed in the full index');

    writeFileAt(cwd, '.agents/workbench/probe.md', '# 私有工作台\n');
    writeFileAt(cwd, '.agents/workbench/staged-after-head.md', '# 暂存私有文件\n');
    writeFileAt(cwd, 'scripts/review-eval/probe.json', '{}\n');
    writeFileAt(cwd, '.local/LESSONS.md', '# 私有经验\n');
    writeFileAt(cwd, '.agents/skills/private-third/SKILL.md', '# 私有技能\n');
    git(
      [
        'add',
        '-f',
        '.agents/workbench/probe.md',
        '.agents/workbench/staged-after-head.md',
        'scripts/review-eval/probe.json',
        '.local/LESSONS.md',
        '.agents/skills/private-third/SKILL.md',
      ],
      cwd,
    );
    const rootIndex = scan({ cwd, mode: 'index' });
    assert.equal(rootIndex.changed, 7, 'the cached index scan must inspect committed and locally staged paths');
    assert.deepEqual(
      rootIndex.hits.map((hit) => hit.path).sort(),
      [
        '.agents/probe.md',
        '.agents/skills/private-third/SKILL.md',
        '.agents/workbench/probe.md',
        '.agents/workbench/staged-after-head.md',
        '.local/LESSONS.md',
        'scripts/review-eval/probe.json',
      ],
      'the full index must reject private paths committed before HEAD, staged after HEAD, forced .local and a third private skill',
    );
    return 'staged, PR diff and full-index scans all work: committed and newly staged private paths are rejected, forced .local and third private skill paths are rejected, public skill paths stay allowed, missing bases fail, and the child probe stays in ENV-ERROR';
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(clean, { recursive: true, force: true });
  }
}

function c563NameStatusIsParsed() {
  assert.deepEqual(parseNameStatus(''), [], '空 diff 应解析成零条');
  const entries = parseNameStatus('R100\0scripts/old.mjs\0scripts/review-eval/new.json\0A\0docs\\notes\\probe.md\0');
  assert.equal(entries.length, 2, '一条重命名加一条新增应解析成两条');
  assert.deepEqual(entries[0], { status: 'R100', from: 'scripts/old.mjs', to: 'scripts/review-eval/new.json' }, '重命名要保留两侧路径');
  assert.deepEqual(entries[1], { status: 'A', from: 'docs\\notes\\probe.md', to: 'docs\\notes\\probe.md' }, '普通条目两侧同一条路径');
  const intoEval = pathHits(entries);
  assert.deepEqual(
    intoEval.map((hit) => hit.path),
    ['scripts/review-eval/new.json'],
    '只有重命名的新侧该命中',
  );
  const outOfEval = pathHits(parseNameStatus('R100\0scripts/review-eval/old.json\0scripts/moved.json\0'));
  assert.deepEqual(
    outOfEval.map((hit) => hit.path),
    ['scripts/review-eval/old.json'],
    '重命名的旧侧也要查',
  );
  const deleted = pathHits(parseNameStatus('D\0scripts/review-eval/cases.json\0'));
  assert.deepEqual(deleted, [{ path: 'scripts/review-eval/cases.json', status: 'D' }], '删除的评估集文件要命中');
  const spaced = pathHits(parseNameStatus('M\0scripts/review-eval/probe file.json\0'));
  assert.equal(spaced.length, 1, '带空格的路径照常命中');
  assert.throws(() => parseNameStatus('?'), /状态读不懂/u, '坏状态要报错');
  assert.throws(() => parseNameStatus('R100\0only-one-side\0'), /缺路径/u, '重命名缺一侧要报错');
  return 'NUL 分隔的普通条目、重命名两侧、删除与带空格路径都读得对，坏状态与缺路径即报错';
}

function c564PathsAreNormalized() {
  for (const path of [
    'scripts/review-eval/x',
    'scripts\\review-eval\\x',
    './scripts/review-eval/x',
    'scripts//review-eval//x',
    '././scripts/review-eval/x',
    'scripts/review-eval',
    'scripts/review-eval/',
  ]) {
    assert.equal(isForbiddenPath(path), true, `${path} 应命中评估集目录`);
  }
  for (const path of [
    'scripts/review-evaler/x',
    'scripts/review-evale/x',
    'scripts/review-eval.mjs',
    'scripts/review_evals/x',
    'docs/notes/probe.md',
    'src/review-eval/x',
  ]) {
    assert.equal(isForbiddenPath(path), false, `${path} 不应命中`);
  }
  assert.equal(isForbiddenPath('.agents/skills/dsh-reach-development/SKILL.md'), false, 'public project skills are allowed');
  assert.equal(isForbiddenPath('.agents/skills/dsh-reach-acceptance/SKILL.md'), false, 'the second public project skill is allowed');
  assert.equal(isForbiddenPath('.agents/skills/private-third/SKILL.md'), true, 'a third private skill must be rejected');
  assert.equal(
    isForbiddenPath('.agents/skills/dsh-reach-development/extra.md'),
    true,
    'a non-skill file inside a public skill directory must be rejected',
  );
  assert.equal(isForbiddenPath('.local/LESSONS.md'), true, 'the local lessons file must be rejected');
  assert.equal(isForbiddenPath('.local'), true, 'the local directory itself must be rejected');
  for (const path of ['.agents', '.agents/x', './.agents/x', '.agents\\workbench\\probe.md', '.agents//workbench/probe.md']) {
    assert.equal(isForbiddenPath(path), true, `${path} 应命中工作台目录`);
  }
  for (const path of ['.agentsx/y', 'docs/agents/x', 'workbench/.agents/x', '.locals/LESSONS.md', 'workbench/.local/LESSONS.md']) {
    assert.equal(isForbiddenPath(path), false, `${path} 不应命中`);
  }
  assert.equal(normalizePath('.//scripts\\review-eval//x'), 'scripts/review-eval/x', '反斜杠、./ 与 // 都要归一');
  assert.deepEqual(EXEMPT, [], '豁免清单默认是空数组');
  assert.ok(Object.isFrozen(EXEMPT), '豁免清单冻结，调用方不能放宽');
  return '反斜杠、./、// 先归一，评估集、工作台、.local 与非公开技能整目录命中，两个公开技能放行，近似前缀不误报，豁免清单冻结且为空';
}

function c562RealScan() {
  const base = (process.env[PR_BASE] ?? '').trim();
  const mode = base === '' ? 'index' : 'pr';
  const result = scan({ cwd: ROOT, mode, base });
  if (result.changed === 0) return 'nothing to check';
  if (result.hits.length > 0) throw new Error(`命中 ${result.hits.length} 处边界：${result.hits.map(describeHit).join('；')}`);
  return `${result.changed} 条缓存索引路径，没有越界路径`;
}

const CHECKS = [
  ['C563', c563NameStatusIsParsed],
  ['C564', c564PathsAreNormalized],
  ['C566', c566GitBackedScanCoversBothModes],
  ['C562', c562RealScan],
];

let passed = 0;
let failed = 0;
if (isProbeChild()) {
  try {
    const detail = c562RealScan();
    passed += 1;
    console.log(`C562 ok: ${detail}`);
  } catch (error) {
    failed += 1;
    const kind = error instanceof EnvironmentError ? 'ENV-ERROR' : 'FAIL';
    console.log(`C562 ${kind}: ${String(error.message).split('\n')[0]}`);
  }
} else
  for (const [id, body] of CHECKS) {
    try {
      const detail = body();
      passed += 1;
      console.log(`${id} ok: ${detail}`);
    } catch (error) {
      failed += 1;
      const kind = error instanceof EnvironmentError ? 'ENV-ERROR' : 'FAIL';
      console.log(`${id} ${kind}: ${String(error.message).split('\n')[0]}`);
    }
  }
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
