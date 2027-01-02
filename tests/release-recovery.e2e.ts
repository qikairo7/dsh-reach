import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const PUBLISH_CLI = join(ROOT, 'scripts/publish-release.ts');
const VERIFY_CLI = join(ROOT, 'scripts/verify-published.ts');
const RELEASE_NOTES_CLI = join(ROOT, 'scripts/release-notes.ts');
const PACKAGE_NAME = '@qikairo7/dsh-reach';
const VERSION = '0.6.1';
const TAG = 'v0.6.1';
const REGISTRY = 'https://registry.npmjs.org';
const TARBALL_NAME = 'qikairo7-dsh-reach-0.6.1.tgz';
const PACK_URL = REGISTRY + '/' + PACKAGE_NAME + '/-/dsh-reach-0.6.1.tgz';
const RELEASE_ASSETS = [TARBALL_NAME, 'SHA256SUMS', 'engineering-changelog.json', 'engineering-changelog.md'];

const OFFLINE_PRELOADER = [
  "import childProcess from 'node:child_process';",
  "import { createHash } from 'node:crypto';",
  "import { appendFileSync, copyFileSync, readFileSync } from 'node:fs';",
  "import { syncBuiltinESMExports } from 'node:module';",
  "import { basename, join } from 'node:path';",
  '',
  'const env = process.env;',
  'const realSpawnSync = childProcess.spawnSync;',
  "const log = (value) => appendFileSync('commands.log', value + '\\n');",
  "const reply = (stdout, status = 0, stderr = '') => ({ stdout, status, stderr });",
  'const refuse = () => {',
  "  log('unexpected');",
  "  throw new Error('unexpected external operation');",
  '};',
  "const sha256 = (value) => createHash('sha256').update(value).digest('hex');",
  "const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });",
  '',
  'globalThis.fetch = async (url) => {',
  '  const href = url.href;',
  "  log('fetch ' + href);",
  "  if (env.VERIFY_MODE !== '1') refuse();",
  '  const tarball = readFileSync(env.TARBALL);',
  '  const digest = sha256(tarball);',
  "  const checksums = Buffer.from(digest + '  ' + env.TARBALL_NAME + '\\n');",
  '  const assets = [',
  '    {',
  '      id: 101,',
  '      name: env.TARBALL_NAME,',
  '      size: tarball.length,',
  "      state: 'uploaded',",
  "      digest: 'sha256:' + (env.DIGEST_MISMATCH === '1' ? '0'.repeat(64) : digest),",
  '    },',
  "    { id: 102, name: 'SHA256SUMS', size: checksums.length, state: 'uploaded', digest: 'sha256:' + sha256(checksums) },",
  "    { id: 103, name: 'engineering-changelog.json', size: 2, state: 'uploaded', digest: 'sha256:' + sha256(Buffer.from('{}')) },",
  "    { id: 104, name: 'engineering-changelog.md', size: 1, state: 'uploaded', digest: 'sha256:' + sha256(Buffer.from('#')) },",
  '  ];',
  "  const repo = 'https://api.github.com/repos/qikairo7/dsh-reach';",
  "  if (href === repo + '/git/ref/tags/' + env.RELEASE_TAG) {",
  '    return json({',
  "      ref: 'refs/tags/' + env.RELEASE_TAG,",
  "      object: { type: 'commit', sha: env.TAG_MISMATCH === '1' ? '0'.repeat(40) : env.FULL_SHA },",
  '    });',
  '  }',
  "  if (href === repo + '/releases/tags/' + env.RELEASE_TAG) {",
  '    return json({',
  '      tag_name: env.RELEASE_TAG,',
  '      draft: false,',
  '      prerelease: false,',
  "      published_at: '2026-12-24T00:00:00Z',",
  '      assets,',
  '    });',
  '  }',
  "  if (href === repo + '/releases/assets/101') return new Response(new Uint8Array(tarball), { status: 200 });",
  "  if (href === repo + '/releases/assets/102') return new Response(new Uint8Array(checksums), { status: 200 });",
  '  if (href === env.REGISTRY_METADATA) {',
  '    return json({',
  "      'dist-tags': { latest: env.RELEASE_VERSION },",
  '      versions: {',
  '        [env.RELEASE_VERSION]: {',
  '          name: env.PACKAGE_NAME,',
  '          version: env.RELEASE_VERSION,',
  '          dist: {',
  '            tarball: env.PACK_URL,',
  "            integrity: 'sha512-' + createHash('sha512').update(tarball).digest('base64'),",
  "            shasum: createHash('sha1').update(tarball).digest('hex'),",
  '          },',
  '        },',
  '      },',
  '    });',
  '  }',
  '  if (href === env.PACK_URL) return new Response(new Uint8Array(tarball), { status: 200 });',
  "  return new Response('unexpected ' + href, { status: 400 });",
  '};',
  '',
  'childProcess.spawnSync = (command, args, options) => {',
  "  if (command === 'git' && args[0] === 'ls-remote') {",
  "    const baseline = env.BASELINE + '\\trefs/tags/v0.6.0\\n';",
  "    const target = env.REMOTE_TAG ? env.REMOTE_TAG + '\\trefs/tags/v0.6.1\\n' : '';",
  "    return reply((args.length === 3 ? baseline : '') + target);",
  '  }',
  '  if (',
  "    command === 'git' &&",
  "    (['rev-parse', 'rev-list', 'merge-base', 'for-each-ref', 'show', 'log'].includes(args[0]) ||",
  "      (args[0] === 'tag' && args[1] === '--points-at') ||",
  "      (args[0] === 'remote' && args[1] === 'get-url'))",
  '  ) {',
  '    return realSpawnSync(command, args, options);',
  '  }',
  '  if (',
  "    command === 'tar' ||",
  "    (command === process.execPath && basename(args[0]) === 'release-notes.ts' && args[1] === 'generate')",
  '  ) {',
  '    return realSpawnSync(command, args, options);',
  '  }',
  "  if (command === 'gh' && args.slice(0, 3).join(' ') === 'release view ' + env.RELEASE_TAG) {",
  "    log('gh release view ' + env.RELEASE_TAG);",
  "    if (env.RELEASE === 'absent') return reply('', 1, 'release not found');",
  '    const names = JSON.parse(env.RELEASE_ASSETS);',
  "    if (env.RELEASE === 'partial') names.splice(names.indexOf('SHA256SUMS'), 1);",
  '    return reply(',
  '      JSON.stringify({',
  '        tagName: env.RELEASE_TAG,',
  '        isDraft: false,',
  '        isPrerelease: false,',
  '        assets: names.map((name) => ({ name })),',
  '      }),',
  '    );',
  '  }',
  '  if (command !== process.execPath || args[0] !== env.npm_execpath) refuse();',
  '  const [action, ...rest] = args.slice(1);',
  "  if (action === 'view') {",
  "    log(args.slice(1).join(' '));",
  "    return env.TARBALL ? reply(JSON.stringify(env.RELEASE_VERSION)) : reply('', 1, 'E404');",
  '  }',
  '  if (',
  "    action === 'pack' &&",
  '    rest[0] === env.PACK_URL &&',
  "    rest[1] === '--pack-destination' &&",
  "    rest.includes('--ignore-scripts')",
  '  ) {',
  "    log('pack ' + rest[0]);",
  "    if (env.TARBALL === 'unavailable') return reply('', 1, 'offline');",
  "    copyFileSync(env.TARBALL, join(rest[2], 'download.tgz'));",
  "    return reply('download.tgz\\n');",
  '  }',
  '  return refuse();',
  '};',
  '',
  'syncBuiltinESMExports();',
].join('\n');

