#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GITHUB_API_ORIGIN = 'https://api.github.com';
const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org';
const GITHUB_ASSET_REDIRECT_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/dsh-reach$/u;
const SHA256SUM_LINE = /^([0-9a-f]{64})  ([^/\\\r\n]+)$/u;
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/u;
const SHA1SUM = /^[0-9a-f]{40}$/u;
const GITHUB_ASSET_DIGEST = /^sha256:[0-9a-f]{64}$/u;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BUDGET_MS = 10 * 60_000;
const DEFAULT_DELAY_MS = 30_000;
const MAX_ATTEMPTS = 12;
const MAX_DELAY_MS = 60_000;
const MAX_REDIRECTS = 3;
const MAX_TARBALL_BYTES = 100 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 1024 * 1024;
const NODE_COMMAND = 'node';
const USAGE = `usage: ${NODE_COMMAND} scripts/verify-published.ts <repository> <tag> <sha> <version>`;

export interface PublishedVerification {
  repository: string;
  packageName: string;
  version: string;
  tag: string;
  sha: string;
  releaseTarballName: string;
  tarballSha256: string;
  npmLatest: string;
}

export type VerifyFetch = (url: URL, init: RequestInit) => Promise<Response>;

export interface VerifyPublishedOptions {
  repository: string;
  packageName: string;
  version: string;
  tag: string;
  sha: string;
  token?: string;
  fetchImpl?: VerifyFetch;
  attempts?: number;
  delayMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  log?: (message: string) => void;
}

interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  digest: string;
  state: string;
}

interface ReleaseVerification {
  releaseTarballName: string;
  tarballBuffer: Buffer;
  tarballSha256: string;
}

interface NpmMetadata {
  npmLatest: string;
  tarballUrl: URL;
  integrity: string;
  shasum: string;
}

class PublishedVerificationError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = 'PublishedVerificationError';
    this.retryable = retryable;
  }
}

const defaultFetch: VerifyFetch = (url, init) => globalThis.fetch(url, init);
const defaultSleep = (milliseconds: number) =>
  new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, milliseconds);
  });

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new PublishedVerificationError(`${label} must be an object`);
  return value;
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function requireString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new PublishedVerificationError(`${label}.${key} must be a string`);
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string, label: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') throw new PublishedVerificationError(`${label}.${key} must be a boolean`);
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new PublishedVerificationError(`${label}.${key} must be a finite number`);
  return value;
}

function requireArray(record: Record<string, unknown>, key: string, label: string): readonly unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) throw new PublishedVerificationError(`${label}.${key} must be an array`);
  return value;
}

