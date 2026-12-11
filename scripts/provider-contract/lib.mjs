import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { PROVIDER_CATALOG, PROVIDER_IDS, providerEntry } from '../../src/catalog.ts';
import { isHTTPURL } from '../../src/http.ts';
import { resolveSettings } from '../../src/settings.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { AihotProvider } from '../../src/providers/aihot.ts';
import { BingProvider } from '../../src/providers/bing.ts';
import { ExaProvider } from '../../src/providers/exa.ts';
import { FirecrawlProvider } from '../../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { GithubProvider } from '../../src/providers/github.ts';
import { HttpFetchProvider } from '../../src/providers/http.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { XProvider } from '../../src/providers/x.ts';
import { BilibiliProvider } from '../../src/providers/bilibili.ts';
import { XhsProvider } from '../../src/providers/xhs.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../../src/providers/zhihu.ts';
import { createWireSender, WIRE_CONFIGS } from '../../src/tools/wire.ts';
import {
  ROOT,
  SEARCH_QUERY,
  FETCH_URL,
  GITHUB_ISSUE_URL,
  FAKE_API_KEY,
  FAKE_COOKIE,
  FAKE_BILI_COOKIE,
  FAKE_XHS_COOKIE,
  BILIBILI_VIDEO_URL,
  CASES,
} from './fixtures.mjs';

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

export function senderFor(transport) {
  return async (prepared, options = {}) => {
    if (options.signal?.aborted === true) throw abortReason(options.signal);
    transport.calls.push({
      url: String(prepared?.url ?? ''),
      method: String(prepared?.method ?? 'POST').toUpperCase(),
      headers: headerBag(prepared?.headers),
      body: prepared?.body,
    });
    return transport.respond(String(prepared?.url ?? ''), { signal: options.signal });
  };
}

export function wireWith(id, sender) {
  const config = WIRE_CONFIGS[id];
  return config === undefined ? undefined : createWireSender(config, sender);
}

export function wireFor(id, transport) {
  return wireWith(id, senderFor(transport));
}

export async function withEscapeHatch(fn) {
  const previous = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '1';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previous;
  }
}

export async function apiKeyResolver() {
  return FAKE_API_KEY;
}

async function cookieResolver() {
  return FAKE_COOKIE;
}

export async function noKeyResolver() {
  return undefined;
}

export function providerFor(id, settings, transport, resolveKey, wire) {
  switch (id) {
    case 'anysearch':
      return new AnySearchProvider({ settings, resolveKey });
    case 'keenable':
      return new KeenableProvider({ settings, resolveKey, onUsage: () => {} });
    case 'tavily':
      return new TavilyProvider({ settings, resolveKey });
    case 'firecrawl':
      return new FirecrawlProvider({ settings, resolveKey });
    case 'crawl4ai':
      return new crawl4aiProvider({ settings, resolveKey });
    case 'zhihu':
      return new ZhihuProvider({ settings, resolveKey });
    case 'zhihu-site':
      return new ZhihuSiteProvider({ settings, resolveKey });
    case 'aihot':
      return new AihotProvider({ settings });
    case 'exa':
      return new ExaProvider({ settings, resolveKey });
    case 'bing':
      return new BingProvider({ settings });
    case 'github':
      return new GithubProvider({ settings, resolveKey });
    case 'x':
      return new XProvider({ settings, resolveKey, wire });
    case 'bilibili':
      return new BilibiliProvider({ settings, resolveKey, wire });
    case 'xhs':
      return new XhsProvider({ settings, resolveKey, wire });
    case 'http':
      return new HttpFetchProvider({ settings, lookup: publicLookup, fetch: transport.impl });
    default:
      throw new Error(`no provider factory for catalog id ${id}`);
  }
}

export function defaultResolverFor(id) {
  if (id === 'bilibili') return biliCookieResolver;
  if (id === 'xhs') return xhsCookieResolver;
  return id === 'x' ? cookieResolver : apiKeyResolver;
}

function biliCookieResolver() {
  return FAKE_BILI_COOKIE;
}

async function xhsCookieResolver() {
  return FAKE_XHS_COOKIE;
}

async function publicLookup() {
  return ['93.184.216.34'];
}

