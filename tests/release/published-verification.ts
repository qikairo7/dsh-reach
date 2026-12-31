import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'e2e';
import {
  DEFAULT_PACKAGE_NAME,
  DEFAULT_TAG,
  DEFAULT_VERSION,
  FULL_SHA_A,
  FULL_SHA_B,
  createTarballFixture,
  makeTempDir,
  removeTempDir,
  sha1Hex,
  sha256Hex,
  sha512Integrity,
} from '../support/release-helpers.ts';
import { cli, helpers, manifest, packageUrl } from '../support/release-e2e.ts';

const metadataUrl = `https://registry.npmjs.org/${encodeURIComponent(DEFAULT_PACKAGE_NAME)}`;
const repo = 'https://api.github.com/repos/' + DEFAULT_PACKAGE_NAME.slice(1);
const tagUrl = repo + '/git/ref/tags/' + DEFAULT_TAG;
const releaseUrl = repo + '/releases/tags/' + DEFAULT_TAG;
const sumsUrl = repo + '/releases/assets/102';
const assetUrl = repo + '/releases/assets/101';

type Mode =
  'match' | 'bytes' | 'integrity' | 'shasum' | 'metadata-unavailable' | 'tarball-unavailable' | 'delayed' | 'changed' | 'deadline';
function fixture() {
  const dir = makeTempDir();
  try {
    const tarball = createTarballFixture(dir, 'published.tgz');
    const bytes = readFileSync(tarball);
    const digest = sha256Hex(bytes);
    writeFileSync(
      join(dir, 'offline.mjs'),
      `
import { readFileSync, appendFileSync } from 'node:fs';
import { createMockPublishedWorld } from ${JSON.stringify(helpers)};
const world = createMockPublishedWorld(readFileSync(process.env.TARBALL), JSON.parse(process.env.REMOTE));
const mode = process.env.NPM_MODE;
if (mode === 'changed') world.tarball.fill(0);
const timer = globalThis.setTimeout;
const realNow = Date.now;
let elapsed = 0;
let checks = 0;
Date.now = () => realNow() + elapsed;
globalThis.setTimeout = (fn, delay, ...args) => {
  appendFileSync('waits.log', String(delay) + '\\n');
  elapsed += mode === 'deadline' ? 600_000 : Number(delay);
  return timer(fn, 0, ...args);
};
globalThis.fetch = async (url, init) => {
  if (init.method !== 'GET') throw new Error('unexpected request');
  appendFileSync('requests.log', url.href + '\\n');
  if (url.href === ${JSON.stringify(packageUrl)}) {
    if (mode === 'bytes') return new Response('npm-only');
    if (mode === 'tarball-unavailable') return new Response('', { status: 503 });
  }
  if (url.href === ${JSON.stringify(metadataUrl)}) {
    if (mode === 'metadata-unavailable')
      return new Response(new ReadableStream({ start(controller) { controller.error(new Error('offline')); } }));
    if (mode === 'delayed' && ++checks === 7) world.npmLatest = ${JSON.stringify(DEFAULT_VERSION)};
    if (['bytes', 'integrity', 'shasum'].includes(mode)) {
      const body = await (await world.fetchImpl(url, init)).json();
      const dist = body.versions[${JSON.stringify(DEFAULT_VERSION)}].dist;
      dist.integrity = process.env.NPM_INTEGRITY;
      dist.shasum = process.env.NPM_SHASUM;
      return Response.json(body);
    }
  }
  return world.fetchImpl(url, init);
};
`,
    );
    const log = join(dir, 'requests.log');
    const timerLog = join(dir, 'waits.log');
    const output = join(dir, 'output');
    const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(Boolean);
    function verify(remote: Record<string, unknown>, mode: Mode = 'match') {
      for (const file of [log, timerLog, output]) writeFileSync(file, '');
      const npmBytes = mode === 'bytes' ? Buffer.from('npm-only') : bytes;
      const result = cli(dir, 'verify-published.ts', [DEFAULT_PACKAGE_NAME.slice(1), DEFAULT_TAG, FULL_SHA_A, DEFAULT_VERSION], {
        TARBALL: tarball,
        REMOTE: JSON.stringify(remote),
        NPM_MODE: mode,
        NPM_INTEGRITY: mode === 'integrity' ? sha512Integrity(Buffer.from('different-bytes')) : sha512Integrity(npmBytes),
        NPM_SHASUM: mode === 'shasum' ? '0'.repeat(40) : sha1Hex(npmBytes),
        GITHUB_OUTPUT: output,
      });
      return { ...result, requests: lines(log), waits: lines(timerLog).map(Number), output: readFileSync(output, 'utf8') };
    }
    manifest(dir, '0.6.0');
    return {
      dir,
      digest,
      verify,
      [Symbol.dispose]() {
        removeTempDir(dir);
      },
    };
  } catch (error) {
    removeTempDir(dir);
    throw error;
  }
}

