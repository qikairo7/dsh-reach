#!/usr/bin/env node

import * as fc from 'fast-check';

import { cleanMarkdown, htmlToText } from '../src/clean.ts';
import { BLOCKED_IPV4_RANGES, assertPublicHttpUrl, assertPublicLiteralHost, isPrivateAddress } from '../src/host.ts';
import { fastOrder } from '../src/intent.ts';
import { mapBingSearch, unwrapBingUrl } from '../src/providers/bing.ts';
import { normalizeUrl } from '../src/quality.ts';
import { parseQuerySyntax } from '../src/query.ts';
import { SETTINGS_SPEC, resolveSettings } from '../src/settings.ts';
import { renderSubtitles } from '../src/tools/bili/subtitles.ts';
import { GraphQLOperation } from '../src/tools/x/graphql.ts';
import { searchTweets } from '../src/tools/x/search.ts';
import { ClientTransaction, transaction } from '../src/tools/x/transaction.ts';
import { loadPlatformModule } from '../src/tools/xhs/vm.ts';
import { fencedBlocks, fencedLines } from './helpers/fences.mjs';
import { equal, ok, same, Skipped } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });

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
      'site:x.com',
      'site:www.x.com',
      'site:notx.com',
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
    fc.property(fc.integer({ min: 0, max: 0xffffffff }), (value) => isPrivateAddress(ipv4Of(value)) === insideBlockedRange(value)),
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

invariant('C330', async () => {
  const frameRow = fc.array(fc.integer({ min: 0, max: 255 }), { minLength: 14, maxLength: 14 });
  const hexOf = (values) => values.map((value) => Math.round(value).toString(16)).join('');
  await fc.assert(
    fc.property(frameRow, fc.double({ min: 0, max: 1, noNaN: true }), (row, at) => {
      const payload = ClientTransaction.animate(row, at);
      return /^[0-9a-f]+$/u.test(payload) && payload === ClientTransaction.animate(row, at);
    }),
  );
  await fc.assert(
    fc.property(frameRow, (row) => {
      const from = hexOf(row.slice(0, 3));
      const to = hexOf(row.slice(3, 6));
      return ClientTransaction.animate(row, 0).startsWith(from) && ClientTransaction.animate(row, 1).startsWith(to);
    }),
  );
  const material = transaction();
  ok(/^[0-9a-f]+$/u.test(material.animationKey), 'the animation key must be a hex payload');
  const signed = material.generate('GET', '/i/api/graphql/x', 1_700_000_000, 7);
  equal(signed, material.generate('GET', '/i/api/graphql/x', 1_700_000_000, 7), 'the same inputs must sign the same payload');
  ok(/^[A-Za-z0-9+/]+$/u.test(signed), 'the signature must be base64 without padding');
});

invariant('C331', async () => {
  const entries = [
    { entryId: 'tweet-1', content: { itemContent: { tweet_results: { result: { rest_id: '1', legacy: { full_text: 'hello' } } } } } },
    { entryId: 'cursor-bottom-1', content: { cursorType: 'Bottom', value: 'next-cursor' } },
  ];
  const calls = [];
  const client = {
    graphqlPostQuery: async (operation, variables, options) => {
      calls.push({ operation, variables, options });
      return { data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries }] } } } } };
    },
  };
  const latest = await searchTweets(client, { query: 'quiet harbor', sort: 'latest' });
  equal(calls[0].variables.product, 'Latest', 'the latest sort must map to the Latest product');
  equal(calls[0].variables.querySource, 'typed_query', 'the search must declare a typed query source');
  equal(new URL(String(calls[0].options.referer)).searchParams.get('q'), 'quiet harbor', 'the referer must carry the query');
  equal(latest.results.length, 1, 'one tweet entry must normalize into one result');
  equal(latest.cursor, 'next-cursor', 'the bottom cursor must come back');
  await searchTweets(client, { query: 'quiet harbor', sort: 'bogus' });
  equal(calls[1].variables.product, 'Top', 'an unknown sort must fall back to the Top product');
  const looping = await searchTweets(client, { query: 'quiet harbor', cursor: 'next-cursor' });
  equal(looping.cursor, null, 'a cursor equal to the one asked for must not be followed again');
});

invariant('C332', () => {
  const search = new GraphQLOperation('SearchTimeline');
  equal(search.fieldToggles(), null, 'SearchTimeline must keep the browser field-toggle list');
  const fallback = GraphQLOperation.prototype.fieldToggles.call({ name: 'OtherTimeline', meta: search.meta });
  ok(fallback !== null && typeof fallback === 'object', 'an operation outside the browser list must still get field toggles');
  same(Object.keys(fallback).sort(), [...search.meta.fieldToggles].sort(), 'every declared toggle must be present');
  ok(
    Object.values(fallback).every((value) => typeof value === 'boolean'),
    'every toggle must fall back to a boolean',
  );
});

