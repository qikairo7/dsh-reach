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
import { checkSettingsProjection } from '../e2e/contracts/helpers/ui-cases.ts';
import { createInvariantRegistry, runChecks, Skipped } from './gates-lib.ts';
import type { SettingsSpec } from '../src/settings.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { invariant, asEntries } = createInvariantRegistry();

interface AuditedSpec {
  readonly key: unknown;
  readonly path: unknown;
  readonly kind: unknown;
  readonly values?: unknown;
  readonly coerce?: unknown;
  readonly min?: unknown;
  readonly max?: unknown;
  readonly step?: unknown;
  readonly role?: unknown;
}

function leaves(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix === '' ? key : `${prefix}.${key}`));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function valueAt(target: unknown, path: string): unknown {
  let value = target;
  for (const part of path.split('.')) {
    if (!isRecord(value)) return undefined;
    value = value[part];
  }
  return value;
}

function defaultFor(spec: SettingsSpec): unknown {
  switch (spec.kind) {
    case 'enum':
    case 'boolean':
    case 'order':
    case 'failure-classes':
    case 'string':
    case 'number':
      return settingDefault(spec);
  }
}

function configDictOf(Config: Awaited<ReturnType<typeof loadConfig>>): NonNullable<typeof Config.dict> {
  assert.ok(Config.dict !== undefined, 'Config must expose its dict');
  return Config.dict;
}

