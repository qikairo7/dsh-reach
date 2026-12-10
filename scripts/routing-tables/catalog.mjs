import { ok, same, equal } from '../gates-lib.mjs';
import { readFile } from 'node:fs/promises';
import {
  PROVIDER_CATALOG,
  PROVIDER_IDS,
  keylessSearchFallback,
  paidFetchFallback,
  paidSearchFallback,
  providerEntry,
  providersWithCapability,
  settingsKeyForProvider,
} from '../../src/catalog.ts';
import { FAILURE_CLASSES } from '../../src/errors.ts';
import { ProviderRunner } from '../../src/providerRunner.ts';
import { providerSettings, resolveSettings } from '../../src/settings.ts';
import { rawProvider, readSources, runWhitelistCell } from './lib.mjs';

export async function a23ExtraEntrypointsDeclared() {
  for (const entry of PROVIDER_CATALOG) {
    const instance = rawProvider(entry.id);
    const declared = entry.capabilities.includes('domainSearch');
    const implemented = typeof instance.searchWithDomains === 'function';
    equal(
      implemented,
      declared,
      `${entry.id} declares domainSearch=${declared} but searchWithDomains ${implemented ? 'exists' : 'is missing'}`,
    );
  }
  const extras = { searchAdvanced: 'tavily', extractMany: 'tavily' };
  for (const [method, owner] of Object.entries(extras)) {
    for (const entry of PROVIDER_CATALOG) {
      const instance = rawProvider(entry.id);
      const present = typeof instance[method] === 'function';
      equal(present, entry.id === owner, `${entry.id} ${present ? 'exposes' : 'hides'} ${method} while only ${owner} may store it`);
    }
  }
  const sources = await readSources();
  for (const [name, text] of sources) {
    for (const method of ['searchWithDomains', 'searchAdvanced', 'extractMany']) {
      if (!new RegExp(`\\.${method}\\s*\\(`, 'u').test(text)) continue;
      ok(
        new RegExp(`typeof\\s+[\\w.]+\\.${method}\\s*!==\\s*'function'`, 'u').test(text),
        `${name} calls ${method} without first probing that the provider implements it`,
      );
    }
  }
}

export async function a13FallbackWhitelistTruthTable() {
  const classes = [...FAILURE_CLASSES, 'terminal'];
  for (const failureClass of classes) {
    const all = [...FAILURE_CLASSES];
    const full = await runWhitelistCell(failureClass, all);
    const without = await runWhitelistCell(
      failureClass,
      all.filter((entry) => entry !== failureClass),
    );
    const empty = await runWhitelistCell(failureClass, []);
    const allowedByDefault = failureClass !== 'terminal';
    if (allowedByDefault) {
      same(full.calls, ['bad', 'good'], `a ${failureClass} failure did not fall back under the default whitelist`);
      same(without.calls, ['bad'], `a ${failureClass} failure fell back while its class was outside the whitelist`);
      equal(without.thrown, without.error, `a non-whitelisted ${failureClass} failure was not rethrown unchanged`);
    } else {
      same(full.calls, ['bad'], 'a terminal error fell back even under the full whitelist');
    }
    same(empty.calls, ['bad'], `an empty whitelist let a ${failureClass} failure fall back`);
    equal(empty.thrown, empty.error, `an empty whitelist replaced the ${failureClass} error`);
  }
}

export async function c30EmptyWhitelistAbortsEverything() {
  const undefinedWhitelist = await runWhitelistCell('unknown', undefined);
  same(undefinedWhitelist.calls, ['bad', 'good'], 'an absent whitelist did not default to every failure class');
  const nullWhitelist = await runWhitelistCell('unknown', null);
  same(nullWhitelist.calls, ['bad', 'good'], 'a null whitelist did not default to every failure class');
  const emptyWhitelist = await runWhitelistCell('quota', []);
  same(emptyWhitelist.calls, ['bad'], 'an empty whitelist is not "abort on any failure"');
  const single = await runWhitelistCell('quota', ['quota']);
  same(single.calls, ['bad', 'good'], 'a one-class whitelist did not admit its own class');
  const other = await runWhitelistCell('auth', ['quota']);
  same(other.calls, ['bad'], 'a whitelist admitted a class it does not list');
}

