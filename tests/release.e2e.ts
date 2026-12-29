import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

import {
  DEFAULT_PACKAGE_NAME,
  DEFAULT_TAG,
  DEFAULT_VERSION,
  FULL_SHA_A,
  FULL_SHA_B,
  completeReleaseAssetNames,
  createMockPublishedWorld,
  createTarballFixture,
  createTempGitRepo,
  makeTempDir,
  removeTempDir,
  runOrThrow,
  sha1Hex,
  sha256Hex,
  sha512Integrity,
} from './support/release-helpers.ts';

const scripts = join(import.meta.dirname, '..', 'scripts');
const helpers = pathToFileURL(join(import.meta.dirname, 'support', 'release-helpers.ts')).href;
const registry = 'https://registry.npmjs.org';
const packageUrl = registry + '/' + DEFAULT_PACKAGE_NAME + '/-/dsh-reach-0.6.1.tgz';
const token = 'npm_testSuperSecretToken1234567890';

function manifest(dir: string, version: string) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version }));
}

function cli(dir: string, script: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, ['--import', './offline.mjs', join(scripts, script), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: dir,
      USERPROFILE: dir,
      TEMP: dir,
      TMP: dir,
      TMPDIR: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: 'file',
      npm_config_offline: 'true',
      ...env,
    },
  });
  if (result.error) throw result.error;
  return result;
}

