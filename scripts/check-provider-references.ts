#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createInvariantRegistry, equal, ok, runChecks, same } from './gates-lib.ts';
import { providerEntry, type ProviderCatalogEntry } from '../src/catalog.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES } from '../src/roles.ts';
import { DEFAULT_SETTINGS, providerSettings } from '../src/settings.ts';

type ParsedValue = string | number | boolean | ParsedValue[] | ParsedMap;

interface ParsedMap {
  [key: string]: ParsedValue;
}

const repositoryRoot = resolve(import.meta.dirname, '..');
const defaultReferences = join(repositoryRoot, 'references', 'providers');
const PROVIDERS: readonly string[] = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'exa'];
const QUOTA_KEYS: readonly string[] = [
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
];
const LINK_KEYS: readonly string[] = ['official_docs', 'official_pricing', 'official_signup', 'repository', 'api_base_url'];
const OPERATOR_KINDS: ReadonlySet<string> = new Set(['site', 'lang', 'date', 'language', 'news']);

const ACCESS_PATHS: Readonly<
  Record<
    string,
    {
      readonly credential: string;
      readonly registration: string;
      readonly route: string;
      readonly automaticPaidCalls: boolean;
      readonly automaticPaidCallsRequireKey: boolean;
    }
  >
> = {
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
  crawl4ai: {
    credential: 'required',
    registration: 'required',
    route: 'key-and-provider-response',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
  zhihu: { credential: 'required', registration: 'required', route: 'keyed', automaticPaidCalls: true, automaticPaidCallsRequireKey: true },
  exa: {
    credential: 'optional',
    registration: 'recommended',
    route: 'key-then-public',
    automaticPaidCalls: true,
    automaticPaidCallsRequireKey: true,
  },
};

const QUOTA_DESCRIPTIONS: Readonly<Record<string, string>> = {
  anysearch: 'Configured keys use the official AnySearch API under the account; without a key the adapter uses the anonymous public path',
  keenable: 'The adapter uses account endpoints with a key and /public endpoints without a key. Both routes send X-Keenable-Title.',
  tavily: 'Configured keys use the official Tavily API under the account; without a key the adapter sends X-Tavily-Access-Mode: keyless',
  firecrawl: 'Configured keys use the official Firecrawl API under the account; without a key the adapter uses the anonymous path',
  tinyfish:
    'Requires a key; configured keys call TinySearch and TinyFetch directly, while Wallet balance is only read on explicit manual query',
  crawl4ai:
    'Requires a key; configured keys call the official tools directly, while x-c4-balance headers and rate-limit responses are observed without preflight',
  zhihu:
    'Requires a key; configured keys call the official search endpoints directly, while daily quota is only read on explicit manual query',
  exa: 'Configured keys use the official Exa Search and Contents APIs under the account; without an official-route key the adapter uses the public MCP path',
};

const REQUEST_PATHS: Readonly<Record<string, readonly string[]>> = {
  anysearch: ['/v1/search', '/v1/extract'],
  keenable: ['/v1/search', '/v1/search/public', '/v1/fetch', '/v1/fetch/public'],
  tavily: ['/search', '/extract'],
  firecrawl: ['/v2/search', '/v2/scrape'],
  tinyfish: ['https://api.search.tinyfish.ai/', 'https://api.fetch.tinyfish.ai/', 'https://agent.tinyfish.ai/v1/wallet'],
  crawl4ai: ['/tools/search', '/tools/scrape'],
  zhihu: ['/api/v1/content/global_search', '/api/v1/content/zhihu_search', '/api/v1/quota'],
  exa: ['https://api.exa.ai/search', 'https://api.exa.ai/contents', 'https://mcp.exa.ai/mcp'],
};

const API_VERSIONS: Readonly<Record<string, string>> = {
  anysearch: 'v1',
  keenable: 'v1',
  tavily: 'unversioned',
  firecrawl: 'v2',
  tinyfish: 'unversioned TinySearch/TinyFetch; wallet v1',
  crawl4ai: 'Cloud toolkit unversioned; open-source library docs v0.9.x',
  zhihu: 'v1',
  exa: 'unversioned REST; MCP protocol 2025-06-18',
};

const ENFORCEMENT_MODES: Readonly<Record<string, string>> = {
  anysearch: 'upstream-response',
  keenable: 'upstream-response',
  tavily: 'upstream-response',
  firecrawl: 'upstream-response',
  tinyfish: 'upstream-response',
  crawl4ai: 'response-observation',
  zhihu: 'upstream-response',
  exa: 'upstream-response',
};

const DYNAMIC_RENDERING: Readonly<Record<string, string | boolean>> = {
  anysearch: 'UNRESOLVED',
  keenable: 'UNRESOLVED',
  tavily: 'UNRESOLVED',
  firecrawl: true,
  tinyfish: true,
  crawl4ai: true,
  zhihu: 'UNRESOLVED',
  exa: true,
};

function parseScalar(raw: string): ParsedValue {
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) return raw.slice(1, -1);
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const body = raw.slice(1, -1).trim();
    if (body.length === 0) return [];
    return body
      .split(',')
      .map((item) => item.trim())
      .map((item) => (item.startsWith("'") && item.endsWith("'") && item.length >= 2 ? item.slice(1, -1) : item))
      .filter((item) => item.length > 0);
  }
  if (raw === 'true' || raw === 'True') return true;
  if (raw === 'false' || raw === 'False') return false;
  if (/^-?\d+(?:\.\d+)?$/u.test(raw)) return Number(raw);
  return raw;
}

