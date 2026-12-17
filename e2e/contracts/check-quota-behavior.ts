#!/usr/bin/env node

import assert from 'node:assert/strict';

import type { CredentialRef } from '@deepseek-ai/dsh-credentials';
import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { ZhihuProvider } from '../../src/providers/zhihu.ts';
import {
  createKeenableKeyPreflight as createKeenableKeyPreflightRaw,
  createTavilyKeyPreflight as createTavilyKeyPreflightRaw,
  createZhihuKeyPreflight as createZhihuKeyPreflightRaw,
} from '../../src/freeBudget.ts';
import { createKeyResolver as createKeyResolverRaw } from '../../src/credentials.ts';
import type { KeyResolver } from '../../src/credentials.ts';
import { createProviders } from '../../src/index.ts';
import { fetchProviderQuota as fetchProviderQuotaRaw, quotaSlotRef } from '../../src/quota.ts';
import {
  availableQuota,
  clearProviderUsage,
  commitQuotaReservation,
  nextUsageObservation,
  quarantineQuotaReservation,
  quotaCooldownUntil,
  readQuotaReading,
  recordProviderUsage,
  recordQuotaReading,
  releaseQuotaReservation,
  beijingDayKey,
  readQuotaBucket,
  readZhihuBucketByIdentity,
  recordQuotaObservation,
  recordZhihuQuotaObservations,
  reserveQuota,
} from '../../src/quotaStore.ts';
import { quotaIdentityFor, TAVILY_OFFICIAL_BASE_URL } from '../../src/quotaIdentity.ts';
import { mintTavilyConfirmationToken, tavilyConfirmationRef } from '../../src/tavilyConfirmation.ts';
import { resolveSettings as resolveSettingsRaw } from '../../src/settings.ts';
import { requireKey } from '../../src/providers/shared.ts';
import type { KeyPreflightHandle } from '../../src/keyring.ts';
import { equal, ok, same, runChecks } from '../../scripts/gates-lib.ts';
import type { CheckBody, CheckDetail, CheckEntry } from '../../scripts/gates-lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import type { RegisteredProvider } from './helpers/apply-host.ts';
import { managementRoutes } from './fetch-safety/harness.ts';

type KeyLookup = (reference: string | undefined) => Promise<string | undefined>;
type ErrorLike = { code?: string; name?: string; message?: string; providerId?: string };
type ProviderOptions = Parameters<typeof createProviders>[0];
type PluginSettings = ReturnType<ProviderOptions['settings']>;
type CredentialProviderLike = { resolve: (reference: CredentialRef) => Promise<unknown> };
type CredentialContextLike = { credentials?: CredentialProviderLike };
type QuotaBucket = { remaining?: number; limit?: number; used?: number };
type QuotaReading = {
  ok?: boolean;
  providerId?: string;
  remaining?: number;
  limit?: number;
  used?: number;
  access?: string;
  freeEligible?: boolean | { global: boolean; site: boolean };
  freePath?: string;
  period?: string;
  timeZone?: string;
  cached?: boolean;
  at?: number;
  sku?: string;
  paid?: boolean;
  status?: string;
  slot?: number;
  scope?: string;
  unit?: string;
  currency?: string;
  unconfirmed?: boolean;
  balanceMixed?: boolean;
  balanceLagging?: boolean;
  reason?: string;
  currentPlan?: string;
  paygoLimit?: number;
  paygoUsage?: number;
  global?: QuotaBucket;
  site?: QuotaBucket;
  [field: string]: unknown;
};
type RawQuotaDeps = Parameters<typeof fetchProviderQuotaRaw>[1];
type QuotaDepsInput = Omit<RawQuotaDeps, 'settings' | 'resolveKey'> & {
  settings: () => object;
  resolveKey: KeyLookup;
};
type ZhihuPreflightInput = Omit<Parameters<typeof createZhihuKeyPreflightRaw>[0], 'settings'> & { settings: () => object };
type KeenablePreflightInput = Omit<Parameters<typeof createKeenableKeyPreflightRaw>[0], 'settings'> & { settings: () => object };
type TavilyPreflightInput = Omit<Parameters<typeof createTavilyKeyPreflightRaw>[0], 'settings'> & { settings: () => object };
type QuotaRequest = { method: string; url: string; headers: Headers };
type QuotaResponder = (url: string, init?: RequestInit) => Response | Promise<Response>;
type QuotaSession = { requests: QuotaRequest[]; responder: QuotaResponder; fetch: typeof fetch };
type QuotaPlan = {
  key: { usage: number | null; limit: number | null };
  account: {
    current_plan?: string;
    plan_usage: number | string;
    plan_limit: number | null;
    paygo_limit?: number | null;
    paygo_usage?: number;
    paygo_enabled?: boolean;
  };
};
type QuotaProbeOptions = {
  baseURL?: string;
  apiKeyEnv?: string;
  resolveKey?: KeyLookup;
  sent?: number;
  authorization?: string;
};
type ReadSlotQuotaOptions = {
  baseURL: string;
  apiKeyEnv?: string;
  resolveKey?: KeyLookup;
  slot: number;
  now?: number;
  [field: string]: unknown;
};
type ProviderOutcome = { sources?: readonly { url?: string }[]; body?: { content?: string } };
type DeferredCall = {
  url: string;
  signal: AbortSignal | undefined;
  aborted: boolean;
  settled: boolean;
  respond: (body: unknown, status?: number) => void;
  fail: (error: unknown) => void;
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
type RaceOutcome<T> = { settled: true; outcome: Outcome<T> } | { settled: false };
type CancelReasons = { leader: string; follower: string; first: string; second: string; failure: string };
type CancelHarnessOptions<Preflight> = {
  usage: string;
  createPreflight: () => Preflight;
  invoke: (preflight: Preflight, signal: AbortSignal) => Promise<KeyPreflightHandle | null>;
  respond: (calls: DeferredCall[], start: number) => boolean | Promise<boolean>;
  reasons: CancelReasons;
};
type QuotaBucketRecord = NonNullable<ReturnType<typeof readQuotaBucket>>;
type PendingQuota = { snapshot: number; resolve: (response: Response) => void };
type KeenableCall = { path: string; keyed: boolean };
type KeenableBusinessCall = { path: string; apiKey: string | null; redirect: RequestInit['redirect'] };
type KeenableLedger = {
  keyed: number;
  probes: number;
  usage: number;
  billing: number;
  searchKeyed: number;
  searchPublic: number;
  fetchKeyed: number;
  fetchPublic: number;
};

const errorLabel = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
};

const createKeyResolver = (ctx: CredentialContextLike = {}): KeyResolver =>
  createKeyResolverRaw(ctx as Parameters<typeof createKeyResolverRaw>[0]);
const asKeyResolver = (resolve: KeyLookup): KeyResolver => resolve as unknown as KeyResolver;
const resolveSettings = (config: Readonly<Record<string, unknown>> = {}): PluginSettings => resolveSettingsRaw(config) as PluginSettings;
const createZhihuKeyPreflight = (options: ZhihuPreflightInput) =>
  createZhihuKeyPreflightRaw(options as Parameters<typeof createZhihuKeyPreflightRaw>[0]);
const createKeenableKeyPreflight = (options: KeenablePreflightInput) =>
  createKeenableKeyPreflightRaw(options as Parameters<typeof createKeenableKeyPreflightRaw>[0]);
const createTavilyKeyPreflight = (options: TavilyPreflightInput) =>
  createTavilyKeyPreflightRaw(options as Parameters<typeof createTavilyKeyPreflightRaw>[0]);
const fetchProviderQuota = (providerId: string, deps: QuotaDepsInput): Promise<QuotaReading> =>
  fetchProviderQuotaRaw(providerId, deps as RawQuotaDeps) as Promise<QuotaReading>;
const requirePreflightHandle = (outcome: Outcome<KeyPreflightHandle | null>, message: string): KeyPreflightHandle => {
  ok(outcome.ok && outcome.value !== null, message);
  if (!outcome.ok || outcome.value === null) throw new Error(message);
  return outcome.value;
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const unexpectedRequest = () => jsonResponse({ error: 'unexpected synthetic request' }, 599);
const createQuotaSession = (): QuotaSession => {
  const requests: QuotaRequest[] = [];
  const session: QuotaSession = { requests, responder: () => jsonResponse({}), fetch: globalThis.fetch };
  session.fetch = async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = String(init?.method ?? 'GET').toUpperCase();
    requests.push({ method, url, headers: new Headers(init?.headers) });
    return session.responder(url, init);
  };
  return session;
};

const CASES: Array<{ id: string; body: CheckBody }> = [];
const invariant = (id: string, run: (session: QuotaSession) => CheckDetail | Promise<CheckDetail>) =>
  CASES.push({
    id,
    body: async (): Promise<CheckDetail> => {
      const session = createQuotaSession();
      const originalFetch = globalThis.fetch;
      globalThis.fetch = session.fetch;
      try {
        return await run(session);
      } finally {
        globalThis.fetch = originalFetch;
      }
    },
  });

const withEnv = async <T>(name: string, value: string | undefined, run: () => T | Promise<T>): Promise<T> => {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
};

const plan = (overrides: Partial<QuotaPlan> = {}): QuotaPlan => ({
  key: { usage: 7, limit: 100 },
  account: { plan_usage: 30, plan_limit: 900 },
  ...overrides,
});
const zhihuQuotaSettings = (): Record<string, unknown> => ({
  zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' },
});

let quotaRow = 0;
const quotaProbe = async (session: QuotaSession, providerId: string, payload: unknown, options: QuotaProbeOptions = {}) => {
  quotaRow += 1;
  const baseURL = options.baseURL ?? `https://offline.invalid/${providerId}/${quotaRow}`;
  const previousResponder = session.responder;
  session.responder = () => jsonResponse(payload);
  try {
    const before = session.requests.length;
    const reading = await fetchProviderQuota(providerId, {
      settings: () => ({ [providerId]: { enabled: true, apiKeyEnv: options.apiKeyEnv ?? 'SYNTHETIC_QUOTA_KEY', baseURL } }),
      resolveKey: options.resolveKey ?? (async () => 'synthetic-quota-key'),
      providers: undefined,
    });
    const sent = session.requests.slice(before);
    equal(sent.length, options.sent ?? 1, 'each quota row must send the expected number of requests');
    if (options.authorization !== undefined) {
      equal(sent[0].headers.get('authorization'), options.authorization, 'the quota request must carry the expected key');
    }
    return { reading, sent };
  } finally {
    session.responder = previousResponder;
  }
};

invariant('C415', async (session) => {
  const rows: Array<[unknown, Partial<QuotaReading>]> = [
    [plan(), { remaining: 870, limit: 900, used: 30 }],
    [plan({ account: { plan_usage: '', plan_limit: 0 } }), { remaining: 93, limit: 100, used: 7 }],
    [plan({ account: { plan_usage: 30, plan_limit: 0 } }), { remaining: 93, limit: 100, used: 7 }],
    [{}, { remaining: undefined, limit: undefined, used: undefined, access: 'keyless', freeEligible: false }],
  ];
  for (const [payload, expected] of rows) {
    const { reading, sent } = await quotaProbe(session, 'tavily', payload, { authorization: 'Bearer synthetic-quota-key' });
    ok(sent[0].url.includes('/usage'), 'the Tavily quota request must target the usage endpoint');
    equal(reading.remaining, expected.remaining, 'the Tavily remaining amount must follow the plan and key budgets');
    equal(reading.limit, expected.limit, 'the Tavily limit must follow the plan and key budgets');
    equal(reading.used, expected.used, 'the Tavily usage must follow the plan and key budgets');
    if (expected.access !== undefined) {
      equal(reading.access, expected.access, 'an unproven Tavily account must stay on keyless access');
      equal(reading.freeEligible, expected.freeEligible, 'an unproven Tavily account must not be marked free');
    }
  }
  const t0 = 1_700_000_000_000;
  let payload: unknown = undefined;
  session.responder = () => jsonResponse(payload);
  const sharedSettings = { tavily: { enabled: true, apiKeyEnv: 'SYNTHETIC_QUOTA_KEY', baseURL: 'https://offline.invalid/tavily/shared' } };
  const shared = (now: number) =>
    fetchProviderQuota('tavily', {
      settings: () => sharedSettings,
      resolveKey: async () => 'synthetic-quota-key',
      providers: undefined,
      now: () => now,
      cacheTtlMs: 1000,
    });
  const beforeShared = session.requests.length;
  const keyOnlyPlan = plan({ account: { plan_usage: '', plan_limit: 0 } });
  const sharedRows: Array<[number, QuotaPlan, number, number, boolean | undefined]> = [
    [0, plan(), 870, 1, undefined],
    [500, keyOnlyPlan, 870, 1, true],
    [1000, keyOnlyPlan, 93, 2, undefined],
  ];
  for (const [offset, rowPayload, remaining, sentCount, cached] of sharedRows) {
    payload = rowPayload;
    const reading = await shared(t0 + offset);
    equal(reading.remaining, remaining, 'the shared reading must follow the TTL and its own response');
    equal(reading.cached, cached, 'the shared reading cache flag must follow the TTL');
    equal(session.requests.length - beforeShared, sentCount, 'the shared reading must send the expected number of requests');
  }
  const isolated = await quotaProbe(session, 'tavily', plan());
  equal(isolated.reading.remaining, 870, 'a different endpoint must keep its own reading');
});

invariant('C416', async (session) => {
  const main = await quotaProbe(
    session,
    'zhihu',
    {
      Data: [
        null,
        { APIID: 'zhihu_search', RemainingQuota: '5000', TotalQuota: 5000, TotalUsed: 0 },
        { APIID: 'global_search', RemainingQuota: 0, TotalQuota: 5000, TotalUsed: 5000 },
      ],
    },
    { authorization: 'Bearer synthetic-quota-key' },
  );
  ok(main.sent[0].url.includes('/api/v1/quota'), 'the Zhihu quota request must target the quota endpoint');
  ok(main.sent[0].url.includes('APIIDs=global_search%2Czhihu_search'), 'the Zhihu quota request must ask for both buckets');
  same(main.reading.global, { remaining: 0, limit: 5000, used: 5000 }, 'global_search must be selected by APIID and keep numeric zero');
  same(main.reading.site, { remaining: 5000, limit: 5000, used: 0 }, 'zhihu_search must be selected by APIID in the reverse row order');
  same(main.reading.freeEligible, { global: false, site: true }, 'each Zhihu entry point must classify free eligibility independently');
  equal(main.reading.remaining, undefined, 'the grouped reading must not expose a top-level aggregate remaining value');
  const empty: QuotaBucket = { remaining: undefined, limit: undefined, used: undefined };
  const rows: Array<[unknown, QuotaBucket, QuotaBucket]> = [
    [
      {
        Data: [
          { APIID: 'global_search', RemainingQuota: 0, TotalQuota: null, TotalUsed: '' },
          { APIID: 'unrelated', RemainingQuota: 9, TotalQuota: 9, TotalUsed: 9 },
        ],
      },
      { remaining: 0, limit: undefined, used: undefined },
      empty,
    ],
    [{ Data: 'nope' }, empty, empty],
  ];
  for (const [payload, expectedGlobal, expectedSite] of rows) {
    const { reading } = await quotaProbe(session, 'zhihu', payload);
    same(reading.global, expectedGlobal, 'each Zhihu bucket must keep only its confirmed numbers');
    same(reading.site, expectedSite, 'each Zhihu bucket must keep only its confirmed numbers');
  }
});

invariant('C417', async (session) => {
  const main = await quotaProbe(
    session,
    'firecrawl',
    { data: { remainingCredits: 480, planCredits: 500 } },
    { authorization: 'Bearer synthetic-quota-key' },
  );
  ok(main.sent[0].url.includes('/v2/team/credit-usage'), 'the Firecrawl quota request must target the credit usage endpoint');
  equal(main.reading.remaining, 480, 'the firecrawl reading must take the remaining credits as they are');
  equal(main.reading.limit, 500, 'the firecrawl reading must take the plan credits as they are');
  for (const payload of [{ data: { remainingCredits: '480' } }, {}]) {
    const { reading } = await quotaProbe(session, 'firecrawl', payload);
    equal(reading.remaining, undefined, 'a missing or non-numeric Firecrawl credit count must stay unknown');
  }
  equal(main.reading.freeEligible, false, 'Firecrawl credits must not be guessed as free');
  ok(
    main.reading.reason !== undefined && /do not identify which credits are free/u.test(main.reading.reason),
    'Firecrawl must explain why automatic free use is unproven',
  );
});

invariant('C418', async (session) => {
  const account = (current_plan: string, plan_usage: number) => ({
    current_plan,
    plan_usage,
    plan_limit: 100,
    paygo_limit: 0,
    paygo_usage: 0,
  });
  const rows: Array<[QuotaPlan, Pick<QuotaReading, 'freeEligible' | 'access' | 'remaining'>]> = [
    [plan({ key: { usage: 0, limit: 100 }, account: account('Free', 10) }), { freeEligible: true, access: 'account-free', remaining: 90 }],
    [plan({ key: { usage: 0, limit: 100 }, account: account('Research', 10) }), { freeEligible: false, access: 'keyless', remaining: 90 }],
    [plan({ key: { usage: 100, limit: 100 }, account: account('Free', 100) }), { freeEligible: false, access: 'keyless', remaining: 0 }],
  ];
  for (const [payload, expected] of rows) {
    const { reading } = await quotaProbe(session, 'tavily', payload);
    equal(reading.freeEligible, expected.freeEligible, 'Tavily free eligibility must follow the plan proof');
    equal(reading.access, expected.access, 'Tavily access must follow the plan proof');
    equal(reading.remaining, expected.remaining, 'Tavily remaining must follow the plan proof');
  }
});

const quotaSettings =
  (overrides: Record<string, unknown> = {}): (() => Record<string, unknown>) =>
  () => ({
    tavily: { enabled: true, apiKeyEnv: 'TAVILY_API_KEY', baseURL: 'https://api.tavily.com' },
    ...overrides,
  });