function runPublishCli(dir: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const log = join(dir, 'commands.log');
  writeFileSync(log, '');
  const result = cli(dir, 'publish-release.ts', args, {
    npm_execpath: join(dir, 'npm.js'),
    RELEASE_ASSETS: JSON.stringify(completeReleaseAssetNames()),
    ...env,
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { ...result, calls };
}

function installCommands(dir: string) {
  writeFileSync(join(dir, 'npm.js'), 'throw new Error("unexpected npm invocation");');
  writeFileSync(
    join(dir, 'offline.mjs'),
    `
import cp from 'node:child_process';
import { appendFileSync, copyFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
const env = process.env;
const real = cp.spawnSync;
const log = value => appendFileSync('commands.log', value + '\\n');
const reply = (stdout, status = 0, stderr = '') => ({ stdout, status, stderr });
const refuse = () => { log('unexpected'); throw new Error('unexpected external operation'); };
globalThis.fetch = refuse;
cp.spawnSync = (command, args, options) => {
  if (command === 'git' && args[0] === 'ls-remote') {
    const baseline = env.BASELINE + '\\trefs/tags/v0.6.0\\n';
    const target = env.REMOTE_TAG ? env.REMOTE_TAG + '\\trefs/tags/v0.6.1\\n' : '';
    return reply((args.length === 3 ? baseline : '') + target);
  }
  if (command === 'git' && (['rev-parse', 'rev-list', 'merge-base', 'for-each-ref', 'show', 'log'].includes(args[0]) ||
    (args[0] === 'tag' && args[1] === '--points-at') || (args[0] === 'remote' && args[1] === 'get-url'))) return real(command, args, options);
  if (command === 'tar' || (command === process.execPath && basename(args[0]) === 'release-notes.ts' && args[1] === 'generate')) {
    return real(command, args, options);
  }
  if (command === 'gh' && args.slice(0, 3).join(' ') === 'release view v0.6.1') {
    log('gh release view v0.6.1');
    if (env.RELEASE === 'absent') return reply('', 1, 'release not found');
    const names = JSON.parse(env.RELEASE_ASSETS);
    if (env.RELEASE === 'partial') names.splice(names.indexOf('SHA256SUMS'), 1);
    return reply(JSON.stringify({ tagName: 'v0.6.1', isDraft: false, isPrerelease: false, assets: names.map(name => ({ name })) }));
  }
  if (command !== process.execPath || args[0] !== env.npm_execpath) return refuse();
  const [action, ...rest] = args.slice(1);
  if (action === 'whoami') {
    const credential = env.NODE_AUTH_TOKEN || env.NPM_TOKEN;
    if (!credential || options.env.NODE_AUTH_TOKEN !== credential || args.some(value => value.includes(credential))) return refuse();
    log(args.slice(1).join(' '));
    if (env.AUTH_STATUS === '0') return reply('fixture-user\\n');
    return reply('', Number(env.AUTH_STATUS), 'npm error code ' + env.AUTH_CODE + '\\nhttps://registry.npmjs.org/:_authToken=' + credential + ' denied');
  }
  if (action === 'view') {
    log(args.slice(1).join(' '));
    if (env.NPM_VIEW_STATUS !== undefined) {
      return reply(env.NPM_VIEW_STDOUT ?? '', Number(env.NPM_VIEW_STATUS), env.NPM_VIEW_STDERR ?? '');
    }
    return env.TARBALL ? reply('"0.6.1"') : reply('', 1, 'E404');
  }
  if (action === 'pack' && rest[1] === '--pack-destination' && rest.includes('--ignore-scripts')) {
    log('pack ' + rest[0]);
    if (env.TARBALL === 'unavailable') return reply('', 1, 'offline');
    copyFileSync(env.TARBALL, join(rest[2], 'download.tgz'));
    return reply('download.tgz\\n');
  }
  return refuse();
};
syncBuiltinESMExports();
`,
  );
}

const queries = ['gh release view v0.6.1', 'view ' + DEFAULT_PACKAGE_NAME + '@0.6.1 version --json --registry=' + registry];
const download = 'pack ' + packageUrl;

function preparePreflight({ dir, baseSha, headSha }: ReturnType<typeof createTempGitRepo>) {
  installCommands(dir);
  manifest(dir, DEFAULT_VERSION);
  const notes = join(dir, 'notes');
  const generation = cli(dir, 'release-notes.ts', ['generate', 'v0.6.0', headSha, DEFAULT_VERSION, notes]);
  expect(generation.status, generation.stderr).toBe(0);
  const local = createTarballFixture(dir, 'local.tgz');
  runOrThrow('git', ['remote', 'add', 'origin', '.'], dir);
  return (tag: string, release: 'absent' | 'partial' | 'complete', tarball: string, env: NodeJS.ProcessEnv = {}) =>
    runPublishCli(dir, ['preflight', 'v0.6.0', headSha, DEFAULT_VERSION, notes, local], {
      BASELINE: baseSha,
      REMOTE_TAG: tag,
      RELEASE: release,
      TARBALL: tarball,
      ...env,
    });
}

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
    const dir = makeTempDir();
    try {
      const tarball = createTarballFixture(dir, 'published.tgz');
      const digest = sha256Hex(readFileSync(tarball));
      writeFileSync(
        join(dir, 'offline.mjs'),
        `
import { readFileSync, appendFileSync } from 'node:fs';
import { createMockPublishedWorld } from ${JSON.stringify(helpers)};
const world = createMockPublishedWorld(readFileSync(process.env.TARBALL), JSON.parse(process.env.REMOTE));
const originalFetch = world.fetchImpl;
const npmTarball = Buffer.from(process.env.NPM_TARBALL, 'base64');
world.fetchImpl = async (url, init) => {
  if (process.env.NPM_MODE === 'bytes' && url.href === ${JSON.stringify(packageUrl)}) {
    return new Response(new Uint8Array(npmTarball), { status: 200 });
  }
  const response = await originalFetch(url, init);
  if (process.env.NPM_MODE !== 'match' && url.href === ${JSON.stringify(`https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}`)}) {
    const body = await response.json();
    body.versions['0.6.1'].dist.integrity = process.env.NPM_INTEGRITY;
    body.versions['0.6.1'].dist.shasum = process.env.NPM_SHASUM;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return response;
};
const timer = globalThis.setTimeout;
globalThis.setTimeout = (fn, _delay, ...args) => timer(fn, 0, ...args);
globalThis.fetch = async (url, init) => {
  if (init.method !== 'GET') throw new Error('unexpected request');
  appendFileSync('requests.log', url.href + '\\n');
  return world.fetchImpl(url, init);
};
`,
      );
      const log = join(dir, 'requests.log');
      const output = join(dir, 'output');
      function verify(remote: Record<string, unknown>, npm: 'match' | 'bytes' | 'integrity' | 'shasum' = 'match') {
        writeFileSync(log, '');
        writeFileSync(output, '');
        const npmBytes = npm === 'bytes' ? Buffer.from('npm-only') : readFileSync(tarball);
        return cli(dir, 'verify-published.ts', [DEFAULT_PACKAGE_NAME.slice(1), DEFAULT_TAG, FULL_SHA_A, DEFAULT_VERSION], {
          TARBALL: tarball,
          REMOTE: JSON.stringify(remote),
          NPM_MODE: npm,
          NPM_TARBALL: npmBytes.toString('base64'),
          NPM_INTEGRITY: npm === 'integrity' ? sha512Integrity(Buffer.from('different-bytes')) : sha512Integrity(npmBytes),
          NPM_SHASUM: npm === 'shasum' ? '0'.repeat(40) : sha1Hex(npmBytes),
          GITHUB_OUTPUT: output,
        });
      }
      for (const version of ['0.6.0', '0.6.1']) {
        manifest(dir, version);
        const result = verify({});
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('published verification ok: ' + DEFAULT_PACKAGE_NAME + '@0.6.1 v0.6.1 -> ' + FULL_SHA_A);
        expect(result.stdout).toContain('sha256=' + digest + ' npm=0.6.1');
        expect(readFileSync(output, 'utf8')).toBe('artifact_digest=' + digest + '\n');
        const requests = readFileSync(log, 'utf8').trim().split('\n');
        expect(requests.length).toBe(6);
        expect(requests).toContain(packageUrl);
      }
      manifest(dir, '0.6.0');
      for (const [remote, reason, attempts] of [
        [{ tagSha: FULL_SHA_B }, 'GitHub tag does not point at the exact published commit', 1],
        [{ npmLatest: '0.6.0' }, 'npm latest does not match 0.6.1 after 12 attempts', 12],
        [{ omitAssets: ['SHA256SUMS'] }, 'GitHub release asset SHA256SUMS is not visible yet after 12 attempts', 12],
      ] as const) {
        const rejected = verify(remote);
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(reason);
        expect(rejected.stderr).not.toContain('package.json version');
        expect(readFileSync(output, 'utf8')).toBe('');
        const requests = readFileSync(log, 'utf8').split('\n');
        expect(requests.filter((url) => url.endsWith('/git/ref/tags/v0.6.1')).length).toBe(attempts);
        expect(requests).not.toContain(packageUrl);
      }
      for (const [npm, reason] of [
        ['bytes', 'npm tarball does not match the GitHub Release tarball'],
        ['integrity', 'npm tarball integrity does not match registry metadata'],
        ['shasum', 'npm tarball shasum does not match registry metadata'],
      ] as const) {
        const rejected = verify({}, npm);
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(reason);
        expect(rejected.stdout).toBe('');
        expect(readFileSync(output, 'utf8')).toBe('');
        const requests = readFileSync(log, 'utf8').split('\n');
        expect(requests.filter((url) => url === packageUrl).length).toBe(1);
        expect(requests.filter((url) => url.endsWith('/releases/assets/101')).length).toBe(1);
        expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toHaveLength(6);
      }
      const metadataUrl = `https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}`;
      for (const [mode, reason] of [
        ['metadata-unavailable', 'npm metadata response body could not be read'],
        ['tarball-unavailable', 'npm tarball returned HTTP 503'],
        ['unknown', 'npm tarball integrity does not match registry metadata'],
      ] as const) {
        const bootstrap = `
import { appendFileSync, readFileSync } from 'node:fs';
import { createMockPublishedWorld } from ${JSON.stringify(helpers)};
const world = createMockPublishedWorld(readFileSync(process.env.TARBALL));
const originalFetch = world.fetchImpl;
const failure = process.env.NPM_FAILURE;
globalThis.fetch = async (url, init) => {
  appendFileSync('requests.log', url.href + '\\n');
  if (failure === 'metadata-unavailable' && url.href === ${JSON.stringify(metadataUrl)}) {
    return new Response(new ReadableStream({ start(controller) { controller.error(new Error('offline')); } }), { status: 200 });
  }
  if (failure === 'tarball-unavailable' && url.href === ${JSON.stringify(packageUrl)}) return new Response('', { status: 503 });
  if (failure === 'unknown' && url.href === ${JSON.stringify(metadataUrl)}) {
    const response = await originalFetch(url, init);
    const body = await response.json();
    body.versions['0.6.1'].dist.integrity = process.env.NPM_INTEGRITY;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return originalFetch(url, init);
};
const timer = globalThis.setTimeout;
globalThis.setTimeout = (fn, _delay, ...args) => timer(fn, 0, ...args);
`;
        writeFileSync(join(dir, 'offline.mjs'), bootstrap);
        writeFileSync(log, '');
        writeFileSync(output, '');
        const rejected = cli(dir, 'verify-published.ts', [DEFAULT_PACKAGE_NAME.slice(1), DEFAULT_TAG, FULL_SHA_A, DEFAULT_VERSION], {
          TARBALL: tarball,
          NPM_FAILURE: mode,
          NPM_INTEGRITY: sha512Integrity(Buffer.from('different tarball')),
          GITHUB_OUTPUT: output,
        });
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(reason);
        expect(rejected.stdout).toBe('');
        expect(readFileSync(output, 'utf8')).toBe('');
        const requests = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        const attempts = requests.filter((url) => url.endsWith('/git/ref/tags/v0.6.1')).length;
        const downloads = requests.filter((url) => url === packageUrl);
        if (mode === 'metadata-unavailable') {
          expect(attempts).toBeGreaterThan(0);
          expect(downloads).toEqual([]);
        } else if (mode === 'tarball-unavailable') {
          expect(attempts).toBeGreaterThan(0);
          expect(downloads).toHaveLength(attempts);
        } else {
          expect(attempts).toBe(1);
          expect(downloads).toHaveLength(1);
        }
      }
    } finally {
      removeTempDir(dir);
    }
  });

  test('隔离安装前清除旧包，向宿主传递新包、网络夹具、仓库和日志路径', () => {
    const dir = makeTempDir('live-pack-');
    try {
      const artifact = join(dir, 'dsh-reach-verify', 'pack');
      const run = join(artifact, 'run');
      const pack = join(run, 'pack');
      const bin = join(dir, 'node_modules', 'pnpm', 'bin');
      const receipt = join(dir, 'receipt.json');
      mkdirSync(pack, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(pack, 'stale.tgz'), 'stale');
      writeFileSync(join(dir, 'offline.mjs'), 'globalThis.fetch = () => { throw new Error("unexpected request"); };');
      writeFileSync(join(dir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '');
      writeFileSync(
        join(bin, 'pnpm.mjs'),
        `
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [command, flag, destination] = process.argv.slice(2);
if (command !== 'pack' || flag !== '--pack-destination' || destination !== process.env.PACK_DIR) throw new Error('unexpected pack request');
if (readdirSync(destination).length !== 0) throw new Error('stale package');
writeFileSync(join(destination, 'fresh.tgz'), 'fresh');
`,
      );
      writeFileSync(
        join(run, 'plugin'),
        `
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const { DSH_HOME, DSH_PROFILE, DSH_E2E_NETWORK_FIXTURE, DSH_E2E_REPO_ROOT, DSH_E2E_NETWORK_LOG } = process.env;
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
  args, content: readFileSync(args.at(-1), 'utf8'), DSH_HOME, DSH_PROFILE,
  DSH_E2E_NETWORK_FIXTURE, DSH_E2E_REPO_ROOT, DSH_E2E_NETWORK_LOG,
}));
console.error('offline install boundary');
process.exitCode = 1;
`,
      );
      const fixture = {
        DSH_E2E_NETWORK_FIXTURE: join(dir, 'network.json'),
        DSH_E2E_REPO_ROOT: join(dir, 'repo'),
        DSH_E2E_NETWORK_LOG: join(dir, 'network.log'),
      };
      const result = cli(dir, 'verify-live.ts', ['--live', '--claim', 'pack'], {
        ...fixture,
        PATH: dir,
        DSH_BIN: process.execPath,
        PACK_DIR: pack,
      });
      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toContain('offline install boundary');
      expect(result.stdout.trim().endsWith('NOT VERIFIED')).toBe(true);
      expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({
        args: ['--profile', 'web', 'add', join(pack, 'fresh.tgz')],
        content: 'fresh',
        DSH_HOME: join(run, 'home'),
        DSH_PROFILE: 'web',
        ...fixture,
      });
      expect(existsSync(artifact)).toBe(false);
    } finally {
      removeTempDir(dir);
    }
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
