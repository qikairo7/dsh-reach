import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { runCli, runNode } from './support/e2e-fixture.ts';

const workspaceScript = resolve(import.meta.dirname, '../scripts/workspace-state.ts');
const digestPattern = /^[a-f0-9]{64}$/u;
const generated = ['tmp', 'logs', 'dist', 'coverage', '.e2e', 'node_modules/pkg', 'pack'];

function digest(root: string, outputs: string[] = [], label = '') {
  const result = runNode(workspaceScript, ['digest', ...outputs.flatMap((output) => ['--exclude-output', output])], root);
  expect(result.code, `${label} ${result.stderr}`).toBe(0);
  const value = result.stdout.trim();
  expect(value, label).toMatch(digestPattern);
  expect(result.stdout).not.toContain('synthetic');
  return value;
}

function expectChanged(root: string, previous: string, label: string, outputs: string[] = []): string {
  const current = digest(root, outputs, label);
  expect(current, `${label} previous=${previous} current=${current} cwdEntries=${readdirSync(root).join(',')}`).not.toBe(previous);
  return current;
}

function git(root: string, args: string[]) {
  const result = runCli('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], root);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.trim();
}

function writeGenerated(root: string) {
  for (const dir of generated) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'artifact.txt'), 'generated\n');
  }
}

function writeNestedSources(root: string) {
  mkdirSync(join(root, 'src/logs'), { recursive: true });
  mkdirSync(join(root, 'src/tmp'), { recursive: true });
  mkdirSync(join(root, 'src/dist'), { recursive: true });
  writeFileSync(join(root, 'src/app.ts'), 'export const value = 1;\n');
  writeFileSync(join(root, 'src/logs/keep.ts'), 'export const nested = 1;\n');
  writeFileSync(join(root, 'src/tmp/cache.txt'), 'nested\n');
  writeFileSync(join(root, 'src/dist/out.txt'), 'nested\n');
}

function makeGitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'workspace-state-git-'));
  writeFileSync(join(root, '.gitignore'), '/.env\n/.env.*\nlogs/\ntmp/\ndist/\ncoverage/\n.e2e/*\nnode_modules/\npack/\n');
  writeNestedSources(root);
  writeGenerated(root);
  git(root, ['init', '-q']);
  git(root, ['add', '-A']);
  git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--no-verify', '-m', 'fixture']);
  return root;
}

function makePlainFixture() {
  const root = mkdtempSync(join(tmpdir(), 'workspace-state-plain-'));
  writeNestedSources(root);
  mkdirSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeGenerated(root);
  return root;
}

function envInputs(root: string, baseline: string) {
  const envFile = join(root, '.env');
  writeFileSync(envFile, 'TYPESAFE_AI_API_KEY=synthetic-one\n');
  const withEnv = digest(root);
  expect(withEnv, 'env-one previous=' + baseline + ' current=' + withEnv).not.toBe(baseline);
  writeFileSync(envFile, 'TYPESAFE_AI_API_KEY=synthetic-two\n');
  const changedEnv = digest(root);
  expect(changedEnv, 'env-two').not.toBe(withEnv);
  const localFile = join(root, '.env.e2e.local');
  writeFileSync(localFile, 'E2E_MAGPIE_PORT=1\n');
  const withLocal = digest(root);
  expect(withLocal, 'local-one').not.toBe(changedEnv);
  writeFileSync(localFile, 'E2E_MAGPIE_PORT=2\n');
  expect(digest(root), 'local-two').not.toBe(withLocal);
  return { envFile, localFile };
}

function rejectEnvSymlink(root: string, name: string) {
  const target = join(root, 'synthetic-env-target');
  if (process.platform === 'win32') {
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'secret.txt'), 'synthetic-secret\n');
    symlinkSync(target, join(root, name), 'junction');
  } else {
    writeFileSync(target, 'synthetic-secret\n');
    symlinkSync(target, join(root, name), 'file');
  }
  try {
    const result = runNode(workspaceScript, ['digest'], root);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('symlink');
    expect(result.stderr + result.stdout).not.toContain('synthetic-secret');
  } finally {
    rmSync(join(root, name), { force: true });
    rmSync(target, { recursive: true, force: true });
  }
}