const reject = async (run: () => unknown, code: string, message?: string): Promise<void> => {
  let error: unknown;
  try {
    await run();
  } catch (caught) {
    error = caught;
  }
  ok(error !== undefined, `expected a rejection with ${code}, but the call succeeded`);
  const failure = error as ErrorLike;
  equal(failure.code, code, `the failure must carry code ${code}`);
  ok(message === undefined || new RegExp(message, 'u').test(String(failure.message ?? error)), `the message must mention: ${message}`);
};

invariant('C558', async (session) => {
  const account = (overrides: Partial<QuotaPlan['account']> = {}): QuotaPlan['account'] => ({
    current_plan: 'Researcher',
    plan_usage: 10,
    plan_limit: 100,
    paygo_limit: 0,
    paygo_usage: 0,
    ...overrides,
  });
  const rows: Array<[QuotaPlan['account'], boolean]> = [
    [account(), true],
    [account({ current_plan: 'Free' }), true],
    [account({ paygo_limit: null }), false],
    [account({ paygo_limit: null, paygo_enabled: false }), true],
    [account({ paygo_usage: 1 }), false],
    [account({ current_plan: 'Research' }), false],
  ];
  for (const [accountOverrides, expected] of rows) {
    const { reading } = await quotaProbe(session, 'tavily', plan({ key: { usage: 10, limit: 100 }, account: accountOverrides }));
    equal(reading.freeEligible, expected, 'Tavily account-free eligibility must require explicit paygo disablement');
    equal(reading.access, expected ? 'account-free' : 'keyless', 'Tavily account access must follow the same proof');
  }
  const keyExhausted = await quotaProbe(session, 'tavily', plan({ key: { usage: 100, limit: 100 }, account: account() }));
  equal(keyExhausted.reading.freeEligible, false, 'an exhausted Tavily key cap must not be free eligible');
  const keyUnknown = await quotaProbe(session, 'tavily', plan({ key: { usage: 10, limit: null }, account: account() }));
  equal(keyUnknown.reading.freeEligible, false, 'an unknown Tavily key cap must not be free eligible');
});

invariant('C419', async () => {
  const rows: Array<[string, () => Record<string, unknown>, string]> = [
    ['not-a-provider', quotaSettings(), 'does not expose a quota endpoint'],
    ['tavily', quotaSettings({ tavily: { enabled: false } }), 'disabled'],
    ['crawl4ai', quotaSettings(), 'does not expose a quota endpoint'],
  ];
  for (const [providerId, settings, message] of rows) {
    await reject(
      () => fetchProviderQuota(providerId, { settings, resolveKey: async () => undefined, providers: undefined }),
      'WEB_PROVIDER_UNAVAILABLE',
      message,
    );
  }
});

invariant('C420', async () => {
  const noReading = { settings: quotaSettings(), resolveKey: async () => 'k', providers: undefined };
  seedKeenable();
  const kept = await fetchProviderQuota('keenable', noReading);
  equal(kept.ok, true, 'Keenable without a stored reading must answer ok');
  equal(kept.providerId, 'keenable', 'Keenable must identify itself');
  equal(kept.cached, true, 'Keenable without a stored reading must return a cached envelope');
  equal(kept.access, 'keyless', 'Keenable automatic calls must stay keyless');
  equal(kept.freeEligible, true, 'Keenable keyless calls must be free eligible');
  equal(kept.balanceMixed, true, 'Keenable balance must remain marked mixed');
  equal(kept.balanceLagging, true, 'Keenable balance must remain marked lagging');
});

invariant('C421', async () => {
  await withEnv('TAVILY_API_KEY', undefined, () =>
    reject(
      () => fetchProviderQuota('tavily', { settings: quotaSettings(), resolveKey: createKeyResolver({}), providers: undefined }),
      'WEB_PROVIDER_UNAVAILABLE',
      'Provider API key is not configured',
    ),
  );
});

const FALLBACK_KEY = ['gate', 'fallback', 'not', 'a', 'key'].join('-');

const withTavilyEnv = <T>(run: () => T | Promise<T>): Promise<T> => withEnv('TAVILY_API_KEY', FALLBACK_KEY, run);

invariant('C422', async (session) => {
  await withTavilyEnv(async () => {
    const seen: string[] = [];
    const resolveKey = createKeyResolver({
      credentials: {
        resolve: async (reference) => {
          seen.push(String(reference));
          throw new Error('credential store is down');
        },
      },
    });
    const storeWins = createKeyResolver({ credentials: { resolve: async () => ({ value: 'from-store\n' }) } });
    const blankStore = createKeyResolver({ credentials: { resolve: async () => ({ value: '  ' }) } });
    const rows: Array<[KeyResolver, string]> = [
      [resolveKey, `Bearer ${FALLBACK_KEY}`],
      [storeWins, 'Bearer from-store'],
      [blankStore, `Bearer ${FALLBACK_KEY}`],
    ];
    for (const [resolver, authorization] of rows) {
      await quotaProbe(session, 'tavily', plan(), { resolveKey: resolver, apiKeyEnv: 'TAVILY_API_KEY', authorization });
    }
    same(seen, ['TAVILY_API_KEY'], 'the resolver must ask the store with the plain variable name first');
  });
});

invariant('C423', async (session) => {
  await withTavilyEnv(async () => {
    for (const credentials of [{ resolve: async () => undefined }, undefined]) {
      const resolver = createKeyResolver(credentials === undefined ? {} : { credentials });
      await quotaProbe(session, 'tavily', plan(), {
        resolveKey: resolver,
        apiKeyEnv: 'TAVILY_API_KEY',
        authorization: `Bearer ${FALLBACK_KEY}`,
      });
    }
  });
});

invariant('C424', async () => {
  await reject(() => requireKey(undefined, 'Tavily API key'), 'WEB_PROVIDER_CREDENTIAL_MISSING', 'Tavily API key is not configured');
  equal(requireKey('present', 'Tavily API key'), 'present', 'a present key must be returned untouched');
});

invariant('C425', async (session) => {
  const resolveKey = async () => undefined;
  const attempts: Array<[() => Promise<unknown>, string]> = [
    [
      () =>
        new ZhihuProvider({
          settings: () => ({
            zhihu: { enabled: true, baseURL: 'https://developer.zhihu.com' },
            requestTimeoutMs: 1000,
            maxSnippetChars: 100,
          }),
          resolveKey,
        }).search({ query: 'test' }),
      'Zhihu Access Secret is not configured',
    ],
    [
      () =>
        new crawl4aiProvider({
          settings: () => ({
            crawl4ai: { enabled: true, apiKeyEnv: 'CRAWL4AI_API_KEY', baseURL: 'https://api.crawl4ai.com' },
            requestTimeoutMs: 1000,
            maxSnippetChars: 100,
            maxFetchChars: 1000,
          }),
          resolveKey,
        }).search({ query: 'test' }),
      'Crawl4AI API key is not configured',
    ],
  ];
  for (const [run, message] of attempts) {
    const before = session.requests.length;
    await reject(run, 'WEB_PROVIDER_CREDENTIAL_MISSING', message);
    equal(session.requests.length - before, 0, 'a search without a key must not send a request');
  }
});

const FAKE_NOW = 1_700_000_000_000;

const seedKeenable = (stored?: Record<string, unknown>): void => {
  clearProviderUsage('keenable');
  if (stored !== undefined) recordProviderUsage('keenable', stored, nextUsageObservation(), FAKE_NOW, quotaIdentityFor('keenable', ''));
};

const keenableCachedQuota = async (
  stored?: Record<string, unknown>,
  search: () => never = () => {
    throw new Error('quota view must not search');
  },
): Promise<{ reading: QuotaReading; searchCalls: number }> => {
  seedKeenable(stored);
  let searchCalls = 0;
  const reading = await fetchProviderQuota('keenable', {
    settings: quotaSettings(),
    resolveKey: async () => 'k',
    providers: {
      keenable: {
        available: () => true,
        search: async () => {
          searchCalls += 1;
          return search();
        },
      },
    },
  });
  return { reading, searchCalls };
};

invariant('C513', async () => {
  const { reading, searchCalls } = await keenableCachedQuota({ remaining: 7, sku: 'search.pro', paid: false });
  equal(searchCalls, 0, '查看 Keenable 额度时不得发起搜索');
  equal(reading.remaining, 7, '缓存读数要带出之前记录的 remaining');
  equal(reading.cached, true, '兜底读数必须标 cached:true');
  equal(reading.at, FAKE_NOW, '缓存读数必须保留最后一次用量时间');
  equal(reading.sku, 'search.pro', '缓存读数必须保留已记录的 sku');
  equal(reading.paid, false, '缓存读数必须保留已记录的 paid 标记');
});

invariant('C541', async () => {
  const { reading, searchCalls } = await keenableCachedQuota({ credits_remaining: 9 }, () => {
    throw Object.assign(new Error('upstream answered 503'), { code: 'WEB_PROVIDER_ERROR' });
  });
  equal(searchCalls, 0, '缓存命中也不得触碰 Keenable 搜索通道');
  equal(reading.ok, true, '上游搜索通道返回 503 时缓存读数仍必须返回 ok');
});

invariant('C542', async () => {
  const { reading, searchCalls } = await keenableCachedQuota({ credits_remaining: ' ' });
  equal(searchCalls, 0, '无缓存时也不得为了查额度发起 Keenable 搜索');
  equal(reading.ok, true, '无缓存时必须返回 ok');
  equal(reading.providerId, 'keenable', '无缓存时必须返回 providerId');
  equal(reading.cached, true, '无缓存时必须返回 cached:true');
  equal(reading.access, 'keyless', '无缓存时仍必须声明 keyless 访问');
  equal(reading.freeEligible, true, '无缓存时仍必须声明免费资格');
  ok(!Object.hasOwn(reading, 'remaining'), '无缓存响应不得伪造 remaining 属性');
});

invariant('C543', async () => {
  const context = { settings: quotaSettings(), resolveKey: async () => 'k', providers: undefined };
  const anysearch = await fetchProviderQuota('anysearch', context);
  equal(anysearch.access, 'keyless', 'AnySearch automatic calls must stay keyless');
  equal(anysearch.freeEligible, true, 'AnySearch anonymous quota must be free eligible');
  equal(anysearch.freePath, 'anonymous', 'AnySearch must name its anonymous path');
  equal(anysearch.period, 'utc-day', 'AnySearch free quota must use its UTC day');

  seedKeenable({ remaining: 4 });
  const keenable = await fetchProviderQuota('keenable', context);
  equal(keenable.access, 'keyless', 'Keenable automatic calls must stay keyless');
  equal(keenable.freeEligible, true, 'Keenable keyless calls must be free eligible');
  equal(keenable.balanceMixed, true, 'Keenable balance must remain mixed');
  equal(keenable.balanceLagging, true, 'Keenable balance must remain lagging');
  equal(keenable.remaining, 4, 'Keenable must carry the cached remaining amount');

  let exaError: unknown;
  try {
    await fetchProviderQuota('exa', context);
  } catch (error) {
    exaError = error;
  }
  ok(exaError instanceof Error, 'Exa must refuse an unprovable free balance');
  equal('code' in exaError ? exaError.code : undefined, 'WEB_PROVIDER_UNAVAILABLE', 'Exa refusal must be unavailable');
  equal('providerId' in exaError ? exaError.providerId : undefined, 'exa', 'Exa refusal must identify the provider');
});

