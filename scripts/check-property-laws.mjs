#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { SyntaxKind } from 'typescript/unstable/ast';

import { cleanMarkdown, htmlToText } from '../src/clean.ts';
import { BLOCKED_IPV4_RANGES, assertPublicHttpUrl, assertPublicLiteralHost, isPrivateAddress } from '../src/host.ts';
import { fastOrder } from '../src/intent.ts';
import { mapBingSearch, unwrapBingUrl } from '../src/providers/bing.ts';
import { normalizeUrl } from '../src/quality.ts';
import { parseQuerySyntax } from '../src/query.ts';
import { SETTINGS_SPEC, resolveSettings } from '../src/settings.ts';
import { clock } from '../src/tools/bili/normalize.ts';
import { renderSubtitles } from '../src/tools/bili/subtitles.ts';
import { GraphQLOperation } from '../src/tools/x/graphql.ts';
import { searchTweets } from '../src/tools/x/search.ts';
import { ClientTransaction, transaction } from '../src/tools/x/transaction.ts';
import { SANDBOX_LOAD_TIMEOUT_MS, evalInSandbox, loadPlatformModule } from '../src/tools/xhs/vm.ts';
import { fencedBlocks, fencedLines } from './helpers/fences.mjs';
import { closingOf, equal, lineOf, lineStarts, ok, same, scanTokens, Skipped, TRIVIA_KINDS } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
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
  const paths = fc.webUrl().map((url) => new URL(url).pathname);
  await fc.assert(
    fc.property(
      fc.constantFrom('GET', 'POST'),
      paths,
      fc.integer({ min: 0, max: 4_294_967_295 }),
      fc.integer({ min: 0, max: 255 }),
      (method, path, timeNow, randomByte) => {
        const first = material.generate(method, path, timeNow, randomByte);
        const decoded = Buffer.from(first, 'base64');
        const later = Buffer.from(material.generate(method, path, (timeNow + 1) & 0xffffffff, randomByte), 'base64');
        const digestAt = 1 + material.keyBytes.length + 4;
        equal(decoded[0], randomByte, 'the explicit random byte must lead the decoded payload');
        equal(decoded[1], material.keyBytes[0] ^ randomByte, 'the key must be masked with the random byte');
        equal(decoded.length, material.keyBytes.length + 22, 'the payload must be key, time, digest and the extra byte');
        ok(
          !later.slice(digestAt, digestAt + 16).equals(decoded.slice(digestAt, digestAt + 16)),
          'the digest must still cover the signing time',
        );
      },
    ),
  );
});

