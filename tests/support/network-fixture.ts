import http from 'node:http';
import https from 'node:https';
import { appendFileSync } from 'node:fs';

const pageUrl = 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html';
const pageHtml = `<!doctype html>
<html lang="en">
  <head><title>TypeScript 4.9 Release Notes</title></head>
  <body>
    <main>
      <h1>TypeScript 4.9</h1>
      <p>TypeScript 4.9 introduces the satisfies operator.</p>
      <p>The satisfies operator checks that an expression matches a type while preserving the more specific inferred type.</p>
      <p>This release also includes improvements to the in operator narrowing, auto-accessors, and unlisted property narrowing.</p>
    </main>
  </body>
</html>`;

interface Fixture {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer<ArrayBuffer>;
}

const fixtures = new Map<string, Fixture>([
  [pageUrl + '?preset=conversation', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: pageHtml }],
  ['https://www.typescriptlang.org/docs/e2e-missing-turn', { status: 404, headers: { 'content-type': 'text/plain' }, body: 'Not found' }],
  [
    pageUrl,
    {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: pageHtml,
    },
  ],
  [
    'https://api.anysearch.com/v1/search',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 0,
        data: {
          results: [
            {
              url: pageUrl,
              title: 'TypeScript 4.9 Release Notes',
              snippet: 'The satisfies operator checks an expression against a type.',
              content: 'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type.',
            },
            {
              url: 'https://devblogs.microsoft.com/typescript/announcing-typescript-4-9/',
              title: 'Announcing TypeScript 4.9',
              snippet: 'TypeScript 4.9 adds the satisfies operator.',
              content: 'Announcing TypeScript 4.9 with the satisfies operator and other language improvements.',
            },
            {
              url: 'https://www.typescriptlang.org/docs/handbook/jsdoc-supported-types.html',
              title: 'JSDoc Reference',
              snippet: 'JSDoc types work with satisfies expressions.',
              content: 'Use JSDoc types together with the satisfies operator in TypeScript 4.9.',
            },
          ],
          metadata: { total_results: 3, search_time_ms: 1 },
        },
      }),
    },
  ],
  [
    'https://api.tavily.com/search',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        answer: '',
        results: [
          {
            url: pageUrl,
            title: 'TypeScript 4.9 Release Notes',
            content: 'TypeScript 4.9 introduces the satisfies operator.',
            raw_content: 'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type.',
            published_date: '2022-11-15',
          },
        ],
      }),
    },
  ],
  [
    'https://api.firecrawl.dev/v2/search',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        success: true,
        data: {
          web: [
            {
              url: pageUrl,
              title: 'TypeScript 4.9 Release Notes',
              description: 'TypeScript 4.9 introduces the satisfies operator.',
            },
          ],
        },
      }),
    },
  ],
  [
    'https://api.keenable.ai/v1/search/public',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results: [
          {
            url: pageUrl,
            title: 'TypeScript 4.9 Release Notes',
            snippet: 'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type.',
          },
        ],
      }),
    },
  ],
  [
    'https://api.anysearch.com/v1/extract',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 0,
        data: {
          url: pageUrl,
          title: 'TypeScript 4.9 Release Notes',
          content:
            'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type while checking expressions.',
        },
      }),
    },
  ],
  [
    'https://api.tavily.com/extract',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results: [
          {
            url: pageUrl,
            title: 'TypeScript 4.9 Release Notes',
            raw_content:
              'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type while checking expressions.',
          },
        ],
        failed_results: [],
      }),
    },
  ],
  [
    'https://api.firecrawl.dev/v2/scrape',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        success: true,
        data: {
          markdown:
            'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type while checking expressions.',
          metadata: { title: 'TypeScript 4.9 Release Notes', statusCode: 200 },
        },
      }),
    },
  ],
  [
    'https://api.keenable.ai/v1/fetch/public',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results: [
          {
            url: pageUrl,
            title: 'TypeScript 4.9 Release Notes',
            content:
              'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type while checking expressions.',
          },
        ],
      }),
    },
  ],
  [
    'https://api.keenable.ai/v1/fetch',
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results: [
          {
            url: pageUrl,
            title: 'TypeScript 4.9 Release Notes',
            content:
              'TypeScript 4.9 introduces the satisfies operator and preserves the more specific inferred type while checking expressions.',
          },
        ],
      }),
    },
  ],
  [
    'https://example.com/e2e-login-required',
    {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<!doctype html><html><head><title>Sign in to continue</title></head><body><h1>Please sign in to continue</h1><form action="/login"><input type="password" name="password"></form></body></html>',
    },
  ],
  [
    'https://example.com/e2e-pixel.png',
    {
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
    },
  ],
]);

