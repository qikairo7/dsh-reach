import assert from 'node:assert/strict';
import { runChecks, withRecordingFetch, type CheckEntry } from '../../scripts/gates-lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import { settingsHarness } from './provider-contract/lib.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';

import { createKeyResolver } from '../../src/credentials.ts';
import { fetchProviderQuota, quotaSlotRef } from '../../src/quota.ts';
import { DEFAULT_SETTINGS, MAX_KEY_REFS } from '../../src/settings.ts';
import { quotaIdentityFor } from '../../src/quotaIdentity.ts';
import { nextUsageObservation, recordProviderUsage } from '../../src/quotaStore.ts';

const url = 'https://93.184.216.34/document';
const query = 'official documentation';
const content = 'Source text with a complete example of the requested API.';
const item = { url, title: 'Official documentation', snippet: content, content, raw_content: content, text: content };
const endpoints = [
  ['anysearch', 'api.anysearch.com', '/v1/search', '/v1/extract'],
  ['firecrawl', 'api.firecrawl.dev', '/v2/search', '/v2/scrape'],
  ['tavily', 'api.tavily.com', '/search', '/extract'],
  ['keenable', 'api.keenable.ai', '/v1/search', '/v1/fetch'],
  ['zhihu', 'developer.zhihu.com', '/api/v1/content/global_search', ''],
  ['exa', 'api.exa.ai', '/search', '/contents'],
] as const;

function payload(id: string) {
  switch (id) {
    case 'anysearch':
      return { code: 0, data: { results: [item], url, content } };
    case 'firecrawl':
      return { success: true, data: { web: [item], markdown: content } };
    case 'zhihu':
      return { Code: 0, Data: { Items: [{ Url: url, Title: item.title, ContentText: content }] } };
    default:
      return { results: [item] };
  }
}

function mount(id: string, key: () => string | undefined, config: Record<string, unknown> = {}) {
  const reference = 'ROUTING_FIXTURE_' + id.toUpperCase();
  return mountPlugin({
    config: { [id + 'NetworkMode']: 'host', [id + 'ApiKeyEnv']: reference, ...config },
    credentials: {
      resolve: async (name) => {
        const value = name === reference ? key() : undefined;
        return value === undefined ? undefined : { value, source: 'file' };
      },
    },
  });
}