invariant('C538', () => {
  const material = transaction();
  const row = material.frameRows()[material.keyBytes[material.indices[0]] % 16];
  const fallback = ClientTransaction.animate(row, NaN);
  ok(/^[0-9a-f]+$/u.test(fallback), 'a NaN target time must reach the binary-search fallback and still yield a hex payload');
  equal(ClientTransaction.animate(row, NaN), fallback, 'the NaN fallback must stay deterministic');
  const wild = new ClientTransaction(material.key, material.frames, [0, 999]);
  ok(/^[0-9a-f]+$/u.test(wild.animationKey), 'an out-of-range material index must turn into NaN frame time and reach the same fallback');
  return 'the cubicValue fallback return is reachable through a NaN target time and an out-of-range material index';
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
  const queryArb = fc
    .array(fc.constantFrom('quiet', 'harbor', 'storm', 'morning', '类型', '测试'), { minLength: 1, maxLength: 4 })
    .map((words) => words.join(' '));
  const sortArb = fc.oneof(
    fc.constantFrom('general', 'latest', 'top', 'bogus'),
    fc.stringMatching(/[a-z]{1,8}/u).filter((sort) => sort !== 'latest'),
  );
  const cursorArb = fc.option(fc.constantFrom('c1', 'c2', 'c3'), { nil: undefined });
  const entryArb = fc.oneof(
    fc.record({
      kind: fc.constant('tweet'),
      restId: fc.integer({ min: 1, max: 9_999_999 }).map((value) => String(value)),
      text: fc.string({ maxLength: 60 }),
    }),
    fc.record({ kind: fc.constant('cursor'), value: fc.constantFrom('c1', 'c2', 'c3') }),
  );
  const lineOf = (entry, index) =>
    entry.kind === 'tweet'
      ? {
          entryId: `tweet-${index}`,
          content: { itemContent: { tweet_results: { result: { rest_id: entry.restId, legacy: { full_text: entry.text } } } } },
        }
      : { entryId: `cursor-bottom-${index}`, content: { cursorType: 'Bottom', value: entry.value } };
  await fc.assert(
    fc.asyncProperty(queryArb, sortArb, cursorArb, fc.array(entryArb, { maxLength: 6 }), async (query, sort, cursor, generated) => {
      const timeline = {
        data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries: generated.map(lineOf) }] } } } },
      };
      const calls = [];
      const client = {
        graphqlPostQuery: async (operation, variables, options) => {
          calls.push({ operation, variables, options });
          return timeline;
        },
      };
      const result = await searchTweets(client, { query, sort, cursor });
      equal(calls[0].variables.product, sort === 'latest' ? 'Latest' : 'Top', 'the sort must map through the product table');
      equal(calls[0].variables.rawQuery, query, 'the query must reach rawQuery verbatim');
      equal(calls[0].variables.querySource, 'typed_query', 'the search must declare a typed query source');
      equal(calls[0].variables.cursor, cursor, 'the requested cursor must be forwarded when present');
      equal(calls[0].variables.count, 20, 'the default count must be forwarded');
      equal(new URL(String(calls[0].options.referer)).searchParams.get('q'), query, 'the referer must carry the query');
      const tweets = generated.filter((entry) => entry.kind === 'tweet');
      same(
        result.results.map((tweet) => tweet.id),
        tweets.map((entry) => entry.restId),
        'tweet entries must normalize in order with their rest ids',
      );
      same(
        result.results.map((tweet) => tweet.text),
        tweets.map((entry) => (entry.text === '' ? null : entry.text)),
        'tweet text must come from full_text, empty normalizing to null',
      );
      const bottom = generated.find((entry) => entry.kind === 'cursor');
      equal(
        result.cursor,
        bottom !== undefined && bottom.value !== cursor ? bottom.value : null,
        'the bottom cursor must come back unless it was the one asked for',
      );
    }),
  );
});

