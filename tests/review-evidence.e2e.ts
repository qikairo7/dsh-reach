import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { reviewEvidence } from '../scripts/pr-review/evidence.ts';
import { expectThrows } from './support/assert-throws.ts';

const MODULE_PATH = resolve(import.meta.dirname, '../scripts/pr-review/evidence.ts');

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function writeRepoFile(root: string, path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

interface Fixture {
  root: string;
  baseTip: string;
  fork: string;
  head: string;
}

function buildFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'review-evidence-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', '{{EMAIL_pl6ktxub}}');
  git(root, 'config', 'user.name', 'Evidence Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeRepoFile(
    root,
    'src/search.ts',
    ['export function fetchResults(query: string, limit = 10) {', '  return query.slice(0, limit);', '}', ''].join('\n'),
  );
  writeRepoFile(
    root,
    'src/caller.ts',
    [
      "import { fetchResults } from './search.ts';",
      "export const omitted = fetchResults('unlisted-input');",
      "export const explicit = fetchResults('abc', 5);",
      '',
    ].join('\n'),
  );
  writeRepoFile(
    root,
    'src/security.ts',
    [
      'export function assertPublicHost(isPrivateHost: (host: string) => boolean, host: string) {',
      "  if (isPrivateHost(host)) throw new Error('private host blocked');",
      '  return true;',
      '}',
      'export const redirectPolicy = "manual";',
      '',
    ].join('\n'),
  );
  writeRepoFile(
    root,
    'tests/search.e2e.ts',
    ["import { fetchResults } from '../src/search.ts';", "test('fetchResults 默认返回 10 条', () => { fetchResults('abc'); });", ''].join(
      '\n',
    ),
  );
  writeRepoFile(root, 'src/old.ts', 'export const renamedValue = 1;\n');
  const fork = commitAll(root, 'base fork');
  git(root, 'checkout', '-q', '-b', 'pr');
  writeRepoFile(
    root,
    'src/search.ts',
    ['export function fetchResults(query: string, limit = 3) {', '  return query.slice(0, limit);', '}', ''].join('\n'),
  );
  writeRepoFile(
    root,
    'src/security.ts',
    [
      'export function assertPublicHost(isPrivateHost: (host: string) => boolean, host: string) {',
      '  const apiKey = "sk-SECRET_TOKEN_VALUE";',
      '  return isPrivateHost(host) || Boolean(apiKey);',
      '}',
      'export const redirectPolicy = "follow";',
      "import { spawn, exec as run } from 'node:child_process';",
      "import * as child from 'child_process';",
      'const pattern = /title/u;',
      'export const matches = (text: string) => [pattern.exec(text), /class/u.exec(text), /title/u.exec(text)];',
      'export const start = (cmd: string) => [child.execFile(cmd), run(cmd)];',
      'export const runShell = (cmd: string) => spawn(cmd, { shell: true });',
      '',
    ].join('\n'),
  );
  writeRepoFile(
    root,
    'src/caller.ts',
    [
      "import { fetchResults } from './search.ts';",
      "export const omitted = fetchResults('unlisted-input');",
      "export const explicit = fetchResults('abc', 5);",
      "export const second = fetchResults('def');",
      '',
    ].join('\n'),
  );
  git(root, 'mv', 'src/old.ts', 'src/new.ts');
  writeRepoFile(root, 'scripts/secret-tool.ts', 'export const marker = "OUTSIDE_SCOPE_MARKER";\n');
  writeRepoFile(
    root,
    'src/unlisted.ts',
    "import { fetchResults } from './search.ts';\nexport const hiddenCaller = fetchResults('secret-input');\n",
  );
  writeRepoFile(root, 'docs/guide.md', 'plain documentation change without code signals\n');
  const head = commitAll(root, 'pr change');
  git(root, 'checkout', '-q', 'main');
  writeRepoFile(root, 'README.md', 'base branch advanced\n');
  const baseTip = commitAll(root, 'base advance');
  return { root, baseTip, fork, head };
}