const checks: CheckEntry[] = [];
for (const [id, Provider, header, expected] of [
  ['tavily', TavilyProvider, 'authorization', 'Bearer fixture-account'],
  ['keenable', KeenableProvider, 'X-API-Key', 'fixture-account'],
] as const) {
  checks.push([
    'account-whitespace-' + id,
    async () => {
      const settings = settingsHarness({ [id]: { enabled: true, networkMode: 'host' } }).source;
      for (const apiKey of ['  ', '  fixture-account  ']) {
        const provider = new Provider({ settings, apiKey, resolveKey: async () => undefined });
        const { calls } = await withRecordingFetch(
          async () => {
            await provider.search({ query });
            await provider.fetch({ url });
          },
          { responder: () => Response.json(payload(id)) },
        );
        assert.equal(calls.length, 2);
        for (const call of calls) {
          const headers = new Headers(call.headers);
          assert.equal(headers.get(header), apiKey.trim() ? expected : null);
          assert.ok(!JSON.stringify(call.headers).includes('  fixture-account  '));
        }
      }
      return 'direct providers treat blank credentials as missing and strip surrounding spaces';
    },
  ]);
}
checks.push([
  'search-per-service',
  async () => {
    for (const key of [undefined, 'fixture-account']) {
      for (const [enabled, searchEnabled] of [
        [false, true],
        [true, false],
        [true, true],
      ]) {
        const host = mount('anysearch', () => key, { anysearchEnabled: enabled, anysearchSearchEnabled: searchEnabled });
        const service = host.search.get('anysearch');
        assert.ok(service?.search);
        const search = service.search;
        const { calls, value } = await withRecordingFetch(() => search({ query }).catch(() => undefined), {
          responder: () => Response.json(payload('anysearch')),
        });
        assert.equal(calls.length, enabled && searchEnabled ? 1 : 0, 'direct search must respect service and capability switches');
        assert.equal(Boolean(value), enabled && searchEnabled);
      }
    }
    const tavily = mount('tavily', () => 'fixture-account', { tavilySearchEnabled: false });
    const withDomains = tavily.search.get('tavily')?.searchWithDomains;
    assert.ok(withDomains);
    const { calls } = await withRecordingFetch(() => assert.rejects(withDomains({ query }, ['example.org'])), {
      responder: () => Response.json(payload('tavily')),
    });
    assert.equal(calls.length, 0);
    return 'direct public and authenticated search require both switches';
  },
]);
checks.push([
  'fetch-per-service',
  async () => {
    for (const key of [undefined, 'fixture-account']) {
      for (const [enabled, fetchEnabled] of [
        [true, true],
        [true, false],
        [false, true],
      ]) {
        const allowed = enabled && fetchEnabled;
        const host = mount('anysearch', () => key, {
          anysearchEnabled: enabled,
          anysearchFetchEnabled: fetchEnabled,
          httpEnabled: false,
          fetchOrder: 'anysearch',
        });
        for (const name of ['anysearch', 'auto']) {
          const read = host.fetch.get(name)?.fetch;
          assert.ok(read);
          const { calls, value } = await withRecordingFetch(() => read({ url }).catch(() => undefined), {
            responder: () => Response.json(payload('anysearch')),
          });
          assert.equal(calls.length, allowed ? 1 : 0, `${name}: only an enabled fetch service may dispatch`);
          assert.equal(
            value?.body.content.includes(content) === true,
            allowed,
            `${name} enabled=${enabled} fetch=${fetchEnabled} keyed=${Boolean(key)}`,
          );
          if (allowed) assert.equal(new Headers(calls[0].headers).has('authorization'), Boolean(key));
        }
      }
    }
    return 'enabled fetch capabilities use the official public or configured account path';
  },
]);
for (const [id, domain, searchPath, fetchPath] of endpoints) {
  checks.push([
    'account-' + id,
    async () => {
      const host = mount(id, () => 'fixture-account');
      const search = host.search.get(id);
      const fetch = host.fetch.get(id);
      assert.ok(search?.search);
      const { calls, value } = await withRecordingFetch(
        async () => {
          const found = await search.search?.({ query, maxResults: 1 });
          const page = fetchPath ? await fetch?.fetch?.({ url }) : undefined;
          return { found, page };
        },
        { responder: () => Response.json(payload(id)) },
      );
      assert.deepEqual(
        calls.map((call) => {
          const endpoint = new URL(call.url);
          assert.ok(!endpoint.href.includes('fixture-account'));
          return endpoint.origin + endpoint.pathname;
        }),
        [searchPath, fetchPath].filter(Boolean).map((path) => 'https://' + domain + path),
      );
      for (const call of calls) {
        const headers = new Headers(call.headers);
        if (id === 'keenable')
          assert.equal(headers.get('X-Keenable-Title'), 'dsh-reach', 'Keenable identifies the app on account requests');
        const bearer = id !== 'exa' && id !== 'keenable';
        assert.equal(headers.get(bearer ? 'authorization' : 'x-api-key'), bearer ? 'Bearer fixture-account' : 'fixture-account');
      }
      assert.equal(value.found?.sources[0]?.url, url);
      if (fetchPath) assert.ok(value.page?.body.content.includes(content));
      return id + ' sends the selected credential only on business requests';
    },
  ]);
  checks.push([
    'account-origin-' + id,
    async () => {
      const host = mount(id, () => 'fixture-account', { [id + 'BaseURL']: 'https://' + domain + '.example' });
      const result = await withRecordingFetch(
        async () => {
          await host.search
            .get(id)
            ?.search?.({ query })
            .catch(() => undefined);
          if (fetchPath)
            await host.fetch
              .get(id)
              ?.fetch?.({ url })
              .catch(() => undefined);
        },
        { responder: () => Response.json(payload(id)) },
      );
      if (id === 'exa') assert.equal(result.calls.length, 0, 'a configured Exa account requires the official endpoint');
      for (const call of result.calls) {
        assert.equal(new Headers(call.headers).has('authorization'), false);
        assert.equal(new Headers(call.headers).has('x-api-key'), false);
        assert.ok(!call.url.includes('fixture-account'));
      }
      return id + ' never sends credentials to an unrecognized host';
    },
  ]);
}

