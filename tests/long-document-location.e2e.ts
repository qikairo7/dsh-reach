import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { test } from 'e2e';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { registerTurns } from '../src/turn.ts';

const url = 'https://example.org/api/fs.html';
const chapter =
  '<h3 id="promises">Promises</h3><p>Concurrent writes require caution.</p>' +
  '<h4 id="open">Open</h4><p>' +
  'Details. '.repeat(7000) +
  '</p>' +
  '<h4>Read<span><a class=mark id=readfile href=#readfile>#</a></span></h4><p>Abort a read.</p>' +
  '<h4 id="writefile">Write</h4><p>Abort a write.</p><h3 id="other">Other API</h3>';

const stale = { 'content-type': 'text/html', 'cache-control': 'public, max-age=60', age: '80', etag: 'W/"version-a"' };

function manual(next: (headers: Headers, index: number) => Response | Promise<Response>) {
  const calls: Headers[] = [];
  const turns: unknown[] = [];
  const provider = new HttpFetchProvider({
    settings: () => DEFAULT_SETTINGS,
    lookup: async () => ['203.0.113.42'],
    fetch: async (_, options) => {
      const headers = new Headers(options?.headers);
      return next(headers, calls.push(headers));
    },
  });
  const bus = new Context();
  registerTurns(bus, (_, fields) => turns.push(fields));
  const session = {};
  const event = (type: string, turn: number) => bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
  const read = (suffix: string, signal?: AbortSignal) =>
    bus.waterfall(
      'tools/execute' as never,
      { name: 'web_fetch', agent: { session } } as never,
      (() => provider.fetch({ url: url + suffix }, signal)) as never,
    ) as ReturnType<typeof provider.fetch>;
  event('turn/start', 1);
  return { read, calls, event, turns };
}

