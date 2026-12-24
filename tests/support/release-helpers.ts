import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { CommandResult, CommandRunner, ReleaseRecoveryExpected, ReleaseRecoveryState } from '../../scripts/publish-release.ts';
import type { VerifyFetch } from '../../scripts/verify-published.ts';

export const FULL_SHA_A = '1111111111111111111111111111111111111111';
export const FULL_SHA_B = '2222222222222222222222222222222222222222';
export const DEFAULT_PACKAGE_NAME = '@qikairo7/dsh-reach';
export const DEFAULT_VERSION = '0.6.1';
export const DEFAULT_TAG = 'v0.6.1';
export const DEFAULT_TARBALL_NAME = 'qikairo7-dsh-reach-0.6.1.tgz';

export function baseRecoveryState(overrides: Partial<ReleaseRecoveryState> = {}): ReleaseRecoveryState {
  return {
    sha: FULL_SHA_A,
    tagSha: null,
    githubRelease: { exists: false, assetNames: [] },
    npmVersionExists: false,
    npmTarballMatchesLocal: null,
    ...overrides,
  };
}

export function baseRecoveryExpected(overrides: Partial<ReleaseRecoveryExpected> = {}): ReleaseRecoveryExpected {
  return {
    sha: FULL_SHA_A,
    tag: DEFAULT_TAG,
    version: DEFAULT_VERSION,
    packageName: DEFAULT_PACKAGE_NAME,
    ...overrides,
  };
}

export function completeReleaseAssetNames(version = DEFAULT_VERSION): string[] {
  return [`qikairo7-dsh-reach-${version}.tgz`, 'SHA256SUMS', 'engineering-changelog.json', 'engineering-changelog.md'];
}

export function makeTempDir(prefix = 'release-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export function readFileIfExists(path: string): Buffer {
  return readFileSync(path);
}

export function runOrThrow(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, [...args], { cwd, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${String(result.status)}): ${result.stderr}`);
  }
  return result.stdout;
}

export interface TempGitRepo {
  dir: string;
  baseSha: string;
  headSha: string;
}

export function createTempGitRepo(prefix = 'release-git-'): TempGitRepo {
  const dir = makeTempDir(prefix);
  runOrThrow('git', ['init', '-q', '-b', 'main'], dir);
  runOrThrow('git', ['config', 'user.email', 'release-test@example.invalid'], dir);
  runOrThrow('git', ['config', 'user.name', 'Release Test'], dir);
  runOrThrow('git', ['config', 'commit.gpgsign', 'false'], dir);
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: DEFAULT_PACKAGE_NAME, version: '0.6.0' }, null, 2)}\n`);
  runOrThrow('git', ['add', 'package.json'], dir);
  runOrThrow('git', ['commit', '-q', '-m', 'chore(release): baseline'], dir);
  runOrThrow('git', ['tag', 'v0.6.0'], dir);
  const baseSha = runOrThrow('git', ['rev-parse', 'HEAD'], dir).trim();
  writeFileSync(join(dir, 'feature.txt'), 'feature\n');
  runOrThrow('git', ['add', 'feature.txt'], dir);
  runOrThrow('git', ['commit', '-q', '-m', 'fix(release): add recoverable release planning'], dir);
  const headSha = runOrThrow('git', ['rev-parse', 'HEAD'], dir).trim();
  return { dir, baseSha, headSha };
}

export interface PackageFixtureOptions {
  version?: string;
  distContent?: string;
  manifestExtra?: Record<string, unknown>;
  extraFiles?: Record<string, string>;
}

