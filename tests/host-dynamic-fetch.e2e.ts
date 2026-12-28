import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';
import { readInstalledConfig } from './support/installed-config.ts';

const BASE = 'https://203.0.113.42';
const TARGET = BASE + '/article';
const RENDER = BASE + '/render';
const FIRECRAWL_ENDPOINT = 'https://api.firecrawl.dev/v2/scrape';
const TAVILY_ENDPOINT = 'https://api.tavily.com/extract';
const FIRECRAWL_KEY_ENV = 'DSH_E2E_HOST_DYNAMIC_FETCH_FIRECRAWL_KEY';
const TAVILY_KEY_ENV = 'DSH_E2E_HOST_DYNAMIC_FETCH_TAVILY_KEY';
const FIRECRAWL_TEXT = 'Rendered article from firecrawl with enough readable content for the public extraction policy.';
const TAVILY_TEXT = 'Rendered article from tavily with enough readable content for the public extraction policy.';
const LOADED_TEXT = 'Loaded article with enough readable content for the public extraction policy.';
const HEADER_ONLY_TEXT = 'Page header only with enough readable content for the public extraction policy.';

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

const lateArticle =
  '<div id="article"></div><script>const delay = 10000; setTimeout(function () { document.getElementById("article").innerHTML = "<p>Loaded article</p>"; }, delay);</script>';

const BASE_CONFIG = {
  ...readInstalledConfig(),
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: true,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  tavilyFetchEnabled: true,
  tavilySearchEnabled: false,
  tavilyNetworkMode: 'host',
  firecrawlFetchEnabled: true,
  firecrawlSearchEnabled: false,
  firecrawlNetworkMode: 'host',
  tavilyApiKeyEnv: TAVILY_KEY_ENV,
  firecrawlApiKeyEnv: FIRECRAWL_KEY_ENV,
  requestTimeoutMs: 30_000,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
};

interface DirectResponse {
  readonly status: number;
  readonly html: string;
}

interface FirecrawlPayload {
  readonly url: string;
  readonly formats: string[];
  readonly maxAge?: number;
  readonly waitFor?: number;
  readonly timeout?: number;
}

interface DynamicHost {
  readonly auto: WebFetchProvider;
  readonly events: string[];
  readonly firecrawlRequests: FirecrawlPayload[];
}

interface CloudOptions {
  readonly cancel?: AbortController;
  readonly rendered?: string;
  readonly state?: { interrupted: boolean };
  readonly text?: (request: FirecrawlPayload) => string;
}

function registerAuto(options: Record<string, unknown>) {
  const fetchers = new Map<string, WebFetchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: () => undefined,
        registerFetchProvider: (provider: WebFetchProvider) => fetchers.set(provider.id, provider),
      },
    } as never,
    Config({ ...BASE_CONFIG, ...options } as never) as never,
  );
  const auto = fetchers.get('auto');
  assert.ok(auto);
  return auto;
}

