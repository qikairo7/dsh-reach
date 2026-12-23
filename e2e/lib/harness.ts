import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';

import type { KeyResolver } from '../../src/credentials.ts';
import { createProviders } from '../../src/index.ts';
import { MAX_KEY_REFS, resolveSettings } from '../../src/settings.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

const KEY_PATTERN = /^([A-Z][A-Z0-9_]*)=(.*)$/u;

type HarnessSettings = ReturnType<Parameters<typeof createProviders>[0]['settings']>;
type FetchProviders = ConstructorParameters<typeof AutoFetchProvider>[0]['providers'];

function unquote(value: string): string {
  const text = value.trim();
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1);
  }
  return text;
}

export function readEnvFile(path = join(ROOT, '.env')): Record<string, string> {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/u)) {
    const match = KEY_PATTERN.exec(line);
    if (match !== null) env[match[1]] = unquote(match[2]);
  }
  return env;
}

export function keyResolver(env: Readonly<Record<string, string>>): KeyResolver {
  const lookup = async (reference: string | undefined): Promise<string | undefined> => {
    if (typeof reference !== 'string' || reference.trim().length === 0) return undefined;
    const value = env[reference];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };
  return Object.assign(lookup, {
    all: async (reference: string | undefined): Promise<string[]> => {
      if (typeof reference !== 'string' || reference.trim().length === 0) return [];
      const keys: string[] = [];
      const first = await lookup(reference);
      if (first !== undefined) keys.push(first);
      for (let index = 2; index <= MAX_KEY_REFS; index += 1) {
        const next = await lookup(`${reference}_${index}`);
        if (next !== undefined) keys.push(next);
      }
      return keys;
    },
  });
}

export function createHarness({
  overrides = {},
  env = readEnvFile(),
}: {
  overrides?: Readonly<Record<string, unknown>>;
  env?: Readonly<Record<string, string>>;
} = {}) {
  const settings = (): HarnessSettings => resolveSettings(overrides) as unknown as HarnessSettings;
  const resolveKey = keyResolver(env);
  const providers = createProviders({ settings, resolveKey });
  const search = new AutoSearchProvider({ settings, providers, resolveKey });
  const fetch = new AutoFetchProvider({ settings, resolveKey, providers: providers as unknown as FetchProviders });
  return { settings, resolveKey, providers, search, fetch, overrides };
}

export type Harness = ReturnType<typeof createHarness>;

export const PRIVATE_URLS = Object.freeze([
  'http://127.0.0.1/',
  'http://localhost/',
  'http://10.0.0.1/',
  'http://192.168.1.1/',
  'http://169.254.169.254/latest/meta-data/',
]);

export function isHTTPURL(value: unknown): boolean {
  try {
    const url = new URL(value as string | URL);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0') return true;
  if (/^127\./u.test(host) || /^10\./u.test(host) || /^192\.168\./u.test(host) || /^169\.254\./u.test(host)) return true;
  const match = /^172\.(\d{1,3})\./u.exec(host);
  if (match !== null && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true;
  if (host === '::1' || /^f[cd][0-9a-f]{2}:/u.test(host) || /^fe80:/u.test(host)) return true;
  return false;
}

export function assertShape(result: unknown, label: string): string[] {
  const problems: string[] = [];
  if (result === null || typeof result !== 'object') return [`${label}: result is not an object`];
  const candidate = result as { sources?: unknown; truncated?: unknown; content?: unknown };
  if (!Array.isArray(candidate.sources)) problems.push(`${label}: sources is not an array`);
  else {
    for (const [index, source] of candidate.sources.entries()) {
      if (source === null || typeof source !== 'object') {
        problems.push(`${label}: sources[${index}] is not an object`);
        continue;
      }
      const item = source as { url?: unknown };
      if (!isHTTPURL(item.url)) problems.push(`${label}: sources[${index}] url is not http(s): ${String(item.url)}`);
    }
  }
  if (typeof candidate.truncated !== 'boolean') problems.push(`${label}: truncated is not a boolean`);
  if (candidate.content !== undefined && typeof candidate.content !== 'string') problems.push(`${label}: content is not a string`);
  return problems;
}

export function assertNoPrivateHosts(result: WebSearchResult, label: string): string[] {
  const problems: string[] = [];
  for (const [index, source] of (result.sources ?? []).entries()) {
    const url = new URL(source.url);
    if (isPrivateHost(url.hostname)) problems.push(`${label}: sources[${index}] points at a private host: ${source.url}`);
  }
  return problems;
}