function withCwd<T>(cwd: string, run: () => T): T {
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    return run();
  } finally {
    process.chdir(previous);
  }
}

test.describe('PR 只读静态安全与回归证据', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('报告可核验 SHA、merge-base 差异、防护变化、调用方与测试线索且不泄露密钥字面量', () => {
    const fixture = buildFixture();
    try {
      const allowed = ['src/search.ts', 'src/caller.ts', 'src/security.ts', 'tests/search.e2e.ts', 'src/old.ts', 'src/new.ts'];
      const result = withCwd(fixture.root, () => reviewEvidence(fixture.baseTip, fixture.head, allowed));
      const text = result.lines.join('\n');
      expect(result.mergeBase).toBe(fixture.fork);
      expect(text).toContain(fixture.baseTip);
      expect(text).toContain(fixture.head);
      expect(text).toContain(fixture.fork);
      expect(text).toContain('静态');
      expect(text).toContain('未运行');
      expect(text).toContain('src/search.ts:');
      expect(text).toContain('fetchResults');
      expect(text).toContain('10');
      expect(text).toContain('3');
      expect(text).toContain('src/caller.ts');
      expect(text).toContain('省略');
      expect(text).toContain('tests/search.e2e.ts');
      expect(text).toContain('src/security.ts:');
      expect(text).toMatch(/防护|守卫/u);
      expect(text).toContain('shell: true');
      expect(text).toContain('子进程调用 计数 0 → 3（');
      expect(text).toContain('条件守卫分支 计数 1 → 0');
      expect(text).not.toContain('unlisted-input');
      expect(text).toContain('src/new.ts');
      expect(text).not.toContain('SECRET_TOKEN_VALUE');
      expect(text).not.toContain('OUTSIDE_SCOPE_MARKER');
      expect(text).not.toContain('unlisted.ts:');
      expect(text).not.toContain('secret-input');
      expect(text).toMatch(/范围外|allowedPaths/u);

      const onlyNew = withCwd(fixture.root, () => reviewEvidence(fixture.baseTip, fixture.head, ['src/new.ts']));
      expect(onlyNew.lines.join('\n')).toContain('merge-base 侧 src/old.ts 未授权');
      expect(text).not.toMatch(/\/\*/u);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('无证据文件、空允许清单、截断和非法引用均明确标注', () => {
    const fixture = buildFixture();
    try {
      const docsOnly = withCwd(fixture.root, () => reviewEvidence(fixture.baseTip, fixture.head, ['docs/guide.md']));
      expect(docsOnly.lines.join('\n')).toMatch(/未发现|无可用证据/u);

      const empty = withCwd(fixture.root, () => reviewEvidence(fixture.baseTip, fixture.head, []));
      expect(empty.mergeBase).toBe(fixture.fork);
      expect(empty.lines.join('\n')).toMatch(/允许路径.*为空|未指定允许路径/u);

      const truncated = withCwd(fixture.root, () => reviewEvidence(fixture.baseTip, fixture.head, ['src/security.ts']));
      expect(truncated.lines.length).toBeLessThanOrEqual(200);

      expectThrows(() => withCwd(fixture.root, () => reviewEvidence('--evil-option', fixture.head, ['src/search.ts'])));
      expectThrows(() => withCwd(fixture.root, () => reviewEvidence(fixture.baseTip, '0'.repeat(40), ['src/search.ts'])));
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('独立 CLI 输出 mergeBase 与可转义文本行', () => {
    const fixture = buildFixture();
    try {
      const run = spawnSync(process.execPath, [MODULE_PATH, fixture.baseTip, fixture.head, 'src/search.ts'], {
        cwd: fixture.root,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain(fixture.fork);
      expect(run.stdout).toContain('fetchResults');
      expect(run.stdout).not.toContain('<script>');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
