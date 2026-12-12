#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { FAILURE_CLASSES } from '../src/errors.ts';
import {
  DEFAULT_SETTINGS,
  SETTINGS_SPEC,
  assertNever,
  parseEnum,
  parseFailureClasses,
  parseOrder,
  positiveInteger,
  readConfigValue,
  nonNegativeInteger,
  resolveSettings,
  settingDefault,
} from '../src/settings.ts';
import { nextUsageObservation, recordProviderUsage, readProviderUsage } from '../src/quotaStore.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KINDS = ['enum', 'boolean', 'order', 'failure-classes', 'string', 'number'];
const SPEC_KEYS = new Set(['key', 'path', 'kind', 'values', 'min', 'max', 'step', 'coerce', 'role']);
const checks = [];

function invariant(id, body) {
  checks.push({ id, body });
}

class Skip extends Error {}

function report(problems, message) {
  if (problems.length > 0) throw new Error(`${message} (${problems.slice(0, 8).join(' | ')})`);
}

let configCache;
async function loadConfig() {
  if (configCache === undefined) configCache = await import('../src/index.ts');
  return configCache.Config;
}

function leaves(value, prefix = '') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix === '' ? key : `${prefix}.${key}`));
}

function sourceFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.ts')) out.push({ file: rel, text: readFileSync(join(ROOT, rel), 'utf8') });
    }
  };
  walk('src');
  return out.sort((left, right) => left.file.localeCompare(right.file));
}

invariant('A16', () => {
  const seenPaths = new Map();
  const problems = [];
  for (const spec of SETTINGS_SPEC) {
    const unknown = Object.keys(spec).filter((key) => !SPEC_KEYS.has(key));
    if (unknown.length > 0) problems.push(`${spec.key}: unknown declaration ${unknown.join(',')}`);
    if (typeof spec.key !== 'string' || spec.key === '') problems.push(`${String(spec.key)}: key is not a flat name`);
    if (typeof spec.path !== 'string' || spec.path === '') problems.push(`${spec.key}: path is not a nested shape`);
    if (!KINDS.includes(spec.kind)) problems.push(`${spec.key}: kind ${String(spec.kind)} is outside the vocabulary`);
    let fallback;
    try {
      fallback = settingDefault(spec);
    } catch (error) {
      problems.push(`${spec.key}: path ${spec.path} leaves DEFAULT_SETTINGS (${error.message})`);
      continue;
    }
    if (fallback === undefined) problems.push(`${spec.key}: path ${spec.path} names no default`);
    if (seenPaths.has(spec.path)) problems.push(`${spec.key}: path ${spec.path} is also ${seenPaths.get(spec.path)}`);
    seenPaths.set(spec.path, spec.key);
    if (spec.role !== undefined && spec.role !== 'credential-ref') problems.push(`${spec.key}: role ${spec.role} is unknown`);
    if (spec.kind === 'enum' && (!Array.isArray(spec.values) || spec.values.length === 0)) {
      problems.push(`${spec.key}: an enum spec needs values`);
    }
    if (spec.values !== undefined && spec.kind !== 'enum' && spec.kind !== 'failure-classes') {
      problems.push(`${spec.key}: values on a ${spec.kind} spec are never read`);
    }
    if (spec.coerce !== undefined && !['positive-integer', 'non-negative-integer', 'number', 'ratio'].includes(spec.coerce)) {
      problems.push(`${spec.key}: coerce ${spec.coerce} is unknown`);
    }
    if (spec.kind === 'number' && spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) {
      problems.push(`${spec.key}: min ${spec.min} is above max ${spec.max}`);
    }
  }
  report(problems, 'every spec entry must be a complete, resolvable declaration');
  assert.equal(SETTINGS_SPEC.length, 94, 'the spec is the authority on how many fields exist');
});

