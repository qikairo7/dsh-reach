import test from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../contracts/helpers/legacy-pr-artifacts.mjs';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const PAGE_LIMIT = 450 * 1024;
const TRUNCATION_MARKER = '[截断：省略部分差异]';

function file(overrides = {}) {
  return {
    filename: 'src/long.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1,2 +1,2 @@\n-old value\n+new value\n unchanged',
    ...overrides,
  };
}

function fixture(overrides = {}) {
  return {
    repo: 'acme/dsh-reach',
    number: 43,
    sha: SHA,
    base: BASE,
    files: [file()],
    total: 1,
    runId: 9001,
    attempt: 2,
    ...overrides,
  };
}

function extractData(html) {
  const match = /<script type="application\/json" id="render-data">([\s\S]*?)<\/script>/u.exec(html);
  assert.ok(match, 'missing render-data JSON');
  return JSON.parse(match[1]);
}

function decodePatch(item) {
  return Buffer.from(item.patchEncoded, 'base64').toString('utf8');
}

function patchOfLength(length) {
  const prefix = '@@ -1 +1 @@\n+';
  return `${prefix}${'x'.repeat(length - prefix.length)}`;
}

function longPatch() {
  const lines = ['@@ -1,240 +1,240 @@'];
  for (let index = 0; index < 80; index += 1) {
    lines.push(` context before ${String(index).padStart(3, '0')} ${'a'.repeat(36)}`);
  }
  lines.push(' OMITTED_FILLER_SENTINEL');
  for (let index = 0; index < 40; index += 1) {
    lines.push(` context middle ${String(index).padStart(3, '0')} ${'b'.repeat(36)}`);
  }
  lines.push('-const passed = false;');
  lines.push('+const motionControlsPresent = rows.length === 4;');
  lines.push("+assert.ok(motionControlsPresent, 'motion controls missing');");
  lines.push('+const normalMotionOk = rows.every((row) => row.duration > 0);');
  lines.push('+const reducedMotionOk = reducedRows.every((row) => row.duration === 0);');
  lines.push('+const passed = motionControlsPresent && normalMotionOk && reducedMotionOk;');
  for (let index = 0; index < 80; index += 1) {
    lines.push(` context after ${String(index).padStart(3, '0')} ${'c'.repeat(36)}`);
  }
  lines.push("+const finalResult = 'TAIL_SENTINEL';");
  return lines.join('\n');
}

function aggregatePatch() {
  const lines = ['@@ -1,200 +1,200 @@'];
  for (let index = 0; index < 120; index += 1) {
    lines.push(` context before ${String(index).padStart(3, '0')} ${'a'.repeat(30)}`);
  }
  lines.push('-const passed = false;');
  lines.push('+const passed = true;');
  for (let index = 0; index < 120; index += 1) {
    lines.push(` context after ${String(index).padStart(3, '0')} ${'b'.repeat(30)}`);
  }
  lines.push("+const finalResult = 'AGGREGATE_TAIL_SENTINEL';");
  return lines.join('\n');
}

function genericScoringPatch() {
  const lines = ['@@ -1,320 +1,320 @@'];
  for (let index = 0; index < 40; index += 1) {
    lines.push(` context before ${String(index).padStart(3, '0')} ${'a'.repeat(36)}`);
  }
  for (let index = 0; index < 8; index += 1) {
    lines.push(`+const verifyFormatMotionNetworkModeQuotaCache${index} = ${index};`);
    lines.push(`+const verifyFormatMotionNetworkModeQuotaCache${index}Value = ${index + 1};`);
    lines.push(' ');
  }
  lines.push('+assert.ok(ready);');
  lines.push('+if (ready) return value;');
  lines.push(' ');
  for (let index = 0; index < 60; index += 1) {
    lines.push(` context after ${String(index).padStart(3, '0')} ${'b'.repeat(36)}`);
  }
  lines.push("+const finalResult = 'GENERIC_TAIL_SENTINEL';");
  return lines.join('\n');
}

