import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'scripts/pre-push.ts');
const HOOK = join(ROOT, '.githooks/pre-push');
const ZERO_SHA1 = '0'.repeat(40);
const PACKAGE_JSON = JSON.stringify({ private: true, type: 'module', scripts: { quick: 'node quick-probe.mjs' } }, null, 2) + '\n';
const QUICK_PROBE = `import { appendFileSync } from 'node:fs';
const target = process.env.DSH_PRE_PUSH_QUICK_LOG;
if (target) appendFileSync(target, 'ran\\n');
process.exitCode = Number(process.env.DSH_PRE_PUSH_QUICK_EXIT ?? '0');
`;

interface Fixture {
  readonly root: string;
  readonly repo: string;
  readonly remote: string;
  readonly quickLog: string;
  readonly env: NodeJS.ProcessEnv;
}

interface FixtureOptions {
  readonly baselineFiles?: Readonly<Record<string, string>>;
}

function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toLowerCase() !== 'path') result[key] = value;
  }
  const currentPath = process.env.PATH ?? process.env.Path ?? '';
  result.PATH = dirname(process.execPath) + delimiter + currentPath;
  return { ...result, ...extra };
}

function gitResult(cwd: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}): SpawnSyncReturns<string> {
  return spawnSync('git', [...args], {
    cwd,
    env: environment(extra),
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
}

function gitOk(cwd: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}): string {
  const result = gitResult(cwd, args, extra);
  if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message || 'git failed');
  return result.stdout;
}

function configureIdentity(repo: string): void {
  gitOk(repo, ['config', 'user.name', 'DSH Reach Test']);
  gitOk(repo, ['config', 'user.email', 'dsh-reach-test@example.invalid']);
  gitOk(repo, ['config', 'core.autocrlf', 'false']);
  gitOk(repo, ['config', 'commit.gpgsign', 'false']);
}