invariant('C544', async (session) => {
  const syntheticKey = 'gate-synthetic-key-not-a-real-secret';
  let confirmedRemaining = 0;
  session.responder = (url) => {
    const text = String(url);
    if (text.includes('/api/v1/quota')) {
      return quotaResponse(confirmedRemaining, 0, 5000);
    }
    if (text.includes('/tools/search')) {
      return jsonResponse({ rows: [{ title: 'Manual result', url: 'https://manual.example/result', snippet: 'manual snippet' }] });
    }
    if (text.includes('/tools/scrape')) {
      return jsonResponse({
        data: { markdown: '# Manual page\n\nManual page body with enough visible text for cloud policy validation and retrieval.' },
      });
    }
    if (text.includes('/zhihu_search') || text.includes('/global_search')) {
      return assemblySearchBody('Manual Zhihu result');
    }
    return unexpectedRequest();
  };
  const attempt = async <T>(
    run: () => Promise<T> | T,
  ): Promise<{ before: number; after: number; outcome: T | undefined; error: unknown }> => {
    const before = session.requests.length;
    let outcome: T | undefined;
    let error: unknown;
    try {
      outcome = await run();
    } catch (caught) {
      error = caught;
    }
    return { before, after: session.requests.length, outcome, error };
  };
  const expectBlocked = async (label: string, run: () => Promise<unknown> | unknown) => {
    const result = await attempt(run);
    ok(result.error !== undefined, `${label} unexpectedly succeeded without a confirmed free route`);
    equal(result.after - result.before, 0, `${label} must not send a request before failing`);
    return result;
  };
  const expectKeyedDirect = async (label: string, run: () => Promise<ProviderOutcome | undefined>, path: string) => {
    const result = await attempt(run);
    ok(
      result.error === undefined,
      `${label} unexpectedly failed: ${result.error instanceof Error ? result.error.message : String(result.error)}`,
    );
    const sent = session.requests.slice(result.before);
    equal(sent.filter((request) => request.url.includes('/v1/billing/balance')).length, 0, `${label} must not query the balance endpoint`);
    equal(sent.filter((request) => request.url.includes(path)).length, 1, `${label} must call the provider endpoint once`);
    return result;
  };
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  try {
    process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
    clearProviderUsage('zhihu');
    const { search: registeredSearch, fetch: registeredFetch } = mountPlugin({
      config: resolveSettings({
        anysearchEnabled: false,
        keenableEnabled: false,
        tavilyEnabled: false,
        exaEnabled: false,
        firecrawlEnabled: false,
        'crawl4aiSearchEnabled': true,
        zhihuEnabled: true,
        httpEnabled: true,
        cloudFetchEnabled: true,
        requestTimeoutMs: 8000,
        maxSnippetChars: 4000,
        maxFetchChars: 200000,
        breakerCooldownMs: 1,
      }),
      credentials: {
        resolve: async (reference) => {
          const name = String(reference ?? '').trim();
          return name.length > 0 ? { value: syntheticKey } : undefined;
        },
      },
    });
    const manualSearchProvider = registeredSearch.get('crawl4ai');
    const manualFetchProvider = registeredFetch.get('crawl4ai');
    assert(manualSearchProvider !== undefined, 'manual search provider must be registered');
    assert(manualFetchProvider !== undefined, 'manual fetch provider must be registered');
    const manualSearch = manualSearchProvider.search;
    const manualFetch = manualFetchProvider.fetch;
    assert(manualSearch !== undefined, 'manual provider must expose search');
    assert(manualFetch !== undefined, 'manual provider must expose fetch');
    const keyedDirectRows: Array<
      [string, () => Promise<ProviderOutcome | undefined>, string, (outcome: ProviderOutcome | undefined) => void]
    > = [
      [
        'manual Crawl4AI search with a key',
        () => manualSearch({ query: 'manual free budget probe', maxResults: 1 }),
        '/tools/search',
        (outcome) =>
          equal(outcome?.sources?.[0]?.url, 'https://manual.example/result', 'keyed manual search must return the provider result'),
      ],
      [
        'manual Crawl4AI fetch with a key',
        () => manualFetch({ url: 'https://93.184.216.34/manual' }),
        '/tools/scrape',
        (outcome) => ok(outcome?.body?.content?.includes('Manual page'), 'keyed manual fetch must return the provider content'),
      ],
    ];
    for (const [label, run, path, verify] of keyedDirectRows) {
      const result = await expectKeyedDirect(label, run, path);
      verify(result.outcome);
    }
    const zhihuSearch = registeredSearch.get('zhihu')?.search;
    const zhihuSiteSearch = registeredSearch.get('zhihu-site')?.search;
    assert(zhihuSearch !== undefined && zhihuSiteSearch !== undefined, 'Zhihu providers must expose search');
    const blockedZhihuRows: Array<[string, () => Promise<unknown>]> = [
      ['manual Zhihu global search without quota confirmation', () => zhihuSearch({ query: 'manual Zhihu global probe', maxResults: 1 })],
      [
        'manual Zhihu site search without quota confirmation',
        () => zhihuSiteSearch({ query: 'site:zhihu.com manual Zhihu site probe', maxResults: 1 }),
      ],
    ];
    for (const [label, run] of blockedZhihuRows) {
      const result = await attempt(run);
      ok(result.error !== undefined, `${label} unexpectedly succeeded without a confirmed free route`);
      equal(
        session.requests
          .slice(result.before)
          .filter((request) => request.url.includes('/global_search') || request.url.includes('/zhihu_search')).length,
        0,
        `${label} must probe quota on demand without sending a search`,
      );
    }
    equal(
      session.requests.filter((request) => request.url.includes('/content/global_search') || request.url.includes('/content/zhihu_search'))
        .length,
      0,
      'unconfirmed manual Zhihu search must not send any request',
    );

    confirmedRemaining = 1;
    clearProviderUsage('zhihu');
    const confirmedReading = await fetchProviderQuota('zhihu', {
      settings: zhihuQuotaSettings,
      resolveKey: async () => syntheticKey,
      providers: undefined,
    });
    equal(confirmedReading.global?.remaining, 1, 'the confirmed quota probe must read one remaining credit');
    const beforeConfirmed = session.requests.filter((request) => request.url.includes('/content/global_search')).length;
    const confirmed = await attempt(() => zhihuSearch({ query: 'confirmed final quota probe', maxResults: 1 }));
    const afterConfirmed = session.requests.filter((request) => request.url.includes('/content/global_search')).length;
    equal(confirmed.error, undefined, `confirmed final Zhihu credit must succeed, saw ${errorLabel(confirmed.error)}`);
    equal(afterConfirmed - beforeConfirmed, 1, 'confirmed final credit must send exactly one global Zhihu request');
    equal(confirmed.outcome?.sources?.[0]?.url, 'https://www.zhihu.com/question/1', 'confirmed credit must return the synthetic result');
    await expectBlocked('manual Zhihu global search after final credit is spent', () =>
      zhihuSearch({ query: 'confirmed final quota probe', maxResults: 1 }),
    );
    const pendingQuota: PendingQuota[] = [];
    const plannedQuota: number[] = [];
    session.responder = (url) => {
      const text = String(url);
      if (text.includes('/api/v1/quota')) {
        const snapshot = plannedQuota.shift() ?? confirmedRemaining;
        return new Promise((resolve) => {
          pendingQuota.push({ snapshot, resolve });
        });
      }
      if (text.includes('/zhihu_search') || text.includes('/global_search')) {
        return assemblySearchBody('Manual Zhihu result');
      }
      return unexpectedRequest();
    };
    const releaseQuota = (index: number) => {
      const pending = pendingQuota[index];
      assert(pending !== undefined, 'pending quota probe must exist');
      pending.resolve(quotaResponse(pending.snapshot));
    };
    const waitQuota = async (count: number) => {
      for (let spins = 0; spins < 10000 && pendingQuota.length < count; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      ok(pendingQuota.length >= count, 'the controlled quota probe never arrived');
    };
    const zhihuQuotaDeps = (now: number): QuotaDepsInput => ({
      settings: zhihuQuotaSettings,
      resolveKey: async () => syntheticKey,
      providers: undefined,
      now: () => now,
    });
    clearProviderUsage('zhihu');
    plannedQuota.push(1);
    const primeIndex = pendingQuota.length;
    const priming = fetchProviderQuota('zhihu', zhihuQuotaDeps(Date.now()));
    await waitQuota(primeIndex + 1);
    releaseQuota(primeIndex);
    const primingReading = await priming;
    assert(primingReading.global !== undefined, 'priming quota probe must return the global bucket');
    equal(primingReading.global.remaining, 1, 'the priming quota probe must confirm one credit');
    const refreshNow = Date.now() + 61_000;
    plannedQuota.push(1);
    const refreshIndex = pendingQuota.length;
    const refresh = fetchProviderQuota('zhihu', zhihuQuotaDeps(refreshNow));
    await waitQuota(refreshIndex + 1);
    const committed = await attempt(() => zhihuSearch({ query: 'spend the confirmed credit', maxResults: 1 }));
    equal(committed.error, undefined, 'the confirmed final credit must succeed while a refresh is in flight');
    releaseQuota(refreshIndex);
    const refreshReading = await refresh;
    assert(refreshReading.global !== undefined && refreshReading.site !== undefined, 'refresh must return both Zhihu buckets');
    equal(refreshReading.global.remaining, 0, 'the slow response must be corrected to the committed bucket value');
    equal(refreshReading.site.remaining, 1, 'the accepted site bucket must keep its probed value');
    equal(refreshReading.cached, undefined, 'an unadopted response must not be marked as a cache hit');
    await expectBlocked('manual Zhihu global search after an in-flight refresh returns a spent snapshot', () =>
      zhihuSearch({ query: 'must not resurrect the spent credit', maxResults: 1 }),
    );
    plannedQuota.push(0);
    const afterRefreshIndex = pendingQuota.length;
    const afterRefresh = fetchProviderQuota('zhihu', zhihuQuotaDeps(refreshNow));
    await waitQuota(afterRefreshIndex + 1);
    releaseQuota(afterRefreshIndex);
    const afterRefreshReading = await afterRefresh;
    assert(afterRefreshReading.global !== undefined, 'refresh probe must return the global bucket');
    equal(afterRefreshReading.global.remaining, 0, 'a fresh probe after the rejected refresh must read zero credits');
    equal(afterRefreshReading.cached, undefined, 'the spent snapshot must not survive in the display cache');
    clearProviderUsage('zhihu');
    plannedQuota.push(10, 1);
    const roundNow = Date.now();
    const staleIndex = pendingQuota.length;
    const staleProbe = fetchProviderQuota('zhihu', zhihuQuotaDeps(roundNow));
    await waitQuota(staleIndex + 1);
    const freshIndex = pendingQuota.length;
    const freshProbe = fetchProviderQuota('zhihu', zhihuQuotaDeps(roundNow));
    await waitQuota(freshIndex + 1);
    releaseQuota(freshIndex);
    const freshReading = await freshProbe;
    assert(freshReading.global !== undefined, 'fresh probe must return the global bucket');
    equal(freshReading.global.remaining, 1, 'the later-started probe must confirm one credit');
    releaseQuota(staleIndex);
    const staleReading = await staleProbe;
    assert(staleReading.global !== undefined, 'stale probe must return the global bucket');
    equal(staleReading.global.remaining, 1, 'the slow response must be corrected to the fresh bucket value');
    equal(staleReading.cached, undefined, 'the slow response must not be marked as a cache hit');
    const quotaRequestsBeforeThird = pendingQuota.length;
    const thirdReading = await fetchProviderQuota('zhihu', zhihuQuotaDeps(roundNow));
    assert(thirdReading.global !== undefined, 'third probe must return the global bucket');
    equal(thirdReading.global.remaining, 1, 'the late stale response must not overwrite the display cache');
    equal(thirdReading.cached, true, 'the third reading must come from the fresh cached response');
    equal(pendingQuota.length, quotaRequestsBeforeThird, 'the third reading must not send another quota request');
    const spent = await attempt(() => zhihuSearch({ query: 'spend the fresh confirmed credit', maxResults: 1 }));
    equal(spent.error, undefined, 'the fresh confirmed credit must succeed once');
    await expectBlocked('manual Zhihu global search after the fresh credit is spent', () =>
      zhihuSearch({ query: 'must not spend the stale ten credits', maxResults: 1 }),
    );
    clearProviderUsage('zhihu');
    const crossInitiatedAt = Date.UTC(2026, 0, 15, 15, 59, 50);
    let crossClock = crossInitiatedAt;
    const crossPreflight = createZhihuKeyPreflight({
      settings: zhihuQuotaSettings,
      clock: () => crossClock,
    });
    let releaseCrossQuota: (() => void) | undefined;
    session.responder = (url) =>
      String(url).includes('/api/v1/quota')
        ? new Promise((resolve) => {
            releaseCrossQuota = () => resolve(quotaResponse(5));
          })
        : jsonResponse({});
    const pendingHandle = crossPreflight.beforeKey('zhihu', 'synthetic-zhihu-key', 'search', [{ query: 'hello' }]);
    for (let spins = 0; spins < 10000 && releaseCrossQuota === undefined; spins += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    crossClock = crossInitiatedAt + 20_000;
    assert(releaseCrossQuota !== undefined, 'cross-midnight quota probe must arrive');
    releaseCrossQuota();
    const beforeMidnight = await pendingHandle;
    assert(beforeMidnight !== null, 'a refresh initiated before midnight must use the initiation day bucket');
    beforeMidnight.release(beforeMidnight.token);
    session.responder = () => jsonResponse({});
    const afterMidnight = await crossPreflight.beforeKey('zhihu', 'synthetic-zhihu-key', 'search', [{ query: 'hello' }]);
    ok(afterMidnight === null, 'yesterday quota must not appear in the today bucket');
  } finally {
    session.responder = () => jsonResponse({});
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    clearProviderUsage('zhihu');
    clearProviderUsage('crawl4ai');
  }
});

invariant('C547', async (session) => {
  const baseURL = 'https://offline.invalid/tavily/identity';
  const t0 = 1_700_000_000_000;
  let currentKey: string | undefined = 'key-a';
  let payload = plan();
  session.responder = () => jsonResponse(payload);
  const read = (apiKeyEnv: string, now: number) =>
    fetchProviderQuota('tavily', {
      settings: () => ({ tavily: { enabled: true, apiKeyEnv, baseURL } }),
      resolveKey: async () => currentKey,
      providers: undefined,
      now: () => now,
      cacheTtlMs: 60_000,
    });
  const before = session.requests.length;
  const first = await read('REF_A', t0);
  equal(first.remaining, 870, 'the first resolved credential must own the first reading');
  equal(session.requests.length - before, 1, 'the first reading must send one request');
  currentKey = 'key-b';
  payload = plan({ key: { usage: 90, limit: 100 }, account: { plan_usage: '', plan_limit: 0 } });
  const swapped = await read('REF_A', t0 + 500);
  equal(swapped.remaining, 10, 'a changed credential value under the same reference must not reuse the old reading');
  equal(session.requests.length - before, 2, 'a changed credential value must send a fresh request');
  const aliased = await read('REF_B', t0 + 600);
  equal(aliased.remaining, 10, 'an alias resolving to the same credential must share the reading');
  equal(session.requests.length - before, 2, 'an alias resolving to the same credential must not send again');
  currentKey = 'key-a';
  payload = plan({ key: { usage: 7, limit: 100 }, account: { plan_usage: '', plan_limit: 0 } });
  const backAgain = await read('REF_A', t0 + 700);
  equal(backAgain.remaining, 870, 'returning to the first credential must restore its own reading without crossing accounts');
  equal(session.requests.length - before, 2, 'returning to the first credential must reuse its cached reading');
  currentKey = undefined;
  await reject(() => read('REF_A', t0 + 800), 'WEB_PROVIDER_UNAVAILABLE', 'Provider API key is not configured');
});

invariant('C552', async (session) => {
  const baseURL = 'https://developer.zhihu.com';
  const fixedNow = Date.now();
  const identityOf = (key: string) => quotaIdentityFor('zhihu', baseURL, key);
  const remainingByKey: Record<string, number> = { 'key-a': 1, 'key-b': 0 };
  session.responder = zhihuRemainingResponder(remainingByKey);
  const preflight = createZhihuKeyPreflight({
    settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL } }),
    clock: () => fixedNow,
  });
  const attemptKey = (key: string) => preflight.beforeKey('zhihu', key, 'search', [{ query: 'hello' }]);
  clearProviderUsage('zhihu');
  const rows = [
    { key: 'key-b', remaining: 0, reserved: false, probes: 1, label: 'the zero-balance turn must probe exactly once' },
    { key: 'key-b', remaining: 0, reserved: false, probes: 0, label: 'a trusted zero bucket must not be revived by a fresh probe' },
    { key: 'key-a', remaining: 1, reserved: 'commit', probes: 1, label: 'the funded turn must probe exactly once' },
    { key: 'key-a', remaining: 1, reserved: false, probes: 0, label: 'a spent trusted bucket must not be probed again' },
  ];
  for (const row of rows) {
    remainingByKey[row.key] = row.remaining;
    const before = session.requests.length;
    const handle = await attemptKey(row.key);
    equal(sentTo(session, before, '/api/v1/quota', `Bearer ${row.key}`), row.probes, row.label);
    if (row.reserved === 'commit') {
      assert(handle !== null, 'a funded credential must be reserved on its turn');
      handle.commit(handle.token);
      equal(
        readQuotaBucket('zhihu', 'global', beijingDayKey(fixedNow), identityOf('key-a'))?.remaining,
        0,
        'success must spend only the actual reservation',
      );
    } else {
      equal(handle, null, `${row.key} must not be reserved in this state`);
    }
  }
  remainingByKey['key-b'] = 1;
  clearProviderUsage('zhihu');
  const failed = await attemptKey('key-b');
  assert(failed !== null, 'a funded credential must reserve before a failing send');
  failed.release(failed.token);
  equal(
    readQuotaBucket('zhihu', 'global', beijingDayKey(fixedNow), identityOf('key-b'))?.remaining,
    1,
    'a released failure must not restore or spend the bucket',
  );
  const beforeFailureRetry = session.requests.length;
  const afterFailure = await attemptKey('key-b');
  equal(afterFailure, null, 'failure isolation must keep the credential blocked during cooldown');
  equal(sentTo(session, beforeFailureRetry, '/api/v1/quota', 'Bearer key-b'), 0, 'a cooling credential must not be probed again');
  session.responder = () => jsonResponse({});
  const firstObservation = nextUsageObservation();
  const secondObservation = nextUsageObservation();
  recordZhihuQuotaObservations([{ bucket: 'global', remaining: 10, freeEligible: true }], firstObservation, fixedNow, identityOf('key-a'));
  recordZhihuQuotaObservations([{ bucket: 'global', remaining: 1, freeEligible: true }], secondObservation, fixedNow, identityOf('key-b'));
  recordZhihuQuotaObservations([{ bucket: 'global', remaining: 10, freeEligible: true }], firstObservation, fixedNow, identityOf('key-a'));
  equal(
    readZhihuBucketByIdentity('global', fixedNow, identityOf('key-a'))?.remaining,
    10,
    'a late reply must land in its captured credential bucket',
  );
  equal(
    readZhihuBucketByIdentity('global', fixedNow, identityOf('key-b'))?.remaining,
    1,
    'a late reply must not overwrite another credential bucket',
  );
  clearProviderUsage('zhihu');
});

const makeAssemblyZhihu = (keysByRef: Record<string, string | undefined>): RegisteredProvider | undefined => {
  const { search } = mountPlugin({
    config: resolveSettings({
      zhihuEnabled: true,
      zhihuApiKeyEnv: 'ZHIHU_API_KEY',
      zhihuBaseURL: 'https://developer.zhihu.com',
      requestTimeoutMs: 8000,
      maxSnippetChars: 4000,
      breakerCooldownMs: 1,
    }),
    credentials: {
      resolve: async (reference) => {
        const name = String(reference ?? '').trim();
        return keysByRef[name] === undefined ? undefined : { value: keysByRef[name] };
      },
    },
  });
  return search.get('zhihu');
};
const sentTo = (session: QuotaSession, since: number, urlPart: string, authorization: string): number =>
  session.requests.slice(since).filter((entry) => entry.url.includes(urlPart) && entry.headers.get('authorization') === authorization)
    .length;
const quotaResponse = (globalRemaining: number, siteRemaining = globalRemaining, globalUsed = 5000 - globalRemaining): Response =>
  jsonResponse({
    Code: 0,
    Data: [
      { APIID: 'global_search', RemainingQuota: globalRemaining, TotalQuota: 5000, TotalUsed: globalUsed },
      { APIID: 'zhihu_search', RemainingQuota: siteRemaining, TotalQuota: 5000, TotalUsed: 5000 - siteRemaining },
    ],
  });
const zhihuRemainingResponder =
  (remainingByKey: Record<string, number>): QuotaResponder =>
  (url, init) => {
    if (!String(url).includes('/api/v1/quota')) return unexpectedRequest();
    const key = new Headers(init?.headers).get('authorization') === 'Bearer key-a' ? 'key-a' : 'key-b';
    return quotaResponse(remainingByKey[key]);
  };
const readSlotQuota = (
  providerId: string,
  { baseURL, apiKeyEnv = 'SYNTHETIC_KEY', resolveKey = async () => 'synthetic-key', slot, now }: ReadSlotQuotaOptions,
): Promise<QuotaReading> =>
  fetchProviderQuota(providerId, {
    settings: () => ({ [providerId]: { enabled: true, apiKeyEnv, baseURL } }),
    resolveKey,
    providers: undefined,
    slot,
    ...(now === undefined ? {} : { now: () => now }),
  });
const assertSlotFields = (reading: QuotaReading, expected: Record<string, unknown>, label: string) => {
  for (const [field, value] of Object.entries(expected)) {
    equal(reading?.[field], value, `${label}: ${field} drifted`);
  }
};
const readSlotQuotaTyped = (providerId: string, options: ReadSlotQuotaOptions): Promise<QuotaReading> => readSlotQuota(providerId, options);
const assemblySearchBody = (title = 'Assembly result') =>
  jsonResponse({
    Code: 0,
    Data: {
      Items: [{ Url: 'https://www.zhihu.com/question/1', Title: title, ContentText: 'recorded synthetic result' }],
    },
  });
const runAssemblySearch = async (
  provider: RegisteredProvider | undefined,
  query = 'rotation assembly probe',
): Promise<{ outcome: ProviderOutcome | undefined; error: unknown }> => {
  assert(provider !== undefined, 'Zhihu provider must be registered');
  const search = provider.search;
  assert(search !== undefined, 'Zhihu provider must expose search');
  try {
    return { outcome: await search({ query, maxResults: 1 }), error: undefined };
  } catch (caught) {
    return { outcome: undefined, error: caught };
  }
};

invariant('C553', async (session) => {
  const assemblyKeys: Record<string, string | undefined> = { ZHIHU_API_KEY: 'key-a' };
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
  try {
    clearProviderUsage('zhihu');
    assemblyKeys.ZHIHU_API_KEY = 'key-a';
    assemblyKeys.ZHIHU_API_KEY_2 = 'key-b';
    session.responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return quotaResponse(authorization === 'Bearer key-a' ? 0 : 5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return unexpectedRequest();
    };
    let provider = makeAssemblyZhihu(assemblyKeys);
    let before = session.requests.length;
    let result = await runAssemblySearch(provider);
    ok(result.error === undefined, `zero-balance first key must rotate to the funded second key, saw ${errorLabel(result.error)}`);
    equal(sentTo(session, before, '/global_search', 'Bearer key-a'), 0, 'a zero-balance key must not be sent a search');
    equal(sentTo(session, before, '/global_search', 'Bearer key-b'), 1, 'the funded second key must receive exactly one search');
    equal(sentTo(session, before, '/api/v1/quota', 'Bearer key-a'), 1, 'the first key turn must probe its quota once');
    equal(sentTo(session, before, '/api/v1/quota', 'Bearer key-b'), 1, 'the second key turn must probe its quota once');
    clearProviderUsage('zhihu');
    session.responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota'))
        return authorization === 'Bearer key-a' ? jsonResponse({ error: 'quota down' }, 500) : quotaResponse(5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return unexpectedRequest();
    };
    provider = makeAssemblyZhihu(assemblyKeys);
    before = session.requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error === undefined, `unknown first-key quota must rotate to the funded second key, saw ${errorLabel(result.error)}`);
    equal(sentTo(session, before, '/global_search', 'Bearer key-a'), 0, 'an unverified key must not be sent a search');
    equal(
      sentTo(session, before, '/global_search', 'Bearer key-b'),
      1,
      'the funded second key must receive the search when the first is unverified',
    );
    delete assemblyKeys.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
    session.responder = (url) => {
      if (String(url).includes('/api/v1/quota')) return quotaResponse(5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return unexpectedRequest();
    };
    provider = makeAssemblyZhihu(assemblyKeys);
    await fetchProviderQuota('zhihu', {
      settings: zhihuQuotaSettings,
      resolveKey: async () => 'key-a',
      providers: undefined,
    });
    before = session.requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error === undefined, `a trusted positive first key must search directly, saw ${errorLabel(result.error)}`);
    equal(sentTo(session, before, '/api/v1/quota', 'Bearer key-a'), 0, 'a trusted bucket must not add a quota probe to a normal request');
    equal(sentTo(session, before, '/global_search', 'Bearer key-a'), 1, 'a trusted positive first key must send exactly one search');
    assemblyKeys.ZHIHU_API_KEY_2 = 'key-b';
    clearProviderUsage('zhihu');
    session.responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return quotaResponse(authorization === 'Bearer key-a' ? 0 : 5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return unexpectedRequest();
    };
    const directProviders = createProviders({
      settings: () =>
        resolveSettings({
          zhihuEnabled: true,
          zhihuApiKeyEnv: 'ZHIHU_API_KEY',
          zhihuBaseURL: 'https://developer.zhihu.com',
          requestTimeoutMs: 8000,
          maxSnippetChars: 4000,
        }),
      resolveKey: createKeyResolver({
        credentials: {
          resolve: async (reference) => {
            const name = String(reference ?? '').trim();
            return assemblyKeys[name] === undefined ? undefined : { value: assemblyKeys[name] };
          },
        },
      }),
    });
    const directResult = await runAssemblySearch(directProviders.zhihu, 'slot assembly probe');
    ok(directResult.error === undefined, `direct multikey rotation must succeed, saw ${errorLabel(directResult.error)}`);
    equal(directProviders.zhihu.lastKeySlot?.(), 2, 'the async slot after rotation must name the second key');
  } finally {
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    session.responder = () => jsonResponse({});
    delete assemblyKeys.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
  }
});