export async function c33DisallowedClassSkipsBreakerAndChain() {
  const allowed = await runWhitelistCell('invalid-response', [...FAILURE_CLASSES.filter((entry) => entry !== 'invalid-response')], {
    threshold: 1,
    runs: 3,
  });
  same(allowed.calls, ['bad', 'bad', 'bad'], 'a disallowed failure class fed the breaker and blocked the provider');
  equal(allowed.thrown, allowed.error, 'a disallowed failure class did not stop the chain with its own error');
  const included = await runWhitelistCell('invalid-response', ['invalid-response'], { threshold: 1, runs: 2 });
  same(included.calls, ['bad', 'good', 'good'], 'an allowed failure class did not trip the breaker at the configured threshold');
}

export async function a22CatalogDeclaresFiveFields() {
  const groups = ['search', 'fetch', 'domainSearch'];
  for (const entry of PROVIDER_CATALOG) {
    for (const field of ['id', 'capabilities', 'tier', 'operators', 'settingsKey']) {
      ok(entry[field] !== undefined, `${entry.id} declares no ${field}`);
    }
    ok(typeof entry.id === 'string' && entry.id.length > 0, 'a catalog entry has an empty id');
    ok(Array.isArray(entry.capabilities) && entry.capabilities.length > 0, `${entry.id} declares no capability`);
    for (const capability of entry.capabilities) {
      ok(groups.includes(capability), `${entry.id} declares an unknown capability ${capability}`);
    }
    ok(typeof entry.settingsKey === 'string' && entry.settingsKey.length > 0, `${entry.id} declares no settingsKey`);
  }
  const supplements = PROVIDER_CATALOG.filter((entry) => entry.newsSupplement === true).map((entry) => entry.id);
  same(supplements, ['tavily'], 'the news-freshness seam holder moved or multiplied');
  const boosts = PROVIDER_CATALOG.filter((entry) => entry.newsBoost !== undefined).map((entry) => entry.id);
  same(boosts, ['aihot'], 'the news-boost seam holder moved or multiplied');
  equal(PROVIDER_CATALOG.find((entry) => entry.id === 'aihot').newsBoost, 0.5, 'the AIHOT news boost is not 0.5');
  const settings = resolveSettings();
  for (const entry of PROVIDER_CATALOG) {
    equal(settingsKeyForProvider(entry.id), entry.settingsKey, `${entry.id} resolves through another settings section`);
    const section = providerSettings(settings, entry.id);
    ok(section !== null && typeof section === 'object', `${entry.id} resolves to no settings section`);
    equal(typeof section.enabled, 'boolean', `${entry.id} settings section carries no enabled flag`);
  }
  equal(providerSettings(settings, 'zhihu-site'), settings.zhihu, 'zhihu-site no longer shares the zhihu settings section');
}

export async function c97TierAndOperatorsDeclared() {
  const tiers = PROVIDER_CATALOG.map((entry) => entry.tier);
  for (const [index, tier] of tiers.entries())
    ok(['free', 'keyless', 'paid'].includes(tier), `${PROVIDER_IDS[index]} declares tier ${tier}`);
  const paid = PROVIDER_CATALOG.filter((entry) => entry.tier === 'paid').map((entry) => entry.id);
  same(paid.slice().sort(), ['crawl4ai', 'firecrawl', 'tavily'], 'the paid tier set drifted');
  const keyless = PROVIDER_CATALOG.filter((entry) => entry.tier === 'keyless').map((entry) => entry.id);
  same(keyless, ['bing'], 'the keyless tier set drifted');
  const vocabulary = ['site', 'lang', 'date', 'language', 'news'];
  for (const entry of PROVIDER_CATALOG) {
    ok(Array.isArray(entry.operators), `${entry.id} declares no operator array`);
    for (const operator of entry.operators) ok(vocabulary.includes(operator), `${entry.id} declares the unknown operator ${operator}`);
  }
  for (const id of ['keenable', 'exa']) {
    same(providerEntry(id).operators, ['site', 'date'], `${id} operator declaration changed`);
  }
  equal(providersWithCapability('search').length, 14, 'the search-capable provider count drifted');
  same(
    providersWithCapability('fetch'),
    ['anysearch', 'keenable', 'tavily', 'firecrawl', 'crawl4ai', 'exa', 'github', 'bilibili', 'http'],
    'the fetch-capable list drifted',
  );
  same(
    PROVIDER_CATALOG.filter((entry) => entry.capabilities.includes('domainSearch')).map((entry) => entry.id),
    ['tavily'],
    'the domain-search capability moved',
  );
}

