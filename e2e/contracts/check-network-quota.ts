#!/usr/bin/env node

import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { IncomingHttpHeaders, RequestOptions as NodeRequestOptions } from 'node:http';
import { Readable } from 'node:stream';

import { ProviderRequestError } from '../../src/http.ts';
import {
  createKeenableKeyPreflight,
  createPrepaidKeyPreflight,
  createTavilyKeyPreflight,
  createZhihuKeyPreflight,
} from '../../src/freeBudget.ts';
import type { PrepaidReading } from '../../src/freeBudget.ts';
import { fetchKeenableBilling, fetchKeenableMonthlyUsage, keenableUtcMonthWindow } from '../../src/keenableFree.ts';
import { fetchProviderQuota, quotaSlotRef } from '../../src/quota.ts';
import {
  beijingDayKey,
  clearProviderUsage,
  commitQuotaReservation,
  nextUsageObservation,
  readQuotaBucket,
  recordQuotaObservation,
  reserveQuota,
} from '../../src/quotaStore.ts';
import { quotaIdentityFor } from '../../src/quotaIdentity.ts';
import { mintTavilyConfirmationToken, tavilyConfirmationRef } from '../../src/tavilyConfirmation.ts';
import { runChecks } from '../../scripts/gates-lib.ts';
import type { CheckEntry } from '../../scripts/gates-lib.ts';
import { managementRoutes } from './fetch-safety/harness.ts';
import { installDnsGuard } from '../lib/network-guard.ts';

interface HostCall {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
}

interface PinnedCall {
  scheme: 'http' | 'https';
  options: NodeRequestOptions;
  body: string | undefined;
}

type StubMessage = Readable & {
  statusCode: number;
  headers: IncomingHttpHeaders;
};

interface StubHandle {
  on(event: string, handler: (error: Error) => void): StubHandle;
  end(body?: string): void;
  destroy(reason?: unknown): void;
}

interface TransportHarness {
  hostCalls: HostCall[];
  pinnedCalls: PinnedCall[];
  dnsLookups: string[];
}

interface QuotaCase {
  providerId: string;
  settingsKey: string;
  baseURL: string;
  scheme: 'http' | 'https';
  path: string;
  authHeader: string;
  authValue: string;
  slot?: number;
}

interface ModeProviderSettings {
  enabled: boolean;
  apiKeyEnv: string;
  baseURL: string;
  networkMode: string;
  fetchBaseURL?: string;
}

interface ModeSettings {
  requestTimeoutMs: number;
  keenable: ModeProviderSettings;
  zhihu: ModeProviderSettings;
  tavily: ModeProviderSettings;
  tinyfish: ModeProviderSettings;
}

const FIXED_NOW = Date.UTC(2026, 11, 18, 2, 0, 0);
const KEY = 'synthetic-network-quota-key';
const HOST_MODES: readonly string[] = ['host', 'auto'];

const resolveKey = Object.assign(async (_reference: string | undefined): Promise<string | undefined> => KEY, {
  all: async (_reference: string | undefined): Promise<string[]> => [KEY],
});

const TAVILY_PAYLOAD = {
  key: { usage: 7, limit: 100 },
  account: {
    current_plan: 'free',
    plan_usage: 7,
    plan_limit: 100,
    paygo_enabled: false,
    paygo_limit: 0,
    paygo_usage: 0,
  },
};

const FIRECRAWL_PAYLOAD = {
  data: { remainingCredits: 80, planCredits: 100 },
};

const TINYFISH_PAYLOAD = {
  available_balance: 12.5,
  currency: 'USD',
};

const ZHIHU_PAYLOAD = {
  Data: [
    { APIID: 'global_search', RemainingQuota: 12, TotalQuota: 20, TotalUsed: 8 },
    { APIID: 'zhihu_search', RemainingQuota: 9, TotalQuota: 20, TotalUsed: 11 },
  ],
};

const KEENABLE_WINDOW = keenableUtcMonthWindow(FIXED_NOW);

const KEENABLE_USAGE_PAYLOAD = {
  from: KEENABLE_WINDOW.from,
  to: KEENABLE_WINDOW.to,
  days: KEENABLE_WINDOW.days,
  keys: [
    {
      credits_total: 10,
      total: 10,
      daily: [
        {
          date: KEENABLE_WINDOW.from,
          credits: { search: 10, fetch: 0, select: 0, extract: 0 },
        },
      ],
    },
  ],
};

const STANDARD_PRICE = { amount_decimal: '0.004', currency: 'usd' };
const ZERO_PRICE = { amount_decimal: '0', currency: 'usd' };

const KEENABLE_BILLING_PAYLOAD = {
  object: 'billing',
  account: {
    balance: {
      available: { amount_decimal: '10.00', currency: 'usd' },
    },
  },
  prices: [
    { sku: 'search.pro', source: 'list', unit_price: STANDARD_PRICE, list_unit_price: STANDARD_PRICE },
    { sku: 'search.realtime', source: 'list', unit_price: STANDARD_PRICE, list_unit_price: STANDARD_PRICE },
    { sku: 'search.extra_result', source: 'list', unit_price: ZERO_PRICE, list_unit_price: ZERO_PRICE },
    { sku: 'fetch.live', source: 'list', unit_price: STANDARD_PRICE, list_unit_price: STANDARD_PRICE },
  ],
};

const DIRECT_TAVILY_PAYLOAD = {
  key: { usage: 19, limit: 100 },
  account: {
    current_plan: 'free',
    plan_usage: 19,
    plan_limit: 100,
    paygo_enabled: false,
    paygo_limit: 0,
    paygo_usage: 0,
  },
};

