#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EVIDENCE_ENTRY = join(ROOT, 'scripts', 'helpers', 'pr-evidence.ts');
const TSX = import.meta.resolve('tsx');
const HOST = 'https://raw.githubusercontent.com/qikairo7/dsh-reach/';
const BEFORE = 'assets/acceptance/17-0.png';
const AFTER = 'assets/acceptance/17-1.png';
const ISSUE = '## 验收标准\n\n- [ ] A1 请求成功\n- [ ] A2 关闭后不外发\n\n## 风险与回退\n\n回退该提交';
const PULL = [
  'Closes #17',
  '验证提交 `HEAD`',
  '## 变更',
  '按服务和能力开关决定请求。',
  '## 验收证据',
  '- [x] A1 启用时观察到一次请求。',
  '- [x] A2 关闭后观察到零次请求。',
  '## 验证',
  '- `pnpm check` 退出 0',
  '- `pnpm e2e` 退出 0',
  '## 未测范围',
  '没有调用真实账户。',
  '## 风险与回退',
  '回退该提交，恢复原设置。',
].join('\n\n');

type Risk = 'low' | 'medium' | 'high';

interface Repo {
  readonly root: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Request {
  readonly base: string;
  readonly head: string;
  readonly body: string;
  readonly title?: string;
  readonly issue?: unknown;
  readonly repository?: string;
  readonly baseRef?: string;
}

function pullRequest(head: string): string {
  return PULL.replace('`HEAD`', '`' + head + '`');
}

function shot(label: string, ref: string, path: string, host = HOST): string {
  return '![' + label + '](' + host + ref + '/' + path + ')';
}

function shots(head: string, before = BEFORE, after = AFTER): string {
  return shot('变更前', head, before) + '\n' + shot('变更后', head, after);
}

function cleanGitEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_')) env[name] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
  env.GIT_TEMPLATE_DIR = join(root, 'empty');
  return env;
}

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'core.hooksPath=' + env.GIT_TEMPLATE_DIR, ...args],
    {
      cwd,
      env,
      encoding: 'utf8',
    },
  ).trim();
}

function makeRepo(): Repo {
  const root = mkdtempSync(join(tmpdir(), 'pr-evidence-cli-'));
  const cwd = join(root, 'repo');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(root, 'empty'), { recursive: true });
  const env = cleanGitEnv(root);
  git(cwd, env, 'init', '-q', '--object-format=sha1', '-b', 'main');
  return { root, cwd, env };
}

function commit(repo: Repo, message: string): string {
  git(repo.cwd, repo.env, 'add', '-A');
  git(repo.cwd, repo.env, 'commit', '-qm', message);
  return git(repo.cwd, repo.env, 'rev-parse', 'HEAD');
}

