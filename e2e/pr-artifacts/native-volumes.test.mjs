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

test('Markdown volumes include headers, blank lines and a linked index within the accepted byte budget', () => {
  const pageBytes = 32_768;
  const s = { local: true, base: 'a'.repeat(40), sha: 'b'.repeat(40), pageBytes };
  const tight = '中'.repeat(10_912) + '\n' + '示例尾文'.repeat(120);
  for (const body of [tight, 'first\n' + '\n'.repeat(37_000) + 'end']) {
    const result = volumes(s, body, {});
    const pages = result.supplements;
    assert.ok(pages.length > 1);
    assert.ok(pages.every((page) => Buffer.byteLength(page.body) <= pageBytes));
    assert.equal(pages.map((page) => page.body.split(s.sha + '\n\n')[1]).join(''), body);
  }
});

test('each oversized table of contents is itself paginated without losing a single link', () => {
  const pageBytes = 32_768;
  const s = { repo: 'example/repository', number: 42, runId: 123, attempt: 2, base: 'a'.repeat(40), sha: 'b'.repeat(40), pageBytes };
  const source = '记录🌐'.repeat(1_700_000) + 'LAST';
  for (const local of [false, true]) {
    const output = volumes({ ...s, local }, source, {});
    const records = output.supplements;
    const bodies = [];
    for (const part of records) {
      bodies.push(part.body);
      if (!local) output.bindSummary(part.index, part.index + 8000);
    }
    const summary = output.summary;
    assert.ok(Buffer.byteLength(summary) <= pageBytes);
    assert.ok(bodies.every((page) => Buffer.byteLength(page) <= pageBytes));
    const links = [summary, ...bodies].flatMap((page) =>
      Array.from(page.matchAll(/^- \[Review Summary (\d+)\]\(([^)]+)\)/gmu), (match) => [Number(match[1]), match[2]]),
    );
    assert.equal(links.length, records.length);
    for (const [offset, [number, target]] of links.sort(([a], [b]) => a - b).entries()) {
      assert.equal(number, offset + 2);
      assert.equal(
        target,
        local ? 'review-summary-' + number + '.md' : 'https://github.com/example/repository/pull/42/artifacts/' + (8000 + number),
      );
    }
    const payloads = bodies.map((page) => page.split(s.sha + '\n\n')[1]);
    assert.ok(payloads.some((content) => content.startsWith('## 分卷目录')));
    assert.ok(payloads.filter((content) => !content.startsWith('## 分卷目录')).join('') === source);
  }
});

test('oversized inputs are divided before allocating escaped HTML for the entire change', () => {
  const text = '🧪中文'.repeat(1_000);
  const render = (value) => {
    assert.ok(Buffer.byteLength(value) <= 512);
    return shell(value);
  };
  const pages = splitPages(
    [text],
    (items) => render(items.join('')),
    (entry) => textPages(entry, render, 512),
    undefined,
    512,
    (entry) => Buffer.byteLength(entry),
  );
  assert.ok(pages.map((part) => part.body.split('<main>')[1].split('</main>')[0]).join('') === text);
});

test('a long first record does not force every following line onto its own page', () => {
  const source = ['x'.repeat(1200), ...Array.from({ length: 240 }, (_, i) => String(i).padStart(3, '0'))];
  const frame = 'f'.repeat(700);
  const pages = splitPages(
    source,
    (items) => frame + items.join(''),
    (item) => textPages(item, (part) => frame + part, 1000),
    undefined,
    1000,
  );
  assert.equal(pages.map((part) => part.body.slice(frame.length)).join(''), source.join(''));
  assert.ok(pages.every(({ body }) => body.length <= 1000));
  assert.ok(pages.length <= 12, String(pages.length));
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