for (const changed of [false, true]) {
  checks.push([
    changed ? 'account-hot-endpoint' : 'account-stable-endpoint',
    async () => {
      let active = false;
      let reads = 0;
      const host = mountPlugin({
        config: {
          anysearchNetworkMode: 'host',
          anysearchApiKeyEnv: 'ROUTING_CONFIG_REFRESH',
          anysearchBaseURL: { get: () => (active && ++reads > 1 && changed ? 'https://custom.example' : 'https://api.anysearch.com') },
        },
        credentials: {
          resolve: async (name) => {
            if (name === 'ROUTING_CONFIG_REFRESH_8') active = true;
            return name === 'ROUTING_CONFIG_REFRESH' ? { value: 'fixture-account', source: 'file' } : undefined;
          },
        },
      });
      const search = host.search.get('anysearch')?.search;
      assert.ok(search);
      const { calls, value } = await withRecordingFetch(
        async () => {
          if (!changed) return search({ query });
          await assert.rejects(() => search({ query }), { name: 'ProviderSkipError' });
        },
        { responder: () => Response.json(payload('anysearch')) },
      );
      assert.ok(active && reads >= 2);
      if (changed) assert.equal(calls.length, 0);
      else {
        assert.equal(calls.length, 1);
        assert.equal(new URL(calls[0].url).origin, 'https://api.anysearch.com');
        assert.ok(new Headers(calls[0].headers).has('authorization'));
        assert.equal(value?.sources[0]?.url, url);
      }
      return 'only the stable official endpoint receives a captured credential';
    },
  ]);
}

checks.push([
  'account-cached-endpoint',
  async () => {
    const official = 'https://api.keenable.ai';
    let baseURL = official;
    const host = mount('keenable', () => 'fixture-account', {
      keenableBaseURL: { get: () => baseURL },
      anysearchNetworkMode: 'host',
      searchMode: 'fast',
      fastPrimaryProvider: 'keenable',
      defaultSearchOrder: 'keenable,anysearch',
    });
    const service = host.search.get('keenable');
    const read = host.fetch.get('keenable');
    const router = host.search.get('auto');
    assert.ok(service?.search && read && router?.search);
    const { calls } = await withRecordingFetch(
      async () => {
        const first = await service.search?.({ query });
        assert.equal(first?.sources[0]?.url, url);
        baseURL = 'https://custom.example';
        const fallback = await router.search?.({ query: 'a simple home recipe', maxResults: 1 });
        assert.equal(fallback?.sources[0]?.url, url);
        assert.equal(service.available(), false);
        assert.equal(read.available(), false);
        baseURL = official;
        assert.equal(service.available(), true);
        assert.equal(read.available(), true);
        const restored = await router.search?.({ query: 'a different home recipe', maxResults: 1 });
        assert.equal(restored?.sources[0]?.url, url);
      },
      { responder: (raw) => Response.json(payload(new URL(raw).origin === official ? 'keenable' : 'anysearch')) },
    );
    assert.deepEqual(
      calls.map((call) => new URL(call.url).origin),
      [official, 'https://api.anysearch.com', official],
    );
    assert.equal(new Headers(calls[1].headers).has('authorization'), false);
    assert.deepEqual(
      calls.map((call) => new Headers(call.headers).has('X-API-Key')),
      [true, false, true],
    );
    return 'cached credentials cannot stop other routes when the account endpoint changes';
  },
]);