function nestedSource(root: string, baseline: string) {
  const keep = join(root, 'src/logs/keep.ts');
  const original = readFileSync(keep, 'utf8');
  writeFileSync(keep, 'export const nested = 2;\n');
  expect(digest(root), 'nestedSource keep.ts modified').not.toBe(baseline);
  writeFileSync(keep, original);
  expect(digest(root)).toBe(baseline);
  for (const [file, content] of [
    ['src/tmp/cache.txt', 'changed\n'],
    ['src/dist/out.txt', 'changed\n'],
  ] as const) {
    const path = join(root, file);
    const saved = readFileSync(path, 'utf8');
    writeFileSync(path, content);
    expect(digest(root), `nestedSource file modified: ${file}`).not.toBe(baseline);
    writeFileSync(path, saved);
    expect(digest(root)).toBe(baseline);
  }
  const added = join(root, 'src/logs/added.ts');
  writeFileSync(added, 'export const added = true;\n');
  expect(digest(root), 'nestedSource added.ts created').not.toBe(baseline);
  rmSync(added);
  expect(digest(root)).toBe(baseline);
}

function excludedOutput(root: string, baseline: string) {
  const out = join(root, 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'report.txt'), 'one\n');
  const withOut = digest(root);
  expect(withOut, `excludedOutput withOut previous=${baseline} current=${withOut}`).not.toBe(baseline);
  expect(digest(root, ['out'])).toBe(baseline);
  writeFileSync(join(out, 'report.txt'), 'two\n');
  expect(digest(root, ['out'])).toBe(baseline);
  expect(digest(root), 'excludedOutput withOut modified').not.toBe(withOut);
  rmSync(out, { recursive: true, force: true });
  expect(digest(root)).toBe(baseline);
}

function symlinkInput(root: string, baseline: string) {
  let previous = baseline;
  const targetA = join(root, 'targets/a');
  const targetB = join(root, 'targets/b');
  mkdirSync(targetA, { recursive: true });
  mkdirSync(targetB, { recursive: true });
  writeFileSync(join(targetA, 'value.txt'), 'a\n');
  writeFileSync(join(targetB, 'value.txt'), 'b\n');
  const link = join(root, 'linked');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(targetA, link, type);
  const linked = digest(root);
  expect(linked, `symlinkInput linked previous=${baseline} current=${linked}`).not.toBe(baseline);
  previous = linked;
  rmSync(link);
  symlinkSync(targetB, link, type);
  const repointed = digest(root);
  expect(repointed, 'repoint').not.toBe(linked);
  previous = repointed;
  rmSync(link);
  const withoutLinks = digest(root);
  expect(withoutLinks, 'withoutLinks').not.toBe(repointed);
  const ignoredLink = join(root, 'src', 'ignored-target');
  const ignoredTarget = join(root, 'tmp', 'linked-input');
  mkdirSync(ignoredTarget, { recursive: true });
  writeFileSync(join(ignoredTarget, 'value.txt'), 'one\n');
  symlinkSync(ignoredTarget, ignoredLink, type);
  const linkedInput = digest(root);
  expect(linkedInput, 'ignoredLink').not.toBe(previous);
  writeFileSync(join(ignoredTarget, 'value.txt'), 'two\n');
  expect(digest(root), 'ignoredTargetContent changed').not.toBe(linkedInput);
  writeFileSync(join(ignoredTarget, 'value.txt'), 'one\n');
  expect(digest(root)).toBe(linkedInput);
  rmSync(ignoredLink);
  rmSync(join(root, 'targets'), { recursive: true, force: true });
  const withoutIgnored = digest(root);
  expect(withoutIgnored).toBe(baseline);
  rmSync(ignoredTarget, { recursive: true, force: true });
  expect(digest(root)).toBe(withoutIgnored);
}

