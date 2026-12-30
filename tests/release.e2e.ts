import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'e2e';

import {
  DEFAULT_PACKAGE_NAME,
  DEFAULT_TAG,
  FULL_SHA_B,
  createTarballFixture,
  createTempGitRepo,
  makeTempDir,
  removeTempDir,
  runOrThrow,
} from './support/release-helpers.ts';
import { download, installCommands, manifest, preparePreflight, queries, registry, runPublishCli, token } from './support/release-e2e.ts';
import { runIsolatedInstallBoundary } from './release/install-boundary.ts';
import { runPublishedRetryChecks, runPublishedVerificationChecks } from './release/published-verification.ts';

test.describe('离线发布命令', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('按最近稳定标签计算版本，拒绝清单越界；非发布输入只生成 dry-run，试运行和重跑均不修改标签', () => {
    test.setTimeout(90_000);
    const { dir, headSha } = createTempGitRepo();
    try {
      installCommands(dir);
      const plan = (input: string) => runPublishCli(dir, ['plan', 'latest', headSha, 'workflow_dispatch', input]);
      function checkPlan(input: string, action: string) {
        const result = plan(input);
        expect(result.status, result.stderr).toBe(0);
        expect(result.calls).toEqual([]);
        const lines = result.stdout.split(/\r?\n/u);
        for (const field of ['prev=v0.6.0', 'version=0.6.1', 'tag=v0.6.1', 'sha=' + headSha, 'commit_count=1', 'action=' + action]) {
          expect(lines).toContain(field);
        }
      }
      checkPlan('true', 'release');
      checkPlan('false', 'dry-run');
      expect(runOrThrow('git', ['tag', '--list'], dir).trim()).toBe('v0.6.0');
      for (const [version, reason] of [
        ['0.5.9', '低于最近稳定 tag'],
        ['0.6.2', '高于计划版本'],
      ]) {
        manifest(dir, version);
        const rejected = plan('true');
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(reason);
        expect(rejected.calls).toEqual([]);
      }
      manifest(dir, '0.6.1');
      checkPlan('true', 'release');
      runOrThrow('git', ['tag', DEFAULT_TAG, headSha], dir);
      checkPlan('true', 'release');
      expect(runOrThrow('git', ['rev-parse', DEFAULT_TAG], dir).trim()).toBe(headSha);
    } finally {
      removeTempDir(dir);
    }
  });

  test('凭据预检只调用一次 whoami，拒绝鉴权错误和异常退出，输出不泄露令牌', () => {
    const dir = makeTempDir();
    try {
      installCommands(dir);
      for (const [status, code] of [
        ['1', 'E401'],
        ['1', 'E403'],
        ['2', ''],
        ['0', ''],
      ]) {
        const result = runPublishCli(dir, ['auth-check'], {
          AUTH_STATUS: status,
          AUTH_CODE: code,
          [status === '0' ? 'NPM_TOKEN' : 'NODE_AUTH_TOKEN']: token,
        });
        expect(result.calls).toEqual(['whoami --registry=' + registry]);
        expect(result.stdout + result.stderr).not.toContain(token);
        expect(result.stdout + result.stderr).not.toContain('npm_testSuperSecretToken');
        if (status === '0') {
          expect(result.status).toBe(0);
          expect(result.stdout.trim()).toBe('npm auth ok: fixture-user');
        } else {
          expect(result.status).toBe(1);
          expect(result.stderr).toContain('npm 凭据预检未通过');
          expect(result.stderr).toContain(code || '退出码 2');
        }
      }
    } finally {
      removeTempDir(dir);
    }
  });

  test('预检区分首次发布、仅恢复 GitHub 和已完成，按远端状态限制下载次数', () => {
    test.setTimeout(180_000);
    const repo = createTempGitRepo();
    try {
      const { dir, headSha } = repo;
      const preflight = preparePreflight(repo);
      const same = createTarballFixture(dir, 'same.tgz');
      const remote = createTarballFixture(dir, 'registry.tgz', {
        manifestExtra: { _resolved: registry + '/x.tgz', gitHead: FULL_SHA_B, _npmUser: 'npm' },
      });
      for (const [tag, release, githubReady] of [
        ['', 'absent', false],
        ['', 'partial', false],
        ['', 'complete', false],
        [headSha, 'absent', false],
        [headSha, 'partial', false],
        [headSha, 'complete', true],
      ] as const) {
        for (const npm of [false, true]) {
          const tarball = release === 'complete' ? remote : same;
          const result = preflight(tag, release, npm ? tarball : '');
          const resume = githubReady ? 'already-published' : 'resume-github-only';
          const action = npm ? resume : 'publish-npm-then-github';
          expect(result.status, result.stderr).toBe(0);
          expect(result.calls).toEqual(npm ? [...queries, download] : queries);
          const lines = result.stdout.split(/\r?\n/u);
          for (const field of [
            'preflight=ok',
            'sha=' + headSha,
            'recovery_action=' + action,
            'publish_npm=' + String(!npm),
            'tag_and_release=' + String(!githubReady),
            'github_tag=' + (tag ? 'present' : 'absent'),
            'github_release=' + (release === 'absent' ? 'absent' : 'present'),
            'npm_target=' + (npm ? 'present' : 'absent'),
          ])
            expect(lines).toContain(field);
        }
      }
      expect(runOrThrow('git', ['tag', '--list'], dir).trim()).toBe('v0.6.0');
    } finally {
      removeTempDir(repo.dir);
    }
  });

  test('npm 状态无法确认时预检失败关闭，不下载、不输出恢复动作或修改 tag', () => {
    test.setTimeout(120_000);
    const repo = createTempGitRepo();
    try {
      const { dir, headSha } = repo;
      const preflight = preparePreflight(repo);
      const tarball = createTarballFixture(dir, 'published.tgz');
      for (const [status, stdout, stderr, reason] of [
        ['2', '', 'E503', '无法确认 npm @qikairo7/dsh-reach@0.6.1 状态（退出码 2）'],
        ['0', '"0.6.0"', '', 'npm 查询 @qikairo7/dsh-reach@0.6.1 返回异常结果'],
      ] as const) {
        const rejected = preflight(headSha, 'complete', tarball, {
          NPM_VIEW_STATUS: status,
          NPM_VIEW_STDOUT: stdout,
          NPM_VIEW_STDERR: stderr,
        });
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(reason);
        expect(rejected.stdout).not.toContain('recovery_action=');
        expect(rejected.calls).toEqual(queries);
        expect(runOrThrow('git', ['tag', '--list'], dir).trim()).toBe('v0.6.0');
      }
    } finally {
      removeTempDir(repo.dir);
    }
  });

  test('包内任一文件内容或清单变化、下载失败、标签冲突和提交不符均阻止恢复', () => {
    test.setTimeout(120_000);
    const repo = createTempGitRepo();
    try {
      const { dir, headSha, baseSha } = repo;
      const preflight = preparePreflight(repo);
      for (const [tarball, reason] of [
        [createTarballFixture(dir, 'byte.tgz', { distContent: 'export const value = 2;\n' }), 'package/dist/index.js'],
        [
          createTarballFixture(dir, 'extra.tgz', { extraFiles: { 'dist/extra.js': 'export const extra = true;\n' } }),
          'package/dist/extra.js',
        ],
        [createTarballFixture(dir, 'manifest.tgz', { manifestExtra: { description: 'changed' } }), 'package/package.json'],
        [createTarballFixture(dir, 'readme.tgz', { extraFiles: { 'README.md': 'changed' } }), 'package/README.md'],
        ['unavailable', '无法从 npm 拉取'],
      ]) {
        const rejected = preflight(headSha, 'complete', tarball);
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain('npm 目标版本内容与本地 tarball 比对失败');
        expect(rejected.stderr).toContain(reason);
        expect(rejected.stdout).not.toContain('recovery_action=');
        expect(rejected.calls).toEqual([...queries, download]);
      }
      const conflict = preflight(baseSha, 'complete', 'unavailable');
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain('远端 tag v0.6.1 已存在但指向 ' + baseSha);
      expect(conflict.stderr).toContain('拒绝继续');
      expect(conflict.calls).toEqual(queries);
      const move = runPublishCli(dir, ['tag', DEFAULT_TAG, headSha], { BASELINE: baseSha, REMOTE_TAG: baseSha });
      expect(move.status).toBe(1);
      expect(move.stderr).toContain('拒绝改 tag');
      expect(move.calls).toEqual([]);
      expect(runOrThrow('git', ['tag', '--list'], dir).trim()).toBe('v0.6.0');
      const notes = join(dir, 'notes', 'engineering-changelog.json');
      writeFileSync(notes, readFileSync(notes, 'utf8').replaceAll(headSha, baseSha));
      const wrongCommit = preflight('', 'absent', '');
      expect(wrongCommit.status).toBe(1);
      expect(wrongCommit.stderr).toContain('engineering-changelog.json sha 与实际提交不一致');
      expect(wrongCommit.calls).toEqual([]);
    } finally {
      removeTempDir(repo.dir);
    }
  });

  test('核验允许旧版和同版清单，校验发布包摘要，标签或资产错误时不写摘要', () => {
    runPublishedVerificationChecks();
  });

  test('隔离安装前清除旧包，向宿主传递新包、网络夹具、仓库和日志路径', { tags: ['good'] }, () => {
    runIsolatedInstallBoundary();
  });
});

