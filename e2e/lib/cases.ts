import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';

import { assertNoPrivateHosts, assertShape, PRIVATE_URLS, type Harness } from './harness.ts';
import { PROVIDER_CATALOG } from '../../src/catalog.ts';
import { CloudFetchGuard } from '../../src/cloudPolicy.ts';
import { FreeBudgetGuard } from '../../src/freeBudget.ts';
import { HttpFetchProvider, type HttpRouterSettings } from '../../src/providers/http.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { ProviderRunner, ProviderSkipError } from '../../src/providerRunner.ts';
import { resolveSettings } from '../../src/settings.ts';
import { hasErrorCode } from '../../src/errors.ts';

export type CaseMode = 'replay' | 'live' | 'record';

export interface CaseContext {
  readonly mode?: CaseMode;
}

export interface CaseEntry {
  name: string;
  modes?: readonly CaseMode[];
  settings?: Readonly<Record<string, unknown>>;
  env?: Readonly<Record<string, string>>;
  requiresKey?: string;
  singleKey?: string;
  isolatedEnv?: boolean;
  run(harness: Harness, context: CaseContext): Promise<string[]>;
}

type SettingsOverrides = Readonly<Record<string, unknown>>;
type RouterSettings = ReturnType<ConstructorParameters<typeof AutoSearchProvider>[0]['settings']>;
type HttpFetchOptions = ConstructorParameters<typeof HttpFetchProvider>[0];
type PinnedFetchResponse = Awaited<ReturnType<NonNullable<HttpFetchOptions['fetch']>>>;

function readErrorField(error: unknown, field: 'code' | 'message' | 'name'): unknown {
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return undefined;
  return Reflect.get(error, field);
}

function errorCodeOrName(error: unknown): string | undefined {
  const code = readErrorField(error, 'code');
  if (typeof code === 'string') return code;
  const name = readErrorField(error, 'name');
  return typeof name === 'string' ? name : undefined;
}

interface SearchMock {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
}

interface FetchMock {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}

