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

const fixtures = new Map([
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

function specialRule(target, bodyText) {
  try {
    const url = new URL(target);
    if (url.origin === 'https://api.anysearch.com' && url.pathname === '/v1/search') {
      const query = typeof bodyText === 'string' && bodyText.length > 0 ? String(JSON.parse(bodyText)?.query ?? '') : '';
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

function fixtureFor(value, bodyText) {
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
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (address === null || typeof address === 'string') throw new Error('network fixture has no port');
const fixturePort = address.port;
const logPath = process.env.DSH_E2E_NETWORK_LOG;
if (logPath !== undefined) appendFileSync(logPath, '');

function blockedLocal(url) {
  return url.hostname === '127.0.0.1' && url.port === '1';
}

function loopback(url) {
  return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
}

function record(url, kind, method = 'GET', status) {
  void method;
  void status;
  if (logPath !== undefined) appendFileSync(logPath, `${JSON.stringify({ url, kind })}\n`);
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  const bodyText = typeof init?.body === 'string' ? init.body : '';
  const fixture = fixtureFor(target, bodyText);
  if (fixture === undefined) {
    const url = new URL(target);
    if (blockedLocal(url)) {
      record(target, 'private-url', method, 0);
      throw new Error(`E2E network fixture blocked private URL: ${target}`);
    }
    if (loopback(url)) return originalFetch(input, init);
    record(target, 'external', method, 0);
    throw new Error(`E2E network fixture blocked external request: ${target}`);
  }
  record(target, 'fixture', method, fixture.status);
  return new Response(fixture.body, { status: fixture.status, headers: fixture.headers });
};

const originalHttpsRequest = https.request;
https.request = function requestWithFixture(...args) {
  let target;
  let options;
  let callback;
  if (typeof args[0] === 'string' || args[0] instanceof URL) {
    target = new URL(String(args[0]));
    options = typeof args[1] === 'object' && args[1] !== null ? args[1] : {};
    callback = typeof args[1] === 'function' ? args[1] : args[2];
  } else {
    options = args[0] ?? {};
    callback = typeof args[1] === 'function' ? args[1] : undefined;
    const protocol = options.protocol ?? 'https:';
    const hostname = options.hostname ?? String(options.host ?? 'localhost').split(':')[0];
    const port = options.port === undefined || options.port === '' ? '' : `:${options.port}`;
    target = new URL(`${protocol}//${hostname}${port}${options.path ?? '/'}`);
  }
  const fixture = fixtureFor(target.href);
  if (fixture === undefined) {
    if (blockedLocal(target)) {
      record(target.href, 'private-url', options.method ?? 'GET', 0);
      throw new Error(`E2E network fixture blocked private URL: ${target.href}`);
    }
    if (loopback(target)) return originalHttpsRequest.apply(this, args);
    record(target.href, 'external', options.method ?? 'GET', 0);
    throw new Error(`E2E network fixture blocked external request: ${target.href}`);
  }
  record(target.href, 'fixture', options.method ?? 'GET', fixture.status);
  return originalHttpRequest(
    {
      hostname: '127.0.0.1',
      port: fixturePort,
      path: `/${encodeURIComponent(target.href)}`,
      method: options.method ?? 'GET',
      headers: options.headers,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    callback,
  );
};

const originalHttpRequest = http.request;
http.request = function requestWithFixture(...args) {
  let target;
  let options;
  let callback;
  if (typeof args[0] === 'string' || args[0] instanceof URL) {
    target = new URL(String(args[0]));
    options = typeof args[1] === 'object' && args[1] !== null ? args[1] : {};
    callback = typeof args[1] === 'function' ? args[1] : args[2];
  } else {
    options = args[0] ?? {};
    callback = typeof args[1] === 'function' ? args[1] : undefined;
    const protocol = options.protocol ?? 'http:';
    const hostname = options.hostname ?? String(options.host ?? 'localhost').split(':')[0];
    const port = options.port === undefined || options.port === '' ? '' : `:${options.port}`;
    target = new URL(`${protocol}//${hostname}${port}${options.path ?? '/'}`);
  }
  if (fixtureFor(target.href) === undefined) {
    if (blockedLocal(target)) {
      record(target.href, 'private-url', options.method ?? 'GET', 0);
      throw new Error(`E2E network fixture blocked private URL: ${target.href}`);
    }
    if (loopback(target)) return originalHttpRequest.apply(this, args);
    record(target.href, 'external', options.method ?? 'GET', 0);
    throw new Error(`E2E network fixture blocked external request: ${target.href}`);
  }
  const fixture = fixtureFor(target.href);
  record(target.href, 'fixture', options.method ?? 'GET', fixture.status);
  return originalHttpRequest(
    {
      hostname: '127.0.0.1',
      port: fixturePort,
      path: `/${encodeURIComponent(target.href)}`,
      method: options.method ?? 'GET',
      headers: options.headers,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
    callback,
  );
};