const OUTBOUND_QUOTA_CASES: readonly QuotaCase[] = [
  {
    providerId: 'tavily',
    settingsKey: 'tavily',
    baseURL: 'http://93.184.216.34',
    scheme: 'http',
    path: '/usage',
    authHeader: 'authorization',
    authValue: `Bearer ${KEY}`,
  },
  {
    providerId: 'firecrawl',
    settingsKey: 'firecrawl',
    baseURL: 'http://93.184.216.34',
    scheme: 'http',
    path: '/v2/team/credit-usage',
    authHeader: 'authorization',
    authValue: `Bearer ${KEY}`,
  },
  {
    providerId: 'zhihu',
    settingsKey: 'zhihu',
    baseURL: 'http://93.184.216.34',
    scheme: 'http',
    path: '/api/v1/quota?APIIDs=global_search%2Czhihu_search',
    authHeader: 'authorization',
    authValue: `Bearer ${KEY}`,
  },
  {
    providerId: 'zhihu-site',
    settingsKey: 'zhihu',
    baseURL: 'http://93.184.216.34',
    scheme: 'http',
    path: '/api/v1/quota?APIIDs=global_search%2Czhihu_search',
    authHeader: 'authorization',
    authValue: `Bearer ${KEY}`,
  },
  {
    providerId: 'tinyfish',
    settingsKey: 'tinyfish',
    baseURL: 'https://api.search.tinyfish.ai',
    scheme: 'https',
    path: '/v1/wallet',
    authHeader: 'x-api-key',
    authValue: KEY,
  },
  {
    providerId: 'keenable',
    settingsKey: 'keenable',
    baseURL: 'https://api.keenable.ai',
    scheme: 'https',
    path: '/v1/billing',
    authHeader: 'x-api-key',
    authValue: KEY,
    slot: 1,
  },
];

function inputURL(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function incoming(statusCode: number, body: string, headers: IncomingHttpHeaders = {}): StubMessage {
  return Object.assign(Readable.from(body.length === 0 ? [] : [Buffer.from(body)]), { statusCode, headers });
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
}

function payloadForPath(path: string): unknown {
  if (path === '/usage') return TAVILY_PAYLOAD;
  if (path === '/v2/team/credit-usage') return FIRECRAWL_PAYLOAD;
  if (path.startsWith('/api/v1/quota')) return ZHIHU_PAYLOAD;
  if (path === '/v1/wallet') return TINYFISH_PAYLOAD;
  if (path === '/v1/billing') return KEENABLE_BILLING_PAYLOAD;
  if (path.startsWith('/v1/usage')) return KEENABLE_USAGE_PAYLOAD;
  throw new Error(`unexpected synthetic request path ${path}`);
}

function pinnedJson(call: PinnedCall): StubMessage {
  const path = String(call.options.path ?? '/');
  return incoming(200, JSON.stringify(payloadForPath(path)), { 'content-type': 'application/json' });
}

function hostJson(call: HostCall): Response {
  const parsed = new URL(call.url);
  return jsonResponse(payloadForPath(`${parsed.pathname}${parsed.search}`));
}

function installPinnedStub(scheme: 'http' | 'https', calls: PinnedCall[], responder: (call: PinnedCall) => StubMessage): () => void {
  const target = scheme === 'https' ? https : http;
  const original = target.request;
  const installed = Reflect.set(target, 'request', (options: NodeRequestOptions, callback: (message: StubMessage) => void): StubHandle => {
    const call: PinnedCall = { scheme, options, body: undefined };
    calls.push(call);
    let onError: ((error: Error) => void) | undefined;
    const handle: StubHandle = {
      on(event, handler) {
        if (event === 'error') onError = handler;
        return handle;
      },
      end(body) {
        call.body = body;
        try {
          const message = responder(call);
          setImmediate(() => callback(message));
        } catch (error) {
          onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      },
      destroy(reason) {
        onError?.(reason instanceof Error ? reason : new Error(String(reason)));
      },
    };
    return handle;
  });
  if (!installed) throw new Error(`failed to install ${scheme} request stub`);
  return () => {
    if (!Reflect.set(target, 'request', original)) throw new Error(`failed to restore ${scheme} request`);
  };
}

async function withTransport(
  hostResponder: (call: HostCall) => Response | Promise<Response>,
  pinnedResponder: (call: PinnedCall) => StubMessage,
  run: (harness: TransportHarness) => Promise<void>,
): Promise<void> {
  const hostCalls: HostCall[] = [];
  const pinnedCalls: PinnedCall[] = [];
  const dnsLookups: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const call: HostCall = {
      url: inputURL(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    hostCalls.push(call);
    return hostResponder(call);
  };
  const restoreDns = installDnsGuard(dnsLookups);
  const restoreHttp = installPinnedStub('http', pinnedCalls, pinnedResponder);
  let restoreHttps: (() => void) | undefined;
  try {
    restoreHttps = installPinnedStub('https', pinnedCalls, pinnedResponder);
    await run({ hostCalls, pinnedCalls, dnsLookups });
  } finally {
    restoreHttps?.();
    restoreHttp();
    restoreDns();
    globalThis.fetch = originalFetch;
  }
}

function headerValue(headers: NodeRequestOptions['headers'], name: string): string | undefined {
  if (headers === undefined || Array.isArray(headers)) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name.toLowerCase()) continue;
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.join(', ');
  }
  return undefined;
}

function quotaSettings(settingsKey: string, baseURL: string, networkMode?: string) {
  const provider: Record<string, unknown> = {
    enabled: true,
    apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
    baseURL,
  };
  if (networkMode !== undefined) provider.networkMode = networkMode;
  return { requestTimeoutMs: 5_000, [settingsKey]: provider };
}

function quotaDeps(item: QuotaCase, networkMode?: string) {
  return {
    settings: () => quotaSettings(item.settingsKey, item.baseURL, networkMode),
    resolveKey,
    providers: undefined,
    cacheTtlMs: 0,
    ...(item.slot === undefined ? {} : { slot: item.slot }),
  };
}

function isOkReading(value: unknown): boolean {
  return value !== null && typeof value === 'object' && 'ok' in value && value.ok === true;
}

function remainingOf(value: unknown): number | undefined {
  return value !== null && typeof value === 'object' && 'remaining' in value && typeof value.remaining === 'number'
    ? value.remaining
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function providerReadingOf(value: unknown, providerId: string): unknown {
  if (!isRecord(value) || !isRecord(value.providers)) return undefined;
  return value.providers[providerId];
}

function connectionFailure(): never {
  throw new Error('connect ECONNREFUSED 127.0.0.1:9');
}

function tavilyPayload(usage: number): unknown {
  return {
    key: { usage, limit: 100 },
    account: {
      current_plan: 'free',
      plan_usage: usage,
      plan_limit: 100,
      paygo_enabled: false,
      paygo_limit: 0,
      paygo_usage: 0,
    },
  };
}

function modeSettings(mode: string): ModeSettings {
  return {
    requestTimeoutMs: 5_000,
    keenable: {
      enabled: true,
      apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
      baseURL: 'https://api.keenable.ai',
      networkMode: mode,
    },
    zhihu: {
      enabled: true,
      apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
      baseURL: 'https://developer.zhihu.com',
      networkMode: mode,
    },
    tavily: {
      enabled: true,
      apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
      baseURL: 'https://api.tavily.com',
      networkMode: mode,
    },
    tinyfish: {
      enabled: true,
      apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
      baseURL: 'https://api.search.tinyfish.ai',
      fetchBaseURL: 'https://api.fetch.tinyfish.ai',
      networkMode: mode,
    },
  };
}

async function readTinyfishBalance(key: string, signal: AbortSignal, settings: () => ModeSettings): Promise<PrepaidReading> {
  const value = await fetchProviderQuota('tinyfish', {
    settings,
    resolveKey: Object.assign(async () => key, { all: async () => [key] }),
    providers: undefined,
    signal,
    cacheTtlMs: 0,
  });
  if (value === null || typeof value !== 'object') return { reason: 'unavailable' };
  const remaining = 'remaining' in value && typeof value.remaining === 'number' ? value.remaining : undefined;
  const reason = 'reason' in value && typeof value.reason === 'string' ? value.reason : 'unavailable';
  return { ...(remaining === undefined ? {} : { remaining }), reason };
}

type QuotaRoute = ReturnType<typeof managementRoutes>['routes'][number];

async function postQuotaRoute(route: QuotaRoute, providerId: string, slot?: number): Promise<unknown> {
  let status = 0;
  let body = '';
  const payload = slot === undefined ? { providerIds: [providerId] } : { providerIds: [providerId], slot };
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(payload));
    },
  };
  const res = {
    writeHead(code: number) {
      status = code;
    },
    end(text?: unknown) {
      body = String(text ?? '');
    },
  };
  await route.handler(req, res);
  assert.equal(status, 200, 'quota route must return HTTP 200');
  return JSON.parse(body);
}

