import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { providerEntry, type ProviderCatalogEntry } from '../../src/catalog.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES } from '../../src/roles.ts';

type ParsedValue = string | number | boolean | ParsedValue[] | ParsedMap;

interface ParsedMap {
  [key: string]: ParsedValue;
}

const root = join(import.meta.dirname, '..', '..', 'references', 'providers');
const providers = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'exa'] as const;
const accessPaths: Readonly<Record<string, { credential: string; registration: string; route: string }>> = Object.freeze({
  anysearch: { credential: 'unused', registration: 'recommended', route: 'public-anonymous' },
  keenable: { credential: 'optional', registration: 'recommended', route: 'account-free-then-public' },
  tavily: { credential: 'optional', registration: 'recommended', route: 'account-free-then-public' },
  firecrawl: { credential: 'ignored', registration: 'recommended', route: 'anonymous' },
  tinyfish: { credential: 'required', registration: 'required', route: 'key-and-wallet-preflight' },
  'crawl4ai': { credential: 'required', registration: 'required', route: 'key-and-provider-response' },
  zhihu: { credential: 'required', registration: 'required', route: 'key-and-daily-quota' },
  exa: { credential: 'unused', registration: 'recommended', route: 'public-mcp' },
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
] as const;
const linkKeys = ['official_docs', 'official_pricing', 'official_signup', 'repository', 'api_base_url'] as const;

function parseScalar(raw: string): ParsedValue {
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const body = raw.slice(1, -1).trim();
    if (body.length === 0) return [];
    return body
      .split(',')
      .map((item) => item.trim())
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
  for (const rawLine of match[1].split(/\r?\n/u)) {
    if (rawLine.trim().length === 0) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    const colon = line.indexOf(':');
    if (colon <= 0) throw new Error(`invalid frontmatter line: ${line}`);
    const key = line.slice(0, colon).trim();
    const raw = line.slice(colon + 1).trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].target;
    if (raw.length === 0) {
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

function booleanValue(value: ParsedValue | undefined, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function numberValue(value: ParsedValue | undefined, label: string): number {
  if (typeof value !== 'number') throw new Error(`${label} must be a number`);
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
  it('keeps all eight entries aligned with the catalog, routing and unresolved fields', () => {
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
      expect(stringValue(quota.description, `${provider} quota.description`)).toBe(catalog.quota.en);

      const expectedAccess = accessPaths[provider];
      expect(stringValue(access.credential, `${provider} routing.access.credential`)).toBe(expectedAccess.credential);
      expect(stringValue(access.registration, `${provider} routing.access.registration`)).toBe(expectedAccess.registration);
      expect(stringValue(access.route, `${provider} routing.access.route`)).toBe(expectedAccess.route);
      expect(booleanValue(access.automatic_paid_calls, `${provider} routing.access.automatic_paid_calls`)).toBe(false);
      expect(stringValue(routing.fallback_class, `${provider} routing.fallback_class`).length).toBeGreaterThan(0);
      expect(stringValue(quota.enforcement, `${provider} quota.enforcement`).length).toBeGreaterThan(0);
      expect(stringValue(integration.search_role, `${provider} integration.search_role`).length).toBeGreaterThan(0);
      expect(stringValue(integration.fetch_role, `${provider} integration.fetch_role`).length).toBeGreaterThan(0);
      expect(stringArrayValue(integration.applied_operators, `${provider} integration.applied_operators`).length).toBeGreaterThanOrEqual(0);
      expect(stringArrayValue(integration.request_paths, `${provider} integration.request_paths`).length).toBeGreaterThan(0);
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

      for (const key of ['dynamic_rendering', 'self_hosted', 'cloud'] as const) {
        expect(stringValue(boundaries[key], `${provider} boundaries.${key}`).length).toBeGreaterThan(0);
      }
      for (const key of linkKeys) {
        const value = stringValue(reference[key], `${provider} ${key}`);
        expect(value === 'UNRESOLVED' || value.startsWith('https://')).toBe(true);
      }
      const strings: string[] = [];
      collectStrings(reference, strings);
      expect(strings).toContain(catalogWebsiteUrl(catalog));
      if (typeof catalog.signupUrl === 'string') expect(strings).toContain(catalog.signupUrl);

      if (provider !== 'tinyfish' && provider !== 'crawl4ai') {
        expect(stringValue(capabilities.dynamic_rendering, `${provider} capabilities.dynamic_rendering`)).toBe('UNRESOLVED');
        for (const key of quotaKeys) {
          expect(stringValue(quota[key], `${provider} quota.${key}`)).toBe('UNRESOLVED');
        }
        for (const key of ['dynamic_rendering', 'self_hosted', 'cloud'] as const) {
          expect(stringValue(boundaries[key], `${provider} boundaries.${key}`)).toBe('UNRESOLVED');
        }
      }
    }
  });

  it('records TinyFish free allowances, Wallet boundary and browser fallback', () => {
    const reference = readReference('tinyfish');
    const quota = objectValue(reference.quota, 'tinyfish quota');
    const boundaries = objectValue(reference.boundaries, 'tinyfish boundaries');
    expect(stringValue(quota.search_allowance, 'tinyfish search_allowance')).toBe('500 searches/hour');
    expect(stringValue(quota.search_rate_limit, 'tinyfish search_rate_limit')).toBe('30 requests/minute');
    expect(stringValue(quota.fetch_allowance, 'tinyfish fetch_allowance')).toBe('1000 fetched URLs/day');
    expect(stringValue(quota.fetch_rate_limit, 'tinyfish fetch_rate_limit')).toBe('150 requests/minute');
    expect(stringValue(quota.wallet, 'tinyfish wallet')).toBe('Search and Fetch do not consume Wallet balance');
    expect(stringValue(quota.credits, 'tinyfish credits')).toBe('UNRESOLVED');
    expect(stringValue(quota.concurrency, 'tinyfish concurrency')).toBe('UNRESOLVED');
    expect(stringValue(boundaries.dynamic_rendering, 'tinyfish dynamic_rendering')).toContain('public pages');
    expect(stringValue(reference.official_search_docs, 'tinyfish official_search_docs')).toBe('https://docs.tinyfish.ai/tinysearch');
    expect(stringValue(reference.official_fetch_docs, 'tinyfish official_fetch_docs')).toBe('https://docs.tinyfish.ai/tinyfetch');
  });

  it('records Crawl4AI shared credits and self-hosted boundary', () => {
    const reference = readReference('crawl4ai');
    const quota = objectValue(reference.quota, 'Crawl4AI quota');
    const boundaries = objectValue(reference.boundaries, 'Crawl4AI boundaries');
    expect(stringValue(quota.credits, 'Crawl4AI credits')).toBe('1000 credits/month');
    expect(stringValue(quota.rate_limit, 'Crawl4AI rate_limit')).toBe('10 requests/minute');
    expect(numberValue(quota.concurrency, 'Crawl4AI concurrency')).toBe(2);
    expect(stringValue(quota.unit_costs, 'Crawl4AI unit_costs')).toBe(
      'plain page 0.1 credit; real browser page 0.8 credit; hard site 3 credits',
    );
    expect(stringValue(quota.failure_billing, 'Crawl4AI failure_billing')).toBe('Failed calls are free');
    expect(stringValue(quota.shared_pool, 'Crawl4AI shared_pool')).toBe(
      'scrape, extract, search, serp and answer share the same monthly credit pool',
    );
    expect(stringValue(quota.wallet, 'Crawl4AI wallet')).toBe('UNRESOLVED');
    expect(stringValue(boundaries.dynamic_rendering, 'Crawl4AI dynamic_rendering')).toContain('dynamic public page');
    expect(stringValue(boundaries.self_hosted, 'Crawl4AI self_hosted')).toContain('Open-source library');
    expect(stringValue(boundaries.cloud, 'Crawl4AI cloud')).toContain('Hosted API');
    expect(stringValue(reference.official_docs, 'Crawl4AI official_docs')).toBe('https://docs.crawl4ai.com/');
    expect(stringValue(reference.official_pricing, 'Crawl4AI official_pricing')).toBe('https://crawl4ai.com/pricing');
  });
});
