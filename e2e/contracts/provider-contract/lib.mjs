import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { PROVIDER_CATALOG, PROVIDER_IDS, providerEntry } from '../../../src/catalog.ts';
import { isHTTPURL } from '../../../src/http.ts';
import { resolveSettings } from '../../../src/settings.ts';
import { installDnsGuard, installFakeChannels } from '../../lib/recorder.mjs';
import { AnySearchProvider } from '../../../src/providers/anysearch.ts';
import { ExaProvider } from '../../../src/providers/exa.ts';
import { FirecrawlProvider } from '../../../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../../../src/providers/crawl4ai.ts';
import { HttpFetchProvider } from '../../../src/providers/http.ts';
import { KeenableProvider } from '../../../src/providers/keenable.ts';
import { TavilyProvider } from '../../../src/providers/tavily.ts';
import { TinyFishProvider } from '../../../src/providers/tinyfish.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../../../src/providers/zhihu.ts';
import { FAKE_API_KEY, FETCH_URL, ROOT, SEARCH_QUERY, CASES } from './fixtures.mjs';

function abortReason(signal) {
  return signal.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
}

function headerBag(headers) {
  if (headers === undefined || headers === null) return {};
  if (Array.isArray(headers)) return Object.fromEntries(headers.map(([name, value]) => [String(name).toLowerCase(), String(value)]));
  if (typeof headers.entries === 'function') return Object.fromEntries(headers.entries());
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
}

export function createTransport(respond) {
  const calls = [];
  const impl = async (url, init = {}) => {
    if (init?.signal?.aborted === true) throw abortReason(init.signal);
    calls.push({
      url: String(url),
      method: String(init?.method ?? 'GET').toUpperCase(),
      headers: headerBag(init?.headers),
      body: init?.body,
    });
    return respond(String(url), init);
  };
  return { impl, respond, calls };
}

export async function apiKeyResolver() {
  return FAKE_API_KEY;
}

async function withFakeWire(transport, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  const restoreDns = installDnsGuard([]);
  const restoreChannels = installFakeChannels(async (url, { method, headers, body }) => {
    if (typeof transport.respond !== 'function') {
      throw new Error(`unmapped fake transport request: ${method} ${url}`);
    }
    const response = await transport.impl(url, { method, headers, body });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: await response.text(),
    };
  });
  try {
    return await fn();
  } finally {
    restoreChannels();
    restoreDns();
    globalThis.fetch = originalFetch;
  }
}

export async function noKeyResolver() {
  return undefined;
}

async function publicLookup() {
  return ['93.184.216.34'];
}

const PROVIDER_FACTORIES = {
  anysearch: (settings, resolveKey) => new AnySearchProvider({ settings, resolveKey }),
  keenable: (settings, resolveKey) => new KeenableProvider({ settings, resolveKey, onUsage: () => {} }),
  tavily: (settings, resolveKey) => new TavilyProvider({ settings, resolveKey }),
  firecrawl: (settings, resolveKey) => new FirecrawlProvider({ settings, resolveKey }),
  tinyfish: (settings, resolveKey) => new TinyFishProvider({ settings, resolveKey }),
  'crawl4ai': (settings, resolveKey) => new crawl4aiProvider({ settings, resolveKey }),
  zhihu: (settings, resolveKey) => new ZhihuProvider({ settings, resolveKey }),
  'zhihu-site': (settings, resolveKey) => new ZhihuSiteProvider({ settings, resolveKey }),
  exa: (settings, resolveKey) => new ExaProvider({ settings, resolveKey }),
  http: (settings, _resolveKey, transport) => new HttpFetchProvider({ settings, lookup: publicLookup, fetch: transport.impl }),
};

export function providerFor(id, settings, transport, resolveKey) {
  const make = PROVIDER_FACTORIES[id];
  if (make === undefined) throw new Error(`no provider factory for catalog id ${id}`);
  return make(settings, resolveKey, transport);
}

export function defaultResolverFor(id) {
  return id === 'anysearch' || id === 'keenable' || id === 'tavily' || id === 'firecrawl' || id === 'http' ? noKeyResolver : apiKeyResolver;
}

export function requestFor(id, method) {
  return method === 'fetch' ? { url: FETCH_URL } : { query: SEARCH_QUERY, maxResults: 5 };
}

export async function runCase(id, method, options = {}) {
  const entry = CASES[id];
  if (entry === undefined) throw new Error(`no fixture for catalog id ${id}`);
  const respond = options.respond ?? entry.responds[method];
  if (respond === undefined) throw new Error(`${id} has no ${method} fixture`);
  const transport = createTransport(respond);
  const provider = providerFor(id, options.settings ?? defaultSettings(), transport, options.resolveKey ?? defaultResolverFor(id));
  const target = options.wrap === undefined ? provider : options.wrap(provider);
  return withFakeWire(transport, async () => {
    const result = await target[method](options.request ?? requestFor(id, method), options.signal);
    if (method === 'search' || method === 'fetch') {
      if (method === 'search') assertSearchShape(result, id);
      else assertFetchShape(result, id);
      const headers = transport.calls[0]?.headers ?? {};
      for (const [name, expected] of Object.entries(options.headers ?? {})) {
        assert.equal(headers[name], expected, `${id} ${method} header ${name}: expected ${expected}, saw ${String(headers[name])}`);
      }
      for (const name of options.absentHeaders ?? []) {
        assert.ok(!(name in headers), `${id} ${method} must not send header ${name}, saw ${String(headers[name])}`);
      }
    }
    return { result, calls: transport.calls };
  });
}