function runOrThrow(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, [...args], { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(command + ' ' + args.join(' ') + ' failed (' + String(result.status) + '): ' + String(result.stderr));
  }
  return result.stdout;
}

function createRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-release-recovery-'));
  try {
    runOrThrow('git', ['init', '-q', '-b', 'main'], dir);
    runOrThrow('git', ['config', 'user.email', 'release-test@example.invalid'], dir);
    runOrThrow('git', ['config', 'user.name', 'Release Test'], dir);
    runOrThrow('git', ['config', 'commit.gpgsign', 'false'], dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version: '0.6.0' }, null, 2) + '\n');
    runOrThrow('git', ['add', 'package.json'], dir);
    runOrThrow('git', ['commit', '-q', '-m', 'chore(release): baseline'], dir);
    runOrThrow('git', ['tag', 'v0.6.0'], dir);
    const baseSha = runOrThrow('git', ['rev-parse', 'HEAD'], dir).trim();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version: VERSION }, null, 2) + '\n');
    writeFileSync(join(dir, 'feature.txt'), 'feature\n');
    runOrThrow('git', ['add', 'package.json', 'feature.txt'], dir);
    runOrThrow('git', ['commit', '-q', '-m', 'fix(release): add recoverable release planning'], dir);
    const headSha = runOrThrow('git', ['rev-parse', 'HEAD'], dir).trim();
    return { dir, baseSha, headSha };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function createTarball(root: string, name: string, distContent = 'export const value = 1;\n'): string {
  const staging = join(root, 'stage-' + name);
  const packageDir = join(staging, 'package');
  mkdirSync(join(packageDir, 'dist'), { recursive: true });
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version: VERSION, type: 'module' }, null, 2) + '\n');
  writeFileSync(join(packageDir, 'dist', 'index.js'), distContent);
  writeFileSync(join(packageDir, 'README.md'), 'fixture package\n');
  const outputDir = join(root, 'out-' + name);
  mkdirSync(outputDir, { recursive: true });
  const target = join(outputDir, name);
  runOrThrow('tar', ['-czf', target, '-C', staging, 'package'], root);
  return target;
}

