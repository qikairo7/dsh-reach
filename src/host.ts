import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

import { webError } from './errors.ts';

const ALLOW_PRIVATE_ENV = 'DSH_WEB_HTTP_ALLOW_PRIVATE';

export function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./u, '');
}

export function hostMatchesDomain(url: string, domain: string | undefined): boolean {
  if (typeof domain !== 'string') return false;
  try {
    const host = normalizeHostname(new URL(url).hostname);
    const target = normalizeHostname(domain);
    return host === target || host.endsWith(`.${target}`);
  } catch {
    return false;
  }
}

export function registrableDomain(url: string): string | undefined {
  try {
    const host = normalizeHostname(new URL(url).hostname.replace(/^\[|\]$/gu, ''));
    if (isIP(host) !== 0 || !host.includes('.')) return host;
    return host.split('.').slice(-2).join('.');
  } catch {
    return undefined;
  }
}

export function resolveAllAddresses(hostname: string): Promise<LookupAddress[]> {
  return dnsLookup(hostname, { all: true });
}

export function privateNetworkAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[ALLOW_PRIVATE_ENV];
  return typeof value === 'string' && /^(?:1|true|yes|on)$/iu.test(value.trim());
}

interface LookupAddress {
  readonly address: string;
  readonly family: number;
}

export type LookupEntry = { readonly address?: unknown; readonly family?: number } | string;

export interface PublicUrlOptions {
  readonly lookup?: (hostname: string) => Promise<readonly LookupEntry[]>;
  readonly env?: NodeJS.ProcessEnv;
}

export const BLOCKED_IPV4_RANGES: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4ToInt(address: string): number | undefined {
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return undefined;
    value = value * 256 + octet;
  }
  return value;
}

function isBlockedIPv4(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === undefined) return false;
  return BLOCKED_IPV4_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === ((ipv4ToInt(network) as number) & mask);
  });
}

function firstHextet(address: string): number {
  const head = address.split('::')[0];
  const first = head.split(':')[0];
  return first === '' ? 0 : Number.parseInt(first, 16);
}

function isBlockedIPv6(address: string): boolean {
  const value = address.toLowerCase().split('%')[0];
  const embedded = /(\d+\.\d+\.\d+\.\d+)$/u.exec(value);
  if (embedded !== null) return isBlockedIPv4(embedded[1]);
  const group = firstHextet(value);
  if (group === 0) return true;
  if ((group & 0xfe00) === 0xfc00) return true;
  if ((group & 0xffc0) === 0xfe80) return true;
  if ((group & 0xff00) === 0xff00) return true;
  return false;
}

export function isPrivateAddress(address: unknown): boolean {
  if (typeof address !== 'string') return false;
  const value = address.trim().replace(/^\[|\]$/gu, '');
  const kind = isIP(value);
  if (kind === 4) return isBlockedIPv4(value);
  if (kind === 6) return isBlockedIPv6(value);
  return false;
}

function privateUrlError(address: string) {
  return webError(`HTTP fetch blocked: host resolves to a private or reserved address (${address})`, 'WEB_PRIVATE_URL');
}

function unresolvedUrlError(host: string, cause?: unknown) {
  return webError(`HTTP fetch blocked: host could not be resolved at validation time (${host})`, 'WEB_PRIVATE_URL', { cause });
}

function isLocalhostName(host: string): boolean {
  const name = host.replace(/\.$/u, '');
  return name === 'localhost' || name.endsWith('.localhost');
}

export function assertPublicLiteralHost(value: string, options: { readonly env?: NodeJS.ProcessEnv } = {}): void {
  const { env = process.env } = options;
  if (privateNetworkAllowed(env)) return;
  let host: string;
  try {
    host = new URL(value).hostname.replace(/^\[|\]$/gu, '');
  } catch {
    return;
  }
  if (isLocalhostName(host) || isPrivateAddress(host)) {
    throw webError(`HTTP fetch blocked: host is a private or reserved address (${host})`, 'WEB_PRIVATE_URL');
  }
}