invariant('A17', async () => {
  const kinds = new Set(SETTINGS_SPEC.map((spec) => spec.kind));
  assert.deepEqual([...kinds].sort(), [...KINDS].sort(), 'the kind vocabulary is closed to the six documented kinds');
  const orderSpec = SETTINGS_SPEC.find((spec) => spec.kind === 'order');
  assert.ok(orderSpec, 'the spec declares at least one order field');
  assert.deepEqual(resolveSettings({ [orderSpec.key]: 'zhihu, anysearch' })[orderSpec.path], ['zhihu', 'anysearch']);
  const Config = await loadConfig();
  assert.equal(typeof Config.dict[orderSpec.key].meta.default, 'string', 'an order field stores a comma string in Config');
  const sourceOf = (file) => readFileSync(join(ROOT, file), 'utf8');
  const neverSites = [
    { file: 'src/settings.ts', label: 'resolveSetting' },
    { file: 'src/index.ts', label: 'configField' },
  ].filter((site) => sourceOf(site.file).includes('assertNever(spec,') && sourceOf(site.file).includes('unknown setting kind'));
  assert.deepEqual(
    neverSites.map((site) => site.label),
    ['resolveSetting', 'configField'],
    'both the resolver and the Config builder must reject an unknown kind through assertNever',
  );
  assert.throws(() => assertNever('enumx', 'unknown setting kind: enumx'), TypeError, 'assertNever must throw TypeError');
  const spec = SETTINGS_SPEC.find((entry) => entry.kind === 'enum');
  const saved = spec.kind;
  spec.kind = 'enumx';
  try {
    assert.throws(() => resolveSettings({}), TypeError, 'a seventh kind must throw at resolve time');
  } finally {
    spec.kind = saved;
  }
  assert.equal(resolveSettings()[spec.path], settingDefault(spec), 'restoring the kind restores the default');
});

invariant('A19', () => {
  assert.deepEqual(resolveSettings(), DEFAULT_SETTINGS, 'resolving nothing must reproduce DEFAULT_SETTINGS exactly');
  const declared = new Set(SETTINGS_SPEC.map((spec) => spec.path).sort());
  const defaults = leaves(DEFAULT_SETTINGS).sort();
  assert.deepEqual(
    defaults.filter((path) => !declared.has(path)),
    [],
    'every DEFAULT_SETTINGS leaf must be a declared spec path, so no default lives without a field',
  );
  assert.deepEqual(
    [...declared].filter((path) => !defaults.includes(path)),
    [],
    'every spec path must resolve to a DEFAULT_SETTINGS leaf',
  );
  const definition = loadSettingsUi();
  const carried = definition.SETTINGS_UI.filter((row) => 'default' in row || 'values' in row || 'fallback' in row);
  assert.deepEqual([...carried.map((row) => row.key)], [], 'the page field table must not carry a second copy of any default');
});

invariant('C54', () => {
  const hits = [];
  const scan = (file, text) => {
    for (const match of text.matchAll(/\brerank[a-z]*\b/giu)) hits.push(`${file}: ${match[0]}`);
  };
  const files = sourceFiles();
  assert.ok(files.length > 50, `only ${files.length} source files scanned; the scan drifted`);
  for (const entry of files) scan(entry.file, entry.text);
  for (const file of ['locale/zh.json', 'locale/en.json']) scan(file, readFileSync(join(ROOT, file), 'utf8'));
  const definition = loadSettingsUi();
  for (const row of definition.SETTINGS_UI) scan(`SETTINGS_UI:${row.key}`, row.key);
  for (const spec of SETTINGS_SPEC) scan(`SETTINGS_SPEC:${spec.key}`, spec.key);
  assert.deepEqual(hits, [], 'the rerank switch was deleted with the whole rerank pass and must not return');
});

invariant('C135', async () => {
  const keys = SETTINGS_SPEC.map((spec) => spec.key);
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  assert.deepEqual(duplicates, [], 'a setting declared twice would be written by whichever declaration loads last');
  let Config;
  try {
    Config = await loadConfig();
  } catch (error) {
    throw new Error(`Config 装不上，spec 与 DEFAULT_SETTINGS 对不上：${String(error.message)}`);
  }
  report(
    Object.keys(Config.dict).filter((key) => !keys.includes(key)),
    'Config must be generated from the spec with nothing hand-added',
  );
  report(
    keys.filter((key) => !Object.keys(Config.dict).includes(key)),
    'every declared field must reach Config',
  );
  assert.deepEqual(Object.keys(Config.dict), keys, 'Config follows the spec order');
  assert.deepEqual(leaves(DEFAULT_SETTINGS).length, SETTINGS_SPEC.length, 'the defaults carry exactly one leaf per declared field');
});

