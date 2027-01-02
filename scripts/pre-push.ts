import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_GIT_HOOKS: ReadonlySet<string> = new Set(['pre-commit', 'pre-push']);

interface PushUpdate {
  readonly localRef: string;
  readonly localOid: string;
  readonly remoteRef: string;
  readonly remoteOid: string;
}

const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_GIT_OUTPUT = 128 * 1024 * 1024;
const MAX_FINDINGS = 20;
const SAFE_REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const DIFF_FLAGS = '--root --no-commit-id --no-color --no-ext-diff --no-textconv --unified=0 --diff-filter=ACMR -p -r -m'.split(' ');
const SECRET_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['OpenAI 或兼容服务密钥', /\bsk[-_](?:live|proj|ant|svcacct)[-_][A-Za-z0-9_-]{20,}\b/u],
  ['sk 密钥', /\bsk-[A-Za-z0-9]{32,}\b/u],
  ['GitHub 令牌', /\b(?:github_pat_[A-Za-z0-9_]{40,}|gh[pousr]_[A-Za-z0-9]{36,})\b/u],
  ['AWS 访问密钥', /\bAKIA[0-9A-Z]{16}\b/u],
  ['Slack 令牌', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u],
];

function redactText(value: string): string {
  return value
    .replace(
      /(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{30,}|sk[-_](?:live|proj|ant|svcacct)[-_][A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{12,})/gu,
      '[REDACTED]',
    )
    .replace(/(Authorization:\s*Bearer\s+)[^\s"']+/giu, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/giu, '$1[REDACTED]@')
    .replace(/([A-Za-z]:\\Users\\[^\\\s]+\\)/giu, '<home>/')
    .replace(/(\/(?:home|Users)\/[^/\s]+\/)/gu, '<home>/');
}

function sanitizeDisplay(value: string, limit = 180): string {
  return Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? '?' : character;
  })
    .join('')
    .slice(0, limit);
}

function decodeUtf8(value: Buffer, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value);
  } catch {
    throw new Error(label + ' 不是有效 UTF-8');
  }
}

function git(cwd: string, args: readonly string[]) {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', '--no-optional-locks', ...args], {
    cwd,
    encoding: 'buffer',
    maxBuffer: MAX_GIT_OUTPUT,
    timeout: 60_000,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0),
    stderr: Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.alloc(0),
    error: result.error,
  };
}

function gitText(cwd: string, args: readonly string[]): string {
  const result = git(cwd, args);
  if (result.error) throw new Error(`git ${args[0] ?? ''} 启动失败：${redactText(result.error.message)}`);
  if (result.status !== 0) {
    const detail = redactText(decodeUtf8(result.stderr, 'Git 错误输出').trim()).slice(0, 500);
    throw new Error(`git ${args[0] ?? ''} 失败（退出码 ${String(result.status ?? 'unknown')}）${detail ? `：${detail}` : ''}`);
  }
  return decodeUtf8(result.stdout, `git ${args[0] ?? ''} 输出`);
}

const shortOid = (oid: string): string => oid.slice(0, 12);
const isOid = (value: string, length: number): boolean => value.length === length && /^[0-9a-f]+$/u.test(value);
const isZeroOid = (value: string): boolean => value.length > 0 && /^0+$/u.test(value);

function parseUpdates(input: Buffer, oidLength: number): PushUpdate[] {
  if (input.length > MAX_INPUT_BYTES) throw new Error('pre-push 输入超过大小上限');
  const text = decodeUtf8(input, 'pre-push 输入');
  if (text.trim() === '') return [];
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines.length === 0 || lines.some((line) => line === '' || line.includes('\r'))) {
    throw new Error('pre-push 输入包含空行或非法换行');
  }
  return lines.map((line, index) => {
    const match = /^(\S+) (\S+) (\S+) (\S+)$/u.exec(line);
    if (!match) throw new Error(`pre-push 第 ${index + 1} 行格式无效`);
    const [localRef = '', localOid = '', remoteRef = '', remoteOid = ''] = match.slice(1);
    if (!isOid(localOid, oidLength) || !isOid(remoteOid, oidLength)) {
      throw new Error(`pre-push 第 ${index + 1} 行对象 SHA 无效`);
    }
    if (localRef === '(delete)' && !isZeroOid(localOid)) {
      throw new Error(`pre-push 第 ${index + 1} 行删除标记与非零 SHA 冲突`);
    }
    return { localRef, localOid, remoteRef, remoteOid };
  });
}

