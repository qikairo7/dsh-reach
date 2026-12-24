#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPublicAgentFile, PUBLIC_AGENT_SKILLS } from './gates-lib.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PR_BASE = 'PR_BASE';
const REVIEW_EVAL = 'scripts/review-eval';
const AGENTS = '.agents';
const LEGACY_PUBLIC_SKILL = /^\.agents\/skills\/dsh-reach-[^/]+\/(?:SKILL\.md|references\/[a-z0-9-]+\.md)$/u;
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

type BoundaryMode = 'index' | 'staged' | 'pr';

interface BoundaryEntry {
  status: string;
  from: string;
  to: string;
}

interface BoundaryHit {
  path: string;
  status: string;
  reason?: string;
}

interface BoundaryScan {
  changed: number;
  hits: BoundaryHit[];
}

interface BoundaryOptions {
  cwd?: string;
  mode: BoundaryMode;
  base?: string;
}

function probeEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of PROBE_ENV_STRIP) delete env[name];
  return { ...env, ...extra };
}

function gitEnvFor(cwd: string): NodeJS.ProcessEnv | undefined {
  return resolve(cwd) === resolve(ROOT) ? undefined : probeEnv();
}

function isProbeChild(): boolean {
  return process.env[ENV_PROBE] === 'c562-only' && (process.env[PR_BASE] ?? '').trim() === '0'.repeat(40);
}

export const EXEMPT: readonly string[] = Object.freeze([]);

export class EnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvironmentError';
  }
}

function gitRun(args: string[], cwd: string): { ok: true; stdout: string; stderr: '' } | { ok: false; stdout: ''; stderr: string } {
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
    const stderr = error !== null && typeof error === 'object' && 'stderr' in error ? String(error.stderr ?? '') : '';
    return { ok: false, stdout: '', stderr };
  }
}

function git(args: string[], cwd: string): string {
  const result = gitRun(args, cwd);
  if (result.ok) return result.stdout;
  const stderr = result.stderr.trim().split(/\r?\n/u)[0];
  throw new EnvironmentError(`git ${args.join(' ')} 失败${stderr === '' ? '' : `：${stderr}`}`);
}

export function normalizePath(raw: string): string {
  const collapsed = String(raw)
    .replaceAll('\\', '/')
    .replace(/\/{2,}/gu, '/');
  let path = collapsed;
  while (path.startsWith('./')) path = path.slice(2);
  return path;
}

export function isExempt(raw: string): boolean {
  const path = normalizePath(raw);
  return EXEMPT.some((entry) => normalizePath(entry) === path);
}

export function isForbiddenPath(raw: string): boolean {
  const path = normalizePath(raw);
  if (path === '') return false;
  if (isExempt(path)) return false;
  if (isPublicAgentFile(path)) return false;
  const privateAgentPath = path === AGENTS || path.startsWith(`${AGENTS}/`);
  const privateLocalPath = path === '.local' || path.startsWith('.local/');
  return privateAgentPath || privateLocalPath || path === REVIEW_EVAL || path.startsWith(`${REVIEW_EVAL}/`);
}

