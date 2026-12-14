#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { FAILURE_CLASSES } from '../src/errors.ts';
import {
  DEFAULT_SETTINGS,
  SETTINGS_SPEC,
  assertNever,
  parseEnum,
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
const checks = [];

function invariant(id, body) {
  checks.push({ id, body });
}

class Skip extends Error {}

function leaves(value, prefix = '') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix === '' ? key : `${prefix}.${key}`));
}

function valueAt(target, path) {
  return path.split('.').reduce((value, part) => value?.[part], target);
}

let configCache;
async function loadConfig() {
  if (configCache === undefined) {
    try {
      configCache = (await import('../src/index.ts')).Config;
    } catch (error) {
      throw new Error(`Config 装不上，spec 与 DEFAULT_SETTINGS 对不上：${String(error.message)}`);
    }
  }
  return configCache;
}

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

const declarationProblems = [];
const seenKeys = new Set();
const seenPaths = new Set();
const kinds = new Set();
const SPEC_KEYS = new Set(['key', 'path', 'kind', 'values', 'min', 'max', 'step', 'coerce', 'role']);
const COERCES = new Set(['positive-integer', 'non-negative-integer', 'number', 'ratio']);
for (const spec of SETTINGS_SPEC) {
  kinds.add(spec.kind);
  const unknownKeys = Object.keys(spec).filter((key) => !SPEC_KEYS.has(key));
  if (unknownKeys.length > 0) declarationProblems.push(`${spec.key}: unknown declaration ${unknownKeys.join(',')}`);
  if (typeof spec.key !== 'string' || spec.key === '') declarationProblems.push(`${String(spec.key)}: key is not a flat name`);
  else if (seenKeys.has(spec.key)) declarationProblems.push(`${spec.key}: declared twice`);
  seenKeys.add(spec.key);
  if (typeof spec.path !== 'string' || spec.path === '') declarationProblems.push(`${spec.key}: path is not a nested shape`);
  else if (seenPaths.has(spec.path)) declarationProblems.push(`${spec.key}: path ${spec.path} is also declared`);
  seenPaths.add(spec.path);
  if (spec.kind === 'enum' && (!Array.isArray(spec.values) || spec.values.length === 0))
    declarationProblems.push(`${spec.key}: an enum spec needs values`);
  if (spec.values !== undefined && spec.kind !== 'enum' && spec.kind !== 'failure-classes')
    declarationProblems.push(`${spec.key}: values on a ${spec.kind} spec are never read`);
  if (spec.coerce !== undefined && spec.kind !== 'number')
    declarationProblems.push(`${spec.key}: coerce on a non-number spec is never read`);
  if (spec.coerce !== undefined && !COERCES.has(spec.coerce)) declarationProblems.push(`${spec.key}: coerce ${spec.coerce} is unknown`);
  if ((spec.min !== undefined || spec.max !== undefined || spec.step !== undefined) && spec.kind !== 'number')
    declarationProblems.push(`${spec.key}: numeric bounds on a non-number spec are never read`);
  if (spec.role !== undefined && spec.kind !== 'string') declarationProblems.push(`${spec.key}: a role is only read on a string spec`);
  if (spec.role !== undefined && spec.role !== 'credential-ref') declarationProblems.push(`${spec.key}: role ${spec.role} is unknown`);
  if (spec.kind === 'number' && spec.min !== undefined && spec.max !== undefined && spec.min > spec.max)
    declarationProblems.push(`${spec.key}: min ${spec.min} is above max ${spec.max}`);
  let fallback;
  try {
    fallback = settingDefault(spec);
  } catch (error) {
    declarationProblems.push(`${spec.key}: path ${spec.path} leaves DEFAULT_SETTINGS (${error.message})`);
    continue;
  }
  if (fallback === undefined) declarationProblems.push(`${spec.key}: path ${spec.path} names no default`);
  else {
    try {
      assert.deepEqual(valueAt(resolveSettings({ [spec.key]: fallback }), spec.path), fallback);
    } catch {
      declarationProblems.push(`${spec.key}: its own default does not round-trip through resolveSettings`);
    }
  }
}

invariant('A16', () => {
  assert.deepEqual(declarationProblems, [], 'every spec entry must be a complete, resolvable declaration');
});