type Run = ReturnType<ReturnType<typeof fixture>['verify']>;

function rejected(result: Run, reason: string) {
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(result.stderr).not.toContain('package.json version');
  expect(result.stdout).toBe('');
  expect(result.output).toBe('');
}

function verified(result: Run, digest: string) {
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('published verification ok: ' + DEFAULT_PACKAGE_NAME + '@0.6.1 v0.6.1 -> ' + FULL_SHA_A);
  expect(result.stdout).toContain('sha256=' + digest + ' npm=0.6.1');
  expect(result.output).toBe('artifact_digest=' + digest + '\n');
}

function expectAttempts(result: Run, attempts: number, final: string[]) {
  const metadata = Array.from({ length: attempts }, () => [tagUrl, metadataUrl]).flat();
  expect(result.requests.toSorted()).toEqual([...metadata, ...final].toSorted());
  expect(result.waits).toHaveLength(attempts - 1);
  expect(result.waits.every((delay) => Number.isSafeInteger(delay) && delay > 0)).toBe(true);
  if (result.waits.reduce((total, delay) => total + delay, 0) > 600_000)
    throw new Error('published verification retry waits exceed the 10-minute budget');
}

export function runPublishedRetryChecks() {
  using f = fixture();
  const outdated = { npmLatest: '0.6.0' };
  const expired = f.verify(outdated);
  rejected(expired, 'npm latest does not match 0.6.1 after 12 attempts');
  expectAttempts(expired, 12, []);
  const deadline = f.verify(outdated, 'deadline');
  rejected(deadline, 'published verification budget exhausted');
  expect(deadline.requests.toSorted()).toEqual([tagUrl, metadataUrl].toSorted());
  expect(deadline.waits).toHaveLength(1);
  const delayed = f.verify(outdated, 'delayed');
  verified(delayed, f.digest);
  expectAttempts(delayed, 7, [releaseUrl, sumsUrl, assetUrl, packageUrl]);
  const changed = f.verify({}, 'changed');
  rejected(changed, 'GitHub release tarball digest does not match SHA256SUMS');
  expectAttempts(changed, 1, [releaseUrl, sumsUrl]);
}

export function runPublishedVerificationChecks() {
  using f = fixture();
  for (const version of ['0.6.0', '0.6.1']) {
    manifest(f.dir, version);
    const result = f.verify({});
    verified(result, f.digest);
    expectAttempts(result, 1, [releaseUrl, sumsUrl, assetUrl, packageUrl]);
  }
  manifest(f.dir, '0.6.0');
  for (const [remote, reason, attempts] of [
    [{ tagSha: FULL_SHA_B }, 'GitHub tag does not point at the exact published commit', 1],
    [{ omitAssets: ['SHA256SUMS'] }, 'GitHub release asset SHA256SUMS is not visible yet after 12 attempts', 12],
  ] as const) {
    const result = f.verify(remote);
    rejected(result, reason);
    expect(result.requests.filter((url) => url === tagUrl)).toHaveLength(attempts);
    expect(result.requests).not.toContain(packageUrl);
  }
  for (const [mode, reason] of [
    ['bytes', 'npm tarball does not match the GitHub Release tarball'],
    ['integrity', 'npm tarball integrity does not match registry metadata'],
    ['shasum', 'npm tarball shasum does not match registry metadata'],
  ] as const) {
    const result = f.verify({}, mode);
    rejected(result, reason);
    expectAttempts(result, 1, [releaseUrl, sumsUrl, assetUrl, packageUrl]);
  }
  for (const [mode, reason] of [
    ['metadata-unavailable', 'npm metadata response body could not be read'],
    ['tarball-unavailable', 'npm tarball returned HTTP 503'],
  ] as const) {
    const result = f.verify({}, mode);
    rejected(result, reason);
    const attempts = result.requests.filter((url) => url === tagUrl).length;
    expect(attempts).toBeGreaterThan(0);
    expect(result.requests.filter((url) => url === packageUrl)).toHaveLength(mode === 'metadata-unavailable' ? 0 : attempts);
  }
}
