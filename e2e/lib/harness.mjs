import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createProviders } from '../../src/index.ts';
import { resolveSettings } from '../../src/settings.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

const KEY_PATTERN = /^([A-Z][A-Z0-9_]*)=(.*)$/u;

export function readEnvFile(path = join(ROOT, '.env')) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  const env = {};
  for (const line of raw.split(/\r?\n/u)) {
    const match = KEY_PATTERN.exec(line);
    if (match !== null) env[match[1]] = match[2].trim();
  }
  return env;
}

export function keyResolver(env) {
  const lookup = async (reference) => {
    if (typeof reference !== 'string' || reference.trim().length === 0) return undefined;
    const value = env[reference];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  };
  return Object.assign(lookup, {
    all: async (reference) => {
      const single = await lookup(reference);
      return single === undefined ? [] : [single];
    },
  });
}

export function createHarness({ overrides = {}, env = readEnvFile() } = {}) {
  const settings = () => resolveSettings(overrides);
  const resolveKey = keyResolver(env);
  const providers = createProviders({ settings, resolveKey });
  const search = new AutoSearchProvider({ settings, providers });
  const fetch = new AutoFetchProvider({ settings, providers });
  return { settings, resolveKey, providers, search, fetch, overrides };
}

export const PRIVATE_URLS = Object.freeze([
  'http://127.0.0.1/',
  'http://localhost/',
  'http://10.0.0.1/',
  'http://192.168.1.1/',
  'http://169.254.169.254/latest/meta-data/',
]);

export function isHTTPURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0') return true;
  if (/^127\./u.test(host) || /^10\./u.test(host) || /^192\.168\./u.test(host) || /^169\.254\./u.test(host)) return true;
  const match = /^172\.(\d{1,3})\./u.exec(host);
  if (match !== null && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true;
  if (host === '::1' || /^f[cd][0-9a-f]{2}:/u.test(host) || /^fe80:/u.test(host)) return true;
  return false;
}

export function assertShape(result, label) {
  const problems = [];
  if (result === null || typeof result !== 'object') return [`${label}: result is not an object`];
  if (!Array.isArray(result.sources)) problems.push(`${label}: sources is not an array`);
  else {
    for (const [index, source] of result.sources.entries()) {
      if (source === null || typeof source !== 'object') {
        problems.push(`${label}: sources[${index}] is not an object`);
        continue;
      }
      if (!isHTTPURL(source.url)) problems.push(`${label}: sources[${index}] url is not http(s): ${String(source.url)}`);
    }
  }
  if (typeof result.truncated !== 'boolean') problems.push(`${label}: truncated is not a boolean`);
  if (result.content !== undefined && typeof result.content !== 'string') problems.push(`${label}: content is not a string`);
  return problems;
}

export function assertNoPrivateHosts(result, label) {
  const problems = [];
  for (const [index, source] of (result.sources ?? []).entries()) {
    const url = new URL(source.url);
    if (isPrivateHost(url.hostname)) problems.push(`${label}: sources[${index}] points at a private host: ${source.url}`);
  }
  return problems;
}