invariant('A17', async () => {
  const orderSpec = SETTINGS_SPEC.find((spec) => spec.kind === 'order');
  assert.ok(orderSpec, 'the spec declares at least one order field');
  assert.deepEqual(resolveSettings({ [orderSpec.key]: 'zhihu, anysearch' })[orderSpec.path], ['zhihu', 'anysearch']);
  const Config = await loadConfig();
  assert.equal(typeof Config.dict[orderSpec.key].meta.default, 'string', 'an order field stores a comma string in Config');
  assert.throws(() => assertNever('enumx', 'unknown setting kind: enumx'), TypeError, 'assertNever must throw TypeError');
  for (const kind of kinds) {
    const spec = SETTINGS_SPEC.find((entry) => entry.kind === kind);
    const saved = spec.kind;
    spec.kind = '__unknown__';
    try {
      assert.throws(() => resolveSettings({}), TypeError, 'an undeclared kind must throw at resolve time');
    } finally {
      spec.kind = saved;
    }
    assert.deepEqual(valueAt(resolveSettings(), spec.path), settingDefault(spec), 'restoring the kind restores the default');
  }
});

invariant('A19', () => {
  assert.deepEqual(resolveSettings(), DEFAULT_SETTINGS, 'resolving nothing must reproduce DEFAULT_SETTINGS exactly');
  assert.deepEqual([...seenPaths].sort(), leaves(DEFAULT_SETTINGS).sort(), 'every default leaf is a declared path and vice versa');
  const definition = loadSettingsUi();
  const carried = definition.SETTINGS_UI.filter((row) => 'default' in row || 'values' in row || 'fallback' in row);
  assert.deepEqual(
    [...carried.map((row) => row.key)],
    [],
    `the page field table must not carry a second copy of any default: ${carried.map((row) => row.key).join(', ')}`,
  );
});

invariant('C136', () => {
  const definition = loadSettingsUi();
  const rows = definition.SETTINGS_UI;
  const specKeys = SETTINGS_SPEC.map((spec) => spec.key);
  const uiKeys = rows.map((row) => row.key);
  assert.deepEqual(
    [...uiKeys.filter((key, index) => uiKeys.indexOf(key) !== index)],
    [],
    'the page field table must not declare a field twice',
  );
  assert.deepEqual(
    [...specKeys.filter((key) => !uiKeys.includes(key))],
    ['semanticDedupThreshold'],
    'every spec field except the server-only semanticDedupThreshold must appear in the page field table',
  );
  assert.deepEqual(
    [...uiKeys.filter((key) => !specKeys.includes(key))],
    [],
    'the page field table must not declare a field outside the spec',
  );
  const allowed = new Set(['key', 'card', 'group', 'level', 'kind', 'control', 'options', 'min', 'max', 'fold']);
  const leaked = [
    ...rows.flatMap((row) =>
      Object.keys(row)
        .filter((name) => !allowed.has(name))
        .map((name) => `${row.key}.${name}`),
    ),
  ];
  assert.deepEqual(leaked, [], 'the page field table must not carry server-only spec fields');
  const broken = [
    ...rows
      .filter(
        (row) =>
          typeof row.card !== 'string' ||
          (row.group !== null && typeof row.group !== 'string') ||
          typeof row.level !== 'string' ||
          typeof row.control !== 'string',
      )
      .map((row) => row.key),
  ];
  assert.deepEqual(broken, [], 'every page field row must carry its presentation fields');
});

invariant('C135', async () => {
  const keys = SETTINGS_SPEC.map((spec) => spec.key);
  assert.deepEqual(
    keys.filter((key, index) => keys.indexOf(key) !== index),
    [],
    'a setting declared twice would be written by whichever declaration loads last',
  );
  const Config = await loadConfig();
  assert.deepEqual(Object.keys(Config.dict), keys, 'Config must be generated from the spec in spec order with nothing hand-added');
  for (const spec of SETTINGS_SPEC) {
    assert.equal(Config.dict[spec.key].meta?.role, spec.role, `${spec.key}: Config role must match the spec role`);
  }
});

invariant('D1', () => {
  const all = [...FAILURE_CLASSES];
  const cases = [
    [undefined, all],
    [null, all],
    [[], []],
    [
      ['auth', 'quota', 'auth', 'nonsense'],
      ['auth', 'quota'],
    ],
    ['auth, quota', ['auth', 'quota']],
    ['nonsense', all],
    [42, all],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(resolveSettings({ fallbackFailureClasses: input }).fallbackFailureClasses, expected);
  }
});