export async function withTransport(transport, fn) {
  return withFakeWire(transport, fn);
}

export async function rejected(run) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to reject');
}

export function clone(value) {
  return structuredClone(value);
}

export function originOf(value) {
  try {
    return new URL(String(value)).origin;
  } catch {
    return '';
  }
}

export function includeDomainsOf(body) {
  if (typeof body !== 'string') return [];
  try {
    const parsed = JSON.parse(body);
    return Array.isArray(parsed?.include_domains) ? parsed.include_domains.map(String) : [];
  } catch {
    return [];
  }
}

export function applyPatch(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && target[key] !== null && typeof target[key] === 'object') {
      applyPatch(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

export function settingsHarness(patch = {}) {
  let current = applyPatch(clone(resolveSettings()), patch);
  return {
    source: () => current,
    patch(next) {
      current = applyPatch(clone(current), next);
      return current;
    },
  };
}

export function defaultSettings() {
  return () => clone(resolveSettings());
}

export const SECTION_BY_ID = Object.fromEntries(
  [...new Set([...PROVIDER_IDS, 'zhihu-site'])].map((id) => [id, id === 'zhihu-site' ? 'zhihu' : id]),
);

export async function collectSources(dir) {
  const files = [];
  async function walk(current) {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.ts')) {
        files.push({
          rel: relative(ROOT, full).replaceAll('\\', '/'),
          text: await readFile(full, 'utf8'),
        });
      }
    }
  }
  await walk(dir);
  return files;
}

export function assertSearchShape(result, label) {
  if (result === null || typeof result !== 'object') throw new Error(`${label} search must return an object`);
  if (!Array.isArray(result.sources)) throw new Error(`${label} search.sources must be an array`);
  if (typeof result.truncated !== 'boolean') throw new Error(`${label} search.truncated must be a boolean`);
  if ('content' in result && typeof result.content !== 'string') throw new Error(`${label} search.content must be a string`);
  if ('usage' in result && (result.usage === null || typeof result.usage !== 'object')) {
    throw new Error(`${label} search.usage must be an object`);
  }
  if ('untrusted' in result && result.untrusted !== true) throw new Error(`${label} search.untrusted may only ever be true`);
  for (const [index, source] of result.sources.entries()) {
    if (!isHTTPURL(source?.url)) throw new Error(`${label} search.sources[${index}].url is not an absolute HTTP(S) URL`);
    for (const field of ['title', 'snippet', 'summary', 'publishedAt']) {
      if (field in source && typeof source[field] !== 'string') {
        throw new Error(`${label} search.sources[${index}].${field} must be a string`);
      }
    }
  }
}

export function assertFetchShape(result, label) {
  if (result === null || typeof result !== 'object') throw new Error(`${label} fetch must return an object`);
  if (!isHTTPURL(result.url)) throw new Error(`${label} fetch.url is not an absolute HTTP(S) URL`);
  if (typeof result.statusCode !== 'number') throw new Error(`${label} fetch.statusCode must be a number`);
  if (result.body === null || typeof result.body !== 'object') throw new Error(`${label} fetch.body must be an object`);
  if (result.body.kind !== 'html' && result.body.kind !== 'text') throw new Error(`${label} fetch.body.kind is invalid`);
  if (typeof result.body.content !== 'string') throw new Error(`${label} fetch.body.content must be a string`);
  if (typeof result.truncated !== 'boolean') throw new Error(`${label} fetch.truncated must be a boolean`);
  if ('untrusted' in result && result.untrusted !== true) throw new Error(`${label} fetch.untrusted may only ever be true`);
}

export function assertCatalogFixtureCoverage() {
  if (PROVIDER_CATALOG.length === 0) throw new Error('catalog is empty: nothing to check');
  const missing = PROVIDER_IDS.filter((id) => CASES[id] === undefined);
  if (missing.length > 0) throw new Error(`catalog ids without a fixture: ${missing.join(', ')}`);
  const stale = Object.keys(CASES).filter((id) => !PROVIDER_IDS.includes(id));
  if (stale.length > 0) throw new Error(`fixtures for ids the catalog no longer declares: ${stale.join(', ')}`);
  for (const id of PROVIDER_IDS) {
    for (const method of ['search', 'fetch']) {
      if (CASES[id].responds[method] !== undefined && !providerEntry(id).capabilities.includes(method)) {
        throw new Error(`${id}: has a ${method} fixture but the catalog does not declare ${method}`);
      }
    }
  }
}
