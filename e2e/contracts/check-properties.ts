#!/usr/bin/env node

import { throws } from 'node:assert/strict';
import { classifyFailure, FAILURE_CLASSES } from '../../src/errors.ts';
import { classifyIntent } from '../../src/intent.ts';
import { detectLanguage } from '../../src/text.ts';
import * as fc from 'fast-check';
import { cleanMarkdown, htmlToText } from '../../src/clean.ts';
import { mergeSearchResults, normalizeSourceUrl } from '../../src/searchResults.ts';
import { BLOCKED_IPV4_RANGES, assertPublicHttpUrl, assertPublicLiteralHost, isPrivateAddress } from '../../src/host.ts';
import { hasErrorCode } from '../../src/errors.ts';
import { fastOrder, qualityPair } from '../../src/intent.ts';
import { normalizeUrl } from '../../src/quality.ts';
import { parseQuerySyntax } from '../../src/query.ts';
import { ACTIVE_SEARCH_PROVIDER_IDS, searchProviderOrder } from '../../src/routingPolicy.ts';
import { SETTINGS_SPEC, resolveSettings } from '../../src/settings.ts';
import type { SettingsSpec } from '../../src/settings.ts';
import { fencedBlocks, fencedLines } from '../../scripts/helpers/fences.ts';
import { compare, measure, summarize } from '../../scripts/helpers/performance-probes.ts';
import type { PerformanceComparison, PerformanceProbe } from '../../scripts/helpers/performance-probes.ts';
import { equal, ok, same, runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry } from '../../scripts/gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const CLASSES = new Set(FAILURE_CLASSES);
const KNOWN_CODES = [
  'WEB_RATE_LIMITED',
  'WEB_PROVIDER_CREDENTIAL_MISSING',
  'WEB_BLOCKED_URL',
  'WEB_FETCH_TIMEOUT',
  'WEB_INVALID_RESPONSE',
  'WEB_UNSUPPORTED_CONTENT_TYPE',
];
const UNKNOWN_CODES = ['WEB_RANDOM_999', 'WEB_ABORTED', 'WEB_INVALID_URL', 'NOT_A_WEB_CODE'];
const STATUSES = [0, 100, 200, 301, 400, 401, 402, 403, 404, 408, 418, 429, 500, 501, 503, 999, -1, 1_000_000];
const QUERY = 'how to parse json in node.js site:stackoverflow.com';
const FIXED_NOW = Date.UTC(2026, 0, 1);
const PROBE_TARGETS = [
  { id: 'classifyIntent', floor: 200_000 },
  { id: 'classifyFailure', floor: 1_500_000 },
  { id: 'detectLanguage', floor: 2_500_000 },
];
const { invariant, asEntries } = createInvariantRegistry();

function shapes() {
  const out = [
    { label: 'null', error: null },
    { label: 'undefined', error: undefined },
    { label: 'empty', error: {} },
  ];
  for (const status of STATUSES) {
    out.push({ label: `status:${status}`, error: { status } });
    out.push({ label: `cause.status:${status}`, error: { cause: { status } } });
    out.push({ label: `cause.httpStatus:${status}`, error: { cause: { httpStatus: status } } });
    for (const code of [...KNOWN_CODES, ...UNKNOWN_CODES]) out.push({ label: `${code}+status:${status}`, error: { code, status } });
  }
  out.push({ label: 'status:string', error: { status: '429' } });
  out.push({ label: 'code:number', error: { code: 429 } });
  out.push({ label: 'cause:null', error: { cause: null } });
  out.push({ label: 'throw:array', error: [] });
  return out;
}