function directHostResponder(): never {
  throw new Error('direct quota request unexpectedly called host fetch');
}

function directPinnedResponder(call: PinnedCall): StubMessage {
  return pinnedJson(call);
}

async function runDirectQuotaCases(harness: TransportHarness, networkMode: string): Promise<void> {
  for (const item of OUTBOUND_QUOTA_CASES) {
    const hostBefore = harness.hostCalls.length;
    const pinnedBefore = harness.pinnedCalls.length;
    const dnsBefore = harness.dnsLookups.length;
    const reading = await fetchProviderQuota(item.providerId, quotaDeps(item, networkMode));
    assert.equal(isOkReading(reading), true, `${item.providerId} quota must remain a successful reading`);
    assert.equal(harness.hostCalls.length, hostBefore, `${item.providerId} ${networkMode} quota must not call host fetch`);
    assert.equal(
      harness.pinnedCalls.length,
      pinnedBefore + 1,
      `${item.providerId} ${networkMode} quota must send exactly one pinned request`,
    );
    const call = harness.pinnedCalls[pinnedBefore];
    assert.ok(call !== undefined);
    assert.equal(call.scheme, item.scheme, `${item.providerId} quota must keep its scheme`);
    assert.equal(String(call.options.path ?? ''), item.path, `${item.providerId} quota must keep its endpoint`);
    assert.equal(headerValue(call.options.headers, item.authHeader), item.authValue, `${item.providerId} quota must keep credentials`);
    assert.equal(typeof call.options.lookup, 'function', `${item.providerId} direct quota must pin the validated address`);
    if (item.providerId === 'tinyfish' || item.providerId === 'keenable') {
      assert.equal(harness.dnsLookups.length, dnsBefore + 1, `${item.providerId} direct quota must resolve the target once`);
    }
  }
}