const fastFetchAccounts = [
  ['anysearch', 'api.anysearch.com', false],
  ['keenable', 'api.keenable.ai', false],
  ['exa', 'api.exa.ai', false],
  ['tavily', 'api.tavily.com', false],
  ['firecrawl', 'api.firecrawl.dev', false],
  ['tinyfish', 'api.fetch.tinyfish.ai', true],
  ['crawl4ai', 'api.crawl4ai.com', true],
] as const;

for (const [id, domain, requiresKey] of fastFetchAccounts) {
  checks.push([
    'fast-fetch-status-' + id,
    async () => {
      for (const status of [401, 402, 403, 429]) {
        const next = id === 'anysearch' ? 'firecrawl' : 'anysearch';
        const host = mount(id, () => 'fixture-account', {
          fetchMode: 'fast',
          httpEnabled: false,
          fetchOrder: [id, next],
          [next + 'NetworkMode']: 'host',
        });
        const read = host.fetch.get('auto')?.fetch;
        assert.ok(read);
        const { calls, value } = await withRecordingFetch(() => read({ url }).catch(() => undefined), {
          responder: (_url, _init, index) =>
            index === 0 ? Response.json({ error: 'upstream rejection' }, { status }) : Response.json(payload(next)),
        });
        const retry = status === 401 && requiresKey;
        assert.deepEqual(
          calls.map((call) => new URL(call.url).hostname),
          retry ? [domain, 'api.anysearch.com'] : [domain],
          id + ' ' + status,
        );
        if (retry) {
          const fallback = calls[1];
          const headers = new Headers(fallback.headers);
          assert.equal(headers.has('authorization'), false);
          assert.equal(headers.has('X-API-Key'), false);
          assert.equal(new URL(fallback.url).search, '');
          assert.ok(!JSON.stringify([fallback.url, [...headers], fallback.body]).includes('fixture-account'));
          assert.equal(value?.body.content, content);
        } else assert.equal(value, undefined);
      }
      return 'fast fetch limits provider authentication fallback to one additional service';
    },
  ]);
}

checks.push([
  'fetch-reported-source',
  async () => {
    const landing = new URL('/landing', url).href;
    for (const id of ['anysearch', 'exa']) {
      for (const returned of [url, landing, 'http://127.0.0.1/']) {
        const host = mount(id, () => 'fixture-account', {
          fetchMode: 'clean',
          httpEnabled: false,
          cleanExtractProviders: [id, 'firecrawl'],
          cleanFetchOrder: [id, 'firecrawl'],
        });
        const read = host.fetch.get('auto')?.fetch;
        assert.ok(read);
        const result = await withRecordingFetch(
          async () => {
            const request = read({ url });
            if (returned === url || (returned === landing && id === 'exa')) {
              const page = await request;
              assert.equal(page.url, returned);
              assert.equal(page.body.content, content);
            } else {
              await assert.rejects(request, { code: id === 'exa' ? 'WEB_PRIVATE_URL' : 'WEB_BLOCKED_URL' });
            }
          },
          {
            responder: () =>
              Response.json(id === 'exa' ? { results: [{ url: returned, text: content }] } : { code: 0, data: { url: returned, content } }),
          },
        );
        assert.equal(result.calls.length, 1);
      }
    }
    return 'an echo must match, and an alternative public source is validated before returning it';
  },
]);

for (const status of [402, 429]) {
  checks.push([
    'account-limit-' + status,
    async () => {
      const ref = 'ROUTING_LIMIT_SLOTS';
      const host = mountPlugin({
        config: { crawl4aiNetworkMode: 'host', crawl4aiApiKeyEnv: ref },
        credentials: {
          resolve: async (name) => (name === ref || name === ref + '_2' ? { value: 'fixture-' + name, source: 'file' } : undefined),
        },
      });
      const provider = host.search.get('crawl4ai');
      assert.ok(provider?.search);
      const { calls } = await withRecordingFetch(
        async () => {
          for (let index = 0; index < 2; index += 1) {
            await assert.rejects(async () => provider.search?.({ query: query + index }));
          }
        },
        { responder: () => Response.json({ error: 'quota' }, { status, headers: { 'retry-after': '1' } }) },
      );
      assert.equal(calls.length, 1);
      return 'usage limits pause every slot without sending to the next account';
    },
  ]);
}

