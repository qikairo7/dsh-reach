import { Context } from '@deepseek-ai/cordis';
import { expect, test } from 'e2e';
import { registerTurns } from '../src/turn.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }] as const;

const sectionBody =
  '<h2>Booking</h2><p>Choose a seat. <a href="/booking/seating">Seating guide</a></p>' +
  '<section id="booking-details"><h3>Details</h3><p>Doors open at noon.</p></section>' +
  '<p>Bring your ticket. <a href="#booking-details">Details</a></p></section>';
const sectionMarkup = '<section id="booking">' + sectionBody;
const sectionMarkdown =
  '## Booking\n\nChoose a seat. [Seating guide](https://example.org/booking/seating)\n\n' +
  '### Details\n\nDoors open at noon.\n\nBring your ticket. [Details](https://example.org/guide#booking-details)';
const detailsMarkdown = '### Details\n\nDoors open at noon.';

function normalizedMarkdown(content: string) {
  return content.replace(/\s+/gu, ' ').trim();
}

function fetchScenario(body: string, maxFetchChars: number = DEFAULT_SETTINGS.maxFetchChars, headers: Record<string, string> = {}) {
  const calls: string[] = [];
  const settings = {
    ...DEFAULT_SETTINGS,
    fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
    cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
    maxFetchChars,
  };
  const fetcher = new HttpFetchProvider({
    settings: () => settings,
    lookup: publicLookup,
    fetch: async (url) => {
      calls.push(String(url));
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
    },
  });
  return { fetcher, calls };
}

function sectionScenario(markup = sectionMarkup, prefix = '', suffix = '') {
  const html =
    `${prefix}<main><h1>Archive</h1>${markup}` + '<section id="tickets"><h2>Tickets</h2><p>Ticket sales.</p></section></main>' + suffix;
  return fetchScenario(html);
}

async function expectRejectedCode(run: () => Promise<unknown>, code: string) {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ name: 'WebError', code });
}