test('long single-file patch keeps key changes, tail, explicit truncation, and source links', () => {
  const patch = longPatch();
  assert.ok(patch.length > 6000);
  const { demo, tour } = render(fixture({ files: [file({ patch })] }));
  const data = extractData(demo);
  const item = data.items[0];
  const excerpt = decodePatch(item);
  assert.equal(item.patchTruncated, true);
  assert.equal(item.aggregateTruncated, false);
  assert.equal(item.patchChars, 3000);
  assert.equal(excerpt.length, 3000);
  assert.match(excerpt, /^@@ -1,240 \+1,240 @@/u);
  assert.match(excerpt, /\+const motionControlsPresent = rows\.length === 4;/u);
  assert.match(excerpt, /\+const normalMotionOk = rows\.every\(\(row\) => row\.duration > 0\);/u);
  assert.match(excerpt, /\+const reducedMotionOk = reducedRows\.every\(\(row\) => row\.duration === 0\);/u);
  assert.match(excerpt, /\+const passed = motionControlsPresent && normalMotionOk && reducedMotionOk;/u);
  assert.match(excerpt, /TAIL_SENTINEL/u);
  assert.ok(excerpt.includes(TRUNCATION_MARKER));
  assert.doesNotMatch(excerpt, /OMITTED_FILLER_SENTINEL/u);
  assert.ok(data.warnings.some((warning) => warning.includes('3000') && warning.includes('关键变更') && warning.includes('尾部')));
  const sourcePattern = new RegExp(`https://github\\.com/acme/dsh-reach/blob/${SHA}/src/long\\.ts`, 'u');
  const basePattern = new RegExp(`https://github\\.com/acme/dsh-reach/blob/${BASE}/src/long\\.ts`, 'u');
  for (const html of [demo, tour]) {
    assert.match(html, sourcePattern);
    assert.match(html, basePattern);
    assert.match(html, /data-truncation/u);
    assert.match(html, /已截断/u);
  }
});

test('generic control flow and assertions outrank project words and identifier substrings', () => {
  const { demo } = render(fixture({ files: [file({ patch: genericScoringPatch() })] }));
  const excerpt = decodePatch(extractData(demo).items[0]);
  assert.match(excerpt, /\+assert\.ok\(ready\);/u);
  assert.match(excerpt, /\+if \(ready\) return value;/u);
  assert.doesNotMatch(excerpt, /Cache7/u);
  assert.match(excerpt, /GENERIC_TAIL_SENTINEL/u);
  assert.ok(excerpt.includes(TRUNCATION_MARKER));
});

test('remaining page budget keeps head, key change, tail, and marker within 18000 characters', () => {
  const files = [0, 1, 2, 3, 4].map((index) => file({ filename: `src/full-${index}.ts`, patch: patchOfLength(3000) }));
  files.push(file({ filename: 'src/partial.ts', patch: patchOfLength(2500) }));
  files.push(file({ filename: 'src/last.ts', patch: aggregatePatch() }));
  const { demo } = render(fixture({ files, total: files.length }));
  const data = extractData(demo);
  const last = data.items.at(-1);
  const excerpt = decodePatch(last);
  assert.equal(last.patchTruncated, true);
  assert.equal(last.aggregateTruncated, true);
  assert.equal(excerpt.length, 500);
  assert.match(excerpt, /^@@ -1,200 \+1,200 @@/u);
  assert.match(excerpt, /-const passed = false;/u);
  assert.match(excerpt, /\+const passed = true;/u);
  assert.match(excerpt, /AGGREGATE_TAIL_SENTINEL/u);
  assert.ok(excerpt.includes(TRUNCATION_MARKER));
  assert.equal(
    data.items.reduce((sum, item) => sum + decodePatch(item).length, 0),
    18000,
  );
  assert.ok(data.warnings.some((warning) => warning.includes('18000') && warning.includes('关键变更') && warning.includes('尾部')));
});

test('worst-case long patches stay under page size and escape hostile tails', () => {
  const tail = 'HOSTILE_TAIL</script><svg onload=alert(1)>';
  const files = Array.from({ length: 100 }, (_, index) =>
    file({
      filename: `src/${String(index).padStart(3, '0')}.ts`,
      additions: 50,
      deletions: 0,
      patch: `@@ -1 +1 @@\n+${'z'.repeat(5000)}${tail}`,
    }),
  );
  const { demo, tour } = render(fixture({ files, total: files.length }));
  const data = extractData(demo);
  assert.ok(Buffer.byteLength(demo, 'utf8') < PAGE_LIMIT);
  assert.ok(Buffer.byteLength(tour, 'utf8') < PAGE_LIMIT);
  assert.ok(data.items.reduce((sum, item) => sum + decodePatch(item).length, 0) <= 18000);
  assert.ok(decodePatch(data.items[0]).includes('HOSTILE_TAIL'));
  for (const html of [demo, tour]) {
    assert.doesNotMatch(html, /<svg onload=/iu);
    assert.equal((html.match(/<script\b/giu) ?? []).length, 2);
    assert.equal((html.match(/<\/script>/giu) ?? []).length, 2);
  }
});
