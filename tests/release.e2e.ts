import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

import {
  DEFAULT_PACKAGE_NAME,
  DEFAULT_TAG,
  DEFAULT_VERSION,
  FULL_SHA_A,
  FULL_SHA_B,
  createMockPublishedWorld,
  createTarballFixture,
  createTempGitRepo,
  makeTempDir,
  removeTempDir,
  runOrThrow,
  sha256Hex,
} from './support/release-helpers.ts';
import { download, installCommands, manifest, preparePreflight, queries, registry, runPublishCli, token } from './support/release-e2e.ts';
import { runIsolatedInstallBoundary } from './release/install-boundary.ts';
import { runPublishedVerificationChecks } from './release/published-verification.ts';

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

  test('核验允许旧版和同版清单，校验发布包摘要，标签、latest 或资产错误时不写摘要', () => {
    runPublishedVerificationChecks();
  });

  test('隔离安装前清除旧包，向宿主传递新包、网络夹具、仓库和日志路径', () => {
    runIsolatedInstallBoundary();
  });
});

test.describe('release recovery and verification', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('verify-published CLI accepts checkout version 0.6.0, waits for delayed npm latest and rejects stale visibility or changed tarballs', async () => {
    const root = makeTempDir('release-cli-verify-');
    try {
      const tarballPath = createTarballFixture(root, 'fixture.tgz');
      const tarballBuffer = readFileSync(tarballPath);
      const tagUrl = 'https://api.github.com/repos/qikairo7/dsh-reach/git/ref/tags/v0.6.1';
      const releaseUrl = 'https://api.github.com/repos/qikairo7/dsh-reach/releases/tags/v0.6.1';
      const tarballAssetUrl = 'https://api.github.com/repos/qikairo7/dsh-reach/releases/assets/101';
      const checksumsAssetUrl = 'https://api.github.com/repos/qikairo7/dsh-reach/releases/assets/102';
      const npmMetadataUrl = `https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}`;
      const npmTarballUrl = 'https://registry.npmjs.org/@qikairo7/dsh-reach/-/dsh-reach-0.6.1.tgz';
      const urls = [tagUrl, releaseUrl, tarballAssetUrl, checksumsAssetUrl, npmMetadataUrl, npmTarballUrl];
      type RouteReply = { status: number; bodyBase64: string; contentType: string };
      async function captureRoute(world: ReturnType<typeof createMockPublishedWorld>, url: string): Promise<RouteReply> {
        const response = await world.fetchImpl(new URL(url), { method: 'GET' });
        return {
          status: response.status,
          bodyBase64: Buffer.from(await response.arrayBuffer()).toString('base64'),
          contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        };
      }
      async function writeRoutes(
        name: string,
        world: ReturnType<typeof createMockPublishedWorld>,
        overrides: Record<string, readonly RouteReply[]> = {},
      ) {
        const routes: Record<string, RouteReply | readonly RouteReply[]> = {};
        for (const url of urls) routes[url] = overrides[url] ?? (await captureRoute(world, url));
        const specPath = join(root, `routes-${name}.json`);
        writeFileSync(specPath, JSON.stringify(routes));
        return specPath;
      }
      const goodRoutes = await writeRoutes('good', createMockPublishedWorld(tarballBuffer));
      const wrongLatestRoutes = await writeRoutes('wrong-latest', createMockPublishedWorld(tarballBuffer, { npmLatest: '0.6.0' }));
      const missingAssetsRoutes = await writeRoutes(
        'missing-assets',
        createMockPublishedWorld(tarballBuffer, { omitAssets: ['SHA256SUMS'] }),
      );
      const delayedWorld = createMockPublishedWorld(tarballBuffer, { npmLatest: '0.6.0' });
      const delayedOldNpm = await captureRoute(delayedWorld, npmMetadataUrl);
      delayedWorld.npmLatest = DEFAULT_VERSION;
      const delayedNewNpm = await captureRoute(delayedWorld, npmMetadataUrl);
      const delayedRoutes = await writeRoutes('delayed-latest', delayedWorld, {
        [npmMetadataUrl]: [delayedOldNpm, delayedOldNpm, delayedOldNpm, delayedOldNpm, delayedOldNpm, delayedOldNpm, delayedNewNpm],
      });
      const changedWorld = createMockPublishedWorld(Buffer.from(tarballBuffer));
      changedWorld.tarball.fill(0);
      const changedTarballRoutes = await writeRoutes('changed-tarball', changedWorld);
      writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version: '0.6.0' }, null, 2)}\n`);
      const scriptPath = resolve(fileURLToPath(new URL('../scripts/verify-published.ts', import.meta.url)));
      const scriptUrl = pathToFileURL(scriptPath).href;
      const requestLog = join(root, 'requests.log');
      const timerLog = join(root, 'timers.log');
      const bootstrap = [
        "import { appendFileSync, readFileSync } from 'node:fs';",
        'const routes = JSON.parse(readFileSync(process.env.MOCK_ROUTES, "utf8"));',
        'const timer = globalThis.setTimeout;',
        'const realNow = Date.now.bind(Date);',
        'let elapsed = 0;',
        'Date.now = () => realNow() + elapsed;',
        'globalThis.setTimeout = (fn, ms, ...args) => {',
        '  const delay = Number(ms);',
        '  if (Number.isFinite(delay) && delay > 0) {',
        '    appendFileSync(process.env.MOCK_TIMER_LOG, String(delay) + "\\n");',
        '    elapsed += delay;',
        '  }',
        '  return timer(fn, 0, ...args);',
        '};',
        'const counts = new Map();',
        'globalThis.fetch = async (input) => {',
        '  const key = input instanceof URL ? input.href : String(input);',
        '  appendFileSync(process.env.MOCK_REQUEST_LOG, key + "\\n");',
        '  const entry = routes[key];',
        '  if (!entry) return new Response("missing mock route: " + key, { status: 404 });',
        '  const reply = Array.isArray(entry) ? entry[Math.min(counts.get(key) ?? 0, entry.length - 1)] : entry;',
        '  if (Array.isArray(entry)) counts.set(key, (counts.get(key) ?? 0) + 1);',
        '  return new Response(Buffer.from(reply.bodyBase64, "base64"), { status: reply.status, headers: { "content-type": reply.contentType } });',
        '};',
        'process.argv = [process.execPath, process.env.TARGET_SCRIPT_PATH, ...JSON.parse(process.env.TARGET_CLI_ARGS)];',
        'await import(process.env.TARGET_SCRIPT_URL);',
        'await new Promise((resolvePromise) => timer(resolvePromise, 100));',
      ].join('\n');
      const bootstrapPath = join(root, 'bootstrap.mjs');
      writeFileSync(bootstrapPath, bootstrap);

      const readLog = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean);
      const routeRequests = (url: string) => readLog(requestLog).filter((entry) => entry === url).length;
      const readWaits = () => readLog(timerLog).map(Number);
      const runCli = (sha: string, specPath: string) => {
        writeFileSync(requestLog, '');
        writeFileSync(timerLog, '');
        return spawnSync(process.execPath, [bootstrapPath], {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '',
            MOCK_ROUTES: specPath,
            MOCK_REQUEST_LOG: requestLog,
            MOCK_TIMER_LOG: timerLog,
            TARGET_SCRIPT_URL: scriptUrl,
            TARGET_SCRIPT_PATH: scriptPath,
            TARGET_CLI_ARGS: JSON.stringify(['qikairo7/dsh-reach', DEFAULT_TAG, sha, DEFAULT_VERSION]),
          },
          timeout: 30_000,
        });
      };

      const good = runCli(FULL_SHA_A, goodRoutes);
      expect(good.status).toBe(0);
      expect(good.stdout).toContain('published verification ok');
      expect(good.stdout).toContain(`sha256=${sha256Hex(tarballBuffer)} npm=${DEFAULT_VERSION}`);

      const bad = runCli(FULL_SHA_B, goodRoutes);
      expect(bad.status).not.toBe(0);
      expect(bad.stderr).toContain('GitHub tag does not point at the exact published commit');
      expect(bad.stderr.includes('package.json version')).toBe(false);

      const wrongLatest = runCli(FULL_SHA_A, wrongLatestRoutes);
      expect(wrongLatest.status).toBe(1);
      expect(wrongLatest.stderr).toContain('npm latest does not match 0.6.1 after 12 attempts');
      expect(wrongLatest.stdout).not.toContain('published verification ok');
      expect(routeRequests(tagUrl)).toBe(12);
      expect(routeRequests(npmMetadataUrl)).toBe(12);
      expect(routeRequests(releaseUrl)).toBe(0);
      expect(routeRequests(npmTarballUrl)).toBe(0);
      const retryWaits = readWaits();
      expect(retryWaits).toHaveLength(routeRequests(tagUrl) - 1);
      expect(retryWaits.every((delay) => Number.isSafeInteger(delay) && delay > 0)).toBe(true);
      const retryWaitTotalMs = retryWaits.reduce((total, delay) => total + delay, 0);
      if (retryWaitTotalMs > 600_000) throw new Error('published verification retry waits exceed the 10-minute budget');

      const missingAssets = runCli(FULL_SHA_A, missingAssetsRoutes);
      expect(missingAssets.status).toBe(1);
      expect(missingAssets.stderr).toContain('GitHub release asset SHA256SUMS is not visible yet after 12 attempts');
      expect(missingAssets.stdout).not.toContain('published verification ok');

      const delayed = runCli(FULL_SHA_A, delayedRoutes);
      expect(delayed.status, delayed.stderr).toBe(0);
      expect(delayed.stdout).toContain('published verification ok');
      expect(delayed.stdout).toContain(`sha256=${sha256Hex(tarballBuffer)} npm=${DEFAULT_VERSION}`);
      expect(routeRequests(tagUrl)).toBe(7);
      expect(routeRequests(npmMetadataUrl)).toBe(7);
      expect(routeRequests(releaseUrl)).toBe(1);
      expect(routeRequests(checksumsAssetUrl)).toBe(1);
      expect(routeRequests(tarballAssetUrl)).toBe(1);
      expect(routeRequests(npmTarballUrl)).toBe(1);
      const delayedWaits = readWaits();
      expect(delayedWaits).toHaveLength(routeRequests(tagUrl) - 1);
      expect(delayedWaits.every((delay) => Number.isSafeInteger(delay) && delay > 0)).toBe(true);
      const delayedWaitTotalMs = delayedWaits.reduce((total, delay) => total + delay, 0);
      if (delayedWaitTotalMs > 600_000) throw new Error('delayed published verification waits exceed the 10-minute budget');

      const changed = runCli(FULL_SHA_A, changedTarballRoutes);
      expect(changed.status).toBe(1);
      expect(changed.stderr).toContain('GitHub release tarball digest does not match SHA256SUMS');
      expect(changed.stdout).toBe('');
      expect(routeRequests(tagUrl)).toBe(1);
      expect(routeRequests(npmMetadataUrl)).toBe(1);
      expect(routeRequests(releaseUrl)).toBe(1);
      expect(routeRequests(checksumsAssetUrl)).toBe(1);
      expect(routeRequests(tarballAssetUrl)).toBe(0);
      expect(routeRequests(npmTarballUrl)).toBe(0);
      expect(readWaits()).toEqual([]);
    } finally {
      removeTempDir(root);
    }
  });

  test('prepare-version CLI synchronizes package.json and bilingual README versions before packing', () => {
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
