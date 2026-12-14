#!/usr/bin/env node

import { classifyFailure, FAILURE_CLASSES } from '../../src/errors.ts';
import { classifyIntent } from '../../src/intent.ts';
import { detectLanguage } from '../../src/text.ts';
import * as fc from 'fast-check';
import { cleanMarkdown, htmlToText } from '../../src/clean.ts';
import { mergeSearchResults, normalizeSourceUrl } from '../../src/searchResults.ts';
import { BLOCKED_IPV4_RANGES, assertPublicHttpUrl, assertPublicLiteralHost, isPrivateAddress } from '../../src/host.ts';
import { fastOrder, qualityPair } from '../../src/intent.ts';
import { normalizeUrl } from '../../src/quality.ts';
import { parseQuerySyntax } from '../../src/query.ts';
import {
  ACTIVE_FETCH_PROVIDER_IDS,
  ACTIVE_SEARCH_PROVIDER_IDS,
  activeCloudFetchOrder,
  activeFetchOrder,
  searchProviderOrder,
} from '../../src/routingPolicy.ts';
import { SETTINGS_SPEC, resolveSettings } from '../../src/settings.ts';
import { fencedBlocks, fencedLines } from '../../scripts/helpers/fences.mjs';
import { equal, ok, same } from '../../scripts/gates-lib.mjs';
import { runChecks } from './run.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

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
const FIXED_NOW = Date.now();
const TENTH_OF_BASELINE_FLOORS = [
  { id: 'classifyIntent', floor: 200_000, iterations: 200_000, call: () => classifyIntent(QUERY, FIXED_NOW) },
  { id: 'classifyFailure', floor: 1_500_000, iterations: 2_000_000, call: () => classifyFailure({ code: 'WEB_RATE_LIMITED' }) },
  { id: 'detectLanguage', floor: 2_500_000, iterations: 2_000_000, call: () => detectLanguage(QUERY) },
];
const checks = [];

function invariant(id, body) {
  checks.push({ id, body });
}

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

function bestOfFiveRoundsPerSecond(fn, iterations, warmup = 50_000) {
  for (let i = 0; i < warmup; i += 1) fn();
  let best = 0;
  for (let round = 0; round < 5; round += 1) {
    const start = process.hrtime.bigint();
    for (let i = 0; i < iterations; i += 1) fn();
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    best = Math.max(best, iterations / seconds);
  }
  return best;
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

function describeValue(value) {
  try {
    return String(value);
  } catch {
    return '<a value whose String() throws>';
  }
}

invariant('D29b', () => {
  const corpus = [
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
      problems.push(`${describeValue(value)} threw ${String(error.message)}`);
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
  const calls = [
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

invariant('D29d', () => {
  const readings = [];
  const failed = [];
  for (const entry of TENTH_OF_BASELINE_FLOORS) {
    const measured = bestOfFiveRoundsPerSecond(entry.call, entry.iterations);
    readings.push(`${entry.id} ${Math.round(measured)}/s (floor ${entry.floor})`);
    if (!(measured > entry.floor)) failed.push(`${entry.id} at ${Math.round(measured)}/s is under its floor of ${entry.floor}`);
  }
  for (const reading of readings) console.log(`  floor ${reading}`);
  if (failed.length > 0) throw new Error(failed.join('; '));
});

const valueAt = (settings, path) => path.split('.').reduce((node, key) => node?.[key], settings);

function conforming(config) {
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

function valueOfKind(spec) {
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

const ipv4Of = (value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
const ipv4Value = (address) => address.split('.').reduce((total, part) => total * 256 + Number(part), 0);
const insideBlockedRange = (value) =>
  BLOCKED_IPV4_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === (ipv4Value(network) & mask);
  });

invariant('Q03', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 0xffffffff }), async (value) => {
      const address = ipv4Of(value);
      let addresses;
      try {
        addresses = await assertPublicHttpUrl(`http://${address}/`, { env: {}, lookup: async () => [] });
      } catch (error) {
        return insideBlockedRange(value) && error?.code === 'WEB_PRIVATE_URL';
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

function withParsedOperators(query) {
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
        return typeof error?.code === 'string';
      }
    }),
  );
  await fc.assert(
    fc.asyncProperty(fc.webUrl(), async (url) => {
      try {
        const addresses = await assertPublicHttpUrl(url, { env: {}, lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
        return Array.isArray(addresses);
      } catch (error) {
        return typeof error?.code === 'string';
      }
    }),
  );
});

function fenceProblem(source) {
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
      const once = mergeSearchResults([{ sources }]).sources;
      const normalized = once.map((source) => normalizeSourceUrl(source.url));
      if (new Set(normalized).size !== normalized.length) return false;
      same(mergeSearchResults([{ sources: once }]).sources, once, 'deterministic dedupe is not idempotent');
      same(
        once.map((source) => source.title),
        sources.filter((source, index) => normalized.indexOf(normalizeSourceUrl(source.url)) === index).map((source) => source.title),
        'dedupe did not preserve first-occurrence order',
      );
      return normalized.every((url) => normalizeSourceUrl(url) === url);
    }),
  );
  equal(normalizeSourceUrl('https://WWW.Example.com/page/?utm_source=x&spm=1#top'), 'https://example.com/page');
  equal(normalizeSourceUrl('not a url'), 'not a url');
});

invariant('C334', async () => {
  const rows = [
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
    [activeFetchOrder(['github', 'http', 'exa', 'bing'], {}), ['http', 'exa'], 'fetch routing kept retired providers'],
    [activeCloudFetchOrder(['http', 'exa', 'github'], {}), ['exa'], 'cloud fetch routing kept HTTP or a retired provider'],
  ];
  for (const [actual, expected, message] of rows) same(actual, expected, message);
  const order = searchProviderOrder({
    query: 'state of js',
    intent: 'general',
    syntax: {},
    mode: 'auto',
    baseOrder: ['bing', 'exa', 'github', 'anysearch'],
    settings: {},
  });
  ok(
    order.every((id) => ACTIVE_SEARCH_PROVIDER_IDS.includes(id)),
    'search routing returned a retired provider',
  );
  equal(new Set(order).size, order.length, 'search routing returned a duplicate provider');
  ok(ACTIVE_FETCH_PROVIDER_IDS.includes('http'), 'direct HTTP is no longer a retained fetch entry');
});

await runChecks(
  checks.map(({ id, body }) => [id, body]),
  { skip: true, failure: 'property' },
);