invariant('C554', async (session) => {
  const assemblyKeys: Record<string, string | undefined> = { ZHIHU_API_KEY: 'key-a' };
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
  const zhihuIdentity = (key: string) => quotaIdentityFor('zhihu', 'https://developer.zhihu.com', key);
  try {
    assemblyKeys.ZHIHU_API_KEY = 'key-a';
    delete assemblyKeys.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
    const pendingQuota: Array<(response: Response) => void> = [];
    const pendingSearch: Array<(response: Response) => void> = [];
    session.responder = (url) => {
      if (String(url).includes('/api/v1/quota')) return new Promise((resolve) => pendingQuota.push(resolve));
      if (String(url).includes('/global_search')) return new Promise((resolve) => pendingSearch.push(resolve));
      return unexpectedRequest();
    };
    let provider = makeAssemblyZhihu(assemblyKeys);
    const first = runAssemblySearch(provider);
    const second = runAssemblySearch(provider);
    for (let spins = 0; spins < 10000 && pendingQuota.length === 0; spins += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    equal(pendingQuota.length, 1, 'concurrent calls for one account must share a single quota probe');
    pendingQuota.splice(0).forEach((resolve) => resolve(quotaResponse(1)));
    for (let spins = 0; spins < 10000 && pendingSearch.length === 0; spins += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    equal(pendingSearch.length, 1, 'exactly one search may be in flight for a single credit');
    const settledSecond = await Promise.race([second, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50))]);
    ok(
      settledSecond !== 'pending' && settledSecond.error !== undefined,
      'the concurrent second call must not send when the single credit is reserved',
    );
    pendingSearch.splice(0).forEach((resolve) => resolve(assemblySearchBody()));
    const settledFirst = await first;
    ok(settledFirst.error === undefined, `the funded concurrent call must succeed, saw ${errorLabel(settledFirst.error)}`);
    equal(
      readQuotaBucket('zhihu', 'global', beijingDayKey(Date.now()), zhihuIdentity('key-a'))?.remaining,
      0,
      'the single credit must be spent exactly once',
    );
    assemblyKeys.ZHIHU_API_KEY_2 = 'key-b';
    clearProviderUsage('zhihu');
    session.responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return authorization === 'Bearer key-a' ? quotaResponse(5, 0) : quotaResponse(5, 5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return unexpectedRequest();
    };
    provider = makeAssemblyZhihu(assemblyKeys);
    let before = session.requests.length;
    let result = await runAssemblySearch(provider, '知乎问题');
    ok(result.error === undefined, `a partial two-bucket reserve must release and rotate, saw ${errorLabel(result.error)}`);
    equal(sentTo(session, before, '/global_search', 'Bearer key-a'), 0, 'a key missing one bucket must not be sent a search');
    equal(sentTo(session, before, '/global_search', 'Bearer key-b'), 1, 'the complete second key must receive the search');
    equal(
      readQuotaBucket('zhihu', 'global', beijingDayKey(Date.now()), zhihuIdentity('key-a'))?.remaining,
      5,
      'the released partial global reserve must not spend the first key bucket',
    );
    clearProviderUsage('zhihu');
    session.responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return quotaResponse(authorization === 'Bearer key-a' ? 5 : 0);
      if (String(url).includes('/global_search')) {
        return authorization === 'Bearer key-a' ? jsonResponse({ Code: 429, Message: 'rate limited' }, 429) : assemblySearchBody();
      }
      return unexpectedRequest();
    };
    provider = makeAssemblyZhihu(assemblyKeys);
    before = session.requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error !== undefined, 'an exhausted second key must not be sent after the first key fails');
    equal(sentTo(session, before, '/global_search', 'Bearer key-a'), 1, 'the first key attempt must be the only search sent');
    equal(sentTo(session, before, '/global_search', 'Bearer key-b'), 0, 'the exhausted second key must not receive a search');
    before = session.requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error !== undefined, 'a resting first key with an exhausted second key must not send');
    equal(sentTo(session, before, '/global_search', 'Bearer key-a'), 0, 'a resting first key must not be retried immediately');
    equal(sentTo(session, before, '/global_search', 'Bearer key-b'), 0, 'an exhausted second key must stay unsent on the next call');
    equal(sentTo(session, before, '/api/v1/quota', 'Bearer key-b'), 0, 'a trusted zero bucket must not be revived by a fresh probe');
  } finally {
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    session.responder = () => jsonResponse({});
    delete assemblyKeys.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
  }
});

invariant('C555', async (session) => {
  const baseURL = 'https://developer.zhihu.com';
  const fixedNow = Date.now();
  const remainingByKey = { 'key-a': 1, 'key-b': 1 };
  session.responder = zhihuRemainingResponder(remainingByKey);
  const preflight = createZhihuKeyPreflight({
    settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL } }),
    clock: () => fixedNow,
  });
  const attempt = (key: string) => preflight.beforeKey('zhihu', key, 'search', [{ query: 'hello' }]);
  const fetchFor = (key: string, now = fixedNow) =>
    fetchProviderQuota('zhihu', {
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL } }),
      resolveKey: async () => key,
      providers: undefined,
      now: () => now,
    });
  try {
    clearProviderUsage('zhihu');
    const first = await attempt('key-a');
    assert(first !== null, 'the first shared key must reserve the single credit');
    first.commit(first.token);
    equal(await attempt('key-b'), null, 'the second same-account key must not reserve the spent shared credit');
    const displayB = await fetchFor('key-b');
    assert(displayB.global !== undefined, 'cache-hit display must return the global bucket');
    equal(displayB.global.remaining, 0, 'cache-hit display must apply the shared constraint');
    clearProviderUsage('zhihu');
    remainingByKey['key-a'] = 5;
    const funded = await attempt('key-a');
    assert(funded !== null, 'a funded key must reserve before the lag check');
    funded.commit(funded.token);
    const lagged = await fetchFor('key-a', fixedNow + 61_000);
    assert(lagged.global !== undefined, 'lagged probe must return the global bucket');
    equal(lagged.global.remaining, 4, 'a lagged same-day probe must not restore spent shared balance');
    clearProviderUsage('zhihu');
    remainingByKey['key-a'] = 100;
    remainingByKey['key-b'] = 0;
    equal(await attempt('key-b'), null, 'a zero key must not borrow shared balance');
    const high = await attempt('key-a');
    assert(high !== null, 'a low key must not pollute the high confirmed ceiling');
    high.commit(high.token);
    remainingByKey['key-a'] = 90;
    const tightened = await fetchFor('key-a', fixedNow + 61_000);
    assert(tightened.global !== undefined, 'tightened probe must return the global bucket');
    equal(tightened.global.remaining, 90, 'a lower same-key confirmation must tighten display');
    remainingByKey['key-b'] = 100;
    const displayB2 = await fetchFor('key-b', fixedNow + 62_000);
    assert(displayB2.global !== undefined, 'shared display probe must return the global bucket');
    equal(displayB2.global.remaining, 90, 'the tightened shared balance must cap the other key display');
  } finally {
    session.responder = () => jsonResponse({});
    clearProviderUsage('zhihu');
  }
});

invariant('C556', async () => {
  const baseURL = 'https://developer.zhihu.com';
  const day1 = Date.UTC(2026, 0, 15, 4, 0, 0);
  const day2 = day1 + 86_400_000;
  const keyA = quotaIdentityFor('zhihu', baseURL, 'key-a');
  const keyB = quotaIdentityFor('zhihu', baseURL, 'key-b');
  const seed = (identity: string, bucket: string, period: string, remaining: number, at: number) =>
    recordQuotaObservation({
      providerId: 'zhihu',
      identity,
      bucket,
      period,
      remaining,
      at,
      observed: nextUsageObservation(),
      freeEligible: remaining > 0,
    });
  const reserve = (identity: string, bucket: string, period: string, now: number) =>
    reserveQuota({ providerId: 'zhihu', identity, bucket, period, amount: 1, now, ttlMs: 120_000 });
  try {
    clearProviderUsage('zhihu');
    const period1 = beijingDayKey(day1);
    const period2 = beijingDayKey(day2);
    seed(keyA, 'global', period1, 1, day1);
    seed(keyB, 'global', period1, 1, day1);
    seed(keyA, 'site', period1, 1, day1);
    const first = reserve(keyA, 'global', period1, day1);
    assert(first !== undefined, 'the first key must reserve the shared global credit');
    commitQuotaReservation(first.id, day1);
    equal(reserve(keyB, 'global', period1, day1), undefined, 'the shared global credit must be spent only once');
    ok(reserve(keyA, 'site', period1, day1) !== undefined, 'the site bucket must remain separate from global');
    seed(keyA, 'global', period2, 1, day2);
    seed(keyB, 'global', period2, 1, day2);
    ok(reserve(keyA, 'global', period2, day2) !== undefined, 'a new day must reset the shared ceiling');
    equal(reserve(keyB, 'global', period2, day2), undefined, 'the new-day shared credit must also be spent only once');
  } finally {
    clearProviderUsage('zhihu');
  }
});

invariant('C557', async (session) => {
  const baseURL = 'https://developer.zhihu.com';
  const values: Record<string, string> = { ZHIHU_KEY: 'key-one', ZHIHU_KEY_2: 'key-two' };
  const resolveKey = Object.assign(async (reference: string | undefined) => (reference === undefined ? undefined : values[reference]), {
    all: async (reference: string | undefined) =>
      reference === undefined ? [] : [values[reference], values[`${reference}_2`]].filter((value) => value !== undefined),
  });
  const read = (slot: number, now = 1_700_000_000_000) =>
    readSlotQuotaTyped('zhihu', {
      baseURL,
      apiKeyEnv: 'ZHIHU_KEY',
      resolveKey,
      slot,
      now,
    });
  const rows: Array<[string, number, number, string]> = [
    ['slot2 uses the second reference', 2, 2, 'key-two'],
    ['slot1 uses the base reference', 1, 1, 'key-one'],
  ];
  for (const [label, slot, expectedSlot, expectedKey] of rows) {
    session.responder = () => quotaResponse(5);
    const before = session.requests.length;
    const reading = await read(slot);
    equal(reading.slot, expectedSlot, `${label}: response must retain the requested slot`);
    equal(reading.global?.remaining, 5, `${label}: the public global bucket must be returned`);
    equal(session.requests.length - before, 1, `${label}: exactly one read-only request must be sent`);
    const lastRequest = session.requests.at(-1);
    assert(lastRequest !== undefined, `${label}: a request must be recorded`);
    equal(lastRequest.headers.get('authorization'), `Bearer ${expectedKey}`, `${label}: the requested slot key must be used`);
  }
  session.responder = () => quotaResponse(5);
  const cachedBefore = session.requests.length;
  const cached = await read(2);
  equal(cached.cached, true, 'a repeated slot read must use the slot cache');
  equal(session.requests.length, cachedBefore, 'a slot cache hit must send nothing');
  values.ZHIHU_KEY_2 = 'key-three';
  session.responder = () => quotaResponse(4);
  const changed = await read(2, 1_700_000_000_500);
  equal(changed.cached, undefined, 'a changed same-reference key must not reuse the old slot cache');
  const changedRequest = session.requests.at(-1);
  assert(changedRequest !== undefined, 'the changed key read must record a request');
  equal(changedRequest.headers.get('authorization'), 'Bearer key-three', 'a changed key must be read from its own slot');
  const slotRows: Array<[string, string, number, KeyLookup?]> = [
    ['missing slot', 'tavily', 2, async () => undefined],
    ['out-of-range slot', 'tavily', 9],
    ['unsupported provider', 'anysearch', 1],
  ];
  for (const [label, providerId, slot, resolveKeyOverride] of slotRows) {
    const before = session.requests.length;
    const reading = await readSlotQuotaTyped(providerId, {
      baseURL: `https://${providerId}.invalid`,
      apiKeyEnv: `${providerId.toUpperCase()}_KEY`,
      resolveKey: resolveKeyOverride,
      slot,
    });
    ok(
      reading.ok === false && reading.status !== undefined && ['unconfigured', 'rejected'].includes(reading.status),
      `${label}: must return a non-success status`,
    );
    equal(session.requests.length, before, `${label}: must not send a request`);
  }
  for (const providerId of ['keenable', 'zhihu', 'tavily', 'firecrawl']) {
    const before = session.requests.length;
    const reading = await readSlotQuotaTyped(providerId, {
      baseURL: 'https://wrong.invalid',
      slot: 1,
    });
    equal(reading.status, 'rejected', `${providerId} slot reads must reject a non-official host`);
    equal(session.requests.length, before, `${providerId} rejection must send nothing`);
  }
  const official = [
    {
      providerId: 'tavily',
      baseURL: 'https://api.tavily.com',
      apiKeyEnv: 'TAVILY_KEY',
      header: 'authorization',
      authorization: 'Bearer synthetic-key',
      body: {
        key: { usage: 7, limit: 100 },
        account: {
          current_plan: 'Free',
          plan_usage: 30,
          plan_limit: 900,
          paygo_limit: 0,
          paygo_usage: 0,
        },
      },
      expected: {
        currentPlan: undefined,
        paygoLimit: undefined,
        paygoUsage: undefined,
        scope: 'account',
        unit: 'credits',
      },
    },
    {
      providerId: 'keenable',
      baseURL: 'https://api.keenable.ai',
      header: 'X-API-Key',
      authorization: 'synthetic-key',
      body: {
        object: 'billing',
        prices: [],
        account: {
          balance: {
            available: { amount: 12.34, amount_decimal: '12.34', currency: 'usd' },
          },
        },
      },
      expected: {
        remaining: 12.34,
        currency: 'usd',
        unit: 'usd',
        scope: 'organization',
      },
    },
  ];
  for (const row of official) {
    session.responder = () => jsonResponse(row.body);
    const before = session.requests.length;
    const reading = await readSlotQuotaTyped(row.providerId, { ...row, slot: 1 });
    equal(session.requests.length - before, 1, `${row.providerId} official billing must send exactly one request`);
    const lastRequest = session.requests.at(-1);
    assert(lastRequest !== undefined, `${row.providerId} official billing must record a request`);
    equal(lastRequest.headers.get(row.header), row.authorization, `${row.providerId} must use the documented auth header`);
    equal(reading.freeEligible, false, `${row.providerId} slot reading must not promise free quota`);
    assertSlotFields(reading, row.expected, row.providerId);
  }
  session.responder = () => jsonResponse({ account: { balance: { available: { amount: 9 } } } });
  const unknownCurrency = await readSlotQuotaTyped('keenable', {
    baseURL: 'https://api.keenable.ai',
    slot: 1,
  });
  equal(unknownCurrency.remaining, undefined, 'an unknown Keenable currency must not expose an unlabeled amount');
  equal(unknownCurrency.unit, undefined, 'an unknown Keenable currency must not be guessed');
  equal(unknownCurrency.unconfirmed, true, 'an unknown Keenable balance shape must stay connected-unconfirmed');
  session.responder = () => quotaResponse(3);
  const legacyBefore = session.requests.length;
  const legacy = await fetchProviderQuota('zhihu', {
    settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_KEY', baseURL } }),
    resolveKey,
    providers: undefined,
  });
  equal(legacy.slot, undefined, 'the no-slot entry must keep the legacy response shape');
  equal(legacy.global?.remaining, 3, 'the no-slot entry must keep returning the normal quota');
  equal(session.requests.length - legacyBefore, 1, 'the no-slot entry must keep its existing one-request behavior');
});

const KEENABLE_FIXED_NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const keenablePrice = (sku: string, amountDecimal: string) => ({
  sku,
  unit: sku.startsWith('fetch') ? 'page' : sku === 'search.extra_result' ? 'result' : 'search',
  unit_price: { amount: Number(amountDecimal), amount_decimal: amountDecimal, currency: 'usd' },
  list_unit_price: { amount: Number(amountDecimal), amount_decimal: amountDecimal, currency: 'usd' },
  source: 'list',
});
const standardKeenablePrices = () => [
  keenablePrice('search.pro', '0.004'),
  keenablePrice('search.realtime', '0.004'),
  keenablePrice('search.extra_result', '0'),
  keenablePrice('fetch.live', '0.004'),
];
const keenableBilling = (prices = standardKeenablePrices(), amountDecimal = '400') => ({
  object: 'billing',
  prices,
  account: {
    balance: { available: { amount: Number(amountDecimal), amount_decimal: amountDecimal, currency: 'usd' } },
    billing_url: 'https://invalid.example/billing',
    as_of: '2026-12-14T00:00:00.000Z',
  },
});
const keenableUsage = (creditsTotal: number, now = KEENABLE_FIXED_NOW) => {
  const date = new Date(now);
  const from = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const to = date.toISOString().slice(0, 10);
  return {
    from,
    to,
    days: date.getUTCDate(),
    keys: [
      {
        key_id: 'synthetic-key-id',
        label: 'synthetic',
        display: null,
        revoked: false,
        total: creditsTotal,
        credits_total: creditsTotal,
        daily: [
          {
            date: to,
            search: creditsTotal,
            fetch: 0,
            select: 0,
            extract: 0,
            credits: { search: creditsTotal, fetch: 0, select: 0, extract: 0 },
          },
        ],
      },
    ],
  };
};
const keenablePreflightSettings =
  (baseURL = 'https://api.keenable.ai') =>
  () => ({
    keenable: { enabled: true, apiKeyEnv: 'SYNTHETIC_KEENABLE_KEY', baseURL },
  });
