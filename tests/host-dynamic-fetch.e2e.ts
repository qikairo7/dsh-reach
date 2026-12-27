import { expect, test } from 'e2e';
import { DEFAULT_SETTINGS, resolveSettings } from '../src/settings.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { AutoFetchProvider } from '../src/providers/router.ts';
import { CloudFetchGuard } from '../src/cloudPolicy.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { readInstalledConfig } from './support/installed-config.ts';

const installed = resolveSettings(readInstalledConfig());
if (!Array.isArray(installed.fetchOrder) || !installed.fetchOrder.every((item) => typeof item === 'string'))
  throw new Error('安装配置缺少抓取顺序');
const installedOrder = installed.fetchOrder;

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }] as const;
const dynamicBodies = [
  '<html><body><div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = "<h1>Quotes to Scrape</h1><p>Quotes from the rendered page.</p>"; }, 100);</script></body></html>',
  '<html><body><main id="app"></main><script src="https://cdn.example.test/vue.js"></script><script>createApp({ template: "<h1>Quotes to Scrape</h1><p>Delayed rendered content.</p>" }).mount("#app");</script></body></html>',
  '<html><body><div id="__next"></div><script>window.__NEXT_DATA__ = {}; const root = createRoot(document.getElementById("__next")); root.render("<h1>JavaScript Rendering</h1><p>Rendered after the initial response.</p>");</script></body></html>',
  '<html><body><div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = "<h1>Quotes to Scrape</h1><p>Quotes after a delayed response.</p>"; }, 50);</script></body></html>',
  '<html><body><main id="app"></main><script src="https://cdn.example.test/vue.js"></script><script>const mount = document.querySelector("#app"); mount.outerHTML = "<h1>Quotes to Scrape</h1><p>Rendered with an external script.</p>";</script></body></html>',
  '<html><head><title>Quotes to Scrape</title></head><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<p>Rendered page.</p>";</script></body></html>',
  '<html><head><title>Quotes to Scrape</title></head><body><div id="quotes"></div><script>const rows = data.map((quote) => `<p>${quote.text}</p>`).join(""); for (const row of rows) { document.write(row); }</script></body></html>',
  '<html><body><div id="content"></div><script>setTimeout(() => { document.getElementById("content").innerHTML = "<h1>Quotes to Scrape</h1>"; }, 100);</script></body></html>',
  '<html><body><div id="products"></div><p>Enable JavaScript to see products</p><script>fetch("/api/products").then((response) => response.json()).then((products) => { document.getElementById("products").insertAdjacentHTML("beforeend", products.map((product) => `<p>${product.name}</p>`).join("")); });</script></body></html>',
];

