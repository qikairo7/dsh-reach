#!/usr/bin/env node

import * as fc from 'fast-check';

import { cleanMarkdown, htmlToText } from '../src/clean.ts';
import { BLOCKED_IPV4_RANGES, assertPublicHttpUrl, assertPublicLiteralHost, isPrivateAddress } from '../src/host.ts';
import { normalizeUrl } from '../src/quality.ts';
import { parseQuerySyntax } from '../src/query.ts';
import { SETTINGS_SPEC, resolveSettings } from '../src/settings.ts';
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