export function parseProviderFrontmatter(source: string): ParsedMap {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(source);
  if (match === null) throw new Error('missing frontmatter');
  const parsed: ParsedMap = {};
  const stack: { indent: number; target: ParsedMap }[] = [{ indent: -1, target: parsed }];
  const lines = (match[1] ?? '').split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] ?? '';
    if (rawLine.trim().length === 0) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    const colon = line.indexOf(':');
    if (colon <= 0) throw new Error(`invalid frontmatter line: ${line}`);
    const key = line.slice(0, colon).trim();
    const raw = line.slice(colon + 1).trim();
    while (stack.length > 1) {
      const top = stack[stack.length - 1];
      if (top === undefined || indent > top.indent) break;
      stack.pop();
    }
    const frame = stack[stack.length - 1];
    if (frame === undefined) throw new Error('frontmatter stack underflow');
    const parent = frame.target;
    let nextIndex = index + 1;
    while (nextIndex < lines.length && (lines[nextIndex] ?? '').trim().length === 0) nextIndex += 1;
    const nextTrimmed = nextIndex < lines.length ? (lines[nextIndex] ?? '').trim() : '';
    const arrayStart = raw.length > 0 ? raw : nextTrimmed;
    if (arrayStart.startsWith('[')) {
      if (raw.length === 0) index = nextIndex;
      const parts: string[] = [arrayStart];
      while (!(parts[parts.length - 1] ?? '').endsWith(']')) {
        index += 1;
        const nextLine = lines[index];
        if (index >= lines.length || nextLine === undefined || /^\s*[\w-]+\s*:/u.test(nextLine)) {
          throw new Error(`unterminated array: ${key}`);
        }
        parts.push(nextLine.trim());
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

function booleanValue(value: ParsedValue | undefined, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function stringOrBooleanValue(value: ParsedValue | undefined, label: string): string | boolean {
  if (typeof value !== 'string' && typeof value !== 'boolean') throw new Error(`${label} must be a string or boolean`);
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
  if (match === null || match[1] === undefined) throw new Error(`${entry.id} catalog website missing URL`);
  return match[1];
}

function expectedRouting(id: string): { qualityIntents: string[]; fastIntents: string[] } {
  const qualityIntents = Object.entries(SEARCH_ROLES.zh)
    .filter(([, row]) => row?.quality.includes(id) === true)
    .map(([intent]) => intent);
  const fastIntents = Object.entries(SEARCH_ROLES.zh)
    .filter(([, row]) => row?.fast?.includes(id) === true)
    .map(([intent]) => intent);
  return { qualityIntents, fastIntents };
}

function readPackageScripts(): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'));
  if (parsed === null || typeof parsed !== 'object' || !('scripts' in parsed)) return {};
  const scripts = parsed.scripts;
  if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts)) return {};
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(scripts)) {
    if (typeof value === 'string') result[name] = value;
  }
  return result;
}

function oracleTargetExists(oracle: string): boolean {
  const tokens = oracle.split(/\s+/u).filter((token) => token.length > 0);
  for (const token of tokens) {
    if (/provider-references[^\s]*\.(?:ts|mjs|js)$/u.test(token)) {
      if (existsSync(join(repositoryRoot, token))) return true;
    }
  }
  const pnpmMatch = /^pnpm (?:run )?([\w:-]+)$/u.exec(oracle.trim());
  if (pnpmMatch !== null) {
    const scriptName = pnpmMatch[1] ?? '';
    const command = readPackageScripts()[scriptName];
    if (command !== undefined && command.includes('provider-references')) return true;
  }
  return false;
}

function referencesDirectory(): string {
  const { values } = parseArgs({
    options: { references: { type: 'string' } },
    allowPositionals: false,
  });
  return values.references === undefined ? defaultReferences : resolve(values.references);
}