test.describe('章节锚点公开入口回归', { platforms: ['node'], tags: ['logic', 'host-section-content', 'smoke'] }, () => {
  test('交替阅读按文档复用，保留最近使用的三篇并服从更低的数量和总字节限制', async () => {
    for (const [order, limit, padding, expected] of [
      ['abcabc', 100, '', 'abc'],
      ['abcadab', 100, '', 'abcdb'],
      ['abab', 1, '', 'abab'],
      ['aba', 3, '文'.repeat(840000), 'aba'],
    ] as const) {
      const bus = new Context();
      registerTurns(bus);
      const session = {};
      const calls: string[] = [];
      const fetcher = new HttpFetchProvider({
        settings: () => ({ ...DEFAULT_SETTINGS, fetchCacheMaxEntries: limit }),
        lookup: publicLookup,
        fetch: async (url) => {
          const page = new URL(url).pathname.slice(1);
          calls.push(page);
          return new Response(`<main><p>${padding}</p><p id="one">${page} first</p><p id="two">${page} next</p></main>`, {
            headers: { 'content-type': 'text/html' },
          });
        },
      });
      const start = (turn: number) => bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn } } as never);
      const read = (page: string, id: string) =>
        bus.waterfall(
          'tools/execute' as never,
          { name: 'web_fetch', agent: { session } } as never,
          (() => fetcher.fetch({ url: `https://example.org/${page}#${id}` })) as never,
        ) as ReturnType<typeof fetcher.fetch>;
      try {
        start(1);
        for (const [index, page] of [...order].entries()) {
          const first = order.indexOf(page) === index;
          const result = await read(page, first ? 'one' : 'two');
          expect(result.body.content).toEqual(page + (first ? ' first' : ' next'));
        }
        expect(calls.join('')).toEqual(expected);
        start(2);
        await read('a', 'one');
        expect(calls.join('')).toEqual(expected + 'a');
        if (order === 'abcabc') {
          start(3);
          calls.length = 0;
          const results = await Promise.all([read('a', 'one'), read('b', 'one'), read('a', 'two'), read('b', 'two')]);
          expect(results.map((result) => result.body.content)).toEqual(['a first', 'b first', 'a next', 'b next']);
          expect(calls.sort()).toEqual(['a', 'b']);
        }
      } finally {
        bus.emit('session/disposed' as never, session as never);
      }
    }
  });

  test('长章节保留导言和可直接续读的子节，定位不唯一时不隐藏正文', async () => {
    const base = 'https://example.org/api';
    const first = '<section><h4>Read<span><a id=read href=#read>#</a></span></h4><p>Read exactly.</p></section>';
    const tail = '<section><h4 id="write">Write</h4><p>' + 'Long content. '.repeat(2800) + 'Write exactly.</p></section>';
    const parent = '<section><h3 id="files">Files</h3><p>Important preface.</p></section>' + first + tail;
    const scenario = (html: string, headers: Record<string, string> = {}) => {
      const { fetcher, calls } = fetchScenario(html, DEFAULT_SETTINGS.maxFetchChars, headers);
      const bus = new Context();
      registerTurns(bus);
      const session = {};
      bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn: 1 } } as never);
      const read = (id: string) =>
        bus.waterfall(
          'tools/execute' as never,
          { name: 'web_fetch', agent: { session } } as never,
          (() => fetcher.fetch({ url: base + id })) as never,
        ) as ReturnType<typeof fetcher.fetch>;
      return { read, calls };
    };
    const { read, calls } = scenario(parent);
    const page = await read('#files');
    expect(page.truncated).toEqual(true);
    expect(page.body.content.includes('Important preface.')).toEqual(true);
    expect(page.body.content.includes('Long content.')).toEqual(false);
    expect(page.body.content.match(/https:\/\/example\.org\/api#\w+/gu)).toEqual([base + '#read', base + '#write']);
    const child = await read('#write');
    expect(child.body.content.includes('Write exactly.')).toEqual(true);
    expect(child.truncated).toEqual(false);
    expect(calls.length).toEqual(1);
    for (const fallbackCase of [
      scenario(parent + '<div id="read"></div>'),
      scenario(parent.replace('id="write"', '')),
      scenario(parent.replace('id="write"', 'id="private/path"')),
      scenario(parent, { 'cache-control': 'no-store' }),
      scenario(parent, { 'cache-control': 'public, max-age=3600, s-maxage=14400', age: '4211' }),
    ]) {
      const fallback = await fallbackCase.read('#files');
      expect(fallback.body.content.includes('Write exactly.')).toEqual(true);
      expect(fallback.truncated).toEqual(false);
    }
  });

  test('标题内的自身链接和带标题页的嵌套章节只返回所属正文', async () => {
    const url = 'https://example.org/api#part';
    const mark = '<a class=mark id=part href=#part>#</a>';
    const header = '<h3>Promises API<span><a id=old></a></span><span>' + mark + '</span></h3>';
    const section =
      '<div class="sect2" id="part"><div class="titlepage"><div><div><h3 class="title">Recursive Queries</h3></div></div></div>';
    for (const [html, title] of [
      ['<section>' + header + '<p>Target body.</p></section>', 'Promises API'],
      [section + '<p>Target body.</p></div>', 'Recursive Queries'],
    ]) {
      const page = await fetchScenario('<main><p>Before.</p>' + html + '<p>After.</p></main>').fetcher.fetch({ url });
      expect(page.body.content.includes(title)).toEqual(true);
      expect(page.body.content.includes('Target body.')).toEqual(true);
      expect(/Before|After/u.test(page.body.content)).toEqual(false);
    }
    const siblings =
      '<section>' +
      header +
      '</section><section><h4>Class</h4><p>Nested methods.</p></section>' +
      '<section><h5>Example</h5><p>Sample code.</p></section><section><h3>Next API</h3><p>Unrelated.</p></section>';
    const api = await fetchScenario(siblings).fetcher.fetch({ url });
    expect(api.body.content.includes('Nested methods.')).toEqual(true);
    expect(api.body.content.includes('Sample code.')).toEqual(true);
    expect(api.body.content.includes('Next API')).toEqual(false);
    for (const html of [
      header + header,
      '<h3 hidden>' + mark + '</h3>',
      '<p>' + mark + '</p>',
      '<h3>' + mark,
      '<h3><a id=part href=#other>Other</a></h3>',
      section + '<p>Missing closing tag.</p>',
      '<div class="sect2" id="part"><div>Unrelated</div></div>',
    ]) {
      const page = await fetchScenario('<main>' + html + '<p>Page body.</p></main>').fetcher.fetch({ url });
      expect('unresolvedSection' in page && page.unresolvedSection).toEqual(true);
    }
  });

  test('手册目录中的具名锚点可续读，标题内别名和标题前的空锚点复用同一次下载', async () => {
    const base = 'https://example.org/manual';
    const html =
      '<main><p>' +
      'Introduction. '.repeat(800) +
      '</p><h2><a name="2.1">2.1</a> <a name="types">Types</a></h2><p>Strings are immutable.</p>' +
      '<p><a name="scope"></a></p><h2>Scope</h2><p>Local declarations.</p><h2>Next</h2></main>';
    const { fetcher, calls } = fetchScenario(html, 4096);
    const bus = new Context();
    registerTurns(bus);
    const session = {};
    bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn: 1 } } as never);
    const read = (suffix: string) =>
      bus.waterfall(
        'tools/execute' as never,
        { name: 'web_fetch', agent: { session } } as never,
        (() => fetcher.fetch({ url: base + suffix })) as never,
      ) as ReturnType<typeof fetcher.fetch>;
    try {
      const page = await read('');
      expect(page.body.content.match(/https:\/\/example\.org\/manual#[\w.]+/gu)).toEqual([base + '#2.1', base + '#scope']);
      for (const suffix of ['#2.1', '#types', '#2%2E1']) {
        const types = await read(suffix);
        expect([types.url, normalizedMarkdown(types.body.content)]).toEqual([base + suffix, '## 2.1 Types Strings are immutable.']);
      }
      const scope = await read('#scope');
      expect(normalizedMarkdown(scope.body.content)).toEqual('## Scope Local declarations.');
      expect(calls).toEqual([base]);
    } finally {
      bus.emit('session/disposed' as never, session as never);
    }
  });

  test('同名 id 优先，重复、隐藏、残缺和远离标题的旧锚点不能充当章节', async () => {
    const url = 'https://example.org/guide#part';
    const legacy = '<h2><a name="part">Legacy</a></h2><p>Legacy body.</p>';
    const current = '<h2 id="part">Current</h2><p>Current body.</p>';
    for (const html of [legacy + current, current + legacy]) {
      const page = await fetchScenario(html).fetcher.fetch({ url });
      expect(normalizedMarkdown(page.body.content)).toEqual('## Current Current body.');
    }
    for (const html of [
      legacy + legacy,
      '<div hidden>' + legacy + '</div><h2>Other</h2>',
      '<a name="part"></a>Unrelated<h2>Other</h2>',
      '<h2><a name="part">Broken</a><p>Other</p>',
      '<h2><a href="#part">Link</a></h2>',
      '<p><a name="part">Inline</a></p><h2>Other</h2>',
    ]) {
      const page = await fetchScenario(html).fetcher.fetch({ url });
      expect('unresolvedSection' in page && page.unresolvedSection).toEqual(true);
    }
  });

  test('完整文章在章节、段落和图表旁提供原文定位，不把重复、隐藏和残缺的标识变成引用', async () => {
    const url = 'https://example.org/report/v3';
    const { fetcher } = fetchScenario(
      '<article><section id="results"><h2>Results</h2><p id="observation">Only in spring.</p>' +
        '<figure id="measurements"><figcaption>Table 4</figcaption><table><tr><td>23</td></tr></table></figure></section>' +
        '<section id="copy"><p>Repeat</p></section><div id="copy"></div><p hidden id="hidden">Hidden</p>' +
        '<p id="private/path">Private</p><figure id="unfinished"><p>Unfinished.</p></article>',
    );
    const page = await fetcher.fetch({ url });
    expect(page.body.content).toMatch(/report\/v3#results\)\s*## Results/u);
    expect(page.body.content).toMatch(/report\/v3#observation\)\s*Only in spring\./u);
    expect(page.body.content).toMatch(/report\/v3#measurements\)\s*Table 4/u);
    expect(page.body.content).not.toMatch(/#(?:copy|hidden|private|unfinished)/u);
    const paragraph = await fetcher.fetch({ url: url + '#observation' });
    expect(paragraph.body.content).toBe('Only in spring.');
    const privatePage = await fetcher.fetch({ url: url + '?token=fixture' });
    expect(privatePage.body.content).not.toContain('#measurements');
  });

  test('长文保留可继续阅读的真实版本与锚点，排除重复、隐藏和不安全的定位', async () => {
    const html =
      '<main><h2 id="start">Overview</h2><p>' +
      'Introduction. '.repeat(600) +
      '</p>' +
      '<section id="S6.SS1"><h3>Results</h3><p>Version five.</p></section>' +
      '<h2 id="appendix">Appendix</h2><p>Details.</p>' +
      '<h2 hidden id="old">Withdrawn</h2><h2 id="copy">Duplicate</h2><div id="copy"></div>' +
      '<h2 id="route/path">Route</h2><h2 id="sk_abcdefghijklmnopqrstuvwxyz">Secret</h2><section id="bad"><h3>Incomplete</h3></main>';
    const { fetcher, calls } = fetchScenario(html, 4000);
    const url = 'https://example.org/paper/v5';
    const result = await fetcher.fetch({ url });
    expect(result.truncated).toBe(true);
    expect(result.body.content.length).toBeLessThanOrEqual(4000);
    expect(result.body.content).toContain('[Results](https://example.org/paper/v5#S6.SS1)');
    expect(result.body.content).toContain('[Appendix](https://example.org/paper/v5#appendix)');
    expect(result.body.content).not.toMatch(/#start|Withdrawn|Duplicate|Secret|Route|Version five|Incomplete/u);
    const part = await fetcher.fetch({ url: url + '#S6.SS1' });
    expect(part.body.content).toContain('Version five.');
    expect(part.body.content).not.toContain('Appendix');
    const privatePage = await fetcher.fetch({ url: url + '?token=fixture' });
    expect(privatePage.body.content).not.toContain('fixture');
    expect(calls.length).toBe(3);
  });

  test('大型规范中的数千个段落标识不抹去章节入口，末尾重复的标识仍然排除', async () => {
    const html =
      '<h2 id="modal-title">Dialog</h2><main><p>' +
      'Introduction. '.repeat(600) +
      '</p>' +
      '<section id="section-4"><h2>Identifiers</h2><p>Identifiers in HTTP.</p></section>' +
      '<section id="section-5"><h2>Fields</h2><p>HTTP fields.</p></section>' +
      Array.from({ length: 5346 }, (_, i) => `<p id="paragraph-${i}">Body.</p>`).join('') +
      '<div id="section-5"></div></main>';
    const { fetcher } = fetchScenario(html, 8000);
    const page = await fetcher.fetch({ url: 'https://example.org/rfc' });
    expect(page.body.content).toContain('[Identifiers](https://example.org/rfc#section-4)');
    expect(page.body.content).not.toContain('#modal-title');
    expect(page.body.content).not.toContain('#section-5');
  });

  test('同轮读图和原表复用一次下载，重复和残缺的图表锚点不冒充局部证据', async () => {
    const base = 'https://example.org/paper';
    const body =
      '<article><p>Outside</p><figure id="figure"><figcaption>Figure title</figcaption>' +
      '<table id="data"><caption>Scores</caption><tr><th>BLEU</th></tr><tr><td>41.8</td></tr></table></figure></article>';
    const { fetcher, calls } = fetchScenario(body);
    const bus = new Context();
    registerTurns(bus);
    const session = {};
    bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn: 1 } } as never);
    const read = (url: string) =>
      bus.waterfall(
        'tools/execute' as never,
        { name: 'web_fetch', agent: { session } } as never,
        (() => fetcher.fetch({ url })) as never,
      ) as ReturnType<typeof fetcher.fetch>;
    await read(base);
    const figure = await read(base + '#figure');
    const table = await read(base + '#data');
    expect(figure.body.content).toContain('Figure title');
    expect(figure.body.content).not.toContain('Outside');
    expect(table.body.content).not.toMatch(/Figure title|Outside/u);
    expect(table.body.content).toContain('Scores');
    expect(table.body.content).toContain('41.8');
    expect(calls).toHaveLength(1);
    bus.emit('session/disposed' as never, session as never);
    for (const broken of [body + '<div id="figure"></div>', body.replace('</figure>', '')]) {
      const result = await fetchScenario(broken).fetcher.fetch({ url: base + '#figure' });
      expect(result.body.content).toContain('Outside');
      expect(result).toMatchObject({ unresolvedSection: true });
    }
  });

  test('无效小节仅提供真实目录，改读上级与整页复用原始响应并遵守缓存限制', async () => {
    const base = 'https://example.org/spec';
    const html =
      '<main><p>' +
      'Intro. '.repeat(850) +
      '</p>' +
      Array.from({ length: 9 }, (_, i) => `<section id="item-${i}"><h2>Item ${i}</h2></section>`).join('') +
      '<section id="section-5.3"><h2>Expires</h2><p>Actual expiration rules.</p></section></main>';
    const policies: Record<string, string>[] = [
      {},
      { 'cache-control': 'private' },
      { 'cache-control': 'no-store' },
      { 'set-cookie': 'a=b' },
      { vary: '*' },
    ];
    for (const headers of policies) {
      const { fetcher, calls } = fetchScenario(html, 9000, headers);
      const bus = new Context();
      registerTurns(bus);
      const session = {};
      bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn: 1 } } as never);
      const read = (id: string) =>
        bus.waterfall(
          'tools/execute' as never,
          { name: 'web_fetch', agent: { session } } as never,
          (() => fetcher.fetch({ url: base + id })) as never,
        ) as ReturnType<typeof fetcher.fetch>;
      const preview = await read('#section-5.3.2');
      expect(preview).toMatchObject({ unresolvedSection: true, truncated: true });
      expect(preview.body.content).toContain('[Expires](https://example.org/spec#section-5.3)');
      expect(preview.body.content).not.toContain('Actual expiration rules.');
      const repeated = await read('#section-5.3.2');
      expect(repeated).toEqual(preview);
      expect(calls.length).toBe(Object.keys(headers).length ? 2 : 1);
      const section = await read('#section-5.3');
      expect(section.body.content).toContain('Actual expiration rules.');
      expect(section.body.content).not.toContain('Intro.');
      expect(calls.length).toBe(Object.keys(headers).length ? 3 : 1);
      const whole = await read('');
      expect(whole.truncated).toBe(false);
      expect(whole.body.content).toContain('Intro.');
      expect(whole.body.content).toContain('Actual expiration rules.');
      expect(calls.length).toBe(Object.keys(headers).length ? 4 : 1);
      bus.emit('session/disposed' as never, session as never);
    }
  });

  test('整页被截断后可以定位后文并复用同轮原文，换轮、禁存或版本变化时重新抓取', async () => {
    const html = '<main><p>' + 'Introduction. '.repeat(100) + '</p>' + sectionMarkup + '</main>';
    const base = 'https://example.org/v5/guide';
    const policies: Record<string, string>[] = [
      {},
      { 'cache-control': 'no-store' },
      { 'set-cookie': 'test=1' },
      { 'cache-control': 'max-age=0' },
    ];
    for (const headers of policies) {
      const { fetcher, calls } = fetchScenario(html, 512, headers);
      const bus = new Context();
      registerTurns(bus);
      const session = {};
      const start = (turn: number) => bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn } } as never);
      const read = (url: string) =>
        bus.waterfall(
          'tools/execute' as never,
          { name: 'web_fetch', agent: { session } } as never,
          (() => fetcher.fetch({ url })) as never,
        ) as ReturnType<typeof fetcher.fetch>;
      start(1);
      const page = await read(base);
      expect(page.truncated).toBe(true);
      expect(page.body.content).not.toContain('Doors open at noon.');
      const details = await read(base + '#booking-details');
      expect(details.url).toBe(base + '#booking-details');
      expect(normalizedMarkdown(details.body.content)).toBe(normalizedMarkdown(detailsMarkdown));
      expect(calls.length).toBe(Object.keys(headers).length ? 2 : 1);
      const count = calls.length;
      await read('https://example.org/v1/guide#booking-details');
      expect(calls.length).toBe(count + 1);
      start(2);
      await read('https://example.org/v1/guide#booking');
      expect(calls.length).toBe(count + 2);
      bus.emit('session/disposed' as never, session as never);
    }
  });

  test('请求 section 或 h2 的精确锚点时返回该部分和子节的 Markdown，保留安全链接及页内锚点', async () => {
    const sectionUrl = 'https://example.org/guide#booking';
    const section = sectionScenario();
    const sectionResult = await section.fetcher.fetch({ url: sectionUrl });
    expect(section.calls).toHaveLength(1);
    expect(sectionResult.url).toBe(sectionUrl);
    expect(sectionResult.body.kind).toBe('text');
    expect(normalizedMarkdown(sectionResult.body.content)).toBe(normalizedMarkdown(sectionMarkdown));
    expect(sectionResult.body.content).toContain('[Seating guide](https://example.org/booking/seating)');
    expect(sectionResult.body.content).toContain('[Details](https://example.org/guide#booking-details)');
    expect(sectionResult.truncated).toBe(false);

    const detailsUrl = 'https://example.org/guide#booking%2Ddetails';
    const details = sectionScenario();
    const detailsResult = await details.fetcher.fetch({ url: detailsUrl });
    expect(details.calls).toHaveLength(1);
    expect(detailsResult.url).toBe(detailsUrl);
    expect(detailsResult.body.kind).toBe('text');
    expect(normalizedMarkdown(detailsResult.body.content)).toBe(normalizedMarkdown(detailsMarkdown));
    expect(detailsResult.truncated).toBe(false);

    const h2Markup = sectionMarkup.replace('<section id="booking"><h2>', '<section><h2 id="booking">');
    const h2 = await sectionScenario(h2Markup).fetcher.fetch({ url: 'https://example.org/guide#booking' });
    expect(h2.url).toBe('https://example.org/guide#booking');
    expect(normalizedMarkdown(h2.body.content)).toBe(normalizedMarkdown(sectionMarkdown));
  });

  test('按原文交叉引用中的 div 锚点读取唯一直接子章节，保留链接和子节', async () => {
    const { fetcher, calls } = sectionScenario('<div id="status.410">\n' + sectionMarkup + '\n</div>');
    const url = 'https://example.org/guide#status.410';
    const result = await fetcher.fetch({ url });
    expect(calls).toHaveLength(1);
    expect(result.url).toBe(url);
    expect(result.body.kind).toBe('text');
    expect(normalizedMarkdown(result.body.content)).toBe(normalizedMarkdown(sectionMarkdown));
    expect(result.truncated).toBe(false);
  });

  test('段落外层锚点只接受唯一直接子段落', async () => {
    const url = 'https://example.org/guide#notes.p2';
    const text = '<p id="notes.p2.1">The second paragraph.</p>';
    for (const extra of ['', '<p>Additional paragraph.</p>', 'More']) {
      const { fetcher } = sectionScenario('<p>Outside.</p><div id="notes.p2">' + text + extra + '</div>');
      const result = await fetcher.fetch({ url });
      if (extra) expect(result.body.content).toContain('Outside.');
      else expect(result.body.content).toBe('The second paragraph.');
    }
  });

  test('包装锚点重复、缺失闭合或包含其他内容时保留整页，避免错误定位', async () => {
    const wrapper = '<div id="alias">';
    for (const markup of [
      wrapper + sectionMarkup + sectionMarkup + '</div>',
      wrapper + sectionMarkup + '</div><section id="alias">Other</section>',
      wrapper + '<section id="alias">Duplicate</section></div>',
      wrapper + '<div>' + sectionMarkup + '</div></div>',
      wrapper + 'Other' + sectionMarkup + '</div>',
      wrapper + sectionMarkup + 'Other</div>',
      wrapper + sectionMarkup,
      wrapper + '</div>',
    ]) {
      const html = '<main>' + markup + '</main>';
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/guide#alias' });
      expect(calls).toHaveLength(1);
      expect(result.body).toMatchObject({ kind: 'html', content: html });
      expect(result.truncated).toBe(false);
    }
  });

  test('未知、重复以及脚本或注释中的虚假锚点不截取整页，也不产生额外请求', async () => {
    const introduction = '<section id="lookalike"><h2>Introduction</h2><p>Introduction prose.</p></section>';
    const suffix =
      '<section id="booking-extra"><h2>Later</h2><p>Later prose.</p></section>' +
      '<script>const markup = \'<section id="lookalike"><h2>Scripted heading</h2><p>Scripted prose.</p></section>\';</script>' +
      '<!-- <section id="lookalike"><h2>Comment heading</h2><p>Comment prose.</p></section> -->';
    const scenarios = [
      {
        name: '未知且前缀相近',
        fragment: 'look',
        html:
          `${introduction}<main><h1>Archive</h1><section id="lookalike"><h2>Booking</h2><p>Choose a seat.</p></section>` +
          '<section id="tickets"><h2>Tickets</h2><p>Ticket sales.</p></section></main>' +
          suffix,
      },
      {
        name: '重复锚点',
        fragment: 'booking',
        html:
          '<main><h1>Archive</h1><section id="booking"><h2>Booking</h2><p>Choose a seat.</p></section>' +
          '<section id="tickets"><h2>Tickets</h2><p>Ticket sales.</p></section></main>' +
          '<section id="booking"><h2>Duplicate</h2><p>Duplicate prose.</p></section>',
      },
      {
        name: '脚本与注释虚假锚点',
        fragment: 'lookalike',
        html: `<main><h1>Archive</h1><p>Visible body prose.</p></main>${suffix}`,
      },
    ];
    for (const scenario of scenarios) {
      const { fetcher, calls } = fetchScenario(scenario.html);
      const requested = `https://example.org/guide#${scenario.fragment}`;
      const result = await fetcher.fetch({ url: requested });
      expect(calls, scenario.name).toHaveLength(1);
      expect(result.url, scenario.name).toBe(requested);
      expect(result.truncated, scenario.name).toBe(false);
      expect(result.body.kind, scenario.name).toBe('html');
      expect(result.body.content, scenario.name).toBe(scenario.html);
    }
  });

  test('截断上限只计入选中的章节，完整章节与后续章节仍不越界', async () => {
    const prefix = '<section id="introduction"><h2>Introduction</h2><p>Intro</p></section>';
    const html =
      `${prefix}<main><h1>Archive</h1>${sectionMarkup}` +
      '<section id="tickets"><h2>Tickets</h2><p>Ticket sales.</p></section></main><p>Trailing</p>';
    const sectionUrl = 'https://example.org/guide#booking';
    const withinLimit = await fetchScenario(html, sectionMarkdown.length).fetcher.fetch({ url: sectionUrl });
    expect(withinLimit.url).toBe(sectionUrl);
    expect(normalizedMarkdown(withinLimit.body.content)).toBe(normalizedMarkdown(sectionMarkdown));
    expect(withinLimit.truncated).toBe(false);

    const overLimit = await fetchScenario(html, 48).fetcher.fetch({ url: sectionUrl });
    expect(overLimit.url).toBe(sectionUrl);
    expect(overLimit.truncated).toBe(true);
    expect(overLimit.body.content.length).toBeLessThanOrEqual(48);
    expect(overLimit.body.content).toContain('Seating guide');
    expect(overLimit.body.content).not.toMatch(/\]\([^)]*$/u);
    expect(overLimit.body.content).not.toContain('Doors open at noon.');
    expect(overLimit.body.content).not.toContain('Ticket sales.');
  });

  test('访问挑战和动态空壳在章节截取前暴露错误，短页面无匹配锚点时保留原有行为', async () => {
    const challenge = '<section id="booking"><h2>Booking</h2><p>Please enable JavaScript and cookies.</p></section>';
    const gate = fetchScenario(challenge);
    await expectRejectedCode(() => gate.fetcher.fetch({ url: 'https://example.org/guide#booking' }), 'WEB_BLOCKED_URL');
    expect(gate.calls).toHaveLength(1);

    const shell =
      '<section id="booking"><h2>Booking</h2><p>Loading article...</p></section>' +
      '<div id="root"></div><script>document.getElementById("root").innerHTML = "<p>Rendered body.</p>";</script>';
    const dynamic = fetchScenario(shell);
    await expectRejectedCode(() => dynamic.fetcher.fetch({ url: 'https://example.org/guide#booking' }), 'WEB_INVALID_RESPONSE');
    expect(dynamic.calls).toHaveLength(1);

    const shortHtml = '<main><h1>Archive</h1><section><h2>Booking</h2><p>Short <em>page</em>.</p></section></main>';
    const noAnchor = fetchScenario(shortHtml);
    const unchanged = await noAnchor.fetcher.fetch({ url: 'https://example.org/guide#booking' });
    expect(unchanged).toMatchObject({
      url: 'https://example.org/guide#booking',
      body: { kind: 'html', content: shortHtml },
      truncated: false,
    });
    expect(noAnchor.calls).toHaveLength(1);

    const unknownUrl = 'https://example.org/guide#unknown';
    const unknownAnchor = await noAnchor.fetcher.fetch({ url: unknownUrl });
    expect(unknownAnchor).toMatchObject({ url: unknownUrl, body: { kind: 'html', content: shortHtml }, truncated: false });
  });
});