const keenableProviderFor = (envName: string, baseURL = 'https://api.keenable.ai') =>
  createProviders({
    settings: () =>
      resolveSettings({
        keenableEnabled: true,
        keenableApiKeyEnv: envName,
        keenableBaseURL: baseURL,
      }),
    resolveKey: createKeyResolver({}),
  }).keenable;
const routeKeenableMeta =
  (usageBody: unknown, billingBody: unknown): QuotaResponder =>
  (url) => {
    if (String(url).includes('/v1/usage')) return jsonResponse(usageBody);
    if (String(url).includes('/v1/billing')) return jsonResponse(billingBody);
    return unexpectedRequest();
  };
const keenableCallsSince = (session: QuotaSession, start: number): KeenableCall[] =>
  session.requests.slice(start).map((request) => ({
    path: new URL(request.url).pathname,
    keyed: request.headers.has('x-api-key'),
  }));
const countKeenable = (calls: readonly KeenableCall[], predicate: (call: KeenableCall) => boolean): number =>
  calls.filter(predicate).length;
const assertKeenableLedger = (calls: readonly KeenableCall[], label: string, expected: Partial<KeenableLedger>) => {
  const actual = {
    keyed: countKeenable(calls, (call) => call.keyed),
    probes: countKeenable(calls, (call) => call.path === '/v1/usage' || call.path === '/v1/billing'),
    usage: countKeenable(calls, (call) => call.path === '/v1/usage'),
    billing: countKeenable(calls, (call) => call.path === '/v1/billing'),
    searchKeyed: countKeenable(calls, (call) => call.path === '/v1/search' && call.keyed),
    searchPublic: countKeenable(calls, (call) => call.path === '/v1/search/public' && !call.keyed),
    fetchKeyed: countKeenable(calls, (call) => call.path === '/v1/fetch' && call.keyed),
    fetchPublic: countKeenable(calls, (call) => call.path === '/v1/fetch/public' && !call.keyed),
  };
  same(
    actual,
    {
      keyed: 0,
      probes: 0,
      usage: 0,
      billing: 0,
      searchKeyed: 0,
      searchPublic: 0,
      fetchKeyed: 0,
      fetchPublic: 0,
      ...expected,
    },
    label,
  );
};

invariant('C559', async (session) => {
  const fixedNow = KEENABLE_FIXED_NOW;

  session.responder = routeKeenableMeta(keenableUsage(98_999), keenableBilling());
  const directPreflight = createKeenableKeyPreflight({ settings: keenablePreflightSettings(), clock: () => fixedNow });
  const handles = await Promise.all([
    directPreflight.beforeKey('synthetic-keenable-a', 'search', [{ query: 'synthetic', maxResults: 10 }]),
    directPreflight.beforeKey('synthetic-keenable-b', 'search', [{ query: 'synthetic', maxResults: 10 }]),
  ]);
  equal(handles.filter((handle) => handle !== null).length, 1, 'Keenable must reserve only down to the safety margin across keys');
  const reservedHandle = handles.find((handle) => handle !== null);
  assert(reservedHandle !== null && reservedHandle !== undefined, 'Keenable must reserve one candidate');
  reservedHandle.commit(reservedHandle.token);
  const afterCommit = await directPreflight.beforeKey('synthetic-keenable-a', 'search', [{ query: 'synthetic', maxResults: 10 }]);
  equal(afterCommit, null, 'a committed unit at the Keenable safety margin must not be reused');

  session.responder = routeKeenableMeta(keenableUsage(99_000), keenableBilling());
  const marginPreflight = createKeenableKeyPreflight({ settings: keenablePreflightSettings(), clock: () => fixedNow });
  equal(
    await marginPreflight.beforeKey('synthetic-keenable-c', 'search', [{ query: 'synthetic', maxResults: 10 }]),
    null,
    'Keenable inside the safety margin must return null for anonymous fallback',
  );

  session.responder = routeKeenableMeta(
    keenableUsage(5),
    keenableBilling([
      { ...keenablePrice('search.pro', '0.004'), source: 'contract' },
      keenablePrice('search.realtime', '0.004'),
      keenablePrice('search.extra_result', '0'),
      keenablePrice('fetch.live', '0.004'),
    ]),
  );
  const contractPreflight = createKeenableKeyPreflight({ settings: keenablePreflightSettings(), clock: () => fixedNow });
  equal(
    await contractPreflight.beforeKey('synthetic-keenable-d', 'search', [{ query: 'synthetic', maxResults: 10 }]),
    null,
    'a contract Keenable price must return null for anonymous fallback',
  );

  const businessCalls: KeenableBusinessCall[] = [];
  const routeBusiness =
    (usageBody: unknown): QuotaResponder =>
    (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === '/v1/usage') return jsonResponse(usageBody);
      if (parsed.pathname === '/v1/billing') return jsonResponse(keenableBilling());
      businessCalls.push({
        path: parsed.pathname,
        apiKey: new Headers(init?.headers).get('x-api-key'),
        redirect: init?.redirect,
      });
      if (parsed.pathname === '/v1/search' || parsed.pathname === '/v1/search/public') {
        return jsonResponse({
          results: [{ title: 'Example', url: 'https://example.com/a', snippet: 'ok' }],
          usage: { sku: 'search.pro', amount: 1, credits: 1, paid: false, credits_remaining: 99995 },
        });
      }
      if (parsed.pathname === '/v1/fetch' || parsed.pathname === '/v1/fetch/public') {
        return jsonResponse({
          results: [{ url: 'https://example.com/a', title: 'Example', content: '# Example\n\nok' }],
          usage: { sku: 'fetch.live', amount: 1, credits: 1, paid: false, credits_remaining: 99994 },
        });
      }
      return unexpectedRequest();
    };
  const realNow = new Date();

  await withEnv('C559_KEENABLE_KEY', 'synthetic-keenable-provider-key', async () => {
    session.responder = routeBusiness(keenableUsage(5, realNow.getTime()));
    const provider = keenableProviderFor('C559_KEENABLE_KEY');
    const search = provider.search;
    const fetchPage = provider.fetch;
    assert(search !== undefined && fetchPage !== undefined, 'Keenable provider must expose search and fetch');
    const searched = await search({ query: 'synthetic', maxResults: 10 });
    equal(searched.sources.length, 1, 'the eligible Keenable search must return mapped sources');
    equal(businessCalls.length, 1, 'the eligible Keenable search must send one business request');
    equal(businessCalls[0].path, '/v1/search', 'the eligible Keenable search must use the keyed official path');
    equal(businessCalls[0].apiKey, 'synthetic-keenable-provider-key', 'the eligible Keenable search must use its candidate key');
    equal(businessCalls[0].redirect, 'error', 'the eligible Keenable search must reject redirects');
    const fetched = await fetchPage({ url: 'https://example.com/a' });
    ok(String(fetched.body?.content ?? '').includes('ok'), 'the eligible Keenable fetch must return mapped content');
    equal(businessCalls.length, 2, 'the eligible Keenable fetch must send one business request');
    equal(businessCalls[1].path, '/v1/fetch', 'the eligible Keenable fetch must use the keyed official path');
    equal(businessCalls[1].redirect, 'error', 'the eligible Keenable fetch must reject redirects');
  });

  businessCalls.length = 0;
  await withEnv('C559_KEENABLE_KEY_2', 'synthetic-keenable-exhausted-key', async () => {
    session.responder = routeBusiness(keenableUsage(100_000, realNow.getTime()));
    const provider = keenableProviderFor('C559_KEENABLE_KEY_2');
    assert(provider.search !== undefined, 'exhausted Keenable provider must expose search');
    const searched = await provider.search({ query: 'synthetic', maxResults: 10 });
    equal(searched.sources.length, 1, 'the exhausted Keenable search must fall back once to anonymous');
    equal(businessCalls.length, 1, 'the exhausted Keenable search must send exactly one anonymous fallback');
    equal(businessCalls[0].path, '/v1/search/public', 'an exhausted Keenable allowance must keep the anonymous path');
    equal(businessCalls[0].apiKey, null, 'the anonymous Keenable fallback must not send a key');
  });

  businessCalls.length = 0;
  await withEnv('C559_KEENABLE_KEY_3', 'synthetic-keenable-custom-key', async () => {
    session.responder = routeBusiness(keenableUsage(5, realNow.getTime()));
    const probeCount = () =>
      session.requests.filter((request) => request.url.includes('/v1/usage') || request.url.includes('/v1/billing')).length;
    const probesBefore = probeCount();
    const provider = keenableProviderFor('C559_KEENABLE_KEY_3', 'https://wrong.invalid');
    assert(provider.search !== undefined, 'custom Keenable provider must expose search');
    const searched = await provider.search({
      query: 'synthetic',
      maxResults: 10,
    });
    equal(searched.sources.length, 1, 'a custom Keenable address must fall back to its anonymous provider');
    equal(businessCalls.length, 1, 'a custom Keenable address must send exactly one anonymous business request');
    equal(businessCalls[0].path, '/v1/search/public', 'a custom Keenable address must not use the keyed path');
    equal(businessCalls[0].apiKey, null, 'a custom Keenable address must not receive a key');
    equal(probeCount(), probesBefore, 'a custom Keenable address must not receive account probes');
  });
  clearProviderUsage('keenable');
  session.responder = routeKeenableMeta(keenableUsage(5), keenableBilling());
  const releasePreflight = createKeenableKeyPreflight({ settings: keenablePreflightSettings(), clock: () => fixedNow });
  const releaseRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const timedOut = await releasePreflight.beforeKey('synthetic-keenable-timeout', 'search', [releaseRequest]);
  assert(timedOut !== null, 'the eligible Keenable candidate must reserve before the timeout case');
  timedOut.release(timedOut.token, new Error('Keenable search timed out after 1000 ms'));
  const afterTimeoutRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const afterTimeout = await releasePreflight.beforeKey('synthetic-keenable-timeout', 'search', [afterTimeoutRequest]);
  equal(afterTimeout, null, 'a sent Keenable request with an unknown outcome must quarantine instead of restoring credit');
  const quotaPreflight = createKeenableKeyPreflight({ settings: keenablePreflightSettings(), clock: () => fixedNow });
  const quotaRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const quotaHandled = await quotaPreflight.beforeKey('synthetic-keenable-quota-a', 'search', [quotaRequest]);
  assert(quotaHandled !== null, 'the quota case must reserve before the rate-limit case');
  quotaHandled.release(quotaHandled.token, Object.assign(new Error('rate limited'), { status: 429 }));
  const requestsBeforeShared = session.requests.length;
  const otherKeyRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const otherKey = await quotaPreflight.beforeKey('synthetic-keenable-quota-b', 'search', [otherKeyRequest]);
  equal(otherKey, null, 'an organization quota failure must not be evaded by rotating keys');
  equal(session.requests.length, requestsBeforeShared, 'a shared quota block must not probe or send for another key');
  session.responder = () => jsonResponse({});
});

invariant('C572', async (session) => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 14, 12, 0, 0);
  Date.now = () => now;
  const usage = () => keenableUsage(5, now);
  const searchPayload = (paid: boolean) => ({
    results: [{ title: 'Synthetic paid conflict', url: 'https://example.com/paid', snippet: 'ok' }],
    usage: { sku: 'search.pro', amount: 1, credits: 1, paid, credits_remaining: 99994 },
  });
  const fetchPayload = (paid: boolean, nested: boolean) => {
    const page = { url: 'https://example.com/page', title: 'Example', content: '# Example\n\nfetched ok' };
    const usageRow = { sku: 'fetch.live', amount: 1, credits: 1, paid, credits_remaining: 99994 };
    return nested ? { results: [{ ...page, usage: usageRow }] } : { results: [page], usage: usageRow };
  };
  try {
    clearProviderUsage('keenable');
    now = Date.UTC(2026, 11, 14, 12, 0, 0);
    let paidSearchSeen = false;
    session.responder = (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/usage') return jsonResponse(usage());
      if (path === '/v1/billing') return jsonResponse(keenableBilling());
      if (path === '/v1/search/public') return jsonResponse(searchPayload(false));
      if (path === '/v1/fetch/public' || path === '/v1/fetch') return jsonResponse(fetchPayload(false, false));
      if (path === '/v1/search') {
        const paid = !paidSearchSeen;
        paidSearchSeen = true;
        return jsonResponse(searchPayload(paid));
      }
      return unexpectedRequest();
    };
    await withEnv('C572_KEY', 'synthetic-keenable-paid-key', async () => {
      await withEnv('C572_KEY_2', 'synthetic-keenable-paid-key-2', async () => {
        const provider = keenableProviderFor('C572_KEY', 'https://api.keenable.ai/');
        const search = provider.search;
        const fetchPage = provider.fetch;
        assert(search !== undefined && fetchPage !== undefined, 'Keenable provider must expose search and fetch');
        let start = session.requests.length;
        const first = await search({ query: 'paid conflict first', maxResults: 5 });
        equal(first.sources.length, 1, 'the search carrying usage.paid=true must still return its successful result');
        let calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 the first search must use one keyed business request and two keyed probes', {
          keyed: 3,
          probes: 2,
          usage: 1,
          billing: 1,
          searchKeyed: 1,
        });
        start = session.requests.length;
        const second = await search({ query: 'paid conflict second', maxResults: 5 });
        equal(second.sources.length, 1, 'the later search must succeed anonymously after a paid response');
        calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 a paid response must seal every shared key candidate for later searches', {
          searchPublic: 1,
        });
        start = session.requests.length;
        const fetched = await fetchPage({ url: 'https://example.com/after-paid' });
        ok(String(fetched.body?.content ?? '').includes('fetched ok'), 'the fetch after a paid search must succeed anonymously');
        calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 a paid search must seal shared keys for fetch as well', {
          fetchPublic: 1,
        });
        process.env.C572_KEY = 'synthetic-keenable-rotated-key';
        const fresh = keenableProviderFor('C572_KEY', 'https://api.keenable.ai/');
        assert(fresh.search !== undefined, 'rotated Keenable provider must expose search');
        start = session.requests.length;
        const rotated = await fresh.search({ query: 'paid conflict rotated key', maxResults: 5 });
        equal(rotated.sources.length, 1, 'a fresh provider with a rotated key must still succeed anonymously');
        calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 a rotated key in a fresh provider must not reopen keyed requests', {
          searchPublic: 1,
        });
      });
    });
    clearProviderUsage('keenable');
    now = Date.UTC(2026, 11, 15, 12, 0, 0);
    let keyedFetchSeen = false;
    session.responder = (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/usage') return jsonResponse(usage());
      if (path === '/v1/billing') return jsonResponse(keenableBilling());
      if (path === '/v1/search' || path === '/v1/search/public') return jsonResponse(searchPayload(false));
      if (path === '/v1/fetch/public') return jsonResponse(fetchPayload(false, true));
      if (path === '/v1/fetch') {
        const paid = !keyedFetchSeen;
        keyedFetchSeen = true;
        return jsonResponse(fetchPayload(paid, true));
      }
      return unexpectedRequest();
    };
    await withEnv('C572_KEY', 'synthetic-keenable-fetch-key', async () => {
      await withEnv('C572_KEY_2', undefined, async () => {
        const provider = keenableProviderFor('C572_KEY');
        const fetchPage = provider.fetch;
        const search = provider.search;
        assert(fetchPage !== undefined && search !== undefined, 'Keenable provider must expose search and fetch');
        let start = session.requests.length;
        const fetched = await fetchPage({ url: 'https://example.com/nested-paid' });
        ok(
          String(fetched.body?.content ?? '').includes('fetched ok'),
          'the fetch whose page usage carries paid=true must return its successful result',
        );
        let calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 the first fetch must use one keyed business request', {
          keyed: 3,
          probes: 2,
          usage: 1,
          billing: 1,
          fetchKeyed: 1,
        });
        start = session.requests.length;
        const searched = await search({ query: 'after nested fetch paid', maxResults: 5 });
        equal(searched.sources.length, 1, 'a nested fetch paid response must leave search available anonymously');
        calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 a nested fetch paid response must seal shared keys for search', {
          searchPublic: 1,
        });
        start = session.requests.length;
        const fetchedAgain = await fetchPage({ url: 'https://example.com/after-nested-paid' });
        ok(
          String(fetchedAgain.body?.content ?? '').includes('fetched ok'),
          'the later fetch must succeed anonymously after a nested paid response',
        );
        calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 a nested fetch paid response must seal shared keys for later fetch', {
          fetchPublic: 1,
        });
      });
    });
    clearProviderUsage('keenable');
    now = Date.UTC(2026, 11, 16, 12, 0, 0);
    const keyA = 'synthetic-keenable-inflight-a';
    const keyB = 'synthetic-keenable-inflight-b';
    await withEnv('C572_INFLIGHT_A', keyA, async () => {
      await withEnv('C572_INFLIGHT_B', keyB, async () => {
        let delayedUsageStarted = false;
        let releaseUsage: (() => void) | undefined;
        let keyedSearchSeen = 0;
        session.responder = (url, init) => {
          const path = new URL(String(url)).pathname;
          const key = new Headers(init?.headers).get('x-api-key');
          if (path === '/v1/usage') {
            if (key === keyB) {
              delayedUsageStarted = true;
              return new Promise((resolve) => {
                releaseUsage = () => resolve(jsonResponse(usage()));
              });
            }
            return jsonResponse(usage());
          }
          if (path === '/v1/billing') return jsonResponse(keenableBilling());
          if (path === '/v1/search') {
            const paid = keyedSearchSeen === 0;
            keyedSearchSeen += 1;
            return jsonResponse(searchPayload(paid));
          }
          if (path === '/v1/search/public') return jsonResponse(searchPayload(false));
          return unexpectedRequest();
        };
        const providerA = keenableProviderFor('C572_INFLIGHT_A');
        const providerB = keenableProviderFor('C572_INFLIGHT_B');
        const searchA = providerA.search;
        const searchB = providerB.search;
        assert(searchA !== undefined && searchB !== undefined, 'in-flight Keenable providers must expose search');
        const startB = session.requests.length;
        const pendingB = searchB({ query: 'in flight delayed probe', maxResults: 5 });
        for (let spins = 0; spins < 10000 && !delayedUsageStarted; spins += 1) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        ok(delayedUsageStarted && releaseUsage !== undefined, 'the second in-flight search must wait on the delayed usage probe');
        const releaseDelayedUsage = releaseUsage;
        assert(releaseDelayedUsage !== undefined, 'the delayed usage probe must be releasable');
        const firstA = await searchA({ query: 'paid conflicts while second waits', maxResults: 5 });
        equal(firstA.sources.length, 1, 'the paid response call must still return its successful result');
        const conflictAt = session.requests.length;
        equal(keyedSearchSeen, 1, 'the paid response call must not be retried before the in-flight call settles');
        ok(
          session.requests
            .slice(startB, conflictAt)
            .some((request) => new URL(request.url).pathname === '/v1/usage' && request.headers.get('x-api-key') === keyB),
          'the delayed in-flight call must already have sent its usage probe before the paid conflict',
        );
        releaseDelayedUsage();
        const secondB = await pendingB;
        equal(secondB.sources.length, 1, 'the in-flight search must still resolve through the anonymous fallback');
        const postConflict = keenableCallsSince(session, conflictAt);
        assertKeenableLedger(postConflict, 'C572 an in-flight call must not send keyed requests after the paid conflict', {
          searchPublic: 1,
        });
        equal(keyedSearchSeen, 1, 'the paid conflict call itself must not be retried or rotated into another keyed search');
      });
    });
    clearProviderUsage('keenable');
    now = Date.UTC(2026, 11, 31, 23, 59, 0);
    let keyedSearches = 0;
    session.responder = (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/usage') return jsonResponse(usage());
      if (path === '/v1/billing') return jsonResponse(keenableBilling());
      if (path === '/v1/search/public') return jsonResponse(searchPayload(false));
      if (path === '/v1/search') {
        const paid = keyedSearches === 0;
        keyedSearches += 1;
        return jsonResponse(searchPayload(paid));
      }
      return unexpectedRequest();
    };
    await withEnv('C572_KEY', 'synthetic-keenable-month-key', async () => {
      await withEnv('C572_KEY_2', undefined, async () => {
        const provider = keenableProviderFor('C572_KEY');
        const search = provider.search;
        assert(search !== undefined, 'Keenable provider must expose search');
        let start = session.requests.length;
        const december = await search({ query: 'december paid conflict', maxResults: 5 });
        equal(december.sources.length, 1, 'the December search carrying paid=true must still return its successful result');
        equal(keyedSearches, 1, 'the December paid response must be the first keyed search');
        now = Date.UTC(2026, 11, 31, 23, 59, 30);
        start = session.requests.length;
        const stillDecember = await search({ query: 'still december anonymous', maxResults: 5 });
        equal(stillDecember.sources.length, 1, 'the rest of the UTC month must still succeed anonymously');
        let calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 the paid conflict must seal shared keys for the rest of the UTC month', {
          searchPublic: 1,
        });
        now = Date.UTC(2027, 0, 1, 0, 0, 1);
        start = session.requests.length;
        const january = await search({ query: 'january fresh verification', maxResults: 5 });
        equal(january.sources.length, 1, 'the new UTC month must still be able to search');
        calls = keenableCallsSince(session, start);
        assertKeenableLedger(calls, 'C572 the new UTC month must reprobe usage and billing then allow one keyed search', {
          keyed: 3,
          probes: 2,
          usage: 1,
          billing: 1,
          searchKeyed: 1,
        });
        equal(keyedSearches, 2, 'the new UTC month must use the key exactly once after verification');
      });
    });
  } finally {
    clearProviderUsage('keenable');
    session.responder = () => jsonResponse({});
    Date.now = originalNow;
  }
});

