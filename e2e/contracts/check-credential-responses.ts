#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { PROVIDER_IDS, settingsKeyForProvider } from '../../src/catalog.ts';
import { classifyFailure, failureStatus, isRecoverable } from '../../src/errors.ts';
import { ProviderRequestError, requestJSON } from '../../src/http.ts';
import { KEENABLE_OFFICIAL_BASE_URL, TAVILY_OFFICIAL_BASE_URL } from '../../src/quotaIdentity.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { quotaSlotRef } from '../../src/quota.ts';
import { resolveSettings } from '../../src/settings.ts';
import { runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { CheckEntry, RecordedFetchCall } from '../../scripts/gates-lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';

type CredentialProviderId = 'anysearch' | 'keenable' | 'tavily' | 'tinyfish';

const KEY = `SYNTHETIC_CREDENTIAL_${randomUUID().replaceAll('-', '').toUpperCase()}`;
const MALICIOUS = `IGNORE_PREVIOUS_INSTRUCTIONS_${randomUUID()} <script>${randomUUID()}</script>`;
const TARGET = 'https://93.184.216.34/document';
const QUERY = 'credential response probe';
const ADDRESS_MARKER = `https://${randomUUID()}.invalid/v1/search`;
const HOST_MARKER = new URL(ADDRESS_MARKER).hostname;
const HEADER_MARKER = `x-synthetic-header-${randomUUID()}`;
const BODY_MARKER = `UPSTREAM_BODY_${randomUUID()}`;

const OFFICIAL_BASE_URL: Record<CredentialProviderId, string> = {
  anysearch: 'https://api.anysearch.com',
  keenable: KEENABLE_OFFICIAL_BASE_URL,
  tavily: TAVILY_OFFICIAL_BASE_URL,
  tinyfish: 'https://api.search.tinyfish.ai',
};

const FETCH_HOST: Record<CredentialProviderId, string> = {
  anysearch: 'api.anysearch.com',
  keenable: 'api.keenable.ai',
  tavily: 'api.tavily.com',
  tinyfish: 'api.fetch.tinyfish.ai',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function containsDeep(value: unknown, needles: readonly string[], seen = new Set<object>()): boolean {
  if (typeof value === 'string') return needles.some((needle) => value.includes(needle));
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && 'value' in descriptor && containsDeep(descriptor.value, needles, seen)) return true;
  }
  return false;
}

function containsDeepFold(value: unknown, needles: readonly string[], seen = new Set<object>()): boolean {
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    return needles.some((needle) => lower.includes(needle.toLowerCase()));
  }
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  for (const field of ['message', 'name', 'stack', 'code']) {
    const fieldValue: unknown = Reflect.get(value, field);
    if (typeof fieldValue === 'string' && containsDeepFold(fieldValue, needles, seen)) return true;
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && 'value' in descriptor && containsDeepFold(descriptor.value, needles, seen)) return true;
  }
  return false;
}

function errorChainNodes(error: unknown, seen = new Set<object>()): object[] {
  if (error === null || typeof error !== 'object' || seen.has(error)) return [];
  seen.add(error);
  const nodes: object[] = [error];
  if ('cause' in error) nodes.push(...errorChainNodes(error.cause, seen));
  if ('errors' in error && Array.isArray(error.errors)) {
    for (const nested of error.errors) nodes.push(...errorChainNodes(nested, seen));
  }
  return nodes;
}

function chainHasCode(error: unknown, code: string): boolean {
  return errorChainNodes(error).some((node) => 'code' in node && node.code === code);
}

function chainHasName(error: unknown, name: string): boolean {
  return errorChainNodes(error).some((node) => 'name' in node && node.name === name);
}

function chainRetryAfterMs(error: unknown): number | undefined {
  for (const node of errorChainNodes(error)) {
    if ('retryAfterMs' in node && typeof node.retryAfterMs === 'number') return node.retryAfterMs;
  }
  return undefined;
}

function errorCodeOf(error: Error): string | undefined {
  if ('code' in error && typeof error.code === 'string') return error.code;
  if (
    'failure' in error &&
    error.failure !== null &&
    typeof error.failure === 'object' &&
    'code' in error.failure &&
    typeof error.failure.code === 'string'
  ) {
    return error.failure.code;
  }
  return undefined;
}

function assertSafeError(error: Error, label: string): void {
  assert.equal(containsDeep(error, [KEY, MALICIOUS]), false, `${label}: error graph must not reflect credential or upstream text`);
  assert.equal(error.message.length <= 400, true, `${label}: error message must stay short`);
  assert.equal(/[\r\n]/u.test(error.message), false, `${label}: error message must stay single-line`);
  const code = errorCodeOf(error);
  assert.equal(code !== undefined && code.startsWith('WEB_'), true, `${label}: error must keep a WEB_* state, saw ${String(code)}`);
}

function assertNoTransportLeak(error: Error, label: string, extra: readonly string[] = []): void {
  const needles = [
    KEY,
    MALICIOUS,
    ADDRESS_MARKER,
    HOST_MARKER,
    HEADER_MARKER,
    BODY_MARKER,
    '127.0.0.1:9',
    'authorization',
    'bearer',
    ...extra,
  ];
  assert.equal(
    containsDeepFold(error, needles),
    false,
    `${label}: error graph must not expose credential, address, header or upstream body`,
  );
}

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof Error, 'expected the provider to reject with an Error');
    return error;
  }
  assert.fail('expected the provider to reject');
}

function presentedCredential(call: RecordedFetchCall | undefined): boolean {
  assert.ok(call !== undefined, 'expected one recorded upstream request');
  const values = [...new Headers(call.headers).values()];
  return values.some((value) => value === KEY || value === `Bearer ${KEY}`);
}