export function createTarballFixture(rootDir: string, fileName: string, options: PackageFixtureOptions = {}): string {
  const staging = join(rootDir, `stage-${fileName}`);
  const pkgDir = join(staging, 'package');
  mkdirSync(join(pkgDir, 'dist'), { recursive: true });
  const manifest = {
    name: DEFAULT_PACKAGE_NAME,
    version: options.version ?? DEFAULT_VERSION,
    type: 'module',
    ...options.manifestExtra,
  };
  writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(pkgDir, 'dist', 'index.js'), options.distContent ?? 'export const value = 1;\n');
  writeFileSync(join(pkgDir, 'README.md'), 'fixture package\n');
  for (const [relativePath, content] of Object.entries(options.extraFiles ?? {})) {
    const target = join(pkgDir, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const outDir = join(rootDir, `out-${fileName}`);
  mkdirSync(outDir, { recursive: true });
  runOrThrow('tar', ['-czf', join(outDir, fileName), '-C', staging, 'package'], rootDir);
  return join(outDir, fileName);
}

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function sha512Integrity(data: Buffer): string {
  return `sha512-${createHash('sha512').update(data).digest('base64')}`;
}

export function sha1Hex(data: Buffer): string {
  return createHash('sha1').update(data).digest('hex');
}

export interface MockPublishedWorld {
  tarball: Buffer;
  checksums: string;
  tagSha: string;
  tagObjectType: 'commit' | 'tag';
  annotatedSha: string;
  releaseDraft: boolean;
  releasePrerelease: boolean;
  publishedAt: string | null;
  npmLatest: string;
  omitAssets: string[];
  fetchImpl: VerifyFetch;
  calls: string[];
}

export function createMockPublishedWorld(tarballBuffer: Buffer, overrides: Partial<MockPublishedWorld> = {}): MockPublishedWorld {
  const sha256 = sha256Hex(tarballBuffer);
  const checksums = `${sha256}  ${DEFAULT_TARBALL_NAME}\n`;
  const checksumsBuffer = Buffer.from(checksums, 'utf8');
  const world: MockPublishedWorld = {
    tarball: tarballBuffer,
    checksums,
    tagSha: FULL_SHA_A,
    tagObjectType: 'commit',
    annotatedSha: '3333333333333333333333333333333333333333',
    releaseDraft: false,
    releasePrerelease: false,
    publishedAt: '2026-12-24T00:00:00Z',
    npmLatest: DEFAULT_VERSION,
    omitAssets: [],
    fetchImpl: async () => new Response('not configured', { status: 500 }),
    calls: [],
    ...overrides,
  };

  const allAssets: Array<{ id: number; name: string; data: Buffer }> = [
    { id: 101, name: DEFAULT_TARBALL_NAME, data: tarballBuffer },
    { id: 102, name: 'SHA256SUMS', data: checksumsBuffer },
    { id: 103, name: 'engineering-changelog.json', data: Buffer.from('{"version":"0.6.1"}\n') },
    { id: 104, name: 'engineering-changelog.md', data: Buffer.from('# changelog\n') },
  ].filter((asset) => !world.omitAssets.includes(asset.name));

  world.fetchImpl = async (url: URL) => {
    const href = url.href;
    world.calls.push(href);
    const json = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    if (href === 'https://api.github.com/repos/qikairo7/dsh-reach/git/ref/tags/v0.6.1') {
      return json({
        ref: 'refs/tags/v0.6.1',
        object: { type: world.tagObjectType, sha: world.tagObjectType === 'commit' ? world.tagSha : world.annotatedSha },
      });
    }
    if (href === `https://api.github.com/repos/qikairo7/dsh-reach/git/tags/${world.annotatedSha}`) {
      return json({ object: { type: 'commit', sha: world.tagSha } });
    }
    if (href === 'https://api.github.com/repos/qikairo7/dsh-reach/releases/tags/v0.6.1') {
      return json({
        tag_name: DEFAULT_TAG,
        draft: world.releaseDraft,
        prerelease: world.releasePrerelease,
        published_at: world.publishedAt,
        assets: allAssets.map((asset) => ({
          id: asset.id,
          name: asset.name,
          size: asset.data.byteLength,
          state: 'uploaded',
          digest: `sha256:${sha256Hex(asset.data)}`,
        })),
      });
    }
    const assetMatch = /^https:\/\/api\.github\.com\/repos\/qikairo7\/dsh-reach\/releases\/assets\/(\d+)$/u.exec(href);
    if (assetMatch !== null) {
      const asset = allAssets.find((entry) => entry.id === Number(assetMatch[1]));
      if (asset === undefined) return json({ message: 'Not Found' }, 404);
      return new Response(new Uint8Array(asset.data), { status: 200 });
    }
    if (href === `https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}`) {
      return json({
        'dist-tags': { latest: world.npmLatest },
        versions: {
          [DEFAULT_VERSION]: {
            name: DEFAULT_PACKAGE_NAME,
            version: DEFAULT_VERSION,
            dist: {
              tarball: 'https://registry.npmjs.org/@qikairo7/dsh-reach/-/dsh-reach-0.6.1.tgz',
              integrity: sha512Integrity(tarballBuffer),
              shasum: sha1Hex(tarballBuffer),
            },
          },
        },
      });
    }
    if (href === 'https://registry.npmjs.org/@qikairo7/dsh-reach/-/dsh-reach-0.6.1.tgz') {
      return new Response(new Uint8Array(tarballBuffer), { status: 200 });
    }
    return json({ message: 'unexpected url' }, 404);
  };

  return world;
}

export interface NpmWhoamiCall {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv | undefined;
}

export function fakeRunnerForWhoami(
  result: Partial<CommandResult>,
  calls: NpmWhoamiCall[] = [],
): { runner: CommandRunner; calls: NpmWhoamiCall[] } {
  const runner: CommandRunner = (command, args, options) => {
    calls.push({ command, args: [...args], env: options?.env });
    return {
      status: result.status ?? 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      ...(result.error === undefined ? {} : { error: result.error }),
    };
  };
  return { runner, calls };
}