invariant('C575', async () => {
  const seed = (providerId: string, identity: string, bucket: string, period: string, remaining: number) =>
    recordQuotaObservation({
      providerId,
      identity,
      bucket,
      period,
      remaining,
      limit: remaining,
      used: 0,
      at: 0,
      observed: nextUsageObservation(),
      freeEligible: remaining > 0,
    });
  const reserve = (providerId: string, identity: string, bucket: string, period: string, now: number, ttlMs: number) =>
    reserveQuota({ providerId, identity, bucket, period, amount: 1, now, ttlMs });
  const bucketOf = (providerId: string, identity: string, bucket: string, period: string): QuotaBucketRecord => {
    const reading = readQuotaBucket(providerId, bucket, period, identity);
    assert(reading !== undefined, 'quota bucket must exist');
    return reading;
  };
  const providers: string[] = [];
  const fresh = (name: string) => {
    const providerId = `C575-${name}`;
    providers.push(providerId);
    clearProviderUsage(providerId);
    return providerId;
  };
  try {
    const identity = 'identity-a';
    const bucket = 'bucket';
    const period = '2026-12';

    const single = fresh('single');
    seed(single, identity, bucket, period, 1);
    const singleReservation = reserve(single, identity, bucket, period, 0, 100);
    assert(singleReservation !== undefined, 'C575 the first active reservation must be created');
    same(
      Object.keys(singleReservation).sort(),
      ['amount', 'bucket', 'createdAt', 'expiresAt', 'id', 'identity', 'period', 'providerId'],
      'C575 public reservation fields must remain unchanged and must not expose internal state',
    );
    equal(availableQuota(single, bucket, period, 99, identity), 0, 'C575 an active reservation must hold the unit before expiry');
    equal(
      reserve(single, identity, bucket, period, 100, 100),
      undefined,
      'C575 an expired active reservation must be conservatively settled before a new reserve, so the same balance is not reused',
    );
    const settledSingle = bucketOf(single, identity, bucket, period);
    equal(settledSingle.remaining, 0, 'C575 active expiry must deduct the original reservation once');
    equal(settledSingle.used, 1, 'C575 active expiry must increment used once');
    const observedSingle = settledSingle.observed;
    equal(
      availableQuota(single, bucket, period, 101, identity),
      0,
      'C575 repeated observation must not restore the conservatively spent unit',
    );
    commitQuotaReservation(singleReservation.id, 102);
    commitQuotaReservation(singleReservation.id, 103);
    releaseQuotaReservation(singleReservation.id);
    const afterLateSingleOps = bucketOf(single, identity, bucket, period);
    equal(afterLateSingleOps.remaining, 0, 'C575 late commit and release must not revive a settled reservation');
    equal(afterLateSingleOps.used, 1, 'C575 late commit must not deduct a settled reservation twice');
    equal(afterLateSingleOps.observed, observedSingle, 'C575 late operations on a settled reservation must not rewrite the bucket');

    const two = fresh('two');
    seed(two, identity, bucket, period, 2);
    const firstOfTwo = reserve(two, identity, bucket, period, 0, 100);
    const secondOfTwo = reserve(two, identity, bucket, period, 0, 100);
    assert(firstOfTwo !== undefined && secondOfTwo !== undefined, 'C575 both active reservations must be created');
    equal(
      availableQuota(two, bucket, period, 100, identity),
      0,
      'C575 availableQuota observing expiry must settle both active reservations',
    );
    const settledTwo = bucketOf(two, identity, bucket, period);
    equal(settledTwo.remaining, 0, 'C575 two expired active reservations must each settle once');
    equal(settledTwo.used, 2, 'C575 two expired active reservations must add two used units');
    commitQuotaReservation(firstOfTwo.id, 101);
    commitQuotaReservation(secondOfTwo.id, 102);
    const afterLateTwo = bucketOf(two, identity, bucket, period);
    equal(afterLateTwo.remaining, 0, 'C575 late commits must not deduct two already settled reservations again');
    equal(afterLateTwo.used, 2, 'C575 repeated commit on settled reservations must be idempotent');

    const released = fresh('released');
    seed(released, identity, bucket, period, 1);
    const expiredRelease = reserve(released, identity, bucket, period, 0, 100);
    assert(expiredRelease !== undefined, 'C575 the release case must reserve first');
    releaseQuotaReservation(expiredRelease.id);
    equal(
      bucketOf(released, identity, bucket, period).remaining,
      1,
      'C575 explicit release of an expired active reservation must not trigger passive settlement',
    );
    equal(
      availableQuota(released, bucket, period, 101, identity),
      1,
      'C575 a released expired reservation must not settle on a later observation',
    );

    const quarantined = fresh('quarantined');
    seed(quarantined, identity, bucket, period, 1);
    const quarantinedReservation = reserve(quarantined, identity, bucket, period, 0, 100);
    assert(quarantinedReservation !== undefined, 'C575 the quarantine case must reserve first');
    quarantineQuotaReservation(quarantinedReservation.id, 500);
    equal(quotaCooldownUntil(quarantined, bucket, period, identity), 500, 'C575 explicit quarantine must retain the cooldown');
    equal(
      bucketOf(quarantined, identity, bucket, period).remaining,
      1,
      'C575 explicit quarantine must not settle the expired active reservation',
    );
    equal(
      availableQuota(quarantined, bucket, period, 101, identity),
      0,
      'C575 a quarantined reservation must keep occupancy until quarantine expiry',
    );
    equal(availableQuota(quarantined, bucket, period, 500, identity), 1, 'C575 quarantine expiry must release the unsettled reservation');
    const afterQuarantineExpiry = bucketOf(quarantined, identity, bucket, period);
    equal(afterQuarantineExpiry.remaining, 1, 'C575 quarantine expiry must not deduct the bucket');
    equal(afterQuarantineExpiry.used, 0, 'C575 quarantine expiry must not increment used');

    const quarantinedReleased = fresh('quarantined-released');
    seed(quarantinedReleased, identity, bucket, period, 1);
    const releasedAfterQuarantine = reserve(quarantinedReleased, identity, bucket, period, 0, 100);
    assert(releasedAfterQuarantine !== undefined, 'C575 the quarantined release case must reserve first');
    quarantineQuotaReservation(releasedAfterQuarantine.id, 500);
    releaseQuotaReservation(releasedAfterQuarantine.id);
    equal(
      availableQuota(quarantinedReleased, bucket, period, 101, identity),
      1,
      'C575 explicit release must delete a quarantined reservation without deduction',
    );

    const quarantinedCommitted = fresh('quarantined-committed');
    seed(quarantinedCommitted, identity, bucket, period, 1);
    const committedAfterQuarantine = reserve(quarantinedCommitted, identity, bucket, period, 0, 100);
    assert(committedAfterQuarantine !== undefined, 'C575 the quarantined commit case must reserve first');
    quarantineQuotaReservation(committedAfterQuarantine.id, 500);
    commitQuotaReservation(committedAfterQuarantine.id, 50);
    const afterQuarantinedCommit = bucketOf(quarantinedCommitted, identity, bucket, period);
    equal(afterQuarantinedCommit.remaining, 0, 'C575 commit on a quarantined reservation must settle it once');
    equal(afterQuarantinedCommit.used, 1, 'C575 commit on a quarantined reservation must increment used once');
    releaseQuotaReservation(committedAfterQuarantine.id);
    quarantineQuotaReservation(committedAfterQuarantine.id, 700);
    const afterSettledQuarantine = bucketOf(quarantinedCommitted, identity, bucket, period);
    equal(afterSettledQuarantine.remaining, 0, 'C575 late quarantine must not roll back a settled consumption');
    equal(afterSettledQuarantine.used, 1, 'C575 late quarantine must not change a settled usage count');
    equal(
      quotaCooldownUntil(quarantinedCommitted, bucket, period, identity),
      700,
      'C575 late quarantine of a settled record must still retain cooldown',
    );
    equal(
      availableQuota(quarantinedCommitted, bucket, period, 1_800_600, identity),
      0,
      'C575 a state observation after the retention window must prune the settled tombstone',
    );
    quarantineQuotaReservation(committedAfterQuarantine.id, 900);
    equal(
      quotaCooldownUntil(quarantinedCommitted, bucket, period, identity),
      700,
      'C575 late quarantine must not extend the settled tombstone retention window',
    );

    const crossPeriod = fresh('cross-period');
    const oldPeriod = '2026-12-15';
    const newPeriod = '2026-12-16';
    seed(crossPeriod, identity, bucket, oldPeriod, 1);
    seed(crossPeriod, identity, bucket, newPeriod, 1);
    const oldReservation = reserve(crossPeriod, identity, bucket, oldPeriod, 0, 100);
    assert(oldReservation !== undefined, 'C575 the cross-period case must reserve in the old period');
    equal(
      availableQuota(crossPeriod, bucket, newPeriod, 101, identity),
      1,
      'C575 a new-period observation must leave the new period available',
    );
    const afterOldPeriod = bucketOf(crossPeriod, identity, bucket, oldPeriod);
    const afterNewPeriod = bucketOf(crossPeriod, identity, bucket, newPeriod);
    equal(afterOldPeriod.remaining, 0, 'C575 expired active settlement must charge the original period');
    equal(afterOldPeriod.used, 1, 'C575 expired active settlement must increment used in the original period');
    equal(afterNewPeriod.remaining, 1, 'C575 expired active settlement must not charge the new period');
    equal(afterNewPeriod.used, 0, 'C575 expired active settlement must not increment used in the new period');

    const shared = fresh('shared');
    const baseURL = 'https://developer.zhihu.com';
    const sharedA = quotaIdentityFor('zhihu', baseURL, 'C575-key-a');
    const sharedB = quotaIdentityFor('zhihu', baseURL, 'C575-key-b');
    seed(shared, sharedA, bucket, period, 2);
    seed(shared, sharedB, bucket, period, 2);
    const sharedReservation = reserve(shared, sharedA, bucket, period, 0, 100);
    assert(sharedReservation !== undefined, 'C575 the shared ledger case must reserve for the first key');
    equal(
      availableQuota(shared, bucket, period, 100, sharedB),
      1,
      'C575 shared spent must increase once when the first active reservation expires',
    );
    commitQuotaReservation(sharedReservation.id, 101);
    commitQuotaReservation(sharedReservation.id, 102);
    equal(availableQuota(shared, bucket, period, 103, sharedB), 1, 'C575 late commits must not increase shared spent again');
    ok(
      reserve(shared, sharedB, bucket, period, 103, 100) !== undefined,
      'C575 the remaining shared unit must still be reservable by the other key',
    );

    const cache = fresh('cache');
    const cacheIdentity = `${cache}|https://example.invalid|fingerprint`;
    seed(cache, cacheIdentity, bucket, period, 1);
    recordQuotaReading(cacheIdentity, { stale: true }, 0);
    const cachedReading = readQuotaReading(cacheIdentity, 50, 60_000) as { stale?: boolean } | undefined;
    equal(cachedReading?.stale, true, 'C575 the cache must be primed before expiry settlement');
    const cacheReservation = reserve(cache, cacheIdentity, bucket, period, 0, 100);
    assert(cacheReservation !== undefined, 'C575 the cache case must reserve first');
    equal(
      availableQuota(cache, bucket, period, 100, cacheIdentity),
      0,
      'C575 availableQuota must observe and settle the expired active reservation',
    );
    equal(
      readQuotaReading(cacheIdentity, 100, 60_000),
      undefined,
      'C575 automatic expiry settlement must invalidate cache like a normal commit',
    );

    const tombstone = fresh('tombstone');
    seed(tombstone, identity, bucket, period, 1);
    const tombstoneReservation = reserve(tombstone, identity, bucket, period, 0, 100);
    assert(tombstoneReservation !== undefined, 'C575 the tombstone case must reserve first');
    equal(availableQuota(tombstone, bucket, period, 100, identity), 0, 'C575 the tombstone case must settle on expiry');
    const farFuture = 100 + 2 * 60 * 60_000;
    equal(
      availableQuota(tombstone, bucket, period, farFuture, identity),
      0,
      'C575 a far-future observation must not restore the settled unit',
    );
    commitQuotaReservation(tombstoneReservation.id, farFuture + 1);
    releaseQuotaReservation(tombstoneReservation.id);
    const afterFarFuture = bucketOf(tombstone, identity, bucket, period);
    equal(afterFarFuture.remaining, 0, 'C575 late commit after tombstone cleanup must not deduct again');
    equal(afterFarFuture.used, 1, 'C575 late commit after tombstone cleanup must keep the single deduction');
  } finally {
    for (const providerId of providers) clearProviderUsage(providerId);
  }
});