invariant('C332', async () => {
  const search = new GraphQLOperation('SearchTimeline');
  equal(search.fieldToggles(), null, 'SearchTimeline must keep the browser field-toggle list');
  const fallback = GraphQLOperation.prototype.fieldToggles.call({ name: 'OtherTimeline', meta: search.meta });
  ok(fallback !== null && typeof fallback === 'object', 'an operation outside the browser list must still get field toggles');
  same(Object.keys(fallback).sort(), [...search.meta.fieldToggles].sort(), 'every declared toggle must be present');
  ok(
    Object.values(fallback).every((value) => typeof value === 'boolean'),
    'every toggle must fall back to a boolean',
  );
  const registry = JSON.parse(await readFile(new URL('../src/tools/x/static/graphql.json', import.meta.url), 'utf8'));
  const missing = 'gate_probe_toggle_not_in_defaults';
  ok(registry.featureDefaults[missing] === undefined, 'the probe key must stay outside featureDefaults for the fallback to have a sample');
  const toggleKeys = [...new Set(search.meta.fieldToggles)];
  await fc.assert(
    fc.property(fc.array(fc.constantFrom(...toggleKeys), { maxLength: 12 }), (keys) => {
      const unique = [...new Set([...keys, missing])];
      const fallback = GraphQLOperation.prototype.fieldToggles.call({ name: 'OtherTimeline', meta: { fieldToggles: unique } });
      same(
        fallback,
        Object.fromEntries(unique.map((key) => [key, registry.featureDefaults[key] ?? false])),
        'the fallback must map declared toggles through the registry defaults and default unknown keys to false',
      );
    }),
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
  const blockOf = (url, text) => `<li class="b_algo"><h2><a href="${url}">${text}</a></h2><p>${text}</p></li>`;
  await fc.assert(
    fc.property(
      fc.webUrl().filter((url) => !/bing\.com\/ck\/a/iu.test(url)),
      (url) => {
        equal(unwrapBingUrl(url), url, 'a plain url must be handed back untouched');
      },
    ),
  );
  await fc.assert(
    fc.property(fc.array(fc.webUrl(), { minLength: 3, maxLength: 3 }), fc.array(fc.nat(2), { maxLength: 8 }), (pool, picks) => {
      const blocks = picks
        .map((pick) => `<li class="b_algo"><h2><a href="${pool[pick]}">quiet harbor guide</a></h2><p>quiet harbor news</p></li>`)
        .join('');
      const mapped = mapBingSearch(blocks, 'quiet harbor').sources.map((source) => source.url);
      const expected = [];
      const seen = new Set();
      for (const pick of picks) {
        if (!seen.has(pool[pick])) {
          seen.add(pool[pick]);
          expected.push(pool[pick]);
        }
      }
      same(mapped, expected, 'sources must be the first occurrence of each distinct url, in order');
    }),
  );
  await fc.assert(
    fc.property(
      fc.array(
        fc.webUrl().filter((url) => !url.includes('"') && !url.includes('<') && !url.includes('>')),
        { maxLength: 3 },
      ),
      (urls) => {
        const tail = 'https://tail.example/unclosed';
        const html = `${urls.map((url) => blockOf(url, 'quiet harbor guide')).join('')}${blockOf(tail, 'quiet harbor tail').replace('</li>', '')}`;
        same(
          mapBingSearch(html, 'quiet harbor').sources.map((source) => source.url),
          [...new Set(urls), tail],
          'a block left unclosed at the end must still be mapped',
        );
      },
    ),
  );
});

invariant('C334', async () => {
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
  const providerOrderArb = fc.array(fc.constantFrom('bing', 'tavily', 'keenable', 'exa'), { maxLength: 4 });
  const slugWord = fc.nat(100).map((n) => `w${n}`);
  await fc.assert(
    fc.property(
      fc.tuple(slugWord, slugWord).map(([owner, repo]) => `${owner}/${repo}`),
      providerOrderArb,
      (slug, order) => {
        const settings = { intentRouting: false, chineseSearchOrder: ['bing'], defaultSearchOrder: order };
        same(
          [...fastOrder(slug, settings, 'general')],
          ['github', ...order.filter((id) => id !== 'github')],
          'a repo-slug query must move github to the front',
        );
      },
    ),
  );
  const lineArb = fc.record({
    from: fc.nat(86_400),
    to: fc.nat(86_400),
    content: fc
      .string({ maxLength: 40 })
      .filter((content) => !content.includes('截断') && !content.includes('\n') && !content.includes('\r')),
  });
  const rowOf = (line) => `[${clock(line.from)}] ${line.content}`;
  await fc.assert(
    fc.property(fc.array(lineArb, { minLength: 1, maxLength: 12 }), fc.integer({ min: 24, max: 220 }), (lines, maxChars) => {
      const track = { lan: 'en', name: 'track', url: 'https://acme.example/srt', lines };
      const header = '【字幕】可选：track（正文用 track）';
      const rows = lines.map(rowOf);
      let used = header.length;
      let kept = 0;
      for (const row of rows) {
        if (used + row.length + 1 > maxChars) break;
        used += row.length + 1;
        kept += 1;
      }
      const renderedRows = renderSubtitles([track], maxChars).split('\n');
      const cut = renderedRows.at(-1).includes('已截断于');
      const body = cut ? renderedRows.slice(1, -1) : renderedRows.slice(1);
      same(body, rows.slice(0, kept), 'the cut render must keep exactly the greedy prefix of independently computed rows');
      equal(cut, kept < lines.length, 'the marker must appear exactly when a line was dropped');
      equal(renderedRows[0], header, 'the header must be composed from the track name');
      if (cut) equal(renderedRows.at(-1), `（字幕过长，已截断于 ${maxChars} 字）`, 'the cut marker must name the budget');
    }),
    { numRuns: 600 },
  );
  const boundaryTrack = { lan: 'en', name: 'track', url: 'https://acme.example/srt', lines: [{ from: 0, to: 1, content: 'x' }] };
  const boundaryHeader = '【字幕】可选：track（正文用 track）';
  const boundaryRow = '[00:00] x';
  const fit = boundaryHeader.length + boundaryRow.length + 1;
  same(
    renderSubtitles([boundaryTrack], fit).split('\n'),
    [boundaryHeader, boundaryRow],
    'a row that exactly fills the budget must survive the strict boundary check',
  );
  ok(
    renderSubtitles([boundaryTrack], fit - 1)
      .split('\n')
      .at(-1)
      .includes('已截断于'),
    'one character less must cut the same row',
  );
});

invariant('C525', () => {
  ok(
    SANDBOX_LOAD_TIMEOUT_MS >= 8000,
    `the sandbox load budget must stay at 8000 ms or above: twice the instrumented first-load tail measured up to 3894 ms under NODE_V8_COVERAGE, and the old 1000 ms budget is the flake root`,
  );
  const source = readFileSync(new URL('../src/tools/xhs/vm.ts', import.meta.url), 'utf8');
  ok(
    /(timeout: *SANDBOX_LOAD_TIMEOUT_MS|= *SANDBOX_LOAD_TIMEOUT_MS)/u.test(source),
    'the sandbox call site must pass the exported budget constant, directly or through an alias, not a numeric literal',
  );
  const started = Date.now();
  const outcome = evalInSandbox(`const start = Date.now(); while (Date.now() - start < 1500) {} 'survived'`, 'gate-budget-probe.js');
  equal(
    outcome,
    'survived',
    'a script that busy-waits 1500 ms must finish inside the sandbox budget instead of tripping the old 1000 ms timeout',
  );
  ok(Date.now() - started >= 1500, 'the busy-wait must actually run its full duration inside the budget');
  const signer = loadPlatformModule('sign.js');
  equal(typeof signer.signFull, 'function', 'the first load must land a usable signFull export');
  equal(typeof loadPlatformModule('b1.js').generateB1, 'function', 'the first load must land a usable generateB1 export');
});

const SANDBOX_CHOKEPOINT = 'runInContext';
const SANDBOX_FILE = 'src/tools/xhs/vm.ts';

function chokepointTokens(text) {
  return scanTokens(text)
    .filter((token) => !TRIVIA_KINDS.has(token.kind))
    .map((token) => ({ kind: token.kind, start: token.start, end: token.end, word: text.slice(token.start, token.end) }));
}

function bodySpanOf(tokens, name) {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.Identifier || token.word !== name) continue;
    if (tokens[index + 1]?.kind !== SyntaxKind.OpenParenToken) continue;
    if (tokens[index - 1]?.word !== 'function' && tokens[index - 1]?.word !== 'async') continue;
    const params = closingOf(tokens, index + 1);
    if (params < 0) continue;
    let open = params + 1;
    while (open < tokens.length && tokens[open].kind !== SyntaxKind.OpenBraceToken) {
      if (tokens[open].kind === SyntaxKind.SemicolonToken) break;
      open += 1;
    }
    if (tokens[open]?.kind !== SyntaxKind.OpenBraceToken) continue;
    const close = closingOf(tokens, open);
    if (close > 0) return { start: tokens[open].start, end: tokens[close].end };
  }
  return null;
}