invariant('D29a', () => {
  const problems = [];
  for (const { label, error } of shapes()) {
    const cls = classifyFailure(error);
    if (!CLASSES.has(cls)) problems.push(`${label} classified to ${String(cls)}`);
  }
  if (FAILURE_CLASSES.length !== 6) problems.push(`FAILURE_CLASSES carries ${FAILURE_CLASSES.length} classes`);
  const byCode = {
    WEB_RATE_LIMITED: 'quota',
    WEB_PROVIDER_CREDENTIAL_MISSING: 'auth',
    WEB_BLOCKED_URL: 'bot-wall',
    WEB_FETCH_TIMEOUT: 'transient',
    WEB_INVALID_RESPONSE: 'invalid-response',
    WEB_UNSUPPORTED_CONTENT_TYPE: 'invalid-response',
  };
  for (const [code, expected] of Object.entries(byCode)) {
    for (const status of STATUSES) {
      const actual = classifyFailure({ code, status });
      if (actual !== expected) problems.push(`${code} with status ${status} classified to ${actual}, not ${expected}`);
    }
  }
  for (const status of STATUSES) {
    const expected =
      status === 402 || status === 429
        ? 'quota'
        : status === 401 || status === 403
          ? 'auth'
          : status === 408 || status >= 500
            ? 'transient'
            : 'unknown';
    for (const carrier of ['status', 'cause.status', 'cause.httpStatus']) {
      const error = carrier === 'status' ? { status } : { cause: { [carrier.slice(6)]: status } };
      const actual = classifyFailure(error);
      if (actual !== expected) problems.push(`${carrier} ${status} classified to ${actual}, not ${expected}`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
});

function describeValue(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '<a value whose String() throws>';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

invariant('D29b', () => {
  const corpus: unknown[] = [
    '',
    'a',
    '字',
    'abc 字 def',
    '搜索测试中文',
    'ascii query text 123',
    '\uD800',
    '\uDFFF',
    '😀🀄',
    'カタカナ',
    '한국어',
    'ｆｕｌｌ',
    '漢'.repeat(10_000),
  ];
  for (let position = 0; position <= 12; position += 1) {
    const base = 'ascii text';
    corpus.push(`${base.slice(0, Math.min(position, base.length))}字${base.slice(Math.min(position, base.length))}`);
  }
  for (const value of [undefined, null, 0, Number.NaN, true, {}, [], ['字']]) corpus.push(value);
  corpus.push(
    Symbol('word'),
    10n,
    () => 'ascii',
    new Map([['字', 'ascii']]),
    new Proxy(
      {},
      {
        get() {
          throw new TypeError('a proxy that throws on any property read');
        },
      },
    ),
  );
  const problems = [];
  for (const value of corpus) {
    let language;
    try {
      language = detectLanguage(value);
    } catch (error) {
      problems.push(`${describeValue(value)} threw ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (language !== 'zh' && language !== 'en') problems.push(`${describeValue(value)} answered ${String(language)}`);
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
  if (detectLanguage('') !== 'en') throw new Error('an empty string must read as en');
  if (detectLanguage('字') !== 'zh') throw new Error('a Han character must read as zh');
});

invariant('D29c', () => {
  const problems = [];
  const calls: Array<[string, () => unknown, () => unknown]> = [
    ['classifyIntent', () => classifyIntent(QUERY, FIXED_NOW), () => classifyIntent(QUERY, FIXED_NOW)],
    ['classifyIntent-news', () => classifyIntent('今天的新闻发布了吗', FIXED_NOW), () => classifyIntent('今天的新闻发布了吗', FIXED_NOW)],
    ['detectLanguage', () => detectLanguage('搜索测试'), () => detectLanguage('搜索测试')],
    ['classifyFailure', () => classifyFailure({ status: 429 }), () => classifyFailure({ status: 429 })],
    ['classifyFailure-cause', () => classifyFailure({ cause: { httpStatus: 503 } }), () => classifyFailure({ cause: { httpStatus: 503 } })],
  ];
  for (const [label, first, second] of calls) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (first() !== second()) problems.push(`${label} did not replay identically`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
});

function passesFloor(entry: PerformanceProbe, median: number): boolean {
  return median > entry.floor;
}

invariant('D29d', () => {
  const measured = measure({ classifyIntent, classifyFailure, detectLanguage });
  const readings = [];
  const failed = [];
  same(
    measured.map(({ id, floor }) => ({ id, floor })),
    PROBE_TARGETS,
    'measure returned unexpected targets or floors',
  );
  for (const entry of measured) {
    const median = summarize(entry.samples);
    readings.push(`${entry.id} ${Math.round(median)}/s (floor ${entry.floor})`);
    if (!passesFloor(entry, median)) failed.push(`${entry.id} median ${Math.round(median)}/s is not above its floor of ${entry.floor}`);
  }
  for (const reading of readings) console.log(`  floor ${reading}`);
  if (failed.length > 0) throw new Error(failed.join('; '));
});

type ScaleFactors = number[] | Record<string, readonly number[]>;

function scaledRuns(factors: ScaleFactors) {
  const byTarget = Array.isArray(factors) ? Object.fromEntries(PROBE_TARGETS.map(({ id }) => [id, factors])) : factors;
  return [0, 1, 2, 3].map((processIndex) =>
    PROBE_TARGETS.map(({ id, floor }) => ({
      id,
      floor,
      samples: new Array(5).fill(floor * byTarget[id][processIndex]),
    })),
  );
}

function compareScaled(baseFactors: ScaleFactors, headFactors: ScaleFactors): PerformanceComparison[] {
  return compare(scaledRuns(baseFactors), scaledRuns(headFactors));
}

function sameStatuses(results: PerformanceComparison[], expected: string | string[], message: string): void {
  same(
    results.map((entry) => entry.status),
    Array.isArray(expected) ? expected : [expected, expected, expected],
    message,
  );
}

invariant('D29e', () => {
  const belowFloor = PROBE_TARGETS.map(({ id, floor }) => ({
    id,
    floor,
    samples: [floor / 2, floor * 2, floor / 2, floor / 2, floor / 2],
  }));
  for (const entry of belowFloor) {
    const median = summarize(entry.samples);
    equal(median, entry.floor / 2, `${entry.id} single fast sample must not move the median`);
    ok(!passesFloor(entry, median), `${entry.id} median below floor must fail`);
  }
  const atFloor = PROBE_TARGETS.map(({ id, floor }) => ({
    id,
    floor,
    samples: [floor, floor * 2, floor, floor, floor],
  }));
  for (const entry of atFloor) {
    const median = summarize(entry.samples);
    equal(median, entry.floor, `${entry.id} single fast sample must not move an at-floor median`);
    ok(!passesFloor(entry, median), `${entry.id} median equal to floor must fail`);
  }
  const aboveFloor = PROBE_TARGETS.map(({ id, floor }) => ({
    id,
    floor,
    samples: [floor * 2, floor / 2, floor * 2, floor * 2, floor * 2],
  }));
  for (const entry of aboveFloor) {
    const median = summarize(entry.samples);
    equal(median, entry.floor * 2, `${entry.id} single slow sample must not move the median`);
    ok(passesFloor(entry, median), `${entry.id} median above floor must pass`);
  }
});

invariant('D29f', () => {
  const flat = (value: number): number[] => [value, value, value, value];
  const stable = compareScaled(flat(10), flat(9.5));
  same(
    stable.map(({ id, floor }) => ({ id, floor })),
    PROBE_TARGETS,
    'compare must return fixed targets and floors in order',
  );
  equal(stable[0].baseMedian, 2_000_000, 'baseMedian did not use the four-process median');
  equal(stable[0].headMedian, 1_900_000, 'headMedian did not use the four-process median');
  equal(stable[0].drop, 1 - 1_900_000 / 2_000_000, 'drop must equal 1 - headMedian / baseMedian');
  const scenarios: Array<[string, number, string]> = [
    ['5% drop', 9.5, 'stable'],
    ['9.9% drop', 9.01, 'stable'],
    ['10% drop', 9, 'warning'],
    ['19.9% drop', 8.01, 'warning'],
    ['20% drop', 8, 'regression'],
    ['20.1% drop', 7.99, 'regression'],
  ];
  for (const [label, head, expected] of scenarios) {
    sameStatuses(compareScaled(flat(10), flat(head)), expected, label);
  }
  const warning = compareScaled(flat(10), flat(9));
  equal(warning[0].drop, 1 - 9 / 10, 'warning drop changed');
  const regression = compareScaled(flat(10), flat(8));
  equal(regression[0].drop, 1 - 8 / 10, 'regression drop changed');
  sameStatuses(compareScaled([9, 9, 11, 11], [9, 9, 11, 11]), 'stable', 'MAD/median at exactly 10% must not be unstable');
  sameStatuses(compareScaled([9, 9, 9, 11], [9, 9, 9, 11]), 'stable', 'a single outlier process must not trigger noise');
  sameStatuses(compareScaled([8, 8, 10, 10], flat(10)), 'unstable', 'baseline MAD/median above 10% must be unstable');
  sameStatuses(compareScaled(flat(10), [8, 8, 10, 10]), 'unstable', 'candidate noise must override a 10% warning');
  sameStatuses(
    compareScaled([0.2, 0.2, 0.8, 0.8], [0.1, 0.1, 0.1, 0.1]),
    'floor',
    'candidate at or below floor must win over noise, baseline floor, and regression',
  );
  sameStatuses(compareScaled(flat(2), flat(1)), 'floor', 'candidate equal to floor must fail');
  sameStatuses(
    compareScaled(flat(1), flat(1.1)),
    'unstable',
    'baseline at or below floor must be unstable when the candidate clears the floor',
  );
  const heterogeneous = compareScaled(
    {
      classifyIntent: [8, 9.5, 10.5, 11],
      classifyFailure: [9, 9.5, 10.5, 12],
      detectLanguage: [8.5, 9.5, 10.5, 11.5],
    },
    {
      classifyIntent: flat(9.5),
      classifyFailure: flat(9),
      detectLanguage: flat(8),
    },
  );
  sameStatuses(heterogeneous, ['stable', 'warning', 'regression'], 'each target must keep its own status');
  same(
    heterogeneous.map(({ baseMedian }) => baseMedian),
    PROBE_TARGETS.map(({ floor }) => floor * 10),
    'baseline medians must use the median of four unequal process runs',
  );
});

invariant('D29g', () => {
  const invalidSamples: Array<[string, unknown]> = [
    ['not an array', '12345'],
    ['four rounds', [1, 2, 3, 4]],
    ['six rounds', [1, 2, 3, 4, 5, 6]],
    ['an undefined round', [1, 2, 3, 4, undefined]],
    ['NaN', [1, 2, 3, 4, Number.NaN]],
    ['Infinity', [1, 2, 3, 4, Number.POSITIVE_INFINITY]],
    ['zero', [1, 2, 3, 4, 0]],
    ['negative', [1, 2, 3, 4, -1]],
    ['a string', [1, 2, 3, 4, '5']],
  ];
  for (const [label, samples] of invalidSamples) {
    throws(() => summarize(samples), /samples|positive finite/, label);
  }
  const base = scaledRuns([10, 10, 10, 10]);
  const head = scaledRuns([10, 10, 10, 10]);
  throws(() => compare(base.slice(0, 3), head), /base requires exactly 4 process runs/);
  throws(() => compare(base, [...head, head[0]]), /head requires exactly 4 process runs/);
  const incomplete = scaledRuns([10, 10, 10, 10]);
  incomplete[1].splice(1, 1);
  throws(() => compare(base, incomplete), /requires 3 measured probes/);
  const truncatedBase = base.map((run) => run.slice(0, 2));
  const truncatedHead = head.map((run) => run.slice(0, 2));
  throws(() => compare(truncatedBase, truncatedHead), /requires 3 measured probes/);
  const reordered = scaledRuns([10, 10, 10, 10]);
  reordered[0].reverse();
  throws(() => compare(base, reordered), /probe 0 must be classifyIntent/);
  const wrongId = scaledRuns([10, 10, 10, 10]);
  wrongId[1][1].id = 'classifyIntent';
  throws(() => compare(base, wrongId), /probe 1 must be classifyFailure/);
  const differentFloor = scaledRuns([10, 10, 10, 10]);
  differentFloor[2][0].floor += 1;
  throws(() => compare(base, differentFloor), /has a different floor/);
  const short = scaledRuns([10, 10, 10, 10]);
  short[2][0].samples.pop();
  throws(() => compare(base, short), /expected exactly 5 samples/);
  const bad = scaledRuns([10, 10, 10, 10]);
  bad[3][2].samples[0] = Number.NaN;
  throws(() => compare(base, bad), /positive finite number/);
});

function valueAt(settings: Record<string, unknown>, path: string): unknown {
  let value: unknown = settings;
  for (const key of path.split('.')) {
    if (!isRecord(value)) return undefined;
    value = value[key];
  }
  return value;
}

function conforming(config: Record<string, unknown>): string[] {
  const settings = resolveSettings(config);
  const problems = [];
  for (const spec of SETTINGS_SPEC) {
    const value = valueAt(settings, spec.path);
    const good =
      spec.kind === 'boolean'
        ? typeof value === 'boolean'
        : spec.kind === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : spec.kind === 'enum'
            ? typeof value === 'string' && spec.values.includes(value)
            : spec.kind === 'order' || spec.kind === 'failure-classes'
              ? Array.isArray(value) && value.every((entry) => typeof entry === 'string')
              : typeof value === 'string';
    if (!good) problems.push(`${spec.key}: ${spec.kind} got ${JSON.stringify(value)}`);
  }
  return problems;
}

function valueOfKind(spec: SettingsSpec): fc.Arbitrary<unknown> {
  if (spec.kind === 'boolean') return fc.boolean();
  if (spec.kind === 'number') return fc.oneof(fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }));
  if (spec.kind === 'enum') return fc.oneof(fc.constantFrom(...spec.values), fc.string());
  if (spec.kind === 'order' || spec.kind === 'failure-classes') return fc.oneof(fc.array(fc.string(), { maxLength: 4 }), fc.string());
  return fc.string();
}

const typedConfig = fc.record(
  Object.fromEntries(SETTINGS_SPEC.map((spec) => [spec.key, fc.option(valueOfKind(spec), { nil: undefined })])),
);

const markdownLines = fc.array(
  fc.oneof(
    fc.string(),
    fc.constantFrom(
      '',
      '# heading',
      '- item',
      'skip to content',
      'navigation menu',
      '```',
      '```sh',
      '~~~',
      '![a](https://avatars.githubusercontent.com/u/1)',
    ),
  ),
  { maxLength: 40 },
);
const markdownDocument = markdownLines.map((lines) => lines.join('\n'));
const queryParts = fc.array(
  fc.oneof(
    fc.string(),
    fc.constantFrom(
      'site:',
      'site:example.com',
      'site:www.example.com',
      'site:notexample.com',
      'lang:',
      'lang:zh',
      'after:',
      'after:2026-01-01',
      'before:',
      'before:2026',
    ),
  ),
  { maxLength: 8 },
);
const queryText = queryParts.map((parts) => parts.join(' '));
const fenceLinesOf = fc.array(fc.oneof(fc.string(), fc.constantFrom('```', '````', '~~~', '~~~~', '```sh', '~~~js', '  ```', 'text')), {
  maxLength: 40,
});
const fenceDocument = fenceLinesOf.map((lines) => lines.join('\n'));

invariant('Q01', async () => {
  await fc.assert(fc.property(typedConfig, (config) => conforming(config).length === 0));
});

invariant('Q02', async () => {
  await fc.assert(fc.property(fc.jsonValue({ maxDepth: 3 }), (value) => typeof htmlToText(value) === 'string'));
});

const ipv4Of = (value: number): string => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
const ipv4Value = (address: string): number => address.split('.').reduce((total, part) => total * 256 + Number(part), 0);
const insideBlockedRange = (value: number): boolean =>
  BLOCKED_IPV4_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === (ipv4Value(network) & mask);
  });

invariant('Q03', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 0xffffffff }), async (value) => {
      const address = ipv4Of(value);
      let addresses: Awaited<ReturnType<typeof assertPublicHttpUrl>>;
      try {
        addresses = await assertPublicHttpUrl(`http://${address}/`, { env: {}, lookup: async () => [] });
      } catch (error) {
        return insideBlockedRange(value) && hasErrorCode(error, 'WEB_PRIVATE_URL');
      }
      return !insideBlockedRange(value) && addresses?.length === 1 && addresses[0]?.address === address && addresses[0]?.family === 4;
    }),
  );
});