function writeFiles(repo: string, files: Readonly<Record<string, string | null>>): void {
  for (const [path, content] of Object.entries(files)) {
    const target = join(repo, path);
    if (content === null) {
      rmSync(target, { force: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function commitFiles(repo: string, files: Readonly<Record<string, string | null>>, message: string): string {
  writeFiles(repo, files);
  gitOk(repo, ['add', '--all']);
  gitOk(repo, ['commit', '--quiet', '--no-verify', '-m', message]);
  return oid(repo, 'HEAD');
}

function oid(cwd: string, ref: string): string {
  return gitOk(cwd, ['rev-parse', '--verify', ref]).trim();
}

function optionalOid(cwd: string, ref: string): string | undefined {
  const result = gitResult(cwd, ['rev-parse', '--verify', '--quiet', ref]);
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function createFixture(root: string, options: FixtureOptions): Fixture {
  const repo = join(root, 'repo');
  const remote = join(root, 'remote.git');
  const quickLog = join(root, 'quick.log');
  mkdirSync(repo, { recursive: true });
  gitOk(root, ['init', '--quiet', '--bare', remote]);
  gitOk(root, ['init', '--quiet', '--object-format=sha1', '--initial-branch=main', repo]);
  configureIdentity(repo);
  gitOk(repo, ['config', 'core.hooksPath', '.githooks']);
  cpSync(join(ROOT, 'scripts'), join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, '.githooks'), { recursive: true });
  copyFileSync(HOOK, join(repo, '.githooks/pre-push'));
  if (process.platform !== 'win32') chmodSync(join(repo, '.githooks/pre-push'), 0o755);
  copyFileSync(join(ROOT, '.node-version'), join(repo, '.node-version'));
  writeFileSync(join(repo, 'package.json'), PACKAGE_JSON);
  writeFileSync(join(repo, 'quick-probe.mjs'), QUICK_PROBE);
  writeFiles(repo, { 'notes.txt': 'baseline\n', ...options.baselineFiles });
  gitOk(repo, ['add', '--all']);
  gitOk(repo, ['commit', '--quiet', '--no-verify', '-m', 'baseline']);
  gitOk(repo, ['remote', 'add', 'origin', remote]);
  gitOk(repo, ['push', '--quiet', '--no-verify', '--set-upstream', 'origin', 'main']);
  const env = environment({
    DSH_PRE_PUSH_QUICK_LOG: quickLog,
    DSH_PRE_PUSH_QUICK_EXIT: '0',
  });
  return { root, repo, remote, quickLog, env };
}

function withFixture(run: (fixture: Fixture) => void, options: FixtureOptions = {}): void {
  const root = mkdtempSync(join(tmpdir(), 'dsh-pre-push-'));
  try {
    run(createFixture(root, options));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
}

function runScript(fixture: Fixture, input: string, extra: NodeJS.ProcessEnv = {}, args: readonly string[] = []): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: fixture.repo,
    input,
    env: environment({ ...fixture.env, ...extra }),
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
}

function runPush(fixture: Fixture, args: readonly string[], extra: NodeJS.ProcessEnv = {}): SpawnSyncReturns<string> {
  return gitResult(fixture.repo, ['push', ...args], { ...fixture.env, ...extra });
}

function quickRuns(path: string): number {
  if (!existsSync(path)) return 0;
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .filter((line) => line !== '').length;
}

test.describe('pre-push 本地门禁', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  test('scripts/pre-push.ts 放行 clean HEAD 并执行 pnpm quick', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const head = commitFiles(fixture.repo, { 'safe.txt': 'safe\n' }, 'safe');
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(1);
    });
  });

  test('scripts/pre-push.ts 拒绝脏树且不执行 pnpm quick', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const head = commitFiles(fixture.repo, { 'safe.txt': 'safe\n' }, 'safe');
      const input = `refs/heads/main ${head} refs/heads/main ${base}\n`;
      writeFileSync(join(fixture.repo, 'untracked.txt'), 'dirty\n');
      const untracked = runScript(fixture, input);
      expect(untracked.status, untracked.stderr).not.toBe(0);
      rmSync(join(fixture.repo, 'untracked.txt'));
      writeFileSync(join(fixture.repo, 'notes.txt'), 'unstaged\n');
      const unstaged = runScript(fixture, input);
      expect(unstaged.status, unstaged.stderr).not.toBe(0);
      gitOk(fixture.repo, ['add', 'notes.txt']);
      const staged = runScript(fixture, input);
      expect(staged.status, staged.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 拒绝非 HEAD 的分支对象', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      gitOk(fixture.repo, ['switch', '--quiet', '-c', 'feature']);
      const feature = commitFiles(fixture.repo, { 'feature.txt': 'feature\n' }, 'feature');
      gitOk(fixture.repo, ['switch', '--quiet', 'main']);
      const result = runScript(fixture, `refs/heads/feature ${feature} refs/heads/feature ${ZERO_SHA1}\n`);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 拒绝本地缺失的远端旧对象', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const head = commitFiles(fixture.repo, { 'safe.txt': 'safe\n' }, 'safe');
      const foreign = join(fixture.root, 'foreign');
      mkdirSync(foreign, { recursive: true });
      gitOk(fixture.root, ['init', '--quiet', '--object-format=sha1', '--initial-branch=main', foreign]);
      configureIdentity(foreign);
      const missing = commitFiles(foreign, { 'foreign.txt': 'foreign\n' }, 'foreign');
      expect(gitResult(fixture.repo, ['cat-file', '-e', missing]).status).not.toBe(0);
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${missing}\n`);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 拒绝推送范围内曾出现的敏感路径', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      commitFiles(fixture.repo, { '.env.production': 'EXAMPLE=1\n' }, 'add sensitive path');
      const head = commitFiles(fixture.repo, { '.env.production': null }, 'remove sensitive path');
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 不误报范围外敏感文件并放行范围内删除', { timeout: 120_000 }, () => {
    withFixture(
      (fixture) => {
        const base = oid(fixture.repo, 'HEAD');
        const head = commitFiles(fixture.repo, { '.env.production': null, 'safe.txt': 'safe\n' }, 'delete sensitive path');
        const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
        expect(result.status, result.stderr).toBe(0);
        expect(quickRuns(fixture.quickLog)).toBe(1);
      },
      { baselineFiles: { '.env.production': 'EXAMPLE=1\n', 'secrets/credentials.json': '{"example":true}\n' } },
    );
  });

  test('scripts/pre-push.ts 放行 .env.example 与源码 credentials.ts', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const head = commitFiles(
        fixture.repo,
        { '.env.example': 'EXAMPLE=1\n', 'src/credentials.ts': 'export const example = true;\n' },
        'allow template and source',
      );
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(1);
    });
  });

  test('scripts/pre-push.ts 仍拒绝 .env.example 中的实际密钥', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const synthetic = ['ghp', 'A'.repeat(36)].join('_');
      const head = commitFiles(fixture.repo, { '.env.example': `TOKEN=${synthetic}\n` }, 'template secret');
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 拒绝推送范围内新增的密钥特征', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const synthetic = ['ghp', 'A'.repeat(36)].join('_');
      const head = commitFiles(fixture.repo, { 'notes.txt': `token=${synthetic}\n` }, 'secret content');
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 放行 hunk 内 ++ 开头的安全新增行', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const head = commitFiles(fixture.repo, { 'notes.txt': '++ safe\n++ /dev/null safe\n' }, 'safe plus lines');
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(1);
    });
  });

  test('scripts/pre-push.ts 拒绝 hunk 内 ++ 开头的密钥新增行', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      const synthetic = ['ghp', 'A'.repeat(36)].join('_');
      const content = `++ token=${synthetic}\n++ /dev/null token=${synthetic}\n`;
      const head = commitFiles(fixture.repo, { 'notes.txt': content }, 'secret plus lines');
      const result = runScript(fixture, `refs/heads/main ${head} refs/heads/main ${base}\n`);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('scripts/pre-push.ts 对空输入、tag 与分支删除跳过分支检查', { timeout: 120_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      gitOk(fixture.repo, ['tag', '-a', 'v1', '-m', 'release']);
      const tag = oid(fixture.repo, 'refs/tags/v1');
      writeFileSync(join(fixture.repo, 'dirty.txt'), 'dirty\n');
      const empty = runScript(fixture, '');
      const tagPush = runScript(fixture, `refs/tags/v1 ${tag} refs/tags/v1 ${ZERO_SHA1}\n`);
      const deletion = runScript(fixture, `(delete) ${ZERO_SHA1} refs/heads/topic ${base}\n`);
      expect(empty.status, empty.stderr).toBe(0);
      expect(tagPush.status, tagPush.stderr).toBe(0);
      expect(deletion.status, deletion.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
    });
  });

  test('.githooks/pre-push 通过本地 bare 放行 clean HEAD 并更新远端引用', { timeout: 180_000 }, () => {
    withFixture((fixture) => {
      const head = commitFiles(fixture.repo, { 'safe.txt': 'safe\n' }, 'safe');
      const result = runPush(fixture, ['origin', 'main']);
      expect(result.status, result.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(1);
      expect(oid(fixture.remote, 'refs/heads/main')).toBe(head);
    });
  });

  test('.githooks/pre-push 放行多提交普通分支首次推送', { timeout: 180_000 }, () => {
    withFixture(
      (fixture) => {
        gitOk(fixture.repo, ['switch', '--quiet', '-c', 'feature']);
        commitFiles(fixture.repo, { 'first.txt': 'first\n' }, 'first feature commit');
        const head = commitFiles(fixture.repo, { 'second.txt': 'second\n' }, 'second feature commit');
        const result = runPush(fixture, ['-u', 'origin', 'feature']);
        expect(result.status, result.stderr).toBe(0);
        expect(quickRuns(fixture.quickLog)).toBe(1);
        expect(oid(fixture.remote, 'refs/heads/feature')).toBe(head);
      },
      { baselineFiles: { '.env.production': 'EXAMPLE=1\n' } },
    );
  });

  test('scripts/pre-push.ts 不信任过期跟踪引用并核对真实远端引用', { timeout: 180_000 }, () => {
    withFixture(
      (fixture) => {
        const stale = oid(fixture.repo, 'refs/remotes/origin/main');
        gitOk(fixture.repo, ['switch', '--quiet', '-c', 'feature']);
        commitFiles(fixture.repo, { 'feature.txt': 'feature\n' }, 'feature commit');
        const clean = join(fixture.root, 'clean');
        mkdirSync(clean, { recursive: true });
        gitOk(fixture.root, ['init', '--quiet', '--object-format=sha1', '--initial-branch=main', clean]);
        configureIdentity(clean);
        commitFiles(clean, { 'clean.txt': 'clean\n' }, 'clean root');
        gitOk(clean, ['remote', 'add', 'origin', fixture.remote]);
        gitOk(clean, ['push', '--quiet', '--no-verify', '--force', 'origin', 'main']);
        gitOk(fixture.repo, ['fetch', '--quiet', 'origin', 'refs/heads/main:refs/remotes/origin/temp']);
        gitOk(fixture.repo, ['update-ref', 'refs/remotes/origin/main', stale]);
        expect(oid(fixture.repo, 'refs/remotes/origin/main')).toBe(stale);
        const result = runPush(fixture, ['-u', 'origin', 'feature']);
        expect(result.status, result.stderr).not.toBe(0);
        expect(quickRuns(fixture.quickLog)).toBe(0);
        expect(optionalOid(fixture.remote, 'refs/heads/feature')).toBeUndefined();
      },
      { baselineFiles: { '.env.production': 'EXAMPLE=1\n' } },
    );
  });

  test('scripts/pre-push.ts 在 pushurl 与 fetch URL 不一致时回退完整历史', { timeout: 180_000 }, () => {
    withFixture(
      (fixture) => {
        const pushRemote = join(fixture.root, 'push.git');
        gitOk(fixture.root, ['init', '--quiet', '--bare', pushRemote]);
        gitOk(fixture.repo, ['remote', 'set-url', '--push', 'origin', pushRemote]);
        gitOk(fixture.repo, ['switch', '--quiet', '-c', 'feature']);
        commitFiles(fixture.repo, { 'feature.txt': 'feature\n' }, 'feature commit');
        const result = runPush(fixture, ['-u', 'origin', 'feature']);
        expect(result.status, result.stderr).not.toBe(0);
        expect(quickRuns(fixture.quickLog)).toBe(0);
        expect(optionalOid(pushRemote, 'refs/heads/feature')).toBeUndefined();
      },
      { baselineFiles: { '.env.production': 'EXAMPLE=1\n' } },
    );
  });

  test('scripts/pre-push.ts 未知远端不信任本地同名跟踪引用并回退完整历史', { timeout: 120_000 }, () => {
    withFixture(
      (fixture) => {
        const base = oid(fixture.repo, 'HEAD');
        gitOk(fixture.repo, ['update-ref', 'refs/remotes/unknown/main', base]);
        gitOk(fixture.repo, ['switch', '--quiet', '-c', 'feature']);
        const head = commitFiles(fixture.repo, { 'feature.txt': 'feature\n' }, 'feature commit');
        const input = `refs/heads/feature ${head} refs/heads/feature ${ZERO_SHA1}\n`;
        const result = runScript(fixture, input, {}, ['unknown']);
        expect(result.status, result.stderr).not.toBe(0);
        expect(quickRuns(fixture.quickLog)).toBe(0);
      },
      { baselineFiles: { '.env.production': 'EXAMPLE=1\n' } },
    );
  });

  test('.githooks/pre-push 通过本地 bare 拒绝脏树且远端不变', { timeout: 180_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      commitFiles(fixture.repo, { 'safe.txt': 'safe\n' }, 'safe');
      writeFileSync(join(fixture.repo, 'dirty.txt'), 'dirty\n');
      const result = runPush(fixture, ['origin', 'main']);
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
      expect(oid(fixture.remote, 'refs/heads/main')).toBe(base);
    });
  });

  test('.githooks/pre-push 在 pnpm quick 失败时保持远端不变', { timeout: 180_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      commitFiles(fixture.repo, { 'safe.txt': 'safe\n' }, 'safe');
      const result = runPush(fixture, ['origin', 'main'], { DSH_PRE_PUSH_QUICK_EXIT: '1' });
      expect(result.status, result.stderr).not.toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(1);
      expect(oid(fixture.remote, 'refs/heads/main')).toBe(base);
    });
  });

  test('.githooks/pre-push 对脏树上的 tag 推送跳过分支检查', { timeout: 180_000 }, () => {
    withFixture((fixture) => {
      gitOk(fixture.repo, ['tag', '-a', 'v1', '-m', 'release']);
      const tag = oid(fixture.repo, 'refs/tags/v1');
      writeFileSync(join(fixture.repo, 'dirty.txt'), 'dirty\n');
      const result = runPush(fixture, ['origin', 'refs/tags/v1']);
      expect(result.status, result.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
      expect(oid(fixture.remote, 'refs/tags/v1')).toBe(tag);
    });
  });

  test('.githooks/pre-push 对脏树上的分支删除跳过分支检查', { timeout: 180_000 }, () => {
    withFixture((fixture) => {
      const base = oid(fixture.repo, 'HEAD');
      gitOk(fixture.repo, ['push', '--quiet', '--no-verify', 'origin', 'main:refs/heads/topic']);
      writeFileSync(join(fixture.repo, 'dirty.txt'), 'dirty\n');
      const result = runPush(fixture, ['origin', '--delete', 'topic']);
      expect(result.status, result.stderr).toBe(0);
      expect(quickRuns(fixture.quickLog)).toBe(0);
      expect(optionalOid(fixture.remote, 'refs/heads/topic')).toBeUndefined();
      expect(oid(fixture.remote, 'refs/heads/main')).toBe(base);
    });
  });
});