function installPreloader(dir: string) {
  writeFileSync(join(dir, 'npm.js'), 'throw new Error("unexpected npm invocation");\n');
  writeFileSync(join(dir, 'offline.mjs'), OFFLINE_PRELOADER);
}

function runLoggedCli(dir: string, script: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  const logPath = join(dir, 'commands.log');
  writeFileSync(logPath, '');
  const result = spawnSync(process.execPath, ['--import', './offline.mjs', script, ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      windir: process.env.windir,
      ComSpec: process.env.ComSpec,
      PATHEXT: process.env.PATHEXT,
      HOME: dir,
      USERPROFILE: dir,
      TEMP: dir,
      TMP: dir,
      TMPDIR: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: 'file',
      npm_config_offline: 'true',
      npm_execpath: join(dir, 'npm.js'),
      PACKAGE_NAME,
      RELEASE_TAG: TAG,
      RELEASE_VERSION: VERSION,
      TARBALL_NAME,
      PACK_URL,
      REGISTRY_METADATA: REGISTRY + '/' + encodeURIComponent(PACKAGE_NAME),
      RELEASE_ASSETS: JSON.stringify(RELEASE_ASSETS),
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      NPM_TOKEN: '',
      NODE_AUTH_TOKEN: '',
      ...env,
    },
  });
  const calls = readFileSync(logPath, 'utf8').split(/\r?\n/u).filter(Boolean);
  if (result.error) throw new Error(result.error.message + '\n' + calls.join('\n'));
  return { ...result, calls };
}

function preparePreflight(repo: ReturnType<typeof createRepo>) {
  installPreloader(repo.dir);
  const notes = join(repo.dir, 'notes');
  const generation = runLoggedCli(repo.dir, RELEASE_NOTES_CLI, ['generate', 'v0.6.0', repo.headSha, VERSION, notes]);
  expect(generation.status, generation.stderr).toBe(0);
  const localTarball = createTarball(repo.dir, 'local.tgz');
  runOrThrow('git', ['remote', 'add', 'origin', '.'], repo.dir);
  return (tag: string, release: 'absent' | 'partial' | 'complete', tarball: string, env: NodeJS.ProcessEnv = {}) =>
    runLoggedCli(repo.dir, PUBLISH_CLI, ['preflight', 'v0.6.0', repo.headSha, VERSION, notes, localTarball], {
      BASELINE: repo.baseSha,
      REMOTE_TAG: tag,
      RELEASE: release,
      TARBALL: tarball,
      ...env,
    });
}