test.describe('工作树输入摘要', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('公开 CLI 在 Git 工作树中纳入根级 ignored 配置并忽略根级生成目录', () => {
    const root = makeGitFixture();
    try {
      const baseline = digest(root);
      writeFileSync(join(root, 'tmp', 'artifact.txt'), 'changed\n');
      writeFileSync(join(root, 'logs', 'new.txt'), 'generated\n');
      writeFileSync(join(root, 'dist', 'new.txt'), 'generated\n');
      writeFileSync(join(root, 'coverage', 'new.txt'), 'generated\n');
      writeFileSync(join(root, '.e2e', 'run.json'), '{}\n');
      writeFileSync(join(root, 'node_modules', 'pkg', 'nested.js'), 'module\n');
      writeFileSync(join(root, 'pack', 'new.tgz'), 'generated\n');
      expect(digest(root)).toBe(baseline);
      const { envFile, localFile } = envInputs(root, baseline);
      expect(git(root, ['status', '--porcelain'])).toBe('');
      rmSync(envFile);
      rmSync(localFile);
      expect(digest(root)).toBe(baseline);
      rejectEnvSymlink(root, '.env');
      rejectEnvSymlink(root, '.env.e2e.local');
      expect(digest(root)).toBe(baseline);
      nestedSource(root, baseline);
      const app = join(root, 'src/app.ts');
      writeFileSync(app, 'export const value = 2;\n');
      const modified = digest(root);
      expect(modified).not.toBe(baseline);
      git(root, ['add', 'src/app.ts']);
      writeFileSync(app, 'export const value = 1;\n');
      const staged = digest(root);
      expect(staged).not.toBe(baseline);
      expect(staged).not.toBe(modified);
      git(root, ['reset', '-q', '--', 'src/app.ts']);
      expect(digest(root)).toBe(baseline);
      rmSync(app);
      expect(digest(root), 'removed untracked src/app.ts').not.toBe(baseline);
      writeFileSync(app, 'export const value = 1;\n');
      expect(digest(root)).toBe(baseline);
      excludedOutput(root, baseline);
      symlinkInput(root, baseline);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });

  test('公开 CLI 在非 Git 工作树中保留嵌套源目录并仅忽略根级生成目录', () => {
    const root = makePlainFixture();
    try {
      const baseline = digest(root);
      writeFileSync(join(root, 'tmp', 'artifact.txt'), 'changed\n');
      writeFileSync(join(root, 'logs', 'new.txt'), 'generated\n');
      writeFileSync(join(root, 'dist', 'new.txt'), 'generated\n');
      writeFileSync(join(root, 'coverage', 'new.txt'), 'generated\n');
      writeFileSync(join(root, '.e2e', 'run.json'), '{}\n');
      writeFileSync(join(root, 'node_modules', 'pkg', 'nested.js'), 'module\n');
      writeFileSync(join(root, 'pack', 'new.tgz'), 'generated\n');
      writeFileSync(join(root, '.git', 'config'), 'ignored\n');
      expect(digest(root)).toBe(baseline);
      mkdirSync(join(root, 'src/node_modules/pkg'), { recursive: true });
      writeFileSync(join(root, 'src/node_modules/pkg/index.js'), 'module\n');
      mkdirSync(join(root, 'src/.git'), { recursive: true });
      writeFileSync(join(root, 'src/.git', 'config'), 'ignored\n');
      expect(digest(root)).toBe(baseline);
      const { envFile, localFile } = envInputs(root, baseline);
      rmSync(envFile);
      rmSync(localFile);
      expect(digest(root)).toBe(baseline);
      rejectEnvSymlink(root, '.env');
      rejectEnvSymlink(root, '.env.e2e.local');
      expect(digest(root)).toBe(baseline);
      nestedSource(root, baseline);
      const app = join(root, 'src/app.ts');
      rmSync(app);
      expectChanged(root, baseline, 'non-git-step');
      writeFileSync(app, 'export const value = 1;\n');
      expect(digest(root)).toBe(baseline);
      excludedOutput(root, baseline);
      symlinkInput(root, baseline);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });

  test('Git 工作树在未锚定 ignore 下纳入未跟踪嵌套源码的新增和修改', () => {
    const root = makeGitFixture();
    try {
      expect(git(root, ['check-ignore', 'src/logs/keep.ts'])).toContain('src/logs/keep.ts');
      const baseline = digest(root);
      const keep = join(root, 'src/logs/keep.ts');
      const original = readFileSync(keep, 'utf8');
      writeFileSync(keep, 'export const nested = 2;\n');
      expect(digest(root), 'added untracked nested source file').not.toBe(baseline);
      writeFileSync(keep, original);
      expect(digest(root)).toBe(baseline);
      const added = join(root, 'src/logs/added.ts');
      writeFileSync(added, 'export const added = true;\n');
      const addedDigest = digest(root);
      expect(addedDigest).not.toBe(baseline);
      writeFileSync(added, 'export const added = false;\n');
      expect(digest(root)).not.toBe(addedDigest);
      rmSync(added);
      expect(digest(root)).toBe(baseline);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });

  test('公开 CLI 仅输出摘要且无工作树副作用', () => {
    const root = makePlainFixture();
    try {
      const before = readdirSync(root, { recursive: true }).map(String).sort();
      const result = runNode(workspaceScript, ['digest'], root);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.stdout).toMatch(/^[a-f0-9]{64}\r?\n$/u);
      expect(readdirSync(root, { recursive: true }).map(String).sort()).toEqual(before);
      expect(runNode(workspaceScript, ['digest', '--exclude-output'], root).code).not.toBe(0);
      expect(runNode(workspaceScript, ['digest', 'extra'], root).code).not.toBe(0);
      expect(runNode(workspaceScript, ['unknown'], root).code).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });
});