checks.push([
  'account-cache-identity',
  async () => {
    const ref = 'ROUTING_KEENABLE_CACHE';
    const key = 'cache-fixture-3';
    const baseURL = 'https://api.keenable.ai';
    const resolveKey = createKeyResolver({
      credentials: { resolve: async (name) => (name === ref + '_3' ? { value: key, source: 'file' } : undefined) },
    });
    recordProviderUsage(
      'keenable',
      { credits_remaining: 11 },
      nextUsageObservation(),
      Date.now(),
      quotaIdentityFor('keenable', baseURL, key),
    );
    const { calls, value } = await withRecordingFetch(() =>
      fetchProviderQuota('keenable', {
        settings: () => ({ requestTimeoutMs: 3000, keenable: { apiKeyEnv: ref, baseURL } }),
        resolveKey,
        providers: undefined,
      }),
    );
    assert.equal(calls.length, 0);
    assert.ok(value && typeof value === 'object' && 'access' in value && value.access === 'account');
    assert.ok('remaining' in value && value.remaining === 11);
    return 'a sparse account reads only its own latest cached usage';
  },
]);

checks.push([
  'account-quota-invalid-endpoint',
  async () => {
    let reads = 0;
    const resolveKey = createKeyResolver({
      credentials: {
        resolve: async () => {
          reads++;
          return undefined;
        },
      },
    });
    for (const baseURL of [17, {}, null]) {
      for (const slot of [undefined, 1]) {
        const { calls, value } = await withRecordingFetch(() =>
          fetchProviderQuota('tavily', {
            settings: () => ({ requestTimeoutMs: 3000, tavily: { apiKeyEnv: 'ROUTING_QUOTA_REF', baseURL } }),
            resolveKey,
            providers: undefined,
            ...(slot === undefined ? {} : { slot }),
          }),
        );
        assert.equal(calls.length, 0);
        assert.equal(reads, 0);
        assert.deepEqual(value, {
          ok: false,
          providerId: 'tavily',
          ...(slot === undefined ? {} : { slot }),
          status: 'rejected',
          reason: 'Official endpoint required.',
        });
      }
    }
    return 'invalid account and slot endpoints are rejected before credential resolution';
  },
]);

checks.push([
  'account-official-forms',
  async () => {
    for (const [id, domain, path] of endpoints) {
      const host = mount(id, () => 'fixture-account', { [id + 'BaseURL']: 'https://' + domain.toUpperCase() + ':443/' });
      const search = host.search.get(id);
      assert.ok(search?.search);
      const result = await withRecordingFetch(async () => search.search?.({ query }), { responder: () => Response.json(payload(id)) });
      const suffix = id === 'zhihu' ? '?Query=official+documentation&Count=10&SearchDB=all' : '';
      assert.deepEqual(
        result.calls.map((call) => call.url),
        ['https://' + domain + path + suffix],
        id,
      );
      assert.equal(result.value?.sources[0]?.url, url);
    }
    for (const baseURL of [
      'http://api.exa.ai',
      'https://api.exa.ai:8443',
      'https://api.exa.ai.example',
      'https://api.exa.ai@other.example',
      'https://user@api.exa.ai',
      'https://api.exa.ai/path',
      'https://api.exa.ai/path/..',
      'https://api.exa.ai/?query',
      'https://api.exa.ai/#fragment',
    ]) {
      const host = mount('exa', () => 'fixture-account', { exaBaseURL: baseURL });
      const search = host.search.get('exa');
      assert.ok(search?.search);
      const result = await withRecordingFetch(async () => search.search?.({ query }).catch(() => undefined), {
        responder: () => Response.json(payload('exa')),
      });
      assert.equal(result.calls.length, 0, baseURL);
    }
    return 'equivalent official URLs use the default origin and unrelated addresses stay disabled';
  },
]);

