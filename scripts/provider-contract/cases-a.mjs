import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PROVIDER_IDS, providerEntry } from '../../src/catalog.ts';
import { apply, createProviders, inject } from '../../src/index.ts';
import { json } from './respond.mjs';
import { ROOT, SEARCH_QUERY, FETCH_URL, EXTRA_ENTRY_POINTS, TAVILY_SEARCH, CASES } from './fixtures.mjs';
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
  IDENTITY_MEMBERS,
  AVAILABILITY_MEMBERS,
  CAPABILITY_MEMBERS,
  exportedClasses,
  memberOf,
  assertSearchShape,
  assertFetchShape,
  assertCatalogFixtureCoverage,
  withEscapeHatch,
} from './lib.mjs';

export async function a1ClassSectionOrder() {
  const sources = await collectSources(resolve(ROOT, 'src/providers'));
  if (sources.length === 0) throw new Error('no provider source files found');
  let classes = 0;
  for (const source of sources) {
    for (const declared of exportedClasses(source.text)) {
      const identity = memberOf(declared.members, IDENTITY_MEMBERS);
      if (identity.length === 0) continue;
      classes += 1;
      const label = `${source.rel} ${declared.name}`;
      const identityNames = identity.map((member) => member.name);
      if (identityNames.join(',') !== IDENTITY_MEMBERS.join(',')) {
        throw new Error(
          `${label}: identity members must be get id(), get title(), get description() in that order, saw ${identityNames.join(',')}`,
        );
      }
      const availability = memberOf(declared.members, AVAILABILITY_MEMBERS).map((member) => member.name);
      if (availability.join(',') !== AVAILABILITY_MEMBERS.join(',')) {
        throw new Error(`${label}: availability members must be available() then ready(), saw ${availability.join(',') || '(none)'}`);
      }
      const capability = memberOf(declared.members, CAPABILITY_MEMBERS);
      if (capability.length === 0) throw new Error(`${label}: declares no capability method`);
      const lastIdentity = identity.at(-1).offset;
      const firstAvailability = declared.members.find((member) => member.name === 'available')?.offset;
      const firstCapability = capability[0].offset;
      if (!(lastIdentity < firstAvailability && firstAvailability < firstCapability)) {
        throw new Error(`${label}: sections must run identity -> availability -> capability`);
      }
    }
  }
  if (classes < PROVIDER_IDS.length) {
    throw new Error(`only ${classes} provider classes declare an identity section, catalog declares ${PROVIDER_IDS.length}`);
  }
  return `${classes} classes in ${sources.length} files`;
}

export async function a2IdentityTriplet() {
  const providers = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const entry = providerEntry(id);
    const provider = providers[id];
    if (provider === undefined) throw new Error(`${id}: catalog id has no provider`);
    if (provider.id !== entry.id) throw new Error(`${id}: get id() returned ${String(provider.id)}`);
    if (typeof provider.title !== 'string' || provider.title.trim().length === 0) throw new Error(`${id}: get title() is empty`);
    const description = provider.description;
    if (description === null || typeof description !== 'object') throw new Error(`${id}: get description() must return an object`);
    for (const language of ['en', 'zh']) {
      if (typeof description[language] !== 'string' || description[language].trim().length === 0) {
        throw new Error(`${id}: description.${language} must be a non-empty sentence`);
      }
    }
  }
  return `${PROVIDER_IDS.length} providers`;
}