invariant('Q04', async () => {
  await fc.assert(
    fc.property(markdownDocument, fc.option(fc.webUrl(), { nil: undefined }), (text, url) => {
      const once = cleanMarkdown(text, url);
      return cleanMarkdown(once, url) === once;
    }),
  );
});

function withParsedOperators(query: string): string {
  const parsed = parseQuerySyntax(query);
  const tokens = [
    parsed.site === undefined ? undefined : `site:${parsed.site}`,
    parsed.lang === undefined ? undefined : `lang:${parsed.lang}`,
    parsed.after === undefined ? undefined : `after:${parsed.after}`,
    parsed.before === undefined ? undefined : `before:${parsed.before}`,
  ].filter((token) => token !== undefined);
  return `${query} ${tokens.join(' ')}`;
}

invariant('Q05', async () => {
  await fc.assert(
    fc.property(queryText, (query) => {
      same(parseQuerySyntax(withParsedOperators(query)), parseQuerySyntax(query), 're-appending parsed operators changed the parse');
    }),
  );
});

invariant('Q06', async () => {
  await fc.assert(
    fc.property(fc.oneof(fc.webUrl(), fc.string()), (url) => {
      const once = normalizeUrl(url);
      equal(normalizeUrl(once), once, 'URL normalization is not idempotent');
    }),
  );
});