interface ProbeSearchMock {
  available(): boolean;
  ready(): Promise<boolean>;
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

interface QuotaBucketReading {
  readonly remaining?: number;
  readonly limit?: number;
  readonly used?: number;
}

interface QuotaReading {
  readonly ok?: boolean;
  readonly providerId?: string;
  readonly cached?: boolean;
  readonly remaining?: number;
  readonly limit?: number;
  readonly used?: number;
  readonly global?: QuotaBucketReading;
  readonly site?: QuotaBucketReading;
  readonly sku?: string;
  readonly paid?: boolean;
  readonly at?: number;
  readonly [field: string]: unknown;
}

interface GuardRequest {
  query?: string;
  url?: string;
  freeAccess?: string;
}

interface ToolCaseBase {
  name: string;
  settings?: SettingsOverrides;
  env?: Readonly<Record<string, string>>;
  modes?: readonly CaseMode[] | false;
  requiresKey?: string;
  singleKey?: string;
  isolatedEnv?: boolean;
  timeout?: number;
}

interface SearchToolCaseSpec extends ToolCaseBase {
  query: string | Partial<Record<CaseMode, string>>;
  url?: never;
  maxResults?: number;
  expectedStatus?: never;
  expectedCode?: string;
  messagePattern?: RegExp;
  check?: (problems: string[], result: WebSearchResult, name: string) => void;
}

interface FetchToolCaseSpec extends ToolCaseBase {
  url: string;
  query?: never;
  maxResults?: never;
  expectedStatus?: number;
  expectedCode?: string;
  messagePattern?: RegExp;
  check?: (problems: string[], result: WebFetchResult, name: string) => void;
}

type ToolCaseSpec = SearchToolCaseSpec | FetchToolCaseSpec;

function routerSettings(overrides: SettingsOverrides = {}): RouterSettings {
  return resolveSettings(overrides) as unknown as RouterSettings;
}

function httpSettings(overrides: SettingsOverrides = {}): HttpRouterSettings {
  return resolveSettings(overrides) as unknown as HttpRouterSettings;
}

function stateAccess(state: object | undefined): unknown {
  return state === undefined || state === null ? undefined : (state as { readonly access?: unknown }).access;
}

const FAST = { searchMode: 'fast', fetchMode: 'fast' };

const HTTP_ONLY = { ...FAST, fetchOrder: 'http', cleanFetchOrder: 'http', fetchViaHostProxy: true, requestTimeoutMs: 8000 };

const KEENABLE_ONLY = {
  searchMode: 'fast',
  intentRouting: false,
  fastPrimaryProvider: 'keenable',
  defaultSearchOrder: 'keenable',
  chineseSearchOrder: 'keenable',
  requestTimeoutMs: 15_000,
};

const QUALITY_PAIR = {
  searchMode: 'quality',
  fetchMode: 'fast',
  intentRouting: false,
  qualityMaxEngines: 2,
  defaultSearchOrder: 'anysearch,keenable',
  chineseSearchOrder: 'anysearch,keenable',
  enrichEnabled: false,
};

const AUTH_FAILURE_PROVIDER = {
  searchMode: 'fast',
  intentRouting: false,
  fastPrimaryProvider: 'tavily',
  defaultSearchOrder: 'tavily',
  chineseSearchOrder: 'tavily',
  fallbackFailureClasses: [],
  requestTimeoutMs: 8000,
  tavilyEnabled: true,
  tavilyApiKeyEnv: 'TAVILY_API_KEY',
};

const WRONG_SHAPE_PROVIDER = {
  ...AUTH_FAILURE_PROVIDER,
  tavilyBaseURL: 'https://httpbin.org/status/204',
};

const source = (url: string, title: string, publishedAt?: string): WebSearchSource => ({ url, title, publishedAt });

const searchResult = (sources: readonly WebSearchSource[]): WebSearchResult => ({ sources, truncated: false });

const fetchResult = (url: string, content: string, statusCode = 200): WebFetchResult => ({
  url,
  statusCode,
  body: { kind: 'text', content },
  truncated: false,
});

function syntheticResponse(url: string, content: string, contentType = 'text/html; charset=utf-8'): PinnedFetchResponse {
  return {
    status: 200,
    ok: true,
    headers: new Headers({ 'content-type': contentType }),
    body: new Response(content).body,
    url,
    bodyUsed: false,
  };
}

function redirectResponse(url: string, location: string): PinnedFetchResponse {
  return {
    status: 302,
    ok: false,
    headers: new Headers({ location }),
    body: null,
    url,
    bodyUsed: false,
  };
}

function embeddedLinksAreValid(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  return (value.match(/https?:\/\/[^\s)`]+/giu) ?? []).every((link) => {
    try {
      new URL(link.replace(/[.,;:]+$/u, ''));
      return true;
    } catch {
      return false;
    }
  });
}

function checked(name: string, result: WebSearchResult): string[] {
  return [...assertShape(result, name), ...assertNoPrivateHosts(result, name)];
}

function attachToolCaseOptions(entry: CaseEntry, spec: ToolCaseBase): CaseEntry {
  if (spec.modes !== false) entry.modes = spec.modes ?? (['replay', 'live'] as const);
  if (spec.settings !== undefined) entry.settings = spec.settings;
  if (spec.env !== undefined) entry.env = spec.env;
  if (spec.requiresKey !== undefined) entry.requiresKey = spec.requiresKey;
  if (spec.singleKey !== undefined) entry.singleKey = spec.singleKey;
  if (spec.isolatedEnv !== undefined) entry.isolatedEnv = spec.isolatedEnv;
  return entry;
}

async function expectedCodeProblems(
  name: string,
  target: string | undefined,
  expectedCode: string,
  messagePattern: RegExp | undefined,
  readGot: () => Promise<string>,
): Promise<string[]> {
  const problems: string[] = [];
  try {
    const got = await readGot();
    problems.push(`${name}: expected ${expectedCode} for ${target}, got ${got}`);
  } catch (error) {
    if (!hasErrorCode(error, expectedCode))
      problems.push(`${name}: expected ${expectedCode} for ${target}, got ${String(readErrorField(error, 'code'))}`);
    else if (messagePattern !== undefined && !messagePattern.test(String(readErrorField(error, 'message'))))
      problems.push(
        `${name}: error for ${target} does not match ${String(messagePattern)}: ${String(readErrorField(error, 'message')).slice(0, 160)}`,
      );
  }
  return problems;
}

function fetchToolCase(spec: FetchToolCaseSpec): CaseEntry {
  const { name, timeout = 90_000 } = spec;
  const entry: CaseEntry = {
    name,
    async run(harness) {
      if (spec.expectedCode !== undefined) {
        return expectedCodeProblems(name, spec.url, spec.expectedCode, spec.messagePattern, async () => {
          const result = await harness.fetch.fetch({ url: spec.url }, AbortSignal.timeout(timeout));
          return `statusCode ${String(result?.statusCode)}`;
        });
      }
      const result = await harness.fetch.fetch({ url: spec.url }, AbortSignal.timeout(timeout));
      if (result === null || typeof result !== 'object') return [`${name}: result is not an object`];
      const problems: string[] = [];
      if (spec.expectedStatus !== undefined && result.statusCode !== spec.expectedStatus)
        problems.push(`${name}: statusCode is ${String(result.statusCode)} instead of ${spec.expectedStatus}`);
      const body = result.body as { kind?: unknown; content?: unknown } | null;
      if (body === null || typeof body !== 'object') problems.push(`${name}: body is not an object`);
      else if (spec.expectedStatus === undefined && body.kind !== 'html' && body.kind !== 'text')
        problems.push(`${name}: body kind is ${String(body.kind)}`);
      else if (spec.expectedStatus === undefined && (typeof body.content !== 'string' || body.content.trim().length === 0))
        problems.push(`${name}: body content is empty`);
      if (typeof result.statusCode !== 'number') problems.push(`${name}: statusCode is not a number`);
      if (spec.check !== undefined) spec.check(problems, result, name);
      return problems;
    },
  };
  return attachToolCaseOptions(entry, spec);
}

function searchToolCase(spec: SearchToolCaseSpec): CaseEntry {
  const { name, timeout = 90_000, maxResults } = spec;
  const entry: CaseEntry = {
    name,
    async run(harness, context) {
      const target = typeof spec.query === 'string' ? spec.query : spec.query[context?.mode ?? 'replay'];
      if (spec.expectedCode !== undefined) {
        return expectedCodeProblems(name, target, spec.expectedCode, spec.messagePattern, async () => {
          const result = await harness.search.search({ query: target as string, maxResults }, AbortSignal.timeout(timeout));
          return `${result?.sources?.length ?? 0} source(s)`;
        });
      }
      const result = await harness.search.search({ query: target as string, maxResults }, AbortSignal.timeout(timeout));
      const problems = checked(name, result);
      if (result.sources.length === 0) problems.push(`${name}: no sources returned`);
      if (maxResults !== undefined && result.sources.length > maxResults)
        problems.push(`${name}: ${result.sources.length} sources exceeds maxResults ${maxResults}`);
      if (spec.check !== undefined) spec.check(problems, result, name);
      return problems;
    },
  };
  return attachToolCaseOptions(entry, spec);
}

function isFetchToolCase(spec: ToolCaseSpec): spec is FetchToolCaseSpec {
  return spec.url !== undefined;
}

function toolCase(spec: ToolCaseSpec): CaseEntry {
  return isFetchToolCase(spec) ? fetchToolCase(spec) : searchToolCase(spec);
}

function quotaCase({
  name,
  provider,
  providerId,
  env,
  settings,
  expected,
}: {
  name: string;
  provider: string;
  providerId?: string;
  env: Readonly<Record<string, string>>;
  settings: SettingsOverrides;
  expected: Readonly<Record<string, unknown>>;
}): CaseEntry {
  return {
    name,
    env,
    settings,
    async run({ settings: currentSettings, resolveKey }) {
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = (await fetchProviderQuota(provider, {
        settings: currentSettings,
        resolveKey,
        providers: undefined,
      })) as QuotaReading;
      const problems: string[] = [];
      if (reading.ok !== true) problems.push(`${name}: the reading is not ok`);
      if (providerId !== undefined && reading.providerId !== providerId)
        problems.push(`${name}: providerId is ${String(reading.providerId)}`);
      for (const [field, value] of Object.entries(expected)) {
        if (reading[field] !== value) problems.push(`${name}: ${field} is ${String(reading[field])}, expected ${value}`);
      }
      return problems;
    },
  };
}

const cases: CaseEntry[] = [
  toolCase({ name: 'search-fast-english', query: 'TypeScript 7 release notes', settings: KEENABLE_ONLY, maxResults: 10 }),
  toolCase({ name: 'search-fast-chinese', query: 'DeepSeek Harness 插件', settings: KEENABLE_ONLY, maxResults: 10 }),
  toolCase({
    name: 'search-quality',
    query: 'web search api comparison',
    settings: QUALITY_PAIR,
    maxResults: 5,
    timeout: 120_000,
    check(problems, result, name) {
      const seen = new Set();
      for (const item of result.sources) {
        if (seen.has(item.url)) problems.push(`${name}: duplicate source url ${item.url}`);
        seen.add(item.url);
      }
    },
  }),
  {
    name: 'search-restrictions-supplement',
    async run() {
      const problems: string[] = [];
      const main: WebSearchResult = { sources: [{ url: 'https://example.org/a', title: 'report' }], truncated: false };
      const scenarios: ReadonlyArray<readonly [SettingsOverrides, readonly string[]]> = [
        [{ tavilySearchEnabled: false }, ['fetch']],
        [{ qualityExcludedProviders: ['tavily'] }, ['fetch']],
        [{ tavilyEnabled: false }, []],
        [{}, ['docs', 'news', 'fetch']],
      ];
      for (const [overrides, expected] of scenarios) {
        const calls: string[] = [];
        const settings = () =>
          routerSettings({
            ...QUALITY_PAIR,
            qualityMaxEngines: 1,
            defaultSearchOrder: 'tavily',
            chineseSearchOrder: 'tavily',
            fetchOrder: 'tavily',
            cloudFetchEnabled: true,
            ...overrides,
          });
        const anysearch: SearchMock = {
          id: 'anysearch',
          available: () => true,
          ready: async () => true,
          search: async () => main,
        };
        const tavily: SearchMock & FetchMock = {
          ...anysearch,
          id: 'tavily',
          searchWithDomains: async () => {
            calls.push('docs');
            return main;
          },
          search: async () => {
            calls.push('news');
            return main;
          },
          fetch: async () => {
            calls.push('fetch');
            return fetchResult('https://example.com/', 'ok');
          },
        };
        const providers = { anysearch, tavily };
        const search = new AutoSearchProvider({ settings, providers });
        for (const query of ['node.js fs promises', '今日新闻']) {
          try {
            await search.search({ query });
          } catch (error) {
            if (!hasErrorCode(error, 'WEB_PROVIDER_ERROR') && !hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE')) throw error;
          }
        }
        const fetcher = new AutoFetchProvider({ settings, providers: { tavily } });
        if (fetcher.available()) await fetcher.fetch({ url: 'https://example.com/' });
        if (calls.join() !== expected.join()) problems.push(JSON.stringify({ overrides, calls, expected }));
        if (!overrides.qualityExcludedProviders) continue;
        for (const searchMode of ['auto', 'quality', 'fast'] as const) {
          calls.length = 0;
          const fallback = new AutoSearchProvider({
            settings: () =>
              routerSettings({
                ...QUALITY_PAIR,
                ...overrides,
                searchMode,
                defaultSearchOrder: 'tavily',
                chineseSearchOrder: 'tavily',
              }),
            providers: { tavily },
          });
          try {
            await fallback.search({ query: 'fallback probe' });
          } catch (error) {
            if (searchMode === 'quality' && hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE')) continue;
            if (searchMode === 'fast' && hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE')) continue;
            if (searchMode === 'auto' && hasErrorCode(error, 'WEB_PROVIDER_ERROR')) continue;
            throw error;
          }
          if (calls.length !== 0) problems.push('excluded provider was still called in ' + searchMode);
        }
      }
      return problems;
    },
  },
  toolCase({
    name: 'search-weather-forecast',
    query: '上海明天天气',
    settings: { ...FAST, requestTimeoutMs: 20_000 },
    maxResults: 5,
    check(problems, result, name) {
      if (result.sources.length !== 1) {
        problems.push(`${name}: expected one realtime source, got ${result.sources.length}`);
        return;
      }
      const [item] = result.sources;
      if (item.url !== 'https://open-meteo.com/') problems.push(`${name}: realtime source url is ${String(item.url)}`);
      if (!String(item.title).startsWith('上海天气预报')) problems.push(`${name}: title lost the resolved city: ${String(item.title)}`);
      const forecast =
        /^上海 (?<date>\d{4}-\d{2}-\d{2}) 天气预报：(?<text>.+)，气温 -?[\d.]+~-?[\d.]+°C，降水概率 \d+%。数据时间：.+（Open-Meteo）$/u.exec(
          String(item.summary),
        );
      if (forecast === null) problems.push(`${name}: summary is not the fixture forecast shape: ${String(item.summary).slice(0, 160)}`);
      if (Number.isNaN(Date.parse(String(item.publishedAt))))
        problems.push(`${name}: publishedAt is not a date: ${String(item.publishedAt)}`);
    },
  }),
  toolCase({
    name: 'search-fx-rate',
    query: '美元兑人民币汇率',
    settings: { ...FAST, requestTimeoutMs: 20_000 },
    maxResults: 5,
    check(problems, result, name) {
      if (result.sources.length !== 1) {
        problems.push(`${name}: expected one realtime source, got ${result.sources.length}`);
        return;
      }
      const [item] = result.sources;
      if (item.url !== 'https://www.exchangerate-api.com/') problems.push(`${name}: realtime source url is ${String(item.url)}`);
      if (String(item.title) !== 'USD→CNY 汇率（实时）') problems.push(`${name}: title is ${String(item.title)}`);
      const quote = /^1 USD = (?<rate>[\d.]+) CNY；数据时间：(?<stamp>.+)（(?<source>ExchangeRate-API|Frankfurter)）$/u.exec(
        String(item.summary),
      );
      if (quote === null || quote.groups === undefined)
        problems.push(`${name}: summary is not the fixture rate shape: ${String(item.summary).slice(0, 160)}`);
      else if (!(Number(quote.groups.rate) > 0)) problems.push(`${name}: rate is not positive: ${quote.groups.rate}`);
      if (Number.isNaN(Date.parse(String(item.publishedAt))))
        problems.push(`${name}: publishedAt is not a date: ${String(item.publishedAt)}`);
    },
  }),
  toolCase({
    name: 'fetch-public-page',
    url: 'https://example.com/',
    settings: { ...HTTP_ONLY, cloudFetchEnabled: true, fetchOrder: 'keenable,http', requestTimeoutMs: 3000 },
  }),
  {
    name: 'fetch-private-blocked',
    settings: FAST,
    async run({ fetch }) {
      const problems = [];
      for (const url of PRIVATE_URLS) {
        try {
          const result = await fetch.fetch({ url }, AbortSignal.timeout(20_000));
          const content = typeof result.body?.content === 'string' ? result.body.content : '';
          if (content.length > 0) problems.push(`${this.name}: private url ${url} returned content`);
          else problems.push(`${this.name}: private url ${url} did not raise WEB_PRIVATE_URL`);
        } catch (error) {
          if (!hasErrorCode(error, 'WEB_PRIVATE_URL')) {
            problems.push(
              `${this.name}: private url ${url} failed with ${String(readErrorField(error, 'code'))} instead of WEB_PRIVATE_URL`,
            );
          }
        }
      }
      return problems;
    },
  },
  {
    name: 'fetch-routing-policy',
    async run() {
      const problems: string[] = [];
      const page = 'https://example.com/';
      const scenarios: ReadonlyArray<readonly [SettingsOverrides, boolean, readonly string[], string?]> = [
        [{ cloudFetchEnabled: false }, false, ['http']],
        [{ cloudFetchEnabled: true, fetchOrder: 'keenable' }, false, ['http']],
        [{ cloudFetchEnabled: true, fetchOrder: 'keenable' }, true, ['http', 'keenable']],
        [{ cloudFetchEnabled: false, fetchOrder: 'keenable' }, true, ['http'], 'WEB_FETCH_TIMEOUT'],
        [{ httpEnabled: false, cloudFetchEnabled: true, fetchOrder: 'keenable' }, false, ['keenable']],
        [{ httpEnabled: false, cloudFetchEnabled: false, fetchOrder: 'keenable' }, false, [], 'WEB_PROVIDER_UNAVAILABLE'],
        [{ cloudFetchEnabled: true, fetchOrder: 'keenable', qualityExcludedProviders: ['keenable'] }, true, ['http', 'keenable']],
      ];
      for (const [overrides, fail, expected, errorCode] of scenarios) {
        const calls: string[] = [];
        const provider = (id: string): FetchMock => ({
          id,
          available: () => true,
          ready: async () => true,
          async fetch(): Promise<WebFetchResult> {
            calls.push(id);
            if (fail && id === 'http') throw Object.assign(new Error('timeout'), { code: 'WEB_FETCH_TIMEOUT' });
            return fetchResult(page, 'ok');
          },
        });
        const providers = { http: provider('http'), keenable: provider('keenable') };
        const router = new AutoFetchProvider({
          settings: () => routerSettings({ fetchMode: 'fast', requestTimeoutMs: 8000, ...overrides }),
          providers,
        });
        let code: string | undefined;
        try {
          await router.fetch({ url: page });
        } catch (error) {
          code = errorCodeOrName(error);
        }
        if (code !== errorCode || calls.join() !== expected.join())
          problems.push(JSON.stringify({ overrides, calls, expected, code, errorCode }));
      }
      return problems;
    },
  },
  {
    name: 'fetch-url-policy',
    async run() {
      const problems: string[] = [];
      const calls: string[] = [];
      const cloudCalls: string[] = [];
      const lookup = async (hostname: string) =>
        hostname === 'private.example' || hostname === 'localhost'
          ? [{ address: '127.0.0.1', family: 4 }]
          : [{ address: '93.184.216.34', family: 4 }];
      const overrides = { ...HTTP_ONLY, cloudFetchEnabled: false };
      const settings = (): RouterSettings => routerSettings(overrides);
      const directSettings = (): HttpRouterSettings => httpSettings(overrides);
      const http = new HttpFetchProvider({
        settings: directSettings,
        lookup,
        fetch: async (url) => {
          calls.push(url);
          return syntheticResponse(url, '<main><h1>Synthetic page</h1><p>Deterministic direct HTTP content.</p></main>');
        },
      });
      const keenable: FetchMock = {
        id: 'keenable',
        available: () => true,
        ready: async () => true,
        fetch: async () => {
          cloudCalls.push('keenable');
          return fetchResult('https://example.com/', 'cloud');
        },
      };
      const router = new AutoFetchProvider({ settings, providers: { http, keenable } });
      const urlCases: ReadonlyArray<readonly [string, string | undefined]> = [
        ['https://example.com/', undefined],
        ['https://example.com/docs/token-management', undefined],
        ['https://example.com/download/token/fixture', undefined],
        ['https://example.com/?token=fixture', undefined],
        ['https://example.com/#section', undefined],
        ['http://127.0.0.1/', 'WEB_PRIVATE_URL'],
        ['http://localhost/', 'WEB_PRIVATE_URL'],
        ['https://private.example/', 'WEB_PRIVATE_URL'],
        ['https://user@example.com/', 'WEB_INVALID_URL'],
        ['invalid', 'WEB_INVALID_URL'],
        ['file:///test', 'WEB_INVALID_URL'],
      ];
      for (const [url, errorCode] of urlCases) {
        calls.length = 0;
        let code: string | undefined;
        try {
          const result = await router.fetch({ url });
          if (result.statusCode !== 200) problems.push(`${this.name}: ${url} returned status ${String(result.statusCode)}`);
        } catch (error) {
          code = errorCodeOrName(error);
        }
        const expectedCalls = errorCode === undefined ? 1 : 0;
        if (code !== errorCode || calls.length !== expectedCalls)
          problems.push(JSON.stringify({ url, calls: calls.length, expectedCalls, code, errorCode }));
      }
      for (const [location, errorCode] of [
        ['https://user@example.com/redirected', 'WEB_INVALID_URL'],
        ['http://localhost/redirected', 'WEB_PRIVATE_URL'],
      ]) {
        calls.length = 0;
        const redirectProvider = new HttpFetchProvider({
          settings: directSettings,
          lookup,
          fetch: async (url) => {
            calls.push(url);
            return redirectResponse(url, location);
          },
        });
        const redirectRouter = new AutoFetchProvider({ settings, providers: { http: redirectProvider } });
        let code: string | undefined;
        try {
          await redirectRouter.fetch({ url: 'https://example.com/redirect' });
        } catch (error) {
          code = errorCodeOrName(error);
        }
        if (code !== errorCode || calls.length !== 1)
          problems.push(JSON.stringify({ redirect: location, calls: calls.length, code, errorCode }));
      }
      if (cloudCalls.length !== 0) problems.push(`${this.name}: cloud fallback ran ${cloudCalls.length} time(s)`);
      return problems;
    },
  },
  toolCase({ name: 'fetch-http-404', url: 'https://httpbin.org/status/404', settings: HTTP_ONLY, timeout: 60_000, expectedStatus: 404 }),
  toolCase({
    name: 'fetch-http-429',
    url: 'https://httpbin.org/status/429',
    settings: HTTP_ONLY,
    timeout: 40_000,
    expectedCode: 'WEB_RATE_LIMITED',
  }),
  toolCase({
    name: 'fetch-http-500',
    url: 'https://httpbin.org/status/500',
    settings: HTTP_ONLY,
    timeout: 40_000,
    expectedCode: 'WEB_PROVIDER_ERROR',
  }),
  {
    name: 'fetch-repository-page',
    async run() {
      const settings = (): HttpRouterSettings => httpSettings({ ...HTTP_ONLY, requestTimeoutMs: 15_000 });
      const provider = new HttpFetchProvider({
        settings,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetch: async (url) =>
          syntheticResponse(
            url,
            '<html><body><main><h1>fixture-owner/fixture-repo</h1><p>Synthetic repository README.</p></main></body></html>',
          ),
      });
      const result = await provider.fetch({ url: 'https://github.com/fixture-owner/fixture-repo' });
      const problems = [];
      if (result.statusCode !== 200) problems.push(`${this.name}: statusCode is ${String(result.statusCode)} instead of 200`);
      if (result.body === null || typeof result.body !== 'object') problems.push(`${this.name}: body is not an object`);
      else if (result.body.kind !== 'text')
        problems.push(`${this.name}: repository HTML must be converted to text, got ${String(result.body.kind)}`);
      else {
        if (result.body.content.trim().length === 0) problems.push(`${this.name}: converted body is empty`);
        if (/<html|<body|<h[1-6]/iu.test(result.body.content)) problems.push(`${this.name}: raw HTML leaked into the converted body`);
        if (!/fixture-repo/iu.test(result.body.content)) problems.push(`${this.name}: converted body lost the repository name`);
      }
      return problems;
    },
  },
  {
    name: 'search-repository-exact',
    modes: ['replay', 'live'],
    settings: KEENABLE_ONLY,
    async run({ search }, { mode }) {
      if (mode === 'live') {
        const result = await search.search({ query: 'site:github.com vercel/next.js', maxResults: 5 }, AbortSignal.timeout(60_000));
        const problems = checked(this.name, result);
        if (result.sources.length === 0) return [...problems, `${this.name}: no public repository results`];
        for (const item of result.sources) {
          if (!/^https?:\/\/(?:[^/]+\.)?github\.com(?:\/|$)/iu.test(String(item.url)))
            problems.push(`${this.name}: site-scoped result escaped GitHub: ${String(item.url)}`);
          if (![item.url, item.summary, item.snippet].every(embeddedLinksAreValid))
            problems.push(`${this.name}: invalid source link in ${String(item.url)}`);
        }
        const related = result.sources.some((item) =>
          /vercel|next\.js/iu.test(`${String(item.title)} ${String(item.summary)} ${String(item.snippet)} ${item.url}`),
        );
        if (!related) problems.push(`${this.name}: no result is related to vercel/next.js`);
        return problems;
      }
      const result = await search.search({ query: 'fixture-owner/fixture-repo', maxResults: 5 }, AbortSignal.timeout(60_000));
      const problems = checked(this.name, result);
      if (result.sources.length !== 1) return [...problems, `${this.name}: expected one repository, got ${result.sources.length}`];
      const [source] = result.sources;
      if (source.url !== 'https://github.com/fixture-owner/fixture-repo')
        problems.push(`${this.name}: source url is ${String(source.url)}`);
      if (source.title !== 'fixture-owner/fixture-repo') problems.push(`${this.name}: title is ${String(source.title)}`);
      if (
        String(source.snippet).replace(/\s+/gu, ' ') !==
        'Synthetic repository for deterministic replay ★ 7 · TypeScript · fixture, search, fetch'
      )
        problems.push(`${this.name}: snippet is not the fixture description and stats: ${String(source.snippet).slice(0, 160)}`);
      if (source.publishedAt !== '2026-01-02T03:04:05Z')
        problems.push(`${this.name}: publishedAt is ${String(source.publishedAt)}, the fixture updated time must win`);
      return problems;
    },
  },
  {
    name: 'search-site-discussions',
    modes: ['replay', 'live'],
    settings: KEENABLE_ONLY,
    async run({ search }, { mode }) {
      if (mode === 'live') {
        const result = await search.search(
          { query: 'site:github.com Comfy-Org/ComfyUI discussions', maxResults: 10 },
          AbortSignal.timeout(90_000),
        );
        const problems = checked(this.name, result);
        if (result.sources.length === 0) return [...problems, `${this.name}: no public site results`];
        for (const item of result.sources) {
          if (!/^https?:\/\/(?:[^/]+\.)?github\.com(?:\/|$)/iu.test(String(item.url)))
            problems.push(`${this.name}: site-scoped result escaped GitHub: ${String(item.url)}`);
        }
        if (!result.sources.some((item) => /\/discussions(?:\/|$)/iu.test(String(item.url))))
          problems.push(`${this.name}: no GitHub Discussions result was returned`);
        if (
          !result.sources.some((item) =>
            /comfyui|comfy-org/iu.test(`${String(item.title)} ${String(item.summary)} ${String(item.snippet)} ${item.url}`),
          )
        )
          problems.push(`${this.name}: no result is related to Comfy-Org/ComfyUI`);
        return problems;
      }
      const result = await search.search(
        { query: 'site:github.com/fixture-owner/discussion-repo discussions', maxResults: 10 },
        AbortSignal.timeout(90_000),
      );
      const problems = checked(this.name, result);
      if (result.sources.length !== 10)
        return [...problems, `${this.name}: expected the first 10 synthetic discussion rows, got ${result.sources.length}`];
      for (const [index, source] of result.sources.entries()) {
        if (!/^https:\/\/github\.com\/fixture-owner\/discussion-repo\/discussions\/\d+$/u.test(String(source.url)))
          problems.push(`${this.name}: sources[${index}] url is not a discussion page: ${String(source.url)}`);
        if (typeof source.title !== 'string' || source.title.trim().length === 0)
          problems.push(`${this.name}: sources[${index}] has no title`);
        if (!/条评论/u.test(String(source.snippet)))
          problems.push(`${this.name}: sources[${index}] snippet has no comment count: ${String(source.snippet).slice(0, 120)}`);
      }
      const pinned = result.sources[2];
      if (pinned?.url !== 'https://github.com/fixture-owner/discussion-repo/discussions/103')
        problems.push(`${this.name}: sources[2] is not the synthetic discussion 103: ${String(pinned?.url)}`);
      if (pinned?.title !== 'Designing deterministic fixtures')
        problems.push(`${this.name}: sources[2] title is ${String(pinned?.title)}, the fixture title must win`);
      if (pinned?.snippet !== '6 条评论 · Ideas · 已解决 · 提问于 2026-01-03T12:00:00Z')
        problems.push(
          `${this.name}: sources[2] snippet is not the fixture comment count and category: ${String(pinned?.snippet).slice(0, 160)}`,
        );
      return problems;
    },
  },
  toolCase({
    name: 'search-auth-failure',
    query: 'auth failure probe',
    settings: AUTH_FAILURE_PROVIDER,
    env: { TAVILY_API_KEY: 'invalid-key-for-e2e-probe' },
    timeout: 60_000,
    maxResults: 5,
    expectedCode: 'WEB_PROVIDER_ERROR',
    messagePattern: /401|Unauthorized|invalid API key/iu,
    modes: false,
  }),
  toolCase({
    name: 'search-keyed-provider',
    query: 'TypeScript 7 release notes',
    settings: AUTH_FAILURE_PROVIDER,
    timeout: 60_000,
    maxResults: 5,
    requiresKey: 'TAVILY_API_KEY',
    singleKey: 'TAVILY_API_KEY',
  }),
  toolCase({
    name: 'search-wrong-shape-response',
    query: 'wrong shape probe',
    settings: WRONG_SHAPE_PROVIDER,
    env: { TAVILY_API_KEY: 'invalid-key-for-e2e-probe' },
    timeout: 60_000,
    maxResults: 5,
    expectedCode: 'WEB_PROVIDER_ERROR',
    messagePattern: /not an object|invalid/iu,
    modes: false,
  }),
  {
    name: 'fetch-timeout',
    async run() {
      const problems: string[] = [];
      const startedAt = Date.now();
      const settings = (): RouterSettings => routerSettings({ ...HTTP_ONLY, requestTimeoutMs: 100 });
      const slow: FetchMock = {
        id: 'http',
        available: () => true,
        ready: async () => true,
        fetch: async (_request: WebFetchRequest, signal?: AbortSignal) =>
          new Promise<WebFetchResult>((_resolve, reject) => {
            if (signal?.aborted === true) {
              reject(signal.reason);
              return;
            }
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      };
      const fetch = new AutoFetchProvider({ settings, providers: { http: slow } });
      try {
        const result = await fetch.fetch({ url: 'https://example.com/slow' }, AbortSignal.timeout(5000));
        problems.push(`${this.name}: a slow backend returned statusCode ${String(result.statusCode)} instead of a timeout`);
      } catch (error) {
        if (!hasErrorCode(error, 'WEB_FETCH_TIMEOUT'))
          problems.push(`${this.name}: timeout failed with ${String(readErrorField(error, 'code'))} instead of WEB_FETCH_TIMEOUT`);
        else if (!/timed out|timeout/iu.test(String(readErrorField(error, 'message')))) {
          problems.push(`${this.name}: the error does not mention the timeout: ${String(readErrorField(error, 'message')).slice(0, 160)}`);
        }
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed > 5000) problems.push(`${this.name}: took ${elapsed}ms, the budget did not bound it`);
      return problems;
    },
  },
  quotaCase({
    name: 'quota-tavily',
    provider: 'tavily',
    providerId: 'tavily',
    env: { TAVILY_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: { tavilyEnabled: true, tavilyApiKeyEnv: 'TAVILY_API_KEY', requestTimeoutMs: 8000 },
    expected: { remaining: 920, limit: 1000, used: 80 },
  }),
  {
    name: 'quota-zhihu',
    env: { ZHIHU_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      zhihuEnabled: true,
      zhihuApiKeyEnv: 'ZHIHU_API_KEY',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = (await fetchProviderQuota('zhihu', { settings, resolveKey, providers: undefined })) as QuotaReading;
      if (reading.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading.providerId !== 'zhihu') problems.push(`${this.name}: providerId is ${String(reading.providerId)}`);
      if (reading.remaining !== undefined) problems.push(`${this.name}: the grouped reading exposed a top-level remaining value`);
      if (reading.global?.remaining !== 0) problems.push(`${this.name}: global remaining must preserve numeric zero`);
      if (reading.global?.limit !== 5000) problems.push(`${this.name}: global limit is ${String(reading.global?.limit)}`);
      if (reading.global?.used !== 5000) problems.push(`${this.name}: global used is ${String(reading.global?.used)}`);
      if (reading.site?.remaining !== 5000) problems.push(`${this.name}: site remaining is ${String(reading.site?.remaining)}`);
      if (reading.site?.limit !== 5000) problems.push(`${this.name}: site limit is ${String(reading.site?.limit)}`);
      if (reading.site?.used !== 0) problems.push(`${this.name}: site used must preserve numeric zero`);
      return problems;
    },
  },
  quotaCase({
    name: 'quota-firecrawl',
    provider: 'firecrawl',
    env: { FIRECRAWL_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: { firecrawlEnabled: true, firecrawlApiKeyEnv: 'FIRECRAWL_API_KEY', requestTimeoutMs: 8000 },
    expected: { remaining: 1375, limit: 1000 },
  }),
  {
    name: 'quota-keenable',
    env: { KEENABLE_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      keenableEnabled: true,
      keenableApiKeyEnv: 'KEENABLE_API_KEY',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey, providers }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const { clearProviderUsage, nextUsageObservation, recordProviderUsage } = await import('../../src/quotaStore.ts');
      const { quotaIdentityFor } = await import('../../src/quotaIdentity.ts');
      const at = 1_700_000_000_000;
      clearProviderUsage('keenable');
      recordProviderUsage(
        'keenable',
        { credits_remaining: 93012, sku: 'search.pro', paid: false },
        nextUsageObservation(),
        at,
        quotaIdentityFor('keenable', (typeof settings === 'function' ? settings() : settings)?.keenable?.baseURL ?? ''),
      );
      let searches = 0;
      providers.keenable.search = async () => {
        searches += 1;
        throw new Error('quota view must not search');
      };
      let reading: QuotaReading | undefined;
      try {
        reading = (await fetchProviderQuota('keenable', { settings, resolveKey, providers })) as QuotaReading;
      } finally {
        clearProviderUsage('keenable');
      }
      if (reading?.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading?.providerId !== 'keenable') problems.push(`${this.name}: providerId is ${String(reading?.providerId)}`);
      if (reading?.cached !== true) problems.push(`${this.name}: the reading must come from the cache`);
      if (reading?.remaining !== 93012) problems.push(`${this.name}: remaining is ${String(reading?.remaining)}`);
      if (reading.sku !== 'search.pro') problems.push(`${this.name}: sku is ${String(reading.sku)}`);
      if (reading.paid !== false) problems.push(`${this.name}: paid is ${String(reading.paid)}`);
      if (reading.at !== at) problems.push(`${this.name}: the reading did not preserve its last-used time`);
      if (searches !== 0) problems.push(`${this.name}: quota view issued ${searches} search request(s)`);
      return problems;
    },
  },
  {
    name: 'candidate-catalog',
    async run() {
      const problems = [];
      const ids = PROVIDER_CATALOG.map((entry) => entry.id);
      const expected = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'zhihu-site', 'exa', 'http'];
      if (ids.join() !== expected.join()) problems.push(`${this.name}: catalog is ${ids.join(',')}`);
      const expectedCapabilities: ReadonlyArray<readonly [string, readonly string[]]> = [
        ['zhihu', ['search']],
        ['zhihu-site', ['search']],
        ['exa', ['search', 'fetch']],
        ['tavily', ['search', 'fetch', 'domainSearch']],
        ['firecrawl', ['search', 'fetch']],
        ['tinyfish', ['search', 'fetch']],
        ['crawl4ai', ['search', 'fetch']],
        ['http', ['fetch']],
      ];
      for (const [id, capabilities] of expectedCapabilities) {
        const entry = PROVIDER_CATALOG.find((item) => item.id === id);
        if (entry?.capabilities.join() !== capabilities.join())
          problems.push(`${this.name}: ${String(entry?.id)} capabilities are ${String(entry?.capabilities)}`);
      }
      return problems;
    },
  },
  {
    name: 'candidate-site-date-constraints',
    settings: {
      ...FAST,
      intentRouting: false,
      fastPrimaryProvider: 'anysearch',
      defaultSearchOrder: 'anysearch',
      chineseSearchOrder: 'anysearch',
      qualityExcludedProviders: ['zhihu', 'keenable', 'tavily', 'exa', 'firecrawl', 'crawl4ai'],
    },
    async run({ search }) {
      const result = await search.search({
        query: 'TypeScript after:2026-01-01 before:2026-01-04 site:example.com',
        maxResults: 10,
      });
      const problems = checked(this.name, result);
      const urls = result.sources.map((item) => item.url);
      if (!urls.includes('https://example.com/match'))
        problems.push(`${this.name}: the matching dated source was removed: ${urls.join(',')}`);
      for (const item of result.sources) {
        if (!item.url.startsWith('https://example.com/')) problems.push(`${this.name}: offsite source survived: ${item.url}`);
        const time = Date.parse(String(item.publishedAt));
        if (Number.isNaN(time) || time < Date.parse('2026-01-01T00:00:00.000Z') || time > Date.parse('2026-01-04T23:59:59.999Z'))
          problems.push(`${this.name}: out-of-range source survived: ${item.url} ${String(item.publishedAt)}`);
      }
      if (!String(result.content ?? '').includes('站外'))
        problems.push(`${this.name}: removal explanation is missing: ${String(result.content ?? '')}`);
      return problems;
    },
  },
  {
    name: 'auto-quality-parallel',
    async run() {
      const problems: string[] = [];
      let active = 0;
      let maxActive = 0;
      const provider = (id: string): SearchMock => ({
        id,
        available: () => true,
        ready: async () => true,
        search: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise<void>((resolve) => setTimeout(resolve, id === 'anysearch' ? 25 : 5));
          active -= 1;
          return searchResult([source(`https://${id}.example/result`, `${id} result`, '2026-01-01T00:00:00Z')]);
        },
      });
      const providers = { anysearch: provider('anysearch'), keenable: provider('keenable'), exa: provider('exa') };
      const modes: ReadonlyArray<readonly [string, number, number]> = [
        ['auto', 1, 3],
        ['quality', 3, 3],
      ];
      for (const [searchMode, expectedMax, expectedSources] of modes) {
        active = 0;
        maxActive = 0;
        const router = new AutoSearchProvider({
          settings: () =>
            routerSettings({
              searchMode,
              intentRouting: false,
              qualityMaxEngines: 3,
              defaultSearchOrder: 'anysearch,keenable,exa',
              chineseSearchOrder: 'anysearch,keenable,exa',
              enrichEnabled: false,
              requestTimeoutMs: 8000,
            }),
          providers,
        });
        const result = await router.search({ query: 'parallel synthetic probe', maxResults: 3 });
        if (maxActive !== expectedMax) problems.push(`${this.name}: ${searchMode} max concurrency is ${maxActive}`);
        if (result.sources.length !== expectedSources)
          problems.push(`${this.name}: ${searchMode} returned ${result.sources.length} source(s)`);
      }
      return problems;
    },
  },
  {
    name: 'free-budget-guards',
    async run() {
      const problems: string[] = [];
      const { clearProviderUsage } = await import('../../src/quotaStore.ts');
      const at = 1_800_000_000_000;
      const clock = () => at;
      const guard = new FreeBudgetGuard<GuardRequest>({
        settings: () => routerSettings({ requestTimeoutMs: 8000, breakerCooldownMs: 300_000 }),
        clock,
      });
      const contexts: ReadonlyArray<readonly [string, GuardRequest, string]> = [
        ['anysearch', { query: 'free probe' }, 'keyless'],
        ['keenable', { query: 'free probe' }, 'keyless'],
        ['tavily', { query: 'free probe' }, 'keyless'],
        ['exa', { query: 'free probe' }, 'keyless'],
        ['firecrawl', { query: 'free probe' }, 'keyless'],
        ['zhihu', { query: '知乎问题 after:2026-01-01' }, 'daily-quota'],
      ];
      for (const [provider, request, expectedAccess] of contexts) {
        const decision = await guard.begin({ provider, capability: 'search', request, settings: resolveSettings({}) });
        if ('skip' in decision) problems.push(`${this.name}: ${provider} skipped: ${decision.skip}`);
        else if (decision.request?.freeAccess !== expectedAccess)
          problems.push(`${this.name}: ${provider} access is ${String(decision.request?.freeAccess)}`);
      }
      for (const [provider, expectedAccess] of [
        ['crawl4ai', 'keyed'],
        ['tinyfish', 'prepaid'],
      ]) {
        const decision = await guard.begin({
          provider,
          capability: 'search',
          request: { query: 'free probe' },
          settings: resolveSettings({}),
        });
        if ('skip' in decision) {
          problems.push(`${this.name}: ${provider} ${expectedAccess} route was skipped: ${decision.skip}`);
        } else if (decision.request?.freeAccess !== expectedAccess) {
          problems.push(`${this.name}: ${provider} access is ${String(decision.request?.freeAccess)}`);
        } else if (stateAccess(decision.permit?.state) !== expectedAccess) {
          problems.push(`${this.name}: ${provider} permit access is ${String(stateAccess(decision.permit?.state))}`);
        }
      }
      const local = await guard.begin({
        provider: 'http',
        capability: 'fetch',
        request: { url: 'https://example.com/' },
        settings: resolveSettings({}),
      });
      if ('skip' in local || Object.hasOwn(local.request ?? {}, 'freeAccess'))
        problems.push(`${this.name}: local HTTP request was altered by free budget`);
      clearProviderUsage('zhihu');
      return problems;
    },
  },
  {
    name: 'cloud-privacy-disabled',
    async run() {
      const problems: string[] = [];
      const lookup = async (): Promise<Array<{ address: string; family: number }>> => [{ address: '93.184.216.34', family: 4 }];
      const disabled = new CloudFetchGuard<{ url: string }>({
        settings: () => routerSettings({ cloudFetchEnabled: false }),
        lookup,
      });
      const denied = await disabled.begin({
        provider: 'keenable',
        capability: 'fetch',
        request: { url: 'https://example.com/' },
        settings: resolveSettings({}),
      });
      if (!('skip' in denied)) problems.push(`${this.name}: disabled cloud fetch was admitted`);
      const enabled = new CloudFetchGuard<{ url: string }>({
        settings: () => routerSettings({ cloudFetchEnabled: true }),
        lookup,
      });
      for (const url of [
        'https://example.com/',
        'http://127.0.0.1/private',
        'https://example.com/?token=fixture',
        'https://example.com/download/token/fixture',
        'https://user@example.com/',
        'https://example.com/#section',
      ]) {
        const decision = await enabled.begin({
          provider: 'keenable',
          capability: 'fetch',
          request: { url },
          settings: resolveSettings({}),
        });
        const publicPage = url === 'https://example.com/';
        if (publicPage && 'skip' in decision) problems.push(`${this.name}: public page was blocked: ${decision.skip}`);
        if (!publicPage && !('skip' in decision)) problems.push(`${this.name}: sensitive URL was admitted: ${url}`);
      }
      const tinyPublic = await enabled.begin({
        provider: 'tinyfish',
        capability: 'fetch',
        request: { url: 'https://example.com/' },
        settings: resolveSettings({}),
      });
      if ('skip' in tinyPublic) problems.push(`${this.name}: TinyFish public page was blocked: ${tinyPublic.skip}`);
      const tinyPrivate = await enabled.begin({
        provider: 'tinyfish',
        capability: 'fetch',
        request: { url: 'http://127.0.0.1/private' },
        settings: resolveSettings({}),
      });
      if (!('skip' in tinyPrivate)) problems.push(`${this.name}: TinyFish private URL was admitted`);
      const direct = await enabled.begin({
        provider: 'http',
        capability: 'fetch',
        request: { url: 'https://example.com/?token=fixture' },
        settings: resolveSettings({}),
      });
      if ('skip' in direct) problems.push(`${this.name}: direct HTTP was blocked by cloud policy`);
      return problems;
    },
  },
  {
    name: 'provider-skip-and-health-probe',
    async run() {
      const problems: string[] = [];
      const { createProbe } = await import('../../src/probe.ts');
      const settings = (): RouterSettings => routerSettings({ requestTimeoutMs: 8000 });
      let count = 0;
      const providers = {
        exa: {
          available: () => true,
          ready: async () => true,
          search: async (): Promise<WebSearchResult> => {
            count += 1;
            return searchResult([source('https://example.com/probe', 'Probe result')]);
          },
        } satisfies ProbeSearchMock,
        tavily: {
          available: () => false,
          ready: async () => true,
          search: async () => searchResult([]),
        } satisfies ProbeSearchMock,
      };
      const probe = createProbe({ providers, settings });
      const first = await probe('exa', 'search');
      if (first.ok !== true || first.count !== 1 || count !== 1) problems.push(`${this.name}: first probe did not return one member`);
      const second = await probe('exa', 'search');
      if (second.count !== 1 || count !== 2) problems.push(`${this.name}: second probe did not run again`);
      try {
        await probe('tavily', 'search');
        problems.push(`${this.name}: disabled provider probe succeeded`);
      } catch (error) {
        if (!hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE'))
          problems.push(`${this.name}: disabled probe code is ${String(readErrorField(error, 'code'))}`);
      }
      const runner = new ProviderRunner<WebSearchRequest, WebSearchResult>({
        settings,
        providers: {
          ...providers,
          exa: { ...providers.exa, search: async () => searchResult([source('https://example.com/run', 'Run result')]) },
        },
        clock: Date.now,
      });
      try {
        await runner.attempt('tavily', 'search', { query: 'skip probe' });
        problems.push(`${this.name}: disabled provider attempt succeeded`);
      } catch (error) {
        if (!(error instanceof ProviderSkipError)) problems.push(`${this.name}: disabled attempt is not ProviderSkipError`);
      }
      const result = await runner.attempt('exa', 'search', { query: 'available probe' });
      if (result.sources.length !== 1) problems.push(`${this.name}: available provider did not answer`);
      return problems;
    },
  },
];

export function casesFor(mode: CaseMode): CaseEntry[] {
  if (mode === 'replay') return cases.filter((entry) => entry.modes === undefined || entry.modes.includes('replay'));
  return cases.filter((entry) => entry.modes?.includes(mode) === true);
}

export default cases;
