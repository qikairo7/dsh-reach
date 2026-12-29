import { createHash } from 'node:crypto';

export const GITHUB_API_ORIGIN = 'https://api.github.com';
export const NPM_REGISTRY_ORIGIN = 'https://registry.npmjs.org';
export const GITHUB_ASSET_REDIRECT_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
export const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
export const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
export const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
export const REPOSITORY = /^[A-Za-z0-9_.-]+\/dsh-reach$/u;
export const SHA256SUM_LINE = /^([0-9a-f]{64})  ([^/\\\r\n]+)$/u;
export const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/u;
export const SHA1SUM = /^[0-9a-f]{40}$/u;
export const GITHUB_ASSET_DIGEST = /^sha256:[0-9a-f]{64}$/u;
export const REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_BUDGET_MS = 10 * 60_000;
export const DEFAULT_DELAY_MS = 30_000;
export const MAX_ATTEMPTS = 12;
export const MAX_DELAY_MS = 60_000;
export const MAX_REDIRECTS = 3;
export const MAX_TARBALL_BYTES = 100 * 1024 * 1024;
export const MAX_CHECKSUM_BYTES = 1024 * 1024;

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

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  digest: string;
  state: string;
}

export interface ReleaseVerification {
  releaseTarballName: string;
  tarballBuffer: Buffer;
  tarballSha256: string;
}

export interface NpmMetadata {
  npmLatest: string;
  tarballUrl: URL;
  integrity: string;
  shasum: string;
}

export class PublishedVerificationError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = 'PublishedVerificationError';
    this.retryable = retryable;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new PublishedVerificationError(`${label} must be an object`);
  return value;
}

export function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function requireString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new PublishedVerificationError(`${label}.${key} must be a string`);
  return value;
}

export function requireBoolean(record: Record<string, unknown>, key: string, label: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') throw new PublishedVerificationError(`${label}.${key} must be a boolean`);
  return value;
}

export function requireNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new PublishedVerificationError(`${label}.${key} must be a finite number`);
  return value;
}

export function requireArray(record: Record<string, unknown>, key: string, label: string): readonly unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) throw new PublishedVerificationError(`${label}.${key} must be an array`);
  return value;
}

export function sha256Hex(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function sha512Integrity(value: Buffer): string {
  return 'sha512-' + createHash('sha512').update(value).digest('base64');
}

export function sha1Hex(value: Buffer): string {
  return createHash('sha1').update(value).digest('hex');
}

export function expectedReleaseTarballName(packageName: string, version: string): string {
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

export function githubApiUrl(path: string): URL {
  return fixedUrl(GITHUB_API_ORIGIN, path, 'GitHub API');
}

export function npmMetadataUrl(packageName: string): URL {
  return fixedUrl(NPM_REGISTRY_ORIGIN, `/${encodeURIComponent(packageName)}`, 'npm registry');
}

export function validateNpmTarballUrl(raw: string, packageName: string, version: string): URL {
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

export function validateGitHubAssetRedirect(raw: string): URL {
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

export function statusRetryable(status: number): boolean {
  return status === 404 || status === 408 || status === 409 || status === 429 || status >= 500;
}

export function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}
