import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PROVIDER_IDS, providerEntry } from '../../../src/catalog.ts';
import { createProviders, inject } from '../../../src/index.ts';
import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';
import type { TavilyExtractOutcome } from '../../../src/providers/tavily.ts';
import type { ProviderContract } from './lib.ts';
import { mountPlugin } from '../helpers/apply-host.ts';
import { json } from './respond.ts';
import { ROOT, SEARCH_QUERY, FETCH_URL, EXTRA_ENTRY_POINTS, TAVILY_SEARCH, CASES } from './fixtures.ts';
import {
  createTransport,
  apiKeyResolver,
  noKeyResolver,
  providerFor,
  requestFor,
  runCase,
  originOf,
  includeDomainsOf,
  settingsHarness,
  defaultSettings,
  SECTION_BY_ID,
  collectSources,
  assertSearchShape,
  assertCatalogFixtureCoverage,
  withTransport,
} from './lib.ts';

const oneLine = (value: unknown) => String(value).replace(/\s+/gu, ' ').trim();

const methodOf = (provider: ProviderContract, name: string): unknown => (provider as unknown as Record<string, unknown>)[name];

export async function a2IdentityTriplet() {
  const providers = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const entry = providerEntry(id);
    assert.ok(entry, `A2 ${id}: catalog entry must exist`);
    const provider = providers[id];
    assert.ok(provider !== undefined, `A2 ${id}: catalog id has no provider`);
    assert.equal(provider.id, entry.id, `A2 ${id}: get id() returned ${String(provider.id)}`);
    assert.ok(typeof provider.title === 'string' && provider.title.trim().length > 0, `A2 ${id}: get title() is empty`);
    const description = provider.description;
    assert.ok(description !== null && typeof description === 'object', `A2 ${id}: get description() must return an object`);
    const languages: readonly ('en' | 'zh')[] = ['en', 'zh'];
    for (const language of languages) {
      assert.ok(
        typeof description[language] === 'string' && description[language].trim().length > 0,
        `A2 ${id}: description.${language} must be a non-empty sentence`,
      );
    }
  }
  return `${PROVIDER_IDS.length} providers`;
}

export async function a3AvailabilitySendsNoRequest() {
  const providers = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  const transport = createTransport(() => json({}));
  await withTransport(transport, async () => {
    for (const id of PROVIDER_IDS) {
      assert.equal(typeof providers[id].available(), 'boolean', `A3 ${id}: available() must answer synchronously with a boolean`);
      assert.equal(transport.calls.length, 0, `A3 ${id}: available() sent ${transport.calls.length} request(s)`);
      const readiness = providers[id].ready();
      assert.equal(typeof readiness?.then, 'function', `A3 ${id}: ready() must return a promise`);
      await readiness;
      assert.equal(transport.calls.length, 0, `A3 ${id}: ready() sent ${transport.calls.length} request(s)`);
    }
  });
  return `${PROVIDER_IDS.length} providers, 0 requests`;
}

export async function a4ReturnShapes() {
  assertCatalogFixtureCoverage();
  let searched = 0;
  let fetched = 0;
  for (const id of PROVIDER_IDS) {
    if (CASES[id].responds.search !== undefined) {
      await runCase(id, 'search');
      searched += 1;
    }
    if (CASES[id].responds.fetch !== undefined) {
      await runCase(id, 'fetch');
      fetched += 1;
    }
  }
  return `${searched} search, ${fetched} fetch`;
}

export async function a5SettingsReadLive() {
  const providers = createProviders({ settings: settingsHarness().source, resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const harness = settingsHarness(id === 'zhihu-site' ? { zhihu: { searchMode: 'site' } } : { [SECTION_BY_ID[id]]: { enabled: true } });
    const provider = createProviders({ settings: harness.source, resolveKey: noKeyResolver })[id];
    assert.equal(provider.available(), true, `A5 ${id}: available() is false with every switch on`);
    harness.patch({ [SECTION_BY_ID[id]]: { enabled: false } });
    assert.equal(
      provider.available(),
      false,
      `A5 ${id}: available() still true after the switch was turned off, so settings were cached at construction`,
    );
    assert.equal(providers[id].id, provider.id, `A5 ${id}: provider id changed between constructions`);
  }
  const urlProviders = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'crawl4ai', 'zhihu'];
  for (const id of urlProviders) {
    const harness = settingsHarness({ [SECTION_BY_ID[id]]: { baseURL: 'https://first.example' } });
    const respond = CASES[id].responds.search;
    assert.ok(respond, `A5 ${id}: search fixture must exist`);
    const transport = createTransport(() => respond());
    await withTransport(transport, async () => {
      const provider = providerFor(id, harness.source, transport, apiKeyResolver);
      const search = provider.search;
      assert.ok(search, `A5 ${id}: provider must expose search`);
      await search.call(provider, requestFor(id, 'search'), undefined);
      const first = transport.calls[0]?.url ?? '';
      assert.equal(originOf(first), 'https://first.example', `A5 ${id}: first search did not use the first baseURL (${first})`);
      harness.patch({ [SECTION_BY_ID[id]]: { baseURL: 'https://second.example' } });
      await search.call(provider, requestFor(id, 'search'), undefined);
      const second = transport.calls[1]?.url ?? '';
      assert.equal(
        originOf(second),
        'https://second.example',
        `A5 ${id}: second search reused the stale baseURL (${second}), so settings were cached`,
      );
    });
  }
  return `${PROVIDER_IDS.length} availability reads, ${urlProviders.length} live baseURL reads`;
}