invariant('Q07', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      ok(typeof isPrivateAddress(value) === 'boolean', 'isPrivateAddress must answer for any value');
    }),
  );
  await fc.assert(
    fc.property(fc.string(), (value) => {
      try {
        assertPublicLiteralHost(value, { env: {} });
        return true;
      } catch (error) {
        return error instanceof Error && 'code' in error && typeof error.code === 'string';
      }
    }),
  );
  await fc.assert(
    fc.asyncProperty(fc.webUrl(), async (url) => {
      try {
        const addresses = await assertPublicHttpUrl(url, { env: {}, lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
        return Array.isArray(addresses);
      } catch (error) {
        return error instanceof Error && 'code' in error && typeof error.code === 'string';
      }
    }),
  );
});

function fenceProblem(source: string): string | null {
  const blocks = fencedBlocks(source);
  const lines = source.split(/\r?\n/u);
  const covered = new Set();
  let previousEnd = 0;
  for (const block of blocks) {
    if (block.start <= previousEnd) return `block at line ${block.start} overlaps the previous one`;
    if (block.end < block.start) return `block at line ${block.start} ends before it starts`;
    previousEnd = block.end;
    for (let number = block.start; number <= block.end; number += 1) covered.add(number);
  }
  const fenced = fencedLines(source);
  if (covered.size !== fenced.size) return `fenced line set holds ${fenced.size} lines, blocks cover ${covered.size}`;
  for (const block of blocks) {
    const open = lines[block.start - 1] ?? '';
    if (!open.includes(block.char.repeat(block.length)))
      return `line ${block.start} is not an opening fence for ${block.char.repeat(block.length)}`;
    if (!block.closed) continue;
    const close = lines[block.end - 1] ?? '';
    if (!close.includes(block.char.repeat(block.length)))
      return `line ${block.end} is not a closing fence for ${block.char.repeat(block.length)}`;
  }
  return null;
}

