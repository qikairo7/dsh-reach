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

export function runPublishedVerificationChecks() {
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
}