export async function a6ExtraEntryPoints() {
  const implemented = new Set<string>();
  const direct: Record<string, ProviderContract> = {};
  for (const id of PROVIDER_IDS) {
    direct[id] = providerFor(
      id,
      defaultSettings(),
      createTransport(() => json({})),
      apiKeyResolver,
    );
    for (const name of EXTRA_ENTRY_POINTS) {
      if (typeof methodOf(direct[id], name) === 'function') implemented.add(name);
    }
  }
  const domains = PROVIDER_IDS.filter((id) => {
    const entry = providerEntry(id);
    assert.ok(entry, `A6 ${id}: catalog entry must exist`);
    return entry.capabilities.includes('domainSearch');
  });
  assert.ok(domains.length > 0, 'A6 no catalog entry declares the domainSearch capability');
  for (const id of domains) {
    assert.equal(
      typeof direct[id].searchWithDomains,
      'function',
      `A6 ${id}: catalog declares domainSearch but the provider has no searchWithDomains`,
    );
  }
  const defined = [...implemented].sort();
  assert.ok(defined.length > 0, 'A6 no provider implements any additional entry point');
  const keyring = await readFile(resolve(ROOT, 'src/keyring.ts'), 'utf8');
  const declared = /const KEYED_METHODS = new Set\(\[([^\]]*)\]/u.exec(keyring)?.[1];
  assert.ok(declared !== undefined, 'A6 src/keyring.ts no longer declares KEYED_METHODS');
  const keyed = [...declared.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
  for (const name of ['search', 'fetch', ...defined]) {
    assert.ok(keyed.includes(name), `A6 ${name} is a provider entry point but KEYED_METHODS does not wrap it for key rotation`);
  }
  const ghosts = keyed.filter((name) => !PROVIDER_IDS.some((id) => typeof methodOf(direct[id], name) === 'function'));
  assert.equal(ghosts.length, 0, `A6 KEYED_METHODS lists ${ghosts.join(', ')} but no provider implements it`);
  const raw = direct.tavily;
  assert.ok(raw, 'A6 tavily provider must exist');
  for (const name of EXTRA_ENTRY_POINTS) {
    assert.equal(typeof methodOf(raw, name), 'function', `A6 Tavily must implement ${EXTRA_ENTRY_POINTS.join(', ')}`);
  }
  const transport = createTransport(() => json(TAVILY_SEARCH));
  let advanced: WebSearchResult | undefined;
  let domainsResult: WebSearchResult | undefined;
  let extracted: TavilyExtractOutcome | undefined;
  await withTransport(transport, async () => {
    try {
      const searchAdvanced = raw.searchAdvanced;
      const searchWithDomains = raw.searchWithDomains;
      const extractMany = raw.extractMany;
      assert.ok(searchAdvanced && searchWithDomains && extractMany, 'A6 Tavily must expose all additional entry points');
      advanced = await searchAdvanced.call(raw, { query: SEARCH_QUERY, maxResults: 5 }, undefined);
      domainsResult = await searchWithDomains.call(raw, requestFor('tavily', 'search'), ['nodejs.org'], undefined);
      extracted = await extractMany.call(raw, [FETCH_URL], {}, undefined);
    } catch (error) {
      assert.fail(`A6 Tavily additional entry point threw: ${oneLine(error instanceof Error ? error.message : error)}`);
    }
  });
  assertSearchShape(advanced, 'tavily searchAdvanced');
  assertSearchShape(domainsResult, 'tavily searchWithDomains');
  assert.ok(
    transport.calls.some((call) => includeDomainsOf(call.body).includes('nodejs.org')),
    'A6 Tavily searchWithDomains dropped the supplied domains',
  );
  assert.ok(extracted, 'A6 Tavily extractMany must return an outcome');
  assert.ok(Array.isArray(extracted.results) && Array.isArray(extracted.failed), 'A6 Tavily extractMany must answer { results, failed }');
  assert.ok(extracted.results.length > 0, 'A6 Tavily extractMany mapped the batch response to zero results');
  const callers = await extraEntryCallers();
  return `${domains.join(', ')} implements ${defined.join(', ')}; keyed methods cover them; ${callers} caller probe(s) checked`;
}

async function extraEntryCallers() {
  let checked = 0;
  for (const source of await collectSources(resolve(ROOT, 'src'))) {
    for (const name of EXTRA_ENTRY_POINTS) {
      if (!new RegExp(String.raw`\.${name}\s*\(`, 'u').test(source.text)) continue;
      assert.ok(
        new RegExp(String.raw`typeof\s+[\w$]+(?:\.[\w$]+)*\.${name}\s*[!=]==`, 'u').test(source.text),
        `A6 ${source.rel} calls ${name}() without probing it exists first`,
      );
      checked += 1;
    }
  }
  return checked;
}

export async function b8ToolRegistryAndCredentialLogs() {
  const {
    search,
    fetch: fetched,
    tools,
  } = mountPlugin({
    config: {},
    credentials: { resolve: async () => undefined },
  });
  assert.equal(tools.size, 0, `B8 apply() registered ${tools.size} model-facing tool(s): ${[...tools.keys()].join(', ')}`);
  assert.ok(!inject.includes('tools'), "B8 the plugin still injects the host's tools service");
  assert.ok(search.size > 0 && fetched.size > 0, 'B8 apply() registered no web provider, so the probe proved nothing');
  const sources = await collectSources(resolve(ROOT, 'src/tools'));
  assert.ok(sources.length > 0, 'B8 no source files under src/tools');
  const forbidden: ReadonlyArray<readonly [RegExp, string]> = [
    [/console\.[a-z]+\(/u, 'writes to the console, which can carry a cookie'],
    [/process\.env/u, 'reads process.env instead of the credential store'],
    [/apiKeyEnv/u, 'resolves a credential reference itself instead of taking it from settings'],
  ];
  for (const source of sources) {
    for (const [pattern, message] of forbidden) {
      assert.ok(!pattern.test(source.text), `B8 ${source.rel} ${message}`);
    }
    for (const line of source.text.split('\n')) {
      if (!/(?:Error\(|upstreamChanged\(|console\.)/u.test(line)) continue;
      assert.ok(
        !/\$\{[^}]*\b(?:cookie|jar|token|authorization|authToken)\b[^}]*\}/iu.test(line),
        `B8 ${source.rel} interpolates a credential into an error or log line: ${line.trim()}`,
      );
    }
  }
  return `${search.size} search + ${fetched.size} fetch provider(s), 0 tools, ${sources.length} tool files`;
}

export async function b9ProviderBoundaries() {
  const providers = await collectSources(resolve(ROOT, 'src/providers'));
  assert.ok(providers.length > 0, 'B9 no provider source files found');
  const forbidden: ReadonlyArray<readonly [RegExp, string]> = [
    [/process\.env/u, 'reads process.env; credentials must come from resolveKey'],
    [/ctx\.config/u, 'touches ctx.config; settings must come from the thunk'],
    [/this\.settings\s*=\s*[^;\n]*\(/u, 'calls the settings thunk in the constructor and caches the result'],
    [/this\.settings\s*=\s*\{/u, 'caches a settings object instead of the thunk'],
    [/from '\.\.\/index\.ts'/u, 'imports index.ts; the dependency direction breaks'],
  ];
  for (const source of providers) {
    for (const [pattern, message] of forbidden) {
      assert.ok(!pattern.test(source.text), `B9 ${source.rel} ${message}`);
    }
    if (source.rel === 'src/providers/shared.ts') continue;
    const direct = source.rel !== 'src/providers/anysearchClient.ts';
    for (const line of source.text.split('\n')) {
      const callsFetch = /(?<![\w.])fetch\s*\(/u.test(line) && !/\basync fetch\s*\(/u.test(line);
      assert.ok(!(callsFetch && direct), `B9 ${source.rel} calls fetch( directly instead of src/http.ts or providerOperation`);
    }
  }
  const httpProvider = await readFile(resolve(ROOT, 'src/providers/http.ts'), 'utf8');
  assert.ok(/from '\.\.\/pinnedFetch\.ts'/u.test(httpProvider), 'B9 src/providers/http.ts must reach the network through pinnedFetch');
  const providersById = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const entry = providerEntry(id);
    assert.ok(entry, `B9 ${id}: catalog entry must exist`);
    assert.ok(entry.capabilities.length > 0, `B9 ${id}: catalog entry declares no capability`);
    assert.ok(entry.settingsKey !== undefined, `B9 ${id}: catalog entry declares no settingsKey`);
    assert.ok(['free', 'keyless', 'paid'].includes(entry.tier), `B9 ${id}: catalog entry declares tier ${String(entry.tier)}`);
    for (const capability of entry.capabilities) {
      if (capability !== 'search' && capability !== 'fetch') continue;
      assert.equal(
        typeof providersById[id]?.[capability],
        'function',
        `B9 ${id}: catalog declares ${capability} but the provider has no ${capability}() method`,
      );
    }
  }
  return `${providers.length} provider files, ${PROVIDER_IDS.length} catalog entries complete`;
}