export async function assertPublicHttpUrl(
  value: string,
  options: PublicUrlOptions = {},
): Promise<Array<{ address: string; family: number }> | undefined> {
  const { lookup = resolveAllAddresses, env = process.env } = options;
  if (privateNetworkAllowed(env)) return undefined;
  const host = new URL(value).hostname.replace(/^\[|\]$/gu, '');
  const literal = isIP(host);
  if (literal !== 0) {
    if (isPrivateAddress(host)) throw privateUrlError(host);
    return [{ address: host, family: literal }];
  }
  let resolved: readonly LookupEntry[];
  try {
    resolved = await lookup(host);
  } catch (error) {
    throw unresolvedUrlError(host, error);
  }
  const addresses: Array<{ address: string; family: number }> = [];
  for (const entry of resolved) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (typeof address !== 'string') continue;
    if (isPrivateAddress(address)) throw privateUrlError(address);
    const family = typeof entry === 'object' && entry !== null && typeof entry.family === 'number' ? entry.family : isIP(address);
    addresses.push({ address, family });
  }
  if (addresses.length === 0) throw unresolvedUrlError(host);
  return addresses;
}

export function githubFetchTarget(url: string): GithubFetchTarget | undefined {
  let parsed: URL;
  try {
    parsed = new URL(String(url));
  } catch {
    return undefined;
  }
  const host = normalizeHostname(parsed.hostname);
  if (host !== 'github.com') return undefined;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 2) return { kind: 'readme', owner: segments[0], repo: segments[1] };
  if (segments.length === 4 && (segments[2] === 'issues' || segments[2] === 'pull') && /^\d+$/u.test(segments[3])) {
    const kind: 'pull' | 'issue' = segments[2] === 'pull' ? 'pull' : 'issue';
    return { kind, owner: segments[0], repo: segments[1], number: Number(segments[3]) };
  }
  if (segments[2] === 'releases') {
    if (segments.length === 3) return { kind: 'releases', owner: segments[0], repo: segments[1] };
    if (segments.length === 4 && segments[3] === 'latest') {
      return { kind: 'release-latest', owner: segments[0], repo: segments[1] };
    }
    if (segments.length >= 5 && segments[3] === 'tag') {
      const tag = decodePathText(segments.slice(4).join('/'));
      if (tag.length > 0) return { kind: 'release-tag', owner: segments[0], repo: segments[1], tag };
    }
  }
  return undefined;
}

function decodePathText(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export type GithubFetchTarget =
  | { readonly kind: 'readme'; readonly owner: string; readonly repo: string }
  | { readonly kind: 'releases'; readonly owner: string; readonly repo: string }
  | { readonly kind: 'release-latest'; readonly owner: string; readonly repo: string }
  | { readonly kind: 'issue'; readonly owner: string; readonly repo: string; readonly number: number }
  | { readonly kind: 'pull'; readonly owner: string; readonly repo: string; readonly number: number }
  | { readonly kind: 'release-tag'; readonly owner: string; readonly repo: string; readonly tag: string };

export interface BilibiliFetchTarget {
  readonly bvid: string;
  readonly page?: number;
}

const BILI_BV = /^BV1[0-9A-Za-z]{9}$/u;

export function bilibiliFetchTarget(url: string): BilibiliFetchTarget | undefined {
  let parsed: URL;
  try {
    parsed = new URL(String(url));
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:') return undefined;
  if (normalizeHostname(parsed.hostname) !== 'bilibili.com') return undefined;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length !== 2 || segments[0] !== 'video') return undefined;
  const bvid = segments[1].split('.')[0] ?? '';
  if (!BILI_BV.test(bvid)) return undefined;
  const raw = Number(parsed.searchParams.get('p'));
  const page = Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
  return { bvid, ...(page === undefined ? {} : { page }) };
}
