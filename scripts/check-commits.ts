#!/usr/bin/env node

import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks, type CheckEntry } from './gates-lib.ts';
import { validateCommit } from './release-notes.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu;
const ZERO_SHA = /^0+$/u;
type GitOptions = Pick<ExecFileSyncOptionsWithStringEncoding, 'cwd' | 'env' | 'input'>;

function git(args: string[], options: GitOptions = {}): string {
  const merged: ExecFileSyncOptionsWithStringEncoding = { cwd: ROOT, encoding: 'utf8', windowsHide: true, ...options };
  return execFileSync('git', args, merged);
}

function normalizeCommitMessage(raw: string, cwd = ROOT): string {
  return git(['stripspace', '--strip-comments'], { cwd, input: raw });
}

function validateCommitMessage(raw: string, cwd = ROOT) {
  return validateCommit(normalizeCommitMessage(raw, cwd));
}

function checkedSha(label: string, raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!SHA.test(value)) throw new Error(`${label} 缺失或格式无效`);
  if (ZERO_SHA.test(value)) throw new Error(`${label} 为全零，拒绝猜测历史范围`);
  return value;
}

function collect(problems: string[], label: string, check: () => void): void {
  try {
    check();
  } catch (error) {
    problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function collectRange(base: string, head: string, problems: string[], cwd: string): void {
  let commits: string[];
  try {
    commits = git(['rev-list', '--reverse', `${base}..${head}`], { cwd })
      .trim()
      .split(/\r?\n/u)
      .filter(Boolean);
  } catch (error) {
    problems.push(`提交范围: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (commits.length === 0) {
    problems.push(`提交范围: ${base.slice(0, 12)}..${head.slice(0, 12)} 没有新增提交`);
    return;
  }
  for (const sha of commits) {
    collect(problems, sha.slice(0, 12), () => validateCommitMessage(git(['show', '-s', '--format=%B', sha], { cwd }), cwd));
  }
}

export function validateEvent(env: NodeJS.ProcessEnv, cwd = ROOT): void {
  const event = String(env.COMMIT_GATE_EVENT ?? '').trim();
  const problems: string[] = [];
  const validateRange = (baseLabel: string, baseValue: unknown, headLabel: string, headValue: unknown): void => {
    let base: string;
    let head: string;
    try {
      base = checkedSha(baseLabel, baseValue);
      head = checkedSha(headLabel, headValue);
    } catch (error) {
      problems.push(`提交范围: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    collectRange(base, head, problems, cwd);
  };
  if (event === 'pull_request') {
    collect(problems, 'PR 标题', () => validateCommit(String(env.COMMIT_GATE_TITLE ?? ''), { titleOnly: true }));
    validateRange('PR base', env.COMMIT_GATE_BASE, 'PR head', env.COMMIT_GATE_HEAD);
  } else if (event === 'push') {
    validateRange('push before', env.COMMIT_GATE_BEFORE, 'push after', env.COMMIT_GATE_AFTER);
  } else {
    problems.push(`不支持的事件：${event === '' ? '(empty)' : event}`);
  }
  if (problems.length > 0) throw new Error(problems.join('\n'));
}

export function validateHookFile(file: string, cwd = ROOT): void {
  validateCommitMessage(readFileSync(file, 'utf8'), cwd);
}

function runGit(cwd: string, args: string[], options: GitOptions = {}): string {
  return git(args, { cwd, ...options }).trim();
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
}

function withGitEnv<T>(env: NodeJS.ProcessEnv, run: () => T): T {
  const saved: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase().startsWith('GIT_')));
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

function withTempRepo<T>(run: (cwd: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'commit-gate-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'hooks');
  const config = join(root, 'gitconfig');
  try {
    mkdirSync(cwd);
    mkdirSync(hooks);
    writeFileSync(config, '');
    const env: NodeJS.ProcessEnv = {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: config,
      GIT_ATTR_NOSYSTEM: '1',
      GIT_TEMPLATE_DIR: hooks,
    };
    const isolatedEnv = { ...cleanGitEnv(), ...env };
    return withGitEnv(env, () => {
      runGit(cwd, ['init', '--quiet', '-b', 'main'], { env: isolatedEnv });
      if (!existsSync(join(cwd, '.git'))) throw new Error('临时仓库未在隔离目录初始化');
      for (const [key, value] of [
        ['user.name', 'commit-gate'],
        ['user.email', 'commit-gate@example.invalid'],
        ['commit.gpgsign', 'false'],
        ['core.hooksPath', hooks],
        ['commit.template', ''],
        ['core.autocrlf', 'false'],
      ]) {
        runGit(cwd, ['config', key, value], { env: isolatedEnv });
      }
      return run(cwd);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function tempCommit(cwd: string, message: string, file: string, cleanup = 'default'): string {
  writeFileSync(join(cwd, file), `${file}\n`, 'utf8');
  runGit(cwd, ['add', file]);
  runGit(cwd, [
    '-c',
    'user.name=commit-gate',
    '-c',
    'user.email=commit-gate@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    `--cleanup=${cleanup}`,
    '-m',
    message,
  ]);
  return runGit(cwd, ['rev-parse', 'HEAD']);
}

function mustReject(check: () => unknown, label: string): void {
  let rejected = false;
  try {
    check();
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error(`${label} 应被拒绝`);
}

const CASES: CheckEntry[] = [
  [
    'COMMIT_VALIDATION',
    () => {
      validateCommit('feat(搜索): 增加缓存\n\n说明改动内容和影响。');
      validateCommit('fix: 修正回退\n\n说明修复原因。');
      validateCommit('docs(贡献): 更新规则', { titleOnly: true });
      const invalid: Array<[label: string, message: string, options: NonNullable<Parameters<typeof validateCommit>[1]>]> = [
        ['缺少正文', 'feat(搜索): 增加缓存', {}],
        ['正文只有空白', 'feat(搜索): 增加缓存\n\n   \n', {}],
        ['中文类型', '功能(搜索): 增加缓存\n\n说明改动。', {}],
        ['大写类型', 'Feat(搜索): 增加缓存\n\n说明改动。', {}],
        ['英文摘要', 'feat(search): add cache\n\n说明改动。', {}],
        ['PR 英文摘要', 'feat(search): add cache', { titleOnly: true }],
        ['缺少摘要', 'feat(搜索): ', {}],
        ['空范围', 'feat(): 增加缓存\n\n说明改动。', {}],
        ['缺少冒号空格', 'feat(搜索):增加缓存\n\n说明改动。', {}],
        ['合并提交', 'Merge branch feature\n\n说明改动。', {}],
      ];
      for (const [label, message, options] of invalid) mustReject(() => validateCommit(message, options), label);
      mustReject(() => validateCommit('feat(搜索): 增加缓存\n第二行', { titleOnly: true }), 'PR 多行标题');
      return '英文小写类型与中文摘要通过，中文或大写类型、英文摘要、非法格式、正文及合并提交均抛错';
    },
  ],
  [
    'COMMIT_NORMALIZATION',
    () => {
      validateCommitMessage('feat(校验): 增加提交检查\n\n说明实际改动。');
      validateCommitMessage('feat(校验): 增加提交检查\n\n# 辅助注释\n\n说明实际改动。');
      mustReject(() => validateCommitMessage('feat(校验): 增加提交检查\n\n# 只有注释\n'), '纯注释正文');
      return 'hook 与 CI 共用 stripspace 清理，纯注释正文被拒绝';
    },
  ],
  [
    'COMMIT_RANGE_REGRESSION',
    () =>
      withTempRepo((cwd) => {
        const base = tempCommit(cwd, 'feat(基础): 初始化测试仓库\n\n说明基础提交。', 'base.txt');
        runGit(cwd, ['checkout', '-q', '-b', 'feature']);
        tempCommit(cwd, 'fix(功能): 完成分支实现\n\n说明分支改动。', 'feature.txt');
        runGit(cwd, ['checkout', '-q', 'main']);
        tempCommit(cwd, 'docs(主线): 更新主线说明\n\n说明主线改动。', 'main.txt');
        runGit(cwd, [
          '-c',
          'user.name=commit-gate',
          '-c',
          'user.email=commit-gate@example.invalid',
          '-c',
          'commit.gpgsign=false',
          'merge',
          '--quiet',
          '--no-ff',
          '-m',
          'feat(合并): 汇合功能分支\n\n说明合并内容与影响。',
          'feature',
        ]);
        const merge = runGit(cwd, ['rev-parse', 'HEAD']);
        const parents = runGit(cwd, ['rev-list', '--parents', '-n', '1', merge]).split(/\s+/u);
        if (parents.length !== 3) throw new Error('合并提交应有两个父提交');
        validateEvent({ COMMIT_GATE_EVENT: 'push', COMMIT_GATE_BEFORE: base, COMMIT_GATE_AFTER: merge }, cwd);
        runGit(cwd, ['checkout', '-q', '-b', 'bad-pr', base]);
        const invalidMiddle = tempCommit(cwd, 'feat(检查): add cache\n\n说明英文摘要。', 'bad.txt');
        const validHead = tempCommit(cwd, 'fix(校验): 修正最终提交\n\n说明最终提交合法。', 'head.txt');
        let rangeError = '';
        try {
          validateEvent(
            {
              COMMIT_GATE_EVENT: 'pull_request',
              COMMIT_GATE_TITLE: 'feat(界面): 展示校验结果',
              COMMIT_GATE_BASE: base,
              COMMIT_GATE_HEAD: validHead,
            },
            cwd,
          );
        } catch (error) {
          rangeError = String(error);
        }
        if (!rangeError.includes(invalidMiddle.slice(0, 12))) throw new Error('合法头不能掩盖非法中间提交');
        runGit(cwd, ['checkout', '-q', '-b', 'comment-pr', base]);
        const commentHead = tempCommit(cwd, 'feat(检查): 仅保留注释正文\n\n# 只有注释\n', 'comment.txt', 'verbatim');
        if (!runGit(cwd, ['show', '-s', '--format=%B', commentHead]).includes('# 只有注释')) {
          throw new Error('测试提交未保留注释正文');
        }
        mustReject(
          () =>
            validateEvent(
              {
                COMMIT_GATE_EVENT: 'pull_request',
                COMMIT_GATE_TITLE: 'feat(界面): 展示校验结果',
                COMMIT_GATE_BASE: base,
                COMMIT_GATE_HEAD: commentHead,
              },
              cwd,
            ),
          'CI 纯注释正文',
        );
        const hookMessage = join(cwd, 'COMMIT_EDITMSG');
        writeFileSync(hookMessage, 'feat(检查): 仅保留注释正文\n\n# 只有注释\n', 'utf8');
        mustReject(() => validateHookFile(hookMessage, cwd), 'hook 纯注释正文');
        runGit(cwd, ['checkout', '-q', '-b', 'edited-title', base]);
        const cleanHead = tempCommit(cwd, 'fix(校验): 修正最终提交\n\n说明最终提交合法。', 'clean.txt');
        validateEvent(
          {
            COMMIT_GATE_EVENT: 'pull_request',
            COMMIT_GATE_TITLE: 'feat(界面): 展示校验结果',
            COMMIT_GATE_BASE: base,
            COMMIT_GATE_HEAD: cleanHead,
          },
          cwd,
        );
        mustReject(
          () =>
            validateEvent(
              {
                COMMIT_GATE_EVENT: 'pull_request',
                COMMIT_GATE_TITLE: 'feat(ui): show result',
                COMMIT_GATE_BASE: base,
                COMMIT_GATE_HEAD: cleanHead,
              },
              cwd,
            ),
          '编辑后的非法 PR 标题',
        );
        return '双亲合并提交按规范标题通过，非法中间提交、CI 与 hook 纯注释正文、编辑后非法 PR 标题均被拒绝';
      }),
  ],
];

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.length > 0) {
    console.error('check-commits 不接受命令行参数，请使用 COMMIT_GATE_* 环境变量');
    process.exitCode = 2;
  } else if (process.env.COMMIT_GATE_FILE !== undefined) {
    try {
      validateHookFile(process.env.COMMIT_GATE_FILE);
    } catch (error) {
      console.error(`commit policy: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  } else if (process.env.COMMIT_GATE_EVENT !== undefined) {
    try {
      validateEvent(process.env);
    } catch (error) {
      console.error(`commit policy: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  } else {
    await runChecks(CASES);
  }
}