invariant('Q08', async () => {
  await fc.assert(
    fc.property(fenceDocument, (source) => {
      equal(fenceProblem(source), null, 'fenced blocks do not hold together');
    }),
  );
});

invariant('C333', async () => {
  await fc.assert(
    fc.property(fc.array(fc.webUrl(), { maxLength: 20 }), (urls) => {
      const sources = urls.map((url, index) => ({ url, title: String(index) }));
      const once = mergeSearchResults([{ sources, truncated: false }]).sources;
      const normalized = once.map((source) => normalizeSourceUrl(source.url));
      if (new Set(normalized).size !== normalized.length) return false;
      same(mergeSearchResults([{ sources: once, truncated: false }]).sources, once, 'deterministic dedupe is not idempotent');
      same(
        once.map((source) => source.title),
        sources.filter((source, index) => normalized.indexOf(normalizeSourceUrl(source.url)) === index).map((source) => source.title),
        'dedupe did not preserve first-occurrence order',
      );
      return normalized.every((url) => normalizeSourceUrl(url) === url);
    }),
  );
  equal(
    normalizeSourceUrl('https://WWW.Example.com/page/?utm_source=x&spm=1#top'),
    'https://example.com/page',
    'normalizing a tracking URL failed',
  );
  equal(normalizeSourceUrl('not a url'), 'not a url', 'normalizing an invalid URL failed');
});