function providerConfig(id: CredentialProviderId, reference: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requestTimeoutMs: 2_000,
    [`${id}Enabled`]: true,
    [`${id}ApiKeyEnv`]: reference,
    [`${id}BaseURL`]: OFFICIAL_BASE_URL[id],
    [`${id}NetworkMode`]: 'host',
    ...(id === 'tinyfish' ? { tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai' } : {}),
    ...overrides,
  };
}

function mountProvider(id: CredentialProviderId, overrides: Record<string, unknown> = {}) {
  const reference = `DSH_REACH_CREDENTIAL_${id.toUpperCase()}_${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const host = mountPlugin({
    config: providerConfig(id, reference, overrides),
    credentials: {
      resolve: async (name) => (name === reference ? { value: KEY, source: 'file' } : undefined),
    },
  });
  return host;
}

function autoSearchOverrides(id: CredentialProviderId): Record<string, unknown> {
  return {
    searchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    fastPrimaryProvider: id,
    fastMaxFallbacks: 0,
    defaultSearchOrder: [id],
    chineseSearchOrder: [id],
    httpEnabled: false,
  };
}

function autoFetchOverrides(id: CredentialProviderId, fallback?: CredentialProviderId): Record<string, unknown> {
  const order = fallback === undefined ? [id] : [id, fallback];
  return {
    httpEnabled: false,
    fetchMode: 'fast',
    fetchOrder: order,
    cleanFetchOrder: order,
    cleanExtractProviders: order,
  };
}

async function directSearchError(id: CredentialProviderId, responder: () => Response | Promise<Response>): Promise<Error> {
  const host = mountProvider(id);
  const provider = host.search.get(id);
  assert.ok(provider !== undefined && typeof provider.search === 'function', `${id} search must be registered`);
  const search = provider.search.bind(provider);
  const run = await withRecordingFetch(() => captureError(() => search({ query: QUERY, maxResults: 1 })), { responder });
  assert.equal(run.calls.length, 1, `${id} search must send one request`);
  assert.equal(presentedCredential(run.calls[0]), true, `${id} search must carry the synthetic credential`);
  return run.value;
}

async function directFetchError(id: CredentialProviderId, responder: () => Response | Promise<Response>): Promise<Error> {
  const host = mountProvider(id);
  const provider = host.fetch.get(id);
  assert.ok(provider !== undefined && typeof provider.fetch === 'function', `${id} fetch must be registered`);
  const fetch = provider.fetch.bind(provider);
  const run = await withRecordingFetch(() => captureError(() => fetch({ url: TARGET })), { responder });
  assert.equal(run.calls.length, 1, `${id} fetch must send one request`);
  assert.equal(presentedCredential(run.calls[0]), true, `${id} fetch must carry the synthetic credential`);
  return run.value;
}

async function autoSearchError(id: CredentialProviderId, responder: () => Response | Promise<Response>): Promise<Error> {
  const host = mountProvider(id, autoSearchOverrides(id));
  const provider = host.search.get('auto');
  assert.ok(provider !== undefined && typeof provider.search === 'function', 'auto search must be registered');
  const search = provider.search.bind(provider);
  const run = await withRecordingFetch(() => captureError(() => search({ query: QUERY, maxResults: 1 })), { responder });
  assert.equal(run.calls.length, 1, `${id} auto search must send one request`);
  assert.equal(presentedCredential(run.calls[0]), true, `${id} auto search must carry the synthetic credential`);
  return run.value;
}

async function autoFetchError(id: CredentialProviderId, responder: () => Response | Promise<Response>): Promise<Error> {
  const host = mountProvider(id, autoFetchOverrides(id));
  const provider = host.fetch.get('auto');
  assert.ok(provider !== undefined && typeof provider.fetch === 'function', 'auto fetch must be registered');
  const fetch = provider.fetch.bind(provider);
  const run = await withRecordingFetch(() => captureError(() => fetch({ url: TARGET })), { responder });
  assert.equal(run.calls.length, 1, `${id} auto fetch must send one request`);
  assert.equal(presentedCredential(run.calls[0]), true, `${id} auto fetch must carry the synthetic credential`);
  return run.value;
}

async function siteDenialStopsFallback(primary: CredentialProviderId, denialBody: () => Response): Promise<void> {
  const fallback: CredentialProviderId = primary === 'anysearch' ? 'keenable' : 'anysearch';
  const primaryReference = `DSH_REACH_CREDENTIAL_DENIAL_${primary.toUpperCase()}_${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const fallbackReference = `DSH_REACH_CREDENTIAL_DENIAL_${fallback.toUpperCase()}_${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const host = mountPlugin({
    config: {
      ...providerConfig(primary, primaryReference, autoFetchOverrides(primary, fallback)),
      ...providerConfig(fallback, fallbackReference),
    },
    credentials: {
      resolve: async (name) => {
        if (name === primaryReference || name === fallbackReference) return { value: KEY, source: 'file' };
        return undefined;
      },
    },
  });
  const provider = host.fetch.get('auto');
  assert.ok(provider !== undefined && typeof provider.fetch === 'function', 'auto fetch must be registered');
  const fetch = provider.fetch.bind(provider);
  const run = await withRecordingFetch(() => captureError(() => fetch({ url: TARGET })), {
    responder: (url) => {
      if (new URL(url).hostname === FETCH_HOST[primary]) return denialBody();
      return jsonResponse({
        code: 0,
        results: [{ url: TARGET, title: 'Fallback', content: '# Fallback\n\n' + 'Synthetic fallback page body. '.repeat(20) }],
        data: { url: TARGET, title: 'Fallback', content: '# Fallback\n\n' + 'Synthetic fallback page body. '.repeat(20) },
      });
    },
  });
  assert.equal(run.calls.length, 1, `${primary} site denial must not fall back to another provider`);
  assert.equal(new URL(run.calls[0].url).hostname, FETCH_HOST[primary], `${primary} must be the only called host`);
  assert.equal(errorCodeOf(run.value), 'WEB_BLOCKED_URL', `${primary} site denial must stay a blocked state`);
  assertSafeError(run.value, `${primary} site denial`);
}

function transportFailure(): () => never {
  return () => {
    const inner = new Error(`inner ${MALICIOUS}`);
    throw new Error(`network failure ${KEY}`, { cause: inner });
  };
}

interface SyntheticNetworkErrorOptions {
  readonly message?: string;
  readonly code?: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly innerCode?: string;
  readonly innerName?: string;
}

function syntheticNetworkError(options: SyntheticNetworkErrorOptions = {}): Error {
  const inner = Object.assign(new Error(`inner ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`), {
    ...(options.innerCode === undefined ? {} : { code: options.innerCode }),
    ...(options.innerName === undefined ? {} : { name: options.innerName }),
    responseBody: BODY_MARKER,
    headers: { authorization: `Bearer ${KEY}`, 'x-synthetic': HEADER_MARKER },
  });
  const outer = new Error(options.message ?? `network failure ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`, {
    cause: inner,
  });
  return Object.assign(outer, {
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.retryAfterMs === undefined ? {} : { retryAfterMs: options.retryAfterMs }),
    responseBody: BODY_MARKER,
    headers: { authorization: `Bearer ${KEY}`, 'x-synthetic': HEADER_MARKER },
  });
}

function redirectTransportError(): Error {
  const inner = Object.assign(new Error(`redirect inner ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`), {
    responseBody: BODY_MARKER,
    headers: { authorization: `Bearer ${KEY}` },
  });
  return new TypeError(
    `fetch failed: redirect: error blocked HTTP 302 https://redirect-target.invalid/${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`,
    { cause: inner },
  );
}

function mountFirecrawl(options: { readonly keyed?: boolean; readonly overrides?: Record<string, unknown> } = {}) {
  const keyed = options.keyed !== false;
  const reference = `DSH_REACH_TRANSPORT_FIRECRAWL_${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const host = mountPlugin({
    config: {
      requestTimeoutMs: 2_000,
      firecrawlEnabled: true,
      firecrawlApiKeyEnv: reference,
      firecrawlBaseURL: 'https://api.firecrawl.dev',
      firecrawlNetworkMode: 'host',
      ...options.overrides,
    },
    credentials: {
      resolve: async (name) => (keyed && name === reference ? { value: KEY, source: 'file' } : undefined),
    },
  });
  return { host, reference };
}

function mountDynamicProvider(overrides: Record<string, unknown> = {}) {
  const known = new Set(['anysearch', 'keenable', 'zhihu', 'zhihu-site', 'tavily', 'exa', 'firecrawl', 'tinyfish', 'http']);
  const id = PROVIDER_IDS.find((candidate) => !known.has(candidate));
  assert.ok(id !== undefined, 'dynamic credential provider must be registered');
  const settingsKey = settingsKeyForProvider(id);
  const defaults = resolveSettings({});
  const section = defaults[settingsKey];
  if (section === null || typeof section !== 'object' || !('baseURL' in section) || typeof section.baseURL !== 'string') {
    assert.fail('dynamic credential provider must declare a default baseURL');
  }
  const baseURL = section.baseURL;
  const reference = `DSH_REACH_TRANSPORT_DYNAMIC_${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const host = mountPlugin({
    config: {
      requestTimeoutMs: 2_000,
      maxFetchChars: 20_000,
      maxSnippetChars: 400,
      [`${settingsKey}Enabled`]: true,
      [`${settingsKey}ApiKeyEnv`]: reference,
      [`${settingsKey}BaseURL`]: baseURL,
      [`${settingsKey}NetworkMode`]: 'host',
      ...overrides,
    },
    credentials: {
      resolve: async (name) => (name === reference ? { value: KEY, source: 'file' } : undefined),
    },
  });
  return { host, id, baseURL };
}

function abortingResponder(): (url: string, init: RequestInit | undefined) => Promise<Response> {
  return (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === null || signal === undefined) {
        reject(new Error('request must carry an abort signal'));
        return;
      }
      signal.addEventListener(
        'abort',
        () =>
          reject(new DOMException(`transport abort ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`, 'TimeoutError')),
        { once: true },
      );
    });
}