const referencesRoot = referencesDirectory();

function readReference(provider: string): ParsedMap {
  return parseProviderFrontmatter(readFileSync(join(referencesRoot, `${provider}.md`), 'utf8'));
}

const { invariant, asEntries } = createInvariantRegistry();

invariant('provider:frontmatter-parser-boundaries', () => {
  for (const start of ['tools: [search,', 'tools:\n  [search,']) {
    same(
      parseProviderFrontmatter(`---\n${start}\n  fetch]\nready: true\n---`),
      { tools: ['search', 'fetch'], ready: true },
      `multiline array parsed: ${start}`,
    );
    for (const end of ['fetch', 'fetch\nready: true', 'fetch\nother: [value]']) {
      let caught: unknown;
      try {
        parseProviderFrontmatter(`---\n${start}\n  ${end}\n---`);
      } catch (error) {
        caught = error;
      }
      ok(caught instanceof Error && caught.message === 'unterminated array: tools', `unterminated array rejected: ${end}`);
    }
  }
  same(
    parseProviderFrontmatter("---\nid: 'sample'\nrouting:\n  access:\n    credential: 'optional'\n    automatic_paid_calls: true\n---"),
    { id: 'sample', routing: { access: { credential: 'optional', automatic_paid_calls: true } } },
    'nested maps parse into objects',
  );
  let missingCaught: unknown;
  try {
    parseProviderFrontmatter('id: sample');
  } catch (error) {
    missingCaught = error;
  }
  ok(missingCaught instanceof Error && missingCaught.message === 'missing frontmatter', 'missing frontmatter rejected');
});

