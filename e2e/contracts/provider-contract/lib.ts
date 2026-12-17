import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import type { WebFetchRequest, WebFetchResult, WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { PROVIDER_CATALOG, PROVIDER_IDS, providerEntry } from '../../../src/catalog.ts';
import type { KeyResolver } from '../../../src/credentials.ts';
import { createProviders } from '../../../src/index.ts';
import { isHTTPURL } from '../../../src/http.ts';
import { resolveSettings } from '../../../src/settings.ts';
import { installDnsGuard, installFakeChannels } from '../../lib/recorder.ts';
import type { FakeServeRequest } from '../../lib/recorder.ts';
import { AnySearchProvider } from '../../../src/providers/anysearch.ts';
import { ExaProvider } from '../../../src/providers/exa.ts';
import { FirecrawlProvider } from '../../../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../../../src/providers/crawl4ai.ts';
import { HttpFetchProvider } from '../../../src/providers/http.ts';
import { KeenableProvider } from '../../../src/providers/keenable.ts';
import { TavilyProvider } from '../../../src/providers/tavily.ts';
import { TinyFishProvider } from '../../../src/providers/tinyfish.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../../../src/providers/zhihu.ts';
import type { TavilyExtractOptions, TavilyExtractOutcome, TavilySearchAdvancedOptions } from '../../../src/providers/tavily.ts';
import { FAKE_API_KEY, FETCH_URL, ROOT, SEARCH_QUERY, CASES } from './fixtures.ts';
import type { ProviderFixtureCase, ProviderResponder, TransportResponder } from './fixtures.ts';

export type ProviderSettings = ReturnType<Parameters<typeof createProviders>[0]['settings']>;
export type ProviderMethod = 'search' | 'fetch';

export interface ProviderContract {
  readonly id: string;
  readonly title?: string;
  readonly description?: WebSearchProvider['description'];
  readonly probeUrl?: string;
  lastKeySlot?(): number | undefined;
  available(): boolean;
  ready?(...args: never[]): Promise<boolean>;
  search?(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
  searchAdvanced?(options: TavilySearchAdvancedOptions, signal?: AbortSignal): Promise<WebSearchResult>;
  extractMany?(urls: string[], options: TavilyExtractOptions, signal?: AbortSignal): Promise<TavilyExtractOutcome>;
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}

export interface TransportCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  host?: string;
  path?: string;
  redirect?: RequestInit['redirect'];
  [key: string]: unknown;
}

export interface Transport {
  impl: typeof fetch;
  respond: TransportResponder;
  calls: TransportCall[];
}

export interface RunCaseOptions {
  respond?: ProviderResponder;
  settings?: () => ProviderSettings;
  resolveKey?: KeyResolver;
  wrap?: (provider: ProviderContract) => ProviderContract;
  request?: WebSearchRequest | WebFetchRequest;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  absentHeaders?: readonly string[];
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
}

function headerBag(headers: RequestInit['headers'] | null | undefined): Record<string, string> {
  if (headers === undefined || headers === null) return {};
  if (Array.isArray(headers)) return Object.fromEntries(headers.map(([name, value]) => [String(name).toLowerCase(), String(value)]));
  if ('entries' in headers && typeof headers.entries === 'function') {
    return Object.fromEntries([...headers.entries()].map(([name, value]) => [String(name).toLowerCase(), String(value)]));
  }
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
}

export function createTransport(respond: TransportResponder): Transport {
  const calls: TransportCall[] = [];
  const impl = async (url: Parameters<typeof fetch>[0], init: RequestInit = {}): Promise<Response> => {
    if (init?.signal?.aborted === true) throw abortReason(init.signal);
    calls.push({
      url: String(url),
      method: String(init?.method ?? 'GET').toUpperCase(),
      headers: headerBag(init?.headers),
      body: init?.body,
    });
    return await respond(String(url), init);
  };
  return { impl, respond, calls };
}

export const apiKeyResolver: KeyResolver = Object.assign(async (_reference: string | undefined) => FAKE_API_KEY, {
  all: async (_reference: string | undefined) => [FAKE_API_KEY],
});

async function withFakeWire<T>(transport: Transport, fn: () => Promise<T> | T): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  const restoreDns = installDnsGuard([]);
  const restoreChannels = installFakeChannels(async (url: string, { method, headers, body }: FakeServeRequest) => {
    if (typeof transport.respond !== 'function') {
      throw new Error(`unmapped fake transport request: ${method} ${url}`);
    }
    const response = await transport.impl(url, { method, headers: headers as RequestInit['headers'], body });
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

export const noKeyResolver: KeyResolver = Object.assign(async (_reference: string | undefined) => undefined, {
  all: async (_reference: string | undefined) => [],
});

async function publicLookup(_hostname: string): Promise<string[]> {
  return ['93.184.216.34'];
}

type ProviderFactory = (settings: () => ProviderSettings, resolveKey: KeyResolver, transport: Transport) => ProviderContract;

const PROVIDER_FACTORIES: Record<string, ProviderFactory> = {
  anysearch: (settings, resolveKey) => new AnySearchProvider({ settings, resolveKey }),
  keenable: (settings, resolveKey) => new KeenableProvider({ settings, resolveKey, onUsage: () => {} }),
  tavily: (settings, resolveKey) => new TavilyProvider({ settings, resolveKey }),
  firecrawl: (settings, resolveKey) => new FirecrawlProvider({ settings, resolveKey }),
  tinyfish: (settings, resolveKey) => new TinyFishProvider({ settings, resolveKey }),
  'crawl4ai': (settings, resolveKey) => new crawl4aiProvider({ settings, resolveKey }),
  zhihu: (settings, resolveKey) => new ZhihuProvider({ settings, resolveKey }),
  'zhihu-site': (settings, resolveKey) => new ZhihuSiteProvider({ settings, resolveKey }),
  exa: (settings, resolveKey) => new ExaProvider({ settings, resolveKey }),
  http: (settings, _resolveKey, transport) =>
    new HttpFetchProvider({
      settings,
      lookup: publicLookup,
      fetch: (url, options) => transport.impl(url, options),
    }),
};

export function providerFor(id: string, settings: () => ProviderSettings, transport: Transport, resolveKey: KeyResolver): ProviderContract {
  const make = PROVIDER_FACTORIES[id];
  if (make === undefined) throw new Error(`no provider factory for catalog id ${id}`);
  return make(settings, resolveKey, transport);
}

export function defaultResolverFor(id: string): KeyResolver {
  return id === 'anysearch' || id === 'keenable' || id === 'tavily' || id === 'firecrawl' || id === 'http' ? noKeyResolver : apiKeyResolver;
}

export function requestFor(id: string, method: 'search'): WebSearchRequest;
export function requestFor(id: string, method: 'fetch'): WebFetchRequest;
export function requestFor(id: string, method: ProviderMethod): WebSearchRequest | WebFetchRequest;
export function requestFor(id: string, method: ProviderMethod): WebSearchRequest | WebFetchRequest {
  return method === 'fetch' ? { url: FETCH_URL } : { query: SEARCH_QUERY, maxResults: 5 };
}

export async function runCase(
  id: string,
  method: 'search',
  options?: RunCaseOptions,
): Promise<{ result: WebSearchResult & { readonly untrusted?: true }; calls: TransportCall[] }>;
export async function runCase(
  id: string,
  method: 'fetch',
  options?: RunCaseOptions,
): Promise<{ result: WebFetchResult & { readonly untrusted?: true }; calls: TransportCall[] }>;
export async function runCase(
  id: string,
  method: ProviderMethod,
  options?: RunCaseOptions,
): Promise<{ result: WebSearchResult | WebFetchResult; calls: TransportCall[] }>;
export async function runCase(
  id: string,
  method: ProviderMethod,
  options: RunCaseOptions = {},
): Promise<{ result: WebSearchResult | WebFetchResult; calls: TransportCall[] }> {
  const entry: ProviderFixtureCase | undefined = CASES[id];
  if (entry === undefined) throw new Error(`no fixture for catalog id ${id}`);
  const respond = options.respond ?? entry.responds[method];
  if (respond === undefined) throw new Error(`${id} has no ${method} fixture`);
  const transport = createTransport(respond);
  const provider = providerFor(id, options.settings ?? defaultSettings(), transport, options.resolveKey ?? defaultResolverFor(id));
  const target = options.wrap === undefined ? provider : options.wrap(provider);
  const request = options.request ?? requestFor(id, method);
  return withFakeWire(transport, async () => {
    let result: WebSearchResult | WebFetchResult;
    if (method === 'search') {
      result = await target.search!(request as WebSearchRequest, options.signal);
      assertSearchShape(result, id);
    } else {
      result = await target.fetch!(request as WebFetchRequest, options.signal);
      assertFetchShape(result, id);
    }
    const headers = transport.calls[0]?.headers ?? {};
    for (const [name, expected] of Object.entries(options.headers ?? {})) {
      assert.equal(headers[name], expected, `${id} ${method} header ${name}: expected ${expected}, saw ${String(headers[name])}`);
    }
    for (const name of options.absentHeaders ?? []) {
      assert.ok(!(name in headers), `${id} ${method} must not send header ${name}, saw ${String(headers[name])}`);
    }
    return { result, calls: transport.calls };
  });
}

export async function withTransport<T>(transport: Transport, fn: () => Promise<T> | T): Promise<T> {
  return withFakeWire(transport, fn);
}

export async function rejected(run: () => Promise<unknown> | unknown): Promise<Error & { code?: string }> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof Error, 'expected the operation to reject with an Error');
    return error;
  }
  throw new Error('expected the operation to reject');
}