export async function a3AvailabilitySendsNoRequest() {
  const providers = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  const transport = createTransport(() => json({}));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  try {
    for (const id of PROVIDER_IDS) {
      const available = providers[id].available();
      if (typeof available !== 'boolean') throw new Error(`${id}: available() must answer synchronously with a boolean`);
      if (transport.calls.length !== 0) throw new Error(`${id}: available() sent ${transport.calls.length} request(s)`);
      const readiness = providers[id].ready();
      if (typeof readiness?.then !== 'function') throw new Error(`${id}: ready() must return a promise`);
      await readiness;
      if (transport.calls.length !== 0) throw new Error(`${id}: ready() sent ${transport.calls.length} request(s)`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  return `${PROVIDER_IDS.length} providers, 0 requests`;
}

export async function a4ReturnShapes() {
  assertCatalogFixtureCoverage();
  let searched = 0;
  let fetched = 0;
  for (const id of PROVIDER_IDS) {
    const responds = CASES[id].responds;
    if (responds.search !== undefined) {
      const { result } = await runCase(id, 'search');
      assertSearchShape(result, id);
      searched += 1;
    }
    if (responds.fetch !== undefined) {
      const run = () => runCase(id, 'fetch');
      const { result } = id === 'bilibili' ? await withEscapeHatch(run) : await run();
      assertFetchShape(result, id);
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
    if (provider.available() !== true) throw new Error(`${id}: available() is false with every switch on`);
    harness.patch({ [SECTION_BY_ID[id]]: { enabled: false } });
    if (provider.available() !== false) {
      throw new Error(`${id}: available() still true after the switch was turned off, so settings were cached at construction`);
    }
    if (providers[id].id !== provider.id) throw new Error(`${id}: provider id changed between constructions`);
  }
  const urlProviders = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa', 'bing', 'github', 'zhihu', 'aihot'];
  for (const id of urlProviders) {
    const harness = settingsHarness({ [SECTION_BY_ID[id]]: { baseURL: 'https://first.example' } });
    const transport = createTransport(() => CASES[id].responds.search());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = transport.impl;
    try {
      const provider = providerFor(id, harness.source, transport, apiKeyResolver);
      await provider.search(requestFor(id, 'search'), undefined);
      const first = transport.calls[0]?.url ?? '';
      if (originOf(first) !== 'https://first.example') throw new Error(`${id}: first search did not use the first baseURL (${first})`);
      harness.patch({ [SECTION_BY_ID[id]]: { baseURL: 'https://second.example' } });
      await provider.search(requestFor(id, 'search'), undefined);
      const second = transport.calls[1]?.url ?? '';
      if (originOf(second) !== 'https://second.example') {
        throw new Error(`${id}: second search reused the stale baseURL (${second}), so settings were cached`);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  return `${PROVIDER_IDS.length} availability reads, ${urlProviders.length} live baseURL reads`;
}

export async function a6ExtraEntryPoints() {
  const direct = {};
  const implemented = new Set();
  for (const id of PROVIDER_IDS) {
    direct[id] = providerFor(
      id,
      defaultSettings(),
      createTransport(() => json({})),
      apiKeyResolver,
    );
    for (const name of EXTRA_ENTRY_POINTS) {
      if (typeof direct[id][name] === 'function') implemented.add(name);
    }
  }
  const domains = PROVIDER_IDS.filter((id) => providerEntry(id).capabilities.includes('domainSearch'));
  if (domains.length === 0) throw new Error('no catalog entry declares the domainSearch capability');
  for (const id of domains) {
    if (typeof direct[id].searchWithDomains !== 'function') {
      throw new Error(`${id}: catalog declares domainSearch but the provider has no searchWithDomains`);
    }
  }
  const defined = [...implemented].sort();
  if (defined.length === 0) throw new Error('no provider implements any additional entry point');
  const keyring = await readFile(resolve(ROOT, 'src/keyring.ts'), 'utf8');
  const declared = /const KEYED_METHODS = new Set\(\[([^\]]*)\]/u.exec(keyring)?.[1];
  if (declared === undefined) throw new Error('src/keyring.ts no longer declares KEYED_METHODS');
  const keyed = [...declared.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
  for (const name of ['search', 'fetch', ...defined]) {
    if (!keyed.includes(name)) throw new Error(`${name} is a provider entry point but KEYED_METHODS does not wrap it for key rotation`);
  }
  const ghosts = keyed.filter((name) => !PROVIDER_IDS.some((id) => typeof direct[id][name] === 'function'));
  if (ghosts.length > 0) throw new Error(`KEYED_METHODS lists ${ghosts.join(', ')} but no provider implements it`);
  const raw = direct.tavily;
  if (typeof raw.searchAdvanced !== 'function' || typeof raw.searchWithDomains !== 'function' || typeof raw.extractMany !== 'function') {
    throw new Error('Tavily must implement searchAdvanced, searchWithDomains and extractMany');
  }
  const transport = createTransport(() => json(TAVILY_SEARCH));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  let advanced;
  let domainsResult;
  let extracted;
  try {
    advanced = await raw.searchAdvanced({ query: SEARCH_QUERY, maxResults: 5 }, undefined);
    domainsResult = await raw.searchWithDomains(requestFor('tavily', 'search'), ['nodejs.org'], undefined);
    extracted = await raw.extractMany([FETCH_URL], {}, undefined);
  } catch (error) {
    throw new Error(`Tavily additional entry point threw: ${oneLine(error?.message ?? error)}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assertSearchShape(advanced, 'tavily searchAdvanced');
  assertSearchShape(domainsResult, 'tavily searchWithDomains');
  if (!transport.calls.some((call) => includeDomainsOf(call.body).some((domain) => domain === 'nodejs.org'))) {
    throw new Error('Tavily searchWithDomains dropped the supplied domains');
  }
  if (!Array.isArray(extracted?.results) || !Array.isArray(extracted?.failed)) {
    throw new Error('Tavily extractMany must answer { results, failed }');
  }
  if (extracted.results.length === 0) throw new Error('Tavily extractMany mapped the batch response to zero results');
  const callers = await extraEntryCallers();
  return `${domains.join(', ')} implements ${defined.join(', ')}; keyed methods cover them; ${callers} caller probe(s) checked`;
}

async function extraEntryCallers() {
  const sources = await collectSources(resolve(ROOT, 'src'));
  let checked = 0;
  for (const source of sources) {
    for (const name of EXTRA_ENTRY_POINTS) {
      const callPattern = new RegExp(`\\.${name}\\s*\\(`, 'u');
      if (!callPattern.test(source.text)) continue;
      const probePattern = new RegExp(`typeof\\s+[\\w$]+(?:\\.[\\w$]+)*\\.${name}\\s*[!=]==`, 'u');
      if (!probePattern.test(source.text)) {
        throw new Error(`${source.rel} calls ${name}() without probing it exists first`);
      }
      checked += 1;
    }
  }
  return checked;
}

export async function b8ToolRegistryAndCredentialLogs() {
  const registered = [];
  const search = [];
  const fetch = [];
  const ctx = {
    web: {
      registerSearchProvider(provider) {
        search.push(provider.id);
      },
      registerFetchProvider(provider) {
        fetch.push(provider.id);
      },
    },
    credentials: { resolve: async () => undefined },
    tools: {
      register(definition) {
        registered.push(definition?.name);
      },
    },
  };
  apply(ctx, {});
  if (registered.length !== 0) throw new Error(`apply() registered ${registered.length} model-facing tool(s): ${registered.join(', ')}`);
  if (inject.includes('tools')) throw new Error("the plugin still injects the host's tools service");
  if (search.length === 0 || fetch.length === 0) throw new Error('apply() registered no web provider, so the probe proved nothing');
  const sources = await collectSources(resolve(ROOT, 'src/tools'));
  if (sources.length === 0) throw new Error('no source files under src/tools');
  for (const source of sources) {
    if (/console\.[a-z]+\(/u.test(source.text)) throw new Error(`${source.rel} writes to the console, which can carry a cookie`);
    if (/process\.env/u.test(source.text)) throw new Error(`${source.rel} reads process.env instead of the credential store`);
    if (/apiKeyEnv/u.test(source.text))
      throw new Error(`${source.rel} resolves a credential reference itself instead of taking it from settings`);
    for (const line of source.text.split('\n')) {
      if (!/(?:Error\(|upstreamChanged\(|console\.)/u.test(line)) continue;
      if (/\$\{[^}]*\b(?:cookie|jar|token|authorization|authToken)\b[^}]*\}/iu.test(line)) {
        throw new Error(`${source.rel} interpolates a credential into an error or log line: ${line.trim()}`);
      }
    }
  }
  return `${search.length} search + ${fetch.length} fetch provider(s), 0 tools, ${sources.length} tool files`;
}

export async function b9ProviderBoundaries() {
  const providers = await collectSources(resolve(ROOT, 'src/providers'));
  if (providers.length === 0) throw new Error('no provider source files found');
  for (const source of providers) {
    if (/process\.env/u.test(source.text)) throw new Error(`${source.rel} reads process.env; credentials must come from resolveKey`);
    if (/ctx\.config/u.test(source.text)) throw new Error(`${source.rel} touches ctx.config; settings must come from the thunk`);
    if (/this\.settings\s*=\s*[^;\n]*\(/u.test(source.text)) {
      throw new Error(`${source.rel} calls the settings thunk in the constructor and caches the result`);
    }
    if (/this\.settings\s*=\s*\{/u.test(source.text)) throw new Error(`${source.rel} caches a settings object instead of the thunk`);
    if (/from '\.\.\/index\.ts'/u.test(source.text)) throw new Error(`${source.rel} imports index.ts; the dependency direction breaks`);
    if (source.rel === 'src/providers/shared.ts') continue;
    const direct = source.rel !== 'src/providers/anysearchClient.ts';
    for (const line of source.text.split('\n')) {
      const callsFetch = /(?<![\w.])fetch\s*\(/u.test(line) && !/\basync fetch\s*\(/u.test(line);
      if (callsFetch && direct) throw new Error(`${source.rel} calls fetch( directly instead of src/http.ts or providerOperation`);
    }
  }
  const httpProvider = await readFile(resolve(ROOT, 'src/providers/http.ts'), 'utf8');
  if (!/from '\.\.\/pinnedFetch\.ts'/u.test(httpProvider))
    throw new Error('src/providers/http.ts must reach the network through pinnedFetch');
  const providersById = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const entry = providerEntry(id);
    if (entry.capabilities.length === 0) throw new Error(`${id}: catalog entry declares no capability`);
    if (entry.settingsKey === undefined) throw new Error(`${id}: catalog entry declares no settingsKey`);
    if (!['free', 'keyless', 'paid'].includes(entry.tier)) throw new Error(`${id}: catalog entry declares tier ${String(entry.tier)}`);
    for (const capability of entry.capabilities) {
      const method = capability === 'search' || capability === 'fetch' ? capability : undefined;
      if (method === undefined) continue;
      if (typeof providersById[id]?.[method] !== 'function') {
        throw new Error(`${id}: catalog declares ${capability} but the provider has no ${method}() method`);
      }
    }
  }
  return `${providers.length} provider files, ${PROVIDER_IDS.length} catalog entries complete`;
}
