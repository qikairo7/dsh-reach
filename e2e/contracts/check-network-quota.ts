#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { IncomingHttpHeaders, RequestOptions as NodeRequestOptions } from 'node:http';
import { Readable } from 'node:stream';

import { PROVIDER_IDS, settingsKeyForProvider } from '../../src/catalog.ts';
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
import { SETTINGS_SPEC } from '../../src/settings.ts';
import type { RouteRequest, RouteResponse } from '../../src/trust.ts';
import { createInvariantRegistry, runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { CheckEntry } from '../../scripts/gates-lib.ts';
import { managementRoutes } from './fetch-safety/harness.ts';
import { mountPlugin } from './helpers/apply-host.ts';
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

const { invariant, asEntries } = createInvariantRegistry();

invariant('C625', async () => {
  await import('../lib/offline-guard.ts');

  const token = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const responseJson = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const postRoute = async (host: ReturnType<typeof mountPlugin>, path: string, payload: unknown) => {
    const route = host.routes.get(path);
    assert.ok(route !== undefined, `${path} route must be registered`);
    let status = 0;
    let raw = '';
    const request: RouteRequest = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]), {
      method: 'POST',
      headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
    });
    const response: RouteResponse = {
      writeHead(code) {
        status = code;
      },
      end(body) {
        raw = String(body ?? '');
      },
    };
    await route.handler(request, response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    return { status, raw, parsed };
  };
  const expectedCode = (status: number) => (status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR');
  const assertAdvice = (message: string, status: number, label: string) => {
    const lower = message.toLowerCase();
    if (status === 401 || status === 403) {
      assert.equal(message.includes('Check the API key and permissions'), true, `${label}: auth advice`);
    } else if (status === 429) {
      assert.equal(lower.includes('try again later'), true, `${label}: rate limit advice`);
    } else {
      assert.equal(lower.includes('temporarily unavailable'), true, `${label}: server advice`);
      assert.equal(lower.includes('try again later'), true, `${label}: retry advice`);
    }
  };

  const statuses = [401, 403, 429, 500, 503] as const;
  const quotaProviders = ['zhihu', 'zhihu-site', 'tinyfish', 'tavily', 'firecrawl', 'keenable'] as const;
  for (const providerId of quotaProviders) {
    for (const status of statuses) {
      const secret = token('TASK40_KEY');
      const bodyMarker = token('TASK40_BODY');
      const urlMarker = `https://${token('task40url').toLowerCase()}.invalid/${token('path').toLowerCase()}`;
      const reference = token('DSH_REACH_40_QUOTA_REF').toUpperCase();
      const settingsKey = providerId === 'zhihu-site' ? 'zhihu' : providerId;
      const configuredBaseURL =
        providerId === 'keenable' ? 'https://api.keenable.ai' : `https://${token('task40host').toLowerCase()}.invalid`;
      const marker = `${bodyMarker} ${secret} ${urlMarker}`;
      const config: Record<string, unknown> = {
        requestTimeoutMs: 2_000,
        [`${settingsKey}Enabled`]: true,
        [`${settingsKey}ApiKeyEnv`]: reference,
        [`${settingsKey}BaseURL`]: configuredBaseURL,
      };
      if (providerId === 'tinyfish') config.tinyfishFetchBaseURL = configuredBaseURL;
      const host = mountPlugin({
        config,
        credentials: { resolve: async (name) => (name === reference ? { value: secret } : undefined) },
      });
      const payload = providerId === 'keenable' ? { providerIds: [providerId], slot: 1 } : { providerIds: [providerId] };
      const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/quotas', payload), {
        responder: () => responseJson({ error: `upstream reflected ${marker}`, message: marker, detail: marker }, status),
      });
      const label = `${providerId} HTTP ${status} quota`;
      assert.equal(run.calls.length, 1, `${label}: one upstream request`);
      const sentCredential = run.calls.some((call) => {
        const headers = new Headers(call.headers);
        return headers.get('authorization') === `Bearer ${secret}` || headers.get('x-api-key') === secret;
      });
      assert.equal(sentCredential, true, `${label}: configured synthetic credential is sent`);
      assert.equal(run.value.status, 200, `${label}: route HTTP status`);
      assert.ok(isRecord(run.value.parsed), `${label}: response object`);
      assert.equal(run.value.parsed.ok, true, `${label}: envelope ok`);
      assert.ok(isRecord(run.value.parsed.providers), `${label}: providers object`);
      const entry = run.value.parsed.providers[providerId];
      assert.ok(isRecord(entry), `${label}: provider entry`);
      assert.equal(entry.providerId, providerId, `${label}: provider identity`);
      assert.equal(entry.ok, false, `${label}: failed reading`);
      assert.equal(run.value.raw.includes(bodyMarker), false, `${label}: upstream body must not leak`);
      assert.equal(run.value.raw.includes(secret), false, `${label}: synthetic key must not leak`);
      assert.equal(run.value.raw.includes(urlMarker), false, `${label}: upstream URL must not leak`);
      if (providerId === 'keenable') {
        assert.equal(entry.status, 'unavailable', `${label}: existing safe Keenable status`);
        assert.equal(typeof entry.reason, 'string', `${label}: Keenable guidance remains`);
        assert.equal(String(entry.reason).length > 0, true, `${label}: Keenable guidance is non-empty`);
        continue;
      }
      assert.equal(entry.code, expectedCode(status), `${label}: error class`);
      assert.equal(typeof entry.message, 'string', `${label}: message string`);
      const message = typeof entry.message === 'string' ? entry.message : '';
      assert.equal(message.includes(`(HTTP ${status})`), true, `${label}: HTTP status retained`);
      assert.equal(message.toLowerCase().includes(providerId === 'zhihu-site' ? 'zhihu' : providerId), true, `${label}: service retained`);
      assertAdvice(message, status, label);
    }
  }

  {
    const reference = token('DSH_REACH_40_MISSING_REF').toUpperCase();
    const host = mountPlugin({
      config: {
        requestTimeoutMs: 2_000,
        tavilyEnabled: true,
        tavilyApiKeyEnv: reference,
        tavilyBaseURL: 'https://api.tavily.com',
      },
      credentials: { resolve: async () => undefined },
    });
    const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/quotas', { providerIds: ['tavily'] }), {
      responder: () => {
        throw new Error('missing credential must not send an upstream request');
      },
    });
    assert.equal(run.calls.length, 0, 'missing key quota: no upstream request');
    assert.equal(run.value.status, 200, 'missing key quota: route HTTP status');
    assert.ok(isRecord(run.value.parsed), 'missing key quota: response object');
    assert.equal(run.value.parsed.ok, true, 'missing key quota: envelope ok');
    assert.ok(isRecord(run.value.parsed.providers), 'missing key quota: providers object');
    const entry = run.value.parsed.providers.tavily;
    assert.ok(isRecord(entry), 'missing key quota: provider entry');
    assert.equal(entry.ok, false, 'missing key quota: failed reading');
    assert.equal(entry.code, 'WEB_PROVIDER_UNAVAILABLE', 'missing key quota: unavailable code');
    assert.equal(
      typeof entry.message === 'string' && entry.message.includes('Provider API key is not configured'),
      true,
      'missing key quota: safe existing guidance remains',
    );
  }

  for (const status of statuses) {
    const bodyMarker = token('TASK40_HEALTH_BODY');
    const secret = token('TASK40_HEALTH_KEY');
    const urlMarker = `https://${token('task40healthurl').toLowerCase()}.invalid/${token('path').toLowerCase()}`;
    const reference = token('DSH_REACH_40_HEALTH_REF').toUpperCase();
    const marker = `${bodyMarker} ${secret} ${urlMarker}`;
    const host = mountPlugin({
      config: {
        requestTimeoutMs: 2_000,
        cloudFetchEnabled: true,
        firecrawlEnabled: true,
        firecrawlApiKeyEnv: reference,
        firecrawlBaseURL: `https://${token('task40healthhost').toLowerCase()}.invalid`,
      },
      credentials: { resolve: async (name) => (name === reference ? { value: secret } : undefined) },
    });
    const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/health', { providerId: 'firecrawl', capability: 'search' }), {
      responder: () =>
        status === 403
          ? responseJson({ success: false, error: `your IP address looks like a VPN or proxy ${marker}` }, status)
          : responseJson({ error: `upstream reflected ${marker}`, message: marker, detail: marker }, status),
    });
    const label = `firecrawl HTTP ${status} health`;
    assert.equal(run.calls.length, 1, `${label}: one upstream request`);
    assert.equal(new Headers(run.calls[0]?.headers).has('authorization'), false, `${label}: anonymous request`);
    assert.equal(run.value.status, 200, `${label}: route HTTP status`);
    assert.ok(isRecord(run.value.parsed), `${label}: response object`);
    assert.equal(run.value.parsed.ok, false, `${label}: failed probe`);
    assert.equal(run.value.parsed.providerId, 'firecrawl', `${label}: provider identity`);
    assert.equal(run.value.parsed.code, expectedCode(status), `${label}: error class`);
    assert.equal(typeof run.value.parsed.message, 'string', `${label}: message string`);
    const message = typeof run.value.parsed.message === 'string' ? run.value.parsed.message : '';
    assert.equal(run.value.raw.includes(bodyMarker), false, `${label}: upstream body must not leak`);
    assert.equal(run.value.raw.includes(secret), false, `${label}: synthetic key must not leak`);
    assert.equal(run.value.raw.includes(urlMarker), false, `${label}: upstream URL must not leak`);
    assert.equal(message.includes(`(HTTP ${status})`), true, `${label}: HTTP status retained`);
    assert.equal(message.toLowerCase().includes('firecrawl'), true, `${label}: service retained`);
    if (status === 403) {
      assert.equal(message.includes('suspected VPN or proxy exit'), true, `${label}: VPN or proxy hint retained`);
    } else {
      assertAdvice(message, status, label);
    }
  }

  for (const status of statuses) {
    const bodyMarker = token('TASK40_HEALTH_BODY');
    const secret = token('TASK40_HEALTH_KEY');
    const urlMarker = `https://${token('task40healthurl').toLowerCase()}.invalid/${token('path').toLowerCase()}`;
    const reference = token('DSH_REACH_40_TINYFISH_REF').toUpperCase();
    const marker = `${bodyMarker} ${secret} ${urlMarker}`;
    const host = mountPlugin({
      config: {
        requestTimeoutMs: 2_000,
        cloudFetchEnabled: true,
        tinyfishEnabled: true,
        tinyfishApiKeyEnv: reference,
        tinyfishBaseURL: 'https://api.search.tinyfish.ai',
        tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
      },
      credentials: { resolve: async (name) => (name === reference ? { value: secret } : undefined) },
    });
    const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/health', { providerId: 'tinyfish', capability: 'search' }), {
      responder: (url) =>
        new URL(url).pathname === '/v1/wallet'
          ? responseJson({ available_balance: 12, currency: 'USD' }, 200)
          : responseJson({ error: `upstream reflected ${marker}`, message: marker, detail: marker }, status),
    });
    const label = `tinyfish HTTP ${status} health`;
    const businessCalls = run.calls.filter((call) => new URL(call.url).pathname !== '/v1/wallet');
    assert.equal(run.calls.length, 2, `${label}: wallet preflight and one business request`);
    assert.equal(businessCalls.length, 1, `${label}: business request count`);
    assert.equal(run.value.status, 200, `${label}: route HTTP status`);
    assert.ok(isRecord(run.value.parsed), `${label}: response object`);
    assert.equal(run.value.parsed.ok, false, `${label}: failed probe`);
    assert.equal(run.value.parsed.providerId, 'tinyfish', `${label}: provider identity`);
    assert.equal(run.value.parsed.code, expectedCode(status), `${label}: error class`);
    assert.equal(typeof run.value.parsed.message, 'string', `${label}: message string`);
    const message = typeof run.value.parsed.message === 'string' ? run.value.parsed.message : '';
    assert.equal(run.value.raw.includes(bodyMarker), false, `${label}: upstream body must not leak`);
    assert.equal(run.value.raw.includes(secret), false, `${label}: synthetic key must not leak`);
    assert.equal(run.value.raw.includes(urlMarker), false, `${label}: upstream URL must not leak`);
    assert.equal(message.includes(`(HTTP ${status})`), true, `${label}: HTTP status retained`);
    assert.equal(message.toLowerCase().includes('tinyfish'), true, `${label}: service retained`);
    assertAdvice(message, status, label);
  }
});