function write(repo: Repo, path: string, data: string | Buffer): void {
  const target = join(repo.cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
}

function desktopPng(width: number, height: number, shade: number, deflateLevel = 9): Buffer {
  const image = new PNG({ width, height });
  image.data.fill(shade);
  return PNG.sync.write(image, { deflateLevel });
}

function docsRepo(): { readonly repo: Repo; readonly base: string; readonly head: string } {
  const repo = makeRepo();
  write(repo, 'README.md', 'base\n');
  const base = commit(repo, 'base');
  write(repo, 'docs/GUIDE.md', 'updated guide\n');
  const head = commit(repo, 'docs: update guide');
  return { repo, base, head };
}

function runEvidenceCli(repo: Repo, request: Request): Run {
  const eventPath = join(repo.root, 'event.json');
  const issuePath = join(repo.root, 'issue.json');
  writeFileSync(
    eventPath,
    JSON.stringify({
      repository: { full_name: request.repository ?? 'qikairo7/dsh-reach' },
      pull_request: {
        number: 17,
        title: request.title ?? 'docs(指南): 更新操作指南',
        body: request.body,
        base: { ref: request.baseRef ?? 'main', sha: request.base },
        head: { sha: request.head },
      },
    }),
  );
  writeFileSync(issuePath, JSON.stringify(request.issue ?? { number: 17, state: 'open', body: ISSUE }));
  const result = spawnSync(process.execPath, ['--import', TSX, EVIDENCE_ENTRY, issuePath], {
    cwd: repo.cwd,
    env: { ...repo.env, GITHUB_EVENT_PATH: eventPath },
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function accepts(run: Run, risk: Risk): Risk {
  assert.equal(run.status, 0, `evidence must pass: ${run.stderr}`);
  assert.equal(run.stdout.trim(), '工单 #17 的验收证据已核对，变更风险 ' + risk);
  return risk;
}

function rejects(run: Run, pattern: RegExp, label: string): string {
  assert.equal(run.status, 1, `${label} must exit 1: ${run.stderr}`);
  assert.match(run.stderr, pattern, `${label} must explain the rejection: ${run.stderr}`);
  return label;
}

function changedPathsIncludeRenameDeleteButNotBaseOnly(): string {
  const repo = makeRepo();
  try {
    write(repo, 'README.md', 'base\n');
    write(repo, 'docs/GUIDE.md', 'base guide\n');
    write(repo, 'assets/acceptance/17-shot.png', desktopPng(1920, 1200, 1));
    write(repo, 'assets/acceptance/17-gone.png', desktopPng(1920, 1200, 2));
    const fork = commit(repo, 'fork');
    write(repo, 'src/credentials.ts', 'export {};\n');
    const base = commit(repo, 'main only');
    const observe = (): Run => {
      const head = git(repo.cwd, repo.env, 'rev-parse', 'HEAD');
      return runEvidenceCli(repo, { base, head, body: pullRequest(head) });
    };
    git(repo.cwd, repo.env, 'checkout', '-q', '--detach', fork);
    git(repo.cwd, repo.env, 'mv', 'assets/acceptance/17-shot.png', 'docs/moved.md');
    write(repo, 'docs/GUIDE.md', 'renamed\n');
    commit(repo, 'rename only');
    const renamed = accepts(observe(), 'medium');
    git(repo.cwd, repo.env, 'checkout', '-q', '--detach', fork);
    git(repo.cwd, repo.env, 'rm', '-q', 'assets/acceptance/17-gone.png');
    write(repo, 'docs/GUIDE.md', 'deleted\n');
    commit(repo, 'delete only');
    const deleted = accepts(observe(), 'medium');
    git(repo.cwd, repo.env, 'checkout', '-q', '--detach', fork);
    write(repo, 'docs/GUIDE.md', 'docs only\n');
    commit(repo, 'docs only');
    const baseOnly = accepts(observe(), 'low');
    return `rename=${renamed} delete=${deleted} baseOnly=${baseOnly}`;
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function closesDirectiveIsUniqueAndIssueIsOpen(): string {
  const { repo, base, head } = docsRepo();
  try {
    const body = pullRequest(head);
    const check = (text: string, options: { title?: string; issue?: unknown } = {}): Run =>
      runEvidenceCli(repo, { base, head, body: text, ...options });
    let rejected = 0;
    const refuse = (run: Run, pattern: RegExp, label: string): void => {
      rejects(run, pattern, label);
      rejected += 1;
    };
    accepts(check(body), 'low');
    const single = /须单独写一行 Closes #工单号/u;
    refuse(check(body.replace('Closes #17', '')), single, 'missing directive');
    refuse(check(body.replace('Closes #17', 'Closes other/repo#17')), single, 'foreign repository shorthand');
    refuse(check(body.replace('Closes #17', 'Closes #0')), single, 'issue zero');
    const unique = /每份 PR 只能关闭一张本仓工单/u;
    for (const extra of ['Fixes #18', 'Resolves: https://github.com/qikairo7/dsh-reach/issues/22', 'Closes #17', 'Closes other/repo#19']) {
      refuse(check(body + '\n' + extra), unique, extra);
    }
    refuse(check(body + '\n<!-- Fixes #18 -->'), /请使用可见 Markdown/u, 'hidden directive');
    refuse(check(body, { title: 'feat(设置): 保存偏好\n\nFixes #18' }), unique, 'title directive');
    accepts(check(body, { title: 'feat(设置): 保存偏好\n\nRef #18' }), 'low');
    write(repo, 'docs/GUIDE.md', 'second guide\n');
    const fixes = commit(repo, 'feat(设置): 保存偏好\n\nFixes #18');
    refuse(runEvidenceCli(repo, { base, head: fixes, body: pullRequest(fixes) }), unique, 'commit directive');
    git(repo.cwd, repo.env, 'checkout', '-q', '--detach', base);
    write(repo, 'docs/GUIDE.md', 'third guide\n');
    const reference = commit(repo, 'feat(设置): 保存偏好\n\nRef #18');
    accepts(runEvidenceCli(repo, { base, head: reference, body: pullRequest(reference) }), 'low');
    const issue = /工单必须存在、未关闭且不是 PR/u;
    const wrongIssues: readonly Record<string, unknown>[] = [
      { number: 18, state: 'open', body: ISSUE },
      { number: 17, state: 'closed', body: ISSUE },
      { number: 17, state: 'open', body: ISSUE, pull_request: {} },
      { number: 17, state: 'open', body: null },
    ];
    for (const wrong of wrongIssues)
      refuse(check(body, { issue: wrong }), issue, 'issue ' + String(wrong.number) + '/' + String(wrong.state));
    refuse(check(body.replace('Closes #17', 'Closes #18')), issue, 'issue number differs from directive');
    return `rejected=${String(rejected)}`;
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function criteriaNumbersMatchIssue(): string {
  const { repo, base, head } = docsRepo();
  try {
    const body = pullRequest(head);
    const check = (text: string, issueBody: unknown = ISSUE): Run =>
      runEvidenceCli(repo, { base, head, body: text, issue: { number: 17, state: 'open', body: issueBody } });
    accepts(check(body), 'low');
    const duplicated = /缺少验收标准或标准编号重复/u;
    const mismatched = /工单与 PR 标准编号不符/u;
    const missingSection = /缺少或重复章节 验收标准/u;
    const format = /按 - \[x\] A1 实际观察 逐行列出验收证据/u;
    rejects(check(body, ISSUE.replace('A2', 'A1')), duplicated, 'issue repeats A1');
    rejects(check(body, ISSUE.replace('A2', 'A3')), mismatched, 'issue skips A2');
    rejects(check(body, ISSUE.replace('- [ ] A2', '- A2')), format, 'issue without checkbox');
    rejects(check(body, ''), missingSection, 'issue without criteria');
    rejects(check(body, ISSUE + '\n## 验收标准\n\n- [ ] A1 不同'), missingSection, 'issue repeats the section');
    rejects(check(body.replace('A2', 'A1')), duplicated, 'PR repeats A1');
    rejects(check(body.replace('A2', 'A3')), mismatched, 'PR skips A2');
    rejects(check(body.replace('- [x] A2 关闭后观察到零次请求。', '')), mismatched, 'PR lacks A2');
    rejects(check(body.replace('[x] A1', '[ ] A1')), format, 'PR unchecked box');
    rejects(check(body.replace('A2 关闭后观察到零次请求。', 'A2 ')), format, 'PR empty observation');
    rejects(
      check(body.replace('启用时观察到一次请求。', '页面正常显示。')),
      /验收项需提供可核对的命令、位置或数量和实际观察 A1/u,
      'PR observation without reference',
    );
    return 'issue and PR criteria numbered identically';
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function visibleMarkdownOnly(): string {
  const { repo, base, head } = docsRepo();
  try {
    const check = (value: string): Run =>
      runEvidenceCli(repo, { base, head, body: pullRequest(head).replace('启用时观察到一次请求。', value) });
    for (const value of [
      '`Array<string>` 有 2 项。',
      '上游 <https://example.org> 返回 200。',
      '详情见 [3 个报错](logs/app.log "运行日志")，已全部消失。',
      '页面已显示 [校验结果](https://example.org "报告")。',
      '`<!--` 被当成 1 个文本片段。',
    ]) {
      accepts(check(value), 'low');
    }
    const hidden: readonly [string, RegExp][] = [
      ['<span hidden>观察到 2 项。</span>', /请使用可见 Markdown/u],
      ['结果 <!-- 抓取了 2 次 -->', /请使用可见 Markdown/u],
      ['结果 <!-- 抓取了 2 次', /请使用可见 Markdown/u],
      ['上游 [页面](https://example.org "<!-- 2 次 -->") 返回 200。', /链接不得隐藏注释/u],
      ['详情见 [运行日志](logs/app.log "3 个报错")，已全部消失。', /验收项需提供可核对的命令、位置或数量和实际观察 A1/u],
      ['正文 [文档](https://example.org "3 项请求成功")。', /验收项需提供可核对的命令、位置或数量和实际观察 A1/u],
    ];
    for (const [value, pattern] of hidden) rejects(check(value), pattern, value);
    return `allowed=5 rejected=${String(hidden.length)}`;
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function evidenceBoundToHeadAndRequiredSections(): string {
  const { repo, base, head } = docsRepo();
  try {
    const body = pullRequest(head);
    const check = (text: string): Run => runEvidenceCli(repo, { base, head, body: text });
    accepts(check(body), 'low');
    const wrongHead = /验证记录与当前提交不符/u;
    const weak = [
      '运行正常。',
      '符合预期。',
      '验证已通过',
      '全部已完成',
      '验收完成',
      '已完成',
      '已通过',
      '待验证',
      'N/A',
      '待填写',
      '替换为对应该编号的实际观察',
      '...',
      '✅✅✅',
      '   ',
      '**通过**',
    ];
    const cases: readonly [string, RegExp][] = [
      [body.replace(head, 'b'.repeat(40)), wrongHead],
      [body.replace(head, base), wrongHead],
      [body.replace('`' + head + '`', head), wrongHead],
      [body + '\n验证提交 `' + head + '`', wrongHead],
      ['<div hidden>\n\n' + body + '\n\n</div>', /请使用可见 Markdown/u],
      ['<template>\n\n' + body + '\n\n</template>', /请使用可见 Markdown/u],
      ['<details>\n\n' + body + '\n\n</details>', /请使用可见 Markdown/u],
      [body.replace('回退该提交，恢复原设置。', '待确认'), /未填写 风险与回退/u],
      [body.replace('没有调用真实账户。', 'TBD'), /未填写 未测范围/u],
      [body.replace('没有调用真实账户。', ''), /未填写 未测范围/u],
      [body.replace('退出 0', '退出 1'), /缺少通过记录 pnpm check/u],
      [body.replace('退出 0', '退出 01'), /缺少通过记录 pnpm check/u],
      [body.replace('pnpm e2e', 'pnpm e2e:live'), /缺少通过记录 pnpm e2e/u],
      [body.replace('- `pnpm e2e` 退出 0', ''), /缺少通过记录 pnpm e2e/u],
      [body.replace('## 风险与回退', '## 省略'), /缺少或重复章节 风险与回退/u],
      [body.replace('## 变更', '## 省略'), /缺少或重复章节 变更/u],
      [body.replace('按服务和能力开关决定请求。', '...'), /未填写 变更/u],
      [body + '\n## 验证\n\n- `pnpm check` 退出 0', /缺少或重复章节 验证/u],
      [body.replace('## 验收证据', '<!--\n## 验收证据').replace('## 验证', '-->\n## 验证'), /请使用可见 Markdown/u],
      [body.replace('## 验收证据', '```\n## 验收证据').replace('## 验证', '```\n## 验证'), /缺少或重复章节 验收证据/u],
      ...weak.map((value): [string, RegExp] => [
        body.replace('启用时观察到一次请求。', value),
        /缺少具体验收内容 A1|验收项需提供可核对的命令、位置或数量和实际观察 A1/u,
      ]),
    ];
    for (const [text, pattern] of cases) rejects(check(text), pattern, text.slice(0, 28));
    return `rejected=${String(cases.length)}`;
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function screenshotsComeFromDistinctDesktopPngs(): string {
  const repo = makeRepo();
  try {
    write(repo, 'README.md', 'base\n');
    write(repo, 'assets/acceptance/17-base.png', desktopPng(1920, 1200, 3));
    write(repo, 'assets/acceptance/17-deleted.png', desktopPng(1920, 1200, 4));
    const base = commit(repo, 'base');
    const first = desktopPng(1024, 600, 10);
    const second = desktopPng(1024, 600, 200);
    const same = desktopPng(1024, 600, 10, 0);
    assert.equal(same.equals(first), false, 'fixture must re-encode identical pixels into different bytes');
    const broken = Buffer.from(second);
    broken[broken.length - 16] ^= 1;
    const files: readonly [string, Buffer][] = [
      ['17-0.png', first],
      ['17-1.png', second],
      ['17-same.png', same],
      ['17-alt.png', desktopPng(1280, 800, 10)],
      ['17-small.png', desktopPng(64, 64, 10)],
      ['17-forged.png', Buffer.concat([first.subarray(0, 32), Buffer.alloc(8)])],
      ['17-trailing.png', Buffer.concat([second, Buffer.alloc(1)])],
      ['17-broken.png', broken],
      ['17-empty.png', Buffer.alloc(0)],
      ['17-notpng.png', Buffer.from('not a PNG')],
    ];
    git(repo.cwd, repo.env, 'rm', '-q', 'assets/acceptance/17-deleted.png');
    for (const [name, bytes] of files) write(repo, 'assets/acceptance/' + name, bytes);
    write(repo, 'src/client/style.ts', 'export {};\n');
    const head = commit(repo, 'screenshots');
    git(repo.cwd, repo.env, 'checkout', '-q', '--detach', base);
    const check = (text: string): Run => runEvidenceCli(repo, { base, head, body: pullRequest(head) + '\n\n' + text });
    accepts(check(shots(head)), 'medium');
    const samePixels = /变更前后截图内容相同/u;
    const binding = /截图须绑定本仓当前提交/u;
    const shape = /截图路径不受支持/u;
    const cases: readonly [string, RegExp][] = [
      ['', /需要一张桌面截图 变更前/u],
      [shot('变更前', head, BEFORE) + '\n' + shot('变更前', head, AFTER), /需要一张桌面截图 变更前/u],
      [shot('变更前', head, AFTER) + '\n' + shot('变更后', head, AFTER), samePixels],
      [shots(head, BEFORE, 'assets/acceptance/17-same.png'), samePixels],
      [shots(head, BEFORE, 'assets/acceptance/17-alt.png'), /对照图须使用相同桌面视口/u],
      [shot('变更前', head, BEFORE, 'https://example.com/qikairo7/dsh-reach/') + '\n' + shot('变更后', head, AFTER), binding],
      [shots('main'), binding],
      [shots(base), binding],
      [shots(head, 'assets/acceptance/../17-1.png'), shape],
      [shots(head, BEFORE, 'assets/other/17-1.png'), shape],
      [shots(head, BEFORE, 'assets/acceptance/17-base.png'), /请在本次改动中提供截图/u],
      [
        shots(head, BEFORE, 'assets/acceptance/17-deleted.png'),
        /截图须为可从仓库读取的 Git 文件，当前提交无法读取 assets\/acceptance\/17-deleted\.png/u,
      ],
      [shots(head, BEFORE, 'assets/acceptance/17-empty.png'), /截图文件为空，请重新保存 PNG 截图 assets\/acceptance\/17-empty\.png/u],
      [shots(head, BEFORE, 'assets/acceptance/17-notpng.png'), /需要 PNG 截图/u],
      [shots(head, BEFORE, 'assets/acceptance/17-small.png'), /需要桌面视口/u],
      [shots(head, BEFORE, 'assets/acceptance/17-forged.png'), /图片结尾无效/u],
      [shots(head, BEFORE, 'assets/acceptance/17-trailing.png'), /图片结尾无效/u],
    ];
    for (const [text, pattern] of cases) rejects(check(text), pattern, text === '' ? 'no screenshots' : text.split('\n')[1]);
    const corrupted = check(shots(head, BEFORE, 'assets/acceptance/17-broken.png'));
    assert.equal(corrupted.status, 1, `corrupted PNG must exit 1: ${corrupted.stdout}`);
    assert.equal(corrupted.stderr.includes('fatal:'), false, 'git failures must not leak raw stderr');
    return `rejected=${String(cases.length + 1)}`;
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function mergeRiskLevels(): string {
  const repo = makeRepo();
  try {
    write(repo, 'README.md', 'base\n');
    write(repo, 'docs/GUIDE.md', 'base guide\n');
    const base = commit(repo, 'base');
    const observed: string[] = [];
    const observe = (label: string, risk: Risk): void => {
      const head = git(repo.cwd, repo.env, 'rev-parse', 'HEAD');
      accepts(runEvidenceCli(repo, { base, head, body: pullRequest(head) }), risk);
      observed.push(label + '=' + risk);
    };
    const fromBase = (paths: readonly (readonly [string, string | Buffer])[]): void => {
      git(repo.cwd, repo.env, 'checkout', '-q', '--detach', base);
      for (const [path, data] of paths) write(repo, path, data);
      commit(repo, 'risk probe');
    };
    observe('empty', 'high');
    fromBase([
      ['README.md', 'updated\n'],
      ['README.en.md', 'updated\n'],
      ['references/providers/x.md', 'updated\n'],
      ['docs/GUIDE.md', 'updated\n'],
    ]);
    observe('docs', 'low');
    fromBase([
      ['assets/acceptance/17-new.png', desktopPng(1024, 600, 7)],
      ['README.md', 'updated\n'],
    ]);
    observe('visual', 'medium');
    for (const path of [
      '.github/workflows/check.yml',
      '.githooks/pre-push',
      'db/migrations/001.sql',
      'db/schema.sql',
      'config/secrets.json',
      'src/credentials.ts',
      'arbitrary.sh',
      'package.json',
    ]) {
      fromBase([
        ['README.md', 'updated\n'],
        [path, 'probe\n'],
      ]);
      observe(path, 'high');
    }
    return observed.join(' ');
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

function cliEntryChecksRepositoryAndRange(): string {
  const { repo, base, head } = docsRepo();
  try {
    const body = pullRequest(head);
    rejects(runEvidenceCli(repo, { base, head, body, repository: 'another/repo' }), /仅支持本仓 PR 事件/u, 'foreign repository');
    rejects(runEvidenceCli(repo, { base, head, body, baseRef: 'release' }), /需要 main 和有效的提交范围/u, 'non-main base');
    const unknown: readonly [string, Request][] = [
      ['unknown head', { base, head: 'e'.repeat(40), body }],
      ['unknown base', { base: 'f'.repeat(40), head, body }],
    ];
    for (const [label, request] of unknown) {
      const run = runEvidenceCli(repo, request);
      assert.equal(run.status, 1, `${label} must exit 1: ${run.stdout}`);
    }
    return 'repository, base branch and commit range checked at entry';
  } finally {
    rmSync(repo.root, { recursive: true, force: true });
  }
}

const registry = createInvariantRegistry();

registry.invariant('pr-evidence-changed-paths-rename-delete-base-only', changedPathsIncludeRenameDeleteButNotBaseOnly);
registry.invariant('pr-evidence-closes-directive-unique', closesDirectiveIsUniqueAndIssueIsOpen);
registry.invariant('pr-evidence-criteria-numbering', criteriaNumbersMatchIssue);
registry.invariant('pr-evidence-visible-only', visibleMarkdownOnly);
registry.invariant('pr-evidence-bound-to-head-and-sections', evidenceBoundToHeadAndRequiredSections);
registry.invariant('pr-evidence-screenshots-same-revision', screenshotsComeFromDistinctDesktopPngs);
registry.invariant('pr-evidence-merge-risk', mergeRiskLevels);
registry.invariant('pr-evidence-cli-entry', cliEntryChecksRepositoryAndRange);

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