test.describe('离线发布恢复集成', { platforms: ['node'], tags: ['smoke', 'release', 'recovery'] }, () => {
  test('首次预检、已有 npm 续发、完成态与制品或远端 tag 冲突', () => {
    test.setTimeout(120_000);
    const repo = createRepo();
    try {
      const preflight = preparePreflight(repo);
      const viewCall = 'gh release view ' + TAG;
      const npmQuery = 'view ' + PACKAGE_NAME + '@' + VERSION + ' version --json --registry=' + REGISTRY;
      const packCall = 'pack ' + PACK_URL;
      const fresh = preflight('', 'absent', '');
      expect(fresh.status, fresh.stderr).toBe(0);
      expect(fresh.calls).toEqual([viewCall, npmQuery]);
      for (const field of [
        'preflight=ok',
        'recovery_action=publish-npm-then-github',
        'publish_npm=true',
        'tag_and_release=true',
        'github_tag=absent',
        'github_release=absent',
        'npm_target=absent',
      ]) {
        expect(fresh.stdout.split(/\r?\n/u)).toContain(field);
      }
      const localTarball = join(repo.dir, 'out-local.tgz', 'local.tgz');
      for (const [tag, release, action, tagAndRelease] of [
        ['', 'absent', 'resume-github-only', true],
        [repo.headSha, 'partial', 'resume-github-only', true],
        [repo.headSha, 'complete', 'already-published', false],
      ] as const) {
        const resumed = preflight(tag, release, localTarball);
        expect(resumed.status, resumed.stderr).toBe(0);
        expect(resumed.calls).toEqual([viewCall, npmQuery, packCall]);
        for (const field of [
          'preflight=ok',
          'recovery_action=' + action,
          'publish_npm=false',
          'tag_and_release=' + String(tagAndRelease),
          'github_tag=' + (tag === '' ? 'absent' : 'present'),
          'github_release=' + (release === 'absent' ? 'absent' : 'present'),
          'npm_target=present',
        ]) {
          expect(resumed.stdout.split(/\r?\n/u)).toContain(field);
        }
      }
      const differentTarball = createTarball(repo.dir, 'different.tgz', 'export const value = 2;\n');
      const mismatch = preflight('', 'absent', differentTarball);
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain('npm 目标版本内容与本地 tarball 比对失败');
      expect(mismatch.stderr).toContain('package/dist/index.js');
      expect(mismatch.stdout).not.toContain('recovery_action=');
      expect(mismatch.calls).toEqual([viewCall, npmQuery, packCall]);
      const tagConflict = preflight(repo.baseSha, 'complete', '');
      expect(tagConflict.status).toBe(1);
      expect(tagConflict.stderr).toContain('远端 tag ' + TAG + ' 已存在但指向 ' + repo.baseSha);
      expect(tagConflict.stderr).toContain('拒绝继续');
      expect(tagConflict.stdout).not.toContain('recovery_action=');
      expect(tagConflict.calls).toEqual([viewCall, npmQuery]);
      expect(runOrThrow('git', ['tag', '--list'], repo.dir).trim()).toBe('v0.6.0');
    } finally {
      rmSync(repo.dir, { recursive: true, force: true });
    }
  });

  test('发布后核验按 SHA256SUMS 比对 GitHub 与 npm，并拒绝摘要或 tag 冲突', () => {
    test.setTimeout(90_000);
    const dir = mkdtempSync(join(tmpdir(), 'dsh-published-recovery-'));
    try {
      installPreloader(dir);
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version: VERSION }, null, 2) + '\n');
      const tarball = createTarball(dir, 'published.tgz');
      const bytes = readFileSync(tarball);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const headSha = '1111111111111111111111111111111111111111';
      const output = join(dir, 'github-output.txt');
      const verify = (env: NodeJS.ProcessEnv = {}) =>
        runLoggedCli(dir, VERIFY_CLI, ['qikairo7/dsh-reach', TAG, headSha, VERSION], {
          VERIFY_MODE: '1',
          TARBALL: tarball,
          FULL_SHA: headSha,
          GITHUB_OUTPUT: output,
          ...env,
        });
      writeFileSync(output, '');
      const verified = verify();
      expect(verified.status, verified.stderr).toBe(0);
      expect(verified.stdout).toContain('published verification ok: ' + PACKAGE_NAME + '@' + VERSION + ' ' + TAG + ' -> ' + headSha);
      expect(verified.stdout).toContain('sha256=' + digest + ' npm=' + VERSION);
      expect(readFileSync(output, 'utf8')).toBe('artifact_digest=' + digest + '\n');
      const mismatch = verify({ DIGEST_MISMATCH: '1' });
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain('GitHub release tarball digest does not match SHA256SUMS');
      expect(mismatch.stdout).toBe('');
      const tagConflict = verify({ TAG_MISMATCH: '1' });
      expect(tagConflict.status).toBe(1);
      expect(tagConflict.stderr).toContain('GitHub tag does not point at the exact published commit');
      expect(tagConflict.stdout).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