export function clone<T>(value: T): T {
  return structuredClone(value);
}

export function originOf(value: unknown): string {
  try {
    return new URL(String(value)).origin;
  } catch {
    return '';
  }
}

export function includeDomainsOf(body: unknown): string[] {
  if (typeof body !== 'string') return [];
  try {
    const parsed = JSON.parse(body);
    return Array.isArray(parsed?.include_domains) ? parsed.include_domains.map(String) : [];
  } catch {
    return [];
  }
}

export function applyPatch<T extends object>(target: T, patch: Record<string, unknown>): T {
  const record = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && record[key] !== null && typeof record[key] === 'object') {
      applyPatch(record[key] as object, value as Record<string, unknown>);
    } else {
      record[key] = value;
    }
  }
  return target;
}

export function settingsHarness(patch: Record<string, unknown> = {}) {
  let current = applyPatch(clone(resolveSettings()), patch) as ProviderSettings;
  return {
    source: () => current,
    patch(next: Record<string, unknown>) {
      current = applyPatch(clone(current), next) as ProviderSettings;
      return current;
    },
  };
}

export function defaultSettings(): () => ProviderSettings {
  return () => clone(resolveSettings()) as ProviderSettings;
}

export const SECTION_BY_ID = Object.fromEntries(
  [...new Set([...PROVIDER_IDS, 'zhihu-site'])].map((id) => [id, id === 'zhihu-site' ? 'zhihu' : id]),
);