function installDirectTransport(events: string[], respond: (url: string) => DirectResponse) {
  const originalHttp = http.request;
  const originalHttps = https.request;
  const requested: string[] = [];
  http.request = (() => {
    events.push('unexpected-http');
    throw new Error('Unexpected direct HTTP request');
  }) as unknown as typeof http.request;
  https.request = ((options: https.RequestOptions, callback?: (message: unknown) => void) => {
    const url = `https://${String(options.hostname)}${String(options.path)}`;
    events.push('http');
    requested.push(url);
    const reply = respond(url);
    const message = Object.assign(Readable.from([Buffer.from(reply.html)]), {
      statusCode: reply.status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    if (callback !== undefined) queueMicrotask(() => callback(message));
    const request = {
      on() {
        return request;
      },
      end: () => undefined,
    };
    return request;
  }) as unknown as typeof https.request;
  return {
    requested,
    restore() {
      http.request = originalHttp;
      https.request = originalHttps;
    },
  };
}

function installCloudTransport(events: string[], options: CloudOptions = {}) {
  const original = globalThis.fetch;
  const firecrawlRequests: FirecrawlPayload[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url === FIRECRAWL_ENDPOINT) {
      events.push('firecrawl');
      const request: FirecrawlPayload = {
        url: typeof payload.url === 'string' ? payload.url : '',
        formats: Array.isArray(payload.formats) ? payload.formats.filter((item): item is string => typeof item === 'string') : [],
        ...(typeof payload.maxAge === 'number' ? { maxAge: payload.maxAge } : {}),
        ...(typeof payload.waitFor === 'number' ? { waitFor: payload.waitFor } : {}),
        ...(typeof payload.timeout === 'number' ? { timeout: payload.timeout } : {}),
      };
      firecrawlRequests.push(request);
      if (options.cancel !== undefined) {
        options.cancel.abort();
        if (options.state !== undefined) options.state.interrupted = init?.signal?.aborted === true;
        init?.signal?.throwIfAborted();
        throw new Error('Missing abort signal');
      }
      const markdown = options.text?.(request) ?? HEADER_ONLY_TEXT;
      const returnedUrl = request.maxAge === 0 ? request.url : 'http://203.0.113.42/article';
      const output = options.rendered !== undefined && request.formats.includes('html') ? { html: options.rendered } : { markdown };
      return Response.json({ success: true, data: { ...output, metadata: { url: returnedUrl } } });
    }
    if (url === TAVILY_ENDPOINT) {
      events.push('tavily');
      const urls = Array.isArray(payload.urls) ? payload.urls.filter((item): item is string => typeof item === 'string') : [];
      return Response.json({ results: [{ url: urls[0] ?? TARGET, raw_content: TAVILY_TEXT }] });
    }
    throw new Error(`Unexpected network request: ${url}`);
  }) as typeof fetch;
  return {
    firecrawlRequests,
    restore() {
      globalThis.fetch = original;
    },
  };
}