function sha256Hex(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function sha512Integrity(value: Buffer): string {
  return 'sha512-' + createHash('sha512').update(value).digest('base64');
}

function sha1Hex(value: Buffer): string {
  return createHash('sha1').update(value).digest('hex');
}

function expectedReleaseTarballName(packageName: string, version: string): string {
  const match = /^(?:@([^/]+)\/)?([^/]+)$/u.exec(packageName);
  if (match === null) throw new PublishedVerificationError(`package name is invalid: ${packageName}`);
  const scope = match[1];
  const name = match[2];
  return scope === undefined ? `${name}-${version}.tgz` : `${scope}-${name}-${version}.tgz`;
}

function expectedNpmTarballName(packageName: string, version: string): string {
  const name = packageName.includes('/') ? packageName.slice(packageName.indexOf('/') + 1) : packageName;
  return `${name}-${version}.tgz`;
}

function expectedNpmTarballPath(packageName: string, version: string): string {
  return `/${packageName}/-/${expectedNpmTarballName(packageName, version)}`;
}

function rawUrlPathname(raw: string): string | null {
  const scheme = raw.indexOf('://');
  if (scheme < 0) return null;
  const start = raw.indexOf('/', scheme + 3);
  if (start < 0) return null;
  const rest = raw.slice(start);
  const end = rest.search(/[?#]/u);
  return end < 0 ? rest : rest.slice(0, end);
}

function fixedUrl(origin: string, path: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(path, origin);
  } catch {
    throw new PublishedVerificationError(`${label} URL is invalid`);
  }
  if (url.origin !== origin || url.username !== '' || url.password !== '')
    throw new PublishedVerificationError(`${label} must use the fixed official endpoint`);
  return url;
}

function githubApiUrl(path: string): URL {
  return fixedUrl(GITHUB_API_ORIGIN, path, 'GitHub API');
}

function npmMetadataUrl(packageName: string): URL {
  return fixedUrl(NPM_REGISTRY_ORIGIN, `/${encodeURIComponent(packageName)}`, 'npm registry');
}

function validateNpmTarballUrl(raw: string, packageName: string, version: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PublishedVerificationError('npm tarball URL is invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== NPM_REGISTRY_ORIGIN ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    url.search !== '' ||
    url.hash !== ''
  )
    throw new PublishedVerificationError('npm tarball URL must use the fixed official registry endpoint');
  const rawPath = rawUrlPathname(raw);
  if (rawPath === null) throw new PublishedVerificationError('npm tarball URL must target the exact package path');
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    throw new PublishedVerificationError('npm tarball URL path is invalid');
  }
  if (decodedPath.includes('\\') || decodedPath.split('/').some((segment) => segment === '.' || segment === '..'))
    throw new PublishedVerificationError('npm tarball URL must not contain dot segments');
  const expectedPath = expectedNpmTarballPath(packageName, version);
  if (decodedPath !== expectedPath) throw new PublishedVerificationError(`npm tarball URL must target ${expectedPath}`);
  return url;
}

function validateGitHubAssetRedirect(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PublishedVerificationError('GitHub asset redirect URL is invalid');
  }
  if (
    url.protocol !== 'https:' ||
    !GITHUB_ASSET_REDIRECT_HOSTS.has(url.hostname) ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    url.hash !== ''
  )
    throw new PublishedVerificationError('GitHub asset redirect must stay on an official release host');
  return url;
}

function statusRetryable(status: number): boolean {
  return status === 404 || status === 408 || status === 409 || status === 429 || status >= 500;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchOrNetworkError(fetchImpl: VerifyFetch, url: URL, init: RequestInit, label: string): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    if (error instanceof PublishedVerificationError) throw error;
    throw new PublishedVerificationError(`${label} network request failed`, true);
  }
}

async function parseJsonResponse(response: Response, label: string): Promise<unknown> {
  if (response.status !== 200)
    throw new PublishedVerificationError(`${label} returned HTTP ${response.status}`, statusRetryable(response.status));
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new PublishedVerificationError(`${label} response body could not be read`, true);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new PublishedVerificationError(`${label} returned invalid JSON`, true);
  }
}

async function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    return;
  }
}

