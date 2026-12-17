import assert from 'node:assert/strict';

import type { Transport } from 'wreq-js';
import { createWireSender } from '../../../src/tools/wire.ts';
import type { WireConfig, WireOptions, WireRequest, WreqModule } from '../../../src/tools/wire.ts';
import { noKeyResolver, runCase } from './lib.ts';

type WreqFetchArgs = Parameters<WreqModule['fetch']>;
type WreqCreateOptions = Parameters<WreqModule['createTransport']>[0];

interface FakeFetchCall {
  input: WreqFetchArgs[0];
  init: WreqFetchArgs[1];
}

export async function c93KeenableSearchQuirks() {
  const { calls } = await runCase('keenable', 'search');
  assert.equal(
    JSON.parse(String(calls[0].body)).disable_cards,
    true,
    'C93 Keenable search must disable_cards: a Keenable card URL lives one day',
  );
  const keyless = await runCase('keenable', 'search', { resolveKey: noKeyResolver });
  assert.ok(
    keyless.calls[0].url.endsWith('/v1/search/public'),
    `C93 without an API key Keenable must use the /public endpoint variant, saw ${keyless.calls[0].url}`,
  );
  return 'disable_cards, /public fallback';
}

export async function f1TavilyDateBoundsAndZhihuSort() {
  const tavilyBodies: Array<[string, (body: Record<string, unknown>) => boolean, string]> = [
    [
      'quiet harbor',
      (b) => !('filter_by_published_date' in b) && b.start_date === undefined,
      'a plain Tavily search set the publish-date filter or sent a start_date',
    ],
    [
      'quiet harbor after:2026-01-01',
      (b) => b.filter_by_published_date === true && b.start_date === '2026-01-01',
      'a Tavily after: bound did not enable the publish-date filter with start_date 2026-01-01',
    ],
    [
      'deepseek news update',
      (b) => b.topic === 'news' && b.time_range === 'week',
      'a news query did not set topic=news with the weekly recency default',
    ],
    [
      'deepseek news update after:2026-01-01',
      (b) => !('time_range' in b) && b.start_date === '2026-01-01',
      'a dated news query sent time_range next to start_date or lost its explicit start_date',
    ],
  ];
  for (const [query, holds, message] of tavilyBodies) {
    const { calls } = await runCase('tavily', 'search', { request: { query, maxResults: 5 } });
    assert.ok(holds(JSON.parse(String(calls[0].body))), `F1 Tavily query ${JSON.stringify(query)}: ${message}`);
  }
  const zhihuUrls: Array<[string, (url: URL) => boolean, string]> = [
    [
      'site:zhihu.com quiet after:2026-01-01',
      (u) => u.pathname.endsWith('/zhihu_search') && u.searchParams.get('SortBy') === 'EditTime:desc',
      'site:zhihu.com must route to the site endpoint sorted by newest edit',
    ],
    ['site:zhihu.com quiet harbor', (u) => u.searchParams.get('SortBy') === null, 'a plain site search sent a SortBy'],
    [
      'deepseek news update',
      (u) => u.pathname.endsWith('/global_search') && u.searchParams.get('SortBy') === null,
      'a plain query must stay on the global Zhihu endpoint without SortBy',
    ],
  ];
  for (const [query, holds, message] of zhihuUrls) {
    const { calls } = await runCase('zhihu', 'search', { request: { query, maxResults: 5 } });
    assert.ok(holds(new URL(calls[0].url)), `F1 Zhihu query ${JSON.stringify(query)}: ${message}`);
  }
  return '4 Tavily bodies, 3 Zhihu URLs';
}

function fakeWreqModule() {
  const transportCalls: WreqCreateOptions[] = [];
  const fetchCalls: FakeFetchCall[] = [];
  const transport = { tag: 'fake-transport' } as unknown as Transport;
  const module = {
    createTransport: async (options: WreqCreateOptions) => {
      transportCalls.push(options);
      return transport;
    },
    fetch: async (input: WreqFetchArgs[0], init?: WreqFetchArgs[1]) => {
      fetchCalls.push({ input, init });
      return new Response('ok', { status: 200 });
    },
  } as unknown as WreqModule;
  return { module, transportCalls, fetchCalls, transport };
}

function fakeWire() {
  const fake = fakeWreqModule();
  return { fake, wire: createWireSender(WIRE_GATE_CONFIG, undefined, async () => fake.module) };
}

class WireGateError extends Error {
  declare code: string;
  constructor(message: string, code = 'WIRE_GATE_ERROR', options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = 'WireGateError';
    this.code = code;
  }
}

const WIRE_GATE_CONFIG: WireConfig = {
  abortMessage: 'wire probe aborted',
  errorPrefix: 'wire probe: ',
  networkCode: 'WIRE_GATE_NETWORK',
  errorClass: WireGateError,
  os: 'windows',
};

