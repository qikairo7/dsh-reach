import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const PAGE = 'https://example.org/guide';
const HTTP_CONFIG = {
  httpEnabled: true,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  fetchMode: 'fast',
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  fetchViaHostProxy: true,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

async function withPage(
  body: string,
  run: (page: { read: (fragment?: string) => Promise<string>; requests: readonly { target: string; matched: boolean }[] }) => Promise<void>,
  options: { readonly pageUrl?: string; readonly maxFetchChars?: number } = {},
) {
  const pageUrl = options.pageUrl ?? PAGE;
  await withPublicToolRuntime(
    {
      pluginConfig: { ...HTTP_CONFIG, ...(options.maxFetchChars === undefined ? {} : { maxFetchChars: options.maxFetchChars }) },
      fixtures: [{ url: pageUrl, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body }],
    },
    async ({ execute, runtime }) =>
      run({
        read: (fragment = '') => execute('web_fetch', { url: pageUrl + fragment }),
        requests: runtime.outbound,
      }),
  );
}

test.describe('章节定位通过 DSH Web 工具交付', { platforms: ['node'], tags: ['smoke', 'section-location'] }, () => {
  test('从公开链接读取唯一标题章节和子节，结果保留原文链接', async () => {
    const body =
      '<main><p>Outside introduction.</p><section id="booking"><h2>Booking</h2>' +
      '<p>Choose a seat. <a href="/booking/seating">Seating guide</a></p>' +
      '<section id="booking-details"><h3>Details</h3><p>Doors open at noon.</p></section>' +
      '<p>Bring your ticket.</p></section><section id="cancellation"><h2>Cancellation</h2><p>Request a refund.</p></section></main>';
    await withPage(body, async ({ read, requests }) => {
      const booking = await read('#booking');
      expect(booking).toContain('Booking');
      expect(booking).toContain('Choose a seat.');
      expect(booking).toContain('Details');
      expect(booking).toContain('Doors open at noon.');
      expect(booking).toContain('[Seating guide](https://example.org/booking/seating)');
      expect(booking.includes('Outside introduction.')).toBe(false);
      expect(booking.includes('Request a refund.')).toBe(false);
      const details = await read('#booking-details');
      expect(details).toContain('Doors open at noon.');
      expect(details.includes('Choose a seat.')).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE, PAGE]);
    });
  });

  test('图表锚点只交付对应表格，跨行标题、共享单元格和值保持完整', async () => {
    const body =
      '<article><p>Outside results.</p><figure id="S6.T2"><figcaption>Table 2</figcaption><table>' +
      '<tr><th rowspan="2">Model</th><td colspan="2" onclick="unsafe()">BLEU</td></tr><tr><td>EN-DE</td><td>EN-FR</td></tr>' +
      '<tr><th>Big</th><td>28.4</td><td>41.8</td></tr><tr><th>Shared</th><td colspan="2">&lt;tag&gt; &amp; text</td></tr>' +
      '</table></figure><p>Other results.</p></article>';
    await withPage(body, async ({ read }) => {
      const result = await read('#S6.T2');
      expect(result.startsWith('Fetched https://example.org/guide#S6.T2 (HTTP 200)')).toBe(true);
      expect(result).toContain('Table 2');
      expect(result).toContain('<th rowspan="2">Model</th><td colspan="2">BLEU</td>');
      expect(result).toContain('EN-DE');
      expect(result).toContain('EN-FR');
      expect(result).toContain('28.4');
      expect(result).toContain('41.8');
      expect(result).toContain('&lt;tag&gt; &amp; text');
      expect(result.includes('unsafe')).toBe(false);
      expect(result.includes('Outside results.')).toBe(false);
      expect(result.includes('Other results.')).toBe(false);
    });
  });

  test('正文交叉引用保留唯一原站编号章节，不扩大到相邻内容', async () => {
    const body =
      '<main><section><h2 id="S2">2 Background</h2><p>Intro facts.</p></section>' +
      '<section><h2 id="S6">6 Results</h2><p>See <a href="#S6.SS1">6.1 Initial results</a>.</p>' +
      '<section><h3 id="S6.SS1">6.1 Initial results</h3><p>Observation count is 27.</p>' +
      '<p>More in <a href="#S6.SS2">6.2 Follow-up</a>.</p></section>' +
      '<section><h3 id="S6.SS2">6.2 Follow-up</h3><p>Observation count is 31.</p></section>' +
      '<p>See <a href="https://other.example/report#S6.SS1">external report</a> too.</p></section></main>';
    await withPage(body, async ({ read }) => {
      const result = await read('#S6.SS1');
      expect(result).toContain('6.1 Initial results');
      expect(result).toContain('Observation count is 27.');
      expect(result).toContain('6.2 Follow-up');
      expect(result.includes('Intro facts.')).toBe(false);
      expect(result.includes('Observation count is 31.')).toBe(false);
      expect(result.includes('external report')).toBe(false);
    });
  });

  test('长目录中末尾章节可由准确锚点继续读取', async () => {
    const sections = Array.from(
      { length: 80 },
      (_, index) => '<section id="item-' + index + '"><h2>Section ' + index + '</h2><p>Details for section ' + index + '.</p></section>',
    ).join('');
    await withPage('<main><h1>Long manual</h1><p>Manual overview.</p>' + sections + '</main>', async ({ read }) => {
      const result = await read('#item-79');
      expect(result).toContain('Section 79');
      expect(result).toContain('Details for section 79.');
      expect(result.includes('Details for section 0.')).toBe(false);
      expect(result.includes('Details for section 78.')).toBe(false);
    });
  });

  test('缺失或重复锚点只返回可继续阅读的真实目录，不伪造目标正文', { tags: ['fetch'] }, async () => {
    const body =
      '<main><h1>Guide</h1><p>' +
      'Shared background. '.repeat(700) +
      '</p><nav><a href="#real">Real section</a><a href="#other">Other section</a></nav>' +
      '<section id="real"><h2>Real section</h2><p>Verified content.</p></section>' +
      '<section id="config"><h2>Configuration</h2><p>Set the request timeout.</p></section>' +
      '<section id="duplicate"><h2>Duplicate first</h2><p>First content.</p></section>' +
      '<section id="duplicate"><h2>Duplicate second</h2><p>Second content.</p></section></main>';
    await withPage(body, async ({ read, requests }) => {
      const missing = await read('#missing');
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
      expect(missing.startsWith('Fetched https://example.org/guide (HTTP 200)')).toBe(true);
      expect(missing).toContain('Guide');
      expect(missing).toContain('[Real section](https://example.org/guide#real)');
      expect(missing).toContain('[Configuration](https://example.org/guide#config)');
      expect(missing.includes('Set the request timeout.')).toBe(false);
      expect(missing.includes('Verified content.')).toBe(false);
      expect(missing.includes('First content.')).toBe(false);
      expect(missing.includes('Second content.')).toBe(false);
      expect(missing.includes('#missing')).toBe(false);
      const duplicate = await read('#duplicate');
      expect(duplicate.startsWith('Fetched https://example.org/guide (HTTP 200)')).toBe(true);
      expect(duplicate).toContain('Guide');
      expect(duplicate).toContain('[Real section](https://example.org/guide#real)');
      expect(duplicate.includes('First content.')).toBe(false);
      expect(duplicate.includes('Second content.')).toBe(false);
      expect(duplicate.includes('#duplicate')).toBe(false);
    });
  });

  test('hidden、脚本、危险链接和虚假锚点不能成为可引用章节', async () => {
    const body =
      '<article><h1>Visible guide</h1><section id="real"><h2>Real section</h2><p>Visible text.</p>' +
      '<p><a href="javascript:alert(1)">unsafe link</a></p></section>' +
      '<section hidden id="hidden"><h2>Hidden section</h2><p>Secret text.</p></section>' +
      `<script>const html = '<section id="fake"><h2>Fake section</h2><p>Fake text.</p></section>';</script>` +
      '</article>';
    await withPage(body, async ({ read }) => {
      const real = await read('#real');
      expect(real).toContain('Visible text.');
      expect(real.includes('javascript:')).toBe(false);
      for (const fragment of ['#hidden', '#fake']) {
        const result = await read(fragment);
        expect(result.includes('Secret text.')).toBe(false);
        expect(result.includes('Fake text.')).toBe(false);
      }
    });
  });

  test('动态空壳在章节截取前返回失败，不冒充实际正文', async () => {
    const body = '<main><h1>Schedule</h1><div id="root"></div><script>setTimeout(()=>load(),100)</script></main>';
    await withPage(body, async ({ read, requests }) => {
      const result = await read('#section');
      expect(result.startsWith('Error:')).toBe(true);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });
});
