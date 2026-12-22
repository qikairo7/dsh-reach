import assert from 'node:assert/strict';
import test from 'node:test';
import { textPages, splitPages, volumes, budget } from '../../scripts/pr-artifacts/native-volumes.ts';

const shell = (body) => '<!doctype html><html><head></head><body><main>' + body + '</main></body></html>';

test('single oversized Unicode entry preserves all bytes and never breaks code points', () => {
  const tail = '🧪结束';
  const value = '始' + '🐈汉字'.repeat(270000) + tail;
  const pages = splitPages(
    [value],
    (a) => shell(a.join('')),
    (text) => textPages(text, shell),
  );
  assert.ok(pages.length > 1);
  assert.ok(pages.every((p) => Buffer.byteLength(p.body) <= budget && p.body.isWellFormed()));
  assert.equal(pages.map((p) => p.body.split('<main>')[1].split('</main>')[0]).join(''), value);
  assert.ok(pages.at(-1).body.includes(tail));
});

test('all volumes from two to eleven are linked in reading order', () => {
  const pages = Array.from({ length: 11 }, (_, index) => ({ body: shell('文件第' + (index + 1) + '处') }));
  const output = volumes({ local: true }, '概述', { tour: pages });
  const bodies = [output.tour, ...output.parts.map((part) => part.body)];
  assert.equal(bodies.length, 11);
  for (let i = 1; i <= 11; i++) {
    const file = 'code-tour' + (i === 1 ? '' : '-' + i) + '.html';
    assert.ok(output.summary.includes('](' + file + ')'));
    assert.ok(bodies[i - 1].includes('第 ' + i + ' / 11 卷'));
    if (i > 1) assert.ok(bodies[i - 2].includes('./' + file + '">下一卷'));
    if (i < 11) assert.ok(bodies[i].includes('./' + file + '">上一卷'));
  }
});

test('the summary index keeps direct links to both Markdown and HTML volumes', () => {
  const s = { local: true, base: 'a'.repeat(40), sha: 'b'.repeat(40) };
  const body = '完整'.repeat(350000);
  const output = volumes(s, body, { tour: [{ body: shell('one') }, { body: shell('two') }] });
  assert.ok(output.summary.includes('](review-summary-2.md)'));
  assert.ok(output.summary.includes('](code-tour.html)'));
  assert.ok(output.summary.includes('](code-tour-2.html)'));
  const text = output.supplements.map((part) => part.body.split(s.sha + '\n\n')[1]).join('');
  assert.ok(text === body);
  assert.ok(output.supplements.every((part) => Buffer.byteLength(part.body) <= 2 * 1024 * 1024));
});

test('long lists keep every row in order', () => {
  const source = Array.from({ length: 5201 }, (_, i) => String(i) + '详细'.repeat(80));
  const pages = splitPages(
    source,
    (items) => items.join('\n'),
    () => assert.fail('all rows fit'),
  );
  assert.deepEqual(
    pages.flatMap((p) => p.body.split('\n')),
    source,
  );
  assert.ok(pages.every((p) => Buffer.byteLength(p.body) <= budget));
});