test.describe('长手册的定位与续读', { platforms: ['node'], tags: ['smoke', 'fetch'] }, () => {
  test('密集多层目录省略重复地址，深层锚点可以直接续读', async () => {
    const sections = Array.from(
      { length: 360 },
      (_, i) =>
        '<h4 id="item-' +
        i +
        '"><a href="#item-' +
        i +
        '">Reference ' +
        i +
        '</a></h4><p>Evidence ' +
        i +
        '. ' +
        'Details. '.repeat(80) +
        '</p>',
    );
    const html =
      '<h2 id="api"><a href="#api">API</a></h2><h3 id="files"><a href="#files">Files</a></h3>' +
      sections.join('') +
      '<p id="item-41">Duplicate</p>';
    const h = manual(() => new Response(html, { headers: { 'content-type': 'text/html' } }));
    const page = await h.read('');
    assert.ok('sectionKind' in page && page.sectionKind === 'overview');
    const directory = page.body.content;
    assert.ok(directory.length < 15000);
    assert.ok(directory.includes(url + '#api') && directory.includes(url + '#files'));
    assert.ok(!directory.includes('#item-41'));
    const anchor = /Reference 359[^\n#]*(#item-359)/u.exec(directory)?.[1];
    assert.ok(anchor);
    const last = await h.read(anchor);
    assert.ok(last.body.content.includes('Evidence 359.') && !last.body.content.includes('Evidence 358.'));
    assert.equal(h.calls.length, 1);
  });

  test('长手册首次交付带真实链接的目录，末尾小节可直接续读且不重复下载', async () => {
    const entries = Array.from({ length: 90 }, (_, index) => {
      const id = 'section-' + index;
      const heading =
        index % 2
          ? '<h3>Method ' + index + '<span><a id="' + id + '" href="#' + id + '">#</a></span></h3>'
          : '<section id="' + id + '"><h3><a href="#' + id + '">Method ' + index + '</a></h3>';
      return heading + '<p>Fact ' + index + '. ' + 'Reference material. '.repeat(165) + '</p>' + (index % 2 ? '' : '</section>');
    });
    const html =
      '<h1>Reference manual</h1><p>Version 3</p>' +
      entries.join('') +
      '<p id="section-80">Duplicate</p><h3 id="section-90"><a href="/other#section-90">Other</a></h3>' +
      '<section id="unfinished"><h3><a href="#unfinished">Incomplete</a></h3>';
    const h = manual(() => new Response(html, { headers: { 'content-type': 'text/html' } }));
    const first = await h.read('');
    assert.ok('sectionKind' in first && first.sectionKind === 'overview' && first.truncated);
    assert.ok(first.body.content.length < 16000 && first.body.content.includes('Version 3'));
    for (const id of [1, 48, 89]) assert.ok(first.body.content.includes('(' + url + '#section-' + id + ')'));
    for (const id of ['section-80', 'section-90', 'unfinished']) assert.ok(!first.body.content.includes('(' + url + '#' + id + ')'));
    const last = await h.read('#section-89');
    assert.ok(last.body.content.includes('Fact 89.') && !last.body.content.includes('Fact 88.'));
    assert.equal(h.calls.length, 1);
    const short = manual(() => new Response(entries.slice(0, 35).join(''), { headers: { 'content-type': 'text/html' } }));
    const complete = await short.read('');
    assert.ok(!complete.truncated && complete.body.content.includes('Fact 34.'));
    const unlinked = '<h3>Unlinked</h3><p>Unlinked evidence. ' + 'Details. '.repeat(340) + '</p>';
    const sparse = entries.slice(0, 30).join('') + unlinked.repeat(60);
    const partial = manual(() => new Response(sparse, { headers: { 'content-type': 'text/html' } }));
    const excerpt = await partial.read('');
    assert.ok(excerpt.truncated && excerpt.body.content.includes('Unlinked evidence.'));
  });

  test('正文交叉引用直接指向原站唯一的编号小节，歧义、跨页和普通链接保留原址', async () => {
    const source =
      '<section id="current"><p>See <a href="#gone" class="xref">410 Gone</a> and <a href="#gone">alias</a> or <a class="xref" href="/other#gone">external</a>.</p></section>';
    const wrapper = '<div id="gone"><section id="section-15.5.11"><h4>410 Gone</h4><p>Likely permanent.</p></section></div>';
    for (const [target, resolved] of [
      [wrapper, true],
      [wrapper + '<div id="gone"></div>', false],
      [wrapper + '<p id="section-15.5.11">Duplicate.</p>', false],
      [wrapper.replace('</div>', '<p>Additional content</p></div>'), false],
    ] as const) {
      const h = manual(() => new Response(source + target, { headers: { 'content-type': 'text/html' } }));
      const body = (await h.read('#current')).body.content;
      assert.ok(body.includes('[410 Gone](' + url + (resolved ? '#section-15.5.11)' : '#gone)')));
      assert.ok(body.includes('[alias](' + url + '#gone)'));
      assert.ok(body.includes('[external](https://example.org/other#gone)'));
      assert.doesNotMatch(body, /Likely permanent/u);
      if (resolved) assert.match((await h.read('#section-15.5.11')).body.content, /Likely permanent/u);
      assert.equal(h.calls.length, 1);
    }
  });

  test('先读整页再读小节时用公开文档的标签向原站复验，未确认时不复用旧正文', async () => {
    for (const changed of [false, true]) {
      const h = manual((headers, index) => {
        if (index === 1) return new Response(chapter, { headers: stale });
        if (changed) return new Response('<h3 id="readfile">Read</h3><p>Updated.</p>', { headers: { ...stale, etag: '"b"' } });
        if (headers.get('if-none-match') === stale.etag) return new Response(null, { status: 304, headers: { etag: stale.etag } });
        return new Response(chapter, { headers: stale });
      });
      await h.read('');
      const result = await h.read('#readfile');
      h.event('turn/end', 1);
      assert.equal(result.url, url + '#readfile');
      assert.match(result.body.content, changed ? /Updated/u : /Abort a read/u);
      assert.deepEqual(
        h.calls.map((headers) => headers.get('if-none-match')),
        [null, stale.etag],
      );
      assert.partialDeepStrictEqual(h.turns[0], { notModified: changed ? 0 : 1, conditionalRequests: 1 });
    }
  });

  test('公开文档过期后逐次向原站验证，304 不重复传输正文，不跨轮携带标签', async () => {
    const h = manual((headers) =>
      headers.has('if-none-match')
        ? new Response(null, { status: 304, headers: { etag: '"version-a"' } })
        : new Response(chapter, { headers: stale }),
    );
    const overview = await h.read('#promises');
    assert.equal(overview.truncated, true);
    assert.ok(overview.body.content.includes(url + '#writefile'));
    assert.match((await h.read('#readfile')).body.content, /Abort a read/u);
    assert.match((await h.read('#writefile')).body.content, /Abort a write/u);
    h.event('turn/end', 1);
    h.event('turn/start', 2);
    await h.read('#readfile');
    assert.deepEqual(
      h.calls.map((x) => x.get('if-none-match')),
      [null, stale.etag, stale.etag, null],
    );
    assert.equal(h.calls[0].get('accept-encoding'), 'gzip');
    assert.doesNotMatch(JSON.stringify(h.turns), /version-a|Abort a read/u);
    assert.partialDeepStrictEqual(h.turns[0], { notModified: 2, conditionalRequests: 2, directBodyBytes: Buffer.byteLength(chapter) });
  });

  test('仍然新鲜的公开文档不发送多余的验证请求', async () => {
    const h = manual(() => new Response(chapter, { headers: { ...stale, age: '1' } }));
    await h.read('#promises');
    assert.match((await h.read('#writefile')).body.content, /Abort a write/u);
    assert.equal(h.calls.length, 1);
  });

  test('复验失败、标签不符或重定向时不交付旧章节，也不向新站点转发标签', async () => {
    const replacement = '<h3 id="readfile">Read</h3><p>Updated.</p>';
    for (const status of [200, 302, 304, 503]) {
      const h = manual((_, index) => {
        if (index === 1) return new Response(chapter, { headers: stale });
        if (index === 3 || status === 200) return new Response(replacement, { headers: { ...stale, etag: '"b"' } });
        return new Response(null, { status, headers: { etag: '"b"', location: 'https://other.example.org/manual' } });
      });
      await h.read('#promises');
      if (status === 304 || status === 503) await assert.rejects(h.read('#readfile'));
      else assert.match((await h.read('#readfile')).body.content, /Updated/u);
      assert.equal(h.calls[1].get('if-none-match'), stale.etag);
      if (status === 302) assert.equal(h.calls[2].get('if-none-match'), null);
    }
  });

  test('迟到的 304 不能向新轮次交付正文或写回原文', async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const h = manual((_, index) => {
      if (index !== 2) return new Response(chapter, { headers: stale });
      started.resolve();
      return pending.promise;
    });
    await h.read('#promises');
    const reading = h.read('#readfile');
    await started.promise;
    h.event('turn/start', 2);
    pending.resolve(new Response(null, { status: 304, headers: { etag: stale.etag } }));
    await assert.rejects(reading);
    await h.read('#writefile');
    assert.equal(h.calls[2].get('if-none-match'), null);
  });

  test('304 收紧有效期后停止留存，取消和超时不会退化成正文异常', async () => {
    for (const reason of ['AbortError', 'TimeoutError', 'max-age=0']) {
      const controller = new AbortController();
      const h = manual((_, index) => {
        if (index !== 2) return new Response(chapter, { headers: stale });
        if (reason !== 'max-age=0') controller.abort(new DOMException('stop', reason));
        return new Response(null, { status: 304, headers: { etag: stale.etag, 'cache-control': 'public, max-age=0' } });
      });
      await h.read('#promises');
      const result = h.read('#readfile', controller.signal);
      if (reason === 'max-age=0') assert.match((await result).body.content, /Abort a read/u);
      else await assert.rejects(result, { code: reason === 'AbortError' ? 'WEB_ABORTED' : 'WEB_FETCH_TIMEOUT' });
      await h.read('#writefile');
      assert.equal(h.calls[2].get('if-none-match'), null);
    }
  });

  test('禁存、强制过期、敏感变体与返回 Cookie 的文档不保留验证标签', async () => {
    for (const headers of [
      { 'cache-control': 'public, no-store, max-age=60' },
      { 'cache-control': 'private, max-age=60' },
      { 'cache-control': 'public, max-age=0' },
      { 'cache-control': 'public, max-age=0', age: '-60' },
      { 'cache-control': 'public, max-age=0, max-age=60' },
      { 'cache-control': 'x="a, public, max-age=60, b"' },
      { 'cache-control': 'public, no-cache, max-age=60' },
      { vary: '*' },
      { vary: 'Cookie' },
      { 'set-cookie': 'preview=1' },
    ]) {
      for (const first of ['', '#promises']) {
        const h = manual(() => new Response(chapter, { headers: { ...stale, ...headers } }));
        await h.read(first);
        await h.read('#readfile');
        assert.deepEqual(
          h.calls.map((x) => x.get('if-none-match')),
          [null, null],
        );
      }
    }
  });
  test('无法留存原文时，过长章节仍给出可验证的子节入口', async () => {
    for (const fetchViaHostProxy of [false, true]) {
      let requests = 0;
      const provider = new HttpFetchProvider({
        settings: () => ({ ...DEFAULT_SETTINGS, fetchViaHostProxy, maxFetchChars: 50_000 }),
        lookup: async () => ['203.0.113.42'],
        fetch: async () => {
          requests++;
          return new Response(chapter, { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } });
        },
      });
      const result = await provider.fetch({ url: url + '#promises' });
      assert.equal(result.truncated, true);
      assert.ok(result.body.content.includes('Concurrent writes require caution.'));
      assert.ok(result.body.content.includes(url + '#readfile'));
      assert.ok(result.body.content.includes(url + '#writefile'));
      assert.ok(!result.body.content.includes(url + '#other'));
      const read = await provider.fetch({ url: url + '#readfile' });
      assert.match(read.body.content, /Abort a read/u);
      assert.doesNotMatch(read.body.content, /Abort a write/u);
      assert.equal(requests, 2);
    }
  });
});