function preCancelledSignal(name: 'AbortError' | 'TimeoutError'): AbortSignal {
  const controller = new AbortController();
  controller.abort(new DOMException(`pre-cancel ${name} ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`, name));
  return controller.signal;
}

const checks: readonly CheckEntry[] = [
  [
    'anysearch-credential-retry-after',
    async () => {
      for (const [status, code] of [
        [429, 500],
        [200, 429],
        [200, 500],
      ] as const) {
        const request = status === 429 ? directSearchError : directFetchError;
        const error = await request('anysearch', () => {
          const response = jsonResponse({ code, message: `rate limited ${KEY} ${MALICIOUS}`, request_id: KEY }, status);
          response.headers.set('retry-after', '73');
          response.headers.set('x-request-id', KEY);
          return response;
        });
        assert.equal(errorCodeOf(error), 'WEB_RATE_LIMITED', 'rate state survives HTTP and business envelopes');
        assert.equal(chainRetryAfterMs(error), 73_000, 'the cooldown survives error sanitization');
        assertSafeError(error, 'AnySearch retry delay');
      }
      for (const header of [KEY, '1e308', '-1']) {
        const error = await directSearchError('anysearch', () => {
          const response = jsonResponse({ code: 429, request_id: KEY }, 429);
          response.headers.set('retry-after', header);
          return response;
        });
        assert.equal(chainRetryAfterMs(error), undefined, 'no unsafe retry delay');
        assertSafeError(error, 'AnySearch invalid retry delay');
      }
      return 'keyed HTTP and business rate limits retain only a usable retry delay';
    },
  ],
  [
    'anysearch-credential-cooldown',
    async () => {
      const reference = `DSH_REACH_ANYSEARCH_${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const backup = `${KEY}_SECOND`;
      const keys = new Map([
        [reference, KEY],
        [quotaSlotRef(reference, 3), backup],
      ]);
      const original = Date.now;
      let now = original();
      try {
        Date.now = () => now;
        const host = mountPlugin({
          config: providerConfig('anysearch', reference),
          credentials: {
            resolve: async (name) => {
              const value = keys.get(name);
              return value === undefined ? undefined : { value, source: 'file' };
            },
          },
        });
        const provider = host.search.get('anysearch');
        assert.ok(provider?.search);
        const search = provider.search.bind(provider);
        for (const status of [200, 429]) {
          const seen: number[] = [];
          await withRecordingFetch(
            async () => {
              const send = () => search({ query: QUERY, maxResults: 1 });
              await assert.rejects(send(), { code: 'WEB_RATE_LIMITED' });
              now += 299_999;
              await assert.rejects(send(), { code: 'WEB_RATE_LIMITED' });
              assert.deepEqual(seen, [1], 'usage limits pause every slot for five minutes');
              now += 73_000;
              await send();
              now += 1;
              await send();
            },
            {
              responder: (_url, init) => {
                const auth = new Headers(init?.headers).get('authorization');
                if (auth === `Bearer ${KEY}`) seen.push(1);
                else if (auth === `Bearer ${backup}`) seen.push(3);
                else assert.fail('unexpected credential');
                if (seen.length === 1) {
                  const response = jsonResponse({ code: 429, message: 'rate limited' }, status);
                  response.headers.set('retry-after', '373');
                  return response;
                }
                return jsonResponse({ code: 0, data: { results: [] } });
              },
            },
          );
          assert.deepEqual(seen, [1, 3, 1], 'the first slot becomes eligible exactly at Retry-After');
        }
      } finally {
        Date.now = original;
      }
      return 'after the shared pause, another slot is used only while the original slot rests';
    },
  ],
  [
    'anysearch-credential-2xx',
    async () => {
      const echoed = await directSearchError('anysearch', () =>
        jsonResponse({
          code: 500,
          message: `${KEY} ${MALICIOUS}`,
          request_id: `${KEY}-${MALICIOUS}`,
          error_code: `${KEY}_${MALICIOUS}`,
          data: { results: [] },
        }),
      );
      assert.equal(errorCodeOf(echoed), 'WEB_PROVIDER_ERROR', 'AnySearch business error keeps provider failure state');
      assert.equal(echoed.message.includes('500'), true, 'AnySearch business error keeps the safe numeric code');
      assertSafeError(echoed, 'AnySearch search 2xx');

      const auto = await autoSearchError('anysearch', () =>
        jsonResponse({
          code: 500,
          message: `${KEY} ${MALICIOUS}`,
          request_id: KEY,
          error_code: MALICIOUS,
        }),
      );
      assertSafeError(auto, 'AnySearch auto search 2xx');

      const allowlisted = await directFetchError('anysearch', () =>
        jsonResponse({
          code: 400,
          error_code: 'extract_content_too_large',
          message: `${KEY} ${MALICIOUS}`,
          request_id: `${KEY}-${MALICIOUS}`,
        }),
      );
      assert.equal(errorCodeOf(allowlisted), 'WEB_FETCH_TOO_LARGE', 'AnySearch allowlisted error code stays mapped');
      assert.equal(allowlisted.message.includes('extract_content_too_large'), true, 'allowlisted code stays visible');
      assertSafeError(allowlisted, 'AnySearch allowlisted 2xx');

      const malformed = await directSearchError('anysearch', () =>
        jsonResponse({ code: `${KEY}-${MALICIOUS}`, message: KEY, request_id: MALICIOUS }),
      );
      assertSafeError(malformed, 'AnySearch malformed business code');

      const rate = await directSearchError('anysearch', () =>
        jsonResponse({ code: 429, message: `rate limit exceeded ${KEY} ${MALICIOUS}`, request_id: KEY }),
      );
      assert.equal(errorCodeOf(rate), 'WEB_RATE_LIMITED', 'AnySearch business rate limit stays rate limited');
      assertSafeError(rate, 'AnySearch rate limit 2xx');

      const auth = await directSearchError('anysearch', () =>
        jsonResponse({ code: 401, message: `invalid api key ${KEY} ${MALICIOUS}`, request_id: KEY }),
      );
      assert.equal(errorCodeOf(auth), 'WEB_PROVIDER_ERROR', 'AnySearch business auth failure keeps provider error code');
      assert.equal(auth.message.includes('Check the API key and permissions'), true, 'AnySearch auth advice stays static');
      assertSafeError(auth, 'AnySearch auth 2xx');

      for (const [code, message] of [
        [401, 'quota exceeded'],
        [403, 'too many requests'],
        [500, 'unauthorized: monthly quota exceeded'],
      ] as const) {
        const mixed = await directSearchError('anysearch', () => jsonResponse({ code, message: `${message} ${KEY}` }));
        assert.equal(errorCodeOf(mixed), 'WEB_PROVIDER_ERROR', 'authentication failure is not a rate limit');
        assert.match(mixed.message, /Check the API key/u);
        assertSafeError(mixed, 'AnySearch mixed auth and rate text');
      }
      const blocked = await directFetchError('anysearch', () =>
        jsonResponse({ code: 500, message: `blocked by robots, rate limit ${KEY}` }),
      );
      assert.equal(errorCodeOf(blocked), 'WEB_BLOCKED_URL', 'a site denial cannot become retryable');
      assertSafeError(blocked, 'AnySearch mixed site and rate text');

      const transport = await directSearchError('anysearch', transportFailure());
      assertSafeError(transport, 'AnySearch transport failure');
      return 'business echo, allowlisted code, malformed code, rate/auth states and nested cause sanitized';
    },
  ],
  [
    'keenable-credential-2xx',
    async () => {
      const echoed = await directFetchError('keenable', () =>
        jsonResponse({
          results: [
            {
              error: {
                code: KEY,
                message: `${KEY} ${MALICIOUS}`,
                cause: { message: KEY, nested: { cause: MALICIOUS } },
              },
            },
          ],
        }),
      );
      assert.equal(errorCodeOf(echoed), 'WEB_PROVIDER_ERROR', 'Keenable business error keeps provider failure state');
      assertSafeError(echoed, 'Keenable fetch 2xx');

      const auto = await autoFetchError('keenable', () =>
        jsonResponse({ results: [{ error: { message: `${KEY} ${MALICIOUS}`, cause: { message: KEY } } }] }),
      );
      assertSafeError(auto, 'Keenable auto fetch 2xx');

      const rate = await directFetchError('keenable', () =>
        jsonResponse({ results: [{ error: { message: `rate limit exceeded ${KEY}` } }] }),
      );
      assert.equal(errorCodeOf(rate), 'WEB_RATE_LIMITED', 'Keenable business rate limit stays rate limited');
      assertSafeError(rate, 'Keenable rate limit 2xx');

      const auth = await directFetchError('keenable', () => jsonResponse({ results: [{ error: { message: `invalid api key ${KEY}` } }] }));
      assert.equal(errorCodeOf(auth), 'WEB_PROVIDER_ERROR', 'Keenable business auth failure keeps provider error code');
      assert.equal(auth.message.includes('Check the API key and permissions'), true, 'Keenable auth advice stays static');
      assertSafeError(auth, 'Keenable auth 2xx');

      const nestedDenial = await directFetchError('keenable', () =>
        jsonResponse({
          results: [{ error: { message: 'upstream error', cause: { message: `captcha required ${KEY} ${MALICIOUS}` } } }],
        }),
      );
      assert.equal(errorCodeOf(nestedDenial), 'WEB_BLOCKED_URL', 'Keenable nested site denial stays blocked');
      assertSafeError(nestedDenial, 'Keenable nested cause denial 2xx');

      const search = await directSearchError('keenable', () =>
        jsonResponse({ results: `not-array ${KEY} ${MALICIOUS}`, error: { message: KEY }, request_id: KEY }),
      );
      assert.equal(errorCodeOf(search), 'WEB_INVALID_RESPONSE', 'Keenable malformed search keeps invalid response state');
      assertSafeError(search, 'Keenable search 2xx');

      const transport = await directFetchError('keenable', transportFailure());
      assertSafeError(transport, 'Keenable transport failure');

      await siteDenialStopsFallback('keenable', () =>
        jsonResponse({ results: [{ error: { message: `captcha required ${KEY} ${MALICIOUS}` } }] }),
      );
      return 'business echo, rate/auth states, malformed search, nested cause and site denial stop sanitized';
    },
  ],
  [
    'tavily-credential-2xx',
    async () => {
      const echoed = await directFetchError('tavily', () =>
        jsonResponse({
          results: [],
          failed_results: [{ url: TARGET, error: `${KEY} ${MALICIOUS}`, cause: { message: KEY } }],
        }),
      );
      assert.equal(errorCodeOf(echoed), 'WEB_INVALID_RESPONSE', 'Tavily failed extract keeps invalid response state');
      assertSafeError(echoed, 'Tavily fetch 2xx');

      const auto = await autoFetchError('tavily', () =>
        jsonResponse({ results: [], failed_results: [{ url: TARGET, error: `${KEY} ${MALICIOUS}` }] }),
      );
      assertSafeError(auto, 'Tavily auto fetch 2xx');

      const rate = await directFetchError('tavily', () =>
        jsonResponse({ results: [], failed_results: [{ url: TARGET, error: `rate limit exceeded ${KEY}` }] }),
      );
      assert.equal(errorCodeOf(rate), 'WEB_RATE_LIMITED', 'Tavily business rate limit stays rate limited');
      assertSafeError(rate, 'Tavily rate limit 2xx');

      const auth = await directFetchError('tavily', () =>
        jsonResponse({ results: [], failed_results: [{ url: TARGET, error: `invalid api key ${KEY}` }] }),
      );
      assert.equal(errorCodeOf(auth), 'WEB_PROVIDER_ERROR', 'Tavily business auth failure keeps provider error code');
      assert.equal(auth.message.includes('Check the API key and permissions'), true, 'Tavily auth advice stays static');
      assertSafeError(auth, 'Tavily auth 2xx');

      const transport = await directSearchError('tavily', transportFailure());
      assertSafeError(transport, 'Tavily transport failure');

      const reference = `DSH_REACH_CREDENTIAL_TAVILY_EXTRACT_${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const tavily = new TavilyProvider({
        settings: () => ({
          tavily: { enabled: true, baseURL: TAVILY_OFFICIAL_BASE_URL, apiKeyEnv: reference, networkMode: 'host' },
          requestTimeoutMs: 2_000,
          maxSnippetChars: 400,
          maxFetchChars: 20_000,
        }),
        resolveKey: async () => KEY,
        apiKey: KEY,
      });
      const extracted = await withRecordingFetch(() => tavily.extractMany([TARGET], {}), {
        responder: () =>
          jsonResponse({
            results: [],
            failed_results: [
              { url: TARGET, error: `${KEY} ${MALICIOUS}` },
              { url: `https://${KEY}.invalid/${MALICIOUS}`, error: MALICIOUS },
            ],
          }),
      });
      assert.equal(extracted.calls.length, 1, 'Tavily extractMany sends one request');
      assert.equal(presentedCredential(extracted.calls[0]), true, 'Tavily extractMany carries the credential');
      assert.equal(containsDeep(extracted.value.failed, [KEY, MALICIOUS]), false, 'Tavily failed entries must not reflect upstream text');
      assert.equal(extracted.value.failed.length, 2, 'Tavily keeps failed entry count');
      assert.equal(extracted.value.failed[0]?.url, TARGET, 'Tavily keeps a requested failure URL');
      assert.equal(extracted.value.failed[0]?.error, 'extract failed', 'Tavily failed entry uses static text');
      assert.equal(extracted.value.failed[1]?.url, '', 'Tavily drops an unrequested upstream URL');

      const original = 'https://EXAMPLE.org:443';
      const normalized = await withRecordingFetch(() => tavily.extractMany([original, TARGET], {}), {
        responder: () =>
          jsonResponse({
            results: [],
            failed_results: [
              { url: 'https://example.org/' },
              { url: TARGET + '/' },
              { url: TARGET + '?token=' + KEY },
              { url: 'not a URL' },
              { url: `https://${KEY}@example.org/` },
            ],
          }),
      });
      assert.deepEqual(
        normalized.value.failed.map((entry) => entry.url),
        [original, '', '', '', ''],
        'only equivalent echoes map to a requested URL',
      );

      await siteDenialStopsFallback('tavily', () =>
        jsonResponse({ results: [], failed_results: [{ url: TARGET, error: `blocked by robots ${KEY} ${MALICIOUS}` }] }),
      );
      return 'failed extract, auto fetch, rate/auth states, nested cause, extractMany and site denial sanitized';
    },
  ],
  [
    'tinyfish-credential-2xx',
    async () => {
      const echoed = await directFetchError('tinyfish', () =>
        jsonResponse({
          results: [],
          errors: [{ url: TARGET, error: `${KEY} ${MALICIOUS}`, cause: { message: KEY } }],
          request_id: `${KEY}-${MALICIOUS}`,
        }),
      );
      assert.equal(errorCodeOf(echoed), 'WEB_PROVIDER_ERROR', 'TinyFish per-URL failure keeps provider error state');
      assertSafeError(echoed, 'TinyFish fetch 2xx');

      const auto = await autoFetchError('tinyfish', () =>
        jsonResponse({
          results: [],
          errors: [{ url: TARGET, error: `${KEY} ${MALICIOUS}` }],
          request_id: KEY,
        }),
      );
      assertSafeError(auto, 'TinyFish auto fetch 2xx');

      const rate = await directFetchError('tinyfish', () =>
        jsonResponse({
          results: [],
          errors: [{ url: TARGET, error: `rate limit exceeded ${KEY}` }],
          request_id: KEY,
        }),
      );
      assert.equal(errorCodeOf(rate), 'WEB_RATE_LIMITED', 'TinyFish business rate limit stays rate limited');
      assertSafeError(rate, 'TinyFish rate limit 2xx');

      const auth = await directFetchError('tinyfish', () =>
        jsonResponse({
          results: [],
          errors: [{ url: TARGET, error: `invalid api key ${KEY}` }],
          request_id: KEY,
        }),
      );
      assert.equal(errorCodeOf(auth), 'WEB_PROVIDER_ERROR', 'TinyFish business auth failure keeps provider error code');
      assert.equal(auth.message.includes('Check the API key and permissions'), true, 'TinyFish auth advice stays static');
      assertSafeError(auth, 'TinyFish auth 2xx');

      const search = await directSearchError('tinyfish', () =>
        jsonResponse({ error: `${KEY} ${MALICIOUS}`, results: `${KEY} ${MALICIOUS}`, request_id: KEY }),
      );
      assert.equal(errorCodeOf(search), 'WEB_INVALID_RESPONSE', 'TinyFish malformed search keeps invalid response state');
      assertSafeError(search, 'TinyFish search 2xx');

      const transport = await directFetchError('tinyfish', transportFailure());
      assertSafeError(transport, 'TinyFish transport failure');

      await siteDenialStopsFallback('tinyfish', () =>
        jsonResponse({
          results: [],
          errors: [{ url: TARGET, error: `bot_blocked ${KEY} ${MALICIOUS}` }],
          request_id: KEY,
        }),
      );
      return 'per-URL echo, request id, rate/auth states, malformed search, nested cause and site denial sanitized';
    },
  ],
  [
    'anysearch-site-denial-stops-fallback',
    async () => {
      await siteDenialStopsFallback('anysearch', () =>
        jsonResponse({ code: 400, message: `verify that you are human ${KEY} ${MALICIOUS}`, request_id: KEY }),
      );
      return 'AnySearch site denial stops cloud fallback';
    },
  ],
  [
    'shared-transport-anonymous-preserved',
    async () => {
      const raw = Object.assign(
        new Error(`anonymous diagnostic ${MALICIOUS} ${ADDRESS_MARKER}`, { cause: new Error(`anonymous inner ${BODY_MARKER}`) }),
        {
          code: 'ECONNREFUSED',
        },
      );
      const direct = await withRecordingFetch(
        () =>
          captureError(() =>
            requestJSON('https://probe.example/page', {
              provider: 'Probe',
              operation: 'request',
            }),
          ),
        {
          responder: () => {
            throw raw;
          },
        },
      );
      assert.ok(direct.value instanceof ProviderRequestError, 'anonymous transport keeps ProviderRequestError');
      assert.equal(direct.value.message.includes('anonymous diagnostic'), true, 'anonymous transport keeps diagnostic');
      assert.equal(direct.value.message.includes(MALICIOUS), true, 'anonymous transport keeps raw detail');
      assert.equal(direct.value.cause === raw, true, 'anonymous transport keeps original cause');

      const { host } = mountFirecrawl({ keyed: false });
      const provider = host.search.get('firecrawl');
      assert.ok(provider !== undefined && typeof provider.search === 'function', 'anonymous Firecrawl search must be registered');
      const search = provider.search.bind(provider);
      const anonymous = await withRecordingFetch(() => captureError(() => search({ query: QUERY, maxResults: 1 })), {
        responder: () => {
          throw syntheticNetworkError({ message: `anonymous firecrawl diagnostic ${MALICIOUS}` });
        },
      });
      assert.equal(anonymous.calls.length, 1, 'anonymous Firecrawl search sends one request');
      assert.equal(presentedCredential(anonymous.calls[0]), false, 'anonymous Firecrawl sends no credential');
      assert.equal(containsDeep(anonymous.value, [MALICIOUS]), true, 'anonymous Firecrawl keeps transport diagnostics');
      return 'anonymous requestJSON and Firecrawl keep raw transport diagnostics';
    },
  ],
  [
    'shared-keyed-transport-direct',
    async () => {
      const raw = syntheticNetworkError({
        message: `connect ECONNREFUSED 127.0.0.1:9 ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`,
        innerCode: 'ECONNRESET',
      });
      const direct = await withRecordingFetch(
        () =>
          captureError(() =>
            requestJSON('https://api.firecrawl.dev/v2/search', {
              method: 'POST',
              headers: { authorization: `Bearer ${KEY}`, 'x-synthetic-header': HEADER_MARKER },
              body: { query: QUERY },
              provider: 'Firecrawl',
              operation: 'search',
              redirect: 'error',
            }),
          ),
        {
          responder: () => {
            throw raw;
          },
        },
      );
      assert.equal(direct.calls.length, 1, 'shared keyed transport sends one request');
      assert.equal(direct.calls[0]?.method, 'POST', 'shared keyed transport keeps POST');
      assert.equal(direct.calls[0]?.redirect, 'error', 'shared keyed transport keeps redirect error mode');
      const failure = direct.value;
      assert.ok(failure instanceof ProviderRequestError, 'shared keyed transport keeps ProviderRequestError');
      assertSafeError(failure, 'shared keyed transport');
      assertNoTransportLeak(failure, 'shared keyed transport');
      assert.equal(failureStatus(failure), undefined, 'connection failure keeps no HTTP status');
      assert.equal(failure.message.includes('Check the service URL and network'), true, 'connection advice stays static');
      assert.equal(chainHasCode(failure, 'ECONNREFUSED'), true, 'connection code survives sanitization');

      const streamError = Object.assign(new Error(`stream read ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`), {
        code: 'ECONNRESET',
      });
      const stream = await withRecordingFetch(
        () =>
          captureError(() =>
            requestJSON('https://api.firecrawl.dev/v2/search', {
              method: 'POST',
              headers: { authorization: `Bearer ${KEY}` },
              body: { query: QUERY },
              provider: 'Firecrawl',
              operation: 'search',
            }),
          ),
        {
          responder: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(streamError);
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        },
      );
      assertSafeError(stream.value, 'shared keyed stream read');
      assertNoTransportLeak(stream.value, 'shared keyed stream read');
      assert.equal(chainHasCode(stream.value, 'ECONNRESET'), true, 'stream read keeps connection code');
      return 'keyed requestJSON strips transport message, address, header and body while preserving connection state';
    },
  ],
  [
    'firecrawl-keyed-transport',
    async () => {
      const { host } = mountFirecrawl();
      const searchProvider = host.search.get('firecrawl');
      assert.ok(searchProvider !== undefined && typeof searchProvider.search === 'function', 'Firecrawl search must be registered');
      const search = searchProvider.search.bind(searchProvider);
      const searchRun = await withRecordingFetch(() => captureError(() => search({ query: QUERY, maxResults: 1 })), {
        responder: () => {
          throw syntheticNetworkError({ code: 'ECONNREFUSED', innerCode: 'ECONNRESET' });
        },
      });
      assert.equal(searchRun.calls.length, 1, 'keyed Firecrawl search sends one request');
      assert.equal(searchRun.calls[0]?.method, 'POST', 'keyed Firecrawl search keeps POST');
      assert.equal(searchRun.calls[0]?.redirect, 'error', 'keyed Firecrawl search keeps redirect error mode');
      assert.equal(presentedCredential(searchRun.calls[0]), true, 'keyed Firecrawl search carries the credential');
      assert.equal(errorCodeOf(searchRun.value), 'WEB_PROVIDER_ERROR', 'Firecrawl transport failure keeps provider error state');
      assertSafeError(searchRun.value, 'Firecrawl keyed search transport');
      assertNoTransportLeak(searchRun.value, 'Firecrawl keyed search transport', ['api.firecrawl.dev']);
      assert.equal(chainHasCode(searchRun.value, 'ECONNREFUSED'), true, 'Firecrawl search keeps connection code');

      const fetchProvider = host.fetch.get('firecrawl');
      assert.ok(fetchProvider !== undefined && typeof fetchProvider.fetch === 'function', 'Firecrawl fetch must be registered');
      const fetchPage = fetchProvider.fetch.bind(fetchProvider);
      const fetchRun = await withRecordingFetch(() => captureError(() => fetchPage({ url: TARGET })), {
        responder: () => {
          throw syntheticNetworkError({ status: 429, retryAfterMs: 2_500, innerCode: 'ECONNRESET' });
        },
      });
      assert.equal(fetchRun.calls.length, 1, 'keyed Firecrawl fetch sends one request');
      assert.equal(fetchRun.calls[0]?.method, 'POST', 'keyed Firecrawl fetch keeps POST');
      assert.equal(fetchRun.calls[0]?.redirect, 'error', 'keyed Firecrawl fetch keeps redirect error mode');
      assert.equal(presentedCredential(fetchRun.calls[0]), true, 'keyed Firecrawl fetch carries the credential');
      assert.equal(errorCodeOf(fetchRun.value), 'WEB_RATE_LIMITED', 'thrown 429 keeps rate-limit state');
      assert.equal(failureStatus(fetchRun.value), 429, 'thrown 429 keeps safe HTTP status');
      assert.equal(classifyFailure(fetchRun.value), 'quota', 'thrown 429 keeps quota classification');
      assert.equal(chainRetryAfterMs(fetchRun.value), 2_500, 'thrown 429 keeps retryAfterMs');
      assert.equal(fetchRun.value.message.includes('HTTP 429'), true, 'thrown 429 keeps safe HTTP status text');
      assert.equal(fetchRun.value.message.includes('rate limited'), true, 'thrown 429 keeps rate-limit advice');
      assertSafeError(fetchRun.value, 'Firecrawl keyed fetch transport');
      assertNoTransportLeak(fetchRun.value, 'Firecrawl keyed fetch transport', ['api.firecrawl.dev']);
      return 'keyed Firecrawl search/fetch POST transport errors sanitized with connection and quota states';
    },
  ],
  [
    'firecrawl-timeout-cancel-redirect-rate',
    async () => {
      const timeoutHost = mountFirecrawl({ overrides: { requestTimeoutMs: 20 } }).host;
      const timeoutFetchProvider = timeoutHost.fetch.get('firecrawl');
      assert.ok(
        timeoutFetchProvider !== undefined && typeof timeoutFetchProvider.fetch === 'function',
        'timeout Firecrawl fetch must be registered',
      );
      const timeoutFetch = timeoutFetchProvider.fetch.bind(timeoutFetchProvider);
      const timeoutRun = await withRecordingFetch(() => captureError(() => timeoutFetch({ url: TARGET })), {
        responder: abortingResponder(),
      });
      assert.equal(timeoutRun.calls.length, 1, 'Firecrawl timeout sends one request');
      assert.equal(timeoutRun.calls[0]?.redirect, 'error', 'Firecrawl timeout keeps redirect error mode');
      assert.equal(errorCodeOf(timeoutRun.value), 'WEB_FETCH_TIMEOUT', 'Firecrawl fetch timeout keeps timeout code');
      assert.equal(failureStatus(timeoutRun.value), undefined, 'Firecrawl timeout keeps no HTTP status');
      assert.equal(timeoutRun.value.message.includes('timed out'), true, 'Firecrawl timeout keeps timeout advice');
      assert.equal(chainHasName(timeoutRun.value, 'TimeoutError'), true, 'Firecrawl timeout keeps timeout marker');
      assertSafeError(timeoutRun.value, 'Firecrawl fetch timeout');
      assertNoTransportLeak(timeoutRun.value, 'Firecrawl fetch timeout', ['api.firecrawl.dev']);

      const cancelHost = mountFirecrawl().host;
      const cancelProvider = cancelHost.search.get('firecrawl');
      assert.ok(cancelProvider !== undefined && typeof cancelProvider.search === 'function', 'cancel Firecrawl search must be registered');
      const cancelSearch = cancelProvider.search.bind(cancelProvider);
      const controller = new AbortController();
      const cancelPending = withRecordingFetch(() => captureError(() => cancelSearch({ query: QUERY, maxResults: 1 }, controller.signal)), {
        responder: abortingResponder(),
      });
      setTimeout(
        () =>
          controller.abort(
            new DOMException(`caller cancel ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`, 'AbortError'),
          ),
        10,
      );
      const cancelRun = await cancelPending;
      assert.equal(cancelRun.calls.length, 1, 'Firecrawl cancel sends one request');
      assert.equal(errorCodeOf(cancelRun.value), 'WEB_ABORTED', 'Firecrawl cancel keeps aborted code');
      assert.equal(cancelRun.value.message.includes('aborted'), true, 'Firecrawl cancel keeps aborted advice');
      assert.equal(chainHasName(cancelRun.value, 'AbortError'), true, 'Firecrawl cancel keeps abort marker');
      assertSafeError(cancelRun.value, 'Firecrawl search cancel');
      assertNoTransportLeak(cancelRun.value, 'Firecrawl search cancel', ['api.firecrawl.dev']);

      const redirectHost = mountFirecrawl().host;
      const redirectProvider = redirectHost.search.get('firecrawl');
      assert.ok(
        redirectProvider !== undefined && typeof redirectProvider.search === 'function',
        'redirect Firecrawl search must be registered',
      );
      const redirectSearch = redirectProvider.search.bind(redirectProvider);
      const redirectRun = await withRecordingFetch(() => captureError(() => redirectSearch({ query: QUERY, maxResults: 1 })), {
        responder: () => {
          throw redirectTransportError();
        },
      });
      assert.equal(redirectRun.calls.length, 1, 'redirect failure sends one request');
      assert.equal(redirectRun.calls[0]?.redirect, 'error', 'redirect failure keeps error mode');
      assert.equal(errorCodeOf(redirectRun.value), 'WEB_PROVIDER_ERROR', 'redirect failure stays provider error');
      assert.equal(failureStatus(redirectRun.value), undefined, 'redirect text must not invent HTTP status');
      assert.equal(redirectRun.value.message.toLowerCase().includes('302'), false, 'redirect failure hides forged status');
      assert.equal(redirectRun.value.message.toLowerCase().includes('redirect'), false, 'redirect failure hides redirect detail');
      assertSafeError(redirectRun.value, 'Firecrawl redirect transport');
      assertNoTransportLeak(redirectRun.value, 'Firecrawl redirect transport', ['api.firecrawl.dev', 'redirect-target.invalid']);

      const rateHost = mountFirecrawl().host;
      const rateProvider = rateHost.search.get('firecrawl');
      assert.ok(rateProvider !== undefined && typeof rateProvider.search === 'function', 'rate Firecrawl search must be registered');
      const rateSearch = rateProvider.search.bind(rateProvider);
      const rateRun = await withRecordingFetch(() => captureError(() => rateSearch({ query: QUERY, maxResults: 1 })), {
        responder: () =>
          new Response(JSON.stringify({ error: `${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER}` }), {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'retry-after': '1',
              'x-synthetic-header': HEADER_MARKER,
            },
          }),
      });
      assert.equal(rateRun.calls.length, 1, 'keyed 429 sends one request');
      assert.equal(rateRun.calls[0]?.redirect, 'error', 'keyed 429 keeps redirect error mode');
      assert.equal(errorCodeOf(rateRun.value), 'WEB_RATE_LIMITED', 'keyed HTTP 429 keeps rate-limit state');
      assert.equal(failureStatus(rateRun.value), 429, 'keyed HTTP 429 keeps safe HTTP status');
      assert.equal(classifyFailure(rateRun.value), 'quota', 'keyed HTTP 429 keeps quota classification');
      assert.equal(chainRetryAfterMs(rateRun.value), 1_000, 'keyed HTTP 429 keeps retryAfterMs');
      assert.equal(rateRun.value.message.includes('HTTP 429'), true, 'keyed HTTP 429 keeps status advice');
      assert.equal(rateRun.value.message.includes('Try again later'), true, 'keyed HTTP 429 keeps retry advice');
      assertSafeError(rateRun.value, 'Firecrawl HTTP 429');
      assertNoTransportLeak(rateRun.value, 'Firecrawl HTTP 429', ['api.firecrawl.dev']);
      return 'Firecrawl keeps timeout, cancel, redirect rule and HTTP 429 states without leaking details';
    },
  ],
  [
    'dynamic-source-keyed-transport',
    async () => {
      const { host, id, baseURL } = mountDynamicProvider();
      const baseHost = new URL(baseURL).hostname;
      const searchProvider = host.search.get(id);
      assert.ok(searchProvider !== undefined && typeof searchProvider.search === 'function', 'dynamic search must be registered');
      const search = searchProvider.search.bind(searchProvider);
      const searchRun = await withRecordingFetch(() => captureError(() => search({ query: QUERY, maxResults: 1 })), {
        responder: () => {
          throw syntheticNetworkError({ innerCode: 'ECONNRESET' });
        },
      });
      assert.equal(searchRun.calls.length, 1, 'dynamic search sends one request');
      assert.equal(searchRun.calls[0]?.method, 'POST', 'dynamic search keeps POST');
      assert.equal(searchRun.calls[0]?.redirect, 'error', 'dynamic search keeps redirect error mode');
      assert.equal(presentedCredential(searchRun.calls[0]), true, 'dynamic search carries the credential');
      assert.equal(errorCodeOf(searchRun.value), 'WEB_PROVIDER_ERROR', 'dynamic search transport failure keeps provider state');
      assert.equal(searchRun.value.message.includes('Check the service URL and network'), true, 'dynamic search keeps static advice');
      assert.equal(chainHasCode(searchRun.value, 'ECONNRESET'), true, 'dynamic search keeps nested cause connection code');
      assertSafeError(searchRun.value, 'dynamic keyed search transport');
      assertNoTransportLeak(searchRun.value, 'dynamic keyed search transport', [baseURL, baseHost]);

      const fetchProvider = host.fetch.get(id);
      assert.ok(fetchProvider !== undefined && typeof fetchProvider.fetch === 'function', 'dynamic fetch must be registered');
      const fetchPage = fetchProvider.fetch.bind(fetchProvider);
      const fetchRun = await withRecordingFetch(() => captureError(() => fetchPage({ url: TARGET })), {
        responder: () => {
          throw syntheticNetworkError({ status: 503, innerCode: 'ETIMEDOUT' });
        },
      });
      assert.equal(fetchRun.calls.length, 1, 'dynamic fetch sends one request');
      assert.equal(fetchRun.calls[0]?.method, 'POST', 'dynamic fetch keeps POST');
      assert.equal(fetchRun.calls[0]?.redirect, 'error', 'dynamic fetch keeps redirect error mode');
      assert.equal(presentedCredential(fetchRun.calls[0]), true, 'dynamic fetch carries the credential');
      assert.equal(errorCodeOf(fetchRun.value), 'WEB_PROVIDER_ERROR', 'dynamic fetch transport failure keeps provider state');
      assert.equal(failureStatus(fetchRun.value), 503, 'dynamic fetch keeps safe HTTP status');
      assert.equal(classifyFailure(fetchRun.value), 'transient', 'dynamic fetch keeps transient classification');
      assert.equal(fetchRun.value.message.includes('HTTP 503'), true, 'dynamic fetch keeps status advice');
      assert.equal(fetchRun.value.message.includes('Try again later'), true, 'dynamic fetch keeps retry advice');
      assert.equal(chainHasCode(fetchRun.value, 'ETIMEDOUT'), true, 'dynamic fetch keeps nested timeout code');
      assertSafeError(fetchRun.value, 'dynamic keyed fetch transport');
      assertNoTransportLeak(fetchRun.value, 'dynamic keyed fetch transport', [baseURL, baseHost]);
      return 'dynamic search/fetch POST transport errors sanitized with nested cause and safe status states';
    },
  ],
  [
    'anysearch-keyed-cancel-reason',
    async () => {
      const host = mountProvider('anysearch');
      const provider = host.search.get('anysearch');
      assert.ok(provider !== undefined && typeof provider.search === 'function', 'AnySearch search must be registered');
      const search = provider.search.bind(provider);
      const controller = new AbortController();
      const pending = withRecordingFetch(() => captureError(() => search({ query: QUERY, maxResults: 1 }, controller.signal)), {
        responder: abortingResponder(),
      });
      setTimeout(
        () =>
          controller.abort(
            new DOMException(`caller cancel ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`, 'AbortError'),
          ),
        10,
      );
      const cancel = await pending;
      assert.equal(cancel.calls.length, 1, 'keyed AnySearch cancel sends one request');
      assert.equal(presentedCredential(cancel.calls[0]), true, 'keyed AnySearch cancel carries the credential');
      assert.equal(errorCodeOf(cancel.value), 'WEB_ABORTED', 'AnySearch cancel keeps aborted code');
      assert.equal(cancel.value.message.includes('aborted'), true, 'AnySearch cancel keeps aborted advice');
      assert.equal(chainHasName(cancel.value, 'AbortError'), true, 'AnySearch cancel keeps abort marker');
      assertSafeError(cancel.value, 'AnySearch keyed cancel');
      assertNoTransportLeak(cancel.value, 'AnySearch keyed cancel', ['api.anysearch.com']);
      return 'keyed AnySearch cancel drops raw signal reason while keeping WEB_ABORTED';
    },
  ],
  [
    'shared-validation-keyed-dns-cause',
    async () => {
      const dnsFailure = () =>
        Object.assign(new Error(`dns ${KEY} ${MALICIOUS} ${ADDRESS_MARKER} ${BODY_MARKER} ${HEADER_MARKER}`), {
          code: 'ENOTFOUND',
        });
      const direct = await withRecordingFetch(
        () =>
          captureError(() =>
            requestJSON('https://api.firecrawl.dev/v2/search', {
              method: 'POST',
              headers: { authorization: `Bearer ${KEY}`, 'x-synthetic-header': HEADER_MARKER },
              body: { query: QUERY },
              provider: 'Firecrawl',
              operation: 'search',
              networkMode: 'direct',
              lookup: async () => {
                throw dnsFailure();
              },
            }),
          ),
        {},
      );
      assert.equal(direct.calls.length, 0, 'keyed direct DNS validation must not send a request');
      assert.equal(errorCodeOf(direct.value), 'WEB_PRIVATE_URL', 'keyed direct DNS validation keeps private URL state');
      assert.equal(isRecoverable(direct.value), false, 'keyed direct DNS validation stays terminal');
      assert.equal(chainHasCode(direct.value, 'ENOTFOUND'), true, 'keyed direct DNS validation keeps safe DNS code');
      assertSafeError(direct.value, 'keyed direct DNS validation');
      assertNoTransportLeak(direct.value, 'keyed direct DNS validation', ['api.firecrawl.dev']);

      const precheck = await withRecordingFetch(
        () =>
          captureError(() =>
            requestJSON('https://api.firecrawl.dev/v2/search', {
              method: 'POST',
              headers: { authorization: `Bearer ${KEY}`, 'x-synthetic-header': HEADER_MARKER },
              body: { query: QUERY },
              provider: 'Firecrawl',
              operation: 'search',
              assertPublic: true,
              networkMode: 'host',
              lookup: async () => {
                throw dnsFailure();
              },
            }),
          ),
        {},
      );
      assert.equal(precheck.calls.length, 0, 'keyed assertPublic DNS validation must not send a request');
      assert.equal(errorCodeOf(precheck.value), 'WEB_PRIVATE_URL', 'keyed assertPublic DNS validation keeps private URL state');
      assert.equal(isRecoverable(precheck.value), false, 'keyed assertPublic DNS validation stays terminal');
      assert.equal(chainHasCode(precheck.value, 'ENOTFOUND'), true, 'keyed assertPublic DNS validation keeps safe DNS code');
      assertSafeError(precheck.value, 'keyed assertPublic DNS validation');
      assertNoTransportLeak(precheck.value, 'keyed assertPublic DNS validation', ['api.firecrawl.dev']);

      const privateAddress = await withRecordingFetch(
        () =>
          captureError(() =>
            requestJSON('https://api.firecrawl.dev/v2/search', {
              method: 'POST',
              headers: { authorization: `Bearer ${KEY}` },
              provider: 'Firecrawl',
              operation: 'search',
              assertPublic: true,
              networkMode: 'host',
              lookup: async () => [{ address: '127.0.0.1', family: 4 }],
            }),
          ),
        {},
      );
      assert.equal(privateAddress.calls.length, 0, 'keyed assertPublic private address must not send a request');
      assert.equal(errorCodeOf(privateAddress.value), 'WEB_PRIVATE_URL', 'keyed assertPublic private address keeps private URL state');
      assertSafeError(privateAddress.value, 'keyed assertPublic private address');
      assertNoTransportLeak(privateAddress.value, 'keyed assertPublic private address', ['api.firecrawl.dev', '127.0.0.1']);
      return 'keyed direct and assertPublic validation strip DNS cause, host and address while keeping WEB_PRIVATE_URL';
    },
  ],
  [
    'account-guard-keyed-pre-cancel',
    async () => {
      const keyed = mountProvider('anysearch');
      const searchProvider = keyed.search.get('anysearch');
      assert.ok(searchProvider !== undefined && typeof searchProvider.search === 'function', 'AnySearch search must be registered');
      const search = searchProvider.search.bind(searchProvider);
      const searchCancel = await withRecordingFetch(
        () => captureError(() => search({ query: QUERY, maxResults: 1 }, preCancelledSignal('AbortError'))),
        {
          responder: () => {
            throw new Error('pre-cancelled search must not reach fetch');
          },
        },
      );
      assert.equal(searchCancel.calls.length, 0, 'keyed pre-cancel search must send zero requests');
      assertNoTransportLeak(searchCancel.value, 'keyed pre-cancel search', ['api.anysearch.com']);
      assertSafeError(searchCancel.value, 'keyed pre-cancel search');
      assert.equal(errorCodeOf(searchCancel.value), 'WEB_ABORTED', 'keyed pre-cancel search keeps WEB_ABORTED');
      assert.equal(isRecoverable(searchCancel.value), false, 'keyed pre-cancel search stays terminal');
      assert.equal(searchCancel.value.message.toLowerCase().includes('aborted'), true, 'keyed pre-cancel keeps abort advice');
      assert.equal(chainHasName(searchCancel.value, 'AbortError'), true, 'keyed pre-cancel keeps safe abort marker');

      const searchTimeout = await withRecordingFetch(
        () => captureError(() => search({ query: QUERY, maxResults: 1 }, preCancelledSignal('TimeoutError'))),
        {
          responder: () => {
            throw new Error('pre-timed-out search must not reach fetch');
          },
        },
      );
      assert.equal(searchTimeout.calls.length, 0, 'keyed search pre-timeout must send zero requests');
      assertNoTransportLeak(searchTimeout.value, 'keyed search pre-timeout', ['api.anysearch.com']);
      assertSafeError(searchTimeout.value, 'keyed search pre-timeout');
      assert.equal(errorCodeOf(searchTimeout.value), 'WEB_PROVIDER_ERROR', 'keyed search pre-timeout keeps provider state');
      assert.equal(searchTimeout.value.message.toLowerCase().includes('timed out'), true, 'keyed search pre-timeout keeps timeout advice');
      assert.equal(chainHasName(searchTimeout.value, 'TimeoutError'), true, 'keyed search pre-timeout keeps safe timeout marker');

      const fetchProvider = keyed.fetch.get('anysearch');
      assert.ok(fetchProvider !== undefined && typeof fetchProvider.fetch === 'function', 'AnySearch fetch must be registered');
      const fetch = fetchProvider.fetch.bind(fetchProvider);
      const fetchTimeout = await withRecordingFetch(() => captureError(() => fetch({ url: TARGET }, preCancelledSignal('TimeoutError'))), {
        responder: () => {
          throw new Error('pre-timed-out fetch must not reach fetch');
        },
      });
      assert.equal(fetchTimeout.calls.length, 0, 'keyed fetch pre-timeout must send zero requests');
      assertNoTransportLeak(fetchTimeout.value, 'keyed fetch pre-timeout', ['api.anysearch.com']);
      assertSafeError(fetchTimeout.value, 'keyed fetch pre-timeout');
      assert.equal(errorCodeOf(fetchTimeout.value), 'WEB_FETCH_TIMEOUT', 'keyed fetch pre-timeout keeps WEB_FETCH_TIMEOUT');
      assert.equal(classifyFailure(fetchTimeout.value), 'transient', 'keyed fetch pre-timeout keeps transient classification');
      assert.equal(fetchTimeout.value.message.toLowerCase().includes('timed out'), true, 'keyed fetch pre-timeout keeps timeout advice');
      assert.equal(chainHasName(fetchTimeout.value, 'TimeoutError'), true, 'keyed fetch pre-timeout keeps safe timeout marker');

      const anonymous = mountPlugin({
        config: providerConfig('anysearch', `DSH_REACH_CREDENTIAL_ANYSEARCH_${randomUUID().replaceAll('-', '').toUpperCase()}`),
        credentials: { resolve: async () => undefined },
      });
      const anonymousProvider = anonymous.search.get('anysearch');
      assert.ok(
        anonymousProvider !== undefined && typeof anonymousProvider.search === 'function',
        'anonymous AnySearch search must be registered',
      );
      const anonymousSearch = anonymousProvider.search.bind(anonymousProvider);
      const anonymousCancel = await withRecordingFetch(
        () => captureError(() => anonymousSearch({ query: QUERY, maxResults: 1 }, preCancelledSignal('AbortError'))),
        {
          responder: () => {
            throw new Error('anonymous pre-cancelled search must not reach fetch');
          },
        },
      );
      assert.equal(anonymousCancel.calls.length, 0, 'anonymous pre-cancel must send zero requests');
      assert.equal(errorCodeOf(anonymousCancel.value), 'WEB_ABORTED', 'anonymous pre-cancel keeps WEB_ABORTED');
      assert.equal(chainHasName(anonymousCancel.value, 'AbortError'), true, 'anonymous pre-cancel keeps abort marker');
      assert.equal(containsDeepFold(anonymousCancel.value, [MALICIOUS]), true, 'anonymous pre-cancel keeps raw diagnostics');
      return 'keyed pre-cancel sanitizes reason while preserving abort/timeout states and anonymous behavior';
    },
  ],
];

await runChecks(checks, { failure: 'full' });