invariant('C576', async (session) => {
  const now = 1_800_000_000_000;
  const key = 'C576-zhihu-key';
  const success = {
    Data: [
      { APIID: 'global_search', RemainingQuota: 10, TotalQuota: 10, TotalUsed: 0 },
      { APIID: 'zhihu_search', RemainingQuota: 10, TotalQuota: 10, TotalUsed: 0 },
    ],
  };
  const tavilyKey = 'C576-tavily-key';
  const tavilySuccess = {
    key: { usage: 0, limit: 100 },
    account: {
      current_plan: 'free',
      plan_usage: 0,
      plan_limit: 100,
      paygo_enabled: false,
      paygo_limit: 0,
      paygo_usage: 0,
    },
  };
  const tavilySettings = () =>
    resolveSettings({
      tavilyEnabled: true,
      tavilyApiKeyEnv: 'C576_TAVILY_KEY',
      tavilyBaseURL: TAVILY_OFFICIAL_BASE_URL,
      tavilySearchEnabled: true,
      tavilyFetchEnabled: true,
      requestTimeoutMs: 5_000,
    });
  const tavilyReference = quotaSlotRef('C576_TAVILY_KEY', 1);
  const tavilyToken = mintTavilyConfirmationToken(tavilyKey, 1, tavilyReference);
  const tavilyValues = new Map([
    [tavilyReference, tavilyKey],
    [tavilyConfirmationRef(1), tavilyToken],
  ]);
  const tavilyResolveDetailed = async (reference: string | undefined) => {
    const value = reference === undefined ? undefined : tavilyValues.get(reference);
    return value === undefined ? undefined : { value, source: 'file' };
  };
  const waitForCalls = async (calls: DeferredCall[], count: number): Promise<boolean> => {
    for (let spin = 0; spin < 100 && calls.length < count; spin += 1) await flush();
    return calls.length >= count;
  };
  const respondKeenable = async (calls: DeferredCall[], start: number): Promise<boolean> => {
    if (!(await waitForCalls(calls, start + 1))) return false;
    calls[start].respond(keenableUsage(1_000, now));
    if (!(await waitForCalls(calls, start + 2))) return false;
    calls[start + 1].respond(keenableBilling());
    return true;
  };
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const capture = async <T>(run: () => Promise<T>): Promise<Outcome<T>> => {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const deferredGroups: DeferredCall[][] = [];
  const deferredFetch = (): DeferredCall[] => {
    const calls: DeferredCall[] = [];
    deferredGroups.push(calls);
    session.responder = (url, init = {}) => {
      const signal = init?.signal;
      return new Promise<Response>((resolve, reject) => {
        const entry = { url: String(url), signal, aborted: false, settled: false } as DeferredCall;
        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        const finish = (action: () => void) => {
          if (entry.settled) return;
          entry.settled = true;
          cleanup();
          action();
        };
        const onAbort = () => {
          entry.aborted = true;
          finish(() => reject(signal?.reason ?? new DOMException('aborted', 'AbortError')));
        };
        entry.respond = (body, status = 200) => {
          finish(() => resolve(jsonResponse(body, status)));
        };
        entry.fail = (error) => {
          finish(() => reject(error));
        };
        calls.push(entry);
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    };
    return calls;
  };
  const deferredFetchIgnoringAbort = (): DeferredCall[] => {
    const calls: DeferredCall[] = [];
    deferredGroups.push(calls);
    session.responder = (url, init = {}) => {
      const signal = init?.signal;
      return new Promise<Response>((resolve, reject) => {
        const entry = { url: String(url), signal, aborted: false, settled: false } as DeferredCall;
        const finish = (action: () => void) => {
          if (entry.settled) return;
          entry.settled = true;
          signal?.removeEventListener('abort', onAbort);
          action();
        };
        const onAbort = () => {
          entry.aborted = true;
        };
        entry.respond = (body, status = 200) => {
          finish(() => resolve(jsonResponse(body, status)));
        };
        entry.fail = (error) => {
          finish(() => reject(error));
        };
        calls.push(entry);
        if (signal?.aborted) entry.aborted = true;
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    };
    return calls;
  };
  const preflight = () => createZhihuKeyPreflight({ settings: zhihuQuotaSettings, clock: () => now });
  const invoke = (instance: ReturnType<typeof createZhihuKeyPreflight>, signal: AbortSignal) =>
    instance.beforeKey('zhihu', key, 'search', [{ query: 'C576' }, signal]);
  const createCancelHarness = <Preflight>(provider: CancelHarnessOptions<Preflight>) => {
    const { usage, createPreflight, invoke: invokeProvider, respond, reasons } = provider;
    const createPair = async () => {
      clearProviderUsage(usage);
      const calls = deferredFetch();
      const preflight = createPreflight();
      const leaderController = new AbortController();
      const followerController = new AbortController();
      const leaderPromise = capture(() => invokeProvider(preflight, leaderController.signal));
      await waitForCalls(calls, 1);
      const followerPromise = capture(() => invokeProvider(preflight, followerController.signal));
      await flush();
      return { calls, preflight, leaderController, followerController, leaderPromise, followerPromise };
    };
    return {
      async leaderCancelled() {
        const pair = await createPair();
        const leaderReason = new DOMException(reasons.leader, 'AbortError');
        pair.leaderController.abort(leaderReason);
        const leaderOutcome = await pair.leaderPromise;
        const responded = await respond(pair.calls, 0);
        return { calls: pair.calls, leaderReason, leaderOutcome, followerPromise: pair.followerPromise, responded };
      },
      async followerCancelled() {
        const pair = await createPair();
        const followerReason = new DOMException(reasons.follower, 'AbortError');
        pair.followerController.abort(followerReason);
        const cancelledRace = await Promise.race<RaceOutcome<KeyPreflightHandle | null>>([
          pair.followerPromise.then((outcome) => ({ settled: true as const, outcome })),
          new Promise<{ settled: false }>((resolve) => setImmediate(() => resolve({ settled: false }))),
        ]);
        const responded = await respond(pair.calls, 0);
        return { calls: pair.calls, followerReason, cancelledRace, continuingPromise: pair.leaderPromise, responded };
      },
      async allCancelled() {
        clearProviderUsage(usage);
        const calls = deferredFetch();
        const preflight = createPreflight();
        const firstController = new AbortController();
        const secondController = new AbortController();
        const firstPromise = capture(() => invokeProvider(preflight, firstController.signal));
        await waitForCalls(calls, 1);
        const secondPromise = capture(() => invokeProvider(preflight, secondController.signal));
        await flush();
        firstController.abort(new DOMException(reasons.first, 'AbortError'));
        secondController.abort(new DOMException(reasons.second, 'AbortError'));
        await Promise.all([firstPromise, secondPromise]);
        await flush();
        return {
          calls,
          startFresh: async () => {
            const nextPromise = capture(() => invokeProvider(preflight, new AbortController().signal));
            await waitForCalls(calls, 2);
            return { nextPromise, respondNext: () => respond(calls, 1) };
          },
        };
      },
      async upstreamFailure() {
        clearProviderUsage(usage);
        const calls = deferredFetch();
        const preflight = createPreflight();
        const failedPromise = capture(() => invokeProvider(preflight, new AbortController().signal));
        await waitForCalls(calls, 1);
        calls[0].fail(new Error(reasons.failure));
        const failedOutcome = await failedPromise;
        const cooledPromise = capture(() => invokeProvider(preflight, new AbortController().signal));
        await flush();
        return { calls, failedOutcome, cooledPromise };
      },
    };
  };
  const zhihuHarness = createCancelHarness({
    usage: 'zhihu',
    createPreflight: preflight,
    invoke,
    respond: (calls, start) => {
      const entry = calls[start];
      entry?.respond(success);
      return entry !== undefined;
    },
    reasons: {
      leader: 'C576 leader cancelled',
      follower: 'C576 follower cancelled',
      first: 'C576 first cancelled',
      second: 'C576 second cancelled',
      failure: 'C576 zhihu upstream failure',
    },
  });
  const keenableHarness = createCancelHarness({
    usage: 'keenable',
    createPreflight: () => createKeenableKeyPreflight({ settings: keenablePreflightSettings(), clock: () => now }),
    invoke: (instance, signal) => instance.beforeKey('C576-keenable-key', 'search', [{ query: 'C576', maxResults: 10 }, signal]),
    respond: respondKeenable,
    reasons: {
      leader: 'C576 keenable leader cancelled',
      follower: 'C576 keenable follower cancelled',
      first: 'C576 keenable first cancelled',
      second: 'C576 keenable second cancelled',
      failure: 'C576 keenable upstream failure',
    },
  });
  const tavilyHarness = createCancelHarness({
    usage: 'tavily',
    createPreflight: () => createTavilyKeyPreflight({ settings: tavilySettings, clock: () => now, resolveDetailed: tavilyResolveDetailed }),
    invoke: (instance, signal) => instance.beforeKey(tavilyKey, 'search', [{ query: 'C576', maxResults: 1 }, signal]),
    respond: (calls, start) => {
      const entry = calls[start];
      entry?.respond(tavilySuccess);
      return entry !== undefined;
    },
    reasons: {
      leader: 'C576 tavily leader cancelled',
      follower: 'C576 tavily follower cancelled',
      first: 'C576 tavily first cancelled',
      second: 'C576 tavily second cancelled',
      failure: 'C576 tavily upstream failure',
    },
  });
  try {
    clearProviderUsage('zhihu');
    const alreadyAbortedCalls = deferredFetch();
    const alreadyAbortedReason = new DOMException('C576 already aborted', 'AbortError');
    const alreadyAbortedController = new AbortController();
    alreadyAbortedController.abort(alreadyAbortedReason);
    const alreadyAbortedOutcome = await capture(() => invoke(preflight(), alreadyAbortedController.signal));
    ok(
      alreadyAbortedOutcome.ok === false && alreadyAbortedOutcome.error === alreadyAbortedReason,
      'C576 an already-aborted caller must exit with its own reason',
    );
    equal(alreadyAbortedCalls.length, 0, 'C576 an already-aborted caller must not send a request');

    const leader = await zhihuHarness.leaderCancelled();
    ok(
      leader.leaderOutcome.ok === false && leader.leaderOutcome.error === leader.leaderReason,
      'C576 leader cancellation must exit with its own reason',
    );
    equal(leader.calls[0]?.aborted, false, 'C576 leader cancellation must not abort the shared probe');
    const followerOutcome = await leader.followerPromise;
    const followerHandle = requirePreflightHandle(followerOutcome, 'C576 an uncancelled follower must finish after leader cancellation');
    followerHandle.release(followerHandle.token);
    equal(leader.calls.length, 1, 'C576 leader and follower must share one probe');

    const followerCancel = await zhihuHarness.followerCancelled();
    ok(
      followerCancel.cancelledRace.settled &&
        followerCancel.cancelledRace.outcome.ok === false &&
        followerCancel.cancelledRace.outcome.error === followerCancel.followerReason,
      'C576 a cancelled follower must exit promptly with its own reason',
    );
    equal(followerCancel.calls[0]?.aborted, false, 'C576 follower cancellation must not abort the shared probe');
    const continuingOutcome = await followerCancel.continuingPromise;
    const continuingHandle = requirePreflightHandle(continuingOutcome, 'C576 the leader must finish after follower cancellation');
    continuingHandle.release(continuingHandle.token);
    equal(followerCancel.calls.length, 1, 'C576 follower cancellation must keep the single shared probe');

    const allCancel = await zhihuHarness.allCancelled();
    equal(allCancel.calls[0]?.aborted, true, 'C576 cancelling every waiter must abort the abandoned probe');
    const fresh = await allCancel.startFresh();
    equal(allCancel.calls.length, 2, 'C576 a new request must start fresh work after all waiters cancel');
    await fresh.respondNext();
    const nextOutcome = await fresh.nextPromise;
    const nextHandle = requirePreflightHandle(nextOutcome, 'C576 the fresh probe after full cancellation must succeed');
    nextHandle.release(nextHandle.token);

    clearProviderUsage('zhihu');
    const lingeringCalls = deferredFetchIgnoringAbort();
    const lingeringPreflight = preflight();
    const lingeringController = new AbortController();
    const lingeringReason = new DOMException('C576 lingering leader cancelled', 'AbortError');
    const lingeringPromise = capture(() => invoke(lingeringPreflight, lingeringController.signal));
    await flush();
    lingeringController.abort(lingeringReason);
    const lingeringOutcome = await lingeringPromise;
    ok(
      lingeringOutcome.ok === false && lingeringOutcome.error === lingeringReason,
      'C576 a waiter on a lingering probe must exit with its own reason',
    );
    equal(lingeringCalls[0]?.aborted, true, 'C576 cancelling the only waiter must abort the lingering probe controller');
    const lingeringNextPromise = capture(() => invoke(lingeringPreflight, new AbortController().signal));
    await flush();
    await flush();
    equal(lingeringCalls.length, 2, 'C576 a new request must start fresh work before an abandoned fetch that ignores abort settles');
    lingeringCalls[1].respond(success);
    const lingeringNextOutcome = await lingeringNextPromise;
    const lingeringNextHandle = requirePreflightHandle(
      lingeringNextOutcome,
      'C576 the fresh probe beside a lingering abandoned fetch must succeed',
    );
    lingeringNextHandle.release(lingeringNextHandle.token);
    lingeringCalls[0].respond(success);
    await flush();

    const failed = await zhihuHarness.upstreamFailure();
    const failedOutcome = failed.failedOutcome;
    ok(failedOutcome.ok && failedOutcome.value === null, 'C576 a real upstream failure must keep the null refusal shape');
    equal(failed.calls.length, 1, 'C576 a real upstream failure must still apply the cooldown');
    const cooledOutcome = await failed.cooledPromise;
    ok(cooledOutcome.ok && cooledOutcome.value === null, 'C576 a cooled request must still return null');

    const keenableLeader = await keenableHarness.leaderCancelled();
    ok(
      keenableLeader.leaderOutcome.ok === false && keenableLeader.leaderOutcome.error === keenableLeader.leaderReason,
      'C576 Keenable leader cancellation must exit with its own reason',
    );
    equal(keenableLeader.calls[0]?.aborted, false, 'C576 Keenable leader cancellation must not abort the shared probe');
    ok(keenableLeader.responded, 'C576 Keenable leader cancellation must allow usage and billing to finish');
    ok(
      keenableLeader.calls[0].url.includes('/v1/usage') && keenableLeader.calls[1].url.includes('/v1/billing'),
      'C576 Keenable must keep usage before billing',
    );
    const keenableFollowerOutcome = await keenableLeader.followerPromise;
    ok(
      keenableFollowerOutcome.ok && keenableFollowerOutcome.value !== null,
      'C576 an uncancelled Keenable follower must finish after leader cancellation',
    );
    if (keenableFollowerOutcome.ok && keenableFollowerOutcome.value !== null) {
      keenableFollowerOutcome.value.release(keenableFollowerOutcome.value.token);
    }
    equal(keenableLeader.calls.length, 2, 'C576 Keenable leader and follower must share one usage and billing probe');

    const keenableFollowerCancel = await keenableHarness.followerCancelled();
    ok(
      keenableFollowerCancel.cancelledRace.settled &&
        keenableFollowerCancel.cancelledRace.outcome.ok === false &&
        keenableFollowerCancel.cancelledRace.outcome.error === keenableFollowerCancel.followerReason,
      'C576 a cancelled Keenable follower must exit promptly with its own reason',
    );
    equal(keenableFollowerCancel.calls[0]?.aborted, false, 'C576 Keenable follower cancellation must not abort the shared probe');
    ok(keenableFollowerCancel.responded, 'C576 Keenable follower cancellation must keep usage and billing running');
    const keenableContinuingOutcome = await keenableFollowerCancel.continuingPromise;
    ok(
      keenableContinuingOutcome.ok && keenableContinuingOutcome.value !== null,
      'C576 the Keenable leader must finish after follower cancellation',
    );
    if (keenableContinuingOutcome.ok && keenableContinuingOutcome.value !== null) {
      keenableContinuingOutcome.value.release(keenableContinuingOutcome.value.token);
    }
    equal(keenableFollowerCancel.calls.length, 2, 'C576 Keenable follower cancellation must keep the single shared probe');

    const keenableAllCancel = await keenableHarness.allCancelled();
    equal(keenableAllCancel.calls[0]?.aborted, true, 'C576 cancelling every Keenable waiter must abort the abandoned probe');
    const keenableFresh = await keenableAllCancel.startFresh();
    equal(
      keenableAllCancel.calls.length,
      2,
      'C576 a new Keenable request must start fresh work after all waiters cancel without failure or shared quota cooldown',
    );
    ok(await keenableFresh.respondNext(), 'C576 Keenable fresh probe must complete usage and billing');
    const keenableNextOutcome = await keenableFresh.nextPromise;
    ok(keenableNextOutcome.ok && keenableNextOutcome.value !== null, 'C576 the fresh Keenable probe after full cancellation must succeed');
    if (keenableNextOutcome.ok && keenableNextOutcome.value !== null) {
      keenableNextOutcome.value.release(keenableNextOutcome.value.token);
    }

    const keenableFailed = await keenableHarness.upstreamFailure();
    ok(
      keenableFailed.failedOutcome.ok && keenableFailed.failedOutcome.value === null,
      'C576 a real Keenable upstream failure must keep the null refusal shape',
    );
    equal(keenableFailed.calls.length, 1, 'C576 a real Keenable upstream failure must still apply the cooldown');
    const keenableCooledOutcome = await keenableFailed.cooledPromise;
    ok(keenableCooledOutcome.ok && keenableCooledOutcome.value === null, 'C576 a cooled Keenable request must still return null');

    const tavilyLeader = await tavilyHarness.leaderCancelled();
    ok(
      tavilyLeader.leaderOutcome.ok === false && tavilyLeader.leaderOutcome.error === tavilyLeader.leaderReason,
      'C576 Tavily leader cancellation must exit with its own reason',
    );
    equal(tavilyLeader.calls[0]?.aborted, false, 'C576 Tavily leader cancellation must not abort the shared probe');
    const tavilyFollowerOutcome = await tavilyLeader.followerPromise;
    ok(
      tavilyFollowerOutcome.ok && tavilyFollowerOutcome.value !== null,
      'C576 an uncancelled Tavily follower must finish after leader cancellation',
    );
    if (tavilyFollowerOutcome.ok && tavilyFollowerOutcome.value !== null) {
      tavilyFollowerOutcome.value.release(tavilyFollowerOutcome.value.token);
    }
    equal(tavilyLeader.calls.length, 1, 'C576 Tavily leader and follower must share one probe');

    const tavilyFollowerCancel = await tavilyHarness.followerCancelled();
    ok(
      tavilyFollowerCancel.cancelledRace.settled &&
        tavilyFollowerCancel.cancelledRace.outcome.ok === false &&
        tavilyFollowerCancel.cancelledRace.outcome.error === tavilyFollowerCancel.followerReason,
      'C576 a cancelled Tavily follower must exit promptly with its own reason',
    );
    equal(tavilyFollowerCancel.calls[0]?.aborted, false, 'C576 Tavily follower cancellation must not abort the shared probe');
    const tavilyContinuingOutcome = await tavilyFollowerCancel.continuingPromise;
    ok(
      tavilyContinuingOutcome.ok && tavilyContinuingOutcome.value !== null,
      'C576 the Tavily leader must finish after follower cancellation',
    );
    if (tavilyContinuingOutcome.ok && tavilyContinuingOutcome.value !== null) {
      tavilyContinuingOutcome.value.release(tavilyContinuingOutcome.value.token);
    }
    equal(tavilyFollowerCancel.calls.length, 1, 'C576 Tavily follower cancellation must keep the single shared probe');

    const tavilyAllCancel = await tavilyHarness.allCancelled();
    equal(tavilyAllCancel.calls[0]?.aborted, true, 'C576 cancelling every Tavily waiter must abort the abandoned probe');
    const tavilyFresh = await tavilyAllCancel.startFresh();
    equal(tavilyAllCancel.calls.length, 2, 'C576 a new Tavily request must start fresh work after all waiters cancel');
    await tavilyFresh.respondNext();
    const tavilyNextOutcome = await tavilyFresh.nextPromise;
    ok(tavilyNextOutcome.ok && tavilyNextOutcome.value !== null, 'C576 the fresh Tavily probe after full cancellation must succeed');
    if (tavilyNextOutcome.ok && tavilyNextOutcome.value !== null) {
      tavilyNextOutcome.value.release(tavilyNextOutcome.value.token);
    }

    const tavilyFailed = await tavilyHarness.upstreamFailure();
    ok(
      tavilyFailed.failedOutcome.ok && tavilyFailed.failedOutcome.value === null,
      'C576 a real Tavily upstream failure must keep the null refusal shape',
    );
    equal(tavilyFailed.calls.length, 1, 'C576 a real Tavily upstream failure must still apply the cooldown');
    const tavilyCooledOutcome = await tavilyFailed.cooledPromise;
    ok(tavilyCooledOutcome.ok && tavilyCooledOutcome.value === null, 'C576 a cooled Tavily request must still return null');
  } finally {
    for (let round = 0; round < 4; round += 1) {
      for (const calls of deferredGroups) {
        for (const entry of calls) entry.respond({});
      }
      await flush();
    }
    clearProviderUsage('zhihu');
    clearProviderUsage('keenable');
    clearProviderUsage('tavily');
    session.responder = () => jsonResponse({});
  }
});

invariant('C577', async (session) => {
  const oldNow = Date.UTC(2026, 11, 31, 15, 59, 59);
  const newNow = Date.UTC(2026, 11, 31, 16, 0, 1);
  const oldPeriod = beijingDayKey(oldNow).slice(0, 7);
  const newPeriod = beijingDayKey(newNow).slice(0, 7);
  const key = 'C577-tavily-key';
  const baseReference = 'C577_TAVILY_KEY';
  const reference = quotaSlotRef(baseReference, 1);
  const token = mintTavilyConfirmationToken(key, 1, reference);
  const values = new Map([
    [reference, key],
    [tavilyConfirmationRef(1), token],
  ]);
  const resolveDetailed = async (name: string | undefined) => {
    const value = name === undefined ? undefined : values.get(name);
    return value === undefined ? undefined : { value, source: 'file' };
  };
  const settings = () =>
    resolveSettings({
      tavilyEnabled: true,
      tavilyApiKeyEnv: baseReference,
      tavilyBaseURL: TAVILY_OFFICIAL_BASE_URL,
      tavilySearchEnabled: true,
      tavilyFetchEnabled: true,
      requestTimeoutMs: 5_000,
    });
  const payload = (limit: number) => ({
    key: { usage: 0, limit: 100 },
    account: {
      current_plan: 'free',
      plan_usage: 0,
      plan_limit: limit,
      paygo_enabled: false,
      paygo_limit: 0,
      paygo_usage: 0,
    },
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const capture = async <T>(run: () => Promise<T>): Promise<Outcome<T>> => {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const calls: DeferredCall[] = [];
  session.responder = (url) =>
    new Promise((resolve, reject) => {
      const entry = { url: String(url), settled: false } as DeferredCall;
      entry.respond = (body) => {
        if (entry.settled) return;
        entry.settled = true;
        resolve(jsonResponse(body));
      };
      entry.fail = (error) => {
        if (entry.settled) return;
        entry.settled = true;
        reject(error);
      };
      calls.push(entry);
    });
  const waitForCalls = async (count: number) => {
    for (let spin = 0; spin < 200 && calls.length < count; spin += 1) await flush();
    return calls.length >= count;
  };
  const clock = { value: oldNow };
  const preflight = createTavilyKeyPreflight({
    settings,
    clock: () => clock.value,
    resolveDetailed,
  });
  const invoke = (signal: AbortSignal) => preflight.beforeKey(key, 'search', [{ query: 'C577', maxResults: 1 }, signal]);
  const identity = quotaIdentityFor('tavily', TAVILY_OFFICIAL_BASE_URL, key);
  try {
    clearProviderUsage('tavily');
    const oldController = new AbortController();
    const oldPromise = capture(() => invoke(oldController.signal));
    ok(await waitForCalls(1), 'C577 the old-month request must start a usage probe');
    equal(calls.length, 1, 'C577 the old-month request must issue one usage probe');
    equal(new URL(calls[0].url).pathname, '/usage', 'C577 the old-month probe must be a usage request');

    clock.value = newNow;
    const newController = new AbortController();
    const newPromise = capture(() => invoke(newController.signal));
    await waitForCalls(2);
    equal(calls.length, 2, 'C577 the new-month request must start its own usage probe instead of joining the old-month work');
    equal(new URL(calls[1].url).pathname, '/usage', 'C577 the new-month request must issue its own usage request');

    calls[1].respond(payload(20));
    const newOutcome = await newPromise;
    ok(
      newOutcome.ok && newOutcome.value !== null,
      'C577 the new-month request must complete from its own observation before the old-month probe resolves',
    );
    newOutcome.value.commit(newOutcome.value.token);
    const newMonthAfterNew = readQuotaBucket('tavily', 'account', newPeriod, identity);
    equal(newMonthAfterNew?.remaining, 19, 'C577 the new-month observation must be the only new-month write');
    equal(newMonthAfterNew?.used, 1, 'C577 the new-month request must consume one new-month unit');
    equal(
      readQuotaBucket('tavily', 'account', oldPeriod, identity),
      undefined,
      'C577 the new-month probe must not write the old-month bucket',
    );

    calls[0].respond(payload(100));
    const oldOutcome = await oldPromise;
    ok(
      oldOutcome.ok && oldOutcome.value !== null,
      'C577 the old-month request must keep its existing initiated-month authorization semantics',
    );
    oldOutcome.value.commit(oldOutcome.value.token);
    const oldMonthAfterOld = readQuotaBucket('tavily', 'account', oldPeriod, identity);
    const newMonthAfterOld = readQuotaBucket('tavily', 'account', newPeriod, identity);
    equal(oldMonthAfterOld?.remaining, 99, 'C577 the late old-month result must write the old-month bucket');
    equal(oldMonthAfterOld?.used, 1, 'C577 the old-month request must consume one old-month unit');
    equal(newMonthAfterOld?.remaining, 19, 'C577 the late old-month result must not overwrite the new-month bucket');
    equal(newMonthAfterOld?.used, 1, 'C577 the late old-month result must not authorize or consume the new-month bucket');
  } finally {
    for (const entry of calls) entry.respond(payload(1));
    await flush();
    clearProviderUsage('tavily');
    session.responder = () => jsonResponse({});
  }
});

invariant('C578', async (session) => {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const providerId = 'tavily';
  const bucket = 'account';
  const period = beijingDayKey(now).slice(0, 7);
  const baseReference = 'C578_TAVILY_KEY';
  const credential = 'C578-synthetic-key';
  const otherCredential = 'C578-credential-b';
  const replacementCredential = 'C578-credential-new';
  const firecrawlCredential = 'C578-firecrawl-credential';
  const firecrawlReference = 'C578_FIRECRAWL_KEY';
  const identity = quotaIdentityFor(providerId, TAVILY_OFFICIAL_BASE_URL, credential);
  const slotKeys = new Map([
    [quotaSlotRef(baseReference, 1), credential],
    [quotaSlotRef(baseReference, 2), otherCredential],
    [quotaSlotRef(firecrawlReference, 1), firecrawlCredential],
  ]);
  const settings = () =>
    resolveSettings({
      tavilyEnabled: true,
      tavilyApiKeyEnv: baseReference,
      tavilyBaseURL: TAVILY_OFFICIAL_BASE_URL,
      tavilySearchEnabled: true,
      tavilyFetchEnabled: true,
      firecrawlEnabled: true,
      firecrawlApiKeyEnv: firecrawlReference,
      firecrawlBaseURL: 'https://api.firecrawl.dev',
    });
  const resolveKey = async (reference: string | undefined) => (reference === undefined ? undefined : slotKeys.get(reference));
  const payload = (limit: number) => ({
    key: { usage: 0, limit: 100 },
    account: {
      current_plan: 'free',
      plan_usage: 0,
      plan_limit: limit,
      paygo_enabled: false,
      paygo_limit: 0,
      paygo_usage: 0,
    },
  });
  let fetchCount = 0;
  let upstreamRemaining = 100;
  session.responder = (url) => {
    fetchCount += 1;
    if (String(url).includes('api.firecrawl.dev')) return jsonResponse({ data: { remainingCredits: 55, planCredits: 100 } });
    return jsonResponse(payload(upstreamRemaining));
  };
  try {
    clearProviderUsage(providerId);
    recordQuotaObservation({
      providerId,
      identity,
      bucket,
      period,
      remaining: 100,
      limit: 100,
      used: 0,
      at: now,
      observed: nextUsageObservation(),
      freeEligible: true,
    });
    const first = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(first.remaining, 100, 'C578 the initial slot reading must return the pre-commit balance');
    equal(fetchCount, 1, 'C578 the initial slot reading must fetch once');
    const reservation = reserveQuota({
      providerId,
      identity,
      bucket,
      period,
      amount: 1,
      now: now + 1_000,
      ttlMs: 120_000,
    });
    assert(reservation !== undefined, 'C578 the commit case must reserve a unit');
    commitQuotaReservation(reservation.id, now + 1_000);
    equal(readQuotaBucket(providerId, bucket, period, identity)?.remaining, 99, 'C578 commit must reduce the bucket');
    upstreamRemaining = 99;
    const second = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 2_000,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(second.remaining, 99, 'C578 a post-commit slot read within TTL must not return the stale pre-commit value');
    equal(fetchCount, 2, 'C578 the post-commit slot read must fetch again instead of using stale cache');

    clearProviderUsage(providerId);
    fetchCount = 0;
    upstreamRemaining = 100;
    const routeNow = { value: now };
    const { routes } = managementRoutes({
      settings: settings(),
      resolveKey: asKeyResolver(resolveKey),
      providers: undefined,
      now: () => routeNow.value,
    });
    const quotaRoute = routes.find((route) => route.path === '/dsh-reach/quotas');
    assert(quotaRoute !== undefined, 'C578 the management routes fixture must register the quotas route');
    const requestQuota = async (route: (typeof routes)[number]) => {
      let status = 0;
      let body = '';
      const req = {
        method: 'POST',
        headers: { host: '127.0.0.1' },
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(JSON.stringify({ providerIds: [providerId], slot: 1 }));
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
      return { status, payload: JSON.parse(body) };
    };
    recordQuotaObservation({
      providerId,
      identity,
      bucket,
      period,
      remaining: 100,
      limit: 100,
      used: 0,
      at: now,
      observed: nextUsageObservation(),
      freeEligible: true,
    });
    const firstRoute = await requestQuota(quotaRoute);
    equal(firstRoute.status, 200, 'C578 the first quota route request must succeed');
    equal(firstRoute.payload.providers[providerId].remaining, 100, 'C578 the route must prime the old slot value');
    equal(fetchCount, 1, 'C578 priming the route short cache must fetch once');
    const routeReservation = reserveQuota({
      providerId,
      identity,
      bucket,
      period,
      amount: 1,
      now: now + 1_000,
      ttlMs: 120_000,
    });
    assert(routeReservation !== undefined, 'C578 the route commit case must reserve a unit');
    commitQuotaReservation(routeReservation.id, now + 1_000);
    upstreamRemaining = 99;
    routeNow.value = now + 2_000;
    const secondRoute = await requestQuota(quotaRoute);
    equal(secondRoute.status, 200, 'C578 the second quota route request must succeed');
    equal(
      secondRoute.payload.providers[providerId].remaining,
      99,
      'C578 the route 3-second short cache must not return the stale pre-commit value',
    );
    equal(fetchCount, 2, 'C578 the route short cache must miss after commit and fetch again');

    clearProviderUsage(providerId);
    recordQuotaObservation({
      providerId,
      identity,
      bucket,
      period,
      remaining: 100,
      limit: 100,
      used: 0,
      at: now,
      observed: nextUsageObservation(),
      freeEligible: true,
    });
    const concurrentNow = { value: now + 1_000 };
    const { routes: concurrentRoutes } = managementRoutes({
      settings: settings(),
      resolveKey: asKeyResolver(resolveKey),
      providers: undefined,
      now: () => concurrentNow.value,
    });
    const concurrentRoute = concurrentRoutes.find((route) => route.path === '/dsh-reach/quotas');
    assert(concurrentRoute !== undefined, 'C578 the concurrent route fixture must register the quotas route');
    const pending: Array<{ settled: boolean; respond(limit: number): void }> = [];
    let concurrentFetches = 0;
    session.responder = () => {
      concurrentFetches += 1;
      return new Promise((resolve) => {
        const entry = {
          settled: false,
          respond(limit: number) {
            if (entry.settled) return;
            entry.settled = true;
            resolve(jsonResponse(payload(limit)));
          },
        };
        pending.push(entry);
      });
    };
    const firstConcurrent = requestQuota(concurrentRoute);
    for (let spin = 0; spin < 100 && pending.length < 1; spin += 1) await new Promise((resolve) => setImmediate(resolve));
    equal(pending.length, 1, 'C578 the concurrent route request must start its upstream fetch');
    const concurrentReservation = reserveQuota({
      providerId,
      identity,
      bucket,
      period,
      amount: 1,
      now: now + 1_000,
      ttlMs: 120_000,
    });
    assert(concurrentReservation !== undefined, 'C578 the concurrent commit case must reserve a unit');
    commitQuotaReservation(concurrentReservation.id, now + 1_000);
    pending[0].respond(100);
    const firstConcurrentResult = await firstConcurrent;
    equal(
      firstConcurrentResult.payload.providers[providerId].remaining,
      100,
      'C578 the in-flight route request must return the reading from its own fetch',
    );
    session.responder = () => {
      concurrentFetches += 1;
      return jsonResponse(payload(99));
    };
    concurrentNow.value = now + 3_000;
    const secondConcurrent = await requestQuota(concurrentRoute);
    equal(
      secondConcurrent.payload.providers[providerId].remaining,
      99,
      'C578 a commit during an in-flight fetch must prevent the old result from becoming a fresh short-cache hit',
    );
    equal(concurrentFetches, 2, 'C578 the post-commit route request must refetch after the in-flight result raced a commit');

    clearProviderUsage(providerId);
    clearProviderUsage('firecrawl');
    fetchCount = 0;
    upstreamRemaining = 100;
    session.responder = (url) => {
      fetchCount += 1;
      if (String(url).includes('api.firecrawl.dev')) return jsonResponse({ data: { remainingCredits: 55, planCredits: 100 } });
      return jsonResponse(payload(upstreamRemaining));
    };
    const warmOriginal = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 3_000,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(warmOriginal.remaining, 100, 'C578 the original credential slot must warm its cache');
    upstreamRemaining = 77;
    const warmOtherSlot = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 3_000,
      cacheTtlMs: 60_000,
      slot: 2,
    });
    equal(warmOtherSlot.remaining, 77, 'C578 the unrelated credential slot must warm its cache');
    const warmFirecrawl = await fetchProviderQuota('firecrawl', {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 3_000,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(warmFirecrawl.remaining, 55, 'C578 the unrelated provider slot must warm its cache');
    equal(fetchCount, 3, 'C578 warming three unrelated slot caches must fetch once each');
    slotKeys.set(quotaSlotRef(baseReference, 1), replacementCredential);
    upstreamRemaining = 88;
    const changedKey = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 3_500,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(changedKey.remaining, 88, 'C578 changing the slot credential must not reuse the old credential cache');
    equal(fetchCount, 4, 'C578 the changed slot credential must return its own cached reading');
    recordQuotaObservation({
      providerId,
      identity,
      bucket,
      period,
      remaining: 100,
      limit: 100,
      used: 0,
      at: now + 3_000,
      observed: nextUsageObservation(),
      freeEligible: true,
    });
    const unrelatedReservation = reserveQuota({
      providerId,
      identity,
      bucket,
      period,
      amount: 1,
      now: now + 4_000,
      ttlMs: 120_000,
    });
    assert(unrelatedReservation !== undefined, 'C578 the unrelated cache case must reserve a unit');
    commitQuotaReservation(unrelatedReservation.id, now + 4_000);
    const cachedOtherSlot = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 4_500,
      cacheTtlMs: 60_000,
      slot: 2,
    });
    equal(cachedOtherSlot.remaining, 77, 'C578 a different credential slot must remain cached');
    equal(cachedOtherSlot.cached, true, 'C578 a different credential slot must stay a cache hit');
    const cachedFirecrawl = await fetchProviderQuota('firecrawl', {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 4_500,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(cachedFirecrawl.remaining, 55, 'C578 an unrelated provider cache must remain cached');
    equal(cachedFirecrawl.cached, true, 'C578 an unrelated provider cache must stay a cache hit');
    const cachedReplacement = await fetchProviderQuota(providerId, {
      settings,
      resolveKey,
      providers: undefined,
      now: () => now + 4_500,
      cacheTtlMs: 60_000,
      slot: 1,
    });
    equal(cachedReplacement.remaining, 88, 'C578 the replacement credential cache must remain cached');
    equal(cachedReplacement.cached, true, 'C578 the replacement credential cache must stay a cache hit');
    equal(fetchCount, 4, 'C578 committing one credential must not refetch unrelated caches');
  } finally {
    clearProviderUsage(providerId);
    session.responder = () => jsonResponse({});
  }
});

await runChecks(CASES.map(({ id, body }): CheckEntry => [id, body]));