export function requestFor(id, method) {
  if (method === 'fetch') {
    if (id === 'github') return { url: GITHUB_ISSUE_URL };
    if (id === 'bilibili') return { url: BILIBILI_VIDEO_URL };
    return { url: FETCH_URL };
  }
  return { query: SEARCH_QUERY, maxResults: 5 };
}

export async function runCase(id, method, options = {}) {
  const entry = CASES[id];
  if (entry === undefined) throw new Error(`no fixture for catalog id ${id}`);
  const respond = options.respond ?? entry.responds[method];
  if (respond === undefined) throw new Error(`${id} has no ${method} fixture`);
  const transport = createTransport(respond);
  const wire = wireFor(id, transport);
  const originalFetch = globalThis.fetch;
  if (id !== 'x' && id !== 'xhs') globalThis.fetch = transport.impl;
  const provider = providerFor(id, options.settings ?? defaultSettings(), transport, options.resolveKey ?? defaultResolverFor(id), wire);
  const target = options.wrap === undefined ? provider : options.wrap(provider);
  try {
    const result = await target[method](options.request ?? requestFor(id, method), options.signal);
    return { result, calls: transport.calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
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
  return () =>
    applyPatch(clone(resolveSettings()), {
      xTools: { enabled: true },
      bilibiliTools: { enabled: true },
      xhsTools: { enabled: true },
    });
}

export const SECTION_BY_ID = {
  anysearch: 'anysearch',
  keenable: 'keenable',
  tavily: 'tavily',
  firecrawl: 'firecrawl',
  crawl4ai: 'crawl4ai',
  zhihu: 'zhihu',
  'zhihu-site': 'zhihu',
  aihot: 'aihot',
  exa: 'exa',
  bing: 'bing',
  github: 'github',
  x: 'xTools',
  bilibili: 'bilibiliTools',
  xhs: 'xhsTools',
  http: 'http',
};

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

export const IDENTITY_MEMBERS = ['id', 'title', 'description'];

export const AVAILABILITY_MEMBERS = ['available', 'ready'];

export const CAPABILITY_MEMBERS = ['search', 'fetch', 'searchAdvanced', 'extractMany', 'searchWithDomains'];

export function exportedClasses(text) {
  const classes = [];
  for (const match of text.matchAll(/^export class (\w+)\s*\{$/gmu)) {
    const bodyStart = match.index + match[0].length;
    const close = text.indexOf('\n}', bodyStart);
    const body = text.slice(bodyStart, close < 0 ? text.length : close);
    const members = [];
    let offset = 0;
    for (const line of body.split('\n')) {
      const member = /^ {2}(?:async\s+)?(?:static\s+)?(?:get\s+)?([A-Za-z_$][\w$]*)\s*\(/u.exec(line);
      if (member !== null) members.push({ name: member[1], offset });
      offset += line.length + 1;
    }
    classes.push({ name: match[1], members });
  }
  return classes;
}

export function memberOf(members, names) {
  return members.filter((member) => names.includes(member.name));
}

export function assertSearchShape(result, label) {
  if (result === null || typeof result !== 'object') throw new Error(`${label} search must return an object`);
  if (!Array.isArray(result.sources)) throw new Error(`${label} search.sources must be an array`);
  if (typeof result.truncated !== 'boolean') throw new Error(`${label} search.truncated must be a boolean`);
  if ('content' in result && typeof result.content !== 'string') throw new Error(`${label} search.content must be a string`);
  if ('usage' in result && (result.usage === null || typeof result.usage !== 'object')) {
    throw new Error(`${label} search.usage must be an object`);
  }
  if ('untrusted' in result && result.untrusted !== true) {
    throw new Error(`${label} search.untrusted may only ever be true, saw ${String(result.untrusted)}`);
  }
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
  if (result.body.kind !== 'html' && result.body.kind !== 'text') {
    throw new Error(`${label} fetch.body.kind must be html or text, saw ${String(result.body.kind)}`);
  }
  if (typeof result.body.content !== 'string') throw new Error(`${label} fetch.body.content must be a string`);
  if (typeof result.truncated !== 'boolean') throw new Error(`${label} fetch.truncated must be a boolean`);
  if ('untrusted' in result && result.untrusted !== true) {
    throw new Error(`${label} fetch.untrusted may only ever be true, saw ${String(result.untrusted)}`);
  }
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