export async function c460WireTransportInjectionPositiveProbe() {
  const { fake, wire } = fakeWire();
  const controller = new AbortController();
  const headers: Array<[string, string]> = [['x-probe', '1']];
  const response = await wire.send(
    { url: 'https://example.com/a', headers },
    { browser: 'firefox', os: 'windows', timeoutMs: 5000, signal: controller.signal },
  );
  assert.equal(response.status, 200, `C460 the fake transport answer did not reach the sender: ${response.status}`);
  assert.equal(fake.fetchCalls.length, 1, `C460 expected one fetch through the fake module, saw ${fake.fetchCalls.length}`);
  const firstFetch = fake.fetchCalls[0];
  assert.ok(firstFetch, 'C460 the fake module must record the fetch call');
  const { input, init } = firstFetch;
  assert.ok(init, 'C460 wreq.fetch must receive a request init');
  assert.equal(input, 'https://example.com/a', `C460 the url did not reach wreq.fetch: ${String(input)}`);
  for (const banned of ['browser', 'os', 'proxy', 'insecure', 'resolve']) {
    assert.ok(!Object.keys(init).includes(banned), `C460 transport is set, so RequestInit must not also set ${banned}`);
  }
  const initExpectations = [
    [init.method, 'GET', 'a methodless request must default to GET'],
    [init.headers, headers, 'the header pairs must pass through by reference'],

    [init.body, undefined, 'a bodyless request must send undefined body'],
    [init.transport, fake.transport, 'the injected transport must reach wreq.fetch'],
    [init.timeout, 5000, 'timeoutMs must reach the fetch init timeout'],
    [init.redirect, 'manual', "wreq fetch must stay redirect:'manual'"],
    [init.disableDefaultHeaders, true, 'disableDefaultHeaders must stay on'],
    [init.signal, controller.signal, 'the caller abort signal must pass through'],
  ];
  for (const [actual, expected, label] of initExpectations) {
    assert.equal(actual, expected, `C460 ${label}, saw ${String(actual)}`);
  }
  assert.equal(fake.transportCalls.length, 1, `C460 createTransport must run once, saw ${fake.transportCalls.length}`);
  const firstTransport = fake.transportCalls[0];
  assert.ok(firstTransport, 'C460 createTransport must record its options');
  assert.ok(
    firstTransport.browser === 'firefox' && firstTransport.os === 'windows',
    `C460 createTransport received ${JSON.stringify(firstTransport)}`,
  );
  await wire.send({ url: 'https://example.com/a', headers }, { browser: 'firefox', os: 'windows', timeoutMs: 5000 });
  assert.equal(fake.transportCalls.length, 1, 'C460 the same browser and os slot must reuse the cached transport');
  assert.equal(fake.fetchCalls.length, 2, `C460 the second send must still reach fetch, saw ${fake.fetchCalls.length}`);
  return 'fake transport reached, transport-only init, slot cached once';
}

export async function c461WireTierSlotting() {
  const { fake, wire } = fakeWire();
  await wire.send({ url: 'https://example.com/t', headers: [] }, { browser: 'chrome' });
  await wire.send({ url: 'https://example.com/t', headers: [] }, { browser: 'firefox', os: 'macos' });
  await wire.send({ url: 'https://example.com/t', headers: [] }, {});
  assert.equal(fake.transportCalls.length, 3, `C461 three tiers must build three transports, saw ${fake.transportCalls.length}`);
  const [chrome, firefox, fallback] = fake.transportCalls;
  assert.ok(chrome && firefox && fallback, 'C461 all three tiers must record their transport options');
  assert.ok(chrome.browser === 'chrome' && chrome.os === 'windows', 'C461 the chrome tier lost the config fallback');
  assert.ok(firefox.browser === 'firefox' && firefox.os === 'macos', 'C461 an explicit tier must pass through');
  assert.ok(fallback.browser === undefined && fallback.os === 'windows', 'C461 a browserless request kept the wrong slot');
  return 'three tiers build three transports';
}

export async function c462WireRequestAssembly() {
  const { fake, wire } = fakeWire();
  const headers: Array<[string, string]> = [['content-type', 'application/json']];
  await wire.send({ url: 'https://example.com/p', method: 'POST', headers, body: '{"a":1}' }, { timeoutMs: 2500 });
  await wire.send({ url: 'https://example.com/p', method: 'POST', headers, body: null }, {});
  const [withBody, withoutBody] = fake.fetchCalls.map((call) => call.init);
  assert.ok(withBody && withoutBody, 'C462 both POST calls must receive request init');
  assert.ok(
    withBody.method === 'POST' && withBody.body === '{"a":1}' && withBody.timeout === 2500,
    `C462 POST assembly drifted: ${JSON.stringify(withBody)}`,
  );
  assert.ok(
    withoutBody.body === undefined && withoutBody.timeout === undefined,
    `C462 a null body must send undefined: ${JSON.stringify(withoutBody)}`,
  );
  return 'POST body, headers, and timeout assembled verbatim';
}