invariant('D1', () => {
  const all = [...FAILURE_CLASSES];
  assert.deepEqual(resolveSettings().fallbackFailureClasses, all, 'the default list is the six classes in order');
  assert.deepEqual(resolveSettings({ fallbackFailureClasses: null }).fallbackFailureClasses, all, 'null is the default list');
  assert.deepEqual(resolveSettings({ fallbackFailureClasses: [] }).fallbackFailureClasses, [], 'an empty array disables every fallback');
  assert.deepEqual(resolveSettings({ fallbackFailureClasses: ['auth', 'quota', 'auth', 'nonsense'] }).fallbackFailureClasses, [
    'auth',
    'quota',
  ]);
  assert.deepEqual(
    resolveSettings({ fallbackFailureClasses: 'auth, quota' }).fallbackFailureClasses,
    ['auth', 'quota'],
    'a string with known classes parses to the list it names',
  );
  assert.deepEqual(resolveSettings({ fallbackFailureClasses: 'nonsense' }).fallbackFailureClasses, all, 'a typo must not disable fallback');
  assert.deepEqual(parseFailureClasses(42, all), all, 'any other type falls back to the default list');
});

invariant('D2', () => {
  const settings = resolveSettings({ qualityMaxEngines: 100, enrichTopN: 11, fastMaxFallbacks: 9 });
  assert.equal(settings.qualityMaxEngines, DEFAULT_SETTINGS.qualityMaxEngines, 'a number above max falls back, never clamps to max');
  assert.equal(settings.enrichTopN, DEFAULT_SETTINGS.enrichTopN, 'the non-negative branch falls back above max too');
  assert.equal(settings.fastMaxFallbacks, DEFAULT_SETTINGS.fastMaxFallbacks);
  assert.equal(positiveInteger(9, 4, 8), 9, 'positiveInteger itself does not judge max; the resolver does');
  assert.equal(nonNegativeInteger(11, 5, 10), 5, 'nonNegativeInteger falls back above its own max');
  assert.equal(resolveSettings({ qualityMaxEngines: 8 }).qualityMaxEngines, 8, 'the top of the range still passes');
});

invariant('D3', () => {
  assert.equal(
    resolveSettings({ semanticDedupThreshold: 0.4 }).semanticDedupThreshold,
    0.4,
    'a ratio inside the range reaches the pipeline untouched',
  );
  assert.equal(
    resolveSettings({ semanticDedupThreshold: '0.4' }).semanticDedupThreshold,
    DEFAULT_SETTINGS.semanticDedupThreshold,
    'a string ratio falls back instead of being coerced',
  );
  const quality = readFileSync(join(ROOT, 'src/quality.ts'), 'utf8');
  assert.ok(
    quality.includes('settings.semanticDedupThreshold ?? 0.95'),
    'the dedup threshold still reaches the pipeline through ?? as a second guard',
  );
});

invariant('C547', () => {
  const fallback = DEFAULT_SETTINGS.semanticDedupThreshold;
  const resolved = (value) => resolveSettings({ semanticDedupThreshold: value }).semanticDedupThreshold;
  assert.equal(resolved(Number.NaN), fallback, 'NaN must fall back, never disable dedup silently');
  assert.equal(resolved(Number.POSITIVE_INFINITY), fallback, 'an infinite ratio must fall back to the default');
  assert.equal(resolved(-1), 0, 'a negative ratio must clamp to 0');
  assert.equal(resolved(2), 1, 'a ratio above 1 must clamp to 1');
  const spec = SETTINGS_SPEC.find((entry) => entry.key === 'semanticDedupThreshold');
  assert.equal(spec?.coerce, 'ratio', 'the field must declare the ratio coerce so the clamp lives in the resolver');
});

invariant('D4', () => {
  assert.deepEqual(
    parseOrder(' ZHIHU, anysearch ; zhihu ', DEFAULT_SETTINGS.chineseSearchOrder),
    ['zhihu', 'anysearch'],
    'order ids are lowercased, deduped and split on comma, semicolon or space',
  );
  assert.deepEqual(parseOrder(['GitHub', 'github'], DEFAULT_SETTINGS.fetchOrder), ['github'], 'ids are lowercased before they are deduped');
  assert.deepEqual(
    resolveSettings({ chineseSearchOrder: 'GitHub' }).chineseSearchOrder,
    ['github'],
    'a cased id resolves to its catalog name',
  );
  assert.deepEqual(
    resolveSettings({ chineseSearchOrder: 'nosuchbackend' }).chineseSearchOrder,
    [...DEFAULT_SETTINGS.chineseSearchOrder],
    'a list of nothing but typos keeps the default chain',
  );
  assert.equal(parseEnum('turbo', ['fast', 'quality'], 'quality'), 'quality');
});