invariant('provider:eight-references-align-with-code', () => {
  for (const provider of PROVIDERS) {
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

    equal(stringValue(reference.id, `${provider} id`), provider, `${provider} id matches file name`);
    ok(stringValue(reference.name, `${provider} name`).length > 0, `${provider} name non-empty`);
    equal(catalogIds[0], provider, `${provider} catalog id first`);
    if (provider === 'zhihu') same(catalogIds, ['zhihu', 'zhihu-site'], 'zhihu lists site alias');
    equal(
      booleanValue(capabilities.search, `${provider} capabilities.search`),
      catalog.capabilities.includes('search'),
      `${provider} search capability matches catalog`,
    );
    equal(
      booleanValue(capabilities.fetch, `${provider} capabilities.fetch`),
      catalog.capabilities.includes('fetch'),
      `${provider} fetch capability matches catalog`,
    );
    equal(
      booleanValue(capabilities.domain_search, `${provider} capabilities.domain_search`),
      catalog.capabilities.includes('domainSearch'),
      `${provider} domain search matches catalog`,
    );
    equal(
      stringOrBooleanValue(capabilities.dynamic_rendering, `${provider} capabilities.dynamic_rendering`),
      DYNAMIC_RENDERING[provider],
      `${provider} dynamic rendering contract`,
    );
    const quotaDescription = stringValue(quota.description, `${provider} quota.description`);
    equal(quotaDescription, QUOTA_DESCRIPTIONS[provider], `${provider} quota description`);
    equal(stringValue(quota.enforcement, `${provider} quota.enforcement`), ENFORCEMENT_MODES[provider], `${provider} enforcement mode`);
    for (const key of QUOTA_KEYS) {
      ok(stringValue(quota[key], `${provider} quota.${key}`).length > 0, `${provider} quota.${key} documented`);
    }
    equal(stringValue(integration.api_version, `${provider} integration.api_version`), API_VERSIONS[provider], `${provider} api version`);
    ok(
      stringValue(integration.credential_header, `${provider} integration.credential_header`).length > 0,
      `${provider} credential header documented`,
    );
    ok(stringValue(integration.source_url, `${provider} integration.source_url`).length > 0, `${provider} source URL semantics documented`);
    same(
      stringArrayValue(integration.request_paths, `${provider} integration.request_paths`),
      [...(REQUEST_PATHS[provider] ?? [])],
      `${provider} request paths`,
    );
    ok(stringValue(integration.search_role, `${provider} integration.search_role`).length > 0, `${provider} search role documented`);
    ok(stringValue(integration.fetch_role, `${provider} integration.fetch_role`).length > 0, `${provider} fetch role documented`);
    const appliedOperators = stringArrayValue(integration.applied_operators, `${provider} integration.applied_operators`);
    const declaredOperators: readonly string[] = catalog.operators;
    for (const operator of appliedOperators) {
      ok(OPERATOR_KINDS.has(operator), `${provider} operator ${operator} is a known kind`);
      ok(declaredOperators.includes(operator), `${provider} operator ${operator} declared by catalog`);
    }

    const expectedAccess = ACCESS_PATHS[provider];
    if (expectedAccess === undefined) throw new Error(`missing access expectation for ${provider}`);
    const credential = stringValue(access.credential, `${provider} routing.access.credential`);
    const route = stringValue(access.route, `${provider} routing.access.route`);
    equal(credential, expectedAccess.credential, `${provider} credential mode`);
    equal(
      stringValue(access.registration, `${provider} routing.access.registration`),
      expectedAccess.registration,
      `${provider} registration`,
    );
    equal(route, expectedAccess.route, `${provider} route`);
    equal(
      booleanValue(access.automatic_paid_calls, `${provider} automatic_paid_calls`),
      expectedAccess.automaticPaidCalls,
      `${provider} automatic paid calls`,
    );
    equal(
      booleanValue(access.automatic_paid_calls_require_key, `${provider} automatic_paid_calls_require_key`),
      expectedAccess.automaticPaidCallsRequireKey,
      `${provider} automatic paid calls require key`,
    );
    if (credential === 'optional') {
      equal(route, 'key-then-public', `${provider} optional credential uses key-then-public`);
      ok(/without (?:a key|an official-route key)/u.test(quotaDescription), `${provider} optional description mentions keyless path`);
    } else {
      ok(route !== 'key-then-public', `${provider} required credential does not use key-then-public`);
      ok(/^Requires a key/u.test(quotaDescription), `${provider} required description starts with key requirement`);
    }
    ok(stringValue(routing.fallback_class, `${provider} routing.fallback_class`).length > 0, `${provider} fallback class documented`);
    equal(
      booleanValue(routing.search_default_order, `${provider} search_default_order`),
      DEFAULT_SEARCH_ORDERS.defaultSearchOrder.includes(provider),
      `${provider} search order flag`,
    );
    equal(
      booleanValue(routing.chinese_search_order, `${provider} chinese_search_order`),
      DEFAULT_SEARCH_ORDERS.chineseSearchOrder.includes(provider),
      `${provider} chinese search order flag`,
    );
    equal(
      booleanValue(routing.fetch_order, `${provider} fetch_order`),
      DEFAULT_SEARCH_ORDERS.fetchOrder.includes(provider),
      `${provider} fetch order flag`,
    );
    equal(
      booleanValue(routing.clean_fetch_order, `${provider} clean_fetch_order`),
      DEFAULT_SEARCH_ORDERS.cleanFetchOrder.includes(provider),
      `${provider} clean fetch order flag`,
    );
    const expected = expectedRouting(provider);
    same(stringArrayValue(routing.quality_intents, `${provider} quality_intents`), expected.qualityIntents, `${provider} quality intents`);
    same(stringArrayValue(routing.fast_intents, `${provider} fast_intents`), expected.fastIntents, `${provider} fast intents`);
    same(
      stringArrayValue(routing.model_visible_tools, `${provider} model_visible_tools`),
      catalog.capabilities.includes('fetch') ? ['web_search', 'web_fetch'] : ['web_search'],
      `${provider} model visible tools`,
    );
    equal(
      booleanValue(safety.private_network_blocked, `${provider} safety.private_network_blocked`),
      true,
      `${provider} private network blocked`,
    );
    equal(stringValue(safety.login_wall_behavior, `${provider} safety.login_wall_behavior`), 'stop', `${provider} login wall stops`);
    equal(stringValue(safety.challenge_page_behavior, `${provider} safety.challenge_page_behavior`), 'stop', `${provider} challenge stops`);
    equal(
      stringValue(safety.source_url_validation, `${provider} safety.source_url_validation`),
      'required',
      `${provider} source URL validation required`,
    );
    equal(stringValue(validation.status, `${provider} validation.status`), 'UNRESOLVED', `${provider} validation status`);
    equal(stringValue(validation.last_checked, `${provider} validation.last_checked`), '2026-12-22', `${provider} validation date`);
    for (const key of ['dynamic_rendering', 'self_hosted', 'cloud']) {
      ok(stringValue(boundaries[key], `${provider} boundaries.${key}`).length > 0, `${provider} boundaries.${key} documented`);
    }
    for (const key of LINK_KEYS) {
      const link = stringValue(reference[key], `${provider} ${key}`);
      ok(link === 'UNRESOLVED' || link.startsWith('https://'), `${provider} ${key} is https or UNRESOLVED`);
    }
    for (const key of ['official_docs', 'official_pricing', 'official_signup']) {
      ok(/^https:\/\//u.test(stringValue(reference[key], `${provider} ${key}`)), `${provider} ${key} is https`);
    }
    const strings: string[] = [];
    collectStrings(reference, strings);
    ok(strings.includes(catalogWebsiteUrl(catalog)), `${provider} reference contains catalog website`);
    if (typeof catalog.signupUrl === 'string') ok(strings.includes(catalog.signupUrl), `${provider} reference contains catalog signup URL`);
    const providerConfig = providerSettings(DEFAULT_SETTINGS, provider);
    equal(
      stringValue(reference.api_base_url, `${provider} api_base_url`),
      providerConfig?.baseURL,
      `${provider} api_base_url matches runtime settings`,
    );

    const oracle = stringValue(verification.oracle, `${provider} verification.oracle`);
    ok(oracle.length > 0, `${provider} verification oracle non-empty`);
    ok(oracleTargetExists(oracle), `${provider} verification oracle target exists: ${oracle}`);
    const entries = stringArrayValue(verification.entries, `${provider} verification.entries`);
    ok(entries.length > 0, `${provider} verification entries non-empty`);
    for (const entry of entries) {
      ok(!entry.startsWith('/') && !entry.includes('..'), `${provider} verification entry is repo-relative: ${entry}`);
      ok(existsSync(join(repositoryRoot, entry)), `${provider} verification entry exists: ${entry}`);
    }
  }
});

invariant('provider:anysearch-keenable-facts', () => {
  const anysearch = readReference('anysearch');
  const anysearchQuota = objectValue(anysearch.quota, 'anysearch quota');
  const anysearchIntegration = objectValue(anysearch.integration, 'anysearch integration');
  const anysearchBoundaries = objectValue(anysearch.boundaries, 'anysearch boundaries');
  ok(stringValue(anysearchQuota.credits, 'anysearch credits').includes('20 calls/day'), 'anysearch keyless daily limit');
  ok(stringValue(anysearchQuota.credits, 'anysearch credits').includes('1000 calls/day'), 'anysearch free daily limit');
  ok(stringValue(anysearchQuota.rate_limit, 'anysearch rate_limit').includes('5 QPS'), 'anysearch keyless qps');
  ok(stringValue(anysearchQuota.rate_limit, 'anysearch rate_limit').includes('20 QPS'), 'anysearch paid qps');
  ok(
    stringValue(anysearchQuota.failure_billing, 'anysearch failure_billing').includes('free-plan Extract 4XX'),
    'anysearch failure billing',
  );
  ok(stringValue(anysearchQuota.shared_pool, 'anysearch shared_pool').includes('Search and Extract share'), 'anysearch shared pool');
  ok(stringValue(anysearchQuota.reset, 'anysearch reset').includes('00:00 UTC'), 'anysearch reset time');
  ok(stringValue(anysearchIntegration.source_url, 'anysearch source_url').includes('requested URL'), 'anysearch source URL semantics');
  ok(
    stringValue(anysearchBoundaries.dynamic_rendering, 'anysearch dynamic_rendering').includes('rendering is not guaranteed'),
    'anysearch dynamic rendering boundary',
  );
  const anysearchEntries = stringArrayValue(
    objectValue(anysearch.verification, 'anysearch verification').entries,
    'anysearch verification entries',
  );
  ok(anysearchEntries.includes('e2e/contracts/check-fetch-safety.ts'), 'anysearch verification includes fetch safety contract');

  const keenable = readReference('keenable');
  const keenableQuota = objectValue(keenable.quota, 'keenable quota');
  const keenableIntegration = objectValue(keenable.integration, 'keenable integration');
  const keenableRouting = objectValue(keenable.routing, 'keenable routing');
  ok(
    stringValue(keenableIntegration.credential_header, 'keenable credential_header').includes(
      'X-Keenable-Title (all search and fetch requests)',
    ),
    'keenable title header on all requests',
  );
  ok(
    !/\bpreflight\b/iu.test(stringValue(keenableRouting.primary_role, 'keenable primary_role')),
    'keenable primary role avoids preflight claim',
  );
  const keenableSourceUrl = stringValue(keenableIntegration.source_url, 'keenable source_url');
  ok(
    keenableSourceUrl.includes('final URL') && keenableSourceUrl.includes('requested URL'),
    'keenable distinguishes final and requested URL',
  );
  ok(stringValue(keenableQuota.credits, 'keenable credits').includes('100,000 requests/month'), 'keenable monthly allowance');
  ok(stringValue(keenableQuota.rate_limit, 'keenable rate_limit').includes('10 requests/second'), 'keenable rate limit');
  ok(
    stringValue(keenableQuota.failure_billing, 'keenable failure_billing').includes('Failed calls cost nothing'),
    'keenable failure billing',
  );
  ok(stringValue(keenableQuota.shared_pool, 'keenable shared_pool').includes('Search and Fetch share'), 'keenable shared pool');
  ok(stringValue(keenableQuota.reset, 'keenable reset').includes('activation day'), 'keenable reset cycle');
  equal(
    stringValue(keenable.official_auth_docs, 'keenable official_auth_docs'),
    'https://docs.keenable.ai/authentication',
    'keenable auth docs link',
  );
  equal(
    stringValue(keenable.official_rate_limit_docs, 'keenable official_rate_limit_docs'),
    'https://docs.keenable.ai/rate-limits',
    'keenable rate limit docs link',
  );
});

invariant('provider:tavily-firecrawl-facts', () => {
  const tavily = readReference('tavily');
  const tavilyQuota = objectValue(tavily.quota, 'tavily quota');
  const tavilyIntegration = objectValue(tavily.integration, 'tavily integration');
  const tavilyBoundaries = objectValue(tavily.boundaries, 'tavily boundaries');
  ok(
    stringValue(tavilyIntegration.credential_header, 'tavily credential_header').includes('X-Tavily-Access-Mode: keyless'),
    'tavily keyless header',
  );
  ok(stringValue(tavilyIntegration.source_url, 'tavily source_url').includes('requested URL'), 'tavily source URL semantics');
  ok(stringValue(tavilyQuota.credits, 'tavily credits').includes('1,000 credits/month'), 'tavily monthly credits');
  ok(stringValue(tavilyQuota.rate_limit, 'tavily rate_limit').includes('100 RPM'), 'tavily rate limit');
  ok(stringValue(tavilyQuota.unit_costs, 'tavily unit_costs').includes('per 5 successful URLs'), 'tavily unit cost');
  ok(
    stringValue(tavilyQuota.failure_billing, 'tavily failure_billing').includes('Failed URL extractions are not charged'),
    'tavily failure billing',
  );
  ok(stringValue(tavilyQuota.shared_pool, 'tavily shared_pool').includes('same account API credit pool'), 'tavily shared pool');
  ok(stringValue(tavilyQuota.reset, 'tavily reset').includes('first day'), 'tavily reset cycle');
  ok(
    stringValue(tavilyBoundaries.dynamic_rendering, 'tavily dynamic_rendering').includes('basic depth'),
    'tavily dynamic rendering boundary',
  );

  const firecrawl = readReference('firecrawl');
  const firecrawlQuota = objectValue(firecrawl.quota, 'firecrawl quota');
  const firecrawlIntegration = objectValue(firecrawl.integration, 'firecrawl integration');
  const firecrawlCapabilities = objectValue(firecrawl.capabilities, 'firecrawl capabilities');
  equal(stringValue(firecrawlIntegration.api_version, 'firecrawl api_version'), 'v2', 'firecrawl api version');
  equal(booleanValue(firecrawlCapabilities.dynamic_rendering, 'firecrawl dynamic_rendering'), true, 'firecrawl dynamic rendering');
  ok(stringValue(firecrawlQuota.credits, 'firecrawl credits').includes('Free 1,000 credits/month'), 'firecrawl free credits');
  ok(stringValue(firecrawlQuota.concurrency, 'firecrawl concurrency').includes('Free 2'), 'firecrawl free concurrency');
  ok(
    stringValue(firecrawlQuota.failure_billing, 'firecrawl failure_billing').includes('401/403/429'),
    'firecrawl failure billing statuses',
  );
  ok(stringValue(firecrawlQuota.shared_pool, 'firecrawl shared_pool').includes('one credit balance'), 'firecrawl shared credit pool');
  ok(stringValue(firecrawlQuota.reset, 'firecrawl reset').includes('Scale'), 'firecrawl reset plan wording');
  ok(stringValue(firecrawlIntegration.source_url, 'firecrawl source_url').includes('metadata.url'), 'firecrawl source URL semantics');
  equal(
    stringValue(firecrawl.official_rate_limit_docs, 'firecrawl official_rate_limit_docs'),
    'https://docs.firecrawl.dev/rate-limits',
    'firecrawl rate limit docs',
  );
});

invariant('provider:tinyfish-crawl4ai-zhihu-exa-facts', () => {
  const tinyfish = readReference('tinyfish');
  const tinyfishQuota = objectValue(tinyfish.quota, 'tinyfish quota');
  const tinyfishBoundaries = objectValue(tinyfish.boundaries, 'tinyfish boundaries');
  const tinyfishIntegration = objectValue(tinyfish.integration, 'tinyfish integration');
  equal(
    stringValue(tinyfishQuota.search_allowance, 'tinyfish search_allowance'),
    '500 searches/hour on Hobby; resets daily at 00:00 UTC',
    'tinyfish search allowance',
  );
  equal(
    stringValue(tinyfishQuota.search_rate_limit, 'tinyfish search_rate_limit'),
    '30 requests/minute on Hobby; 150 on Builder',
    'tinyfish search rate limit',
  );
  equal(
    stringValue(tinyfishQuota.fetch_allowance, 'tinyfish fetch_allowance'),
    '1000 fetched URLs/day on Hobby; resets daily at 00:00 UTC',
    'tinyfish fetch allowance',
  );
  equal(
    stringValue(tinyfishQuota.fetch_rate_limit, 'tinyfish fetch_rate_limit'),
    '150 URLs/minute on Hobby; 250 on Builder',
    'tinyfish fetch rate limit',
  );
  equal(
    stringValue(tinyfishQuota.wallet, 'tinyfish wallet'),
    'Hobby Search and Fetch do not consume Wallet; Builder bills Wallet; adapter reads Wallet only on manual query',
    'tinyfish wallet boundary',
  );
  ok(stringValue(tinyfishQuota.credits, 'tinyfish credits').includes('Hobby'), 'tinyfish credits mentions Hobby');
  ok(stringValue(tinyfishQuota.credits, 'tinyfish credits').includes('Builder'), 'tinyfish credits mentions Builder');
  equal(
    stringValue(tinyfishQuota.failure_billing, 'tinyfish failure_billing'),
    'Failed calls are not counted in usage or billed units',
    'tinyfish failure billing',
  );
  equal(stringValue(tinyfishQuota.concurrency, 'tinyfish concurrency'), 'UNRESOLVED', 'tinyfish concurrency unresolved');
  ok(stringValue(tinyfishQuota.reset, 'tinyfish reset').includes('00:00 UTC'), 'tinyfish reset time');
  ok(stringValue(tinyfishIntegration.source_url, 'tinyfish source_url').includes('final_url'), 'tinyfish source URL semantics');
  ok(stringValue(tinyfishBoundaries.dynamic_rendering, 'tinyfish dynamic_rendering').includes('browser'), 'tinyfish browser rendering');
  equal(
    stringValue(tinyfish.official_search_docs, 'tinyfish official_search_docs'),
    'https://docs.tinyfish.ai/tinysearch',
    'tinyfish search docs',
  );
  equal(
    stringValue(tinyfish.official_fetch_docs, 'tinyfish official_fetch_docs'),
    'https://docs.tinyfish.ai/tinyfetch',
    'tinyfish fetch docs',
  );

  const crawl4ai = readReference('crawl4ai');
  const crawl4aiQuota = objectValue(crawl4ai.quota, 'crawl4ai quota');
  const crawl4aiBoundaries = objectValue(crawl4ai.boundaries, 'crawl4ai boundaries');
  const crawl4aiIntegration = objectValue(crawl4ai.integration, 'crawl4ai integration');
  equal(
    stringValue(crawl4aiQuota.credits, 'crawl4ai credits'),
    'Free 1,000 credits/month; Starter 10,000/$10; Builder 125,000/$99; Scale 750,000/$499; Enterprise custom',
    'crawl4ai plan credits',
  );
  equal(
    stringValue(crawl4aiQuota.rate_limit, 'crawl4ai rate_limit'),
    'Free 10 requests/minute; Starter 120; Builder 600; Scale 1,500',
    'crawl4ai rate limits',
  );
  equal(stringValue(crawl4aiQuota.concurrency, 'crawl4ai concurrency'), 'Free 2; Starter 10; Builder 27; Scale 50', 'crawl4ai concurrency');
  equal(
    stringValue(crawl4aiQuota.unit_costs, 'crawl4ai unit_costs'),
    '1 credit=$0.001; plain page 0.1, real browser page 0.8, hard site 3, search 1.1; cached result half',
    'crawl4ai unit costs',
  );
  equal(
    stringValue(crawl4aiQuota.failure_billing, 'crawl4ai failure_billing'),
    'Failed calls are free; 504 timeout is free',
    'crawl4ai failure billing',
  );
  equal(
    stringValue(crawl4aiQuota.shared_pool, 'crawl4ai shared_pool'),
    'All tools share one monthly credit pool; extra credits never expire',
    'crawl4ai shared pool',
  );
  equal(
    stringValue(crawl4aiQuota.wallet, 'crawl4ai wallet'),
    'Plan credits and extra credits; no separate Wallet balance endpoint used by this adapter',
    'crawl4ai wallet boundary',
  );
  ok(stringValue(crawl4aiQuota.reset, 'crawl4ai reset').includes('resets on the 1st'), 'crawl4ai reset cycle');
  ok(stringValue(crawl4aiIntegration.source_url, 'crawl4ai source_url').includes('requested URL'), 'crawl4ai source URL semantics');
  ok(
    stringValue(crawl4aiBoundaries.dynamic_rendering, 'crawl4ai dynamic_rendering').includes('real browser page'),
    'crawl4ai rendering boundary',
  );
  ok(stringValue(crawl4aiBoundaries.self_hosted, 'crawl4ai self_hosted').includes('Open-source library'), 'crawl4ai self-hosted boundary');
  ok(stringValue(crawl4aiBoundaries.cloud, 'crawl4ai cloud').includes('Hosted API'), 'crawl4ai cloud boundary');
  equal(stringValue(crawl4ai.official_docs, 'crawl4ai official_docs'), 'https://docs.crawl4ai.com/', 'crawl4ai docs link');
  equal(stringValue(crawl4ai.official_pricing, 'crawl4ai official_pricing'), 'https://crawl4ai.com/pricing', 'crawl4ai pricing link');

  const zhihu = readReference('zhihu');
  const zhihuQuota = objectValue(zhihu.quota, 'zhihu quota');
  const zhihuIntegration = objectValue(zhihu.integration, 'zhihu integration');
  equal(
    stringValue(zhihu.official_pricing, 'zhihu official_pricing'),
    'https://developer.zhihu.com/docs?key=billing_price',
    'zhihu pricing link',
  );
  ok(stringValue(zhihuQuota.credits, 'zhihu credits').includes('¥5 per 1,000'), 'zhihu web search price');
  ok(stringValue(zhihuQuota.credits, 'zhihu credits').includes('¥20 per 1,000'), 'zhihu site search price');
  ok(stringValue(zhihuQuota.failure_billing, 'zhihu failure_billing').includes('not charged'), 'zhihu failure billing');
  ok(stringValue(zhihuQuota.shared_pool, 'zhihu shared_pool').includes('Access Secrets'), 'zhihu shared pool');
  ok(stringValue(zhihuQuota.reset, 'zhihu reset').includes('00:00 Beijing'), 'zhihu reset timezone');
  ok(stringValue(zhihuIntegration.source_url, 'zhihu source_url').includes('UTM'), 'zhihu source URL semantics');
  const zhihuEntries = stringArrayValue(objectValue(zhihu.verification, 'zhihu verification').entries, 'zhihu verification entries');
  ok(zhihuEntries.includes('e2e/contracts/check-required-key.ts'), 'zhihu verification includes required-key contract');

  const exa = readReference('exa');
  const exaQuota = objectValue(exa.quota, 'exa quota');
  const exaIntegration = objectValue(exa.integration, 'exa integration');
  const exaCapabilities = objectValue(exa.capabilities, 'exa capabilities');
  equal(stringValue(exa.official_docs, 'exa official_docs'), 'https://exa.ai/docs/reference/search', 'exa search docs');
  equal(stringValue(exa.official_fetch_docs, 'exa official_fetch_docs'), 'https://exa.ai/docs/reference/get-contents', 'exa contents docs');
  equal(stringValue(exa.official_mcp_docs, 'exa official_mcp_docs'), 'https://exa.ai/docs/get-started/exa-mcp', 'exa MCP docs');
  equal(booleanValue(exaCapabilities.dynamic_rendering, 'exa dynamic_rendering'), true, 'exa dynamic rendering');
  ok(stringValue(exaQuota.failure_billing, 'exa failure_billing').includes('503'), 'exa failure billing');
  ok(stringValue(exaQuota.reset, 'exa reset').includes('first day'), 'exa reset cycle');
  ok(stringValue(exaQuota.shared_pool, 'exa shared_pool').includes('team credit balance'), 'exa shared pool');
  ok(stringValue(exaIntegration.source_url, 'exa source_url').includes('public MCP'), 'exa source URL semantics');
  const exaEntries = stringArrayValue(objectValue(exa.verification, 'exa verification').entries, 'exa verification entries');
  ok(exaEntries.includes('e2e/contracts/check-exa-keyed.ts'), 'exa verification includes keyed contract');
});

invariant('provider:readme-paid-call-policy', () => {
  const readme = readFileSync(join(referencesRoot, 'README.md'), 'utf8');
  ok(readme.includes('- `verification`'), 'README documents verification group');
  ok(readme.includes('`routing.access.credential` is `optional` or `required`'), 'README documents credential modes');
  ok(readme.includes('routing.access.automatic_paid_calls'), 'README documents automatic paid calls flag');
  ok(readme.includes('routing.access.automatic_paid_calls_require_key'), 'README documents require-key flag');
  ok(/automatic mode must not create a paid path/u.test(readme), 'README forbids automatic paid path without key');
  ok(readme.includes('not a claim that every call is charged'), 'README clarifies permission is not per-call billing');
});

await runChecks(asEntries());