let configCache: (typeof import('../src/index.ts'))['Config'] | undefined;
async function loadConfig() {
  if (configCache === undefined) {
    try {
      configCache = (await import('../src/index.ts')).Config;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Config 装不上，spec 与 DEFAULT_SETTINGS 对不上：${message}`);
    }
  }
  return configCache;
}

let uiScript: vm.Script | undefined;
type SettingsUiDefinition = { SETTINGS_UI: Parameters<typeof checkSettingsProjection>[0] };

function loadSettingsUi(): SettingsUiDefinition {
  uiScript ??= new vm.Script(readFileSync(join(ROOT, 'dist/client.js'), 'utf8'));
  let definition: SettingsUiDefinition | undefined;
  uiScript.runInNewContext({
    window: {
      __ModuleLoader__: {
        load(value: SettingsUiDefinition) {
          definition = value;
        },
      },
    },
  });
  if (definition === undefined) throw new Skipped('client.js registered no module');
  return definition;
}

const declarationProblems: string[] = [];
const specKeys: string[] = [];
const seenKeys = new Set<string>();
const seenPaths = new Set<string>();
const kinds = new Set<string>();
const SPEC_KEYS = new Set(['key', 'path', 'kind', 'values', 'min', 'max', 'step', 'coerce', 'role']);
const COERCES = new Set(['positive-integer', 'non-negative-integer', 'number', 'ratio']);
for (const spec of SETTINGS_SPEC) {
  const audited: AuditedSpec = spec;
  const role = (spec as { role?: unknown }).role;
  kinds.add(spec.kind);
  const unknownKeys = Object.keys(spec).filter((key) => !SPEC_KEYS.has(key));
  if (unknownKeys.length > 0) declarationProblems.push(`${audited.key}: unknown declaration ${unknownKeys.join(',')}`);
  if (typeof audited.key !== 'string' || audited.key === '') declarationProblems.push(`${String(audited.key)}: key is not a flat name`);
  else if (seenKeys.has(audited.key)) declarationProblems.push(`${audited.key}: declared twice`);
  if (typeof audited.key === 'string') specKeys.push(audited.key);
  if (typeof audited.key === 'string') seenKeys.add(audited.key);
  if (typeof audited.path !== 'string' || audited.path === '') declarationProblems.push(`${spec.key}: path is not a nested shape`);
  else if (seenPaths.has(audited.path)) declarationProblems.push(`${spec.key}: path ${audited.path} is also declared`);
  if (typeof audited.path === 'string') seenPaths.add(audited.path);
  if (audited.kind === 'enum' && (!Array.isArray(audited.values) || audited.values.length === 0))
    declarationProblems.push(`${spec.key}: an enum spec needs values`);
  if (audited.values !== undefined && audited.kind !== 'enum' && audited.kind !== 'failure-classes')
    declarationProblems.push(`${spec.key}: values on a ${String(audited.kind)} spec are never read`);
  if (audited.coerce !== undefined && audited.kind !== 'number')
    declarationProblems.push(`${spec.key}: coerce on a non-number spec is never read`);
  if (audited.coerce !== undefined && (typeof audited.coerce !== 'string' || !COERCES.has(audited.coerce)))
    declarationProblems.push(`${spec.key}: coerce ${String(audited.coerce)} is unknown`);
  if ((audited.min !== undefined || audited.max !== undefined || audited.step !== undefined) && audited.kind !== 'number')
    declarationProblems.push(`${spec.key}: numeric bounds on a non-number spec are never read`);
  if (role !== undefined && audited.kind !== 'string') declarationProblems.push(`${spec.key}: a role is only read on a string spec`);
  if (role !== undefined && role !== 'credential-ref') declarationProblems.push(`${spec.key}: role ${String(role)} is unknown`);
  if (audited.kind === 'number' && typeof audited.min === 'number' && typeof audited.max === 'number' && audited.min > audited.max)
    declarationProblems.push(`${spec.key}: min ${audited.min} is above max ${audited.max}`);
  let fallback: unknown;
  try {
    fallback = defaultFor(spec);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    declarationProblems.push(`${spec.key}: path ${spec.path} leaves DEFAULT_SETTINGS (${message})`);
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
  const dict = configDictOf(Config);
  assert.equal(typeof dict[orderSpec.key].meta.default, 'string', 'an order field stores a comma string in Config');
  assert.throws(() => assertNever('enumx' as never, 'unknown setting kind: enumx'), TypeError, 'assertNever must throw TypeError');
  for (const kind of kinds) {
    const spec = SETTINGS_SPEC.find((entry) => entry.kind === kind);
    assert.ok(spec, `no spec entry for kind ${kind}`);
    const mutableSpec = spec as { kind: string };
    const saved = mutableSpec.kind;
    mutableSpec.kind = '__unknown__';
    try {
      assert.throws(() => resolveSettings({}), TypeError, 'an undeclared kind must throw at resolve time');
    } finally {
      mutableSpec.kind = saved;
    }
    assert.deepEqual(valueAt(resolveSettings(), spec.path), defaultFor(spec), 'restoring the kind restores the default');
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

invariant('C136', () => checkSettingsProjection(loadSettingsUi().SETTINGS_UI));

invariant('C135', async () => {
  assert.equal(seenKeys.size, specKeys.length, 'a setting declared twice would be written by whichever declaration loads last');
  const Config = await loadConfig();
  const dict = configDictOf(Config);
  assert.deepEqual(Object.keys(dict), specKeys, 'Config must be generated from the spec in spec order with nothing hand-added');
  for (const spec of SETTINGS_SPEC) {
    assert.equal(dict[spec.key].meta?.role, spec.role, `${spec.key}: Config role must match the spec role`);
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
  assert.equal(positiveInteger(9, 4), 9, 'positiveInteger itself does not judge max; the resolver does');
  assert.equal(nonNegativeInteger(11, 5, 10), 5, 'nonNegativeInteger falls back above its own max');
  assert.equal(resolveSettings({ qualityMaxEngines: 8 }).qualityMaxEngines, 8, 'the top of the range still passes');
});

invariant('D3', () => {
  const fallback = DEFAULT_SETTINGS.semanticDedupThreshold;
  const cases: ReadonlyArray<readonly [value: unknown, expected: number, message: string]> = [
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
  const emptySku = readProviderUsage('d25-empty');
  assert.ok(emptySku !== undefined, 'the empty sku reading must exist');
  assert.equal('sku' in emptySku, false, 'an empty sku is not attached');
  recordProviderUsage('d25-number-sku', { remaining: 1, sku: 7 }, nextUsageObservation(), Date.now());
  const numberSku = readProviderUsage('d25-number-sku');
  assert.ok(numberSku !== undefined, 'the numeric sku reading must exist');
  assert.equal('sku' in numberSku, false, 'a non-string sku is not attached');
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

await runChecks(asEntries(), { skip: true });