invariant('D17', () => {
  const quality = readFileSync(join(ROOT, 'src/quality.ts'), 'utf8');
  const engines = /settings\.qualityMaxEngines > 0 \? settings\.qualityMaxEngines : (\d+)/u.exec(quality);
  assert.ok(engines, 'quality.ts must keep the qualityMaxEngines fallback the default path also carries');
  assert.equal(
    Number(engines[1]),
    DEFAULT_SETTINGS.qualityMaxEngines,
    'the fallback in quality.ts and DEFAULT_SETTINGS.qualityMaxEngines must be the same number',
  );
  const results = /request\.maxResults > 0 \? request\.maxResults : (\d+)/u.exec(quality);
  assert.ok(results, 'quality.ts must keep its maxResults fallback');
  const value = Number(results[1]);
  assert.ok(Number.isSafeInteger(value) && value > 0, `maxResults fallback ${results[1]} is not a positive integer`);
});

invariant('D25', () => {
  const names = ['credits_remaining', 'creditsRemaining', 'remaining'];
  for (const name of names) {
    recordProviderUsage(`d25-${name}`, { [name]: 3 }, nextUsageObservation(), Date.now());
    assert.equal(readProviderUsage(`d25-${name}`)?.remaining, 3, `the quota store must read ${name}`);
  }
  recordProviderUsage('d25-text', { credits_remaining: 'n/a' }, nextUsageObservation(), Date.now());
  assert.equal(readProviderUsage('d25-text'), undefined, 'a reading that does not parse to a finite number is not kept');
  recordProviderUsage('d25-nan', { remaining: Number.NaN }, nextUsageObservation(), Date.now());
  assert.equal(readProviderUsage('d25-nan'), undefined, 'NaN is not finite and is not kept');
  recordProviderUsage('d25-infinite', { remaining: Number.POSITIVE_INFINITY }, nextUsageObservation(), Date.now());
  assert.equal(readProviderUsage('d25-infinite'), undefined, 'an infinite reading is not recorded');
  recordProviderUsage('d25-sku', { remaining: 1, sku: 'pro' }, nextUsageObservation(), Date.now());
  assert.equal(readProviderUsage('d25-sku')?.sku, 'pro');
  recordProviderUsage('d25-empty', { remaining: 1, sku: '' }, nextUsageObservation(), Date.now());
  assert.equal('sku' in readProviderUsage('d25-empty'), false, 'an empty sku is not attached');
  recordProviderUsage('d25-number-sku', { remaining: 1, sku: 7 }, nextUsageObservation(), Date.now());
  assert.equal('sku' in readProviderUsage('d25-number-sku'), false, 'a non-string sku is not attached');
});

invariant('C514', () => {
  assert.equal(readConfigValue({ get: () => 'from-getter' }), 'from-getter', '宿主 config 带 get() 时必须取 get() 的返回值');
  assert.equal(readConfigValue('plain'), 'plain', '普通值原样返回');
  assert.equal(readConfigValue(null), undefined, 'null 按 missing 处理');
  assert.equal(readConfigValue(undefined), undefined, 'undefined 按 missing 处理');
  assert.throws(
    () => settingDefault({ kind: 'string', path: 'no.such.path', key: 'x' }),
    (error) => error instanceof TypeError && error.message.includes('x') && error.message.includes('no.such.path'),
    'spec 指向不存在的默认值必须抛 TypeError 并点名 key 与 path',
  );
  assert.throws(
    () => settingDefault({ kind: 'number', path: 'searchMode', key: 'y' }),
    (error) => error instanceof TypeError && error.message.includes('y'),
    'kind 与默认值类型不符也要抛 TypeError',
  );
});

function loadSettingsUi() {
  const source = readFileSync(join(ROOT, 'dist/client.js'), 'utf8');
  let definition;
  vm.runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value;
        },
      },
    },
  });
  if (definition === undefined) throw new Skip('client.js registered no module');
  return definition;
}

let passed = 0;
let failed = 0;
let skipped = 0;
for (const check of checks) {
  try {
    await check.body();
    passed += 1;
    console.log(`${check.id} ok`);
  } catch (error) {
    if (error instanceof Skip) {
      skipped += 1;
      console.log(`${check.id} skipped: ${error.message}`);
      continue;
    }
    failed += 1;
    console.log(`${check.id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