function worktreeState(cwd: string): { readonly head: string; readonly status: Buffer } {
  const head = gitText(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  const result = git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none']);
  if (result.error) throw new Error(`git status 启动失败：${redactText(result.error.message)}`);
  if (result.status !== 0) throw new Error('git status 失败，无法确认工作树干净');
  return { head, status: result.stdout };
}

const isClean = (state: { readonly status: Buffer }): boolean => state.status.length === 0;
function sameState(a: { readonly head: string; readonly status: Buffer }, b: { readonly head: string; readonly status: Buffer }): boolean {
  return a.head === b.head && a.status.equals(b.status);
}

function revList(cwd: string, args: readonly string[], oidLength: number): string[] {
  const output = gitText(cwd, ['rev-list', ...args]);
  const commits = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  for (const commit of commits) {
    if (!isOid(commit, oidLength)) throw new Error(`Git 返回了无效提交 SHA：${shortOid(commit)}`);
  }
  return commits;
}

function commitExists(cwd: string, oid: string): boolean {
  const result = git(cwd, ['cat-file', '-t', oid]);
  return result.status === 0 && result.stdout.toString('ascii').trim() === 'commit';
}

function isSafeRemoteUrl(url: string): boolean {
  if (url === '' || url.startsWith('-') || /[\0\r\n]/u.test(url) || url.includes('::')) return false;
  if (/^(?:https?|ssh|git|file):\/\//iu.test(url)) return true;
  if (/^[A-Za-z]:[\\/]/u.test(url) || /^[\\/]/u.test(url) || /^\.{1,2}[\\/]/u.test(url)) return true;
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:[^\s]+$/u.test(url)) return true;
  return /^[A-Za-z0-9._-]+(?:[\\/][A-Za-z0-9._-]+)*$/u.test(url);
}

function remoteUrls(cwd: string, remoteName: string, push: boolean): string[] | undefined {
  const result = git(cwd, ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', '--', remoteName]);
  if (result.status !== 0) return undefined;
  try {
    const urls = decodeUtf8(result.stdout, '远端 URL 输出')
      .split(/\r?\n/u)
      .filter((line) => line !== '');
    return urls.length > 0 ? urls : undefined;
  } catch {
    return undefined;
  }
}

function hasRemoteTrackingRefs(cwd: string, remoteName: string): boolean {
  const result = git(cwd, ['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/${remoteName}/`]);
  return result.status === 0 && result.stdout.length > 0;
}

function confirmedRemoteTips(cwd: string, remoteName: string, oidLength: number): string[] {
  if (!SAFE_REMOTE_NAME.test(remoteName) || !hasRemoteTrackingRefs(cwd, remoteName)) return [];
  const fetchUrls = remoteUrls(cwd, remoteName, false);
  const pushUrls = remoteUrls(cwd, remoteName, true);
  if (fetchUrls?.length !== 1 || pushUrls?.length !== 1 || fetchUrls[0] !== pushUrls[0]) return [];
  if (!isSafeRemoteUrl(fetchUrls[0] ?? '')) return [];
  const result = git(cwd, ['ls-remote', '--heads', '--', remoteName]);
  if (result.status !== 0) return [];
  let output: string;
  try {
    output = decodeUtf8(result.stdout, 'git ls-remote 输出');
  } catch {
    return [];
  }
  const tips = new Set<string>();
  for (const line of output.split(/\r?\n/u)) {
    if (line === '') continue;
    const match = /^([0-9a-f]+)\trefs\/heads\/.+$/u.exec(line);
    const tip = match?.[1] ?? '';
    if (!isOid(tip, oidLength)) return [];
    if (commitExists(cwd, tip)) tips.add(tip);
  }
  return [...tips];
}

function firstPushRange(cwd: string, head: string, oidLength: number, remoteName: string): string[] {
  const confirmed = confirmedRemoteTips(cwd, remoteName, oidLength);
  const args = ['--reverse', '--topo-order', head];
  if (confirmed.length > 0) args.push('--not', ...confirmed);
  return revList(cwd, args, oidLength);
}

function resolveRange(cwd: string, update: PushUpdate, head: string, oidLength: number, remoteName: string): string[] {
  if (isZeroOid(update.remoteOid)) {
    return firstPushRange(cwd, head, oidLength, remoteName);
  }
  if (!commitExists(cwd, update.remoteOid)) {
    throw new Error(`远端旧对象 ${shortOid(update.remoteOid)} 不在本地对象库；钩子不访问远端，请先在本地取得该对象后重试`);
  }
  return revList(cwd, ['--reverse', '--topo-order', head, '--not', update.remoteOid], oidLength);
}

function isSensitivePath(path: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  const name = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
  if (name === '.env.example' || name === '.env.sample' || name === '.env.template') return false;
  if (name === '.env' || name.startsWith('.env.')) return true;
  if (/\.(?:pem|key|p12|pfx)$/u.test(name)) return true;
  return /^(?:credentials|secrets?)\.(?:json|ya?ml|toml|ini|conf|txt)$/u.test(name);
}

function scanCommit(cwd: string, commit: string, findings: string[]): void {
  const statusResult = git(cwd, ['diff-tree', '--root', '--no-commit-id', '--name-status', '-z', '-r', '-m', '--no-renames', commit]);
  if (statusResult.status !== 0) throw new Error(`提交 ${shortOid(commit)} 路径扫描失败`);
  const fields = statusResult.stdout.toString('utf8').split('\0');
  let fieldIndex = 0;
  while (fieldIndex < fields.length) {
    const status = fields[fieldIndex] ?? '';
    const path = fields[fieldIndex + 1] ?? '';
    fieldIndex += 2;
    if (status === '') break;
    if (path === '') throw new Error(`提交 ${shortOid(commit)} 变更路径解析失败`);
    if (!status.startsWith('D') && isSensitivePath(path)) {
      findings.push(`${shortOid(commit)} 新增或修改敏感文件 ${sanitizeDisplay(path)}`);
    }
    if (findings.length >= MAX_FINDINGS) return;
  }
  const diff = git(cwd, ['diff-tree', ...DIFF_FLAGS, commit]);
  if (diff.status !== 0) throw new Error(`提交 ${shortOid(commit)} 内容扫描失败`);
  let currentPath = '<未知路径>';
  let lineNumber = 0;
  let inHunk = false;
  for (const rawLine of decodeUtf8(diff.stdout, 'Git 差异输出').split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith('diff --git ')) {
      currentPath = '<未知路径>';
      lineNumber = 0;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith('+++ ')) {
      if (!line.startsWith('+++ /dev/null')) {
        const rawPath = line.slice(4).trim();
        currentPath = rawPath.startsWith('b/') ? rawPath.slice(2) : rawPath;
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      inHunk = true;
      lineNumber = Number(hunk[1]);
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+')) {
      const body = line.slice(1);
      for (const [label, pattern] of SECRET_PATTERNS) {
        if (!pattern.test(body)) continue;
        findings.push(`${shortOid(commit)} ${sanitizeDisplay(currentPath)}:${lineNumber} 命中${label}特征`);
        break;
      }
      lineNumber += 1;
      if (findings.length >= MAX_FINDINGS) return;
    } else if (line.startsWith(' ')) {
      lineNumber += 1;
    }
  }
}

function runQuick(cwd: string): number {
  const options = {
    cwd,
    stdio: 'inherit' as const,
    windowsHide: true,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  };
  const result =
    process.platform === 'win32'
      ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'pnpm quick'], options)
      : spawnSync('pnpm', ['quick'], options);
  if (result.error) {
    console.error(`pre-push: FAIL：pnpm quick 启动失败：${redactText(result.error.message)}`);
    return 1;
  }
  if (result.status !== 0) {
    console.error(`pre-push: FAIL：pnpm quick 未通过（退出码 ${String(result.status ?? 'unknown')}）`);
    return 1;
  }
  return 0;
}

async function run(cwd: string): Promise<number> {
  const gitRoot = gitText(cwd, ['rev-parse', '--show-toplevel']).trim();
  if (gitRoot === '') throw new Error('当前目录不在 Git 工作树内');
  const format = gitText(gitRoot, ['rev-parse', '--show-object-format']).trim();
  const oidLength = format === 'sha1' ? 40 : format === 'sha256' ? 64 : 0;
  if (oidLength === 0) throw new Error(`不支持的 Git 对象格式：${format || 'unknown'}`);
  const updates = parseUpdates(readFileSync(0), oidLength);
  if (updates.length === 0) {
    console.log('pre-push: PASS（无待推送引用）');
    return 0;
  }
  const branches = updates.filter((update) => update.remoteRef.startsWith('refs/heads/') && !isZeroOid(update.localOid));
  if (branches.length === 0) {
    console.log('pre-push: PASS（无待校验的分支更新）');
    return 0;
  }
  const before = worktreeState(gitRoot);
  if (!isOid(before.head, oidLength)) throw new Error('HEAD 不是有效提交 SHA');
  if (!isClean(before)) throw new Error('工作树或暂存区不干净，仅支持 clean HEAD 的分支推送');
  for (const update of branches) {
    if (!update.localRef.startsWith('refs/heads/')) {
      throw new Error(`不支持的本地引用 ${sanitizeDisplay(update.localRef)}，仅支持分支推送`);
    }
    if (update.localOid !== before.head) {
      throw new Error(
        `待推送分支 ${sanitizeDisplay(update.localRef)} 的 SHA 与当前 HEAD ${shortOid(before.head)} 不一致；仅支持推送当前 clean HEAD`,
      );
    }
    const refOid = gitText(gitRoot, ['show-ref', '--verify', '--hash', update.localRef]).trim();
    if (refOid !== before.head) {
      throw new Error(`待推送分支 ${sanitizeDisplay(update.localRef)} 未指向当前 HEAD`);
    }
  }
  const remoteName = process.argv[2] ?? '';
  const commits = [...new Set(branches.flatMap((branch) => resolveRange(gitRoot, branch, before.head, oidLength, remoteName)))];
  if (commits.length === 0) {
    console.log('pre-push: PASS（待推送分支没有新增提交）');
    return 0;
  }
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const commit of commits) {
    if (findings.length >= MAX_FINDINGS) break;
    const local: string[] = [];
    scanCommit(gitRoot, commit, local);
    for (const finding of local) {
      if (!seen.has(finding) && findings.length < MAX_FINDINGS) {
        seen.add(finding);
        findings.push(finding);
      }
    }
  }
  if (findings.length > 0) {
    console.error(`pre-push: FAIL（提交范围敏感内容，${findings.length} 项）：`);
    for (const finding of findings.slice(0, 10)) console.error('  - ' + finding);
    return 1;
  }
  const ready = worktreeState(gitRoot);
  if (!isClean(ready) || ready.head !== before.head) {
    console.error('pre-push: FAIL：校验前工作树状态发生变化，仅支持 clean HEAD 分支推送');
    return 1;
  }
  console.log(`pre-push: 校验 HEAD ${shortOid(before.head)}（${commits.length} 个提交，执行 pnpm quick）`);
  const quickCode = runQuick(gitRoot);
  if (quickCode !== 0) return quickCode;
  const after = worktreeState(gitRoot);
  if (!sameState(before, after)) {
    console.error('pre-push: FAIL：pnpm quick 执行期间工作树或 HEAD 发生变化，拒绝放行');
    return 1;
  }
  console.log(`pre-push: PASS（分支 ${branches.length} 个，提交 ${commits.length} 个；敏感内容、pnpm quick 与前后工作树一致性检查通过）`);
  return 0;
}

export async function runPrePush(cwd = process.cwd()): Promise<number> {
  try {
    return await run(cwd);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`pre-push: FAIL：${redactText(message)}`);
    return 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = await runPrePush();