invariant('C629', async () => {
  await import('../lib/offline-guard.ts');

  const token = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const responseJson = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const settingKeyByPath = new Map(SETTINGS_SPEC.map((spec): [string, string] => [spec.path, spec.key]));
  const disabledConfig = (): Record<string, unknown> => {
    const config: Record<string, unknown> = {};
    for (const id of PROVIDER_IDS) {
      const key = settingKeyByPath.get(`${settingsKeyForProvider(id)}.enabled`);
      if (key !== undefined) config[key] = false;
    }
    return config;
  };
  const firecrawlConfig = (requestTimeoutMs = 2_000): Record<string, unknown> => ({
    ...disabledConfig(),
    requestTimeoutMs,
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    enrichEnabled: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    cloudFetchEnabled: true,
    httpEnabled: false,
    fastPrimaryProvider: 'firecrawl',
    fastMaxFallbacks: 0,
    defaultSearchOrder: ['firecrawl'],
    chineseSearchOrder: ['firecrawl'],
    fetchOrder: ['firecrawl'],
    cleanFetchOrder: ['firecrawl'],
    cleanExtractProviders: ['firecrawl'],
    firecrawlEnabled: true,
    firecrawlSearchEnabled: true,
    firecrawlFetchEnabled: true,
    firecrawlBaseURL: 'https://api.firecrawl.dev',
    searchCacheTtlMs: 0,
    fetchCacheTtlMs: 0,
  });
  const postRoute = async (host: ReturnType<typeof mountPlugin>, path: string, payload: unknown) => {
    const route = host.routes.get(path);
    assert.ok(route !== undefined, `${path} route must be registered`);
    let status = 0;
    let raw = '';
    const request: RouteRequest = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]), {
      method: 'POST',
      headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
    });
    const response: RouteResponse = {
      writeHead(code) {
        status = code;
      },
      end(body) {
        raw = String(body ?? '');
      },
    };
    await route.handler(request, response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    return { status, raw, parsed };
  };
  const capture = async (run: () => Promise<unknown>): Promise<unknown> => {
    try {
      await run();
    } catch (error) {
      return error;
    }
    return undefined;
  };
  const errorTexts = (error: unknown, seen = new WeakSet<object>()): string[] => {
    if (typeof error === 'string') return [error];
    if (error === null || typeof error !== 'object' || seen.has(error)) return [];
    seen.add(error);
    const texts: string[] = [];
    if ('message' in error && typeof error.message === 'string') texts.push(error.message);
    if ('responseBody' in error && typeof error.responseBody === 'string') texts.push(error.responseBody);
    if ('cause' in error) texts.push(...errorTexts(error.cause, seen));
    return texts;
  };
  const containsAny = (texts: readonly string[], needles: readonly string[]) =>
    needles.some((needle) => texts.some((text) => text.includes(needle)));
  const autoSearch = (host: ReturnType<typeof mountPlugin>) => {
    const auto = host.search.get('auto');
    const search = auto?.search?.bind(auto);
    assert.ok(search !== undefined, 'C629 auto search must be registered');
    return search({ query: 'task 46 firecrawl search', maxResults: 1 });
  };
  const autoFetch = (host: ReturnType<typeof mountPlugin>) => {
    const auto = host.fetch.get('auto');
    const fetch = auto?.fetch?.bind(auto);
    assert.ok(fetch !== undefined, 'C629 auto fetch must be registered');
    return fetch({ url: 'https://example.com/task46' });
  };

  const runC629 = async () => {
    for (const capability of ['search', 'fetch'] as const) {
      const marker = token('TASK46_BUSINESS');
      const body = { success: false, error: `forged HTTP 401 expired key ${marker}` };
      const healthHost = mountPlugin({ config: firecrawlConfig(), credentials: { resolve: async () => undefined } });
      const healthRun = await withRecordingFetch(
        () => postRoute(healthHost, '/dsh-reach/health', { providerId: 'firecrawl', capability }),
        { responder: () => responseJson(body) },
      );
      assert.equal(healthRun.calls.length, 1, `firecrawl ${capability} health failure: one request`);
      const healthCall = healthRun.calls[0];
      assert.ok(healthCall !== undefined);
      assert.equal(new Headers(healthCall.headers).has('authorization'), false, `firecrawl ${capability} health: anonymous`);
      assert.equal(healthRun.value.status, 200, `firecrawl ${capability} health: route status`);
      assert.ok(isRecord(healthRun.value.parsed), `firecrawl ${capability} health: JSON object`);
      assert.equal(healthRun.value.parsed.ok, false, `firecrawl ${capability} health: failed probe`);
      assert.equal(healthRun.value.parsed.providerId, 'firecrawl', `firecrawl ${capability} health: provider`);
      assert.equal(healthRun.value.parsed.code, 'WEB_PROVIDER_ERROR', `firecrawl ${capability} health: error code`);
      const healthMessage = typeof healthRun.value.parsed.message === 'string' ? healthRun.value.parsed.message : '';
      assert.equal(healthMessage.toLowerCase().includes('firecrawl'), true, `firecrawl ${capability} health: service name`);
      assert.equal(containsAny([healthRun.value.raw, healthMessage], [marker]), false, `firecrawl ${capability} health: no marker`);
      assert.equal(
        containsAny([healthRun.value.raw, healthMessage], ['HTTP 401', 'expired key', 'HTTP 200']),
        false,
        `firecrawl ${capability} health: no forged or guessed status`,
      );

      const publicHost = mountPlugin({ config: firecrawlConfig(), credentials: { resolve: async () => undefined } });
      const publicRun = await withRecordingFetch(
        async () => capture(() => (capability === 'search' ? autoSearch(publicHost) : autoFetch(publicHost))),
        { responder: () => responseJson(body) },
      );
      assert.equal(publicRun.calls.length, 1, `firecrawl ${capability} public failure: one request`);
      const publicCall = publicRun.calls[0];
      assert.ok(publicCall !== undefined);
      assert.equal(new Headers(publicCall.headers).has('authorization'), false, `firecrawl ${capability} public: anonymous`);
      assert.ok(publicRun.value instanceof Error, `firecrawl ${capability} public: rejected`);
      const publicCode = 'code' in publicRun.value && typeof publicRun.value.code === 'string' ? publicRun.value.code : undefined;
      assert.equal(publicCode, 'WEB_PROVIDER_ERROR', `firecrawl ${capability} public: error code`);
      assert.equal(publicRun.value.message.toLowerCase().includes('firecrawl'), true, `firecrawl ${capability} public: service name`);
      assert.equal(
        containsAny(errorTexts(publicRun.value), [marker, 'HTTP 401', 'expired key', 'HTTP 200']),
        false,
        `firecrawl ${capability} public: no marker or forged status`,
      );
    }

    {
      const marker = token('TASK46_SEARCH_OK');
      const host = mountPlugin({ config: firecrawlConfig(), credentials: { resolve: async () => undefined } });
      const run = await withRecordingFetch(() => autoSearch(host), {
        responder: () =>
          responseJson({
            success: true,
            data: {
              web: [
                {
                  title: 'Task 46 normal result',
                  url: `https://example.com/${marker}`,
                  description: 'normal Firecrawl search',
                },
              ],
            },
          }),
      });
      assert.equal(run.calls.length, 1, 'firecrawl normal search: one request');
      const call = run.calls[0];
      assert.ok(call !== undefined);
      assert.equal(new Headers(call.headers).has('authorization'), false, 'firecrawl normal search: anonymous');
      assert.equal(run.value.sources.length, 1, 'firecrawl normal search: one source');
      assert.equal(run.value.sources[0]?.title, 'Task 46 normal result', 'firecrawl normal search: title');
      assert.equal(run.value.sources[0]?.url, `https://example.com/${marker}`, 'firecrawl normal search: URL');
    }

    {
      const host = mountPlugin({ config: firecrawlConfig(), credentials: { resolve: async () => undefined } });
      const run = await withRecordingFetch(() => autoFetch(host), {
        responder: () =>
          responseJson({
            success: true,
            data: {
              markdown: `# Task 46 normal fetch\n\n${'Synthetic normal markdown. '.repeat(20)}`,
              metadata: { statusCode: 200, url: 'https://example.com/task46' },
            },
          }),
      });
      assert.equal(run.calls.length, 1, 'firecrawl normal fetch: one request');
      const call = run.calls[0];
      assert.ok(call !== undefined);
      assert.equal(new Headers(call.headers).has('authorization'), false, 'firecrawl normal fetch: anonymous');
      assert.equal(run.value.statusCode, 200, 'firecrawl normal fetch: status');
      assert.equal(run.value.body.kind, 'text', 'firecrawl normal fetch: text body');
      if (run.value.body.kind === 'text') {
        assert.equal(run.value.body.content.includes('Task 46 normal fetch'), true, 'firecrawl normal fetch: content');
      }
    }

    for (const capability of ['search', 'fetch'] as const) {
      for (const failureCase of [
        {
          status: 403,
          expectedCode: 'WEB_PROVIDER_ERROR',
          hint: 'suspected VPN or proxy exit',
          body: (marker: string) => ({ success: false, error: `your IP address looks like a VPN or proxy ${marker}` }),
        },
        {
          status: 429,
          expectedCode: 'WEB_RATE_LIMITED',
          hint: 'Try again later',
          body: (marker: string) => ({ success: false, error: `rate limited ${marker}` }),
        },
      ]) {
        const marker = token('TASK46_HTTP');
        const host = mountPlugin({ config: firecrawlConfig(), credentials: { resolve: async () => undefined } });
        const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/health', { providerId: 'firecrawl', capability }), {
          responder: () => responseJson(failureCase.body(marker), failureCase.status),
        });
        assert.equal(run.calls.length, 1, `firecrawl ${capability} HTTP ${failureCase.status}: one request`);
        const call = run.calls[0];
        assert.ok(call !== undefined);
        assert.equal(
          new Headers(call.headers).has('authorization'),
          false,
          `firecrawl ${capability} HTTP ${failureCase.status}: anonymous`,
        );
        assert.ok(isRecord(run.value.parsed), `firecrawl ${capability} HTTP ${failureCase.status}: response object`);
        assert.equal(run.value.parsed.ok, false, `firecrawl ${capability} HTTP ${failureCase.status}: failed probe`);
        assert.equal(run.value.parsed.code, failureCase.expectedCode, `firecrawl ${capability} HTTP ${failureCase.status}: code`);
        const message = typeof run.value.parsed.message === 'string' ? run.value.parsed.message : '';
        assert.equal(
          message.includes(`HTTP ${failureCase.status}`),
          true,
          `firecrawl ${capability} HTTP ${failureCase.status}: status retained`,
        );
        assert.equal(message.includes(failureCase.hint), true, `firecrawl ${capability} HTTP ${failureCase.status}: safe hint retained`);
        assert.equal(
          containsAny([run.value.raw, message], [marker]),
          false,
          `firecrawl ${capability} HTTP ${failureCase.status}: no marker`,
        );
      }
    }

    {
      const marker = token('TASK46_NETWORK');
      const host = mountPlugin({ config: firecrawlConfig(), credentials: { resolve: async () => undefined } });
      const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/health', { providerId: 'firecrawl', capability: 'fetch' }), {
        responder: () => {
          throw new Error(`forged HTTP 401 ${marker}`);
        },
      });
      assert.equal(run.calls.length, 1, 'firecrawl network health: one attempt');
      assert.ok(isRecord(run.value.parsed), 'firecrawl network health: response object');
      assert.equal(run.value.parsed.code, 'WEB_PROVIDER_ERROR', 'firecrawl network health: code');
      const message = typeof run.value.parsed.message === 'string' ? run.value.parsed.message : '';
      assert.equal(message.toLowerCase().includes('network'), true, 'firecrawl network health: network hint retained');
      assert.equal(
        containsAny([run.value.raw, message], [marker, 'HTTP 401']),
        false,
        'firecrawl network health: no marker or forged status',
      );
    }

    for (const capability of ['search', 'fetch'] as const) {
      const host = mountPlugin({ config: firecrawlConfig(100), credentials: { resolve: async () => undefined } });
      const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/health', { providerId: 'firecrawl', capability }), {
        responder: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal === null || signal === undefined) {
              reject(new Error('missing abort signal'));
              return;
            }
            if (signal.aborted) {
              reject(signal.reason);
              return;
            }
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      });
      assert.equal(run.calls.length, 1, `firecrawl ${capability} timeout health: one attempt`);
      assert.ok(isRecord(run.value.parsed), `firecrawl ${capability} timeout health: response object`);
      assert.equal(
        run.value.parsed.code,
        capability === 'fetch' ? 'WEB_FETCH_TIMEOUT' : 'WEB_PROVIDER_ERROR',
        `firecrawl ${capability} timeout health: code`,
      );
      const message = typeof run.value.parsed.message === 'string' ? run.value.parsed.message : '';
      assert.equal(message.toLowerCase().includes('timed out'), true, `firecrawl ${capability} timeout health: timeout retained`);
    }

    {
      const reference = `DSH_REACH_46_TINYFISH_${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const host = mountPlugin({
        config: {
          ...disabledConfig(),
          requestTimeoutMs: 1_000,
          tinyfishEnabled: true,
          tinyfishApiKeyEnv: reference,
          tinyfishBaseURL: 'https://api.search.tinyfish.ai',
          tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
        },
        credentials: { resolve: async () => undefined },
      });
      const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/health', { providerId: 'tinyfish', capability: 'search' }), {
        responder: () => {
          throw new Error('missing key must not send a request');
        },
      });
      assert.equal(run.calls.length, 0, 'missing key health: no request');
      assert.ok(isRecord(run.value.parsed), 'missing key health: response object');
      assert.equal(run.value.parsed.code, 'WEB_PROVIDER_UNAVAILABLE', 'missing key health: unavailable code');
      const message = typeof run.value.parsed.message === 'string' ? run.value.parsed.message : '';
      assert.equal(message.includes('credential is not configured'), true, 'missing key health: safe guidance retained');
    }

    {
      const marker = token('TASK46_KEENABLE');
      const reference = `DSH_REACH_46_KEENABLE_${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const config = {
        ...disabledConfig(),
        requestTimeoutMs: 2_000,
        cloudFetchEnabled: true,
        keenableEnabled: true,
        keenableApiKeyEnv: reference,
        keenableBaseURL: 'https://api.keenable.ai',
      };
      const failedHost = mountPlugin({ config, credentials: { resolve: async () => undefined } });
      const failed = await withRecordingFetch(
        () => postRoute(failedHost, '/dsh-reach/health', { providerId: 'keenable', capability: 'fetch' }),
        {
          responder: () =>
            responseJson({
              results: [{ error: { message: `forged HTTP 401 expired key ${marker}` } }],
            }),
        },
      );
      assert.equal(failed.calls.length, 1, 'keenable business failure: one request');
      const failedCall = failed.calls[0];
      assert.ok(failedCall !== undefined);
      const failedHeaders = new Headers(failedCall.headers);
      assert.equal(failedHeaders.has('authorization') || failedHeaders.has('x-api-key'), false, 'keenable business failure: anonymous');
      assert.equal(new URL(failedCall.url).pathname, '/v1/fetch/public', 'keenable business failure: public endpoint');
      assert.ok(isRecord(failed.value.parsed), 'keenable business failure: response object');
      assert.equal(failed.value.parsed.ok, false, 'keenable business failure: failed probe');
      assert.equal(failed.value.parsed.code, 'WEB_PROVIDER_ERROR', 'keenable business failure: code');
      const failedMessage = typeof failed.value.parsed.message === 'string' ? failed.value.parsed.message : '';
      assert.equal(failedMessage.toLowerCase().includes('keenable'), true, 'keenable business failure: service name');
      assert.equal(
        containsAny([failed.value.raw, failedMessage], [marker, 'HTTP 401', 'expired key', 'HTTP 200']),
        false,
        'keenable business failure: no marker or forged status',
      );

      const normalHost = mountPlugin({ config, credentials: { resolve: async () => undefined } });
      const normal = await withRecordingFetch(
        () => postRoute(normalHost, '/dsh-reach/health', { providerId: 'keenable', capability: 'fetch' }),
        {
          responder: () =>
            responseJson({
              results: [
                {
                  url: 'https://example.com/task46',
                  title: 'Keenable normal',
                  content: `# Keenable normal\n\n${'Synthetic normal page. '.repeat(20)}`,
                },
              ],
            }),
        },
      );
      assert.equal(normal.calls.length, 1, 'keenable normal fetch: one request');
      assert.ok(isRecord(normal.value.parsed), 'keenable normal fetch: response object');
      assert.equal(normal.value.parsed.ok, true, 'keenable normal fetch: success');
      assert.equal(normal.value.parsed.statusCode, 200, 'keenable normal fetch: status');
    }

    {
      const reference = `DSH_REACH_46_FIRECRAWL_QUOTA_${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const quotaKey = token('TASK46_FIRECRAWL_QUOTA_KEY');
      const host = mountPlugin({
        config: {
          ...firecrawlConfig(),
          firecrawlApiKeyEnv: reference,
        },
        credentials: { resolve: async (name) => (name === reference ? { value: quotaKey } : undefined) },
      });
      const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/quotas', { providerIds: ['firecrawl'] }), {
        responder: () => responseJson({ data: { remainingCredits: 80, planCredits: 100 } }),
      });
      assert.equal(run.calls.length, 1, 'firecrawl quota boundary: one request');
      assert.ok(isRecord(run.value.parsed), 'firecrawl quota boundary: response object');
      assert.equal(run.value.parsed.ok, true, 'firecrawl quota boundary: envelope');
      assert.ok(isRecord(run.value.parsed.providers), 'firecrawl quota boundary: providers');
      const entry = run.value.parsed.providers.firecrawl;
      assert.ok(isRecord(entry), 'firecrawl quota boundary: provider entry');
      assert.equal(entry.ok, true, 'firecrawl quota boundary: reading ok');
      assert.equal(entry.remaining, 80, 'firecrawl quota boundary: remaining credits');
    }
  };

  const dnsLookups: string[] = [];
  const restoreDns = installDnsGuard(dnsLookups);
  try {
    await runC629();
    assert.deepEqual(new Set(dnsLookups), new Set(['example.com']), 'C629 cloud health safety lookup uses the offline DNS replay guard');
  } finally {
    restoreDns();
  }
});

invariant('C630', async () => {
  await import('../lib/offline-guard.ts');

  const token = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const responseJson = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const postRoute = async (host: ReturnType<typeof mountPlugin>, path: string, payload: unknown) => {
    const route = host.routes.get(path);
    assert.ok(route !== undefined, `${path} route must be registered`);
    let status = 0;
    let raw = '';
    const request: RouteRequest = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]), {
      method: 'POST',
      headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
    });
    const response: RouteResponse = {
      writeHead(code) {
        status = code;
      },
      end(body) {
        raw = String(body ?? '');
      },
    };
    await route.handler(request, response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    return { status, raw, parsed };
  };
  const entryOf = (result: Awaited<ReturnType<typeof postRoute>>, label: string) => {
    assert.equal(result.status, 200, `${label}: route HTTP status`);
    assert.ok(isRecord(result.parsed), `${label}: response object`);
    assert.equal(result.parsed.ok, true, `${label}: envelope ok`);
    assert.ok(isRecord(result.parsed.providers), `${label}: providers object`);
    const entry = result.parsed.providers.keenable;
    assert.ok(isRecord(entry), `${label}: Keenable entry`);
    return entry;
  };
  const assertNoLeak = (text: string, needles: readonly string[], label: string) => {
    for (const needle of needles) {
      assert.equal(text.includes(needle), false, `${label}: must not reflect upstream content`);
    }
  };
  const assertActionable = (text: string, status: number, label: string) => {
    assert.equal(new RegExp(`\\b${status}\\b`, 'u').test(text), true, `${label}: HTTP status retained`);
    if (status === 401 || status === 403) {
      assert.equal(/permission|access|api key|credential|authorization|权限|访问|密钥|凭据/iu.test(text), true, `${label}: auth advice`);
      assert.equal(/expired|过期/iu.test(text), false, `${label}: auth status must not claim expiry`);
    } else if (status === 429) {
      assert.equal(
        /rate|limit|many requests|too frequent|try again|retry|later|限流|频繁|稍后|重试/iu.test(text),
        true,
        `${label}: rate advice`,
      );
    } else {
      assert.equal(
        /temporar|unavailable|server|try again|retry|later|暂时|不可用|服务端|稍后|重试/iu.test(text),
        true,
        `${label}: server advice`,
      );
    }
  };
  const createHost = (reference: string, resolve: () => string | undefined) =>
    mountPlugin({
      config: {
        requestTimeoutMs: 2_000,
        keenableEnabled: true,
        keenableApiKeyEnv: reference,
        keenableBaseURL: 'https://api.keenable.ai',
        keenableNetworkMode: 'auto',
      },
      credentials: {
        resolve: async (name) => {
          if (name !== reference) return undefined;
          const value = resolve();
          return value === undefined ? undefined : { value };
        },
      },
    });
  const assertBillingCall = (
    calls: readonly { url: string; method: string; headers: RequestInit['headers'] }[],
    secret: string,
    label: string,
  ) => {
    assert.equal(calls.length, 1, `${label}: one upstream request`);
    const call = calls[0];
    assert.ok(call !== undefined, `${label}: recorded upstream request`);
    assert.equal(call.url, 'https://api.keenable.ai/v1/billing', `${label}: official billing endpoint`);
    assert.equal(call.method, 'GET', `${label}: billing method`);
    const headers = new Headers(call.headers);
    assert.equal(headers.get('x-api-key'), secret, `${label}: configured slot credential is sent`);
    assert.equal(headers.has('authorization'), false, `${label}: Keenable uses its billing header`);
  };

  const statuses = [401, 403, 429, 503] as const;
  for (const status of statuses) {
    const secret = token('TASK56_QUOTA_KEY');
    const bodyMarker = token('TASK56_UPSTREAM_BODY');
    const urlMarker = `https://${token('task56url').toLowerCase()}.invalid/${token('path').toLowerCase()}`;
    const reference = token('DSH_REACH_56_QUOTA_REF').toUpperCase();
    const host = createHost(reference, () => secret);
    const label = `Keenable HTTP ${status} independent quota state`;
    const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'], slot: 1 }), {
      responder: () =>
        responseJson(
          {
            error: `forged HTTP 200 expired key ${bodyMarker}`,
            message: bodyMarker,
            detail: `${secret} ${urlMarker}`,
          },
          status,
        ),
    });
    assertBillingCall(run.calls, secret, label);
    const entry = entryOf(run.value, label);
    assert.equal(entry.ok, false, `${label}: failed reading`);
    assert.equal(entry.providerId, 'keenable', `${label}: provider identity`);
    assert.equal(entry.slot, 1, `${label}: slot identity`);
    assert.equal(entry.scope, 'organization', `${label}: organization scope`);
    assert.equal(entry.status, 'unavailable', `${label}: unavailable status`);
    assert.equal(entry.freeEligible, false, `${label}: Keenable account balance is not free`);
    assert.equal(typeof entry.reason, 'string', `${label}: reason string`);
    const reason = typeof entry.reason === 'string' ? entry.reason : '';
    assert.equal(reason.length > 0, true, `${label}: reason is non-empty`);
    assertNoLeak(run.value.raw, [bodyMarker, secret, urlMarker, 'forged HTTP 200'], label);
    assertNoLeak(reason, [bodyMarker, secret, urlMarker, 'forged HTTP 200'], label);
    assertActionable(reason, status, label);
  }

  {
    const secret = token('TASK56_CACHE_KEY');
    const reference = token('DSH_REACH_56_CACHE_REF').toUpperCase();
    const firstMarker = token('TASK56_CACHE_FIRST');
    const expiryMarker = token('TASK56_CACHE_EXPIRY');
    const otherMarker = token('TASK56_CACHE_OTHER_KEY');
    let currentSecret = secret;
    let fakeNow = 1_800_000_000_000;
    const realDateNow = Date.now;
    let host: ReturnType<typeof mountPlugin>;
    try {
      Date.now = () => fakeNow;
      host = createHost(reference, () => currentSecret);
    } finally {
      Date.now = realDateNow;
    }
    const run = await withRecordingFetch(
      async () => {
        fakeNow = 1_800_000_000_000;
        const first = await postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'], slot: 1 });
        fakeNow = 1_800_000_002_999;
        const cached = await postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'], slot: 1 });
        fakeNow = 1_800_000_003_000;
        const expired = await postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'], slot: 1 });
        fakeNow = 1_800_000_003_100;
        currentSecret = token('TASK56_CACHE_KEY_OTHER');
        const otherCredential = await postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'], slot: 1 });
        return { first, cached, expired, otherCredential };
      },
      {
        responder: (_url, init, index) => {
          const key = new Headers(init?.headers).get('x-api-key');
          if (key === secret) {
            return index === 0 ? responseJson({ message: firstMarker }, 401) : responseJson({ message: expiryMarker }, 503);
          }
          return responseJson({ message: otherMarker }, 429);
        },
      },
    );
    assert.equal(run.calls.length, 3, 'same-root cache and expiry: upstream call count');
    const firstEntry = entryOf(run.value.first, 'same-root first failure');
    const cachedEntry = entryOf(run.value.cached, 'same-root cached failure');
    const expiredEntry = entryOf(run.value.expired, 'same-root expired failure');
    const otherEntry = entryOf(run.value.otherCredential, 'same-root other credential failure');
    assert.equal(run.value.cached.raw, run.value.first.raw, '3-second cache hit must return the same feedback');
    assert.deepEqual(cachedEntry, firstEntry, '3-second cache hit must preserve the public reading');
    assert.equal(firstEntry.status, 'unavailable', 'first failure status');
    assert.equal(cachedEntry.status, 'unavailable', 'cached failure status');
    assert.equal(expiredEntry.status, 'unavailable', 'expired cache failure status');
    assert.equal(otherEntry.status, 'unavailable', 'other credential failure status');
    const firstReason = typeof firstEntry.reason === 'string' ? firstEntry.reason : '';
    const cachedReason = typeof cachedEntry.reason === 'string' ? cachedEntry.reason : '';
    const expiredReason = typeof expiredEntry.reason === 'string' ? expiredEntry.reason : '';
    const otherReason = typeof otherEntry.reason === 'string' ? otherEntry.reason : '';
    assert.equal(cachedReason, firstReason, '3-second cache hit must show the same actionable feedback');
    assertActionable(firstReason, 401, 'same-root first failure');
    assertActionable(cachedReason, 401, 'same-root cached failure');
    assertActionable(expiredReason, 503, 'same-root expired failure');
    assertActionable(otherReason, 429, 'same-root other credential failure');
    assert.equal(expiredReason === firstReason, false, 'cache expiry must use the new upstream response');
    assert.equal(otherReason === firstReason, false, 'a changed credential must not reuse another credential cache');
    for (const [index, raw] of [
      run.value.first.raw,
      run.value.cached.raw,
      run.value.expired.raw,
      run.value.otherCredential.raw,
    ].entries()) {
      assertNoLeak(raw, [firstMarker, expiryMarker, otherMarker, secret], `same-root response ${index}`);
    }
    assert.equal(new Headers(run.calls[0]?.headers).get('x-api-key'), secret, 'cache miss uses the first credential');
    assert.equal(new Headers(run.calls[1]?.headers).get('x-api-key'), secret, 'cache expiry refreshes the same credential');
    assert.notEqual(new Headers(run.calls[2]?.headers).get('x-api-key'), secret, 'changed credential uses a separate cache scope');
  }

  {
    const secret = token('TASK56_SUCCESS_KEY');
    const reference = token('DSH_REACH_56_SUCCESS_REF').toUpperCase();
    const host = createHost(reference, () => secret);
    const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'], slot: 1 }), {
      responder: () =>
        responseJson(
          {
            object: 'billing',
            account: { balance: { available: { amount: 12.34, amount_decimal: '12.34', currency: 'usd' } } },
          },
          200,
        ),
    });
    assertBillingCall(run.calls, secret, 'Keenable slot success');
    const entry = entryOf(run.value, 'Keenable slot success');
    assert.equal(entry.ok, true, 'Keenable slot success: ok');
    assert.equal(entry.remaining, 12.34, 'Keenable slot success: remaining balance');
    assert.equal(entry.currency, 'usd', 'Keenable slot success: currency');
    assert.equal(entry.unit, 'usd', 'Keenable slot success: unit');
    assert.equal(entry.freeEligible, false, 'Keenable slot success: account balance stays non-free');
  }

  {
    clearProviderUsage('keenable');
    try {
      const secret = token('TASK56_KEYLESS_KEY');
      const reference = token('DSH_REACH_56_KEYLESS_REF').toUpperCase();
      const host = createHost(reference, () => secret);
      const run = await withRecordingFetch(() => postRoute(host, '/dsh-reach/quotas', { providerIds: ['keenable'] }), {
        responder: () => {
          throw new Error('Keenable keyless quota must not send an upstream request');
        },
      });
      assert.equal(run.calls.length, 0, 'Keenable keyless quota: no upstream request');
      const entry = entryOf(run.value, 'Keenable keyless quota');
      assert.equal(entry.ok, true, 'Keenable keyless quota: ok');
      assert.equal(entry.access, 'keyless', 'Keenable keyless quota: keyless access');
      assert.equal(entry.freeEligible, true, 'Keenable keyless quota: free eligible');
      assert.equal(entry.freePath, 'keyless', 'Keenable keyless quota: keyless path');
    } finally {
      clearProviderUsage('keenable');
    }
  }
});

await runChecks([...CHECKS, ...asEntries()]);
