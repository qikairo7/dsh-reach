import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

import { normalizeHostname } from './domains.ts';
import { webError } from './errors.ts';

export { hostMatchesDomain, normalizeHostname } from './domains.ts';

const ALLOW_PRIVATE_ENV = 'DSH_WEB_HTTP_ALLOW_PRIVATE';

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

export function requiresDirectFetch(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw webError('Web fetch URL is invalid', 'WEB_INVALID_URL', { cause });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw webError('Web fetch requires HTTP(S)', 'WEB_INVALID_URL');
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw webError('Web fetch URL must not contain user information', 'WEB_INVALID_URL');
  }
  if (parsed.search || parsed.hash) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return true;
  }
  if (/%[a-f\d]{2}|[?#\\\r\n\t]/iu.test(decoded)) return true;
  const credential = /[/;](?:(?:(?:access|refresh|auth)[_-]?)?token|(?:api[_-]?)?key|secret|(?:x-amz-)?sig(?:nature)?)(?:[/=:]|$)/iu;
  const privateLink = /\/(?:invite|reset|(?:reset[_-]?)?password|webhooks?)\//iu;
  const jwt = /\/eyJ[\w-]+\.[\w-]+\.[\w-]+(?:\/|$)/u;
  return credential.test(decoded) || privateLink.test(decoded) || jwt.test(decoded);
}

export async function assertPublicHttpUrl(
  value: string,
  options: PublicUrlOptions = {},
): Promise<Array<{ address: string; family: number }> | undefined> {
  const { lookup = resolveAllAddresses, env = process.env } = options;
  const parsed = new URL(value);
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw webError('HTTP fetch URL must not contain user information', 'WEB_INVALID_URL');
  }
  if (privateNetworkAllowed(env)) return undefined;
  assertPublicLiteralHost(value, { env });
  const host = parsed.hostname.replace(/^\[|\]$/gu, '');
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