function sandboxChokepointProblems(file, text) {
  const tokens = chokepointTokens(text);
  const span = file === SANDBOX_FILE ? bodySpanOf(tokens, 'evalInSandbox') : null;
  const starts = lineStarts(text);
  const problems = [];
  for (const token of tokens) {
    if (!token.word.includes(SANDBOX_CHOKEPOINT)) continue;
    if (span !== null && token.start >= span.start && token.end <= span.end) continue;
    problems.push(`${file}:${lineOf(starts, token.start)} ${SANDBOX_CHOKEPOINT} outside the evalInSandbox body`);
  }
  return problems;
}

async function sandboxChokepointProblemsInSrc() {
  const entries = await readdir(join(ROOT, 'src'), { withFileTypes: true, recursive: true });
  const problems = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const file = relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    problems.push(...sandboxChokepointProblems(file, await readFile(join(ROOT, file), 'utf8')));
  }
  return problems;
}

const SANDBOX_CHOKEPOINT_CORPUS = [
  [
    'the sanctioned call inside evalInSandbox',
    SANDBOX_FILE,
    'export function evalInSandbox(source, filename) {\n  return vm.runInContext(source, ctx, { filename });\n}\n',
    0,
  ],
  [
    'a second inline call in another function',
    SANDBOX_FILE,
    'export function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\nfunction loadScript(file) {\n  return vm.runInContext(file, ctx);\n}\n',
    1,
  ],
  [
    'an alias import',
    SANDBOX_FILE,
    "import { runInContext as run } from 'node:vm';\nexport function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\n",
    1,
  ],
  [
    'a computed member access',
    SANDBOX_FILE,
    "export function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\nfunction loadScript(file) {\n  return vm['runInContext'](file, ctx);\n}\n",
    1,
  ],
  ['a template member access', SANDBOX_FILE, 'function loadScript(file) {\n  return vm[`runInContext`](file, ctx);\n}\n', 1],
  [
    'the vm object handed to a helper that calls it',
    SANDBOX_FILE,
    'function callOutside(target, source) {\n  return target.runInContext(source, ctx);\n}\nexport function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\n',
    1,
  ],
  [
    'a bare string naming the call',
    SANDBOX_FILE,
    "const name = 'runInContext';\nexport function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\n",
    1,
  ],
  [
    'a file that declares no evalInSandbox',
    'src/tools/xhs/load.ts',
    'export function loadScript(file) {\n  return vm.runInContext(file, ctx);\n}\n',
    1,
  ],
  [
    'a comment mention',
    SANDBOX_FILE,
    '// vm.runInContext stays inside evalInSandbox\nexport function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\n',
    0,
  ],
  [
    'a same-name declaration in another file',
    'src/tools/xhs/load.ts',
    'export function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\n',
    1,
  ],
  [
    'an async same-name declaration in another file',
    'src/tools/xhs/load.ts',
    'export async function evalInSandbox(source: string) {\n  const ctx = vm.createContext({});\n  return vm.runInContext(source, ctx);\n}\n',
    1,
  ],
  ['an empty shell followed by a bare block', SANDBOX_FILE, 'export function evalInSandbox() {}\n{\n  vm.runInContext("1", ctx);\n}\n', 1],
  [
    'a real body followed by a bare block',
    SANDBOX_FILE,
    'export function evalInSandbox(source) {\n  return vm.runInContext(source, ctx);\n}\n{\n  vm.runInContext("1", ctx);\n  vm.runInContext("2", ctx);\n}\n',
    2,
  ],
];