async function withDynamicHost<T>(
  options: Record<string, unknown>,
  respond: (url: string) => DirectResponse,
  run: (host: DynamicHost) => Promise<T>,
  cloud: CloudOptions = {},
): Promise<T> {
  const previousFirecrawl = process.env[FIRECRAWL_KEY_ENV];
  const previousTavily = process.env[TAVILY_KEY_ENV];
  const previousPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env[FIRECRAWL_KEY_ENV] = '';
  process.env[TAVILY_KEY_ENV] = '';
  delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const events: string[] = [];
  const direct = installDirectTransport(events, respond);
  const cloudTransport = installCloudTransport(events, cloud);
  try {
    const auto = registerAuto(options);
    return await run({ auto, events, firecrawlRequests: cloudTransport.firecrawlRequests });
  } finally {
    direct.restore();
    cloudTransport.restore();
    if (previousFirecrawl === undefined) delete process.env[FIRECRAWL_KEY_ENV];
    else process.env[FIRECRAWL_KEY_ENV] = previousFirecrawl;
    if (previousTavily === undefined) delete process.env[TAVILY_KEY_ENV];
    else process.env[TAVILY_KEY_ENV] = previousTavily;
    if (previousPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousPrivate;
  }
}

async function scrapeScenario(html: string, requestTimeoutMs: number, cancel = false, rendered?: string) {
  const controller = new AbortController();
  const state = { interrupted: false };
  return withDynamicHost(
    { requestTimeoutMs, firecrawlEnabled: true },
    () => ({ status: 200, html }),
    async ({ auto, firecrawlRequests }) => {
      try {
        const result = await auto.fetch({ url: TARGET }, controller.signal);
        return { requests: firecrawlRequests, content: result.body.content, url: result.url };
      } catch (error) {
        if (!cancel || !state.interrupted || !(error instanceof Error) || !('code' in error) || error.code !== 'WEB_ABORTED') {
          throw error;
        }
        return { requests: firecrawlRequests, content: 'cancelled', url: undefined };
      }
    },
    {
      ...(cancel ? { cancel: controller } : {}),
      ...(rendered === undefined ? {} : { rendered }),
      state,
      text: (request) =>
        request.waitFor !== undefined && request.waitFor >= 10_000 && request.maxAge === 0 ? LOADED_TEXT : HEADER_ONLY_TEXT,
    },
  );
}

async function fetchScenario(
  body: string | ((url: string) => string),
  options: { status?: number; order?: string; cloud?: boolean; firecrawl?: boolean; tavily?: boolean } = {},
  run: (host: DynamicHost) => Promise<void>,
) {
  const cloudEnabled = options.cloud !== false;
  const firecrawlEnabled = cloudEnabled && options.firecrawl !== false;
  const tavilyEnabled = cloudEnabled && (options.tavily === true || options.firecrawl === false);
  return withDynamicHost(
    {
      ...(options.order === undefined ? {} : { fetchOrder: options.order }),
      firecrawlEnabled,
      tavilyEnabled,
    },
    (url) => ({ status: options.status ?? 200, html: typeof body === 'string' ? body : body(url) }),
    run,
    { text: () => FIRECRAWL_TEXT },
  );
}

test.describe('动态抓取公开入口回归', { platforms: ['node'], tags: ['smoke', 'host-dynamic-fetch'] }, () => {
  test('动态页在一次抓取中保留标签边界、表格和可核验链接，不输出脚本', async () => {
    const rendered =
      '<article><p>Topics: <a>cloud</a> <a>computing</a> <a>security</a></p>' +
      '<table><tr><th>Region</th><th>Price</th></tr><tr><td>East</td><td>30</td></tr></table>' +
      '<p><a href="/details">Details</a></p><script>privateScript()</script></article>';
    const { requests, content } = await scrapeScenario(lateArticle, 30_000, false, rendered);
    assert.equal(requests.length, 1);
    assert.ok(content.includes('cloud computing security'));
    assert.ok(content.includes('| East | 30 |'));
    assert.ok(content.includes('[Details](https://203.0.113.42/details)'));
    assert.ok(!content.includes('privateScript'));
  });

  test('已确认的延迟正文在同一次云请求中等待渲染，时限受宿主约束', async () => {
    for (const html of [lateArticle, lateArticle.replace('}, delay)', '}, 10000)')]) {
      const { requests, content } = await scrapeScenario(html, 30_000);
      assert.equal(requests.length, 1);
      assert.equal(content, LOADED_TEXT);
      assert.ok(requests[0]?.waitFor !== undefined && requests[0].waitFor <= 11_000);
      assert.ok(requests[0]?.timeout !== undefined && requests[0].timeout < 30_000);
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
      assert.equal(requests.length, 1);
      assert.equal(requests[0]?.waitFor, undefined);
      assert.equal(requests[0]?.maxAge, 0);
      assert.equal(url, TARGET);
    }
  });

  test('普通空响应回退不强制刷新，也不改写服务报告的最终地址', async () => {
    const { requests, url } = await scrapeScenario('', 30_000);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]?.formats, ['markdown']);
    assert.equal(requests[0]?.maxAge, undefined);
    assert.equal(requests[0]?.waitFor, undefined);
    assert.equal(url, 'http://203.0.113.42/article');
  });

  test('取消延迟页抓取会中断正在进行的请求', async () => {
    const { requests, content } = await scrapeScenario(lateArticle, 30_000, true);
    assert.equal(requests.length, 1);
    assert.equal(content, 'cancelled');
  });

  test('HTTP 200 的动态空壳判为弱结果，自动回退先请求 Firecrawl', async () => {
    for (const html of dynamicBodies) {
      await fetchScenario(html, { tavily: true }, async ({ auto, events }) => {
        const result = await auto.fetch({ url: RENDER });
        assert.deepEqual(events, ['http', 'firecrawl']);
        assert.match(result.body.content, /Rendered article from firecrawl/u);
      });
    }
  });

  test('短静态页本地成功，不请求云端', async () => {
    await fetchScenario(
      '<article>This domain is for use in illustrative examples.</article><script>document.getElementById("counter")?.focus()</script>',
      {},
      async ({ auto, events }) => {
        const result = await auto.fetch({ url: BASE + '/' });
        assert.equal(result.statusCode, 200);
        assert.ok(result.body.content.includes('This domain is for use in illustrative examples'));
        assert.deepEqual(events, ['http']);
      },
    );
  });

  test('短文章已有可读正文时，延迟加载的侧栏不触发云端抓取', async () => {
    const sidebar = lateArticle.replaceAll('article', 'sidebar');
    for (const text of ['The event starts at noon.', 'Loading is not required.', '加载完成后即可阅读。']) {
      await fetchScenario(`<article><p>${text}</p></article>${sidebar}`, {}, async ({ auto, events }) => {
        const result = await auto.fetch({ url: BASE + '/news' });
        assert.deepEqual(events, ['http']);
        assert.ok(result.body.content.includes(text));
      });
    }
  });

  test('只在异步写入正文占位段落时将纯文本更新识别为动态页', async () => {
    const shell = '<article><h1>校准记录</h1><p id="result">加载中…</p></article>';
    const script =
      '<script>setTimeout(async () => {const r = await fetch("/data"); document.querySelector("#result").textContent = await r.text();}, 150);</script>';
    for (const html of [shell + script, shell + script.replace('querySelector("#result")', 'getElementById("result")')]) {
      await fetchScenario(html, {}, async ({ auto, events }) => {
        const result = await auto.fetch({ url: BASE + '/record' });
        assert.deepEqual(events, ['http', 'firecrawl']);
        assert.match(result.body.content, /Rendered article from firecrawl/u);
      });
    }
    for (const html of [
      shell + script.replace('#result', '#sidebar'),
      shell + script.replace('textContent =', 'textContent ==='),
      shell.replace('加载中…', '校准时间为 14:20。') + script,
      shell.replace('加载中…', '加载完成后即可阅读。') + script,
    ]) {
      await fetchScenario(html, {}, async ({ auto, events }) => {
        const result = await auto.fetch({ url: BASE + '/record' });
        assert.deepEqual(events, ['http']);
        assert.ok(result.body.content.includes('校准记录'));
      });
    }
  });

  test('有标题但正文为加载占位的动态页回退云端', async () => {
    for (const placeholder of ['Loading...', 'Loading the article...', 'Loading… Please wait.', '加载中...', '正在加载，请稍候。']) {
      const html =
        `<article><h1>Concert</h1><p id="content">${placeholder}</p></article>` +
        '<script>document.getElementById("content").innerHTML = "Tickets are on sale.";</script>';
      await fetchScenario(html, {}, async ({ auto, events }) => {
        const result = await auto.fetch({ url: BASE + '/loading' });
        assert.deepEqual(events, ['http', 'firecrawl']);
        assert.equal(result.body.content, FIRECRAWL_TEXT);
      });
    }
  });

  test('加载提示与真实段落并存时保留短正文，仅有静态文字时不触发云端', async () => {
    const article = '<article><h1>Concert</h1><p>加载中…</p><p>开场时间为中午。</p></article>';
    const cases: Array<[string, string]> = [
      [article + lateArticle.replaceAll('article', 'sidebar'), '开场时间为中午。'],
      ['<article><p>Loading...</p></article>', 'Loading...'],
    ];
    for (const [html, text] of cases) {
      await fetchScenario(html, {}, async ({ auto, events }) => {
        const result = await auto.fetch({ url: BASE + '/static' });
        assert.deepEqual(events, ['http']);
        assert.ok(result.body.content.includes(text));
      });
    }
  });

  test('连续动态页不会导致下一篇静态文章跳过本地 HTTP', async () => {
    await fetchScenario(
      (url) => (url.endsWith('/article') ? '<p>This short article is complete.</p>' : dynamicBodies[0]),
      {},
      async ({ auto, events }) => {
        for (const path of ['a', 'b', 'c', 'article']) await auto.fetch({ url: BASE + '/' + path });
        assert.deepEqual(events, ['http', 'firecrawl', 'http', 'firecrawl', 'http', 'firecrawl', 'http']);
      },
    );
  });

  test('用户设置的抓取顺序优先于动态页推荐顺序', async () => {
    await fetchScenario(dynamicBodies[0], { order: 'http,tavily,firecrawl', tavily: true }, async ({ auto, events }) => {
      const result = await auto.fetch({ url: RENDER });
      assert.deepEqual(events, ['http', 'tavily']);
      assert.match(result.body.content, /Rendered article from tavily/u);
    });
  });

  test('抓取顺序未列出的云端来源不会被动态页推荐插入', async () => {
    await fetchScenario(dynamicBodies[0], { order: 'http,tavily', tavily: true }, async ({ auto, events }) => {
      const result = await auto.fetch({ url: RENDER });
      assert.deepEqual(events, ['http', 'tavily']);
      assert.ok(!events.includes('firecrawl'));
      assert.match(result.body.content, /Rendered article from tavily/u);
    });
  });

  test('禁云、禁用 Firecrawl、挑战、登录与 404 不扩大回退', async () => {
    const scenarios: Array<{
      name: string;
      status: number;
      html: string;
      options: { cloud?: boolean; firecrawl?: boolean };
      expected: string[];
      code?: string;
    }> = [
      {
        name: 'disabled-cloud',
        status: 200,
        html: dynamicBodies[0],
        options: { cloud: false },
        expected: ['http'],
        code: 'WEB_INVALID_RESPONSE',
      },
      {
        name: 'disabled-firecrawl',
        status: 200,
        html: dynamicBodies[0],
        options: { cloud: true, firecrawl: false },
        expected: ['http', 'tavily'],
      },
      {
        name: 'challenge',
        status: 200,
        html: '<title>Just a moment...</title><p>Checking your browser</p>',
        options: { cloud: true, firecrawl: true },
        expected: ['http'],
        code: 'WEB_BLOCKED_URL',
      },
      {
        name: 'login',
        status: 200,
        html: '<h1>Sign in to continue</h1><form><input type="password"></form>',
        options: { cloud: true, firecrawl: true },
        expected: ['http'],
        code: 'WEB_BLOCKED_URL',
      },
      {
        name: 'not-found',
        status: 404,
        html: '<h1>Page not found</h1>',
        options: { cloud: true, firecrawl: true },
        expected: ['http'],
        code: 'WEB_PROVIDER_ERROR',
      },
    ];
    for (const scenario of scenarios) {
      await fetchScenario(scenario.html, { status: scenario.status, ...scenario.options }, async ({ auto, events }) => {
        let code: string | undefined;
        try {
          await auto.fetch({ url: BASE + '/protected' });
        } catch (error) {
          code = (error as { code?: string }).code;
        }
        assert.deepEqual(events, scenario.expected, scenario.name);
        if (scenario.name === 'disabled-firecrawl') assert.ok(!events.includes('firecrawl'));
        assert.equal(code, scenario.code, scenario.name);
      });
    }
  });

  test('私网、凭据和敏感查询在云端 provider 调用前被拒绝', async () => {
    const scenarios: Array<{ url: string; code: string; expected: string[] }> = [
      { url: 'http://127.0.0.1/private', code: 'WEB_PRIVATE_URL', expected: [] },
      { url: 'http://192.168.1.2/private', code: 'WEB_PRIVATE_URL', expected: [] },
      { url: 'https://user:pass@203.0.113.42/private', code: 'WEB_INVALID_URL', expected: [] },
      { url: 'https://203.0.113.42/article?token=private-token', code: 'WEB_BLOCKED_URL', expected: ['http'] },
      { url: 'https://203.0.113.42/invite/private-token', code: 'WEB_BLOCKED_URL', expected: ['http'] },
    ];
    for (const scenario of scenarios) {
      await fetchScenario(dynamicBodies[0], { cloud: true, firecrawl: true }, async ({ auto, events }) => {
        let code: string | undefined;
        try {
          await auto.fetch({ url: scenario.url });
        } catch (error) {
          code = (error as { code?: string }).code;
        }
        assert.deepEqual(events, scenario.expected, scenario.url);
        assert.ok(!events.includes('firecrawl'), scenario.url);
        assert.equal(code, scenario.code, scenario.url);
      });
    }
  });
});
