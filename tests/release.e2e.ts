import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as fc from 'fast-check';
import { expect, test } from 'e2e';

import {
  assertPackageVersionWithinBounds,
  evaluateReleaseRecovery,
  expectedReleaseAssets,
  planRelease,
  planRecovery,
  preflightRelease,
  verifyNpmIdentity,
  verifyPublishedTarballMatches,
  verifyTarballContentsMatch,
} from '../scripts/publish-release.ts';
import { assertPackageVersionCompatible, verifyPublished } from '../scripts/verify-published.ts';
import {
  DEFAULT_PACKAGE_NAME,
  DEFAULT_TAG,
  DEFAULT_VERSION,
  FULL_SHA_A,
  FULL_SHA_B,
  baseRecoveryExpected,
  baseRecoveryState,
  completeReleaseAssetNames,
  createMockPublishedWorld,
  createTarballFixture,
  createTempGitRepo,
  fakeRunnerForWhoami,
  makeTempDir,
  removeTempDir,
  runOrThrow,
} from './support/release-helpers.ts';

const RELEASE_NOTES_SCRIPT = resolve(fileURLToPath(new URL('../scripts/release-notes.ts', import.meta.url)));

function captureError(run: () => unknown): Promise<Error | null> {
  try {
    const value = run();
    if (value instanceof Promise) {
      return value.then(
        () => null,
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      );
    }
    return Promise.resolve(null);
  } catch (error) {
    return Promise.resolve(error instanceof Error ? error : new Error(String(error)));
  }
}

