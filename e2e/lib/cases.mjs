import { assertNoPrivateHosts, assertShape, PRIVATE_URLS } from './harness.mjs';

const cases = [
  {
    name: 'search-fast-english',
    describe: 'fast mode answers an English query with citeable sources',
    settings: { searchMode: 'fast', fetchMode: 'fast' },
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
    settings: { searchMode: 'fast', fetchMode: 'fast' },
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
    name: 'fetch-public-page',
    describe: 'fetch returns readable text for a public page',
    settings: { searchMode: 'fast', fetchMode: 'fast' },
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
    settings: { searchMode: 'fast', fetchMode: 'fast' },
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
];

export default cases;