function fetchScenario(
  body: string | ((url: string) => string),
  options: { status?: number; order?: string[]; cloud?: boolean; firecrawl?: boolean } = {},
) {
  const calls: string[] = [];
  const settings = {
    ...DEFAULT_SETTINGS,
    ...installed,
    fetchOrder: options.order ?? [...installedOrder],
    firecrawl: { ...DEFAULT_SETTINGS.firecrawl, enabled: options.cloud !== false && options.firecrawl !== false },
    anysearch: { ...DEFAULT_SETTINGS.anysearch, enabled: options.cloud !== false },
    keenable: { ...DEFAULT_SETTINGS.keenable, enabled: options.cloud !== false },
  };
  const http = new HttpFetchProvider({
    settings: () => settings,
    lookup: publicLookup,
    fetch: async (url) => {
      calls.push('http');
      return new Response(typeof body === 'string' ? body : body(String(url)), {
        status: options.status ?? 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  });
  const cloud = (id: string) => ({
    id,
    available: () => true,
    ready: async () => true,
    fetch: async ({ url }: { url: string }) => {
      calls.push(id);
      return { url, statusCode: 200, body: { kind: 'text' as const, content: 'Rendered article from ' + id }, truncated: false };
    },
  });
  const fetcher = new AutoFetchProvider({
    settings: () => settings,
    providers: { http, anysearch: cloud('anysearch'), keenable: cloud('keenable'), firecrawl: cloud('firecrawl') },
  });
  return { fetcher, calls };
}

const lateArticle =
  '<div id="article"></div><script>const delay = 10000; setTimeout(function () { document.getElementById("article").innerHTML = "<p>Loaded article</p>"; }, delay);</script>';

async function scrapeScenario(html: string, requestTimeoutMs: number, cancel = false, rendered?: string) {
  const settings = () => ({ ...DEFAULT_SETTINGS, requestTimeoutMs });
  const controller = new AbortController();
  const http = new HttpFetchProvider({
    settings,
    lookup: publicLookup,
    fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  const firecrawl = new FirecrawlProvider({ settings, resolveKey: async () => undefined });
  const fetcher = new AutoFetchProvider({ settings, providers: { http, firecrawl } });
  const requests: Array<{ waitFor?: number; maxAge?: number; timeout?: number; formats: string[] }> = [];
  let interrupted = false;
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!String(input).endsWith('/v2/scrape') || typeof init?.body !== 'string') throw new Error('Unexpected network request');
    const payload = JSON.parse(init.body);
    requests.push(payload);
    if (cancel) {
      controller.abort();
      interrupted = init.signal?.aborted === true;
      init.signal?.throwIfAborted();
      throw new Error('Missing abort signal');
    }
    const markdown = payload.waitFor >= 10_000 && payload.maxAge === 0 ? 'Loaded article' : 'Page header only';
    const url = payload.maxAge === 0 ? payload.url : 'http://example.org/article';
    const body = rendered === undefined ? markdown : 'Topics: cloudcomputingsecurity';
    const output = rendered !== undefined && payload.formats.includes('html') ? { html: rendered } : { markdown: body };
    return Response.json({ success: true, data: { ...output, metadata: { url } } });
  };
  try {
    const result = await fetcher.fetch({ url: 'https://example.org/article' }, controller.signal);
    return { requests, content: result.body.content, url: result.url };
  } catch (error) {
    if (!interrupted || !(error instanceof Error) || !('code' in error) || error.code !== 'WEB_ABORTED') throw error;
    return { requests, content: 'cancelled' };
  } finally {
    globalThis.fetch = original;
  }
}

test.describe('动态抓取公开入口回归', { platforms: ['node'], tags: ['smoke', 'host-dynamic-fetch'] }, () => {
  test('动态页在一次抓取中保留标签边界、表格和可核验链接，不输出脚本', async () => {
    const rendered =
      '<article><p>Topics: <a>cloud</a> <a>computing</a> <a>security</a></p>' +
      '<table><tr><th>Region</th><th>Price</th></tr><tr><td>East</td><td>30</td></tr></table>' +
      '<p><a href="/details">Details</a></p><script>privateScript()</script></article>';
    const { requests, content } = await scrapeScenario(lateArticle, 30_000, false, rendered);
    expect(requests).toHaveLength(1);
    expect(content).toContain('cloud computing security');
    expect(content).toContain('| East | 30 |');
    expect(content).toContain('[Details](https://example.org/details)');
    expect(content).not.toContain('privateScript');
  });

  test('已确认的延迟正文在同一次云请求中等待渲染，时限受宿主约束', async () => {
    for (const html of [lateArticle, lateArticle.replace('}, delay)', '}, 10000)')]) {
      const { requests, content } = await scrapeScenario(html, 30_000);
      expect(requests).toHaveLength(1);
      expect(content).toBe('Loaded article');
      expect(requests[0].waitFor).toBeLessThanOrEqual(11_000);
      expect(requests[0].timeout).toBeLessThan(30_000);
    }
  });

  test('动态空壳避开云端旧缓存，短计时器、过长或未知延迟及预算不足不追加等待', async () => {
    for (const [html, timeout] of [
      [dynamicBodies[0], 30_000],
      [dynamicBodies[5], 30_000],
      [lateArticle.replace('10000', '600000'), 30_000],
      [lateArticle.replace('10000', 'readFromPage()'), 30_000],
      [lateArticle, 10_000],
    ] as const) {
      const { requests, url } = await scrapeScenario(html, timeout);
      expect(requests).toHaveLength(1);
      expect(requests[0].waitFor).toBeUndefined();
      expect(requests[0].maxAge).toBe(0);
      expect(url).toBe('https://example.org/article');
    }
  });

  test('普通空响应回退不强制刷新，也不改写服务报告的最终地址', async () => {
    const { requests, url } = await scrapeScenario('', 30_000);
    expect(requests).toHaveLength(1);
    expect(requests[0].formats).toEqual(['markdown']);
    expect(requests[0].maxAge).toBeUndefined();
    expect(requests[0].waitFor).toBeUndefined();
    expect(url).toBe('http://example.org/article');
  });

  test('取消延迟页抓取会中断正在进行的请求', async () => {
    const { requests, content } = await scrapeScenario(lateArticle, 30_000, true);
    expect(requests).toHaveLength(1);
    expect(content).toBe('cancelled');
  });

  test('HTTP 200 的动态空壳判为弱结果，自动回退先请求 Firecrawl', async () => {
    for (const html of dynamicBodies) {
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/render' });
      expect(calls).toEqual(['http', 'firecrawl']);
      expect(result.body.content).toContain('Rendered article from firecrawl');
    }
  });

  test('短静态页本地成功，不请求云端', async () => {
    const { fetcher, calls } = fetchScenario(
      '<article>This domain is for use in illustrative examples.</article><script>document.getElementById("counter")?.focus()</script>',
    );
    const result = await fetcher.fetch({ url: 'https://example.com/' });
    expect(result.statusCode).toBe(200);
    expect(result.body.content).toContain('This domain is for use in illustrative examples');
    expect(calls).toEqual(['http']);
  });

  test('短文章已有可读正文时，延迟加载的侧栏不触发云端抓取', async () => {
    const sidebar = lateArticle.replaceAll('article', 'sidebar');
    for (const text of ['The event starts at noon.', 'Loading is not required.', '加载完成后即可阅读。']) {
      const { fetcher, calls } = fetchScenario(`<article><p>${text}</p></article>${sidebar}`);
      const result = await fetcher.fetch({ url: 'https://example.org/news' });
      expect(calls).toEqual(['http']);
      expect(result.body.content).toContain(text);
    }
  });

  test('只在异步写入正文占位段落时将纯文本更新识别为动态页', async () => {
    const shell = '<article><h1>校准记录</h1><p id="result">加载中…</p></article>';
    const script =
      '<script>setTimeout(async () => {const r = await fetch("/data"); document.querySelector("#result").textContent = await r.text();}, 150);</script>';
    for (const html of [shell + script, shell + script.replace('querySelector("#result")', 'getElementById("result")')]) {
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/record' });
      expect(calls).toEqual(['http', 'firecrawl']);
      expect(result.body.content).toContain('Rendered article');
    }
    for (const html of [
      shell + script.replace('#result', '#sidebar'),
      shell + script.replace('textContent =', 'textContent ==='),
      shell.replace('加载中…', '校准时间为 14:20。') + script,
      shell.replace('加载中…', '加载完成后即可阅读。') + script,
    ]) {
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/record' });
      expect(calls).toEqual(['http']);
      expect(result.body.content).toContain('校准记录');
    }
  });

  test('有标题但正文为加载占位的动态页回退云端', async () => {
    for (const placeholder of ['Loading...', 'Loading the article...', 'Loading… Please wait.', '加载中...', '正在加载，请稍候。']) {
      const html =
        `<article><h1>Concert</h1><p id="content">${placeholder}</p></article>` +
        '<script>document.getElementById("content").innerHTML = "Tickets are on sale.";</script>';
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/loading' });
      expect(calls).toEqual(['http', 'firecrawl']);
      expect(result.body.content).toBe('Rendered article from firecrawl');
    }
  });

  test('加载提示与真实段落并存时保留短正文，仅有静态文字时不触发云端', async () => {
    const article = '<article><h1>Concert</h1><p>加载中…</p><p>开场时间为中午。</p></article>';
    for (const [html, text] of [
      [article + lateArticle.replaceAll('article', 'sidebar'), '开场时间为中午。'],
      ['<article><p>Loading...</p></article>', 'Loading...'],
    ]) {
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/static' });
      expect(calls).toEqual(['http']);
      expect(result.body.content).toContain(text);
    }
  });

  test('连续动态页不会导致下一篇静态文章跳过本地 HTTP', async () => {
    const { fetcher, calls } = fetchScenario((url) =>
      url.endsWith('/article') ? '<p>This short article is complete.</p>' : dynamicBodies[0],
    );
    for (const path of ['a', 'b', 'c', 'article']) await fetcher.fetch({ url: 'https://example.org/' + path });
    expect(calls).toEqual(['http', 'firecrawl', 'http', 'firecrawl', 'http', 'firecrawl', 'http']);
  });

  test('单次请求显式指定的云端顺序优先', async () => {
    const { fetcher, calls } = fetchScenario(dynamicBodies[0]);
    const result = await fetcher.fetch({ url: 'https://example.org/render' }, undefined, { order: ['http', 'anysearch', 'firecrawl'] });
    expect(calls).toEqual(['http', 'anysearch']);
    expect(result.body.content).toContain('Rendered article from anysearch');
  });

  test('用户设置的抓取顺序优先于动态页推荐顺序', async () => {
    const { fetcher, calls } = fetchScenario(dynamicBodies[0], { order: ['http', 'keenable', 'firecrawl'] });
    const result = await fetcher.fetch({ url: 'https://example.org/render' });
    expect(calls).toEqual(['http', 'keenable']);
    expect(result.body.content).toContain('Rendered article from keenable');
  });

  test('禁云、禁用 Firecrawl、挑战、登录与 404 不扩大回退', async () => {
    const scenarios = [
      { name: 'disabled-cloud', status: 200, html: dynamicBodies[0], settings: { cloud: false, firecrawl: true }, expectedCalls: 1 },
      { name: 'disabled-firecrawl', status: 200, html: dynamicBodies[0], settings: { cloud: true, firecrawl: false }, expectedCalls: 2 },
      {
        name: 'challenge',
        status: 200,
        html: '<title>Just a moment...</title><p>Checking your browser</p>',
        settings: { cloud: true, firecrawl: true },
        expectedCalls: 1,
      },
      {
        name: 'login',
        status: 200,
        html: '<h1>Sign in to continue</h1><form><input type="password"></form>',
        settings: { cloud: true, firecrawl: true },
        expectedCalls: 1,
      },
      { name: 'not-found', status: 404, html: '<h1>Page not found</h1>', settings: { cloud: true, firecrawl: true }, expectedCalls: 1 },
    ] as const;
    for (const scenario of scenarios) {
      const { fetcher, calls } = fetchScenario(scenario.html, { status: scenario.status, ...scenario.settings });
      let code: string | undefined;
      try {
        await fetcher.fetch({ url: 'https://example.com/protected' });
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      expect(calls, scenario.name).toHaveLength(scenario.expectedCalls);
      if (scenario.name === 'disabled-firecrawl') expect(calls).not.toContain('firecrawl');
      if (scenario.name === 'disabled-cloud') expect(code).toBe('WEB_INVALID_RESPONSE');
      if (scenario.name === 'challenge' || scenario.name === 'login') expect(code).toBe('WEB_BLOCKED_URL');
      if (scenario.name === 'not-found') expect(code).toBe('WEB_PROVIDER_ERROR');
    }
  });

  test('私网、凭据和敏感查询在云端 provider 调用前被拒绝', async () => {
    const settings = { ...DEFAULT_SETTINGS, fetchMode: 'auto' };
    const urls = [
      'http://127.0.0.1/private',
      'http://192.168.1.2/private',
      'https://user:pass@example.com/private',
      'https://example.com/article?token=private-token',
      'https://example.com/invite/private-token',
    ];
    for (const url of urls) {
      const calls: string[] = [];
      const runner = new ProviderRunner({
        settings: () => settings,
        providers: {
          firecrawl: {
            available: () => true,
            ready: async () => true,
            fetch: async () => {
              calls.push('firecrawl');
              throw new Error('cloud provider must not run');
            },
          },
        },
        clock: Date.now,
        guards: [new CloudFetchGuard({ settings: () => settings, lookup: publicLookup, env: {} })],
      });
      let code: string | undefined;
      try {
        await runner.attempt('firecrawl', 'fetch', { url });
      } catch (error) {
        const failure = error as { code?: string; failure?: { code?: string } };
        code = failure.code ?? failure.failure?.code;
      }
      expect(calls, url).toEqual([]);
      expect(code, url).toBeDefined();
    }
  });
});