export async function collectSources(dir: string): Promise<Array<{ rel: string; text: string }>> {
  const files: Array<{ rel: string; text: string }> = [];
  async function walk(current: string): Promise<void> {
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

export function assertSearchShape(
  result: unknown,
  label: string,
): asserts result is WebSearchResult & { readonly untrusted?: true; readonly usage?: object } {
  if (result === null || typeof result !== 'object') throw new Error(`${label} search must return an object`);
  const record = result as Record<string, unknown>;
  if (!Array.isArray(record.sources)) throw new Error(`${label} search.sources must be an array`);
  if (typeof record.truncated !== 'boolean') throw new Error(`${label} search.truncated must be a boolean`);
  if ('content' in record && typeof record.content !== 'string') throw new Error(`${label} search.content must be a string`);
  if ('usage' in record && (record.usage === null || typeof record.usage !== 'object')) {
    throw new Error(`${label} search.usage must be an object`);
  }
  if ('untrusted' in record && record.untrusted !== true) throw new Error(`${label} search.untrusted may only ever be true`);
  for (const [index, source] of record.sources.entries()) {
    const item = source as Record<string, unknown> | null | undefined;
    if (!isHTTPURL(item?.url)) throw new Error(`${label} search.sources[${index}].url is not an absolute HTTP(S) URL`);
    for (const field of ['title', 'snippet', 'summary', 'publishedAt']) {
      if (item !== null && item !== undefined && field in item && typeof item[field] !== 'string') {
        throw new Error(`${label} search.sources[${index}].${field} must be a string`);
      }
    }
  }
}

export function assertFetchShape(result: unknown, label: string): asserts result is WebFetchResult & { readonly untrusted?: true } {
  if (result === null || typeof result !== 'object') throw new Error(`${label} fetch must return an object`);
  const record = result as Record<string, unknown>;
  if (!isHTTPURL(record.url)) throw new Error(`${label} fetch.url is not an absolute HTTP(S) URL`);
  if (typeof record.statusCode !== 'number') throw new Error(`${label} fetch.statusCode must be a number`);
  if (record.body === null || typeof record.body !== 'object') throw new Error(`${label} fetch.body must be an object`);
  const body = record.body as Record<string, unknown>;
  if (body.kind !== 'html' && body.kind !== 'text') throw new Error(`${label} fetch.body.kind is invalid`);
  if (typeof body.content !== 'string') throw new Error(`${label} fetch.body.content must be a string`);
  if (typeof record.truncated !== 'boolean') throw new Error(`${label} fetch.truncated must be a boolean`);
  if ('untrusted' in record && record.untrusted !== true) throw new Error(`${label} fetch.untrusted may only ever be true`);
}

export function assertCatalogFixtureCoverage() {
  if (PROVIDER_CATALOG.length === 0) throw new Error('catalog is empty: nothing to check');
  const missing = PROVIDER_IDS.filter((id) => CASES[id] === undefined);
  if (missing.length > 0) throw new Error(`catalog ids without a fixture: ${missing.join(', ')}`);
  const stale = Object.keys(CASES).filter((id) => !(PROVIDER_IDS as readonly string[]).includes(id));
  if (stale.length > 0) throw new Error(`fixtures for ids the catalog no longer declares: ${stale.join(', ')}`);
  for (const id of PROVIDER_IDS) {
    const fixture = CASES[id];
    assert.ok(fixture, `${id}: fixture must exist`);
    const entry = providerEntry(id);
    assert.ok(entry, `${id}: catalog entry must exist`);
    for (const method of ['search', 'fetch']) {
      const respond = method === 'search' ? fixture.responds.search : fixture.responds.fetch;
      if (respond !== undefined && !entry.capabilities.includes(method)) {
        throw new Error(`${id}: has a ${method} fixture but the catalog does not declare ${method}`);
      }
    }
  }
}