invariant('D2', () => {
  const legacy = resolveSettings({
    searchMode: 'quality',
    fetchMode: 'clean',
    fetchOrder: 'keenable,http',
    chineseSearchOrder: 'zhihu,keenable',
  });
  assert.equal(legacy.searchMode, 'quality');
  assert.equal(legacy.fetchMode, 'clean');
  assert.deepEqual(legacy.fetchOrder, ['keenable', 'http']);
  assert.deepEqual(legacy.chineseSearchOrder, ['zhihu', 'keenable']);
  const settings = resolveSettings({ qualityMaxEngines: 100, enrichTopN: 11, fastMaxFallbacks: 9 });
  assert.equal(settings.qualityMaxEngines, DEFAULT_SETTINGS.qualityMaxEngines, 'a number above max falls back, never clamps to max');
  assert.equal(settings.enrichTopN, DEFAULT_SETTINGS.enrichTopN, 'the non-negative branch falls back above max too');
  assert.equal(settings.fastMaxFallbacks, DEFAULT_SETTINGS.fastMaxFallbacks);
  assert.equal(positiveInteger(9, 4, 8), 9, 'positiveInteger itself does not judge max; the resolver does');
  assert.equal(nonNegativeInteger(11, 5, 10), 5, 'nonNegativeInteger falls back above its own max');
  assert.equal(resolveSettings({ qualityMaxEngines: 8 }).qualityMaxEngines, 8, 'the top of the range still passes');
});

invariant('D3', () => {
  const fallback = DEFAULT_SETTINGS.semanticDedupThreshold;
  const cases = [
    [0.4, 0.4, 'a ratio inside the range reaches the pipeline untouched'],
    ['0.4', fallback, 'a string ratio falls back instead of being coerced'],
    [Number.NaN, fallback, 'NaN must fall back, never disable dedup silently'],
    [Number.POSITIVE_INFINITY, fallback, 'an infinite ratio must fall back to the default'],
    [-1, 0, 'a negative ratio must clamp to 0'],
    [2, 1, 'a ratio above 1 must clamp to 1'],
  ];
  for (const [value, expected, message] of cases) {
    assert.equal(resolveSettings({ semanticDedupThreshold: value }).semanticDedupThreshold, expected, message);
  }
  const spec = SETTINGS_SPEC.find((entry) => entry.key === 'semanticDedupThreshold');
  assert.equal(spec?.coerce, 'ratio', 'the field must declare the ratio coerce so the clamp lives in the resolver');
});

invariant('D4', () => {
  assert.deepEqual(parseOrder(' ZHIHU, anysearch ; zhihu ', DEFAULT_SETTINGS.chineseSearchOrder), ['zhihu', 'anysearch']);
  assert.deepEqual(parseOrder(['Keenable', 'keenable'], DEFAULT_SETTINGS.fetchOrder), ['keenable']);
  assert.deepEqual(resolveSettings({ chineseSearchOrder: 'Keenable' }).chineseSearchOrder, ['keenable']);
  assert.deepEqual(resolveSettings({ chineseSearchOrder: 'nosuchbackend' }).chineseSearchOrder, [...DEFAULT_SETTINGS.chineseSearchOrder]);
  assert.equal(parseEnum('turbo', ['fast', 'quality'], 'quality'), 'quality');
});

invariant('D25', () => {
  for (const name of ['credits_remaining', 'creditsRemaining', 'remaining']) {
    recordProviderUsage(`d25-${name}`, { [name]: 3 }, nextUsageObservation(), Date.now());
    assert.equal(readProviderUsage(`d25-${name}`)?.remaining, 3, `the quota store must read ${name}`);
  }
  for (const [name, reading] of [
    ['text', { credits_remaining: 'n/a' }],
    ['nan', { remaining: Number.NaN }],
    ['infinite', { remaining: Number.POSITIVE_INFINITY }],
  ]) {
    recordProviderUsage(`d25-${name}`, reading, nextUsageObservation(), Date.now());
    assert.equal(readProviderUsage(`d25-${name}`), undefined, 'a reading that is not a finite number is not kept');
  }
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