test.describe('release recovery and verification', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('release plan computes version from latest stable tag and bounds package.json version', () => {
    const repo = createTempGitRepo();
    try {
      const plan = planRelease('latest', repo.headSha, 'workflow_dispatch', 'true', repo.dir);
      expect(plan.prev).toBe('v0.6.0');
      expect(plan.version).toBe('0.6.1');
      expect(plan.tag).toBe('v0.6.1');
      expect(plan.action).toBe('release');
      expect(plan.commitCount).toBe(1);

      const dryRun = planRelease('latest', repo.headSha, 'workflow_dispatch', 'false', repo.dir);
      expect(dryRun.action).toBe('dry-run');
      expect(dryRun.version).toBe('0.6.1');

      runOrThrow('git', ['tag', 'v0.6.1'], repo.dir);
      const rerunAtTaggedCommit = planRelease('latest', repo.headSha, 'workflow_dispatch', 'true', repo.dir);
      expect(rerunAtTaggedCommit.version).toBe('0.6.1');
      expect(rerunAtTaggedCommit.prev).toBe('v0.6.0');
      expect(rerunAtTaggedCommit.commitCount).toBe(1);

      assertPackageVersionWithinBounds('0.6.0', 'v0.6.0', '0.6.1');
      assertPackageVersionWithinBounds('0.6.1', 'v0.6.0', '0.6.1');
      return Promise.all([
        captureError(() => assertPackageVersionWithinBounds('0.5.9', 'v0.6.0', '0.6.1')),
        captureError(() => assertPackageVersionWithinBounds('0.6.2', 'v0.6.0', '0.6.1')),
      ]).then(([lowError, highError]) => {
        expect(lowError).not.toBeNull();
        expect(highError).not.toBeNull();
      });
    } finally {
      removeTempDir(repo.dir);
    }
  });

  test('release recovery handles fresh publish, resume, and already-published states', () => {
    const fresh = evaluateReleaseRecovery(baseRecoveryState(), baseRecoveryExpected());
    expect(fresh.action).toBe('publish-npm-then-github');
    expect(fresh.publishNpm).toBe(true);
    expect(fresh.tagAndRelease).toBe(true);

    const tagAlreadyPushed = evaluateReleaseRecovery(baseRecoveryState({ tagSha: FULL_SHA_A }), baseRecoveryExpected());
    expect(tagAlreadyPushed.action).toBe('publish-npm-then-github');
    expect(tagAlreadyPushed.publishNpm).toBe(true);
    expect(tagAlreadyPushed.tagAndRelease).toBe(true);

    const resumeNoTag = evaluateReleaseRecovery(
      baseRecoveryState({ npmVersionExists: true, npmTarballMatchesLocal: true }),
      baseRecoveryExpected(),
    );
    expect(resumeNoTag.action).toBe('resume-github-only');
    expect(resumeNoTag.publishNpm).toBe(false);
    expect(resumeNoTag.tagAndRelease).toBe(true);

    const missingAsset = 'SHA256SUMS';
    const resumeMissingAsset = evaluateReleaseRecovery(
      baseRecoveryState({
        tagSha: FULL_SHA_A,
        npmVersionExists: true,
        npmTarballMatchesLocal: true,
        githubRelease: {
          exists: true,
          assetNames: completeReleaseAssetNames().filter((name) => name !== missingAsset),
        },
      }),
      baseRecoveryExpected(),
    );
    expect(resumeMissingAsset.action).toBe('resume-github-only');
    expect(resumeMissingAsset.publishNpm).toBe(false);
    expect(resumeMissingAsset.missingReleaseAssets).toEqual([missingAsset]);

    const done = evaluateReleaseRecovery(
      baseRecoveryState({
        tagSha: FULL_SHA_A,
        npmVersionExists: true,
        npmTarballMatchesLocal: true,
        githubRelease: { exists: true, assetNames: completeReleaseAssetNames() },
      }),
      baseRecoveryExpected(),
    );
    expect(done.action).toBe('already-published');
    expect(done.publishNpm).toBe(false);
    expect(done.tagAndRelease).toBe(false);
    expect(planRecovery).toBe(evaluateReleaseRecovery);
    expect(expectedReleaseAssets(DEFAULT_PACKAGE_NAME, DEFAULT_VERSION)).toEqual(completeReleaseAssetNames());
  });

  test('release recovery fails closed on tag conflicts, npm mismatches, and non-publish dispatch', async () => {
    const wrongTag = await captureError(() => evaluateReleaseRecovery(baseRecoveryState({ tagSha: FULL_SHA_B }), baseRecoveryExpected()));
    expect(wrongTag).not.toBeNull();
    expect(wrongTag?.message).toContain('拒绝移动 tag');

    const npmMismatch = await captureError(() =>
      evaluateReleaseRecovery(
        baseRecoveryState({
          tagSha: FULL_SHA_A,
          npmVersionExists: true,
          npmTarballMatchesLocal: false,
          githubRelease: { exists: true, assetNames: completeReleaseAssetNames() },
        }),
        baseRecoveryExpected(),
      ),
    );
    expect(npmMismatch).not.toBeNull();

    const npmUnknown = await captureError(() =>
      evaluateReleaseRecovery(
        baseRecoveryState({ tagSha: FULL_SHA_A, npmVersionExists: true, npmTarballMatchesLocal: null }),
        baseRecoveryExpected(),
      ),
    );
    expect(npmUnknown).not.toBeNull();

    const wrongCommit = await captureError(() =>
      evaluateReleaseRecovery(baseRecoveryState({ sha: FULL_SHA_B }), baseRecoveryExpected({ sha: FULL_SHA_A })),
    );
    expect(wrongCommit).not.toBeNull();

    const notAllowed = await captureError(() =>
      evaluateReleaseRecovery(baseRecoveryState(), baseRecoveryExpected({ requirePublishInput: true, publishInput: false })),
    );
    expect(notAllowed).not.toBeNull();
  });

  test('release recovery matches model oracle across boolean state combinations', async () => {
    await fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), (tagExists, releaseExists, completeAssets, npmExists) => {
        const assetNames = releaseExists && completeAssets ? completeReleaseAssetNames() : [];
        const state = baseRecoveryState({
          tagSha: tagExists ? FULL_SHA_A : null,
          githubRelease: { exists: releaseExists, assetNames },
          npmVersionExists: npmExists,
          npmTarballMatchesLocal: npmExists ? true : null,
        });
        const decision = evaluateReleaseRecovery(state, baseRecoveryExpected());
        const githubComplete = tagExists && releaseExists && completeAssets;
        const expectedAction = !npmExists ? 'publish-npm-then-github' : githubComplete ? 'already-published' : 'resume-github-only';
        expect(decision.action).toBe(expectedAction);
        expect(decision.publishNpm).toBe(!npmExists);
        if (npmExists && !decision.tagAndRelease) {
          expect(githubComplete).toBe(true);
        }
      }),
    );
  });

  test('npm whoami preflight rejects 401/403 and non-zero exits without leaking tokens', async () => {
    const token = 'npm_testSuperSecretToken1234567890';
    for (const scenario of [
      { status: 1, code: 'E401' },
      { status: 1, code: 'E403' },
      { status: 2, code: '' },
    ]) {
      const fake = fakeRunnerForWhoami({
        status: scenario.status,
        stdout: '',
        stderr: `npm error code ${scenario.code}\nhttps://registry.npmjs.org/:_authToken=${token} denied\n`,
      });
      const error = await captureError(() =>
        verifyNpmIdentity({ env: { NODE_AUTH_TOKEN: token, PATH: process.env.PATH }, runner: fake.runner }),
      );
      expect(error).not.toBeNull();
      expect(error?.message.includes(token)).toBe(false);
      expect(error?.message.includes('npm_testSuperSecretToken')).toBe(false);
      expect(fake.calls.length).toBe(1);
      const call = fake.calls[0];
      expect(call?.args).toContain('whoami');
      expect(call?.args).toContain('--registry=https://registry.npmjs.org');
      expect(call?.args.some((arg) => arg.includes(token))).toBe(false);
      expect(call?.env?.NODE_AUTH_TOKEN).toBe(token);
    }

    const okFake = fakeRunnerForWhoami({ status: 0, stdout: 'qikairo7\n', stderr: '' });
    const identity = await verifyNpmIdentity({ env: { NPM_TOKEN: token }, runner: okFake.runner });
    expect(identity.username).toBe('qikairo7');
    expect(okFake.calls[0]?.env?.NODE_AUTH_TOKEN).toBe(token);
  });

  test('tarball comparison passes on identical contents and fails on byte or file changes', async () => {
    const root = makeTempDir('release-tar-');
    try {
      const local = createTarballFixture(root, 'local.tgz');
      const same = createTarballFixture(root, 'same.tgz', {
        manifestExtra: { _resolved: 'https://registry.npmjs.org/x.tgz', gitHead: FULL_SHA_B, _npmUser: 'npm' },
      });
      const result = verifyTarballContentsMatch(local, same);
      expect(result.comparedFiles).toBeGreaterThanOrEqual(3);

      const changedByte = createTarballFixture(root, 'changed-byte.tgz', {
        distContent: 'export const value = 2;\n',
      });
      const extraFile = createTarballFixture(root, 'extra-file.tgz', {
        extraFiles: { 'dist/extra.js': 'export const extra = true;\n' },
      });
      const manifestChange = createTarballFixture(root, 'manifest-change.tgz', {
        manifestExtra: { description: 'changed description' },
      });
      const byteErr = await captureError(() => verifyTarballContentsMatch(local, changedByte));
      const fileErr = await captureError(() => verifyTarballContentsMatch(local, extraFile));
      const manifestErr = await captureError(() => verifyTarballContentsMatch(local, manifestChange));
      expect(byteErr).not.toBeNull();
      expect(byteErr?.message).toContain('dist/index.js');
      expect(fileErr).not.toBeNull();
      expect(manifestErr).not.toBeNull();
    } finally {
      removeTempDir(root);
    }
  });

  test('verifyPublishedTarballMatches compares downloaded tarball bytes offline', async () => {
    const root = makeTempDir('release-npm-match-');
    try {
      const local = createTarballFixture(root, 'local.tgz');
      const publishedSame = createTarballFixture(root, 'published-same.tgz');
      const publishedDiff = createTarballFixture(root, 'published-diff.tgz', {
        distContent: 'export const value = 99;\n',
      });

      const ok = await verifyPublishedTarballMatches(DEFAULT_PACKAGE_NAME, DEFAULT_VERSION, local, {
        downloadPublished: (target) => {
          writeFileSync(target, readFileSync(publishedSame));
        },
      });
      expect(ok.comparedFiles).toBeGreaterThanOrEqual(3);

      const mismatch = await captureError(() =>
        verifyPublishedTarballMatches(DEFAULT_PACKAGE_NAME, DEFAULT_VERSION, local, {
          downloadPublished: (target) => {
            writeFileSync(target, readFileSync(publishedDiff));
          },
        }),
      );
      expect(mismatch).not.toBeNull();
    } finally {
      removeTempDir(root);
    }
  });

  test('verifyPublished checks tag, release assets, SHA256SUMS, and npm parity via mock fetch', async () => {
    const root = makeTempDir('release-verify-');
    try {
      const tarballPath = createTarballFixture(root, 'fixture.tgz');
      const tarballBuffer = readFileSync(tarballPath);
      const world = createMockPublishedWorld(tarballBuffer);
      const result = await verifyPublished({
        repository: 'qikairo7/dsh-reach',
        packageName: DEFAULT_PACKAGE_NAME,
        version: DEFAULT_VERSION,
        tag: DEFAULT_TAG,
        sha: FULL_SHA_A,
        fetchImpl: world.fetchImpl,
        attempts: 2,
        delayMs: 0,
        sleep: async () => {},
      });
      expect(result.version).toBe(DEFAULT_VERSION);
      expect(result.npmLatest).toBe(DEFAULT_VERSION);

      const wrongTagWorld = createMockPublishedWorld(tarballBuffer, { tagSha: FULL_SHA_B });
      const wrongTagError = await captureError(() =>
        verifyPublished({
          repository: 'qikairo7/dsh-reach',
          packageName: DEFAULT_PACKAGE_NAME,
          version: DEFAULT_VERSION,
          tag: DEFAULT_TAG,
          sha: FULL_SHA_A,
          fetchImpl: wrongTagWorld.fetchImpl,
          attempts: 1,
          delayMs: 0,
          sleep: async () => {},
        }),
      );
      expect(wrongTagError).not.toBeNull();

      const wrongLatestWorld = createMockPublishedWorld(tarballBuffer, { npmLatest: '0.6.0' });
      const wrongLatestError = await captureError(() =>
        verifyPublished({
          repository: 'qikairo7/dsh-reach',
          packageName: DEFAULT_PACKAGE_NAME,
          version: DEFAULT_VERSION,
          tag: DEFAULT_TAG,
          sha: FULL_SHA_A,
          fetchImpl: wrongLatestWorld.fetchImpl,
          attempts: 1,
          delayMs: 0,
          sleep: async () => {},
        }),
      );
      expect(wrongLatestError).not.toBeNull();

      const missingAssetsWorld = createMockPublishedWorld(tarballBuffer, { omitAssets: ['SHA256SUMS'] });
      const missingAssetsError = await captureError(() =>
        verifyPublished({
          repository: 'qikairo7/dsh-reach',
          packageName: DEFAULT_PACKAGE_NAME,
          version: DEFAULT_VERSION,
          tag: DEFAULT_TAG,
          sha: FULL_SHA_A,
          fetchImpl: missingAssetsWorld.fetchImpl,
          attempts: 1,
          delayMs: 0,
          sleep: async () => {},
        }),
      );
      expect(missingAssetsError).not.toBeNull();
    } finally {
      removeTempDir(root);
    }
  });

  test('verify-published CLI and version guard accept checkout version 0.6.0 for release 0.6.1', async () => {
    assertPackageVersionCompatible('0.6.0', '0.6.1');
    assertPackageVersionCompatible('0.6.1', '0.6.1');

    const root = makeTempDir('release-cli-verify-');
    try {
      const tarballPath = createTarballFixture(root, 'fixture.tgz');
      const tarballBuffer = readFileSync(tarballPath);
      const world = createMockPublishedWorld(tarballBuffer);
      const routes: Record<string, { status: number; bodyBase64: string; contentType: string }> = {};
      const urls = [
        'https://api.github.com/repos/qikairo7/dsh-reach/git/ref/tags/v0.6.1',
        'https://api.github.com/repos/qikairo7/dsh-reach/releases/tags/v0.6.1',
        'https://api.github.com/repos/qikairo7/dsh-reach/releases/assets/101',
        'https://api.github.com/repos/qikairo7/dsh-reach/releases/assets/102',
        `https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}`,
        'https://registry.npmjs.org/@qikairo7/dsh-reach/-/dsh-reach-0.6.1.tgz',
      ];
      for (const url of urls) {
        const response = await world.fetchImpl(new URL(url), { method: 'GET' });
        const buffer = Buffer.from(await response.arrayBuffer());
        routes[url] = {
          status: response.status,
          bodyBase64: buffer.toString('base64'),
          contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        };
      }
      const specPath = join(root, 'routes.json');
      writeFileSync(specPath, JSON.stringify(routes));
      writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version: '0.6.0' }, null, 2)}\n`);
      const scriptPath = resolve(fileURLToPath(new URL('../scripts/verify-published.ts', import.meta.url)));
      const scriptUrl = pathToFileURL(scriptPath).href;
      const bootstrap = [
        "import { readFileSync } from 'node:fs';",
        'const routes = JSON.parse(readFileSync(process.env.MOCK_ROUTES, "utf8"));',
        'globalThis.fetch = async (input) => {',
        '  const key = input instanceof URL ? input.href : String(input);',
        '  const entry = routes[key];',
        '  if (!entry) return new Response("missing mock route: " + key, { status: 404 });',
        '  return new Response(Buffer.from(entry.bodyBase64, "base64"), { status: entry.status, headers: { "content-type": entry.contentType } });',
        '};',
        'process.argv = [process.execPath, process.env.TARGET_SCRIPT_PATH, ...JSON.parse(process.env.TARGET_CLI_ARGS)];',
        'await import(process.env.TARGET_SCRIPT_URL);',
        'await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));',
      ].join('\n');
      const bootstrapPath = join(root, 'bootstrap.mjs');
      writeFileSync(bootstrapPath, bootstrap);

      const runCli = (sha: string) =>
        spawnSync(process.execPath, [bootstrapPath], {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '',
            MOCK_ROUTES: specPath,
            TARGET_SCRIPT_URL: scriptUrl,
            TARGET_SCRIPT_PATH: scriptPath,
            TARGET_CLI_ARGS: JSON.stringify(['qikairo7/dsh-reach', DEFAULT_TAG, sha, DEFAULT_VERSION]),
          },
          timeout: 30_000,
        });

      const good = runCli(FULL_SHA_A);
      expect(good.status).toBe(0);
      expect(good.stdout).toContain('published verification ok');

      const bad = runCli(FULL_SHA_B);
      expect(bad.status).not.toBe(0);
      expect(bad.stderr.includes('package.json version')).toBe(false);
    } finally {
      removeTempDir(root);
    }
  });

  test('preflightRelease is recovery-aware end to end against offline mocked remote state', async () => {
    const repo = createTempGitRepo();
    try {
      writeFileSync(join(repo.dir, 'package.json'), `${JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version: '0.6.1' }, null, 2)}\n`);
      const outputDir = join(repo.dir, 'release-output');
      runOrThrow('node', [RELEASE_NOTES_SCRIPT, 'generate', 'v0.6.0', repo.headSha, DEFAULT_VERSION, outputDir], repo.dir);
      const localTarball = createTarballFixture(repo.dir, 'local.tgz');
      const tarballBuffer = readFileSync(localTarball);

      const makePreflightFetch = (scenario: {
        tagSha: string | null;
        releaseExists: boolean;
        npmExists: boolean;
        remoteTarball?: Buffer;
      }): typeof fetch => {
        return (async (input: string | URL | Request) => {
          const href = input instanceof URL ? input.href : String(input);
          const json = (body: unknown, status = 200): Response =>
            new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
          if (href === `https://api.github.com/repos/qikairo7/dsh-reach/git/ref/tags/${DEFAULT_TAG}`) {
            if (scenario.tagSha === null) return json({ message: 'Not Found' }, 404);
            return json({ ref: `refs/tags/${DEFAULT_TAG}`, object: { type: 'commit', sha: scenario.tagSha } });
          }
          if (href === `https://api.github.com/repos/qikairo7/dsh-reach/releases/tags/${DEFAULT_TAG}`) {
            if (!scenario.releaseExists) return json({ message: 'Not Found' }, 404);
            return json({
              tag_name: DEFAULT_TAG,
              draft: false,
              prerelease: false,
              published_at: '2026-12-24T00:00:00Z',
              assets: completeReleaseAssetNames().map((name, index) => ({
                id: index + 1,
                name,
                state: 'uploaded',
              })),
            });
          }
          if (href.startsWith(`https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}/${DEFAULT_VERSION}`)) {
            if (!scenario.npmExists) return json({ error: 'Not found' }, 404);
            return json({ name: DEFAULT_PACKAGE_NAME, version: DEFAULT_VERSION });
          }
          if (href === 'https://registry.npmjs.org/@qikairo7/dsh-reach/-/dsh-reach-0.6.1.tgz') {
            const body = scenario.remoteTarball ?? tarballBuffer;
            return new Response(new Uint8Array(body), { status: 200 });
          }
          return json({ message: 'unexpected url: ' + href }, 404);
        }) as typeof fetch;
      };

      const fresh = await preflightRelease('v0.6.0', repo.headSha, DEFAULT_VERSION, outputDir, localTarball, {
        cwd: repo.dir,
        env: { ...process.env, GITHUB_REPOSITORY: 'qikairo7/dsh-reach' },
        fetchImpl: makePreflightFetch({ tagSha: null, releaseExists: false, npmExists: false }),
      });
      expect(fresh.recoveryAction).toBe('publish-npm-then-github');
      expect(fresh.publishNpm).toBe(true);
      expect(fresh.tagAndRelease).toBe(true);

      const resume = await preflightRelease('v0.6.0', repo.headSha, DEFAULT_VERSION, outputDir, localTarball, {
        cwd: repo.dir,
        env: { ...process.env, GITHUB_REPOSITORY: 'qikairo7/dsh-reach' },
        fetchImpl: makePreflightFetch({ tagSha: null, releaseExists: false, npmExists: true }),
      });
      expect(resume.recoveryAction).toBe('resume-github-only');
      expect(resume.publishNpm).toBe(false);
      expect(resume.tagAndRelease).toBe(true);

      const done = await preflightRelease('v0.6.0', repo.headSha, DEFAULT_VERSION, outputDir, localTarball, {
        cwd: repo.dir,
        env: { ...process.env, GITHUB_REPOSITORY: 'qikairo7/dsh-reach' },
        fetchImpl: makePreflightFetch({
          tagSha: repo.headSha,
          releaseExists: true,
          npmExists: true,
        }),
      });
      expect(done.recoveryAction).toBe('already-published');
      expect(done.publishNpm).toBe(false);
      expect(done.tagAndRelease).toBe(false);

      const mismatchTarball = readFileSync(createTarballFixture(repo.dir, 'other.tgz', { distContent: 'export const tampered = true;\n' }));
      const mismatchError = await captureError(() =>
        preflightRelease('v0.6.0', repo.headSha, DEFAULT_VERSION, outputDir, localTarball, {
          cwd: repo.dir,
          env: { ...process.env, GITHUB_REPOSITORY: 'qikairo7/dsh-reach' },
          fetchImpl: makePreflightFetch({
            tagSha: null,
            releaseExists: false,
            npmExists: true,
            remoteTarball: mismatchTarball,
          }),
        }),
      );
      expect(mismatchError).not.toBeNull();

      const tagConflictError = await captureError(() =>
        preflightRelease('v0.6.0', repo.headSha, DEFAULT_VERSION, outputDir, localTarball, {
          cwd: repo.dir,
          env: { ...process.env, GITHUB_REPOSITORY: 'qikairo7/dsh-reach' },
          fetchImpl: makePreflightFetch({
            tagSha: FULL_SHA_B,
            releaseExists: false,
            npmExists: false,
          }),
        }),
      );
      expect(tagConflictError).not.toBeNull();
    } finally {
      removeTempDir(repo.dir);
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