invariant('C333', async () => {
  const bingHref = (url) => {
    const encoded = Buffer.from(url, 'utf8').toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
    return `https://www.bing.com/ck/a?u=a1${encoded}`;
  };
  const direct = 'https://example.com/page';
  await fc.assert(fc.property(fc.webUrl(), (url) => unwrapBingUrl(bingHref(url)) === url));
  equal(unwrapBingUrl(bingHref(direct)), direct, 'an a1-prefixed redirect must unwrap to its target');
  for (const href of [direct, 'https://www.bing.com/other', 'https://www.bing.com/ck/a', 'https://www.bing.com/ck/a?u=a1!!', undefined]) {
    equal(unwrapBingUrl(href), href, `"${String(href)}" must be handed back untouched`);
  }
  const serp = [
    '<li class="b_algo"><h2><a href="https://example.com/one">One</a></h2><p>quiet harbor news</p></li>',
    '<li class="b_algo"><h2><a href="https://example.com/one">Again</a></h2><p>duplicate</p></li>',
    '<li class="b_algo"><h2><a href="https://example.com/two">Two</a></h2><p>quiet harbor report</p><ul><li>nested</li></ul></li>',
  ].join('');
  const mapped = mapBingSearch(serp, 'quiet harbor').sources.map((source) => source.url);
  same(mapped, ['https://example.com/one', 'https://example.com/two'], 'a duplicate URL must be dropped');
  const unclosed = '<li class="b_algo"><h2><a href="https://example.com/three">Three</a></h2><p>quiet harbor</p>';
  same(
    mapBingSearch(unclosed, 'quiet harbor').sources.map((source) => source.url),
    ['https://example.com/three'],
    'an unclosed block must still be mapped',
  );
  same(mapBingSearch(serp, '天气预报').sources, [], 'a Chinese query with no overlapping titles must return nothing');
});

invariant('C334', () => {
  const direct = { intentRouting: false, chineseSearchOrder: ['bing'], defaultSearchOrder: ['bing', 'tavily'] };
  same(
    fastOrder('github.com/acme/tools', direct, 'general'),
    ['github', 'bing', 'tavily'],
    'a direct GitHub query must move github to the front',
  );
  same(fastOrder('quiet harbor', direct, 'general'), ['bing', 'tavily'], 'a query without a GitHub target must keep the configured order');
  const routed = fastOrder('github repo error', { ...direct, intentRouting: true }, 'technical');
  equal(routed[0], 'github', 'the routed order must also start with github');
  equal(routed.filter((name) => name === 'github').length, 1, 'github must not be duplicated when the role order already holds it');
  const lines = Array.from({ length: 60 }, (_, index) => ({ from: index, to: index + 1, content: '内容'.repeat(5) }));
  const track = { lan: 'zh-CN', name: '中文', url: 'https://acme.example/srt', lines };
  const rendered = renderSubtitles([track], 160);
  ok(rendered.includes('已截断于 160 字'), 'a long subtitle track must be cut with a marker');
  ok(rendered.split('\n').length < lines.length, 'the cut must drop the lines past the limit');
  same(renderSubtitles([{ ...track, lines: [] }], 160), '', 'a track with no usable lines must render nothing');
});

invariant('C335', () => {
  const signer = loadPlatformModule('sign.js');
  let message = '';
  try {
    signer.runDsfProgram('__$c program', [1, 2, 3]);
  } catch (error) {
    message = String(error.message);
  }
  equal(message, '签名的隔离上下文不执行服务端下发的程序', 'the sandbox must refuse to run a server-issued program');
});

invariant('C493', async () => {
  const inherited = fc.constantFrom(
    'toString',
    'constructor',
    'hasOwnProperty',
    'valueOf',
    'toLocaleString',
    'isPrototypeOf',
    'propertyIsEnumerable',
    '__proto__',
  );
  await fc.assert(
    fc.asyncProperty(inherited, async (sort) => {
      const calls = [];
      const client = {
        graphqlPostQuery: async (operation, variables, options) => {
          calls.push({ variables, options });
          return { data: {} };
        },
      };
      const result = await searchTweets(client, { query: 'quiet harbor', sort });
      equal(calls[0].variables.product, 'Top', 'an inherited property name must fall back to the Top product');
      equal(calls[0].variables.rawQuery, 'quiet harbor', 'the query must still reach rawQuery verbatim');
      equal(result.results.length, 0, 'the empty timeline must normalize into no results');
    }),
  );
});

let passed = 0;
let failed = 0;
let skipped = 0;
for (const { id, body } of CASES) {
  try {
    await body();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    if (error instanceof Skipped) {
      skipped += 1;
      console.log(`${id} SKIP: ${error.message}`);
      continue;
    }
    failed += 1;
    const details = String(error?.message ?? error)
      .split('\n')
      .filter((line) => line.startsWith('Property failed') || line.startsWith('Counterexample:'))
      .join(' | ');
    console.log(`${id} FAIL: ${details.length > 0 ? details : String(error?.message ?? error)}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