invariant('C543', async () => {
  for (const [label, file, text, expected] of SANDBOX_CHOKEPOINT_CORPUS) {
    const problems = sandboxChokepointProblems(file, text);
    if (problems.length !== expected) {
      throw new Error(`${label}: expected ${expected} hit(s), got ${problems.length} (${problems.join(' | ')})`);
    }
  }
  const problems = await sandboxChokepointProblemsInSrc();
  if (problems.length > 0) throw new Error(`${SANDBOX_CHOKEPOINT} outside the evalInSandbox body: ${problems.join(' | ')}`);
});

invariant('C335', async () => {
  const signer = loadPlatformModule('sign.js');
  let message = '';
  try {
    signer.runDsfProgram('__$c program', [1, 2, 3]);
  } catch (error) {
    message = String(error.message);
  }
  equal(message, '签名的隔离上下文不执行服务端下发的程序', 'the sandbox must refuse to run a server-issued program');
  await fc.assert(
    fc.property(
      fc.string({ maxLength: 60 }),
      fc.constantFrom('__$c', '_dsf'),
      fc.array(fc.integer({ min: 0, max: 255 }), { maxLength: 8 }),
      (program, marker, input) => {
        try {
          signer.runDsfProgram(`${program}${marker}${program}`, input);
          return false;
        } catch (error) {
          return String(error.message) === '签名的隔离上下文不执行服务端下发的程序';
        }
      },
    ),
  );
  await fc.assert(
    fc.property(
      fc.string({ maxLength: 60 }).filter((program) => !program.includes('__$c') && !program.includes('_dsf')),
      (program) => {
        try {
          signer.runDsfProgram(program, [1, 2, 3]);
          return false;
        } catch (error) {
          return String(error.message) === 'Creator DS program is missing or invalid';
        }
      },
    ),
  );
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