function specialRule(target: string, bodyText: string): Fixture | undefined {
  try {
    const url = new URL(target);
    if (url.origin === 'https://api.anysearch.com' && url.pathname === '/v1/search') {
      if (!bodyText) return undefined;
      const data: unknown = JSON.parse(bodyText);
      const query = data && typeof data === 'object' && 'query' in data ? String(data.query ?? '') : '';
      if (query.includes('e2e-anysearch-unauthorized')) {
        return {
          status: 401,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message: 'Unauthorized' }),
        };
      }
      if (query.includes('e2e-anysearch-rate-limited')) {
        return {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '1' },
          body: JSON.stringify({ message: 'Too Many Requests' }),
        };
      }
    }
  } catch {}
  return undefined;
}

function fixtureFor(value: string, bodyText = ''): Fixture | undefined {
  try {
    const href = new URL(value).href;
    return specialRule(href, bodyText) ?? fixtures.get(href);
  } catch {
    return undefined;
  }
}

const server = http.createServer((request, response) => {
  let target = '';
  try {
    target = decodeURIComponent((request.url ?? '').slice(1));
  } catch {
    response.writeHead(400);
    response.end();
    return;
  }
  const fixture = fixtureFor(target);
  if (fixture === undefined) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.writeHead(fixture.status, fixture.headers);
  response.end(fixture.body);
});
server.unref();
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (address === null || typeof address === 'string') throw new Error('network fixture has no port');
const fixturePort = address.port;
const logPath = process.env.DSH_E2E_NETWORK_LOG;
if (logPath !== undefined) appendFileSync(logPath, '');

function blockedLocal(url: URL) {
  return url.hostname === '127.0.0.1' && url.port === '1';
}

function loopback(url: URL) {
  return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
}

function record(url: string, kind: 'private-url' | 'external' | 'fixture') {
  if (logPath !== undefined) appendFileSync(logPath, `${JSON.stringify({ url, kind })}\n`);
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const bodyText = typeof init?.body === 'string' ? init.body : '';
  const fixture = fixtureFor(target, bodyText);
  if (fixture === undefined) {
    const url = new URL(target);
    if (blockedLocal(url)) {
      record(target, 'private-url');
      throw new Error(`E2E network fixture blocked private URL: ${target}`);
    }
    if (loopback(url)) return originalFetch(input, init);
    record(target, 'external');
    throw new Error(`E2E network fixture blocked external request: ${target}`);
  }
  record(target, 'fixture');
  return new Response(fixture.body, { status: fixture.status, headers: fixture.headers });
};

const originalHttpRequest = http.request;
type ResponseCallback = (response: http.IncomingMessage) => void;

function requestWithFixture(protocol: 'http:' | 'https:', original: typeof http.request) {
  return function request(
    input: string | URL | http.RequestOptions,
    optionsOrCallback?: http.RequestOptions | ResponseCallback,
    onResponse?: ResponseCallback,
  ) {
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : onResponse;
    const isUrl = typeof input === 'string' || input instanceof URL;
    const options = isUrl ? (typeof optionsOrCallback === 'object' ? optionsOrCallback : {}) : input;
    const target = isUrl ? new URL(input) : requestUrl(protocol, options);
    const fixture = fixtureFor(target.href);
    if (!fixture) {
      if (blockedLocal(target)) {
        record(target.href, 'private-url');
        throw new Error(`E2E network fixture blocked private URL: ${target.href}`);
      }
      if (loopback(target)) {
        if (isUrl && typeof optionsOrCallback === 'object') return original(input, optionsOrCallback, callback);
        return original(input, callback);
      }
      record(target.href, 'external');
      throw new Error(`E2E network fixture blocked external request: ${target.href}`);
    }
    record(target.href, 'fixture');
    return originalHttpRequest(
      {
        hostname: '127.0.0.1',
        port: fixturePort,
        path: `/${encodeURIComponent(target.href)}`,
        method: options.method ?? 'GET',
        headers: options.headers,
        signal: options.signal,
      },
      callback,
    );
  };
}

function requestUrl(protocol: 'http:' | 'https:', options: http.RequestOptions) {
  const hostname = options.hostname ?? String(options.host ?? 'localhost').split(':')[0];
  const port = options.port === undefined || options.port === '' ? '' : `:${options.port}`;
  return new URL(`${options.protocol ?? protocol}//${hostname}${port}${options.path ?? '/'}`);
}

https.request = requestWithFixture('https:', https.request);
http.request = requestWithFixture('http:', originalHttpRequest);