export async function c98FallbackListsAreLiteral() {
  const text = await readFile(new URL('../../src/catalog.ts', import.meta.url), 'utf8');
  for (const [name, expected] of [
    ['PAID_SEARCH_FALLBACK', ['tavily', 'crawl4ai', 'firecrawl']],
    ['PAID_FETCH_FALLBACK', ['tavily', 'crawl4ai', 'firecrawl']],
    ['KEYLESS_SEARCH_FALLBACK', ['bing']],
  ]) {
    const match = new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`, 'u').exec(text);
    ok(match !== null, `${name} is no longer an explicit frozen literal, so it may be derived from the catalog order`);
    const ids = match[1]
      .split(',')
      .map((item) => item.trim().replace(/^'|'$/gu, ''))
      .filter((item) => item.length > 0);
    same(ids, expected, `${name} does not list its ids as literals in the declared order`);
  }
  same(paidSearchFallback(), ['tavily', 'crawl4ai', 'firecrawl'], 'paidSearchFallback drifted from its declaration');
  same(paidFetchFallback(), ['tavily', 'crawl4ai', 'firecrawl'], 'paidFetchFallback drifted from its declaration');
  same(keylessSearchFallback(), ['bing'], 'keylessSearchFallback drifted from its declaration');
}

export async function d5FallbackIdsResolve() {
  for (const list of [paidSearchFallback(), keylessSearchFallback()]) {
    for (const id of list) {
      const entry = providerEntry(id);
      ok(entry !== undefined, `${id} appears in a fallback list but the catalog does not resolve it`);
      equal(entry.id, id, `the catalog resolves ${id} to another provider`);
    }
  }
  const text = await readFile(new URL('../../src/catalog.ts', import.meta.url), 'utf8');
  const accessor = /export function paidSearchFallback\(\)[^{]*\{[\s\S]*?\n\}/u.exec(text);
  ok(accessor !== null, 'the paid fallback accessor moved; this check no longer reads the right code');
  ok(
    !/providerEntry\(id\)\?\.id/u.test(accessor[0]),
    'the paid fallback accessor swallows an unknown id with optional chaining instead of failing loudly',
  );
  ok(
    /const (\w+) = providerEntry\(id\);[\s\S]*?if \(\1 === undefined\) throw new TypeError\([\s\S]*?\);\s*return \1\.id;/u.test(
      accessor[0],
    ),
    'the paid fallback accessor no longer fails loudly on an unknown id',
  );
  const settings = resolveSettings();
  for (const id of [...paidSearchFallback(), ...keylessSearchFallback()]) {
    ok(providerSettings(settings, id) !== undefined, `${id} is in a fallback list but resolves to no settings section`);
  }
}

export async function d12CapabilitySwitchUsesNotFalse() {
  const providers = {
    alpha: { search: async () => ({ sources: [] }), available: () => true, ready: async () => true },
    beta: { search: async () => ({ sources: [] }), available: () => true, ready: async () => true },
    gamma: { search: async () => ({ sources: [] }), available: () => true, ready: async () => true },
    delta: { fetch: async () => ({ body: { kind: 'text', content: '' } }), available: () => true, ready: async () => true },
  };
  const runner = new ProviderRunner({
    providers,
    clock: Date.now,
    settings: () => ({
      alpha: { enabled: true, searchEnabled: false, fetchEnabled: true },
      beta: { enabled: true, searchEnabled: true, fetchEnabled: false },
      gamma: { enabled: 'false' },
      delta: { enabled: true },
    }),
  });
  same(runner.candidates('search', ['alpha', 'beta']), ['beta'], 'a false searchEnabled did not remove the provider');
  same(runner.candidates('search', ['beta', 'gamma']), ['beta', 'gamma'], 'a non-boolean enabled value removed the provider');
  same(runner.candidates('fetch', ['alpha', 'beta', 'delta']), ['delta'], 'the fetch capability switch is not honoured');
  same(runner.candidates('search', ['gamma']), ['gamma'], 'a string "false" enabled value was read as off instead of "not false"');
  same(runner.candidates('search', ['missing', 'beta']), ['beta'], 'an unregistered name was returned as a candidate');
}