invariant('C334', async () => {
  const rows: Array<[readonly string[], string[], string]> = [
    [
      fastOrder(
        'quiet harbor',
        { intentRouting: false, chineseSearchOrder: ['anysearch'], defaultSearchOrder: ['exa', 'tavily'] },
        'general',
      ),
      ['exa', 'tavily'],
      'fast routing ignored the configured default order',
    ],
    [
      fastOrder('DeepSeek 插件', { intentRouting: false, chineseSearchOrder: ['zhihu', 'anysearch'], defaultSearchOrder: [] }, 'general'),
      ['zhihu', 'anysearch'],
      'fast routing ignored the configured Chinese order',
    ],
    [
      fastOrder('react timeout', { intentRouting: true, chineseSearchOrder: [], defaultSearchOrder: [] }, 'technical'),
      ['anysearch', 'keenable', 'exa'],
      'technical routing left the retained fast role row',
    ],
    [qualityPair('state of js', 'general'), ['anysearch', 'keenable', 'exa'], 'quality routing left the retained general row'],
  ];
  for (const [actual, expected, message] of rows) same(actual, expected, message);
  const order = searchProviderOrder({
    query: 'state of js',
    intent: 'general',
    syntax: parseQuerySyntax('state of js'),
    mode: 'auto',
    baseOrder: ['bing', 'exa', 'github', 'anysearch'],
    settings: {},
  });
  ok(
    order.every((id) => ACTIVE_SEARCH_PROVIDER_IDS.includes(id)),
    'search routing returned a retired provider',
  );
  equal(new Set(order).size, order.length, 'search routing returned a duplicate provider');
});

await runChecks(asEntries(), { skip: true, failure: 'property' });
