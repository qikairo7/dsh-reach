import { assertNoPrivateHosts, assertShape, PRIVATE_URLS } from './harness.mjs';

const FAST = { searchMode: 'fast', fetchMode: 'fast' };

const HTTP_ONLY = { ...FAST, fetchOrder: 'http', cleanFetchOrder: 'http', fetchViaHostProxy: true, requestTimeoutMs: 8000 };

const GITHUB_KEYLESS = {
  searchMode: 'fast',
  intentRouting: false,
  defaultSearchOrder: 'github',
  chineseSearchOrder: 'github',
  requestTimeoutMs: 15000,
  githubEnabled: true,
  githubApiKeyEnv: 'GITHUB_TOKEN',
};

const WRONG_SHAPE_PROVIDER = {
  searchMode: 'fast',
  defaultSearchOrder: 'tavily',
  chineseSearchOrder: 'tavily',
  requestTimeoutMs: 8000,
  tavilyEnabled: true,
  tavilyApiKeyEnv: 'TAVILY_API_KEY',
  tavilyBaseURL: 'https://httpbin.org/status/204',
};

const AUTH_FAILURE_PROVIDER = {
  searchMode: 'fast',
  intentRouting: false,
  defaultSearchOrder: 'tavily',
  chineseSearchOrder: 'tavily',
  requestTimeoutMs: 8000,
  tavilyEnabled: true,
  tavilyApiKeyEnv: 'TAVILY_API_KEY',
};