const CHECKS: CheckEntry[] = [
  [
    'NQ1: direct quota requests use pinned transport for every outbound provider',
    async () => {
      await withTransport(directHostResponder, directPinnedResponder, async (harness) => {
        await runDirectQuotaCases(harness, 'direct');
      });
    },
  ],
  [
    'NQ2: host, auto and default quota requests keep host fetch',
    async () => {
      await withTransport(
        hostJson,
        () => {
          throw new Error('host quota request unexpectedly entered pinned transport');
        },
        async (harness) => {
          for (const networkMode of HOST_MODES) {
            for (const item of OUTBOUND_QUOTA_CASES) {
              const hostBefore = harness.hostCalls.length;
              const pinnedBefore = harness.pinnedCalls.length;
              const reading = await fetchProviderQuota(item.providerId, quotaDeps(item, networkMode));
              assert.equal(isOkReading(reading), true, `${item.providerId} ${networkMode} quota must remain readable`);
              assert.equal(harness.hostCalls.length, hostBefore + 1, `${item.providerId} ${networkMode} quota must call host fetch once`);
              assert.equal(
                harness.pinnedCalls.length,
                pinnedBefore,
                `${item.providerId} ${networkMode} quota must not call pinned transport`,
              );
            }
          }
          const item = OUTBOUND_QUOTA_CASES[0];
          assert.ok(item !== undefined);
          const hostBefore = harness.hostCalls.length;
          const pinnedBefore = harness.pinnedCalls.length;
          const reading = await fetchProviderQuota(item.providerId, quotaDeps(item));
          assert.equal(isOkReading(reading), true, 'default quota mode must remain readable');
          assert.equal(harness.hostCalls.length, hostBefore + 1, 'default quota mode must keep host fetch');
          assert.equal(harness.pinnedCalls.length, pinnedBefore, 'default quota mode must not call pinned transport');
        },
      );
    },
  ],
  [
    'NQ3: Keenable monthly usage and billing forward networkMode without extra requests',
    async () => {
      await withTransport(directHostResponder, directPinnedResponder, async (harness) => {
        const usage = await fetchKeenableMonthlyUsage({ apiKey: KEY, now: FIXED_NOW, networkMode: 'direct' });
        const billing = await fetchKeenableBilling({ apiKey: KEY, networkMode: 'direct' });
        assert.deepEqual(usage, KEENABLE_USAGE_PAYLOAD);
        assert.deepEqual(billing, KEENABLE_BILLING_PAYLOAD);
        assert.equal(harness.hostCalls.length, 0, 'direct Keenable free requests must not call host fetch');
        assert.equal(harness.pinnedCalls.length, 2, 'direct Keenable free requests must send exactly usage and billing');
        const usageCall = harness.pinnedCalls[0];
        const billingCall = harness.pinnedCalls[1];
        assert.ok(usageCall !== undefined && billingCall !== undefined);
        assert.ok(String(usageCall.options.path ?? '').startsWith('/v1/usage?from='), 'usage path must stay unchanged');
        assert.equal(String(billingCall.options.path ?? ''), '/v1/billing', 'billing path must stay unchanged');
        assert.equal(headerValue(usageCall.options.headers, 'x-api-key'), KEY, 'usage must keep its API key header');
        assert.equal(headerValue(billingCall.options.headers, 'x-api-key'), KEY, 'billing must keep its API key header');
      });
      await withTransport(
        hostJson,
        () => {
          throw new Error('host Keenable free request unexpectedly entered pinned transport');
        },
        async (harness) => {
          await fetchKeenableMonthlyUsage({ apiKey: KEY, now: FIXED_NOW, networkMode: 'host' });
          await fetchKeenableBilling({ apiKey: KEY, networkMode: 'host' });
          assert.equal(harness.hostCalls.length, 2, 'host Keenable free requests must use host fetch twice');
          assert.equal(harness.pinnedCalls.length, 0, 'host Keenable free requests must not use pinned transport');
        },
      );
    },
  ],
  [
    'NQ4: Keenable free preflight uses the configured service networkMode',
    async () => {
      await withTransport(directHostResponder, directPinnedResponder, async (harness) => {
        const directSettings = {
          requestTimeoutMs: 5_000,
          keenable: {
            enabled: true,
            apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
            baseURL: 'https://api.keenable.ai',
            networkMode: 'direct',
          },
        };
        const preflight = createKeenableKeyPreflight({ settings: () => directSettings, clock: () => FIXED_NOW });
        const handle = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
        assert.notEqual(handle, null, 'direct Keenable preflight must keep the eligible free handle');
        assert.equal(harness.hostCalls.length, 0, 'direct Keenable preflight must not call host fetch');
        assert.equal(harness.pinnedCalls.length, 2, 'direct Keenable preflight must send exactly usage and billing');
      });
      await withTransport(
        hostJson,
        () => {
          throw new Error('host Keenable preflight unexpectedly entered pinned transport');
        },
        async (harness) => {
          const hostSettings = {
            requestTimeoutMs: 5_000,
            keenable: {
              enabled: true,
              apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
              baseURL: 'https://api.keenable.ai',
              networkMode: 'host',
            },
          };
          const preflight = createKeenableKeyPreflight({ settings: () => hostSettings, clock: () => FIXED_NOW });
          const handle = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
          assert.notEqual(handle, null, 'host Keenable preflight must keep the eligible free handle');
          assert.equal(harness.hostCalls.length, 2, 'host Keenable preflight must use host fetch twice');
          assert.equal(harness.pinnedCalls.length, 0, 'host Keenable preflight must not use pinned transport');
        },
      );
    },
  ],
  [
    'NQ5: invalid quota networkMode is rejected before any transport',
    async () => {
      await withTransport(
        () => {
          throw new Error('invalid networkMode must not reach host fetch');
        },
        () => {
          throw new Error('invalid networkMode must not reach pinned transport');
        },
        async (harness) => {
          const item = OUTBOUND_QUOTA_CASES[0];
          assert.ok(item !== undefined);
          await assert.rejects(
            () => fetchProviderQuota(item.providerId, quotaDeps(item, 'invalid')),
            (error) => error instanceof ProviderRequestError && error.code === 'WEB_PROVIDER_ERROR',
          );
          assert.equal(harness.hostCalls.length, 0, 'invalid networkMode must not call host fetch');
          assert.equal(harness.pinnedCalls.length, 0, 'invalid networkMode must not call pinned transport');
        },
      );
    },
  ],
  [
    'NQ6: local and cached quota paths stay outbound-free under networkMode',
    async () => {
      await withTransport(directHostResponder, directPinnedResponder, async (harness) => {
        const anysearch = await fetchProviderQuota('anysearch', {
          settings: () => quotaSettings('anysearch', 'https://api.anysearch.com', 'direct'),
          resolveKey,
          providers: undefined,
        });
        const httpQuota = await fetchProviderQuota('http', {
          settings: () => quotaSettings('http', 'https://http.invalid', 'direct'),
          resolveKey,
          providers: undefined,
        });
        const keenable = await fetchProviderQuota('keenable', {
          settings: () => quotaSettings('keenable', 'https://api.keenable.ai', 'direct'),
          resolveKey,
          providers: undefined,
        });
        assert.equal(isOkReading(anysearch), true, 'AnySearch local quota must stay readable');
        assert.equal(isOkReading(httpQuota), true, 'HTTP local quota must stay readable');
        assert.equal(isOkReading(keenable), true, 'Keenable keyless cached quota must stay readable');
        assert.equal(harness.hostCalls.length, 0, 'local quota paths must not call host fetch');
        assert.equal(harness.pinnedCalls.length, 0, 'local quota paths must not call pinned transport');
      });
    },
  ],
  [
    'NQ7: quota reading cache is isolated when the same instance switches networkMode',
    async () => {
      await withTransport(
        hostJson,
        (call) => {
          const path = String(call.options.path ?? '/');
          if (path === '/usage') return incoming(200, JSON.stringify(DIRECT_TAVILY_PAYLOAD), { 'content-type': 'application/json' });
          return pinnedJson(call);
        },
        async (harness) => {
          const settings = modeSettings('host');
          const read = () =>
            fetchProviderQuota('tavily', {
              settings: () => settings,
              resolveKey,
              providers: undefined,
              cacheTtlMs: 60_000,
            });
          const first = await read();
          assert.equal(remainingOf(first), 93, 'host-mode quota reading must come from the host transport');
          assert.equal(harness.hostCalls.length, 1, 'host-mode quota reading must call host fetch once');
          assert.equal(harness.pinnedCalls.length, 0, 'host-mode quota reading must not call pinned transport');
          settings.tavily.networkMode = 'direct';
          const second = await read();
          assert.equal(remainingOf(second), 81, 'direct-mode quota reading must not reuse the host-mode cached value');
          assert.equal(harness.hostCalls.length, 1, 'direct-mode quota reading must not add host calls');
          assert.equal(harness.pinnedCalls.length, 1, 'direct-mode quota reading must send one pinned request');
        },
      );
    },
  ],
  [
    'NQ8: POST quota verification does not reuse the previous networkMode short cache',
    async () => {
      await withTransport(
        hostJson,
        (call) => {
          const path = String(call.options.path ?? '/');
          if (path === '/usage') return incoming(200, JSON.stringify(DIRECT_TAVILY_PAYLOAD), { 'content-type': 'application/json' });
          return pinnedJson(call);
        },
        async (harness) => {
          const provider: ModeProviderSettings = {
            enabled: true,
            apiKeyEnv: 'SYNTHETIC_NETWORK_QUOTA_KEY',
            baseURL: 'https://api.tavily.com',
            networkMode: 'host',
          };
          const routeSettings: Record<string, unknown> = { requestTimeoutMs: 5_000, tavily: provider };
          const { routes } = managementRoutes({ settings: routeSettings, resolveKey, now: () => FIXED_NOW });
          const route = routes.find((candidate) => candidate.path === '/dsh-reach/quotas');
          assert.ok(route !== undefined, 'quotas route must be registered');
          const first = await postQuotaRoute(route, 'tavily', 1);
          assert.equal(remainingOf(providerReadingOf(first, 'tavily')), 93, 'host-mode POST verification must return the host reading');
          assert.equal(harness.hostCalls.length, 1, 'host-mode POST verification must call host fetch once');
          provider.networkMode = 'direct';
          const second = await postQuotaRoute(route, 'tavily', 1);
          assert.equal(
            remainingOf(providerReadingOf(second, 'tavily')),
            81,
            'direct-mode POST verification must not reuse the host-mode short cache',
          );
          assert.equal(harness.pinnedCalls.length, 1, 'direct-mode POST verification must send one pinned request');
          const third = await postQuotaRoute(route, 'tavily', 1);
          assert.equal(
            remainingOf(providerReadingOf(third, 'tavily')),
            81,
            'repeated same-mode POST verification must keep the direct reading',
          );
          assert.equal(harness.pinnedCalls.length, 1, 'same-mode POST verification must keep its short cache');
        },
      );
    },
  ],
  [
    'NQ9: a connection failure in one mode must not block a new mode on the same Zhihu preflight instance',
    async () => {
      clearProviderUsage('zhihu');
      try {
        await withTransport(
          hostJson,
          () => connectionFailure(),
          async (harness) => {
            const settings = modeSettings('direct');
            const preflight = createZhihuKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
            const failed = await preflight.beforeKey('zhihu', KEY, 'search', [{ query: 'hello' }]);
            assert.equal(failed, null, 'direct-mode connection failure must skip the key');
            settings.zhihu.networkMode = 'host';
            const recovered = await preflight.beforeKey('zhihu', KEY, 'search', [{ query: 'hello' }]);
            assert.notEqual(recovered, null, 'host mode must be attempted after a direct connection failure');
            assert.equal(harness.hostCalls.length, 1, 'host mode must issue exactly one quota probe');
            assert.equal(harness.pinnedCalls.length, 1, 'only the failed direct attempt must use pinned transport');
          },
        );
      } finally {
        clearProviderUsage('zhihu');
      }
    },
  ],
  [
    'NQ10: a connection failure in one mode must not block a new mode on the same Keenable preflight instance',
    async () => {
      clearProviderUsage('keenable');
      try {
        await withTransport(
          hostJson,
          () => connectionFailure(),
          async (harness) => {
            const settings = modeSettings('direct');
            const preflight = createKeenableKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
            const failed = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.equal(failed, null, 'direct-mode connection failure must skip Keenable free preflight');
            settings.keenable.networkMode = 'host';
            const recovered = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.notEqual(recovered, null, 'host mode must be attempted after a direct connection failure');
            assert.equal(harness.hostCalls.length, 2, 'host mode must issue usage and billing requests once each');
            assert.equal(harness.pinnedCalls.length, 1, 'only the failed direct attempt must use pinned transport');
          },
        );
      } finally {
        clearProviderUsage('keenable');
      }
    },
  ],
  [
    'NQ11: a 429 shared quota cooldown remains active across networkMode switches',
    async () => {
      clearProviderUsage('keenable');
      try {
        await withTransport(
          () => new Response(JSON.stringify({ error: 'rate limited' }), { status: 429, headers: { 'content-type': 'application/json' } }),
          () => {
            throw new Error('direct transport must not run while the shared quota cooldown is active');
          },
          async (harness) => {
            const settings = modeSettings('host');
            const preflight = createKeenableKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
            const limited = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.equal(limited, null, '429 must block Keenable free preflight');
            settings.keenable.networkMode = 'direct';
            const stillBlocked = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.equal(stillBlocked, null, 'switching networkMode must not reset the shared 429 cooldown');
            assert.equal(harness.hostCalls.length, 1, 'only the initial 429 attempt may call host fetch');
            assert.equal(harness.pinnedCalls.length, 0, 'the shared cooldown must prevent a new-mode request');
          },
        );
      } finally {
        clearProviderUsage('keenable');
      }
    },
  ],
  [
    'NQ12: a connection failure in one mode must not block a new mode on the same Tinyfish preflight instance',
    async () => {
      clearProviderUsage('tinyfish');
      try {
        await withTransport(
          hostJson,
          () => connectionFailure(),
          async (harness) => {
            const settings = modeSettings('direct');
            const preflight = createPrepaidKeyPreflight({
              providerId: 'tinyfish',
              settings: () => settings,
              clock: () => FIXED_NOW,
              validateBaseURL: () =>
                settings.tinyfish.baseURL === 'https://api.search.tinyfish.ai' &&
                settings.tinyfish.fetchBaseURL === 'https://api.fetch.tinyfish.ai'
                  ? settings.tinyfish.baseURL
                  : null,
              readBalance: (key, signal) => readTinyfishBalance(key, signal, () => settings),
            });
            const failed = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
            assert.equal(failed, null, 'direct-mode connection failure must skip Tinyfish prepaid preflight');
            settings.tinyfish.networkMode = 'host';
            const recovered = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
            assert.notEqual(recovered, null, 'host mode must be attempted after a direct connection failure');
            assert.equal(harness.hostCalls.length, 1, 'host mode must issue exactly one wallet probe');
            assert.equal(harness.pinnedCalls.length, 1, 'only the failed direct attempt must use pinned transport');
          },
        );
      } finally {
        clearProviderUsage('tinyfish');
      }
    },
  ],
  [
    'NQ13: a connection failure in one mode must not block a new mode on the same Tavily preflight instance',
    async () => {
      clearProviderUsage('tavily');
      try {
        await withTransport(
          hostJson,
          () => connectionFailure(),
          async (harness) => {
            const settings = modeSettings('direct');
            const reference = quotaSlotRef('SYNTHETIC_NETWORK_QUOTA_KEY', 1);
            const token = mintTavilyConfirmationToken(KEY, 1, reference);
            const values = new Map([
              [reference, KEY],
              [tavilyConfirmationRef(1), token],
            ]);
            const resolveDetailed = async (name: string | undefined) => {
              const value = name === undefined ? undefined : values.get(name);
              return value === undefined ? undefined : { value, source: 'file' };
            };
            const preflight = createTavilyKeyPreflight({
              settings: () => settings,
              clock: () => FIXED_NOW,
              resolveDetailed,
            });
            const failed = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
            assert.equal(failed, null, 'direct-mode connection failure must skip Tavily free preflight');
            settings.tavily.networkMode = 'host';
            const recovered = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
            assert.notEqual(recovered, null, 'host mode must be attempted after a direct connection failure');
            assert.equal(harness.hostCalls.length, 1, 'host mode must issue exactly one usage probe');
            assert.equal(harness.pinnedCalls.length, 1, 'only the failed direct attempt must use pinned transport');
          },
        );
      } finally {
        clearProviderUsage('tavily');
      }
    },
  ],
  [
    'NQ14: committing real quota invalidates cached slot readings for every networkMode',
    async () => {
      clearProviderUsage('tavily');
      try {
        let hostUsage = 7;
        let directUsage = 19;
        await withTransport(
          (call) => {
            const parsed = new URL(call.url);
            if (parsed.pathname === '/usage') return jsonResponse(tavilyPayload(hostUsage));
            throw new Error(`unexpected host path ${parsed.pathname}`);
          },
          (call) => {
            const path = String(call.options.path ?? '/');
            if (path === '/usage') {
              return incoming(200, JSON.stringify(tavilyPayload(directUsage)), { 'content-type': 'application/json' });
            }
            return pinnedJson(call);
          },
          async (harness) => {
            const settings = modeSettings('host');
            const readSlot = () =>
              fetchProviderQuota('tavily', {
                settings: () => settings,
                resolveKey,
                providers: undefined,
                now: () => FIXED_NOW + 2_000,
                cacheTtlMs: 60_000,
                slot: 1,
              });
            const hostFirst = await readSlot();
            assert.equal(remainingOf(hostFirst), 93, 'host slot cache must warm with the host reading');
            settings.tavily.networkMode = 'direct';
            const directFirst = await readSlot();
            assert.equal(remainingOf(directFirst), 81, 'direct slot cache must warm with the direct reading');
            assert.equal(harness.hostCalls.length, 1, 'warming two mode caches must call host fetch once');
            assert.equal(harness.pinnedCalls.length, 1, 'warming two mode caches must call pinned transport once');

            const identity = quotaIdentityFor('tavily', 'https://api.tavily.com', KEY);
            const period = beijingDayKey(FIXED_NOW).slice(0, 7);
            recordQuotaObservation({
              providerId: 'tavily',
              identity,
              bucket: 'account',
              period,
              remaining: 100,
              limit: 100,
              used: 0,
              at: FIXED_NOW,
              observed: nextUsageObservation(),
              freeEligible: true,
            });
            const reservation = reserveQuota({
              providerId: 'tavily',
              identity,
              bucket: 'account',
              period,
              amount: 1,
              now: FIXED_NOW + 1_000,
              ttlMs: 120_000,
            });
            assert.ok(reservation !== undefined, 'shared quota reservation must be created');
            commitQuotaReservation(reservation.id, FIXED_NOW + 1_000);
            hostUsage = 30;
            directUsage = 25;

            settings.tavily.networkMode = 'host';
            const hostAfterCommit = await readSlot();
            assert.equal(remainingOf(hostAfterCommit), 70, 'host slot cache must miss after a shared quota commit');
            settings.tavily.networkMode = 'direct';
            const directAfterCommit = await readSlot();
            assert.equal(remainingOf(directAfterCommit), 75, 'direct slot cache must miss after a shared quota commit');
            assert.equal(harness.hostCalls.length, 2, 'post-commit host read must fetch again');
            assert.equal(harness.pinnedCalls.length, 2, 'post-commit direct read must fetch again');
          },
        );
      } finally {
        clearProviderUsage('tavily');
      }
    },
  ],
  [
    'NQ15: switching networkMode during an in-flight probe must not join the old-mode request',
    async () => {
      clearProviderUsage('zhihu');
      try {
        let releaseHost: ((response: Response) => void) | undefined;
        await withTransport(
          () =>
            new Promise<Response>((resolve) => {
              releaseHost = resolve;
            }),
          pinnedJson,
          async (harness) => {
            const settings = modeSettings('host');
            const preflight = createZhihuKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
            const hostCall = preflight.beforeKey('zhihu', KEY, 'search', [{ query: 'hello' }]);
            for (let spin = 0; spin < 100 && harness.hostCalls.length === 0; spin += 1) {
              await new Promise<void>((resolve) => setImmediate(resolve));
            }
            assert.equal(harness.hostCalls.length, 1, 'host probe must start before switching mode');
            settings.zhihu.networkMode = 'direct';
            const directCall = preflight.beforeKey('zhihu', KEY, 'search', [{ query: 'hello' }]);
            for (let spin = 0; spin < 100 && harness.pinnedCalls.length === 0; spin += 1) {
              await new Promise<void>((resolve) => setImmediate(resolve));
            }
            assert.equal(harness.pinnedCalls.length, 1, 'direct mode must start its own probe while host probe is in flight');
            assert.equal(harness.hostCalls.length, 1, 'in-flight host probe must not be duplicated');
            assert.ok(releaseHost !== undefined, 'host probe must be waiting for its response');
            releaseHost(jsonResponse(ZHIHU_PAYLOAD));
            const [hostHandle, directHandle] = await Promise.all([hostCall, directCall]);
            assert.notEqual(hostHandle, null, 'in-flight host probe must still complete');
            assert.notEqual(directHandle, null, 'new direct probe must complete through its own transport');
          },
        );
      } finally {
        clearProviderUsage('zhihu');
      }
    },
  ],
  [
    'NQ16: wrapped timeout, abort and unknown failures keep shared cooldown across networkMode switches',
    async () => {
      const failures = [
        { label: 'TimeoutError', error: new DOMException('synthetic timeout', 'TimeoutError') },
        { label: 'AbortError', error: new DOMException('synthetic abort', 'AbortError') },
        { label: 'unknown error', error: new Error('synthetic non-connection failure') },
      ];
      try {
        for (const failure of failures) {
          await withTransport(
            () => Promise.reject(failure.error),
            directPinnedResponder,
            async (harness) => {
              clearProviderUsage('zhihu');
              {
                const hostBefore = harness.hostCalls.length;
                const pinnedBefore = harness.pinnedCalls.length;
                const settings = modeSettings('host');
                const preflight = createZhihuKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
                const first = await preflight.beforeKey('zhihu', KEY, 'search', [{ query: 'hello' }]);
                assert.equal(first, null, `${failure.label}: host Zhihu probe must fail closed`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Zhihu must probe host once`);
                settings.zhihu.networkMode = 'direct';
                const second = await preflight.beforeKey('zhihu', KEY, 'search', [{ query: 'hello' }]);
                assert.equal(second, null, `${failure.label}: Zhihu must remain blocked after switching mode`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Zhihu must not issue another host probe`);
                assert.equal(
                  harness.pinnedCalls.length,
                  pinnedBefore,
                  `${failure.label}: Zhihu must not issue a direct probe during shared cooldown`,
                );
              }

              clearProviderUsage('keenable');
              {
                const hostBefore = harness.hostCalls.length;
                const pinnedBefore = harness.pinnedCalls.length;
                const settings = modeSettings('host');
                const preflight = createKeenableKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
                const first = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
                assert.equal(first, null, `${failure.label}: host Keenable probe must fail closed`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Keenable must probe host once`);
                settings.keenable.networkMode = 'direct';
                const second = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
                assert.equal(second, null, `${failure.label}: Keenable must remain blocked after switching mode`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Keenable must not issue another host probe`);
                assert.equal(
                  harness.pinnedCalls.length,
                  pinnedBefore,
                  `${failure.label}: Keenable must not issue a direct probe during shared cooldown`,
                );
              }

              clearProviderUsage('tinyfish');
              {
                const hostBefore = harness.hostCalls.length;
                const pinnedBefore = harness.pinnedCalls.length;
                const settings = modeSettings('host');
                const preflight = createPrepaidKeyPreflight({
                  providerId: 'tinyfish',
                  settings: () => settings,
                  clock: () => FIXED_NOW,
                  validateBaseURL: () =>
                    settings.tinyfish.baseURL === 'https://api.search.tinyfish.ai' &&
                    settings.tinyfish.fetchBaseURL === 'https://api.fetch.tinyfish.ai'
                      ? settings.tinyfish.baseURL
                      : null,
                  readBalance: (key, signal) => readTinyfishBalance(key, signal, () => settings),
                });
                const first = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
                assert.equal(first, null, `${failure.label}: host Tinyfish probe must fail closed`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Tinyfish must probe host once`);
                settings.tinyfish.networkMode = 'direct';
                const second = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
                assert.equal(second, null, `${failure.label}: Tinyfish must remain blocked after switching mode`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Tinyfish must not issue another host probe`);
                assert.equal(
                  harness.pinnedCalls.length,
                  pinnedBefore,
                  `${failure.label}: Tinyfish must not issue a direct probe during shared cooldown`,
                );
              }

              clearProviderUsage('tavily');
              {
                const hostBefore = harness.hostCalls.length;
                const pinnedBefore = harness.pinnedCalls.length;
                const settings = modeSettings('host');
                const reference = quotaSlotRef('SYNTHETIC_NETWORK_QUOTA_KEY', 1);
                const token = mintTavilyConfirmationToken(KEY, 1, reference);
                const values = new Map([
                  [reference, KEY],
                  [tavilyConfirmationRef(1), token],
                ]);
                const resolveDetailed = async (name: string | undefined) => {
                  const value = name === undefined ? undefined : values.get(name);
                  return value === undefined ? undefined : { value, source: 'file' };
                };
                const preflight = createTavilyKeyPreflight({
                  settings: () => settings,
                  clock: () => FIXED_NOW,
                  resolveDetailed,
                });
                const first = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
                assert.equal(first, null, `${failure.label}: host Tavily probe must fail closed`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Tavily must probe host once`);
                settings.tavily.networkMode = 'direct';
                const second = await preflight.beforeKey(KEY, 'search', [{ query: 'hello' }]);
                assert.equal(second, null, `${failure.label}: Tavily must remain blocked after switching mode`);
                assert.equal(harness.hostCalls.length, hostBefore + 1, `${failure.label}: Tavily must not issue another host probe`);
                assert.equal(
                  harness.pinnedCalls.length,
                  pinnedBefore,
                  `${failure.label}: Tavily must not issue a direct probe during shared cooldown`,
                );
              }
            },
          );
        }
      } finally {
        clearProviderUsage('zhihu');
        clearProviderUsage('keenable');
        clearProviderUsage('tinyfish');
        clearProviderUsage('tavily');
      }
    },
  ],
  [
    'NQ17: Keenable success preflight is revalidated per networkMode without resetting shared quota',
    async () => {
      clearProviderUsage('keenable');
      try {
        const exhaustedUsage = {
          ...KEENABLE_USAGE_PAYLOAD,
          keys: [
            {
              credits_total: 100_000,
              total: 100_000,
              daily: [
                {
                  date: KEENABLE_WINDOW.from,
                  credits: { search: 100_000, fetch: 0, select: 0, extract: 0 },
                },
              ],
            },
          ],
        };
        await withTransport(
          hostJson,
          (call) => {
            const path = String(call.options.path ?? '/');
            if (path.startsWith('/v1/usage')) {
              return incoming(200, JSON.stringify(exhaustedUsage), { 'content-type': 'application/json' });
            }
            return pinnedJson(call);
          },
          async (harness) => {
            const settings = modeSettings('host');
            const preflight = createKeenableKeyPreflight({ settings: () => settings, clock: () => FIXED_NOW });
            const identity = quotaIdentityFor('keenable', 'https://api.keenable.ai', KEY);
            const first = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.ok(first !== null, 'host-mode valid free usage must authorize preflight');
            assert.equal(harness.hostCalls.length, 2, 'host-mode probe must fetch usage and billing once each');
            assert.equal(harness.pinnedCalls.length, 0, 'host-mode probe must not use pinned transport');
            first.discard?.(first.token);
            const observationAfterHost = readQuotaBucket('keenable', 'monthly', KEENABLE_WINDOW.period, identity);
            assert.equal(observationAfterHost?.remaining, 99_990, 'host-mode success must record the shared Keenable balance');

            const second = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.ok(second !== null, 'same-mode host preflight must reuse the trusted reading');
            assert.equal(harness.hostCalls.length, 2, 'same-mode host preflight must not send extra requests');
            second.discard?.(second.token);

            settings.keenable.networkMode = 'direct';
            const third = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.equal(third, null, 'direct-mode preflight must revalidate and reject exhausted free quota');
            assert.equal(harness.hostCalls.length, 2, 'direct-mode revalidation must not call host fetch');
            assert.equal(harness.pinnedCalls.length, 2, 'direct-mode revalidation must fetch usage and billing once each');
            const observationAfterDirect = readQuotaBucket('keenable', 'monthly', KEENABLE_WINDOW.period, identity);
            assert.equal(
              observationAfterDirect?.remaining,
              99_990,
              'shared Keenable balance must not reset or duplicate after mode switch',
            );

            const fourth = await preflight.beforeKey(KEY, 'search', [{ maxResults: 1 }]);
            assert.equal(fourth, null, 'repeated direct-mode preflight must stay denied');
            assert.equal(harness.pinnedCalls.length, 2, 'repeated direct-mode preflight must reuse the fresh reading');
          },
        );
      } finally {
        clearProviderUsage('keenable');
      }
    },
  ],
];

await runChecks(CHECKS);
