import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { FixtureRule } from './types.ts';

export interface OutboundRecord {
  readonly target: string;
  readonly matched: boolean;
}

export interface NetworkFixtureServer {
  readonly records: OutboundRecord[];
  close: () => Promise<void>;
}

function ruleMatches(rule: FixtureRule, url: string, method: string, bodyText: string, useCount: number): boolean {
  if (rule.maxUses !== undefined && useCount >= rule.maxUses) return false;
  if (rule.method !== undefined && rule.method.toUpperCase() !== method.toUpperCase()) return false;
  const normUrl = normalizeTargetUrl(url);
  if (rule.url !== undefined && normalizeTargetUrl(rule.url) !== normUrl) return false;
  if (rule.urlPrefix !== undefined && !normUrl.startsWith(normalizeTargetUrl(rule.urlPrefix))) return false;
  if (rule.urlIncludes !== undefined && !normUrl.includes(rule.urlIncludes)) return false;
  if (rule.bodyIncludes !== undefined && !bodyText.includes(rule.bodyIncludes)) return false;
  return rule.url !== undefined || rule.urlPrefix !== undefined || rule.urlIncludes !== undefined;
}

function normalizeTargetUrl(value: string): string {
  return value
    .replace(/#.*$/u, '')
    .replace(/^https:\/\/([^/:?#]+):443(?=[/?#]|$)/iu, 'https://$1')
    .replace(/^http:\/\/([^/:?#]+):80(?=[/?#]|$)/iu, 'http://$1');
}

export async function startNetworkFixtureServer(rules: readonly FixtureRule[]): Promise<NetworkFixtureServer> {
  const originalHttpRequest = http.request;
  const originalHttpsRequest = https.request;
  const originalFetch = globalThis.fetch;
  const originalDnsLookup = dns.lookup;
  const originalDnsPromisesLookup = dns.promises.lookup;
  const records: OutboundRecord[] = [];
  const hits = new Map<FixtureRule, number>();
  const server = http.createServer((req, res) => {
    const raw = req.url ?? '/';
    const target = normalizeTargetUrl(decodeURIComponent(raw.startsWith('/__fixture__/') ? raw.slice('/__fixture__/'.length) : raw));
    let bodyText = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      bodyText += chunk;
    });
    req.on('end', async () => {
      const rule = rules.find((r) => ruleMatches(r, target, req.method ?? 'GET', bodyText, hits.get(r) ?? 0));
      records.push({ target, matched: rule !== undefined });
      if (rule === undefined || rule.failWith !== undefined) {
        res.writeHead(rule?.failWith !== undefined ? 502 : 404, { 'content-type': 'text/plain' });
        res.end(rule?.failWith ?? '404 Not Found');
        return;
      }
      hits.set(rule, (hits.get(rule) ?? 0) + 1);
      await rule.beforeResponse?.();
      const payload =
        rule.bodyBytes === undefined
          ? typeof rule.body === 'string' || rule.body === undefined
            ? (rule.body ?? '')
            : JSON.stringify(rule.body)
          : new Uint8Array(rule.bodyBytes);
      const headers = {
        'content-type': typeof rule.body === 'object' && rule.body !== null ? 'application/json' : 'text/html; charset=utf-8',
        ...rule.headers,
      };
      res.writeHead(rule.status ?? 200, headers);
      res.end(payload);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  const matchDirect = (url: string, method: string, bodyText: string): FixtureRule | undefined =>
    rules.find((r) => ruleMatches(r, normalizeTargetUrl(url), method, bodyText, hits.get(r) ?? 0));

  const respondDirect = async (rule: FixtureRule | undefined, fallbackMsg: string, signal?: AbortSignal) => {
    if (!rule || rule.failWith !== undefined) throw new Error(rule?.failWith ?? fallbackMsg);
    hits.set(rule, (hits.get(rule) ?? 0) + 1);
    await rule.beforeResponse?.(signal);
    const body =
      rule.bodyBytes === undefined
        ? typeof rule.body === 'string' || rule.body === undefined
          ? (rule.body ?? '')
          : JSON.stringify(rule.body)
        : new Uint8Array(rule.bodyBytes);
    const headers = {
      'content-type': typeof rule.body === 'object' && rule.body !== null ? 'application/json' : 'text/html; charset=utf-8',
      ...rule.headers,
    };
    return new Response(body, { status: rule.status ?? 200, headers });
  };

  const toUrl = (args: unknown[]): { url: string; opts: Record<string, unknown>; cb?: (res: unknown) => void } => {
    const first = args[0];
    const cb = (typeof args[1] === 'function' ? args[1] : args[2]) as ((res: unknown) => void) | undefined;
    let url: string;
    let opts: Record<string, unknown>;
    if (typeof first === 'string') {
      const u = new URL(first);
      url = u.href;
      opts = typeof args[1] === 'object' && args[1] !== null ? (args[1] as Record<string, unknown>) : {};
    } else if (first instanceof URL) {
      url = first.href;
      opts = typeof args[1] === 'object' && args[1] !== null ? (args[1] as Record<string, unknown>) : {};
    } else {
      opts = (first as Record<string, unknown>) ?? {};
      const proto = String(opts.protocol ?? 'http:');
      const host = String(opts.hostname ?? opts.host ?? 'localhost');
      const portStr = opts.port !== undefined && String(opts.port) !== '' ? `:${String(opts.port)}` : '';
      url = `${proto}//${host}${portStr}${String(opts.path ?? '/')}`;
    }
    return { url, opts, cb };
  };

  https.request = function (this: unknown, ...args: unknown[]) {
    const { url, opts, cb } = toUrl(args);
    const httpsUrl = normalizeTargetUrl(url).replace(/^http:\/\//iu, 'https://');
    const method = String(opts.method ?? 'GET');
    const headers = (opts.headers ?? {}) as Record<string, string>;
    const proxyReq = originalHttpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/__fixture__/' + encodeURIComponent(httpsUrl),
        method,
        headers,
        signal: opts.signal as AbortSignal | undefined,
      },
      (res) => cb?.(res),
    );
    proxyReq.on('error', () => {});
    return proxyReq;
  } as typeof https.request;

  http.request = function (this: unknown, ...args: unknown[]) {
    const { url, opts, cb } = toUrl(args);
    if (url.startsWith('http://127.0.0.1') || opts.hostname === '127.0.0.1') {
      return originalHttpRequest.call(this, ...(args as Parameters<typeof http.request>));
    }
    const method = String(opts.method ?? 'GET');
    const headers = (opts.headers ?? {}) as Record<string, string>;
    const proxyReq = originalHttpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/__fixture__/' + encodeURIComponent(normalizeTargetUrl(url)),
        method,
        headers,
        signal: opts.signal as AbortSignal | undefined,
      },
      (res) => cb?.(res),
    );
    proxyReq.on('error', () => {});
    return proxyReq;
  } as typeof http.request;

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = normalizeTargetUrl(typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url));
    const method = init?.method ?? 'GET';
    if (url.startsWith('http://127.0.0.1')) return originalFetch(input as string, init);
    const rule = matchDirect(url, method, typeof init?.body === 'string' ? init.body : '');
    records.push({ target: url, matched: rule !== undefined });
    if (rule === undefined) {
      return new Response('404 Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    }
    return respondDirect(rule, '', init?.signal ?? undefined);
  }) as typeof fetch;

  dns.promises.lookup = (async (hostname: string, options?: unknown) => {
    if (hostname === '127.0.0.1' || hostname === 'localhost') {
      return Array.isArray(options) || (typeof options === 'object' && options !== null && (options as { all?: boolean }).all)
        ? [{ address: '127.0.0.1', family: 4 }]
        : { address: '127.0.0.1', family: 4 };
    }
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true;
    return all ? [{ address: '203.0.113.10', family: 4 }] : { address: '203.0.113.10', family: 4 };
  }) as typeof dns.promises.lookup;

  dns.lookup = function (this: unknown, hostname: string, options?: unknown, callback?: unknown) {
    const cb = (typeof options === 'function' ? options : callback) as (err: unknown, address?: unknown, family?: number) => void;
    if (hostname === '127.0.0.1' || hostname === 'localhost') {
      queueMicrotask(() => cb(null, '127.0.0.1', 4));
      return;
    }
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true;
    queueMicrotask(() => {
      if (all) (cb as unknown as (err: unknown, addresses: unknown) => void)(null, [{ address: '203.0.113.10', family: 4 }]);
      else cb(null, '203.0.113.10', 4);
    });
  } as typeof dns.lookup;
  syncBuiltinESMExports();

  return {
    records,
    close: () =>
      new Promise<void>((resolve) => {
        http.request = originalHttpRequest;
        https.request = originalHttpsRequest;
        globalThis.fetch = originalFetch;
        dns.lookup = originalDnsLookup;
        dns.promises.lookup = originalDnsPromisesLookup;
        syncBuiltinESMExports();
        server.close(() => resolve());
      }),
  };
}