async function responseBuffer(response: Response, label: string, maxBytes: number): Promise<Buffer> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes)
      throw new PublishedVerificationError(`${label} has invalid size`);
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        await cancelReader(reader);
        throw new PublishedVerificationError(`${label} exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (error) {
    if (error instanceof PublishedVerificationError) throw error;
    await cancelReader(reader);
    throw new PublishedVerificationError(`${label} response body could not be read`, true);
  }
  return Buffer.concat(chunks, total);
}

async function fetchGitHubJson(fetchImpl: VerifyFetch, path: string, token: string, label: string): Promise<unknown> {
  const headers = new Headers({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-reach-verify-published',
  });
  if (token !== '') headers.set('Authorization', `Bearer ${token}`);
  const response = await fetchOrNetworkError(fetchImpl, githubApiUrl(path), { method: 'GET', headers, redirect: 'manual' }, label);
  return parseJsonResponse(response, label);
}

async function fetchNpmJson(fetchImpl: VerifyFetch, packageName: string): Promise<unknown> {
  const headers = new Headers({ Accept: 'application/json', 'User-Agent': 'dsh-reach-verify-published' });
  const response = await fetchOrNetworkError(
    fetchImpl,
    npmMetadataUrl(packageName),
    { method: 'GET', headers, redirect: 'manual' },
    'npm metadata',
  );
  return parseJsonResponse(response, 'npm metadata');
}

async function fetchNpmTarball(fetchImpl: VerifyFetch, url: URL): Promise<Buffer> {
  if (url.origin !== NPM_REGISTRY_ORIGIN || url.username !== '' || url.password !== '')
    throw new PublishedVerificationError('npm tarball URL must use the fixed official registry endpoint');
  const headers = new Headers({ 'User-Agent': 'dsh-reach-verify-published' });
  const response = await fetchOrNetworkError(fetchImpl, url, { method: 'GET', headers, redirect: 'manual' }, 'npm tarball');
  if (isRedirectStatus(response.status))
    throw new PublishedVerificationError('npm tarball must not redirect away from the official registry');
  if (response.status !== 200)
    throw new PublishedVerificationError(`npm tarball returned HTTP ${response.status}`, statusRetryable(response.status));
  return responseBuffer(response, 'npm tarball', MAX_TARBALL_BYTES);
}

async function fetchGitHubAsset(
  fetchImpl: VerifyFetch,
  repository: string,
  assetId: number,
  token: string,
  label: string,
  maxBytes: number,
): Promise<Buffer> {
  const apiHeaders = new Headers({
    Accept: 'application/octet-stream',
    'User-Agent': 'dsh-reach-verify-published',
  });
  if (token !== '') apiHeaders.set('Authorization', `Bearer ${token}`);
  let currentUrl = githubApiUrl(`/repos/${repository}/releases/assets/${assetId}`);
  let response = await fetchOrNetworkError(fetchImpl, currentUrl, { method: 'GET', headers: apiHeaders, redirect: 'manual' }, label);
  let redirects = 0;
  while (isRedirectStatus(response.status)) {
    if (redirects >= MAX_REDIRECTS) throw new PublishedVerificationError(`${label} exceeded redirect limit`);
    const location = response.headers.get('location');
    if (location === null || location === '') throw new PublishedVerificationError(`${label} redirect is missing a location`);
    let resolved: URL;
    try {
      resolved = new URL(location, currentUrl);
    } catch {
      throw new PublishedVerificationError(`${label} redirect URL is invalid`);
    }
    currentUrl = validateGitHubAssetRedirect(resolved.href);
    const redirectHeaders = new Headers({
      Accept: 'application/octet-stream',
      'User-Agent': 'dsh-reach-verify-published',
    });
    response = await fetchOrNetworkError(fetchImpl, currentUrl, { method: 'GET', headers: redirectHeaders, redirect: 'manual' }, label);
    redirects += 1;
  }
  if (response.status !== 200) {
    const retryable = (redirects > 0 && response.status === 403) || statusRetryable(response.status);
    throw new PublishedVerificationError(`${label} returned HTTP ${response.status}`, retryable);
  }
  return responseBuffer(response, label, maxBytes);
}

function parseReleaseAsset(value: unknown, index: number): ReleaseAsset {
  const label = `GitHub release assets[${index}]`;
  const record = asRecord(value, label);
  const id = requireNumber(record, 'id', label);
  if (!Number.isSafeInteger(id) || id <= 0) throw new PublishedVerificationError(`${label}.id must be a positive integer`);
  const name = requireString(record, 'name', label);
  if (name === '' || /[/\\\r\n]/u.test(name)) throw new PublishedVerificationError(`${label}.name must be a plain filename`);
  const size = requireNumber(record, 'size', label);
  if (!Number.isSafeInteger(size) || size < 0) throw new PublishedVerificationError(`${label}.size must be a non-negative integer`);
  const state = requireString(record, 'state', label);
  if (state !== 'uploaded') throw new PublishedVerificationError(`${label} is not uploaded yet`, true);
  if (!hasOwn(record, 'digest') || record.digest === null || record.digest === undefined)
    throw new PublishedVerificationError(`${label}.digest is not visible yet`, true);
  const digest = requireString(record, 'digest', label);
  if (!GITHUB_ASSET_DIGEST.test(digest)) throw new PublishedVerificationError(`${label}.digest must be a sha256 digest`);
  return { id, name, size, digest, state };
}

function parseChecksums(text: string, expectedTarballName: string): string {
  const lines = text.split(/\r?\n/u).filter((line) => line.length > 0);
  if (lines.length !== 1) throw new PublishedVerificationError('SHA256SUMS must contain exactly one tarball entry');
  const match = SHA256SUM_LINE.exec(lines[0]);
  if (match === null) throw new PublishedVerificationError('SHA256SUMS entry is invalid');
  const digest = match[1];
  const filename = match[2];
  if (filename !== expectedTarballName) throw new PublishedVerificationError('SHA256SUMS entry does not match the release tarball');
  return digest;
}

async function verifyGitHubTag(fetchImpl: VerifyFetch, repository: string, tag: string, sha: string, token: string): Promise<void> {
  const raw = await fetchGitHubJson(fetchImpl, `/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`, token, 'GitHub tag ref');
  const ref = asRecord(raw, 'GitHub tag ref');
  if (requireString(ref, 'ref', 'GitHub tag ref') !== `refs/tags/${tag}`)
    throw new PublishedVerificationError('GitHub tag ref name does not match the release tag');
  const object = asRecord(ref.object, 'GitHub tag ref object');
  const objectType = requireString(object, 'type', 'GitHub tag ref object');
  const objectSha = requireString(object, 'sha', 'GitHub tag ref object');
  if (!FULL_SHA.test(objectSha)) throw new PublishedVerificationError('GitHub tag ref object sha is not a full commit hash');
  if (objectType === 'commit') {
    if (objectSha !== sha) throw new PublishedVerificationError('GitHub tag does not point at the exact published commit');
    return;
  }
  if (objectType !== 'tag') throw new PublishedVerificationError(`GitHub tag ref points at unsupported object type ${objectType}`);
  const annotatedRaw = await fetchGitHubJson(fetchImpl, `/repos/${repository}/git/tags/${objectSha}`, token, 'GitHub annotated tag');
  const annotated = asRecord(annotatedRaw, 'GitHub annotated tag');
  const target = asRecord(annotated.object, 'GitHub annotated tag object');
  if (requireString(target, 'type', 'GitHub annotated tag object') !== 'commit')
    throw new PublishedVerificationError('GitHub annotated tag does not target a commit');
  if (requireString(target, 'sha', 'GitHub annotated tag object') !== sha)
    throw new PublishedVerificationError('GitHub annotated tag does not point at the exact published commit');
}

async function verifyGitHubRelease(
  fetchImpl: VerifyFetch,
  repository: string,
  tag: string,
  version: string,
  packageName: string,
  token: string,
): Promise<ReleaseVerification> {
  const raw = await fetchGitHubJson(fetchImpl, `/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`, token, 'GitHub release');
  const release = asRecord(raw, 'GitHub release');
  if (requireString(release, 'tag_name', 'GitHub release') !== tag)
    throw new PublishedVerificationError('GitHub release tag does not match the release tag');
  if (requireBoolean(release, 'draft', 'GitHub release')) throw new PublishedVerificationError('GitHub release is still a draft', true);
  if (requireBoolean(release, 'prerelease', 'GitHub release'))
    throw new PublishedVerificationError('GitHub release must not be a prerelease');
  const publishedAt = release.published_at;
  if (publishedAt === null || publishedAt === undefined) throw new PublishedVerificationError('GitHub release is not published yet', true);
  if (typeof publishedAt !== 'string' || publishedAt.trim() === '' || Number.isNaN(Date.parse(publishedAt)))
    throw new PublishedVerificationError('GitHub release published_at is invalid');
  const assetValues = requireArray(release, 'assets', 'GitHub release');
  const assets = assetValues.map((value, index) => parseReleaseAsset(value, index));
  const names = new Set<string>();
  for (const asset of assets) {
    if (names.has(asset.name)) throw new PublishedVerificationError(`GitHub release contains duplicate asset ${asset.name}`);
    names.add(asset.name);
  }
  const expectedTarballName = expectedReleaseTarballName(packageName, version);
  const tarballs = assets.filter((asset) => asset.name.endsWith('.tgz'));
  if (tarballs.length === 0) throw new PublishedVerificationError('GitHub release tarball asset is not visible yet', true);
  if (tarballs.length !== 1) throw new PublishedVerificationError('GitHub release must contain exactly one tarball asset');
  const tarballAsset = tarballs[0];
  if (tarballAsset === undefined) throw new PublishedVerificationError('GitHub release tarball asset is missing');
  if (tarballAsset.name !== expectedTarballName)
    throw new PublishedVerificationError(`GitHub release tarball must be named ${expectedTarballName}`);
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  for (const required of [expectedTarballName, 'SHA256SUMS', 'engineering-changelog.json', 'engineering-changelog.md']) {
    if (!byName.has(required)) throw new PublishedVerificationError(`GitHub release asset ${required} is not visible yet`, true);
  }
  const checksumsAsset = byName.get('SHA256SUMS');
  if (checksumsAsset === undefined) throw new PublishedVerificationError('GitHub release SHA256SUMS asset is missing', true);
  const checksumsBuffer = await fetchGitHubAsset(
    fetchImpl,
    repository,
    checksumsAsset.id,
    token,
    'GitHub release SHA256SUMS asset',
    MAX_CHECKSUM_BYTES,
  );
  if (checksumsBuffer.length !== checksumsAsset.size)
    throw new PublishedVerificationError('GitHub release SHA256SUMS size does not match metadata');
  if (`sha256:${sha256Hex(checksumsBuffer)}` !== checksumsAsset.digest)
    throw new PublishedVerificationError('GitHub release SHA256SUMS digest does not match metadata');
  const expectedTarballSha256 = parseChecksums(checksumsBuffer.toString('utf8'), expectedTarballName);
  if (tarballAsset.digest !== `sha256:${expectedTarballSha256}`)
    throw new PublishedVerificationError('GitHub release tarball digest does not match SHA256SUMS');
  const tarballBuffer = await fetchGitHubAsset(
    fetchImpl,
    repository,
    tarballAsset.id,
    token,
    'GitHub release tarball asset',
    MAX_TARBALL_BYTES,
  );
  if (tarballBuffer.length !== tarballAsset.size)
    throw new PublishedVerificationError('GitHub release tarball size does not match metadata');
  const actualTarballSha256 = sha256Hex(tarballBuffer);
  if (actualTarballSha256 !== expectedTarballSha256 || `sha256:${actualTarballSha256}` !== tarballAsset.digest)
    throw new PublishedVerificationError('GitHub release tarball bytes do not match the recorded digest');
  return {
    releaseTarballName: expectedTarballName,
    tarballBuffer,
    tarballSha256: actualTarballSha256,
  };
}

async function verifyNpmMetadata(fetchImpl: VerifyFetch, packageName: string, version: string): Promise<NpmMetadata> {
  const raw = await fetchNpmJson(fetchImpl, packageName);
  const metadata = asRecord(raw, 'npm metadata');
  const distTags = asRecord(metadata['dist-tags'], 'npm dist-tags');
  const latest = requireString(distTags, 'latest', 'npm dist-tags');
  if (latest !== version) throw new PublishedVerificationError(`npm latest does not match ${version}`, true);
  const versions = asRecord(metadata.versions, 'npm versions');
  if (!hasOwn(versions, version)) throw new PublishedVerificationError(`npm version ${version} is not visible yet`, true);
  const versionEntry = asRecord(versions[version], `npm version ${version}`);
  if (requireString(versionEntry, 'name', `npm version ${version}`) !== packageName)
    throw new PublishedVerificationError('npm version package name does not match package.json');
  if (requireString(versionEntry, 'version', `npm version ${version}`) !== version)
    throw new PublishedVerificationError('npm version metadata does not match the published version');
  const dist = asRecord(versionEntry.dist, 'npm dist');
  const tarballRaw = requireString(dist, 'tarball', 'npm dist');
  const tarballUrl = validateNpmTarballUrl(tarballRaw, packageName, version);
  const integrity = requireString(dist, 'integrity', 'npm dist');
  if (!SHA512_INTEGRITY.test(integrity)) throw new PublishedVerificationError('npm dist.integrity must be a sha512 integrity value');
  const shasum = requireString(dist, 'shasum', 'npm dist');
  if (!SHA1SUM.test(shasum)) throw new PublishedVerificationError('npm dist.shasum must be a sha1 digest');
  return { npmLatest: latest, tarballUrl, integrity, shasum };
}

async function verifyNpmTarball(fetchImpl: VerifyFetch, metadata: NpmMetadata): Promise<Buffer> {
  const npmTarball = await fetchNpmTarball(fetchImpl, metadata.tarballUrl);
  if (sha512Integrity(npmTarball) !== metadata.integrity)
    throw new PublishedVerificationError('npm tarball integrity does not match registry metadata');
  if (sha1Hex(npmTarball) !== metadata.shasum) throw new PublishedVerificationError('npm tarball shasum does not match registry metadata');
  return npmTarball;
}

async function verifyOnce(options: VerifyPublishedOptions, token: string, fetchImpl: VerifyFetch): Promise<PublishedVerification> {
  await verifyGitHubTag(fetchImpl, options.repository, options.tag, options.sha, token);
  const npmMetadata = await verifyNpmMetadata(fetchImpl, options.packageName, options.version);
  const release = await verifyGitHubRelease(fetchImpl, options.repository, options.tag, options.version, options.packageName, token);
  const npmTarball = await verifyNpmTarball(fetchImpl, npmMetadata);
  if (!release.tarballBuffer.equals(npmTarball))
    throw new PublishedVerificationError('npm tarball does not match the GitHub Release tarball');
  return {
    repository: options.repository,
    packageName: options.packageName,
    version: options.version,
    tag: options.tag,
    sha: options.sha,
    releaseTarballName: release.releaseTarballName,
    tarballSha256: release.tarballSha256,
    npmLatest: npmMetadata.npmLatest,
  };
}

function validateOptions(options: VerifyPublishedOptions): void {
  if (!REPOSITORY.test(options.repository)) throw new PublishedVerificationError('repository must be an owner/dsh-reach repository');
  if (!STABLE_VERSION.test(options.version)) throw new PublishedVerificationError('version must be a stable X.Y.Z version');
  if (options.tag !== `v${options.version}`) throw new PublishedVerificationError('tag must match v<version>');
  if (!FULL_SHA.test(options.sha)) throw new PublishedVerificationError('sha must be a full lowercase commit hash');
  if (!PACKAGE_NAME.test(options.packageName)) throw new PublishedVerificationError('packageName must be a valid npm package name');
  expectedReleaseTarballName(options.packageName, options.version);
  if (options.token !== undefined && /[\r\n\t ]/u.test(options.token))
    throw new PublishedVerificationError('GH_TOKEN contains invalid whitespace');
}

export async function verifyPublished(options: VerifyPublishedOptions): Promise<PublishedVerification> {
  validateOptions(options);
  const attempts = options.attempts ?? MAX_ATTEMPTS;
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > MAX_ATTEMPTS)
    throw new PublishedVerificationError(`attempts must be between 1 and ${MAX_ATTEMPTS}`);
  if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS)
    throw new PublishedVerificationError(`delayMs must be between 0 and ${MAX_DELAY_MS}`);
  const token = options.token ?? '';
  const baseFetch = options.fetchImpl ?? defaultFetch;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const deadline = now() + DEFAULT_BUDGET_MS;
  const remaining = () => deadline - now();
  const fetchImpl: VerifyFetch = async (url, init) => {
    const left = remaining();
    if (!Number.isFinite(left) || left <= 0) throw new PublishedVerificationError('published verification budget exhausted');
    try {
      return await baseFetch(url, {
        ...init,
        signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, Math.ceil(left)))),
      });
    } catch (error) {
      if (remaining() <= 0) throw new PublishedVerificationError('published verification budget exhausted');
      throw error;
    }
  };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (remaining() <= 0) throw new PublishedVerificationError('published verification budget exhausted');
    try {
      return await verifyOnce(options, token, fetchImpl);
    } catch (error) {
      if (!(error instanceof PublishedVerificationError)) throw error;
      if (!error.retryable) throw error;
      if (attempt === attempts) throw new PublishedVerificationError(`${error.message} after ${attempts} attempts`);
      log(`published verification attempt ${attempt}/${attempts} not ready: ${error.message}`);
      const left = remaining();
      if (left <= 0) throw new PublishedVerificationError('published verification budget exhausted');
      await sleep(Math.min(delayMs, left));
    }
  }
  throw new PublishedVerificationError('published verification failed');
}

export function assertPackageVersionCompatible(manifestVersion: unknown, releaseVersion: string): void {
  if (!STABLE_VERSION.test(releaseVersion)) {
    throw new PublishedVerificationError('release version must be a stable X.Y.Z version');
  }
  if (manifestVersion !== undefined && manifestVersion !== null && typeof manifestVersion !== 'string') {
    throw new PublishedVerificationError('package.json version must be a string when present');
  }
}

function assertTrustedVerifierCheckout(): void {
  const expected = process.env.VERIFIER_SHA;
  if (expected === undefined || expected === '') {
    if (process.env.GITHUB_ACTIONS === 'true') throw new PublishedVerificationError('VERIFIER_SHA is required in GitHub Actions');
    return;
  }
  if (!FULL_SHA.test(expected)) throw new PublishedVerificationError('VERIFIER_SHA must be a full lowercase commit hash');
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
  }).trim();
  if (actual !== expected) throw new PublishedVerificationError(`VERIFIER_SHA ${expected} does not match trusted checkout HEAD ${actual}`);
}

async function readRootManifest(): Promise<{ name: string; version?: unknown }> {
  let raw: string;
  try {
    raw = await readFile(resolve(process.cwd(), 'package.json'), 'utf8');
  } catch {
    throw new PublishedVerificationError('package.json could not be read');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PublishedVerificationError('package.json is not valid JSON');
  }
  const manifest = asRecord(parsed, 'package.json');
  const name = requireString(manifest, 'name', 'package.json');
  return { name, version: manifest.version };
}

async function main(argv: readonly string[]): Promise<void> {
  if (argv.length !== 4) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  assertTrustedVerifierCheckout();
  const repository = argv[0];
  const tag = argv[1];
  const sha = argv[2];
  const version = argv[3];
  const manifest = await readRootManifest();
  assertPackageVersionCompatible(manifest.version, version);
  const token = process.env.GH_TOKEN;
  const result = await verifyPublished({
    repository,
    packageName: manifest.name,
    tag,
    sha,
    version,
    token: token === undefined || token === '' ? undefined : token,
  });
  console.log(
    `published verification ok: ${result.packageName}@${result.version} ${result.tag} -> ${result.sha} tarball=${result.releaseTarballName} sha256=${result.tarballSha256} npm=${result.npmLatest}`,
  );
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath !== undefined && outputPath !== '') appendFileSync(outputPath, `artifact_digest=${result.tarballSha256}\n`, 'utf8');
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`::error::${errorMessage(error)}`);
    console.error(
      '::error::no automatic republish or overwrite; verify and repair the tag, GitHub Release assets, or npm version manually before rerunning.',
    );
    process.exitCode = 1;
  });
}
