#!/usr/bin/env node

import assert from 'node:assert/strict';
import http from 'node:http';
import { mountPlugin } from './helpers/apply-host.ts';
import { assertCloudFetchUrl } from '../../src/cloudPolicy.ts';
import { ok, runChecks } from '../../scripts/gates-lib.ts';

const PUBLIC_IP = 'https://93.184.216.34/debug-boundary';
const BODY_TEXT = 'Synthetic extracted content with enough visible characters to satisfy cloud minimum length checks.';
const originalFetch = globalThis.fetch;

function configWith(overrides: Record<string, unknown>) {
  return {
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    fastMaxFallbacks: 0,
    fetchOrder: 'http,anysearch',
    cleanExtractProviders: 'anysearch',
    cleanFetchOrder: 'anysearch',
    anysearchEnabled: true,
    keenableEnabled: false,
    tavilyEnabled: false,
    exaEnabled: false,
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    httpEnabled: false,
    anysearchFetchEnabled: true,
    requestTimeoutMs: 1500,
    maxFetchChars: 20000,
    maxSnippetChars: 4000,
    ...overrides,
  };
}

async function withDebugEnv<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  if (value === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previous;
  }
}

async function withStubbedFetch<T>(responder: (url: string) => Response, run: (calls: string[]) => Promise<T>): Promise<T> {
  globalThis.fetch = originalFetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    calls.push(url);
    return responder(url);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function autoFetch(config: Record<string, unknown>) {
  const host = mountPlugin({ config: configWith(config), credentials: { resolve: async () => undefined } });
  const provider = host.fetch.get('auto');
  assert.ok(provider?.fetch, 'auto fetch provider must be registered');
  return provider.fetch;
}

await runChecks([
  [
    'DEBUG_TO_CLOUD_LOOPBACK_BLOCKED',
    async () => {
      const hits: string[] = [];
      const server = http.createServer((req, res) => {
        hits.push(String(req.url));
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('loopback local body that must never be proxied to cloud');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address !== null && typeof address === 'object');
      const url = `http://127.0.0.1:${address.port}/private`;
      try {
        await withDebugEnv('1', () =>
          withStubbedFetch(
            () => new Response(JSON.stringify({ code: 0, data: { content: BODY_TEXT } }), { status: 200 }),
            async (calls) => {
              await assert.rejects(() => autoFetch({ httpEnabled: false })({ url }));
              assert.equal(calls.length, 0, 'loopback URL must never reach cloud extract endpoints');
              assert.equal(hits.length, 0, 'loopback fixture must receive zero direct or cloud fallback hits');
            },
          ),
        );
        await withDebugEnv('0', () =>
          withStubbedFetch(
            () => new Response('{}', { status: 200 }),
            async (calls) => {
              await assert.rejects(() => autoFetch({ httpEnabled: false })({ url }));
              assert.equal(calls.length, 0);
            },
          ),
        );
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  ],
  [
    'DIRECT_DEBUG_SURVIVES_CLOUD_ISOLATION',
    async () => {
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body>' + 'Direct loopback debugging content paragraph. '.repeat(30) + '</body></html>');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address !== null && typeof address === 'object');
      const url = `http://127.0.0.1:${address.port}/debug`;
      try {
        await withDebugEnv('1', async () => {
          const host = mountPlugin({
            config: configWith({ httpEnabled: true, anysearchFetchEnabled: false, fetchOrder: 'http' }),
            credentials: { resolve: async () => undefined },
          });
          const direct = host.fetch.get('http');
          assert.ok(direct?.fetch, 'direct http provider must be registered');
          const result = await direct.fetch({ url });
          ok(
            String(result.body.content).includes('Direct loopback debugging content'),
            'direct HTTP must still fetch loopback under debug env',
          );
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  ],
  [
    'CLOUD_GUARD_IGNORES_DEBUG_ENV_AND_DNS_PRIVATE',
    async () => {
      await withDebugEnv('1', async () => {
        await assert.rejects(() => assertCloudFetchUrl('http://127.0.0.1:8080/'));
        await assert.rejects(() => assertCloudFetchUrl('http://10.0.0.8/'));
        await assert.rejects(() =>
          assertCloudFetchUrl('https://private-host.invalid/page', {
            lookup: async () => [{ address: '172.16.5.9', family: 4 }],
          }),
        );
      });
    },
  ],
  [
    'CLOUD_RESULT_PRIVATE_ENDPOINT_REJECTED_AND_PUBLIC_OK',
    async () => {
      await withDebugEnv('1', async () => {
        const bad = await withStubbedFetch(
          () => new Response(JSON.stringify({ code: 0, data: { content: BODY_TEXT, url: 'http://10.9.8.7/internal' } }), { status: 200 }),
          async () => {
            try {
              await autoFetch({ httpEnabled: false })({ url: PUBLIC_IP });
              return false;
            } catch {
              return true;
            }
          },
        );
        ok(bad, 'cloud result pointing to LAN endpoint must be rejected under debug env');
        const good = await withStubbedFetch(
          () => new Response(JSON.stringify({ code: 0, data: { content: BODY_TEXT, url: PUBLIC_IP } }), { status: 200 }),
          async (calls) => {
            const result = await autoFetch({ httpEnabled: false })({ url: PUBLIC_IP });
            assert.equal(calls.length, 1);
            assert.ok(calls[0].startsWith('https://api.anysearch.com'), `cloud request must go to anysearch, got ${calls[0]}`);
            assert.equal(String(result.url), PUBLIC_IP);
            return true;
          },
        );
        ok(good, 'public target must still succeed via cloud when debug env is set');
      });
    },
  ],
]);