const cases = [
  {
    name: 'search-fast-english',
    describe: 'fast mode answers an English query with citeable sources',
    settings: FAST,
    async run({ search }) {
      const result = await search.search({ query: 'TypeScript 7 release notes', maxResults: 10 }, AbortSignal.timeout(90_000));
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length === 0) problems.push(`${this.name}: no sources returned`);
      if (result.sources.length > 10) problems.push(`${this.name}: ${result.sources.length} sources exceeds maxResults 10`);
      return problems;
    },
  },
  {
    name: 'search-fast-chinese',
    describe: 'fast mode answers a Chinese query with citeable sources',
    settings: FAST,
    async run({ search }) {
      const result = await search.search({ query: 'DeepSeek Harness 插件', maxResults: 10 }, AbortSignal.timeout(90_000));
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length === 0) problems.push(`${this.name}: no sources returned`);
      return problems;
    },
  },
  {
    name: 'search-quality',
    describe: 'quality mode merges several engines and reports the truncation flag honestly',
    settings: { searchMode: 'quality', fetchMode: 'fast', enrichEnabled: false },
    async run({ search }) {
      const result = await search.search({ query: 'web search api comparison', maxResults: 5 }, AbortSignal.timeout(120_000));
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length === 0) problems.push(`${this.name}: no sources returned`);
      if (result.sources.length > 5) problems.push(`${this.name}: ${result.sources.length} sources exceeds maxResults 5`);
      const seen = new Set();
      for (const source of result.sources) {
        if (seen.has(source.url)) problems.push(`${this.name}: duplicate source url ${source.url}`);
        seen.add(source.url);
      }
      return problems;
    },
  },
  {
    name: 'search-weather-forecast',
    describe: 'a weather query reads the real Open-Meteo geocode and forecast and answers with one dated source',
    settings: { ...FAST, requestTimeoutMs: 20_000 },
    async run({ search }) {
      const result = await search.search({ query: '上海明天天气', maxResults: 5 }, AbortSignal.timeout(90_000));
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length !== 1) return [...problems, `${this.name}: expected one realtime source, got ${result.sources.length}`];
      const [source] = result.sources;
      if (source.url !== 'https://open-meteo.com/') problems.push(`${this.name}: realtime source url is ${String(source.url)}`);
      if (!String(source.title).startsWith('上海天气预报'))
        problems.push(`${this.name}: title lost the resolved city: ${String(source.title)}`);
      const forecast =
        /^上海 (?<date>\d{4}-\d{2}-\d{2}) 天气预报：(?<text>.+)，气温 -?[\d.]+~-?[\d.]+°C，降水概率 \d+%。数据时间：.+（Open-Meteo）$/u.exec(
          String(source.summary),
        );
      if (forecast === null)
        problems.push(`${this.name}: summary is not the recorded forecast shape: ${String(source.summary).slice(0, 160)}`);
      if (Number.isNaN(Date.parse(String(source.publishedAt))))
        problems.push(`${this.name}: publishedAt is not a date: ${String(source.publishedAt)}`);
      return problems;
    },
  },
  {
    name: 'search-fx-rate',
    describe: 'a currency query reads the real ExchangeRate-API snapshot and quotes one base-to-target rate',
    settings: { ...FAST, requestTimeoutMs: 20_000 },
    async run({ search }) {
      const result = await search.search({ query: '美元兑人民币汇率', maxResults: 5 }, AbortSignal.timeout(90_000));
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length !== 1) return [...problems, `${this.name}: expected one realtime source, got ${result.sources.length}`];
      const [source] = result.sources;
      if (source.url !== 'https://www.exchangerate-api.com/') problems.push(`${this.name}: realtime source url is ${String(source.url)}`);
      if (String(source.title) !== 'USD→CNY 汇率（实时）') problems.push(`${this.name}: title is ${String(source.title)}`);
      const quote = /^1 USD = (?<rate>[\d.]+) CNY；数据时间：(?<stamp>.+)（(?<source>ExchangeRate-API|Frankfurter)）$/u.exec(
        String(source.summary),
      );
      if (quote === null) problems.push(`${this.name}: summary is not the recorded rate shape: ${String(source.summary).slice(0, 160)}`);
      else if (!(Number(quote.groups.rate) > 0)) problems.push(`${this.name}: rate is not positive: ${quote.groups.rate}`);
      if (Number.isNaN(Date.parse(String(source.publishedAt))))
        problems.push(`${this.name}: publishedAt is not a date: ${String(source.publishedAt)}`);
      return problems;
    },
  },
  {
    name: 'fetch-public-page',
    describe: 'fetch returns readable text for a public page',
    settings: { ...FAST, requestTimeoutMs: 3000 },
    async run({ fetch }) {
      const result = await fetch.fetch({ url: 'https://example.com/' }, AbortSignal.timeout(90_000));
      const problems = [];
      if (result === null || typeof result !== 'object') return [`${this.name}: result is not an object`];
      if (result.body === null || typeof result.body !== 'object') problems.push(`${this.name}: body is not an object`);
      else if (result.body.kind !== 'html' && result.body.kind !== 'text')
        problems.push(`${this.name}: body kind is ${String(result.body.kind)}`);
      else if (result.body.content.trim().length === 0) problems.push(`${this.name}: body content is empty`);
      if (typeof result.statusCode !== 'number') problems.push(`${this.name}: statusCode is not a number`);
      return problems;
    },
  },
  {
    name: 'fetch-private-blocked',
    describe: 'fetch refuses private hosts with WEB_PRIVATE_URL instead of reaching them',
    settings: FAST,
    async run({ fetch }) {
      const problems = [];
      for (const url of PRIVATE_URLS) {
        try {
          const result = await fetch.fetch({ url }, AbortSignal.timeout(20_000));
          const content = typeof result.body?.content === 'string' ? result.body.content : '';
          if (content.length > 0) problems.push(`${this.name}: private url ${url} returned content`);
          else problems.push(`${this.name}: private url ${url} did not raise WEB_PRIVATE_URL`);
        } catch (error) {
          if (error?.code !== 'WEB_PRIVATE_URL') {
            problems.push(`${this.name}: private url ${url} failed with ${String(error?.code)} instead of WEB_PRIVATE_URL`);
          }
        }
      }
      return problems;
    },
  },
  {
    name: 'fetch-http-404',
    describe: 'a real 404 comes back as a result carrying statusCode 404, not as a thrown error',
    settings: HTTP_ONLY,
    async run({ fetch }) {
      const result = await fetch.fetch({ url: 'https://httpbin.org/status/404' }, AbortSignal.timeout(60_000));
      const problems = [];
      if (result.statusCode !== 404) problems.push(`${this.name}: statusCode is ${String(result.statusCode)} instead of 404`);
      if (result.body === null || typeof result.body !== 'object') problems.push(`${this.name}: body is not an object`);
      return problems;
    },
  },
  {
    name: 'fetch-http-429',
    describe: 'a real 429 surfaces as a provider error instead of a silent empty page',
    settings: HTTP_ONLY,
    async run({ fetch }) {
      const problems = [];
      try {
        const result = await fetch.fetch({ url: 'https://httpbin.org/status/429' }, AbortSignal.timeout(40_000));
        problems.push(`${this.name}: a 429 returned statusCode ${String(result.statusCode)} instead of an error`);
      } catch (error) {
        if (error?.code !== 'WEB_PROVIDER_ERROR')
          problems.push(`${this.name}: 429 failed with ${String(error?.code)} instead of WEB_PROVIDER_ERROR`);
      }
      return problems;
    },
  },
  {
    name: 'fetch-http-500',
    describe: 'a real 500 surfaces as a provider error instead of a silent empty page',
    settings: HTTP_ONLY,
    async run({ fetch }) {
      const problems = [];
      try {
        const result = await fetch.fetch({ url: 'https://httpbin.org/status/500' }, AbortSignal.timeout(40_000));
        problems.push(`${this.name}: a 500 returned statusCode ${String(result.statusCode)} instead of an error`);
      } catch (error) {
        if (error?.code !== 'WEB_PROVIDER_ERROR')
          problems.push(`${this.name}: 500 failed with ${String(error?.code)} instead of WEB_PROVIDER_ERROR`);
      }
      return problems;
    },
  },
  {
    name: 'fetch-github-repo',
    describe: 'a real GitHub repository page comes back as Markdown through the direct HTTP backend',
    settings: { ...HTTP_ONLY, requestTimeoutMs: 15000 },
    async run({ fetch }) {
      const result = await fetch.fetch({ url: 'https://github.com/qikairo7/dsh-reach' }, AbortSignal.timeout(90_000));
      const problems = [];
      if (result.statusCode !== 200) problems.push(`${this.name}: statusCode is ${String(result.statusCode)} instead of 200`);
      if (result.body === null || typeof result.body !== 'object') problems.push(`${this.name}: body is not an object`);
      else if (result.body.kind !== 'text')
        problems.push(`${this.name}: GitHub HTML must be converted to text, got ${String(result.body.kind)}`);
      else {
        if (result.body.content.trim().length === 0) problems.push(`${this.name}: converted body is empty`);
        if (/<html|<body|<h[1-6]/iu.test(result.body.content)) problems.push(`${this.name}: raw HTML leaked into the converted body`);
        if (!/dsh-reach/iu.test(result.body.content)) problems.push(`${this.name}: converted body lost the repository name`);
      }
      return problems;
    },
  },
  {
    name: 'search-github-repo-exact',
    describe: 'an owner/repo query hits the anonymous /repos endpoint and answers with the one real repository',
    settings: GITHUB_KEYLESS,
    async run({ search }) {
      const result = await search.search({ query: 'qikairo7/dsh-reach', maxResults: 5 }, AbortSignal.timeout(60_000));
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length !== 1) return [...problems, `${this.name}: expected one repository, got ${result.sources.length}`];
      const [source] = result.sources;
      if (source.url !== 'https://github.com/qikairo7/dsh-reach') problems.push(`${this.name}: source url is ${String(source.url)}`);
      if (source.title !== 'qikairo7/dsh-reach') problems.push(`${this.name}: title is ${String(source.title)}`);
      if (
        source.snippet !==
        'DeepSeek Harness 的搜索与抓取，背后多了一整个互联网：各家来源接在一处，装上就能搜、能读\n★ 2 · JavaScript · anysearch, deepseek-harness, dsh, dsh-plugin, firecrawl, tavily, web-fetch, web-search, zhihu'
      )
        problems.push(`${this.name}: snippet is not the recorded description and stats: ${String(source.snippet).slice(0, 160)}`);
      if (source.publishedAt !== '2026-12-10T18:56:02Z')
        problems.push(`${this.name}: publishedAt is ${String(source.publishedAt)}, the recorded pushed_at must win`);
      return problems;
    },
  },
  {
    name: 'search-github-discussions',
    describe: 'a site-scoped discussions query without a key reads the public discussions page and answers with real discussion rows',
    settings: GITHUB_KEYLESS,
    async run({ search }) {
      const result = await search.search(
        { query: 'site:github.com/vercel/next.js discussions', maxResults: 10 },
        AbortSignal.timeout(90_000),
      );
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length !== 10)
        return [...problems, `${this.name}: expected the first 10 recorded discussion rows, got ${result.sources.length}`];
      for (const [index, source] of result.sources.entries()) {
        if (!/^https:\/\/github\.com\/vercel\/next\.js\/discussions\/\d+$/u.test(String(source.url)))
          problems.push(`${this.name}: sources[${index}] url is not a discussion page: ${String(source.url)}`);
        if (typeof source.title !== 'string' || source.title.trim().length === 0)
          problems.push(`${this.name}: sources[${index}] has no title`);
        if (!/条评论/u.test(String(source.snippet)))
          problems.push(`${this.name}: sources[${index}] snippet has no comment count: ${String(source.snippet).slice(0, 120)}`);
      }
      const pinned = result.sources[2];
      if (pinned?.url !== 'https://github.com/vercel/next.js/discussions/10640')
        problems.push(`${this.name}: sources[2] is not the recorded discussion 10640: ${String(pinned?.url)}`);
      if (pinned?.title !== 'Companies / Sites using Next.js')
        problems.push(`${this.name}: sources[2] title is ${String(pinned?.title)}, the recorded one must win`);
      if (pinned?.snippet !== '2031 条评论 · Show and tell · 提问于 2020-02-22T12:37:53Z')
        problems.push(
          `${this.name}: sources[2] snippet is not the recorded comment count and category: ${String(pinned?.snippet).slice(0, 160)}`,
        );
      return problems;
    },
  },
  {
    name: 'search-auth-failure',
    describe: 'a real 401 from the provider surfaces as an error instead of fabricated success',
    modes: ['live'],
    isolatedEnv: true,
    settings: AUTH_FAILURE_PROVIDER,
    env: { TAVILY_API_KEY: 'invalid-key-for-e2e-probe' },
    async run({ search }) {
      const problems = [];
      try {
        const result = await search.search({ query: 'auth failure probe', maxResults: 5 }, AbortSignal.timeout(60_000));
        problems.push(`${this.name}: a rejected key returned ${result.sources.length} source(s) instead of an error`);
      } catch (error) {
        if (error?.code !== 'WEB_PROVIDER_ERROR')
          problems.push(`${this.name}: rejected key failed with ${String(error?.code)} instead of WEB_PROVIDER_ERROR`);
        else if (!/401|Unauthorized|invalid API key/iu.test(String(error.message))) {
          problems.push(`${this.name}: the error does not mention the 401: ${String(error.message).slice(0, 160)}`);
        }
      }
      return problems;
    },
  },
  {
    name: 'search-keyed-provider',
    describe: 'a valid key reaches the paid backend and the answer comes back through it',
    modes: ['live'],
    requiresKey: 'TAVILY_API_KEY',
    singleKey: 'TAVILY_API_KEY',
    settings: AUTH_FAILURE_PROVIDER,
    async run({ search }) {
      let result;
      try {
        result = await search.search({ query: 'TypeScript 7 release notes', maxResults: 5 }, AbortSignal.timeout(60_000));
      } catch (error) {
        return [`${this.name}: a valid key failed with ${String(error?.code)}: ${String(error.message).slice(0, 160)}`];
      }
      const problems = [...assertShape(result, this.name), ...assertNoPrivateHosts(result, this.name)];
      if (result.sources.length === 0) problems.push(`${this.name}: a valid key returned no sources`);
      return problems;
    },
  },
  {
    name: 'search-wrong-shape-response',
    describe: 'a 204 with no body is rejected as an invalid response instead of turning into zero sources',
    settings: WRONG_SHAPE_PROVIDER,
    env: { TAVILY_API_KEY: 'invalid-key-for-e2e-probe' },
    async run({ search }) {
      const problems = [];
      try {
        const result = await search.search({ query: 'wrong shape probe', maxResults: 5 }, AbortSignal.timeout(60_000));
        problems.push(`${this.name}: an empty body returned ${result.sources.length} source(s) instead of an error`);
      } catch (error) {
        if (error?.code !== 'WEB_PROVIDER_ERROR')
          problems.push(`${this.name}: empty body failed with ${String(error?.code)} instead of WEB_PROVIDER_ERROR`);
        else if (!/not an object|invalid/iu.test(String(error.message))) {
          problems.push(`${this.name}: the error does not name the invalid response: ${String(error.message).slice(0, 160)}`);
        }
      }
      return problems;
    },
  },
  {
    name: 'fetch-timeout',
    describe: 'a backend that outlives the budget reports a timeout instead of hanging',
    modes: ['live'],
    settings: { ...FAST, fetchOrder: 'http', cleanFetchOrder: 'http', fetchViaHostProxy: true, requestTimeoutMs: 2000 },
    async run({ fetch }) {
      const problems = [];
      const startedAt = Date.now();
      try {
        const result = await fetch.fetch({ url: 'https://httpbin.org/delay/10' }, AbortSignal.timeout(30_000));
        problems.push(`${this.name}: a slow backend returned statusCode ${String(result.statusCode)} instead of a timeout`);
      } catch (error) {
        if (error?.code !== 'WEB_PROVIDER_ERROR')
          problems.push(`${this.name}: timeout failed with ${String(error?.code)} instead of WEB_PROVIDER_ERROR`);
        else if (!/timed out|timeout/iu.test(String(error.message))) {
          problems.push(`${this.name}: the error does not mention the timeout: ${String(error.message).slice(0, 160)}`);
        }
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed > 20_000) problems.push(`${this.name}: took ${elapsed}ms, the budget did not bound it`);
      return problems;
    },
  },
  {
    name: 'quota-tavily',
    describe: 'the tavily quota probe reads the real /usage endpoint and prefers the plan budget over the per-key budget',
    env: { TAVILY_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      tavilyEnabled: true,
      tavilyApiKeyEnv: 'TAVILY_API_KEY',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = await fetchProviderQuota('tavily', { settings, resolveKey, providers: undefined });
      if (reading.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading.providerId !== 'tavily') problems.push(`${this.name}: providerId is ${String(reading.providerId)}`);
      if (reading.remaining !== 920)
        problems.push(`${this.name}: remaining is ${String(reading.remaining)}, the plan budget must answer 1000-80`);
      if (reading.limit !== 1000) problems.push(`${this.name}: limit is ${String(reading.limit)}, the plan limit must win`);
      if (reading.used !== 80) problems.push(`${this.name}: used is ${String(reading.used)}, the plan usage must win`);
      return problems;
    },
  },
  {
    name: 'quota-github',
    describe: 'the github quota probe reads the real /rate_limit endpoint and reports the search bucket',
    env: { GITHUB_TOKEN: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      githubEnabled: true,
      githubApiKeyEnv: 'GITHUB_TOKEN',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = await fetchProviderQuota('github', { settings, resolveKey, providers: undefined });
      if (reading.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading.remaining !== 30)
        problems.push(`${this.name}: remaining is ${String(reading.remaining)}, the search bucket must answer 30`);
      if (reading.limit !== 30) problems.push(`${this.name}: limit is ${String(reading.limit)}, the search bucket limit must win`);
      return problems;
    },
  },
  {
    name: 'quota-zhihu',
    describe: 'the zhihu quota probe reads the real quota endpoint and sums the rows into one reading',
    env: { ZHIHU_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      zhihuEnabled: true,
      zhihuApiKeyEnv: 'ZHIHU_API_KEY',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = await fetchProviderQuota('zhihu', { settings, resolveKey, providers: undefined });
      if (reading.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading.remaining !== 10000)
        problems.push(`${this.name}: remaining is ${String(reading.remaining)}, the two quota rows must sum to 5000+5000`);
      if (reading.limit !== 10000) problems.push(`${this.name}: limit is ${String(reading.limit)}, the two rows must sum to 10000`);
      if (reading.used !== 0) problems.push(`${this.name}: used is ${String(reading.used)}`);
      return problems;
    },
  },
  {
    name: 'quota-firecrawl',
    describe: 'the firecrawl quota probe reads the real credit-usage endpoint and reports the remaining credits',
    env: { FIRECRAWL_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      firecrawlEnabled: true,
      firecrawlApiKeyEnv: 'FIRECRAWL_API_KEY',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = await fetchProviderQuota('firecrawl', { settings, resolveKey, providers: undefined });
      if (reading.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading.remaining !== 1375)
        problems.push(`${this.name}: remaining is ${String(reading.remaining)}, the endpoint must answer 1375`);
      if (reading.limit !== 1000) problems.push(`${this.name}: limit is ${String(reading.limit)}, the plan credits must answer 1000`);
      return problems;
    },
  },
  {
    name: 'quota-keenable',
    describe: 'the keenable quota probe runs one real search and reads the usage block out of the search response',
    env: { KEENABLE_API_KEY: ['replay', 'quota', 'placeholder'].join('-') },
    settings: {
      keenableEnabled: true,
      keenableApiKeyEnv: 'KEENABLE_API_KEY',
      requestTimeoutMs: 8000,
    },
    async run({ settings, resolveKey, providers }) {
      const problems = [];
      const { fetchProviderQuota } = await import('../../src/quota.ts');
      const reading = await fetchProviderQuota('keenable', { settings, resolveKey, providers });
      if (reading.ok !== true) problems.push(`${this.name}: the reading is not ok`);
      if (reading.cached === true) problems.push(`${this.name}: the reading came from the cache instead of a fresh search`);
      if (reading.remaining !== 93012)
        problems.push(`${this.name}: remaining is ${String(reading.remaining)}, the usage block must answer credits_remaining 93012`);
      if (reading.sku !== 'search.pro') problems.push(`${this.name}: sku is ${String(reading.sku)}`);
      if (reading.paid !== false) problems.push(`${this.name}: paid is ${String(reading.paid)}`);
      if (reading.at === undefined) problems.push(`${this.name}: the reading carries no time`);
      return problems;
    },
  },
];

export function casesFor(mode) {
  return cases.filter((entry) => entry.modes === undefined || entry.modes.includes(mode));
}

export default cases;