test.describe('release recovery and verification', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('发布核验等待 npm 最新版本可见，拒绝超出重试预算或摘要不符的制品', () => {
    runPublishedRetryChecks();
  });

  test('prepare-version CLI synchronizes package.json and bilingual README versions before packing', { tags: ['good'] }, () => {
    const root = makeTempDir('release-prepare-version-');
    try {
      writeFileSync(
        join(root, 'package.json'),
        `${JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version: '0.6.1', files: ['dist'], main: 'dist/index.js' }, null, 2)}\n`,
      );
      writeFileSync(join(root, 'README.md'), '# 标题\n\n当前版本：v0.6.1\n\n正文 v0.6.1 保留。\n');
      writeFileSync(join(root, 'README.en.md'), '# Title\n\nCurrent version: v0.6.1\n\nBody v0.6.1 stays.\n');
      writeFileSync(join(root, '.npmignore'), '');
      const scriptPath = resolve(fileURLToPath(new URL('../scripts/publish-release.ts', import.meta.url)));
      const targetVersion = '0.7.2';
      const run = spawnSync(process.execPath, [scriptPath, 'prepare-version', targetVersion], { cwd: root, encoding: 'utf8' });
      expect(run.status).toBe(0);

      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
      expect(manifest.version).toBe(targetVersion);
      expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe(`# 标题\n\n当前版本：v${targetVersion}\n\n正文 v0.6.1 保留。\n`);
      expect(readFileSync(join(root, 'README.en.md'), 'utf8')).toBe(
        `# Title\n\nCurrent version: v${targetVersion}\n\nBody v0.6.1 stays.\n`,
      );

      const packDir = join(root, 'packed');
      mkdirSync(packDir, { recursive: true });
      const packArgs = ['pack', '--ignore-scripts', '--pack-destination', packDir];
      const pack =
        process.platform === 'win32'
          ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm', ...packArgs], {
              cwd: root,
              encoding: 'utf8',
              windowsHide: true,
            })
          : spawnSync('npm', packArgs, { cwd: root, encoding: 'utf8', windowsHide: true });
      expect(pack.status).toBe(0);
      const tgz = join(packDir, `${DEFAULT_PACKAGE_NAME.replace('@', '').replace('/', '-')}-${targetVersion}.tgz`);
      const extractDir = join(root, 'extracted');
      mkdirSync(extractDir, { recursive: true });
      runOrThrow('tar', ['-xzf', tgz, '-C', extractDir], root);
      const pkgRoot = join(extractDir, 'package');
      const packedManifest = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { version: string };
      expect(packedManifest.version).toBe(targetVersion);
      expect(readFileSync(join(pkgRoot, 'README.md'), 'utf8')).toContain(`当前版本：v${targetVersion}`);
      expect(readFileSync(join(pkgRoot, 'README.en.md'), 'utf8')).toContain(`Current version: v${targetVersion}`);

      const invalid = spawnSync(process.execPath, [scriptPath, 'prepare-version', 'bad-version'], {
        cwd: root,
        encoding: 'utf8',
      });
      expect(invalid.status).toBe(1);
      expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).toBe(targetVersion);
    } finally {
      removeTempDir(root);
    }
  });
});