export function parseNameStatus(text: string): BoundaryEntry[] {
  const tokens = String(text).split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') tokens.pop();
  const entries: BoundaryEntry[] = [];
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

export function pathHits(entries: readonly BoundaryEntry[], symlinks: ReadonlySet<string> = new Set()): BoundaryHit[] {
  const hits: BoundaryHit[] = [];
  for (const entry of entries) {
    const seen = new Set<string>();
    const removed = entry.status === 'D' || entry.status.startsWith('R');
    const sides: Array<[string, boolean]> =
      entry.status === 'D'
        ? [[entry.from, true]]
        : [
            [entry.from, removed],
            [entry.to, false],
          ];
    for (const [path, isRemoved] of sides) {
      const normalized = normalizePath(path);
      const forbidden = isForbiddenPath(normalized);
      const symlink = symlinks.has(normalized);
      if (forbidden && isRemoved && LEGACY_PUBLIC_SKILL.test(normalized)) continue;
      if (!forbidden && !(symlink && isPublicAgentFile(normalized))) continue;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      hits.push(symlink ? { path: normalized, status: entry.status, reason: '符号链接' } : { path: normalized, status: entry.status });
    }
  }
  return hits;
}

function symlinkPaths(text: string): Set<string> {
  const links = new Set<string>();
  for (const record of String(text).split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const mode = tab < 0 ? '' : (record.slice(0, tab).split(' ')[0] ?? '');
    if (!/^[0-7]{6}$/u.test(mode)) throw new Error(`git 模式记录读不懂：${JSON.stringify(record)}`);
    if (mode === '120000') links.add(normalizePath(record.slice(tab + 1)));
  }
  return links;
}

export function collectBoundary({ cwd = ROOT, mode, base = '' }: BoundaryOptions): BoundaryScan {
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
  const symlinks = symlinkPaths(git(mode === 'pr' ? ['ls-tree', '-r', '-z', 'HEAD'] : ['ls-files', '--stage', '-z'], cwd));
  const hits = pathHits(entries, symlinks);
  return { changed: entries.length, hits };
}

function validateBase(cwd: string, base: string): void {
  const value = String(base).trim();
  if (value === '') throw new EnvironmentError(`${PR_BASE} 为空时不该走 PR diff 模式`);
  try {
    git(['rev-parse', '--verify', '--quiet', `${value}^{commit}`], cwd);
  } catch {
    throw new EnvironmentError(`${PR_BASE}=${value} 在本地取不到对应提交，先 fetch 基线再跑`);
  }
}

export function scan({ cwd = ROOT, mode, base = '' }: BoundaryOptions): BoundaryScan {
  if (mode === 'pr') validateBase(cwd, base);
  return collectBoundary({ cwd, mode, base: String(base).trim() });
}

function describeHit(hit: BoundaryHit): string {
  return `${hit.path}（${hit.status}${hit.reason === undefined ? '' : `，${hit.reason}`}）`;
}

function writeFileAt(cwd: string, path: string, text: string): void {
  const full = join(cwd, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

function commitAll(cwd: string, message: string): void {
  git(['-c', `core.excludesFile=${devNull}`, 'add', '-A'], cwd);
  commitStaged(cwd, message);
}

function commitStaged(cwd: string, message: string): void {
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

function stageSymlink(cwd: string, path: string, target: string): void {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd,
    env: gitEnvFor(cwd),
    input: target,
    encoding: 'utf8',
  }).trim();
  git(['update-index', '--add', '--cacheinfo', `120000,${blob},${path}`], cwd);
}

function temporaryRepository(files: Record<string, string>): string {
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
      const runtime = SELF.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : [];
      const probe = spawnSync(process.execPath, [...runtime, SELF], {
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

    const unlistedSkill = '.agents/skills/dsh-reach-unlisted/SKILL.md';
    writeFileAt(clean, unlistedSkill, '# 未列入清单的技能\n');
    git(['add', '-f', unlistedSkill], clean);
    assert.ok(
      scan({ cwd: clean, mode: 'staged' }).hits.some((hit) => hit.path === unlistedSkill),
      'a skill path outside PUBLIC_AGENT_SKILLS must be rejected',
    );
    git(['reset', '--hard', '--quiet'], clean);
    rmSync(join(clean, '.agents', 'skills', 'dsh-reach-unlisted'), { recursive: true, force: true });

    const listedSkill = PUBLIC_AGENT_SKILLS[0];
    if (listedSkill !== undefined) {
      writeFileAt(clean, listedSkill, '# 项目技能\n');
      git(['add', '-f', listedSkill], clean);
      assert.deepEqual(scan({ cwd: clean, mode: 'index' }).hits, [], 'an explicitly listed public skill stays allowed in the full index');
      git(['reset', '--hard', '--quiet'], clean);
      rmSync(join(clean, listedSkill), { force: true });
    }

    const skillDir = posix.dirname(listedSkill ?? '.agents/skills/dsh-reach-legacy/SKILL.md');
    const reference = `${skillDir}/references/guide-1.md`;
    writeFileAt(clean, reference, '# 历史参考\n');
    git(['add', '-f', reference], clean);
    if (listedSkill === undefined) {
      assert.ok(
        scan({ cwd: clean, mode: 'staged' }).hits.some((hit) => hit.path === reference),
        'references under unlisted skills must be rejected',
      );
    } else {
      assert.deepEqual(scan({ cwd: clean, mode: 'index' }).hits, [], 'an approved reference stays allowed in the full index');
    }
    git(['reset', '--hard', '--quiet'], clean);
    rmSync(join(clean, reference), { force: true });

    writeFileAt(clean, '.agents/skills/dsh-reach-legacy/SKILL.md', '# 历史技能\n');
    commitAll(clean, 'seed legacy skill');

    const badReference = `${skillDir}/references/Guide.md`;
    writeFileAt(clean, badReference, '# 未批准参考\n');
    git(['add', '-f', badReference], clean);
    const badReferenceScan = scan({ cwd: clean, mode: 'staged' });
    assert.ok(
      badReferenceScan.hits.some((hit) => hit.path === badReference),
      `an unapproved reference must be rejected, got ${JSON.stringify(badReferenceScan.hits)}`,
    );
    git(['reset', '--hard', '--quiet'], clean);
    rmSync(join(clean, badReference), { force: true });

    const beforeRemoval = git(['rev-parse', 'HEAD'], clean).trim();
    mkdirSync(join(clean, 'docs'), { recursive: true });
    git(['mv', '.agents/skills/dsh-reach-legacy/SKILL.md', 'docs/retired-skill.md'], clean);
    assert.deepEqual(scan({ cwd: clean, mode: 'staged' }).hits, [], 'renaming an old public skill out of .agents is allowed');
    git(['reset', '--hard', '--quiet'], clean);
    rmSync(join(clean, 'docs'), { recursive: true, force: true });

    const newSkill = '.agents/skills/dsh-reach-next/SKILL.md';
    mkdirSync(join(clean, '.agents/skills/dsh-reach-next'), { recursive: true });
    git(['mv', '.agents/skills/dsh-reach-legacy/SKILL.md', newSkill], clean);
    const renamed = scan({ cwd: clean, mode: 'staged' });
    assert.deepEqual(
      renamed.hits.map((hit) => hit.path),
      [newSkill],
      'renaming an old skill to an unapproved path must only hit the new path',
    );
    git(['reset', '--hard', '--quiet'], clean);
    rmSync(join(clean, '.agents/skills/dsh-reach-next'), { recursive: true, force: true });

    git(['rm', '--quiet', '.agents/skills/dsh-reach-legacy/SKILL.md'], clean);
    assert.deepEqual(scan({ cwd: clean, mode: 'staged' }).hits, [], 'removing an old public skill is allowed');
    commitStaged(clean, 'remove old skill');
    assert.deepEqual(scan({ cwd: clean, mode: 'pr', base: beforeRemoval }).hits, [], 'an old skill removal stays allowed in PR diff');

    const symlinkRepo = temporaryRepository({ 'README.md': '# 读我\n' });
    const symlinkBase = git(['rev-parse', 'HEAD'], symlinkRepo).trim();
    const symlinkReference = `${skillDir}/references/linked.md`;
    try {
      stageSymlink(symlinkRepo, symlinkReference, '../../../../README.md');
      const linkedStaged = scan({ cwd: symlinkRepo, mode: 'staged' });
      assert.deepEqual(
        linkedStaged.hits,
        [{ path: symlinkReference, status: 'A', reason: '符号链接' }],
        'a staged symlink at an approved reference path must be rejected',
      );
      const linkedIndex = scan({ cwd: symlinkRepo, mode: 'index' });
      assert.deepEqual(
        linkedIndex.hits.map((hit) => [hit.path, hit.reason]),
        [[symlinkReference, '符号链接']],
        'a cached symlink at an approved reference path must be rejected',
      );
      commitStaged(symlinkRepo, 'add linked reference');
      const linkedPr = scan({ cwd: symlinkRepo, mode: 'pr', base: symlinkBase });
      assert.deepEqual(
        linkedPr.hits.map((hit) => [hit.path, hit.reason]),
        [[symlinkReference, '符号链接']],
        'a PR diff symlink at an approved reference path must be rejected',
      );
    } finally {
      rmSync(symlinkRepo, { recursive: true, force: true });
    }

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
  const entries = parseNameStatus('R100\0scripts/old.ts\0scripts/review-eval/new.json\0A\0docs\\notes\\probe.md\0');
  assert.equal(entries.length, 2, '一条重命名加一条新增应解析成两条');
  assert.deepEqual(entries[0], { status: 'R100', from: 'scripts/old.ts', to: 'scripts/review-eval/new.json' }, '重命名要保留两侧路径');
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
  const skill = PUBLIC_AGENT_SKILLS[0] ?? '.agents/skills/dsh-reach-legacy/SKILL.md';
  const secondSkill = PUBLIC_AGENT_SKILLS[1] ?? '.agents/skills/dsh-reach-second/SKILL.md';
  const skillDir = posix.dirname(skill);
  assert.deepEqual(pathHits(parseNameStatus(`D\0${skill}\0`)), [], '旧公开 skill 允许删除');
  assert.deepEqual(pathHits(parseNameStatus(`R100\0${skill}\0docs/retired-skill.md\0`)), [], '旧公开 skill 允许重命名到受保护目录之外');
  if (PUBLIC_AGENT_SKILLS[0] !== undefined) {
    assert.deepEqual(
      pathHits(parseNameStatus(`A\0${skillDir}/references/guide-2.md\0`)),
      [],
      '已列名的公开 skill 下新增单层正常参考应放行',
    );
  } else {
    assert.deepEqual(
      pathHits(parseNameStatus(`A\0${skillDir}/references/guide-2.md\0`)),
      [{ path: `${skillDir}/references/guide-2.md`, status: 'A' }],
      '白名单为空时 .agents 下新增参考文件必须被拒绝',
    );
  }
  assert.deepEqual(
    pathHits(parseNameStatus(`R100\0${skill}\0.agents/skills/dsh-reach-next/SKILL.md\0`)).map((hit) => hit.path),
    ['.agents/skills/dsh-reach-next/SKILL.md'],
    '重命名为未批准 skill 时只拦截新路径',
  );
  assert.deepEqual(
    pathHits(parseNameStatus('D\0.agents/skills/dsh-reach-retired/SKILL.md\0')),
    [],
    '未列入当前清单的旧 dsh-reach skill 也允许移除',
  );
  assert.deepEqual(
    pathHits(parseNameStatus('R100\0.agents/skills/dsh-reach-retired/SKILL.md\0.agents/skills/dsh-reach-new/SKILL.md\0')).map(
      (hit) => hit.path,
    ),
    ['.agents/skills/dsh-reach-new/SKILL.md'],
    '旧 skill 重命名到未批准路径仍要拦截',
  );
  assert.deepEqual(
    pathHits(parseNameStatus('D\0.agents/skills/private-third/SKILL.md\0')).map((hit) => hit.path),
    ['.agents/skills/private-third/SKILL.md'],
    '非旧公开 skill 的私有路径删除仍要命中',
  );
  assert.equal(secondSkill.startsWith('.agents/skills/dsh-reach-'), true, '第二份公开 skill 保持在粗筛命名下');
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
    'scripts/review-eval.ts',
    'scripts/review_evals/x',
    'docs/notes/probe.md',
    'src/review-eval/x',
  ]) {
    assert.equal(isForbiddenPath(path), false, `${path} 不应命中`);
  }
  for (const skill of PUBLIC_AGENT_SKILLS) {
    const dir = posix.dirname(skill);
    assert.equal(isPublicAgentFile(skill), true, `${skill} is a public skill entry`);
    assert.equal(isForbiddenPath(skill), false, `${skill} stays allowed`);
    const names = ['guide', 'guide-2', '123'];
    for (const name of names) {
      const reference = `${dir}/references/${name}.md`;
      assert.equal(isPublicAgentFile(reference), true, `${reference} is a valid single-level reference`);
      assert.equal(isForbiddenPath(reference), false, `${reference} stays allowed`);
    }
    for (const bad of [
      `${dir}/references/Guide.md`,
      `${dir}/references/guide_2.md`,
      `${dir}/references/guide.v2.md`,
      `${dir}/references/nested/guide.md`,
      `${dir}/references/SKILL.md`,
      `${dir}/references/guide.txt`,
      `${dir}/references/../SKILL.md`,
      `${dir}/scripts/run.ts`,
      `${dir}/extra.md`,
    ]) {
      assert.equal(isPublicAgentFile(bad), false, `${bad} must not be a public agent file`);
      assert.equal(isForbiddenPath(bad), true, `${bad} must be rejected by the boundary`);
    }
  }
  if (PUBLIC_AGENT_SKILLS.length === 0) {
    assert.equal(isPublicAgentFile('.agents/skills/dsh-reach-verify/SKILL.md'), false, 'empty allowlist rejects all .agents skill files');
    assert.equal(isForbiddenPath('.agents/skills/dsh-reach-verify/SKILL.md'), true, 'empty allowlist forbids .agents paths');
  }
  assert.equal(isPublicAgentFile('.agents/skills/private-third/references/guide.md'), false, 'private references stay rejected');
  assert.equal(
    isForbiddenPath('.agents/skills/private-third/references/guide.md'),
    true,
    'a reference under an unapproved skill must be rejected',
  );
  assert.equal(isForbiddenPath('.agents/skills/private-third/SKILL.md'), true, 'a third private skill must be rejected');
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
  return '路径归一后仅放行公开技能及允许的参考文件，dsh-reach-verify 只允许三份参考文件，豁免清单冻结且为空';
}

function c562RealScan() {
  const base = (process.env[PR_BASE] ?? '').trim();
  const mode = base === '' ? 'index' : 'pr';
  const result = scan({ cwd: ROOT, mode, base });
  if (result.changed === 0) return 'nothing to check';
  if (result.hits.length > 0) throw new Error(`命中 ${result.hits.length} 处边界：${result.hits.map(describeHit).join('；')}`);
  return `${result.changed} 条缓存索引路径，没有越界路径`;
}

const CHECKS: Array<readonly [id: string, body: () => string]> = [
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
    console.log(`C562 ${kind}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`);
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
      console.log(`${id} ${kind}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`);
    }
  }
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
