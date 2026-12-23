import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { providerEntry, type ProviderCatalogEntry } from '../../src/catalog.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES } from '../../src/roles.ts';

type ParsedValue = string | number | boolean | ParsedValue[] | ParsedMap;

interface ParsedMap {
  [key: string]: ParsedValue;
}

const root = join(import.meta.dirname, '..', '..', 'references', 'providers');
const projectRoot = join(root, '..', '..');
const providers = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'exa'] as const;
const accessPaths: Readonly<
  Record<
    string,
    {
      credential: string;
      registration: string;
      route: string;
      automaticPaidCalls: boolean;
      automaticPaidCallsRequireKey: boolean;
    }
  >
> = Object.freeze({
  anysearch: {
    credential: 'optional',
    registration: 'recommended',
    route: 'key-then-public',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  keenable: {
    credential: 'optional',
    registration: 'recommended',
    route: 'key-then-public',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  tavily: {
    credential: 'optional',
    registration: 'recommended',
    route: 'key-then-public',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  firecrawl: {
    credential: 'optional',
    registration: 'recommended',
    route: 'key-then-public',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  tinyfish: {
    credential: 'required',
    registration: 'required',
    route: 'keyed',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  'crawl4ai': {
    credential: 'required',
    registration: 'required',
    route: 'key-and-provider-response',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  zhihu: {
    credential: 'required',
    registration: 'required',
    route: 'keyed',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  exa: {
    credential: 'optional',
    registration: 'recommended',
    route: 'key-then-public',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
});
const quotaDescriptions: Readonly<Record<string, string>> = Object.freeze({
  anysearch: 'Configured keys use the official AnySearch API under the account; without a key the adapter uses the anonymous public path',
  keenable: 'The adapter uses account endpoints with a key and /public endpoints without a key. Both routes send X-Keenable-Title.',
  tavily: 'Configured keys use the official Tavily API under the account; without a key the adapter sends X-Tavily-Access-Mode: keyless',
  firecrawl: 'Configured keys use the official Firecrawl API under the account; without a key the adapter uses the anonymous path',
  tinyfish:
    'Requires a key; configured keys call TinySearch and TinyFetch directly, while Wallet balance is only read on explicit manual query',
  'crawl4ai':
    'Requires a key; configured keys call the official tools directly, while x-c4-balance headers and rate-limit responses are observed without preflight',
  zhihu:
    'Requires a key; configured keys call the official search endpoints directly, while daily quota is only read on explicit manual query',
  exa: 'Configured keys use the official Exa Search and Contents APIs under the account; without an official-route key the adapter uses the public MCP path',
});
const requestPaths: Readonly<Record<string, readonly string[]>> = Object.freeze({
  anysearch: ['/v1/search', '/v1/extract'],
  keenable: ['/v1/search', '/v1/search/public', '/v1/fetch', '/v1/fetch/public'],
  tavily: ['/search', '/extract'],
  firecrawl: ['/v2/search', '/v2/scrape'],
  tinyfish: ['https://api.search.tinyfish.ai/', 'https://api.fetch.tinyfish.ai/', 'https://agent.tinyfish.ai/v1/wallet'],
  'crawl4ai': ['/tools/search', '/tools/scrape'],
  zhihu: ['/api/v1/content/global_search', '/api/v1/content/zhihu_search', '/api/v1/quota'],
  exa: ['https://api.exa.ai/search', 'https://api.exa.ai/contents', 'https://mcp.exa.ai/mcp'],
});
const apiVersions: Readonly<Record<string, string>> = Object.freeze({
  anysearch: 'v1',
  keenable: 'v1',
  tavily: 'unversioned',
  firecrawl: 'v2',
  tinyfish: 'unversioned TinySearch/TinyFetch; wallet v1',
  'crawl4ai': 'Cloud toolkit unversioned; open-source library docs v0.9.x',
  zhihu: 'v1',
  exa: 'unversioned REST; MCP protocol 2025-06-18',
});
const enforcementModes: Readonly<Record<string, string>> = Object.freeze({
  anysearch: 'upstream-response',
  keenable: 'upstream-response',
  tavily: 'upstream-response',
  firecrawl: 'upstream-response',
  tinyfish: 'upstream-response',
  'crawl4ai': 'response-observation',
  zhihu: 'upstream-response',
  exa: 'upstream-response',
});
const dynamicRendering: Readonly<Record<string, string | boolean>> = Object.freeze({
  anysearch: 'UNRESOLVED',
  keenable: 'UNRESOLVED',
  tavily: 'UNRESOLVED',
  firecrawl: true,
  tinyfish: true,
  'crawl4ai': true,
  zhihu: 'UNRESOLVED',
  exa: true,
});
const quotaKeys = [
  'credits',
  'rate_limit',
  'concurrency',
  'search_allowance',
  'search_rate_limit',
  'fetch_allowance',
  'fetch_rate_limit',
  'unit_costs',
  'failure_billing',
  'shared_pool',
  'wallet',
  'reset',
] as const;
const linkKeys = ['official_docs', 'official_pricing', 'official_signup', 'repository', 'api_base_url'] as const;

function parseScalar(raw: string): ParsedValue {
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const body = raw.slice(1, -1).trim();
    if (body.length === 0) return [];
    return body
      .split(',')
      .map((item) => {
        const trimmed = item.trim();
        return trimmed.startsWith("'") && trimmed.endsWith("'") ? trimmed.slice(1, -1) : trimmed;
      })
      .filter((item) => item.length > 0);
  }
  if (raw === 'true' || raw === 'True') return true;
  if (raw === 'false' || raw === 'False') return false;
  if (/^-?\d+(?:\.\d+)?$/u.test(raw)) return Number(raw);
  return raw;
}

function parseFrontmatter(source: string): ParsedMap {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(source);
  if (match === null) throw new Error('missing frontmatter');
  const parsed: ParsedMap = {};
  const stack: Array<{ indent: number; target: ParsedMap }> = [{ indent: -1, target: parsed }];
  const lines = match[1].split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (rawLine.trim().length === 0) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    const colon = line.indexOf(':');
    if (colon <= 0) throw new Error(`invalid frontmatter line: ${line}`);
    const key = line.slice(0, colon).trim();
    const raw = line.slice(colon + 1).trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].target;
    let nextIndex = index + 1;
    while (nextIndex < lines.length && lines[nextIndex].trim().length === 0) nextIndex += 1;
    const nextTrimmed = nextIndex < lines.length ? lines[nextIndex].trim() : '';
    const array = raw || nextTrimmed;
    if (array.startsWith('[')) {
      if (!raw) index = nextIndex;
      const parts = [array];
      while (!parts[parts.length - 1].endsWith(']')) {
        index += 1;
        if (index === lines.length || /^\s*[\w-]+\s*:/u.test(lines[index])) throw new Error(`unterminated array: ${key}`);
        parts.push(lines[index].trim());
      }
      parent[key] = parseScalar(parts.join(' '));
    } else if (raw.length === 0) {
      const child: ParsedMap = {};
      parent[key] = child;
      stack.push({ indent, target: child });
    } else {
      parent[key] = parseScalar(raw);
    }
  }
  return parsed;
}

function objectValue(value: ParsedValue | undefined, label: string): ParsedMap {
  if (value === undefined || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a map`);
  return value;
}

function stringValue(value: ParsedValue | undefined, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  return value;
}

function stringOrBooleanValue(value: ParsedValue | undefined, label: string): string | boolean {
  if (typeof value !== 'string' && typeof value !== 'boolean') throw new Error(`${label} must be a string or boolean`);
  return value;
}

function booleanValue(value: ParsedValue | undefined, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function stringArrayValue(value: ParsedValue | undefined, label: string): string[] {
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) {
    throw new Error(`${label} must be a string array`);
  }
  return value;
}

function collectStrings(value: ParsedValue, output: string[]): void {
  if (typeof value === 'string') {
    output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output);
    return;
  }
  if (typeof value === 'object') {
    for (const nested of Object.values(value)) collectStrings(nested, output);
  }
}

function catalogEntry(id: string): ProviderCatalogEntry {
  const entry = providerEntry(id);
  if (entry === undefined) throw new Error(`catalog missing ${id}`);
  return entry;
}

function catalogWebsiteUrl(entry: ProviderCatalogEntry): string {
  if (typeof entry.website !== 'string') throw new Error(`${entry.id} catalog website must be a link`);
  const match = /\[[^\]]+\]\((https:\/\/[^)]+)\)/u.exec(entry.website);
  if (match === null) throw new Error(`${entry.id} catalog website missing URL`);
  return match[1];
}

function readReference(provider: string): ParsedMap {
  return parseFrontmatter(readFileSync(join(root, `${provider}.md`), 'utf8'));
}

function expectedRouting(id: string): ParsedMap {
  const qualityIntents = Object.entries(SEARCH_ROLES.zh)
    .filter(([, row]) => row?.quality.includes(id) === true)
    .map(([intent]) => intent);
  const fastIntents = Object.entries(SEARCH_ROLES.zh)
    .filter(([, row]) => row?.fast?.includes(id) === true)
    .map(([intent]) => intent);
  return {
    search_default_order: DEFAULT_SEARCH_ORDERS.defaultSearchOrder.includes(id),
    chinese_search_order: DEFAULT_SEARCH_ORDERS.chineseSearchOrder.includes(id),
    fetch_order: DEFAULT_SEARCH_ORDERS.fetchOrder.includes(id),
    clean_fetch_order: DEFAULT_SEARCH_ORDERS.cleanFetchOrder.includes(id),
    quality_intents: qualityIntents,
    fast_intents: fastIntents,
  };
}

describe('provider references', () => {
  it('keeps the next field separate and rejects unfinished lists', () => {
    for (const start of ['tools: [search,', 'tools:\n  [search,']) {
      expect(parseFrontmatter(`---\n${start}\n  fetch]\nready: true\n---`)).toEqual({ tools: ['search', 'fetch'], ready: true });
      for (const end of ['fetch', 'fetch\nready: true', 'fetch\nother: [value]']) {
        expect(() => parseFrontmatter(`---\n${start}\n  ${end}\n---`)).toThrow('unterminated array: tools');
      }
    }
  });

  it('keeps all eight entries aligned with the catalog, routing and source-backed facts', () => {
    for (const provider of providers) {
      const reference = readReference(provider);
      const catalog = catalogEntry(provider);
      const capabilities = objectValue(reference.capabilities, `${provider} capabilities`);
      const quota = objectValue(reference.quota, `${provider} quota`);
      const routing = objectValue(reference.routing, `${provider} routing`);
      const access = objectValue(routing.access, `${provider} routing.access`);
      const integration = objectValue(reference.integration, `${provider} integration`);
      const safety = objectValue(reference.safety, `${provider} safety`);
      const validation = objectValue(reference.validation, `${provider} validation`);
      const boundaries = objectValue(reference.boundaries, `${provider} boundaries`);
      const verification = objectValue(reference.verification, `${provider} verification`);
      const catalogIds = stringArrayValue(reference.catalog_ids, `${provider} catalog_ids`);

      expect(stringValue(reference.id, `${provider} id`)).toBe(provider);
      expect(stringValue(reference.name, `${provider} name`).length).toBeGreaterThan(0);
      expect(catalogIds[0]).toBe(provider);
      if (provider === 'zhihu') expect(catalogIds).toEqual(['zhihu', 'zhihu-site']);
      expect(booleanValue(capabilities.search, `${provider} capabilities.search`)).toBe(catalog.capabilities.includes('search'));
      expect(booleanValue(capabilities.fetch, `${provider} capabilities.fetch`)).toBe(catalog.capabilities.includes('fetch'));
      expect(booleanValue(capabilities.domain_search, `${provider} capabilities.domain_search`)).toBe(
        catalog.capabilities.includes('domainSearch'),
      );
      expect(stringOrBooleanValue(capabilities.dynamic_rendering, `${provider} capabilities.dynamic_rendering`)).toBe(
        dynamicRendering[provider],
      );
      const quotaDescription = stringValue(quota.description, `${provider} quota.description`);
      expect(quotaDescription).toBe(quotaDescriptions[provider]);
      expect(stringValue(quota.enforcement, `${provider} quota.enforcement`)).toBe(enforcementModes[provider]);
      for (const key of quotaKeys) {
        expect(stringValue(quota[key], `${provider} quota.${key}`).length).toBeGreaterThan(0);
      }
      expect(stringValue(integration.api_version, `${provider} integration.api_version`)).toBe(apiVersions[provider]);
      expect(stringValue(integration.credential_header, `${provider} integration.credential_header`).length).toBeGreaterThan(0);
      expect(stringValue(integration.source_url, `${provider} integration.source_url`).length).toBeGreaterThan(0);
      expect(stringArrayValue(integration.request_paths, `${provider} integration.request_paths`)).toEqual([...requestPaths[provider]]);
      expect(stringValue(integration.search_role, `${provider} integration.search_role`).length).toBeGreaterThan(0);
      expect(stringValue(integration.fetch_role, `${provider} integration.fetch_role`).length).toBeGreaterThan(0);
      expect(stringArrayValue(integration.applied_operators, `${provider} integration.applied_operators`).length).toBeGreaterThanOrEqual(0);

      const expectedAccess = accessPaths[provider];
      const credential = stringValue(access.credential, `${provider} routing.access.credential`);
      const route = stringValue(access.route, `${provider} routing.access.route`);
      expect(credential).toBe(expectedAccess.credential);
      expect(stringValue(access.registration, `${provider} routing.access.registration`)).toBe(expectedAccess.registration);
      expect(route).toBe(expectedAccess.route);
      expect(booleanValue(access.automatic_paid_calls, `${provider} routing.access.automatic_paid_calls`)).toBe(
        expectedAccess.automaticPaidCalls,
      );
      expect(booleanValue(access.automatic_paid_calls_require_key, `${provider} routing.access.automatic_paid_calls_require_key`)).toBe(
        expectedAccess.automaticPaidCallsRequireKey,
      );
      if (credential === 'optional') {
        expect(route).toBe('key-then-public');
        expect(quotaDescription).toMatch(/without (?:a key|an official-route key)/u);
      } else {
        expect(route).not.toBe('key-then-public');
        expect(quotaDescription).toMatch(/^Requires a key/u);
      }
      expect(stringValue(routing.fallback_class, `${provider} routing.fallback_class`).length).toBeGreaterThan(0);
      expect(booleanValue(routing.search_default_order, `${provider} routing.search_default_order`)).toBe(
        DEFAULT_SEARCH_ORDERS.defaultSearchOrder.includes(provider),
      );
      expect(booleanValue(routing.chinese_search_order, `${provider} routing.chinese_search_order`)).toBe(
        DEFAULT_SEARCH_ORDERS.chineseSearchOrder.includes(provider),
      );
      expect(booleanValue(routing.fetch_order, `${provider} routing.fetch_order`)).toBe(
        DEFAULT_SEARCH_ORDERS.fetchOrder.includes(provider),
      );
      expect(booleanValue(routing.clean_fetch_order, `${provider} routing.clean_fetch_order`)).toBe(
        DEFAULT_SEARCH_ORDERS.cleanFetchOrder.includes(provider),
      );
      const expected = expectedRouting(provider);
      expect(stringArrayValue(routing.quality_intents, `${provider} routing.quality_intents`)).toEqual(expected.quality_intents);
      expect(stringArrayValue(routing.fast_intents, `${provider} routing.fast_intents`)).toEqual(expected.fast_intents);
      expect(stringArrayValue(routing.model_visible_tools, `${provider} routing.model_visible_tools`)).toEqual(
        catalog.capabilities.includes('fetch') ? ['web_search', 'web_fetch'] : ['web_search'],
      );

      expect(booleanValue(safety.private_network_blocked, `${provider} safety.private_network_blocked`)).toBe(true);
      expect(stringValue(safety.login_wall_behavior, `${provider} safety.login_wall_behavior`)).toBe('stop');
      expect(stringValue(safety.challenge_page_behavior, `${provider} safety.challenge_page_behavior`)).toBe('stop');
      expect(stringValue(safety.source_url_validation, `${provider} safety.source_url_validation`)).toBe('required');
      expect(stringValue(validation.status, `${provider} validation.status`)).toBe('UNRESOLVED');
      expect(stringValue(validation.last_checked, `${provider} validation.last_checked`)).toBe('2026-12-22');
      for (const key of ['dynamic_rendering', 'self_hosted', 'cloud'] as const) {
        expect(stringValue(boundaries[key], `${provider} boundaries.${key}`).length).toBeGreaterThan(0);
      }
      for (const key of linkKeys) {
        const value = stringValue(reference[key], `${provider} ${key}`);
        expect(value === 'UNRESOLVED' || value.startsWith('https://')).toBe(true);
      }
      expect(stringValue(reference.official_docs, `${provider} official_docs`)).toMatch(/^https:\/\//u);
      expect(stringValue(reference.official_pricing, `${provider} official_pricing`)).toMatch(/^https:\/\//u);
      expect(stringValue(reference.official_signup, `${provider} official_signup`)).toMatch(/^https:\/\//u);
      const strings: string[] = [];
      collectStrings(reference, strings);
      expect(strings).toContain(catalogWebsiteUrl(catalog));
      if (typeof catalog.signupUrl === 'string') expect(strings).toContain(catalog.signupUrl);

      expect(stringValue(verification.oracle, `${provider} verification.oracle`)).toBe(
        'pnpm exec vitest run e2e/oracles/provider-references.test.ts',
      );
      const entries = stringArrayValue(verification.entries, `${provider} verification.entries`);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) expect(existsSync(join(projectRoot, entry))).toBe(true);
    }
  });

  it('records AnySearch and Keenable official plans, reset and source URL semantics', () => {
    const anysearch = readReference('anysearch');
    const anysearchQuota = objectValue(anysearch.quota, 'anysearch quota');
    const anysearchIntegration = objectValue(anysearch.integration, 'anysearch integration');
    const anysearchBoundaries = objectValue(anysearch.boundaries, 'anysearch boundaries');
    expect(stringValue(anysearchQuota.credits, 'anysearch credits')).toContain('20 calls/day');
    expect(stringValue(anysearchQuota.credits, 'anysearch credits')).toContain('1000 calls/day');
    expect(stringValue(anysearchQuota.rate_limit, 'anysearch rate_limit')).toContain('5 QPS');
    expect(stringValue(anysearchQuota.rate_limit, 'anysearch rate_limit')).toContain('20 QPS');
    expect(stringValue(anysearchQuota.failure_billing, 'anysearch failure_billing')).toContain('free-plan Extract 4XX');
    expect(stringValue(anysearchQuota.shared_pool, 'anysearch shared_pool')).toContain('Search and Extract share');
    expect(stringValue(anysearchQuota.reset, 'anysearch reset')).toContain('00:00 UTC');
    expect(stringValue(anysearchIntegration.source_url, 'anysearch source_url')).toContain('requested URL');
    expect(stringValue(anysearchBoundaries.dynamic_rendering, 'anysearch dynamic_rendering')).toContain('rendering is not guaranteed');
    expect(
      stringArrayValue(objectValue(anysearch.verification, 'anysearch verification').entries, 'anysearch verification entries'),
    ).toContain('e2e/oracles/anysearch-private-matrix.test.ts');

    const keenable = readReference('keenable');
    const keenableQuota = objectValue(keenable.quota, 'keenable quota');
    const keenableIntegration = objectValue(keenable.integration, 'keenable integration');
    expect(stringValue(keenableIntegration.credential_header, 'keenable credential_header')).toContain(
      'X-Keenable-Title (all search and fetch requests)',
    );
    const keenableRouting = objectValue(keenable.routing, 'keenable routing');
    expect(stringValue(keenableRouting.primary_role, 'keenable primary_role')).not.toMatch(/\bpreflight\b/iu);
    expect(stringValue(keenableIntegration.source_url, 'keenable source_url')).toContain('final URL');
    expect(stringValue(keenableIntegration.source_url, 'keenable source_url')).toContain('requested URL');
    expect(stringValue(keenableQuota.credits, 'keenable credits')).toContain('100,000 requests/month');
    expect(stringValue(keenableQuota.rate_limit, 'keenable rate_limit')).toContain('10 requests/second');
    expect(stringValue(keenableQuota.failure_billing, 'keenable failure_billing')).toContain('Failed calls cost nothing');
    expect(stringValue(keenableQuota.shared_pool, 'keenable shared_pool')).toContain('Search and Fetch share');
    expect(stringValue(keenableQuota.reset, 'keenable reset')).toContain('activation day');
    expect(stringValue(keenable.official_auth_docs, 'keenable official_auth_docs')).toBe('https://docs.keenable.ai/authentication');
    expect(stringValue(keenable.official_rate_limit_docs, 'keenable official_rate_limit_docs')).toBe(
      'https://docs.keenable.ai/rate-limits',
    );
  });

  it('records Tavily and Firecrawl plans, billing, dynamic rendering and URL semantics', () => {
    const tavily = readReference('tavily');
    const tavilyQuota = objectValue(tavily.quota, 'tavily quota');
    const tavilyIntegration = objectValue(tavily.integration, 'tavily integration');
    const tavilyBoundaries = objectValue(tavily.boundaries, 'tavily boundaries');
    expect(stringValue(tavilyIntegration.credential_header, 'tavily credential_header')).toContain('X-Tavily-Access-Mode: keyless');
    expect(stringValue(tavilyIntegration.source_url, 'tavily source_url')).toContain('requested URL');
    expect(stringValue(tavilyQuota.credits, 'tavily credits')).toContain('1,000 credits/month');
    expect(stringValue(tavilyQuota.rate_limit, 'tavily rate_limit')).toContain('100 RPM');
    expect(stringValue(tavilyQuota.unit_costs, 'tavily unit_costs')).toContain('per 5 successful URLs');
    expect(stringValue(tavilyQuota.failure_billing, 'tavily failure_billing')).toContain('Failed URL extractions are not charged');
    expect(stringValue(tavilyQuota.shared_pool, 'tavily shared_pool')).toContain('same account API credit pool');
    expect(stringValue(tavilyQuota.reset, 'tavily reset')).toContain('first day');
    expect(stringValue(tavilyBoundaries.dynamic_rendering, 'tavily dynamic_rendering')).toContain('basic depth');

    const firecrawl = readReference('firecrawl');
    const firecrawlQuota = objectValue(firecrawl.quota, 'firecrawl quota');
    const firecrawlIntegration = objectValue(firecrawl.integration, 'firecrawl integration');
    const firecrawlCapabilities = objectValue(firecrawl.capabilities, 'firecrawl capabilities');
    expect(stringValue(firecrawlIntegration.api_version, 'firecrawl api_version')).toBe('v2');
    expect(booleanValue(firecrawlCapabilities.dynamic_rendering, 'firecrawl dynamic_rendering')).toBe(true);
    expect(stringValue(firecrawlQuota.credits, 'firecrawl credits')).toContain('Free 1,000 credits/month');
    expect(stringValue(firecrawlQuota.concurrency, 'firecrawl concurrency')).toContain('Free 2');
    expect(stringValue(firecrawlQuota.failure_billing, 'firecrawl failure_billing')).toContain('401/403/429');
    expect(stringValue(firecrawlQuota.shared_pool, 'firecrawl shared_pool')).toContain('one credit balance');
    expect(stringValue(firecrawlQuota.reset, 'firecrawl reset')).toContain('Scale');
    expect(stringValue(firecrawlIntegration.source_url, 'firecrawl source_url')).toContain('metadata.url');
    expect(stringValue(firecrawl.official_rate_limit_docs, 'firecrawl official_rate_limit_docs')).toBe(
      'https://docs.firecrawl.dev/rate-limits',
    );
  });

  it('records TinyFish free allowances, Wallet boundary and browser fallback', () => {
    const reference = readReference('tinyfish');
    const quota = objectValue(reference.quota, 'tinyfish quota');
    const boundaries = objectValue(reference.boundaries, 'tinyfish boundaries');
    const integration = objectValue(reference.integration, 'tinyfish integration');
    expect(stringValue(quota.search_allowance, 'tinyfish search_allowance')).toBe('500 searches/hour on Hobby; resets daily at 00:00 UTC');
    expect(stringValue(quota.search_rate_limit, 'tinyfish search_rate_limit')).toBe('30 requests/minute on Hobby; 150 on Builder');
    expect(stringValue(quota.fetch_allowance, 'tinyfish fetch_allowance')).toBe(
      '1000 fetched URLs/day on Hobby; resets daily at 00:00 UTC',
    );
    expect(stringValue(quota.fetch_rate_limit, 'tinyfish fetch_rate_limit')).toBe('150 URLs/minute on Hobby; 250 on Builder');
    expect(stringValue(quota.wallet, 'tinyfish wallet')).toBe(
      'Hobby Search and Fetch do not consume Wallet; Builder bills Wallet; adapter reads Wallet only on manual query',
    );
    expect(stringValue(quota.credits, 'tinyfish credits')).toContain('Hobby');
    expect(stringValue(quota.credits, 'tinyfish credits')).toContain('Builder');
    expect(stringValue(quota.failure_billing, 'tinyfish failure_billing')).toBe('Failed calls are not counted in usage or billed units');
    expect(stringValue(quota.concurrency, 'tinyfish concurrency')).toBe('UNRESOLVED');
    expect(stringValue(quota.reset, 'tinyfish reset')).toContain('00:00 UTC');
    expect(stringValue(integration.source_url, 'tinyfish source_url')).toContain('final_url');
    expect(stringValue(boundaries.dynamic_rendering, 'tinyfish dynamic_rendering')).toContain('browser');
    expect(stringValue(reference.official_search_docs, 'tinyfish official_search_docs')).toBe('https://docs.tinyfish.ai/tinysearch');
    expect(stringValue(reference.official_fetch_docs, 'tinyfish official_fetch_docs')).toBe('https://docs.tinyfish.ai/tinyfetch');
  });

  it('records Crawl4AI shared credits and self-hosted boundary', () => {
    const reference = readReference('crawl4ai');
    const quota = objectValue(reference.quota, 'Crawl4AI quota');
    const boundaries = objectValue(reference.boundaries, 'Crawl4AI boundaries');
    const integration = objectValue(reference.integration, 'Crawl4AI integration');
    expect(stringValue(quota.credits, 'Crawl4AI credits')).toBe(
      'Free 1,000 credits/month; Starter 10,000/$10; Builder 125,000/$99; Scale 750,000/$499; Enterprise custom',
    );
    expect(stringValue(quota.rate_limit, 'Crawl4AI rate_limit')).toBe('Free 10 requests/minute; Starter 120; Builder 600; Scale 1,500');
    expect(stringValue(quota.concurrency, 'Crawl4AI concurrency')).toBe('Free 2; Starter 10; Builder 27; Scale 50');
    expect(stringValue(quota.unit_costs, 'Crawl4AI unit_costs')).toBe(
      '1 credit=$0.001; plain page 0.1, real browser page 0.8, hard site 3, search 1.1; cached result half',
    );
    expect(stringValue(quota.failure_billing, 'Crawl4AI failure_billing')).toBe('Failed calls are free; 504 timeout is free');
    expect(stringValue(quota.shared_pool, 'Crawl4AI shared_pool')).toBe(
      'All tools share one monthly credit pool; extra credits never expire',
    );
    expect(stringValue(quota.wallet, 'Crawl4AI wallet')).toBe(
      'Plan credits and extra credits; no separate Wallet balance endpoint used by this adapter',
    );
    expect(stringValue(quota.reset, 'Crawl4AI reset')).toContain('resets on the 1st');
    expect(stringValue(integration.source_url, 'Crawl4AI source_url')).toContain('requested URL');
    expect(stringValue(boundaries.dynamic_rendering, 'Crawl4AI dynamic_rendering')).toContain('real browser page');
    expect(stringValue(boundaries.self_hosted, 'Crawl4AI self_hosted')).toContain('Open-source library');
    expect(stringValue(boundaries.cloud, 'Crawl4AI cloud')).toContain('Hosted API');
    expect(stringValue(reference.official_docs, 'Crawl4AI official_docs')).toBe('https://docs.crawl4ai.com/');
    expect(stringValue(reference.official_pricing, 'Crawl4AI official_pricing')).toBe('https://crawl4ai.com/pricing');
  });

  it('records Zhihu pricing and Exa REST plus public MCP semantics', () => {
    const zhihu = readReference('zhihu');
    const zhihuQuota = objectValue(zhihu.quota, 'zhihu quota');
    const zhihuIntegration = objectValue(zhihu.integration, 'zhihu integration');
    expect(stringValue(zhihu.official_pricing, 'zhihu official_pricing')).toBe('https://developer.zhihu.com/docs?key=billing_price');
    expect(stringValue(zhihuQuota.credits, 'zhihu credits')).toContain('¥5 per 1,000');
    expect(stringValue(zhihuQuota.credits, 'zhihu credits')).toContain('¥20 per 1,000');
    expect(stringValue(zhihuQuota.failure_billing, 'zhihu failure_billing')).toContain('not charged');
    expect(stringValue(zhihuQuota.shared_pool, 'zhihu shared_pool')).toContain('Access Secrets');
    expect(stringValue(zhihuQuota.reset, 'zhihu reset')).toContain('00:00 Beijing');
    expect(stringValue(zhihuIntegration.source_url, 'zhihu source_url')).toContain('UTM');
    expect(stringArrayValue(objectValue(zhihu.verification, 'zhihu verification').entries, 'zhihu verification entries')).toContain(
      'e2e/contracts/check-required-key.ts',
    );

    const exa = readReference('exa');
    const exaQuota = objectValue(exa.quota, 'exa quota');
    const exaIntegration = objectValue(exa.integration, 'exa integration');
    const exaCapabilities = objectValue(exa.capabilities, 'exa capabilities');
    expect(stringValue(exa.official_docs, 'exa official_docs')).toBe('https://exa.ai/docs/reference/search');
    expect(stringValue(exa.official_fetch_docs, 'exa official_fetch_docs')).toBe('https://exa.ai/docs/reference/get-contents');
    expect(stringValue(exa.official_mcp_docs, 'exa official_mcp_docs')).toBe('https://exa.ai/docs/get-started/exa-mcp');
    expect(booleanValue(exaCapabilities.dynamic_rendering, 'exa dynamic_rendering')).toBe(true);
    expect(stringValue(exaQuota.failure_billing, 'exa failure_billing')).toContain('503');
    expect(stringValue(exaQuota.reset, 'exa reset')).toContain('first day');
    expect(stringValue(exaQuota.shared_pool, 'exa shared_pool')).toContain('team credit balance');
    expect(stringValue(exaIntegration.source_url, 'exa source_url')).toContain('public MCP');
    expect(stringArrayValue(objectValue(exa.verification, 'exa verification').entries, 'exa verification entries')).toContain(
      'e2e/contracts/check-exa-keyed.ts',
    );
  });

  it('documents paid-call permission and the configured-key requirement', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    expect(readme).toContain('- `verification`');
    expect(readme).toContain('`routing.access.credential` is `optional` or `required`');
    expect(readme).toContain('routing.access.automatic_paid_calls');
    expect(readme).toContain('routing.access.automatic_paid_calls_require_key');
    expect(readme).toMatch(/automatic mode must not create a paid path/u);
    expect(readme).toContain('not a claim that every call is charged');
  });
});