export async function c463WireLoaderFailureDegrades() {
  const boom = new Error('wreq module unavailable');
  const wire = createWireSender(WIRE_GATE_CONFIG, undefined, async () => {
    throw boom;
  });
  const outcomes = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await wire.send({ url: 'https://example.com/x', headers: [] }, {});
      outcomes.push('resolved');
    } catch (error) {
      assert.ok(error instanceof WireGateError, 'C463 a loader failure must use the configured WireGateError');
      outcomes.push(`${error.name}:${error.code}`);
      assert.equal(error.cause, boom, 'C463 the original load failure must stay on cause');
      assert.ok(
        error.message.startsWith('wire probe: ') && error.message.includes('wreq module unavailable'),
        `C463 the degraded error lost the config prefix or original message: ${error.message}`,
      );
    }
  }
  assert.equal(
    outcomes.join(','),
    'WireGateError:WIRE_GATE_NETWORK,WireGateError:WIRE_GATE_NETWORK',
    `C463 a failed transport load must degrade twice, saw ${outcomes.join(',')}`,
  );
  return 'loader rejection uses the configured error and network code';
}

export async function c464WireInjectedSenderSkipsLoader() {
  let loaderCalled = false;
  const wire = createWireSender(
    WIRE_GATE_CONFIG,
    async () => new Response('ok', { status: 201 }),
    async () => {
      loaderCalled = true;
      throw new Error('no module');
    },
  );
  const response = await wire.send({ url: 'https://example.com/y', headers: [] }, {});
  assert.equal(response.status, 201, `C464 the injected sender answer did not pass through: ${response.status}`);
  assert.equal(loaderCalled, false, 'C464 an injected sender must not touch the transport loader');
  return 'injected sender keeps working without the loader';
}

export async function c539WireTransportFailureRetriesNextSend() {
  const transport = { tag: 'second-attempt-transport' } as unknown as Transport;
  const attempts: WreqCreateOptions[] = [];
  const fetchCalls: FakeFetchCall[] = [];
  const module = {
    createTransport: async (options: WreqCreateOptions) => {
      attempts.push(options);
      if (attempts.length === 1) throw new Error('transport refused');
      return transport;
    },
    fetch: async (input: WreqFetchArgs[0], init?: WreqFetchArgs[1]) => {
      fetchCalls.push({ input, init });
      return new Response('ok', { status: 200 });
    },
  } as unknown as WreqModule;
  const wire = createWireSender(WIRE_GATE_CONFIG, undefined, async () => module);
  const request: WireRequest = { url: 'https://example.com/retry', headers: [] };
  const options: WireOptions = { browser: 'firefox', os: 'windows' };
  const count = (items: readonly unknown[]) => items.length;
  let failure: unknown;
  try {
    await wire.send(request, options);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure !== undefined, 'C539 a rejected createTransport must still fail the first caller');
  assert.ok(
    failure instanceof WireGateError && failure.code === 'WIRE_GATE_NETWORK',
    `C539 the first failure must use WIRE_GATE_NETWORK, saw ${String(failure)}`,
  );
  assert.ok(failure.message.includes('transport refused'), `C539 the failure lost its reason: ${failure.message}`);
  assert.ok(count(attempts) === 1 && count(fetchCalls) === 0, 'C539 the failed transport reached the fetch path');
  const response = await wire.send(request, options);
  assert.ok(
    response.status === 200 && count(attempts) === 2 && count(fetchCalls) === 1,
    'C539 the second send did not rebuild the transport and fetch once',
  );
  const retriedFetch = fetchCalls[0];
  assert.ok(retriedFetch?.init, 'C539 the retried send must record its request init');
  assert.equal(retriedFetch.init.transport, transport, 'C539 the retried send did not use the rebuilt transport');
  return 'a rejected transport stays off the slot cache';
}

export async function c540WireTransportBuiltOncePerSlotOnSuccess() {
  const { fake, wire } = fakeWire();
  const request: WireRequest = { url: 'https://example.com/once', headers: [] };
  const options: WireOptions = { browser: 'chrome', os: 'windows' };
  for (let attempt = 0; attempt < 3; attempt += 1) await wire.send(request, options);
  assert.equal(fake.transportCalls.length, 1, `C540 a settled slot must keep one transport, saw ${fake.transportCalls.length}`);
  assert.equal(fake.fetchCalls.length, 3, `C540 three sends must fetch three times, saw ${fake.fetchCalls.length}`);
  assert.ok(
    fake.fetchCalls.every(({ init }) => init?.transport === fake.transport),
    'C540 every send on a settled slot must reuse the same transport',
  );
  return 'three sends on one slot build one transport';
}