checks.push([
  'account-quota-slash',
  async () => {
    const resolveKey = createKeyResolver({ credentials: { resolve: async () => ({ value: 'quota-slash-fixture', source: 'file' }) } });
    const { calls, value } = await withRecordingFetch(
      () =>
        fetchProviderQuota('tavily', {
          settings: () => ({
            requestTimeoutMs: 3000,
            tavily: { apiKeyEnv: 'ROUTING_QUOTA_REF', baseURL: 'https://api.tavily.com/', networkMode: 'host' },
          }),
          resolveKey,
          providers: undefined,
          slot: 1,
        }),
      {
        responder: () =>
          Response.json({ key: { usage: 1, limit: 100 }, account: { current_plan: 'free', plan_usage: 1, plan_limit: 100 } }),
      },
    );
    assert.deepEqual(
      calls.map((c) => c.url),
      ['https://api.tavily.com/usage'],
    );
    assert.ok(value && typeof value === 'object' && 'ok' in value && value.ok === true);
    return 'a trailing slash on an official URL is accepted for slot queries';
  },
]);

for (const [mode, queryText, overrides, first] of [
  ['auto', 'TypeScript narrowing official documentation', {}, 'api.exa.ai'],
  ['fast', 'Kubernetes 启动探针官方文档', {}, 'api.exa.ai'],
  ['quality', 'PostgreSQL documentation EXPLAIN', { qualityMaxEngines: 1, enrichEnabled: false }, 'api.exa.ai'],
  ['fast', 'Node.js error ERR_MODULE_NOT_FOUND', { fastPrimaryProvider: 'keenable' }, 'api.keenable.ai'],
  ['auto', 'TypeScript compiler options', { defaultSearchOrder: 'keenable,anysearch,exa' }, 'api.keenable.ai'],
  ['auto', '普通的生活问题', { chineseSearchOrder: 'anysearch,keenable' }, 'api.anysearch.com'],
] as const) {
  checks.push([
    'account-intent-' + mode + '-' + first + '-' + queryText.split(' ')[0],
    async () => {
      const host = mount('exa', () => 'fixture-account', {
        searchMode: mode,
        anysearchNetworkMode: 'host',
        keenableNetworkMode: 'host',
        ...overrides,
      });
      const router = host.search.get('auto');
      assert.ok(router?.search);
      const { calls } = await withRecordingFetch(() => router.search?.({ query: queryText, maxResults: 1 }), {
        responder: (raw) => {
          const id = endpoints.find((e) => e[1] === new URL(raw).hostname)?.[0];
          if (!id) throw Error('unexpected provider');
          const body = JSON.stringify(payload(id)).replaceAll(
            url,
            queryText.includes('PostgreSQL')
              ? 'https://www.postgresql.org/docs/current/using-explain.html'
              : 'https://www.typescriptlang.org/docs/narrowing',
          );
          return new Response(body, { headers: { 'content-type': 'application/json' } });
        },
      });
      assert.equal(new URL(calls[0].url).hostname, first);
      if (mode !== 'quality') assert.equal(calls.length, 1);
      return 'default technical routing uses available accounts while preserving explicit choices';
    },
  ]);
}

const defaults = new Set<string>();
for (const service of Object.values(DEFAULT_SETTINGS)) {
  if (typeof service !== 'object' || !('apiKeyEnv' in service)) continue;
  for (let slot = 1; slot <= MAX_KEY_REFS; slot += 1) defaults.add(quotaSlotRef(service.apiKeyEnv, slot));
}
const fixtureEnv = new Map<string, string>();
for (const name of Object.keys(process.env)) {
  if (!defaults.has(name.toUpperCase()) && !/^ROUTING_(?:FIXTURE_|CONFIG_REFRESH|LIMIT_SLOTS|KEENABLE_CACHE|QUOTA_REF)/iu.test(name))
    continue;
  const value = process.env[name];
  if (value !== undefined) fixtureEnv.set(name, value);
  delete process.env[name];
}
try {
  await runChecks(checks, { failure: 'full' });
} finally {
  for (const [name, value] of fixtureEnv) process.env[name] = value;
}
